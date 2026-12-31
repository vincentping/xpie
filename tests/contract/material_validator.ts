// 素材目录的契约校验器（契约 §1、§2、§4）。
//
// 用法（在仓库根目录）：
//   node tests/contract/material_validator.ts <素材目录>...
// 素材目录即 <工作空间>/materials/x/{post_id}/。目录名用作 post_id 的核对；媒体文件按工作空间根目录
// （素材目录往上三级）下的 meta.json `file` 路径检查（契约 §2、§4.1）。
// 0 字节的媒体文件按不存在处理（中断的下载会留下空文件，契约 §4.1）。
// 不认识的字段、不认识的 source / engine 是警告（契约 §8：以后的版本可能新增）；扩展新建的文件不应有这些警告。
// 退出码：全部没有错误为 0，否则为 1。警告（如下载状态与文件不一致，以文件为准）不影响退出码。

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";

export const MEDIA_TYPES = ["photo", "video", "animated_gif"] as const;
export const MEDIA_STATUSES = ["pending", "downloaded", "on_demand", "failed"] as const;
export const TRANSLATION_TARGETS = ["zh-Hans", "zh-Hant", "en"] as const;
export const TRANSLATION_ENGINES = ["x_grok"] as const;
export const MATERIAL_SOURCES = ["intercept"] as const;
/** X 的多图轮播可以超过 4 张（见过 7 张）；20 是安全上限，不是 X 的规则。 */
export const MAX_MEDIA = 20;
/** 长文素材的媒体上限：帖子的 20 个，加上封面与插图 80 个（§4.2）。 */
export const MAX_ARTICLE_MEDIA = 100;
/** 串推（§4.4）：第一条之后的条数，以及素材的媒体总数。 */
export const MAX_THREAD_POSTS = 199;
export const MAX_THREAD_MEDIA = 400;
export const MAX_ARTICLE_TITLE_CHARS = 1000;
export const MAX_ARTICLE_PREVIEW_CHARS = 2000;
export const MAX_TEXT_CHARS = 25000;
export const MAX_TRANSLATION_CHARS = 50000;
export const MAX_NOTE_CHARS = 10000;
export const MAX_TAGS = 50;
export const MAX_TAG_CHARS = 50;

/** 媒体主机：图片与封面在 pbs，视频与 GIF 的码率在 video。 */
export const PHOTO_HOST = "pbs.twimg.com";
export const VIDEO_HOST = "video.twimg.com";

const META_KEYS = ["author", "conversation_id", "in_reply_to_post_id", "lang", "media", "post_id", "posted_at", "quoted_post_id", "saved_at", "source", "text", "url"];
/** 只有长文才有的可选字段（§4.2）。 */
const ARTICLE_KEYS = ["full_text", "id", "preview", "title"];
/** 可选的 links、quoted（§4.3）。 */
const LINK_KEYS = ["expanded_url", "url"];
const QUOTED_KEYS = ["author", "lang", "post_id", "posted_at", "text"];
/** 可选的 thread（§4.4）。 */
const THREAD_KEYS = ["complete", "posts"];
const THREAD_POST_KEYS = ["lang", "media", "post_id", "posted_at", "quoted_post_id", "text"];
const MAX_LINKS = 100;
const MAX_LINK_CHARS = 4096;
const AUTHOR_KEYS = ["handle", "name", "rest_id"];
const MEDIA_KEYS = ["file", "status", "type", "url", "variants"];
const VARIANT_KEYS = ["bitrate", "content_type", "url"];
const NOTE_KEYS = ["note", "tags", "translation"];
const TRANSLATION_KEYS = ["engine", "source_lang", "target", "text", "translated_at"];

const DIGITS = /^[0-9]{1,20}$/;
/** source、engine 以后可能有的新值（契约 §8）。 */
const IDENTIFIER = /^[a-z0-9_]{1,32}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const PHOTO_EXT = /^media\/images\/\d{4}-\d{2}\/[^/]+\.(jpg|png|webp)$/;
/** handle 写进文件名的条件：只含字母、数字、下划线（X 的 handle 规则），否则省略这一段。 */
const FILE_HANDLE = /^[A-Za-z0-9_]{1,50}$/;
export const MEDIA_FOLDERS: Record<string, string> = { photo: "images", animated_gif: "gifs", video: "videos" };

