// 解析用户自己的写操作：被动拦截到的请求体与响应体 → 互动记录。纯函数，不发请求。
//
// 以业务结果为准：HTTP 2xx、响应没有 errors、且有明确的成功结果才记录；
// 否则为“未确认”，不记录。各 operation 的成功字段按真实响应确定。

import { decodeEntities } from "./timeline.ts";

export const WRITE_OPERATIONS = ["FavoriteTweet", "UnfavoriteTweet", "CreateTweet", "CreateRetweet", "DeleteRetweet", "CreateBookmark", "DeleteBookmark"] as const;
export type WriteOperation = (typeof WRITE_OPERATIONS)[number];

export function isWriteOperation(value: unknown): value is WriteOperation {
  return typeof value === "string" && (WRITE_OPERATIONS as readonly string[]).includes(value);
}

export const ACTION_TYPES = ["like", "unlike", "reply", "quote", "repost", "unrepost", "bookmark", "unbookmark"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

/**
 * 一条互动记录：
 * - post_id：被互动的帖子（点赞、转发的帖子，回复、引用的对象）；
 * - created_post_id：回复、引用、转发产生的自己的帖子 ID；其他类型为 null；
 * - record_id：回复、引用用新帖的 ID，转发用转发帖的 ID（自然键）；其他类型
 *   没有自然键，用 `类型_帖子ID_时间毫秒`，在记录生成时确定。
 */
export type ActionRecord = { record_id: string; type: ActionType; post_id: string; created_post_id: string | null; at: string };

export type ActionResult =
  | { status: "confirmed"; records: ActionRecord[] }
  | { status: "unconfirmed"; reason: string };

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null;
}

const ID = /^\d{1,25}$/;

function id(value: unknown): string | null {
  return typeof value === "string" && ID.test(value) ? value : null;
}

