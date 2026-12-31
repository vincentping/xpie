// 端到端测试：核心闭环（收藏 → 落盘 → 重放 → 重建 → 断网查看）与网页按钮。
// 依据：测试策略 §4“核心闭环”。
// 不访问真实 x.com：x.com 与 pbs.twimg.com 的请求由 routeX 回放。
//
// 依赖测试构建（dist_test/，__XPIE_TEST__ 为 true）的入口：管理页的 globalThis.xpieTest
//   useOpfsWorkspace(name: string): Promise<void>  用 OPFS 下的子目录作为工作空间，走与“选择文件夹”相同的流程
//   setPauseBeforeAck(on: boolean): void           落盘后暂停确认（调试项），只在本页面有效
//   readFile(path: string): Promise<string | null> 工作空间中的文本文件，路径相对根目录
//   fileSize(path: string): Promise<number | null> 工作空间中文件的字节数
//   wipeExtensionData(): Promise<void>             删除扩展源的全部 IndexedDB，不碰 OPFS
//   materialCount(): Promise<number>               当前素材索引的条数
//   queueLength(): Promise<number>                 待写队列中的任务数（含暂停未确认的）
// 网页按钮（测试构建中 Shadow DOM 为 open）：[data-xpie-action="save"] 是“存素材”；[data-xpie-action="download"] 是“下载视频”“下载 GIF”，
//   已存、还没下载时才有；引用卡片的按钮另带 [data-xpie-quote="true"]；XPie 标识是 [data-xpie-logo]。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";
import { DEFAULT_SETTINGS } from "../../src/lib/workspace/settings.ts";

/** 合并成一个“存素材”按钮。 */
const ONE_BUTTON = !("show_download_button" in DEFAULT_SETTINGS);
const SAVED_LABEL = ONE_BUTTON ? "已存素材" : "已收藏";

const TIMELINE = withTranslations(readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "HomeTimeline", "20261220_constructed_material_loop.json"), "utf8"));

/** 给 602、603 加上 X 自带的译文：603 是中文，602 是英文（不保存）。字段结构同 20261222_x_translated_*.json。 */
function withTranslations(text: string): string {
  const json = JSON.parse(text);
  const languages: Record<string, string> = { "1000000000000000602": "ja", "1000000000000000603": "zh" };
  const visit = (value: any): void => {
    if (value === null || typeof value !== "object") return;
    const target = languages[value.rest_id];
    if (target !== undefined && value.legacy?.full_text !== undefined) {
      value.is_translatable = true;
      value.grok_translated_post_with_availability = {
        is_available: true,
        data: { translation: "帖子 603 的译文\n第二行 <b>不是标签</b>", preview_translation: "帖子 603", source_language: "en", destination_language: target, entities: {}, associated_data: {} },
      };
    }
    Object.values(value).forEach(visit);
  };
  visit(json);
  return JSON.stringify(json);
}

const P601 = "1000000000000000601"; // 正文加图片
const P602 = "1000000000000000602"; // 纯媒体
const P603 = "1000000000000000603"; // 引用 604
const P604 = "1000000000000000604"; // 被引用，带图片

// 1×1 像素的 PNG，能被 <img> 解码。
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

// 网页结构按 2026-12 的真实页面简化：按钮的定位只依赖 data-testid、操作栏的 role="group"
// 与含 <time> 的状态链接。603 中的引用卡片是 div[role="link"]，卡片里的 <time> 不在状态链接中。
const actionBar = `<div role="group"><button data-testid="reply">r</button><button data-testid="retweet">rt</button><button data-testid="like">l</button></div>`;
const HOME_PAGE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>fake x.com</title></head>
<body>
<main>
<article data-testid="tweet" id="a601">
  <div data-testid="User-Name"><a href="/loop_author">Loop Author</a><a href="/loop_author/status/${P601}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">Material loop text post 601 @loop_friend #xpie</div>
  <div data-testid="tweetPhoto"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div>
  ${actionBar}
