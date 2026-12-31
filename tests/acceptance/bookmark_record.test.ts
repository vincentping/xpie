// 验收测试：把用户自己加书签、取消书签记进互动日志。
// 实现之前显示为 TODO（按 ACTION_TYPES 中有没有 bookmark 判断）。
// 响应内容是构造的，字段名按真实响应。
//   CreateBookmark  请求 variables.tweet_id，成功响应 {"data":{"tweet_bookmark_put":"Done"}}      → bookmark
//   DeleteBookmark  请求 variables.tweet_id，成功响应 {"data":{"tweet_bookmark_delete":"Done"}}   → unbookmark

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as actions from "../../src/lib/x/actions.ts";
import { activeInteractions, buildInteraction, parseInteractions, type Interaction } from "../../src/lib/workspace/interaction_format.ts";
import { acceptInteraction, buildReportInteractions, parseReportInteraction } from "../../src/lib/messaging/interaction_requests.ts";
import { memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import { buildPeople, listPeople } from "../../src/lib/ui/people.ts";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";

const options = (actions.ACTION_TYPES as readonly string[]).includes("bookmark") ? {} : { todo: "待实现" };
const P = "1000000000000000601";
const NOW = new Date("2026-12-23T09:00:00.000Z");
const DONE = { CreateBookmark: '{"data":{"tweet_bookmark_put":"Done"}}', DeleteBookmark: '{"data":{"tweet_bookmark_delete":"Done"}}' };
const request = (id: unknown = P) => JSON.stringify({ variables: { tweet_id: id }, queryId: "test001" });
const parse = (operation: string, body: string, req = request(), status = 200, now = NOW) => actions.parseWriteAction(operation as actions.WriteOperation, status, req, body, now) as { status: string; records?: actions.ActionRecord[] };
const dist = (name: string) => readFileSync(join(import.meta.dirname, "..", "..", "dist", name), "utf8");
const saved = (type: string, minute: number) =>
  buildInteraction({ record_id: `${type}_${P}_${minute}`, type, post_id: P, created_post_id: null, at: `2026-12-23T09:0${minute}:00.000Z` }, { user_id: "1", handle: "example", my_handle: "me", text: null, post_text: "原帖" });

test("加书签、取消书签：X 确认成功才记，时间取看到响应的时间", options, () => {
  for (const [operation, type] of [["CreateBookmark", "bookmark"], ["DeleteBookmark", "unbookmark"]] as const) {
    assert.equal(actions.isWriteOperation(operation), true);
    assert.deepEqual(parse(operation, DONE[operation]), { status: "confirmed", records: [{ record_id: `${type}_${P}_${NOW.getTime()}`, type, post_id: P, created_post_id: null, at: NOW.toISOString() }] });
  }
});

test("没有明确成功的不记", options, () => {
  assert.equal(parse("CreateBookmark", '{"errors":[{"message":"x"}],"data":{"tweet_bookmark_put":"Done"}}').status, "unconfirmed");
  assert.equal(parse("CreateBookmark", '{"data":{}}').status, "unconfirmed");
  assert.equal(parse("CreateBookmark", DONE.DeleteBookmark).status, "unconfirmed", "两种操作的成功字段不混用");
  assert.equal(parse("CreateBookmark", DONE.CreateBookmark, request(), 403).status, "unconfirmed");
  assert.equal(parse("CreateBookmark", DONE.CreateBookmark, request("../1")).status, "unconfirmed");
});

test("从上报到入队：补上对方与原帖开头；网页不能替书签带正文", options, async () => {
  const id = "abcdefghijklmnopabcdefghijklmnop";
  const sender = { id, url: "https://x.com/home", origin: "https://x.com", tab: { id: 1, url: "https://x.com/home" } } as never;
  const [message] = buildReportInteractions(parse("CreateBookmark", DONE.CreateBookmark).records!, null, "me_account");
  const report = parseReportInteraction(message, sender, id);
  assert.notEqual(report, null);
  assert.equal(parseReportInteraction({ ...message, text: "伪造的正文" }, sender, id), null);
  const cache = memoryPostCache();
  cache.map.set(P, { id: P, post: { id: P, text: "原帖正文", author: { rest_id: "1", handle: "example", name: "Example" } }, translation: null, seen_at: 1 } as never);
  const queue = memoryQueueStore();
  await acceptInteraction(report!, { cache, queue, workspaceId: "11111111-1111-4111-8111-111111111111", settings: undefined, now: NOW });
  const { record } = [...queue.map.values()][0]!.request as unknown as { record: Interaction };
  assert.deepEqual([record.type, record.user_id, record.handle, record.my_handle, record.text, record.post_excerpt], ["bookmark", "1", "example", "me_account", null, "原帖正文"]);
});

test("显示：取消的书签不出现；与点赞互不抵消；只加过书签的人也算互动过", options, () => {
  const ids = (...records: Interaction[]) => activeInteractions(records).map((r) => r.record_id);
  assert.deepEqual(ids(saved("bookmark", 1), saved("unbookmark", 2)), []);
  assert.deepEqual(ids(saved("bookmark", 1), saved("unbookmark", 2), saved("bookmark", 3)), [`bookmark_${P}_3`]);
  assert.deepEqual(ids(saved("bookmark", 1), saved("like", 2), saved("unlike", 3)), [`bookmark_${P}_1`]);
  const text = [saved("bookmark", 1), saved("like", 2)].map((r) => JSON.stringify(r) + "\n").join("");
  assert.deepEqual([parseInteractions(text).records.length, parseInteractions(text).bad], [2, 0]);
  assert.deepEqual(listPeople(buildPeople([], [saved("bookmark", 1)]).values(), "interacted", "").map((p) => p.rest_id), ["1"]);
});

test("产品构建读取这两种操作；界面、权限说明与工作空间说明都写明会记录书签", options, () => {
  for (const name of ["CreateBookmark", "DeleteBookmark"]) assert.ok(dist("page_bridge.js").includes(name), name);
  const messages = JSON.parse(dist("_locales/zh_CN/messages.json")) as Record<string, { message: string }>;
  for (const key of ["setupPrivacy", "recordInteractionsHint", "permXWhy"]) assert.match(messages[key]!.message, /点赞、回复、转发、引用和书签/, key);
  assert.equal(messages.actBookmark?.message, "加书签");
  // 不能让人以为加书签就会存素材。
  assert.match(messages.recordInteractionsHint!.message, /加书签.*不会存素材/);
  assert.match(README_TEMPLATE, /bookmark（加书签）、unbookmark（取消书签）/);
});
