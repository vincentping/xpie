// 端到端测试：素材页的虚拟列表、焦点，以及标签保存失败后的处理。
// 补充 materials.spec.ts，不替代它。
// 不访问真实 x.com。工作空间放在 OPFS 中，由测试直接写入素材文件；界面元素用 data-xpie-* 标记定位。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { launchWithExtension } from "../helpers/playwright_extension.ts";
import { buildMeta, formatMaterialJson, withMediaStatus } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

const WS = "ws_material_fixes";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const [PHOTO, VIDEO] = ["1000000000000000901", "1000000000000000902"];
const SCALE = 600;
/** 排序后的帖子 ID：保存时间新的在前，同一时间 ID 大的在前。 */
const ORDER = [PHOTO, VIDEO, ...Array.from({ length: SCALE }, (_, i) => String(900000 + SCALE - 1 - i))];

let context: BrowserContext;
let manager: Page;

function meta(id: string, savedAt: string, text: string, media: Parameters<typeof buildMeta>[0]["media"]) {
  return buildMeta(
    { id, text, lang: "en", created_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "2000000000000000001", handle: "fix_author", name: "Fix Author" }, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media },
    savedAt,
  );
}

function files(): Array<{ path: string; text?: string; base64?: string }> {
  const photo = withMediaStatus(meta(PHOTO, "2026-12-20T08:00:03.000Z", "Photo post", [{ type: "photo", url: "https://pbs.twimg.com/media/m901.png", variants: [] }]), 0, "downloaded");
  const video = meta(VIDEO, "2026-12-20T08:00:02.000Z", "Video post", [{ type: "video", url: "https://pbs.twimg.com/v902.jpg", variants: [{ url: "https://video.twimg.com/v902.mp4", content_type: "video/mp4", bitrate: 1 }] }]);
  return [
    ...Array.from({ length: SCALE }, (_, i) => {
      const id = String(900000 + i);
      // 长短不一的正文：列表中的行高不同。
      const value = meta(id, "2026-12-19T08:00:00.000Z", `规模素材 ${i}` + " 很长的正文".repeat(i % 7 === 0 ? 30 : 1), [{ type: "video", url: "https://pbs.twimg.com/scale.jpg", variants: [{ url: "https://video.twimg.com/scale.mp4", content_type: "video/mp4", bitrate: 1 }] }]);
      return { path: `materials/x/${id}/meta.json`, text: formatMaterialJson(value) };
    }),
    { path: "README.md", text: "x" },
    ...[photo, video].map((m) => ({ path: `materials/x/${m.post_id}/meta.json`, text: formatMaterialJson(m) })),
    { path: photo.media[0]!.file, base64: PNG },
    { path: "workspace.json", text: workspaceJson("22222222-2222-4222-8222-222222222222") },
  ];
}

const card = (id: string) => manager.locator(`[data-xpie-material="${id}"]:visible`);
const control = (name: string) => manager.locator(`[data-xpie-control="${name}"]`);
const detail = () => manager.locator("[data-xpie-detail]");
const pane = () => manager.locator(".pane").filter({ has: manager.locator("#mat") });
const mounted = () => manager.locator("#mat-list [data-xpie-material]").count();

async function readNote(id: string): Promise<{ tags: string[]; note: string } | null> {
  return manager.evaluate(async ([name, postId]) => {
    try {
      const dir = await (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle(name!)).getDirectoryHandle("materials")).getDirectoryHandle("x")).getDirectoryHandle(postId!);
      return JSON.parse(await (await (await dir.getFileHandle("note.json")).getFile()).text());
    } catch {
      return null;
    }
  }, [WS, id]);
}

/** 视野中间一横条（上下 8 像素）里有素材，不是空白的占位。不取一个点：媒体墙的格子之间有间距。 */
async function middleIsMaterial(): Promise<boolean> {
  return pane().evaluate((el) => {
    const box = el.getBoundingClientRect();
    const mid = box.top + box.height / 2;
    return Array.from(el.querySelectorAll("#mat-list [data-xpie-material]")).some((m) => {
      const r = m.getBoundingClientRect();
      return r.height > 0 && r.top <= mid + 8 && r.bottom >= mid - 8;
    });
  });
}

test.beforeEach(async () => {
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
  }, [WS, files()] as const);
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toContainText("Photo post", { timeout: 15_000 });
  await control("search").fill("规模素材");
  await expect(manager.locator("#mat-found")).toContainText(String(SCALE), { timeout: 15_000 });
  await control("clear_filters").click();
});
test.afterEach(async () => {
  await context?.close();
});

test("宽窄切换：滚到中间后改变宽度，视野里仍是素材，条目数有上限", async () => {
  await manager.setViewportSize({ width: 360, height: 800 });
  await pane().evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
  await expect.poll(middleIsMaterial).toBe(true);
  for (const width of [1100, 360, 1100]) {
    await manager.setViewportSize({ width, height: 800 });
    await expect.poll(middleIsMaterial).toBe(true);
    expect(await mounted()).toBeLessThanOrEqual(200);
  }
});

