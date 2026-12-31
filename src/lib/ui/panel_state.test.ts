// 边栏界面的判断，以及文案与权限说明是否齐全。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { attentionReasons, canEditSettings, canStart, firstView, pauseActions, themeOf } from "./panel_state.ts";
import { diagnosticsFileName } from "../diagnostics/diagnostics.ts";
import { DEFAULT_SETTINGS } from "../workspace/settings.ts";
import { enqueueTask, memoryQueueStore, pathsOf, sortOutQueue } from "../workspace/write_queue.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";

const WORKSPACE = { name: "w", workspace_id: "id", schema_version: 0 };
const QUIET = { paused: null, held: [], foreign: [], changes: [] };
const ROOT = join(import.meta.dirname, "..", "..", "..");
const html = readFileSync(join(ROOT, "static", "manager.html"), "utf8");
const messages = JSON.parse(readFileSync(join(ROOT, "static", "_locales", "zh_CN", "messages.json"), "utf8")) as Record<string, { message: string }>;

test("第一个视图：还不知道时不显示；有工作空间直接进素材页；没有时首次设置", () => {
  assert.equal(firstView({ workspace: null }, false), null);
  assert.equal(firstView({ workspace: null }, true), "setup");
  assert.equal(firstView({ workspace: WORKSPACE }, false), "main");
});

test("红点的原因与条数，按原因分别列出", () => {
  assert.deepEqual(attentionReasons(QUIET), []);
  const change = { path: "README.md", change: "deleted" as const };
  assert.deepEqual(attentionReasons({ paused: { kind: "disk", reason: "" }, held: [{} as never], foreign: [{} as never, {} as never], changes: [change] }), [
    { key: "attentionPaused", count: 1 },
    { key: "writeIssues", count: 1 },
    { key: "attentionChanges", count: 1 },
    { key: "foreignTitle", count: 2 },
  ]);
});

test("暂停横条的按钮按原因给", () => {
  assert.deepEqual(pauseActions("permission"), { restore: true, choose: false, retry: false });
  assert.deepEqual(pauseActions("folder"), { restore: false, choose: true, retry: true });
  assert.deepEqual(pauseActions("disk"), { restore: false, choose: false, retry: true });
});

test("主题、能不能改设置、“开始使用”何时出现", () => {
  assert.deepEqual([themeOf("system", true), themeOf("system", false), themeOf("light", true), themeOf("dark", false)], ["dark", "light", "light", "dark"]);
  assert.deepEqual((["none", "waiting", "held"] as const).map((lock) => canEditSettings({ lock })), [false, false, true]);
  assert.equal(canStart({ workspace: null, lock: "none", paused: null }), false);
  assert.equal(canStart({ workspace: WORKSPACE, lock: "none", paused: null }), false);
  assert.equal(canStart({ workspace: WORKSPACE, lock: "waiting", paused: null }), true);
  assert.equal(canStart({ workspace: WORKSPACE, lock: "none", paused: { kind: "folder", reason: "" } }), true);
});

test("诊断信息的文件名用本地时间", () => {
  assert.equal(diagnosticsFileName(new Date(2026, 11, 3, 4, 5, 6)), "xpie_diagnostics_20261203_040506.json");
});

test("搁置的任务显示正文开头与作者；重试时更新素材的两个文件", async () => {
  const store = memoryQueueStore();
  const post = { id: "1", text: `第一行\n第二行 ${"长".repeat(80)}`, lang: "zh", created_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "2", handle: "someone", name: null }, conversation_id: "1", in_reply_to_post_id: null, quoted_post_id: null, media: [] };
  const task: SaveMaterialTask = { type: "save_material", task_id: "t1", created_at: "2026-12-20T08:00:00.000Z", post, translation: null, download: false };
  await enqueueTask(store, task, { workspace_id: "w", tab_id: null, now: new Date() });
  await store.put({ ...(await store.get("t1"))!, held: { reason: "r", path: "materials/x/1/note.json", held_at: "" } });
  const [held] = sortOutQueue(await store.list(), "w").held;
  assert.equal(held!.author, "@someone");
  assert.match(held!.text!, /^第一行 第二行 长+…$/);
  assert.equal(Array.from(held!.text!).length, 61);
  assert.deepEqual(pathsOf((await store.get("t1"))!), ["materials/x/1/meta.json", "materials/x/1/note.json"]);
});

test("界面用到的文案都在 messages.json 中，没有多余的", () => {
  const used = new Set(["extName", "extDescription", "actionTitle"]);
  // 工具栏图标的提示由 Service Worker 显示。
  for (const m of readFileSync(join(ROOT, "src", "entries", "background.ts"), "utf8").matchAll(/"(remind\w+)"/g)) used.add(m[1]!);
  for (const m of html.matchAll(/data-i18n(?:-title)?="(\w+)"/g)) used.add(m[1]!);
  const sources = readdirSync(import.meta.dirname).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
  const files = [...sources.map((name) => join(import.meta.dirname, name)), join(ROOT, "src", "entries", "manager.ts")];
  const code = files.map((file) => readFileSync(file, "utf8")).join("\n");
  for (const m of code.matchAll(/\bt\(\s*"(\w+)"/g)) used.add(m[1]!);
  // 键不是直接写在 t("…") 里的：按字符串找。
  for (const key of Object.keys(messages)) if (code.includes(`"${key}"`)) used.add(key);
  assert.deepEqual([...used].filter((key) => messages[key] === undefined), [], "缺少的文案");
  assert.deepEqual(Object.keys(messages).filter((key) => !used.has(key)), [], "没有用到的文案");
});

test("设置页有每一项设置，并说明 manifest 中的每个权限", () => {
  const settingsView = html.slice(html.indexOf('data-xpie-view="settings"'));
  for (const field of Object.keys(DEFAULT_SETTINGS)) assert.ok(settingsView.includes(`data-xpie-setting="${field}"`), field);
  const manifest = JSON.parse(readFileSync(join(ROOT, "static", "manifest.json"), "utf8")) as { permissions: string[]; host_permissions: string[] };
  for (const name of [...manifest.permissions, ...manifest.host_permissions.map((p) => new URL(p.replace("*", "")).hostname)]) assert.ok(settingsView.includes(`<b>${name}</b>`), name);
});
