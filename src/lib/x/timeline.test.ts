// 构造的响应只用于单元测试解析逻辑；真实响应的解析回归测试见 tests/parsing/。

import { test } from "node:test";
import assert from "node:assert/strict";
import { CAPTURED_OPERATIONS, isCapturedOperation, parseXResponse, toIsoTime } from "./timeline.ts";

function user(id: string, handle: string, newSchema = true) {
  return newSchema
    ? {
        __typename: "User",
        rest_id: id,
        core: { screen_name: handle, name: `Name ${handle}` },
        relationship_counts: { followers: 10, following: 20 },
        legacy: {},
      }
    : { __typename: "User", rest_id: id, legacy: { screen_name: handle, name: `Name ${handle}`, followers_count: 1, friends_count: 2 } };
}

function post(id: string, extra: Record<string, unknown> = {}, legacyExtra: Record<string, unknown> = {}) {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: { user_results: { result: user("100", "author") } },
    legacy: {
      full_text: `text ${id} &amp; &lt;b&gt;`,
      created_at: "Wed Oct 10 20:19:24 +0000 2018",
      conversation_id_str: id,
      user_id_str: "100",
      ...legacyExtra,
    },
    ...extra,
  };
}

function timeline(entries: unknown[]) {
  return JSON.stringify({
    data: {
      home: {
        home_timeline_urt: {
          instructions: [
            {
              type: "TimelineAddEntries",
              entries: entries.map((result, i) => ({
                entryId: `tweet-${i}`,
                content: { itemContent: { tweet_results: { result } } },
              })),
            },
          ],
        },
      },
    },
  });
}

test("toIsoTime", () => {
  assert.equal(toIsoTime("Wed Oct 10 20:19:24 +0000 2018"), "2018-10-10T20:19:24.000Z");
  assert.equal(toIsoTime("not a time"), null);
  assert.equal(toIsoTime(42), null);
});

test("解析帖子的最小字段：作者、正文（还原实体）、时间、Thread 关系", () => {
  const reply = post("2", {}, { in_reply_to_status_id_str: "1", in_reply_to_user_id_str: "100", conversation_id_str: "1" });
  const result = parseXResponse("HomeTimeline", timeline([post("1"), reply]));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.deepEqual(result.posts[0], {
    id: "1",
    author_id: "100",
    author_handle: "author",
    text: "text 1 & <b>",
    lang: null,
    created_at: "2018-10-10T20:19:24.000Z",
    conversation_id: "1",
    in_reply_to_post_id: null,
    in_reply_to_user_id: null,
    quoted_post_id: null,
    retweeted_post_id: null,
    media: [],
    translation: null, article: null,
    links: [],
  });
  assert.equal(result.posts[1]?.in_reply_to_post_id, "1");
  assert.equal(result.posts[1]?.conversation_id, "1");
  assert.deepEqual(result.users, [
    { rest_id: "100", handle: "author", name: "Name author", followers_count: 10, following_count: 20 },
  ]);
});

const translated = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  is_translatable: false,
  grok_translated_post_with_availability: { is_available: true, data: { translation: "译文", source_language: "en", destination_language: "zh", ...data }, ...extra },
});

test("自带的译文：取全文、还原实体、目标语言不分大小写；不看 is_translatable", () => {
  const of = (extra: Record<string, unknown>) => {
    const result = parseXResponse("HomeTimeline", timeline([post("1", extra)]));
    assert.ok(result.status === "ok" && result.posts[0]?.text === "text 1 & <b>");
    return result.posts[0].translation;
  };
  assert.deepEqual(of(translated({ translation: " 甲 &amp; 乙\n&amp;lt;", preview_translation: "节选" })), { text: " 甲 & 乙\n&lt;", target: "zh-Hans", source_lang: "en" });
  assert.equal(of(translated({ destination_language: "ZH-Hant" }))?.target, "zh-Hant");
  assert.equal(of(translated({ destination_language: "en" }))?.target, "en");
  for (const destination of ["ja", "zh-CN", "constructor", "", 5, null]) assert.equal(of(translated({ destination_language: destination })), null, String(destination));
  assert.equal(of(translated({}, { is_available: "true" })), null);
  assert.equal(of({ is_translatable: true }), null);
  // 上限按还原之后的长度算。
  assert.equal(of(translated({ translation: "&amp;".repeat(50000) }))?.text.length, 50000);
  assert.equal(of(translated({ translation: "&amp;".repeat(50001) })), null);
});

test("同一条帖子在响应中出现几次：哪一处带译文都能取到", () => {
  for (const both of [[post("1"), post("1", translated({}))], [post("1", translated({})), post("1")]]) {
    const result = parseXResponse("HomeTimeline", timeline(both));
    assert.deepEqual(result.status === "ok" && result.posts.map((p) => p.translation?.text), ["译文"]);
  }
});

test("长帖用 note_tweet 的全文", () => {
  const long = post("3", { note_tweet: { note_tweet_results: { result: { text: "完整的长文 & 不转义" } } } });
  const result = parseXResponse("HomeTimeline", timeline([long]));
  assert.equal(result.status === "ok" && result.posts[0]?.text, "完整的长文 & 不转义");
});