test("媒体墙列数变化：改变宽度后滚到末尾，最后一格在，中间不是空白", async () => {
  await manager.setViewportSize({ width: 360, height: 800 });
  await control("view_wall").click();
  for (const width of [360, 1300, 600]) {
    await manager.setViewportSize({ width, height: 800 });
    await pane().evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
    await expect.poll(middleIsMaterial).toBe(true);
    await expect.poll(async () => {
      await pane().evaluate((el) => { el.scrollTop = el.scrollHeight; });
      return manager.locator('[data-xpie-material="900000"]').count();
    }, { timeout: 10_000, intervals: [100] }).toBe(1);
    expect(await mounted()).toBeLessThanOrEqual(200);
  }
});

test("详情返回：窄布局中从中间打开一条，返回后滚动位置与焦点不变", async () => {
  await manager.setViewportSize({ width: 360, height: 800 });
  await pane().evaluate((el) => { el.scrollTop = el.scrollHeight / 2; });
  await expect.poll(middleIsMaterial).toBe(true);
  const id = await pane().evaluate((el) => {
    const box = el.getBoundingClientRect();
    const mid = box.top + box.height / 2;
    const hit = Array.from(el.querySelectorAll<HTMLElement>("#mat-list [data-xpie-material]")).find((m) => {
      const r = m.getBoundingClientRect();
      return r.top <= mid && r.bottom >= mid;
    });
    return hit!.dataset.xpieMaterial!;
  });
  // 量出的行高修正占位后，浏览器的滚动锚定会调整 scrollTop：比较这一条在屏幕上的位置。
  const place = () => card(id).evaluate((el) => Math.round(el.getBoundingClientRect().top));
  let last: number | null = null;
  await expect.poll(async () => {
    const now = await place();
    const same = now === last;
    last = now;
    return same;
  }, { intervals: [200] }).toBe(true);
  const before = await place();
  await card(id).click();
  await expect(detail()).toBeVisible();
  await control("detail_back").click();
  await expect(detail()).toBeHidden();
  await expect(card(id)).toBeFocused();
  expect(Math.abs((await place()) - before)).toBeLessThanOrEqual(2);
});

test("键盘：用 Tab 一条条走过生成范围的边界，再用 Shift+Tab 走回来", async () => {
  await manager.setViewportSize({ width: 360, height: 800 });
  await card(PHOTO).focus();
  const steps = 80;
  for (let i = 1; i <= steps; i++) {
    await manager.keyboard.press("Tab");
    await expect(manager.locator(`[data-xpie-material="${ORDER[i]}"]`)).toBeFocused();
  }
  expect(await mounted()).toBeLessThanOrEqual(200);
  for (let i = steps - 1; i >= 0; i--) {
    await manager.keyboard.press("Shift+Tab");
    await expect(manager.locator(`[data-xpie-material="${ORDER[i]}"]`)).toBeFocused();
  }
});

test("标签失败后点另一条：留在原处，提示与输入都在", async () => {
  await manager.setViewportSize({ width: 1100, height: 800 });
  await card(PHOTO).click();
  const invalid = "长".repeat(51);
  await control("tag_input").fill(invalid);
  await control("tag_input").press("Enter");
  await expect(detail()).toContainText("没有保存");
  await card(VIDEO).click();
  await expect(detail()).toContainText("Photo post");
  await expect(detail()).toContainText("没有保存");
  await expect(control("tag_input")).toHaveValue(invalid);
});

test("修正后保存：改成合规的标签再按回车，保存成功，可以离开", async () => {
  await manager.setViewportSize({ width: 1100, height: 800 });
  await card(PHOTO).click();
  await control("tag_input").fill("长".repeat(51));
  await control("tag_input").press("Enter");
  await expect(detail()).toContainText("没有保存");
  await control("tag_input").fill("修正后");
  await control("tag_input").press("Enter");
  await expect.poll(async () => (await readNote(PHOTO))?.tags).toEqual(["修正后"]);
  await expect(detail()).not.toContainText("没有保存");
  await card(VIDEO).click();
  await expect(detail()).toContainText("Video post");
});

test("标签与备注都有没保存的输入：放弃标签修改不清掉备注", async () => {
  await manager.setViewportSize({ width: 1100, height: 800 });
  await card(PHOTO).click();
  await control("tag_input").fill("长".repeat(51));
  await control("tag_input").press("Enter");
  await expect(detail()).toContainText("没有保存");
  await control("note_input").fill("备注草稿");
  await detail().getByRole("button", { name: "放弃这次修改", exact: true }).click();
  await expect(control("tag_input")).toHaveValue("");
  await expect(control("note_input")).toHaveValue("备注草稿");
  await expect.poll(async () => (await readNote(PHOTO))?.note).toBe("备注草稿");
  await control("detail_back").click();
  await expect(detail()).toBeHidden();
});
