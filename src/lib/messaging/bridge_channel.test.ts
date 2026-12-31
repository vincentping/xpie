import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeWindow, flushMessages } from "../../../tests/helpers/fake_window.ts";
import { MAX_QUEUED, createBridgeSender, listenToBridge } from "./bridge_channel.ts";
import { MAX_ACTION_RESPONSE_CHARS, MAX_RESPONSE_CHARS } from "./bridge_protocol.ts";

// seen、auth、关注列表的消息只在开发与测试构建中收发。
(globalThis as { __XPIE_DEV__?: boolean }).__XPIE_DEV__ = true;

test("page_bridge 先就绪：内容脚本就绪前的 operation 不丢，且按顺序送达", async () => {
  const win = new FakeWindow();
  const send = createBridgeSender(win).seen;
  send("First");
  send("Second");
  await flushMessages(); // 内容脚本尚未监听，bridge_hello 无人应答

  const seen: string[] = [];
  listenToBridge(win, { onSeen: (op) => seen.push(op) });
  await flushMessages();
  send("Third");
  await flushMessages();

  assert.deepEqual(seen, ["First", "Second", "Third"]);
});

test("内容脚本先就绪：page_bridge 的 bridge_hello 得到应答", async () => {
  const win = new FakeWindow();
  const seen: string[] = [];
  listenToBridge(win, { onSeen: (op) => seen.push(op) });
  await flushMessages(); // 早发的 content_ready 无人接收

  const send = createBridgeSender(win).seen;
  send("Early");
  await flushMessages();
  send("Later");
  await flushMessages();

  assert.deepEqual(seen, ["Early", "Later"]);
});

test("同一任务中先后就绪也能完成握手", async () => {
  const win = new FakeWindow();
  const send = createBridgeSender(win).seen;
  send("Sync");
  const seen: string[] = [];
  listenToBridge(win, { onSeen: (op) => seen.push(op) });
  await flushMessages();
  assert.deepEqual(seen, ["Sync"]);
});

test("握手前的缓存有上限", async () => {
  const win = new FakeWindow();
  const send = createBridgeSender(win).seen;
  for (let i = 0; i < MAX_QUEUED + 50; i++) send(`Op${i}`);
  const seen: string[] = [];
  listenToBridge(win, { onSeen: (op) => seen.push(op) });
  await flushMessages();
  assert.equal(seen.length, MAX_QUEUED);
});

test("内容脚本丢弃来源不是本窗口的消息与不合规的消息", async () => {
  const win = new FakeWindow();
  const seen: string[] = [];
  listenToBridge(win, { onSeen: (op) => seen.push(op) });
  win.dispatch({ data: { channel: "xpie", type: "seen", operation: "FromIframe" }, source: {} });
  win.postMessage({ channel: "xpie", type: "seen", operation: "../../EvilPath" }, "*");
  win.postMessage({ channel: "xpie", type: "seen", operation: "Bad<img src=x>Op" }, "*");
  win.postMessage({ channel: "xpie", type: "seen", operation: "GoodOp" }, "*");
  await flushMessages();
  assert.deepEqual(seen, ["GoodOp"]);
});

test("page_bridge 不接受来源不是本窗口的 content_ready", async () => {
  const win = new FakeWindow();
  const send = createBridgeSender(win).seen;
  win.dispatch({ data: { channel: "xpie", type: "content_ready" }, source: {} });
  await flushMessages();
  send("Queued");
  await flushMessages();
  const posted = win.posted.filter((m) => (m as { type?: string }).type === "seen");
  assert.deepEqual(posted, []);
});

test("响应与 operation 一起按顺序缓存、送达", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  sender.seen("HomeTimeline");
  sender.response("HomeTimeline", 200, '{"data":{}}');
  const events: string[] = [];
  listenToBridge(win, {
    onSeen: (op) => events.push(`seen:${op}`),
    onResponse: (m) => events.push(`response:${m.operation}:${m.status}:${m.body}`),
  });
  await flushMessages();
  assert.deepEqual(events, ["seen:HomeTimeline", 'response:HomeTimeline:200:{"data":{}}']);
});

