// 管理页：关注列表同步的显示。内容一律按文本渲染。

import type { SocialState } from "../store/social_cache.ts";
import type { LookupRun, StopReason, SyncResult } from "../x_api/list_sync.ts";

export type SocialViewElements = { runs: HTMLElement; lookups: HTMLElement };

export const STOP_REASON_LABELS: Record<StopReason, string> = {
  rate_limited: "遇到 429，整个同步已停止；稍后手动重试，不会换通道继续",
  unauthorized: "登录失效（401/403），请刷新 x.com 页面",
  account_changed: "账号变了，已停止，请刷新 x.com 页面",
  not_logged_in: "x.com 页面没有登录",
  unknown_page: "某页无法解析，结果为“未知”，不当作空列表",
  unavailable: "通道不可用（404）",
  http_error: "HTTP 错误",
  fetch_failed: "请求没有完成",
  cancelled: "已手动停止",
  too_many_pages: "页数超过安全上限",
  wrong_page: "x.com 标签页不在对应的列表页上",
  no_first_page: "还没有收到这个列表的第一页：请在 x.com 上刷新自己的列表页后再点",
  stalled: "连续多次滚动都没有新的一页",
  not_ready: "通道不可用",
};

/** 停止原因的说明：有具体说明（如“当前窗口的活动标签页不是 x.com”）时用它，否则用通用说明。 */
function stopText(reason: StopReason | null, detail: string | null): string {
  return detail ?? (reason === null ? "" : STOP_REASON_LABELS[reason]);
}

/** 一次列表同步结束后的状态行。 */
export function syncStatusText(result: SyncResult): string {
  if (result.status === "complete") return `${result.kind} 完成：${result.users.length} 人，${result.pages.length} 页。`;
  if (result.reason === "not_ready") return `GraphQL 通道不可用：${result.detail ?? ""}`;
  return `${result.kind} 已停止，结果不完整：${stopText(result.reason, result.detail)}`;
}

/** 一次关系复查结束后的状态行。 */
export function lookupStatusText(lookup: LookupRun): string {
  return lookup.status === "ok" ? `复查完成：${lookup.relationships.length} 个。` : `复查已停止：${stopText(lookup.reason, lookup.detail)}`;
}

function row(doc: Document, tag: "td" | "th", values: string[]): HTMLElement {
  const tr = doc.createElement("tr");
  for (const value of values) {
    const cell = doc.createElement(tag);
    cell.textContent = value;
    tr.append(cell);
  }
  return tr;
}

function seconds(ms: number): string {
  return (ms / 1000).toFixed(1);
}

export function renderSocial(view: SocialViewElements, state: SocialState): void {
  const doc = view.runs.ownerDocument;
  const header = row(doc, "th", ["列表", "通道", "结果", "人数", "页数", "每页人数", "耗时（秒）", "地址", "剩余额度", "说明"]);
  const rows = state.runs.map((r) =>
    row(doc, "td", [
      r.kind === "followers" ? "Followers" : "Following",
      r.channel,
      r.status === "complete" ? "完整" : "已停止（不完整）",
      String(r.users.length),
      String(r.pages.length),
      r.pages.map((p) => p.users).join(" / "),
      seconds(r.elapsed_ms),
      [...new Set(r.pages.map((p) => p.base))].join("、"),
      r.pages.map((p) => p.rate_limit.remaining ?? "?").join(" / "),
      r.reason === null ? "" : `${STOP_REASON_LABELS[r.reason]}${r.detail === null ? "" : `（${r.detail}）`}`,
    ]),
  );
  view.runs.replaceChildren(header, ...rows);

  const lookupHeader = row(doc, "th", ["请求的 ID", "返回", "结果", "HTTP", "耗时（秒）", "说明"]);
  const lookupRows = state.lookups.map((l) =>
    row(doc, "td", [
      String(l.requested),
      String(l.relationships.length),
      l.status === "ok" ? "成功" : "已停止",
      l.http_status === null ? "" : String(l.http_status),
      seconds(l.elapsed_ms),
      l.reason === null ? "" : `${STOP_REASON_LABELS[l.reason]}${l.detail === null ? "" : `（${l.detail}）`}`,
    ]),
  );
  view.lookups.replaceChildren(lookupHeader, ...lookupRows);
}
