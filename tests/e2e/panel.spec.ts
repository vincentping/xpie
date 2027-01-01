// 端到端测试：首次设置、设置页、写入异常、诊断导出。
// 不访问真实 x.com。
//
// 依赖的标记：
//   视图 [data-xpie-view="setup|main|settings"]，同一时间只有一个可见
//   控件 [data-xpie-control="choose_folder|start|open_settings|back|write_issues|retry|discard|dialog_confirm|dialog_cancel|export_diagnostics"]
//   设置项 [data-xpie-setting="<契约 §1.1 的字段名>"]，是 <select> 或 checkbox
//   需要处理的事：齿轮上的红点 [data-xpie-attention]
//   搁置的任务 [data-xpie-held="<post_id>"]
// 选择文件夹：测试把 showDirectoryPicker 换成返回 OPFS 子目录，其余流程与产品相同。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";
import { DEFAULT_SETTINGS } from "../../src/lib/workspace/settings.ts";
import { SUPPORTED_SCHEMA_VERSION } from "../../src/lib/workspace/workspace_meta.ts";

const TIMELINE = readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "HomeTimeline", "20261220_constructed_material_loop.json"), "utf8");
const P601 = "1000000000000000601";
const P602 = "1000000000000000602";
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const article = (id: string): string => `<article data-testid="tweet" id="a${id.slice(-3)}">
  <div data-testid="User-Name"><a href="/loop_author/status/${id}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">post ${id.slice(-3)}</div>
  <div role="group"><button data-testid="reply">r</button></div>
</article>`;
const HOME = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>fake x.com</title></head><body>${article(P601)}${article(P602)}
<script>fetch("/i/api/graphql/pnl001/HomeTimeline?variables=%7B%7D").then((r) => r.text());</script></body></html>`;

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  ({ context, extensionId } = await launchWithExtension());
  await routeX(
    context,
    { "/home": { contentType: "text/html; charset=utf-8", body: HOME }, "/i/api/graphql/pnl001/HomeTimeline": { contentType: "application/json", body: TIMELINE } },
    { "pbs.twimg.com/media/mlp_601.jpg": { contentType: "image/png", body: PNG }, "pbs.twimg.com/media/mlp_602.jpg": { contentType: "image/png", body: PNG } },
  );
});
test.afterEach(async () => {
  await context?.close();
});

const WS = "ws_panel";
const view = (page: Page, name: string) => page.locator(`[data-xpie-view="${name}"]`);
const control = (page: Page, name: string) => page.locator(`[data-xpie-control="${name}"]`);
const setting = (page: Page, name: string) => page.locator(`[data-xpie-setting="${name}"]:visible`);
const button = (x: Page, id: string, action: string) => x.locator(`#a${id.slice(-3)} [data-xpie-action="${action}"]:not([data-xpie-quote])`);

async function openManager(): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await page.goto(`chrome-extension://${extensionId}/manager.html`);
  return page;
}

async function openX(): Promise<Page> {
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  return x;
}

/** 直接经 OPFS 读写工作空间中的文件：模拟用户在文件夹里操作。 */
async function readFile(page: Page, path: string): Promise<string | null> {
  return page.evaluate(
    async ([name, p]) => {
      try {
        let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!);
        const parts = p!.split("/");
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        return await (await (await dir.getFileHandle(parts.at(-1)!)).getFile()).text();
      } catch {
        return null;
      }
    },
    [WS, path],
  );
}
async function writeFile(page: Page, path: string, text: string): Promise<void> {
  await page.evaluate(
    async ([name, p, content]) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(name!, { create: true });
      const parts = p!.split("/");
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const writable = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await writable.write(content!);
      await writable.close();
    },
    [WS, path, text],
  );
}
async function finishSetup(manager: Page): Promise<void> {
  await control(manager, "choose_folder").click();
  await expect(view(manager, "main")).toBeVisible();
}