test("Quote、Repost 与 TweetWithVisibilityResults 包装", () => {
  const quoted = post("10");
  const quoting = post("11", { quoted_status_result: { result: quoted } });
  const original = post("20");
  const repost = post("21", {}, { retweeted_status_result: { result: { __typename: "TweetWithVisibilityResults", tweet: original } } });
  const wrapped = { __typename: "TweetWithVisibilityResults", tweet: post("30") };
  const result = parseXResponse("HomeTimeline", timeline([quoting, repost, wrapped]));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  const byId = new Map(result.posts.map((p) => [p.id, p]));
  assert.equal(byId.get("11")?.quoted_post_id, "10");
  assert.equal(byId.get("21")?.retweeted_post_id, "20");
  assert.deepEqual([...byId.keys()].sort(), ["10", "11", "20", "21", "30"]);
  // 条目自身：11、21、30；被引用的 10、被转发的 20 不在条目中。
  assert.deepEqual(result.counts, { entry_posts: 3, non_entry_posts: 2, promoted_entries: 0 });
});

test("媒体类型与视频全部码率", () => {
  const media = [
    { type: "photo", media_url_https: "https://pbs.twimg.com/media/a.jpg" },
    {
      type: "video",
      media_url_https: "https://pbs.twimg.com/ext_tw_video_thumb/b.jpg",
      video_info: {
        variants: [
          { content_type: "application/x-mpegURL", url: "https://video.twimg.com/b.m3u8" },
          { content_type: "video/mp4", bitrate: 832000, url: "https://video.twimg.com/b_832.mp4" },
          { content_type: "video/mp4", bitrate: 2176000, url: "https://video.twimg.com/b_2176.mp4" },
        ],
      },
    },
    {
      type: "animated_gif",
      media_url_https: "https://pbs.twimg.com/tweet_video_thumb/c.jpg",
      video_info: { variants: [{ content_type: "video/mp4", bitrate: 0, url: "https://video.twimg.com/c.mp4" }] },
    },
    { type: "unknown_kind", media_url_https: "https://pbs.twimg.com/x.jpg" },
  ];
  const result = parseXResponse("HomeTimeline", timeline([post("5", {}, { extended_entities: { media } })]));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  const parsed = result.posts[0]?.media ?? [];
  assert.deepEqual(parsed.map((m) => m.type), ["photo", "video", "animated_gif"]);
  assert.deepEqual(parsed[0]?.variants, []);
  assert.deepEqual(parsed[1]?.variants.map((v) => v.bitrate), [null, 832000, 2176000]);
  assert.deepEqual(parsed[2]?.variants, [{ url: "https://video.twimg.com/c.mp4", content_type: "video/mp4", bitrate: 0 }]);
});

test("UserByScreenName：新旧两种用户结构", () => {
  for (const schema of [true, false]) {
    const body = JSON.stringify({ data: { user: { result: user("42", "someone", schema) } } });
    const result = parseXResponse("UserByScreenName", body);
    assert.equal(result.status, "ok");
    if (result.status !== "ok") return;
    assert.equal(result.users[0]?.rest_id, "42");
    assert.equal(result.users[0]?.handle, "someone");
    assert.equal(result.users[0]?.followers_count, schema ? 10 : 1);
    assert.equal(result.users[0]?.following_count, schema ? 20 : 2);
  }
});

test("空时间线是 ok 的空列表", () => {
  const result = parseXResponse("HomeTimeline", timeline([]));
  assert.deepEqual(result, { status: "ok", posts: [], users: [], counts: { entry_posts: 0, non_entry_posts: 0, promoted_entries: 0 }, kinds: [] });
});

test("无法识别的结构返回 unknown，不返回空列表", () => {
  const cases: Array<[Parameters<typeof parseXResponse>[0], string]> = [
    ["HomeTimeline", "not json"],
    ["HomeTimeline", JSON.stringify({ errors: [{ message: "Rate limit exceeded" }] })],
    ["HomeTimeline", JSON.stringify({ data: {} })],
    ["TweetDetail", JSON.stringify({ data: { something_else: { entries: [] } } })],
    ["UserByScreenName", JSON.stringify({ data: { user: {} } })],
    ["UserByScreenName", JSON.stringify([1, 2])],
  ];
  for (const [operation, body] of cases) {
    assert.equal(parseXResponse(operation, body).status, "unknown", `${operation} ${body}`);
  }
});

test("极深的嵌套不会栈溢出", () => {
  let nested: unknown = { instructions: [] };
  for (let i = 0; i < 2_000; i++) nested = { a: nested };
  const body = JSON.stringify({ data: nested });
  assert.equal(parseXResponse("HomeTimeline", body).status, "unknown");
});

