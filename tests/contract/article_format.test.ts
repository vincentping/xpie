// 契约测试：长文的 article.md 与 meta.json 的 article（契约 §4.2）。
// 被测模块 src/lib/workspace/article_markdown.ts（纯函数）；还不存在时显示为 TODO：
//   renderArticle(meta: Meta, blocks: readonly ArticleBlock[], files: readonly string[]): string
//     files[i]：XArticle.media[i] 的文件路径，相对工作空间根目录（meta.media[].file）
//   parseArticleMarkdown(text: string): ViewBlock[] | null
//     解析扩展自己写的 article.md，返回开头的 --- 之后的内容；没有 --- 时为 null。边栏用它排版，不用通用的 Markdown 解析库。
//     ViewBlock 与 ArticleBlock 相同，只有媒体不同：{ type: "media"; file: string; media_type: "photo" | "video" | "animated_gif"; caption: string }
//   articlePlainText(text: string): string    正文的纯文字，搜索用：没有标记与转义，含代码与图片说明，不含开头部分

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMaterial } from "./material_validator.ts";
import { parseXResponse, type CapturedOperation } from "../../src/lib/x/timeline.ts";
import { ARTICLE, ARTICLE_ID, POST } from "../helpers/article_samples.ts";

type Obj = Record<string, any>;
type Module = { renderArticle(meta: Obj, blocks: readonly Obj[], files: readonly string[]): string; parseArticleMarkdown(text: string): Obj[] | null; articlePlainText(text: string): string };
const MODULE = join(import.meta.dirname, "..", "..", "src", "lib", "workspace", "article_markdown.ts");
const ready = existsSync(MODULE);
const options = ready ? {} : { todo: "待实现 src/lib/workspace/article_markdown.ts" };
const { renderArticle, parseArticleMarkdown, articlePlainText } = (ready ? await import(pathToFileURL(MODULE).href) : {}) as Module;

const FILES = ["images/2026-12/20261223_example_P_1.jpg", "images/2026-12/20261223_example_P_2.jpg", "images/2026-12/20261223_example_P_3.png", "videos/2026-12/20261223_example_P_4.mp4"].map((f) => `media/${f.replace("P", POST)}`);
const META = {
  post_id: POST, url: `https://x.com/i/status/${POST}`, posted_at: "2026-12-23T08:00:00.000Z", saved_at: "2026-12-23T09:00:00.000Z",
  author: { rest_id: "44196397", handle: "example", name: "Example" }, text: "https://t.co/abc", lang: null,
  conversation_id: POST, in_reply_to_post_id: null, quoted_post_id: null,
  media: ARTICLE.media.map((m, i) => ({ ...m, file: FILES[i]!, status: m.type === "video" ? "on_demand" : "pending" })),
  source: "intercept", article: { id: ARTICLE_ID, title: ARTICLE.title, preview: ARTICLE.preview, full_text: true },
};

const EXPECTED = `# 如何写 \\*长文\\* \\<b\\>

- 作者：Example (@example)
- 原文：<https://x.com/i/status/${POST}>
- 发布时间：2026-12-23T08:00:00.000Z
- 保存时间：2026-12-23T09:00:00.000Z

---

![](../../../${FILES[0]})

第一段，**加粗**和[链接](https://example.com/a_%28b%29?q=1&amp=2)。  
第二行  
另起一段

## 大标题

### 小标题

- 甲
- 乙

1. 一
2. 二

> 引文

![图一的说明](../../../${FILES[1]})

![](../../../${FILES[2]})

[视频](../../../${FILES[3]})

---

\`\`\`python
print('*x*')

# 注释
\`\`\`

<https://x.com/i/status/1000000000000000802>

（这里的内容没有保存，请看原文：找不到的图）

（这里的内容没有保存，请看原文）

![](../../../${FILES[1]})

结尾 \\<img src=x onerror=alert(1)\\>
`;

test("article.md 的写法（契约 §4.2）", options, () => assert.equal(renderArticle(META, ARTICLE.blocks, FILES), EXPECTED));

const paragraph = (...spans: Obj[]) => ({ type: "paragraph", spans });
const body = (blocks: Obj[]): string => renderArticle(META, blocks, FILES).split("\n---\n\n")[1]!;
const textOf = (b: Obj): string => (b.spans as Obj[]).map((s) => s.text).join("");

