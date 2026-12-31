// 索引的核对与重建、分批扫描、窗口之间的通知、边栏中的删除与下载。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../../../tests/helpers/memory_fs.ts";
import type { MaterialProgress, SaveMaterialTask } from "../messaging/save_requests.ts";
import type { PanelMessage } from "../messaging/panel_channel.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { USER_MEDIA_KEY, createHost, memoryMaterialIndexStore, type Host, type HostDeps } from "./host.ts";
import { INDEX_FORMAT } from "./material_index.ts";
import { mediaPostId } from "./material_format.ts";
import type { LockManagerLike } from "./write_lock.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";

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

const PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/A.jpg", variants: [] };
const VIDEO = { type: "video", url: "https://pbs.twimg.com/v.jpg", variants: [{ url: "https://video.twimg.com/v.mp4", content_type: "video/mp4", bitrate: 1 }] };
const META = (id: string): string => `materials/x/${id}/meta.json`;
const NOTE = (id: string): string => `materials/x/${id}/note.json`;

function save(id: string, media: unknown[] = [], patch: Partial<SaveMaterialTask> = {}): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-21T08:00:00.000Z",
    post: {
      id, text: `text ${id}`, lang: "en", created_at: "2026-12-18T15:30:00.000Z",
      author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
      conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media: media as never,
    },
    translation: null,
    download: false,
    ...patch,
  };
}

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.fail("等待超时");
}

/** 第一个申请的拿到锁，之后的一直等。 */
function firstOnly(): LockManagerLike {
  const taken = new Set<string>();
  return {
    request: (name, options, callback) => {
      if (!taken.has(name)) {
        taken.add(name);
        return Promise.resolve(callback({ name }));
      }
      return options.ifAvailable ? Promise.resolve(callback(null)) : new Promise(() => {});
    },
  };
}

const okFetch = async () => ({ ok: true, status: 200, headers: { get: () => "4" }, body: new ReadableStream<Uint8Array>({ start: (c) => { c.enqueue(new Uint8Array(4)); c.close(); } }) });

async function setup(patch: Partial<HostDeps> = {}) {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = memoryStampStore();
  const store = memoryMaterialIndexStore();
  const notices: MaterialProgress[] = [];
  const messages: PanelMessage[] = [];
  const peers: Host[] = [];
  const deps = {
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: () => stamps,
    locks: { request: (name: string, _o: unknown, callback: (lock: unknown) => unknown) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-21T08:01:00.000Z"),
    confirm: () => true,
    notifySaved: () => {},
    notifyTab: (_tab: number, m: MaterialProgress) => notices.push(m),
    notifyPanels: (m: PanelMessage) => {
      messages.push(m);
      for (const p of peers) void p.onPanelMessage(structuredClone(m));
    },
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: store,
    sleep: async () => {},
    fetch: okFetch,
    ...patch,
  } as unknown as HostDeps;
  const open = (more: Partial<HostDeps> = {}): Host => createHost({ ...deps, ...more });
  const host = open();
  const root = new Dir("ws");
  await host.choose(root as never);
  await until(() => host.state.materials.index !== null);
  await host.scan();
  const id = host.state.workspace!.workspace_id;
  const add = async (task: SaveMaterialTask, tab: number | null = null): Promise<void> => {
    await enqueueTask(queue, task, { workspace_id: id, tab_id: tab, now: new Date() });
  };
  const saved = async (postId: string, media: unknown[] = []): Promise<void> => {
    await add(save(postId, media));
    await host.drain();
    await until(() => entry(host, postId) !== undefined);
    await until(async () => !(await store.stale(id)).includes(postId));
    await host.mediaQueue.idle();
  };
  return { kv, queue, stamps, store, notices, messages, peers, open, host, root, id, add, saved };
}

/** 收藏 count 条，帖子 ID 从 100 起（待写队列一次最多 200 条）。 */
async function many(s: Awaited<ReturnType<typeof setup>>, count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    await s.add(save(String(100 + i)));
    if (i % 100 === 99 || i === count - 1) await s.host.drain();
  }
  await until(() => s.host.state.materials.index!.materials.length === count);
}

