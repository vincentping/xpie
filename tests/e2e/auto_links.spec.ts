// 端到端测试：X 给图片、视频自动加在正文末尾的短链接，边栏中不显示；作者自己写的链接照常显示。不访问真实 x.com。
// 作者写的链接在 links 中有真实网址；末尾没有对应的就是 X 自动加的。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";
import { TRANSLATION_ENGINE, buildMeta, formatMaterialJson } from "../../src/lib/workspace/material_format.ts";
import { workspaceJson } from "../../src/lib/workspace/workspace_meta.ts";

const SOURCE = readFileSync(join(import.meta.dirname, "..", "..", "src", "lib", "ui", "linked_text.ts"), "utf8");
test.skip(!SOURCE.includes("withoutAutoLinks"), "待实现 linked_text.ts 的 withoutAutoLinks");

const WS = "ws_auto_links";
const USER = "2000000000000000001";
const author = { rest_id: USER, handle: "main_author", name: "主帖作者" };
const at = "2026-12-18T15:30:00.000Z";
const link = (id: string) => ({ url: `https://t.co/${id}`, expanded_url: `https://example.com/${id}` });
const photo = (name: string) => ({ type: "photo" as const, url: `https://pbs.twimg.com/media/${name}.png`, variants: [] });
const [MAIN, BARE, REAL, THREAD] = ["1000000000000000911", "1000000000000000912", "1000000000000000913", "1000000000000000914"];
const post = (id: string, text: string, more: object = {}) =>
  buildMeta({ id, text, lang: "en", created_at: at, author, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media: [photo(`m${id}`)], ...more } as Parameters<typeof buildMeta>[0], "2026-12-20T08:00:00.000Z");
const note = (text: string) => formatMaterialJson({ translation: { text, target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: at }, tags: [], note: "" });

const thread = post(THREAD, "First of thread https://t.co/autoT1", { media: [photo("t1"), photo("t2"), photo("t3")] });
const METAS = [
  post(MAIN, "Main words https://t.co/real1 middle https://t.co/autoM1 end\nhttps://t.co/autoM2", {
    links: [link("real1")],
    quoted_post_id: "1000000000000000900",
    quoted: { post_id: "1000000000000000900", author: { rest_id: "3", handle: "quoted_author", name: "被引用的人" }, posted_at: at, lang: "en", text: "Quoted words https://t.co/autoQ1" },
  }),
  post(BARE, "https://t.co/autoB1"),
  // 末尾是作者写的链接，后面还有自动加的两个。
  post(REAL, "Read this https://t.co/real2 https://t.co/autoR1 https://t.co/autoR2", { links: [link("real2")] }),
  {
    ...thread,
    thread: {
      complete: true,
      posts: [
        { post_id: "1000000000000000915", posted_at: at, text: "Second of thread https://t.co/autoT2", lang: "en", quoted_post_id: null, media: [1] },
        { post_id: "1000000000000000916", posted_at: at, text: "https://t.co/autoT3", lang: "en", quoted_post_id: null, media: [2] },
      ],
    },
  },
];
const record = (n: number, excerpt: string) => ({
  record_id: `like_${n}`, type: "like", direction: "out", post_id: `100000000000000093${n}`, created_post_id: null, user_id: USER, handle: "main_author", my_handle: "me",
  text: null, post_excerpt: excerpt, at: `2026-12-2${n}T08:00:00.000Z`, source: "intercept",
});
const FILES = [
  { path: "README.md", text: "x" },
  ...METAS.map((m) => ({ path: `materials/x/${m.post_id}/meta.json`, text: formatMaterialJson(m) })),
  { path: `materials/x/${MAIN}/note.json`, text: note("主帖译文 https://t.co/autoM2") },
  { path: "interactions/2026-12.jsonl", text: [record(1, "Liked words https://t.co/autoI1"), record(2, "https://t.co/autoI2")].map((r) => JSON.stringify(r) + "\n").join("") },
  { path: `contacts/${USER}.json`, text: JSON.stringify({ rest_id: USER, handle: "main_author", name: "主帖作者", tags: ["同行"], note: "", created_at: at, updated_at: at }, null, 2) + "\n" },
  { path: "workspace.json", text: workspaceJson("11111111-1111-4111-8111-111111111111") },
];

