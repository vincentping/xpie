// 验收测试：恢复备份不误判；存不进去的当场说明，不悄悄丢。
// 实现之前显示为 TODO。
// 约定的接口 src/lib/workspace/missed_interactions.ts：
//   REMIND_INTERACTIONS = 1500
//   recordMissed(kv, workspaceId, now: Date): Promise<void>        漏记一条
//   readMissed(kv, workspaceId): Promise<{ count: number; since: string } | null>
//   clearMissed(kv, workspaceId): Promise<void>
//   needsReminder(pending: number, missed: { count: number } | null): boolean   图标上要不要显示标记

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryDir, MemoryFileHandle } from "../helpers/memory_fs.ts";
import { acceptSavePost, type SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";
import { memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { memoryStampStore, type StampStore } from "../../src/lib/workspace/file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type HostDeps } from "../../src/lib/workspace/host.ts";
import { MAX_INTERACTION_TASKS, MAX_QUEUE_TASKS, enqueueTask, memoryQueueStore, type QueuedRequest } from "../../src/lib/workspace/write_queue.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const options = existsSync(join(ROOT, "src", "lib", "ui", "note_draft.ts")) ? {} : { todo: "待实现" };
const NOW = new Date("2026-12-28T08:00:00.000Z");
const [HERE, OTHER] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];

class Dir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
  async isSameEntry(other: unknown): Promise<boolean> {
    return other === this;
  }
}

function save(id: string, post: object = {}): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: NOW.toISOString(),
    post: { id, text: `text ${id}`, lang: "en", created_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "9", handle: "a", name: "A" }, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media: [], ...post },
    translation: null,
    download: false,
  } as SaveMaterialTask;
}
const like = (n: number) => ({ type: "save_interaction", task_id: `like_${n}`, record: { at: NOW.toISOString() } }) as unknown as QueuedRequest;
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

// —— 恢复备份——

function copy(from: MemoryDir, to: MemoryDir, shift: number, skip: string): MemoryDir {
  for (const [name, node] of from.children) {
    if (name === skip) continue;
    if (node instanceof MemoryDir) to.children.set(name, copy(node, new MemoryDir(name), shift, skip));
    else {
      const file = new MemoryFileHandle(name);
      Object.assign(file, { content: node.content, bytes: node.bytes, lastModified: node.lastModified + shift });
      to.children.set(name, file);
    }
  }
  return to;
}

async function browser() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = new Map<string, StampStore>();
  const host = createHost({
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: (id: string) => stamps.get(id) ?? stamps.set(id, memoryStampStore()).get(id)!,
    locks: { request: (name: string, _o: unknown, callback: (lock: unknown) => Promise<unknown>) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => NOW,
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: memoryMaterialIndexStore(),
  } as unknown as HostDeps);
  const root = new Dir("ws");
  await host.choose(root as never);
  await settle();
  const store = async (id: string): Promise<void> => {
    await enqueueTask(queue, save(id), { workspace_id: host.state.workspace!.workspace_id, tab_id: null, now: NOW });
    await host.resume();
    await settle();
  };
  for (const id of ["101", "102", "103"]) await store(id);
  await host.updateNote("101", { note: "旧" }, { note: "" });
  return { host, root, store };
}

for (const [label, shift] of [["修改时间不变", 0], ["修改时间变了", 500]] as const) {
  for (const detour of [false, true]) {
    test(`选中备份（${label}${detour ? "，中间换过别的文件夹" : ""}）：不报外部改动，能改备注，能重存备份里没有的素材`, options, async () => {
      const { host, root, store } = await browser();
      const backup = copy(root, new Dir("backup"), shift, "103") as Dir;
      if (detour) {
        await host.choose(new Dir("other") as never);
        await settle();
      }
      await host.choose(backup as never);
      await settle();
      await host.scan();
      assert.deepEqual(host.state.changes, []);
      assert.deepEqual(host.state.materials.index?.materials.map((m) => m.post_id).sort(), ["101", "102"]);
      assert.deepEqual(await host.updateNote("101", { note: "新" }, { note: "旧" }), { ok: true });
      await store("103");
      assert.deepEqual(host.state.held, []);
      assert.ok(backup.file("materials/x/103/meta.json") !== undefined);
    });
  }
}

test("重新选中同一个文件夹：外部改动照常提示", options, async () => {
  const { host, root } = await browser();
  (root.file("materials/x/102/meta.json") as unknown as MemoryFileHandle).lastModified += 500;
  await host.choose(root as never);
  await settle();
  await host.scan();
  assert.deepEqual(host.state.changes.map((c) => c.path), ["materials/x/102/meta.json"]);
});

