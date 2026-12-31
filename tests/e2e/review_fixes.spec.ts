// 端到端测试：详情中的链接与被引用的帖子、用户备注的草稿、恢复写入时正在输入的备注、漏记横条与图标标记。不访问真实 x.com。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { launchWithExtension } from "../helpers/playwright_extension.ts";
import { buildMeta, formatMaterialJson } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

const WS = "ws_review";
const WS_ID = "11111111-1111-4111-8111-111111111111";
const POST = "1000000000000000901";
const USER = "2000000000000000001";
const CONTACT = `contacts/${USER}.json`;

const meta = buildMeta(
  {
    id: POST, text: "看这篇 https://t.co/aaa <b id=\"injected\">x</b>", lang: "zh", created_at: "2026-12-18T15:30:00.000Z",
    author: { rest_id: USER, handle: "main_author", name: "主帖作者" }, conversation_id: POST, in_reply_to_post_id: null, quoted_post_id: "1000000000000000900", media: [],
    links: [{ url: "https://t.co/aaa", expanded_url: "https://example.com/post?id=1" }],
    quoted: { post_id: "1000000000000000900", author: { rest_id: "3", handle: "quoted_author", name: "被引用的人" }, posted_at: "2026-12-17T10:00:00.000Z", lang: "en", text: "Quoted words https://t.co/bbb", links: [{ url: "https://t.co/bbb", expanded_url: "https://example.org/q" }] },
  },
  "2026-12-20T08:00:00.000Z",
);
const contact = { rest_id: USER, handle: "main_author", name: "主帖作者", tags: ["同行"], note: "原来的", created_at: "2026-12-20T08:00:00.000Z", updated_at: "2026-12-20T08:00:00.000Z" };
const FILES = [
  { path: "README.md", text: "x" },
  { path: `materials/x/${POST}/meta.json`, text: formatMaterialJson(meta) },
  { path: CONTACT, text: JSON.stringify(contact, null, 2) + "\n" },
  { path: "workspace.json", text: workspaceJson(WS_ID) },
];

let context: BrowserContext;
let extensionId: string;
let manager: Page;
const control = (name: string) => manager.locator(`[data-xpie-control="${name}"]`);

async function openManager(): Promise<void> {
  manager = await context.newPage();
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
}
async function readFile(path: string): Promise<string> {
  return manager.evaluate(async ([name, p]) => {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
    const parts = p!.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
  }, [WS, path]);
}

test.beforeEach(async () => {
  ({ context, extensionId } = await launchWithExtension());
  await openManager();
  await manager.evaluate(async ([name, list]) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(name as string, { create: true });
    for (const f of list as Array<{ path: string; text: string }>) {
      let dir = root;
      const parts = f.path.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(f.text);
      await w.close();
    }
  }, [WS, FILES] as const);
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toContainText("看这篇", { timeout: 15_000 });
});
test.afterEach(async () => {
  await context?.close();
});

test("详情：短链接显示成真实网址，显示被引用的帖子，按文本渲染；按被引用的作者能搜到", async () => {
  await manager.locator('[data-xpie-control="search"]').fill("quoted_author");
  await expect(manager.locator(`[data-xpie-material="${POST}"]:visible`)).toHaveCount(1);
  await expect(manager.locator(`[data-xpie-material="${POST}"]:visible`)).toContainText("https://example.com/post?id=1");
  await manager.locator(`[data-xpie-material="${POST}"]:visible`).click();
  const detail = manager.locator("[data-xpie-detail]");
  await expect(detail.getByRole("link", { name: "https://example.com/post?id=1" })).toHaveAttribute("href", "https://example.com/post?id=1");
  const quoted = detail.locator("[data-xpie-quoted]");
  await expect(quoted).toContainText("被引用的人");
  await expect(quoted).toContainText("Quoted words https://example.org/q");
  await expect(manager.locator("#injected")).toHaveCount(0);
  await expect(detail).not.toContainText("t.co");
});

test("用户备注写完立刻关闭：重新打开后自动写进档案，标签不变", async () => {
  await manager.locator('[data-page="users"]').click();
  await control("users_noted").click();
  await manager.locator(`[data-xpie-user-list] [data-xpie-user]`).click();
  await control("user_note_input").press("End");
  await control("user_note_input").pressSequentially("，又写了一句");
  await manager.close();
  await openManager();
  await expect.poll(async () => JSON.parse(await readFile(CONTACT)).note).toBe("原来的，又写了一句");
  expect(JSON.parse(await readFile(CONTACT)).tags).toEqual(["同行"]);
  await expect.poll(() => manager.evaluate(() => localStorage.length)).toBe(0);
});

/** 改掉或还原 workspace.json：改掉后写入暂停。 */
async function setWorkspaceFile(text: string): Promise<void> {
  await manager.evaluate(async ([name, content]) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
    const w = await (await dir.getFileHandle("workspace.json")).createWritable();
    await w.write(content!);
    await w.close();
  }, [WS, text]);
}

