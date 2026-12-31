// 端到端测试：X 长文——/article/ 页的按钮、从列表存摘要后补全、按钮位置、嵌入帖子、边栏排版。
// 不访问真实 x.com，请求由 routeX 回放。测试入口见 material_loop.spec.ts 开头。
// 边栏详情中的长文：[data-xpie-article]；复制 article.md 路径的按钮：[data-xpie-control="copy_article_path"]。
// 网页结构按真实的 X 简化：/article/ 页的操作栏不在 article[data-testid="tweet"] 里；/status/ 页上下各有一条，嵌入帖子在长文内部。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";
import { ARTICLE, ARTICLE_ID, EMBEDDED, POST, rawPost, singleResponse, timelineResponse } from "../helpers/article_samples.ts";

const READY = existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "x", "article.ts"));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
// 只存了摘要时的按钮与提示。
const PROMPTS_READY = READY && readFileSync(join(import.meta.dirname, "..", "..", "src", "lib", "ui", "post_buttons.ts"), "utf8").includes("export function saveButton(");

const bar = (id: string) => `<div role="group" id="${id}"><button data-testid="reply">r</button><button data-testid="like">l</button></div>`;
const time = (id: string) => `<a href="/example/status/${id}"><time datetime="2026-12-23T08:00:00.000Z">Dec 23</time></a>`;
const page = (body: string, operation: string, more = "") => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><main>${body}</main>
<script>fetch("/i/api/graphql/art001/${operation}?variables=%7B%7D").then((r) => r.text());${more}</script></body></html>`;
const embedded = `<div><article data-testid="tweet" id="embedded">${time(EMBEDDED)}<div data-testid="tweetText">embedded</div>${bar("embedded_bar")}</article></div>`;

const HOME = page(`<article data-testid="tweet" id="home">${time(POST)}${bar("home_bar")}</article>`, "HomeTimeline");
// 站内点开：上方的操作栏比下方的晚出现（按钮可能因此挂到文末）。
const STATUS = page(
  `<article data-testid="tweet" id="open"><div id="top"></div><div id="long">${embedded}</div>${time(POST)}${bar("lower")}</article>`,
  "TweetDetail",
  `setTimeout(() => { document.getElementById("top").innerHTML = ${JSON.stringify(bar("upper"))}; }, 1200);`,
);
const READING = page(`<div id="top">${bar("upper")}</div><div id="long">${embedded}</div>`, "TweetResultByRestId");

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  test.fixme(!READY, "待实现");
  ({ context, extensionId } = await launchWithExtension());
  const html = (body: string) => ({ contentType: "text/html; charset=utf-8", body });
  const json = (body: string) => ({ contentType: "application/json", body });
  const image = { contentType: "image/png", body: PNG };
  await routeX(
    context,
    {
      "/home": html(HOME),
      [`/example/status/${POST}`]: html(STATUS),
      [`/example/article/${POST}`]: html(READING),
      [`/i/article/${ARTICLE_ID}`]: html(READING),
      "/i/api/graphql/art001/HomeTimeline": json(timelineResponse(rawPost(false))),
      "/i/api/graphql/art001/TweetDetail": json(timelineResponse(rawPost())),
      "/i/api/graphql/art001/TweetResultByRestId": json(singleResponse()),
    },
    { "pbs.twimg.com/media/cover.jpg": image, "pbs.twimg.com/media/one.jpg": image, "pbs.twimg.com/media/two.png": image },
  );
});

test.afterEach(async () => {
  await context?.close();
});

async function openManager(workspace: string): Promise<Page> {
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await expect.poll(() => manager.evaluate(() => typeof (globalThis as any).xpieTest)).toBe("object");
  await manager.evaluate((name) => (globalThis as any).xpieTest.useOpfsWorkspace(name), workspace);
  return manager;
}
async function openX(path: string): Promise<Page> {
  const x = await context.newPage();
  await x.goto(`https://x.com${path}`);
  return x;
}
/** 扩展正在替换文件时可能读不到，当作还没写好。 */
const readFile = (manager: Page, name: string): Promise<string | null> =>
  manager.evaluate((p) => (globalThis as any).xpieTest.readFile(p), `materials/x/${POST}/${name}`).catch(() => null) as Promise<string | null>;
const readMeta = async (manager: Page): Promise<any> => JSON.parse((await readFile(manager, "meta.json")) || "null");
const photosDone = (manager: Page, count: number) =>
  expect.poll(async () => (await readMeta(manager))?.media.filter((m: any) => m.status === "downloaded").length ?? 0, { timeout: 15_000 }).toBe(count);
const save = (x: Page) => x.locator('[data-xpie-action="save"]');
/** 按钮紧跟在哪条操作栏后面。 */
const barOf = (x: Page) => save(x).evaluate((button) => ((button.getRootNode() as ShadowRoot).host.previousElementSibling as HTMLElement | null)?.id);

for (const path of [`/example/article/${POST}`, `/i/article/${ARTICLE_ID}`]) {
  test(`${path.replace(/\d+/, "…")}：有一个按钮，存下全文与插图；嵌入帖子没有按钮`, async () => {
    const manager = await openManager("ws_article");
    const x = await openX(path);
    await expect(save(x)).toHaveCount(1);
    expect(await barOf(x)).toBe("upper");
    await save(x).click();
    await photosDone(manager, 3);
    const meta = await readMeta(manager);
    expect(meta.post_id).toBe(POST);
    expect(meta.article.full_text).toBe(true);
    expect(await readFile(manager, "article.md")).toContain("第一段，**加粗**和");
    await expect(save(x)).toHaveText("已存素材");
    await expect(x.locator('[data-xpie-action="download"]')).toHaveText("下载视频");
    await expect(x.locator("#embedded [data-xpie-action]")).toHaveCount(0);
  });
}

