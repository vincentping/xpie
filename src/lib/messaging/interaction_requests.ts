// 互动记录（架构 §5a 授权表“记录互动”）。
// 内容脚本 → Service Worker：report_interaction（用户自己的一次点赞、回复、转发、引用、加书签或取消，X 已确认成功）。没有回复。
// Service Worker 从帖子缓存补全对方与原帖开头，生成写入任务 save_interaction 进入待写队列；边栏落盘。
// Service Worker → 边栏：users_changed（用户缓存有更新）。
// 网页能伪造 report_interaction，后果只是日志中多出不实的记录。

import type { ActionRecord, CreatedPost } from "../x/actions.ts";
import type { PostCacheStore } from "../store/post_cache.ts";
import { cachedSettingsFor, type CachedSettings } from "../workspace/settings.ts";
import { buildInteraction, type Interaction } from "../workspace/interaction_format.ts";
import { MAX_TEXT_CHARS, isPostId } from "../workspace/material_format.ts";
import { enqueueTask, type EnqueueResult, type QueueStore } from "../workspace/write_queue.ts";
import { parseActionRecord } from "./capture_requests.ts";
import { isFromXTab, type RequestSender } from "./requests.ts";

/** 每个标签页 10 秒最多 60 条。 */
export const INTERACTIONS_PER_WINDOW = 60;
export const INTERACTION_WINDOW_MS = 10_000;

const HANDLE = /^[A-Za-z0-9_]{1,50}$/;
const handleOrNull = (value: unknown): value is string | null => value === null || (typeof value === "string" && HANDLE.test(value));

export type ReportInteraction = {
  type: "report_interaction";
  record: ActionRecord;
  /** 当时登录的账号（左侧导航“个人资料”链接）；取不到时为 null。 */
  my_handle: string | null;
  /** 回复、引用时自己写的正文；其他为 null。 */
  text: string | null;
  /** 被回复的人，取自 X 的响应；其他类型为 null，由 Service Worker 从帖子缓存取。 */
  user_id: string | null;
  handle: string | null;
};

/** 截到上限，不留下半个字符。 */
const cut = (text: string): string => (text.length <= MAX_TEXT_CHARS ? text : text.slice(0, MAX_TEXT_CHARS).replace(/[\uD800-\uDBFF]$/, ""));

/** 内容脚本：一次写操作的每条记录各一个请求。created 只有 CreateTweet 有。 */
export function buildReportInteractions(records: readonly ActionRecord[], created: CreatedPost | null, myHandle: string | null): ReportInteraction[] {
  return records.map((record) => {
    const reply = record.type === "reply" ? created : null;
    const handle = reply?.reply_handle ?? null;
    return {
      type: "report_interaction",
      record,
      my_handle: handleOrNull(myHandle) ? myHandle : null,
      text: record.type === "reply" || record.type === "quote" ? (created === null ? null : cut(created.text)) : null,
      user_id: reply?.reply_user_id ?? null,
      handle: handleOrNull(handle) ? handle : null,
    };
  });
}

/** Service Worker：校验 report_interaction。不是它、来源或字段不合规时为 null。按字段生成新对象。 */
export function parseReportInteraction(message: unknown, sender: RequestSender, extensionId: string): ReportInteraction | null {
  if (!isFromXTab(sender, extensionId) || typeof message !== "object" || message === null) return null;
  const { type, record: raw, my_handle, text, user_id, handle } = message as Record<string, unknown>;
  if (type !== "report_interaction") return null;
  const record = parseActionRecord(raw);
  if (record === null || !handleOrNull(my_handle) || !handleOrNull(handle) || !(user_id === null || isPostId(user_id))) return null;
  if (record.type !== "reply" && (user_id !== null || handle !== null)) return null;
  const written = record.type === "reply" || record.type === "quote";
  if (text !== null && (!written || typeof text !== "string" || text.length > MAX_TEXT_CHARS)) return null;
  return { type: "report_interaction", record, my_handle, text, user_id, handle };
}

/** 写入任务。task_id 就是 record_id：同一条互动报两次只入队一次。 */
export type SaveInteractionTask = { type: "save_interaction"; task_id: string; record: Interaction };

/**
 * Service Worker：一条合规的互动 → 补全 → 入队。没有选择工作空间、设置关闭时为 null，不入队；记录不合规时抛出。
 * 名额已满或入队出错时调用 onMissed：这条漏记了。调用方须串行调用（同 enqueueTask）。
 */
export async function acceptInteraction(
  request: ReportInteraction,
  deps: { cache: PostCacheStore; queue: QueueStore; workspaceId: string | null; settings: CachedSettings | undefined; now: Date; onMissed?(): Promise<void> },
): Promise<EnqueueResult | null> {
  if (deps.workspaceId === null || !cachedSettingsFor(deps.settings, deps.workspaceId).record_interactions) return null;
  const { record, my_handle, text } = request;
  // 缓存只是补充：读不出来也照常记录。
  const post = (await deps.cache.get(record.post_id).catch(() => undefined))?.post;
  // 对方的 ID 与 handle 取自同一处，不混用。
  const other = request.user_id !== null ? { user_id: request.user_id, handle: request.handle } : { user_id: post?.author.rest_id ?? null, handle: request.handle ?? post?.author.handle ?? null };
  // 长文帖子的正文只是一个链接，取标题（契约 §6）。旧版本写的缓存条目没有 article。
  const post_text = post?.article?.title.trim() || (post?.text ?? null);
  const interaction = buildInteraction(record, { ...other, my_handle, text, post_text });
  const task: SaveInteractionTask = { type: "save_interaction", task_id: interaction.record_id, record: interaction };
  const result = await enqueueTask(deps.queue, task, { workspace_id: deps.workspaceId, tab_id: null, now: deps.now }).catch(
    (error: unknown): EnqueueResult => ({ status: "rejected", reason: `入队失败：${String(error)}` }),
  );
  if (result.status === "rejected") await deps.onMissed?.();
  return result;
}

/** 边栏：来自本扩展 Service Worker 的 users_changed。 */
export function isUsersChanged(message: unknown, sender: { id?: string; tab?: unknown; url?: string }, extensionId: string): boolean {
  return (
    sender.id === extensionId &&
    sender.tab === undefined &&
    typeof sender.url === "string" &&
    sender.url.startsWith(`chrome-extension://${extensionId}/`) &&
    typeof message === "object" &&
    message !== null &&
    (message as { type?: unknown }).type === "users_changed"
  );
}