/**
 * 契约 §4.1：媒体文件相对工作空间根目录的路径。
 * `media/<images|gifs|videos>/<YYYY-MM>/<YYYYMMDD>_<handle>_<post_id>_<序号>.<扩展名>`；
 * 年月日取 saved_at（UTC）；handle 不合规或为 null 时省略 `<handle>_`。扩展名由调用方给出。
 */
export function expectedMediaPath(type: string, savedAt: string, handle: string | null, postId: string, index: number, ext: string): string {
  const month = savedAt.slice(0, 7);
  const day = savedAt.slice(0, 10).replaceAll("-", "");
  const who = handle !== null && FILE_HANDLE.test(handle) ? `${handle}_` : "";
  return `media/${MEDIA_FOLDERS[type]}/${month}/${day}_${who}${postId}_${index + 1}.${ext}`;
}

export type MaterialState = "complete" | "incomplete" | "not_material";
export type MaterialCheck = { errors: string[]; warnings: string[]; state: MaterialState };

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** 必有字段都在。不认识的字段记为警告（契约 §8）。 */
function hasKeys(record: Record<string, unknown>, expected: string[], at: string, warnings: string[]): boolean {
  for (const key of Object.keys(record)) if (!expected.includes(key)) warnings.push(`${at}：不认识的字段 ${key}`);
  return expected.every((key) => Object.hasOwn(record, key));
}

/** 现在的值之外，合规的标识也接受，记为警告（契约 §8）。 */
function isKnownOrIdentifier(value: unknown, known: readonly string[], at: string, warnings: string[]): boolean {
  if (typeof value !== "string" || !IDENTIFIER.test(value)) return false;
  if (!known.includes(value)) warnings.push(`${at}：不认识的值 ${value}`);
  return true;
}

function isUtcTime(value: unknown): value is string {
  return typeof value === "string" && UTC_TIME.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}

function isDigitsOrNull(value: unknown): boolean {
  return value === null || (typeof value === "string" && DIGITS.test(value));
}

function httpsHost(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.hostname : null;
  } catch {
    return null;
  }
}

/** §1 JSON 文件：UTF-8、无 BOM、只用 LF、以 LF 结尾、是一个 JSON 对象。 */
function parseJsonFile(name: string, bytes: Uint8Array, errors: string[]): Record<string, unknown> | null {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) errors.push(`${name}：以 BOM 开头`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    errors.push(`${name}：不是有效的 UTF-8`);
    return null;
  }
  if (text.includes("\r")) errors.push(`${name}：含 CR，换行符只用 LF`);
  if (!text.endsWith("\n")) errors.push(`${name}：没有以 LF 结尾`);
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!isRecord(value)) {
      errors.push(`${name}：不是 JSON 对象`);
      return null;
    }
    return value;
  } catch {
    errors.push(`${name}：不是 JSON`);
    return null;
  }
}

/** 检查 meta.json 的 article（§4.2）：只有长文才有。 */
function checkArticle(article: unknown, errors: string[], warnings: string[]): void {
  if (!isRecord(article)) {
    errors.push("article 应为对象；不是长文时没有这个字段");
    return;
  }
  if (!hasKeys(article, ARTICLE_KEYS, "article", warnings)) errors.push(`article 的字段应为 ${ARTICLE_KEYS.join("、")}`);
  if (typeof article.id !== "string" || !DIGITS.test(article.id)) errors.push(`article.id 不是数字字符串：${JSON.stringify(article.id)}`);
  if (typeof article.title !== "string" || article.title.length > MAX_ARTICLE_TITLE_CHARS) errors.push(`article.title 应为最多 ${MAX_ARTICLE_TITLE_CHARS} 字符的字符串`);
  if (typeof article.preview !== "string" || article.preview.length > MAX_ARTICLE_PREVIEW_CHARS) errors.push(`article.preview 应为最多 ${MAX_ARTICLE_PREVIEW_CHARS} 字符的字符串`);
  if (typeof article.full_text !== "boolean") errors.push("article.full_text 应为布尔值");
}