function parseJson(text: string | null): unknown {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 请求体中的 variables（X 网页的 GraphQL POST 体为 `{"variables":{…},"queryId":…}`）。 */
function variablesOf(requestBody: string | null): Obj {
  const body = obj(parseJson(requestBody));
  return obj(body?.variables) ?? obj(parseJson(typeof body?.variables === "string" ? body.variables : null)) ?? {};
}

/** 帖子包装（TweetWithVisibilityResults 等）里取出帖子对象。 */
function unwrapTweet(value: unknown): Obj | null {
  const result = obj(value);
  if (result === null) return null;
  if (typeof result.rest_id === "string") return result;
  const inner = obj(result.tweet);
  return inner !== null && typeof inner.rest_id === "string" ? inner : null;
}

/** 回复、引用时另带的内容：自己写的正文，以及被回复的人。 */
export type CreatedPost = { text: string; reply_user_id: string | null; reply_handle: string | null };

const LEADING_MENTIONS = /^(?:@[A-Za-z0-9_]+\s+)+$/;

/** X 自动加在正文末尾的短链接：引用时指向原帖的，带图片、视频时指向它的。响应里标明了是哪几条。 */
function autoLinks(legacy: Obj): Set<unknown> {
  const media = obj(legacy.entities)?.media;
  const urls = [obj(legacy.quoted_status_permalink)?.url, ...(Array.isArray(media) ? (media as unknown[]).map((m) => obj(m)?.url) : [])];
  return new Set(urls.filter((url) => typeof url === "string"));
}

/** 去掉末尾属于 urls 的短链接，连同前面的空白；遇到别的就停，不会去掉用户自己写的。 */
function withoutTrailing(text: string, urls: ReadonlySet<unknown>): string {
  let rest = text;
  for (;;) {
    const trimmed = rest.trimEnd();
    const last = /https:\/\/t\.co\/[A-Za-z0-9]+$/.exec(trimmed);
    if (last === null || !urls.has(last[0])) return rest;
    rest = trimmed.slice(0, last.index).trimEnd();
  }
}

/** 从 CreateTweet 的响应取自己写的正文；不是帖子对象时为 null。去掉 X 自动加的内容：回复开头的 @、末尾指向原帖或自己的图片、视频的短链接。 */
export function parseCreatedPost(responseBody: string): CreatedPost | null {
  const tweet = unwrapTweet(obj(obj(obj(obj(parseJson(responseBody))?.data)?.create_tweet)?.tweet_results)?.result);
  const legacy = obj(tweet?.legacy);
  if (tweet === null || legacy === null) return null;
  const long = obj(obj(obj(tweet.note_tweet)?.note_tweet_results)?.result)?.text;
  const full = typeof long === "string" ? long : typeof legacy.full_text === "string" ? decodeEntities(legacy.full_text) : null;
  if (full === null) return null;
  let text = full;
  const start = Array.isArray(legacy.display_text_range) ? (legacy.display_text_range[0] as unknown) : 0;
  if (Number.isSafeInteger(start) && (start as number) > 0) {
    // 位置按字符（码位）计。
    const chars = Array.from(full);
    if (LEADING_MENTIONS.test(chars.slice(0, start as number).join(""))) text = chars.slice(start as number).join("");
  }
  text = withoutTrailing(text, autoLinks(legacy));
  const handle = legacy.in_reply_to_screen_name;
  return { text, reply_user_id: id(legacy.in_reply_to_user_id_str), reply_handle: typeof handle === "string" && handle !== "" ? handle : null };
}

function toIso(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function unconfirmed(reason: string): ActionResult {
  return { status: "unconfirmed", reason };
}

function generated(type: ActionType, postId: string, now: Date): ActionRecord {
  return { record_id: `${type}_${postId}_${now.getTime()}`, type, post_id: postId, created_post_id: null, at: now.toISOString() };
}

/** 只回答“做了”的操作：成功时 data 中这一项是 "Done"，帖子 ID 在请求的 variables.tweet_id 中。 */
const DONE_OPERATIONS = {
  FavoriteTweet: { key: "favorite_tweet", type: "like" },
  UnfavoriteTweet: { key: "unfavorite_tweet", type: "unlike" },
  CreateBookmark: { key: "tweet_bookmark_put", type: "bookmark" },
  DeleteBookmark: { key: "tweet_bookmark_delete", type: "unbookmark" },
} as const;

/** 解析一次写操作。now 是看到响应的时间，用作没有服务端时间的记录的 at。 */
export function parseWriteAction(
  operation: WriteOperation,
  httpStatus: number,
  requestBody: string | null,
  responseBody: string,
  now: Date,
): ActionResult {
  if (httpStatus < 200 || httpStatus > 299) return unconfirmed(`HTTP ${httpStatus}`);
  const json = obj(parseJson(responseBody));
  if (json === null) return unconfirmed("响应不是 JSON 对象");
  if (Array.isArray(json.errors) && json.errors.length > 0) return unconfirmed("响应含 errors");
  const data = obj(json.data);
  if (data === null) return unconfirmed("响应没有 data");
  const variables = variablesOf(requestBody);

  switch (operation) {
    case "FavoriteTweet":
    case "UnfavoriteTweet":
    case "CreateBookmark":
    case "DeleteBookmark": {
      const { key, type } = DONE_OPERATIONS[operation];
      if (data[key] !== "Done") return unconfirmed(`data.${key} 不是 "Done"`);
      const postId = id(variables.tweet_id);
      if (postId === null) return unconfirmed("请求中没有 tweet_id");
      return { status: "confirmed", records: [generated(type, postId, now)] };
    }
    case "CreateRetweet": {
      const retweet = obj(obj(obj(data.create_retweet)?.retweet_results)?.result);
      const retweetId = id(retweet?.rest_id);
      if (retweetId === null) return unconfirmed("没有 data.create_retweet.retweet_results.result.rest_id");
      const postId = id(variables.tweet_id);
      if (postId === null) return unconfirmed("请求中没有 tweet_id");
      return { status: "confirmed", records: [{ record_id: `repost_${retweetId}`, type: "repost", post_id: postId, created_post_id: retweetId, at: now.toISOString() }] };
    }
    case "DeleteRetweet": {
      const source = obj(obj(obj(data.unretweet)?.source_tweet_results)?.result);
      const postId = id(source?.rest_id) ?? null;
      if (postId === null) return unconfirmed("没有 data.unretweet.source_tweet_results.result.rest_id");
      return { status: "confirmed", records: [generated("unrepost", postId, now)] };
    }
    case "CreateTweet": {
      const tweet = unwrapTweet(obj(obj(data.create_tweet)?.tweet_results)?.result);
      const tweetId = id(tweet?.rest_id);
      const legacy = obj(tweet?.legacy);
      if (tweet === null || tweetId === null || legacy === null) return unconfirmed("没有 data.create_tweet.tweet_results.result 帖子对象");
      const at = toIso(legacy.created_at) ?? now.toISOString();
      const records: ActionRecord[] = [];
      const replyTo = id(legacy.in_reply_to_status_id_str);
      if (replyTo !== null) records.push({ record_id: `reply_${tweetId}`, type: "reply", post_id: replyTo, created_post_id: tweetId, at });
      const quoted = id(legacy.quoted_status_id_str) ?? id(unwrapTweet(obj(tweet.quoted_status_result)?.result)?.rest_id);
      if (quoted !== null) records.push({ record_id: `quote_${tweetId}`, type: "quote", post_id: quoted, created_post_id: tweetId, at });
      // 既不是回复也不是引用的普通发帖不是互动，确认成功但不产生记录。
      return { status: "confirmed", records };
    }
  }
}
