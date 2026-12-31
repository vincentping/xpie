// 端到端测试：被动拦截。
// 依据：架构 §5a。
// 数据是构造的 fixtures（文件名带 constructed），只验证链路；字段路径的正确性由解析回归测试用真实响应验证。
// 不访问真实 x.com：所有 x.com 请求由 routeX 回放。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const fixture = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");

const HOME_TIMELINE = fixture("HomeTimeline/20261219_constructed_minimal.json");
const TWEET_DETAIL = fixture("TweetDetail/20261219_constructed_reply.json");
const USER = fixture("UserByScreenName/20261219_constructed_user.json");
const USER_TWEETS = fixture("UserTweets/20261219_constructed_unapproved_media.json");

// 页面加载时立即用 fetch 请求 HomeTimeline；load 之后用 XHR 请求 TweetDetail。
// 响应原文写进页面，用于确认 page_bridge 读取响应体后网页拿到的结果不变。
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
    xhr.open("GET", "/i/api/graphql/def456/TweetDetail?variables=%7B%7D");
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
    "/i/api/graphql/abc123/HomeTimeline": { contentType: "application/json", body: HOME_TIMELINE },
    "/i/api/graphql/def456/TweetDetail": { contentType: "application/json", body: TWEET_DETAIL },
    "/i/api/graphql/ghi789/UserByScreenName": { contentType: "application/json", body: USER },
    "/i/api/graphql/jkl012/UserTweets": { contentType: "application/json", body: USER_TWEETS },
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

test("fetch 与 XHR 的响应都被解析，网页拿到的响应不变", async () => {
  const manager = await openManager();
  const x = await context.newPage();
  await x.goto("https://x.com/home");

  // 网页拿到的响应与原文一致。
  await expect(x.locator("#fetch-result")).toHaveText(HOME_TIMELINE);
  await expect(x.locator("#xhr-result")).toHaveText(TWEET_DETAIL);

  const body = manager.locator("body");
  // HomeTimeline（fetch）的帖子与作者。
  await expect(body).toContainText("1000000000000000001");
  await expect(body).toContainText("fixture_author");
  // 视频的全部码率都被记录。
  await expect(body).toContainText("832000");
  await expect(body).toContainText("2176000");
  // TweetDetail（XHR）的回复帖。
  await expect(body).toContainText("1000000000000000011");

  // 正文中的 HTML 标记按文本显示，不生成元素。
  await expect(body).toContainText("<xpie-probe>");
  await expect(manager.locator("xpie-probe")).toHaveCount(0);
});

test("未批准主机的媒体被剔除，同一响应中的帖子不受影响", async () => {
  // 媒体链接只接受 已批准的主机。一个不合规的媒体只剔除它自己，
  // 不能让同一次上报里的其他帖子一起丢失（否则校验失败会被误当作“没拿到字段”）。
  const manager = await openManager();
  const x = await context.newPage();
  await x.goto("https://x.com/home");

  await x.evaluate(() => fetch("/i/api/graphql/jkl012/UserTweets").then((r) => r.text()));

  const body = manager.locator("body");
  await expect(body).toContainText("1000000000000000003");
  await expect(body).toContainText("1000000000000000004");
  await expect(body).not.toContainText("unapproved-host.example");
});

test("网页伪造的不合规 response 消息被丢弃", async () => {
  const manager = await openManager();
  const x = await context.newPage();
  await x.goto("https://x.com/home");
  await expect(manager.locator("body")).toContainText("1000000000000000001");

  // 网页脚本可以向内容脚本发任意 postMessage。格式不合规的 response 必须丢弃。
  await x.evaluate(() => {
    const post = (id: string): string =>
      JSON.stringify({
        data: {
          home: {
            home_timeline_urt: {
              instructions: [
                {
                  type: "TimelineAddEntries",
                  entries: [
                    {
                      content: {
                        itemContent: {
                          tweet_results: {
                            result: { __typename: "Tweet", rest_id: id, legacy: { full_text: `forged ${id}` } },
                          },
                        },
                      },
                    },
                  ],
                },
              ],
            },
          },
        },
      });
    const send = (data: unknown) => window.postMessage(data, "*");
    const ok = post("1000000000000000091");
    // operation 不在解析清单中。
    send({ channel: "xpie", type: "response", operation: "EvilTimeline", status: 200, size: ok.length, body: ok });
    // size 与 body 长度不符。
    const b2 = post("1000000000000000092");
    send({ channel: "xpie", type: "response", operation: "HomeTimeline", status: 200, size: b2.length + 1, body: b2 });
    // HTTP 状态不合法。
    const b3 = post("1000000000000000093");
    send({ channel: "xpie", type: "response", operation: "HomeTimeline", status: 9999, size: b3.length, body: b3 });
    // body 类型不对。
    send({ channel: "xpie", type: "response", operation: "HomeTimeline", status: 200, size: 2, body: ["1000000000000000094"] });
  });

  // 伪造消息之后再发一次真实请求；它出现在管理页，说明之前的消息都已处理完。
  await x.evaluate(() => fetch("/i/api/graphql/ghi789/UserByScreenName").then((r) => r.text()));
  await expect(manager.locator("body")).toContainText("fixture_sentinel");

  const text = await manager.locator("body").innerText();
  for (const forged of ["1000000000000000091", "1000000000000000092", "1000000000000000093", "1000000000000000094", "EvilTimeline"]) {
    expect(text, `管理页不应出现伪造的数据：${forged}`).not.toContain(forged);
  }
});
