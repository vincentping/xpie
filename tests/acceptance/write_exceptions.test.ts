// 验收测试：写入异常的处理。
// host 还没有 retryTask 等接口时显示为 TODO。
//
// 用到的 createHost 接口：
//   state.paused: { kind: "permission" | "folder" | "disk"; reason: string } | null
//   state.held: Array<{ task_id: string; type: string; post_id: string | null; path: string | null; reason: string; held_at: string; waiting: number }>
//   state.foreign: Array<{ task_id: string; workspace_id: string; type: string; post_id: string | null }>
//   retryTask(taskId)、discardTask(taskId)、discardForeign(taskIds?)、resume()：都返回 Promise，完成时队列已处理完

import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../helpers/memory_fs.ts";
import { memoryStampStore, type StampStore } from "../../src/lib/workspace/file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type HostDeps } from "../../src/lib/workspace/host.ts";
import { enqueueTask, memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import type { LockManagerLike } from "../../src/lib/workspace/write_lock.ts";
import type { SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";
import { TRANSLATION_ENGINE } from "../../src/lib/workspace/material_format.ts";

type Held = { task_id: string; type: string; post_id: string | null; path: string | null; reason: string; held_at: string; waiting: number };
type NewHost = ReturnType<typeof createHost> & {
  state: { paused: { kind: string; reason: string } | null; held: Held[]; foreign: Array<{ task_id: string; workspace_id: string; type: string; post_id: string | null }> };
  retryTask(taskId: string): Promise<void>;
  discardTask(taskId: string): Promise<void>;
  discardForeign(taskIds?: string[]): Promise<void>;
  resume(): Promise<void>;
};

/** 可模拟授权被收回、整个文件夹不见了。 */
class TestDir extends MemoryDir {
  permission: PermissionState = "granted";
  gone = false;
  async queryPermission(): Promise<PermissionState> {
    return this.permission;
  }
  async requestPermission(): Promise<PermissionState> {
    this.permission = "granted";
    return this.permission;
  }
  #check(): void {
    if (this.gone) throw new DOMException("文件夹不见了", "NotFoundError");
    if (this.permission !== "granted") throw new DOMException("没有授权", "NotAllowedError");
  }
  override async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    this.#check();
    return super.getDirectoryHandle(name, options);
  }
  override async getFileHandle(name: string, options?: { create?: boolean }) {
    this.#check();
    return super.getFileHandle(name, options);
  }
}

const soloLocks: LockManagerLike = { request: (name, _options, callback) => Promise.resolve(callback({ name })) };
const T = { target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: "2026-12-20T07:59:00.000Z" } as const;

function save(id: string, translation: string | null = null): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-20T08:00:00.000Z",
    post: {
      id,
      text: `text ${id}`,
      lang: "en",
      created_at: "2026-12-18T15:30:00.000Z",
      author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
      conversation_id: id,
      in_reply_to_post_id: null,
      quoted_post_id: null,
      media: [],
    },
    translation: translation === null ? null : { text: translation, ...T },
    download: false,
  };
}

async function setup() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = new Map<string, StampStore>();
  const index = memoryMaterialIndexStore();
  const deps = {
    kv: { get: async <V>(k: string) => kv.get(k) as V | undefined, set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: (id: string) => stamps.get(id) ?? stamps.set(id, memoryStampStore()).get(id)!,
    locks: soloLocks,
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-20T08:01:00.000Z"),
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: index,
  } as unknown as HostDeps;
  const open = (): NewHost => createHost(deps) as unknown as NewHost;
  const root = new TestDir("ws");
  const host = open();
  await host.choose(root);
  await settle(host);
  const workspaceId = host.state.workspace!.workspace_id;
  const add = async (task: SaveMaterialTask, id = workspaceId): Promise<string> => {
    const reply = await enqueueTask(queue, task, { workspace_id: id, tab_id: null, now: new Date() });
    assert.equal(reply.status, "queued");
    return task.task_id;
  };
  const queued = async () => (await queue.list()).map((t) => t.task_id);
  return { host, open, root, add, queued, workspaceId };
}

/** 等 choose、start 触发的后台流程做完（拿锁后的写队列与重建索引）。 */
async function settle(host: NewHost): Promise<void> {
  for (let i = 0; i < 500 && host.state.materials.index === null; i++) await new Promise((r) => setTimeout(r, 1));
  await host.drain();
}

