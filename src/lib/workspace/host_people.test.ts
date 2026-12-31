// 互动合并落盘、单独的上限、重放不重复、冲突搁置；用户档案的编辑、外部改动、无法识别的文件。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../../../tests/helpers/memory_fs.ts";
import type { PanelMessage } from "../messaging/panel_channel.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type HostDeps } from "./host.ts";
import { buildInteraction, parseInteractions } from "./interaction_format.ts";
import { executeSaveInteractions } from "./interaction_writer.ts";
import { MAX_INTERACTION_TASKS, enqueueTask, memoryQueueStore } from "./write_queue.ts";

class Dir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}
async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 2000; i++) {
    if (await condition()) return;
    await new Promise((r) => setTimeout(r, 1));
  }
  assert.fail("等待超时");
}

const act = (n: number, at = "2026-12-22T08:00:00.000Z", type = "like") =>
  buildInteraction({ record_id: `${type}_${1000 + n}_1`, type, post_id: String(1000 + n), created_post_id: null, at }, { user_id: "9", handle: "other", my_handle: "me", text: null, post_text: "原帖" });
const DEC = "interactions/2026-12.jsonl";

async function setup() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = memoryStampStore();
  const messages: PanelMessage[] = [];
  let time = Date.parse("2026-12-22T08:00:00.000Z");
  const host = createHost({
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: () => stamps,
    locks: { request: (name: string, _o: unknown, callback: (lock: unknown) => unknown) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => new Date((time += 1000)),
    confirm: () => true,
    notifySaved: () => {},
    notifyPanels: (m: PanelMessage) => messages.push(m),
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    materialIndex: memoryMaterialIndexStore(),
  } as unknown as HostDeps);
  const root = new Dir("ws");
  await host.choose(root as never);
  await until(() => host.state.materials.index !== null && host.state.people.loaded);
  await host.scan();
  const id = host.state.workspace!.workspace_id;
  const add = (record: ReturnType<typeof act>) => enqueueTask(queue, { type: "save_interaction", task_id: record.record_id, record }, { workspace_id: id, tab_id: null, now: new Date() });
  const read = (path: string): string | null => root.file(path)?.content ?? null;
  const write = async (path: string, text: string): Promise<void> => void (await root.externalWrite(path, text));
  return { queue, stamps, host, root, id, add, read, write, messages };
}

test("互动按月合并：同一批只写一次文件；重放不重复；落盘后读进内存并通知其他窗口", async () => {
  const s = await setup();
  for (let i = 0; i < 5; i++) await s.add(act(i));
  await s.add(act(9, "2026-11-30T23:59:59.000Z"));
  const original = MemoryFileHandle.prototype.createWritable;
  const writes: string[] = [];
  MemoryFileHandle.prototype.createWritable = function (options) {
    writes.push(this.name);
    return original.call(this, options);
  };
  try {
    await s.host.drain();
  } finally {
    MemoryFileHandle.prototype.createWritable = original;
  }
  assert.deepEqual(writes, ["2026-12.jsonl", "2026-11.jsonl"]);
  assert.equal((await s.queue.list()).length, 0);
  assert.equal(parseInteractions(s.read(DEC)!).records.length, 5);
  assert.equal(s.host.state.people.interactions.length, 6);
  assert.ok(s.messages.some((m) => m.kind === "people"));

  const before = s.read(DEC);
  await s.add(act(1));
  await s.add(act(6));
  await s.host.drain();
  assert.equal(s.read(DEC), `${before}${JSON.stringify(act(6))}\n`);
  assert.deepEqual(s.host.state.changes, []);
});

test("写完、还没记下修改时间就中断：重放时不当作外部改动", async () => {
  const s = await setup();
  await s.add(act(1));
  await s.host.drain();
  await s.write(DEC, `${s.read(DEC)}${JSON.stringify(act(2))}\n`);
  const outcome = await executeSaveInteractions(s.root, [act(2), act(3)], s.stamps);
  assert.deepEqual(outcome, { status: "saved", path: DEC, appended: 1 });
});

