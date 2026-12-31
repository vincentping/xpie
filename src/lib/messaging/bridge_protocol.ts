// page_bridge（MAIN world）与内容脚本（ISOLATED）之间的 window.postMessage 约定。
// 网页脚本也能发同样的消息，所以接收方一律当作不可信数据校验。

import { isWriteOperation, type WriteOperation } from "../x/actions.ts";
import { isCapturedOperation, type CapturedOperation } from "../x/timeline.ts";
import { isListOperation, type ListOperation } from "../x/social_lists.ts";
import { MAX_REQUEST_BODY_CHARS } from "../intercept/request_hooks.ts";
import { parseListTemplate, type ListTemplate } from "../x/graphql_list.ts";

export const BRIDGE_CHANNEL = "xpie";

/** operation 名称的格式：字母、数字、下划线，1–64 个字符。 */
export const OPERATION_PATTERN = /^[A-Za-z0-9_]{1,64}$/;

/** page_bridge → 内容脚本：看到一次 GraphQL 请求。 */
export type SeenMessage = { channel: typeof BRIDGE_CHANNEL; type: "seen"; operation: string };
/** 单条 response 消息中响应体的最大字符数；超过时 page_bridge 只发送大小（body 为 null）。 */
export const MAX_RESPONSE_CHARS = 8 * 1024 * 1024;

/** page_bridge → 内容脚本：一个需要解析的响应。body 为 null 表示超过大小上限，未发送原文。 */
export type ResponseMessage = {
  channel: typeof BRIDGE_CHANNEL;
  type: "response";
  operation: CapturedOperation;
  status: number;
  size: number;
  body: string | null;
};
/** action 消息中响应体的最大字符数；写操作的响应很小，超过时 body 为 null（结果记为未确认）。 */
export const MAX_ACTION_RESPONSE_CHARS = 1024 * 1024;
export { MAX_REQUEST_BODY_CHARS };

/**
 * page_bridge → 内容脚本：用户自己的一次写操作。request_body 是网页发出的字符串请求体
 * （没有或超过上限时为 null）；body 为 null 表示响应超过大小上限。
 */
export type ActionMessage = {
  channel: typeof BRIDGE_CHANNEL;
  type: "action";
  operation: WriteOperation;
  status: number;
  request_body: string | null;
  body: string | null;
};
/**
 * page_bridge → 内容脚本：网页自己请求的关注列表一页。user_id、cursor 取自请求网址的 variables；
 * body 为 null 表示超过大小上限。
 */
export type ListResponseMessage = {
  channel: typeof BRIDGE_CHANNEL;
  type: "list_response";
  operation: ListOperation;
  status: number;
  user_id: string | null;
  cursor: string | null;
  body: string | null;
};

/**
 * page_bridge → 内容脚本：网页自己的 Followers / Following 请求的模板（queryId 与 features
 * 只从网页自己的请求中学）。只有 queryId、features、fieldToggles 与 userId、cursor 以外的 variables。
 */
export type ListTemplateMessage = { channel: typeof BRIDGE_CHANNEL; type: "list_template"; template: ListTemplate };

/**
 * page_bridge → 内容脚本：用户点 X 翻译按钮后，网页自己的请求体与 HTTP 200 的响应体。
 * 没有字符串请求体、或任何一个超过上限（与 action 相同）时不发送。
 */
export type TranslationMessage = { channel: typeof BRIDGE_CHANNEL; type: "translation"; request_body: string; body: string };

/** Bearer token 的格式（网页自己的 GraphQL 请求所带的 authorization 头）。 */
const BEARER = /^Bearer [A-Za-z0-9%=_-]{20,300}$/;

export function isBearer(value: unknown): value is string {
  return typeof value === "string" && BEARER.test(value);
}

/**
 * page_bridge → 内容脚本：网页请求所带的 Bearer token。网页能伪造这条消息，
 * 后果只是内容脚本的请求失败，不会越权。
 */
export type AuthMessage = { channel: typeof BRIDGE_CHANNEL; type: "auth"; bearer: string };
/** page_bridge → 内容脚本：page_bridge 已就绪，请回复 content_ready。 */
export type BridgeHelloMessage = { channel: typeof BRIDGE_CHANNEL; type: "bridge_hello" };
/** 内容脚本 → page_bridge：内容脚本已开始接收，可以发送缓存的消息。 */
export type ContentReadyMessage = { channel: typeof BRIDGE_CHANNEL; type: "content_ready" };

