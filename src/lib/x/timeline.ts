// 解析被动拦截到的 X GraphQL 响应：帖子与用户的最小字段。纯函数，不发请求。
//
// 不按每个 operation 的固定路径取数据，而是遍历整个响应，收集“像帖子”“像用户”的对象：
// HomeTimeline、TweetDetail、UserTweets 的外层结构不同，但帖子与用户对象的形状相同。
// 结构无法识别时返回 unknown，不返回空列表。

import { LANG, MAX_TRANSLATION_CHARS, TRANSLATION_TARGETS, checkReplyPrefix, pickLinks, type TextLink, type TranslationTarget } from "../workspace/material_format.ts";
import { parseArticle, preferArticle, type XArticle } from "./article.ts";

export type XMediaType = "photo" | "video" | "animated_gif";
export type XMediaVariant = { url: string; content_type: string; bitrate: number | null };
export type XMedia = { type: XMediaType; url: string; variants: XMediaVariant[] };

/** X 给出的译文。 */
export type PostTranslation = { text: string; target: TranslationTarget; source_lang: string };

export type XPost = {
  id: string;
  author_id: string | null;
  author_handle: string | null;
  text: string;
  /** X 标注的语言（`legacy.lang`，如 en、zh、und）；没有时为 null。 */
  lang: string | null;
  created_at: string | null;
  conversation_id: string | null;
  in_reply_to_post_id: string | null;
  in_reply_to_user_id: string | null;
  quoted_post_id: string | null;
  retweeted_post_id: string | null;
  media: XMedia[];
  /** 帖子数据中自带的译文；没有、目标语言不在 TRANSLATION_TARGETS 中或不合规时为 null。 */
  translation: PostTranslation | null;
  /** 长文；不是长文时为 null。 */
  article: XArticle | null;
  /** 正文中短链接的真实网址；没有时为空数组。 */
  links: TextLink[];
  /** 正文开头由 X 自动加上、网页不显示的“@某人 ”；没有时不写这个字段。 */
  reply_prefix?: string;
};

/**
 * 会话模块中的一段串推：作者连续回复自己的各条，不含第一条。
 * more：这一段后面还有没加载的（模块中有 ShowMore 游标）。
 */
export type SelfThread = { conversation_id: string; post_ids: string[]; more: boolean };

export type XUser = {
  rest_id: string;
  handle: string | null;
  name: string | null;
  followers_count: number | null;
  following_count: number | null;
};

/**
 * 时间线条目统计：
 * - entry_posts：时间线条目（`itemContent.tweet_results`，含模块中的条目）自身的帖子；
 * - non_entry_posts：收集到、但不是任何条目自身的帖子（被引用、被转发的原帖等）；
 * - promoted_entries：带 `promotedMetadata` 的条目数（广告）。
 */
export type EntryCounts = { entry_posts: number; non_entry_posts: number; promoted_entries: number };

/** 调试导出按内容类型补充样本时用的类型。 */
export const CONTENT_KINDS = ["retweet", "animated_gif", "video", "long_post", "quote", "reply"] as const;
export type ContentKind = (typeof CONTENT_KINDS)[number];

export function isContentKind(value: unknown): value is ContentKind {
  return typeof value === "string" && (CONTENT_KINDS as readonly string[]).includes(value);
}

export type ParseResult =
  | {
      status: "ok";
      posts: XPost[];
      users: XUser[];
      counts: EntryCounts;
      /** 只有 TweetDetail 中有串推时才有。 */
      threads?: SelfThread[];
      /** 响应中出现的内容类型。只在内容脚本中用来挑样本，不随 report_capture 发送。 */
      kinds?: ContentKind[];
    }
  | { status: "unknown"; reason: string };

/**
 * 能解析的 operation（清单只在这里定义）。X 改名时新名称加入，旧名称保留作后备，
 * 直到确认不再使用。2026-12 实测：个人主页不再请求 UserTweets。
 */
export const CAPTURED_OPERATIONS = [
  "HomeTimeline",
  "HomeLatestTimeline",
  "TweetDetail",
  "UserOriginalsTimeline",
  "UserRepliesTimeline",
  "UserRepostsTimeline",
  "UserTweets",
  "UserByScreenName",
  "SearchTimeline",
  "Bookmarks",
  "ListLatestTweetsTimeline",
  "TweetResultByRestId",
] as const;
export type CapturedOperation = (typeof CAPTURED_OPERATIONS)[number];

export function isCapturedOperation(value: unknown): value is CapturedOperation {
  return typeof value === "string" && (CAPTURED_OPERATIONS as readonly string[]).includes(value);
}

/** 遍历的最大深度；超出部分不再深入（防止异常数据导致栈溢出）。 */
const MAX_DEPTH = 64;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function obj(value: unknown): Obj | null {
  return isObj(value) ? value : null;
}

