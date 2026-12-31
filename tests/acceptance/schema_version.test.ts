// 验收测试：格式定稿为 schema_version 1（契约 §8）。
// SUPPORTED_SCHEMA_VERSION 还不是 1 时，未满足的用例显示为 TODO。
// 新增的接口：
//   openOrInitWorkspace 对版本 0 返回 { status: "too_old", schema_version: 0 }
//   host.choose 对版本 0 返回 { ok: false, code: "too_old", detail: "0" }，文案键 chooseTooOld

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { MemoryDir, type MemoryFileHandle } from "../helpers/memory_fs.ts";
import { checkMaterial } from "../contract/material_validator.ts";
import { checkEnvironment } from "../../src/lib/workspace/environment.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { createHost, memoryMaterialIndexStore, type HostDeps } from "../../src/lib/workspace/host.ts";
import { enqueueTask, memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import { README_TEMPLATE, SUPPORTED_SCHEMA_VERSION } from "../../src/lib/workspace/workspace_meta.ts";
import { activeInteractions } from "../../src/lib/workspace/interaction_format.ts";
import type { SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";

const options = (SUPPORTED_SCHEMA_VERSION as number) === 1 ? {} : { todo: "待实现 schema_version 1" };
const FIXTURE = join(import.meta.dirname, "..", "fixtures", "workspace", "v1_basic");
const [PHOTO, GIF_VIDEO, TEXT, ARTICLE] = ["1000000000000001001", "1000000000000001002", "1000000000000001003", "1000000000000001004"] as const;
const PERSON = "2000000000000000001";
const CONTACT = `contacts/${PERSON}.json`;
const LOG = "interactions/2026-12.jsonl";
const META = (id: string) => `materials/x/${id}/meta.json`;
const NOTE = (id: string) => `materials/x/${id}/note.json`;

class Dir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}

const fixtureFiles = (): Map<string, Buffer> =>
  new Map(
    (readdirSync(FIXTURE, { recursive: true }) as string[])
      .map((name) => join(FIXTURE, name))
      .filter((path) => statSync(path).isFile())
      .map((path) => [relative(FIXTURE, path).replaceAll("\\", "/"), readFileSync(path)]),
  );

/** 版本 1 的 fixtures 放进内存中的文件夹；edit 可改文本文件。 */
async function v1(edit: (path: string, json: any) => void = () => {}): Promise<Dir> {
  const root = new Dir("v1");
  for (const [path, bytes] of fixtureFiles()) {
    if (path.endsWith(".json")) {
      const json = JSON.parse(bytes.toString("utf8"));
      edit(path, json);
      await root.externalWrite(path, JSON.stringify(json, null, 2) + "\n");
    } else {
      const file = await root.externalWrite(path, bytes.toString("utf8"));
      if (path.startsWith("media/")) file.bytes = new Uint8Array(bytes);
    }
  }
  return root;
}

const snapshot = (root: MemoryDir) => root.paths().map((path) => [path, (root.file(path) as MemoryFileHandle).content, root.file(path)!.lastModified]);
const json = (root: MemoryDir, path: string) => JSON.parse(root.file(path)!.content);

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !condition(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(condition(), "等待超时");
}

function setup() {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stamps = memoryStampStore();
  const host = createHost({
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue,
    stamps: () => stamps,
    locks: { request: (name: string, _o: unknown, callback: (lock: unknown) => unknown) => Promise.resolve(callback({ name })) },
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-22T09:00:00.000Z"),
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
  } as unknown as HostDeps);
  return { host, queue };
}

async function openV1(edit?: (path: string, json: any) => void) {
  const root = await v1(edit);
  const { host, queue } = setup();
  const result = await host.choose(root as never);
  assert.deepEqual(result, { ok: true, created: false });
  await until(() => host.state.materials.index?.materials.length === 4);
  await host.drain();
  await host.mediaQueue.idle();
  const entry = (id: string) => host.state.materials.index!.materials.find((m) => m.post_id === id) as any;
  /** 在 X 页面上再次收藏或点“下载”。 */
  const saveAgain = async (id: string, extra: Partial<SaveMaterialTask>): Promise<void> => {
    const meta = json(root, META(id));
    const task: SaveMaterialTask = {
      type: "save_material", task_id: crypto.randomUUID(), created_at: "2026-12-22T09:00:00.000Z",
      post: {
        id, text: meta.text, lang: meta.lang, created_at: meta.posted_at, author: { rest_id: meta.author.rest_id, handle: meta.author.handle, name: meta.author.name },
        conversation_id: meta.conversation_id, in_reply_to_post_id: meta.in_reply_to_post_id, quoted_post_id: meta.quoted_post_id,
        media: meta.media.map((m: any) => ({ type: m.type, url: m.url, variants: m.variants.map((v: any) => ({ url: v.url, content_type: v.content_type, bitrate: v.bitrate })) })),
      },
      translation: null, download: false, ...extra,
    };
    await enqueueTask(queue, task, { workspace_id: host.state.workspace!.workspace_id, tab_id: null, now: new Date() });
    await host.drain();
    await host.mediaQueue.idle();
    await host.drain();
  };
  return { root, host, entry, saveAgain };
}

test("版本 1 的 fixtures 符合契约，没有警告", () => {
  const files = fixtureFiles();
  assert.equal(JSON.parse(files.get("workspace.json")!.toString()).schema_version, 1);
  for (const id of [PHOTO, GIF_VIDEO, TEXT, ARTICLE]) {
    const dir = `materials/x/${id}/`;
    const check = checkMaterial(new Map([...files].filter(([p]) => p.startsWith(dir)).map(([p, b]) => [p.slice(dir.length), b])), id, (p) => files.has(p));
    assert.deepEqual([check.errors, check.warnings, check.state], [[], [], "complete"], id);
  }
});

test("新建的工作空间是版本 1", options, async () => {
  const root = new Dir("new");
  await setup().host.choose(root as never);
  assert.equal(json(root, "workspace.json").schema_version, 1);
});

test("打开版本 1 的工作空间：素材、标签、备注、设置都读到，不改任何文件", options, async () => {
  const root = await v1();
  const before = snapshot(root);
  const { host } = setup();
  assert.deepEqual(await host.choose(root as never), { ok: true, created: false });
  await until(() => host.state.materials.index?.materials.length === 4);
  await host.drain();
  await host.mediaQueue.idle();
  const entry = host.state.materials.index!.materials.find((m) => m.post_id === PHOTO) as any;
  assert.deepEqual([entry.tags, entry.note], [["冷门标签", "产品"], "第一条备注\n第二行"]);
  assert.deepEqual([host.state.settings.theme, host.state.settings.gif_auto_limit_mb], ["dark", 20]);
  assert.deepEqual(snapshot(root), before);
});

for (const [version, code] of [[0, "too_old"], [2, "too_new"]] as const) {
  test(`选择版本 ${version} 的文件夹：拒绝，不改任何文件，原来的工作空间不变`, options, async () => {
    const { host } = setup();
    await host.choose(new Dir("mine") as never);
    const mine = host.state.workspace!.workspace_id;
    const root = await v1((path, value) => {
      if (path === "workspace.json") value.schema_version = version;
    });
    const before = snapshot(root);
    assert.deepEqual(await host.choose(root as never), { ok: false, code, detail: String(version) });
    assert.deepEqual(snapshot(root), before);
    assert.equal(host.state.workspace!.workspace_id, mine);
  });

  test(`平时的环境检查：版本 ${version} 有问题，不能写入`, options, async () => {
    const root = await v1((path, value) => {
      if (path === "workspace.json") value.schema_version = version;
    });
    const env = await checkEnvironment(root as never, json(root, "workspace.json").workspace_id);
    assert.equal(env.problem?.kind, "folder");
    assert.match(env.problem!.reason, version === 0 ? /开发期/ : /升级扩展/);
  });
}

test("版本 0 的提示说明原因与做法", options, () => {
  const messages = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "static", "_locales", "zh_CN", "messages.json"), "utf8"));
  assert.match(messages.chooseTooOld?.message ?? "", /开发期.*新的文件夹/);
});

