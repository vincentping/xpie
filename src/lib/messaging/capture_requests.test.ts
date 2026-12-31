import { test } from "node:test";
import assert from "node:assert/strict";
import type { XPost, XUser } from "../x/timeline.ts";
import {
  MAX_DROPPED_HOSTS,
  MAX_ITEMS_PER_CAPTURE,
  MAX_MEDIA_PER_POST,
  buildCaptureRequests,
  createSampleGate,
  dropInvalidMedia,
  parseReportCapture,
  parseReportAction,
  parseReportSample,
  parseReportListPage,
} from "./capture_requests.ts";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const X_TAB = { id: ID, tab: { id: 1 }, url: "https://x.com/home" };

const POST: XPost = {
  id: "1",
  author_id: "100",
  author_handle: "author",
  text: "<b>正文</b>",
  lang: "zh",
  created_at: "2018-10-10T20:19:24.000Z",
  conversation_id: "1",
  in_reply_to_post_id: null,
  in_reply_to_user_id: null,
  quoted_post_id: null,
  retweeted_post_id: null,
  media: [
    {
      type: "video",
      url: "https://pbs.twimg.com/thumb.jpg",
      variants: [{ url: "https://video.twimg.com/v.mp4", content_type: "video/mp4", bitrate: 832000 }],
    },
  ],
  translation: null,
  article: null,
    links: [],
};
const USER: XUser = { rest_id: "100", handle: "author", name: "Author", followers_count: 1, following_count: 2 };
const COUNTS = { entry_posts: 1, non_entry_posts: 0, promoted_entries: 0 };
const NO_DROPS = { count: 0, hosts: {} };

function capture(result: unknown, extra: Record<string, unknown> = {}) {
  return { type: "report_capture", operation: "HomeTimeline", http_status: 200, size: 10, result, dropped_media: NO_DROPS, ...extra };
}

test("合规的 report_capture 被接受，多余字段不保留", () => {
  const message = capture(
    { status: "ok", posts: [{ ...POST, extra: 1 }], users: [USER], counts: COUNTS },
    { extra: true, dropped_media: { count: 2, hosts: { "ads.example": 1, "(invalid)": 1 } } },
  );
  assert.deepEqual(parseReportCapture(message, X_TAB, ID), {
    type: "report_capture",
    operation: "HomeTimeline",
    http_status: 200,
    size: 10,
    result: { status: "ok", posts: [POST], users: [USER], counts: COUNTS },
    dropped_media: { count: 2, hosts: { "ads.example": 1, "(invalid)": 1 } },
  });
  const unknown = capture({ status: "unknown", reason: "没有 data" });
  assert.equal(parseReportCapture(unknown, X_TAB, ID)?.result.status, "unknown");
});

test("report_capture：发送方不是 x.com 标签页时拒绝", () => {
  const message = capture({ status: "ok", posts: [POST], users: [], counts: COUNTS });
  assert.equal(parseReportCapture(message, { ...X_TAB, tab: undefined }, ID), null);
  assert.equal(parseReportCapture(message, { ...X_TAB, url: "https://evil.example/" }, ID), null);
});

