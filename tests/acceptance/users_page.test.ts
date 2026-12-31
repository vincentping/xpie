// 验收测试：用户页。未实现时显示为 TODO。
//
// 接口：src/lib/x/profile_url.ts
//   handleFromProfileUrl(url: string | undefined): string | null   // 某人主页及其子页的 handle；其他页面为 null

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "..", "..");
const PATH = join(ROOT, "src", "lib", "x", "profile_url.ts");
const ready = existsSync(PATH);
const { handleFromProfileUrl } = (ready ? await import(pathToFileURL(PATH).href) : {}) as { handleFromProfileUrl(url: string | undefined): string | null };
const options = ready ? {} : { todo: "待实现" };
const dist = (name: string) => readFileSync(join(ROOT, "dist", name), "utf8");

test("从网址认出某人的主页与子页", options, () => {
  for (const path of ["example", "example/", "example?lang=zh", "example#x", "example/with_replies", "example/media", "example/articles", "example/highlights"]) assert.equal(handleFromProfileUrl(`https://x.com/${path}`), "example", path);
  assert.equal(handleFromProfileUrl("https://x.com/Exa_mple1"), "Exa_mple1", "保留大小写");
});

test("其他页面不是主页", options, () => {
  const paths = ["", "home", "explore", "notifications", "messages", "search?q=a", "settings/account", "compose/post", "bookmarks", "jobs", "login", "tos", "privacy", "hashtag/a", "i/lists/1", "example/status/1", "example/status/1/photo/1", "example/lists", "too_long_handle_name", "a-b", "%E4%B8%AD"];
  for (const path of paths) assert.equal(handleFromProfileUrl(`https://x.com/${path}`), null, path);
  for (const url of [undefined, "", "about:blank", "http://x.com/example", "https://x.com.example.com/example", "https://help.x.com/example"]) assert.equal(handleFromProfileUrl(url), null, String(url));
});

test("产品构建读取用户自己的五种写操作，不读 Cookie；首次设置写明会记录、可以关闭", options, () => {
  const bridge = dist("page_bridge.js");
  for (const name of ["FavoriteTweet", "UnfavoriteTweet", "CreateTweet", "CreateRetweet", "DeleteRetweet"]) assert.ok(bridge.includes(name), name);
  for (const file of ["page_bridge.js", "content.js", "background.js", "manager.js"]) assert.doesNotMatch(dist(file), /document\.cookie|\btwid\b/, file);
  const messages = JSON.parse(dist("_locales/zh_CN/messages.json")) as Record<string, { message: string }>;
  assert.match(messages.setupPrivacy!.message, /点赞、回复、转发(和引用|、引用和书签)/);
  assert.match(messages.setupPrivacy!.message, /设置中关闭/);
});

// 跟随浏览用 handleFromPageUrl(url: string | undefined): string | null
//   主页同 handleFromProfileUrl；一条帖子、长文及其子页为网址中的作者；其他页面为 null。
const { handleFromPageUrl } = (ready ? await import(pathToFileURL(PATH).href) : {}) as { handleFromPageUrl?(url: string | undefined): string | null };
test("从网址认出正在看谁：主页，以及一条帖子或长文的作者", handleFromPageUrl === undefined ? { todo: "待实现" } : {}, () => {
  const at = (path: string) => handleFromPageUrl!(`https://x.com/${path}`);
  for (const path of ["Exa_mple1", "Exa_mple1/with_replies", "Exa_mple1/status/123", "Exa_mple1/status/123/", "Exa_mple1/status/123?s=20", "Exa_mple1/status/123/photo/1", "Exa_mple1/status/123/video/1", "Exa_mple1/status/123/quotes", "Exa_mple1/article/123", "Exa_mple1/article/123/media/456"]) assert.equal(at(path), "Exa_mple1", path);
  // 网址里没有作者，或不是一条帖子。
  for (const path of ["", "home", "search?q=a", "notifications", "i/bookmarks", "i/status/123", "i/web/status/123", "i/article/123", "home/status/123", "example/status", "example/status/abc", "example/status/123456789012345678901", "example/lists", "example/following", "too_long_handle_name/status/1", "a-b/status/1"]) assert.equal(at(path), null, path);
  for (const url of [undefined, "", "http://x.com/example/status/1", "https://x.com.example.com/example/status/1"]) assert.equal(handleFromPageUrl!(url), null, String(url));
  // 取登录账号仍只认主页。
  assert.equal(handleFromProfileUrl("https://x.com/example/status/123"), null);
});

// 长文帖子的正文只是一个 t.co 链接，原帖开头取标题（契约 §6）。改好之前显示为 TODO。
const requests = join(ROOT, "src", "lib", "messaging", "interaction_requests.ts");
const titled = ready && /article/.test(readFileSync(requests, "utf8"));
test("与长文互动：原帖开头是标题，不是链接；其他帖子仍是正文", titled ? {} : { todo: "待修正" }, async () => {
  const load = (path: string) => import(pathToFileURL(join(ROOT, path)).href);
  const { acceptInteraction } = await load("src/lib/messaging/interaction_requests.ts");
  const { memoryPostCache } = await load("src/lib/store/post_cache.ts");
  const { memoryQueueStore } = await load("src/lib/workspace/write_queue.ts");
  const { SUMMARY } = await load("tests/helpers/article_samples.ts");
  const excerpt = async (article: object | null, text: string): Promise<string | null> => {
    const cache = memoryPostCache();
    cache.map.set("77", { id: "77", post: { id: "77", text, author: { rest_id: "1", handle: "example", name: "Example" }, article }, translation: null, seen_at: 1 });
    const queue = memoryQueueStore();
    const record = { record_id: "like_77_1", type: "like", post_id: "77", created_post_id: null, at: "2026-12-23T09:00:00.000Z" };
    await acceptInteraction({ type: "report_interaction", record, my_handle: null, text: null, user_id: null, handle: null }, { cache, queue, workspaceId: "11111111-1111-4111-8111-111111111111", settings: undefined, now: new Date("2026-12-23T09:00:00.000Z") });
    return [...queue.map.values()][0].request.record.post_excerpt;
  };
  assert.equal(await excerpt(SUMMARY, "https://t.co/abc"), SUMMARY.title);
  assert.equal(await excerpt({ ...SUMMARY, title: "" }, "https://t.co/abc"), "https://t.co/abc", "没有标题时用正文");
  assert.equal(await excerpt(null, "普通帖子"), "普通帖子");
});
