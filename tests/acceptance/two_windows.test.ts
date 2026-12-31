// 验收测试：两个窗口各开一个边栏时，都以共用的“当前工作空间”记录为准。

import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../helpers/memory_fs.ts";
import { memoryStampStore, type StampStore } from "../../src/lib/workspace/file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type Host, type HostDeps } from "../../src/lib/workspace/host.ts";
import { SETTINGS_CACHE_KEY, type CachedSettings } from "../../src/lib/workspace/settings.ts";
import { enqueueTask, memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import type { LockManagerLike } from "../../src/lib/workspace/write_lock.ts";
import type { SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";

class Dir extends MemoryDir {
  gone = false;
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
  override async getFileHandle(name: string, options?: { create?: boolean }) {
    if (this.gone) throw new DOMException("文件夹不见了", "NotFoundError");
    return super.getFileHandle(name, options);
  }
  override async getDirectoryHandle(name: string, options?: { create?: boolean }) {
    if (this.gone) throw new DOMException("文件夹不见了", "NotFoundError");
    return super.getDirectoryHandle(name, options);
  }
}

/** 两个窗口共用的 Web Locks：独占，ifAvailable、signal，按请求顺序授予。 */
function sharedLocks(): LockManagerLike {
  const held = new Set<string>();
  const waiters: Array<{ name: string; grant(): void; signal?: AbortSignal }> = [];
  return {
    request: (name, options, callback) =>
      new Promise((resolve, reject) => {
        const run = (): void => {
          held.add(name);
          void Promise.resolve(callback({ name }))
            .then(resolve, reject)
            .finally(() => {
              held.delete(name);
              const i = waiters.findIndex((w) => w.name === name && !w.signal?.aborted);
              if (i !== -1) waiters.splice(i, 1)[0]!.grant();
            });
        };
        if (!held.has(name)) return run();
        if (options.ifAvailable) return void Promise.resolve(callback(null)).then(resolve, reject);
        options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        waiters.push({ name, grant: run, signal: options.signal });
      }),
  };
}

function save(id: string): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-21T08:00:00.000Z",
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
    translation: null,
    download: false,
  };
}

/** 等后台流程（拿锁后的写队列、重建索引）做完。 */
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

function browser() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = new Map<string, StampStore>();
  const deps = {
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: (id: string) => stamps.get(id) ?? stamps.set(id, memoryStampStore()).get(id)!,
    locks: sharedLocks(),
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-21T08:01:00.000Z"),
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: memoryMaterialIndexStore(),
  } as unknown as HostDeps;
  return { kv, queue, cached: () => kv.get(SETTINGS_CACHE_KEY) as CachedSettings, open: (): Host => createHost(deps) };
}

/** 窗口 A 写入 old，窗口 B 只读。 */
async function twoWindows() {
  const b0 = browser();
  const old = new Dir("old");
  const a = b0.open();
  await a.choose(old as never);
  await settle();
  const b = b0.open();
  await b.start();
  await settle();
  assert.deepEqual([a.state.lock, b.state.lock], ["held", "waiting"]);
  return { ...b0, a, b, old };
}

test("写入的窗口更换文件夹后，另一个窗口跟着换，继续只读，不接手旧文件夹", async () => {
  const { a, b } = await twoWindows();
  const next = new Dir("next");
  await a.choose(next as never);
  await settle();
  const id = a.state.workspace!.workspace_id;
  assert.equal(b.state.workspace!.workspace_id, id);
  assert.deepEqual([a.state.lock, b.state.lock], ["held", "waiting"]);
  assert.equal(b.state.workspace!.name, "next");
});

test("更换文件夹后，另一个窗口获得焦点：不把旧文件夹的设置写进网页设置的缓存，新任务不算“属于另一个工作空间”", async () => {
  const { a, b, queue, cached } = await twoWindows();
  await a.choose(new Dir("next") as never);
  await settle();
  await a.updateSettings({ show_save_button: false });
  const id = a.state.workspace!.workspace_id;
  await enqueueTask(queue, save("51"), { workspace_id: id, tab_id: null, now: new Date() });
  await b.resume();
  await settle();
  assert.equal(cached().workspace_id, id);
  assert.deepEqual(b.state.foreign, []);
  assert.equal(cached().settings.show_save_button, false);
});

test("文件夹不见了时另一个窗口换了文件夹：原来写入的窗口获得焦点后跟着换，不再写旧文件夹", async () => {
  const { open, a, b, old, queue } = await twoWindows();
  void b;
  old.gone = true;
  await a.resume();
  const c = open();
  await c.start();
  await settle();
  const next = new Dir("next");
  const result = await c.choose(next as never);
  await settle();
  // 暂停中的窗口也可以按“只读”拒绝；允许更换时，其他窗口必须跟着换。
  if (!result.ok) return assert.equal(result.code, "read_only");
  old.gone = false;
  await a.resume();
  await settle();
  const id = c.state.workspace!.workspace_id;
  assert.equal(a.state.workspace!.workspace_id, id);
  await enqueueTask(queue, save("52"), { workspace_id: id, tab_id: null, now: new Date() });
  await Promise.all([a.resume(), b.resume(), c.resume()]);
  await settle();
  assert.ok(next.file("materials/x/52/meta.json"));
  assert.equal([a, b, c].filter((h) => h.state.lock === "held").length, 1);
});
