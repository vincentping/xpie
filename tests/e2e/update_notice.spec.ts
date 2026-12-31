// 端到端测试：换上新版本后的提醒，与“关于”中的地址。不访问真实网站。
// 把测试构建复制一份，改掉版本号再重新加载：与压缩包用户覆盖文件后点刷新按钮是同一条路径。

import { test, expect, chromium } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
test.skip(!existsSync(join(ROOT, "src", "lib", "messaging", "update_notice.ts")), "待实现 src/lib/messaging/update_notice.ts");

const NEXT = "99.0.1";
const GITHUB = "https://github.com/vincentping/xpie";
const PROJECT = "https://vincentping.com/projects/xpie";

let context: BrowserContext;
let extensionId: string;
let dist: string;
const control = (page: Page, name: string) => page.locator(`[data-xpie-control="${name}"]`);
const notice = (page: Page) => page.locator("[data-xpie-updated]");

test.beforeEach(async () => {
  dist = mkdtempSync(join(tmpdir(), "xpie_update_"));
  cpSync(join(ROOT, "dist_test"), dist, { recursive: true });
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    locale: "en-US",
    env: { ...process.env, LANGUAGE: "en_US" } as Record<string, string>,
    args: ["--lang=en-US", `--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  await context.route((url) => url.protocol === "http:" || url.protocol === "https:", (route) => route.abort("blockedbyclient"));
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
  extensionId = new URL(worker.url()).host;
  // 开发者模式关着时，重新加载后浏览器会停用未打包的扩展。
  const page = await context.newPage();
  await page.goto("chrome://extensions");
  await page.evaluate(() => new Promise<void>((resolve) => (globalThis as any).chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }, () => resolve())));
  await page.close();
});
test.afterEach(async () => {
  await context?.close();
  rmSync(dist, { recursive: true, force: true });
});

async function openManager(): Promise<Page> {
  const manager = await context.newPage();
  await manager.addInitScript(() => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle("ws_update", { create: true });
  });
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  return manager;
}
async function setUp(): Promise<Page> {
  const manager = await openManager();
  await control(manager, "choose_folder").click();
  await control(manager, "start").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  return manager;
}

/** 换成 version 并重新加载扩展；返回读图标标记与提示的函数，不打开管理页。 */
async function reloadAs(manager: Page, version: string): Promise<() => Promise<[string, string]>> {
  const path = join(dist, "manifest.json");
  writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), version }));
  const closed = manager.waitForEvent("close");
  const started = context.waitForEvent("serviceworker");
  await manager.evaluate(() => void setTimeout(() => chrome.runtime.reload(), 0));
  await closed;
  const worker = await started;
  return () => worker.evaluate(async () => [await (globalThis as any).chrome.action.getBadgeText({}), await (globalThis as any).chrome.action.getTitle({})] as [string, string]);
}

test("换上新版本：图标有圆点，不打开标签页；打开边栏圆点消失、显示提示；点“Got it”后不再出现", async () => {
  const icon = await reloadAs(await setUp(), NEXT);
  await expect.poll(icon).toEqual(["•", `XPie: updated to ${NEXT}`]);
  expect(context.pages().filter((page) => /^(https?|chrome-extension):/.test(page.url()))).toEqual([]);

  const manager = await openManager();
  await expect(notice(manager)).toContainText(`Updated to ${NEXT}`);
  await expect(notice(manager).locator("a")).toHaveAttribute("href", `${GITHUB}/blob/main/CHANGELOG.md`);
  await expect.poll(icon).toEqual(["", "Open XPie"]);
  // 没有点掉之前，关掉再打开还在：第一次打开时可能没注意到。
  await manager.reload();
  await expect(notice(manager)).toBeVisible();
  await control(manager, "dismiss_updated").click();
  await expect(notice(manager)).toBeHidden();
  await manager.reload();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await expect(notice(manager)).toBeHidden();
});

test("同一个版本重新加载：没有圆点，没有提示", async () => {
  const before = await setUp();
  const { version } = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8")) as { version: string };
  const icon = await reloadAs(before, version);
  const manager = await openManager();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await expect(notice(manager)).toBeHidden();
  expect(await icon()).toEqual(["", "Open XPie"]);
});

test("“关于”：版本号；项目主页与 GitHub 写出完整地址；@totoismi 是链接；都在新标签页打开，换语言后仍在", async () => {
  const manager = await setUp();
  await control(manager, "open_settings").click();
  const { version } = JSON.parse(readFileSync(join(dist, "manifest.json"), "utf8")) as { version: string };
  await expect(manager.locator("#about-version")).toHaveText(version);

  const check = async (project: string, github: string, feedback: string): Promise<void> => {
    for (const [name, href, text, line] of [
      ["about_project", PROJECT, PROJECT, project],
      ["about_github", GITHUB, GITHUB, github],
      ["about_feedback", "https://x.com/totoismi", "@totoismi", feedback],
    ] as const) {
      const link = manager.locator(`a[data-xpie-link="${name}"]`);
      await expect(link).toHaveCount(1);
      await expect(link).toBeVisible();
      await expect(link).toHaveText(text);
      await expect(link).toHaveAttribute("href", href);
      await expect(link).toHaveAttribute("target", "_blank");
      await expect(link).toHaveAttribute("rel", /noopener/);
      // 整行的文字：标签、冒号与链接。
      await expect(link.locator("xpath=..")).toHaveText(line);
    }
  };
  await check(`Project page: ${PROJECT}`, `GitHub: ${GITHUB}`, "For problems or suggestions, send a direct message to @totoismi on X.");
  await manager.locator('[data-xpie-setting="language"]').selectOption("zh_CN");
  await check(`项目主页：${PROJECT}`, `GitHub：${GITHUB}`, "遇到问题或有建议，请在 X 上私信 @totoismi。");
});