/** 检查 article.md（§4.2）：文件格式、开头，以及引用的媒体都在 meta.json 的 media 中。 */
function checkArticleFile(bytes: Uint8Array, mediaFiles: ReadonlySet<string>, errors: string[]): void {
  const name = "article.md";
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) errors.push(`${name}：以 BOM 开头`);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    errors.push(`${name}：不是有效的 UTF-8`);
    return;
  }
  if (text.includes("\r")) errors.push(`${name}：含 CR，换行符只用 LF`);
  if (!text.endsWith("\n")) errors.push(`${name}：没有以 LF 结尾`);
  if (!/^# \S/.test(text)) errors.push(`${name}：第一行应为“# 标题”`);
  if (!text.includes("\n---\n")) errors.push(`${name}：开头与正文之间没有 ---`);
  for (const [, file] of text.matchAll(/^!?\[.*\]\(\.\.\/\.\.\/\.\.\/(media\/[^)]*)\)$/gm)) if (!mediaFiles.has(file!)) errors.push(`${name}：引用的 ${file} 不在 meta.json 的 media 中`);
}

/** 检查 links（§4.3）：短链接与真实网址的对应。 */
function checkLinks(value: unknown, text: unknown, at: string, errors: string[], warnings: string[]): void {
  if (!Array.isArray(value) || value.length === 0) return void errors.push(`${at} 应为非空数组，没有时不写`);
  if (value.length > MAX_LINKS) errors.push(`${at} 超过 ${MAX_LINKS} 项`);
  const seen = new Set<string>();
  let last = -1;
  value.forEach((item: unknown, i) => {
    if (!isRecord(item) || !hasKeys(item, LINK_KEYS, `${at}[${i}]`, warnings)) return void errors.push(`${at}[${i}] 的字段应为 ${LINK_KEYS.join("、")}`);
    const { url, expanded_url } = item;
    if (typeof url !== "string" || !url.startsWith("https://t.co/")) return void errors.push(`${at}[${i}].url 应以 https://t.co/ 开头`);
    if (seen.has(url)) errors.push(`${at}[${i}].url 重复`);
    seen.add(url);
    const position = typeof text === "string" ? text.indexOf(url) : -1;
    if (position === -1) errors.push(`${at}[${i}].url 不在正文中`);
    else if (position < last) errors.push(`${at} 的顺序应与正文中第一次出现的顺序相同`);
    last = Math.max(last, position);
    if (typeof expanded_url !== "string" || expanded_url.length > MAX_LINK_CHARS || !/^https?:$/.test(URL.parse(expanded_url)?.protocol ?? "")) errors.push(`${at}[${i}].expanded_url 应为 http(s) 网址，最多 ${MAX_LINK_CHARS} 字符`);
  });
}

/** 检查 quoted（§4.3）：被引用的帖子。 */
function checkQuoted(value: unknown, quotedPostId: unknown, errors: string[], warnings: string[]): void {
  if (!isRecord(value)) return void errors.push("quoted 应为对象，没有时不写");
  const { links, article_title, ...rest } = value;
  if (!hasKeys(rest, QUOTED_KEYS, "quoted", warnings)) errors.push(`quoted 的字段应为 ${QUOTED_KEYS.join("、")}`);
  if (value.post_id !== quotedPostId || typeof value.post_id !== "string") errors.push("quoted.post_id 应与 quoted_post_id 相同");
  if (!isUtcTime(value.posted_at)) errors.push(`quoted.posted_at 不是 UTC 时间：${JSON.stringify(value.posted_at)}`);
  const author = value.author;
  if (!isRecord(author) || !hasKeys(author, AUTHOR_KEYS, "quoted.author", warnings)) errors.push(`quoted.author 的字段应为 ${AUTHOR_KEYS.join("、")}`);
  else {
    if (typeof author.rest_id !== "string" || !DIGITS.test(author.rest_id)) errors.push("quoted.author.rest_id 不是数字字符串");
    for (const key of ["handle", "name"]) if (author[key] !== null && (typeof author[key] !== "string" || author[key] === "")) errors.push(`quoted.author.${key} 应为非空字符串或 null`);
  }
  if (typeof value.text !== "string" || value.text.length > MAX_TEXT_CHARS) errors.push(`quoted.text 应为最多 ${MAX_TEXT_CHARS} 字符的字符串`);
  if (value.lang !== null && (typeof value.lang !== "string" || !LANG.test(value.lang))) errors.push("quoted.lang 应为语言代码或 null");
  if (Object.hasOwn(value, "links")) checkLinks(links, value.text, "quoted.links", errors, warnings);
  if (Object.hasOwn(value, "article_title") && (typeof article_title !== "string" || article_title === "" || article_title.length > MAX_ARTICLE_TITLE_CHARS)) errors.push(`quoted.article_title 应为 1–${MAX_ARTICLE_TITLE_CHARS} 字符`);
}

