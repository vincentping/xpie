// 同一 save_material 重放不重复、不覆盖；meta.json 已存在时只补译文；只有 note.json 时补完；
// media_status 重放结果不变；首次保存先 note.json、最后 meta.json；数据不全时一个文件都不写。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { checkMaterial } from "../../../tests/contract/material_validator.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { formatMaterialJson, type MaterialPostInput, type Translation } from "./material_format.ts";
import { applyMediaStatus, executeSaveMaterial, markForDownload, mediaFileExists, readMeta } from "./material_writer.ts";
import { drainQueue, enqueueTask, memoryQueueStore } from "./write_queue.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";

const POST_ID = "1870000000000000001";
const DIR = `materials/x/${POST_ID}`;
const POST: MaterialPostInput = {
  id: POST_ID,
  text: "Shipping is a feature.",
  lang: "en",
  created_at: "2026-12-18T15:30:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
  conversation_id: POST_ID,
  in_reply_to_post_id: null,
  quoted_post_id: null,
  media: [
    { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [] },
    { type: "video", url: "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/V.jpg", variants: [{ url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/V.mp4", content_type: "video/mp4", bitrate: 2176000 }] },
  ],
};
const TRANSLATION: Translation = { text: "发布本身就是一种功能。", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T07:59:00.000Z" };

function task(patch: Partial<SaveMaterialTask> = {}): SaveMaterialTask {
  return { type: "save_material", task_id: crypto.randomUUID(), created_at: "2026-12-20T08:00:00.000Z", post: POST, translation: null, download: false, ...patch };
}

/** 素材目录经契约校验器检查（媒体文件按工作空间根目录核对）。 */
function check(root: MemoryDir) {
  const files = new Map<string, Uint8Array>();
  for (const name of ["meta.json", "note.json"]) {
    const f = root.file(`${DIR}/${name}`);
    if (f !== undefined) files.set(name, new TextEncoder().encode(f.content));
  }
  return checkMaterial(files, POST_ID, (path) => {
    const f = root.file(path);
    return f !== undefined && (f.bytes?.length ?? f.content.length) > 0;
  });
}

test("首次保存：先 note.json、最后 meta.json；内容合规", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const outcome = await executeSaveMaterial(root, task({ translation: TRANSLATION }), stamps);
  assert.equal(outcome.status, "saved");
  if (outcome.status !== "saved") return;
  assert.equal(outcome.created, true);
  assert.deepEqual(outcome.wrote, [`${DIR}/note.json`, `${DIR}/meta.json`]);
  assert.ok(root.file(`${DIR}/note.json`)!.lastModified < root.file(`${DIR}/meta.json`)!.lastModified, "note.json 先于 meta.json");
  assert.deepEqual(check(root).errors, []);
  assert.deepEqual(root.paths(), [`${DIR}/meta.json`, `${DIR}/note.json`], "素材目录只有两个文件，媒体不在这里");
  assert.ok(stamps.map.has(`${DIR}/meta.json`) && stamps.map.has(`${DIR}/note.json`), "记录修改时间，供外部改动检测");
});

test("没有译文：只写 meta.json", async () => {
  const root = new MemoryDir();
  await executeSaveMaterial(root, task(), memoryStampStore());
  assert.deepEqual(root.paths(), [`${DIR}/meta.json`]);
});

test("重放同一任务：不重复写、不覆盖（meta.json 不变，note.json 不变）", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const t = task({ translation: TRANSLATION });
  await executeSaveMaterial(root, t, stamps);
  const meta = root.file(`${DIR}/meta.json`)!;
  const note = root.file(`${DIR}/note.json`)!;
  const before = [meta.content, meta.lastModified, note.content, note.lastModified];
  const again = await executeSaveMaterial(root, t, stamps);
  assert.equal(again.status, "saved");
  if (again.status === "saved") assert.deepEqual(again.wrote, []);
  assert.deepEqual([meta.content, meta.lastModified, note.content, note.lastModified], before);
});

test("再次收藏：先没有译文、再带译文，note.json 补上译文、meta.json 不变；已有译文不覆盖", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await executeSaveMaterial(root, task(), stamps);
  const meta = root.file(`${DIR}/meta.json`)!;
  const metaBefore = [meta.content, meta.lastModified];
  await executeSaveMaterial(root, task({ translation: TRANSLATION, created_at: "2026-12-21T00:00:00.000Z" }), stamps);
  assert.deepEqual([meta.content, meta.lastModified], metaBefore, "meta.json 不变（saved_at 仍是第一次的）");
  assert.deepEqual(JSON.parse(root.file(`${DIR}/note.json`)!.content).translation, TRANSLATION);
  const other = { ...TRANSLATION, text: "另一个译文", target: "zh-Hant" as const };
  await executeSaveMaterial(root, task({ translation: other }), stamps);
  assert.deepEqual(JSON.parse(root.file(`${DIR}/note.json`)!.content).translation, TRANSLATION, "已有译文不被覆盖");
});

test("只有 note.json（上次中断）：按合并规则补完，写 meta.json；已有的标签、备注不改", async () => {
  const root = new MemoryDir();
  const existing = { translation: null, tags: ["冷门标签"], note: "原帖已删除" };
  await root.externalWrite(`${DIR}/note.json`, formatMaterialJson(existing));
  const outcome = await executeSaveMaterial(root, task({ translation: TRANSLATION }), memoryStampStore());
  assert.equal(outcome.status, "saved");
  assert.deepEqual(JSON.parse(root.file(`${DIR}/note.json`)!.content), { translation: TRANSLATION, tags: ["冷门标签"], note: "原帖已删除" });
  assert.ok(root.file(`${DIR}/meta.json`) !== undefined);
  assert.equal(check(root).state, "complete");
});

test("数据不全（buildMeta 抛出）：以失败结束，一个文件都不写", async () => {
  const root = new MemoryDir();
  const outcome = await executeSaveMaterial(root, task({ post: { ...POST, created_at: null }, translation: TRANSLATION }), memoryStampStore());
  assert.equal(outcome.status, "failed");
  assert.deepEqual(root.paths(), []);
  const bad = await executeSaveMaterial(root, task({ post: { ...POST, media: [{ type: "photo", url: "https://evil.example/a.jpg", variants: [] }] } }), memoryStampStore());
  assert.equal(bad.status, "failed");
  assert.deepEqual(root.paths(), []);
});

test("被外部改动的 meta.json 不覆盖：任务留在队列（conflict）", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await executeSaveMaterial(root, task(), stamps);
  root.file(`${DIR}/meta.json`)!.externalEdit(root.file(`${DIR}/meta.json`)!.content.replace("Shipping", "Edited"));
  const outcome = await executeSaveMaterial(root, task({ download: true }), stamps);
  assert.equal(outcome.status, "conflict");
  assert.match(root.file(`${DIR}/meta.json`)!.content, /Edited/);
});

