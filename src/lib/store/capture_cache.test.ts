import { test } from "node:test";
import assert from "node:assert/strict";
import type { ReportCaptureRequest } from "../messaging/capture_requests.ts";
import type { CapturedOperation, ParseResult, XPost } from "../x/timeline.ts";
import { MAX_CACHED_POSTS, addAction, addCapture, addSample, createCaptureCache, missingFields } from "./capture_cache.ts";

const NOW = new Date("2026-12-19T00:00:00Z");
const NO_ENTRIES = { entry_posts: 0, non_entry_posts: 0, promoted_entries: 0 };

function post(id: string, patch: Partial<XPost> = {}): XPost {
  return {
    id,
    author_id: "1",
    author_handle: "a",
    text: "t",
    lang: null,
    created_at: null,
    conversation_id: id,
    in_reply_to_post_id: null,
    in_reply_to_user_id: null,
    quoted_post_id: null,
    retweeted_post_id: null,
    media: [],
    translation: null,
    article: null,
    links: [],
    ...patch,
  };
}

function capture(
  operation: CapturedOperation,
  result: ParseResult,
  extra: Partial<ReportCaptureRequest> = {},
): ReportCaptureRequest {
  return { type: "report_capture", operation, http_status: 200, size: 1, result, dropped_media: { count: 0, hosts: {} }, ...extra };
}

test("按 id 去重并统计；unknown 单独计数；条目统计与剔除累计", () => {
  const cache = createCaptureCache();
  addCapture(
    cache,
    capture("HomeTimeline", { status: "ok", posts: [post("1"), post("2")], users: [], counts: { entry_posts: 1, non_entry_posts: 1, promoted_entries: 1 } }, {
      size: 100,
      dropped_media: { count: 2, hosts: { "ads.example": 1, "(invalid)": 1 } },
    }),
    NOW,
  );
  addCapture(cache, capture("HomeTimeline", { status: "ok", posts: [post("2")], users: [], counts: { entry_posts: 1, non_entry_posts: 0, promoted_entries: 0 } }, { size: 300 }), NOW);
  addCapture(cache, capture("HomeTimeline", { status: "unknown", reason: "响应只有 errors，没有 data" }, { http_status: 429, size: 50 }), NOW);
  assert.deepEqual(cache.stats.get("HomeTimeline"), {
    operation: "HomeTimeline",
    responses: 3,
    unknown: 1,
    last_unknown_reason: "响应只有 errors，没有 data",
    http_errors: 1,
    max_size: 300,
    posts: 3,
    users: 0,
    entry_posts: 2,
    non_entry_posts: 1,
    promoted_entries: 1,
    dropped_media: 2,
    dropped_hosts: { "ads.example": 1, "(invalid)": 1 },
  });
  assert.equal(cache.posts.size, 2);
});

test("超过上限时淘汰最久未更新的帖子", () => {
  const cache = createCaptureCache();
  const posts = Array.from({ length: MAX_CACHED_POSTS + 1 }, (_, i) => post(String(i + 1)));
  addCapture(cache, capture("TweetDetail", { status: "ok", posts, users: [], counts: NO_ENTRIES }), NOW);
  assert.equal(cache.posts.size, MAX_CACHED_POSTS);
  assert.equal(cache.posts.has("1"), false);
});

test("每个 operation 只保留前 2 个样本", () => {
  const cache = createCaptureCache();
  const sample = { type: "report_sample" as const, outcome: null, operation: "UserTweets" as const, http_status: 200, kinds: [], body: "{}" };
  assert.deepEqual([addSample(cache, sample, NOW), addSample(cache, sample, NOW), addSample(cache, sample, NOW)], [true, true, false]);
  assert.equal(addSample(cache, { ...sample, operation: "TweetDetail" }, NOW), true);
});

test("前 2 个之后，含新内容类型的响应另存；类型已在已存样本中的不另存", () => {
  const cache = createCaptureCache();
  const sample = { type: "report_sample" as const, outcome: null, operation: "HomeTimeline" as const, http_status: 200, body: "{}" };
  addSample(cache, { ...sample, kinds: ["video", "quote"] }, NOW);
  addSample(cache, { ...sample, kinds: ["long_post"] }, NOW);
  assert.equal(addSample(cache, { ...sample, kinds: ["video", "long_post"] }, NOW), false);
  assert.equal(addSample(cache, { ...sample, kinds: ["video", "retweet"] }, NOW), true);
  assert.equal(addSample(cache, { ...sample, kinds: ["retweet"] }, NOW), false);
  // 别的 operation 的前 2 页照常保留；它之后的样本也按全部已存样本判断类型。
  const detail = { ...sample, operation: "TweetDetail" as const };
  assert.deepEqual([addSample(cache, { ...detail, kinds: ["reply"] }, NOW), addSample(cache, { ...detail, kinds: [] }, NOW)], [true, true]);
  assert.equal(addSample(cache, { ...detail, kinds: ["reply", "retweet"] }, NOW), false);
  assert.equal(addSample(cache, { ...detail, kinds: ["animated_gif"] }, NOW), true);
  assert.deepEqual(cache.samples.map((s) => s.kinds), [["video", "quote"], ["long_post"], ["video", "retweet"], ["reply"], [], ["animated_gif"]]);
});

test("缺失字段统计", () => {
  const cache = createCaptureCache();
  const video = post("3", { media: [{ type: "video", url: "https://pbs.twimg.com/a.jpg", variants: [] }] });
  addCapture(cache, capture("TweetDetail", { status: "ok", posts: [post("1", { author_handle: null }), video], users: [], counts: NO_ENTRIES }), NOW);
  const missing = missingFields(cache);
  assert.equal(missing["帖子.author_handle"], 1);
  assert.equal(missing["帖子.created_at"], 2);
  assert.equal(missing["视频或 GIF 没有码率"], 1);
});

test("写操作：按 record_id 去重，同一请求只记一次；未确认的不记录", () => {
  const cache = createCaptureCache();
  const record = { record_id: "reply_30", type: "reply" as const, post_id: "29", created_post_id: "30", at: "2026-12-19T09:59:00.000Z" };
  const confirmed = { type: "report_action" as const, operation: "CreateTweet" as const, http_status: 200, result: { status: "confirmed" as const, records: [record] } };
  addAction(cache, confirmed, NOW);
  addAction(cache, confirmed, NOW);
  addAction(cache, { ...confirmed, result: { status: "unconfirmed", reason: "响应含 errors" } }, NOW);
  assert.deepEqual([...cache.actions.keys()], ["reply_30"]);
  assert.deepEqual(cache.actionStats.get("CreateTweet"), {
    operation: "CreateTweet",
    responses: 3,
    confirmed: 2,
    unconfirmed: 1,
    last_unconfirmed_reason: "响应含 errors",
    records: 1,
    duplicates: 1,
  });
});