test("工作空间的 README.md 标明还没有的目录（契约 §7）", options, () => {
  assert.match(README_TEMPLATE, /以后的版本才会有/);
});

// —— 不认识的字段（契约 §8）——

/** 模拟以后的版本：每一层都多一个字段，engine、source 是新值。 */
function future(path: string, value: any): void {
  value.future = { path };
  if (path === "workspace.json") value.settings.future = "keep";
  if (path.endsWith("meta.json")) {
    value.source = "future_source";
    value.author.future = 1;
    for (const m of value.media) {
      m.future = 1;
      for (const v of m.variants) v.future = 1;
    }
  }
  if (path.endsWith("note.json") && value.translation !== null) Object.assign(value.translation, { future: 1, engine: "future_engine" });
}

test("不认识的字段与值：素材照常读取，不改文件", options, async () => {
  const { root, entry, host } = await openV1(future);
  assert.deepEqual([entry(PHOTO).tags, entry(PHOTO).note], [["冷门标签", "产品"], "第一条备注\n第二行"]);
  assert.deepEqual(host.state.changes, []);
  const before = await v1(future);
  assert.deepEqual(root.paths().map((p) => root.file(p)!.content), before.paths().map((p) => before.file(p)!.content));
});

test("版本 1 的用户档案与互动日志：读得到，没有无法识别的文件", options, async () => {
  const { host } = await openV1();
  await until(() => host.state.people.loaded);
  assert.deepEqual(host.state.people.errors, []);
  assert.deepEqual(host.state.people.contacts.map((c) => [c.rest_id, c.tags, c.note]), [[PERSON, ["测试标签"], "用户备注\n第二行"]]);
  // 加书签后又取消，显示时抵消；文件里的四条都在。
  assert.equal(host.state.people.interactions.length, 4);
  assert.deepEqual(activeInteractions(host.state.people.interactions).map((r) => r.type), ["reply", "like"]);
});

