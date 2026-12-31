// save_post 只接受 x.com 标签页的内容脚本；字段不合规时拒绝；缓存中没有时拒绝并提示；
// 不接受任意路径、下载地址或译文（帖子内容、媒体地址与译文只取自扩展自己的缓存）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { t } from "../i18n/index.ts";
import { acceptSavePost, buildSavePost, mediaStatusText, parseMaterialProgress, parseSavePost, savedStatusText } from "./save_requests.ts";
import { memoryPostCache, type PostCacheEntry } from "../store/post_cache.ts";
import { memoryQueueStore } from "../workspace/write_queue.ts";
import type { MaterialPostInput } from "../workspace/material_format.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const X_TAB = { id: EXT, tab: { id: 7 }, url: "https://x.com/home" };
const NOW = new Date("2026-12-20T08:00:00.000Z");
const POST_ID = "1870000000000000001";
const TRANSLATION = { text: "译文", target: "zh-Hans" as const, source_lang: "en", translated_at: "2026-12-20T07:59:00.000Z" };

const parse = (message: unknown, sender: object = X_TAB) => parseSavePost(message, sender, EXT);

test("合规的 save_post：按字段生成新对象", () => {
  for (const download of [false, true]) assert.deepEqual(parse(buildSavePost(POST_ID, download)), { ok: true, request: { type: "save_post", post_id: POST_ID, download } });
});

test("不是 save_post 时交给其他处理（null）", () => {
  assert.equal(parse({ type: "report_capture" }), null);
  assert.equal(parse(null), null);
  assert.equal(parse("save_post"), null);
});

test("来源不是 x.com 标签页中的本扩展：拒绝", () => {
  const message = buildSavePost(POST_ID, false);
  for (const sender of [
    { ...X_TAB, id: "other" },
    { id: EXT, url: "https://x.com/home" }, // 不在标签页中
    { ...X_TAB, url: "https://evil.example/x.com" },
    { ...X_TAB, url: "http://x.com/home" },
    { id: EXT, url: `chrome-extension://${EXT}/manager.html` },
  ]) {
    const result = parse(message, sender);
    assert.equal(result?.ok, false, JSON.stringify(sender));
  }
});

test("帖子 ID、download 不合规：拒绝并说明原因", () => {
  const base = { type: "save_post", post_id: POST_ID, download: false };
  const cases: Array<[string, Record<string, unknown>]> = [
    ["ID 含路径", { ...base, post_id: "../1" }],
    ["ID 不是字符串", { ...base, post_id: 1870000000000000001 }],
    ["ID 过长", { ...base, post_id: "1".repeat(21) }],
    ["download 不是布尔值", { ...base, download: "true" }],
    ["缺 download", { type: "save_post", post_id: POST_ID }],
  ];
  for (const [name, message] of cases) {
    const result = parse(message);
    assert.equal(result?.ok, false, name);
    assert.ok(result !== null && !result.ok && result.reason.length > 0, name);
  }
});

test("多余字段（路径、下载地址、帖子内容、译文）不保留", () => {
  const result = parse({
    type: "save_post",
    post_id: POST_ID,
    translation: { ...TRANSLATION, engine: "evil" },
    download: true,
    path: "../../Windows",
    url: "https://evil.example/a.mp4",
    post: { text: "伪造的正文" },
  });
  assert.ok(result?.ok);
  assert.deepEqual(Object.keys(result.request).sort(), ["download", "post_id", "type"]);
});

const CACHED: MaterialPostInput = {
  id: POST_ID,
  text: "cached text",
  lang: "en",
  created_at: "2026-12-18T15:30:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
  conversation_id: POST_ID,
  in_reply_to_post_id: null,
  quoted_post_id: null,
  media: [{ type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [] }],
};

test("缓存中没有这条帖子：拒绝，提示刷新，不入队", async () => {
  const queue = memoryQueueStore();
  const request = buildSavePost(POST_ID, false);
  const reply = await acceptSavePost(request, { cache: memoryPostCache(), queue, workspaceId: "ws", tabId: 7, uuid: () => "11111111-1111-4111-8111-111111111111", now: NOW });
  assert.deepEqual(reply, { status: "rejected", reason: t("rejectNotRead") });
  assert.equal(queue.map.size, 0);
});

test("缓存中有：任务带帖子数据副本、译文（engine 固定）、download，绑定工作空间与标签页", async () => {
  const cache = memoryPostCache();
  await cache.putMany([{ id: POST_ID, post: CACHED, translation: { ...TRANSLATION, target: "zh-Hant" }, seen_at: 1 }]);
  const queue = memoryQueueStore();
  const request = buildSavePost(POST_ID, true);
  const reply = await acceptSavePost(request, { cache, queue, workspaceId: "ws-1", tabId: 7, uuid: () => "11111111-1111-4111-8111-111111111111", now: NOW });
  assert.equal(reply.status, "queued");
  const [task] = await queue.list();
  assert.equal(task.workspace_id, "ws-1");
  assert.equal(task.tab_id, 7);
  assert.equal(task.request.type, "save_material");
  if (task.request.type !== "save_material") return;
  assert.deepEqual(task.request.post, CACHED);
  assert.equal(task.request.created_at, NOW.toISOString());
  assert.equal(task.request.download, true);
  assert.deepEqual(task.request.translation, { ...TRANSLATION, target: "zh-Hant", engine: "x_grok" });
  // 缓存之后被淘汰，任务中的副本不受影响。
  await cache.clear();
  assert.deepEqual((await queue.list())[0].request, task.request);
});