export function isValidOperation(value: unknown): value is string {
  return typeof value === "string" && OPERATION_PATTERN.test(value);
}

function fieldsOf(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const record = data as Record<string, unknown>;
  return record.channel === BRIDGE_CHANNEL ? record : null;
}

export type FromBridgeMessage =
  | SeenMessage
  | ResponseMessage
  | ActionMessage
  | AuthMessage
  | ListResponseMessage
  | ListTemplateMessage
  | TranslationMessage
  | BridgeHelloMessage;

function parseListResponse(fields: Record<string, unknown>): ListResponseMessage | null {
  const { operation, status, user_id: userId, cursor, body } = fields;
  if (!isListOperation(operation)) return null;
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) return null;
  if (userId !== null && (typeof userId !== "string" || !/^\d{1,25}$/.test(userId))) return null;
  if (!nullableText(cursor, 200) || !nullableText(body, MAX_RESPONSE_CHARS)) return null;
  return { channel: BRIDGE_CHANNEL, type: "list_response", operation, status: status as number, user_id: userId, cursor, body };
}

function nullableText(value: unknown, max: number): value is string | null {
  return value === null || (typeof value === "string" && value.length <= max);
}

function parseTranslationMessage(fields: Record<string, unknown>): TranslationMessage | null {
  const { request_body: requestBody, body } = fields;
  if (!nullableText(requestBody, MAX_REQUEST_BODY_CHARS) || !nullableText(body, MAX_ACTION_RESPONSE_CHARS)) return null;
  return requestBody === null || body === null ? null : { channel: BRIDGE_CHANNEL, type: "translation", request_body: requestBody, body };
}

function parseAction(fields: Record<string, unknown>): ActionMessage | null {
  const { operation, status, request_body: requestBody, body } = fields;
  if (!isWriteOperation(operation)) return null;
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) return null;
  if (!nullableText(requestBody, MAX_REQUEST_BODY_CHARS) || !nullableText(body, MAX_ACTION_RESPONSE_CHARS)) return null;
  return { channel: BRIDGE_CHANNEL, type: "action", operation, status: status as number, request_body: requestBody, body };
}

function parseResponse(fields: Record<string, unknown>): ResponseMessage | null {
  const { operation, status, size, body } = fields;
  if (!isCapturedOperation(operation)) return null;
  if (!Number.isInteger(status) || (status as number) < 100 || (status as number) > 599) return null;
  if (!Number.isSafeInteger(size) || (size as number) < 0) return null;
  if (body === null) {
    if ((size as number) <= MAX_RESPONSE_CHARS) return null;
  } else if (typeof body !== "string" || body.length !== size || body.length > MAX_RESPONSE_CHARS) {
    return null;
  }
  return { channel: BRIDGE_CHANNEL, type: "response", operation, status: status as number, size: size as number, body };
}

/** 内容脚本收到的消息：合规时返回只含约定字段的新对象，否则返回 null。 */
export function parseFromBridge(data: unknown): FromBridgeMessage | null {
  const fields = fieldsOf(data);
  if (fields === null) return null;
  if (fields.type === "bridge_hello") return { channel: BRIDGE_CHANNEL, type: "bridge_hello" };
  if (fields.type === "response") return parseResponse(fields);
  if (fields.type === "action") return parseAction(fields);
  if (fields.type === "translation") return parseTranslationMessage(fields);
  // 产品构建不接收这几种：产品的 page_bridge 不发，只有网页伪造才会有。
  if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__) {
    if (fields.type === "seen" && isValidOperation(fields.operation)) {
      return { channel: BRIDGE_CHANNEL, type: "seen", operation: fields.operation };
    }
    if (fields.type === "list_response") return parseListResponse(fields);
    if (fields.type === "list_template") {
      const template = parseListTemplate(fields.template);
      return template === null ? null : { channel: BRIDGE_CHANNEL, type: "list_template", template };
    }
    if (fields.type === "auth") return isBearer(fields.bearer) ? { channel: BRIDGE_CHANNEL, type: "auth", bearer: fields.bearer } : null;
  }
  return null;
}

/** page_bridge 收到的消息是否为 content_ready。 */
export function isContentReady(data: unknown): boolean {
  return fieldsOf(data)?.type === "content_ready";
}