for (const [label, input, path] of [["素材", "note_input", `materials/x/${POST}/note.json`], ["用户", "user_note_input", CONTACT]] as const) {
  test(`写入暂停时写${label}备注，恢复的同时接着输入：全部写进文件，不报冲突`, async () => {
    if (label === "素材") await manager.locator(`[data-xpie-material="${POST}"]:visible`).click();
    else {
      await manager.locator('[data-page="users"]').click();
      await control("users_noted").click();
      await manager.locator(`[data-xpie-user-list] [data-xpie-user]`).click();
    }
    const original = await readFile("workspace.json");
    await setWorkspaceFile("{broken");
    await control(input).fill("前半段");
    await expect(manager.locator("#paused")).toBeVisible({ timeout: 10_000 });
    await setWorkspaceFile(original);
    // 点“重试”后每隔几毫秒输入一个字，跨过恢复写入的瞬间。
    await manager.evaluate(async (name) => {
      const box = document.querySelector<HTMLTextAreaElement>(`[data-xpie-control="${name}"]`)!;
      document.getElementById("paused-retry")!.click();
      for (let i = 0; i < 60; i++) {
        box.value += "字";
        box.dispatchEvent(new InputEvent("input", { bubbles: true }));
        await new Promise((r) => setTimeout(r, 5));
      }
    }, input);
    await expect.poll(async () => JSON.parse((await readFile(path).catch(() => "")) || "{}").note, { timeout: 10_000 }).toBe("前半段" + "字".repeat(60));
    await expect(manager.locator("#paused")).toBeHidden();
    await expect(manager.locator("body")).not.toContainText("载入文件里的内容");
    await expect(control(input)).toHaveValue("前半段" + "字".repeat(60));
    await expect.poll(() => manager.evaluate(() => localStorage.length)).toBe(0);
  });
}

test("打开边栏时写入暂停：素材与用户的备注下面写明有草稿；恢复后说明消失，草稿写进文件", async () => {
  const pending = manager.locator("[data-xpie-note-pending]:visible");
  await manager.evaluate(([ws, post, user]) => {
    const draft = (note: string, base: string) => JSON.stringify({ note, base, handle: "main_author", name: "主帖作者", existed: true });
    localStorage.setItem(`note_draft|${ws}|material|${post}`, draft("素材草稿", ""));
    localStorage.setItem(`note_draft|${ws}|user|${user}`, draft("用户草稿", "原来的"));
  }, [WS_ID, POST, USER]);
  const original = await readFile("workspace.json");
  await setWorkspaceFile("{broken");
  await manager.reload();
  await expect(manager.locator("#paused")).toBeVisible({ timeout: 10_000 });
  await manager.locator(`[data-xpie-material="${POST}"]:visible`).click();
  await expect(pending).toHaveText("有一段备注还没写进文件，恢复写入后会自动写入。");
  await expect(control("note_input")).toHaveValue("");
  await control("view_author").click();
  await expect(control("user_note_input")).toBeVisible();
  await expect(pending).toHaveCount(1);
  expect(await manager.evaluate(() => localStorage.length)).toBe(2);
  await setWorkspaceFile(original);
  await manager.locator("#paused-retry").click();
  await expect.poll(async () => JSON.parse(await readFile(CONTACT)).note).toBe("用户草稿");
  await expect.poll(async () => JSON.parse((await readFile(`materials/x/${POST}/note.json`).catch(() => "")) || "{}").note).toBe("素材草稿");
  await expect(pending).toHaveCount(0);
  await expect(control("user_note_input")).toHaveValue("用户草稿");
  await expect.poll(() => manager.evaluate(() => localStorage.length)).toBe(0);
});

test("漏记的互动：图标有标记，边栏有横条；点“知道了”后都消失，重新打开也没有", async () => {
  const worker = context.serviceWorkers()[0]!;
  const badge = () => worker.evaluate(async () => [await (globalThis as any).chrome.action.getBadgeText({}), await (globalThis as any).chrome.action.getTitle({})]);
  const banner = manager.locator("[data-xpie-missed]");
  await expect(banner).toBeHidden();
  expect((await badge())[0]).toBe("");
  await manager.evaluate(async (id) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("xpie");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve) => {
      const tx = db.transaction("kv", "readwrite");
      tx.objectStore("kv").put({ count: 3, since: "2026-12-20T08:00:00.000Z" }, `missed_interactions|${id}`);
      tx.oncomplete = () => resolve();
    });
    db.close();
  }, WS_ID);
  await manager.reload();
  await expect(banner).toContainText("有 3 条互动没有记录，从 2026-12-20");
  await expect.poll(badge).toEqual(["!", "XPie：有互动没有记录"]);
  await control("dismiss_missed").click();
  await expect(banner).toBeHidden();
  await expect.poll(badge).toEqual(["", "打开 XPie"]);
  await manager.reload();
  await expect(manager.locator('[data-xpie-view="main"]')).toContainText("看这篇");
  await expect(banner).toBeHidden();
});
