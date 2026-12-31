// 列表、媒体墙的元素：正文、译文、作者名、标签按文本插入（碰 innerHTML 一类接口即失败）；媒体只用 blob: 地址。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { authorName, renderCard, renderCell, renderIncomplete, sourceLine } from "./material_list.ts";
import { bindMedia, isBlobUrl, type MediaElement } from "./media_urls.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";

const messages = JSON.parse(readFileSync(join(import.meta.dirname, "../../../static/_locales/zh_CN/messages.json"), "utf8")) as Record<string, { message: string }>;
(globalThis as { chrome?: unknown }).chrome = { i18n: { getMessage: (key: string, values: string[]) => messages[key]!.message.replace(/\$(\d)/g, (_m, n: string) => values[Number(n) - 1] ?? "") } };

class FakeElement {
  textContent: string | null = null;
  className = "";
  children: FakeElement[] = [];
  attrs: Record<string, string> = {};
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  get tagName(): string {
    return this.tag.toUpperCase();
  }
  get childElementCount(): number {
    return this.children.length;
  }
  append(...nodes: FakeElement[]): void {
    this.children.push(...nodes);
  }
  replaceChildren(...nodes: FakeElement[]): void {
    this.children = nodes;
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  removeAttribute(name: string): void {
    delete this.attrs[name];
  }
  load(): void {}
  set innerHTML(_value: string) {
    throw new Error("不应使用 innerHTML");
  }
  set outerHTML(_value: string) {
    throw new Error("不应使用 outerHTML");
  }
  insertAdjacentHTML(): void {
    throw new Error("不应使用 insertAdjacentHTML");
  }
  set src(_value: string) {
    throw new Error("媒体地址只经 setAttribute 设置，便于检查");
  }
  all(): FakeElement[] {
    return this.children.flatMap((c) => [c, ...c.all()]);
  }
  text(): string {
    return [this.textContent ?? "", ...this.children.map((c) => c.text())].join("");
  }
}

const doc = { createElement: (tag: string) => new FakeElement(tag) } as unknown as Document;
const fake = (node: unknown): FakeElement => node as FakeElement;
const MALICIOUS = `<img src=x onerror="alert(1)"><script>alert(2)</script>&lt;b&gt;`;

const ENTRY: MaterialEntry = {
  post_id: "1870000000000000001",
  url: "https://x.com/i/status/1870000000000000001",
  saved_at: "2026-12-20T08:00:00.000Z",
  posted_at: "2026-12-18T15:30:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: `<b>${MALICIOUS}</b>` },
  text: MALICIOUS,
  lang: "en",
  translation: { text: `译文 ${MALICIOUS}`, target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T07:59:00.000Z" },
  noted: true, tags: [MALICIOUS], note: MALICIOUS,
  media: [
    { type: "photo", file: "media/images/2026-12/20261220_test_author_1870000000000000001_1.jpg", status: "downloaded", exists: true },
    { type: "animated_gif", file: "media/gifs/2026-12/20261220_test_author_1870000000000000001_2.mp4", status: "downloaded", exists: true },
    { type: "video", file: "media/videos/2026-12/20261220_test_author_1870000000000000001_3.mp4", status: "on_demand", exists: false },
    { type: "photo", file: "media/images/2026-12/20261220_test_author_1870000000000000001_4.jpg", status: "pending", exists: false },
  ],
  article: null,
  links: [],
  quoted: null,
  thread: null,
  media_complete: false,
  problem: null,
};

test("正文、译文、作者名、标签中的 HTML 标记原样作为文字，不生成元素", () => {
  const { node, thumb } = renderCard(doc, ENTRY);
  const all = fake(node).all();
  assert.deepEqual([...new Set(all.map((e) => e.tag))].sort(), ["button", "img", "span"], "只生成本模块自己的元素");
  const texts = all.map((e) => e.textContent);
  for (const text of [MALICIOUS, `译文 ${MALICIOUS}`, authorName(ENTRY.author)]) assert.ok(texts.includes(text), text);
  assert.ok(texts.indexOf(`译文 ${MALICIOUS}`) < texts.indexOf(MALICIOUS), "先显示译文");
  assert.equal(thumb!.file, ENTRY.media[0]!.file);
  assert.match(fake(node).text(), /有备注.*媒体未齐.*4 个/);
  assert.equal(all.find((e) => e.attrs["data-xpie-material"] !== undefined)!.attrs["data-xpie-material"], ENTRY.post_id);
});

test("媒体墙：GIF 与视频有标记；没有下载的显示占位，不设地址", () => {
  const cells = ENTRY.media.map((_m, i) => renderCell(doc, ENTRY, i));
  assert.deepEqual(cells.map((c) => c.thumb?.file ?? null), [ENTRY.media[0]!.file, ENTRY.media[1]!.file, null, null]);
  assert.match(fake(cells[1]!.node).text(), /GIF/);
  assert.match(fake(cells[2]!.node).text(), /视频还没有下载/);
  assert.ok(cells.flatMap((c) => fake(c.node).all()).every((e) => e.attrs.src === undefined));
});

test("很长的正文只放开头", () => {
  const { node } = renderCard(doc, { ...ENTRY, translation: null, text: "长".repeat(10_000) });
  assert.ok(fake(node).text().length < 600);
});

test("复制出处", () => {
  assert.equal(sourceLine(ENTRY), "原帖：@test_author https://x.com/i/status/1870000000000000001");
  assert.equal(sourceLine({ ...ENTRY, author: { ...ENTRY.author, handle: null, name: "某人" } }), "原帖：某人 https://x.com/i/status/1870000000000000001");
});

test("媒体地址只用 blob:；看不见时释放；读文件期间离开的不再显示", async () => {
  assert.deepEqual(["blob:chrome-extension://abc/1", "https://pbs.twimg.com/a.jpg", null].map(isBlobUrl), [true, false, false]);
  let made = "blob:chrome-extension://abc/1";
  const revoked: string[] = [];
  const urls = { createObjectURL: () => made, revokeObjectURL: (url: string) => void revoked.push(url) };
  const image = new FakeElement("video");
  const bound = bindMedia(image as unknown as MediaElement, "media/a", { mediaFile: async () => new Blob(["x"]) }, urls);
  assert.equal(await bound.show(), true);
  assert.equal(image.attrs.src, made);
  bound.hide();
  assert.equal(image.attrs.src, undefined);
  assert.deepEqual(revoked, [made]);
  const late = bound.show();
  bound.hide();
  assert.equal(await late, true);
  assert.equal(image.attrs.src, undefined);
  made = "https://pbs.twimg.com/a.jpg";
  assert.equal(await bound.show(), false);
  assert.equal(image.attrs.src, undefined);
  const gone = bindMedia(image as unknown as MediaElement, "media/a", { mediaFile: async () => null }, urls);
  assert.equal(await gone.show(), false);
});

test("未完成的保存按文本列出", () => {
  const container = new FakeElement("ul");
  renderIncomplete(doc, container as unknown as HTMLElement, ["1870000000000000002"]);
  assert.equal(container.children.length, 1);
  assert.match(container.children[0]!.textContent ?? "", /^materials\/x\/1870000000000000002\/：只有 note\.json/);
});
