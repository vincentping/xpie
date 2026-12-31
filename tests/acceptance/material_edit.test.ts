// 验收测试：编辑标签与备注、删除素材、重建索引不挡收藏（契约 §4）。
// host 新增的接口：
//   updateNote(postId, { tags?: string[]; note?: string }): Promise<EditResult>    只改给出的字段
//   deleteMaterial(postId): Promise<EditResult>                                    询问由界面负责
//   EditResult = { ok: true } | { ok: false; code: "read_only" | "conflict" | "missing" | "invalid" | "environment" | "error"; reason: string }

import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../helpers/memory_fs.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type Host, type HostDeps } from "../../src/lib/workspace/host.ts";
import { enqueueTask, memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import type { SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";
import { TRANSLATION_ENGINE } from "../../src/lib/workspace/material_format.ts";


class Dir extends MemoryDir {
  permission: PermissionState = "granted";
  async queryPermission(): Promise<PermissionState> {
    return this.permission;
  }
  async requestPermission(): Promise<PermissionState> {
    return this.permission;
  }
}

const T = { text: "译文", target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: "2026-12-21T07:59:00.000Z" } as const;
const PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/A.jpg", variants: [] };
function save(id: string, options: { translated?: boolean; media?: unknown[] } = {}): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-21T08:00:00.000Z",
    post: {
      id, text: `text ${id}`, lang: "en", created_at: "2026-12-18T15:30:00.000Z",
      author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
      conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media: (options.media ?? []) as never,
    },
    translation: options.translated === true ? { ...T } : null,
    download: false,
  };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !condition(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(condition(), "等待超时");
}

async function setup() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = memoryStampStore();
  const deps = {
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: () => stamps,
    locks: { request: (name: string, _o: unknown, callback: (lock: unknown) => unknown) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-21T08:01:00.000Z"),
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: memoryMaterialIndexStore(),
    sleep: async () => {},
    fetch: async () => ({
      ok: true, status: 200, headers: { get: () => "4" },
      body: new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array(4)); c.close(); } }),
    }),
  } as unknown as HostDeps;
  const open = (): Host => createHost(deps);
  const host = open();
  const root = new Dir("ws");
  await host.choose(root as never);
  await until(() => host.state.materials.index !== null);
  await host.drain();
  const add = async (task: SaveMaterialTask): Promise<void> => {
    await enqueueTask(queue, task, { workspace_id: host.state.workspace!.workspace_id, tab_id: null, now: new Date() });
  };
  const saved = async (id: string, options: Parameters<typeof save>[1] = {}): Promise<void> => {
    await add(save(id, options));
    await host.drain();
    await until(() => entry(host, id) !== undefined && entry(host, id)!.media.every((m) => m.exists));
    await host.mediaQueue.idle();
    await host.drain();
  };
  return { host, open, root, queue, add, saved };
}

const entry = (host: Host, id: string) => host.state.materials.index?.materials.find((m) => m.post_id === id) as (NonNullable<Host["state"]["materials"]["index"]>["materials"][number] & { tags?: string[]; note?: string }) | undefined;
const NOTE = (id: string) => `materials/x/${id}/note.json`;
const META = (id: string) => `materials/x/${id}/meta.json`;
const json = (root: MemoryDir, path: string) => JSON.parse(root.file(path)!.content);

test("编辑：只改给出的字段，译文不变；写完更新索引，不算外部改动", async () => {
  const { host, root, saved } = await setup();
  await saved("61", { translated: true });
  assert.deepEqual(await host.updateNote("61", { tags: ["冷门标签"] }), { ok: true });
  assert.deepEqual(await host.updateNote("61", { note: "我的备注\n第二行" }), { ok: true });
  assert.deepEqual(json(root, NOTE("61")), { translation: { ...T }, tags: ["冷门标签"], note: "我的备注\n第二行" });
  assert.deepEqual([entry(host, "61")!.tags, entry(host, "61")!.note, entry(host, "61")!.noted], [["冷门标签"], "我的备注\n第二行", true]);
  await host.scan();
  assert.deepEqual(host.state.changes, []);
});

test("编辑：没有 note.json 时新建；内容没有变化时不写", async () => {
  const { host, root, saved } = await setup();
  await saved("62");
  assert.deepEqual(await host.updateNote("62", { tags: [], note: "" }), { ok: true });
  assert.equal(root.file(NOTE("62")), undefined);
  await host.updateNote("62", { note: "备注" });
  assert.deepEqual(json(root, NOTE("62")), { translation: null, tags: [], note: "备注" });
  const before = root.file(NOTE("62"))!.lastModified;
  await host.updateNote("62", { note: "备注" });
  assert.equal(root.file(NOTE("62"))!.lastModified, before);
});

test("编辑后再次收藏：补上译文，标签与备注不变（契约 §4）", async () => {
  const { host, root, add, saved } = await setup();
  await saved("63");
  await host.updateNote("63", { tags: ["a"], note: "n" });
  await add(save("63", { translated: true }));
  await host.drain();
  assert.deepEqual(json(root, NOTE("63")), { translation: { ...T }, tags: ["a"], note: "n" });
});

