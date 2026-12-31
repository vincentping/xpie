// 端到端测试：素材页的搜索、筛选、详情、编辑、删除。
// 不访问真实 x.com。工作空间放在 OPFS 中，由测试直接写入素材文件。
// 界面元素用 data-xpie-* 标记定位。

import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { launchWithExtension } from "../helpers/playwright_extension.ts";
import { TRANSLATION_ENGINE, buildMeta, formatMaterialJson, withMediaStatus } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

const WS = "ws_materials";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const [PHOTO, VIDEO, HTML] = ["1000000000000000801", "1000000000000000802", "1000000000000000803"];
const test = base.extend<{ materialCount: number }>({ materialCount: [0, { option: true }] });

let context: BrowserContext;
let manager: Page;

function meta(id: string, savedAt: string, text: string, media: Parameters<typeof buildMeta>[0]["media"]) {
  return buildMeta(
    { id, text, lang: "en", created_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "2000000000000000001", handle: "loop_author", name: "Loop Author" }, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media },
    savedAt,
  );
}

/** 三条素材：带图、有译文与冷门标签；未下载的视频；正文含 HTML 标记。 */
function files(materialCount = 0): Array<{ path: string; text?: string; base64?: string }> {
  const photo = withMediaStatus(meta(PHOTO, "2026-12-20T08:00:03.000Z", "Shipping is a feature", [{ type: "photo", url: "https://pbs.twimg.com/media/m801.png", variants: [] }]), 0, "downloaded");
  const video = meta(VIDEO, "2026-12-20T08:00:02.000Z", "A video post", [{ type: "video", url: "https://pbs.twimg.com/v802.jpg", variants: [{ url: "https://video.twimg.com/v802.mp4", content_type: "video/mp4", bitrate: 1 }] }]);
  const html = meta(HTML, "2026-12-20T08:00:01.000Z", "<b id=\"injected\">markup</b>", []);
  const translation = { text: "交付是一种功能", target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: "2026-12-20T08:00:00.000Z" } as const;
  return [
    ...Array.from({ length: materialCount }, (_, i) => {
      const id = String(900000 + i);
      const value = meta(id, "2026-12-19T08:00:00.000Z", `规模素材 ${i}`, [{ type: "video", url: "https://pbs.twimg.com/scale.jpg", variants: [{ url: "https://video.twimg.com/scale.mp4", content_type: "video/mp4", bitrate: 1 }] }]);
      return { path: `materials/x/${id}/meta.json`, text: formatMaterialJson(value) };
    }),
    { path: "README.md", text: "x" },
    { path: `materials/x/${PHOTO}/note.json`, text: formatMaterialJson({ translation, tags: ["冷门标签"], note: "" }) },
    ...[photo, video, html].map((m) => ({ path: `materials/x/${m.post_id}/meta.json`, text: formatMaterialJson(m) })),
    { path: photo.media[0]!.file, base64: PNG },
    { path: "workspace.json", text: workspaceJson("11111111-1111-4111-8111-111111111111") },
  ];
}

const card = (id: string) => manager.locator(`[data-xpie-material="${id}"]:visible`);
const control = (name: string) => manager.locator(`[data-xpie-control="${name}"]`);
const detail = () => manager.locator("[data-xpie-detail]");

async function readFile(path: string): Promise<string | null> {
  return manager.evaluate(async ([name, p]) => {
    try {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
      const parts = p!.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
      return await (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
    } catch {
      return null;
    }
  }, [WS, path]);
}

test.beforeEach(async ({ materialCount }) => {
  const launched = await launchWithExtension();
  context = launched.context;
  manager = await context.newPage();
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(`chrome-extension://${launched.extensionId}/manager.html`);
  await manager.evaluate(async ([name, list]) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name as string, { create: true });
    for (const f of list as Array<{ path: string; text?: string; base64?: string }>) {
      let dir = root;
      const parts = f.path.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(f.text ?? Uint8Array.from(atob(f.base64!), (c) => c.charCodeAt(0)));
      await w.close();
    }
  }, [WS, files(materialCount)] as const);
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toContainText("Shipping is a feature", { timeout: 15_000 });
});
test.afterEach(async () => {
  await context?.close();
});