async function remove(root: MemoryDir, path: string): Promise<void> {
  const parts = path.split("/");
  let dir = root;
  for (const p of parts.slice(0, -1)) dir = dir.children.get(p) as MemoryDir;
  dir.children.delete(parts.at(-1)!);
}

const NOTE = "materials/x/41/note.json";
const META = (id: string) => `materials/x/${id}/meta.json`;
const ready = "retryTask" in createHost({ kv: { get: async () => undefined, set: async () => {} }, queue: memoryQueueStore(), stamps: () => memoryStampStore(), locks: soloLocks, now: () => new Date(), onChange: () => {} } as unknown as HostDeps);
const options = ready ? {} : { todo: "待实现 host 的写入异常接口" };
const check = (name: string, fn: () => Promise<void>): void => void test(name, options, async () => {
  if (ready) await fn();
});

/** 41 已保存译文，note.json 随后被用户删除；再次带译文收藏时会冲突。 */
async function withConflict() {
  const s = await setup();
  await s.add(save("41", "译文一"));
  await s.host.drain();
  await remove(s.root, NOTE);
  const first = await s.add(save("41", "译文二"));
  const second = await s.add(save("41"));
  const other = await s.add(save("42"));
  await s.host.drain();
  return { ...s, first, second, other };
}

check("单个任务的问题：这个任务搁置，同一素材的后续任务等待，其他任务照常执行", async () => {
  const { host, root, queued, first, second } = await withConflict();
  assert.ok(root.file(META("42")), "42 应已保存");
  assert.deepEqual(await queued(), [first, second]);
  assert.equal(host.state.paused, null);
  assert.equal(host.state.held.length, 1);
  const held = host.state.held[0]!;
  assert.deepEqual([held.task_id, held.type, held.post_id, held.path, held.waiting], [first, "save_material", "41", NOTE, 1]);
  assert.ok(held.reason.length > 0);
  assert.equal(root.file(NOTE), undefined, "没有自动重建用户删除的文件");
});

check("搁置的任务不会自己重试，关闭边栏再打开后仍列出", async () => {
  const { host, open, root, queued, first, second } = await withConflict();
  await host.drain();
  assert.equal(root.file(NOTE), undefined);
  const again = open();
  await again.start();
  await settle(again);
  assert.deepEqual(again.state.held.map((h) => h.task_id), [first]);
  assert.deepEqual(await queued(), [first, second]);
  assert.equal(root.file(NOTE), undefined);
});

check("重试：按文件现状继续，随后执行等待中的任务", async () => {
  const { host, root, queued, first } = await withConflict();
  await host.retryTask(first);
  assert.deepEqual(await queued(), []);
  assert.deepEqual(host.state.held, []);
  assert.equal(JSON.parse(root.file(NOTE)!.content).translation.text, "译文二");
});

check("重试不覆盖用户的修改：只补空缺", async () => {
  const s = await setup();
  await s.add(save("41", "译文一"));
  await s.host.drain();
  const mine = JSON.stringify({ translation: null, tags: ["我的标签"], note: "我的备注" }, null, 2) + "\n";
  s.root.file(NOTE)!.externalEdit(mine);
  const id = await s.add(save("41", "译文二"));
  await s.host.drain();
  assert.equal(s.root.file(NOTE)!.content, mine, "搁置时不改文件");
  await s.host.retryTask(id);
  const note = JSON.parse(s.root.file(NOTE)!.content);
  assert.deepEqual([note.translation.text, note.tags, note.note], ["译文二", ["我的标签"], "我的备注"]);
});

check("扩展写过的文件被清空成 0 字节：算外部改动，搁置，不当作没写完的空文件覆盖（契约 §4a）", async () => {
  const s = await setup();
  await s.add(save("41", "译文一"));
  await s.host.drain();
  s.root.file(NOTE)!.externalEdit("");
  const id = await s.add(save("41", "译文二"));
  await s.host.drain();
  assert.deepEqual(s.host.state.held.map((h) => [h.task_id, h.path]), [[id, NOTE]]);
  assert.equal(s.root.file(NOTE)!.content, "");
});

