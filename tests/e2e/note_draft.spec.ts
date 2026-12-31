// 端到端测试：写完备注马上关掉边栏，内容不丢。
// 不访问真实 x.com。用标签页打开管理页代替边栏；真实边栏手动核对。

import { test as base, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension } from "../helpers/playwright_extension.ts";
import { TRANSLATION_ENGINE, buildMeta, formatMaterialJson, withMediaStatus } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

const WS = "ws_materials";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const [PHOTO, VIDEO, HTML] = ["1000000000000000801", "1000000000000000802", "1000000000000000803"];
const test = base.extend<{ materialCount: number }>({ materialCount: [0, { option: true }] });

let context: BrowserContext;
let manager: Page;
let extensionId = "";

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

test.skip(!existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "ui", "note_draft.ts")), "待实现");

test.beforeEach(async ({ materialCount }) => {
  const launched = await launchWithExtension();
  context = launched.context;
  extensionId = launched.extensionId;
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

const NOTE = `materials/x/${PHOTO}/note.json`;
const savedNote = async () => JSON.parse((await readFile(NOTE)) || "{}");

async function reopen(): Promise<void> {
  manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await expect(card(PHOTO)).toHaveCount(1, { timeout: 15_000 });
}

test("写完备注立刻关闭：重新打开后自动写进文件，译文与标签不变，不报外部改动", async () => {
  await card(PHOTO).click();
  await control("note_input").pressSequentially("关闭前的备注");
  await manager.close();
  await reopen();
  // 不用点开这条素材。
  await expect.poll(async () => (await savedNote()).note).toBe("关闭前的备注");
  expect([(await savedNote()).tags, (await savedNote()).translation.text]).toEqual([["冷门标签"], "交付是一种功能"]);
  await expect(control("open_settings")).toHaveAttribute("title", "设置");
  await card(PHOTO).click();
  await expect(control("note_input")).toHaveValue("关闭前的备注");
});

test("补写过的草稿不会再写一次：之后清空备注，重新打开仍是空的", async () => {
  await card(PHOTO).click();
  await control("note_input").pressSequentially("草稿");
  await manager.close();
  await reopen();
  await expect.poll(async () => (await savedNote()).note).toBe("草稿");
  await card(PHOTO).click();
  await control("note_input").fill("");
  await control("note_input").blur();
  await expect.poll(async () => (await savedNote()).note).toBe("");
  await manager.close();
  await reopen();
  await manager.waitForTimeout(1000);
  expect((await savedNote()).note).toBe("");
});

test("关闭期间文件被别的程序改过：不覆盖，草稿放回输入框并说明，可以换成文件里的", async () => {
  await card(PHOTO).click();
  await control("note_input").pressSequentially("我的草稿");
  await manager.close();
  // 在另一个扩展页面里改文件，这时没有打开边栏。
  manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manifest.json`);
  await manager.evaluate(async ([name, path]) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
    const parts = path!.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const file = await dir.getFileHandle(parts.at(-1)!);
    const text = await (await file.getFile()).text();
    const w = await file.createWritable();
    await w.write(JSON.stringify({ ...JSON.parse(text), note: "外部的备注" }, null, 2) + "\n");
    await w.close();
  }, [WS, NOTE]);
  await manager.close();
  await reopen();
  await manager.waitForTimeout(1000);
  expect((await savedNote()).note).toBe("外部的备注");
  await card(PHOTO).click();
  await expect(control("note_input")).toHaveValue("我的草稿");
  await expect(detail()).toContainText("没有保存");
  await detail().getByRole("button", { name: "载入文件里的内容" }).click();
  await expect(control("note_input")).toHaveValue("外部的备注");
});
