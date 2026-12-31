// 端到端测试：用户页。不访问真实 x.com。
// 假的 X 页面：左侧导航有“个人资料”链接；换页用 history.pushState（与 X 相同）；点赞、回复用 X 的请求地址，响应由测试回放。
// 边栏在测试中是一个普通标签页：把 X 页面切到前面，它就是活动标签页。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const fixture = (path: string): string => readFileSync(join(import.meta.dirname, "..", "fixtures", "x", path), "utf8");
const TIMELINE = fixture("HomeTimeline/20261220_constructed_material_loop.json");
const LIKED = fixture("FavoriteTweet/20261219_success.json");
const P601 = "1000000000000000601";
const P602 = "1000000000000000602";
/** 时间线中两条帖子的作者。 */
const AUTHOR = "loop_author";
const OTHER = { id: "2000000000000000077", handle: "other_person", name: "Other Person" };
const ME = "me_account";
const WS = "ws_users";

const replyBody = JSON.stringify({
  data: { create_tweet: { tweet_results: { result: {
    rest_id: "1000000000000000699",
    legacy: { id_str: "1000000000000000699", created_at: "Tue Dec 22 08:00:00 +0000 2026", full_text: `@${AUTHOR} 我的回复`, display_text_range: [AUTHOR.length + 2, AUTHOR.length + 6], in_reply_to_status_id_str: P602, in_reply_to_screen_name: AUTHOR },
  } } } },
});
const BOOKMARKED = '{"data":{"tweet_bookmark_put":"Done"}}';
const UNBOOKMARKED = '{"data":{"tweet_bookmark_delete":"Done"}}';
const userBody = JSON.stringify({ data: { user: { result: { __typename: "User", rest_id: OTHER.id, core: { screen_name: OTHER.handle, name: OTHER.name }, legacy: {} } } } });

const article = (id: string): string => `<article data-testid="tweet" id="a${id.slice(-3)}">
  <div data-testid="User-Name"><a href="/${AUTHOR}/status/${id}"><time datetime="2026-12-20T08:00:00.000Z">Dec 20</time></a></div>
  <div data-testid="tweetText">post ${id.slice(-3)}</div>
  <div role="group"><button data-testid="reply">r</button></div>
</article>`;
const HOME = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>fake x.com</title></head><body>
<a data-testid="AppTabBar_Profile_Link" href="/${ME}">Profile</a>${article(P601)}${article(P602)}
<script>
  const post = (operation, variables) => fetch("/i/api/graphql/usr001/" + operation, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ variables, queryId: "usr001" }) }).then((r) => r.text());
  window.like = (id) => post("FavoriteTweet", { tweet_id: id });
  window.bookmark = (id) => post("CreateBookmark", { tweet_id: id });
  window.unbookmark = (id) => post("DeleteBookmark", { tweet_id: id });
  window.reply = (id) => post("CreateTweet", { tweet_text: "x", reply: { in_reply_to_tweet_id: id } });
  window.go = (path) => history.pushState({}, "", path);
  window.readUser = () => fetch("/i/api/graphql/usr001/UserByScreenName?variables=%7B%7D").then((r) => r.text());
  fetch("/i/api/graphql/usr001/HomeTimeline?variables=%7B%7D").then((r) => r.text());
</script></body></html>`;

let context: BrowserContext;
let extensionId: string;

test.beforeEach(async () => {
  ({ context, extensionId } = await launchWithExtension());
  const json = (body: string) => ({ contentType: "application/json", body });
  await routeX(context, {
    "/home": { contentType: "text/html; charset=utf-8", body: HOME },
    "/i/api/graphql/usr001/HomeTimeline": json(TIMELINE),
    "/i/api/graphql/usr001/UserByScreenName": json(userBody),
    "/i/api/graphql/usr001/FavoriteTweet": json(LIKED),
    "/i/api/graphql/usr001/CreateBookmark": json(BOOKMARKED),
    "/i/api/graphql/usr001/DeleteBookmark": json(UNBOOKMARKED),
    "/i/api/graphql/usr001/CreateTweet": json(replyBody),
  });
});
test.afterEach(async () => {
  await context?.close();
});

const control = (page: Page, name: string) => page.locator(`[data-xpie-control="${name}"]`);
const viewing = (page: Page) => page.locator("[data-xpie-viewing]");
const detail = (page: Page) => page.locator("[data-xpie-user-detail]");
const listed = (page: Page) => page.locator("[data-xpie-user-list] [data-xpie-user]");
const records = (page: Page) => detail(page).locator("[data-xpie-interaction]");
const usersTab = (page: Page) => page.locator('[data-page="users"]');

async function openManager(): Promise<Page> {
  const page = await context.newPage();
  await page.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await page.goto(`chrome-extension://${extensionId}/manager.html`);
  return page;
}
async function firstManager(): Promise<Page> {
  const page = await openManager();
  await control(page, "choose_folder").click();
  await control(page, "start").click();
  await expect(page.locator('[data-xpie-view="main"]')).toBeVisible();
  return page;
}
/** 打开假的 X 首页，等时间线中的帖子进了帖子缓存（“存素材”可用）。 */
async function openX(): Promise<Page> {
  const x = await context.newPage();
  const timeline = x.waitForResponse((r) => r.url().includes("HomeTimeline"));
  await x.goto("https://x.com/home");
  await timeline;
  await expect(x.locator('#a601 [data-xpie-action="save"]')).toBeVisible();
  return x;
}
async function go(x: Page, path: string): Promise<void> {
  await x.evaluate((p) => (globalThis as any).go(p), path);
}
/** 工作空间中 dir 目录下的全部文件：文件名 → 内容。 */
async function filesIn(page: Page, dir: string): Promise<Record<string, string>> {
  return page.evaluate(async ([ws, name]) => {
    const out: Record<string, string> = {};
    try {
      const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ws!);
      for await (const [key, handle] of (await root.getDirectoryHandle(name!)) as any) if (handle.kind === "file") out[key] = await (await handle.getFile()).text();
    } catch {
      // 目录还没有。
    }
    return out;
  }, [WS, dir]);
}
async function interactions(page: Page): Promise<Array<Record<string, unknown>>> {
  return Object.values(await filesIn(page, "interactions")).flatMap((text) => text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line)));
}

