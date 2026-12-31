// 查询网页设置（架构 §5a“query_settings”）：内容脚本 → Service Worker。
// 只回按钮与标记是否显示、界面语言、是否已选择工作空间；不回其他设置与文件夹名。

import { isFromXTab, type RequestSender } from "./requests.ts";
import { DEFAULT_SETTINGS, cachedSettingsFor, pageSettings, parseSettings, type CachedSettings, type PageSettings } from "../workspace/settings.ts";

/** 同一标签页每秒最多的查询次数。 */
export const SETTINGS_QUERIES_PER_SECOND = 5;

export type QuerySettingsRequest = { type: "query_settings" };
export type SettingsReply = { status: "ok"; workspace_selected: boolean; settings: PageSettings } | { status: "rejected"; reason: string };

export function buildQuerySettings(): QuerySettingsRequest {
  return { type: "query_settings" };
}

/** 不是 query_settings 时返回 null；来源或字段不合规时返回拒绝原因。 */
export function parseQuerySettings(message: unknown, sender: RequestSender, extensionId: string): { ok: true } | { ok: false; reason: string } | null {
  if (typeof message !== "object" || message === null || (message as { type?: unknown }).type !== "query_settings") return null;
  if (!isFromXTab(sender, extensionId)) return { ok: false, reason: "来源不是 x.com 页面中的本扩展" };
  if (Object.keys(message).length !== 1) return { ok: false, reason: "query_settings 不带其他字段" };
  return { ok: true };
}

/** Service Worker：按管理页写的缓存回答；没有选择工作空间、缓存不在或属于别的工作空间时按默认值。 */
export function answerQuerySettings(workspaceId: string | null, cached: CachedSettings | undefined): SettingsReply {
  return { status: "ok", workspace_selected: workspaceId !== null, settings: pageSettings(cachedSettingsFor(cached, workspaceId)) };
}

/** 内容脚本：校验回复，不合规的字段取默认值；被拒绝或格式不对时为 null。 */
export function parseSettingsReply(reply: unknown): { workspace_selected: boolean; settings: PageSettings } | null {
  if (typeof reply !== "object" || reply === null) return null;
  const { status, workspace_selected, settings } = reply as Record<string, unknown>;
  if (status !== "ok" || typeof workspace_selected !== "boolean") return null;
  return { workspace_selected, settings: pageSettings(parseSettings(settings ?? DEFAULT_SETTINGS)) };
}
