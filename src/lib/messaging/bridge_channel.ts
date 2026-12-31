// page_bridge 与内容脚本之间的握手与收发。
//
// 先后顺序：page_bridge 在 document_start 注入 MAIN world，网页脚本随后可能立即发请求，
// 而 ISOLATED 内容脚本的就绪时间不确定。做法：
// - page_bridge 在收到 content_ready 之前把消息缓存起来（有上限），并发出 bridge_hello；
// - 内容脚本启动时发出 content_ready，收到 bridge_hello 时也回复 content_ready；
// - page_bridge 第一次收到 content_ready 时按顺序发出缓存，之后直接发送。
// 无论哪一方先就绪，都会完成握手。网页可以伪造 content_ready，后果只是缓存提前发出、
// 内容脚本若尚未就绪则这部分丢失；不会越权。

import type { WriteOperation } from "../x/actions.ts";
import type { CapturedOperation } from "../x/timeline.ts";
import type { ListOperation } from "../x/social_lists.ts";
import type { ListTemplate } from "../x/graphql_list.ts";
import {
  BRIDGE_CHANNEL,
  MAX_ACTION_RESPONSE_CHARS,
  MAX_REQUEST_BODY_CHARS,
  MAX_RESPONSE_CHARS,
  type ActionMessage,
  type AuthMessage,
  type ListResponseMessage,
  type ListTemplateMessage,
  isBearer,
  isContentReady,
  parseFromBridge,
  type BridgeHelloMessage,
  type ContentReadyMessage,
  type ResponseMessage,
  type SeenMessage,
  type TranslationMessage,
} from "./bridge_protocol.ts";

export type BridgeWindow = {
  postMessage(message: unknown, targetOrigin: string): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  location: { origin: string };
};

/** content_ready 之前最多缓存的消息条数；超出的丢弃。 */
export const MAX_QUEUED = 200;
/** content_ready 之前缓存的响应体总字符数上限；超出的 response 消息丢弃。 */
export const MAX_QUEUED_BODY_CHARS = 32 * 1024 * 1024;

export type BridgeSender = {
  seen(operation: string): void;
  response(operation: CapturedOperation, status: number, body: string): void;
  action(operation: WriteOperation, status: number, body: string, requestBody: string | null): void;
  /** 没有请求体或超过上限时不发送。 */
  translation(requestBody: string | null, body: string): void;
  /** 只在值变化时发送。 */
  auth(bearer: string): void;
  listResponse(operation: ListOperation, status: number, body: string, userId: string | null, cursor: string | null): void;
  /** 只在模板变化时发送。 */
  listTemplate(template: ListTemplate): void;
};

type Outgoing = SeenMessage | ResponseMessage | ActionMessage | AuthMessage | ListResponseMessage | ListTemplateMessage | TranslationMessage;

function bodyChars(message: Outgoing): number {
  if (message.type === "response" || (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ && message.type === "list_response")) return message.body?.length ?? 0;
  if (message.type === "action" || message.type === "translation") return (message.body?.length ?? 0) + (message.request_body?.length ?? 0);
  return 0;
}

type DevSender = Pick<BridgeSender, "seen" | "auth" | "listResponse" | "listTemplate">;
const NO_DEV_SENDER: DevSender = { seen: () => {}, auth: () => {}, listResponse: () => {}, listTemplate: () => {} };

/** 只在开发与测试构建中有：产品构建中整个函数被去掉，不发这几种消息。 */
function devSender(send: (message: Outgoing) => void): DevSender {
  let lastBearer: string | null = null;
  const lastTemplates = new Map<string, string>();
  return {
    seen: (operation) => send({ channel: BRIDGE_CHANNEL, type: "seen", operation }),
    listResponse: (operation, status, body, userId, cursor) => {
      // 游标过长时不发送：截成 null 会被当作第一页。
      if (cursor !== null && cursor.length > 200) return;
      send({
        channel: BRIDGE_CHANNEL,
        type: "list_response",
        operation,
        status,
        user_id: userId,
        cursor,
        body: body.length <= MAX_RESPONSE_CHARS ? body : null,
      });
    },
    listTemplate: (template) => {
      const key = JSON.stringify(template);
      if (lastTemplates.get(template.operation) === key) return;
      lastTemplates.set(template.operation, key);
      send({ channel: BRIDGE_CHANNEL, type: "list_template", template });
    },
    auth: (bearer) => {
      if (bearer === lastBearer || !isBearer(bearer)) return;
      lastBearer = bearer;
      send({ channel: BRIDGE_CHANNEL, type: "auth", bearer });
    },
  };
}

