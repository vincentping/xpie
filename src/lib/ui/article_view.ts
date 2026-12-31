// 边栏中长文的正文：把 article.md 的各块排成元素。只逐个创建元素、文字用 textContent，不插入 HTML。
// 图片与视频由调用方提供（material_detail.ts）：它们会随下载变化，正文不会。

import { isHttpUrl, type ArticleSpan } from "../x/article.ts";
import type { ViewBlock, ViewMedia } from "../workspace/article_markdown.ts";
import { el, link } from "./dom.ts";
import { t } from "./text.ts";

function spanNode(doc: Document, span: ArticleSpan): Node {
  if (isHttpUrl(span.url)) return link(doc, span.url, span.text);
  let node: Node = doc.createTextNode(span.text);
  for (const [on, tag] of [[span.italic, "em"], [span.bold, "strong"]] as const) {
    if (on !== true) continue;
    const outer = doc.createElement(tag);
    outer.append(node);
    node = outer;
  }
  return node;
}

const TAGS = { paragraph: "p", heading1: "h3", heading2: "h4", bullet: "li", number: "li", quote: "blockquote" } as const;

export function renderArticleBlocks(doc: Document, blocks: readonly ViewBlock[], media: (block: ViewMedia) => HTMLElement): HTMLElement[] {
  const out: HTMLElement[] = [];
  /** 正在接着写的列表。 */
  let items = null as { type: string; node: HTMLElement } | null;
  for (const block of blocks) {
    if ("spans" in block) {
      const node = doc.createElement(TAGS[block.type]);
      node.append(...block.spans.map((s) => spanNode(doc, s)));
      if (block.type === "bullet" || block.type === "number") {
        if (items?.type !== block.type) {
          items = { type: block.type, node: doc.createElement(block.type === "bullet" ? "ul" : "ol") };
          out.push(items.node);
        }
        items.node.append(node);
        continue;
      }
      out.push(node);
    } else if (block.type === "code") {
      const pre = doc.createElement("pre");
      pre.append(el(doc, "code", "", block.text));
      if (block.lang !== "") pre.title = block.lang;
      out.push(pre);
    } else if (block.type === "divider") out.push(doc.createElement("hr"));
    else if (block.type === "post") {
      const node = doc.createElement("p");
      node.append(link(doc, `https://x.com/i/status/${block.post_id}`, t("articlePost")));
      out.push(node);
    } else if (block.type === "media") {
      const figure = doc.createElement("figure");
      figure.append(media(block));
      if (block.caption !== "") figure.append(el(doc, "figcaption", "hint", block.caption));
      out.push(figure);
    } else out.push(el(doc, "p", "hint", block.text === "" ? t("articleMissing") : t("articleMissingText", block.text)));
    items = null;
  }
  return out;
}
