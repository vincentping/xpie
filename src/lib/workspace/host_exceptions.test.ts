// host 中的设置、告诉网页“没有写入”、媒体状态冲突、暂停时的媒体、.crswap 清理。
// 写入异常的规则本身由 tests/acceptance/write_exceptions.test.ts 检查，这里只测那里没有覆盖的。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../../../tests/helpers/memory_fs.ts";
import { memoryStampStore, type StampStore } from "./file_stamps.ts";
import { readMissed, recordMissed } from "./missed_interactions.ts";
import { createHost, folderKey, memoryMaterialIndexStore, type HostDeps } from "./host.ts";
import { SETTINGS_CACHE_KEY, type CachedSettings } from "./settings.ts";
import { memoryWritingStore } from "./swap_cleanup.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";
import type { FetchLike } from "./media_download.ts";
import type { MaterialProgress, SaveMaterialTask } from "../messaging/save_requests.ts";

class Dir extends MemoryDir {
  permission: PermissionState = "granted";
  async queryPermission(): Promise<PermissionState> {
    return this.permission;
  }
  async requestPermission(): Promise<PermissionState> {
    return (this.permission = "granted");
  }
}

const PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/A.jpg", variants: [] };
const VIDEO = {
  type: "video",
  url: "https://pbs.twimg.com/v.jpg",
  variants: [
    { url: "https://video.twimg.com/low.mp4", content_type: "video/mp4", bitrate: 1_000_000 },
    { url: "https://video.twimg.com/high.mp4", content_type: "video/mp4", bitrate: 9_000_000 },
  ],
};

function save(id: string, media: unknown[] = [], download = false): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-20T08:00:00.000Z",
    post: {
      id,
      text: "text",
      lang: "en",
      created_at: "2026-12-18T15:30:00.000Z",
      author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test" },
      conversation_id: id,
      in_reply_to_post_id: null,
      quoted_post_id: null,
      media: media as never,
    },
    translation: null,
    download,
  };
}

const body = (size = 4): FetchLike => async () => ({
  ok: true,
  status: 200,
  headers: { get: (name) => (name === "content-length" ? String(size) : null) },
  body: new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array(4)); c.close(); } }),
});

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !condition(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(condition(), "等待超时");
}