/** 检查 thread（§4.4）：第一条之后的各条。 */
function checkThread(value: unknown, meta: Record<string, unknown>, errors: string[], warnings: string[]): void {
  if (!isRecord(value)) return void errors.push("thread 应为对象，不是整串时不写");
  if (!hasKeys(value, THREAD_KEYS, "thread", warnings)) errors.push(`thread 的字段应为 ${THREAD_KEYS.join("、")}`);
  if (typeof value.complete !== "boolean") errors.push("thread.complete 应为布尔值");
  if (!Array.isArray(value.posts) || value.posts.length === 0 || value.posts.length > MAX_THREAD_POSTS) return void errors.push(`thread.posts 应为 1–${MAX_THREAD_POSTS} 项的数组`);
  const total = Array.isArray(meta.media) ? meta.media.length : 0;
  const seen = new Set<unknown>([meta.post_id]);
  value.posts.forEach((post: unknown, i) => {
    const at = `thread.posts[${i}]`;
    if (!isRecord(post)) return void errors.push(`${at} 不是对象`);
    const { reply_prefix, article_title, links, quoted, ...rest } = post;
    if (!hasKeys(rest, THREAD_POST_KEYS, at, warnings)) errors.push(`${at} 的字段应为 ${THREAD_POST_KEYS.join("、")}`);
    if (typeof post.post_id !== "string" || !DIGITS.test(post.post_id)) errors.push(`${at}.post_id 不是数字字符串`);
    if (seen.has(post.post_id)) errors.push(`${at}.post_id 重复`);
    seen.add(post.post_id);
    if (!isUtcTime(post.posted_at)) errors.push(`${at}.posted_at 不是 UTC 时间`);
    if (typeof post.text !== "string" || post.text.length > MAX_TEXT_CHARS) errors.push(`${at}.text 应为最多 ${MAX_TEXT_CHARS} 字符的字符串`);
    if (post.lang !== null && (typeof post.lang !== "string" || !LANG.test(post.lang))) errors.push(`${at}.lang 应为语言代码或 null`);
    if (!isDigitsOrNull(post.quoted_post_id)) errors.push(`${at}.quoted_post_id 应为数字字符串或 null`);
    const media = post.media;
    if (!Array.isArray(media) || !media.every((m) => Number.isInteger(m) && m >= 0 && m < total) || new Set(media).size !== media.length) errors.push(`${at}.media 应为 media 的序号，从 0 起，不重复`);
    if (Object.hasOwn(post, "reply_prefix") && (typeof reply_prefix !== "string" || !/^(?:@[A-Za-z0-9_]{1,50} )+$/.test(reply_prefix) || typeof post.text !== "string" || !post.text.startsWith(reply_prefix))) errors.push(`${at}.reply_prefix 应为 text 开头的“@某人 ”`);
    if (Object.hasOwn(post, "article_title") && (typeof article_title !== "string" || article_title === "" || article_title.length > MAX_ARTICLE_TITLE_CHARS)) errors.push(`${at}.article_title 应为 1–${MAX_ARTICLE_TITLE_CHARS} 字符`);
    if (Object.hasOwn(post, "links")) checkLinks(links, post.text, `${at}.links`, errors, warnings);
    if (Object.hasOwn(post, "quoted")) checkQuoted(quoted, post.quoted_post_id, errors, warnings);
  });
}