test("download: true：视频与 GIF 的 on_demand / failed 改为 pending；新保存与已保存都可以", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const first = await executeSaveMaterial(root, task(), stamps);
  assert.ok(first.status === "saved");
  assert.deepEqual(first.meta.media.map((m) => m.status), ["pending", "on_demand"]);
  const second = await executeSaveMaterial(root, task({ download: true }), stamps);
  assert.ok(second.status === "saved");
  assert.deepEqual(second.meta.media.map((m) => m.status), ["pending", "pending"]);
  assert.deepEqual((await readMeta(root, POST_ID))!.media.map((m) => m.status), ["pending", "pending"]);

  const fresh = new MemoryDir();
  const created = await executeSaveMaterial(fresh, task({ download: true }), memoryStampStore());
  assert.ok(created.status === "saved");
  assert.deepEqual(created.meta.media.map((m) => m.status), ["pending", "pending"]);
  assert.deepEqual(markForDownload(created.meta), created.meta, "已是 pending 的不变");
});

test("media_status：更新一个媒体的状态；重放结果不变；素材不在时不创建", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await executeSaveMaterial(root, task(), stamps);
  const first = await applyMediaStatus(root, POST_ID, 0, "downloaded", stamps);
  assert.equal(first.status, "written");
  const meta = root.file(`${DIR}/meta.json`)!;
  const before = [meta.content, meta.lastModified];
  const again = await applyMediaStatus(root, POST_ID, 0, "downloaded", stamps);
  assert.equal(again.status, "unchanged");
  assert.deepEqual([meta.content, meta.lastModified], before);
  assert.deepEqual(JSON.parse(meta.content).media.map((m: { status: string }) => m.status), ["downloaded", "on_demand"]);
  assert.deepEqual(await applyMediaStatus(new MemoryDir(), POST_ID, 0, "downloaded", stamps), { status: "missing" });
});