const entry = (host: Host, id: string) => host.state.materials.index?.materials.find((m) => m.post_id === id);
const ids = (host: Host) => host.state.materials.index!.materials.map((m) => m.post_id).sort();

/** 记下读过哪些素材目录中的文件。 */
async function reads(job: () => Promise<unknown>): Promise<number> {
  const original = MemoryFileHandle.prototype.getFile;
  let count = 0;
  MemoryFileHandle.prototype.getFile = async function () {
    if (this.name === "meta.json") count += 1;
    return original.call(this);
  };
  try {
    await job();
  } finally {
    MemoryFileHandle.prototype.getFile = original;
  }
  return count;
}

const slowReads = async (job: () => Promise<unknown>): Promise<void> => {
  const original = MemoryFileHandle.prototype.getFile;
  MemoryFileHandle.prototype.getFile = async function () {
    await new Promise((r) => setTimeout(r, 1));
    return original.call(this);
  };
  try {
    await job();
  } finally {
    MemoryFileHandle.prototype.getFile = original;
  }
};

test("有索引时打开边栏：只核对目录名，不读已有的素材；格式变了才重建", async () => {
  const s = await setup();
  for (const id of ["1", "2", "3"]) await s.saved(id);
  s.stamps.map.clear(); // 外部改动扫描不计入
  const again = s.open();
  assert.equal(await reads(async () => {
    await again.start();
    await until(() => again.state.lock === "held");
    await again.scan();
  }), 0);
  assert.deepEqual(ids(again), ["1", "2", "3"]);

  const index = (await s.store.load(s.id))!;
  await s.store.replace({ ...index, format: INDEX_FORMAT - 1 });
  assert.equal(await s.store.load(s.id), undefined);
  const third = s.open();
  await third.start();
  await until(async () => (await s.store.load(s.id)) !== undefined);
  assert.deepEqual(ids(third), ["1", "2", "3"]);
});

test("按条读：只给要查的几条", async () => {
  const s = await setup();
  for (const id of ["1", "2", "3"]) await s.saved(id);
  assert.deepEqual((await s.store.read(s.id, ["2", "9"])).entries.map((e) => e.post_id), ["2"]);
});

test("文件写完、索引还没更新时关闭边栏：下次打开重新读这条", async () => {
  const s = await setup();
  await s.saved("1");
  // 只写了文件：记录了修改时间，外部改动扫描发现不了。
  await s.store.markStale(s.id, "1");
  const file = await s.root.externalWrite(NOTE("1"), JSON.stringify({ translation: null, tags: ["新"], note: "" }));
  s.stamps.map.set(NOTE("1"), { lastModified: file.lastModified, size: (await file.getFile()).size });
  const again = s.open();
  await again.start();
  await until(() => entry(again, "1")?.tags[0] === "新");
  await until(async () => (await s.store.stale(s.id)).length === 0);
});

test("写到一半时更新索引：不去掉“要重新读”的标记，写完没更新索引就关闭也能补上", async () => {
  const s = await setup();
  await s.saved("1");
  // 第一次编辑的索引更新停住，第二次的排在它后面；第三次编辑停在“已记标记、文件还没写”时才放行，
  // 于是第二次的索引更新从头到尾都在第三次写入期间。
  const { markStale, patch } = s.store;
  const gate = () => {
    let open = (): void => {};
    return { passed: new Promise<void>((r) => (open = r)), open: () => open() };
  };
  const [patching, writing] = [gate(), gate()];
  let [marks, patches] = [0, 0];
  s.store.markStale = async (...args) => {
    await markStale(...args);
    if (++marks === 3) await writing.passed;
  };
  s.store.patch = async (...args) => {
    if (++patches === 1) await patching.passed;
    await patch(...args);
  };
  // 连续编辑：每次的编辑基线是上一次的结果，否则后两次会按冲突处理。
  const edits = [[], ["甲"], ["乙"]].map((base, i) => s.host.updateNote("1", { tags: [["甲", "乙", "丙"][i]!] }, { tags: base }));
  await until(() => marks === 3 && patches === 1);
  patching.open();
  assert.deepEqual(await Promise.all(edits.slice(0, 2)), [{ ok: true }, { ok: true }]);
  assert.deepEqual(await s.store.stale(s.id), ["1"], "第三次写入还在进行");
  // 写完之后、更新索引之前关闭：索引不再更新。
  s.store.patch = async () => {};
  writing.open();
  await edits[2];
  assert.deepEqual((await s.store.load(s.id))!.materials[0]!.tags, ["乙"]);
  s.store.patch = patch;
  s.store.markStale = markStale;
  const again = s.open();
  await again.start();
  await until(() => entry(again, "1")?.tags[0] === "丙");
  await until(async () => (await s.store.stale(s.id)).length === 0);
});