test("开头：没有名称、handle 或标题时仍可读，标题中的换行变成空格", options, () => {
  const head = (author: Obj, title = "标题") => renderArticle({ ...META, author: { ...META.author, ...author }, article: { ...META.article, title } }, [], []).split("\n");
  assert.equal(head({ name: null })[2], "- 作者：@example");
  assert.equal(head({ handle: null })[2], "- 作者：Example");
  assert.equal(head({ handle: null, name: null })[2], "- 作者：44196397");
  assert.equal(head({ name: "A\n---\n*B*" })[2], "- 作者：A --- \\*B\\* (@example)");
  assert.equal(head({}, "一\n二")[0], "# 一 二");
  assert.equal(head({}, " ")[0], "# 长文");
});

test("像标记的文字不会变成格式，读回来与原文相同", options, () => {
  const samples = ["# 不是标题", "- 不是列表", "+ x", "1. 不是编号", "12) x", "> 不是引用", "---", "===", "```", "~~~", "| a | b |", "**x** _y_ `z`", "snake_case_name", "[a](https://example.com)", "![a](b)", "<script>", "&amp; &#35;", "a\\*b", "\\", "https://example.com/a_b_c?x=1&y=2", "<https://x.com/i/status/1>", "a*", "*", "$x$ #tag @who"];
  for (const type of ["paragraph", "bullet", "number", "quote", "heading1", "heading2"]) {
    const blocks = samples.map((text) => ({ type, spans: [{ text }] }));
    const back = parseArticleMarkdown(renderArticle(META, blocks, FILES))!;
    assert.deepEqual(back.filter((b) => b.type === type).map(textOf), samples, type);
    assert.equal(back.length, samples.length, type);
  }
});

test("加粗、斜体：标记贴着文字，标点与空白在外面；读回来文字不变", options, () => {
  assert.equal(body([paragraph({ text: "“重点。” ", bold: true }, { text: "后文" })]), "“**重点**。” 后文\n");
  assert.equal(body([paragraph({ text: "a " }, { text: "斜", italic: true }, { text: " b " }, { text: "粗斜", bold: true, italic: true })]), "a *斜* b ***粗斜***\n");
  assert.equal(body([paragraph({ text: "！？", bold: true })]), "！？\n");
  // 紧挨着的两段不同格式无法用 Markdown 清楚地表示：后一段不加标记。
  assert.equal(body([paragraph({ text: "甲", bold: true }, { text: "乙", italic: true })]), "**甲**乙\n");
});

test("换行：段落与列表用行尾两个空格，引用每行都有 >，标题变成空格；空行不保留", options, () => {
  assert.equal(body([{ type: "bullet", spans: [{ text: "一\n二" }] }, { type: "number", spans: [{ text: "一\n\n二" }] }]), "- 一  \n  二\n\n1. 一  \n   二\n");
  assert.equal(body([{ type: "quote", spans: [{ text: "一\n# 二\n" }] }, { type: "heading2", spans: [{ text: "一\n二" }] }]), "> 一  \n> \\# 二\n\n### 一 二\n");
  assert.equal(body([paragraph({ text: "一\r\n二" })]), "一  \n二\n");
});

test("编号在中断后重新从 1 开始；代码中有 ``` 时用更长的围栏", options, () => {
  const number = (text: string) => ({ type: "number", spans: [{ text }] });
  assert.equal(body([number("a"), number("b"), paragraph({ text: "x" }), number("c")]), "1. a\n2. b\n\nx\n\n1. c\n");
  assert.equal(body([{ type: "code", lang: "", text: "```\nx\n```" }]), "````\n```\nx\n```\n````\n");
});

test("读回来：与写入的结构一致；没有 --- 时为 null，不抛出", options, () => {
  const back = parseArticleMarkdown(EXPECTED)!;
  assert.deepEqual(back.map((b) => b.type), ARTICLE.blocks.map((b) => b.type));
  assert.deepEqual(back[9], { type: "media", file: FILES[1], media_type: "photo", caption: "图一的说明" });
  assert.deepEqual(back[11], { type: "media", file: FILES[3], media_type: "video", caption: "" });
  assert.deepEqual(back[13], ARTICLE.blocks[13]);
  assert.deepEqual(back[14], ARTICLE.blocks[14]);
  assert.deepEqual(back[15], ARTICLE.blocks[15]);
  assert.deepEqual(back[1]!.spans.slice(0, 3), [{ text: "第一段，" }, { text: "加粗", bold: true }, { text: "和" }]);
  assert.equal(back[1]!.spans[3].url, "https://example.com/a_%28b%29?q=1&amp=2");
  for (const text of ["", "x", "# 标题\n"]) assert.equal(parseArticleMarkdown(text), null);
});

