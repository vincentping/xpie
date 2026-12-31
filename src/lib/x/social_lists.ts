// 关注列表与关系复查的响应解析。纯函数，不发请求。
// 无法识别时返回 unknown，不返回空列表。

import { parseUserObject, type XUser } from "./timeline.ts";

export type ListKind = "followers" | "following";

/** 一页列表：用户按接口返回的顺序；next_cursor 为 null 表示没有下一页。 */
export type ListPage = { users: XUser[]; next_cursor: string | null };
export type ListPageResult = { status: "ok"; page: ListPage } | { status: "unknown"; reason: string };

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Obj) : null;
}

const ID = /^\d{1,25}$/;
const CURSOR = /^-?\d{1,25}$/;

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

/**
 * REST v1.1 `followers/list.json`、`friends/list.json`：`{users:[…], next_cursor_str}`。
 * `next_cursor_str` 为 "0" 表示末页。users 中任何一项缺少 `id_str` 即视为结构变化，返回 unknown。
 */
export function parseRestListPage(body: string): ListPageResult {
  const json = obj(parseJson(body));
  if (json === null) return { status: "unknown", reason: "响应不是 JSON 对象" };
  if (Array.isArray(json.errors)) return { status: "unknown", reason: "响应含 errors" };
  if (!Array.isArray(json.users)) return { status: "unknown", reason: "没有 users 数组" };
  const cursor = str(json.next_cursor_str);
  if (cursor === null || !CURSOR.test(cursor)) return { status: "unknown", reason: "没有 next_cursor_str" };
  const users: XUser[] = [];
  for (const item of json.users) {
    const user = obj(item);
    const id = str(user?.id_str);
    if (user === null || id === null || !ID.test(id)) return { status: "unknown", reason: "用户缺少 id_str" };
    users.push({
      rest_id: id,
      handle: str(user.screen_name),
      name: str(user.name),
      followers_count: num(user.followers_count),
      following_count: num(user.friends_count),
    });
  }
  return { status: "ok", page: { users, next_cursor: cursor === "0" ? null : cursor } };
}

/** `friendships/lookup.json` 的一项：用户与他和当前账号的关系（`connections`，如 following、followed_by）。 */
export type Relationship = { rest_id: string; handle: string | null; connections: string[] };
export type LookupResult = { status: "ok"; relationships: Relationship[] } | { status: "unknown"; reason: string };

const CONNECTION = /^[a-z_]{1,40}$/;

export function parseFriendshipsLookup(body: string): LookupResult {
  const json = parseJson(body);
  if (!Array.isArray(json)) {
    return { status: "unknown", reason: obj(json)?.errors !== undefined ? "响应含 errors" : "响应不是数组" };
  }
  const relationships: Relationship[] = [];
  for (const item of json) {
    const entry = obj(item);
    const id = str(entry?.id_str);
    if (entry === null || id === null || !ID.test(id) || !Array.isArray(entry.connections)) {
      return { status: "unknown", reason: "条目缺少 id_str 或 connections" };
    }
    const connections = entry.connections.filter((c): c is string => typeof c === "string" && CONNECTION.test(c));
    relationships.push({ rest_id: id, handle: str(entry.screen_name), connections });
  }
  return { status: "ok", relationships };
}

// —— GraphQL Followers / Following ——

/** 网页 Followers、Following 页面请求的 GraphQL operation（2026-12 实测）。 */
export const LIST_OPERATIONS = ["Followers", "Following"] as const;
export type ListOperation = (typeof LIST_OPERATIONS)[number];

export function isListOperation(value: unknown): value is ListOperation {
  return typeof value === "string" && (LIST_OPERATIONS as readonly string[]).includes(value);
}

export function listKindOf(operation: ListOperation): ListKind {
  return operation === "Followers" ? "followers" : "following";
}

/** 用户类条目：entryId 以 `user-` 开头（或模块中的 `…-user-…`），或 itemType 为 TimelineUser。 */
const USER_ENTRY_ID = /(?:^|-)user-/;

/**
 * GraphQL 用户列表的一页：遍历 instructions 中的条目，只收用户类条目自身的用户（不收嵌套的其他用户），
 * 按条目顺序；下一页游标取 cursorType 为 Bottom 的条目。末页只看 Bottom 游标：以 "0|" 开头时为末页
 * （next_cursor 为 null；实测最后一页仍有用户）。没有用户但 Bottom 游标正常的页不是末页。
 * 以下返回 unknown：不是 JSON、没有 data、找不到 instructions、有用户类条目却一个用户都没识别出来、
 * 没有 Bottom 游标（判断不了是否末页）。
 */
export function parseGraphqlListPage(body: string): ListPageResult {
  const json = obj(parseJson(body));
  if (json === null) return { status: "unknown", reason: "响应不是 JSON 对象" };
  const data = obj(json.data);
  if (data === null) return { status: "unknown", reason: Array.isArray(json.errors) ? "响应只有 errors，没有 data" : "响应没有 data" };
  const state = { instructions: 0, userEntries: 0, users: new Map<string, XUser>(), bottom: null as string | null };
  walkList(data, 0, state);
  if (state.instructions === 0) return { status: "unknown", reason: "没有找到 timeline instructions" };
  if (state.userEntries > 0 && state.users.size === 0) return { status: "unknown", reason: "有用户类条目，却没有识别出用户" };
  if (state.bottom === null) return { status: "unknown", reason: "没有 Bottom 游标，判断不了是否末页" };
  const users = [...state.users.values()];
  return { status: "ok", page: { users, next_cursor: state.bottom.startsWith("0|") ? null : state.bottom } };
}

type ListWalk = { instructions: number; userEntries: number; users: Map<string, XUser>; bottom: string | null };

function walkList(value: unknown, depth: number, state: ListWalk): void {
  if (depth > 64) return;
  if (Array.isArray(value)) {
    for (const item of value) walkList(item, depth + 1, state);
    return;
  }
  const record = obj(value);
  if (record === null) return;
  if (Array.isArray(record.instructions)) state.instructions += 1;
  if (typeof record.entryId === "string") {
    const content = obj(record.content);
    if (content?.cursorType === "Bottom" && typeof content.value === "string") state.bottom = content.value;
    if (USER_ENTRY_ID.test(record.entryId)) state.userEntries += 1;
  }
  const itemContent = obj(record.itemContent);
  if (itemContent !== null) {
    if (itemContent.itemType === "TimelineUser") state.userEntries += 1;
    const user = parseUserObject(obj(itemContent.user_results)?.result);
    if (user !== null && !state.users.has(user.rest_id)) state.users.set(user.rest_id, user);
    return; // 条目内部的其他用户（如推荐理由中的用户）不收。
  }
  for (const key of Object.keys(record)) walkList(record[key], depth + 1, state);
}