/** 检查 meta.json 的内容（§4 字段级定义）。返回媒体清单中合规的条目，供核对文件。 */
export function checkMeta(meta: Record<string, unknown>, postId: string | undefined, errors: string[], warnings: string[] = []): Array<{ file: string; status: string }> {
  const media: Array<{ file: string; status: string }> = [];
  const { article, links, quoted, thread, ...rest } = meta;
  if (Object.hasOwn(meta, "article")) checkArticle(article, errors, warnings);
  if (Object.hasOwn(meta, "links")) checkLinks(links, meta.text, "links", errors, warnings);
  if (Object.hasOwn(meta, "quoted")) checkQuoted(quoted, meta.quoted_post_id, errors, warnings);
  if (Object.hasOwn(meta, "thread")) checkThread(thread, meta, errors, warnings);
  if (!hasKeys(rest, META_KEYS, "meta.json", warnings)) errors.push(`meta.json 的字段应为 ${META_KEYS.join("、")}，实际为 ${Object.keys(meta).sort().join("、")}`);
  if (typeof meta.post_id !== "string" || !DIGITS.test(meta.post_id)) errors.push(`post_id 不是数字字符串：${JSON.stringify(meta.post_id)}`);
  else {
    if (postId !== undefined && meta.post_id !== postId) errors.push(`post_id ${meta.post_id} 与目录名 ${postId} 不一致`);
    if (meta.url !== `https://x.com/i/status/${meta.post_id}`) errors.push(`url 应为 https://x.com/i/status/${meta.post_id}，实际为 ${JSON.stringify(meta.url)}`);
  }
  if (!isUtcTime(meta.posted_at)) errors.push(`posted_at 不是 UTC 时间：${JSON.stringify(meta.posted_at)}`);
  if (!isUtcTime(meta.saved_at)) errors.push(`saved_at 不是 UTC 时间：${JSON.stringify(meta.saved_at)}`);

  const author = meta.author;
  if (!isRecord(author)) errors.push("author 不是对象");
  else {
    if (!hasKeys(author, AUTHOR_KEYS, "author", warnings)) errors.push(`author 的字段应为 ${AUTHOR_KEYS.join("、")}`);
    if (typeof author.rest_id !== "string" || !DIGITS.test(author.rest_id)) errors.push(`author.rest_id 不是数字字符串：${JSON.stringify(author.rest_id)}`);
    for (const key of ["handle", "name"] as const) {
      if (author[key] !== null && (typeof author[key] !== "string" || author[key] === "")) errors.push(`author.${key} 应为非空字符串或 null`);
    }
  }

  if (typeof meta.text !== "string") errors.push("text 不是字符串");
  else if (meta.text.length > MAX_TEXT_CHARS) errors.push(`text 超过 ${MAX_TEXT_CHARS} 字符`);
  if (meta.lang !== null && (typeof meta.lang !== "string" || !LANG.test(meta.lang))) errors.push(`lang 应为语言代码或 null：${JSON.stringify(meta.lang)}`);
  for (const key of ["conversation_id", "in_reply_to_post_id", "quoted_post_id"] as const) {
    if (!isDigitsOrNull(meta[key])) errors.push(`${key} 应为数字字符串或 null：${JSON.stringify(meta[key])}`);
  }
  if (!isKnownOrIdentifier(meta.source, MATERIAL_SOURCES, "source", warnings)) errors.push(`source 不合规：${JSON.stringify(meta.source)}`);

  if (!Array.isArray(meta.media)) {
    errors.push("media 不是数组");
    return media;
  }
  const max = Object.hasOwn(meta, "thread") ? MAX_THREAD_MEDIA : Object.hasOwn(meta, "article") ? MAX_ARTICLE_MEDIA : MAX_MEDIA;
  if (meta.media.length > max) errors.push(`media 超过 ${max} 项`);
  meta.media.forEach((item: unknown, i) => {
    const at = `media[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${at} 不是对象`);
      return;
    }
    if (!hasKeys(item, MEDIA_KEYS, at, warnings)) errors.push(`${at} 的字段应为 ${MEDIA_KEYS.join("、")}`);
    if (!MEDIA_TYPES.includes(item.type as never)) errors.push(`${at}.type 不合规：${JSON.stringify(item.type)}`);
    if (httpsHost(item.url) !== PHOTO_HOST) errors.push(`${at}.url 应为 https://${PHOTO_HOST}/ 下的地址`);
    if (!Array.isArray(item.variants)) errors.push(`${at}.variants 不是数组`);
    else {
      if (item.type === "photo" && item.variants.length !== 0) errors.push(`${at}：图片没有码率，variants 应为空数组`);
      if (item.type !== "photo" && item.variants.length === 0) errors.push(`${at}：视频与 GIF 至少有一个码率`);
      item.variants.forEach((v: unknown, j) => {
        const vat = `${at}.variants[${j}]`;
        if (!isRecord(v) || !hasKeys(v, VARIANT_KEYS, vat, warnings)) {
          errors.push(`${vat} 的字段应为 ${VARIANT_KEYS.join("、")}`);
          return;
        }
        if (httpsHost(v.url) !== VIDEO_HOST) errors.push(`${vat}.url 应为 https://${VIDEO_HOST}/ 下的地址`);
        if (typeof v.content_type !== "string" || v.content_type === "") errors.push(`${vat}.content_type 应为非空字符串`);
        if (v.bitrate !== null && !(Number.isInteger(v.bitrate) && (v.bitrate as number) >= 0)) errors.push(`${vat}.bitrate 应为非负整数或 null`);
      });
    }
    let fileOk = false;
    if (typeof item.file !== "string") errors.push(`${at}.file 不是字符串`);
    else if (MEDIA_TYPES.includes(item.type as never) && isUtcTime(meta.saved_at) && typeof meta.post_id === "string" && isRecord(author)) {
      const ext = item.type === "photo" ? (PHOTO_EXT.exec(item.file)?.[1] ?? "jpg") : "mp4";
      const handle = typeof author.handle === "string" ? author.handle : null;
      const expected = expectedMediaPath(item.type as string, meta.saved_at, handle, meta.post_id, i, ext);
      if (item.file !== expected) errors.push(`${at}.file 应为 ${expected}（图片为 jpg / png / webp，视频与 GIF 为 mp4），实际为 ${item.file}`);
      else fileOk = true;
    }
    if (!MEDIA_STATUSES.includes(item.status as never)) errors.push(`${at}.status 不合规：${JSON.stringify(item.status)}`);
    if (fileOk && typeof item.status === "string") media.push({ file: item.file as string, status: item.status });
  });
  return media;
}

