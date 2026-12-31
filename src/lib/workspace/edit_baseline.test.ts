// 编辑基线。没有修改时间记录时，也不能把旧界面的修改覆盖到外部改过的文件上。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type Host, type HostDeps } from "./host.ts";
import { noteDiffers } from "./material_format.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";

class Dir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}

const NOTE = (id: string): string => `materials/x/${id}/note.json`;
const T = { text: "译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-21T07:59:00.000Z" } as const;

function save(id: string, translated = false): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: crypto.randomUUID(),
    created_at: "2026-12-21T08:00:00.000Z",
    post: {
      id, text: `text ${id}`, lang: "en", created_at: "2026-12-18T15:30:00.000Z",
      author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
      conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media: [],
    },
    translation: translated ? { ...T } : null,
    download: false,
  };
}

async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.fail("等待超时");
}

const entry = (host: Host, id: string) => host.state.materials.index?.materials.find((m) => m.post_id === id);

async function setup() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = memoryStampStore();
  const host = createHost({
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
  } as unknown as HostDeps);
  const root = new Dir("ws");
  await host.choose(root as never);
  await until(() => host.state.materials.index !== null);
  const id = host.state.workspace!.workspace_id;
  const saved = async (postId: string, translated = false): Promise<void> => {
    await enqueueTask(queue, save(postId, translated), { workspace_id: id, tab_id: null, now: new Date() });
    await host.drain();
    await until(() => entry(host, postId) !== undefined);
  };
  /** 换电脑、清了扩展数据：没有这个文件的修改时间记录。 */
  const forget = (postId: string): boolean => stamps.map.delete(NOTE(postId));
  const read = (postId: string) => JSON.parse(root.file(NOTE(postId))!.content);
  return { host, root, saved, forget, read };
}

test("基线：没有修改时间记录，外部改过的备注也不覆盖，按冲突处理", async () => {
  const s = await setup();
  await s.saved("1");
  s.forget("1");
  const external = JSON.stringify({ translation: null, tags: [], note: "外部写的" }, null, 2) + "\n";
  await s.root.externalWrite(NOTE("1"), external);
  const result = await s.host.updateNote("1", { note: "旧界面里的输入" }, { note: "" });
  assert.equal(!result.ok && result.code, "conflict");
  assert.equal(s.root.file(NOTE("1"))!.content, external);
});

test("基线：note.json 原先不存在、后来出现，也按冲突处理", async () => {
  const s = await setup();
  await s.saved("2");
  // 没有译文的收藏不写 note.json。
  assert.equal(s.root.file(NOTE("2")), undefined);
  await s.root.externalWrite(NOTE("2"), JSON.stringify({ translation: null, tags: ["后来"], note: "" }));
  const result = await s.host.updateNote("2", { tags: ["我的"] }, { tags: [] });
  assert.equal(!result.ok && result.code, "conflict");
  assert.deepEqual(s.read("2").tags, ["后来"]);
});

test("基线：输入期间索引已经刷新成文件的新内容，仍按开始编辑时的基线判断", async () => {
  const s = await setup();
  await s.saved("3");
  s.forget("3");
  await s.root.externalWrite(NOTE("3"), JSON.stringify({ translation: null, tags: [], note: "外部" }));
  await s.host.scan();
  await s.host.rebuildIndex();
  await until(() => entry(s.host, "3")?.note === "外部");
  const result = await s.host.updateNote("3", { note: "输入期间" }, { note: "" });
  assert.equal(!result.ok && result.code, "conflict");
  assert.equal(s.read("3").note, "外部");
});

test("基线：保存成功后以新内容为基线继续编辑；换行写法不同不算改动", async () => {
  const s = await setup();
  await s.saved("4");
  assert.deepEqual(await s.host.updateNote("4", { note: "一\n二" }, { note: "" }), { ok: true });
  assert.deepEqual(await s.host.updateNote("4", { note: "一\n二三" }, { note: "一\r\n二" }), { ok: true });
  assert.equal(s.read("4").note, "一\n二三");
  const stale = await s.host.updateNote("4", { note: "旧的" }, { note: "一\n二" });
  assert.equal(!stale.ok && stale.code, "conflict");
});

test("基线：只合并给出的字段，译文与外部改过的其他字段保留", async () => {
  const s = await setup();
  await s.saved("5", true);
  s.forget("5");
  await s.root.externalWrite(NOTE("5"), JSON.stringify({ translation: { ...T }, tags: ["外部加的"], note: "" }));
  assert.deepEqual(await s.host.updateNote("5", { note: "我的备注" }, { note: "" }), { ok: true });
  assert.deepEqual(s.read("5"), { translation: { ...T }, tags: ["外部加的"], note: "我的备注" });
});

test("基线：省略时取发起请求时索引中的值；索引中没有这条时不改", async () => {
  const s = await setup();
  await s.saved("6");
  assert.deepEqual(await s.host.updateNote("6", { tags: ["a"] }), { ok: true });
  const missing = await s.host.updateNote("7", { note: "x" });
  assert.equal(!missing.ok && missing.code, "missing");
});

test("noteDiffers：只比较要改的字段；没有 note.json 按空的比较", () => {
  const note = { translation: null, tags: ["a", "b"], note: "x\r\ny" };
  assert.equal(noteDiffers(note, {}), false);
  assert.equal(noteDiffers(note, { tags: ["a", "b"] }), false);
  assert.equal(noteDiffers(note, { tags: ["b", "a"] }), true);
  assert.equal(noteDiffers(note, { note: "x\ny" }), false);
  assert.equal(noteDiffers(note, { note: "x" }), true);
  assert.equal(noteDiffers(null, { tags: [], note: "" }), false);
  assert.equal(noteDiffers(null, { note: "有" }), true);
});
