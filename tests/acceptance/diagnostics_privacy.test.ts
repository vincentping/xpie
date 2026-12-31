// 验收测试：诊断信息不含个人数据。
// 模块未实现时显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";

type Input = {
  now: Date;
  extension_version: string;
  user_agent: string;
  workspace: { selected: boolean; permission: string; lock: string; schema_version: number | null; materials: number };
  queue: { count: number; held: number; foreign: number; paused: string | null };
  channels: Array<{ operation: string; ok: number; unknown: number; last_http_status: number | null }>;
  events: Array<{ at: string; code: string; path?: string; error?: string }>;
};
type Mod = { buildDiagnostics(input: Input): Record<string, unknown>; redactPath(path: string): string };

const PATH = "../../src/lib/diagnostics/diagnostics.ts";
const mod: Mod | undefined = await import(PATH).then(
  (m) => m as Mod,
  (error: { code?: string }) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return undefined;
    throw error;
  },
);
function check(name: string, fn: (m: Mod) => void): void {
  if (mod === undefined) test(name, { todo: "待实现 src/lib/diagnostics/diagnostics.ts" }, () => {});
  // 报告中没有翻译一节。
  else if ("TRANSLATE_CODES" in mod) test(name, { todo: "待从诊断信息中删去翻译" }, () => {});
  else test(name, () => fn(mod));
}

const INPUT: Input = {
  now: new Date("2026-12-21T08:00:00.000Z"),
  extension_version: "0.1.0",
  user_agent: "Mozilla/5.0 Chrome/158.0.0.0",
  workspace: { selected: true, permission: "granted", lock: "held", schema_version: 1, materials: 12 },
  queue: { count: 3, held: 1, foreign: 1, paused: "disk" },
  channels: [{ operation: "SearchTimeline", ok: 4, unknown: 1, last_http_status: 200 }],
  events: [
    { at: "2026-12-21T07:59:00.000Z", code: "task_held", path: "materials/x/1870000000000000001/note.json", error: "NotAllowedError" },
    { at: "2026-12-21T07:59:01.000Z", code: "media_failed", path: "media/images/2026-12/20261220_secret_handle_1870000000000000001_1.jpg" },
  ],
};

check("路径只留结构：ID、handle、文件名都去掉", (m) => {
  const cases: Record<string, string> = {
    "workspace.json": "workspace.json",
    "README.md": "README.md",
    "materials/x/1870000000000000001/meta.json": "materials/x/{id}/meta.json",
    "media/images/2026-12/20261220_secret_handle_1870000000000000001_1.jpg": "media/images/2026-12/{file}.jpg",
    "social/44196397/snapshots/followers/2026-12-19T08-00-00Z_2.jsonl": "social/{id}/snapshots/followers/{file}.jsonl",
    "contacts/44196397.json": "contacts/{id}.json",
    "C:\\Users\\secret\\file.txt": "{path}",
    "secret_folder/anything.json": "{path}",
    "materials/x/secret/meta.json": "{path}",
  };
  for (const [path, expected] of Object.entries(cases)) assert.equal(m.redactPath(path), expected, path);
});

check("报告的字段固定，需要的信息都在", (m) => {
  const report = m.buildDiagnostics(INPUT);
  assert.deepEqual(Object.keys(report).sort(), ["browser", "channels", "events", "exported_at", "extension_version", "format", "format_version", "queue", "workspace"]);
  assert.equal(report.format, "xpie_diagnostics");
  assert.deepEqual(report.workspace, INPUT.workspace);
  assert.deepEqual(report.queue, INPUT.queue);
  assert.deepEqual(report.channels, INPUT.channels);
  assert.deepEqual((report.events as unknown[])[0], { at: "2026-12-21T07:59:00.000Z", code: "task_held", path: "materials/x/{id}/note.json", error: "NotAllowedError" });
});

check("混进来的私人内容不会出现在报告里：不认识的字段与自由文字都丢弃", (m) => {
  const secret = "SENTINEL 私人内容";
  const dirty = structuredClone(INPUT) as any;
  dirty.posts = [{ text: secret }];
  dirty.workspace.name = secret;
  dirty.workspace.workspace_id = "SENTINEL-id";
  dirty.queue.tasks = [secret];
  dirty.channels[0].reason = secret;
  dirty.channels.push({ operation: secret, ok: 1, unknown: 0, last_http_status: 200 });
  dirty.translate = { availability: "available", counts: { [secret]: 1 }, text: secret };
  dirty.events[0].detail = secret;
  dirty.events[0].error = `Error: ${secret}`;
  dirty.events.push({ at: "2026-12-21T07:59:02.000Z", code: secret }, { at: secret, code: "task_held" });
  const text = JSON.stringify(m.buildDiagnostics(dirty));
  for (const word of ["SENTINEL", "私人内容", "secret_handle", "1870000000000000001"]) assert.ok(!text.includes(word), `报告中出现了 ${word}`);
});
