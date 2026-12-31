// 素材详情中的原文与译文，以及整串的其余各条。文字一律按文本插入。
// 图片与视频由详情放进 media（material_detail.ts）：读文件、下载进度都在那里。

import type { TextLink } from "../workspace/material_format.ts";
import type { IndexedThreadPost } from "../workspace/material_scan.ts";
import { el, link } from "./dom.ts";
import { linkedText, withoutAutoLinks } from "./linked_text.ts";
import { formatTime, postUrl } from "./material_list.ts";
import { renderQuoted } from "./quoted_view.ts";
import { t } from "./text.ts";

/** text 为 null：不显示原文（只有一个链接的长文帖子）。去掉末尾自动加的短链接后没有文字的也不显示。 */
export type PostTexts = { text: string | null; lang: string | null; translation: string | null; target: string | null; links: readonly TextLink[] };

export function renderTexts(doc: Document, data: PostTexts): HTMLElement[] {
  const part = (attribute: string, title: string, text: string, lang: string | null): HTMLElement => {
    const node = el(doc, "div", "detail-text");
    node.setAttribute(attribute, "");
    const body = el(doc, "div", "body");
    body.append(...linkedText(doc, text, data.links));
    if (lang !== null) body.setAttribute("lang", lang);
    node.append(el(doc, "h3", "", title), body);
    return node;
  };
  const blank = (text: string): boolean => withoutAutoLinks(text, data.links).trim() === "";
  const parts = data.text === null || blank(data.text) ? [] : [part("data-xpie-original", t("original"), data.text, data.lang)];
  if (data.translation !== null && !blank(data.translation)) parts.push(part("data-xpie-translation", t("translation"), data.translation, data.target));
  return parts;
}

/** 整串中的一条；position 从 2 起。media 是放图片与视频的位置，顺序同 post.media。 */
export function renderThreadPost(doc: Document, post: IndexedThreadPost, position: number): { node: HTMLElement; media: HTMLElement[] } {
  const node = el(doc, "section", "thread-post");
  node.setAttribute("data-xpie-thread-post", post.post_id);
  const head = el(doc, "div", "detail-who");
  head.append(el(doc, "b", "", t("threadPosition", position)), el(doc, "span", "hint", formatTime(post.posted_at)), link(doc, postUrl(post), t("openPost")));
  node.append(head);
  if (post.article_title !== null) node.append(el(doc, "b", "", post.article_title));
  // 开头由 X 自动加上的“@某人 ”网页上不显示，这里也不显示；译文开头也可能带着。
  const shown = (text: string): string => (text.startsWith(post.reply_prefix) ? text.slice(post.reply_prefix.length) : text);
  const text = shown(post.text);
  // 长文的正文通常只是一个链接，有标题就不重复显示。
  const empty = post.article_title !== null && text.replace(/https:\/\/t\.co\/\w+/g, "").trim() === "";
  const texts = el(doc, "div", "detail-texts");
  texts.append(...renderTexts(doc, { text: empty ? null : text, lang: post.lang, translation: post.translation === null ? null : shown(post.translation.text), target: post.translation?.target ?? null, links: post.links }));
  node.append(texts);
  if (post.quoted !== null) node.append(renderQuoted(doc, post.quoted));
  const media = post.media.map(() => el(doc, "div", "thread-media"));
  node.append(...media);
  return { node, media };
}
