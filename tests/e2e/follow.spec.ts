// 端到端测试：跟随浏览时直接显示正在看的人的全部信息。
// 不访问真实 x.com。
// 界面标记：详情 [data-xpie-user-detail]；名单 [data-xpie-user-list]；“全部用户”按钮 [data-xpie-control="users_all"]（只在窄布局跟随时出现）；
//   名单上方正在看的人的卡片 [data-xpie-viewing] [data-xpie-user]，点它回到跟随。manager.html 中还没有 users_all 时跳过。
// 边栏在测试中是一个普通标签页；假的 X 页面换页用 history.pushState。

import { test, expect } from "@playwright/test";
import type { BrowserContext, Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchWithExtension, routeX } from "../helpers/playwright_extension.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const READY = readFileSync(join(ROOT, "static", "manager.html"), "utf8").includes('data-xpie-control="users_all"');
/** 边栏在后台标签页中，定时器较慢。 */
test.setTimeout(60_000);
const HTML = readFileSync(join(ROOT, "static", "manager.html"), "utf8");
/** “互动过的”排在前面。 */
const INTERACTED_FIRST = HTML.indexOf('data-xpie-control="users_interacted"') < HTML.indexOf('data-xpie-control="users_noted"');
const NARROW = { width: 420, height: 800 };
const WIDE = { width: 1200, height: 800 };
const WS = "ws_follow";
const ANN = { id: "2000000000000000011", handle: "ann_test", name: "Ann" };
const BOB = { id: "2000000000000000022", handle: "bob_test", name: "Bob" };
const NOTED = { id: "2000000000000000033", handle: "cat_test", name: "Cat" };

const user = (u: typeof ANN) => JSON.stringify({ data: { user: { result: { __typename: "User", rest_id: u.id, core: { screen_name: u.handle, name: u.name }, legacy: {} } } } });
const X_PAGE = `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body><script>
  window.go = (path) => history.pushState({}, "", path);
  window.read = (n) => fetch("/i/api/graphql/usr00" + n + "/UserByScreenName?variables=%7B%7D").then((r) => r.text());
</script></body></html>`;

let context: BrowserContext;
let extensionId: string;
let manager: Page;
let x: Page;

const control = (name: string) => manager.locator(`[data-xpie-control="${name}"]`);
const detail = () => manager.locator("[data-xpie-user-detail]");
const list = () => manager.locator("[data-xpie-user-list]");
const listed = (u: typeof ANN) => list().locator(`[data-xpie-user="${u.id}"]`);
const note = () => control("user_note_input");
const go = (path: string) => x.evaluate((p) => (globalThis as any).go(p), path);
const read = (n: number) => x.evaluate((i) => (globalThis as any).read(i), n);
const shows = (u: typeof ANN) => expect(control("open_profile")).toHaveAttribute("href", `https://x.com/${u.handle}`);

/** 工作空间中的用户档案；没有时为 null。 */
const contact = (u: typeof ANN): Promise<any> =>
  manager.evaluate(async ([ws, name]) => {
    try {
      const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(ws!)).getDirectoryHandle("contacts");
      return JSON.parse(await (await (await dir.getFileHandle(name!)).getFile()).text());
    } catch {
      return null;
    }
  }, [WS, `${u.id}.json`]);
/** 绕过扩展直接写档案，等于用户用别的软件改了文件。 */
const writeContact = (u: typeof ANN, text: string) =>
  manager.evaluate(async ([ws, name, value]) => {
    const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle(ws!, { create: true })).getDirectoryHandle("contacts", { create: true });
    const out = await (await dir.getFileHandle(name!, { create: true })).createWritable();
    await out.write(value!);
    await out.close();
  }, [WS, `${u.id}.json`, JSON.stringify({ rest_id: u.id, handle: u.handle, name: u.name, tags: [], note: text, created_at: "2026-12-01T00:00:00.000Z", updated_at: "2026-12-01T00:00:00.000Z" }, null, 2) + "\n"]);

test.beforeEach(async () => {
  test.fixme(!READY, "待实现");
  ({ context, extensionId } = await launchWithExtension());
  const json = (body: string) => ({ contentType: "application/json", body });
  await routeX(context, {
    "/home": { contentType: "text/html; charset=utf-8", body: X_PAGE },
    "/i/api/graphql/usr001/UserByScreenName": json(user(ANN)),
    "/i/api/graphql/usr002/UserByScreenName": json(user(BOB)),
  });
  manager = await context.newPage();
  await manager.setViewportSize(NARROW);
  await manager.addInitScript((name) => {
    (globalThis as any).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle(name, { create: true });
  }, WS);
  await manager.goto(`chrome-extension://${extensionId}/manager.html`);
  await control("choose_folder").click();
  await control("start").click();
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await writeContact(NOTED, "以前写过的备注");
  await manager.reload();
  x = await context.newPage();
  await x.goto("https://x.com/home");
  await manager.locator('[data-page="users"]').click();
  // NOTED 只有备注、没有互动；默认显示哪个名单见最后一条测试。
  await control("users_noted").click();
  await expect(listed(NOTED)).toBeVisible();
});

test.afterEach(async () => {
  await context?.close();
});