test("日志被外部改动或末行不完整：不写，只搁置一条，其他等它；重试后都写入", async () => {
  const s = await setup();
  await s.add(act(1));
  await s.host.drain();
  const changed = `${s.read(DEC)}{"note":"外部"}\n`;
  await s.write(DEC, changed);
  await s.add(act(2));
  await s.add(act(3));
  await s.host.drain();
  assert.equal(s.read(DEC), changed);
  assert.deepEqual(s.host.state.held.map((h) => [h.path, h.waiting]), [[DEC, 1]]);
  await s.host.retryTask(s.host.state.held[0]!.task_id);
  await until(async () => (await s.queue.list()).length === 0);
  assert.equal(parseInteractions(s.read(DEC)!).records.length, 3);
  assert.deepEqual(s.host.state.people.errors, [DEC]);

  await s.write("interactions/2026-10.jsonl", '{"record_id":"a"');
  await s.add(act(4, "2026-10-01T00:00:00.000Z"));
  await s.host.drain();
  assert.equal(s.read("interactions/2026-10.jsonl"), '{"record_id":"a"');
  assert.equal(s.host.state.held.length, 1);
});

test("互动单独计上限：满了只丢弃新的互动，不影响其他任务", async () => {
  const queue = memoryQueueStore();
  const binding = { workspace_id: "w", tab_id: null, now: new Date() };
  const add = (record: ReturnType<typeof act>) => enqueueTask(queue, { type: "save_interaction", task_id: record.record_id, record }, binding, { maxTasks: 3, maxBytes: 1e6, maxTaskBytes: 1e6 });
  for (let i = 0; i < 3; i++) assert.equal((await add(act(i))).status, "queued");
  assert.equal((await add(act(3))).status, "rejected");
  assert.equal(MAX_INTERACTION_TASKS, 2000);
  const material = { type: "save_material", task_id: crypto.randomUUID(), created_at: "2026-12-21T08:00:00.000Z", post: { id: "1" }, translation: null, download: false };
  const result = await enqueueTask(queue, material as never, binding, { maxTasks: 1, maxBytes: 1e6, maxTaskBytes: 1e6 });
  assert.equal(result.status, "queued");
});

const USER = { rest_id: "9", handle: "other", name: "Other" };
const PATH = "contacts/9.json";

test("编辑用户：第一次加标签时创建；只改给出的字段；不认识的字段保留", async () => {
  const s = await setup();
  assert.deepEqual(await s.host.updateContact(USER, { note: "" }, { note: "" }), { ok: true });
  assert.equal(s.read(PATH), null);
  assert.deepEqual(await s.host.updateContact(USER, { tags: ["同行"] }, { tags: [] }), { ok: true });
  assert.deepEqual(s.host.state.people.contacts.map((c) => c.tags), [["同行"]]);
  await s.write(PATH, s.read(PATH)!.replace('"note"', '"later": 1,\n  "note"'));
  await s.host.acceptChange(PATH);
  assert.deepEqual(await s.host.updateContact({ ...USER, name: null }, { note: "备注" }, { note: "" }), { ok: true });
  const saved = JSON.parse(s.read(PATH)!);
  assert.deepEqual([saved.later, saved.tags, saved.note, saved.name], [1, ["同行"], "备注", "Other"]);
  assert.ok(s.read(PATH)!.endsWith("}\n"));
});

test("用户档案被外部改动：不覆盖；认可后换成文件里的内容", async () => {
  const s = await setup();
  await s.host.updateContact(USER, { note: "我的" }, { note: "" });
  const outside = s.read(PATH)!.replace("我的", "外部的");
  await s.write(PATH, outside);
  const refused = await s.host.updateContact(USER, { note: "新的" }, { note: "我的" });
  assert.equal(!refused.ok && refused.code, "conflict");
  assert.equal(s.read(PATH), outside);
  await s.host.acceptChange(PATH);
  assert.equal(s.host.state.people.contacts[0]?.note, "外部的");
  assert.deepEqual(await s.host.updateContact(USER, { note: "新的" }, { note: "外部的" }), { ok: true });
});

test("无法识别的档案只跳过那一个并列出，不覆盖它；上限与素材相同", async () => {
  const s = await setup();
  await s.host.updateContact(USER, { note: "好的" }, { note: "" });
  await s.write("contacts/10.json", "{坏的");
  await s.host.scan();
  assert.deepEqual(s.host.state.people.errors, ["contacts/10.json"]);
  assert.deepEqual(s.host.state.people.contacts.map((c) => c.rest_id), ["9"]);
  assert.equal((await s.host.updateContact({ ...USER, rest_id: "10" }, { note: "x" }, { note: "" })).ok, false);
  assert.equal(s.read("contacts/10.json"), "{坏的");
  const long = await s.host.updateContact(USER, { tags: ["长".repeat(51)] }, { tags: [] });
  assert.equal(!long.ok && long.code, "invalid");
});
