// 写入任务与待写队列（架构 §5）。
// 内容脚本发出业务请求 → Service Worker 校验后存入扩展源 IndexedDB 的待写队列（绑定当前 workspace_id）
// → 管理页按顺序执行，落盘后才确认出队。task_id 只用于消息重试与队列恢复，不写进工作空间。

import type { DebugWriteSnapshot, EnqueueReply } from "../messaging/write_requests.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";
import type { SaveInteractionTask } from "../messaging/interaction_requests.ts";
import { colon, errorDetail, t } from "../i18n/index.ts";
import { interactionPath } from "./interaction_format.ts";

/** 待写队列上限：条数与字节数（按任务 JSON 的 UTF-8 字节计）。 */
export const MAX_QUEUE_TASKS = 200;
export const MAX_QUEUE_BYTES = 8 * 1024 * 1024;
/** 单个任务的字节数上限（10 万字的中文长文约 300 KB）。 */
export const MAX_TASK_BYTES = 1024 * 1024;

/** 互动单独计上限：边栏常常关着，点赞不能挤掉收藏。字节数的上限与收藏相同，也单独计。 */
export const MAX_INTERACTION_TASKS = 2000;

/** 队列中的写入请求：调试快照、收藏、互动。 */
export type QueuedRequest = DebugWriteSnapshot | SaveMaterialTask | SaveInteractionTask;

export type QueuedTask = {
  task_id: string;
  /** 入队顺序，管理页按它执行。 */
  seq: number;
  workspace_id: string;
  /** 发起的标签页，落盘后通知它“已保存”；运行状态，不写进工作空间。 */
  tab_id: number | null;
  queued_at: string;
  bytes: number;
  request: QueuedRequest;
  /** 搁置的任务才有；用户点“重试”时去掉。 */
  held?: HeldInfo;
};

/** 待写队列的存储：Service Worker 与管理页用 IndexedDB 实现（store/idb.ts），测试用内存。 */
export interface QueueStore {
  /** 按 seq 排序。 */
  list(): Promise<QueuedTask[]>;
  get(taskId: string): Promise<QueuedTask | undefined>;
  put(task: QueuedTask): Promise<void>;
  delete(taskId: string): Promise<void>;
  /** 一次删除几条。 */
  deleteMany(taskIds: readonly string[]): Promise<void>;
}

export function memoryQueueStore(): QueueStore & { map: Map<string, QueuedTask> } {
  const map = new Map<string, QueuedTask>();
  return {
    map,
    list: async () => [...map.values()].sort((a, b) => a.seq - b.seq),
    get: async (id) => map.get(id),
    put: async (task) => void map.set(task.task_id, structuredClone(task)),
    delete: async (id) => void map.delete(id),
    deleteMany: async (ids) => ids.forEach((id) => map.delete(id)),
  };
}

export type EnqueueResult = EnqueueReply;

export type QueueLimits = { maxTasks: number; maxBytes: number; maxTaskBytes: number };
export const DEFAULT_LIMITS: QueueLimits = { maxTasks: MAX_QUEUE_TASKS, maxBytes: MAX_QUEUE_BYTES, maxTaskBytes: MAX_TASK_BYTES };

export const INTERACTION_LIMITS: QueueLimits = { ...DEFAULT_LIMITS, maxTasks: MAX_INTERACTION_TASKS };

/** JSON 的 UTF-8 字节数。 */
export function jsonBytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

export function taskBytes(request: QueuedRequest): number {
  return jsonBytes(request);
}

/**
 * 入队。同一 task_id 已在队列中时不重复入队（重投只落盘一次）；超过上限时拒绝，已在队列中的任务不受影响。
 * 名额只算同一个工作空间的任务；互动与其他任务各算各的条数与字节数，互不占用。调用方须串行调用（检查与写入之间不能插入另一个入队）。
 */
export async function enqueueTask(
  store: QueueStore,
  request: QueuedRequest,
  context: { workspace_id: string | null; tab_id: number | null; now: Date },
  limits: QueueLimits = request.type === "save_interaction" ? INTERACTION_LIMITS : DEFAULT_LIMITS,
): Promise<EnqueueResult> {
  if (context.workspace_id === null) return { status: "rejected", reason: t("rejectNoFolder") };
  const all = await store.list();
  const tasks = all.filter((t) => t.workspace_id === context.workspace_id && (t.request.type === "save_interaction") === (request.type === "save_interaction"));
  if (all.some((t) => t.task_id === request.task_id)) return { status: "duplicate", task_id: request.task_id, pending: tasks.length };
  const bytes = taskBytes(request);
  if (bytes > limits.maxTaskBytes) return { status: "rejected", reason: t("rejectTooLarge") };
  const totalBytes = tasks.reduce((sum, t) => sum + t.bytes, 0);
  if (tasks.length + 1 > limits.maxTasks || totalBytes + bytes > limits.maxBytes) {
    return { status: "rejected", reason: t("rejectQueueFull", tasks.length) };
  }
  const seq = all.reduce((max, t) => Math.max(max, t.seq), 0) + 1;
  await store.put({ task_id: request.task_id, seq, workspace_id: context.workspace_id, tab_id: context.tab_id, queued_at: context.now.toISOString(), bytes, request });
  return { status: "queued", task_id: request.task_id, pending: tasks.length + 1 };
}

