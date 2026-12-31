// 素材的一条（列表）与一格（媒体墙）。只生成元素，读文件见 media_urls.ts，分批见 material_browser.ts。
// 正文、译文、作者名、标签一律按文本插入。

import { colon, joinClauses, technical } from "../i18n/index.ts";
import { expandLinks } from "./linked_text.ts";
import type { IndexedMedia, MaterialEntry } from "../workspace/material_scan.ts";
import { el } from "./dom.ts";
import type { MediaElement } from "./media_urls.ts";
import { t } from "./text.ts";

/** 本地时间，到分钟。 */
export function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 作者的名称；没有名称时用 handle，都没有时用 ID。 */
export function authorName(author: MaterialEntry["author"]): string {
  return author.name ?? (author.handle === null ? t("userId", author.rest_id) : `@${author.handle}`);
}

/** 复制用的出处。地址由帖子 ID 组成，不用文件中的地址。 */
export const postUrl = (entry: Pick<MaterialEntry, "post_id">): string => `https://x.com/i/status/${entry.post_id}`;
export function sourceLine(entry: MaterialEntry): string {
  const { handle } = entry.author;
  return t("sourceLine", handle === null ? authorName(entry.author) : `@${handle}`, postUrl(entry));
}

export function typeLabel(type: IndexedMedia["type"]): string {
  return type === "photo" ? t("mediaPhoto") : type === "animated_gif" ? t("mediaGif") : t("mediaVideo");
}

/** 列表只用正文开头几行：很长的正文不必全部放进页面。 */
/** 列表预览：连续的空白（含空行）折叠成一个空格，只取开头。详情与文件中的正文不变。 */
export const excerpt = (text: string): string => text.slice(0, 1200).replace(/\s+/g, " ").trim().slice(0, 400);

/** 帖子自己的正文。长文的帖子通常只有一个指向长文的 t.co 链接：只有链接时为空字符串。 */
export function ownText(entry: Pick<MaterialEntry, "text" | "article">): string {
  return entry.article !== null && entry.text.replace(/https:\/\/t\.co\/\w+/g, "").trim() === "" ? "" : entry.text;
}

/** 整串的条数，含第一条。 */
export const threadLabel = (thread: NonNullable<MaterialEntry["thread"]>): string => t(thread.complete ? "threadCount" : "threadCountPartial", thread.posts.length + 1);

/** 缩略图，或没有文件时的占位。thumb 为要显示的元素。 */
function thumbnail(doc: Document, media: IndexedMedia, badge: string): { box: HTMLElement; thumb: MediaElement | null } {
  const box = el(doc, "span", "thumb");
  let thumb: MediaElement | null = null;
  if (media.exists) {
    // 视频与 GIF 只显示第一帧。
    thumb = doc.createElement(media.type === "photo" ? "img" : "video") as MediaElement;
    if (media.type === "photo") {
      thumb.setAttribute("alt", "");
      thumb.setAttribute("decoding", "async");
    } else {
      thumb.setAttribute("preload", "metadata");
      thumb.setAttribute("tabindex", "-1");
      (thumb as HTMLVideoElement).muted = true;
    }
    box.append(thumb);
  } else box.append(el(doc, "span", "thumb-none", t("mediaMissing", typeLabel(media.type))));
  if (badge !== "") box.append(el(doc, "span", "badge", badge));
  return { box, thumb };
}

export type Rendered = { node: HTMLElement; thumb: { element: MediaElement; file: string } | null };

function item(doc: Document, entry: MaterialEntry, className: string): { node: HTMLElement; button: HTMLElement } {
  const node = el(doc, "li", "");
  const button = el(doc, "button", className);
  button.setAttribute("type", "button");
  button.setAttribute("data-xpie-material", entry.post_id);
  node.append(button);
  return { node, button };
}

/** 列表的一条。有译文时先显示译文，原文留一行；长文先显示标题，下面是帖子自己的正文，没有时是摘要。 */
export function renderCard(doc: Document, entry: MaterialEntry): Rendered {
  const { node, button } = item(doc, entry, "mat-card");
  const body = el(doc, "span", "mat-body");
  const head = el(doc, "span", "mat-head");
  head.append(el(doc, "span", "author", authorName(entry.author)), el(doc, "span", "time", formatTime(entry.saved_at).slice(0, 10)));
  body.append(head);
  const { article } = entry;
  if (article !== null) body.append(el(doc, "span", "mat-title", excerpt(article.title) || t("article")));
  const translation = excerpt(expandLinks(entry.translation?.text ?? "", entry.links));
  if (translation !== "") body.append(el(doc, "span", "mat-text", translation));
  const text = excerpt(expandLinks(ownText(entry), entry.links) || (article?.preview ?? ""));
  // 只有图片的没有文字，不留空行。
  if (text !== "") {
    const original = el(doc, "span", translation === "" ? "mat-text" : "mat-text one", text);
    if (entry.lang !== null) original.setAttribute("lang", entry.lang);
    body.append(original);
  }

  const foot = el(doc, "span", "mat-foot");
  if (article !== null) foot.append(el(doc, "span", "kind", article.full_text ? t("article") : t("articlePartial")));
  if (entry.thread !== null) foot.append(el(doc, "span", "kind", threadLabel(entry.thread)));
  for (const tag of entry.tags) foot.append(el(doc, "span", "tag", tag));
  if (entry.noted) foot.append(el(doc, "span", "", t("hasNote")));
  if (!entry.media_complete) foot.append(el(doc, "span", "", t("mediaIncomplete")));
  const lost = article !== null && article.full_text && article.markdown === null;
  if (lost) foot.append(el(doc, "span", "error", t("articleLost")));
  if (entry.note_error !== undefined) foot.append(el(doc, "span", "error", t("noteUnreadable")));
  if (foot.childElementCount !== 0) body.append(foot);
  button.append(body);

  const first = entry.media[0];
  if (first === undefined) return { node, thumb: null };
  const kind = first.type === "photo" ? "" : typeLabel(first.type);
  const { box, thumb } = thumbnail(doc, first, entry.media.length > 1 ? t("mediaCount", entry.media.length) : kind);
  button.append(box);
  return { node, thumb: thumb === null ? null : { element: thumb, file: first.file } };
}

/** 媒体墙的一格。 */
export function renderCell(doc: Document, entry: MaterialEntry, index: number): Rendered {
  const { node, button } = item(doc, entry, "mat-cell");
  const media = entry.media[index]!;
  const label = t("cellLabel", typeLabel(media.type), authorName(entry.author));
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  const { box, thumb } = thumbnail(doc, media, media.type === "photo" ? "" : typeLabel(media.type));
  button.append(box);
  return { node, thumb: thumb === null ? null : { element: thumb, file: media.file } };
}

/** 这条素材的文件有什么问题；没有时为空。 */
export function problemText(entry: MaterialEntry): string {
  const lost = entry.article !== null && entry.article.full_text && entry.article.markdown === null;
  return joinClauses([
    ...(entry.note_error === undefined ? [] : [t("noteJsonUnreadable", colon(technical(entry.note_error)))]),
    ...(lost ? [t("articleFileMissing")] : []),
  ]);
}

/** 未完成的保存：只有 note.json 的目录，提示、不当作素材、不删除。 */
export function renderIncomplete(doc: Document, container: HTMLElement, postIds: readonly string[]): void {
  container.replaceChildren(...postIds.map((id) => el(doc, "li", "", t("incompleteItem", `materials/x/${id}/`))));
}