test("没有删成：取消的下载不在队列里，点“下载”继续", async () => {
  let started = 0;
  let release = false;
  const slow: HostDeps["fetch"] = async (url, init) => {
    started += 1;
    if (release) return okFetch() as never;
    return { ok: true, status: 200, headers: { get: () => "100" }, body: new ReadableStream<Uint8Array>({ start: (c) => init.signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError"))) }) } as never;
  };
  const s = await setup({ fetch: slow });
  await s.add(save("7", [PHOTO, VIDEO], { download: true }));
  await s.host.drain();
  await until(() => started === 1);
  assert.deepEqual([s.host.mediaJob("7", 0), s.host.mediaJob("7", 1)], ["active", "waiting"]);
  // 文件被外部改坏：删除被拒绝，但下载已经取消。
  const good = s.root.file(META("7"))!.content;
  await s.root.externalWrite(META("7"), "{");
  assert.equal((await s.host.deleteMaterial("7")).ok, false);
  assert.deepEqual([s.host.mediaJob("7", 0), s.host.mediaJob("7", 1)], [null, null]);
  await s.root.externalWrite(META("7"), good);
  await s.host.acceptChange(META("7"));
  assert.deepEqual(entry(s.host, "7")!.media.map((m) => m.status), ["pending", "pending"]);
  release = true;
  assert.deepEqual(await s.host.downloadMaterial("7"), { ok: true });
  await s.host.mediaQueue.idle();
  assert.deepEqual(entry(s.host, "7")!.media.map((m) => m.exists), [true, true]);
});

test("重建期间编辑、删除过的以最新的为准；同时要求两次重建只做一次", async () => {
  const s = await setup();
  await many(s, 600);
  await slowReads(async () => {
    const first = s.host.rebuildIndex();
    assert.equal(s.host.rebuildIndex(), first);
    // 100、101 在第一批里已经读过。
    await until(() => (s.host.state.materials.rebuilding?.done ?? 0) > 2);
    assert.deepEqual(await s.host.updateNote("100", { tags: ["重建中"] }), { ok: true });
    assert.deepEqual(await s.host.deleteMaterial("101"), { ok: true });
    assert.notEqual(s.host.state.materials.rebuilding, null, "编辑与删除没有等重建做完");
    assert.equal(await first, true);
  });
  assert.deepEqual(entry(s.host, "100")!.tags, ["重建中"]);
  assert.equal(entry(s.host, "101"), undefined);
  assert.equal(s.host.state.materials.index!.materials.length, 599);
  assert.deepEqual((await s.store.load(s.id))!.materials, s.host.state.materials.index!.materials);
  assert.equal(s.host.state.materials.rebuilding, null);
});

test("重建到一半文件夹不见了：保留原来的索引，回来后可以再建", async () => {
  const s = await setup();
  await many(s, 200);
  await slowReads(async () => {
    const rebuilding = s.host.rebuildIndex();
    await until(() => (s.host.state.materials.rebuilding?.done ?? 0) > 2);
    s.root.gone = true;
    assert.equal(await rebuilding, false);
  });
  assert.equal(s.host.state.paused?.kind, "folder");
  assert.equal(s.host.state.materials.index!.materials.length, 200);
  assert.equal((await s.store.load(s.id))!.materials.length, 200);
  s.root.gone = false;
  await s.host.resume();
  assert.equal(s.host.state.materials.index!.materials.length, 200);
  assert.equal(await s.host.rebuildIndex(), true);
});

test("第一次重建：先显示已读出的部分；没建成时不留下半份索引", async () => {
  const s = await setup();
  await many(s, 200);
  await s.host.clearIndex();
  await slowReads(async () => {
    const rebuilding = s.host.rebuildIndex();
    await until(() => s.host.state.materials.index !== null);
    const shown = s.host.state.materials.index!.materials.length;
    assert.ok(shown > 0 && shown < 200, String(shown));
    assert.equal(await s.store.load(s.id), undefined);
    s.root.gone = true;
    assert.equal(await rebuilding, false);
  });
  assert.equal(s.host.state.materials.index, null);
  s.root.gone = false;
  await s.host.resume();
  assert.equal(s.host.state.materials.index!.materials.length, 200, "恢复后自动重建");
});

test("外部改动扫描：改动的素材重新读一次；上一次没做完时不再开始；点“知道了”后也重读", async () => {
  const s = await setup();
  await s.saved("1");
  s.root.file(META("1"))!.externalEdit(s.root.file(META("1"))!.content.replace("text 1", "changed"));
  const scanning = s.host.scan();
  assert.equal(s.host.scan(), scanning);
  await scanning;
  assert.deepEqual(s.host.state.changes, [{ path: META("1"), change: "modified" }]);
  assert.equal(entry(s.host, "1")!.text, "changed");
  // 同一次改动再扫描时不重复读（扫描本身看一次修改时间）。
  assert.equal(await reads(() => s.host.scan()), 1);
  assert.equal(s.host.state.changes.length, 1);

  await s.root.externalWrite(NOTE("1"), JSON.stringify({ translation: null, tags: [], note: "外部写的" }));
  await s.host.acceptChange(META("1"));
  assert.deepEqual(s.host.state.changes, []);
  assert.equal(entry(s.host, "1")!.note, "外部写的");
});

test("扫描期间扩展自己写的文件不算外部改动", async () => {
  const s = await setup();
  await many(s, 600);
  await s.host.updateNote("249", { note: "一" });
  await slowReads(async () => {
    const scanning = s.host.scan();
    await s.host.updateNote("249", { note: "二" });
    await scanning;
  });
  assert.deepEqual(s.host.state.changes, []);
});

test("两个窗口：写入的边栏收藏、编辑、删除后，只读的边栏跟着更新；队列条数也更新", async () => {
  const s = await setup({ locks: firstOnly() });
  const reader = s.open();
  await reader.start();
  await until(() => reader.state.lock === "waiting");
  s.peers.push(reader);
  await s.add(save("1"));
  await reader.refreshQueue();
  assert.equal(reader.state.queue.count, 1);
  await s.host.drain();
  await until(() => entry(reader, "1") !== undefined && reader.state.queue.count === 0);
  await s.host.updateNote("1", { tags: ["a"] });
  await until(() => entry(reader, "1")!.tags[0] === "a");
  await s.host.deleteMaterial("1");
  await until(() => entry(reader, "1") === undefined);
  const sent = s.messages.length;
  await reader.refreshQueue();
  await reader.onPanelMessage({ workspace_id: "别的", kind: "index", post_ids: [] });
  assert.equal(await reader.rebuildIndex(), false, "只读的边栏不重建：索引是各窗口共用的");
  assert.equal(s.messages.length, sent, "只读的边栏不发通知");
  assert.ok(s.messages.every((m) => Object.keys(m).sort().join() === "kind,post_ids,workspace_id"));
});

test("删除正在下载的素材：先中止，没有留下文件，标记与修改时间记录都清掉", async () => {
  let started = 0;
  const hanging: HostDeps["fetch"] = async (_url, { signal }) => {
    started += 1;
    return {
      ok: true, status: 200, headers: { get: () => "100" },
      body: new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new Uint8Array(4));
          signal.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
        },
      }),
    };
  };
  const s = await setup({ fetch: hanging });
  await s.add(save("7", [PHOTO, VIDEO], { download: true }), 9);
  await s.add(save("8", [PHOTO], { download: true }));
  await s.host.drain();
  await until(() => started === 1 && s.root.paths().some((p) => p.startsWith("media/")));
  assert.equal((s.kv.get(USER_MEDIA_KEY) as string[]).length >= 2, true);
  assert.deepEqual(await s.host.deleteMaterial("7"), { ok: true });
  assert.deepEqual(s.root.paths().filter((p) => mediaPostId(p) === "7" || p.includes("/7/")), []);
  assert.deepEqual([...s.stamps.map.keys()].filter((p) => mediaPostId(p) === "7" || p.includes("/7/")), []);
  assert.deepEqual((s.kv.get(USER_MEDIA_KEY) as string[]).filter((k) => k.includes("|7|")), []);
  assert.deepEqual(s.notices.at(-1), { type: "material_progress", post_id: "7", state: "discarded" });
  await until(() => started === 2); // 其他素材的下载继续
  assert.equal(s.host.mediaQueue.active?.post_id, "8");
  s.host.stopDownloads();
});

