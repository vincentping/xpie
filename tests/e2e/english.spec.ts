// 端到端测试：英文界面与切换语言。不访问真实 x.com。
// 扩展写的文字中不能有中文；帖子内容、用户写的标签与备注是外部内容，这里的回放数据都用英文，所以整页都可以查。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const TIMELINE = JSON.stringify(JSON.parse(readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "HomeTimeline", "20261220_constructed_material_loop.json"), "utf8")));
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const WS = "ws_english";
const P601 = "1000000000000000601"; // 正文加图片
const P602 = "1000000000000000602"; // 换成视频
const P603 = "1000000000000000603"; // 引用别人的帖子
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const actionBar = `<div role="group"><button data-testid="reply">r</button><button data-testid="retweet">rt</button><button data-testid="like">l</button></div>`;
const article = (id: string, inner = ""): string => `<article data-testid="tweet" id="a${id.slice(-3)}">
  <div data-testid="User-Name"><a href="/loop_author">Loop Author</a><a href="/loop_author/status/${id}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">Post ${id}</div>${inner}${actionBar}</article>`;
const QUOTE = `<div role="link" tabindex="0"><div data-testid="User-Name"><span>Quoted Author</span><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></div><div data-testid="tweetText">Quoted post 604 with a photo</div></div>`;
/** 不在回放的数据里：点它的按钮不会保存。 */
const UNKNOWN = "1000000000000000999";
const HOME_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>fake x.com</title></head><body><main>
${article(P601)}${article(P602)}${article(P603, QUOTE)}${article(UNKNOWN)}
</main><script>fetch("/i/api/graphql/mlp001/HomeTimeline?variables=%7B%7D").then((r) => r.text());</script></body></html>`;

const PHOTO = '{"type":"photo","media_url_https":"https://pbs.twimg.com/media/mlp_602.jpg"}';
const VIDEO = JSON.stringify({
  type: "video", media_url_https: "https://pbs.twimg.com/media/mlp_602.jpg",
  video_info: { variants: [{ url: "https://video.twimg.com/ext_tw_video/602/pu/vid/a.mp4", content_type: "video/mp4", bitrate: 832000 }] },
});

let context: BrowserContext;
let extensionId: string;
const control = (page: Page, name: string) => page.locator(`[data-xpie-control="${name}"]`);
const setting = (page: Page, name: string) => page.locator(`[data-xpie-setting="${name}"]`);
const save = (x: Page, id: string) => x.locator(`#a${id.slice(-3)} [data-xpie-action="save"]:not([data-xpie-quote])`);

async function launch(language: "zh-CN" | "en-US"): Promise<void> {
  expect(TIMELINE).toContain(PHOTO);
  ({ context, extensionId } = await launchWithExtension(language));
  await routeX(
    context,
    {
      "/home": { contentType: "text/html; charset=utf-8", body: HOME_PAGE },
      "/i/api/graphql/mlp001/HomeTimeline": { contentType: "application/json", body: TIMELINE.replace(PHOTO, VIDEO) },
    },
    {
      "pbs.twimg.com/media/mlp_601.jpg": { contentType: "image/png", body: PNG },
      "pbs.twimg.com/media/mlp_602.jpg": { contentType: "image/png", body: PNG },
      "video.twimg.com/ext_tw_video/602/pu/vid/a.mp4": { contentType: "video/mp4", body: Buffer.alloc(2048, 7) },
    },
  );
}
test.afterEach(async () => {
  await context?.close();
});

async function openManager(): Promise<Page> {
  const manager = await context.newPage();
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  return manager;
}
async function setUp(manager: Page): Promise<void> {
  await control(manager, "choose_folder").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
}
async function openX(): Promise<Page> {
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  await expect(save(x, P601)).toHaveCount(1);
  return x;
}
/** 工作空间中的文件：content 为 null 时读，否则写。 */
function file(manager: Page, path: string, content: string | null = null): Promise<string | null> {
  return manager.evaluate(async ([name, p, text]) => {
    try {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
      const parts = p!.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      const handle = await dir.getFileHandle(parts.at(-1)!);
      if (text === null) return await (await handle.getFile()).text();
      const w = await handle.createWritable();
      await w.write(text!);
      await w.close();
      return text!;
    } catch {
      return null;
    }
  }, [WS, path, content] as const);
}