/** 串行执行：前一个完成（成功或失败）后才开始下一个。 */
export function createSerial(): <T>(job: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(job: () => Promise<T>): Promise<T> => {
    const result = tail.then(job);
    tail = result.catch(() => {});
    return result;
  };
}

/** 暂停整个队列的原因：没有授权、文件夹不见了或不是这个工作空间、磁盘已满。 */
export type PauseKind = "permission" | "folder" | "disk";

/** 搁置信息：存在队列里的任务上，关闭边栏后仍在。 */
export type HeldInfo = { reason: string; path: string | null; held_at: string };

/**
 * 执行结果。失败分三种：
 * - drop（出队）：重试也不会成功（如帖子数据不全，buildMeta 抛出）。任务以失败结束，不写任何文件；
 * - hold（搁置）：这个任务的问题（外部改动等），等用户重试或放弃；写同一个目标的后续任务等待，其他照常执行；
 * - pause（暂停）：环境问题，停下整个队列，任务不搁置。
 */
export type ExecuteResult =
  | { ok: true; detail: string }
  | { ok: false; action: "drop"; reason: string }
  | { ok: false; action: "hold"; reason: string; path: string | null }
  | { ok: false; action: "pause"; reason: string };

/** 任务写的目标：同一个素材目录、同一个月的互动日志，或同名的一组快照（开始时间到秒）。目标相同的任务须按顺序执行。 */
export function targetOf(request: QueuedRequest): string {
  if (request.type === "save_material") return `material|${request.post.id}`;
  if (request.type === "save_interaction") return interactionPath(request.record.at).join("/");
  const { account_id, kind, started } = request.snapshot;
  return `snapshot|${account_id}|${kind}|${started.slice(0, 19)}`;
}

export type DrainDeps = {
  store: QueueStore;
  workspaceId: string;
  now(): Date;
  /** merged：排在 task 后面、写同一个月日志的其他互动，与它合并成一次写入；其他任务总是空的。 */
  execute(task: QueuedTask, merged: readonly QueuedTask[]): Promise<ExecuteResult>;
  /** 落盘之后、确认出队之前（调试开关“落盘后暂停确认”）。 */
  beforeAck?(task: QueuedTask): Promise<void>;
  /** 合并写入的互动只通知一次。 */
  onSaved?(task: QueuedTask, detail: string): void;
  /** 以失败结束、已出队的任务。 */
  onFailed?(task: QueuedTask, reason: string): void;
  /** 这次新搁置的任务。 */
  onHeld?(task: QueuedTask, held: HeldInfo): void;
  /** 排在搁置任务后面、这次没有执行的任务。 */
  onWaiting?(task: QueuedTask): void;
};

export type DrainSummary = {
  saved: string[];
  /** 绑定的不是当前工作空间：不落盘，留在队列中，单独列出。 */
  foreign: QueuedTask[];
  /** 这次新搁置的任务。 */
  held: Array<{ task: QueuedTask; held: HeldInfo }>;
  /** 遇到环境问题，在这个任务前停下。 */
  paused: { task: QueuedTask; reason: string } | null;
  /** 以失败结束、已出队的任务。 */
  failed: Array<{ task: QueuedTask; reason: string }>;
};

