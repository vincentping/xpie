// 端到端测试：在边栏里按 Ctrl/Cmd 加 +、-、0 调整显示大小。
// 按键由 Playwright 直接发给页面，不经过浏览器自己的快捷键；真实边栏能不能收到、拦下，另由手动实测确认。
// 比较位置时一律用屏幕上的像素（getBoundingClientRect，Chromium 128 起如此），不依赖实现方式。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension } from "../helpers/playwright_extension.ts";
import { TRANSLATION_ENGINE, buildMeta, formatMaterialJson, withMediaStatus } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

test.skip(!existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "ui", "panel_zoom.ts")), "待实现 src/lib/ui/panel_zoom.ts");

const WS = "ws_zoom";
const COUNT = 300;
const PHOTO = "1000000000000000900";
const HEIGHT = 700;
let context: BrowserContext;
let manager: Page;
let url: string;

const control = (name: string) => manager.locator(`[data-xpie-control="${name}"]`);
const detail = () => manager.locator("[data-xpie-detail]");
const press = async (...keys: string[]): Promise<void> => {
  for (const key of keys) await manager.keyboard.press(key);
};
/** 界面实际放大了多少：右侧页签栏在 100% 时宽 34 像素。 */
const scale = async (page = manager): Promise<number> => Math.round((await page.locator("#rail").evaluate((el) => el.getBoundingClientRect().width / 34)) * 100);
const resize = (width: number) => manager.setViewportSize({ width, height: HEIGHT });

function files(photo: string): Array<{ path: string; text?: string; base64?: string }> {
  const author = { rest_id: "2000000000000000001", handle: "zoom_author", name: "Zoom Author" };
  const meta = (id: string, text: string, savedAt: number, media: Parameters<typeof buildMeta>[0]["media"]) =>
    buildMeta({ id, text, lang: "en", created_at: "2026-12-18T15:30:00.000Z", author, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media }, new Date(savedAt).toISOString());
  const first = withMediaStatus(meta(PHOTO, "Photo post", Date.UTC(2026, 11, 21), [{ type: "photo", url: "https://pbs.twimg.com/media/zoom.png", variants: [] }]), 0, "downloaded");
  const translation = { text: "带图的帖子", target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: "2026-12-21T00:00:00.000Z" } as const;
  // 长短不一：每条的高度不同，列表的位置要靠量出来的高度算。
  const rest = Array.from({ length: COUNT }, (_, i) => meta(String(900000 + i), `素材 ${i} ${"some longer text here ".repeat(i % 9)}`, Date.UTC(2026, 11, 20) - i * 1000, []));
  return [
    { path: "README.md", text: "x" },
    ...[first, ...rest].map((m) => ({ path: `materials/x/${m.post_id}/meta.json`, text: formatMaterialJson(m) })),
    { path: `materials/x/${PHOTO}/note.json`, text: formatMaterialJson({ translation, tags: ["a_rather_long_tag_name_here"], note: "" }) },
    { path: first.media[0]!.file, base64: photo },
    { path: "workspace.json", text: workspaceJson("11111111-1111-4111-8111-111111111111") },
  ];
}

test.beforeEach(async () => {
  const launched = await launchWithExtension();
  context = launched.context;
  url = `chrome-extension://${launched.extensionId}/manager.html`;
  manager = await context.newPage();
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(url);
  const photo = await manager.evaluate(async () => {
    const canvas = new OffscreenCanvas(1600, 1200);
    canvas.getContext("2d")!.fillRect(0, 0, 1600, 1200);
    return btoa(String.fromCharCode(...new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())));
  });
  await manager.evaluate(async ([name, list]) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name as string, { create: true });
    await Promise.all(
      (list as Array<{ path: string; text?: string; base64?: string }>).map(async (f) => {
        let dir = root;
        const parts = f.path.split("/");
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
        const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
        await w.write(f.text ?? Uint8Array.from(atob(f.base64!), (c) => c.charCodeAt(0)));
        await w.close();
      }),
    );
  }, [WS, files(photo)] as const);
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator(`[data-xpie-material="${PHOTO}"]`)).toBeVisible({ timeout: 15_000 });
});
test.afterEach(async () => {
  await context?.close();
});

