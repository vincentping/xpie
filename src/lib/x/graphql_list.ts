// GraphQL 关注列表通道用到的纯函数：从网页自己的请求中学到的模板、签名路径、请求网址。
// 不发请求。queryId 与 features 只从网页自己的 Followers / Following 请求中学习，不写死。

import { isListOperation, type ListOperation } from "./social_lists.ts";

/** 从网页自己的请求学到的模板。variables 不含 userId、cursor（由执行方按账号与游标填）。 */
export type ListTemplate = {
  operation: ListOperation;
  query_id: string;
  /** 只含布尔值的对象。 */
  features: Record<string, boolean>;
  /** 只含布尔值或 1–100 整数的对象。 */
  variables: Record<string, boolean | number>;
  field_toggles: Record<string, boolean> | null;
};

const QUERY_ID = /^[A-Za-z0-9_-]{10,40}$/;
const KEY = /^[A-Za-z0-9_]{1,100}$/;
/** 一个模板的对象最多这么多项（features 实测约 40 项）。 */
const MAX_KEYS = 200;

/** transaction-id 的签名路径：只能是 `/i/api/graphql/<queryId>/Followers` 或 `…/Following`（架构 §5a）。 */
export const TID_PATH = /^\/i\/api\/graphql\/[A-Za-z0-9_-]{10,40}\/(?:Followers|Following)$/;

export function isTidPath(value: unknown): value is string {
  return typeof value === "string" && TID_PATH.test(value);
}

/** transaction-id 的格式：Base64，不超过 200 字符；X 生成出错时返回的 `e:…`（Base64 编码）不算。 */
export const MAX_TID_CHARS = 200;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export function isTransactionId(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_TID_CHARS || !BASE64.test(value)) return false;
  // X 生成出错时返回 btoa(`e:${错误}`)。
  try {
    return !atob(value).startsWith("e:");
  } catch {
    return false;
  }
}

function boolRecord(value: unknown): Record<string, boolean> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_KEYS) return null;
  const out: Record<string, boolean> = {};
  for (const [key, v] of entries) {
    if (!KEY.test(key) || typeof v !== "boolean") return null;
    out[key] = v;
  }
  return out;
}

function variablesRecord(value: unknown): Record<string, boolean | number> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > MAX_KEYS) return null;
  const out: Record<string, boolean | number> = {};
  for (const [key, v] of entries) {
    if (key === "userId" || key === "cursor") return null;
    if (!KEY.test(key)) return null;
    if (typeof v === "boolean" || (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100)) out[key] = v as boolean | number;
    else return null;
  }
  return out;
}

/** 校验一个模板；合规时返回只含约定字段的新对象。 */
export function parseListTemplate(value: unknown): ListTemplate | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if (!isListOperation(v.operation) || typeof v.query_id !== "string" || !QUERY_ID.test(v.query_id)) return null;
  const features = boolRecord(v.features);
  const variables = variablesRecord(v.variables);
  const fieldToggles = v.field_toggles === null ? null : boolRecord(v.field_toggles);
  if (features === null || variables === null || (v.field_toggles !== null && fieldToggles === null)) return null;
  return { operation: v.operation, query_id: v.query_id, features, variables, field_toggles: fieldToggles };
}

function jsonParam(params: URLSearchParams, name: string): unknown {
  const raw = params.get(name);
  if (raw === null || raw.length > 64 * 1024) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** 从网页自己的 Followers / Following 请求网址学模板（page_bridge 中调用）。不合规时返回 null。 */
export function listTemplateFromUrl(url: string, base: string): ListTemplate | null {
  try {
    const parsed = new URL(url, base);
    const match = /^\/i\/api\/graphql\/([^/]+)\/([^/]+)$/.exec(parsed.pathname);
    if (match === null) return null;
    const variables = jsonParam(parsed.searchParams, "variables");
    if (typeof variables !== "object" || variables === null || Array.isArray(variables)) return null;
    const { userId: _userId, cursor: _cursor, ...rest } = variables as Record<string, unknown>;
    const toggles = jsonParam(parsed.searchParams, "fieldToggles");
    return parseListTemplate({
      operation: match[2],
      query_id: match[1],
      features: jsonParam(parsed.searchParams, "features"),
      variables: rest,
      field_toggles: toggles === undefined ? null : toggles,
    });
  } catch {
    return null;
  }
}

export function listPath(template: ListTemplate): string {
  return `/i/api/graphql/${template.query_id}/${template.operation}`;
}

/** 按模板、账号与游标拼出请求网址。variables 的顺序：userId、count、cursor，其余照网页。 */
export function graphqlListUrl(template: ListTemplate, account: string, cursor: string | null): string {
  const { count, ...rest } = template.variables;
  const variables: Record<string, unknown> = { userId: account };
  if (count !== undefined) variables.count = count;
  if (cursor !== null) variables.cursor = cursor;
  Object.assign(variables, rest);
  const query = [`variables=${encodeURIComponent(JSON.stringify(variables))}`, `features=${encodeURIComponent(JSON.stringify(template.features))}`];
  if (template.field_toggles !== null) query.push(`fieldToggles=${encodeURIComponent(JSON.stringify(template.field_toggles))}`);
  return `https://x.com${listPath(template)}?${query.join("&")}`;
}
