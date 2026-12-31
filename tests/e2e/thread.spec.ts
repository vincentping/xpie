// 端到端测试：帖子详情页的“存整串”、没有加载完时的提示与补全、边栏阅读。
// 不访问真实 x.com，请求由 routeX 回放。测试入口见 material_loop.spec.ts 开头。
// 整串按钮：[data-xpie-action="save_thread"]；边栏详情中第一条之后的每一条：[data-xpie-thread-post="<帖子 ID>"]。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";
import { HEAD, detailResponse, moreResponse, postId, range, rawPost, threadModule } from "../helpers/thread_samples.ts";

const READY = existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "store", "thread_cache.ts"));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const article = (id: string) => `<article data-testid="tweet" id="p${id}"><a href="/writer/status/${id}"><time datetime="2026-12-30T08:00:00.000Z">Dec 30</time></a><div data-testid="tweetText">post</div><div role="group"><button data-testid="reply">r</button><button data-testid="like">l</button></div></article>`;
const page = (operation: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><main>${[1, 2, 3].map((n) => article(postId(n))).join("")}<button id="more">显示回复</button></main>
<script>
const get = (name) => fetch("/i/api/graphql/thr001/" + name + "?variables=%7B%7D").then((r) => r.text());
get("${operation}");
document.getElementById("more").addEventListener("click", () => fetch("/i/api/graphql/thr002/TweetDetail?variables=%7B%7D").then((r) => r.text()));
</script></body></html>`;

const one = rawPost(1, { photos: ["a"] });
const second = rawPost(2, { text: "@reader 第 2 条正文 <b>不是标签</b>", photos: ["b"], legacy: { display_text_range: [8, 30] } });
const FIRST = detailResponse(one, threadModule([second, ...range(3, 5)], true));
const REST = moreResponse(postId(2), range(6, 7));

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  test.fixme(!READY, "待实现");
  ({ context, extensionId } = await launchWithExtension());
  const html = (body: string) => ({ contentType: "text/html; charset=utf-8", body });
  const json = (body: string) => ({ contentType: "application/json", body });
  const image = { contentType: "image/png", body: PNG };
  await routeX(
    context,
    {
      "/home": html(page("HomeTimeline")),
      [`/writer/status/${HEAD}`]: html(page("TweetDetail")),
      "/i/api/graphql/thr001/HomeTimeline": json(detailResponse(one, second)),
      "/i/api/graphql/thr001/TweetDetail": json(FIRST),
      "/i/api/graphql/thr002/TweetDetail": json(REST),
    },
    { "pbs.twimg.com/media/a.png": image, "pbs.twimg.com/media/b.png": image },
  );
});

test.afterEach(async () => {
  await context?.close();
});

async function openManager(workspace: string): Promise<Page> {
  const manager = await context.newPage();
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await expect.poll(() => manager.evaluate(() => typeof (globalThis as any).xpieTest)).toBe("object");
  await manager.evaluate((name) => (globalThis as any).xpieTest.useOpfsWorkspace(name), workspace);
  return manager;
}
async function openX(path: string): Promise<Page> {
  const x = await context.newPage();
  await x.goto(`https://x.com${path}`);
  return x;
}
const readMeta = async (manager: Page): Promise<any> =>
  JSON.parse(((await manager.evaluate((p) => (globalThis as any).xpieTest.readFile(p), `materials/x/${HEAD}/meta.json`).catch(() => null)) as string | null) || "null");
const head = (x: Page) => x.locator(`#p${HEAD}`);
const whole = (x: Page) => x.locator('[data-xpie-action="save_thread"]');

test("详情页第一条旁边有“存整串”；没加载完时存一部分并说明，点“显示回复”后补全", async () => {
  const manager = await openManager("ws_thread");
  const x = await openX(`/writer/status/${HEAD}`);
  await expect(whole(x)).toHaveCount(1); // 其他各条旁边没有
  await expect(head(x).locator('[data-xpie-action="save_thread"]')).toHaveText("存整串");
  await expect(head(x)).toContainText("显示回复");
  await whole(x).click();
  await expect.poll(async () => (await readMeta(manager))?.thread?.posts.length ?? 0).toBe(4);
  await expect(head(x)).toContainText("已存 5 条，可能不完整");
  await expect(whole(x)).toHaveText("补全整串");
  await expect(head(x).locator('[data-xpie-action="save"]')).toHaveText("已存部分");
  await expect(head(x).locator('[data-xpie-action="save"]')).not.toHaveClass(/saved/);

  await x.locator("#more").click();
  await whole(x).click();
  await expect.poll(async () => (await readMeta(manager)).thread.complete, { timeout: 15_000 }).toBe(true);
  expect((await readMeta(manager)).thread.posts.map((p: any) => p.post_id)).toEqual(range(2, 7, postId));
  await expect(head(x).locator('[data-xpie-action="save"]')).toHaveText("已存整串");
  await expect(whole(x)).toHaveCount(0);
  await expect(head(x)).toContainText("已存 7 条");
  await expect(head(x)).not.toContainText("可能不完整");
});

test("列表中没有“存整串”；整串没存齐时提示打开这条帖子", async () => {
  const manager = await openManager("ws_thread_list");
  const home = await openX("/home");
  await expect(head(home).locator('[data-xpie-action="save"]')).toHaveText("存素材");
  await expect(whole(home)).toHaveCount(0);
  const x = await openX(`/writer/status/${HEAD}`);
  await whole(x).click();
  await expect.poll(async () => (await readMeta(manager))?.media.filter((m: any) => m.status === "downloaded").length ?? 0, { timeout: 15_000 }).toBe(2);
  await home.reload();
  await expect(head(home).locator('[data-xpie-action="save"]')).toHaveText("已存部分");
  await expect(head(home)).toContainText("打开这条帖子，可以补全整串");
  await expect(whole(home)).toHaveCount(0);
});

test("边栏：整串是一条，按顺序连着读；开头自动带上的“@某人”不显示；断网可看", async () => {
  const manager = await openManager("ws_thread_reader");
  const x = await openX(`/writer/status/${HEAD}`);
  await expect(whole(x)).toHaveCount(1);
  await x.locator("#more").click();
  await expect(head(x)).not.toContainText("显示回复");
  await whole(x).click();
  await expect.poll(async () => (await readMeta(manager))?.media.filter((m: any) => m.status === "downloaded").length ?? 0, { timeout: 15_000 }).toBe(2);
  await context.setOffline(true);
  await manager.reload();
  const cards = manager.locator("[data-xpie-material]:visible");
  await expect(cards).toHaveCount(1);
  await expect(cards).toContainText("7 条");
  await manager.locator('[data-xpie-control="search"]').fill("第 6 条正文");
  await expect(cards).toHaveCount(1);
  await cards.click();
  const posts = manager.locator("[data-xpie-thread-post]");
  await expect(posts).toHaveCount(6);
  expect(await posts.evaluateAll((all) => all.map((e) => e.getAttribute("data-xpie-thread-post")))).toEqual(range(2, 7, postId));
  await expect(posts.first()).toContainText("第 2 条正文 <b>不是标签</b>"); // 按文字显示
  await expect(posts.first()).not.toContainText("@reader");
  await expect(posts.first().locator("b", { hasText: "不是标签" })).toHaveCount(0);
  await expect.poll(() => posts.first().locator("img").evaluateAll((all) => all.length === 1 && (all[0] as HTMLImageElement).naturalWidth === 1)).toBe(true);
});
