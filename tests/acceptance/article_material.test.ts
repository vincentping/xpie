// 验收测试：存长文——缓存、首次保存、补全、中断、外部改动、删除、索引与搜索、网页提示（契约 §4.2）。
// src/lib/x/article.ts 还不存在时显示为 TODO。
//
// 接口（其余见 parsing/article_20261223.test.ts、contract/article_format.test.ts）：
//   MaterialPostInput.article?: XArticle | null     帖子缓存与 save_material 任务中的长文
//   MaterialEntry.article: { id, title, preview, full_text: boolean, markdown: string | null } | null
//     markdown 是 article.md 的全文；只有摘要、或文件不在时为 null
//   Marks.article_partial: boolean                  已存、是长文、只存了摘要
//   material_progress 的 saved 与 media 两种消息都有 article_partial: boolean
//   按钮与提示的文字见 article_prompts.test.ts

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryDir } from "../helpers/memory_fs.ts";
import { checkMaterial } from "../contract/material_validator.ts";
import { ARTICLE, ARTICLE_ID, POST, SUMMARY } from "../helpers/article_samples.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { executeSaveMaterial } from "../../src/lib/workspace/material_writer.ts";
import { executeDelete } from "../../src/lib/workspace/material_edit.ts";
import { scanMaterial } from "../../src/lib/workspace/material_scan.ts";
import { queryMaterials } from "../../src/lib/ui/material_query.ts";
import { addToPostCache, memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { acceptSavePost, parseMaterialProgress, type SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";
import { computeMarks, parseMarksReply } from "../../src/lib/messaging/mark_requests.ts";
import { memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";

type Obj = Record<string, any>;
const ready = existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "x", "article.ts"));
const options = ready ? {} : { todo: "待实现保存长文" };

const DIR = `materials/x/${POST}`;
const NOW = "2026-12-23T09:00:00.000Z";
const LATER = "2026-12-24T09:00:00.000Z";
const OWN_PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/own.jpg", variants: [] };

function task(article: unknown, more: { at?: string; download?: boolean; media?: unknown[] } = {}): SaveMaterialTask {
  return {
    type: "save_material", task_id: crypto.randomUUID(), created_at: more.at ?? NOW,
    post: {
      id: POST, text: "https://t.co/abc", lang: null, created_at: "2026-12-23T08:00:00.000Z",
      author: { rest_id: "44196397", handle: "example", name: "Example" },
      conversation_id: POST, in_reply_to_post_id: null, quoted_post_id: null, media: more.media ?? [], article: structuredClone(article),
    },
    translation: null, download: more.download ?? false,
  } as unknown as SaveMaterialTask;
}

function setup() {
  const root = new MemoryDir("ws");
  const stamps = memoryStampStore();
  const save = async (...args: Parameters<typeof task>): Promise<Obj> => executeSaveMaterial(root, task(...args), stamps) as Promise<Obj>;
  const read = (name: string): string | null => root.file(`${DIR}/${name}`)?.content ?? null;
  const meta = (): Obj => JSON.parse(read("meta.json")!);
  const check = (): string[] => {
    const files = new Map<string, Uint8Array>();
    for (const name of ["meta.json", "note.json", "article.md"]) if (read(name) !== null) files.set(name, new TextEncoder().encode(read(name)!));
    const { errors, warnings } = checkMaterial(files, POST);
    return [...errors, ...warnings];
  };
  const entry = async (): Promise<Obj> => {
    const found = await scanMaterial(root, POST);
    assert.equal(found.kind, "material");
    return found.kind === "material" ? (found.entry as unknown as Obj) : {};
  };
  return { root, stamps, save, read, meta, check, entry };
}

test("首次保存全文：先写 article.md、最后写 meta.json；封面与插图自动下载，视频按需", options, async () => {
  const ws = setup();
  const done = await ws.save(ARTICLE, { media: [OWN_PHOTO] });
  assert.equal(done.status, "saved");
  assert.deepEqual(done.wrote, [`${DIR}/article.md`, `${DIR}/meta.json`]);
  assert.deepEqual(ws.check(), []);
  const meta = ws.meta();
  assert.deepEqual(meta.article, { id: ARTICLE_ID, title: ARTICLE.title, preview: ARTICLE.preview, full_text: true });
  assert.equal(meta.text, "https://t.co/abc");
  assert.deepEqual(meta.media.map((m: Obj) => [m.url, m.status]), [[OWN_PHOTO.url, "pending"], ...ARTICLE.media.map((m) => [m.url, m.type === "video" ? "on_demand" : "pending"])], "帖子自己的媒体在前，接着是封面与插图");
  assert.ok(ws.read("article.md")!.includes(`![图一的说明](../../../${meta.media[2].file})`), "图片指向 meta.json 中的同一个文件");
});

test("普通帖子：meta.json 没有 article，不写 article.md", options, async () => {
  const ws = setup();
  await ws.save(null);
  assert.ok(!("article" in ws.meta()));
  assert.equal(ws.read("article.md"), null);
  assert.equal((await ws.entry()).article, null);
});

test("从列表保存只有摘要；点开后再存一次补全同一条素材：媒体只往后加，标签、备注与保存时间不变", options, async () => {
  const ws = setup();
  await ws.save(SUMMARY);
  assert.deepEqual(ws.check(), []);
  assert.equal(ws.read("article.md"), null);
  const before = ws.meta();
  assert.equal(before.article.full_text, false);
  assert.equal(before.media.length, 1);
  assert.deepEqual((await ws.entry()).article, { id: ARTICLE_ID, title: ARTICLE.title, preview: ARTICLE.preview, full_text: false, markdown: null });

  const done = await ws.save({ ...ARTICLE, title: "改过的标题" }, { at: LATER });
  assert.equal(done.status, "saved");
  assert.equal(done.created, false);
  assert.deepEqual(ws.check(), []);
  const after = ws.meta();
  assert.equal(after.saved_at, NOW);
  assert.deepEqual(after.media[0], before.media[0]);
  assert.deepEqual(after.media.map((m: Obj) => m.url), ARTICLE.media.map((m) => m.url));
  assert.ok(after.media.every((m: Obj) => m.file.includes("/2026-12/20261223_")), "新加的媒体也用首次保存的日期");
  assert.equal(after.article.full_text, true);
  assert.equal(after.article.title, "改过的标题", "标题、摘要与正文是同一份");
  assert.ok(ws.read("article.md")!.startsWith("# 改过的标题\n"));
});

test("列表里没有封面、点开后才有：封面排在后面，不影响已有媒体的编号", options, async () => {
  const ws = setup();
  await ws.save({ ...SUMMARY, media: [] }, { media: [OWN_PHOTO] });
  await ws.save(ARTICLE, { media: [OWN_PHOTO] });
  assert.deepEqual(ws.meta().media.map((m: Obj) => m.url), [OWN_PHOTO.url, ...ARTICLE.media.map((m) => m.url)]);
  assert.deepEqual(ws.check(), []);
});

test("已有全文：再存一次不改正文（存档）；只看到摘要时也不会变回摘要", options, async () => {
  const ws = setup();
  await ws.save(ARTICLE);
  const [article, meta] = [ws.read("article.md"), ws.read("meta.json")];
  for (const next of [ARTICLE, SUMMARY, null, { ...ARTICLE, title: "新标题", blocks: [{ type: "paragraph", spans: [{ text: "改过的正文" }] }] }]) {
    const done = await ws.save(next, { at: LATER });
    assert.deepEqual(done.wrote, []);
    assert.equal(ws.read("article.md"), article);
    assert.equal(ws.read("meta.json"), meta);
  }
});

test("只有摘要时再存一次、仍只有摘要：没有新内容，不写文件", options, async () => {
  const ws = setup();
  await ws.save(SUMMARY);
  assert.deepEqual((await ws.save(SUMMARY, { at: LATER })).wrote, []);
});

test("中断后重放：写了 article.md、没写 meta.json，再执行一次得到同样的结果", options, async () => {
  for (const first of [null, SUMMARY]) {
    const ws = setup();
    if (first !== null) await ws.save(first);
    const job = task(ARTICLE);
    const dir = await (await (await ws.root.getDirectoryHandle("materials", { create: true })).getDirectoryHandle("x", { create: true })).getDirectoryHandle(POST, { create: true });
    const real = dir.getFileHandle.bind(dir);
    // 第一次：写 meta.json 时失败。
    dir.getFileHandle = async (name: string, o?: { create?: boolean }) => {
      if (name === "meta.json" && o?.create === true) throw new DOMException("模拟磁盘已满", "QuotaExceededError");
      return real(name, o);
    };
    assert.equal((await executeSaveMaterial(ws.root, job, ws.stamps)).status, "error");
    assert.ok(ws.read("article.md") !== null);
    dir.getFileHandle = real;
    assert.equal((await executeSaveMaterial(ws.root, job, ws.stamps)).status, "saved");
    assert.deepEqual(ws.check(), []);
    assert.equal(ws.meta().article.full_text, true);
  }
});

test("外部改动：补全时 meta.json 被改过就不写任何文件；全文的 article.md 被删掉后标出，不自动重建", options, async () => {
  const ws = setup();
  await ws.save(SUMMARY);
  ws.root.file(`${DIR}/meta.json`)!.externalEdit(ws.read("meta.json")!.replace("example", "examplf"));
  assert.equal((await ws.save(ARTICLE)).status, "conflict");
  assert.equal(ws.read("article.md"), null);

  const other = setup();
  await other.save(ARTICLE);
  const dir = await (await (await other.root.getDirectoryHandle("materials")).getDirectoryHandle("x")).getDirectoryHandle(POST);
  await dir.removeEntry("article.md");
  const entry = await other.entry();
  assert.equal(entry.article.markdown, null);
  assert.equal(entry.article.full_text, true);
  assert.match(entry.problem, /article\.md/);
  assert.equal((await other.save(ARTICLE)).status, "saved");
  assert.equal(other.read("article.md"), null);
});

test("删除：article.md 与媒体一起删除；普通素材目录里别人放的 article.md 不删", options, async () => {
  const ws = setup();
  await ws.save(ARTICLE);
  assert.equal((await executeDelete(ws.root, POST, ws.stamps)).status, "done");
  assert.deepEqual(ws.root.paths().filter((p) => p.includes(POST)), []);
  assert.deepEqual([...ws.stamps.map.keys()].filter((p) => p.includes(POST)), []);

  const plain = setup();
  await plain.save(null);
  const dir = await (await (await plain.root.getDirectoryHandle("materials")).getDirectoryHandle("x")).getDirectoryHandle(POST);
  const stream = await (await dir.getFileHandle("article.md", { create: true })).createWritable();
  await stream.write("用户自己的文件");
  await stream.close();
  await executeDelete(plain.root, POST, plain.stamps);
  assert.equal(plain.read("article.md"), "用户自己的文件");
});

test("搜索：标题、摘要、正文、图片说明都能找到；标记与开头部分不参与", options, async () => {
  const ws = setup();
  await ws.save(ARTICLE);
  const entry = await ws.entry();
  assert.equal(entry.article.markdown, ws.read("article.md"));
  const found = (text: string): number => queryMaterials([entry as never], { text, tags: [], media: null, author_id: null }).length;
  for (const word of ["如何写 *长文*", "开头……", "加粗和链接", "图一的说明", "print("]) assert.equal(found(word), 1, word);
  for (const word of ["发布时间", "**加粗", "没有这个词"]) assert.equal(found(word), 0, word);
});

const USER = { rest_id: "44196397", handle: "example", name: "Example", followers_count: null, following_count: null };
const xpost = (article: unknown) => ({
  id: POST, author_id: USER.rest_id, author_handle: USER.handle, text: "https://t.co/abc", lang: null, created_at: "2026-12-23T08:00:00.000Z", conversation_id: POST,
  in_reply_to_post_id: null, in_reply_to_user_id: null, quoted_post_id: null, retweeted_post_id: null, media: [], translation: null, article,
}) as never;

test("帖子缓存：看过全文后，列表中的摘要不覆盖全文；新的全文覆盖旧的", options, async () => {
  const cache = memoryPostCache();
  const cached = async (...seen: unknown[]): Promise<Obj> => {
    for (const [i, a] of seen.entries()) await addToPostCache(cache, [xpost(structuredClone(a))], [USER], 1000 + i);
    return (await cache.get(POST))!.post as unknown as Obj;
  };
  assert.deepEqual((await cached(SUMMARY)).article, SUMMARY);
  assert.deepEqual((await cached(ARTICLE)).article, ARTICLE);
  assert.deepEqual((await cached(SUMMARY, null)).article, ARTICLE);
  assert.equal((await cached({ ...ARTICLE, title: "新" })).article.title, "新");
});

test("很长的中文长文能进入写入队列（10 万字）", options, async () => {
  const cache = memoryPostCache();
  const long = { ...ARTICLE, blocks: Array.from({ length: 1000 }, () => ({ type: "paragraph", spans: [{ text: "字".repeat(100) }] })) };
  await addToPostCache(cache, [xpost(long)], [USER], 1000);
  const queue = memoryQueueStore();
  const reply = await acceptSavePost({ type: "save_post", post_id: POST, download: false }, { cache, queue, workspaceId: "11111111-1111-4111-8111-111111111111", tabId: 1, uuid: () => "22222222-2222-4222-8222-222222222222", now: new Date(NOW) });
  assert.notEqual(reply.status, "rejected", JSON.stringify(reply));
  assert.ok(JSON.stringify([...queue.map.values()]).includes("字".repeat(100)));
});

test("网页标记：只存了摘要时只多一个布尔值，不含标题与正文", options, () => {
  const source = (full_text: boolean) => [{ post_id: POST, translation: null, media: [], article: { id: ARTICLE_ID, title: "私密标题", preview: "", full_text, markdown: null } }] as never;
  const mark = (materials: never) => computeMarks([POST], materials)[POST] as unknown as Obj;
  assert.equal(mark(source(false)).article_partial, true);
  assert.equal(mark(source(true)).article_partial, false);
  assert.equal(mark([] as never).article_partial, false);
  assert.ok(Object.values(mark(source(false))).every((v) => typeof v === "boolean"));
  assert.equal((parseMarksReply({ status: "ok", marks: computeMarks([POST], source(false)) }, [POST]) as Obj)[POST].article_partial, true);

  const id = "abcdefghijklmnopabcdefghijklmnop";
  const sender = { id, url: `chrome-extension://${id}/manager.html` };
  const parse = (message: object): Obj | null => parseMaterialProgress({ type: "material_progress", post_id: POST, ...message }, sender, id);
  const media = { state: "media", done: 1, total: 1, too_large: 0, failed: 0, percent: null, note: null, videos: 0, unchanged: false, video_missing: false, gif_missing: false };
  assert.equal(parse({ state: "saved", translated: false, unchanged: false, article_partial: true })?.article_partial, true);
  assert.equal(parse({ state: "saved", translated: false, unchanged: false })?.article_partial, false);
  assert.equal(parse({ ...media, article_partial: true })?.article_partial, true);
  assert.equal(parse(media)?.article_partial, false);
});

test("工作空间的 README.md 说明 article.md（契约 §7）", options, () => assert.match(README_TEMPLATE, /article\.md/));