test("编辑：不合规的内容不写（契约 §4.1 的上限）", async () => {
  const { host, root, saved } = await setup();
  await saved("64");
  for (const patch of [{ tags: [""] }, { tags: [" a"] }, { tags: ["a", "a"] }, { tags: ["x".repeat(51)] }, { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, { note: "x".repeat(10001) }]) {
    const result = await host.updateNote("64", patch);
    assert.equal(!result.ok && result.code, "invalid", JSON.stringify(patch).slice(0, 40));
  }
  assert.equal(root.file(NOTE("64")), undefined);
});

test("编辑：文件被外部改动、无法识别，或素材不存在时不写，也不覆盖", async () => {
  const { host, root, saved } = await setup();
  await saved("65", { translated: true });
  const mine = JSON.stringify({ translation: null, tags: ["用户改的"], note: "" }, null, 2) + "\n";
  root.file(NOTE("65"))!.externalEdit(mine);
  const changed = await host.updateNote("65", { note: "新备注" });
  assert.equal(!changed.ok && changed.code, "conflict");
  assert.equal(root.file(NOTE("65"))!.content, mine);
  const missing = await host.updateNote("99", { note: "x" });
  assert.equal(!missing.ok && missing.code, "missing");
  assert.equal(root.file(NOTE("99")), undefined);
});

test("只读的边栏不能编辑、不能删除", async () => {
  const { host, root, saved } = await setup();
  await saved("66");
  host.state.lock = "waiting";
  for (const result of [await host.updateNote("66", { note: "x" }), await host.deleteMaterial("66")]) assert.equal(!result.ok && result.code, "read_only");
  assert.ok(root.file(META("66")));
});

test("删除：素材目录与它的媒体都没有了，其他素材不动；不算外部改动；可以重新收藏", async () => {
  const { host, root, saved } = await setup();
  await saved("71", { translated: true, media: [PHOTO] });
  await saved("72", { media: [PHOTO] });
  const kept = root.paths().filter((p) => p.includes("72"));
  assert.deepEqual(await host.deleteMaterial("71"), { ok: true });
  assert.deepEqual(root.paths().filter((p) => p.includes("71")), []);
  assert.deepEqual(root.paths().filter((p) => p.includes("72")), kept);
  const x = ((root.children.get("materials") as MemoryDir).children.get("x") as MemoryDir).children;
  assert.deepEqual([...x.keys()], ["72"], "空的素材目录也删除");
  assert.equal(entry(host, "71"), undefined);
  await host.scan();
  assert.deepEqual(host.state.changes, []);
  await saved("71");
  assert.ok(root.file(META("71")));
});

test("删除：meta.json 里的媒体路径不是这条帖子的，不删那个文件", async () => {
  const { host, root, saved } = await setup();
  await saved("73", { media: [PHOTO] });
  await saved("74", { media: [PHOTO] });
  const other = json(root, META("74")).media[0].file as string;
  const meta = json(root, META("73"));
  meta.media[0].file = other;
  root.file(META("73"))!.externalEdit(JSON.stringify(meta, null, 2) + "\n");
  await host.deleteMaterial("73");
  assert.ok(root.file(other), "另一条素材的媒体还在");
});

test("删除中断：meta.json 最后删除，素材仍列出，可以再删一次", async () => {
  const { host, root, saved } = await setup();
  await saved("75", { translated: true, media: [PHOTO] });
  const original = MemoryDir.prototype.removeEntry;
  MemoryDir.prototype.removeEntry = async function (name) {
    if (name === "note.json") throw new DOMException("文件被占用", "NoModificationAllowedError");
    return original.call(this, name);
  };
  try {
    const result = await host.deleteMaterial("75");
    assert.equal(result.ok, false);
  } finally {
    MemoryDir.prototype.removeEntry = original;
  }
  assert.ok(root.file(META("75")));
  assert.ok(entry(host, "75"));
  assert.deepEqual(await host.deleteMaterial("75"), { ok: true });
  assert.deepEqual(root.paths().filter((p) => p.includes("75")), []);
});

test("重建索引期间收藏不用等它做完，重建后新旧素材都在", async () => {
  const { host, root, add } = await setup();
  for (let i = 100; i < 260; i++) await add(save(String(i)));
  await host.drain();
  const original = MemoryFileHandle.prototype.getFile;
  MemoryFileHandle.prototype.getFile = async function () {
    await new Promise((r) => setTimeout(r, 1));
    return original.call(this);
  };
  try {
    let finished = false;
    const rebuilding = host.rebuildIndex().then(() => (finished = true));
    await new Promise((r) => setTimeout(r, 20));
    await add(save("999"));
    await host.drain();
    const waited = finished;
    await rebuilding;
    assert.equal(waited, false, "收藏等到重建做完才写入");
  } finally {
    MemoryFileHandle.prototype.getFile = original;
  }
  assert.ok(root.file(META("999")));
  await until(() => entry(host, "999") !== undefined);
  assert.equal(host.state.materials.index!.materials.length, 161);
});

test("边栏关着时素材目录被增加、删除：重新打开后索引与文件夹一致", async () => {
  const { open, root, saved } = await setup();
  await saved("81");
  await saved("82");
  const x = (root.children.get("materials") as MemoryDir).children.get("x") as MemoryDir;
  const meta = root.file(META("82"))!.content.replaceAll('"82"', '"83"').replaceAll("status/82", "status/83");
  x.children.delete("81");
  await root.externalWrite(META("83"), meta);
  const again = open();
  await again.start();
  await until(() => entry(again, "83") !== undefined && entry(again, "81") === undefined);
  assert.ok(entry(again, "82"));
});
