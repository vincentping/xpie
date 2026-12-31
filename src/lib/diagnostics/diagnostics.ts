// 诊断信息报告。只由固定字段组成，没有自由文字：每个值都按清单或格式检查，不合规就丢弃或记为 "unknown"。
// 不含帖子、备注、关注列表、用户 ID、文件夹名。纯函数；事件与计数的收集在 diagnostic_log.ts。

import { CAPTURED_OPERATIONS } from "../x/timeline.ts";
import { WRITE_OPERATIONS } from "../x/actions.ts";
import { LIST_OPERATIONS } from "../x/social_lists.ts";

export const DIAGNOSTICS_FORMAT = "xpie_diagnostics";
export const DIAGNOSTICS_VERSION = 1;

/** 事件代码。新增事件先加在这里，并在 docs/modules/diagnostics.md 中说明。 */
export const EVENT_CODES = [
  "task_held", // 任务搁置（path：有问题的文件；error：原因）
  "task_discarded", // 用户放弃搁置的任务
  "foreign_discarded", // 用户放弃属于其他工作空间的任务
  "task_failed", // 保存失败，已出队
  "paused_permission",
  "paused_folder",
  "paused_disk",
  "resumed", // 暂停解除
  "permission_granted", // 授权变化
  "permission_prompt",
  "permission_denied",
  "media_failed",
  "media_too_large",
  "media_status_conflict", // 媒体状态没有写进 meta.json
  "material_edit_failed", // 边栏中编辑、删除、下载素材时读写出错
  "contact_edit_failed", // 边栏中编辑用户的标签、备注时读写出错
  "people_unrecognized", // 用户档案或互动日志无法识别，跳过了
  "index_error", // 重建索引时出错或有无法识别的素材
  "capture_unknown", // 解析返回“未知”
  "swap_cleanup_failed",
  "settings_failed", // 设置没有写入
] as const;
export type EventCode = (typeof EVENT_CODES)[number];

export type DiagnosticEvent = { at: string; code: string; path?: string; error?: string };
export type ChannelCount = { operation: string; ok: number; unknown: number; last_http_status: number | null };

export type DiagnosticsInput = {
  now: Date;
  extension_version: string;
  user_agent: string;
  workspace: { selected: boolean; permission: string; lock: string; schema_version: number | null; materials: number };
  queue: { count: number; held: number; foreign: number; paused: string | null };
  channels: readonly ChannelCount[];
  events: readonly DiagnosticEvent[];
};

const OPERATIONS: readonly string[] = [...CAPTURED_OPERATIONS, ...WRITE_OPERATIONS, ...LIST_OPERATIONS];

/** 路径的结构与去掉 ID、文件名之后的写法；已经去掉过的再处理一次结果不变。 */
const PATHS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(workspace\.json|README\.md)$/, "$1"],
  [/^materials\/x\/(?:\d+|\{id\})\/(meta|note)\.json$/, "materials/x/{id}/$1.json"],
  [/^media\/(images|gifs|videos)\/(\d{4}-\d{2})\/[^/]+\.(jpg|png|webp|mp4)$/, "media/$1/$2/{file}.$3"],
  [/^contacts\/(?:\d+|\{id\})\.json$/, "contacts/{id}.json"],
  [/^interactions\/(\d{4}-\d{2})\.jsonl$/, "interactions/$1.jsonl"],
  [/^(published|interactions)\/(?:\d+|\{id\})\/(\d{4}-\d{2})\.jsonl$/, "$1/{id}/$2.jsonl"],
  [/^social\/(?:\d+|\{id\})\/snapshots\/(followers|following)\/[^/]+\.jsonl$/, "social/{id}/snapshots/$1/{file}.jsonl"],
  [/^social\/(?:\d+|\{id\})\/(events|checks)\/(\d{4}-\d{2})\.jsonl$/, "social/{id}/$1/$2.jsonl"],
  [/^social\/(?:\d+|\{id\})\/(users\.jsonl|state\.json)$/, "social/{id}/$1"],
];

