// X 长文（Article）：帖子对象的 article.article_results.result → XArticle。纯函数。
// X 的结构：正文是 Draft.js 的 blocks 与 entityMap；列表中的长文没有正文，只有标题、摘要与封面。
// 文字一个字都不能丢；表示不了的格式可以丢，保存不了的内容记为 missing。

import {
  MAX_ARTICLE_BLOCKS,
  MAX_ARTICLE_CHARS,
  MAX_ARTICLE_OWN_MEDIA,
  MAX_ARTICLE_PREVIEW_CHARS,
  MAX_ARTICLE_TITLE_CHARS,
  PHOTO_HOST,
  VIDEO_HOST,
  isHttpUrl,
  isPostId,
  photoExtension,
} from "../workspace/material_format.ts";
import type { XMedia, XMediaVariant } from "./timeline.ts";

/** 没有的格式不写这个字段。 */
export type ArticleSpan = { text: string; bold?: true; italic?: true; url?: string };
export const TEXT_BLOCKS = ["paragraph", "heading1", "heading2", "bullet", "number", "quote"] as const;
export type TextBlockType = (typeof TEXT_BLOCKS)[number];
export type ArticleBlock =
  | { type: TextBlockType; spans: ArticleSpan[] }
  /** lang 没有时为空字符串。 */
  | { type: "code"; lang: string; text: string }
  | { type: "divider" }
  /** media：XArticle.media 的序号。 */
  | { type: "media"; media: number; caption: string }
  /** 嵌入的帖子，只有 ID。 */
  | { type: "post"; post_id: string }
  /** 保存不了的内容；text 是它的说明，没有时为空字符串。 */
  | { type: "missing"; text: string };
/** blocks 为 null：只有摘要，media 只有封面。有全文时封面是 media 的第一项，也是 blocks 的第一块。 */
export type XArticle = { id: string; title: string; preview: string; media: XMedia[]; blocks: ArticleBlock[] | null };