/** 按顺序执行队列中属于当前工作空间的任务；落盘后才确认出队。搁置的任务不执行。 */
export async function drainQueue(deps: DrainDeps): Promise<DrainSummary> {
  const summary: DrainSummary = { saved: [], foreign: [], held: [], paused: null, failed: [] };
  /** 有搁置任务的目标。 */
  const blocked = new Set<string>();
  const tasks = await deps.store.list();
  /** 已经和前面的互动一起处理过的。 */
  const handled = new Set<QueuedTask>();
  for (const task of tasks) {
    if (handled.has(task)) continue;
    if (task.workspace_id !== deps.workspaceId) {
      summary.foreign.push(task);
      continue;
    }
    const target = targetOf(task.request);
    if (blocked.has(target)) {
      if (task.held === undefined) deps.onWaiting?.(task);
      continue;
    }
    if (task.held !== undefined) {
      blocked.add(target);
      continue;
    }
    const merged =
      task.request.type !== "save_interaction"
        ? []
        : tasks.filter((t) => t !== task && t.workspace_id === task.workspace_id && t.held === undefined && t.request.type === "save_interaction" && targetOf(t.request) === target);
    let result: ExecuteResult;
    try {
      result = await deps.execute(task, merged);
    } catch (error) {
      result = { ok: false, action: "hold", reason: t("writeError", colon(errorDetail(error))), path: null };
    }
    if (result.ok) {
      await deps.beforeAck?.(task);
      const ids = [task, ...merged].map((t) => t.task_id);
      await deps.store.deleteMany(ids);
      merged.forEach((t) => handled.add(t));
      summary.saved.push(...ids);
      deps.onSaved?.(task, result.detail);
    } else if (result.action === "drop") {
      await deps.store.delete(task.task_id);
      summary.failed.push({ task, reason: result.reason });
      deps.onFailed?.(task, result.reason);
    } else if (result.action === "hold") {
      const held: HeldInfo = { reason: result.reason, path: result.path, held_at: deps.now().toISOString() };
      await deps.store.put({ ...task, held });
      blocked.add(target);
      summary.held.push({ task, held });
      deps.onHeld?.(task, held);
    } else {
      summary.paused = { task, reason: result.reason };
      break;
    }
  }
  return summary;
}

/** 界面上认出是哪条帖子：正文开头与作者。互动是自己写的正文（没有时是原帖开头）与对方。调试任务都为 null。 */
export type PostSummary = { text: string | null; author: string | null };
/** 界面上的一条搁置任务。waiting：排在它后面等待的任务数。 */
export type HeldTask = PostSummary & { task_id: string; type: string; post_id: string | null; path: string | null; reason: string; held_at: string; waiting: number };
export type ForeignTask = PostSummary & { task_id: string; workspace_id: string; type: string; post_id: string | null };

/** 正文开头最多取的字符数。 */
const SUMMARY_CHARS = 60;

function summaryOf(request: QueuedRequest): PostSummary {
  let author: { name: string | null; handle: string | null };
  let text: string;
  if (request.type === "save_material") {
    author = request.post.author;
    // 长文的正文通常只有一个链接，显示标题。
    text = request.post.article?.title || request.post.text;
  } else if (request.type === "save_interaction") {
    author = { name: null, handle: request.record.handle };
    text = request.record.text ?? request.record.post_excerpt ?? "";
  } else return { text: null, author: null };
  const line = Array.from(text.replace(/\s+/g, " ").trim());
  return {
    text: line.length > SUMMARY_CHARS ? `${line.slice(0, SUMMARY_CHARS).join("")}…` : line.join(""),
    author: author.name ?? (author.handle === null ? null : `@${author.handle}`),
  };
}

/** 要写的文件（相对路径）：用户点“重试”时一次更新它们的全部记录。 */
export function pathsOf(task: QueuedTask): string[] {
  const paths: string[] = [];
  if (task.request.type === "save_material") {
    const { id, article } = task.request.post;
    const names = ["meta.json", "note.json", ...(article?.blocks ? ["article.md"] : [])];
    paths.push(...names.map((name) => `materials/x/${id}/${name}`));
  }
  if (task.request.type === "save_interaction") paths.push(targetOf(task.request));
  const held = task.held?.path ?? null;
  return held === null || paths.includes(held) ? paths : [...paths, held];
}

/** 从队列内容得出搁置的任务与属于其他工作空间的任务（按入队顺序）。 */
export function sortOutQueue(tasks: readonly QueuedTask[], workspaceId: string | null): { held: HeldTask[]; foreign: ForeignTask[] } {
  const held: HeldTask[] = [];
  const foreign: ForeignTask[] = [];
  /** 目标 → 挡住它的那条搁置任务。 */
  const heldBy = new Map<string, HeldTask>();
  for (const task of tasks) {
    const { task_id, request } = task;
    const post_id = request.type === "save_material" ? request.post.id : request.type === "save_interaction" ? request.record.post_id : null;
    if (task.workspace_id !== workspaceId) {
      foreign.push({ task_id, workspace_id: task.workspace_id, type: request.type, post_id, ...summaryOf(request) });
      continue;
    }
    const target = targetOf(request);
    const before = heldBy.get(target);
    if (task.held !== undefined) {
      const entry: HeldTask = { task_id, type: request.type, post_id, ...summaryOf(request), path: task.held.path, reason: task.held.reason, held_at: task.held.held_at, waiting: 0 };
      held.push(entry);
      if (before === undefined) heldBy.set(target, entry);
    } else if (before !== undefined) before.waiting += 1;
  }
  return { held, foreign };
}