test("被人改过的 article.md：危险的链接与路径不会变成链接或媒体，不抛出", options, () => {
  const back = parseArticleMarkdown("# x\n\n---\n\n[a](javascript:alert(1))\n\n![b](../../../media/images/../../secret.jpg)\n\n![c](https://evil.example/a.jpg)\n\n**没有结尾\n\n```\n没有结尾")!;
  assert.ok(!back.some((b) => b.type === "media" && b.file.includes("..")) && !back.some((b) => (b.spans ?? []).some((s: Obj) => s.url !== undefined && !/^https?:/.test(s.url))));
  assert.ok(!back.some((b) => b.type === "media" && !b.file.startsWith("media/")));
});

test("搜索用的纯文字：没有标记，加粗处不断开，含代码与图片说明，不含开头", options, () => {
  const text = articlePlainText(EXPECTED);
  for (const word of ["第一段，加粗和链接。", "print('*x*')", "图一的说明", "<img src=x"]) assert.ok(text.includes(word), word);
  for (const word of ["**", "example.com", "发布时间", "media/", "\\<"]) assert.ok(!text.includes(word), word);
  assert.equal(articlePlainText(""), "");
});

test("真实响应：写出再读回，块的种类与文字都不变", options, () => {
  const dir = join(import.meta.dirname, "..", "fixtures", "x", "TweetResultByRestId");
  for (const name of readdirSync(dir)) {
    const result = parseXResponse("TweetResultByRestId" as CapturedOperation, readFileSync(join(dir, name), "utf8"));
    assert.equal(result.status, "ok");
    const article = (result.status === "ok" ? (result.posts[0] as unknown as Obj) : {}).article as Obj;
    const files = article.media.map((m: Obj, i: number) => `media/${m.type === "photo" ? "images" : "videos"}/2026-12/x_${i + 1}.${m.type === "photo" ? "jpg" : "mp4"}`);
    const back = parseArticleMarkdown(renderArticle(META, article.blocks, files))!;
    assert.deepEqual(back.map((b) => b.type), article.blocks.map((b: Obj) => b.type), name);
    const squeeze = (blocks: Obj[]) => blocks.map((b) => (b.spans === undefined ? (b.text ?? b.caption ?? "") : textOf(b)).replace(/\s+/g, ""));
    assert.deepEqual(squeeze(back), squeeze(article.blocks), name);
  }
});

// —— 校验器自己的测试：不依赖实现 ——

const files = (meta: Obj, article?: string) => {
  const map = new Map([["meta.json", new TextEncoder().encode(`${JSON.stringify(meta, null, 2)}\n`)]]);
  if (article !== undefined) map.set("article.md", new TextEncoder().encode(article));
  return map;
};

test("校验器：长文素材合规；没有 article 字段的普通素材不变", () => {
  assert.deepEqual(checkMaterial(files(META, EXPECTED), POST), { errors: [], warnings: [], state: "complete" });
  const { article, ...plain } = META;
  assert.deepEqual(checkMaterial(files(plain), POST).errors, []);
  assert.deepEqual(checkMaterial(files({ ...META, article: { ...article, full_text: false } }), POST).errors, []);
  assert.equal(checkMaterial(files(plain, EXPECTED), POST).warnings.length, 1, "普通素材目录中的 article.md 是契约之外的文件");
});

test("校验器：能发现不合规的长文素材", () => {
  const bad = (meta: Obj, article: string | undefined, pattern: RegExp): void => assert.match(checkMaterial(files(meta, article), POST).errors.join("\n"), pattern);
  bad(META, undefined, /没有 article\.md/);
  bad({ ...META, article: null }, undefined, /article 应为对象/);
  bad({ ...META, article: { id: ARTICLE_ID, title: "x", preview: "" } }, EXPECTED, /article 的字段/);
  bad(META, EXPECTED.replace("# ", ""), /第一行/);
  bad(META, EXPECTED.replaceAll("\n---\n", "\n"), /---/);
  bad(META, EXPECTED.replaceAll("\n", "\r\n"), /CR/);
  bad(META, EXPECTED.replace(FILES[1]!, "media/images/2026-12/other.jpg"), /other\.jpg/);
  bad({ ...META, media: Array.from({ length: 101 }, () => META.media[0]) }, EXPECTED, /超过 100 项/);
});
