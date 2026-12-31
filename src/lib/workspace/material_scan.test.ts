// 从目录得到素材、未完成的保存、媒体是否存在；忽略 *.crswap；清空后可重建。
// 另有 host 级的流程测试：收藏 → 落盘 → 自动下载图片 → 索引；清空索引后从目录重建，结果一致。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { memoryStampStore, type StampStore } from "./file_stamps.ts";
import { formatMaterialJson, type MaterialPostInput } from "./material_format.ts";
import { executeSaveMaterial } from "./material_writer.ts";
import { scanMaterials } from "./material_scan.ts";
import { createHost, memoryMaterialIndexStore, type HostDeps } from "./host.ts";
import { appendPocLine } from "./poc_experiments.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";
import type { LockManagerLike } from "./write_lock.ts";
import type { FetchLike } from "./media_download.ts";
import type { MaterialProgress, SaveMaterialTask } from "../messaging/save_requests.ts";

const post = (id: string, patch: Partial<MaterialPostInput> = {}): MaterialPostInput => ({
  id,
  text: `text ${id}`,
  lang: "en",
  created_at: "2026-12-18T15:30:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
  conversation_id: id,
  in_reply_to_post_id: null,
  quoted_post_id: null,
  media: [],
  ...patch,
});
const PHOTO = { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [] };
const VIDEO = { type: "video", url: "https://pbs.twimg.com/v.jpg", variants: [{ url: "https://video.twimg.com/v/720/V.mp4", content_type: "video/mp4", bitrate: 1 }] };
const task = (p: MaterialPostInput, created_at = "2026-12-20T08:00:00.000Z", patch: Partial<SaveMaterialTask> = {}): SaveMaterialTask => ({
  type: "save_material",
  task_id: crypto.randomUUID(),
  created_at,
  post: p,
  translation: null,
  download: false,
  ...patch,
});

test("扫描：有 meta.json 的是素材（按保存时间倒序）；只有 note.json 的是未完成的保存；忽略 *.crswap 与其他名字", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await executeSaveMaterial(root, task(post("11"), "2026-12-20T08:00:00.000Z"), stamps);
  await executeSaveMaterial(root, task(post("12"), "2026-12-20T09:00:00.000Z", { translation: { text: "译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T08:59:00.000Z" } }), stamps);
  await root.externalWrite("materials/x/13/note.json", formatMaterialJson({ translation: null, tags: [], note: "" }));
  await root.externalWrite("materials/x/11/meta.json.crswap", "half");
  await root.externalWrite("materials/x/14.crswap", "x");
  await root.externalWrite("materials/x/not_a_post/meta.json", "{}");
  await root.externalWrite("materials/x/15/other.txt", "x"); // 没有 meta.json、也没有 note.json：不是素材
  const result = await scanMaterials(root);
  assert.deepEqual(result.materials.map((m) => m.post_id), ["12", "11"]);
  assert.deepEqual(result.incomplete, ["13"]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.materials[0].translation?.text, "译文");
  assert.equal(result.materials[1].translation, null);
  assert.ok(root.file("materials/x/13/note.json") !== undefined, "不删除");
});

test("索引记下是否有备注（网页回显 query_marks 用）：note 非空才算", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await executeSaveMaterial(root, task(post("21")), stamps);
  await executeSaveMaterial(root, task(post("22")), stamps);
  await root.externalWrite("materials/x/21/note.json", formatMaterialJson({ translation: null, tags: [], note: "我的备注" }));
  await root.externalWrite("materials/x/22/note.json", formatMaterialJson({ translation: null, tags: [], note: "  " }));
  const result = await scanMaterials(root);
  const noted = Object.fromEntries(result.materials.map((m) => [m.post_id, m.noted]));
  assert.deepEqual(noted, { "21": true, "22": false });
});