test("Ctrl/Cmd 加 +、-、0 调整大小，按键不再交给浏览器；到头不动；重新打开后保留；不写工作空间", async () => {
  await manager.evaluate(() => {
    (globalThis as any).keys = [];
    window.addEventListener("keydown", (e) => { if (e.key !== "Control" && e.key !== "Meta") (globalThis as any).keys.push(e.defaultPrevented); });
  });
  const workspace = () => manager.evaluate(async (name) => (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle(name)).getFileHandle("workspace.json")).getFile()).text(), WS);
  const before = await workspace();
  expect(await scale()).toBe(100);
  const seen: number[] = [];
  for (const key of ["Control+=", "Control++", "Meta+=", "Control+NumpadAdd", "Control+-", "Control+0", "Meta+-", "Control+-"]) {
    await press(key);
    seen.push(await scale());
  }
  expect(seen).toEqual([110, 125, 150, 150, 125, 100, 90, 90]);
  expect(await manager.evaluate(() => (globalThis as any).keys)).toEqual(Array(8).fill(true));

  // 不带 Ctrl/Cmd 的照常输入；焦点在输入框里也能缩放，内容与焦点不变。
  await control("search").focus();
  await press("+", "-", "0", "Control+0", "Control+=");
  await expect(control("search")).toHaveValue("+-0");
  await expect(control("search")).toBeFocused();
  expect(await scale()).toBe(110);
  await control("search").fill("");
  expect(await workspace()).toBe(before);

  await manager.reload();
  await expect(manager.locator(`[data-xpie-material="${PHOTO}"]`)).toBeVisible();
  expect(await scale()).toBe(110);
});

test("另一个窗口的边栏跟着变；浏览器里存的值不合规时按 100%", async () => {
  const other = await context.newPage();
  await other.goto(url);
  await expect(other.locator("#rail")).toBeVisible();
  await press("Control+=");
  await expect.poll(() => scale(other)).toBe(110);
  // 不规定键名：把扩展存的每一项都改坏。
  await manager.evaluate(() => { for (const key of Object.keys(localStorage)) localStorage.setItem(key, "9999"); });
  await manager.reload();
  await expect(manager.locator("#rail")).toBeVisible();
  expect(await scale()).toBe(100);
});

for (const [percent, keys] of [[90, ["Control+-"]], [150, ["Control+=", "Control+=", "Control+="]]] as const) {
  test(`${percent}%：列表滚到哪里都没有空白`, async () => {
    await resize(400);
    await press(...keys);
    expect(await scale()).toBe(percent);
    // 可见范围内从上到下取几个点，每个点上都应是条目。
    const blanks = () => manager.evaluate(() => {
      const pane = document.querySelector(".pane")!.getBoundingClientRect();
      const from = document.querySelector("#mat .mat-tools")!.getBoundingClientRect().bottom + 8;
      const to = pane.bottom - 60;
      const list = document.querySelector("#mat-list")!.getBoundingClientRect();
      const points = [0, 0.25, 0.5, 0.75, 1].map((f) => from + (to - from) * f).filter((y) => y > list.top && y < list.bottom);
      const boxes = Array.from(document.querySelectorAll("#mat-list > li:not(.spacer)"), (li) => li.getBoundingClientRect());
      return { points: points.length, blank: points.filter((y) => !boxes.some((b) => b.top - 12 <= y && y <= b.bottom + 12)).length };
    });
    for (const at of [0.25, 0.5, 0.75, 1]) {
      await manager.locator(".pane").evaluate((pane, f) => { pane.scrollTop = (pane.scrollHeight - pane.clientHeight) * f; }, at);
      await expect.poll(blanks, { message: `滚到 ${at}` }).toEqual({ points: 5, blank: 0 });
    }
  });
}