test("打开主页或帖子就直接显示他的全部信息；没有互动过的人写明“没有互动记录”；回到首页显示名单", async () => {
  await go(`/${ANN.handle}`);
  // 还没有读到他：不能写备注，也不能说没有互动记录。
  await expect(manager.locator('[data-xpie-view="users"]')).toContainText("正在读取");
  await expect(note()).toBeHidden();
  await expect(manager.locator('[data-xpie-view="users"]')).not.toContainText("没有互动记录");
  await read(1);
  await shows(ANN);
  await expect(detail()).toBeVisible();
  await expect(detail()).toContainText("没有互动记录");
  await expect(detail()).toContainText("没有存过他的帖子");
  await expect(note()).toHaveValue("");
  await expect(list()).toBeHidden();
  await expect(control("users_search")).toBeVisible();

  await read(2);
  await go(`/${BOB.handle}/status/1000000000000000777`);
  await shows(BOB);

  await go("/home");
  await expect(detail()).toBeHidden();
  await expect(listed(NOTED)).toBeVisible();
});

test("备注写到一半换人：先存到原来的人名下，再显示新的人；换回来还在", async () => {
  await read(1);
  await read(2);
  await go(`/${ANN.handle}`);
  await shows(ANN);
  await note().pressSequentially("写到一半");
  await go(`/${BOB.handle}`);
  await shows(BOB);
  await expect(note()).toHaveValue("");
  expect((await contact(ANN)).note).toBe("写到一半");
  expect(await contact(BOB)).toBeNull();
  await go(`/${ANN.handle}/status/1000000000000000777`);
  await shows(ANN);
  await expect(note()).toHaveValue("写到一半");
});

test("没有保存成功时留在原处，输入还在；处理完之后跟上正在看的人", async () => {
  await read(1);
  await read(2);
  await go(`/${ANN.handle}`);
  await shows(ANN);
  await writeContact(ANN, "别的软件写的");
  await note().fill("边栏里写的");
  await go(`/${BOB.handle}`);
  await expect(detail()).toContainText("没有保存");
  await shows(ANN);
  await expect(note()).toHaveValue("边栏里写的");
  expect((await contact(ANN)).note).toBe("别的软件写的");
  expect(await contact(BOB)).toBeNull();
  await detail().getByRole("button", { name: "载入文件里的内容" }).click();
  await shows(BOB);
});

test("搜索与“全部用户”显示名单；从名单点开的人不被换掉，返回后继续跟随", async () => {
  await read(1);
  await read(2);
  await go(`/${ANN.handle}`);
  await shows(ANN);
  await control("users_search").fill("以前写过");
  await expect(listed(NOTED)).toBeVisible();
  await expect(detail()).toBeHidden();
  await control("users_search").fill("");
  await shows(ANN);

  await control("users_all").click();
  await expect(listed(NOTED)).toBeVisible();
  await expect(detail()).toBeHidden();
  await manager.locator(`[data-xpie-viewing] [data-xpie-user="${ANN.id}"]`).click();
  await shows(ANN);

  await control("users_all").click();
  await listed(NOTED).click();
  await shows(NOTED);
  // X 上没有换人：返回到点开他之前的名单。
  await control("user_back").click();
  await expect(listed(NOTED)).toBeVisible();
  await expect(detail()).toBeHidden();
  // X 上换了人：现在的不动，返回后直接跟上。
  await listed(NOTED).click();
  await shows(NOTED);
  await go(`/${BOB.handle}`);
  await manager.waitForTimeout(500);
  await shows(NOTED);
  await control("user_back").click();
  await shows(BOB);
});

test("宽布局：左边一直是名单，右边跟随；在素材页时不切换页签", async () => {
  await manager.setViewportSize(WIDE);
  await read(1);
  await read(2);
  await go(`/${ANN.handle}`);
  await shows(ANN);
  await expect(listed(NOTED)).toBeVisible();
  await expect(control("users_all")).toBeHidden();
  await listed(NOTED).click();
  await go(`/${BOB.handle}`);
  await manager.waitForTimeout(500);
  await shows(NOTED);
  await control("user_back").click();
  await shows(BOB);

  await manager.locator('[data-page="main"]').click();
  await go(`/${ANN.handle}`);
  await manager.waitForTimeout(500);
  await expect(manager.locator('[data-xpie-view="main"]')).toBeVisible();
  await manager.locator('[data-page="users"]').click();
  await shows(ANN);
});

test("名单：“互动过的”在前，打开边栏时默认显示它；“有备注的”在后", async () => {
  test.fixme(!INTERACTED_FIRST, "待实现");
  await manager.reload();
  await manager.locator('[data-page="users"]').click();
  await expect(control("users_interacted")).toHaveAttribute("aria-pressed", "true");
  await expect(control("users_noted")).toHaveAttribute("aria-pressed", "false");
  const [first, second] = [await control("users_interacted").boundingBox(), await control("users_noted").boundingBox()];
  expect(first!.x).toBeLessThan(second!.x);
  await expect(listed(NOTED)).toBeHidden();
  await control("users_noted").click();
  await expect(listed(NOTED)).toBeVisible();
});