test("媒体按 meta.json 中的路径找，以文件是否存在为准；不扫描 media/ 里没被引用的文件", async () => {
  const root = new MemoryDir();
  const saved = await executeSaveMaterial(root, task(post("21", { media: [PHOTO, VIDEO] })), memoryStampStore());
  assert.ok(saved.status === "saved");
  await root.externalWrite(saved.meta.media[0].file, "jpeg"); // 已下载、状态还是 pending
  await root.externalWrite("media/images/2026-12/20261220_test_author_99_1.jpg", "orphan");
  const [entry] = (await scanMaterials(root)).materials;
  assert.deepEqual(
    entry.media.map((m) => [m.type, m.status, m.exists]),
    [
      ["photo", "pending", true],
      ["video", "on_demand", false],
    ],
  );
  assert.equal(entry.media_complete, true, "视频按需下载，不计入媒体是否齐全");
  assert.equal((await scanMaterials(root)).materials.length, 1);
});

test("meta.json 无法识别：列为错误，不当作素材、不删除", async () => {
  const root = new MemoryDir();
  await root.externalWrite("materials/x/31/meta.json", "{ not json");
  const result = await scanMaterials(root);
  assert.deepEqual(result.materials, []);
  assert.equal(result.errors[0].post_id, "31");
});

test("0 字节的 meta.json（写入没有完成）：算未完成的保存，不算无法识别；再次收藏时写入", async () => {
  const root = new MemoryDir();
  await root.externalWrite("materials/x/32/meta.json", "");
  await root.externalWrite("materials/x/32/note.json", formatMaterialJson({ translation: null, tags: ["标签"], note: "" }));
  assert.deepEqual(await scanMaterials(root), { materials: [], incomplete: ["32"], errors: [] });
  const outcome = await executeSaveMaterial(root, task(post("32")), memoryStampStore());
  assert.ok(outcome.status === "saved" && outcome.created);
  assert.equal((await scanMaterials(root)).materials.length, 1);
  assert.match(root.file("materials/x/32/note.json")!.content, /标签/);
});

test("空工作空间：没有素材", async () => {
  assert.deepEqual(await scanMaterials(new MemoryDir()), { materials: [], incomplete: [], errors: [] });
});

// —— host 级流程 ——

class GrantedDir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}

const soloLocks = (): LockManagerLike => ({ request: (name, _options, callback) => Promise.resolve(callback({ name })) });

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 500 && !condition(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(condition(), "等待超时");
}

