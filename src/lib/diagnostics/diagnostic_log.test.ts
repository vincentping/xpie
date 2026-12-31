// 诊断信息的收集：事件最多 200 条、存之前去掉 ID；计数来自校验过的上报，限制频率。隐私检查见 tests/acceptance/diagnostics_privacy.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_EVENTS, createDiagnosticLog, memoryEventStore } from "./diagnostic_log.ts";
import { createDiagnosticReceiver } from "./listen.ts";
import { createHost } from "../workspace/host.ts";
import { memoryStampStore } from "../workspace/file_stamps.ts";
import { memoryQueueStore } from "../workspace/write_queue.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const X_TAB = { id: EXT, tab: { id: 7 }, url: "https://x.com/home" };
const NOW = new Date("2026-12-20T08:00:00.000Z");
const settle = () => new Promise((r) => setTimeout(r, 5));

function state() {
  return createHost({
    kv: { get: async () => undefined, set: async () => {} },
    queue: memoryQueueStore(),
    stamps: () => memoryStampStore(),
    locks: { request: async () => undefined } as never,
    newId: () => "id",
    now: () => NOW,
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "",
    pageId: "",
  }).state;
}
const ENV = { extension_version: "0.6.0", user_agent: "Mozilla/5.0 (Windows NT 10.0) Chrome/143.0.0.0" };

test("事件：存之前去掉 ID、文件名与异常信息；最多 200 条，旧的先丢", async () => {
  const store = memoryEventStore();
  const log = createDiagnosticLog({ store, now: () => NOW });
  log.record("task_held", { path: "materials/x/1870000000000000001/meta.json", error: new DOMException("秘密文件名", "NotFoundError") });
  await settle();
  assert.deepEqual(store.events, [{ at: NOW.toISOString(), code: "task_held", path: "materials/x/{id}/meta.json", error: "NotFoundError" }]);
  for (let i = 0; i < MAX_EVENTS + 5; i++) log.record("media_failed");
  await settle();
  assert.equal(store.events.length, 200);
  assert.ok(store.events.every((e) => e.code === "media_failed"));
});

test("解析返回“未知”：每个 operation 只记一条事件，次数看计数", async () => {
  const store = memoryEventStore();
  const log = createDiagnosticLog({ store, now: () => NOW });
  for (let i = 0; i < 3; i++) log.channel("HomeTimeline", false, 200);
  log.channel("TweetDetail", true, 200);
  await settle();
  assert.deepEqual(store.events.map((e) => e.code), ["capture_unknown"]);
  const report = (await log.report(state(), ENV)) as { channels: Array<Record<string, unknown>> };
  assert.deepEqual(report.channels.map((c) => [c.operation, c.ok, c.unknown]), [["HomeTimeline", 0, 3], ["TweetDetail", 1, 0]]);
});

test("从上报累计：拆成几条的响应只计一次；不合规的不计；同一标签页 10 秒最多 200 条", () => {
  const channels: string[] = [];
  let now = 0;
  const receive = createDiagnosticReceiver(EXT, { channel: (op, ok) => void channels.push(`${op} ${ok}`) }, () => now);
  const none = { count: 0, hosts: {} };
  const ok = { status: "ok", posts: [], users: [], counts: { entry_posts: 0, non_entry_posts: 0, promoted_entries: 0 } };
  const capture = { type: "report_capture", operation: "HomeTimeline", http_status: 200, size: 10, result: ok, dropped_media: none };
  receive(capture, X_TAB);
  receive({ ...capture, size: 0 }, X_TAB);
  receive({ ...capture, result: { status: "unknown", reason: "结构变了" } }, X_TAB);
  receive(capture, { ...X_TAB, url: "https://evil.example/" });
  receive({ type: "report_action", operation: "FavoriteTweet", http_status: 200, result: { status: "unconfirmed", reason: "x" } }, X_TAB);
  assert.deepEqual(channels, ["HomeTimeline true", "HomeTimeline false", "FavoriteTweet false"]);
  for (let i = 0; i < 250; i++) receive(capture, X_TAB);
  assert.equal(channels.length, 199, "size 为 0 的那条也占用次数，但不计数");
  now = 10_001;
  receive(capture, X_TAB);
  assert.equal(channels.length, 200);
});
