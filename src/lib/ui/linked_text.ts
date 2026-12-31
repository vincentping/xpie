// 正文中的短链接显示成真实网址，点开的就是它。文字一律按文本插入，网址只限 http、https。

import { pickLinks, type TextLink } from "../workspace/material_format.ts";
import { link } from "./dom.ts";

/** 把正文按短链接切开；url 为 null 的是普通文字，不知道真实网址的短链接照原样。 */
export function splitLinks(text: string, links: readonly TextLink[]): Array<{ text: string; url: string | null }> {
  // 译文中的短链接可能与原文不同：只用出现的。
  const known = new Map(pickLinks(links, text).map((l) => [l.url, l.expanded_url]));
  return text
    .split(/(https:\/\/t\.co\/[A-Za-z0-9]+)/)
    .filter((part) => part !== "")
    .map((part) => {
      const url = known.get(part) ?? null;
      return { text: url ?? part, url };
    });
}

/**
 * 去掉正文末尾 X 自动加的短链接（指向帖子自己的图片、视频），连同前面的空白。
 * 作者写的链接在 links 中有真实网址，遇到就停；不在末尾的不动，不能确定是不是自动加的。
 */
export function withoutAutoLinks(text: string, links: readonly TextLink[]): string {
  const known = new Set(pickLinks(links, text).map((l) => l.url));
  let rest = text;
  for (;;) {
    const trimmed = rest.trimEnd();
    const last = /https:\/\/t\.co\/[A-Za-z0-9]+$/.exec(trimmed);
    if (last === null || known.has(last[0])) return rest;
    rest = trimmed.slice(0, last.index).trimEnd();
  }
}

/** 列表中的一段文字：去掉末尾自动加的短链接，其余只换成真实网址，不能点（整条就是一个按钮）。 */
export function expandLinks(text: string, links: readonly TextLink[]): string {
  return splitLinks(withoutAutoLinks(text, links), links).map((part) => part.text).join("");
}

/** 详情中的一段文字：去掉末尾自动加的短链接，其余换成能点的真实网址。 */
export function linkedText(doc: Document, text: string, links: readonly TextLink[]): Node[] {
  return splitLinks(withoutAutoLinks(text, links), links).map((part) => (part.url === null ? doc.createTextNode(part.text) : link(doc, part.url, part.text)));
}