/** X 的 created_at（如 "Wed Oct 10 20:19:24 +0000 2018"）转为 ISO 8601；无法解析时返回 null。 */
export function toIsoTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

/** legacy.full_text 中 &、<、> 被转义为实体；还原为原文。 */
export function decodeEntities(text: string): string {
  return text.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function isPostObject(value: Obj): boolean {
  const legacy = obj(value.legacy);
  return typeof value.rest_id === "string" && legacy !== null && typeof legacy.full_text === "string";
}

function isUserObject(value: Obj): boolean {
  if (typeof value.rest_id !== "string" || isPostObject(value)) return false;
  if (value.__typename === "User") return true;
  return typeof obj(value.legacy)?.screen_name === "string" || typeof obj(value.core)?.screen_name === "string";
}

/** 帖子包装（TweetWithVisibilityResults 等）里取出帖子对象。 */
function unwrapPost(value: unknown): Obj | null {
  const result = obj(value);
  if (result === null) return null;
  if (isPostObject(result)) return result;
  const inner = obj(result.tweet);
  return inner !== null && isPostObject(inner) ? inner : null;
}

/** 一个 GraphQL 用户对象（含 UserWithVisibilityResults 等包装之外的普通 User）的最小字段；不是用户对象时为 null。 */
export function parseUserObject(value: unknown): XUser | null {
  const user = obj(value);
  return user !== null && isUserObject(user) ? parseUser(user) : null;
}

function parseUser(value: Obj): XUser {
  const legacy = obj(value.legacy) ?? {};
  const core = obj(value.core) ?? {};
  // 2026-12 实测：关注数在 relationship_counts 下；旧结构在 legacy 下。
  const counts = obj(value.relationship_counts) ?? {};
  return {
    rest_id: value.rest_id as string,
    handle: str(core.screen_name) ?? str(legacy.screen_name),
    name: str(core.name) ?? str(legacy.name),
    followers_count: num(counts.followers) ?? num(legacy.followers_count),
    following_count: num(counts.following) ?? num(legacy.friends_count),
  };
}

function parseMedia(legacy: Obj): XMedia[] {
  const entities = obj(legacy.extended_entities) ?? obj(legacy.entities);
  const list = entities?.media;
  if (!Array.isArray(list)) return [];
  const media: XMedia[] = [];
  for (const item of list) {
    if (!isObj(item)) continue;
    const type = item.type;
    if (type !== "photo" && type !== "video" && type !== "animated_gif") continue;
    const url = str(item.media_url_https);
    if (url === null) continue;
    const rawVariants = obj(item.video_info)?.variants;
    const variants: XMediaVariant[] = [];
    if (Array.isArray(rawVariants)) {
      for (const variant of rawVariants) {
        if (!isObj(variant)) continue;
        const variantUrl = str(variant.url);
        const contentType = str(variant.content_type);
        if (variantUrl === null || contentType === null) continue;
        variants.push({ url: variantUrl, content_type: contentType, bitrate: num(variant.bitrate) });
      }
    }
    media.push({ type, url, variants });
  }
  return media;
}

/** 长帖的完整正文与其中的链接（note_tweet）；不是长帖时为 null。 */
function parseNoteTweet(value: Obj): { text: string; urls: unknown } | null {
  const note = obj(obj(obj(value.note_tweet)?.note_tweet_results)?.result);
  const text = str(note?.text);
  return text === null ? null : { text, urls: obj(note?.entity_set)?.urls };
}

/** display_text_range 起点（按码位计）之前的那段，且整段都是“@某人 ”。长帖的完整正文也以它开头时才算。 */
function parseReplyPrefix(legacy: Obj, text: string): string | null {
  const range = legacy.display_text_range;
  const start: unknown = Array.isArray(range) ? range[0] : null;
  if (!Number.isSafeInteger(start) || (start as number) <= 0) return null;
  return checkReplyPrefix(Array.from(legacy.full_text as string).slice(0, start as number).join(""), text);
}

function parsePost(value: Obj): XPost {
  const legacy = obj(value.legacy) ?? {};
  const author = obj(obj(obj(value.core)?.user_results)?.result);
  const authorUser = author !== null && isUserObject(author) ? parseUser(author) : null;
  const note = parseNoteTweet(value);
  const text = note?.text ?? decodeEntities(legacy.full_text as string);
  const quoted = unwrapPost(obj(value.quoted_status_result)?.result);
  const retweeted = unwrapPost(obj(legacy.retweeted_status_result)?.result);
  const replyPrefix = parseReplyPrefix(legacy, text);
  return {
    id: value.rest_id as string,
    author_id: authorUser?.rest_id ?? str(legacy.user_id_str),
    author_handle: authorUser?.handle ?? null,
    text,
    lang: str(legacy.lang),
    created_at: toIsoTime(legacy.created_at),
    conversation_id: str(legacy.conversation_id_str),
    in_reply_to_post_id: str(legacy.in_reply_to_status_id_str),
    in_reply_to_user_id: str(legacy.in_reply_to_user_id_str),
    quoted_post_id: quoted !== null ? (quoted.rest_id as string) : str(legacy.quoted_status_id_str),
    retweeted_post_id: retweeted !== null ? (retweeted.rest_id as string) : null,
    media: parseMedia(legacy),
    translation: parseTranslation(value),
    article: parseArticle(value.article),
    links: pickLinks(note === null ? obj(legacy.entities)?.urls : note.urls, text),
    ...(replyPrefix === null ? {} : { reply_prefix: replyPrefix }),
  };
}

/** 译文正文与目标语言的规则：自带的译文与点击得到的译文（grok_translation.ts）共用。 */
export function checkTranslationText(text: unknown, target: unknown): { text: string; target: TranslationTarget } | null {
  if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TRANSLATION_CHARS) return null;
  if (!(TRANSLATION_TARGETS as readonly unknown[]).includes(target)) return null;
  return { text, target: target as TranslationTarget };
}