test("有搁置的任务时不删除，说明先处理；处理后可以删除", async () => {
  const s = await setup();
  await s.saved("1");
  s.root.file(META("1"))!.externalEdit("{broken");
  await s.add(save("1"));
  await s.host.drain();
  assert.equal(s.host.state.held.length, 1);
  const refused = await s.host.deleteMaterial("1");
  assert.ok(!refused.ok && refused.code === "conflict" && refused.reason.includes("先在上方处理没有保存的任务"));
  assert.ok(s.root.file(META("1")));
});

test("还在排队的收藏先写完再删除，删除后不会又出现", async () => {
  const s = await setup();
  await s.saved("1");
  await s.add(save("1", [], { translation: { text: "译", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-21T07:59:00.000Z" } }));
  assert.deepEqual(await s.host.deleteMaterial("1"), { ok: true });
  await s.host.drain();
  assert.equal(s.root.file(META("1")), undefined);
});

test("删除：目录里用户自己放的文件保留；素材不存在时说明", async () => {
  const s = await setup();
  await s.saved("1");
  await s.root.externalWrite("materials/x/1/mine.txt", "我的");
  await s.root.externalWrite("materials/x/1/note.json.crswap", "");
  assert.deepEqual(await s.host.deleteMaterial("1"), { ok: true });
  assert.deepEqual(s.root.paths().filter((p) => p.startsWith("materials/")), ["materials/x/1/mine.txt"]);
  for (const id of ["1", "../x"]) {
    const missing = await s.host.deleteMaterial(id);
    assert.equal(!missing.ok && missing.code, "missing");
  }
});

test("删除、编辑时授权或文件夹有问题：暂停，说明原因，文件不动", async () => {
  const s = await setup();
  await s.saved("1");
  s.root.gone = true;
  for (const result of [await s.host.updateNote("1", { note: "x" }), await s.host.deleteMaterial("1"), await s.host.downloadMaterial("1")]) assert.equal(!result.ok && result.code, "environment");
  assert.equal(s.host.state.paused?.kind, "folder");
  s.root.gone = false;
  assert.ok(entry(s.host, "1"), "索引里还在");
  assert.ok(s.root.file(META("1")));
});

test("边栏中下载：视频按主动下载；失败的可以重试；外部改动过的不覆盖", async () => {
  let fail = true;
  const s = await setup({ fetch: (async () => (fail ? { ok: false, status: 404, headers: { get: () => null }, body: null } : okFetch())) as HostDeps["fetch"] });
  await s.saved("1", [PHOTO, VIDEO]);
  await until(() => entry(s.host, "1")!.media[0]!.status === "failed");
  assert.equal(entry(s.host, "1")!.media[1]!.status, "on_demand");
  fail = false;
  assert.deepEqual(await s.host.downloadMaterial("1"), { ok: true });
  await until(() => entry(s.host, "1")!.media.every((m) => m.exists && m.status === "downloaded"));
  await s.host.mediaQueue.idle();
  assert.deepEqual(s.kv.get(USER_MEDIA_KEY), []);

  await s.saved("2", [VIDEO]);
  const file = s.root.file(META("2"))!;
  file.externalEdit(file.content + " ");
  const refused = await s.host.downloadMaterial("2");
  assert.equal(!refused.ok && refused.code, "conflict");
});

test("网页提示：一图一视频、只有视频、重复收藏；重放同一个任务不算重复收藏", async () => {
  const s = await setup();
  const first = save("1", [PHOTO, VIDEO]);
  await s.add(first, 9);
  await s.host.drain();
  await until(() => s.notices.some((n) => n.state === "media" && n.done === 1));
  const last = s.notices.at(-1)!;
  assert.ok(last.state === "media" && last.total === 1 && last.videos === 1);
  await s.add(save("2", [VIDEO]), 9);
  await s.host.drain();
  await until(() => s.notices.some((n) => n.post_id === "2" && n.state === "media" && n.total === 0 && n.videos === 1));

  const unchanged = async (task: SaveMaterialTask): Promise<boolean> => {
    s.notices.length = 0;
    await s.add({ ...task, task_id: crypto.randomUUID() }, 9);
    await s.host.drain();
    await until(() => s.notices.length === 2);
    const n = s.notices[0]!;
    return n.state === "saved" && n.unchanged;
  };
  assert.equal(await unchanged(first), false, "已落盘、未确认的任务重放");
  assert.equal(await unchanged(save("1", [PHOTO, VIDEO], { created_at: "2026-12-21T09:00:00.000Z" })), true);
});

test("媒体进度说明视频有没有下载：存好后没有下载；点了下载、正在下载时不算；失败后又算", async () => {
  let ok = false;
  const s = await setup({ fetch: async () => (ok ? okFetch() : { ok: false, status: 404, headers: { get: () => null }, body: null }) });
  const flags = () => s.notices.flatMap((n) => (n.state === "media" ? [[n.video_missing, n.gif_missing]] : []));
  const run = async (task: SaveMaterialTask) => {
    s.notices.length = 0;
    await s.add(task, 9);
    await s.host.drain();
    await until(() => s.notices.some((n) => n.state === "media" && n.done + n.failed === n.total));
    await s.host.mediaQueue.idle();
  };
  await run(save("1", [VIDEO]));
  assert.deepEqual(flags(), [[true, false]]);
  await run(save("1", [VIDEO], { download: true }));
  assert.deepEqual(flags()[0], [false, false], "开始下载时就通知一次");
  assert.deepEqual(flags().at(-1), [true, false], "下载失败");
  // 失败的视频再点一次“存素材”不重新下载，仍写明没有下载。
  await run(save("1", [VIDEO], { created_at: "2026-12-21T09:00:00.000Z" }));
  const again = s.notices.at(-1)!;
  assert.ok(again.state === "media" && again.total === 0 && again.videos === 1 && again.video_missing);
  ok = true;
  await run(save("1", [VIDEO], { download: true }));
  assert.deepEqual(flags().at(-1), [false, false]);
});

test("媒体文件名中的帖子 ID", () => {
  assert.equal(mediaPostId("media/images/2026-12/20261220_example_1870000000000000001_1.jpg"), "1870000000000000001");
  assert.equal(mediaPostId("media/videos/2026-12/20261220_a_1_2_3_12.mp4"), "3");
  assert.equal(mediaPostId("media/gifs/2026-12/20261220_55_2.mp4"), "55");
  for (const bad of ["media/images/2026-12/x.jpg", "materials/x/1/meta.json", "media/images/../20261220_1_1.jpg", "media/other/2026-12/20261220_1_1.jpg"]) assert.equal(mediaPostId(bad), null);
});
