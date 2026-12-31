// 解析回归测试：用 2026-12-19 的真实响应（已脱敏）检查 lib/x/timeline.ts。
// fixtures 由 tests/fixtures/tools/sanitize_x_export.mjs 生成：ID、handle、名称、正文、媒体文件名都已替换，
// 关系（谁引用谁、谁回复谁）与结构保持原样。期望值按响应结构独立提取，不取自被测代码的输出。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXResponse } from "../../src/lib/x/timeline.ts";
import type { CapturedOperation, ParseResult, XPost } from "../../src/lib/x/timeline.ts";
import { withRenamedPostLegacy } from "./fixture_mutations.ts";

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

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

// ---------- HomeTimeline（“为你推荐”，裁剪到覆盖各类内容的条目） ----------

const HOME = "HomeTimeline/20261219_for_you_trimmed.json";

test("HomeTimeline：收集到全部帖子，包括被引用与嵌套引用的帖子", () => {
  const result = parseOk("HomeTimeline", HOME);
  assert.deepEqual(
    result.posts.map((p) => p.id).sort(),
    [
      "1000000000000000003", "1000000000000000006", "1000000000000000010", "1000000000000000016",
      "1000000000000000023", "1000000000000000025", "1000000000000000048", "1000000000000000059",
      "1000000000000000060", "1000000000000000081", "1000000000000000084", "1000000000000000087",
      "1000000000000000118",
    ],
  );
});

test("HomeTimeline：每条帖子都有作者、handle 与 ISO 时间", () => {
  const result = parseOk("HomeTimeline", HOME);
  for (const post of result.posts) {
    assert.ok(post.author_id, `${post.id} 缺作者`);
    assert.match(post.author_handle ?? "", /^user_\d+$/, `${post.id} 缺 handle`);
    assert.match(post.created_at ?? "", ISO, `${post.id} 时间格式`);
  }
  const post = postById(result, "1000000000000000023");
  assert.equal(post.author_id, "1000000001");
  assert.equal(post.author_handle, "user_7");
});

test("HomeTimeline：三层引用链与被引用的回复", () => {
  const result = parseOk("HomeTimeline", HOME);
  assert.equal(postById(result, "1000000000000000081").quoted_post_id, "1000000000000000084");
  assert.equal(postById(result, "1000000000000000084").quoted_post_id, "1000000000000000087");
  // 第三层只在 quotedRefResult 中给出 ID，没有帖子内容。
  assert.equal(postById(result, "1000000000000000087").quoted_post_id, "1000000000000000089");
  assert.equal(postById(result, "1000000000000000059").quoted_post_id, "1000000000000000060");
  const reply = postById(result, "1000000000000000060");
  assert.equal(reply.in_reply_to_post_id, "1000000000000000064");
  assert.equal(reply.conversation_id, "1000000000000000064");
});

test("HomeTimeline：视频的全部码率与多图", () => {
  const result = parseOk("HomeTimeline", HOME);
  const [video] = postById(result, "1000000000000000006").media;
  assert.equal(video.type, "video");
  assert.equal(video.variants.length, 5);
  assert.equal(Math.max(...video.variants.map((v) => v.bitrate ?? 0)), 10368000);
  for (const v of video.variants) assert.equal(new URL(v.url).hostname, "video.twimg.com");
  const photos = postById(result, "1000000000000000048").media;
  assert.deepEqual(photos.map((m) => m.type), ["photo", "photo", "photo", "photo", "photo"]);
  for (const m of photos) assert.equal(new URL(m.url).hostname, "pbs.twimg.com");
});

test("HomeTimeline：长帖正文取自 note_tweet", () => {
  const result = parseOk("HomeTimeline", HOME);
  assert.match(postById(result, "1000000000000000016").text, /^Long post text /);
  assert.equal(postById(result, "1000000000000000003").text, "Post text");
});

test("HomeTimeline：用户的关注数与粉丝数来自 relationship_counts", () => {
  const result = parseOk("HomeTimeline", HOME);
  const user = result.users.find((u) => u.rest_id === "10000002");
  assert.ok(user, "缺少用户 10000002");
  assert.equal(user.handle, "user_3");
  assert.equal(user.followers_count, 1234);
  assert.equal(user.following_count, 56);
  for (const u of result.users) {
    assert.notEqual(u.followers_count, null, `${u.rest_id} 缺粉丝数`);
    assert.notEqual(u.following_count, null, `${u.rest_id} 缺关注数`);
  }
});