let context: BrowserContext;
let manager: Page;
const detail = () => manager.locator("[data-xpie-detail]");
const card = (id: string) => manager.locator(`[data-xpie-material="${id}"]:visible`);
/** 各文件的内容；下载图片会改 status，不比较它。 */
const files = () => manager.evaluate(async ([name, paths]) => {
  const out: string[] = [];
  for (const p of paths as string[]) {
    let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name as string);
    const parts = p.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    out.push(await (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text().then((text) => text.replace(/"status": "\w+"/g, "")));
  }
  return out;
}, [WS, FILES.map((f) => f.path)] as const);

test.beforeEach(async () => {
  const launched = await launchWithExtension();
  context = launched.context;
  // 图片一律 404，不访问真实网站。
  await routeX(context, {});
  manager = await context.newPage();
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(`chrome-extension://${launched.extensionId}/manager.html`);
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
  await manager.locator('[data-xpie-control="choose_folder"]').click();
  await manager.locator('[data-xpie-control="start"]').click();
  await expect(card(MAIN)).toBeVisible({ timeout: 15_000 });
});
test.afterEach(async () => {
  await context?.close();
});

test("素材页：正文、译文、引用框、整串各条都不显示末尾自动加的短链接；作者写的照常显示", async () => {
  // 列表。
  await expect(card(MAIN)).toContainText("主帖译文");
  await expect(card(REAL).locator(".mat-text")).toHaveText("Read this https://example.com/real2");
  await expect(card(THREAD).locator(".mat-text")).toHaveText("First of thread");
  for (const id of [MAIN, BARE, REAL, THREAD]) expect(await card(id).textContent()).not.toMatch(/autoM2|autoB|autoR|autoT/);

  await card(MAIN).click();
  // 不在末尾的不动：不能确定是不是自动加的。
  await expect(detail().locator("[data-xpie-original] .body")).toHaveText("Main words https://example.com/real1 middle https://t.co/autoM1 end");
  await expect(detail().locator("[data-xpie-translation] .body")).toHaveText("主帖译文");
  await expect(detail().locator("[data-xpie-quoted] .body")).toHaveText("Quoted words");
  await manager.keyboard.press("Escape");

  await card(REAL).click();
  await expect(detail().locator("[data-xpie-original] .body")).toHaveText("Read this https://example.com/real2");
  await expect(detail().getByRole("link", { name: "https://example.com/real2" })).toHaveCount(1);
  await manager.keyboard.press("Escape");

  // 只有图片、没有文字的：不留空的“原文”。
  await card(BARE).click();
  await expect(detail()).toBeVisible();
  await expect(detail().locator("[data-xpie-original]")).toHaveCount(0);
  await manager.keyboard.press("Escape");

  await card(THREAD).click();
  await expect(detail().locator("[data-xpie-thread-post]")).toHaveCount(2);
  await expect(detail().locator("[data-xpie-original] .body")).toHaveText(["First of thread", "Second of thread"]);
  await expect(detail()).not.toContainText("t.co");
});

test("用户页：互动记录里的原帖开头同样处理；只有短链接时不留空框。文件不变", async () => {
  const before = await files();
  await manager.locator('[data-page="users"]').click();
  await manager.locator('[data-xpie-control="users_noted"]').click();
  await manager.locator("[data-xpie-user-list] [data-xpie-user]").click();
  const box = manager.locator("[data-xpie-user-detail]");
  await expect(box.locator(".act-head")).toHaveCount(2);
  await expect(box.locator(".act-post")).toHaveText(["Liked words"]);
  expect(await files()).toEqual(before);
});