// —— 队列名额与提示——

test("别的文件夹名下的任务不占当前文件夹的名额，素材与互动都是", options, async () => {
  const queue = memoryQueueStore();
  const put = (n: number, request: QueuedRequest) => queue.map.set(`${request.type}_${n}`, { task_id: `${request.type}_${n}`, seq: n, workspace_id: OTHER, tab_id: null, queued_at: "", bytes: 100, request });
  for (let i = 0; i < MAX_QUEUE_TASKS; i++) put(i, save(String(i + 1)));
  for (let i = 0; i < MAX_INTERACTION_TASKS; i++) put(i, like(i));
  const add = (request: QueuedRequest) => enqueueTask(queue, request, { workspace_id: HERE, tab_id: null, now: NOW });
  const first = await add(save("5"));
  assert.deepEqual([first.status, "pending" in first && first.pending], ["queued", 1]);
  assert.equal((await add(like(-1))).status, "queued");
});

test("名额满了的提示用户看得懂：说明满了多少条，去边栏处理", options, async () => {
  const queue = memoryQueueStore();
  const add = (id: string) => enqueueTask(queue, save(id), { workspace_id: HERE, tab_id: null, now: NOW }, { maxTasks: 1, maxBytes: 1e6, maxTaskBytes: 1e6 });
  await add("1");
  const full = await add("2");
  assert.equal(full.status, "rejected");
  const { reason } = full as { reason: string };
  assert.match(reason, /1 条.*边栏/);
  assert.doesNotMatch(reason, /管理页|落盘|队列/);
});

test("数据不全、不能保存的帖子：点按钮时就说明，不进队列", options, async () => {
  for (const [post, reason] of [[{ author: { rest_id: null, handle: "a", name: "A" } }, /作者/], [{ created_at: null }, /发帖时间/]] as const) {
    const cache = memoryPostCache();
    cache.map.set("101", { id: "101", post: save("101", post).post, translation: null, seen_at: 1 });
    const queue = memoryQueueStore();
    const reply = await acceptSavePost({ type: "save_post", post_id: "101", download: false }, { cache, queue, workspaceId: HERE, tabId: 1, uuid: () => crypto.randomUUID(), now: NOW });
    assert.equal(reply.status, "rejected");
    assert.match((reply as { reason: string }).reason, reason);
    assert.equal(queue.map.size, 0);
  }
});

// —— 漏记的互动——

test("漏记的互动：按文件夹记下条数与开始时间；快满或有漏记时图标提醒", options, async () => {
  const module = join(ROOT, "src", "lib", "workspace", "missed_interactions.ts");
  const m = (await import(module)) as {
    REMIND_INTERACTIONS: number;
    recordMissed(kv: unknown, id: string, now: Date): Promise<void>;
    readMissed(kv: unknown, id: string): Promise<{ count: number; since: string } | null>;
    clearMissed(kv: unknown, id: string): Promise<void>;
    needsReminder(pending: number, missed: { count: number } | null): boolean;
  };
  const map = new Map<string, unknown>();
  const kv = { get: async (k: string) => map.get(k), set: async (k: string, v: unknown) => void map.set(k, v) };
  assert.equal(await m.readMissed(kv, HERE), null);
  await m.recordMissed(kv, HERE, NOW);
  await m.recordMissed(kv, HERE, new Date(NOW.getTime() + 60_000));
  await m.recordMissed(kv, OTHER, NOW);
  assert.deepEqual(await m.readMissed(kv, HERE), { count: 2, since: NOW.toISOString() });
  await m.clearMissed(kv, HERE);
  assert.equal(await m.readMissed(kv, HERE), null);
  assert.equal((await m.readMissed(kv, OTHER))?.count, 1);
  assert.equal(m.REMIND_INTERACTIONS, 1500);
  assert.deepEqual([m.needsReminder(1499, null), m.needsReminder(1500, null), m.needsReminder(0, { count: 1 })], [false, true, true]);
});

test("边栏的说明写出漏了多少条、从什么时候开始", options, () => {
  const messages = JSON.parse(readFileSync(join(ROOT, "dist", "_locales", "zh_CN", "messages.json"), "utf8")) as Record<string, { message: string }>;
  assert.match(messages.missedInteractions!.message, /\$1[\s\S]*\$2|\$2[\s\S]*\$1/);
});