test("用户档案、互动日志中不认识的字段：照常读取；编辑用户备注后用户档案的保留，日志不改", options, async () => {
  const { root } = await openV1(future);
  const log = root.file(LOG)!;
  const lines = log.content.trimEnd().split("\n").map((line) => JSON.stringify({ ...JSON.parse(line), future: 1, source: "future_source" })).join("\n") + "\n";
  await root.externalWrite(LOG, lines);
  const reopened = setup();
  assert.deepEqual(await reopened.host.choose(root as never), { ok: true, created: false });
  await until(() => reopened.host.state.people.loaded);
  assert.deepEqual(reopened.host.state.people.errors, []);
  assert.equal(reopened.host.state.people.interactions.length, 4);
  const before = json(root, CONTACT);
  assert.deepEqual(before.future, { path: CONTACT });
  const user = { rest_id: PERSON, handle: "test_author", name: "Test Author" };
  assert.deepEqual(await reopened.host.updateContact(user, { note: "新备注" }, { note: before.note }), { ok: true });
  const after = json(root, CONTACT);
  assert.deepEqual(after, { ...before, note: "新备注", updated_at: after.updated_at });
  assert.equal(root.file(LOG)!.content, lines);
});

test("编辑标签与备注：note.json 与译文中不认识的字段保留", options, async () => {
  const { root, host } = await openV1(future);
  const before = json(root, NOTE(PHOTO));
  assert.deepEqual(await host.updateNote(PHOTO, { tags: ["新标签"] }), { ok: true });
  assert.deepEqual(await host.updateNote(PHOTO, { note: "新备注" }), { ok: true });
  assert.deepEqual(json(root, NOTE(PHOTO)), { ...before, tags: ["新标签"], note: "新备注" });
});

test("再次收藏补上译文：不认识的字段保留，译文只写契约中的字段", options, async () => {
  const { root, saveAgain } = await openV1(future);
  const before = json(root, NOTE(GIF_VIDEO));
  const translation = { text: "译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-22T08:59:00.000Z" } as const;
  await saveAgain(GIF_VIDEO, { translation });
  assert.deepEqual(json(root, NOTE(GIF_VIDEO)), { ...before, translation });
});

test("下载视频更新媒体状态：meta.json 各层不认识的字段保留", options, async () => {
  const { root, saveAgain } = await openV1(future);
  const expected = json(root, META(GIF_VIDEO));
  await saveAgain(GIF_VIDEO, { download: true });
  await until(() => json(root, META(GIF_VIDEO)).media[1].status === "downloaded");
  expected.media[1].status = "downloaded";
  assert.deepEqual(json(root, META(GIF_VIDEO)), expected);
});

test("修改设置：workspace.json 与 settings 中不认识的字段保留", options, async () => {
  const { root, host } = await openV1(future);
  const before = json(root, "workspace.json");
  assert.deepEqual(await host.updateSettings({ theme: "light" }), { ok: true });
  assert.deepEqual(json(root, "workspace.json"), { ...before, settings: { ...before.settings, theme: "light" } });
});

test("放宽的只有不认识的字段：缺字段、类型不对、engine 不是标识时仍算无法识别，不能编辑", options, async () => {
  for (const damage of [
    (note: any) => delete note.translation.source_lang,
    (note: any) => (note.translation.target = "ja"),
    (note: any) => (note.translation.engine = "Not An Identifier"),
    (note: any) => (note.tags = "x"),
  ]) {
    const { root, host } = await openV1((path, value) => {
      if (path === NOTE(PHOTO)) damage(value);
    });
    const before = root.file(NOTE(PHOTO))!.content;
    const result = await host.updateNote(PHOTO, { note: "x" });
    assert.equal(result.ok, false, String(damage));
    assert.equal(root.file(NOTE(PHOTO))!.content, before);
  }
});
