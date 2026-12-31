// 构造的请求与响应只用于单元测试；真实响应的测试见 tests/parsing/。

import { test } from "node:test";
import assert from "node:assert/strict";
import { isWriteOperation, parseCreatedPost, parseWriteAction } from "./actions.ts";

const NOW = new Date("2026-12-19T10:00:00.000Z");
const req = (variables: Record<string, unknown>): string => JSON.stringify({ variables, queryId: "q" });
const res = (data: unknown, extra: Record<string, unknown> = {}): string => JSON.stringify({ data, ...extra });

test("isWriteOperation", () => {
  assert.equal(isWriteOperation("FavoriteTweet"), true);
  assert.equal(isWriteOperation("HomeTimeline"), false);
});

test("点赞与取消点赞：Done 才记录，帖子 ID 来自请求", () => {
  const like = parseWriteAction("FavoriteTweet", 200, req({ tweet_id: "11" }), res({ favorite_tweet: "Done" }), NOW);
  assert.deepEqual(like, {
    status: "confirmed",
    records: [{ record_id: "like_11_1797674400000", type: "like", post_id: "11", created_post_id: null, at: "2026-12-19T10:00:00.000Z" }],
  });
  const unlike = parseWriteAction("UnfavoriteTweet", 200, req({ tweet_id: "11" }), res({ unfavorite_tweet: "Done" }), NOW);
  assert.equal(unlike.status === "confirmed" && unlike.records[0]?.type, "unlike");
});

test("转发与取消转发", () => {
  const repost = parseWriteAction(
    "CreateRetweet",
    200,
    req({ tweet_id: "20" }),
    res({ create_retweet: { retweet_results: { result: { rest_id: "21", legacy: {} } } } }),
    NOW,
  );
  assert.deepEqual(repost, {
    status: "confirmed",
    records: [{ record_id: "repost_21", type: "repost", post_id: "20", created_post_id: "21", at: "2026-12-19T10:00:00.000Z" }],
  });
  const unrepost = parseWriteAction(
    "DeleteRetweet",
    200,
    req({ source_tweet_id: "20" }),
    res({ unretweet: { source_tweet_results: { result: { rest_id: "20", legacy: {} } } } }),
    NOW,
  );
  assert.equal(unrepost.status === "confirmed" && unrepost.records[0]?.record_id, "unrepost_20_1797674400000");
});

