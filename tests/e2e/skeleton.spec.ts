// 端到端测试：page_bridge 观察到 X 网页的 GraphQL 请求，管理页显示 operation。
// 依据：测试策略 §4（page_bridge 与消息）。
// 不访问真实 x.com：所有 x.com 请求由 routeX 回放。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const HOME_TIMELINE_BODY = JSON.stringify({ data: { marker: "s4-home-timeline" } });
const USER_BODY = JSON.stringify({ data: { marker: "s4-user-by-screen-name" } });
const SENTINEL_BODY = JSON.stringify({ data: { marker: "s4-sentinel" } });

// 假 x.com 首页：
// - 页面脚本一执行就用 fetch 发请求，此时 ISOLATED 内容脚本可能尚未就绪；
// - load 之后再用 XHR 发一次，覆盖 XMLHttpRequest 包装；
// - 响应原文写进页面，用于确认 page_bridge 不改变网页拿到的结果。
const HOME_PAGE = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>fake x.com</title></head>
<body>
<pre id="fetch-result"></pre>
<pre id="xhr-result"></pre>
<script>
fetch("/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D")
  .then((r) => r.text())
  .then((t) => { document.getElementById("fetch-result").textContent = t; });
window.addEventListener("load", () => {
  setTimeout(() => {
    const xhr = new XMLHttpRequest();
    xhr.open("GET", "/i/api/graphql/def456/UserByScreenName?variables=%7B%7D");
    xhr.setRequestHeader("content-type", "application/json");
    xhr.onload = () => { document.getElementById("xhr-result").textContent = xhr.responseText; };
    xhr.send();
  }, 300);
});
</script>
</body></html>`;

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  ({ context, extensionId } = await launchWithExtension());
  await routeX(context, {
    "/home": { contentType: "text/html; charset=utf-8", body: HOME_PAGE },
    "/i/api/graphql/abc123/HomeTimeline": { contentType: "application/json", body: HOME_TIMELINE_BODY },
    "/i/api/graphql/def456/UserByScreenName": { contentType: "application/json", body: USER_BODY },
    "/i/api/graphql/ghi789/SentinelOperation": { contentType: "application/json", body: SENTINEL_BODY },
  });
});

test.afterEach(async () => {
  await context?.close();
});

async function openManager(): Promise<Page> {
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manager.html#debug`);
  return manager;
}

test("管理页显示 fetch 与 XHR 请求的 operation，网页拿到的响应不变", async () => {
  const manager = await openManager();
  const x = await context.newPage();
  await x.goto("https://x.com/home");

  await expect(x.locator("#fetch-result")).toHaveText(HOME_TIMELINE_BODY);
  await expect(x.locator("#xhr-result")).toHaveText(USER_BODY);

  await expect(manager.locator("body")).toContainText("HomeTimeline");
  await expect(manager.locator("body")).toContainText("UserByScreenName");
});

test("网页伪造的不合规消息被丢弃", async () => {
  const manager = await openManager();
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  await expect(manager.locator("body")).toContainText("HomeTimeline");

  // 网页脚本可以向内容脚本发任意 postMessage。格式不合规的必须丢弃。
  await x.evaluate(() => {
    const send = (data: unknown) => window.postMessage(data, "*");
    send({ channel: "xpie", type: "seen", operation: "Bad<img src=x>Op" });
    send({ channel: "xpie", type: "seen", operation: "TooLong" + "x".repeat(64) });
    send({ channel: "xpie", type: "seen", operation: "../../EvilPath" });
    send({ channel: "xpie", type: "seen", operation: ["ArrayOp"] });
    send({ channel: "other", type: "seen", operation: "WrongChannelOp" });
    send({ channel: "xpie", type: "unknown_type", operation: "WrongTypeOp" });
  });

  // 伪造消息之后再发一次真实请求；它出现在管理页，说明之前的消息都已处理完。
  await x.evaluate(() => fetch("/i/api/graphql/ghi789/SentinelOperation").then((r) => r.text()));
  await expect(manager.locator("body")).toContainText("SentinelOperation");

  const text = await manager.locator("body").innerText();
  for (const forged of ["Bad<img", "TooLong", "EvilPath", "ArrayOp", "WrongChannelOp", "WrongTypeOp"]) {
    expect(text, `管理页不应显示伪造的 operation：${forged}`).not.toContain(forged);
  }
  // 不合规的内容也不能变成元素（按文本渲染）。
  await expect(manager.locator('img[src="x"]')).toHaveCount(0);
});