test("整个素材目录被删除：点一次“重试”就全部重新写入", async () => {
  const s = await setup();
  await s.add(save("41", "译文一"));
  await s.host.drain();
  await remove(s.root, "materials/x/41");
  const id = await s.add(save("41", "译文二"));
  await s.host.drain();
  assert.deepEqual(s.host.state.held.map((h) => h.task_id), [id]);
  await s.host.retryTask(id);
  assert.deepEqual(s.host.state.held, []);
  assert.deepEqual(await s.queued(), []);
  assert.equal(JSON.parse(s.root.file(NOTE)!.content).translation.text, "译文二");
  assert.ok(s.root.file(META("41")));
});

check("文件仍然无法识别时重试：继续搁置，不覆盖", async () => {
  const s = await setup();
  await s.add(save("41"));
  await s.host.drain();
  s.root.file(META("41"))!.externalEdit("{broken");
  const id = await s.add(save("41", "译文"));
  await s.host.drain();
  await s.host.retryTask(id);
  assert.deepEqual(s.host.state.held.map((h) => h.task_id), [id]);
  assert.equal(s.root.file(META("41"))!.content, "{broken");
  assert.equal(s.root.file(NOTE), undefined);
});

check("放弃：任务出队，不写任何文件；等待中的任务接着执行", async () => {
  const { host, root, queued, first } = await withConflict();
  const before = root.paths().filter((p) => p.startsWith("materials/"));
  await host.discardTask(first);
  assert.deepEqual(await queued(), []);
  assert.deepEqual(host.state.held, []);
  assert.deepEqual(root.paths().filter((p) => p.startsWith("materials/")), before);
});

check("磁盘已满：整个队列暂停，不搁置任何任务；恢复后按顺序全部执行", async () => {
  const s = await setup();
  const a = await s.add(save("41"));
  const b = await s.add(save("42"));
  const original = MemoryFileHandle.prototype.createWritable;
  MemoryFileHandle.prototype.createWritable = async () => {
    throw new DOMException("磁盘已满", "QuotaExceededError");
  };
  try {
    await s.host.drain();
  } finally {
    MemoryFileHandle.prototype.createWritable = original;
  }
  assert.equal(s.host.state.paused?.kind, "disk");
  assert.deepEqual(s.host.state.held, []);
  assert.deepEqual(await s.queued(), [a, b]);
  await s.host.resume();
  assert.equal(s.host.state.paused, null);
  assert.deepEqual(await s.queued(), []);
  assert.ok(s.root.file(META("41")) && s.root.file(META("42")));
});

check("使用中授权被收回：暂停；恢复授权后自动继续", async () => {
  const s = await setup();
  const id = await s.add(save("41"));
  s.root.permission = "prompt";
  await s.host.drain();
  assert.equal(s.host.state.paused?.kind, "permission");
  assert.deepEqual(s.host.state.held, []);
  assert.deepEqual(await s.queued(), [id]);
  await s.host.restorePermission();
  for (let i = 0; i < 500 && (await s.queued()).length > 0; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(s.host.state.paused, null);
  assert.ok(s.root.file(META("41")));
});

check("文件夹不见了：暂停，不当作单个任务的问题；回来后继续", async () => {
  const s = await setup();
  const id = await s.add(save("41"));
  s.root.gone = true;
  await s.host.drain();
  assert.equal(s.host.state.paused?.kind, "folder");
  assert.deepEqual(s.host.state.held, []);
  assert.deepEqual(await s.queued(), [id]);
  s.root.gone = false;
  await s.host.resume();
  for (let i = 0; i < 500 && (await s.queued()).length > 0; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(s.host.state.paused, null);
  assert.ok(s.root.file(META("41")));
});

check("属于另一个工作空间的任务：不落盘、不阻塞、单独列出，可以逐条或全部放弃", async () => {
  const s = await setup();
  const other = "22222222-2222-4222-8222-222222222222";
  const f1 = await s.add(save("51"), other);
  const f2 = await s.add(save("52"), other);
  const f3 = await s.add(save("53"), other);
  await s.add(save("41"));
  await s.host.drain();
  assert.ok(s.root.file(META("41")));
  assert.deepEqual(s.host.state.foreign.map((t) => [t.task_id, t.workspace_id, t.post_id]), [[f1, other, "51"], [f2, other, "52"], [f3, other, "53"]]);
  assert.deepEqual(s.host.state.held, []);
  await s.host.discardForeign([f1]);
  assert.deepEqual(await s.queued(), [f2, f3]);
  await s.host.discardForeign();
  assert.deepEqual(await s.queued(), []);
  assert.deepEqual(s.root.paths().filter((p) => p.startsWith("materials/")), [META("41")]);
});
