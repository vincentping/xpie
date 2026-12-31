// 素材 meta.json、note.json 的内容与路径（契约 §2、§4、§4.1）。
// 两个文件的内容只由本模块生成；写入代码只负责把 formatMaterialJson 的结果写进文件。
// 参数不合规时抛出，不生成不合规的内容。纯函数，不碰文件系统。长文的 article.md 见 article_markdown.ts。

import { colon, t, technical } from "../i18n/index.ts";
import type { XArticle } from "../x/article.ts";

export const MEDIA_STATUSES = ["pending", "downloaded", "on_demand", "failed"] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];
export type MaterialMediaType = "photo" | "video" | "animated_gif";

export const TRANSLATION_TARGETS = ["zh-Hans", "zh-Hant", "en"] as const;
export type TranslationTarget = (typeof TRANSLATION_TARGETS)[number];
/** 译文只来自 X。扩展自己只写这个值；读取时接受任何合规的标识（契约 §8，以后的版本可能写别的）。 */
export const TRANSLATION_ENGINE = "x_grok";

export const MAX_MEDIA = 20;
/** 长文（契约 §4.2）：封面与插图的个数、素材的媒体总数、标题、摘要，以及正文、说明、代码与链接地址合计的字数与块数。 */
export const MAX_ARTICLE_OWN_MEDIA = 80;
export const MAX_ARTICLE_MEDIA = MAX_MEDIA + MAX_ARTICLE_OWN_MEDIA;
export const MAX_ARTICLE_TITLE_CHARS = 1000;
export const MAX_ARTICLE_PREVIEW_CHARS = 2000;
export const MAX_ARTICLE_CHARS = 200_000;
export const MAX_ARTICLE_BLOCKS = 5000;
export const MAX_TEXT_CHARS = 25000;
export const MAX_TRANSLATION_CHARS = 50000;
export const MAX_TAGS = 50;
export const MAX_TAG_CHARS = 50;
export const MAX_NOTE_CHARS = 10000;
/** 正文中短链接的真实网址（契约 §4.3）。 */
export const MAX_LINKS = 100;
export const MAX_LINK_CHARS = 4096;
/** 整串（契约 §4.4）：第一条之后的条数，与素材的媒体总数。 */
export const MAX_THREAD_POSTS = 199;
export const MAX_THREAD_MEDIA = 400;

/** 媒体主机：图片与封面在 pbs，视频与 GIF 的码率在 video。 */
export const PHOTO_HOST = "pbs.twimg.com";
export const VIDEO_HOST = "video.twimg.com";

export type MediaVariant = { url: string; content_type: string; bitrate: number | null };
export type MaterialMediaInput = { type: string; url: string; variants: MediaVariant[] };

/** 正文中的短链接与它的真实网址（契约 §4.3）。 */
export type TextLink = { url: string; expanded_url: string };

/** 被引用的帖子（契约 §4.3）：不含它的媒体，也不含它再引用的帖子。 */
export type QuotedMeta = {
  post_id: string;
  posted_at: string;
  author: { rest_id: string; handle: string | null; name: string | null };
  text: string;
  lang: string | null;
  links?: TextLink[];
  /** 被引用的是长文时才有。 */
  article_title?: string;
};

/** 整串中第一条以外的一条（契约 §4.4）。media 是顶层 media 中的序号。 */
export type ThreadPostMeta = {
  post_id: string;
  posted_at: string;
  text: string;
  lang: string | null;
  quoted_post_id: string | null;
  media: number[];
  reply_prefix?: string;
  links?: TextLink[];
  quoted?: QuotedMeta;
  article_title?: string;
};
export type ThreadMeta = { complete: boolean; posts: ThreadPostMeta[] };

/** 被动缓存中的一条帖子（lib/x/ 的归一化结果加上作者名称与语言）。 */
export type MaterialPostInput = {
  id: string;
  text: string;
  lang: string | null;
  created_at: string | null;
  author: { rest_id: string | null; handle: string | null; name: string | null };
  conversation_id: string | null;
  in_reply_to_post_id: string | null;
  quoted_post_id: string | null;
  media: MaterialMediaInput[];
  /** 长文。旧版本写的缓存与任务没有这个字段。 */
  article?: XArticle | null;
  /** 正文中短链接的真实网址。旧版本写的缓存与任务没有这个字段。 */
  links?: TextLink[];
  /** 被引用的帖子：只在写入任务中有，入队时取自缓存（save_requests.ts）。 */
  quoted?: QuotedMeta | null;
  /** 正文开头由 X 自动加上的“@某人 ”；只在整串中用到。 */
  reply_prefix?: string;
};