test("打开主页 → 边栏显示这个人 → 加标签与备注 → 刷新边栏后还在", async () => {
  const manager = await firstManager();
  const x = await openX();
  await usersTab(manager).click();
  await expect(viewing(manager)).toBeHidden();

  // X 先换网址，过一会儿才读到资料。
  await go(x, `/${OTHER.handle}`);
  await expect(viewing(manager)).toContainText(`@${OTHER.handle}`);
  await expect(viewing(manager)).toContainText("正在读取");
  await x.evaluate(() => (globalThis as any).readUser());
  await expect(viewing(manager)).toContainText(OTHER.name);

  await viewing(manager).locator("[data-xpie-user]").click();
  await control(manager, "user_tag_input").fill("同行");
  await control(manager, "user_tag_input").press("Enter");
  await control(manager, "user_note_input").fill("<i>会上认识的</i>");
  await control(manager, "user_note_input").blur();
  await expect.poll(async () => JSON.parse((await filesIn(manager, "contacts"))[`${OTHER.id}.json`] || "{}")).toMatchObject({
    rest_id: OTHER.id, handle: OTHER.handle, name: OTHER.name, tags: ["同行"], note: "<i>会上认识的</i>",
  });

  await manager.reload();
  await usersTab(manager).click();
  await control(manager, "users_noted").click();
  await expect(listed(manager)).toHaveCount(1);
  await expect(listed(manager)).toContainText("<i>会上认识的</i>");
  await control(manager, "users_search").fill("没有这个人");
  await expect(listed(manager)).toHaveCount(0);
  await control(manager, "users_search").fill("同行");
  await listed(manager).click();
  await expect(control(manager, "user_note_input")).toHaveValue("<i>会上认识的</i>");
  await expect(detail(manager)).toContainText("同行");
  await expect(control(manager, "open_profile")).toHaveAttribute("href", `https://x.com/${OTHER.handle}`);
  // 离开主页：卡片不再显示，详情不变。
  await go(x, "/home");
  await expect(viewing(manager)).toBeHidden();
  await expect(detail(manager)).toBeVisible();
});