test("旧版本写的缓存条目没有译文字段：照常收藏，没有译文", async () => {
  const cache = memoryPostCache();
  await cache.putMany([{ id: POST_ID, post: CACHED, seen_at: 1 } as PostCacheEntry]);
  const queue = memoryQueueStore();
  await acceptSavePost(buildSavePost(POST_ID, false), { cache, queue, workspaceId: "ws", tabId: 7, uuid: () => crypto.randomUUID(), now: NOW });
  const [task] = await queue.list();
  assert.ok(task?.request.type === "save_material" && task.request.translation === null);
});

test("没有选择工作空间：拒绝", async () => {
  const cache = memoryPostCache();
  await cache.putMany([{ id: POST_ID, post: CACHED, translation: null, seen_at: 1 }]);
  const reply = await acceptSavePost(buildSavePost(POST_ID, false), { cache, queue: memoryQueueStore(), workspaceId: null, tabId: 7, uuid: () => crypto.randomUUID(), now: NOW });
  assert.equal(reply.status, "rejected");
});

test("长帖（25000 字符）加长译文的任务放得下", async () => {
  const cache = memoryPostCache();
  await cache.putMany([{ id: POST_ID, post: { ...CACHED, text: "长".repeat(25000) }, translation: { ...TRANSLATION, text: "译".repeat(50000) }, seen_at: 1 }]);
  const request = buildSavePost(POST_ID, false);
  const reply = await acceptSavePost(request, { cache, queue: memoryQueueStore(), workspaceId: "ws", tabId: 7, uuid: () => crypto.randomUUID(), now: NOW });
  assert.equal(reply.status, "queued");
});

test("material_progress 只接受来自管理页的消息", () => {
  const manager = { id: EXT, url: `chrome-extension://${EXT}/manager.html` };
  const saved = { type: "material_progress", post_id: POST_ID, state: "saved", translated: false, unchanged: false, article_partial: false };
  assert.deepEqual(parseMaterialProgress(saved, manager, EXT), saved);
  assert.equal(parseMaterialProgress(saved, X_TAB, EXT), null);
  assert.equal(parseMaterialProgress(saved, { id: "other", url: `chrome-extension://other/manager.html` }, EXT), null);
  assert.equal(parseMaterialProgress({ ...saved, post_id: "../1" }, manager, EXT), null);
  const media = { type: "material_progress", post_id: POST_ID, state: "media", done: 1, total: 3, too_large: 1, failed: 0, percent: 50, note: null, videos: 1, unchanged: false, video_missing: true, gif_missing: false, article_partial: false };
  assert.deepEqual(parseMaterialProgress(media, manager, EXT), media);
  assert.deepEqual(parseMaterialProgress({ ...media, video_missing: "yes", gif_missing: undefined, file: "media/x.mp4" }, manager, EXT), { ...media, video_missing: false }, "只认布尔值");
  assert.equal(parseMaterialProgress({ ...media, done: -1 }, manager, EXT), null);
  assert.equal(parseMaterialProgress({ ...media, failed: 2 }, manager, EXT), null, "个数之和不能超过总数");
  // 没有写入、已放弃：原因与路径不发给网页，带了也不保留。
  for (const state of ["held", "discarded"] as const) {
    const plain = { type: "material_progress", post_id: POST_ID, state };
    assert.deepEqual(parseMaterialProgress({ ...plain, reason: "x", path: "materials/x/1/meta.json" }, manager, EXT), plain);
  }
});

test("媒体状态的文字：没有下载的不算完成，说明原因与个数", () => {
  const text = (done: number, total: number, too_large = 0, failed = 0, percent: number | null = null, note: string | null = null, videos = 0, unchanged = false): string =>
    mediaStatusText({ type: "material_progress", post_id: POST_ID, state: "media", done, total, too_large, failed, percent, note, videos, unchanged, video_missing: false, gif_missing: false, article_partial: false });
  assert.equal(text(0, 0), "已保存");
  // 没有自动下载的视频要写明；还在下载别的媒体时先不说。
  const video = "视频没有下载";
  assert.equal(text(1, 1, 0, 0, null, null, 1), `已保存 · 媒体 1/1 完成 · ${video}`);
  assert.equal(text(0, 0, 0, 0, null, null, 1), `已保存 · ${video}`);
  assert.equal(text(0, 0, 0, 0, null, null, 2), `已保存 · 2 个${video}`);
  assert.equal(text(0, 1, 0, 0, 40, null, 1), "已保存 · 媒体 0/1 · 当前 40%");
  assert.equal(text(0, 1, 0, 1, null, "图片下载失败：HTTP 404", 1), `已保存 · 图片下载失败：HTTP 404 · ${video}`);
  // 再次收藏、没有写入任何内容；有媒体要补时照常显示进度。
  assert.equal(savedStatusText(true), "已经存过，没有新内容");
  assert.equal(text(0, 0, 0, 0, null, null, 0, true), "已经存过，没有新内容");
  assert.equal(text(0, 2, 0, 0, 10, null, 0, true), "已保存 · 媒体 0/2 · 当前 10%");
  assert.equal(text(1, 2, 0, 0, 40), "已保存 · 媒体 1/2 · 当前 40%");
  assert.equal(text(2, 2), "已保存 · 媒体 2/2 完成");
  assert.equal(text(2, 3, 1), "已保存 · 媒体 2/3 · 1 个超过上限，没有下载");
  assert.equal(text(1, 3, 1, 0, 40), "已保存 · 媒体 1/3 · 当前 40% · 1 个超过上限，没有下载");
  assert.equal(text(1, 3, 1, 1), "已保存 · 媒体 1/3 · 1 个超过上限，没有下载 · 1 个下载失败");
  assert.equal(text(0, 1, 1, 0, null, "GIF 超过 1 MB，没有自动下载"), "已保存 · GIF 超过 1 MB，没有自动下载");
});