</article>
<article data-testid="tweet" id="a602">
  <div data-testid="User-Name"><a href="/loop_author">Loop Author</a><a href="/loop_author/status/${P602}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetPhoto"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div>
  ${actionBar}
</article>
<article data-testid="tweet" id="a603">
  <div data-testid="User-Name"><a href="/loop_author">Loop Author</a><a href="/loop_author/status/${P603}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">Post 603 quoting a photo post</div>
  <div role="link" tabindex="0" id="quote603">
    <div data-testid="Tweet-User-Avatar"></div>
    <div data-testid="User-Name"><span>Quoted Author</span><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></div>
    <div data-testid="tweetText">Quoted post 604 with a photo</div>
    <div data-testid="tweetPhoto"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" alt=""></div>
  </div>
  ${actionBar}
</article>
</main>
<script>
fetch("/i/api/graphql/mlp001/HomeTimeline?variables=%7B%7D").then((r) => r.text());
</script>
</body></html>`;

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  ({ context, extensionId } = await launchWithExtension());
  await routeX(
    context,
    {
      "/home": { contentType: "text/html; charset=utf-8", body: HOME_PAGE },
      "/i/api/graphql/mlp001/HomeTimeline": { contentType: "application/json", body: TIMELINE },
    },
    {
      "pbs.twimg.com/media/mlp_601.jpg": { contentType: "image/png", body: PNG },
      "pbs.twimg.com/media/mlp_602.jpg": { contentType: "image/png", body: PNG },
      "pbs.twimg.com/media/mlp_604.jpg": { contentType: "image/png", body: PNG },
    },
  );
});

test.afterEach(async () => {
  await context?.close();
});

const VIDEO = Buffer.alloc(2048, 7);

/** 把 602 换成一条视频帖。 */
async function routeVideo(): Promise<void> {
  const photo = '{"type":"photo","media_url_https":"https://pbs.twimg.com/media/mlp_602.jpg"}';
  const video = JSON.stringify({
    type: "video", media_url_https: "https://pbs.twimg.com/media/mlp_602.jpg",
    video_info: { variants: [{ url: "https://video.twimg.com/ext_tw_video/602/pu/vid/a.mp4", content_type: "video/mp4", bitrate: 832000 }] },
  });
  expect(TIMELINE).toContain(photo);
  await context.route("https://x.com/i/api/graphql/mlp001/HomeTimeline*", (route) => route.fulfill({ contentType: "application/json", body: TIMELINE.replace(photo, video) }));
  await context.route("https://video.twimg.com/ext_tw_video/602/pu/vid/a.mp4", (route) => route.fulfill({ contentType: "video/mp4", body: VIDEO }));
}

async function openManager(workspace?: string): Promise<Page> {
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await expect.poll(() => manager.evaluate(() => typeof (globalThis as any).xpieTest)).toBe("object");
  if (workspace !== undefined) await manager.evaluate((name) => (globalThis as any).xpieTest.useOpfsWorkspace(name), workspace);
  return manager;
}

async function openX(): Promise<Page> {
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  return x;
}

const readFile = (manager: Page, path: string) => manager.evaluate((p) => (globalThis as any).xpieTest.readFile(p), path) as Promise<string | null>;
const fileSize = (manager: Page, path: string) => manager.evaluate((p) => (globalThis as any).xpieTest.fileSize(p), path) as Promise<number | null>;
const metaPath = (id: string) => `materials/x/${id}/meta.json`;

async function readMeta(manager: Page, id: string): Promise<any | null> {
  const text = await readFile(manager, metaPath(id));
  return text === null ? null : JSON.parse(text);
}

/** 用于轮询：扩展正在替换文件时，读到一半会报 NotFoundError，当作还没写好，下一次再读；expect.poll 遇到异常不会重试。 */
const orNull = <T>(reading: Promise<T>): Promise<T | null> => reading.catch(() => null);

/** 等这条素材的全部媒体下载完，返回 meta.json。 */
async function waitDownloaded(manager: Page, id: string): Promise<any> {
  await expect.poll(async () => (await orNull(readMeta(manager, id)))?.media?.every((m: any) => m.status === "downloaded") ?? false, { timeout: 15_000 }).toBe(true);
  return readMeta(manager, id);
}

test("按钮在操作栏旁：纯媒体帖子也有，不挂在正文下；引用卡片有自己的按钮", async () => {
  await openManager("ws_buttons");
  const x = await openX();

  for (const id of ["#a601", "#a602", "#a603"]) {
    await expect(x.locator(`${id} [data-xpie-action="save"]:not([data-xpie-quote])`)).toHaveCount(1);
    await expect(x.locator(`${id} [data-xpie-action="translate"]`)).toHaveCount(0); // 没有自己的“翻译”按钮
  }
  // 不挂在正文下。
  await expect(x.locator(`[data-testid="tweetText"] [data-xpie-action]`)).toHaveCount(0);
  // 引用卡片的按钮只出现在 603。
  await expect(x.locator(`#a603 [data-xpie-quote="true"]`)).toHaveCount(1);
  await expect(x.locator(`#a601 [data-xpie-quote="true"], #a602 [data-xpie-quote="true"]`)).toHaveCount(0);
  if (!ONE_BUTTON) return;
  // 一条帖子只有一个“存素材”，还没存时没有“下载”；引用卡片写“存引用帖”；每组按钮前有 XPie 标识。
  await expect(x.locator(`[data-xpie-action="download"]`)).toHaveCount(0);
  await expect(x.locator(`#a601 [data-xpie-action="save"]`)).toHaveText("存素材");
  await expect(x.locator(`#a603 [data-xpie-quote="true"]`)).toHaveText("存引用帖");
  await expect(x.locator(`#a601 [data-xpie-logo]`)).toHaveCount(1);
  await expect(x.locator(`#a603 [data-xpie-logo]`)).toHaveCount(2);
});

