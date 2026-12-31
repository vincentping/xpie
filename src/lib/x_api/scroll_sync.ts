// 关注列表“拦截 + 自动滚动”通道，在管理页运行。
//
// 管理页每一步发 `scroll_list` 指令，x.com 标签页的内容脚本核对页面与账号后滚动一屏；网页自己发出
// Followers / Following 请求，经被动拦截（report_list_page）到达管理页。这里把收到的页按游标串起来：
// 从自己列表的第一页（请求没有 cursor）开始，沿 next_cursor 找下一页，直到末页。
// 只用 user_id 等于当前账号的页（只拉自己的账号）；别人的列表只计数，不进入结果。

import type { ReportListPageRequest } from "../messaging/capture_requests.ts";
import type { ListKind } from "../x/social_lists.ts";
import type { XUser } from "../x/timeline.ts";
import type { PageLog, StopReason, SyncResult } from "./list_sync.ts";

/** 管理页收到的一页（带收到的时间）。 */
export type PassiveListPage = ReportListPageRequest & { received_at: number };

/** 内容脚本执行一次滚动的结果。 */
export type ScrollOutcome = { ok: true; account_id: string | null; on_list_page: boolean } | { ok: false; error: string };

export function parseScrollOutcome(value: unknown): ScrollOutcome {
  if (typeof value !== "object" || value === null) return { ok: false, error: "内容脚本返回的格式不对" };
  const v = value as Record<string, unknown>;
  if (v.ok === false) return { ok: false, error: typeof v.error === "string" ? v.error.slice(0, 300) : "未知错误" };
  const account = v.account_id === null || (typeof v.account_id === "string" && /^\d{1,25}$/.test(v.account_id)) ? v.account_id : undefined;
  if (v.ok !== true || account === undefined || typeof v.on_list_page !== "boolean") return { ok: false, error: "内容脚本返回的格式不对" };
  return { ok: true, account_id: account, on_list_page: v.on_list_page };
}

/** 滚动间隔 1.5–3.5 秒随机。 */
export const SCROLL_DELAY_MIN_MS = 1500;
export const SCROLL_DELAY_MAX_MS = 3500;
/** 连续这么多次滚动都没有新的一页时停止。 */
export const MAX_IDLE_SCROLLS = 5;
/** 安全上限。 */
export const MAX_SCROLLS = 300;

export type Chain =
  | { status: "complete" | "partial"; users: XUser[]; pages: PassiveListPage[] }
  | { status: "no_first_page" }
  | { status: "unknown"; reason: string };

const operationOf = (kind: ListKind) => (kind === "followers" ? "Followers" : "Following");

/** 把自己列表的页按游标串起来。第一页取最近收到的那个；同一游标有多页时取最近的。 */
export function assembleChain(pages: readonly PassiveListPage[], kind: ListKind, account: string): Chain {
  const own = pages.filter((p) => p.operation === operationOf(kind) && p.user_id === account);
  const first = [...own].reverse().find((p) => p.cursor === null);
  if (first === undefined) return { status: "no_first_page" };
  const chain: PassiveListPage[] = [];
  const users = new Map<string, XUser>();
  let current: PassiveListPage | undefined = first;
  while (current !== undefined) {
    if (current.result.status === "unknown") return { status: "unknown", reason: current.result.reason };
    if (chain.includes(current)) break;
    chain.push(current);
    for (const user of current.result.users) if (!users.has(user.rest_id)) users.set(user.rest_id, user);
    const next: string | null = current.result.next_cursor;
    if (next === null) return { status: "complete", users: [...users.values()], pages: chain };
    const since: number = current.received_at;
    current = [...own].reverse().find((p): boolean => p.cursor === next && p.received_at >= since);
  }
  return { status: "partial", users: [...users.values()], pages: chain };
}

export type ScrollDeps = {
  scroll(): Promise<ScrollOutcome>;
  pages(): readonly PassiveListPage[];
  sleep(ms: number): Promise<void>;
  random(): number;
  now(): number;
  cancelled(): boolean;
  onProgress?(progress: { pages: number; users: number }): void;
};

export async function syncByScroll(kind: ListKind, deps: ScrollDeps): Promise<SyncResult> {
  const startedAt = deps.now();
  let account: string | null = null;
  let best: Extract<Chain, { status: "complete" | "partial" }> | null = null;
  let idle = 0;

  const finish = (status: SyncResult["status"], reason: StopReason | null, detail: string | null = null): SyncResult => ({
    status,
    reason,
    detail,
    kind,
    channel: "scroll",
    account_id: account,
    users: best?.users ?? [],
    pages: (best?.pages ?? []).map(
      (p, i): PageLog => ({ index: i + 1, base: "x.com", http_status: p.http_status, users: p.result.status === "ok" ? p.result.users.length : 0, elapsed_ms: 0, rate_limit: { limit: null, remaining: null, reset: null } }),
    ),
    started_at: startedAt,
    elapsed_ms: deps.now() - startedAt,
  });

  for (let scrolls = 0; ; scrolls++) {
    if (deps.cancelled()) return finish("stopped", "cancelled");
    if (scrolls >= MAX_SCROLLS) return finish("stopped", "too_many_pages");

    // 网页自己的列表请求遇到 429：整个同步停止（不论是谁的列表）。
    const limited = deps.pages().find((p) => p.received_at >= startedAt && p.operation === operationOf(kind) && p.http_status === 429);
    if (limited !== undefined) return finish("stopped", "rate_limited", "网页的列表请求返回 429");

    if (account !== null) {
      const chain = assembleChain(deps.pages(), kind, account);
      if (chain.status === "unknown") return finish("stopped", "unknown_page", chain.reason);
      if (chain.status === "no_first_page") return finish("stopped", "no_first_page");
      const grew = best === null || chain.pages.length > best.pages.length;
      best = chain;
      deps.onProgress?.({ pages: chain.pages.length, users: chain.users.length });
      if (chain.status === "complete") return finish("complete", null);
      idle = grew ? 0 : idle + 1;
      if (idle >= MAX_IDLE_SCROLLS) return finish("stopped", "stalled", `连续 ${MAX_IDLE_SCROLLS} 次滚动没有新的一页`);
    }

    const outcome = await deps.scroll();
    if (!outcome.ok) return finish("stopped", "fetch_failed", outcome.error);
    if (outcome.account_id === null) return finish("stopped", "not_logged_in");
    if (account === null) account = outcome.account_id;
    else if (outcome.account_id !== account) return finish("stopped", "account_changed", `开始时 ${account}，现在 ${outcome.account_id}`);
    if (!outcome.on_list_page) return finish("stopped", "wrong_page");

    await deps.sleep(SCROLL_DELAY_MIN_MS + Math.floor(deps.random() * (SCROLL_DELAY_MAX_MS - SCROLL_DELAY_MIN_MS)));
  }
}