test("report_capture：字段不合规时整条拒绝", () => {
  const withPost = (patch: Partial<Record<keyof XPost, unknown>>) => capture({ status: "ok", posts: [{ ...POST, ...patch }], users: [], counts: COUNTS });
  const media = POST.media[0]!;
  const bad: unknown[] = [
    capture({ status: "ok", posts: [POST], users: [], counts: COUNTS }, { operation: "NotCaptured" }),
    capture({ status: "ok", posts: [POST], users: [], counts: COUNTS }, { http_status: 42 }),
    capture({ status: "maybe" }),
    capture({ status: "unknown", reason: "x".repeat(201) }),
    capture({ status: "ok", posts: "nope", users: [], counts: COUNTS }),
    capture({ status: "ok", posts: Array(MAX_ITEMS_PER_CAPTURE + 1).fill(POST), users: [], counts: COUNTS }),
    capture({ status: "ok", posts: [POST], users: [] }),
    capture({ status: "ok", posts: [POST], users: [], counts: { ...COUNTS, promoted_entries: -1 } }),
    capture({ status: "ok", posts: [POST], users: [], counts: COUNTS }, { dropped_media: undefined }),
    capture({ status: "ok", posts: [POST], users: [], counts: COUNTS }, { dropped_media: { count: 1, hosts: { "<b>evil</b>": 1 } } }),
    capture({ status: "ok", posts: [POST], users: [], counts: COUNTS }, { dropped_media: { count: 1, hosts: { "a.example": 0 } } }),
    withPost({ id: "../../etc" }),
    withPost({ id: 1 }),
    withPost({ author_handle: "bad handle" }),
    withPost({ created_at: "yesterday" }),
    withPost({ text: 5 }),
    withPost({ media: [{ ...media, type: "audio" }] }),
    withPost({ media: [{ ...media, url: "http://pbs.twimg.com/a.jpg" }] }),
    withPost({ media: [{ ...media, url: "https://evil.example/a.jpg" }] }),
    withPost({ media: [{ ...media, variants: [{ url: "https://evil.example/v.mp4", content_type: "video/mp4", bitrate: 1 }] }] }),
    withPost({ media: [{ ...media, variants: [{ url: "https://video.twimg.com/v.mp4", content_type: "<script>", bitrate: 1 }] }] }),
    capture({ status: "ok", posts: [], users: [{ ...USER, followers_count: -1 }], counts: COUNTS }),
    capture({ status: "ok", posts: [], users: [{ ...USER, rest_id: "abc" }], counts: COUNTS }),
  ];
  for (const message of bad) assert.equal(parseReportCapture(message, X_TAB, ID), null, JSON.stringify(message).slice(0, 200));
});

test("report_capture：译文合规时按字段保留，不合规时只丢译文、不丢帖子", () => {
  const T = { text: "译文", target: "zh-Hans", source_lang: "en" };
  const received = (translation: unknown) => {
    const result = parseReportCapture(capture({ status: "ok", posts: [{ ...POST, translation }], users: [], counts: COUNTS }), X_TAB, ID)?.result;
    assert.ok(result?.status === "ok" && result.posts.length === 1, JSON.stringify(translation)?.slice(0, 100));
    assert.deepEqual({ ...result.posts[0], translation: null }, POST);
    return result.posts[0]!.translation;
  };
  assert.deepEqual(received({ ...T, engine: "evil", translated_at: "2020-01-01T00:00:00.000Z" }), T);
  const bad = [undefined, null, "译文", [T], { ...T, text: " \n" }, { ...T, text: 5 }, { ...T, text: "x".repeat(50001) }, { ...T, target: "zh" }, { ...T, target: "ja" }, { ...T, source_lang: "English" }, { ...T, source_lang: "en" + "-abcd".repeat(10) }, { text: "译文" }];
  for (const translation of bad) assert.equal(received(translation), null);
});

test("report_sample：合规时接受，非登记的 operation、内容类型或非文本 body 拒绝", () => {
  const ok = { type: "report_sample", outcome: null, operation: "TweetDetail", http_status: 200, kinds: ["retweet", "animated_gif"], body: "{}" };
  assert.deepEqual(parseReportSample(ok, X_TAB, ID), ok);
  assert.ok(parseReportSample({ ...ok, operation: "Followers" }, X_TAB, ID), "关注列表的原始样本");
  assert.equal(parseReportSample({ ...ok, operation: "TweetResultsByRestIds" }, X_TAB, ID), null);
  assert.equal(parseReportSample({ ...ok, body: { a: 1 } }, X_TAB, ID), null);
  assert.deepEqual(parseReportSample({ ...ok, operation: "UserRepostsTimeline" }, X_TAB, ID)?.operation, "UserRepostsTimeline");
  for (const kinds of [undefined, "retweet", ["poll"], ["video", "video"], ["<b>"]]) {
    assert.equal(parseReportSample({ ...ok, kinds }, X_TAB, ID), null, JSON.stringify(kinds));
  }
  assert.equal(parseReportSample(ok, { ...X_TAB, id: "other" }, ID), null);
});

test("非登记的请求类型被拒绝", () => {
  for (const type of ["download", "write_file", "eval", "report_seen"]) {
    const message = { type, operation: "HomeTimeline", http_status: 200, size: 1, body: "{}", result: { status: "ok", posts: [], users: [], counts: COUNTS }, dropped_media: NO_DROPS };
    assert.equal(parseReportCapture(message, X_TAB, ID), null);
    assert.equal(parseReportSample(message, X_TAB, ID), null);
  }
});