test("点赞、回复之后用户详情中有记录；关闭开关后不再增加；素材的作者与存过的帖子互相打开", async () => {
  const manager = await firstManager();
  const x = await openX();
  await x.locator('#a601 [data-xpie-action="save"]').click();
  await expect(manager.locator(`#mat-list [data-xpie-material="${P601}"]`)).toBeVisible();
  await x.evaluate((id) => (globalThis as any).like(id), P601);
  await x.evaluate((id) => (globalThis as any).reply(id), P602);

  await usersTab(manager).click();
  await control(manager, "users_interacted").click();
  await expect(listed(manager)).toHaveCount(1);
  await listed(manager).click();
  await expect(records(manager)).toHaveCount(2);
  await expect(detail(manager).locator('[data-xpie-interaction="reply"]')).toContainText("我的回复");
  await expect(detail(manager).locator('[data-xpie-interaction="reply"]')).not.toContainText(`@${AUTHOR} 我的回复`);
  await expect(detail(manager).locator('[data-xpie-interaction="like"] a')).toHaveAttribute("href", `https://x.com/i/status/${P601}`);
  const saved = await interactions(manager);
  expect(saved.map((r) => [r.type, r.handle, r.my_handle, r.text]).sort()).toEqual([["like", AUTHOR, ME, null], ["reply", AUTHOR, ME, "我的回复"]]);
  expect(saved.every((r) => typeof r.post_excerpt === "string" && typeof r.user_id === "string")).toBe(true);

  // 存过的他的帖子 → 素材详情 → 作者 → 用户详情。
  await detail(manager).locator(`[data-xpie-material="${P601}"]`).click();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await control(manager, "view_author").click();
  await expect(manager.locator('[data-xpie-view="users"]')).toBeVisible();
  await expect(records(manager)).toHaveCount(2);

  await control(manager, "open_settings").click();
  await manager.locator('[data-xpie-setting="record_interactions"]').uncheck();
  await expect.poll(async () => manager.evaluate(async (ws) => {
    const root = await (await navigator.storage.getDirectory()).getDirectoryHandle(ws);
    return JSON.parse((await (await (await root.getFileHandle("workspace.json")).getFile()).text()) || "{}").settings?.record_interactions;
  }, WS)).toBe(false);
  await control(manager, "back").click();
  await x.evaluate((id) => (globalThis as any).like(id), P602);
  // 用随后的一次收藏确认前面的消息都处理完了。
  await x.locator('#a602 [data-xpie-action="save"]').click();
  await expect(detail(manager).locator("[data-xpie-material]")).toHaveCount(2);
  expect(await interactions(manager)).toHaveLength(2);
  await expect(records(manager)).toHaveCount(2);
});

test("加书签后用户详情中出现“加书签”，取消后消失；只加过书签的人也在“互动过的”中；素材没有增加", async () => {
  const manager = await firstManager();
  const x = await openX();
  await usersTab(manager).click();
  await x.evaluate((id) => (globalThis as any).bookmark(id), P601);
  await expect(listed(manager)).toHaveCount(1);
  await listed(manager).click();
  await expect(records(manager)).toHaveCount(1);
  await expect(detail(manager).locator('[data-xpie-interaction="bookmark"]')).toContainText("加书签");

  await x.evaluate((id) => (globalThis as any).unbookmark(id), P601);
  await expect(records(manager)).toHaveCount(0);
  await expect(detail(manager)).toContainText("没有互动记录");
  await expect(listed(manager)).toHaveCount(0);
  // 文件里两条都在；没有存素材。
  expect((await interactions(manager)).map((r) => [r.type, r.post_id, r.handle, r.my_handle, r.text, r.created_post_id])).toEqual([
    ["bookmark", P601, AUTHOR, ME, null, null],
    ["unbookmark", P601, AUTHOR, ME, null, null],
  ]);
  await expect(manager.locator("#count-main")).toHaveText("0");
  await expect(x.locator('#a601 [data-xpie-action="save"]')).toHaveText("存素材");
});

test("边栏关着时互动：打开后落盘，只有一份；收藏不受影响", async () => {
  const first = await firstManager();
  await first.close();
  const x = await openX();
  await x.evaluate((id) => (globalThis as any).like(id), P601);
  await x.locator('#a601 [data-xpie-action="save"]').click();
  await x.evaluate((id) => (globalThis as any).reply(id), P602);
  // 同一条回复报两次（X 重发请求）：只有一份。
  await x.evaluate((id) => (globalThis as any).reply(id), P602);

  const manager = await openManager();
  await expect.poll(async () => (await interactions(manager)).length).toBe(2);
  await expect(manager.locator(`#mat-list [data-xpie-material="${P601}"]`)).toBeVisible();
  await expect.poll(() => manager.evaluate(() => (globalThis as any).xpieTest.queueLength())).toBe(0);
  await manager.reload();
  await expect(manager.locator(`#mat-list [data-xpie-material="${P601}"]`)).toBeVisible();
  await usersTab(manager).click();
  await control(manager, "users_interacted").click();
  await listed(manager).click();
  await expect(records(manager)).toHaveCount(2);
  expect(await interactions(manager)).toHaveLength(2);
});