test("超过大小上限的响应只发送大小，不发送原文", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  const received: Array<{ size: number; body: string | null }> = [];
  listenToBridge(win, { onSeen: () => {}, onResponse: (m) => received.push({ size: m.size, body: m.body }) });
  await flushMessages();
  sender.response("TweetDetail", 200, "x".repeat(MAX_RESPONSE_CHARS + 1));
  await flushMessages();
  assert.deepEqual(received, [{ size: MAX_RESPONSE_CHARS + 1, body: null }]);
});

test("写操作的 action 消息送达 onAction；过大的响应只送 null", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  const actions: Array<[string, string | null, string | null]> = [];
  listenToBridge(win, { onSeen: () => {}, onAction: (m) => actions.push([m.operation, m.request_body, m.body]) });
  await flushMessages();
  sender.action("FavoriteTweet", 200, '{"data":{}}', '{"variables":{"tweet_id":"1"}}');
  sender.action("CreateTweet", 200, "x".repeat(MAX_ACTION_RESPONSE_CHARS + 1), null);
  await flushMessages();
  assert.deepEqual(actions, [
    ["FavoriteTweet", '{"variables":{"tweet_id":"1"}}', '{"data":{}}'],
    ["CreateTweet", null, null],
  ]);
});

test("Bearer token：只在变化时发送，格式不对的不发送", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  const learned: string[] = [];
  listenToBridge(win, { onSeen: () => {}, onAuth: (bearer) => learned.push(bearer) });
  await flushMessages();
  const token = `Bearer ${"A".repeat(40)}`;
  sender.auth(token);
  sender.auth(token);
  sender.auth("Bearer <script>");
  sender.auth(`Bearer ${"B".repeat(40)}`);
  await flushMessages();
  assert.deepEqual(learned, [token, `Bearer ${"B".repeat(40)}`]);
});

test("关注列表的 list_response 送达 onListResponse；游标过长的整条丢弃（不当作第一页）", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  const pages: Array<[string, string | null, string | null, string | null]> = [];
  listenToBridge(win, { onSeen: () => {}, onListResponse: (m) => pages.push([m.operation, m.user_id, m.cursor, m.body]) });
  await flushMessages();
  sender.listResponse("Followers", 200, "{}", "100", null);
  sender.listResponse("Following", 200, "x".repeat(MAX_RESPONSE_CHARS + 1), "100", "c1");
  sender.listResponse("Followers", 200, "{}", "100", "c".repeat(201));
  await flushMessages();
  assert.deepEqual(pages, [
    ["Followers", "100", null, "{}"],
    ["Following", "100", "c1", null],
  ]);
});

test("list_template：只在变化时发送；内容脚本只接受合规的模板", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  const templates: string[] = [];
  listenToBridge(win, { onSeen: () => {}, onListTemplate: (t) => templates.push(`${t.operation}:${t.query_id}`) });
  await flushMessages();
  const template = { operation: "Followers" as const, query_id: "RE3xAAAAAAAAAAAAAAAAAA", features: { a: true }, variables: { count: 20 }, field_toggles: null };
  sender.listTemplate(template);
  sender.listTemplate({ ...template });
  sender.listTemplate({ ...template, operation: "Following" });
  win.postMessage({ channel: "xpie", type: "list_template", template: { ...template, variables: { userId: "1" } } }, "*");
  win.postMessage({ channel: "xpie", type: "list_template", template: { ...template, operation: "CreateTweet" } }, "*");
  await flushMessages();
  assert.deepEqual(templates, ["Followers:RE3xAAAAAAAAAAAAAAAAAA", "Following:RE3xAAAAAAAAAAAAAAAAAA"]);
});

test("点击得到的译文：握手后送达 onTranslation；没有请求体或过大的不发送", async () => {
  const win = new FakeWindow();
  const sender = createBridgeSender(win);
  sender.translation("{}", "甲");
  sender.translation(null, "乙");
  sender.translation("{}", "x".repeat(MAX_ACTION_RESPONSE_CHARS + 1));
  const received: unknown[] = [];
  listenToBridge(win, { onTranslation: (m) => received.push(m) });
  await flushMessages();
  assert.deepEqual(received, [{ channel: "xpie", type: "translation", request_body: "{}", body: "甲" }]);
});