test("buildCaptureRequests 按上限拆分，拆出的每条都能通过校验", () => {
  const posts = Array.from({ length: MAX_ITEMS_PER_CAPTURE + 3 }, (_, i) => ({ ...POST, id: String(i + 1) }));
  const dropped = { count: 1, hosts: { "ads.example": 1 } };
  const requests = buildCaptureRequests("TweetDetail", 200, 1234, { status: "ok", posts, users: [USER], counts: COUNTS }, dropped);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests.map((r) => r.size), [1234, 0]);
  assert.deepEqual(requests.map((r) => r.dropped_media.count), [1, 0]);
  assert.deepEqual(requests.map((r) => r.result.status === "ok" && r.result.counts.entry_posts), [1, 0]);
  for (const request of requests) assert.notEqual(parseReportCapture(request, X_TAB, ID), null);
  assert.equal(buildCaptureRequests("HomeTimeline", 200, 0, { status: "ok", posts: [], users: [], counts: COUNTS }).length, 1);
});

test("样本闸门：每个 operation 放行前 2 个，之后只放行含新内容类型的", () => {
  const take = createSampleGate();
  assert.deepEqual(
    [take("HomeTimeline", null, ["video"]), take("HomeTimeline", null, []), take("HomeTimeline", null, ["video"]), take("TweetDetail", null, [])],
    [true, true, false, true],
  );
  assert.equal(take("HomeTimeline", null, ["retweet"]), true);
  assert.equal(take("HomeTimeline", null, ["retweet", "video"]), false);
  // 写操作：成功与未确认各放行前 2 个。
  assert.deepEqual(
    [take("FavoriteTweet", "confirmed", []), take("FavoriteTweet", "confirmed", []), take("FavoriteTweet", "confirmed", [])],
    [true, true, false],
  );
  assert.deepEqual([take("FavoriteTweet", "unconfirmed", []), take("FavoriteTweet", "unconfirmed", []), take("FavoriteTweet", "unconfirmed", [])], [true, true, false]);
});

test("发送前只剔除不合规的媒体，帖子保留，剔除后的请求能通过校验", () => {
  const media = POST.media[0]!;
  const posts: XPost[] = [
    { ...POST, id: "1", media: [{ ...media, url: "https://ads.example/a.jpg" }, media] },
    { ...POST, id: "2", media: [{ ...media, url: "http://pbs.twimg.com/a.jpg" }] },
    {
      ...POST,
      id: "3",
      media: [{ ...media, variants: [{ url: "https://cdn.example/v.mp4", content_type: "video/mp4", bitrate: 1 }] }],
    },
    { ...POST, id: "4", media: Array(MAX_MEDIA_PER_POST + 1).fill(media) },
    { ...POST, id: "5" },
  ];
  const { result, dropped } = dropInvalidMedia({ status: "ok", posts, users: [], counts: COUNTS });
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.deepEqual(result.posts.map((p) => p.media.length), [1, 0, 0, MAX_MEDIA_PER_POST, 1]);
  assert.deepEqual(dropped, { count: 4, hosts: { "ads.example": 1, "(invalid)": 2, "cdn.example": 1 } });
  const [request] = buildCaptureRequests("UserTweets", 200, 10, result, dropped);
  assert.notEqual(parseReportCapture(request, X_TAB, ID), null);
});

test("剔除统计的主机数有上限，超出的计入 (other)", () => {
  const media = POST.media[0]!;
  const many = Array.from({ length: MAX_DROPPED_HOSTS + 5 }, (_, i) => ({ ...POST, id: String(i + 1), media: [{ ...media, url: `https://h${i}.example/a.jpg` }] }));
  const { dropped } = dropInvalidMedia({ status: "ok", posts: many, users: [], counts: COUNTS });
  assert.equal(dropped.count, MAX_DROPPED_HOSTS + 5);
  assert.equal(Object.keys(dropped.hosts).length, MAX_DROPPED_HOSTS + 1);
  assert.equal(dropped.hosts["(other)"], 5);
  const [request] = buildCaptureRequests("UserTweets", 200, 10, { status: "ok", posts: [], users: [], counts: COUNTS }, dropped);
  assert.notEqual(parseReportCapture(request, X_TAB, ID), null);
});

test("unknown 结果不剔除", () => {
  const unknown = { status: "unknown" as const, reason: "x" };
  assert.deepEqual(dropInvalidMedia(unknown), { result: unknown, dropped: { count: 0, hosts: {} } });
});