test("正在编辑备注时换到别人的主页：先存到原来的人名下再换人；用户自己点开的人不换；不切换页签", async () => {
  const manager = await firstManager();
  const x = await openX();
  await usersTab(manager).click();
  await go(x, `/${AUTHOR}/with_replies`);
  await expect(control(manager, "open_profile")).toHaveAttribute("href", `https://x.com/${AUTHOR}`);
  await expect(control(manager, "user_back")).toBeHidden();
  const author = (await viewing(manager).locator("[data-xpie-user]").getAttribute("data-xpie-user"))!;
  await control(manager, "user_note_input").pressSequentially("写到一半");

  await go(x, `/${OTHER.handle}`);
  await x.evaluate(() => (globalThis as any).readUser());
  await expect(control(manager, "open_profile")).toHaveAttribute("href", `https://x.com/${OTHER.handle}`);
  await expect(control(manager, "user_note_input")).toHaveValue("");
  const files = await filesIn(manager, "contacts");
  expect(Object.keys(files)).toEqual([`${author}.json`]);
  expect(JSON.parse(files[`${author}.json`]!).note).toBe("写到一半");

  // 从名单点开的人：X 上换人时，详情与输入都不动，只更新卡片。
  await control(manager, "users_noted").click();
  await listed(manager).click();
  await expect(control(manager, "user_back")).toBeVisible();
  await control(manager, "user_note_input").fill("接着写");
  await go(x, "/home");
  await expect(viewing(manager)).toBeHidden();
  await go(x, `/${OTHER.handle}/status/1000000000000000777`);
  await expect(viewing(manager)).toContainText(OTHER.name);
  await expect(control(manager, "open_profile")).toHaveAttribute("href", `https://x.com/${AUTHOR}`);
  await expect(control(manager, "user_note_input")).toHaveValue("接着写");

  // 在素材页时，跟随浏览不切换页签。
  await manager.locator('[data-page="main"]').click();
  await go(x, `/${AUTHOR}`);
  await expect(viewing(manager)).toContainText(`@${AUTHOR}`);
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await expect(manager.locator('[data-xpie-view="users"]')).toBeHidden();
});

test("窄布局：用键盘从名单点开再返回，焦点回到原处；跟随时搜索框与“全部用户”可用，不抢焦点", async () => {
  const manager = await firstManager();
  await manager.setViewportSize({ width: 420, height: 800 });
  const x = await openX();
  await x.evaluate(() => (globalThis as any).readUser());
  await usersTab(manager).click();
  await go(x, `/${AUTHOR}`);
  await control(manager, "user_note_input").fill("备注");
  await control(manager, "users_all").click();
  await expect(control(manager, "users_all")).toBeHidden();
  await expect(control(manager, "users_search")).toBeFocused();
  await control(manager, "users_noted").click();
  await listed(manager).focus();
  await manager.keyboard.press("Enter");
  await expect(control(manager, "user_back")).toBeVisible();
  await manager.keyboard.press("Escape");
  await expect(listed(manager)).toBeFocused();

  // 搜索框里正在输入时换人：文字与焦点都不动，仍是名单；清空后是现在的人。
  await control(manager, "users_search").fill("备注");
  await go(x, `/${OTHER.handle}`);
  await expect(viewing(manager)).toContainText(OTHER.name);
  await expect(listed(manager)).toBeVisible();
  await expect(control(manager, "users_search")).toBeFocused();
  await control(manager, "users_search").fill("");
  await expect(control(manager, "open_profile")).toHaveAttribute("href", `https://x.com/${OTHER.handle}`);
  await expect(control(manager, "users_search")).toBeFocused();
  // 详情在搜索框下面，不盖住它。
  const search = (await control(manager, "users_search").boundingBox())!;
  const shown = (await detail(manager).boundingBox())!;
  expect(shown.y).toBeGreaterThanOrEqual(search.y + search.height);
});

test("打开单条帖子时显示作者：从主页点进他的帖子卡片不变，点进别人的回复换人，返回首页后消失", async () => {
  const manager = await firstManager();
  const x = await openX();
  await x.evaluate(() => (globalThis as any).readUser());
  await usersTab(manager).click();
  await go(x, `/${AUTHOR}`);
  const card = viewing(manager).locator("[data-xpie-user]");
  await expect(card).toContainText(`@${AUTHOR}`);
  const author = await card.getAttribute("data-xpie-user");

  // 从这里起记下卡片每次变化后的样子；同一个人时节点也不应换掉。
  await manager.evaluate(() => {
    const box = document.querySelector<HTMLElement>("[data-xpie-viewing]")!;
    const seen: string[] = ((globalThis as any).seen = []);
    new MutationObserver(() => seen.push(box.hidden ? "hidden" : (box.querySelector<HTMLElement>("[data-xpie-user]")?.dataset.xpieUser ?? "waiting"))).observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
  });
  await go(x, `/${AUTHOR}/status/${P601}`);
  await go(x, `/${AUTHOR}/status/${P601}/photo/1`);
  // 等边栏处理完网址变化，再看有没有动过。
  await manager.waitForTimeout(500);
  expect(await manager.evaluate(() => (globalThis as any).seen)).toEqual([]);
  await expect(card).toHaveAttribute("data-xpie-user", author!);

  await go(x, `/${OTHER.handle}/status/1000000000000000777`);
  await expect(card).toHaveAttribute("data-xpie-user", OTHER.id);
  await go(x, "/home");
  await expect(viewing(manager)).toBeHidden();
  const seen: string[] = await manager.evaluate(() => (globalThis as any).seen);
  expect([...new Set(seen)]).toEqual([OTHER.id, "hidden"]);
});
