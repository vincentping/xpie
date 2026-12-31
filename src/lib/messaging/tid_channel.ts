// 内容脚本 → page_bridge 唯一的请求：生成 x-client-transaction-id（架构 §5a）。
//
// - 内容脚本发 `{channel:"xpie", type:"tid_request", nonce, path}`；path 只能是 Followers / Following 的签名路径。
// - page_bridge 再校验一次 path，调用 X 网页自己的生成函数，回复 `{channel:"xpie", type:"tid", nonce, value}`；
//   value 为 null 表示生成不了。page_bridge 不因此发请求、不接触凭据。
// - 内容脚本按 nonce 与格式校验回复，等待有超时。网页能伪造回复，后果只是请求失败。

import { BRIDGE_CHANNEL } from "./bridge_protocol.ts";
import type { BridgeWindow } from "./bridge_channel.ts";
import { isTidPath, isTransactionId } from "../x/graphql_list.ts";

export type TidRequestMessage = { channel: typeof BRIDGE_CHANNEL; type: "tid_request"; nonce: string; path: string };
export type TidMessage = { channel: typeof BRIDGE_CHANNEL; type: "tid"; nonce: string; value: string | null };

const NONCE = /^[0-9a-f]{32}$/;
/** 内容脚本等待回复的时长。 */
export const TID_TIMEOUT_MS = 3000;

function record(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const r = data as Record<string, unknown>;
  return r.channel === BRIDGE_CHANNEL ? r : null;
}

/** page_bridge 侧的校验：只接受签名路径合规的请求。 */
export function parseTidRequest(data: unknown): TidRequestMessage | null {
  const r = record(data);
  if (r === null || r.type !== "tid_request") return null;
  if (typeof r.nonce !== "string" || !NONCE.test(r.nonce) || !isTidPath(r.path)) return null;
  return { channel: BRIDGE_CHANNEL, type: "tid_request", nonce: r.nonce, path: r.path };
}

/** 内容脚本侧的校验：value 为 null，或合规的 transaction-id。 */
export function parseTid(data: unknown): TidMessage | null {
  const r = record(data);
  if (r === null || r.type !== "tid") return null;
  if (typeof r.nonce !== "string" || !NONCE.test(r.nonce)) return null;
  if (r.value !== null && !isTransactionId(r.value)) return null;
  return { channel: BRIDGE_CHANNEL, type: "tid", nonce: r.nonce, value: r.value };
}

/** 生成函数：按签名路径生成；生成不了时抛错或返回不合规的值。 */
export type TidGenerator = (path: string) => Promise<unknown>;

/** page_bridge 侧：回应 tid_request。findGenerator 在第一次请求时才调用，找不到时每次回复 null。 */
export function installTidResponder(win: BridgeWindow, findGenerator: () => TidGenerator | null): void {
  let generator: TidGenerator | null | undefined;
  win.addEventListener("message", (event) => {
    try {
      if (event.source !== win) return;
      const request = parseTidRequest(event.data);
      if (request === null) return;
      if (generator === undefined) generator = findGenerator();
      const reply = (value: string | null): void => {
        const message: TidMessage = { channel: BRIDGE_CHANNEL, type: "tid", nonce: request.nonce, value };
        win.postMessage(message, win.location.origin);
      };
      if (generator === null) {
        reply(null);
        return;
      }
      generator(request.path).then(
        (value) => reply(isTransactionId(value) ? value : null),
        () => reply(null),
      );
    } catch {
      // 自身出错不影响网页。
    }
  });
}

export type TidClient = { request(path: string): Promise<string | null> };

/** 内容脚本侧。randomHex 生成 32 位十六进制 nonce。 */
export function createTidClient(win: BridgeWindow, randomHex: () => string, timeoutMs = TID_TIMEOUT_MS): TidClient {
  const pending = new Map<string, (value: string | null) => void>();
  win.addEventListener("message", (event) => {
    if (event.source !== win) return;
    const message = parseTid(event.data);
    if (message === null) return;
    const resolve = pending.get(message.nonce);
    if (resolve === undefined) return;
    pending.delete(message.nonce);
    resolve(message.value);
  });
  return {
    request(path) {
      if (!isTidPath(path)) return Promise.resolve(null);
      const nonce = randomHex();
      if (!NONCE.test(nonce)) return Promise.resolve(null);
      return new Promise((resolve) => {
        pending.set(nonce, resolve);
        setTimeout(() => {
          if (pending.delete(nonce)) resolve(null);
        }, timeoutMs);
        const message: TidRequestMessage = { channel: BRIDGE_CHANNEL, type: "tid_request", nonce, path };
        win.postMessage(message, win.location.origin);
      });
    },
  };
}