/** 一个元素里看得到的文字与悬停说明、占位文字、朗读名称（含 Shadow DOM，不含开发部分与语言选项）。 */
function wording(root: Locator): Promise<string[]> {
  return root.evaluate((start) => {
    const out: string[] = [];
    const visit = (node: Node): void => {
      if (node instanceof Element) {
        if (node.matches('script, style, [data-page="dev"], [data-xpie-view="dev"]')) return;
        const setting = node.closest(".setting")?.querySelector("[data-xpie-setting]");
        if (setting?.getAttribute("data-xpie-setting") === "language") return;
        if (node instanceof HTMLElement && node.offsetParent === null && getComputedStyle(node).display === "none") return;
        for (const name of ["title", "aria-label", "placeholder", "alt"]) out.push(node.getAttribute(name) ?? "");
        node.shadowRoot?.childNodes.forEach(visit);
      }
      if (node.nodeType === Node.TEXT_NODE) out.push(node.textContent ?? "");
      node.childNodes.forEach(visit);
    };
    visit(start);
    return out.map((s) => s.trim()).filter((s) => s !== "");
  });
}
async function expectEnglish(root: Locator): Promise<void> {
  const texts = await wording(root);
  expect(texts.length).toBeGreaterThan(0);
  expect(texts.filter((text) => CJK.test(text))).toEqual([]);
}
const body = (page: Page) => page.locator("body");

test("浏览器是英文：首次设置、存帖子、列表与详情、用户、设置页、X 页面上都没有中文", async () => {
  await launch("en-US");
  const manager = await openManager();
  expect(await manager.evaluate(() => chrome.i18n.getUILanguage())).toMatch(/^en/);
  await expect(manager.locator("html")).toHaveAttribute("lang", "en");
  await expect(control(manager, "choose_folder").first()).toBeVisible();
  for (const text of ["XPie only reads and writes files in this folder.", "Used XPie before?", "you can turn this off in the settings", "is not uploaded"]) {
    await expect(manager.locator('[data-xpie-view="setup"]')).toContainText(text);
  }
  await expectEnglish(body(manager));
  await setUp(manager);
  await expect(manager.locator('[data-xpie-view="main"]')).toContainText("reload the X page");
  await expectEnglish(body(manager));

  const x = await openX();
  await expect(save(x, P601)).toHaveText("Save post");
  await expect(x.locator('#a603 [data-xpie-quote="true"][data-xpie-action="save"]')).toHaveText("Save quoted post");
  await expectEnglish(body(x));
  await save(x, P601).click();
  await expect(save(x, P601)).toHaveText("Saved");
  await save(x, P602).click();
  const download = x.locator('#a602 [data-xpie-action="download"]');
  await expect(download).toHaveText("Download video");
  await expectEnglish(body(x));
  await download.click();
  await expect(download).toHaveCount(0, { timeout: 15_000 });
  await expectEnglish(body(x));

  await expect(manager.locator(`[data-xpie-material="${P601}"]:visible`)).toHaveCount(1);
  await expectEnglish(body(manager));
  await manager.locator(`[data-xpie-material="${P601}"]:visible`).click();
  await control(manager, "tag_input").fill("reading");
  await control(manager, "tag_input").press("Enter");
  await control(manager, "note_input").fill("my note");
  await control(manager, "note_input").blur();
  await expect.poll(async () => (await file(manager, `materials/x/${P601}/note.json`)) ?? "").toContain("my note");
  await expectEnglish(body(manager));
  await manager.locator('[data-page="users"]').click();
  await expectEnglish(body(manager));
  await control(manager, "open_settings").click();
  await expectEnglish(body(manager));
  await expect(manager.locator(".setting", { has: setting(manager, "language") })).toContainText("语言 / Language");

  // 工作空间的内容不随界面语言变化。
  expect(await file(manager, "README.md")).toContain("\n# XPie 工作空间\n");
  // 图标的提示。
  const worker = context.serviceWorkers()[0]!;
  expect(await worker.evaluate(() => chrome.action.getTitle({}))).not.toMatch(CJK);
});