/** 检查一份译文；null 表示没有。 */
function checkTranslation(t: unknown, errors: string[], warnings: string[]): void {
  if (t !== null) {
    if (!isRecord(t)) errors.push("translation 应为对象或 null");
    else {
      if (!hasKeys(t, TRANSLATION_KEYS, "translation", warnings)) errors.push(`translation 的字段应为 ${TRANSLATION_KEYS.join("、")}`);
      if (typeof t.text !== "string" || t.text === "") errors.push("translation.text 应为非空字符串");
      else if (t.text.length > MAX_TRANSLATION_CHARS) errors.push(`translation.text 超过 ${MAX_TRANSLATION_CHARS} 字符`);
      if (!TRANSLATION_TARGETS.includes(t.target as never)) errors.push(`translation.target 不合规：${JSON.stringify(t.target)}`);
      if (typeof t.source_lang !== "string" || !LANG.test(t.source_lang)) errors.push(`translation.source_lang 应为语言代码：${JSON.stringify(t.source_lang)}`);
      if (!isKnownOrIdentifier(t.engine, TRANSLATION_ENGINES, "translation.engine", warnings)) errors.push(`translation.engine 不合规：${JSON.stringify(t.engine)}`);
      if (!isUtcTime(t.translated_at)) errors.push(`translation.translated_at 不是 UTC 时间：${JSON.stringify(t.translated_at)}`);
    }
  }
}

/** 检查 note.json 的内容（§4 字段级定义）。 */
export function checkNote(note: Record<string, unknown>, errors: string[], warnings: string[] = []): void {
  const { thread_translations, ...own } = note;
  if (Object.hasOwn(note, "thread_translations")) {
    if (!isRecord(thread_translations) || Object.keys(thread_translations).length === 0) errors.push("thread_translations 应为非空对象，没有时不写");
    else
      for (const [id, one] of Object.entries(thread_translations)) {
        if (!DIGITS.test(id)) errors.push(`thread_translations 的键应为帖子 ID：${id}`);
        if (one === null) errors.push(`thread_translations.${id} 应为对象`);
        checkTranslation(one, errors, warnings);
      }
  }
  if (!hasKeys(own, NOTE_KEYS, "note.json", warnings)) errors.push(`note.json 的字段应为 ${NOTE_KEYS.join("、")}，实际为 ${Object.keys(note).sort().join("、")}`);
  checkTranslation(note.translation, errors, warnings);
  if (!Array.isArray(note.tags)) errors.push("tags 不是数组");
  else {
    if (note.tags.length > MAX_TAGS) errors.push(`tags 超过 ${MAX_TAGS} 个`);
    const seen = new Set<string>();
    note.tags.forEach((tag: unknown, i) => {
      if (typeof tag !== "string" || tag === "" || tag !== tag.trim() || tag.length > MAX_TAG_CHARS) errors.push(`tags[${i}] 应为首尾无空白、1–${MAX_TAG_CHARS} 字符的字符串`);
      else if (seen.has(tag)) errors.push(`tags[${i}] 重复：${tag}`);
      else seen.add(tag);
    });
  }
  if (typeof note.note !== "string") errors.push("note 不是字符串");
  else if (note.note.length > MAX_NOTE_CHARS) errors.push(`note 超过 ${MAX_NOTE_CHARS} 字符`);
}

