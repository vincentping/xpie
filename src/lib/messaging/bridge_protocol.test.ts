import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_ACTION_RESPONSE_CHARS, MAX_REQUEST_BODY_CHARS, MAX_RESPONSE_CHARS, isContentReady, parseFromBridge } from "./bridge_protocol.ts";

// seen、auth、关注列表的消息只在开发与测试构建中收发。
(globalThis as { __XPIE_DEV__?: boolean }).__XPIE_DEV__ = true;

test("合规的 seen 消息只保留约定字段", () => {
  assert.deepEqual(parseFromBridge({ channel: "xpie", type: "seen", operation: "HomeTimeline", extra: "<b>" }), {
    channel: "xpie",
    type: "seen",
    operation: "HomeTimeline",
  });
});

test("bridge_hello 被识别", () => {
  assert.deepEqual(parseFromBridge({ channel: "xpie", type: "bridge_hello" }), { channel: "xpie", type: "bridge_hello" });
});

test("不合规的消息被丢弃", () => {
  const bad: unknown[] = [
    null,
    "xpie",
    42,
    [],
    { channel: "xpie", type: "seen", operation: "Bad<img src=x>Op" },
    { channel: "xpie", type: "seen", operation: "TooLong" + "x".repeat(64) },
    { channel: "xpie", type: "seen", operation: "../../EvilPath" },
    { channel: "xpie", type: "seen", operation: ["ArrayOp"] },
    { channel: "xpie", type: "seen", operation: "" },
    { channel: "xpie", type: "seen" },
    { channel: "other", type: "seen", operation: "WrongChannelOp" },
    { channel: "xpie", type: "unknown_type", operation: "WrongTypeOp" },
    { channel: "xpie", type: "content_ready" },
  ];
  for (const data of bad) assert.equal(parseFromBridge(data), null, JSON.stringify(data));
});

test("64 个字符的 operation 合规，65 个不合规", () => {
  assert.notEqual(parseFromBridge({ channel: "xpie", type: "seen", operation: "a".repeat(64) }), null);
  assert.equal(parseFromBridge({ channel: "xpie", type: "seen", operation: "a".repeat(65) }), null);
});

test("isContentReady", () => {
  assert.equal(isContentReady({ channel: "xpie", type: "content_ready" }), true);
  assert.equal(isContentReady({ channel: "other", type: "content_ready" }), false);
  assert.equal(isContentReady(null), false);
});

test("response 消息：合规时只保留约定字段", () => {
  const body = '{"data":{}}';
  assert.deepEqual(
    parseFromBridge({ channel: "xpie", type: "response", operation: "HomeTimeline", status: 200, size: body.length, body, extra: 1 }),
    { channel: "xpie", type: "response", operation: "HomeTimeline", status: 200, size: body.length, body },
  );
});

test("response 消息：超过上限时 body 为 null 才合规", () => {
  const big = MAX_RESPONSE_CHARS + 1;
  assert.notEqual(
    parseFromBridge({ channel: "xpie", type: "response", operation: "TweetDetail", status: 200, size: big, body: null }),
    null,
  );
  assert.equal(parseFromBridge({ channel: "xpie", type: "response", operation: "TweetDetail", status: 200, size: 5, body: null }), null);
});

test("response 消息：不合规时丢弃", () => {
  const ok = { channel: "xpie", type: "response", operation: "HomeTimeline", status: 200, size: 2, body: "{}" };
  const bad: unknown[] = [
    { ...ok, operation: "NotCaptured" },
    { ...ok, operation: "../../HomeTimeline" },
    { ...ok, status: 99 },
    { ...ok, status: 600 },
    { ...ok, status: "200" },
    { ...ok, size: 3 },
    { ...ok, size: -1 },
    { ...ok, body: 42 },
    { ...ok, body: undefined },
    { ...ok, channel: "other" },
  ];
  for (const data of bad) assert.equal(parseFromBridge(data), null, JSON.stringify(data));
});

test("action 消息：只接受登记的写操作；请求体与响应体有上限，可为 null", () => {
  const ok = { channel: "xpie", type: "action", operation: "FavoriteTweet", status: 200, request_body: '{"variables":{}}', body: "{}" };
  assert.deepEqual(parseFromBridge(ok), ok);
  assert.deepEqual(parseFromBridge({ ...ok, request_body: null, body: null, extra: 1 }), { ...ok, request_body: null, body: null });
  for (const bad of [
    { ...ok, operation: "HomeTimeline" },
    { ...ok, operation: "Follow" },
    { ...ok, status: 99 },
    { ...ok, request_body: 1 },
    { ...ok, request_body: "x".repeat(MAX_REQUEST_BODY_CHARS + 1) },
    { ...ok, body: "x".repeat(MAX_ACTION_RESPONSE_CHARS + 1) },
  ]) {
    assert.equal(parseFromBridge(bad), null, JSON.stringify(bad).slice(0, 100));
  }
});

test("auth 消息：只接受 Bearer token 格式", () => {
  const ok = { channel: "xpie", type: "auth", bearer: `Bearer ${"A".repeat(40)}%3D` };
  assert.deepEqual(parseFromBridge({ ...ok, extra: 1 }), ok);
  for (const bearer of [undefined, 1, "Basic abc", "Bearer short", `Bearer ${"A".repeat(40)} x`, `Bearer ${"A".repeat(400)}`]) {
    assert.equal(parseFromBridge({ ...ok, bearer }), null, String(bearer));
  }
});

test("translation 消息：请求体与响应体都须是不超过上限的字符串，只保留约定字段", () => {
  const ok = { channel: "xpie", type: "translation", request_body: "{}", body: "{}" };
  assert.deepEqual(parseFromBridge({ ...ok, status: 200 }), ok);
  for (const patch of [{ request_body: null }, { body: null }, { body: 1 }, { request_body: "x".repeat(MAX_REQUEST_BODY_CHARS + 1) }, { body: "x".repeat(MAX_ACTION_RESPONSE_CHARS + 1) }]) {
    assert.equal(parseFromBridge({ ...ok, ...patch }), null);
  }
});
