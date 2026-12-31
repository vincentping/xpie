// 关注列表同步的流程控制，在管理页运行。请求由内容脚本在 x.com 标签页中执行，
// 这里只决定下一步：翻页、等待、停止。依赖注入，便于单元测试。
//
// 规则：只拉当前登录账号；单线程；页间 1.2–2 秒随机；开始时绑定账号，账号变化或
// 401/403 立即停止；429 立即停止整个同步、不换通道；某页无法解析时结果为“未知”并停止，不当作空列表。

import { parseFriendshipsLookup, parseGraphqlListPage, parseRestListPage, type ListKind, type ListPageResult, type Relationship } from "../x/social_lists.ts";
import type { XUser } from "../x/timeline.ts";

/**
 * REST 通道依次尝试的地址：第一页在第一个地址上返回 404 或请求没有完成（例如跨域被拒）时
 * 换第二个；429、401/403 等不换。
 */
export const REST_BASES = ["api.x.com", "x.com/i/api"] as const;
export type RestBase = (typeof REST_BASES)[number];

/** 一页的请求：内容脚本按这些字段拼出固定的网址，不接受任意路径。 */
export type ListPageRequest = { channel: "rest"; kind: ListKind; base: RestBase; cursor: string };

/** 速率限制响应头。 */
export type RateLimit = { limit: number | null; remaining: number | null; reset: number | null };

/** 内容脚本执行一次请求的结果。account_id 是请求时 x.com 页面上登录账号的 rest_id（未登录为 null）。 */
export type FetchOutcome =
  | { ok: true; http_status: number; body: string; account_id: string | null; rate_limit: RateLimit }
  | { ok: false; error: string };

export type SyncDeps = {
  fetchPage(request: ListPageRequest): Promise<FetchOutcome>;
  sleep(ms: number): Promise<void>;
  random(): number;
  now(): number;
  /** 用户点了“停止”。 */
  cancelled(): boolean;
  onProgress?(progress: SyncProgress): void;
};

/** 关注列表的三个通道。 */
export type SyncChannel = "rest" | "graphql" | "scroll";

export type PageLog = {
  index: number;
  /** 请求地址：REST 为 api.x.com 或 x.com/i/api；GraphQL、滚动为 x.com。 */
  base: string;
  http_status: number;
  users: number;
  elapsed_ms: number;
  rate_limit: RateLimit;
};

export type SyncProgress = { pages: number; users: number };

export type StopReason =
  | "rate_limited"
  | "unauthorized"
  | "account_changed"
  | "not_logged_in"
  | "unknown_page"
  | "unavailable"
  | "http_error"
  | "fetch_failed"
  | "cancelled"
  | "too_many_pages"
  | "wrong_page"
  | "no_first_page"
  | "stalled"
  | "not_ready";

export type SyncResult = {
  status: "complete" | "stopped";
  reason: StopReason | null;
  detail: string | null;
  kind: ListKind;
  channel: SyncChannel;
  account_id: string | null;
  /** 按接口返回顺序，去重。停止时是停止前已拿到的部分，不是完整列表。 */
  users: XUser[];
  pages: PageLog[];
  started_at: number;
  elapsed_ms: number;
};

/** 页间延时 1.2–2 秒随机。 */
export const PAGE_DELAY_MIN_MS = 1200;
export const PAGE_DELAY_MAX_MS = 2000;
/** 安全上限：作者账号约 300–400 人，200/页只需 2 页。 */
export const MAX_PAGES = 50;