test("收藏 → 落盘 → 图片下载；刷新后显示已存", async () => {
  const manager = await openManager("ws_save");
  const x = await openX();

  await x.locator(`#a601 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  const meta = await waitDownloaded(manager, P601);
  expect(meta.post_id).toBe(P601);
  expect(meta.lang).toBe("en");
  expect(meta.media).toHaveLength(1);
  expect(await fileSize(manager, meta.media[0].file)).toBe(PNG.length);
  // X 没有给译文：不写 note.json（契约 §4“note.json 的合并规则”）。
  expect(await readFile(manager, `materials/x/${P601}/note.json`)).toBeNull();

  // 纯媒体帖子也能收藏。
  await x.locator(`#a602 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await waitDownloaded(manager, P602);

  // 回显：刷新后从索引查到已存，没收藏的不显示。
  await x.reload();
  await expect(x.locator(`#a601 [data-xpie-action="save"]:not([data-xpie-quote])`)).toContainText(SAVED_LABEL);
  await expect(x.locator(`#a602 [data-xpie-action="save"]:not([data-xpie-quote])`)).toContainText(SAVED_LABEL);
  await expect(x.locator(`#a603 [data-xpie-action="save"]:not([data-xpie-quote])`)).not.toContainText(SAVED_LABEL);
});

test("X 自带中文译文的帖子：收藏时一起保存，详情中按文本并排显示；译文不是中文或英文的不保存", async () => {
  const manager = await openManager("ws_translation");
  const x = await openX();

  await x.locator(`#a603 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await expect.poll(() => orNull(readFile(manager, metaPath(P603))), { timeout: 15_000 }).not.toBeNull();
  const note = JSON.parse((await readFile(manager, `materials/x/${P603}/note.json`)) ?? "null");
  expect(note).toMatchObject({ tags: [], note: "", translation: { text: "帖子 603 的译文\n第二行 <b>不是标签</b>", target: "zh-Hans", source_lang: "en", engine: "x_grok" } });
  expect(note.translation.translated_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);

  await x.locator(`#a602 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await waitDownloaded(manager, P602);
  expect(await readFile(manager, `materials/x/${P602}/note.json`)).toBeNull();

  await manager.reload(); // 没有点“开始使用”，重新打开后直接进素材页
  await manager.locator(`[data-xpie-material="${P603}"]:visible`).first().click();
  await expect(manager.locator("[data-xpie-translation]")).toContainText("第二行 <b>不是标签</b>");
  await expect(manager.locator("[data-xpie-translation] b")).toHaveCount(0);
});

test("点 X 的翻译按钮后再收藏：译文一起保存", async () => {
  test.fixme(!existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "x", "grok_translation.ts")), "待实现");
  await context.route("https://api.x.com/2/grok/translation.json", (route) =>
    route.fulfill({
      status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "https://x.com" },
      body: JSON.stringify({ result: { content_type: "POST", text: "帖子 601 点击后的译文", entities: {} } }),
    }),
  );
  const manager = await openManager("ws_clicked");
  const x = await openX();
  await expect(x.locator(`#a603 [data-xpie-quote="true"]`)).toBeVisible(); // 帖子已解析：引用卡片的按钮要等到解析之后才有
  // 模拟网页自己的请求：网页拿到的响应不变。
  const text = await x.evaluate(async (id) => {
    const reply = await fetch("https://api.x.com/2/grok/translation.json", { method: "POST", body: JSON.stringify({ content_type: "POST", id, dst_lang: "zh" }) });
    return (await reply.json()).result.text;
  }, P601);
  expect(text).toBe("帖子 601 点击后的译文");
  await x.waitForTimeout(300); // 译文写进缓存没有可观察的界面变化
  await x.locator(`#a601 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await waitDownloaded(manager, P601);
  const note = JSON.parse((await readFile(manager, `materials/x/${P601}/note.json`))!);
  expect(note.translation).toMatchObject({ text: "帖子 601 点击后的译文", target: "zh-Hans", engine: "x_grok" });
});

test("引用卡片的按钮保存的是被引用的帖子，不保存主帖", async () => {
  const manager = await openManager("ws_quote");
  const x = await openX();

  await x.locator(`#a603 [data-xpie-quote="true"]`).click();
  const meta = await waitDownloaded(manager, P604);
  expect(meta.post_id).toBe(P604);
  expect(meta.author.handle).toBe("quoted_author");
  expect(await fileSize(manager, meta.media[0].file)).toBe(PNG.length);
  expect(await readFile(manager, metaPath(P603))).toBeNull();
  if (ONE_BUTTON) await expect(x.locator(`#a603 [data-xpie-action="save"][data-xpie-quote="true"]`)).toHaveText("已存引用帖");
});

