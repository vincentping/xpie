// 内容脚本侧：执行管理页发来的预定义请求（架构 §2：管理页驱动，内容脚本带登录状态请求）。
//
// 只接受本扩展管理页发来的、登记过的指令；网址由这里按校验过的字段拼出，不接受任意路径。
// 请求头：网页自己用的 Bearer token（page_bridge 从网页请求中学到）、`x-csrf-token` = Cookie `ct0`。
// 账号：Cookie `twid`（`u=<rest_id>`），随每个结果返回，由管理页做账号绑定。
// Cookie 只在这里读取、只用于请求头和账号核对，不上报、不保存。

import { REST_BASES, type FetchOutcome, type RateLimit, type RestBase } from "./list_sync.ts";
import type { ListKind } from "../x/social_lists.ts";
import type { ScrollOutcome } from "./scroll_sync.ts";
import { graphqlListUrl, listPath, type ListTemplate } from "../x/graphql_list.ts";
import { isFromManager } from "../messaging/manager_sender.ts";

export type FetchListPageCommand = { type: "fetch_list_page"; channel: "rest"; kind: ListKind; base: RestBase; cursor: string };
export type FetchLookupCommand = { type: "fetch_lookup"; base: RestBase; user_ids: string[] };
/** C.3：在 x.com 标签页上滚动一屏，让网页自己请求下一页列表。不发任何请求。 */
export type ScrollListCommand = { type: "scroll_list"; kind: ListKind };
/** C.2：GraphQL 列表一页。cursor 为 null 表示第一页。网址由内容脚本按网页自己的请求模板拼出。 */
export type FetchGraphqlListPageCommand = { type: "fetch_graphql_list_page"; kind: ListKind; cursor: string | null };
export type XApiCommand = FetchListPageCommand | FetchLookupCommand | FetchGraphqlListPageCommand;
export type ManagerCommand = XApiCommand | ScrollListCommand;

/** friendships/lookup 一次最多 100 个 ID。 */
export const MAX_LOOKUP_IDS = 100;
/** REST 列表每页 200 人。 */
export const REST_PAGE_SIZE = 200;

const ID = /^\d{1,25}$/;
const CURSOR = /^-?\d{1,25}$/;
/** GraphQL 列表的游标（实测形如 `1849…|1849…`）：可见 ASCII，不超过 200 字符。 */
const GRAPHQL_CURSOR = /^[\x21-\x7e]{1,200}$/;

/** chrome.runtime.MessageSender 中用到的字段。 */
export type CommandSender = { id?: string; tab?: unknown; url?: string };

/** 指令须来自本扩展的管理页（manager_sender.ts）。合规时返回只含约定字段的新对象。 */
export function parseXApiCommand(message: unknown, sender: CommandSender, extensionId: string): ManagerCommand | null {
  if (!isFromManager(sender, extensionId)) return null;
  if (typeof message !== "object" || message === null) return null;
  const m = message as Record<string, unknown>;
  if (m.type === "scroll_list") {
    return m.kind === "followers" || m.kind === "following" ? { type: "scroll_list", kind: m.kind } : null;
  }
  if (m.type === "fetch_graphql_list_page") {
    if (m.kind !== "followers" && m.kind !== "following") return null;
    const cursor = m.cursor;
    if (cursor !== null && (typeof cursor !== "string" || !GRAPHQL_CURSOR.test(cursor))) return null;
    return { type: "fetch_graphql_list_page", kind: m.kind, cursor };
  }
  const base = (REST_BASES as readonly unknown[]).includes(m.base) ? (m.base as RestBase) : null;
  if (base === null) return null;
  if (m.type === "fetch_list_page") {
    if (m.channel !== "rest") return null;
    if (m.kind !== "followers" && m.kind !== "following") return null;
    if (typeof m.cursor !== "string" || !CURSOR.test(m.cursor)) return null;
    return { type: "fetch_list_page", channel: "rest", kind: m.kind, base, cursor: m.cursor };
  }
  if (m.type === "fetch_lookup") {
    const ids = m.user_ids;
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_LOOKUP_IDS) return null;
    if (!ids.every((id) => typeof id === "string" && ID.test(id)) || new Set(ids).size !== ids.length) return null;
    return { type: "fetch_lookup", base, user_ids: [...ids] as string[] };
  }
  return null;
}

function origin(base: RestBase): string {
  return base === "api.x.com" ? "https://api.x.com/1.1" : "https://x.com/i/api/1.1";
}

/** 按指令拼出 REST 网址。 */
export function commandUrl(command: FetchListPageCommand | FetchLookupCommand): string {
  if (command.type === "fetch_lookup") {
    return `${origin(command.base)}/friendships/lookup.json?user_id=${command.user_ids.join(",")}`;
  }
  const path = command.kind === "followers" ? "followers/list.json" : "friends/list.json";
  const params = new URLSearchParams({
    count: String(REST_PAGE_SIZE),
    cursor: command.cursor,
    skip_status: "true",
    include_user_entities: "false",
  });
  return `${origin(command.base)}/${path}?${params}`;
}