async function setup(options: { fetch?: FetchLike; before?: (root: Dir) => Promise<void> } = {}) {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = new Map<string, StampStore>();
  const writing = memoryWritingStore();
  const notices: MaterialProgress[] = [];
  const events: string[] = [];
  const net = { fetch: options.fetch ?? body(), urls: [] as string[] };
  const deps: HostDeps = {
    kv: { get: async <T>(k: string) => kv.get(k) as T | undefined, set: async (k, v) => void kv.set(k, structuredClone(v instanceof Object && "handle" in v ? { ...v, handle: null } : v)) },
    queue,
    stamps: (id) => stamps.get(id) ?? stamps.set(id, memoryStampStore()).get(id)!,
    locks: { request: (name, _options, callback) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-20T08:01:00.000Z"),
    confirm: async () => true,
    notifySaved: () => {},
    notifyTab: (_tab, message) => notices.push(message),
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    fetch: (url, init) => {
      net.urls.push(url);
      return net.fetch(url, init);
    },
    materialIndex: memoryMaterialIndexStore(),
    sleep: async () => {},
    writing: () => writing,
    diagnose: (code) => void events.push(code),
  };
  const host = createHost(deps);
  const root = new Dir("ws");
  await options.before?.(root);
  // 上次选的就是这个文件夹：不然会当作换了文件夹，清掉记录。
  const before = root.file("workspace.json");
  if (before !== null && before !== undefined) kv.set(folderKey((JSON.parse(before.content) as { workspace_id: string }).workspace_id), root);
  if (options.before !== undefined) for (const p of root.paths().filter((x) => x.endsWith(".crswap"))) await writing.add(p.replace(/\.crswap$/, ""));
  await host.choose(root);
  await until(() => host.state.materials.index !== null);
  await host.drain();
  const id = host.state.workspace!.workspace_id;
  const add = async (task: SaveMaterialTask, workspace = id): Promise<string> => {
    await enqueueTask(queue, task, { workspace_id: workspace, tab_id: 9, now: new Date() });
    return task.task_id;
  };
  return { host, root, kv, queue, add, notices, events, net, writing, id, cached: () => kv.get(SETTINGS_CACHE_KEY) as CachedSettings | undefined };
}

const META = (id: string) => `materials/x/${id}/meta.json`;
const statuses = (root: Dir, id: string): string[] => (JSON.parse(root.file(META(id))!.content) as { media: Array<{ status: string }> }).media.map((m) => m.status);

test("修改设置：写进 workspace.json、立即生效、更新缓存；不算外部改动", async () => {
  const s = await setup();
  assert.deepEqual(s.cached()?.settings.video_quality, "highest");
  assert.deepEqual(await s.host.updateSettings({ video_quality: "balanced" }), { ok: true });
  const saved = JSON.parse(s.root.file("workspace.json")!.content);
  assert.equal(saved.workspace_id, s.id);
  assert.deepEqual(saved.settings, { video_quality: "balanced" });
  assert.equal(s.host.state.settings.video_quality, "balanced");
  assert.deepEqual([s.cached()?.workspace_id, s.cached()?.settings.video_quality], [s.id, "balanced"]);
  await s.host.scan();
  assert.deepEqual(s.host.state.changes, []);
});

test("修改设置：文件被外部改动时，合规就在最新内容上改，不合规不写并说明", async () => {
  const s = await setup();
  await s.host.updateSettings({ theme: "dark" });
  const file = s.root.file("workspace.json")!;
  file.externalEdit(JSON.stringify({ ...JSON.parse(file.content), mine: 1, settings: { theme: "light", gif_auto_limit_mb: 20 } }));
  assert.deepEqual(await s.host.updateSettings({ show_marks: false }), { ok: true });
  const saved = JSON.parse(file.content);
  assert.deepEqual([saved.mine, saved.settings], [1, { theme: "light", gif_auto_limit_mb: 20, show_marks: false }]);

  file.externalEdit("{ broken");
  const result = await s.host.updateSettings({ show_marks: true });
  assert.equal(result.ok, false);
  assert.equal(file.content, "{ broken");
  assert.ok(s.events.includes("settings_failed"));
});

test("修改设置：值不合规不写；没有持锁不写", async () => {
  const s = await setup();
  const before = s.root.file("workspace.json")!.content;
  assert.equal((await s.host.updateSettings({ gif_auto_limit_mb: 1000 })).ok, false);
  s.host.state.lock = "waiting";
  assert.equal((await s.host.updateSettings({ theme: "dark" })).ok, false);
  assert.equal(s.root.file("workspace.json")!.content, before);
});

test("切换工作空间：换用新工作空间的设置与缓存", async () => {
  const s = await setup();
  await s.host.updateSettings({ video_quality: "balanced" });
  await s.host.choose(new Dir("ws2"));
  await until(() => s.cached()?.workspace_id !== s.id);
  assert.equal(s.host.state.settings.video_quality, "highest");
  assert.equal(s.cached()?.settings.video_quality, "highest");
});

test("自动下载视频：打开时与图片一样下载，用设置的画质；超过 100 MB 改为 on_demand", async () => {
  const s = await setup();
  await s.add(save("1", [VIDEO]));
  await s.host.drain();
  await s.host.mediaQueue.idle();
  assert.deepEqual([statuses(s.root, "1"), s.net.urls], [["on_demand"], []], "默认不下载");

  await s.host.updateSettings({ auto_download_video: true, video_quality: "balanced" });
  await s.add(save("2", [PHOTO, VIDEO]));
  await s.host.drain();
  await until(() => statuses(s.root, "2").every((x) => x === "downloaded"));
  assert.deepEqual(s.net.urls.slice(1), ["https://video.twimg.com/low.mp4"]);

  s.net.fetch = body(101 * 1024 * 1024);
  await s.add(save("3", [VIDEO]));
  await s.host.drain();
  await until(() => s.events.includes("media_too_large") && statuses(s.root, "3")[0] === "on_demand");
});

test("搁置：告诉网页一次“没有写入”（等待它的任务也是），不带原因与路径；放弃后“已放弃”，等待的任务继续", async () => {
  const s = await setup();
  await s.root.externalWrite(META("5"), "{ broken");
  const first = await s.add(save("5"));
  const second = await s.add(save("5"));
  await s.host.drain();
  await s.host.resume();
  assert.deepEqual(s.notices, [
    { type: "material_progress", post_id: "5", state: "held" },
    { type: "material_progress", post_id: "5", state: "held" },
  ]);
  assert.deepEqual(s.host.state.held.map((h) => [h.task_id, h.path, h.waiting]), [[first, META("5"), 1]]);

  s.notices.length = 0;
  await s.host.discardTask(first);
  assert.deepEqual(s.notices[0], { type: "material_progress", post_id: "5", state: "discarded" });
  assert.deepEqual(s.host.state.held.map((h) => h.task_id), [second], "文件仍无法识别：接着搁置");
  assert.equal(s.root.file(META("5"))!.content, "{ broken", "放弃与搁置都不写文件");
  assert.ok(["task_held", "task_discarded"].every((c) => s.events.includes(c as never)));
});

test("放弃属于其他工作空间的任务：可以逐条", async () => {
  const s = await setup();
  const a = await s.add(save("6"), "11111111-1111-4111-8111-111111111111");
  const b = await s.add(save("7"), "11111111-1111-4111-8111-111111111111");
  await s.host.resume();
  await s.host.discardForeign([a]);
  assert.deepEqual(s.host.state.foreign.map((f) => f.task_id), [b]);
  assert.deepEqual(s.notices.map((n) => [n.post_id, n.state]), [["6", "discarded"]]);
  await s.host.discardForeign();
  assert.deepEqual(s.host.state.foreign, []);
  assert.ok(!s.root.paths().some((p) => p.startsWith("materials/")));
});

test("文件夹不见时点“重试”：不把文件当成已删除，仍是搁置", async () => {
  const s = await setup();
  await s.add(save("8"));
  await s.host.drain();
  await until(() => s.host.state.materials.index!.materials.length === 1);
  s.root.file(META("8"))!.externalEdit("{ broken");
  const id = await s.add(save("8"));
  await s.host.drain();
  assert.equal(s.host.state.held.length, 1);
  const workspace = s.root.children.get("workspace.json")!;
  s.root.children.delete("workspace.json");
  await s.host.retryTask(id);
  assert.equal(s.host.state.paused?.kind, "folder");
  assert.deepEqual(s.host.state.held.map((h) => h.task_id), [id]);
  s.root.children.set("workspace.json", workspace);
  await s.host.resume();
  assert.equal(s.host.state.paused, null);
  assert.deepEqual(s.host.state.held.map((h) => h.task_id), [id], "暂停解除不重试搁置的任务");
});

test("媒体状态写入冲突：不覆盖，媒体文件保留，列入外部改动，不算搁置", async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>((r) => (release = r));
  const s = await setup({ fetch: async (url, init) => (await gate, body()(url, init)) });
  await s.add(save("9", [PHOTO]));
  await s.host.drain();
  await until(() => s.host.state.materials.download !== null);
  const file = s.root.file(META("9"))!;
  const edited = file.content.replace('"text": "text"', '"text": "改过"');
  assert.notEqual(edited, file.content);
  file.externalEdit(edited);
  release();
  await until(() => s.events.includes("media_status_conflict"));
  await s.host.mediaQueue.idle();
  assert.equal(file.content, edited);
  assert.ok(s.root.paths().some((p) => p.startsWith("media/images/")));
  assert.deepEqual(s.host.state.changes, [{ path: META("9"), change: "modified" }]);
  assert.deepEqual([s.host.state.held, s.host.state.paused], [[], null]);
});

