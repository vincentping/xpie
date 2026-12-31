// 长文解析的边界情况；主要的规则由 tests/parsing/article_20261223.test.ts 检查。
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseArticle, type ArticleBlock } from "./article.ts";

const image = (id: string) => ({ media_id: id, media_info: { __typename: "ApiImage", original_img_url: `https://pbs.twimg.com/media/${id}.jpg` } });
const atomic = (key: number, text = " ") => ({ type: "atomic", text, entityRanges: [{ key, offset: 0, length: 1 }], inlineStyleRanges: [] });
const article = (blocks: object[], entities: object[], media: object[] = []) =>
  parseArticle({ article_results: { result: { rest_id: "9", title: "t", preview_text: "p", media_entities: media, content_state: { blocks, entityMap: entities.map((value, key) => ({ key: String(key), value })) } } } })!;
const code = (markdown: string): ArticleBlock => article([atomic(0)], [{ type: "MARKDOWN", data: { markdown } }]).blocks![0]!;

test("代码：整段是一个围栏时取出语言；围栏里有更短的围栏照常；不是一个围栏的原样保留", () => {
  assert.deepEqual(code("```ts\na\n\nb\n```\n"), { type: "code", lang: "ts", text: "a\n\nb" });
  assert.deepEqual(code("````\n```\nx\n```\n````"), { type: "code", lang: "", text: "```\nx\n```" });
  assert.deepEqual(code("```\n```"), { type: "code", lang: "", text: "" });
  for (const raw of ["```js\na\n```\n说明\n```js\nb\n```", "| a |\n| - |", "```js\n没有结尾", "```"]) assert.deepEqual(code(raw), { type: "code", lang: "", text: raw });
});

test("封面与插图最多 80 个：超出的写成没有保存，说明保留；重复的不另算", () => {
  const all = Array.from({ length: 82 }, (_, i) => image(String(i)));
  const items = [...all.keys(), 0].map((i) => ({ type: "MEDIA", data: { caption: `说明${i}`, mediaItems: [{ mediaId: String(i) }] } }));
  const { media, blocks } = article(items.map((_, i) => atomic(i)), items, all);
  assert.equal(media.length, 80);
  assert.deepEqual(blocks!.slice(79), [{ type: "media", media: 79, caption: "说明79" }, { type: "missing", text: "说明80" }, { type: "missing", text: "说明81" }, { type: "media", media: 0, caption: "说明0" }]);
});

test("atomic 块自己带文字时文字也留下；entity 找不到时为没有保存；只有空白时算没有全文", () => {
  assert.deepEqual(article([atomic(5, "文字")], []).blocks, [{ type: "missing", text: "" }, { type: "paragraph", spans: [{ text: "文字" }] }]);
  assert.equal(article([{ type: "unstyled", text: " " }], []).blocks, null);
});

test("标题太长时截断，不截断在表情中间；不是长文时为 null", () => {
  const result = { rest_id: "9", title: `${"长".repeat(999)}😀` };
  assert.equal(parseArticle({ article_results: { result } })!.title, "长".repeat(999));
  for (const value of [undefined, null, {}, { article_results: {} }, { article_results: { result: { rest_id: "x" } } }]) assert.equal(parseArticle(value), null);
});