// —— report_action ——

test("report_action：合规时接受；字段不合规、类型与 record_id 不一致、非登记的 operation 拒绝", () => {
  const record = { record_id: "like_11_1797674400000", type: "like", post_id: "11", created_post_id: null, at: "2026-12-19T10:00:00.000Z" };
  const ok = { type: "report_action", operation: "FavoriteTweet", http_status: 200, result: { status: "confirmed", records: [record] } };
  assert.deepEqual(parseReportAction(ok, X_TAB, ID), ok);
  const unconfirmed = { ...ok, result: { status: "unconfirmed", reason: "响应含 errors" } };
  assert.deepEqual(parseReportAction(unconfirmed, X_TAB, ID), unconfirmed);
  const reply = { ...ok, operation: "CreateTweet", result: { status: "confirmed", records: [{ ...record, type: "reply", record_id: "reply_30", created_post_id: "30" }] } };
  assert.deepEqual(parseReportAction(reply, X_TAB, ID), reply);
  const bad = [
    { ...ok, operation: "HomeTimeline" },
    { ...ok, operation: "Follow" },
    { ...ok, result: { status: "confirmed", records: [{ ...record, type: "follow" }] } },
    { ...ok, result: { status: "confirmed", records: [{ ...record, record_id: "repost_11" }] } },
    { ...ok, result: { status: "confirmed", records: [{ ...record, record_id: "like_../x" }] } },
    { ...ok, result: { status: "confirmed", records: [{ ...record, post_id: "abc" }] } },
    { ...ok, result: { status: "confirmed", records: [{ ...record, at: "yesterday" }] } },
    { ...ok, result: { status: "confirmed", records: Array(5).fill(record) } },
    { ...ok, result: { status: "done" } },
    { ...ok, result: { status: "confirmed", records: [{ ...record, created_post_id: "12" }] } },
    { ...ok, operation: "CreateTweet", result: { status: "confirmed", records: [{ ...record, type: "reply", record_id: "reply_30", created_post_id: null }] } },
    { ...ok, operation: "CreateTweet", result: { status: "confirmed", records: [{ ...record, type: "reply", record_id: "reply_30", created_post_id: "31" }] } },
  ];
  for (const message of bad) assert.equal(parseReportAction(message, X_TAB, ID), null, JSON.stringify(message));
  assert.equal(parseReportAction(ok, { ...X_TAB, id: "other" }, ID), null);
});

test("report_sample：写操作的样本必须标明成功或未确认，时间线样本不能带", () => {
  const sample = { type: "report_sample", operation: "FavoriteTweet", outcome: "confirmed", http_status: 200, kinds: [], body: "{}" };
  assert.deepEqual(parseReportSample(sample, X_TAB, ID), sample);
  assert.equal(parseReportSample({ ...sample, outcome: null }, X_TAB, ID), null);
  assert.equal(parseReportSample({ ...sample, operation: "HomeTimeline" }, X_TAB, ID), null);
});

test("report_list_page：合规时接受；非 x.com 标签页、非列表 operation、过长游标、坏用户拒绝", () => {
  const user = { rest_id: "7", handle: "someone", name: null, followers_count: null, following_count: null };
  const ok = { type: "report_list_page", operation: "Following", http_status: 200, user_id: "100", cursor: null, result: { status: "ok", users: [user], next_cursor: "c1" } };
  const parsed = parseReportListPage({ ...ok, extra: 1 }, X_TAB, ID);
  assert.deepEqual(parsed, ok);
  assert.deepEqual(parseReportListPage({ ...ok, result: { status: "unknown", reason: "结构变了" } }, X_TAB, ID)?.result, { status: "unknown", reason: "结构变了" });
  assert.equal(parseReportListPage(ok, { id: ID, url: "chrome-extension://x/manager.html" }, ID), null);
  assert.equal(parseReportListPage({ ...ok, operation: "BlueVerifiedFollowers" }, X_TAB, ID), null);
  assert.equal(parseReportListPage({ ...ok, cursor: "c".repeat(201) }, X_TAB, ID), null);
  assert.equal(parseReportListPage({ ...ok, user_id: "abc" }, X_TAB, ID), null);
  assert.equal(parseReportListPage({ ...ok, result: { status: "ok", users: [{ rest_id: "x" }], next_cursor: null } }, X_TAB, ID), null);
});