test("首次设置：一页，只有选择文件夹；选好后自动进入素材页，空列表里提示刷新 X 页面", async () => {
  const manager = await openManager();
  await expect(view(manager, "setup")).toBeVisible();
  await expect(view(manager, "setup")).toContainText("欢迎使用 叉派 XPie");
  // 按钮上面只有两句；要说明的在按钮下面，用小字。
  const text = await view(manager, "setup").innerText();
  const order = ["XPie 只在这个文件夹里读写文件", "建议新建一个空文件夹", "选择文件夹\n", "以前用过 XPie？把原来的文件夹复制到这台电脑", "XPie 会记下你自己的点赞、回复、转发、引用和书签，可在设置中关闭", "小提示"].map((part) => text.indexOf(part));
  expect(order.every((at) => at >= 0), text).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  await expect(view(manager, "setup").locator(".hint")).toContainText(["以前用过 XPie？", "最近看过的帖子和用户会临时缓存在浏览器里。数据都在你的电脑上，不上传。"]);
  await expect(view(manager, "setup").locator("[data-xpie-setting]")).toHaveCount(0);
  await expect(view(manager, "setup").locator("button")).toHaveCount(1);
  await expect(view(manager, "main")).toBeHidden();

  const x = await openX();
  await button(x, P601, "save").click();
  await expect(x.locator("#a601")).toContainText("先点 XPie 图标选择文件夹");

  await control(manager, "choose_folder").click();
  await expect(view(manager, "main")).toBeVisible();
  await expect(view(manager, "setup")).toBeHidden();
  await expect(view(manager, "main")).toContainText("刷新一下 X 页面");
  await expect.poll(async () => JSON.parse((await readFile(manager, "workspace.json")) ?? "{}").schema_version).toBe(SUPPORTED_SCHEMA_VERSION);
  expect(await readFile(manager, "README.md")).not.toBeNull();

  await manager.reload();
  await expect(view(manager, "main")).toBeVisible();
  await expect(view(manager, "setup")).toBeHidden();
});

test("首次设置：没有选成就留在这一页，说明原因，可以再选；选成了才进入素材页", async () => {
  const manager = await openManager();
  // 依次：用户取消；选中不能用的文件夹；选中可以用的。
  await manager.evaluate((name) => {
    const pick = (globalThis as any).showDirectoryPicker;
    let times = 0;
    (globalThis as any).showDirectoryPicker = async () => {
      times += 1;
      document.documentElement.dataset.picked = String(times);
      if (times === 1) throw new DOMException("cancelled", "AbortError");
      if (times === 2) return (await navigator.storage.getDirectory()).getDirectoryHandle(`${name}_old`, { create: true });
      return pick();
    };
  }, WS);
  await manager.evaluate(async (name) => {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(`${name}_old`, { create: true });
    const writable = await (await dir.getFileHandle("workspace.json", { create: true })).createWritable();
    await writable.write(JSON.stringify({ schema_version: 0, workspace_id: "11111111-1111-4111-8111-111111111111", settings: {} }));
    await writable.close();
  }, WS);

  await control(manager, "choose_folder").click();
  await expect(manager.locator("html")).toHaveAttribute("data-picked", "1");
  await expect(view(manager, "setup")).toBeVisible();
  await expect(manager.locator("#setup-error")).toBeHidden();

  await control(manager, "choose_folder").click();
  await expect(manager.locator("#setup-error")).toContainText("请选择一个新的文件夹");
  await expect(view(manager, "setup")).toBeVisible();
  await expect(view(manager, "main")).toBeHidden();

  await control(manager, "choose_folder").click();
  await expect(view(manager, "main")).toBeVisible();
  await expect(view(manager, "setup")).toBeHidden();
});

test("选中已有工作空间：沿用其中的设置，不改 workspace.json", async () => {
  const manager = await openManager();
  const existing = JSON.stringify({ schema_version: SUPPORTED_SCHEMA_VERSION, workspace_id: "11111111-1111-4111-8111-111111111111", settings: { theme: "dark", video_quality: "balanced" } }, null, 2) + "\n";
  await writeFile(manager, "workspace.json", existing);
  await finishSetup(manager);
  await expect(manager.locator("html")).toHaveAttribute("data-theme", "dark");
  await control(manager, "open_settings").click();
  await expect(view(manager, "settings")).toBeVisible();
  await expect(view(manager, "main")).toBeHidden();
  await expect(setting(manager, "video_quality")).toHaveValue("balanced");
  await expect(setting(manager, "translation_target")).toHaveCount(0);
  await expect(setting(manager, "show_translate_button")).toHaveCount(0);
  expect(await readFile(manager, "workspace.json")).toBe(existing);
  await control(manager, "back").click();
  await expect(view(manager, "main")).toBeVisible();
});

