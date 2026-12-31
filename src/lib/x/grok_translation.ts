// 用户点 X 的翻译按钮后，网页自己发出的翻译请求。纯函数，不发请求。
// 请求体有帖子 ID 与目标语言，响应只有译文；原文语言两边都没有，写进缓存时取帖子的语言。

import { isPostId, type TranslationTarget } from "../workspace/material_format.ts";
import { checkTranslationText, decodeEntities, toTranslationTarget } from "./timeline.ts";

export type ClickedTranslation = { post_id: string; text: string; target: TranslationTarget };

/** 是不是翻译请求：主机、路径、方法都要相符。 */
export function isTranslationRequest(url: string, method: unknown, base: string): boolean {
  if (typeof method !== "string" || method.toUpperCase() !== "POST" || !URL.canParse(url, base)) return false;
  const { origin, pathname } = new URL(url, base);
  return origin === "https://api.x.com" && pathname === "/2/grok/translation.json";
}

/** 帖子 ID、目标语言与译文的规则：解析与 report_translation 的接收方共用。不合规时为 null；只保留约定的字段。 */
export function checkClickedTranslation(value: { post_id?: unknown; text?: unknown; target?: unknown }): ClickedTranslation | null {
  const checked = checkTranslationText(value.text, value.target);
  return checked === null || !isPostId(value.post_id) ? null : { post_id: value.post_id, ...checked };
}

function parseObject(json: string | null): Record<string, unknown> | null {
  try {
    const value: unknown = json === null ? null : JSON.parse(json);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 任何一项缺失或不合规就丢弃，不猜。content_type 不是 POST 的（例如个人简介）不是帖子的译文。 */
export function parseClickedTranslation(requestBody: string | null, responseBody: string): ClickedTranslation | null {
  const request = parseObject(requestBody);
  const result = parseObject(responseBody)?.result as { text?: unknown } | null | undefined;
  if (request?.content_type !== "POST" || typeof result?.text !== "string") return null;
  return checkClickedTranslation({ post_id: request.id, text: decodeEntities(result.text), target: toTranslationTarget(request.dst_lang) });
}
