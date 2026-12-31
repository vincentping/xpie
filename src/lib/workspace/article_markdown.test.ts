// article.md 的边界情况；写法与主要规则由 tests/contract/article_format.test.ts 检查。
import { test } from "node:test";
import assert from "node:assert/strict";
import { articlePlainText, parseArticleMarkdown, renderArticle } from "./article_markdown.ts";
import type { ArticleBlock, ArticleSpan } from "../x/article.ts";
import type { ArticleMeta, Meta } from "./material_format.ts";

const META: Meta & { article: ArticleMeta } = {
  post_id: "1", url: "https://x.com/i/status/1", posted_at: "2026-12-23T08:00:00.000Z", saved_at: "2026-12-23T09:00:00.000Z",
  author: { rest_id: "2", handle: "_a_", name: null }, text: "", lang: null, conversation_id: null, in_reply_to_post_id: null, quoted_post_id: null,
  media: [], source: "intercept", article: { id: "9", title: "用 C #", preview: "", full_text: true },
};
const render = (blocks: ArticleBlock[], files: Array<string | undefined> = []): string => renderArticle(META, blocks, files);
const body = (...spans: ArticleSpan[]): string => render([{ type: "paragraph", spans }]).split("\n---\n\n")[1]!;
const back = (...spans: ArticleSpan[]): ArticleSpan[] => {
  const [block, ...rest] = parseArticleMarkdown(render([{ type: "paragraph", spans }]))!;
  assert.equal(rest.length, 0);
  assert.ok(block !== undefined && "spans" in block);
  return block.spans;
};

test("开头：标题末尾的 # 与作者名中的 _ 不会变成标记", () => {
  const lines = render([]).split("\n");
  assert.equal(lines[0], "# 用 C \\#");
  assert.equal(lines[2], "- 作者：@\\_a\\_");
});

test("分在几段里的行首标记、链接前的感叹号、像实体的地址：不改变含义，读回来相同", () => {
  assert.equal(body({ text: "1" }, { text: ". 甲", bold: true }), "1\\. **甲**\n");
  assert.equal(body({ text: "看!" }, { text: "这里", url: "https://example.com/" }), "看\\![这里](https://example.com/)\n");
  const url = "https://example.com/?a=1&amp;b=2";
  assert.deepEqual(back({ text: "x", url }), [{ text: "x", url }]);
  assert.deepEqual(back({ text: "甲", bold: true }, { text: "*乙*" }), [{ text: "甲", bold: true }, { text: "*乙*" }]);
});

test("同一个链接被加粗分成几段：合成一个；链接文字中的换行变成空格；两端空白在外面", () => {
  const url = "https://example.com/";
  assert.equal(body({ text: "一 ", url }, { text: "二\n三 ", bold: true, url }, { text: "四" }), "[一 二 三](https://example.com/) 四\n");
});

test("全角空格缩进保留；只有空白的行不写；段落全是空白时跳过", () => {
  assert.equal(body({ text: "　　一\n　\n    二" }), "　　一  \n二\n");
  assert.deepEqual(parseArticleMarkdown(render([{ type: "bullet", spans: [{ text: " \n" }] }])), []);
});

test("没有文件的媒体写成没有保存；GIF 有自己的写法；说明中的方括号读回来相同", () => {
  const file = "media/gifs/2026-12/20261223_1_1.mp4";
  const text = render([{ type: "media", media: 0, caption: "a[1]：b" }, { type: "media", media: 1, caption: "丢" }], [file, undefined]);
  assert.ok(text.includes(`[GIF：a\\[1\\]：b](../../../${file})`));
  assert.deepEqual(parseArticleMarkdown(text), [{ type: "media", file, media_type: "animated_gif", caption: "a[1]：b" }, { type: "missing", text: "丢" }]);
  assert.equal(articlePlainText(text), "a[1]：b\n丢");
});

test("很长、很怪的文字也很快写完、读完", () => {
  const started = performance.now();
  for (const unit of ["*", "[", "!", " ", "。", "`", "\\", "a_", "#"]) {
    const text = unit.repeat(100_000 / unit.length) + "x";
    const file = render([{ type: "paragraph", spans: [{ text, bold: true }, { text, url: "https://example.com/" }] }]);
    assert.ok(parseArticleMarkdown(file) !== null);
    assert.ok(parseArticleMarkdown(`---\n${text}`) !== null);
  }
  assert.ok(performance.now() - started < 5000, `${performance.now() - started} 毫秒`);
});