// ---------- TweetDetail ----------

test("TweetDetail（带视频的帖子）：主帖、回复与会话中的推广帖子", () => {
  const result = parseOk("TweetDetail", "TweetDetail/20261219_video_post.json");
  assert.deepEqual(
    result.posts.map((p) => p.id).sort(),
    ["1000000000000000020", "1000000000000000158", "1000000000000000164"],
  );
  const reply = postById(result, "1000000000000000158");
  assert.equal(reply.in_reply_to_post_id, "1000000000000000020");
  assert.equal(reply.conversation_id, "1000000000000000020");
  const [video] = postById(result, "1000000000000000020").media;
  assert.equal(video.type, "video");
  assert.equal(video.variants.length, 4);
  assert.equal(Math.max(...video.variants.map((v) => v.bitrate ?? 0)), 2176000);
});

test("TweetDetail（长帖）：正文取自 note_tweet", () => {
  const result = parseOk("TweetDetail", "TweetDetail/20261219_long_post.json");
  assert.deepEqual(result.posts.map((p) => p.id), ["1000000000000000031"]);
  const post = result.posts[0];
  assert.equal(post.author_handle, "user_9");
  assert.match(post.text, /^Long post text /);
});

test("TweetDetail（GIF）：animated_gif 只有一个 mp4 变体，码率为 0", () => {
  // GIF 的 bitrate 是 0，不是 null；它是唯一的变体，必须保留。
  const result = parseOk("TweetDetail", "TweetDetail/20261219_animated_gif.json");
  assert.deepEqual(result.posts.map((p) => p.id).sort(), ["1000000000000000344", "1000000000000000348"]);
  const [gif] = postById(result, "1000000000000000344").media;
  assert.equal(gif.type, "animated_gif");
  assert.equal(gif.variants.length, 1);
  assert.deepEqual(
    { content_type: gif.variants[0].content_type, bitrate: gif.variants[0].bitrate, host: new URL(gif.variants[0].url).hostname },
    { content_type: "video/mp4", bitrate: 0, host: "video.twimg.com" },
  );
  assert.equal(postById(result, "1000000000000000348").in_reply_to_post_id, "1000000000000000344");
});

// ---------- UserByScreenName ----------

test("UserByScreenName：用户的 handle、名称、粉丝数与关注数", () => {
  const result = parseOk("UserByScreenName", "UserByScreenName/20261219_public_account.json");
  assert.deepEqual(result.posts, []);
  const user = result.users.find((u) => u.rest_id === "1000000001");
  assert.ok(user);
  assert.deepEqual(
    { handle: user.handle, name: user.name, followers: user.followers_count, following: user.following_count },
    { handle: "user_7", name: "Name 10", followers: 1234, following: 56 },
  );
});

// ---------- 结构变化（构造，以真实响应为样本） ----------

test("结构变化：有帖子类条目却一条帖子都没识别出来时，返回无法识别", () => {
  // 帖子类条目：entryId 以 tweet-、promoted-tweet-、conversationthread- 开头。
  // 这时返回空的 ok 会被当作“这一页没有帖子”，与“未知不等于空”冲突。
  for (const [operation, path] of [
    ["HomeTimeline", HOME],
    ["TweetDetail", "TweetDetail/20261219_video_post.json"],
  ] as const) {
    const result = parseXResponse(operation, withRenamedPostLegacy(read(path)));
    assert.equal(result.status, "unknown", `${operation} 应为无法识别`);
  }
});

test("结构变化：只有 cursor 条目的时间线是正常的空页", () => {
  const body = JSON.stringify({
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: "TimelineAddEntries",
              entries: [
                { entryId: "cursor-top-1000000000000000001", content: { entryType: "TimelineTimelineCursor", cursorType: "Top" } },
                { entryId: "cursor-bottom-1000000000000000002", content: { entryType: "TimelineTimelineCursor", cursorType: "Bottom" } },
              ],
            },
          ],
        },
      },
    },
  });
  const result = parseXResponse("HomeTimeline", body);
  assert.equal(result.status, "ok");
  assert.deepEqual((result as Ok).posts, []);
});
