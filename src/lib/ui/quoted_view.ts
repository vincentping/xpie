// 素材详情中被引用的帖子：作者、时间、文字，长文显示标题。文字一律按文本插入。

import type { QuotedMeta } from "../workspace/material_format.ts";
import { el, link } from "./dom.ts";
import { linkedText, withoutAutoLinks } from "./linked_text.ts";
import { authorName, formatTime, postUrl } from "./material_list.ts";
import { t } from "./text.ts";

export function renderQuoted(doc: Document, quoted: QuotedMeta): HTMLElement {
  const box = el(doc, "div", "detail-quoted");
  box.setAttribute("data-xpie-quoted", quoted.post_id);
  const head = el(doc, "div", "detail-who");
  head.append(el(doc, "b", "", authorName(quoted.author)));
  if (quoted.author.handle !== null && quoted.author.name !== null) head.append(el(doc, "span", "hint", `@${quoted.author.handle}`));
  head.append(el(doc, "span", "hint", formatTime(quoted.posted_at)), link(doc, postUrl(quoted), t("openPost")));
  box.append(el(doc, "h3", "", t("quotedPost")), head);
  const title = quoted.article_title ?? null;
  if (title !== null) box.append(el(doc, "b", "", title));
  const links = quoted.links ?? [];
  // 只有图片的没有文字；长文帖子的正文通常只是一个指向长文的链接，有标题就不重复显示。
  const text = title === null ? withoutAutoLinks(quoted.text, links) : quoted.text.replace(/https:\/\/t\.co\/\w+/g, "");
  if (text.trim() !== "") {
    const body = el(doc, "div", "body");
    if (quoted.lang !== null) body.setAttribute("lang", quoted.lang);
    body.append(...linkedText(doc, quoted.text, links));
    box.append(body);
  }
  return box;
}