test("断网时按标签与文字找到素材，打开详情看到原文、译文与本地大图", async () => {
  await context.setOffline(true);
  await manager.reload();
  await expect(card(HTML)).toHaveCount(1);
  await control("search").fill("冷门标签");
  await expect(card(PHOTO)).toHaveCount(1);
  await expect(card(VIDEO)).toHaveCount(0);
  await control("search").fill("");
  await manager.locator('[data-xpie-media-filter="video"]').click();
  await expect(card(VIDEO)).toHaveCount(1);
  await expect(card(PHOTO)).toHaveCount(0);
  await control("clear_filters").click();

  await card(PHOTO).click();
  await expect(detail()).toContainText("Shipping is a feature");
  await expect(detail()).toContainText("交付是一种功能");
  await expect.poll(() => detail().locator('img[src^="blob:"]').first().evaluate((el: HTMLImageElement) => el.naturalWidth > 0)).toBe(true);
  const remote = await manager.locator("img, video").evaluateAll((els) => els.map((el) => (el as HTMLImageElement).src).filter((src) => /^https?:/.test(src)));
  expect(remote).toEqual([]);
});

test("换电脑：扩展数据清空后全程断网，选中原文件夹能按标签找到、看到本地大图，设置保留，不改文件", async () => {
  const paths = files().map((f) => f.path);
  await manager.locator('[data-xpie-control="open_settings"]').click();
  await manager.locator('[data-xpie-setting="theme"]:visible').selectOption("dark");
  await expect.poll(async () => JSON.parse((await readFile("workspace.json")) || "{}").settings?.theme).toBe("dark");
  const before = await Promise.all(paths.map(readFile));

  await manager.evaluate(() => (globalThis as any).xpieTest.wipeExtensionData());
  await context.setOffline(true);
  await manager.reload();
  await expect(manager.locator('[data-xpie-view="setup"]')).toBeVisible();
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(card(HTML)).toHaveCount(1);
  await control("search").fill("冷门标签");
  await expect(card(PHOTO)).toHaveCount(1);
  await expect(card(HTML)).toHaveCount(0);
  await card(PHOTO).click();
  await expect(detail()).toContainText("交付是一种功能");
  await expect.poll(() => detail().locator('img[src^="blob:"]').first().evaluate((el: HTMLImageElement) => el.naturalWidth > 0)).toBe(true);
  expect(await Promise.all(paths.map(readFile))).toEqual(before);
});