/** 首页存下摘要：按钮不是绿色的“已存素材”，提示打开长文。 */
async function saveSummary(manager: Page): Promise<Page> {
  const home = await openX("/home");
  await save(home).click();
  await photosDone(manager, 1);
  await expect(save(home)).toHaveText("已存摘要");
  await expect(save(home)).not.toHaveClass(/saved/);
  await expect(home.locator("#home")).toContainText("打开长文，可以存全文");
  await expect(home.locator("#home")).not.toContainText("完成");
  expect((await readMeta(manager)).article.full_text).toBe(false);
  expect(await readFile(manager, "article.md")).toBeNull();
  return home;
}

test("列表中存下摘要；点开后按钮在上方的操作栏，写着“存全文”，点了补全同一条素材", async () => {
  test.fixme(!PROMPTS_READY, "待实现");
  const manager = await openManager("ws_partial");
  const home = await saveSummary(manager);
  const savedAt = (await readMeta(manager)).saved_at;

  const x = await openX(`/example/status/${POST}`);
  await expect(x.locator("#upper")).toHaveCount(1);
  await expect.poll(() => barOf(x)).toBe("upper");
  await expect(save(x)).toHaveCount(1); // 换了位置，不是多一个；嵌入帖子没有
  await expect(save(x)).toHaveText("存全文");
  await expect(save(x)).not.toHaveClass(/saved/);
  await expect(x.locator("#open")).toContainText("之前只存了摘要");
  await expect(x.locator("#open")).not.toContainText("打开长文");
  await save(x).click();
  await photosDone(manager, 3);
  const meta = await readMeta(manager);
  expect(meta.article.full_text).toBe(true);
  expect(meta.saved_at).toBe(savedAt);
  expect(await readFile(manager, "article.md")).toContain("## 大标题");
  await expect(save(x)).toHaveText("已存素材");
  await expect(save(x)).toHaveClass(/saved/);
  await expect(x.locator("#open")).not.toContainText("摘要");
  await expect(x.locator("#open")).toContainText("媒体 2/2 完成"); // 封面之前已经下载

  // 再看到列表中的摘要，也不会变回去。
  await home.reload();
  await expect(save(home)).toHaveText("已存素材");
  await save(home).click();
  await expect(home.locator("#home")).toContainText("已经存过，没有新内容");
  await expect(home.locator("#home")).not.toContainText("摘要");
});

test("页面没有刷新、后来读到了全文：已经挂着的按钮变成“存全文”，直接点也能补全", async () => {
  test.fixme(!PROMPTS_READY, "待实现");
  const manager = await openManager("ws_partial_live");
  const home = await saveSummary(manager);
  await home.evaluate(() => fetch("/i/api/graphql/art001/TweetDetail?variables=%7B%7D").then((r) => r.text()));
  await expect(save(home)).toHaveText("存全文");
  await expect(home.locator("#home")).toContainText("之前只存了摘要");
  await save(home).click();
  await photosDone(manager, 3);
  expect((await readMeta(manager)).article.full_text).toBe(true);
  await expect(save(home)).toHaveText("已存素材");
});

test("边栏：列表显示标题；能按正文搜到；详情排好版，按文字显示，断网可看", async () => {
  const manager = await openManager("ws_reader");
  const x = await openX(`/example/article/${POST}`);
  await save(x).click();
  await photosDone(manager, 3);
  await context.setOffline(true);
  await manager.reload(); // 直接打开素材页，不经过首次设置

  const card = manager.locator(`[data-xpie-material="${POST}"]:visible`);
  await expect(card).toContainText(ARTICLE.title);
  const search = manager.locator('[data-xpie-control="search"]');
  await search.fill("正文里没有的词");
  await expect(card).toHaveCount(0);
  await search.fill("加粗和链接");
  await expect(card).toHaveCount(1);
  await card.click();
  const article = manager.locator("[data-xpie-article]");
  await expect(article).toContainText(ARTICLE.title);
  await expect(article.locator("strong", { hasText: "加粗" })).toHaveCount(1);
  await expect(article.locator("a", { hasText: "链接" })).toHaveAttribute("href", "https://example.com/a_%28b%29?q=1&amp=2");
  await expect(article.locator("a", { hasText: "链接" })).toHaveAttribute("rel", /noopener/);
  await expect(article.locator("blockquote")).toHaveText("引文");
  await expect(article.locator("pre")).toContainText("print('*x*')");
  await expect(article.locator("hr")).toHaveCount(1);
  await expect(article.locator(`a[href="https://x.com/i/status/${EMBEDDED}"]`)).toHaveCount(1);
  // 正文中的 HTML 是文字，不是元素；图片来自本地文件夹。
  await expect(article).toContainText("<img src=x onerror=alert(1)>");
  await expect(article.locator('img[src="x"]')).toHaveCount(0);
  await expect(article.locator("img")).toHaveCount(4); // 封面、图一、图二、图一再次出现
  await expect.poll(() => article.locator("img").evaluateAll((all) => all.every((i) => (i as HTMLImageElement).src.startsWith("blob:") && (i as HTMLImageElement).naturalWidth === 1))).toBe(true);
  await expect(article.locator('[data-xpie-control="copy_article_path"]')).toBeVisible();
});
