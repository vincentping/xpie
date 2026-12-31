// “导出调试数据”：原始响应样本与解析结果，脱敏后用来制作 fixtures。
// 只含响应体，不含请求头、请求体、Cookie 与 Bearer token（读取它们只用于发请求，不保存、不导出）。
// 文件只保存到本机，不提交到仓库。

import type { CaptureCache } from "../store/capture_cache.ts";
import { missingFields } from "../store/capture_cache.ts";
import { passiveSummary, type SocialState } from "../store/social_cache.ts";

export const DEBUG_EXPORT_FORMAT = "xpie_debug_export";
export const DEBUG_EXPORT_VERSION = 1;

/** 原始响应能解析为 JSON 时以对象保存，便于阅读；否则保存原文。 */
function bodyValue(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return body;
  }
}

export function buildDebugExport(
  cache: CaptureCache,
  meta: { extension_version: string; user_agent: string; now: Date; seen?: ReadonlyMap<string, number>; social?: SocialState },
): Record<string, unknown> {
  return {
    format: DEBUG_EXPORT_FORMAT,
    format_version: DEBUG_EXPORT_VERSION,
    exported_at: meta.now.toISOString(),
    extension_version: meta.extension_version,
    user_agent: meta.user_agent,
    note: "含真实账号数据，只保存在本机，不提交到仓库；脱敏后才能制作 fixtures。",
    // 网页请求过的 GraphQL operation 名称与次数（含未采集的），用于判断 X 是否改了 operation 名称。
    seen_operations: Object.fromEntries([...(meta.seen ?? new Map<string, number>())].sort(([a], [b]) => a.localeCompare(b))),
    stats: [...cache.stats.values()],
    rejected_requests: cache.rejected,
    missing_fields: missingFields(cache),
    samples: cache.samples.map((s) => ({
      operation: s.operation,
      outcome: s.outcome,
      http_status: s.http_status,
      captured_at: s.captured_at,
      kinds: s.kinds,
      size: s.body.length,
      body: bodyValue(s.body),
    })),
    action_stats: [...cache.actionStats.values()],
    actions: [...cache.actions.values()],
    // 关注列表：每次同步的结果（含用户，按接口返回顺序）、关系复查、每种通道每种列表前 2 页原始响应。
    social_runs: meta.social?.runs ?? [],
    social_lookups: meta.social?.lookups ?? [],
    social_samples: (meta.social?.samples ?? []).map((s) => ({ ...s, size: s.body.length, body: bodyValue(s.body) })),
    // 被动收到的列表页摘要：不含用户；own 为是否是最近一次同步的账号自己的列表。
    social_passive: meta.social === undefined ? [] : passiveSummary(meta.social, [...meta.social.runs].reverse().find((r) => r.account_id !== null)?.account_id ?? null),
    posts: [...cache.posts.values()],
    users: [...cache.users.values()],
  };
}

/** 文件名：xpie_debug_YYYYMMDD_HHMMSS.json（本地时间）。 */
export function debugExportFileName(now: Date): string {
  const pad = (n: number): string => String(n).padStart(2, "0");
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `xpie_debug_${date}_${time}.json`;
}