export async function syncRestList(kind: ListKind, deps: SyncDeps): Promise<SyncResult> {
  const startedAt = deps.now();
  const users = new Map<string, XUser>();
  const pages: PageLog[] = [];
  let account: string | null = null;
  let baseIndex = 0;
  let cursor = "-1";

  const finish = (status: SyncResult["status"], reason: StopReason | null, detail: string | null = null): SyncResult => ({
    status,
    reason,
    detail,
    kind,
    channel: "rest",
    account_id: account,
    users: [...users.values()],
    pages,
    started_at: startedAt,
    elapsed_ms: deps.now() - startedAt,
  });

  for (;;) {
    if (deps.cancelled()) return finish("stopped", "cancelled");
    if (pages.length >= MAX_PAGES) return finish("stopped", "too_many_pages");
    const base = REST_BASES[baseIndex] as RestBase;
    const requestedAt = deps.now();
    const outcome = await deps.fetchPage({ channel: "rest", kind, base, cursor });
    const canSwitchBase = pages.length === 0 && baseIndex + 1 < REST_BASES.length;
    if (!outcome.ok && canSwitchBase) {
      baseIndex += 1;
      continue;
    }
    if (!outcome.ok) return finish("stopped", "fetch_failed", outcome.error);

    // 账号绑定：第一页时绑定，之后每页核对。
    if (outcome.account_id === null) return finish("stopped", "not_logged_in");
    if (account === null) account = outcome.account_id;
    else if (outcome.account_id !== account) return finish("stopped", "account_changed", `开始时 ${account}，现在 ${outcome.account_id}`);

    const status = outcome.http_status;
    if (status === 429) return finish("stopped", "rate_limited", `第 ${pages.length + 1} 页`);
    if (status === 401 || status === 403) return finish("stopped", "unauthorized", `HTTP ${status}`);
    if (status === 404 && canSwitchBase) {
      baseIndex += 1;
      continue;
    }
    if (status === 404) return finish("stopped", "unavailable", `${base} 返回 404`);
    if (status < 200 || status > 299) return finish("stopped", "http_error", `HTTP ${status}`);

    const parsed: ListPageResult = parseRestListPage(outcome.body);
    if (parsed.status === "unknown") return finish("stopped", "unknown_page", parsed.reason);
    for (const user of parsed.page.users) if (!users.has(user.rest_id)) users.set(user.rest_id, user);
    pages.push({
      index: pages.length + 1,
      base,
      http_status: status,
      users: parsed.page.users.length,
      elapsed_ms: deps.now() - requestedAt,
      rate_limit: outcome.rate_limit,
    });
    deps.onProgress?.({ pages: pages.length, users: users.size });

    if (parsed.page.next_cursor === null) return finish("complete", null);
    cursor = parsed.page.next_cursor;
    await deps.sleep(PAGE_DELAY_MIN_MS + Math.floor(deps.random() * (PAGE_DELAY_MAX_MS - PAGE_DELAY_MIN_MS)));
  }
}

/** GraphQL 一页的请求：cursor 为 null 表示第一页。 */
export type GraphqlPageRequest = { kind: ListKind; cursor: string | null };

export type GraphqlSyncDeps = Omit<SyncDeps, "fetchPage"> & { fetchPage(request: GraphqlPageRequest): Promise<FetchOutcome> };

/** GraphQL 每页约 50 人；作者账号约 8 页。 */
export const MAX_GRAPHQL_PAGES = 100;

/** 响应中 errors 的摘要（用来看被拒的原因）：code 与 message，最多 3 条，每条 120 字符。 */
export function errorsSummary(body: string): string | null {
  try {
    const json = JSON.parse(body) as { errors?: unknown };
    if (!Array.isArray(json.errors)) return null;
    return json.errors
      .slice(0, 3)
      .map((e) => {
        const r = (typeof e === "object" && e !== null ? e : {}) as Record<string, unknown>;
        return `${typeof r.code === "number" ? r.code : "?"} ${typeof r.message === "string" ? r.message.slice(0, 120) : ""}`.trim();
      })
      .join("；");
  } catch {
    return null;
  }
}

/**
 * GraphQL 列表同步。规则与 REST 通道相同：429 整个同步停止；401/403、账号变化、
 * 未登录停止；某页无法解析时为“未知”并停止。被拒时不重试；停止说明中带 HTTP 状态与 errors 摘要。
 */
export async function syncGraphqlList(kind: ListKind, deps: GraphqlSyncDeps): Promise<SyncResult> {
  const startedAt = deps.now();
  const users = new Map<string, XUser>();
  const pages: PageLog[] = [];
  let account: string | null = null;
  let cursor: string | null = null;

  const finish = (status: SyncResult["status"], reason: StopReason | null, detail: string | null = null): SyncResult => ({
    status,
    reason,
    detail,
    kind,
    channel: "graphql",
    account_id: account,
    users: [...users.values()],
    pages,
    started_at: startedAt,
    elapsed_ms: deps.now() - startedAt,
  });

  for (;;) {
    if (deps.cancelled()) return finish("stopped", "cancelled");
    if (pages.length >= MAX_GRAPHQL_PAGES) return finish("stopped", "too_many_pages");
    const requestedAt = deps.now();
    const outcome = await deps.fetchPage({ kind, cursor });
    if (!outcome.ok) return finish("stopped", pages.length === 0 ? "not_ready" : "fetch_failed", outcome.error);

    if (outcome.account_id === null) return finish("stopped", "not_logged_in");
    if (account === null) account = outcome.account_id;
    else if (outcome.account_id !== account) return finish("stopped", "account_changed", `开始时 ${account}，现在 ${outcome.account_id}`);

    const status = outcome.http_status;
    const detail = (): string => [`第 ${pages.length + 1} 页 HTTP ${status}`, errorsSummary(outcome.body)].filter(Boolean).join("：");
    if (status === 429) return finish("stopped", "rate_limited", detail());
    if (status === 401 || status === 403) return finish("stopped", "unauthorized", detail());
    if (status === 404) return finish("stopped", "unavailable", detail());
    if (status < 200 || status > 299) return finish("stopped", "http_error", detail());

    const parsed: ListPageResult = parseGraphqlListPage(outcome.body);
    if (parsed.status === "unknown") return finish("stopped", "unknown_page", [parsed.reason, errorsSummary(outcome.body)].filter(Boolean).join("："));
    for (const user of parsed.page.users) if (!users.has(user.rest_id)) users.set(user.rest_id, user);
    pages.push({
      index: pages.length + 1,
      base: "x.com",
      http_status: status,
      users: parsed.page.users.length,
      elapsed_ms: deps.now() - requestedAt,
      rate_limit: outcome.rate_limit,
    });
    deps.onProgress?.({ pages: pages.length, users: users.size });

    if (parsed.page.next_cursor === null) return finish("complete", null);
    cursor = parsed.page.next_cursor;
    await deps.sleep(PAGE_DELAY_MIN_MS + Math.floor(deps.random() * (PAGE_DELAY_MAX_MS - PAGE_DELAY_MIN_MS)));
  }
}