test("下载媒体时磁盘已满：暂停，媒体仍是待下载；解除后按主动下载重新下载", async () => {
  const s = await setup();
  const original = MemoryFileHandle.prototype.createWritable;
  MemoryFileHandle.prototype.createWritable = async function (this: MemoryFileHandle, options) {
    if (this.name.endsWith(".mp4")) throw new DOMException("x", "QuotaExceededError");
    return original.call(this, options);
  };
  try {
    await s.add(save("10", [VIDEO], true));
    await s.host.drain();
    await until(() => s.host.state.paused?.kind === "disk");
    await s.host.mediaQueue.idle();
  } finally {
    MemoryFileHandle.prototype.createWritable = original;
  }
  assert.deepEqual(statuses(s.root, "10"), ["pending"]);
  assert.equal((s.kv.get("media_user_requested") as string[]).length, 1, "“用户点了下载”的标记还在");
  await s.host.resume();
  await until(() => statuses(s.root, "10")[0] === "downloaded");
  assert.equal(s.host.state.paused, null);
});

test("拿到写入锁后清理上次留下的 .crswap，清空记录；没记录的不动", async () => {
  const s = await setup({
    before: async (root) => {
      await root.externalWrite("media/images/2026-12/20261220_a_1_1.jpg.crswap", "half");
      await root.externalWrite("workspace.json", JSON.stringify({ workspace_id: crypto.randomUUID(), schema_version: 1 }));
    },
  });
  assert.deepEqual(s.root.paths().filter((p) => p.endsWith(".crswap")), []);
  assert.deepEqual([...s.writing.set], []);
  await s.root.externalWrite("materials/x/1/meta.json.crswap", "别人的");
  await s.host.resume();
  assert.equal(s.root.file("materials/x/1/meta.json.crswap")?.content, "别人的");
});