test("宽布局：列表与详情同时显示，原文与译文左右并排；窄布局：详情盖住列表，返回后搜索条件还在", async () => {
  await manager.setViewportSize({ width: 1200, height: 800 });
  await card(PHOTO).click();
  await expect(card(VIDEO)).toBeVisible();
  const original = (await detail().locator("[data-xpie-original]").boundingBox())!;
  const translated = (await detail().locator("[data-xpie-translation]").boundingBox())!;
  expect(translated.x).toBeGreaterThanOrEqual(original.x + original.width - 1);

  await manager.setViewportSize({ width: 360, height: 800 });
  await expect(detail()).toBeVisible();
  await expect(card(VIDEO)).toHaveCount(0);
  await control("detail_back").click();
  await expect(detail()).toBeHidden();
  await control("search").fill("shipping");
  await card(PHOTO).click();
  await control("detail_back").click();
  await expect(control("search")).toHaveValue("shipping");
  await expect(card(PHOTO)).toHaveCount(1);
  expect(await manager.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("编辑标签与备注：自动保存到 note.json，译文不变，马上能搜到", async () => {
  await card(PHOTO).click();
  await control("tag_input").fill("新标签");
  await control("tag_input").press("Enter");
  await control("note_input").fill("<i>我的备注</i>");
  await control("note_input").blur();
  const note = async () => JSON.parse((await readFile(`materials/x/${PHOTO}/note.json`)) || "{}");
  await expect.poll(async () => (await note()).note).toBe("<i>我的备注</i>");
  await expect.poll(async () => (await note()).tags).toEqual(["冷门标签", "新标签"]);
  expect((await note()).translation.text).toBe("交付是一种功能");
  await manager.reload();
  await control("search").fill("我的备注");
  await expect(card(PHOTO)).toHaveCount(1);
  await expect(card(VIDEO)).toHaveCount(0);
});

test("删除：先询问；确认后素材与图片都从文件夹删除", async () => {
  const image = files().find((f) => f.base64 !== undefined)!.path;
  await card(PHOTO).click();
  await control("delete_material").click();
  await control("dialog_cancel").click();
  expect(await readFile(`materials/x/${PHOTO}/meta.json`)).not.toBeNull();
  await control("delete_material").click();
  await control("dialog_confirm").click();
  await expect(card(PHOTO)).toHaveCount(0);
  await expect(detail()).toBeHidden();
  for (const path of [`materials/x/${PHOTO}/meta.json`, `materials/x/${PHOTO}/note.json`, image]) expect(await readFile(path)).toBeNull();
  expect(await readFile(`materials/x/${VIDEO}/meta.json`)).not.toBeNull();
});

test("媒体墙：只列有媒体的素材，点开是同一个详情；正文按文字显示", async () => {
  await expect(card(HTML)).toContainText('<b id="injected">markup</b>');
  await expect(manager.locator("#injected")).toHaveCount(0);
  await control("view_wall").click();
  await expect(card(PHOTO)).toHaveCount(1);
  await expect(card(HTML)).toHaveCount(0);
  await card(PHOTO).click();
  await expect(detail()).toContainText("交付是一种功能");
});

test("编辑冲突：新浏览器没有修改时间记录，外部改动也不能被旧输入覆盖", async () => {
  await card(PHOTO).click();
  // fixtures 是直接写入的，扩展没有这些文件的修改时间记录。
  // 保持页面焦点，在用户开始编辑后修改文件，避免焦点扫描提前载入新内容。
  await control("note_input").fill("我的未保存输入");
  const path = `materials/x/${PHOTO}/note.json`;
  const external = JSON.parse((await readFile(path))!);
  external.note = "外部的新备注";
  const text = formatMaterialJson(external);
  await manager.evaluate(async ({ name, path, text }) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name);
    const parts = path.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const writer = await (await dir.getFileHandle(parts.at(-1)!)).createWritable();
    await writer.write(text);
    await writer.close();
  }, { name: WS, path, text });
  await control("note_input").blur();
  await expect(detail()).toContainText("没有保存");
  expect(await readFile(path)).toBe(text);
  await expect(control("note_input")).toHaveValue("我的未保存输入");
  await control("detail_back").click();
  await expect(detail()).toBeVisible();
  await detail().getByRole("button", { name: "载入文件里的内容", exact: true }).click();
  await expect(control("note_input")).toHaveValue("外部的新备注");
  await control("note_input").fill("载入后继续编辑");
  await control("note_input").blur();
  await expect.poll(async () => JSON.parse((await readFile(path))!).note).toBe("载入后继续编辑");
});

test("标签失败：请求结束后仍阻止返回，保留输入，明确放弃后才能离开", async () => {
  await card(PHOTO).click();
  const invalid = "长".repeat(51);
  await control("tag_input").fill(invalid);
  await control("tag_input").press("Enter");
  await expect(detail()).toContainText("没有保存");
  await expect(control("tag_input")).toHaveValue(invalid);
  await control("detail_back").click();
  await expect(detail()).toBeVisible();
  await expect(control("tag_input")).toHaveValue(invalid);
  await detail().getByRole("button", { name: "放弃这次修改", exact: true }).click();
  await control("detail_back").click();
  await expect(detail()).toBeHidden();
});

test.describe("规模：滚动时回收条目", () => {
  test.use({ materialCount: 1000 });
  for (const view of ["list", "wall"] as const) {
    test(`${view} 到末尾再返回顶部，页面中的素材条目不超过 200 个`, async () => {
      await manager.setViewportSize({ width: 360, height: 800 });
      // 首次重建会提前显示部分索引，先等全部构造素材进入搜索结果。
      await control("search").fill("规模素材");
      await expect(manager.locator("#mat-found")).toContainText("1000", { timeout: 15_000 });
      await control("clear_filters").click();
      await control(`view_${view}`).click();
      const pane = manager.locator(".pane").filter({ has: manager.locator("#mat") });
      // 至多短时间向末尾跳转；不逐屏遍历，不作为 Windows 性能测量。
      await expect.poll(async () => {
        await pane.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        return manager.locator('[data-xpie-material="900000"]').count();
      }, { timeout: 10_000, intervals: [100] }).toBe(1);
      expect(await manager.locator("[data-xpie-material]").count()).toBeLessThanOrEqual(200);
      await pane.evaluate((el) => { el.scrollTop = 0; });
      await expect(card(PHOTO)).toBeVisible();
      await card(PHOTO).click();
      await control("detail_back").click();
      await expect(card(PHOTO)).toBeFocused();
      expect(await manager.locator("[data-xpie-material]").count()).toBeLessThanOrEqual(200);
    });
  }
});
