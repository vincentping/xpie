import { test } from "node:test";
import assert from "node:assert/strict";
import { addSample, createCaptureCache } from "../store/capture_cache.ts";
import { buildDebugExport, debugExportFileName } from "./debug_export.ts";

test("导出包含样本（JSON 以对象保存）与统计，不含请求头字段", () => {
  const cache = createCaptureCache();
  const now = new Date("2026-12-19T10:00:00Z");
  addSample(cache, { type: "report_sample", outcome: null, operation: "HomeTimeline", http_status: 200, kinds: ["video"], body: '{"data":{"a":1}}' }, now);
  addSample(cache, { type: "report_sample", outcome: null, operation: "TweetDetail", http_status: 200, kinds: [], body: "not json" }, now);
  const exported = buildDebugExport(cache, { extension_version: "0.1.0", user_agent: "test", now });
  assert.equal(exported.format, "xpie_debug_export");
  const samples = exported.samples as Array<{ body: unknown; size: number; kinds: string[] }>;
  assert.deepEqual(samples[0]?.kinds, ["video"]);
  assert.deepEqual(samples[0]?.body, { data: { a: 1 } });
  assert.equal(samples[1]?.body, "not json");
  assert.equal(samples[1]?.size, 8);
  const text = JSON.stringify(exported).toLowerCase();
  for (const forbidden of ["authorization", "cookie", "ct0", "auth_token", "x-csrf-token"]) assert.ok(!text.includes(forbidden), forbidden);
});

test("文件名", () => {
  assert.match(debugExportFileName(new Date(2026, 11, 19, 8, 5, 3)), /^xpie_debug_20261219_080503\.json$/);
});

test("导出包含网页请求过的 operation 名称与次数，按名称排序", () => {
  const cache = createCaptureCache();
  const seen = new Map([["UserTweets", 2], ["HomeTimeline", 1]]);
  const exported = buildDebugExport(cache, { extension_version: "0.1.0", user_agent: "test", now: new Date(), seen });
  assert.deepEqual(Object.entries(exported.seen_operations as object), [["HomeTimeline", 1], ["UserTweets", 2]]);
});