/** 从 document.cookie 中取一个 Cookie 的值。 */
export function cookieValue(cookies: string, name: string): string | null {
  for (const part of cookies.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
  }
  return null;
}

/** Cookie `twid` 形如 `u%3D123` 或 `"u=123"`：取出 rest_id。 */
export function accountFromCookies(cookies: string): string | null {
  const raw = cookieValue(cookies, "twid");
  if (raw === null) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw.replace(/^"|"$/g, ""));
  } catch {
    return null;
  }
  const match = /^u=(\d{1,25})$/.exec(decoded);
  return match?.[1] ?? null;
}

function headerNumber(headers: Headers, name: string): number | null {
  const value = headers.get(name);
  if (value === null || !/^\d{1,15}$/.test(value)) return null;
  return Number(value);
}

export type ExecutorEnv = {
  fetch: typeof fetch;
  cookies(): string;
  bearer(): string | null;
  /** GraphQL 通道：网页自己的请求模板（没学到为 null）。 */
  template?(kind: ListKind): ListTemplate | null;
  /** GraphQL 通道：向 page_bridge 要 transaction-id（生成不了、超时为 null）。 */
  transactionId?(path: string): Promise<string | null>;
};

/** 执行一个指令。不重试；HTTP 状态原样返回，由管理页判断（429 停止等）。 */
export async function executeXApiCommand(command: XApiCommand, env: ExecutorEnv): Promise<FetchOutcome> {
  const bearer = env.bearer();
  if (bearer === null) return { ok: false, error: "还没有从网页请求中得到 Bearer token，请刷新 x.com 页面后再试" };
  const cookies = env.cookies();
  const csrf = cookieValue(cookies, "ct0");
  const account = accountFromCookies(cookies);
  // 未登录：不发请求，account_id 为 null，由管理页按“未登录”停止。
  if (account === null) return { ok: true, http_status: 0, body: "", account_id: null, rate_limit: { limit: null, remaining: null, reset: null } };
  if (csrf === null) return { ok: false, error: "没有 ct0 Cookie，登录状态异常，请刷新 x.com 页面" };
  const headers: Record<string, string> = {
    authorization: bearer,
    "x-csrf-token": csrf,
    "x-twitter-auth-type": "OAuth2Session",
    "x-twitter-active-user": "yes",
  };
  let url: string;
  if (command.type === "fetch_graphql_list_page") {
    const template = env.template?.(command.kind) ?? null;
    if (template === null) return { ok: false, error: "GraphQL 通道不可用：还没有学到网页自己的列表请求，请在 x.com 上打开自己的列表页" };
    const tid = (await env.transactionId?.(listPath(template))) ?? null;
    if (tid === null) return { ok: false, error: "GraphQL 通道不可用：生成不了 transaction-id" };
    url = graphqlListUrl(template, account, command.cursor);
    headers["content-type"] = "application/json";
    headers["x-client-transaction-id"] = tid;
  } else {
    url = commandUrl(command);
  }
  let response: Response;
  try {
    response = await env.fetch(url, { method: "GET", credentials: "include", headers });
  } catch (error) {
    return { ok: false, error: `请求失败：${error instanceof Error ? error.message : String(error)}` };
  }
  const rateLimit: RateLimit = {
    limit: headerNumber(response.headers, "x-rate-limit-limit"),
    remaining: headerNumber(response.headers, "x-rate-limit-remaining"),
    reset: headerNumber(response.headers, "x-rate-limit-reset"),
  };
  let body: string;
  try {
    body = await response.text();
  } catch {
    return { ok: false, error: "读取响应失败" };
  }
  // 账号在响应之后再读一次：请求期间换了账号也能发现。
  const after = accountFromCookies(env.cookies());
  return { ok: true, http_status: response.status, body, account_id: after === account ? account : after, rate_limit: rateLimit };
}

/** 列表页的路径：`/<handle>/followers` 或 `/<handle>/following`。其他（verified_followers 等）不算。 */
export function listKindOfPath(path: string): ListKind | null {
  const match = /^\/[A-Za-z0-9_]{1,15}\/(followers|following)\/?$/.exec(path);
  return match === null ? null : (match[1] as ListKind);
}

export type ScrollEnv = { cookies(): string; path(): string; scroll(): void };

/** 执行 scroll_list：核对账号与页面后滚到底。只读 twid（账号核对），不读 ct0，不发请求。 */
export function executeScrollList(command: ScrollListCommand, env: ScrollEnv): ScrollOutcome {
  const account = accountFromCookies(env.cookies());
  const onListPage = listKindOfPath(env.path()) === command.kind;
  if (account !== null && onListPage) env.scroll();
  return { ok: true, account_id: account, on_list_page: onListPage };
}
