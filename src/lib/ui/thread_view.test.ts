import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeNode, fakeDocument } from "../../../tests/helpers/fake_document.ts";
import type { IndexedThreadPost } from "../workspace/material_scan.ts";
import { renderThreadPost } from "./thread_view.ts";


const POST: IndexedThreadPost = {
  post_id: "12",
  posted_at: "2026-12-30T08:00:00.000Z",
  text: "@reader <b>正文</b> https://t.co/aB1",
  lang: "en",
  translation: { text: "@reader 译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-30T08:00:00.000Z" },
  media: [3, 4],
  reply_prefix: "@reader ",
  links: [{ url: "https://t.co/aB1", expanded_url: "https://example.com/a" }],
  quoted: null,
  article_title: null,
};
const render = (more: Partial<IndexedThreadPost> = {}) => {
  const { node, media } = renderThreadPost(fakeDocument, { ...POST, ...more }, 2);
  return { node: node as unknown as FakeNode, media };
};
const texts = (node: FakeNode): string[] => node.all("div").filter((d) => d.className === "body").map((d) => d.textContent);

test("整串中的一条：去掉开头的“@某人 ”，标签按文字显示，链接是真实网址；每个媒体一个位置", () => {
  const { node, media } = render();
  assert.equal(node.attributes.get("data-xpie-thread-post"), "12");
  assert.deepEqual(texts(node), ["<b>正文</b> https://example.com/a", "译文"]);
  assert.deepEqual(node.all("a").map((a) => a.href), ["https://x.com/i/status/12", "https://example.com/a"]);
  assert.equal(media.length, 2);
});

test("只有图片的没有原文；长文显示标题，不重复显示链接；自己写的 @ 保留", () => {
  assert.deepEqual(texts(render({ text: "@reader ", translation: null }).node), []);
  const article = render({ text: "https://t.co/aB1", reply_prefix: "", translation: null, article_title: "一篇长文" }).node;
  assert.deepEqual([texts(article), article.all("b").at(-1)?.textContent], [[], "一篇长文"]);
  assert.deepEqual(texts(render({ text: "@reader 谢谢", reply_prefix: "", translation: null }).node), ["@reader 谢谢"]);
});

test("末尾自动加的短链接不显示；去掉后没有文字的，原文与译文都不留空", () => {
  const auto = "https://t.co/zz";
  const translation = { ...POST.translation!, text: `@reader ${auto}` };
  assert.deepEqual(texts(render({ text: `@reader ${auto}`, translation }).node), []);
  assert.deepEqual(texts(render({ text: `@reader 正文 ${auto}`, translation }).node), ["正文"]);
});

test("被引用的帖子跟在这一条里", () => {
  const { node } = render({ quoted: { post_id: "7", posted_at: POST.posted_at, author: { rest_id: "9", handle: null, name: "某人" }, text: "引用", lang: null } });
  assert.ok(node.all("div").some((d) => d.attributes.get("data-xpie-quoted") === "7"));
});