export function isSourceLang(value: unknown): value is string {
  return typeof value === "string" && value.length <= 35 && LANG.test(value);
}

/** 译文的规则：解析与 report_capture 的接收方共用。不合规时为 null；只保留约定的字段。 */
export function checkPostTranslation(value: unknown): PostTranslation | null {
  const { text, target, source_lang } = obj(value) ?? {};
  const checked = checkTranslationText(text, target);
  return checked === null || !isSourceLang(source_lang) ? null : { ...checked, source_lang };
}

/** X 的目标语言代码（小写）→ 契约的写法；其他语言的译文不保存。 */
const TARGETS = new Map<string, TranslationTarget>([
  ["zh", "zh-Hans"],
  ["zh-hant", "zh-Hant"],
  ["en", "en"],
]);

export function toTranslationTarget(value: unknown): TranslationTarget | null {
  return TARGETS.get(str(value)?.toLowerCase() ?? "") ?? null;
}

/** 帖子自带的译文。只看 is_available：is_translatable 不能预测有没有译文；preview_translation 只是节选，不用。 */
function parseTranslation(value: Obj): PostTranslation | null {
  const wrapper = obj(value.grok_translated_post_with_availability);
  const data = obj(wrapper?.data);
  if (wrapper?.is_available !== true || data === null) return null;
  const text = str(data.translation);
  return checkPostTranslation({
    text: text === null ? null : decodeEntities(text),
    target: toTranslationTarget(data.destination_language),
    source_lang: data.source_language,
  });
}

type Collected = {
  posts: Map<string, XPost>;
  users: Map<string, XUser>;
  instructions: number;
  entryPostIds: Set<string>;
  promoted: number;
  /** 带 note_tweet 正文（长帖）的帖子 ID。 */
  longPostIds: Set<string>;
  /** 帖子类条目的标记数（见 isPostEntryId 与 itemType，同一条目可能计两次，只用来判断有无）。 */
  postEntries: number;
  /** 会话模块的条目：打开时的 content.items，点“显示回复”后的 moduleItems（TimelineAddToModule）。 */
  modules: unknown[][];
};

/**
 * 帖子类条目：entryId 中有以 `tweet-` 开头的词段（在开头或紧跟 `-`，如 `tweet-`、
 * `promoted-tweet-`、`profile-conversation-<id>-tweet-`），或条目内容的 itemType 为 TimelineTweet。
 * 有这类条目却一条帖子都没识别出来，说明结构变了。
 */
const POST_ENTRY_ID = /(?:^|-)tweet-/;

function walk(value: unknown, depth: number, out: Collected): void {
  if (depth > MAX_DEPTH) return;
  if (Array.isArray(value)) {
    for (const item of value) walk(item, depth + 1, out);
    return;
  }
  if (!isObj(value)) return;
  if (Array.isArray(value.instructions)) out.instructions += 1;
  const items = value.type === "TimelineAddToModule" ? value.moduleItems : typeof value.entryId === "string" ? obj(value.content)?.items : null;
  if (Array.isArray(items)) out.modules.push(items);
  const entryId = value.entryId;
  if (typeof entryId === "string" && POST_ENTRY_ID.test(entryId)) out.postEntries += 1;
  if (value.itemType === "TimelineTweet") out.postEntries += 1;
  const itemContent = obj(value.itemContent);
  if (itemContent !== null) {
    const entryPost = unwrapPost(obj(itemContent.tweet_results)?.result);
    if (entryPost !== null) out.entryPostIds.add(entryPost.rest_id as string);
    if (itemContent.promotedMetadata !== undefined) out.promoted += 1;
  }
  if (isPostObject(value)) {
    const post = parsePost(value);
    const seen = out.posts.get(post.id);
    if (seen === undefined) out.posts.set(post.id, post);
    else {
      // 同一条帖子出现几次时，可能只有一处带译文、只有一处带长文的全文。
      seen.translation ??= post.translation;
      if (seen.article?.blocks == null) seen.article = preferArticle(seen.article, post.article);
    }
    if (parseNoteTweet(value) !== null) out.longPostIds.add(post.id);
  } else if (isUserObject(value)) {
    const user = parseUser(value);
    if (!out.users.has(user.rest_id)) out.users.set(user.rest_id, user);
  }
  for (const key of Object.keys(value)) walk(value[key], depth + 1, out);
}