test("发帖：区分回复与引用；普通发帖确认成功但不产生记录", () => {
  const tweet = (legacy: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    res({
      create_tweet: {
        tweet_results: { result: { rest_id: "30", legacy: { created_at: "Sat Dec 19 09:59:00 +0000 2026", ...legacy }, ...extra } },
      },
    });
  const reply = parseWriteAction("CreateTweet", 200, null, tweet({ in_reply_to_status_id_str: "29" }), NOW);
  assert.deepEqual(reply, {
    status: "confirmed",
    records: [{ record_id: "reply_30", type: "reply", post_id: "29", created_post_id: "30", at: "2026-12-19T09:59:00.000Z" }],
  });
  const quote = parseWriteAction("CreateTweet", 200, null, tweet({}, { quoted_status_result: { result: { rest_id: "28" } } }), NOW);
  assert.deepEqual(quote.status === "confirmed" && quote.records.map((r) => [r.type, r.post_id, r.record_id]), [["quote", "28", "quote_30"]]);
  const both = parseWriteAction("CreateTweet", 200, null, tweet({ in_reply_to_status_id_str: "29", quoted_status_id_str: "28" }), NOW);
  assert.deepEqual(both.status === "confirmed" && both.records.map((r) => r.type), ["reply", "quote"]);
  const wrapped = res({
    create_tweet: { tweet_results: { result: { __typename: "TweetWithVisibilityResults", tweet: { rest_id: "31", legacy: { in_reply_to_status_id_str: "29" } } } } },
  });
  const unwrapped = parseWriteAction("CreateTweet", 200, null, wrapped, NOW);
  assert.equal(unwrapped.status === "confirmed" && unwrapped.records[0]?.record_id, "reply_31");
  assert.deepEqual(parseWriteAction("CreateTweet", 200, null, tweet({}), NOW), { status: "confirmed", records: [] });
});

test("2xx 但含 errors、缺少结果对象、非 2xx、非 JSON：未确认，不记录", () => {
  const cases: Array<[Parameters<typeof parseWriteAction>[0], number, string | null, string]> = [
    ["FavoriteTweet", 200, req({ tweet_id: "11" }), res({ favorite_tweet: "Done" }, { errors: [{ message: "x", code: 139 }] })],
    ["FavoriteTweet", 200, req({ tweet_id: "11" }), JSON.stringify({ errors: [{ message: "Rate limit" }] })],
    ["FavoriteTweet", 200, req({ tweet_id: "11" }), res({})],
    ["FavoriteTweet", 200, req({}), res({ favorite_tweet: "Done" })],
    ["FavoriteTweet", 200, req({ tweet_id: "../1" }), res({ favorite_tweet: "Done" })],
    ["FavoriteTweet", 403, req({ tweet_id: "11" }), res({ favorite_tweet: "Done" })],
    ["CreateRetweet", 200, req({ tweet_id: "20" }), res({ create_retweet: {} })],
    ["DeleteRetweet", 200, req({ source_tweet_id: "20" }), res({ unretweet: {} })],
    ["CreateTweet", 200, null, res({ create_tweet: { tweet_results: {} } })],
    ["CreateTweet", 200, null, "not json"],
  ];
  for (const [operation, status, request, response] of cases) {
    assert.equal(parseWriteAction(operation, status, request, response, NOW).status, "unconfirmed", `${operation} ${status} ${response}`);
  }
});

test("自己写的正文：去掉回复开头自动加的 @ 与引用末尾的短链接；长帖取全文；解码实体", () => {
  const body = (legacy: Record<string, unknown>, extra: Record<string, unknown> = {}): string =>
    res({ create_tweet: { tweet_results: { result: { rest_id: "30", legacy, ...extra } } } });
  assert.deepEqual(parseCreatedPost(body({ full_text: "@someone 你好 &amp; 谢谢", display_text_range: [9, 20], in_reply_to_user_id_str: "9", in_reply_to_screen_name: "someone" })), {
    text: "你好 & 谢谢", reply_user_id: "9", reply_handle: "someone",
  });
  // 范围之前不是自动加的 @ 时不去掉。
  assert.equal(parseCreatedPost(body({ full_text: "Post text", display_text_range: [5, 9] }))?.text, "Post text");
  assert.equal(parseCreatedPost(body({ full_text: "看这个 https://t.co/abc", quoted_status_permalink: { url: "https://t.co/abc" } }))?.text, "看这个");
  assert.equal(parseCreatedPost(body({ full_text: "开头…" }, { note_tweet: { note_tweet_results: { result: { text: "完整的长帖" } } } }))?.text, "完整的长帖");
  assert.equal(parseCreatedPost(res({ create_tweet: {} })), null);
  assert.equal(parseCreatedPost("not json"), null);
});

test("自己写的正文：去掉末尾指向自己的图片、视频的短链接；用户自己写的链接不动", () => {
  const text = (full_text: string, legacy: Record<string, unknown> = {}): string | undefined =>
    parseCreatedPost(res({ create_tweet: { tweet_results: { result: { rest_id: "30", legacy: { full_text, ...legacy } } } } }))?.text;
  const [photo, quoted, own] = ["https://t.co/pic1", "https://t.co/quo1", "https://t.co/own1"];
  const entities = { media: [{ url: photo }], urls: [{ url: own, expanded_url: "https://example.com/" }] };
  const quote = { entities, quoted_status_permalink: { url: quoted } };

  assert.equal(text(`@someone 谢谢 ${photo}`, { entities, display_text_range: [9, 11] }), "谢谢");
  // 引用带图：两个链接的先后不定。
  assert.equal(text(`看这个 ${photo} ${quoted}`, quote), "看这个");
  assert.equal(text(`看这个 ${quoted}\n${photo}`, quote), "看这个");
  // 用户自己写的：在末尾的不动，前面的也就不在末尾；后面有自动加的，只去掉自动加的。
  assert.equal(text(`看 ${own}`, quote), `看 ${own}`);
  assert.equal(text(`看 ${photo} ${own}`, quote), `看 ${photo} ${own}`);
  assert.equal(text(`看 ${own} ${photo}`, quote), `看 ${own}`);
  // 只是开头相同的不算。
  assert.equal(text(`看 ${photo}x`, quote), `看 ${photo}x`);
  // 只有图片。
  assert.equal(text(photo, { entities }), "");
  assert.equal(text(`@someone ${photo}`, { entities, display_text_range: [9, 9] }), "");
  // 字段缺失或结构不对：照原样，不影响这条记录。
  for (const broken of [undefined, null, "x", {}, { media: null }, { media: {} }, { media: [null, 1, {}, { url: 5 }, { url: "" }] }]) {
    assert.equal(text(`看 ${photo}`, { entities: broken }), `看 ${photo}`);
  }
});