test("流程：收藏落盘后自动下载图片、通知标签页；清空索引后从目录重建，结果一致", async () => {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stampStores = new Map<string, StampStore>();
  const notices: MaterialProgress[] = [];
  const fetch: FetchLike = async () => ({
    ok: true,
    status: 200,
    headers: { get: (name) => (name === "content-length" ? "4" : null) },
    body: new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array([1, 2, 3, 4]));
        c.close();
      },
    }),
  });
  const deps: HostDeps = {
    kv: { get: async <T>(k: string) => kv.get(k) as T | undefined, set: async (k, v) => void kv.set(k, v) },
    queue,
    stamps: (id) => stampStores.get(id) ?? stampStores.set(id, memoryStampStore()).get(id)!,
    locks: soloLocks(),
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    confirm: () => true,
    notifySaved: () => {},
    notifyTab: (_tab, message) => notices.push(message),
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    fetch,
    dev: { writeEvents: async (root, entries) => { for (const e of entries) await appendPocLine(root, "events.jsonl", e); }, writeSnapshot: async () => { throw new Error("没有快照任务"); } },
    materialIndex: memoryMaterialIndexStore(),
    sleep: async () => {},
  };
  const host = createHost(deps);
  const root = new GrantedDir("测试");
  await host.choose(root);
  await until(() => host.state.lock === "held" && host.state.materials.index !== null);
  const workspaceId = (kv.get("current_workspace") as { workspace_id: string }).workspace_id;

  await enqueueTask(queue, task(post("41", { media: [PHOTO, VIDEO] })), { workspace_id: workspaceId, tab_id: 9, now: new Date() });
  await host.drain();
  await until(() => host.state.materials.index?.materials[0]?.media[0]?.exists === true);
  await host.mediaQueue.idle();
  await until(() => notices.some((n) => n.state === "media" && n.done === 1));

  assert.deepEqual(notices[0], { type: "material_progress", post_id: "41", state: "saved", translated: false, unchanged: false, article_partial: false }, "没带译文的收藏");
  const entry = host.state.materials.index!.materials[0];
  assert.deepEqual(entry.media.map((m) => [m.status, m.exists]), [["downloaded", true], ["on_demand", false]], "图片自动下载，视频不下载");
  assert.deepEqual([...root.file(entry.media[0].file)!.bytes!], [1, 2, 3, 4]);
  const events = root.file("_poc/events.jsonl")!.content.trim().split("\n").map((l) => JSON.parse(l).event);
  for (const e of ["task_received", "meta_written", "material_saved", "media_downloaded", "index_rebuilt"]) assert.ok(events.includes(e), `实测日志有 ${e}`);

  // 先收藏（没带译文），再带译文收藏：两条任务一起落盘，saved 各按自己的任务报告是否带译文。
  const translation = { text: "译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T07:59:00.000Z" } as const;
  await enqueueTask(queue, task(post("42")), { workspace_id: workspaceId, tab_id: 9, now: new Date() });
  await enqueueTask(queue, task(post("42"), undefined, { translation }), { workspace_id: workspaceId, tab_id: 9, now: new Date() });
  await host.drain();
  assert.deepEqual(notices.flatMap((n) => (n.post_id === "42" && n.state === "saved" ? [n.translated] : [])), [false, true]);
  await until(() => host.state.materials.index!.materials.find((m) => m.post_id === "42")?.translation?.text === "译文");
  await host.mediaQueue.idle();

  const before = structuredClone(host.state.materials.index!.materials);
  await host.clearIndex();
  assert.equal(host.state.materials.index, null);
  await host.rebuildIndex();
  assert.deepEqual(host.state.materials.index!.materials, before);
  assert.ok(host.state.materials.index!.rebuild_ms >= 0);
});

test("流程：点“下载”的视频按主动下载处理；超过上限改为 on_demand 并提示", async () => {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const notices: MaterialProgress[] = [];
  const stamps = memoryStampStore();
  const deps: HostDeps = {
    kv: { get: async <T>(k: string) => kv.get(k) as T | undefined, set: async (k, v) => void kv.set(k, v) },
    queue,
    stamps: () => stamps,
    locks: soloLocks(),
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    confirm: () => true,
    notifySaved: () => {},
    notifyTab: (_tab, message) => notices.push(message),
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    // 视频 600 MB（只看 Content-Length 就中止）。
    fetch: async () => ({ ok: true, status: 200, headers: { get: () => String(600 * 1024 * 1024) }, body: new ReadableStream() }),
    materialIndex: memoryMaterialIndexStore(),
    sleep: async () => {},
  };
  const host = createHost(deps);
  const root = new GrantedDir("测试");
  await host.choose(root);
  await until(() => host.state.lock === "held" && host.state.materials.index !== null);
  const workspaceId = (kv.get("current_workspace") as { workspace_id: string }).workspace_id;
  await enqueueTask(queue, task(post("51", { media: [VIDEO] }), undefined, { download: true }), { workspace_id: workspaceId, tab_id: 9, now: new Date() });
  await host.drain();
  await until(() => notices.some((n) => n.state === "media" && n.too_large === 1));
  await host.mediaQueue.idle();
  const last = notices.filter((n) => n.state === "media").at(-1)!;
  assert.ok(last.state === "media" && last.done === 0 && last.note === "视频超过 500 MB，没有下载", "提示超过 500 MB 上限");
  await until(() => host.state.materials.index?.materials[0]?.media[0]?.status === "on_demand");
  assert.deepEqual(root.paths().filter((p) => p.startsWith("media/")), [], "没有留下文件");
  assert.deepEqual(kv.get("media_user_requested"), [], "主动下载的标记用完即删，不写进工作空间");
});