test("并排还是单栏，按放大后剩下的宽度判断；返回按钮的文字跟着变", async () => {
  const layout = async () => {
    const list = (await manager.locator("#mat .browse").evaluate((el) => el.getBoundingClientRect().right));
    const left = (await detail().evaluate((el) => el.getBoundingClientRect().left));
    return { sideBySide: left >= list, back: await detail().locator("button").first().textContent() };
  };
  await resize(1000);
  await manager.locator(`[data-xpie-material="${PHOTO}"]`).click();
  const wide = await layout();
  expect(wide.sideBySide).toBe(true);
  // 1000 / 1.1 约 909：仍并排；1000 / 1.25 = 800：改为单栏。不改窗口大小。
  await press("Control+=");
  expect(await layout()).toEqual(wide);
  await press("Control+=");
  const narrow = await layout();
  expect(narrow.sideBySide).toBe(false);
  expect(narrow.back).not.toBe(wide.back);
  await expect(manager.locator("#mat .browse")).toBeHidden();
  // 放大后再拖宽，回到并排；缩小到 90% 时 850 像素已经够宽。
  await resize(1200);
  await expect.poll(layout).toEqual(wide);
  await press("Control+0", "Control+-");
  await resize(850);
  await expect.poll(layout).toEqual(wide);
});

test("150%：页面占满边栏，大图与询问框不超出边栏，没有横向滚动", async () => {
  await press("Control+=", "Control+=", "Control+=");
  const overflow = () => manager.evaluate(() => {
    const boxes = [document.documentElement, ...Array.from(document.querySelectorAll<HTMLElement>(".pane, .detail"))].filter((el) => el.getClientRects().length > 0);
    return boxes.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.id || el.className || el.tagName);
  });
  const box = (selector: string) => manager.locator(selector).evaluate((el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; });
  for (const width of [320, 360, 1400]) {
    await resize(width);
    const rail = await box("#rail");
    expect(Math.abs(rail.right - width) <= 1 && Math.abs(rail.bottom - HEIGHT) <= 1, `页签栏 ${width}`).toBe(true);
    expect(await overflow(), `素材列表 ${width}`).toEqual([]);

    await manager.locator(`[data-xpie-material="${PHOTO}"]`).click();
    expect(Math.abs((await box("[data-xpie-detail]")).bottom - HEIGHT) <= 1, `详情 ${width}`).toBe(true);
    const image = detail().locator("button.zoom");
    await expect.poll(() => image.locator("img").evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(1600);
    expect(await overflow(), `详情 ${width}`).toEqual([]);

    await image.click();
    const viewer = await box("dialog.viewer");
    for (const [edge, want] of [["left", 0], ["top", 0], ["right", width], ["bottom", HEIGHT]] as const) expect(Math.abs(viewer[edge] - want) <= 1, `大图 ${width} ${edge} ${viewer[edge]}`).toBe(true);
    await press("Escape");
    await expect(manager.locator("dialog.viewer")).toHaveCount(0);

    await detail().locator("button.danger").click();
    const ask = await box("dialog[open]");
    expect(ask.left >= 0 && ask.top >= 0 && ask.right <= width && ask.bottom <= HEIGHT, `询问框 ${width}`).toBe(true);
    await press("Escape");
    await expect(manager.locator("dialog[open]")).toHaveCount(0);
    await press("Escape");
    await expect(detail()).toBeHidden();

    for (const open of ["#rail [data-page=users]", '[data-xpie-control="open_settings"]']) {
      await manager.locator(open).click();
      expect(await overflow(), `${open} ${width}`).toEqual([]);
    }
    await manager.locator("#rail [data-page=main]").click();
  }
});