/** 响应体的最大字符数（列表一页 200 人约 300 KB）。 */
export const MAX_LIST_BODY_CHARS = 8 * 1024 * 1024;

function nullableCount(value: unknown): number | null {
  if (value === null) return null;
  if (Number.isSafeInteger(value) && (value as number) >= 0) return value as number;
  throw new Error("invalid");
}

/** 管理页收到的内容脚本回复：校验后返回新对象；不合规时当作请求失败。 */
export function parseFetchOutcome(value: unknown): FetchOutcome {
  try {
    if (typeof value !== "object" || value === null) throw new Error("invalid");
    const v = value as Record<string, unknown>;
    if (v.ok === false) {
      return { ok: false, error: typeof v.error === "string" ? v.error.slice(0, 200) : "请求失败" };
    }
    if (v.ok !== true) throw new Error("invalid");
    const status = v.http_status;
    if (!Number.isInteger(status) || (status as number) < 0 || (status as number) > 599) throw new Error("invalid");
    if (typeof v.body !== "string" || v.body.length > MAX_LIST_BODY_CHARS) throw new Error("invalid");
    const account = v.account_id;
    if (account !== null && (typeof account !== "string" || !/^\d{1,25}$/.test(account))) throw new Error("invalid");
    const rate = v.rate_limit as Record<string, unknown> | null;
    if (typeof rate !== "object" || rate === null) throw new Error("invalid");
    return {
      ok: true,
      http_status: status as number,
      body: v.body,
      account_id: account,
      rate_limit: { limit: nullableCount(rate.limit), remaining: nullableCount(rate.remaining), reset: nullableCount(rate.reset) },
    };
  } catch {
    return { ok: false, error: "x.com 页面的回复格式不对" };
  }
}

export type LookupRun = {
  status: "ok" | "stopped";
  reason: StopReason | null;
  detail: string | null;
  account_id: string | null;
  requested: number;
  relationships: Relationship[];
  http_status: number | null;
  elapsed_ms: number;
  rate_limit: RateLimit | null;
};

/**
 * friendships/lookup 一次（最多 100 个 ID）。与列表同步相同的停止规则；account 是要核对的绑定账号，
 * base 用列表同步时实际成功的地址。
 */
export async function runLookup(
  ids: string[],
  account: string,
  base: RestBase,
  deps: { fetchLookup(base: RestBase, ids: string[]): Promise<FetchOutcome>; now(): number },
): Promise<LookupRun> {
  const started = deps.now();
  const outcome = await deps.fetchLookup(base, ids);
  const done = (status: LookupRun["status"], reason: StopReason | null, detail: string | null, relationships: Relationship[] = []): LookupRun => ({
    status,
    reason,
    detail,
    account_id: outcome.ok ? outcome.account_id : null,
    requested: ids.length,
    relationships,
    http_status: outcome.ok ? outcome.http_status : null,
    elapsed_ms: deps.now() - started,
    rate_limit: outcome.ok ? outcome.rate_limit : null,
  });
  if (!outcome.ok) return done("stopped", "fetch_failed", outcome.error);
  if (outcome.account_id === null) return done("stopped", "not_logged_in", null);
  if (outcome.account_id !== account) return done("stopped", "account_changed", null);
  if (outcome.http_status === 429) return done("stopped", "rate_limited", null);
  if (outcome.http_status === 401 || outcome.http_status === 403) return done("stopped", "unauthorized", `HTTP ${outcome.http_status}`);
  if (outcome.http_status < 200 || outcome.http_status > 299) return done("stopped", "http_error", `HTTP ${outcome.http_status}`);
  const parsed = parseFriendshipsLookup(outcome.body);
  if (parsed.status === "unknown") return done("stopped", "unknown_page", parsed.reason);
  return done("ok", null, null, parsed.relationships);
}
