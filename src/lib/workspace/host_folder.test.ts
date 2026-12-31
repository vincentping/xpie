// 换成备份时没有切换成功：原来的文件夹照常工作。切换成功的情况见 tests/acceptance/no_silent_loss.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../../../tests/helpers/memory_fs.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";
import { memoryStampStore, type StampStore } from "./file_stamps.ts";
import { CURRENT_KEY, createHost, folderKey, memoryMaterialIndexStore, type HostDeps } from "./host.ts";
import { SETTINGS_CACHE_KEY } from "./settings.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";

const NOW = new Date("2026-12-28T08:00:00.000Z");
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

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

function copy(from: MemoryDir, to: MemoryDir): MemoryDir {
  for (const [name, node] of from.children) {
    if (node instanceof MemoryDir) to.children.set(name, copy(node, new MemoryDir(name)));
    else to.children.set(name, Object.assign(new MemoryFileHandle(name), { content: node.content, bytes: node.bytes, lastModified: node.lastModified + 500 }));
  }
  return to;
}

const PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/A.jpg", variants: [] };
const save = (id: string, media: unknown[] = []) =>
  ({
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: NOW.toISOString(),
    post: { id, text: `text ${id}`, lang: "en", created_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "9", handle: "a", name: "A" }, conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media },
    translation: null,
    download: false,
  }) as unknown as SaveMaterialTask;

async function setup() {
  const kv = new Map<string, unknown>();
  /** set：写这个键时出错；once：下一次读这个键时出错。 */
  const broken = { set: "", once: "" };
  const queue = memoryQueueStore();
  const stamps = new Map<string, StampStore>();
  const index = memoryMaterialIndexStore();
  /** 有值时，下载等它完成。 */
  const net: { gate: Promise<void> | null; started: number } = { gate: null, started: 0 };
  const oops = (): never => {
    throw new DOMException("模拟出错", "UnknownError");
  };
  const host = createHost({
    kv: {
      get: async (k: string) => {
        if (k !== broken.once) return kv.get(k);
        broken.once = "";
        return oops();
      },
      set: async (k: string, v: unknown) => (k === broken.set ? oops() : void kv.set(k, v)),
    },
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
    materialIndex: index,
    sleep: async () => {},
    fetch: async () => {
      net.started += 1;
      await net.gate;
      return { ok: true, status: 200, headers: { get: () => "4" }, body: new ReadableStream({ start: (c) => (c.enqueue(new Uint8Array(4)), c.close()) }) };
    },
  } as unknown as HostDeps);
  const root = new Dir("ws");
  await host.choose(root as never);
  await settle();
  const id = host.state.workspace!.workspace_id;
  const store = async (post: string, media: unknown[] = []): Promise<void> => {
    await enqueueTask(queue, save(post, media), { workspace_id: id, tab_id: null, now: NOW });
    await host.resume();
    await settle();
  };
  await store("101");
  await store("102");
  const shown = (): string[] => (host.state.materials.index?.materials ?? []).map((m) => m.post_id).sort();
  return { host, root, kv, broken, stamps, index, net, id, store, shown };
}

for (const [label, key] of [["写“当前工作空间”", () => CURRENT_KEY], ["写选中的文件夹记录", folderKey]] as const) {
  test(`${label}出错：没有切换，原来的文件夹照常存素材、更新素材库、发现外部改动`, async () => {
    const s = await setup();
    const backup = copy(s.root, new Dir("backup")) as Dir;
    s.broken.set = key(s.id);
    assert.equal((await s.host.choose(backup as never)).ok, false);
    s.broken.set = "";
    await settle();
    assert.equal(s.host.state.workspace?.name, "ws");
    assert.deepEqual(s.shown(), ["101", "102"]);
    await s.store("103");
    assert.deepEqual(s.shown(), ["101", "102", "103"]);
    // 浏览器中保存的索引也是完整的：下次打开边栏用它。
    assert.deepEqual((await s.index.load(s.id))?.materials.map((m) => m.post_id).sort(), ["101", "102", "103"]);
    assert.ok(s.root.file("materials/x/103/meta.json") != null);
    assert.equal(backup.file("materials/x/103/meta.json") ?? null, null);
    assert.ok((await s.stamps.get(s.id)!.get("materials/x/103/meta.json")) !== undefined);
    (s.root.file("materials/x/103/meta.json") as unknown as MemoryFileHandle).lastModified += 500;
    await s.host.scan();
    assert.deepEqual(s.host.state.changes.map((c) => c.path), ["materials/x/103/meta.json"]);
  });
}

test("没有切换成功之后再选一次备份：照常换过去，不把备份里的文件报成被改动", async () => {
  const s = await setup();
  const backup = copy(s.root, new Dir("backup")) as Dir;
  s.broken.set = CURRENT_KEY;
  await s.host.choose(backup as never);
  s.broken.set = "";
  await settle();
  // 失败之后原来的文件夹又写了文件，有了新的修改时间记录。
  assert.deepEqual(await s.host.updateNote("101", { note: "新" }, { note: "" }), { ok: true });
  assert.deepEqual(await s.host.choose(backup as never), { ok: true, created: false });
  await settle();
  await s.host.scan();
  assert.equal(s.host.state.workspace?.name, "backup");
  assert.deepEqual(s.host.state.changes, []);
  assert.deepEqual(s.shown(), ["101", "102"]);
});

test("没有切换成功：正在进行的下载不中断，下载完照常更新状态", async () => {
  const s = await setup();
  let release = (): void => {};
  s.net.gate = new Promise((r) => (release = r));
  await s.store("104", [PHOTO]);
  assert.equal(s.net.started, 1);
  s.broken.set = CURRENT_KEY;
  await s.host.choose(copy(s.root, new Dir("backup")) as never);
  s.broken.set = "";
  release();
  await s.host.mediaQueue.idle();
  await settle();
  assert.equal(s.net.started, 1);
  assert.equal(s.host.state.materials.index?.materials.find((m) => m.post_id === "104")?.media[0]?.status, "downloaded");
});

test("换过去之后读设置缓存出错：算切换成功", async () => {
  const s = await setup();
  const backup = copy(s.root, new Dir("backup")) as Dir;
  s.broken.once = SETTINGS_CACHE_KEY;
  assert.deepEqual(await s.host.choose(backup as never), { ok: true, created: false });
  assert.equal(s.broken.once, "");
  assert.equal(s.host.state.workspace?.name, "backup");
  await s.store("103");
  assert.ok(backup.file("materials/x/103/meta.json") != null);
  assert.deepEqual(s.shown(), ["101", "102", "103"]);
});