test("广告条目与模块中的条目", () => {
  const body = JSON.stringify({
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            entries: [
              { content: { itemContent: { tweet_results: { result: post("1") }, promotedMetadata: { advertiser_results: {} } } } },
              { content: { items: [{ item: { itemContent: { tweet_results: { result: post("2") } } } }] } },
            ],
          },
        ],
      },
    },
  });
  const result = parseXResponse("TweetDetail", body);
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.deepEqual(result.counts, { entry_posts: 2, non_entry_posts: 0, promoted_entries: 1 });
});

test("帖子类条目里一条帖子都认不出时返回 unknown", () => {
  const unrecognized = { __typename: "Tweet", rest_id: "1", legacy_v2: { full_text: "x" } };
  for (const entryId of ["tweet-1", "promoted-tweet-1-abc", "conversationthread-1-tweet-1"]) {
    const body = JSON.stringify({
      data: { instructions: [{ entries: [{ entryId, content: { itemContent: { tweet_results: { result: unrecognized } } } }] }] },
    });
    const result = parseXResponse("UserTweets", body);
    assert.equal(result.status, "unknown", entryId);
  }
  // 模块中的帖子条目（…-tweet-…）与 itemType 为 TimelineTweet 的条目也算帖子类条目。
  const moduleItem = JSON.stringify({
    data: { instructions: [{ entries: [{ entryId: "profile-conversation-1", content: { items: [{ entryId: "profile-conversation-1-tweet-1", item: { itemContent: { tweet_results: { result: unrecognized } } } }] } }] }] },
  });
  assert.equal(parseXResponse("UserRepliesTimeline", moduleItem).status, "unknown");
  const typed = JSON.stringify({
    data: { instructions: [{ entries: [{ entryId: "e1", content: { itemContent: { itemType: "TimelineTweet", tweet_results: { result: unrecognized } } } }] }] },
  });
  assert.equal(parseXResponse("HomeLatestTimeline", typed).status, "unknown");
  // 词段要以 tweet- 开头：retweet-、tweetdeck- 之类不算。
  const lookalike = JSON.stringify({ data: { instructions: [{ entries: [{ entryId: "retweet-1" }, { entryId: "x-tweetdeck-1" }] }] } });
  assert.equal(parseXResponse("HomeTimeline", lookalike).status, "ok");
  // 能认出帖子时照常返回 ok；其他前缀（如 who-to-follow-）的条目不参与判定。
  assert.equal(parseXResponse("HomeTimeline", timeline([post("1")])).status, "ok");
  const other = JSON.stringify({ data: { instructions: [{ entries: [{ entryId: "who-to-follow-1", content: {} }] }] } });
  assert.equal(parseXResponse("HomeTimeline", other).status, "ok");
});

test("响应中出现的内容类型（调试导出补充样本用）", () => {
  const gif = { type: "animated_gif", media_url_https: "https://pbs.twimg.com/c.jpg", video_info: { variants: [] } };
  const video = { type: "video", media_url_https: "https://pbs.twimg.com/b.jpg", video_info: { variants: [] } };
  const posts = [
    post("1", { quoted_status_result: { result: post("2", {}, { extended_entities: { media: [video] } }) } }),
    post("3", {}, { retweeted_status_result: { result: post("4", {}, { extended_entities: { media: [gif] } }) } }),
    post("5", { note_tweet: { note_tweet_results: { result: { text: "长帖" } } } }, { in_reply_to_status_id_str: "1" }),
  ];
  const all = parseXResponse("HomeTimeline", timeline(posts));
  assert.deepEqual(all.status === "ok" && all.kinds, ["retweet", "animated_gif", "video", "long_post", "quote", "reply"]);
  const plain = parseXResponse("HomeTimeline", timeline([post("6"), post("7", { note_tweet: {} })]));
  assert.deepEqual(plain.status === "ok" && plain.kinds, []);
});

test("operation 清单：个人主页、后备的 UserTweets、搜索、书签、列表", () => {
  assert.deepEqual(
    [...CAPTURED_OPERATIONS].sort(),
    ["Bookmarks", "HomeLatestTimeline", "HomeTimeline", "ListLatestTweetsTimeline", "SearchTimeline", "TweetDetail", "TweetResultByRestId", "UserByScreenName", "UserOriginalsTimeline", "UserRepliesTimeline", "UserRepostsTimeline", "UserTweets"],
  );
  for (const other of ["TweetResultsByRestIds", "ListByRestId", "BookmarkFoldersSlice"]) assert.equal(isCapturedOperation(other), false, other);
  // 新 operation 不预设结构：沿用遍历，按同一条规则判定无法识别。
  for (const operation of ["HomeLatestTimeline", "UserOriginalsTimeline", "UserRepliesTimeline", "UserRepostsTimeline"] as const) {
    const body = JSON.stringify({ data: { user: { result: { timeline: { timeline: JSON.parse(timeline([post("8")])).data.home.home_timeline_urt } } } } });
    const result = parseXResponse(operation, body);
    assert.deepEqual(result.status === "ok" && result.posts.map((p) => p.id), ["8"], operation);
    const broken = body.replace('"legacy":{"full_text"', '"legacy_v2":{"full_text"');
    assert.equal(parseXResponse(operation, broken).status, "unknown", operation);
  }
});
