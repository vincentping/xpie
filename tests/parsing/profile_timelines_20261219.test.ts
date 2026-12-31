// 解析回归测试：2026-12-19 的真实响应（已脱敏）——个人主页三个标签与首页“正在关注”。
// 期望值按响应结构独立提取。
// user_1（rest_id 100000001）是被浏览的个人主页的账号，已替换为测试值。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXResponse } from "../../src/lib/x/timeline.ts";
import type { CapturedOperation, ParseResult, XPost } from "../../src/lib/x/timeline.ts";
import { withOpaqueEntryIds, withRenamedPostLegacy } from "./fixture_mutations.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const read = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");

type Ok = Extract<ParseResult, { status: "ok" }>;

function parseOk(operation: CapturedOperation, path: string): Ok {
  const result = parseXResponse(operation, read(path));
  assert.equal(result.status, "ok", result.status === "unknown" ? result.reason : "");
  return result as Ok;
}

function postById(result: Ok, id: string): XPost {
  const post = result.posts.find((p) => p.id === id);
  assert.ok(post, `缺少帖子 ${id}`);
  return post;
}

const ids = (result: Ok): string[] => result.posts.map((p) => p.id).sort();
const P = (n: number): string => String(1000000000000000000n + BigInt(n));

const POSTS = "UserOriginalsTimeline/20261219_profile_posts.json";
const REPLIES = "UserRepliesTimeline/20261219_profile_replies.json";
const REPOSTS = "UserRepostsTimeline/20261219_profile_reposts.json";
const END_PAGE = "UserRepostsTimeline/20261219_end_page.json";
const FOLLOWING = "HomeLatestTimeline/20261219_following.json";

test("UserOriginalsTimeline（个人主页“帖子”）：帖子与会话模块中的回复", () => {
  const result = parseOk("UserOriginalsTimeline", POSTS);
  assert.deepEqual(ids(result), [1, 4, 5, 7, 27, 31, 32, 104, 105].map(P));
  const reply = postById(result, P(105));
  assert.equal(reply.author_handle, "user_1");
  assert.equal(reply.in_reply_to_post_id, P(104));
  assert.equal(reply.conversation_id, P(104));
});

test("UserRepliesTimeline（个人主页“回复”）：profile-conversation 模块中的回复与被回复的帖子", () => {
  const result = parseOk("UserRepliesTimeline", REPLIES);
  assert.deepEqual(ids(result), [7, 20, 22, 109, 112, 115, 120, 150, 153, 167, 168].map(P));
  for (const [reply, parent] of [[112, 109], [120, 115], [153, 150], [168, 167]]) {
    const post = postById(result, P(reply));
    assert.equal(post.author_handle, "user_1");
    assert.equal(post.in_reply_to_post_id, P(parent));
    assert.equal(post.conversation_id, P(parent));
  }
});

test("UserRepostsTimeline（个人主页“Reposts”）：转发指向原帖，原帖也被收集", () => {
  const result = parseOk("UserRepostsTimeline", REPOSTS);
  assert.deepEqual(ids(result), [50, 53, 314, 316, 318, 320, 322].map(P));
  for (const [repost, original, originalAuthor] of [
    [314, 316, "10000008"],
    [318, 320, "1000000000000000321"],
    [322, 50, "100000000000000001"],
  ] as const) {
    const post = postById(result, P(repost));
    assert.equal(post.author_handle, "user_1", "转发帖的作者是转发者");
    assert.equal(post.retweeted_post_id, P(original));
    assert.equal(postById(result, P(original)).author_id, originalAuthor);
  }
});

test("UserRepostsTimeline 末页：只有 cursor，是正常的空页", () => {
  const result = parseOk("UserRepostsTimeline", END_PAGE);
  assert.deepEqual(result.posts, []);
});

test("HomeLatestTimeline（首页“正在关注”）：会话模块、转发与回复", () => {
  const result = parseOk("HomeLatestTimeline", FOLLOWING);
  assert.deepEqual(ids(result), [314, 316, 475, 537, 539, 540, 556, 560, 596, 649, 650, 654, 666].map(P));
  assert.equal(postById(result, P(314)).retweeted_post_id, P(316));
  const reply = postById(result, P(539));
  assert.equal(reply.in_reply_to_post_id, P(537));
  assert.equal(reply.conversation_id, P(537));
});

// ---------- “无法识别”的判定 ----------

test("结构变化：个人主页各标签与“正在关注”的帖子结构变了时，返回无法识别", () => {
  // UserRepliesTimeline 的帖子条目是 profile-conversation-<id>-tweet-<id>，不以 tweet- 开头。
  for (const [operation, path] of [
    ["UserOriginalsTimeline", POSTS],
    ["UserRepliesTimeline", REPLIES],
    ["UserRepostsTimeline", REPOSTS],
    ["HomeLatestTimeline", FOLLOWING],
  ] as const) {
    const result = parseXResponse(operation, withRenamedPostLegacy(read(path)));
    assert.equal(result.status, "unknown", `${operation} 应为无法识别`);
  }
});

test("结构变化：条目命名也变了时，按 itemType 为 TimelineTweet 的条目判定", () => {
  // 条目 ID 不再含 tweet 字样，但条目内容仍标明 itemType: TimelineTweet。
  for (const [operation, path] of [
    ["UserRepliesTimeline", REPLIES],
    ["HomeLatestTimeline", FOLLOWING],
  ] as const) {
    const result = parseXResponse(operation, withOpaqueEntryIds(withRenamedPostLegacy(read(path))));
    assert.equal(result.status, "unknown", `${operation} 应为无法识别`);
  }
});

test("条目命名变了、帖子结构没变时，照常解析", () => {
  const result = parseXResponse("UserRepliesTimeline", withOpaqueEntryIds(read(REPLIES)));
  assert.equal(result.status, "ok");
  assert.equal((result as Ok).posts.length, 11);
});
