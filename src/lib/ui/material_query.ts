// 素材的搜索与筛选。纯函数，在内存中的索引上做，不读文件。

import { language } from "../i18n/index.ts";
import { articlePlainText } from "../workspace/article_markdown.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";

export type MaterialQuery = {
  text: string;
  /** 选了几个就都要有，完全一致。 */
  tags: readonly string[];
  media: "photo" | "animated_gif" | "video" | null;
  /** 作者的 rest_id。 */
  author_id: string | null;
};

/** 比较用的写法：全角与半角相同，不分大小写。 */
export function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

/** 每条素材可搜索的文字只整理一次；索引更新时条目是新对象，会重新整理。 */
const searchable = new WeakMap<MaterialEntry, string>();

function quotedText(quoted: MaterialEntry["quoted"]): string[] {
  return !quoted ? [] : [quoted.text, quoted.article_title ?? "", quoted.author.name ?? "", quoted.author.handle === null ? "" : `@${quoted.author.handle}`];
}

function searchText(entry: MaterialEntry): string {
  let text = searchable.get(entry);
  if (text === undefined) {
    const { name, handle } = entry.author;
    const { article } = entry;
    const long = !article ? [] : [article.title, article.preview, articlePlainText(article.markdown ?? "")];
    const cited = quotedText(entry.quoted);
    const thread = (entry.thread?.posts ?? []).flatMap((p) => [p.text, p.translation?.text ?? "", p.article_title ?? "", ...quotedText(p.quoted)]);
    text = fold([entry.text, entry.translation?.text ?? "", entry.note, ...long, ...cited, ...thread, ...entry.tags, name ?? "", handle === null ? "" : `@${handle}`].join("\n"));
    searchable.set(entry, text);
  }
  return text;
}

/** 符合全部条件的素材，保持原来的顺序。文字按空白分词，每个词都要出现（按字面匹配）。 */
export function queryMaterials(entries: readonly MaterialEntry[], query: MaterialQuery): MaterialEntry[] {
  const words = fold(query.text).split(/\s+/).filter((word) => word !== "");
  return entries.filter(
    (entry) =>
      (query.author_id === null || entry.author.rest_id === query.author_id) &&
      (query.media === null || entry.media.some((m) => m.type === query.media)) &&
      query.tags.every((tag) => entry.tags.includes(tag)) &&
      (words.length === 0 || words.every((word) => searchText(entry).includes(word))),
  );
}

/** 每个标签的条数（素材，或用户档案）：从多到少，条数相同按标签文字。 */
export function tagCounts(entries: ReadonlyArray<{ tags: readonly string[] }>): Array<{ tag: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of entries) for (const tag of entry.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  const { compare } = new Intl.Collator(language() === "zh_CN" ? "zh-CN" : "en");
  return [...counts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || compare(a.tag, b.tag));
}