const MAX_VARIANTS = 50;
const CONTENT_TYPE = /^[\w.+-]{1,50}\/[\w.+-]{1,50}$/;
/** 代码块的语言名：围栏后面的一行文字。 */
const CODE_LANG = /^[^`\r\n\u2028\u2029]{0,100}$/;

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | null => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export { isHttpUrl };

function hasHost(value: unknown, host: string): value is string {
  if (typeof value !== "string" || value.length > 2048 || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === "https:" && url.hostname === host;
}

/** 媒体的规则：解析与接收方共用。不合规时为 null；只保留约定的字段。 */
function checkMedia(value: unknown): XMedia | null {
  const m = obj(value);
  if (m === null || !hasHost(m.url, PHOTO_HOST) || !Array.isArray(m.variants)) return null;
  if (m.type === "photo") return photoExtension(m.url) !== null && m.variants.length === 0 ? { type: "photo", url: m.url, variants: [] } : null;
  if ((m.type !== "video" && m.type !== "animated_gif") || m.variants.length === 0 || m.variants.length > MAX_VARIANTS) return null;
  const variants: XMediaVariant[] = [];
  for (const item of m.variants) {
    const { url, content_type, bitrate } = obj(item) ?? {};
    if (!hasHost(url, VIDEO_HOST) || typeof content_type !== "string" || !CONTENT_TYPE.test(content_type)) return null;
    if (bitrate !== null && !(Number.isSafeInteger(bitrate) && (bitrate as number) >= 0)) return null;
    variants.push({ url, content_type, bitrate: bitrate as number | null });
  }
  return { type: m.type, url: m.url, variants };
}

/** cover_media 或 media_entities 中的一项。GIF（ApiGif）没有见过真实数据，按与视频相同的结构处理。 */
function parseMedia(entity: unknown): XMedia | null {
  const info = obj(obj(entity)?.media_info);
  if (info === null) return null;
  if (typeof info.original_img_url === "string") return checkMedia({ type: "photo", url: info.original_img_url, variants: [] });
  const variants = list(info.variants).map((item) => {
    const v = obj(item) ?? {};
    return { url: v.url, content_type: v.content_type, bitrate: v.bit_rate ?? null };
  });
  return checkMedia({ type: info.__typename === "ApiGif" ? "animated_gif" : "video", url: obj(info.preview_image)?.original_img_url, variants });
}

/** i 落在表情（代理对）中间时退到它之前。 */
function charStart(text: string, i: number): number {
  const pair = i > 0 && i < text.length && /[\uD800-\uDBFF]/.test(text[i - 1]!) && /[\uDC00-\uDFFF]/.test(text[i]!);
  return pair ? i - 1 : i;
}

/** 截到 max 个字符以内，不截断在表情中间。 */
const clip = (text: string, max: number): string => (text.length <= max ? text : text.slice(0, charStart(text, max)));

/** Draft.js 的 offset、length → 文字中的范围；越界的截到范围内，没有内容时为 null。 */
function rangeOf(range: Obj, text: string): { from: number; to: number } | null {
  const { offset, length } = range;
  if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(length)) return null;
  const at = (i: number): number => charStart(text, Math.min(Math.max(i, 0), text.length));
  const from = at(offset as number);
  const to = at((offset as number) + (length as number));
  return from < to ? { from, to } : null;
}

function parseSpans(text: string, block: Obj, entities: ReadonlyMap<string, Obj>): ArticleSpan[] {
  const formats: Array<{ from: number; to: number; format: Omit<ArticleSpan, "text"> }> = [];
  const add = (range: Obj, format: Omit<ArticleSpan, "text">): void => {
    const found = rangeOf(range, text);
    if (found !== null) formats.push({ ...found, format });
  };
  for (const item of list(block.inlineStyleRanges)) {
    const range = obj(item);
    if (range?.style === "Bold") add(range, { bold: true });
    if (range?.style === "Italic") add(range, { italic: true });
  }
  for (const item of list(block.entityRanges)) {
    const range = obj(item);
    const entity = range === null ? undefined : entities.get(String(range.key));
    const url = str(obj(entity?.data)?.url).trim();
    if (range !== null && entity?.type === "LINK" && isHttpUrl(url)) add(range, { url });
  }
  const cuts = [...new Set([0, text.length, ...formats.flatMap((f) => [f.from, f.to])])].sort((a, b) => a - b);
  const spans: ArticleSpan[] = [];
  for (let i = 0; i + 1 < cuts.length; i += 1) {
    const from = cuts[i]!;
    const span: ArticleSpan = { text: text.slice(from, cuts[i + 1]!) };
    for (const f of formats) if (f.from <= from && from < f.to) Object.assign(span, f.format);
    const last = spans.at(-1);
    if (last !== undefined && last.bold === span.bold && last.italic === span.italic && last.url === span.url) last.text += span.text;
    else spans.push(span);
  }
  return spans;
}

/** X 的代码块是一段 Markdown：整段是一个围栏时取出语言与代码，否则原样保留。 */
function parseCode(markdown: string): ArticleBlock {
  const lines = markdown.trim().split("\n");
  const [, fence = "", info = ""] = /^(`{3,})([^`]*)$/.exec(lines[0]!) ?? [];
  const closes = (line: string): boolean => /^ {0,3}`{3,}\s*$/.test(line) && line.trim().length >= fence.length;
  const lang = info.trim();
  if (fence !== "" && CODE_LANG.test(lang) && lines.length >= 2 && lines.findIndex((line, i) => i > 0 && closes(line)) === lines.length - 1) {
    return { type: "code", lang, text: lines.slice(1, -1).join("\n") };
  }
  return { type: "code", lang: "", text: markdown };
}

const BLOCK_TYPES = new Map<unknown, TextBlockType>([
  ["header-one", "heading1"],
  ["header-two", "heading2"],
  ["unordered-list-item", "bullet"],
  ["ordered-list-item", "number"],
  ["blockquote", "quote"],
]);

/** 正文、说明、代码与链接地址的总字数（契约 §4.2）。 */
function charsOf(blocks: readonly ArticleBlock[]): number {
  let sum = 0;
  for (const b of blocks) {
    if ("spans" in b) for (const s of b.spans) sum += s.text.length + (s.url?.length ?? 0);
    else if (b.type === "code") sum += b.lang.length + b.text.length;
    else if (b.type === "media") sum += b.caption.length;
    else if (b.type === "missing") sum += b.text.length;
  }
  return sum;
}

const tooLong = (blocks: readonly ArticleBlock[]): boolean => blocks.length > MAX_ARTICLE_BLOCKS || charsOf(blocks) > MAX_ARTICLE_CHARS;

/** 全文；没有、无法识别或超过上限时为 null。 */
function parseBody(result: Obj, cover: XMedia | null): Pick<XArticle, "media"> & { blocks: ArticleBlock[] } | null {
  const state = obj(result.content_state);
  const raw = list(state?.blocks);
  const entities = new Map<string, Obj>();
  for (const item of list(state?.entityMap)) {
    const entry = obj(item);
    const value = obj(entry?.value);
    if (entry !== null && value !== null) entities.set(String(entry.key), value);
  }
  const sources = new Map<unknown, unknown>(list(result.media_entities).map((m) => [obj(m)?.media_id, m]));

  const media: XMedia[] = [];
  const blocks: ArticleBlock[] = [];
  const addMedia = (found: XMedia | null, caption: string): void => {
    let index = found === null ? -1 : media.findIndex((m) => m.url === found.url);
    if (found !== null && index < 0 && media.length < MAX_ARTICLE_OWN_MEDIA) index = media.push(found) - 1;
    blocks.push(index < 0 ? { type: "missing", text: caption } : { type: "media", media: index, caption });
  };
  const addEntity = (entity: Obj | undefined): void => {
    const data = obj(entity?.data) ?? {};
    const items = list(data.mediaItems);
    if (entity?.type === "DIVIDER") blocks.push({ type: "divider" });
    else if (entity?.type === "TWEET" && isPostId(data.tweetId)) blocks.push({ type: "post", post_id: data.tweetId });
    else if (entity?.type === "MARKDOWN" && typeof data.markdown === "string") blocks.push(parseCode(data.markdown));
    else if (entity?.type === "MEDIA" && items.length > 0) items.forEach((item, i) => addMedia(parseMedia(sources.get(obj(item)?.mediaId)), i === 0 ? str(data.caption) : ""));
    else blocks.push({ type: "missing", text: str(data.caption) });
  };

  if (cover !== null) addMedia(cover, "");
  const before = blocks.length;
  for (const item of raw) {
    const block = obj(item);
    if (block === null) continue;
    const text = str(block.text);
    const atomic = block.type === "atomic";
    if (atomic) for (const range of list(block.entityRanges)) addEntity(entities.get(String(obj(range)?.key)));
    if (text.trim() !== "") blocks.push({ type: BLOCK_TYPES.get(block.type) ?? "paragraph", spans: atomic ? [{ text }] : parseSpans(text, block, entities) });
  }
  return blocks.length === before || tooLong(blocks) ? null : { media, blocks };
}

/** 帖子对象的 article 字段；不是长文时为 null。没有全文、全文无法识别或超过上限时只有摘要。 */
export function parseArticle(value: unknown): XArticle | null {
  const result = obj(obj(obj(value)?.article_results)?.result);
  if (result === null || !isPostId(result.rest_id)) return null;
  const cover = parseMedia(result.cover_media);
  return {
    id: result.rest_id,
    title: clip(str(result.title), MAX_ARTICLE_TITLE_CHARS),
    preview: clip(str(result.preview_text), MAX_ARTICLE_PREVIEW_CHARS),
    ...(parseBody(result, cover) ?? { media: cover === null ? [] : [cover], blocks: null }),
  };
}

/** 同一条帖子的两份长文取哪份：有全文的优先，都有或都没有时取后面的。 */
export function preferArticle(old: XArticle | null | undefined, seen: XArticle | null | undefined): XArticle | null {
  if (old === null || old === undefined) return seen ?? null;
  if (seen === null || seen === undefined) return old;
  return seen.blocks === null && old.blocks !== null ? old : seen;
}

/** 长文中嵌入的帖子的 ID。 */
export function embeddedPosts(article: XArticle): string[] {
  return (article.blocks ?? []).flatMap((b) => (b.type === "post" ? [b.post_id] : []));
}

function checkSpan(value: unknown): ArticleSpan | null {
  const s = obj(value);
  if (s === null || typeof s.text !== "string" || s.text === "") return null;
  if ((s.bold !== undefined && s.bold !== true) || (s.italic !== undefined && s.italic !== true) || (s.url !== undefined && !isHttpUrl(s.url))) return null;
  return { text: s.text, ...(s.bold === true ? { bold: true } : {}), ...(s.italic === true ? { italic: true } : {}), ...(s.url === undefined ? {} : { url: s.url }) };
}

function checkBlock(value: unknown, mediaCount: number): ArticleBlock | null {
  const b = obj(value);
  if (b === null) return null;
  if ((TEXT_BLOCKS as readonly unknown[]).includes(b.type)) {
    const spans = list(b.spans).map(checkSpan);
    return spans.length === 0 || spans.includes(null) ? null : { type: b.type as TextBlockType, spans: spans as ArticleSpan[] };
  }
  switch (b.type) {
    case "code":
      return typeof b.lang === "string" && CODE_LANG.test(b.lang) && typeof b.text === "string" ? { type: "code", lang: b.lang, text: b.text } : null;
    case "divider":
      return { type: "divider" };
    case "media":
      return Number.isInteger(b.media) && (b.media as number) >= 0 && (b.media as number) < mediaCount && typeof b.caption === "string" ? { type: "media", media: b.media as number, caption: b.caption } : null;
    case "post":
      return isPostId(b.post_id) ? { type: "post", post_id: b.post_id } : null;
    case "missing":
      return typeof b.text === "string" ? { type: "missing", text: b.text } : null;
    default:
      return null;
  }
}

/** 接收方（Service Worker）的校验：按字段生成新对象，不合规时为 null，不影响帖子。 */
export function checkArticle(value: unknown): XArticle | null {
  const a = obj(value);
  if (a === null || !isPostId(a.id)) return null;
  if (typeof a.title !== "string" || a.title.length > MAX_ARTICLE_TITLE_CHARS || typeof a.preview !== "string" || a.preview.length > MAX_ARTICLE_PREVIEW_CHARS) return null;
  if (!Array.isArray(a.media) || a.media.length > (a.blocks === null ? 1 : MAX_ARTICLE_OWN_MEDIA)) return null;
  const media = a.media.map(checkMedia);
  if (media.includes(null)) return null;
  const base = { id: a.id, title: a.title, preview: a.preview, media: media as XMedia[] };
  if (a.blocks === null) return { ...base, blocks: null };
  if (!Array.isArray(a.blocks) || a.blocks.length === 0 || a.blocks.length > MAX_ARTICLE_BLOCKS) return null;
  const blocks = a.blocks.map((b) => checkBlock(b, media.length));
  return blocks.includes(null) || tooLong(blocks as ArticleBlock[]) ? null : { ...base, blocks: blocks as ArticleBlock[] };
}
