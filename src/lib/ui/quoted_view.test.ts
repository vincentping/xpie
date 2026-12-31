import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeNode, fakeDocument } from "../../../tests/helpers/fake_document.ts";
import type { QuotedMeta } from "../workspace/material_format.ts";
import { expandLinks, linkedText, splitLinks, withoutAutoLinks } from "./linked_text.ts";
import { renderQuoted } from "./quoted_view.ts";


const links = [{ url: "https://t.co/aB1", expanded_url: "https://example.com/a?b=1&c=2" }];
const nodes = (list: Node[]): FakeNode[] => list as unknown as FakeNode[];

test("短链接换成真实网址；不认识的照原样；只认完整的短链接", () => {
  assert.deepEqual(splitLinks("看 https://t.co/aB1 和 https://t.co/aB1x 与 https://t.co/zz", links), [
    { text: "看 ", url: null },
    { text: links[0]!.expanded_url, url: links[0]!.expanded_url },
    { text: " 和 ", url: null },
    { text: "https://t.co/aB1x", url: null },
    { text: " 与 ", url: null },
    { text: "https://t.co/zz", url: null },
  ]);
  assert.deepEqual(splitLinks("", links), []);
});

test("去掉末尾 X 自动加的短链接，连同前面的空白；遇到作者写的就停；不在末尾的不动", () => {
  const cases: Array<[string, string]> = [
    ["正文 https://t.co/zz", "正文"],
    ["正文\n\nhttps://t.co/zz https://t.co/yy\n", "正文"],
    ["https://t.co/zz", ""],
    ["看 https://t.co/aB1 https://t.co/zz", "看 https://t.co/aB1"],
    ["看 https://t.co/zz https://t.co/aB1", "看 https://t.co/zz https://t.co/aB1"],
    // 只是开头相同的不算作者写的。
    ["看 https://t.co/aB1x", "看"],
    ["https://t.co/zz 在前面", "https://t.co/zz 在前面"],
    ["没有链接，末尾的空白照原样 \n", "没有链接，末尾的空白照原样 \n"],
    ["", ""],
  ];
  for (const [text, expected] of cases) assert.equal(withoutAutoLinks(text, links), expected);
  assert.equal(expandLinks("看 https://t.co/aB1 https://t.co/zz", links), `看 ${links[0]!.expanded_url}`);
  assert.deepEqual(nodes(linkedText(fakeDocument, "正文 https://t.co/zz", links)).map((n) => n.textContent), ["正文"]);
});

test("网址不是 http、https 的不变成链接", () => {
  for (const expanded_url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"]) {
    assert.deepEqual(splitLinks("https://t.co/aB1", [{ url: "https://t.co/aB1", expanded_url }]), [{ text: "https://t.co/aB1", url: null }]);
  }
});

test("生成的链接在新标签页打开、不带来源；文字中的标签按文本显示", () => {
  const [text, a] = nodes(linkedText(fakeDocument, "<img src=x> https://t.co/aB1", links));
  assert.deepEqual([text!.tag, text!.textContent], ["#text", "<img src=x> "]);
  assert.deepEqual([a!.tag, a!.href, a!.textContent, a!.target, a!.rel], ["a", links[0]!.expanded_url, links[0]!.expanded_url, "_blank", "noopener noreferrer"]);
});

const quoted = (extra: Partial<QuotedMeta> = {}): QuotedMeta => ({
  post_id: "7",
  author: { rest_id: "9", handle: "someone", name: "某人" },
  posted_at: "2026-12-18T15:30:00.000Z",
  lang: "ja",
  text: "原文 https://t.co/aB1",
  links,
  ...extra,
});
const render = (q: QuotedMeta): FakeNode => renderQuoted(fakeDocument, q) as unknown as FakeNode;

test("被引用的帖子：作者、原帖链接、文字与真实网址", () => {
  const box = render(quoted());
  assert.equal(box.attributes.get("data-xpie-quoted"), "7");
  assert.match(box.textContent, /某人.*@someone/);
  assert.match(box.textContent, /原文 https:\/\/example\.com/);
  assert.deepEqual(box.all("a").map((a) => a.href), ["https://x.com/i/status/7", links[0]!.expanded_url]);
});

test("被引用的帖子只有图片：不留空的正文", () => {
  const bodies = (q: QuotedMeta): string[] => render(q).all("div").filter((d) => d.className === "body").map((d) => d.textContent);
  assert.deepEqual(bodies(quoted({ text: "https://t.co/zz" })), []);
  assert.deepEqual(bodies(quoted({ text: "原文 https://t.co/zz" })), ["原文"]);
});

test("被引用的长文：显示标题；正文只有一个链接时不重复，另有文字时照常显示", () => {
  const only = render(quoted({ article_title: "长文标题", text: "https://t.co/aB1" }));
  assert.match(only.textContent, /长文标题/);
  assert.doesNotMatch(only.textContent, /example\.com/);
  assert.match(render(quoted({ article_title: "长文标题" })).textContent, /长文标题.*原文/);
});