export type MetaMedia = { type: MaterialMediaType; url: string; variants: MediaVariant[]; file: string; status: MediaStatus };

/** 只有长文才有（契约 §4.2）。full_text：同一目录中有 article.md。 */
export type ArticleMeta = { id: string; title: string; preview: string; full_text: boolean };

export type Meta = {
  post_id: string;
  url: string;
  posted_at: string;
  saved_at: string;
  author: { rest_id: string; handle: string | null; name: string | null };
  text: string;
  lang: string | null;
  conversation_id: string | null;
  in_reply_to_post_id: string | null;
  quoted_post_id: string | null;
  media: MetaMedia[];
  /** 扩展自己只写 intercept；以后的版本可能写别的（契约 §8）。 */
  source: string;
  article?: ArticleMeta;
  links?: TextLink[];
  quoted?: QuotedMeta;
  /** 只有存了整串才有。 */
  thread?: ThreadMeta;
};

export type Translation = { text: string; target: TranslationTarget; source_lang: string; engine: string; translated_at: string };
/** 从文件读出的 Meta、Note 可能还有不认识的字段（契约 §8），改写时原样保留。 */
export type Note = {
  translation: Translation | null;
  tags: string[];
  note: string;
  /** 整串中其余各条的译文，键是帖子 ID（契约 §4.4）。 */
  thread_translations?: Record<string, Translation>;
};

/** 标识（契约 §8）：engine 等。 */
const IDENTIFIER = /^[a-z0-9_]{1,32}$/;
const DIGITS = /^[0-9]{1,20}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
export const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
/** handle 写进文件名的条件：只含字母、数字、下划线，否则省略这一段。 */
const FILE_HANDLE = /^[A-Za-z0-9_]{1,50}$/;
const FOLDERS: Record<MaterialMediaType, string> = { photo: "images", animated_gif: "gifs", video: "videos" };

export function isPostId(value: unknown): value is string {
  return typeof value === "string" && DIGITS.test(value);
}

