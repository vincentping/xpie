// 帖子缓存：以帖子 ID 为键；作者名称取自同一响应的用户；上限 5000，按最近看到的时间淘汰最旧的。
// 内容脚本内存中的最近帖子：上限 2000，供“下载”按钮。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_POST_CACHE, addClickedTranslation, addToPostCache, memoryPostCache, toMaterialPost, type PostCacheEntry } from "./post_cache.ts";
import { createRecentPosts } from "./recent_posts.ts";
import type { XArticle } from "../x/article.ts";
import type { XPost, XUser } from "../x/timeline.ts";

const post = (id: string, patch: Partial<XPost> = {}): XPost => ({
  id,
  author_id: "100",
  author_handle: "author",
  text: `text ${id}`,
  lang: "en",
  created_at: "2026-12-18T15:30:00.000Z",
  conversation_id: id,
  in_reply_to_post_id: null,
  in_reply_to_user_id: null,
  quoted_post_id: null,
  retweeted_post_id: null,
  media: [],
  translation: null,
  article: null,
    links: [],
  ...patch,
});
const USER: XUser = { rest_id: "100", handle: "author", name: "Author Name", followers_count: null, following_count: null };

test("缓存中的形状：作者名称取自同一响应的用户；语言、媒体保留", () => {
  const media = [{ type: "photo" as const, url: "https://pbs.twimg.com/media/a.jpg", variants: [] }];
  const p = toMaterialPost(post("1", { media }), new Map([["100", USER]]));
  assert.deepEqual(p.author, { rest_id: "100", handle: "author", name: "Author Name" });
  assert.equal(p.lang, "en");
  assert.deepEqual(p.media, media);
  assert.equal(toMaterialPost(post("1"), new Map()).author.name, null);
});

test("再次看到同一帖子：更新 seen_at；这次没有作者资料时保留已有的名称", async () => {
  const store = memoryPostCache();
  await addToPostCache(store, [post("1")], [USER], 1000);
  await addToPostCache(store, [post("1", { text: "edited" })], [], 2000);
  const entry = await store.get("1");
  assert.equal(entry?.seen_at, 2000);
  assert.equal(entry?.post.text, "edited");
  assert.equal(entry?.post.author.name, "Author Name");
});

test("译文：只有原文语言变了也算没变；旧版本写的条目没有译文字段，按没有处理", async () => {
  const store = memoryPostCache();
  const T = { text: "译文", target: "zh-Hans" as const, source_lang: "en" };
  await addToPostCache(store, [post("1", { translation: T })], [], 1000);
  await addToPostCache(store, [post("1", { translation: { ...T, source_lang: "und" } })], [], 2000);
  assert.deepEqual((await store.get("1"))?.translation, { ...T, translated_at: "1970-01-01T00:00:01.000Z" });

  const { translation: _none, ...old } = (await store.get("1"))!;
  for (const [seen, expected] of [[null, null], [T, { ...T, translated_at: "1970-01-01T00:00:03.000Z" }]] as const) {
    await store.putMany([old as PostCacheEntry]);
    await addToPostCache(store, [post("1", { translation: seen })], [], 3000);
    assert.deepEqual((await store.get("1"))?.translation, expected);
  }
});

test("超过上限按最近看到的时间淘汰最旧的", async () => {
  const store = memoryPostCache();
  await addToPostCache(store, [post("1"), post("2")], [], 1, 3);
  await addToPostCache(store, [post("3")], [], 2, 3);
  await addToPostCache(store, [post("1")], [], 3, 3); // 1 又被看到
  await addToPostCache(store, [post("4")], [], 4, 3);
  assert.deepEqual([...store.map.keys()].sort(), ["1", "3", "4"]);
  assert.equal(MAX_POST_CACHE, 5000);
});

test("清空后取不到（之后收藏会提示刷新）", async () => {
  const store = memoryPostCache();
  await addToPostCache(store, [post("1")], [], 1);
  await store.clear();
  assert.equal(await store.get("1"), undefined);
});

test("内容脚本的最近帖子：是否带媒体、引用的帖子；上限淘汰最旧的", () => {
  const recent = createRecentPosts(2);
  recent.add([post("1", { quoted_post_id: "9" }), post("2", { media: [{ type: "video", url: "https://pbs.twimg.com/v.jpg", variants: [] }] })]);
  assert.deepEqual(recent.get("1"), { has_media: false, quoted_post_id: "9", conversation_id: "1", article: null });
  assert.equal(recent.get("2")?.quoted_post_id, null);
  assert.equal(recent.get("2")?.has_media, true);
  recent.add([post("1")]); // 1 变成最新
  recent.add([post("3")]);
  assert.equal(recent.get("2"), undefined);
  assert.ok(recent.get("1") !== undefined && recent.get("3") !== undefined);
});

test("点击得到的译文：旧版本写的条目没有译文字段也能补上，seen_at 不变；过长的语言代码记为 und", async () => {
  const store = memoryPostCache();
  await addToPostCache(store, [post("1", { lang: "en" + "-abcdefgh".repeat(4) })], [], 1000);
  const { translation: _none, ...old } = (await store.get("1"))!;
  await store.putMany([old as PostCacheEntry]);
  await addClickedTranslation(store, { post_id: "1", text: "译文", target: "zh-Hans" }, 2000);
  const entry = await store.get("1");
  assert.deepEqual(entry?.translation, { text: "译文", target: "zh-Hans", source_lang: "und", translated_at: "1970-01-01T00:00:02.000Z" });
  assert.equal(entry?.seen_at, 1000);
});

test("最近帖子中的长文：帖子 ID 与长文 ID 都能查到；看过全文后再见到摘要，仍知道嵌入了哪些帖子", () => {
  const recent = createRecentPosts();
  const summary: XArticle = { id: "900", title: "t", preview: "", media: [], blocks: null };
  const full: XArticle = { ...summary, blocks: [{ type: "post", post_id: "7" }, { type: "post", post_id: "5" }] };
  recent.add([post("5", { article: summary }), post("6")]);
  assert.deepEqual(recent.articlePost("900"), { post_id: "5", embedded: null });
  assert.equal(recent.articleText("5"), "summary");
  recent.add([post("5", { article: full })]);
  recent.add([post("5", { article: summary })]);
  for (const id of ["5", "900"]) assert.deepEqual(recent.articlePost(id), { post_id: "5", embedded: new Set(["7"]) }, "不含它自己");
  for (const id of ["6", "901"]) assert.equal(recent.articlePost(id), null);
  assert.equal(recent.articleText("5"), "full", "再见到摘要也不变回去");
  for (const id of ["6", "404"]) assert.equal(recent.articleText(id), null);
});