test("再次收藏时状态与文件不一致：以文件为准更正", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const saved = await executeSaveMaterial(root, task(), stamps);
  assert.ok(saved.status === "saved");
  const photo = saved.meta.media[0].file;
  await root.externalWrite(photo, "jpeg bytes"); // 下载完、状态没更新时中断
  const again = await executeSaveMaterial(root, task(), stamps);
  assert.ok(again.status === "saved");
  assert.equal(again.meta.media[0].status, "downloaded");
  // 文件被删掉：改回待下载。
  const parts = photo.split("/");
  const dir = (await (await (await root.getDirectoryHandle("media")).getDirectoryHandle(parts[1])).getDirectoryHandle(parts[2])) as MemoryDir;
  await dir.removeEntry(parts[3]);
  const third = await executeSaveMaterial(root, task(), stamps);
  assert.ok(third.status === "saved");
  assert.equal(third.meta.media[0].status, "pending");
});

test("大小为 0 的媒体文件（下载中途关闭页面留下的空文件）不算存在", async () => {
  const root = new MemoryDir();
  await root.externalWrite("media/images/2026-12/a_1.jpg", "");
  assert.equal(await mediaFileExists(root, "media/images/2026-12/a_1.jpg"), false);
  await root.externalWrite("media/images/2026-12/a_1.jpg", "x");
  assert.equal(await mediaFileExists(root, "media/images/2026-12/a_1.jpg"), true);
  await assert.rejects(() => mediaFileExists(root, "../workspace.json"));
});

test("workspace_id 不符的 save_material 不落盘，留在队列中", async () => {
  const root = new MemoryDir();
  const store = memoryQueueStore();
  const t = task();
  await enqueueTask(store, t, { workspace_id: "other-workspace", tab_id: 1, now: new Date() });
  const summary = await drainQueue({
    store,
    workspaceId: "current-workspace",
    now: () => new Date(),
    execute: async (queued) => {
      if (queued.request.type !== "save_material") throw new Error("意外的任务");
      await executeSaveMaterial(root, queued.request, memoryStampStore());
      return { ok: true, detail: "" };
    },
  });
  assert.equal(summary.foreign.length, 1);
  assert.deepEqual(root.paths(), []);
  assert.equal(store.map.size, 1);
});

test("以失败结束的任务（drop）出队，之后的任务照常执行", async () => {
  const store = memoryQueueStore();
  const bad = task({ post: { ...POST, created_at: null } });
  const good = task();
  await enqueueTask(store, bad, { workspace_id: "ws", tab_id: 1, now: new Date() });
  await enqueueTask(store, good, { workspace_id: "ws", tab_id: 1, now: new Date() });
  const root = new MemoryDir();
  const failed: string[] = [];
  const summary = await drainQueue({
    store,
    workspaceId: "ws",
    now: () => new Date(),
    execute: async (queued) => {
      if (queued.request.type !== "save_material") throw new Error("意外的任务");
      const outcome = await executeSaveMaterial(root, queued.request, memoryStampStore());
      assert.ok(outcome.status === "saved" || outcome.status === "failed");
      return outcome.status === "saved" ? { ok: true, detail: "" } : { ok: false, action: "drop", reason: outcome.reason };
    },
    onFailed: (queued) => failed.push(queued.task_id),
  });
  assert.deepEqual(failed, [bad.task_id]);
  assert.deepEqual(summary.saved, [good.task_id]);
  assert.equal(summary.paused, null);
  assert.equal(store.map.size, 0);
});