test("切换语言：边栏立即变，没有保存的备注还在；X 页面重新获得焦点后按钮变；重开边栏后保持", async () => {
  await launch("zh-CN");
  const manager = await openManager();
  await setUp(manager);
  const x = await openX();
  await save(x, P601).click();
  await expect(save(x, P601)).toHaveText("已存素材");
  await manager.locator(`[data-xpie-material="${P601}"]:visible`).click();
  // 备注文件被外部改坏：输入的内容存不进去，一直留在输入框里。
  const note = control(manager, "note_input");
  await note.fill("first");
  await note.blur();
  const path = `materials/x/${P601}/note.json`;
  await expect.poll(async () => (await file(manager, path)) ?? "").toContain("first");
  await file(manager, path, "{broken");
  await note.fill("draft kept");
  await note.blur();
  await expect(manager.locator("[data-xpie-detail]")).toContainText("没有保存");
  await control(manager, "tag_input").fill("half-typed");

  // 中文界面里查得到中文：后面查不到不是因为没有查到文字。
  for (const page of [manager, x]) expect((await wording(body(page))).some((text) => CJK.test(text))).toBe(true);

  await control(manager, "open_settings").click();
  await setting(manager, "language").selectOption("en");
  await expect(manager.locator("html")).toHaveAttribute("lang", "en");
  await expectEnglish(body(manager));
  await expect.poll(async () => JSON.parse((await file(manager, "workspace.json"))!).settings.language).toBe("en");
  await control(manager, "back").click();
  await expect(note).toHaveValue("draft kept");
  await expect(control(manager, "tag_input")).toHaveValue("half-typed");
  await expect(manager.locator("[data-xpie-detail]")).toContainText("Not saved");
  await expectEnglish(body(manager));

  await x.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(save(x, P601)).toHaveText("Saved");
  await expectEnglish(body(x));

  await manager.close();
  const again = await openManager();
  await expect(again.locator("html")).toHaveAttribute("lang", "en");
  await expect(again.locator(`[data-xpie-material="${P601}"]:visible`)).toHaveCount(1);
  await expectEnglish(body(again));
});

test("英文界面下的异常：没有保存、搁置、文件夹不见了，说明都是英文", async () => {
  await launch("en-US");
  const manager = await openManager();
  await setUp(manager);
  const x = await openX();
  await save(x, UNKNOWN).click();
  await expect(x.locator("#a999")).toContainText("Not saved");
  await expectEnglish(body(x));

  await save(x, P601).click();
  const meta = `materials/x/${P601}/meta.json`;
  await expect.poll(async () => (await file(manager, meta))?.includes('"downloaded"') ?? false, { timeout: 15_000 }).toBe(true);
  await file(manager, meta, "{broken");
  await save(x, P601).click();
  await expect(control(manager, "write_issues")).toBeVisible();
  await expectEnglish(body(x));
  await control(manager, "write_issues").click();
  await expect(manager.locator(`[data-xpie-held="${P601}"]`)).toContainText(meta);
  await expectEnglish(body(manager));

  await manager.evaluate(async (name) => (await navigator.storage.getDirectory()).removeEntry(name, { recursive: true }), WS);
  await manager.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(manager.locator("#paused")).toBeVisible({ timeout: 10_000 });
  await expectEnglish(body(manager));
});
