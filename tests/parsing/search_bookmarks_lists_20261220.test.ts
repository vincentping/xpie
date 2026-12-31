// 解析回归测试：2026-12-20 的真实响应（已脱敏）——搜索、书签、列表。
// 期望值按响应结构独立提取。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isCapturedOperation, parseXResponse } from "../../src/lib/x/timeline.ts";
import type { CapturedOperation, ParseResult, XPost } from "../../src/lib/x/timeline.ts";
import { withOpaqueEntryIds, withRenamedPostLegacy } from "./fixture_mutations.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const read = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");

type Ok = Extract<ParseResult, { status: "ok" }>;

// 名称加进 CAPTURED_OPERATIONS 之前也能通过类型检查；是否已加入由第一条用例检查。
const parse = (operation: string, body: string): ParseResult => parseXResponse(operation as CapturedOperation, body);

function parseOk(operation: string, path: string): Ok {
  const result = parse(operation, read(path));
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
const sorted = (ns: number[]): string[] => ns.map(P).sort();
const mediaTypes = (post: XPost): string[] => post.media.map((m) => m.type);

const LATEST = "SearchTimeline/20261220_latest.json";
const TOP = "SearchTimeline/20261220_top.json";
const SEARCH_MEDIA = "SearchTimeline/20261220_media.json";
const BOOKMARKS = "Bookmarks/20261220_bookmarks.json";
const LIST = "ListLatestTweetsTimeline/20261220_list.json";

const ALL = [
  ["SearchTimeline", LATEST],
  ["SearchTimeline", TOP],
  ["SearchTimeline", SEARCH_MEDIA],
  ["Bookmarks", BOOKMARKS],
  ["ListLatestTweetsTimeline", LIST],
] as const;

test("清单：搜索、书签、列表已加入；不含帖子或与 TweetDetail 重复的不加入", () => {
  for (const name of ["SearchTimeline", "Bookmarks", "ListLatestTweetsTimeline"]) {
    assert.ok(isCapturedOperation(name), `CAPTURED_OPERATIONS 缺少 ${name}`);
  }
  // 这两个没有帖子。TweetResultByRestId 用于长文，见 article_20261223.test.ts。
  for (const name of ["ListByRestId", "BookmarkFoldersSlice"]) {
    assert.ok(!isCapturedOperation(name), `${name} 不应加入清单`);
  }
});

test("SearchTimeline“最新”：引用、嵌套引用、回复、长帖", () => {
  const result = parseOk("SearchTimeline", LATEST);
  assert.deepEqual(ids(result), sorted([2, 3, 8, 15, 16, 33, 35, 46, 47, 49, 65]));
  assert.equal(result.counts.entry_posts, 6);
  assert.equal(postById(result, P(8)).in_reply_to_post_id, P(12));
  for (const [post, quoted] of [[2, 3], [15, 16], [33, 35], [46, 47], [47, 49]] as const) {
    assert.equal(postById(result, P(post)).quoted_post_id, P(quoted));
  }
  assert.match(postById(result, P(16)).text, /^Long post text/);
  assert.deepEqual(mediaTypes(postById(result, P(33))), ["photo"]);
  const video = postById(result, P(16)).media[0]!;
  assert.equal(video.type, "video");
  assert.equal(video.variants.length, 6);
  assert.equal(postById(result, P(2)).author_handle, "user_1");
  assert.equal(postById(result, P(2)).author_id, "1000000001");
  assert.equal(postById(result, P(2)).lang, "tl");
});

test("SearchTimeline“热门”：游标在单独的 TimelineReplaceEntry 中，帖子照常解析", () => {
  const result = parseOk("SearchTimeline", TOP);
  assert.deepEqual(ids(result), sorted([16, 100, 101, 106, 124, 128, 129, 138, 140, 145, 156]));
  assert.equal(result.counts.entry_posts, 7);
  assert.equal(postById(result, P(124)).in_reply_to_post_id, P(125));
  assert.equal(postById(result, P(140)).quoted_post_id, P(16));
  assert.equal(postById(result, P(101)).quoted_post_id, P(106));
  assert.deepEqual(mediaTypes(postById(result, P(156))), ["photo"]);
});

test("SearchTimeline：GIF、7 张图的轮播、视频；广告条目计数，非帖子条目不影响", () => {
  const result = parseOk("SearchTimeline", SEARCH_MEDIA);
  assert.deepEqual(ids(result), sorted([207, 208, 213, 223, 252, 289]));
  assert.equal(result.counts.promoted_entries, 2);
  const gif = postById(result, P(208));
  assert.deepEqual(mediaTypes(gif), ["animated_gif"]);
  assert.equal(gif.media[0]!.variants.length, 1);
  assert.deepEqual(mediaTypes(postById(result, P(207))), Array(7).fill("photo"));
  assert.deepEqual(mediaTypes(postById(result, P(223))), ["video"]);
});

test("Bookmarks：引用、长帖、6 张图、视频、GIF", () => {
  const result = parseOk("Bookmarks", BOOKMARKS);
  assert.deepEqual(ids(result), sorted([295, 296, 302, 310, 327, 342, 345]));
  assert.equal(result.counts.entry_posts, 6);
  assert.equal(result.counts.non_entry_posts, 1);
  assert.equal(postById(result, P(295)).quoted_post_id, P(296));
  assert.match(postById(result, P(295)).text, /^Long post text/);
  assert.deepEqual(mediaTypes(postById(result, P(302))), Array(6).fill("photo"));
  assert.deepEqual(mediaTypes(postById(result, P(310))), ["video"]);
  assert.deepEqual(mediaTypes(postById(result, P(327))), ["animated_gif"]);
  assert.equal(postById(result, P(345)).author_handle, "user_125");
});

test("ListLatestTweetsTimeline：转发指向原帖，9 张图、转发的引用帖与嵌套引用", () => {
  const result = parseOk("ListLatestTweetsTimeline", LIST);
  assert.deepEqual(ids(result), sorted([386, 388, 396, 397, 400, 402, 418, 419, 420, 460, 461, 464]));
  assert.equal(result.counts.entry_posts, 6);
  for (const [repost, original] of [[386, 388], [400, 402], [418, 420]] as const) {
    assert.equal(postById(result, P(repost)).retweeted_post_id, P(original));
  }
  assert.equal(postById(result, P(388)).in_reply_to_post_id, P(391));
  assert.deepEqual(mediaTypes(postById(result, P(402))), Array(9).fill("photo"));
  assert.equal(postById(result, P(420)).quoted_post_id, P(419));
  assert.equal(postById(result, P(460)).quoted_post_id, P(461));
  assert.equal(postById(result, P(461)).quoted_post_id, P(464));
});

test("结构变化：帖子结构变了时返回无法识别，不返回空列表", () => {
  for (const [operation, path] of ALL) {
    const renamed = withRenamedPostLegacy(read(path));
    assert.equal(parse(operation, renamed).status, "unknown", `${path} 应为无法识别`);
    assert.equal(parse(operation, withOpaqueEntryIds(renamed)).status, "unknown", `${path}（条目命名也变了）应为无法识别`);
  }
});