test("选择文件夹没有成功：返回原因，原来的工作空间不变；磁盘已满后可以再选一次", async () => {
  const s = await setup();
  const denied = new Dir("denied");
  denied.permission = "prompt";
  assert.deepEqual(await s.host.choose(denied), { ok: false, code: "permission", detail: "" });

  const newer = new Dir("newer");
  await newer.externalWrite("workspace.json", JSON.stringify({ schema_version: 99, workspace_id: crypto.randomUUID() }));
  assert.deepEqual(await s.host.choose(newer), { ok: false, code: "too_new", detail: "99" });

  const broken = new Dir("broken");
  await broken.externalWrite("workspace.json", "{ broken");
  const invalid = await s.host.choose(broken);
  assert.equal(!invalid.ok && invalid.code, "invalid");

  const full = new Dir("full");
  const original = MemoryFileHandle.prototype.createWritable;
  MemoryFileHandle.prototype.createWritable = async () => {
    throw new DOMException("磁盘已满", "QuotaExceededError");
  };
  let result;
  try {
    result = await s.host.choose(full);
  } finally {
    MemoryFileHandle.prototype.createWritable = original;
  }
  assert.equal(!result.ok && result.code, "disk");
  assert.equal(s.host.state.workspace?.workspace_id, s.id);
  assert.equal(s.host.state.paused, null);
  assert.deepEqual(await s.host.choose(full), { ok: true, created: true });
  assert.equal(s.host.state.workspace?.name, "full");
});

test("只读的管理页不能更换文件夹：不写新文件夹，当前工作空间不变", async () => {
  const s = await setup();
  s.host.state.lock = "waiting";
  const other = new Dir("other");
  assert.deepEqual(await s.host.choose(other), { ok: false, code: "read_only", detail: "" });
  assert.deepEqual(other.paths(), []);
  assert.equal(s.host.state.workspace?.workspace_id, s.id);
  assert.equal((s.kv.get("current_workspace") as { workspace_id: string }).workspace_id, s.id);
});

test("新建工作空间的设置是空的，按默认值；选中已有的以其中的设置为准，不改文件", async () => {
  const s = await setup();
  await s.host.updateSettings({ theme: "dark" });
  const text = s.root.file("workspace.json")!.content;
  const fresh = new Dir("fresh");
  await s.host.choose(fresh);
  assert.deepEqual(JSON.parse(fresh.file("workspace.json")!.content).settings, {});
  assert.equal(s.host.state.settings.theme, "system");
  await s.host.choose(s.root);
  assert.equal(s.host.state.settings.theme, "dark");
  assert.equal(s.root.file("workspace.json")!.content, text);
});

test("初始化写的文件都有记录：之后被外部改动会列出，README.md 不会被覆盖", async () => {
  const s = await setup();
  s.root.file("README.md")!.externalEdit("用户改过");
  await s.host.scan();
  assert.deepEqual(s.host.state.changes, [{ path: "README.md", change: "modified" }]);
  assert.equal(s.root.file("README.md")!.content, "用户改过");
});

const GIF = { type: "animated_gif", url: "https://pbs.twimg.com/g.jpg", variants: [{ url: "https://video.twimg.com/g.mp4", content_type: "video/mp4", bitrate: 0 }] };
const lastMedia = (notices: MaterialProgress[]) => {
  const last = notices.filter((n) => n.state === "media").at(-1);
  assert.ok(last?.state === "media");
  return { done: last.done, total: last.total, too_large: last.too_large, failed: last.failed, note: last.note };
};
/** GIF 20 MB（超过默认的 10 MB），图片正常，fail.jpg 为 404。 */
const mixed: FetchLike = async (url, init) => {
  if (url.includes("fail")) return { ok: false, status: 404, headers: { get: () => null }, body: null };
  return url.includes("g.mp4") ? { ok: true, status: 200, headers: { get: () => String(20 * 1048576) }, body: new ReadableStream() } : body()(url, init);
};