/** 只留路径的结构；不是工作空间中约定的路径时整个换成 {path}。 */
export function redactPath(path: string): string {
  for (const [pattern, shape] of PATHS) if (pattern.test(path)) return path.replace(pattern, shape);
  return "{path}";
}

const ERROR_NAME = /^(?:[A-Z][A-Za-z]{0,40})?Error$/;

/** 异常的类型名；不是合规的类型名（如带有信息）时为 undefined。 */
export function errorName(error: unknown): string | undefined {
  const name = typeof error === "string" ? error : (error as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && ERROR_NAME.test(name) ? name : undefined;
}

function isTime(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && !Number.isNaN(Date.parse(value));
}

/** 按固定字段生成一个事件；时间或代码不合规时为 null。 */
export function cleanEvent(event: DiagnosticEvent): DiagnosticEvent | null {
  if (!isTime(event.at) || !(EVENT_CODES as readonly unknown[]).includes(event.code)) return null;
  const error = errorName(event.error);
  return {
    at: event.at,
    code: event.code,
    ...(typeof event.path === "string" ? { path: redactPath(event.path) } : {}),
    ...(error !== undefined ? { error } : {}),
  };
}

const count = (value: unknown): number => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : 0);
const pick = (value: unknown, allowed: readonly string[]): string => (typeof value === "string" && allowed.includes(value) ? value : "unknown");

/** 从 User-Agent 中只取浏览器、版本与系统。 */
function browser(userAgent: string): { name: string; version: string; platform: string } {
  const edge = /\bEdg\/(\d+(?:\.\d+){0,3})/.exec(userAgent);
  const chrome = /\bChrome\/(\d+(?:\.\d+){0,3})/.exec(userAgent);
  const platform = /Windows/.test(userAgent) ? "Windows" : /Mac OS X/.test(userAgent) ? "macOS" : /CrOS/.test(userAgent) ? "ChromeOS" : /Linux/.test(userAgent) ? "Linux" : "unknown";
  return { name: edge ? "Edge" : chrome ? "Chrome" : "unknown", version: (edge ?? chrome)?.[1] ?? "unknown", platform };
}

/** 导出的文件名，本地时间：xpie_diagnostics_YYYYMMDD_HHMMSS.json。 */
export function diagnosticsFileName(now: Date): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `xpie_diagnostics_${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.json`;
}

export function buildDiagnostics(input: DiagnosticsInput): Record<string, unknown> {
  const { workspace, queue } = input;
  return {
    format: DIAGNOSTICS_FORMAT,
    format_version: DIAGNOSTICS_VERSION,
    exported_at: input.now.toISOString(),
    extension_version: /^\d+(\.\d+){0,3}$/.test(input.extension_version) ? input.extension_version : "unknown",
    browser: browser(input.user_agent),
    workspace: {
      selected: workspace.selected === true,
      permission: pick(workspace.permission, ["granted", "prompt", "denied"]),
      lock: pick(workspace.lock, ["none", "held", "waiting"]),
      schema_version: Number.isSafeInteger(workspace.schema_version) ? workspace.schema_version : null,
      materials: count(workspace.materials),
    },
    queue: {
      count: count(queue.count),
      held: count(queue.held),
      foreign: count(queue.foreign),
      paused: queue.paused === null ? null : pick(queue.paused, ["permission", "folder", "disk"]),
    },
    channels: input.channels
      .filter((c) => OPERATIONS.includes(c.operation))
      .map((c) => ({
        operation: c.operation,
        ok: count(c.ok),
        unknown: count(c.unknown),
        last_http_status: Number.isInteger(c.last_http_status) && c.last_http_status! >= 100 && c.last_http_status! <= 599 ? c.last_http_status : null,
      })),
    events: input.events.flatMap((e) => cleanEvent(e) ?? []),
  };
}