/**
 * 检查一个素材目录。
 * @param files 素材目录中的文件：相对素材目录的路径（`meta.json`、`note.json`）→ 字节
 * @param postId 目录名；不传时不核对
 * @param mediaExists 按相对工作空间根目录的路径判断媒体文件是否存在（0 字节的文件算不存在，契约 §4.1）；不传时不核对媒体文件
 */
export function checkMaterial(files: ReadonlyMap<string, Uint8Array>, postId?: string, mediaExists?: (path: string) => boolean): MaterialCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (postId !== undefined && !DIGITS.test(postId)) errors.push(`目录名不是帖子 ID：${postId}`);

  const metaBytes = files.get("meta.json");
  const noteBytes = files.get("note.json");
  const note = noteBytes === undefined ? null : parseJsonFile("note.json", noteBytes, errors);
  if (note !== null) checkNote(note, errors, warnings);

  const state: MaterialState = metaBytes !== undefined ? "complete" : noteBytes !== undefined ? "incomplete" : "not_material";
  if (state === "incomplete") warnings.push("只有 note.json、没有 meta.json：未完成的保存，不当作素材");
  if (state === "not_material") errors.push("没有 meta.json，也没有 note.json：不是素材目录");

  let isArticle = false;
  let fullText = false;
  const mediaFiles = new Set<string>();
  if (metaBytes !== undefined) {
    const meta = parseJsonFile("meta.json", metaBytes, errors);
    if (meta !== null) {
      if (note !== null && isRecord(note.thread_translations)) {
        const thread = isRecord(meta.thread) && Array.isArray(meta.thread.posts) ? meta.thread.posts : [];
        const ids = new Set(thread.map((p: unknown) => (isRecord(p) ? p.post_id : null)));
        for (const id of Object.keys(note.thread_translations)) if (!ids.has(id)) warnings.push(`thread_translations.${id}：这条帖子不在 thread 中（补全时中断，再存一次会补上）`);
      }
      isArticle = isRecord(meta.article);
      fullText = isRecord(meta.article) && meta.article.full_text === true;
      for (const { file, status } of checkMeta(meta, postId, errors, warnings)) {
        mediaFiles.add(file);
        if (mediaExists === undefined) continue;
        const exists = mediaExists(file);
        if (status === "downloaded" && !exists) warnings.push(`${file}：状态为 downloaded，但文件不存在（以文件为准）`);
        if (status !== "downloaded" && exists) warnings.push(`${file}：文件已存在，状态为 ${status}（以文件为准）`);
      }
    }
  }

  const article = files.get("article.md");
  if (isArticle && fullText && article === undefined) errors.push("article.full_text 为 true，却没有 article.md");
  if (isArticle && !fullText && article !== undefined) warnings.push("有 article.md，article.full_text 却是 false：补全时中断，再存一次会重新写");
  if (isArticle && fullText && article !== undefined) checkArticleFile(article, mediaFiles, errors);

  for (const path of files.keys()) {
    if (path === "article.md" && isArticle) continue;
    if (path === "meta.json" || path === "note.json" || path.endsWith(".crswap")) continue;
    warnings.push(`契约之外的文件：${path}`);
  }
  return { errors, warnings, state };
}

function readDir(dir: string, prefix = ""): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const rel = prefix === "" ? name : `${prefix}/${name}`;
    if (statSync(path).isDirectory()) for (const [k, v] of readDir(path, rel)) files.set(k, v);
    else files.set(rel, readFileSync(path));
  }
  return files;
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const dirs = process.argv.slice(2);
  if (dirs.length === 0) {
    console.error("用法：node tests/contract/material_validator.ts <素材目录>...");
    process.exit(2);
  }
  let failed = false;
  for (const dir of dirs) {
    const root = resolve(dir, "..", "..", "..");
    const check = checkMaterial(readDir(dir), basename(dir.replace(/[\\/]+$/, "")), (path) => existsSync(join(root, path)) && statSync(join(root, path)).size > 0);
    const label = check.errors.length > 0 ? "不合规" : check.state === "complete" ? "合规，已保存" : "合规，未完成的保存";
    console.log(`${dir}：${label}`);
    for (const e of check.errors) console.log(`  错误：${e}`);
    for (const w of check.warnings) console.log(`  警告：${w}`);
    if (check.errors.length > 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