test("媒体提示：前一个超限或失败的说明不被后一个盖掉，没有下载的不计入 n", async () => {
  const s = await setup({ fetch: mixed });
  await s.add(save("71", [GIF, { ...PHOTO, url: "https://pbs.twimg.com/media/fail.jpg" }, PHOTO]));
  await s.host.drain();
  await until(() => statuses(s.root, "71").join() === "on_demand,failed,downloaded");
  await s.host.mediaQueue.idle();
  assert.deepEqual(lastMedia(s.notices), { done: 1, total: 3, too_large: 1, failed: 1, note: null });
});

test("媒体提示：只有一个 GIF 超限、一个图片失败时给出完整说明", async () => {
  const s = await setup({ fetch: mixed });
  await s.add(save("72", [GIF]));
  await s.host.drain();
  await until(() => statuses(s.root, "72").join() === "on_demand");
  await s.host.mediaQueue.idle();
  assert.deepEqual(lastMedia(s.notices), { done: 0, total: 1, too_large: 1, failed: 0, note: "GIF 超过 10 MB，没有自动下载" });
  await s.add(save("73", [{ ...PHOTO, url: "https://pbs.twimg.com/media/fail.jpg" }]));
  await s.host.drain();
  await until(() => statuses(s.root, "73").join() === "failed");
  await s.host.mediaQueue.idle();
  assert.deepEqual(lastMedia(s.notices), { done: 0, total: 1, too_large: 0, failed: 1, note: "图片下载失败：HTTP 404" });
});

test("媒体提示：还在下载时再次收藏，前面超限的仍计入", async () => {
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  const s = await setup({ fetch: async (url, init) => { if (url.includes("A.jpg")) await gate; return mixed(url, init); } });
  await s.add(save("74", [GIF, PHOTO]));
  await s.host.drain();
  await until(() => statuses(s.root, "74")[0] === "on_demand" && s.net.urls.some((u) => u.includes("A.jpg")));
  await s.add(save("74", [GIF, PHOTO]));
  await s.host.drain();
  release();
  await until(() => statuses(s.root, "74").join() === "on_demand,downloaded");
  await s.host.mediaQueue.idle();
  assert.deepEqual(lastMedia(s.notices), { done: 1, total: 2, too_large: 1, failed: 0, note: null });
});

test("文件夹改名后在另一个窗口重新选中（ID 相同、句柄不同）：持锁的窗口换用新句柄，锁不变，继续写入", async () => {
  const s = await setup();
  const moved = new Dir("renamed");
  const json = s.root.file("workspace.json")!.content;
  const handle = await moved.getFileHandle("workspace.json", { create: true });
  const w = await handle.createWritable();
  await w.write(json);
  await w.close();
  Object.assign(s.root, { isSameEntry: async (other: unknown) => other === s.root });
  s.kv.set("current_workspace", { handle: moved, workspace_id: s.id, name: "renamed" });
  await s.add(save("75"));
  await s.host.resume();
  assert.equal(s.host.state.lock, "held");
  assert.equal(s.host.state.workspace!.name, "renamed");
  assert.ok(moved.file(META("75")));
  assert.equal(s.root.file(META("75")) ?? null, null);
});

test("放弃属于其他工作空间的任务：共用记录刚换成那个工作空间时不放弃", async () => {
  const s = await setup();
  await s.add(save("76"), "next");
  await s.host.refreshQueue();
  s.kv.set("current_workspace", { handle: new Dir("next"), workspace_id: "next", name: "next" });
  await s.host.discardForeign();
  assert.equal((await s.queue.list()).length, 1);
});

test("漏记的互动：打开边栏时读出；点“知道了”清掉；显示之后又漏了的，更新数字再请用户看", async () => {
  const s = await setup();
  const kv = { get: async <T>(k: string) => s.kv.get(k) as T | undefined, set: async (k: string, v: unknown) => void s.kv.set(k, v) };
  assert.equal(s.host.state.missed, null);
  await recordMissed(kv, s.id, new Date("2026-12-20T08:00:00.000Z"));
  await s.host.resume();
  assert.deepEqual(s.host.state.missed, { count: 1, since: "2026-12-20T08:00:00.000Z" });
  await recordMissed(kv, s.id, new Date("2026-12-20T09:00:00.000Z"));
  await s.host.dismissMissed();
  assert.equal((s.host.state.missed as { count: number } | null)?.count, 2);
  await s.host.dismissMissed();
  assert.equal(s.host.state.missed, null);
  assert.equal(await readMissed(kv, s.id), null);
});