test("补全长文：旧版本存的素材（没有 article）也补；摘要阶段的封面后来换了，两张都留着；下载要求照常", async () => {
  const cover = { type: "photo", url: "https://pbs.twimg.com/media/cover.jpg", variants: [] };
  const article = (url: string, full: boolean) =>
    ({ id: "900", title: "标题", preview: "", media: [{ ...cover, url }], blocks: full ? [{ type: "media", media: 0, caption: "" }] : null }) as unknown as NonNullable<SaveMaterialTask["post"]["article"]>;
  const save = (root: MemoryDir, value: SaveMaterialTask["post"]["article"]) => executeSaveMaterial(root, task({ post: { ...POST, article: value } }), memoryStampStore());

  const old = new MemoryDir();
  await save(old, undefined);
  const before = JSON.parse(old.file(`${DIR}/meta.json`)!.content);
  assert.ok(!("article" in before));
  const partial = await save(old, article(cover.url, false));
  assert.deepEqual(partial.status === "saved" && partial.wrote, [], "只有摘要时不改旧素材");
  const full = await save(old, article(cover.url, true));
  assert.deepEqual(full.status === "saved" && full.wrote, [`${DIR}/article.md`, `${DIR}/meta.json`]);
  const after = JSON.parse(old.file(`${DIR}/meta.json`)!.content);
  assert.deepEqual(after.media.slice(0, before.media.length), before.media);
  assert.equal(after.media.length, before.media.length + 1);

  const changed = new MemoryDir();
  await save(changed, article(cover.url, false));
  const next = "https://pbs.twimg.com/media/new.jpg";
  await save(changed, article(next, true));
  const meta = JSON.parse(changed.file(`${DIR}/meta.json`)!.content);
  assert.deepEqual(meta.media.slice(-2).map((m: { url: string }) => m.url), [cover.url, next]);
  assert.ok(changed.file(`${DIR}/article.md`)!.content.includes(meta.media.at(-1).file));
});

test("补全长文：meta.json 与 article 中不认识的字段保留（契约 §8）", async () => {
  const root = new MemoryDir();
  const article = (full: boolean) => ({ id: "900", title: "标题", preview: "", media: [], blocks: full ? [{ type: "paragraph", spans: [{ text: "正文" }] }] : null }) as unknown as NonNullable<SaveMaterialTask["post"]["article"]>;
  const save = (full: boolean) => executeSaveMaterial(root, task({ post: { ...POST, article: article(full) } }), memoryStampStore());
  assert.equal((await save(false)).status, "saved");
  const file = root.file(`${DIR}/meta.json`)!;
  const before = JSON.parse(file.content);
  before.future = 1;
  before.article.future = { a: 1 };
  file.externalEdit(formatMaterialJson(before));
  assert.equal((await save(true)).status, "saved");
  assert.deepEqual(JSON.parse(root.file(`${DIR}/meta.json`)!.content), { ...before, article: { ...before.article, full_text: true } });
});

test("设置“存素材时自动下载视频”打开时，整串中其余各条的视频也待下载；重放结果相同", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const id = "1870000000000000002";
  const second: MaterialPostInput = { ...POST, id, in_reply_to_post_id: POST_ID, media: [{ ...POST.media[1]!, url: "https://pbs.twimg.com/ext_tw_video_thumb/2/pu/img/W.jpg" }] };
  const request = task({ thread: { posts: [{ post: second, translation: TRANSLATION }], complete: true } });
  const outcome = await executeSaveMaterial(root, request, stamps, { autoVideo: true });
  assert.ok(outcome.status === "saved");
  assert.deepEqual(outcome.meta.media.map((m) => m.status), ["pending", "pending", "pending"]);
  assert.deepEqual(check(root), { errors: [], warnings: [], state: check(root).state });
  const again = await executeSaveMaterial(root, request, stamps, { autoVideo: true });
  assert.ok(again.status === "saved" && again.wrote.length === 0);
});