test("视频：存素材时不下载，出现“下载视频”；点了才下载，之后不再出现", async () => {
  test.fixme(!ONE_BUTTON, "待实现");
  await routeVideo();
  const manager = await openManager("ws_video");
  const x = await openX();
  const save = x.locator(`#a602 [data-xpie-action="save"]`);
  const download = x.locator(`#a602 [data-xpie-action="download"]`);
  await expect(save).toHaveText("存素材");
  await expect(download).toHaveCount(0);

  await save.click();
  await expect(save).toHaveText("已存素材");
  await expect(download).toHaveText("下载视频");
  expect((await readMeta(manager, P602)).media[0].status).toBe("on_demand");
  // 刷新后还在。
  await x.reload();
  await expect(download).toHaveText("下载视频");

  await download.click();
  const meta = await waitDownloaded(manager, P602);
  expect(await fileSize(manager, meta.media[0].file)).toBe(VIDEO.length);
  await expect(download).toHaveCount(0);
  await x.reload();
  await expect(save).toHaveText("已存素材");
  await expect(download).toHaveCount(0);
});

test("打开“自动下载视频”后，存素材就下载视频，不出现“下载视频”", async () => {
  test.fixme(!ONE_BUTTON, "待实现");
  await routeVideo();
  const manager = await openManager("ws_auto_video");
  await manager.reload(); // 没有点“开始使用”，重新打开后直接进素材页
  await manager.locator('[data-xpie-control="open_settings"]').click();
  await manager.locator('[data-xpie-setting="auto_download_video"]:visible').check();
  await expect.poll(async () => JSON.parse((await orNull(readFile(manager, "workspace.json"))) ?? "{}").settings?.auto_download_video).toBe(true);
  const x = await openX();
  await x.locator(`#a602 [data-xpie-action="save"]`).click();
  await waitDownloaded(manager, P602);
  await expect(x.locator(`#a602 [data-xpie-action="save"]`)).toHaveText("已存素材");
  await expect(x.locator(`#a602 [data-xpie-action="download"]`)).toHaveCount(0);
});

