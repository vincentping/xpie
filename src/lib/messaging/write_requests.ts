// 写入类业务请求（架构 §5、§5a）。
// 内容脚本 → Service Worker：debug_write_snapshot（测试快照，只在开发与测试构建中）；SW 回复入队结果。
// Service Worker → 管理页：queue_changed（待写队列有新任务）。
// 管理页 → 内容脚本：task_saved（任务已落盘）。

import { isFromXTab, type RequestSender } from "./requests.ts";
import { isFromManager } from "./manager_sender.ts";
import { snapshotLines, type SnapshotPayload } from "../workspace/snapshot_writer.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 一个调试任务最多的用户行。 */
export const MAX_DEBUG_USERS = 100;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export type DebugWriteSnapshot = { type: "debug_write_snapshot"; task_id: string; snapshot: SnapshotPayload };

/** 测试快照的构造用户（至少 3 行，含一个重复的 id）。ID 是测试值。 */
export const DEBUG_USERS = [
  { id: "1000000000000000101", handle: "xpie_test_a" },
  { id: "1000000000000000102", handle: "xpie_test_b" },
  { id: "1000000000000000103", handle: "xpie_test_c" },
  { id: "1000000000000000101", handle: "xpie_test_a" },
];

/** 内容脚本：生成一个测试快照任务。task_id 与每条记录的 record_id 在这里生成，重试与重放都沿用。 */
export function buildDebugWriteSnapshot(accountId: string, started: Date, uuid: () => string): DebugWriteSnapshot {
  const time = started.toISOString();
  return {
    type: "debug_write_snapshot",
    task_id: uuid(),
    snapshot: {
      kind: "followers",
      account_id: accountId,
      started: time,
      finished: time,
      source: "rest",
      users: DEBUG_USERS.map((u) => ({ record_id: uuid(), ...u })),
    },
  };
}

/** Service Worker：校验 debug_write_snapshot。发送方须是本扩展在 x.com 标签页中的内容脚本；按字段生成新对象。 */
export function parseDebugWriteSnapshot(message: unknown, sender: RequestSender, extensionId: string): DebugWriteSnapshot | null {
  if (!isFromXTab(sender, extensionId)) return null;
  if (typeof message !== "object" || message === null) return null;
  const { type, task_id, snapshot } = message as Record<string, unknown>;
  if (type !== "debug_write_snapshot" || !isUuid(task_id)) return null;
  if (typeof snapshot !== "object" || snapshot === null) return null;
  const s = snapshot as Record<string, unknown>;
  // 测试快照：粉丝列表，数据通道写 rest。
  if (s.kind !== "followers" || s.source !== "rest") return null;
  if (!Array.isArray(s.users) || s.users.length === 0 || s.users.length > MAX_DEBUG_USERS) return null;
  const users: SnapshotPayload["users"] = [];
  const recordIds = new Set<string>();
  for (const u of s.users as unknown[]) {
    if (typeof u !== "object" || u === null) return null;
    const { record_id, id, handle } = u as Record<string, unknown>;
    if (!isUuid(record_id) || recordIds.has(record_id)) return null;
    if (typeof id !== "string" || typeof handle !== "string" || handle.length > 50) return null;
    recordIds.add(record_id);
    users.push({ record_id, id, handle });
  }
  if (typeof s.account_id !== "string" || typeof s.started !== "string" || typeof s.finished !== "string") return null;
  const payload: SnapshotPayload = { kind: "followers", account_id: s.account_id, started: s.started, finished: s.finished, source: "rest", users };
  try {
    snapshotLines(payload); // 路径与每一行都合规才接受
  } catch {
    return null;
  }
  if (Date.parse(payload.finished) < Date.parse(payload.started)) return null;
  return { type: "debug_write_snapshot", task_id, snapshot: payload };
}

/** SW 的回复（与 write_queue.ts 的 EnqueueResult 相同）。内容脚本按它显示“排队中”或拒绝原因。 */
export type EnqueueReply =
  | { status: "queued"; task_id: string; pending: number }
  | { status: "duplicate"; task_id: string; pending: number }
  | { status: "rejected"; reason: string };

export function parseEnqueueReply(value: unknown): EnqueueReply | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Record<string, unknown>;
  if ((v.status === "queued" || v.status === "duplicate") && isUuid(v.task_id) && Number.isSafeInteger(v.pending)) {
    return { status: v.status, task_id: v.task_id, pending: v.pending as number };
  }
  if (v.status === "rejected" && typeof v.reason === "string") return { status: "rejected", reason: v.reason.slice(0, 200) };
  return null;
}

/** 管理页：来自本扩展 Service Worker 的 queue_changed。 */
export function isQueueChanged(message: unknown, sender: { id?: string; tab?: unknown; url?: string }, extensionId: string): boolean {
  if (sender.id !== extensionId || sender.tab !== undefined) return false;
  if (typeof sender.url !== "string" || !sender.url.startsWith(`chrome-extension://${extensionId}/`)) return false;
  return typeof message === "object" && message !== null && (message as { type?: unknown }).type === "queue_changed";
}

/** 内容脚本：来自管理页（manager.html）的 task_saved。 */
export function parseTaskSaved(message: unknown, sender: { id?: string; tab?: unknown; url?: string }, extensionId: string): string | null {
  if (!isFromManager(sender, extensionId)) return null;
  if (typeof message !== "object" || message === null) return null;
  const { type, task_id } = message as Record<string, unknown>;
  return type === "task_saved" && isUuid(task_id) ? task_id : null;
}