/** page_bridge 侧。 */
export function createBridgeSender(win: BridgeWindow): BridgeSender {
  let ready = false;
  let queuedBodyChars = 0;
  const queue: Outgoing[] = [];

  const post = (message: Outgoing): void => win.postMessage(message, win.location.origin);

  const send = (message: Outgoing): void => {
    try {
      if (ready) {
        post(message);
        return;
      }
      const chars = bodyChars(message);
      if (queue.length >= MAX_QUEUED || queuedBodyChars + chars > MAX_QUEUED_BODY_CHARS) return;
      queuedBodyChars += chars;
      queue.push(message);
    } catch {
      // 自身出错不影响网页。
    }
  };

  win.addEventListener("message", (event) => {
    try {
      if (ready || event.source !== win || !isContentReady(event.data)) return;
      ready = true;
      queuedBodyChars = 0;
      for (const message of queue.splice(0)) post(message);
    } catch {
      // 自身出错不影响网页。
    }
  });

  const hello: BridgeHelloMessage = { channel: BRIDGE_CHANNEL, type: "bridge_hello" };
  win.postMessage(hello, win.location.origin);

  return {
    ...(typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ ? devSender(send) : NO_DEV_SENDER),
    response: (operation, status, body) => {
      const tooLarge = body.length > MAX_RESPONSE_CHARS;
      send({
        channel: BRIDGE_CHANNEL,
        type: "response",
        operation,
        status,
        size: body.length,
        body: tooLarge ? null : body,
      });
    },
    translation: (requestBody, body) => {
      if (requestBody === null || requestBody.length > MAX_REQUEST_BODY_CHARS || body.length > MAX_ACTION_RESPONSE_CHARS) return;
      send({ channel: BRIDGE_CHANNEL, type: "translation", request_body: requestBody, body });
    },
    action: (operation, status, body, requestBody) => {
      send({
        channel: BRIDGE_CHANNEL,
        type: "action",
        operation,
        status,
        request_body: requestBody !== null && requestBody.length <= MAX_REQUEST_BODY_CHARS ? requestBody : null,
        body: body.length <= MAX_ACTION_RESPONSE_CHARS ? body : null,
      });
    },
  };
}

export type BridgeHandlers = {
  onSeen?(operation: string): void;
  onResponse?(message: ResponseMessage): void;
  onAction?(message: ActionMessage): void;
  onTranslation?(message: TranslationMessage): void;
  onAuth?(bearer: string): void;
  onListResponse?(message: ListResponseMessage): void;
  onListTemplate?(template: ListTemplate): void;
};

/** 内容脚本侧：接收并校验 page_bridge 的消息，合规的交给对应的处理函数。 */
export function listenToBridge(win: BridgeWindow, handlers: BridgeHandlers): void {
  const ready: ContentReadyMessage = { channel: BRIDGE_CHANNEL, type: "content_ready" };

  win.addEventListener("message", (event) => {
    if (event.source !== win) return;
    const message = parseFromBridge(event.data);
    if (message === null) return;
    if (message.type === "bridge_hello") win.postMessage(ready, win.location.origin);
    else if (message.type === "action") handlers.onAction?.(message);
    else if (message.type === "translation") handlers.onTranslation?.(message);
    else if (message.type === "response") handlers.onResponse?.(message);
    else if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__) {
      if (message.type === "seen") handlers.onSeen?.(message.operation);
      else if (message.type === "auth") handlers.onAuth?.(message.bearer);
      else if (message.type === "list_response") handlers.onListResponse?.(message);
      else handlers.onListTemplate?.(message.template);
    }
  });

  win.postMessage(ready, win.location.origin);
}
