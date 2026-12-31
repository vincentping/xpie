// 扩展更新或重新加载后，已打开的 X 页面里还是旧的内容脚本：点按钮要有提示，不能没有反应。
// 不访问真实 x.com。

import { test, expect } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const TIMELINE = readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "HomeTimeline", "20261220_constructed_material_loop.json"), "utf8");
const POST = "1000000000000000601";
const HOME = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>fake x.com</title></head><body><article data-testid="tweet" id="post">
  <div data-testid="User-Name"><a href="/loop_author/status/${POST}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">post</div><div role="group"><button data-testid="reply">r</button></div>
</article><script>fetch("/i/api/graphql/upd001/HomeTimeline?variables=%7B%7D").then((r) => r.text());</script></body></html>`;

let context: BrowserContext;
test.afterEach(async () => {
  await context?.close();
});

test("扩展重新加载后，在没刷新的 X 页面上点“存素材”：提示刷新页面", async () => {
  const launched = await launchWithExtension();
  context = launched.context;
  await routeX(context, {
    "/home": { contentType: "text/html; charset=utf-8", body: HOME },
    "/i/api/graphql/upd001/HomeTimeline": { contentType: "application/json", body: TIMELINE },
  });
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  const save = x.locator('#post [data-xpie-action="save"]');
  await expect(save).toBeVisible();

  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${launched.extensionId}/manager.html`);
  const closed = manager.waitForEvent("close");
  await manager.evaluate(() => setTimeout(() => chrome.runtime.reload(), 0));
  await closed;

  await x.bringToFront();
  await save.click();
  await expect(x.locator("#post")).toContainText("请刷新页面");
});
