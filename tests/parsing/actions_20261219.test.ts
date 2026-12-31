// 解析回归测试：写操作的成功判定与互动记录。
// 成功响应来自 2026-12-19 的真实响应（已脱敏）；文件名带 constructed 的失败响应是按真实成功响应改写的。
// 请求体不在调试导出中（只存响应体），这里按 X 的请求格式构造最小的请求体。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseWriteAction } from "../../src/lib/x/actions.ts";
import type { ActionResult, WriteOperation } from "../../src/lib/x/actions.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const read = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");
const NOW = new Date("2026-12-19T20:00:00.000Z");
const request = (variables: Record<string, unknown>): string => JSON.stringify({ variables, queryId: "constructed" });

type Confirmed = Extract<ActionResult, { status: "confirmed" }>;

function confirmed(operation: WriteOperation, requestBody: string | null, path: string): Confirmed {
  const result = parseWriteAction(operation, 200, requestBody, read(path), NOW);
  assert.equal(result.status, "confirmed", result.status === "unconfirmed" ? result.reason : "");
  return result as Confirmed;
}

/** 回复、引用、转发产生的自己的帖子 ID；其他类型为 null。 */
const createdPostId = (record: object): unknown => (record as Record<string, unknown>).created_post_id;

// ---------- 成功（真实响应） ----------

test("FavoriteTweet / UnfavoriteTweet：帖子 ID 取自请求，时间为记录生成时间", () => {
  for (const [operation, path, type] of [
    ["FavoriteTweet", "FavoriteTweet/20261219_success.json", "like"],
    ["UnfavoriteTweet", "UnfavoriteTweet/20261219_success.json", "unlike"],
  ] as const) {
    const { records } = confirmed(operation, request({ tweet_id: "1000000000000000700" }), path);
    assert.equal(records.length, 1);
    const [record] = records;
    assert.equal(record.type, type);
    assert.equal(record.post_id, "1000000000000000700");
    assert.equal(record.at, NOW.toISOString());
    assert.ok(record.record_id.length > 0);
    assert.equal(createdPostId(record), null, `${type} 的 created_post_id 应为 null`);
  }
});

test("CreateRetweet：record_id 由转发帖 ID 派生，post_id 是原帖，created_post_id 是转发帖", () => {
  const { records } = confirmed("CreateRetweet", request({ tweet_id: "1000000000000000701" }), "CreateRetweet/20261219_success.json");
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.type, "repost");
  assert.equal(record.record_id, "repost_1000000000000000001");
  assert.equal(record.post_id, "1000000000000000701");
  assert.equal(createdPostId(record), "1000000000000000001");
});

test("DeleteRetweet：post_id 取自响应中的原帖", () => {
  const { records } = confirmed("DeleteRetweet", request({ source_tweet_id: "1000000000000000002" }), "DeleteRetweet/20261219_success.json");
  assert.equal(records.length, 1);
  assert.equal(records[0].type, "unrepost");
  assert.equal(records[0].post_id, "1000000000000000002");
  assert.equal(createdPostId(records[0]), null);
});

test("CreateTweet（回复）：post_id 是被回复的帖子，created_post_id 是新帖，时间取自新帖", () => {
  const { records } = confirmed("CreateTweet", null, "CreateTweet/20261219_reply.json");
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.type, "reply");
  assert.equal(record.record_id, "reply_1000000000000000512");
  assert.equal(record.post_id, "1000000000000000508");
  assert.equal(createdPostId(record), "1000000000000000512");
  assert.match(record.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test("CreateTweet（引用）：post_id 是被引用的帖子，created_post_id 是新帖", () => {
  const { records } = confirmed("CreateTweet", null, "CreateTweet/20261219_quote.json");
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.type, "quote");
  assert.equal(record.record_id, "quote_1000000000000000513");
  assert.equal(record.post_id, "1000000000000000514");
  assert.equal(createdPostId(record), "1000000000000000513");
});

test("同一响应解析两次，自然键派生的 record_id 不变", () => {
  const a = confirmed("CreateTweet", null, "CreateTweet/20261219_reply.json");
  const b = parseWriteAction("CreateTweet", 200, null, read("CreateTweet/20261219_reply.json"), new Date("2027-01-01T00:00:00.000Z"));
  assert.equal(b.status, "confirmed");
  assert.equal((b as Confirmed).records[0].record_id, a.records[0].record_id);
});

// ---------- 失败（构造） ----------

test("2xx 但含 errors 时不记录，即使同时带着成功的结果", () => {
  for (const [operation, body, path] of [
    ["FavoriteTweet", request({ tweet_id: "1000000000000000700" }), "FavoriteTweet/20261219_constructed_errors.json"],
    ["CreateRetweet", request({ tweet_id: "1000000000000000701" }), "CreateRetweet/20261219_constructed_errors_with_result.json"],
    ["CreateTweet", null, "CreateTweet/20261219_constructed_errors_empty_result.json"],
    ["CreateTweet", null, "CreateTweet/20261219_constructed_reply_with_errors.json"],
  ] as const) {
    const result = parseWriteAction(operation, 200, body, read(path), NOW);
    assert.equal(result.status, "unconfirmed", path);
  }
});

test("2xx、没有 errors，但缺少成功结果对象时不记录", () => {
  const result = parseWriteAction("DeleteRetweet", 200, null, read("DeleteRetweet/20261219_constructed_no_source.json"), NOW);
  assert.equal(result.status, "unconfirmed");
});

test("非 2xx 时不记录，即使响应体看起来是成功的", () => {
  const result = parseWriteAction("CreateTweet", 403, null, read("CreateTweet/20261219_reply.json"), NOW);
  assert.equal(result.status, "unconfirmed");
});