/** 会话模块中 tweetDisplayType 为 SelfThread 的各条。别人的回复模块也可能有 ShowMore，但不是 SelfThread，不算。 */
function selfThreads(modules: readonly unknown[][], posts: ReadonlyMap<string, XPost>): SelfThread[] {
  const threads: SelfThread[] = [];
  for (const items of modules) {
    let conversation: string | null = null;
    let more = false;
    const ids = new Set<string>();
    for (const item of items) {
      const content = obj(obj(obj(item)?.item)?.itemContent);
      if (content?.cursorType === "ShowMore") more = true;
      if (content?.tweetDisplayType !== "SelfThread") continue;
      const post = posts.get(str(unwrapPost(obj(content.tweet_results)?.result)?.rest_id) ?? "");
      // 有一条的数据读不出来：不能说“后面没有了”。
      if (post === undefined || post.conversation_id === null || (conversation !== null && post.conversation_id !== conversation)) {
        more = true;
        continue;
      }
      conversation = post.conversation_id;
      if (post.id !== conversation) ids.add(post.id);
    }
    if (conversation !== null && ids.size > 0) threads.push({ conversation_id: conversation, post_ids: [...ids], more });
  }
  return threads;
}

function contentKinds(posts: XPost[], longPostIds: ReadonlySet<string>): ContentKind[] {
  const has: Record<ContentKind, boolean> = {
    retweet: posts.some((p) => p.retweeted_post_id !== null),
    animated_gif: posts.some((p) => p.media.some((m) => m.type === "animated_gif")),
    video: posts.some((p) => p.media.some((m) => m.type === "video")),
    long_post: longPostIds.size > 0,
    quote: posts.some((p) => p.quoted_post_id !== null),
    reply: posts.some((p) => p.in_reply_to_post_id !== null),
  };
  return CONTENT_KINDS.filter((kind) => has[kind]);
}

/** 解析一个响应体。operation 决定“能识别”的判定标准。 */
export function parseXResponse(operation: CapturedOperation, body: string): ParseResult {
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return { status: "unknown", reason: "响应不是 JSON" };
  }
  const data = obj(obj(json)?.data);
  if (data === null) {
    const hasErrors = Array.isArray(obj(json)?.errors);
    return { status: "unknown", reason: hasErrors ? "响应只有 errors，没有 data" : "响应没有 data" };
  }

  const out: Collected = { posts: new Map(), users: new Map(), instructions: 0, entryPostIds: new Set(), promoted: 0, postEntries: 0, longPostIds: new Set(), modules: [] };
  walk(data, 0, out);

  if (operation === "UserByScreenName") {
    const result = obj(obj(data.user)?.result);
    if (result === null || !isUserObject(result)) return { status: "unknown", reason: "没有 data.user.result 用户对象" };
  } else if (operation === "TweetResultByRestId") {
    // 单个帖子，没有 instructions（整页加载单帖或长文的网址）。
    const post = unwrapPost(obj(data.tweetResult)?.result);
    if (post === null) return { status: "unknown", reason: "没有 data.tweetResult.result 帖子对象" };
    out.entryPostIds.add(post.rest_id as string);
  } else if (out.instructions === 0) {
    return { status: "unknown", reason: "没有找到 timeline instructions" };
  }
  const posts = [...out.posts.values()];
  if (operation !== "UserByScreenName" && out.postEntries > 0 && posts.length === 0) {
    return { status: "unknown", reason: "有帖子类条目，却没有识别出帖子" };
  }
  const entryPosts = posts.filter((p) => out.entryPostIds.has(p.id)).length;
  const threads = operation === "TweetDetail" ? selfThreads(out.modules, out.posts) : [];
  return {
    status: "ok",
    posts,
    users: [...out.users.values()],
    counts: { entry_posts: entryPosts, non_entry_posts: posts.length - entryPosts, promoted_entries: out.promoted },
    ...(threads.length === 0 ? {} : { threads }),
    kinds: contentKinds(posts, out.longPostIds),
  };
}