test("落盘后未确认时关闭管理页：重新打开后重放，不重复、不改已写的内容", async () => {
  let manager = await openManager("ws_replay");
  const x = await openX();

  await manager.evaluate(() => (globalThis as any).xpieTest.setPauseBeforeAck(true));
  await x.locator(`#a602 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await expect.poll(() => orNull(readFile(manager, metaPath(P602))), { timeout: 15_000 }).not.toBeNull();
  const written = await readFile(manager, metaPath(P602));
  expect(await manager.evaluate(() => (globalThis as any).xpieTest.queueLength())).toBe(1);

  await manager.close();
  manager = await openManager(); // 不重新选工作空间：句柄与授权从扩展源恢复

  await expect.poll(() => manager.evaluate(() => (globalThis as any).xpieTest.queueLength()), { timeout: 15_000 }).toBe(0);
  const meta = await waitDownloaded(manager, P602);
  // 重放不改 meta.json 已有的字段（saved_at 不变），只可能更新媒体状态。
  const before = JSON.parse(written as string);
  expect(meta.saved_at).toBe(before.saved_at);
  expect(meta.post_id).toBe(before.post_id);
  expect(await manager.evaluate(() => (globalThis as any).xpieTest.materialCount())).toBe(1);
});

test("删除扩展数据后从工作空间重建；断网后在边栏中看到素材与本地图片", async () => {
  let manager = await openManager("ws_offline");
  const x = await openX();

  await x.locator(`#a601 [data-xpie-action="save"]:not([data-xpie-quote])`).click();
  await waitDownloaded(manager, P601);
  expect(await manager.evaluate(() => (globalThis as any).xpieTest.materialCount())).toBe(1);

  // 模拟浏览器数据丢失：扩展的 IndexedDB（句柄、队列、缓存、索引）全部清空。
  await manager.evaluate(() => (globalThis as any).xpieTest.wipeExtensionData());
  await manager.close();
  await x.close();

  manager = await openManager();
  expect(await manager.evaluate(() => (globalThis as any).xpieTest.materialCount())).toBe(0);
  // 重新“选择”同一个工作空间：识别已有的 workspace.json，从目录重建索引。
  await manager.evaluate(() => (globalThis as any).xpieTest.useOpfsWorkspace("ws_offline"));
  await expect.poll(() => manager.evaluate(() => (globalThis as any).xpieTest.materialCount())).toBe(1);

  // 断网后重新打开边栏：素材与本地图片都在，媒体地址是 blob:。
  await context.setOffline(true);
  await manager.reload();
  const body = manager.locator("body");
  await expect(body).toContainText("Material loop text post 601", { timeout: 15_000 });
  const img = manager.locator('img[src^="blob:"]').first();
  await expect(img).toBeVisible();
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
  // 页面上的图片都来自本地文件，没有网络地址。
  const remote = await manager.locator("img").evaluateAll((els) => els.map((el) => (el as HTMLImageElement).src).filter((src) => /^https?:/.test(src)));
  expect(remote).toEqual([]);
});