/** UTC 时间（契约 §3）：格式合规且是真实存在的时刻。 */
export function isUtcTime(value: unknown): value is string {
  if (typeof value !== "string" || !UTC_TIME.test(value)) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

/** 正文中的链接只限 http、https。 */
export function isHttpUrl(value: unknown): value is string {
  return typeof value === "string" && /^https?:\/\/\S/i.test(value) && URL.canParse(value);
}

const SHORT_LINK = /^https:\/\/t\.co\/[A-Za-z0-9]+$/;

/**
 * 从一组链接中取合规的（契约 §4.3）：在正文中出现、不重复、按第一次出现的顺序。解析、上报、写文件、读文件共用。
 * 不合规的只丢那一项。
 */
export function pickLinks(value: unknown, text: string): TextLink[] {
  const found = new Map<string, { link: TextLink; at: number }>();
  for (const item of Array.isArray(value) ? (value as unknown[]) : []) {
    const { url, expanded_url } = (item ?? {}) as Record<string, unknown>;
    if (typeof url !== "string" || !SHORT_LINK.test(url) || found.has(url) || !isHttpUrl(expanded_url) || expanded_url.length > MAX_LINK_CHARS) continue;
    const at = text.indexOf(url);
    if (at !== -1) found.set(url, { link: { url, expanded_url }, at });
  }
  return [...found.values()]
    .sort((a, b) => a.at - b.at)
    .slice(0, MAX_LINKS)
    .map(({ link }) => link);
}

const REPLY_PREFIX = /^(?:@[A-Za-z0-9_]{1,50} )+$/;

/** 正文开头由 X 自动加上的“@某人 ”（契约 §4.4）：解析、上报、写文件、读文件共用。不合规时为 null。 */
export function checkReplyPrefix(value: unknown, text: string): string | null {
  return typeof value === "string" && REPLY_PREFIX.test(value) && text.startsWith(value) ? value : null;
}

/** 被引用帖子的规则（契约 §4.3）：写与读共用。不合规时为 null；只保留约定的字段。 */
export function checkQuoted(value: unknown): QuotedMeta | null {
  if (typeof value !== "object" || value === null) return null;
  const q = value as Record<string, unknown>;
  const author = (q.author ?? {}) as Record<string, unknown>;
  if (!isPostId(q.post_id) || !isUtcTime(q.posted_at) || !isPostId(author.rest_id)) return null;
  if (typeof q.text !== "string" || q.text.length > MAX_TEXT_CHARS) return null;
  const links = pickLinks(q.links, q.text);
  const title = typeof q.article_title === "string" ? q.article_title.slice(0, MAX_ARTICLE_TITLE_CHARS) : "";
  return {
    post_id: q.post_id,
    posted_at: q.posted_at,
    author: { rest_id: author.rest_id, handle: nonEmptyOrNull(author.handle), name: nonEmptyOrNull(author.name) },
    text: q.text,
    lang: typeof q.lang === "string" && LANG.test(q.lang) ? q.lang : null,
    ...(links.length > 0 ? { links } : {}),
    ...(title.trim() !== "" ? { article_title: title } : {}),
  };
}

/** 缓存中的一条帖子 → 被引用的帖子。缺作者 ID、发帖时间等不能保存时为 null。 */
export function buildQuoted(post: MaterialPostInput): QuotedMeta | null {
  return checkQuoted({ post_id: post.id, posted_at: post.created_at, author: post.author, text: post.text, lang: post.lang, links: post.links, article_title: post.article?.title });
}

/** 补上原来没有的 links 与 quoted（契约 §4.3）；已有的不改。没有可补的时内容不变。 */
export function withLinksAndQuoted(meta: Meta, post: MaterialPostInput): Meta {
  const links = meta.links === undefined ? pickLinks(post.links, meta.text) : [];
  const quoted = meta.quoted === undefined ? checkQuoted(post.quoted) : null;
  return {
    ...meta,
    ...(links.length > 0 ? { links } : {}),
    ...(quoted !== null && quoted.post_id === meta.quoted_post_id ? { quoted } : {}),
  };
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** 帖子的数据不全或不合规，不能保存；cause 是具体原因。 */
export class UnsavableError extends Error {
  constructor(cause: unknown) {
    super(t("postInvalid", colon(technical(errorText(cause)))), { cause });
  }
}

function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function httpsHost(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.hostname : null;
  } catch {
    return null;
  }
}

function digitsOrNull(value: string | null, name: string): string | null {
  must(value === null || isPostId(value), `${name} 应为数字字符串或 null`);
  return value;
}

function nonEmptyOrNull(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** 图片扩展名取自地址（jpg/jpeg → jpg、png、webp）；无法识别时为 null。 */
export function photoExtension(url: string): "jpg" | "png" | "webp" | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  const ext = /\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "jpg";
  if (ext === "png" || ext === "webp") return ext;
  return null;
}

/** 素材目录相对工作空间根目录的路径段。 */
export function materialDir(postId: string): string[] {
  must(isPostId(postId), `帖子 ID 不合规：${JSON.stringify(postId)}`);
  return ["materials", "x", postId];
}

/** 媒体文件相对工作空间根目录的路径（契约 §4.1）。 */
export function mediaPath(type: MaterialMediaType, savedAt: string, handle: string | null, postId: string, index: number, ext: string): string {
  const month = savedAt.slice(0, 7);
  const day = savedAt.slice(0, 10).replaceAll("-", "");
  const who = handle !== null && FILE_HANDLE.test(handle) ? `${handle}_` : "";
  return `media/${FOLDERS[type]}/${month}/${day}_${who}${postId}_${index + 1}.${ext}`;
}

const MEDIA_FILE = /^media\/(?:images|gifs|videos)\/\d{4}-\d{2}\/\d{8}_(?:[A-Za-z0-9_]+_)?(\d{1,20})_\d{1,3}\.(?:jpg|png|webp|mp4)$/;

/** 媒体文件名中的帖子 ID；不是这种路径时为 null。 */
export function mediaPostId(file: string): string | null {
  return MEDIA_FILE.exec(file)?.[1] ?? null;
}

/** 一个媒体的清单项。不合规时抛出。 */
export function buildMedia(item: MaterialMediaInput, index: number, savedAt: string, handle: string | null, postId: string): MetaMedia {
  must(item.type === "photo" || item.type === "video" || item.type === "animated_gif", `媒体类型不合规：${JSON.stringify(item.type)}`);
  const type = item.type;
  must(httpsHost(item.url) === PHOTO_HOST, `媒体地址应为 https://${PHOTO_HOST}/ 下的地址`);
  let variants: MediaVariant[] = [];
  let ext: string;
  if (type === "photo") {
    const photoExt = photoExtension(item.url);
    must(photoExt !== null, "图片扩展名无法识别");
    ext = photoExt;
  } else {
    must(item.variants.length > 0, "视频与 GIF 至少有一个码率");
    variants = item.variants.map((v) => {
      must(httpsHost(v.url) === VIDEO_HOST, `码率地址应为 https://${VIDEO_HOST}/ 下的地址`);
      must(typeof v.content_type === "string" && v.content_type !== "", "码率的 content_type 应为非空字符串");
      must(v.bitrate === null || (Number.isInteger(v.bitrate) && v.bitrate >= 0), "码率应为非负整数或 null");
      return { url: v.url, content_type: v.content_type, bitrate: v.bitrate };
    });
    ext = "mp4";
  }
  return {
    type,
    url: item.url,
    variants,
    file: mediaPath(type, savedAt, handle, postId, index, ext),
    // 图片与 GIF 保存时自动下载；视频按需。
    status: type === "video" ? "on_demand" : "pending",
  };
}

/** 生成 meta.json 的内容（契约 §4.1）。不合规时抛出 UnsavableError，消息可直接显示给用户。 */
export function buildMeta(post: MaterialPostInput, savedAt: string): Meta {
  try {
    return buildMetaUnchecked(post, savedAt);
  } catch (error) {
    throw new UnsavableError(error);
  }
}

function buildMetaUnchecked(post: MaterialPostInput, savedAt: string): Meta {
  must(isPostId(post.id), `帖子 ID 不合规：${JSON.stringify(post.id)}`);
  must(isUtcTime(savedAt), `保存时间不是 UTC 时间：${JSON.stringify(savedAt)}`);
  must(isUtcTime(post.created_at), "缺少发帖时间");
  must(isPostId(post.author.rest_id), "缺少作者 ID");
  must(typeof post.text === "string" && post.text.length <= MAX_TEXT_CHARS, `正文超过 ${MAX_TEXT_CHARS} 字符`);
  must(post.lang === null || LANG.test(post.lang), `语言代码不合规：${JSON.stringify(post.lang)}`);
  must(post.media.length <= MAX_MEDIA, `媒体超过 ${MAX_MEDIA} 个`);
  const handle = nonEmptyOrNull(post.author.handle);
  const base: Meta = {
    post_id: post.id,
    url: `https://x.com/i/status/${post.id}`,
    posted_at: post.created_at,
    saved_at: savedAt,
    author: { rest_id: post.author.rest_id, handle, name: nonEmptyOrNull(post.author.name) },
    text: post.text,
    lang: post.lang,
    conversation_id: digitsOrNull(post.conversation_id, "conversation_id"),
    in_reply_to_post_id: digitsOrNull(post.in_reply_to_post_id, "in_reply_to_post_id"),
    quoted_post_id: digitsOrNull(post.quoted_post_id, "quoted_post_id"),
    media: post.media.map((m, i) => buildMedia(m, i, savedAt, handle, post.id)),
    source: "intercept",
  };
  const meta = withLinksAndQuoted(base, post);
  return post.article ? withArticle(meta, post.article) : meta;
}

/** 写上长文的信息，把 media 中还没有的封面与插图加在末尾（契约 §4.2）。已有媒体的顺序、路径与状态不变。 */
export function withArticle(meta: Meta, article: XArticle): Meta & { article: ArticleMeta } {
  const media = [...meta.media];
  const max = meta.thread === undefined ? MAX_ARTICLE_MEDIA : MAX_THREAD_MEDIA;
  for (const m of article.media) {
    if (media.length < max && !media.some((x) => x.url === m.url)) media.push(buildMedia(m, media.length, meta.saved_at, meta.author.handle, meta.post_id));
  }
  return { ...meta, media, article: { ...meta.article, id: article.id, title: article.title, preview: article.preview, full_text: article.blocks !== null } };
}

/** 序列化：两空格缩进的 JSON，末尾一个 LF（契约 §4.1）。 */
export function formatMaterialJson(value: object): string {
  return JSON.stringify(value, null, 2) + "\n";
}

/** 文件中的译文是否合规（契约 §4.1、§8）：不管不认识的字段，engine 可以是任何合规的标识。 */
function assertTranslation(t: Translation): void {
  must(typeof t === "object" && t !== null, "译文不是对象");
  must(typeof t.text === "string" && t.text !== "" && t.text.length <= MAX_TRANSLATION_CHARS, `译文应为 1–${MAX_TRANSLATION_CHARS} 字符`);
  must((TRANSLATION_TARGETS as readonly string[]).includes(t.target), `译文目标语言不合规：${JSON.stringify(t.target)}`);
  must(typeof t.source_lang === "string" && LANG.test(t.source_lang), `原文语言代码不合规：${JSON.stringify(t.source_lang)}`);
  must(typeof t.engine === "string" && IDENTIFIER.test(t.engine), `翻译引擎不合规：${JSON.stringify(t.engine)}`);
  must(isUtcTime(t.translated_at), `翻译时间不是 UTC 时间：${JSON.stringify(t.translated_at)}`);
}

/** 校验要写入的译文（契约 §4.1 note.json 的 translation），返回只含契约字段的新对象。 */
export function checkTranslation(t: Translation): Translation {
  assertTranslation(t);
  must(t.engine === TRANSLATION_ENGINE, `翻译引擎不合规：${JSON.stringify(t.engine)}`);
  return { text: t.text, target: t.target, source_lang: t.source_lang, engine: t.engine, translated_at: t.translated_at };
}

/**
 * 网页上收藏（或再次收藏）时 note.json 的合并规则（契约 §4、§4.4）。返回 null 表示不用写 note.json。
 * thread：整串中其余各条的译文。都只补没有的，已有的不改。
 */
export function mergeNote(existing: Note | null, translation: Translation | null, thread: ReadonlyMap<string, Translation> = new Map()): Note | null {
  const t = translation === null || (existing !== null && existing.translation !== null) ? null : checkTranslation(translation);
  const old = existing?.thread_translations ?? {};
  const added = [...thread].filter(([id]) => !Object.hasOwn(old, id)).map(([id, one]) => [id, checkTranslation(one)] as const);
  if (t === null && added.length === 0) return null;
  return {
    ...(existing ?? { translation: null, tags: [], note: "" }),
    ...(t === null ? {} : { translation: t }),
    ...(added.length === 0 ? {} : { thread_translations: { ...old, ...Object.fromEntries(added) } }),
  };
}

/** 用户在边栏中编辑的内容：只含要改的字段。 */
export type NotePatch = { tags?: string[]; note?: string };

/** 检查要改的字段（契约 §4.1 的上限）。不合规时抛出，消息可直接显示给用户。 */
export function checkNotePatch(patch: NotePatch): NotePatch {
  const out: NotePatch = {};
  if (patch.tags !== undefined) {
    must(Array.isArray(patch.tags) && patch.tags.every((tag) => typeof tag === "string"), technical("标签格式不对"));
    must(patch.tags.length <= MAX_TAGS, t("tagsTooMany", MAX_TAGS));
    for (const tag of patch.tags) must(tag !== "" && tag === tag.trim() && tag.length <= MAX_TAG_CHARS, t("tagInvalid", MAX_TAG_CHARS));
    must(new Set(patch.tags).size === patch.tags.length, t("tagsRepeated"));
    out.tags = [...patch.tags];
  }
  if (patch.note !== undefined) {
    must(typeof patch.note === "string" && patch.note.length <= MAX_NOTE_CHARS, t("noteTooLong", MAX_NOTE_CHARS));
    out.note = patch.note;
  }
  return out;
}

/** 边栏中编辑标签、备注：只改给出的字段。没有变化时返回 null，不用写。 */
export function editNote(existing: Note | null, patch: NotePatch): Note | null {
  const before: Note = existing ?? { translation: null, tags: [], note: "" };
  const next: Note = { ...before, tags: patch.tags ?? before.tags, note: patch.note ?? before.note };
  return JSON.stringify(next) === JSON.stringify(before) ? null : next;
}

/**
 * 编辑基线：用户开始编辑时看到的、本次要改的字段的值。文件中这些字段已经不是这个值，说明被别人改过，不能覆盖。
 * 用户档案（contacts/）共用。没有文件时按空的标签与备注比较；备注的换行按 \n 比较（输入框会把 \r\n 换成 \n）。
 */
export function noteDiffers(existing: Pick<Note, "tags" | "note"> | null, expected: NotePatch): boolean {
  const now = existing ?? { tags: [], note: "" };
  const lines = (text: string): string => text.replace(/\r\n?/g, "\n");
  if (expected.tags !== undefined && JSON.stringify(now.tags) !== JSON.stringify(expected.tags)) return true;
  return expected.note !== undefined && lines(now.note) !== lines(expected.note);
}

/** 更新第 index 个媒体的下载状态，返回新对象，不修改传入的 meta。 */
export function withMediaStatus<M extends { media: ReadonlyArray<Record<string, unknown>> }>(meta: M, index: number, status: string): M {
  must(Number.isInteger(index) && index >= 0 && index < meta.media.length, `媒体序号越界：${index}`);
  must((MEDIA_STATUSES as readonly string[]).includes(status), `媒体状态不合规：${JSON.stringify(status)}`);
  const next = structuredClone(meta) as M & { media: Array<Record<string, unknown>> };
  next.media[index] = { ...next.media[index], status };
  return next;
}

/** 解析 note.json 的文本，保留不认识的字段；不是合规的对象时抛出（不在不合规的内容上合并）。 */
export function parseNote(text: string): Note {
  const value: unknown = JSON.parse(text);
  must(typeof value === "object" && value !== null && !Array.isArray(value), "note.json 不是对象");
  const v = value as Record<string, unknown>;
  must(Array.isArray(v.tags) && v.tags.every((t) => typeof t === "string"), "note.json 的 tags 不是字符串数组");
  must(typeof v.note === "string", "note.json 的 note 不是字符串");
  if (v.translation !== null) assertTranslation(v.translation as Translation);
  if (v.thread_translations !== undefined) {
    const all = v.thread_translations;
    must(typeof all === "object" && all !== null && !Array.isArray(all), "note.json 的 thread_translations 不是对象");
    for (const one of Object.values(all)) assertTranslation(one as Translation);
  }
  return value as Note;
}

/** 解析 meta.json 的文本，保留不认识的字段；读取方只需要的字段做检查，不合规时抛出。 */
export function parseMeta(text: string, postId: string): Meta {
  const value: unknown = JSON.parse(text);
  must(typeof value === "object" && value !== null && !Array.isArray(value), "meta.json 不是对象");
  const meta = value as Meta;
  must(meta.post_id === postId, `meta.json 的 post_id 与目录名 ${postId} 不一致`);
  must(isUtcTime(meta.saved_at) && isUtcTime(meta.posted_at), "meta.json 的时间不合规");
  must(typeof meta.text === "string", "meta.json 的 text 不是字符串");
  must(typeof meta.author === "object" && meta.author !== null, "meta.json 的 author 不是对象");
  must(Array.isArray(meta.media) && meta.media.length <= (meta.thread !== undefined ? MAX_THREAD_MEDIA : meta.article !== undefined ? MAX_ARTICLE_MEDIA : MAX_MEDIA), "meta.json 的 media 不合规");
  if (meta.article !== undefined) {
    const a = meta.article as ArticleMeta | null;
    must(typeof a === "object" && a !== null && typeof a.title === "string" && typeof a.preview === "string" && typeof a.full_text === "boolean", "meta.json 的 article 不合规");
  }
  if (meta.thread !== undefined) {
    const t = meta.thread as ThreadMeta | null;
    must(typeof t === "object" && t !== null && typeof t.complete === "boolean" && Array.isArray(t.posts) && t.posts.length > 0 && t.posts.length <= MAX_THREAD_POSTS, "meta.json 的 thread 不合规");
    t.posts.forEach((p: ThreadPostMeta | null, i) => {
      must(typeof p === "object" && p !== null && isPostId(p.post_id) && isUtcTime(p.posted_at) && typeof p.text === "string", `thread.posts[${i}] 不合规`);
      must(Array.isArray(p.media) && p.media.every((m) => Number.isInteger(m) && m >= 0 && m < meta.media.length), `thread.posts[${i}].media 不合规`);
    });
  }
  meta.media.forEach((m, i) => {
    must(m.type === "photo" || m.type === "video" || m.type === "animated_gif", `media[${i}].type 不合规`);
    must(typeof m.file === "string" && m.file.startsWith("media/"), `media[${i}].file 不合规`);
    must((MEDIA_STATUSES as readonly string[]).includes(m.status), `media[${i}].status 不合规`);
    must(typeof m.url === "string" && Array.isArray(m.variants), `media[${i}] 的地址不合规`);
  });
  return meta;
}