test("选好文件夹之前浏览过的帖子不缓存：之后收藏要先刷新页面", async () => {
  test.fixme((SUPPORTED_SCHEMA_VERSION as number) === 0, "待实现");
  const x = await openX();
  await expect(button(x, P601, "save")).toBeVisible();
  const manager = await openManager();
  await finishSetup(manager);
  await x.bringToFront();
  await button(x, P601, "save").click();
  await expect(x.locator(`#a${P601.slice(-3)}`)).toContainText("请刷新页面");
  expect(await readFile(manager, `materials/x/${P601}/meta.json`)).toBeNull();
  await x.reload();
  await button(x, P601, "save").click();
  await expect.poll(() => readFile(manager, `materials/x/${P601}/meta.json`)).not.toBeNull();
});

test("设置页：关掉网页上的按钮，刷新 X 页面后生效", async () => {
  const manager = await openManager();
  await finishSetup(manager);
  const x = await openX();
  await expect(button(x, P601, "save")).toHaveCount(1);
  await control(manager, "open_settings").click();
  const oneButton = !("show_download_button" in DEFAULT_SETTINGS);
  if (oneButton) await expect(setting(manager, "show_download_button")).toHaveCount(0);
  await setting(manager, "show_save_button").uncheck();
  await expect.poll(async () => JSON.parse((await readFile(manager, "workspace.json")) ?? "{}").settings?.show_save_button).toBe(false);
  await x.reload();
  await expect(x.locator("#a601 [data-xpie-post]")).toHaveCount(1); // 标记还开着，按钮已去掉
  await expect(x.locator(oneButton ? "#a601 [data-xpie-action]" : '#a601 [data-xpie-action="save"]')).toHaveCount(0);
});

test("写入异常：说明有几条没有保存，其他收藏照常；放弃后消失，不改用户的文件", async () => {
  const manager = await openManager();
  await finishSetup(manager);
  const x = await openX();
  const meta = (id: string) => `materials/x/${id}/meta.json`;
  await button(x, P601, "save").click();
  await expect.poll(async () => (await readFile(manager, meta(P601)))?.includes('"downloaded"') ?? false, { timeout: 15_000 }).toBe(true);
  await expect(control(manager, "write_issues")).toBeHidden();
  await writeFile(manager, meta(P601), "{broken");

  await button(x, P601, "save").click();
  await expect(control(manager, "write_issues")).toContainText("有 1 条没有保存");
  await expect(manager.locator("[data-xpie-attention]")).toBeVisible();
  await button(x, P602, "save").click();
  await expect.poll(() => readFile(manager, meta(P602)), { timeout: 15_000 }).not.toBeNull();

  await control(manager, "write_issues").click();
  const held = manager.locator(`[data-xpie-held="${P601}"]`);
  await expect(held).toContainText(meta(P601));
  await held.locator('[data-xpie-control="retry"]').click();
  await expect(held).toBeVisible();
  await held.locator('[data-xpie-control="discard"]').click();
  await control(manager, "dialog_cancel").click();
  await expect(held).toBeVisible();
  await held.locator('[data-xpie-control="discard"]').click();
  await control(manager, "dialog_confirm").click();
  await expect(held).toHaveCount(0);
  await expect(control(manager, "write_issues")).toBeHidden();
  expect(await readFile(manager, meta(P601))).toBe("{broken");
});

test("诊断信息导出：不含帖子、账号与文件夹名", async () => {
  const manager = await openManager();
  await finishSetup(manager);
  const x = await openX();
  await button(x, P601, "save").click();
  await expect.poll(() => readFile(manager, `materials/x/${P601}/meta.json`), { timeout: 15_000 }).not.toBeNull();
  await control(manager, "open_settings").click();
  const [download] = await Promise.all([manager.waitForEvent("download"), control(manager, "export_diagnostics").click()]);
  expect(download.suggestedFilename()).toMatch(/^xpie_diagnostics_\d{8}_\d{6}\.json$/);
  const text = readFileSync(await download.path(), "utf8");
  expect(JSON.parse(text).format).toBe("xpie_diagnostics");
  for (const secret of [P601, "loop_author", "Material loop", WS]) expect(text).not.toContain(secret);
});
