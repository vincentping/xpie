import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeWindow, flushMessages } from "../../../tests/helpers/fake_window.ts";
import { createTidClient, installTidResponder, parseTid, parseTidRequest, type TidGenerator } from "./tid_channel.ts";

const PATH = "/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/Followers";
const TID = btoa("x".repeat(70));
const NONCE = "0123456789abcdef0123456789abcdef";
const BAD_PATHS = [
  "/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/CreateTweet",
  "/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/Followers?x=1",
  "/i/api/1.1/friendships/create.json",
  "https://evil.example/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/Followers",
  "/i/api/graphql/short/Followers",
];

function nonces(): () => string {
  let n = 0;
  return () => (n++).toString(16).padStart(32, "0");
}

test("tid_request：path 只能是 Followers / Following 的签名路径；page_bridge 与内容脚本都拒绝其他路径", async () => {
  assert.ok(parseTidRequest({ channel: "xpie", type: "tid_request", nonce: NONCE, path: PATH }));
  assert.ok(parseTidRequest({ channel: "xpie", type: "tid_request", nonce: NONCE, path: PATH.replace("Followers", "Following") }));
  for (const path of BAD_PATHS) assert.equal(parseTidRequest({ channel: "xpie", type: "tid_request", nonce: NONCE, path }), null, path);
  assert.equal(parseTidRequest({ channel: "xpie", type: "tid_request", nonce: "short", path: PATH }), null);

  // 内容脚本侧：不合规的路径不发请求，直接得到 null。
  const win = new FakeWindow();
  const client = createTidClient(win, nonces(), 50);
  for (const path of BAD_PATHS) assert.equal(await client.request(path), null);
  assert.equal(win.posted.length, 0);
});

test("网页伪造的 tid_request 不会让 page_bridge 为非列表路径生成 ID", async () => {
  const win = new FakeWindow();
  const asked: string[] = [];
  const generator: TidGenerator = async (path) => {
    asked.push(path);
    return TID;
  };
  installTidResponder(win, () => generator);
  for (const path of BAD_PATHS) win.postMessage({ channel: "xpie", type: "tid_request", nonce: NONCE, path }, "*");
  // 来源不是本窗口的消息也不理。
  win.dispatch({ data: { channel: "xpie", type: "tid_request", nonce: NONCE, path: PATH }, source: {} });
  await flushMessages();
  assert.deepEqual(asked, []);
  assert.equal(win.posted.filter((m) => (m as { type: string }).type === "tid").length, 0);
});

test("请求与回复：按 nonce 配对；生成函数找不到、出错、返回 e: 出错值时回复 null", async () => {
  const win = new FakeWindow();
  let mode: "ok" | "throw" | "error_value" = "ok";
  installTidResponder(win, () => async () => {
    if (mode === "throw") throw new Error("broken");
    return mode === "ok" ? TID : btoa("e:TypeError");
  });
  const client = createTidClient(win, nonces(), 1000);
  assert.equal(await client.request(PATH), TID);
  mode = "throw";
  assert.equal(await client.request(PATH), null);
  mode = "error_value";
  assert.equal(await client.request(PATH), null);

  const none = new FakeWindow();
  installTidResponder(none, () => null);
  assert.equal(await createTidClient(none, nonces(), 1000).request(PATH), null);
});

test("内容脚本丢弃 nonce 不匹配、格式不对的回复；没有回复时超时得到 null", async () => {
  const win = new FakeWindow();
  const client = createTidClient(win, () => NONCE, 100);
  const pending = client.request(PATH);
  // 伪造的回复：nonce 不匹配、值不是 Base64、过长、e: 出错值、来源不是本窗口。
  win.postMessage({ channel: "xpie", type: "tid", nonce: "f".repeat(32), value: TID }, "*");
  win.postMessage({ channel: "xpie", type: "tid", nonce: NONCE, value: "<script>" }, "*");
  win.postMessage({ channel: "xpie", type: "tid", nonce: NONCE, value: "A".repeat(201) }, "*");
  win.postMessage({ channel: "xpie", type: "tid", nonce: NONCE, value: btoa("e:x") }, "*");
  win.dispatch({ data: { channel: "xpie", type: "tid", nonce: NONCE, value: TID }, source: {} });
  assert.equal(await pending, null, "都被丢弃，最后超时");

  assert.equal(parseTid({ channel: "xpie", type: "tid", nonce: NONCE, value: TID })?.value, TID);
  assert.equal(parseTid({ channel: "xpie", type: "tid", nonce: NONCE, value: null })?.value, null);
  assert.equal(parseTid({ channel: "xpie", type: "tid", nonce: NONCE, value: 1 }), null);

  // 匹配的回复在超时前到达时被接受；之后同一 nonce 的回复被忽略。
  const second = createTidClient(win, () => "a".repeat(32), 1000);
  const ok = second.request(PATH);
  win.postMessage({ channel: "xpie", type: "tid", nonce: "a".repeat(32), value: TID }, "*");
  assert.equal(await ok, TID);
});
