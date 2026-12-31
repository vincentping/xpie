// 管理页持有工作空间（架构 §5）：选择与恢复授权、写入锁、按顺序执行待写队列、写入异常、设置、外部改动检测。
// 不碰 DOM：界面由 lib/ui/ 按 state 渲染；浏览器 API 由 manager.ts 注入。

import { colon, errorDetail, t, technical } from "../i18n/index.ts";
import { acceptExternalChange, checkFile, stampOf, type ExternalChange, type Stamp, type StampStore } from "./file_stamps.ts";
import { fileAt, writeWhole, type PermissionedDirHandle, type WsDirHandle } from "./fs_types.ts";
import { checkEnvironment, diskFull, isDiskFull, type Paused } from "./environment.ts";
import { SETTINGS_CACHE_KEY, cachedSettingsFor, parseSettings, settingsOf, withSettings, type CachedSettings, type Settings } from "./settings.ts";
import { cleanSwapFiles, createWriteTracker, memoryWritingStore, type WriteTracker, type WritingStore } from "./swap_cleanup.ts";
import type { WriteOptions, WriteOutcome } from "./snapshot_writer.ts";
import { acquireWriteLock, type LockManagerLike, type WriteLock } from "./write_lock.ts";
import { clearMissed, readMissed, type MissedInteractions } from "./missed_interactions.ts";
import { createSerial, drainQueue, pathsOf, sortOutQueue, type ExecuteResult, type ForeignTask, type HeldTask, type QueuedTask, type QueueStore } from "./write_queue.ts";
import { isUninitialized, openOrInitWorkspace, updateReadme, type OpenResult } from "./workspace_meta.ts";
import { applyMediaStatus, executeSaveMaterial, mediaFileExists, readMeta } from "./material_writer.ts";
import { createMediaQueue, downloadMedia, jobKey, limitFor, type FetchLike, type JobAttempt, type MediaJob } from "./media_download.ts";
import { executeDelete, executeMarkDownload, executeUpdateNote, type EditOutcome, type EditResult } from "./material_edit.ts";
import { memoryMaterialIndexStore, type MaterialIndex, type MaterialIndexStore } from "./material_index.ts";
import { executeUpdateContact } from "./contact_edit.ts";
import { contactPath, type ContactUser } from "./contact_format.ts";
import { interactionPath } from "./interaction_format.ts";
import { executeSaveInteractions } from "./interaction_writer.ts";
import { NO_PEOPLE, createPeopleReader, isPeoplePath, type PeopleState } from "./people_reader.ts";
import { createMaterialIndexer } from "./material_indexer.ts";
import { inBatches } from "./batches.ts";
import { errorText, isPostId, mediaPostId, type MediaStatus, type Meta, type MetaMedia, type NotePatch } from "./material_format.ts";
import { parsePanelMessage, type PanelMessage } from "../messaging/panel_channel.ts";
import { scanMaterial } from "./material_scan.ts";
import { missingMedia, type MissingMedia } from "../messaging/mark_requests.ts";
import type { MaterialProgress, ThreadProgress } from "../messaging/save_requests.ts";
import type { DebugWriteSnapshot } from "../messaging/write_requests.ts";
import type { EventDetail } from "../diagnostics/diagnostic_log.ts";
import type { EventCode } from "../diagnostics/diagnostics.ts";

export { memoryMaterialIndexStore };
export type { EditResult, MaterialIndex, MaterialIndexStore };

/** IndexedDB kv 中保存的当前工作空间。 */
export type CurrentWorkspace = { handle: PermissionedDirHandle; workspace_id: string; name: string };
export const CURRENT_KEY = "current_workspace";
/** 上次为这个 workspace_id 选中的文件夹（句柄）：重新选择时认出是不是同一个。 */
export const folderKey = (workspaceId: string): string => `workspace_folder|${workspaceId}`;

export type HostState = {
  /** schema_version：还没读到 workspace.json 时为 null。 */
  workspace: { name: string; workspace_id: string; schema_version: number | null } | null;
  permission: PermissionState | "unknown";
  lock: "none" | "held" | "waiting";
  /** 环境问题：整个队列暂停。 */
  paused: Paused | null;
  /** 没有写入、等用户重试或放弃的任务。 */
  held: HeldTask[];
  /** 属于其他工作空间的任务：不写入、不阻塞。 */
  foreign: ForeignTask[];
  queue: { count: number; bytes: number };
  /** 当前工作空间漏记的互动；没有时为 null。 */
  missed: MissedInteractions | null;
  settings: Settings;
  changes: ExternalChange[];
  /** 调试开关。 */
  slowWrite: boolean;
  pauseBeforeAck: boolean;
  /** 已落盘、等待确认的任务。 */
  pausedTask: string | null;
  log: string[];
  materials: MaterialsState;
  /** 用户档案与互动日志。 */
  people: PeopleState;
};

export type MaterialsState = {
  /** 第一次重建时是已读出的部分（rebuilt_at 为空）。 */
  index: MaterialIndex | null;
  /** 正在完整重建索引：已读 done / total 条。 */
  rebuilding: { done: number; total: number } | null;
  /** 正在下载的媒体与进度；排队的个数。 */
  download: { post_id: string; index: number; received: number; total: number | null } | null;
  waiting: number;
  status: string;
};

/** 选择文件夹的结果。没有成功时不切换，原来的工作空间不变；界面按 code 说明原因。 */
export type ChooseResult =
  | { ok: true; created: boolean }
  /** cancelled：用户在询问时取消；read_only：本页只读（另一个管理页持有写入锁）；detail：版本号或无法识别的原因。 */
  | { ok: false; code: "cancelled" | "read_only" | "permission" | "too_new" | "too_old" | "invalid" | "disk" | "error"; detail: string };

/** 用户点了“下载”的媒体（jobKey）：运行状态，存在扩展源 IndexedDB，不写进工作空间；下载结束即删除。 */
export const USER_MEDIA_KEY = "media_user_requested";

export type HostDeps = {
  kv: { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };
  queue: QueueStore;
  stamps(workspaceId: string): StampStore;
  locks: LockManagerLike;
  newId(): string;
  now(): Date;
  /** 选中的文件夹里有别的内容、不是 XPie 工作空间：问用户是否仍在这里初始化。 */
  confirm(folderName: string): boolean | Promise<boolean>;
  /** 通知发起任务的标签页：已保存。 */
  notifySaved(tabId: number, taskId: string): void;
  onChange(): void;
  userAgent: string;
  /** 本页的随机 ID（实测记录用：区分多个窗口的边栏、页面是否重建）。 */
  pageId: string;
  /** 通知标签页素材的保存与媒体进度。 */
  notifyTab?(tabId: number, message: MaterialProgress): void;
  /** 下载媒体用（manager.ts 传入 fetch）。没有时不下载。 */
  fetch?: FetchLike;
  materialIndex?: MaterialIndexStore;
  /** 告诉其他窗口的边栏：队列或素材变了（只有负责写入的边栏发）。 */
  notifyPanels?(message: PanelMessage): void;
  /** 队列、漏记的互动或当前工作空间可能变了：让 Service Worker 重新判断图标标记。 */
  checkReminder?(): void;
  sleep?(ms: number): Promise<void>;
  /** 高精度计时（耗时记录用）。 */
  clock?(): number;
  /** 某个工作空间“正在写的文件”的记录。 */
  writing?(workspaceId: string): WritingStore;
  /** 诊断事件。 */
  diagnose?(code: EventCode, detail?: EventDetail): void;
  /** 只在开发与测试构建中有：把实测记录写进工作空间；执行调试快照任务。 */
  dev?: {
    writeEvents(root: WsDirHandle, entries: readonly unknown[]): Promise<void>;
    writeSnapshot(root: WsDirHandle, request: DebugWriteSnapshot, options: WriteOptions): Promise<WriteOutcome>;
  };
};

/** 当前打开的工作空间。root 是带写入记录的根目录：所有写入都经过它（swap_cleanup.ts）；handle 只用于授权与读取。 */
type OpenWorkspace = CurrentWorkspace & {
  root: WsDirHandle;
  tracker: WriteTracker;
  /** 打开时是这个 workspace_id 的第几个文件夹；选了备份之后，旧的不再更新修改时间记录与索引。 */
  folder: number;
};

const MAX_LOG = 50;
/** 扫描外部改动时一批最多几个文件：只看修改时间与大小，比读素材快。 */
const SCAN_BATCH_ITEMS = 500;
/** 存过整串的素材：进度里带上条数（含第一条）与有没有存齐；其他素材为空。 */
const threadProgress = (meta: Meta | undefined): { thread?: ThreadProgress } => (meta?.thread === undefined ? {} : { thread: { count: meta.thread.posts.length + 1, complete: meta.thread.complete } });

/** 网页上说明没有下载时句首的名称。 */
const MEDIA_NOUN: Record<MetaMedia["type"], string> = { photo: "nounPhoto", animated_gif: "nounGif", video: "nounVideo" };

/** 工作空间中的一个文件属于哪条素材；不属于素材时为 null。 */
function materialIdOf(path: string): string | null {
  const id = /^materials\/x\/([^/]+)\//.exec(path)?.[1];
  return id !== undefined && isPostId(id) ? id : mediaPostId(path);
}

/** 共用记录里的是不是已打开的这个：ID 相同，且是同一个文件夹（文件夹改名后重新选中时 ID 相同、句柄不同）。 */
async function sameWorkspace(open: CurrentWorkspace, saved: CurrentWorkspace): Promise<boolean> {
  return open.workspace_id === saved.workspace_id && (await isSameFolder(open.handle, saved.handle, true));
}

/** unknown：比较不了时的结果。 */
async function isSameFolder(a: PermissionedDirHandle, b: PermissionedDirHandle, unknown: boolean): Promise<boolean> {
  const handle = a as unknown as Partial<FileSystemHandle>;
  if (typeof handle.isSameEntry !== "function") return true;
  return handle.isSameEntry(b as unknown as FileSystemHandle).catch(() => unknown);
}

export function createHost(deps: HostDeps) {
  const state: HostState = {
    workspace: null,
    permission: "unknown",
    lock: "none",
    paused: null,
    held: [],
    foreign: [],
    queue: { count: 0, bytes: 0 },
    missed: null,
    settings: parseSettings(undefined),
    changes: [],
    slowWrite: false,
    pauseBeforeAck: false,
    pausedTask: null,
    log: [],
    materials: { index: null, rebuilding: null, download: null, waiting: 0, status: "" },
    people: NO_PEOPLE,
  };
  const clock = deps.clock ?? (() => Date.now());
  const indexStore = deps.materialIndex ?? memoryMaterialIndexStore();
  /** 素材 → 发起收藏的标签页与要下载的每个媒体（按序号）的结果（运行状态，用来显示“媒体 n/m”与没有下载的原因）。全部处理完即删除。 */
  type MediaItem = { type: MetaMedia["type"]; state: "pending" | "downloaded" | "too_large" | "failed"; note: string | null };
  const progress = new Map<string, { tab: number | null; items: Map<number, MediaItem>; videos: number; unchanged: boolean; missing: MissingMedia; article_partial: boolean; thread: { thread?: ThreadProgress } }>();
  /** 正在删除的素材：不再开始下载它的媒体。 */
  const deleting = new Set<string>();
  let current: OpenWorkspace | null = null;
  let lock: WriteLock | null = null;
  /** 当前这次申请写入锁的标记：切换后，旧申请的回调不再起作用。 */
  let lockToken: object | null = null;
  let continueAck: (() => void) | null = null;
  const serial = createSerial();
  /** 已落盘、还没出队的素材任务的 meta（onSaved 用）。 */
  const savedMetas = new Map<string, { meta: Meta; unchanged: boolean }>();
  /** 每个工作空间一份写入记录：重新选中同一个工作空间时，正在进行的下载仍算“正在写”。 */
  const trackers = new Map<string, WriteTracker>();
  /** 每个 workspace_id 换过几次文件夹。 */
  const folders = new Map<string, number>();
  const outdated = (ws: OpenWorkspace): boolean => ws.folder !== (folders.get(ws.workspace_id) ?? 0);
  /** 这个工作空间的修改时间记录。换成备份之后，旧文件夹中还没停下的写入不再改动它。 */
  function stampsOf(ws: OpenWorkspace): StampStore {
    const store = deps.stamps(ws.workspace_id);
    return {
      get: (path) => store.get(path),
      all: () => store.all(),
      set: async (path, stamp) => (outdated(ws) ? undefined : store.set(path, stamp)),
      delete: async (path) => (outdated(ws) ? undefined : store.delete(path)),
      clear: async () => (outdated(ws) ? undefined : store.clear()),
    };
  }
  /** 已经告诉过网页“没有写入”的任务，免得每次执行队列都重复通知。 */
  const toldHeld = new Set<string>();
  /** 实测记录（授权、写入锁、写入、页面可见性），只在开发与测试构建中写进工作空间；没拿到锁时先存着，拿到锁后补写。 */
  const eventLog: unknown[] = [];

  const changed = (): void => deps.onChange();
  const log = (text: string): void => {
    state.log.unshift(`${deps.now().toISOString().slice(11, 19)} ${text}`);
    state.log.length = Math.min(state.log.length, MAX_LOG);
    changed();
  };
  const diagnose = (code: EventCode, detail?: EventDetail): void => deps.diagnose?.(code, detail);
  const recordEvent = (event: string, data: Record<string, unknown> = {}): void => {
    if (deps.dev === undefined) return;
    eventLog.push({ at: deps.now().toISOString(), page_id: deps.pageId, event, ...data });
    void flushEvents().catch(() => {});
  };
  const recordPermission = (event: string, permission: string): void => recordEvent(event, { permission });
  const writable = (): boolean => current !== null && state.permission === "granted" && state.lock === "held" && state.paused === null;
  const notifyTab = (task: QueuedTask, message: { state: "held" | "discarded" }): void => {
    if (task.tab_id !== null && task.request.type === "save_material") deps.notifyTab?.(task.tab_id, { type: "material_progress", post_id: task.request.post.id, ...message });
  };

  function setPermission(permission: PermissionState): void {
    const before = state.permission;
    if (permission === before) return;
    state.permission = permission;
    if (before !== "unknown" || permission !== "granted") diagnose(`permission_${permission}`);
  }

  function setPaused(paused: Paused | null): void {
    const before = state.paused;
    state.paused = paused;
    if (before?.kind === paused?.kind) return;
    if (paused === null) {
      log("暂停解除，继续写入");
      diagnose("resumed");
      recordEvent("resumed");
    } else {
      log(`写入暂停：${paused.reason}`);
      diagnose(`paused_${paused.kind}`);
      recordEvent("paused", { kind: paused.kind });
    }
  }

  function open(saved: CurrentWorkspace): OpenWorkspace {
    const id = saved.workspace_id;
    const tracker = trackers.get(id) ?? createWriteTracker(deps.writing?.(id) ?? memoryWritingStore());
    trackers.set(id, tracker);
    return { handle: saved.handle, workspace_id: id, name: saved.name, tracker, root: tracker.track(saved.handle), folder: folders.get(id) ?? 0 };
  }

  /** 环境有没有问题：先授权、文件夹，再看这次的异常是不是磁盘已满。有问题就暂停。 */
  async function environmentProblem(ws: OpenWorkspace, error?: unknown): Promise<Paused | null> {
    const env = await checkEnvironment(ws.handle, ws.workspace_id);
    const problem = env.problem ?? (isDiskFull(error) ? diskFull() : null);
    if (current === ws) {
      setPermission(env.permission);
      if (problem !== null) setPaused(problem);
    }
    return problem;
  }

  /** 用设置（来自 workspace.json），并缓存给 Service Worker 回答 query_settings。 */
  async function applySettings(ws: OpenWorkspace, settings: Settings): Promise<void> {
    state.settings = settings;
    changed();
    const cached = await deps.kv.get<CachedSettings>(SETTINGS_CACHE_KEY);
    if (cached?.workspace_id === ws.workspace_id && JSON.stringify(cached.settings) === JSON.stringify(settings)) return;
    // 缓存是各窗口共用的：只有共用记录中的工作空间才能写。
    const saved = await deps.kv.get<CurrentWorkspace>(CURRENT_KEY);
    if (current !== ws || saved?.workspace_id !== ws.workspace_id) return;
    await deps.kv.set(SETTINGS_CACHE_KEY, { workspace_id: ws.workspace_id, settings } satisfies CachedSettings);
    // 图标的提示按设置的语言写。
    deps.checkReminder?.();
  }

  async function refreshQueue(): Promise<void> {
    const tasks = await deps.queue.list();
    state.queue = { count: tasks.length, bytes: tasks.reduce((s, t) => s + t.bytes, 0) };
    const id = current?.workspace_id ?? null;
    Object.assign(state, sortOutQueue(tasks, id));
    const missed = id === null ? null : await readMissed(deps.kv, id).catch(() => null);
    if (id === (current?.workspace_id ?? null)) state.missed = missed;
    changed();
    deps.checkReminder?.();
  }

  async function flushEvents(): Promise<void> {
    const dev = deps.dev;
    if (dev === undefined || !writable() || current === null || eventLog.length === 0) return;
    const root = current.root;
    const entries = eventLog.splice(0);
    await serial(() => dev.writeEvents(root, entries));
  }

  /** 执行一个任务：写进 ws（与 drainQueue 核对 workspace_id 用的是同一个工作空间）。 */
  async function execute(ws: OpenWorkspace, task: QueuedTask, merged: readonly QueuedTask[]): Promise<ExecuteResult> {
    const request = task.request;
    /** 先查环境：有问题就暂停，没有才搁置。 */
    const pauseOrHold = async (reason: string, path: string | null, error: unknown): Promise<ExecuteResult> => {
      const problem = await environmentProblem(ws, error);
      if (problem !== null) return { ok: false, action: "pause", reason: problem.reason };
      log(`没有写入：${reason}${path === null ? "" : `（${path}）`}`);
      diagnose("task_held", { path, error });
      recordEvent("held", { task_id: task.task_id, reason, path });
      return { ok: false, action: "hold", reason, path };
    };
    if (request.type === "save_material") {
      recordEvent("task_received", { task_id: task.task_id, post_id: request.post.id, download: request.download, has_translation: request.translation !== null, queued_at: task.queued_at });
      const started = clock();
      const outcome = await indexer.write(ws, request.post.id, () =>
        executeSaveMaterial(ws.root, request, stampsOf(ws), { autoVideo: state.settings.auto_download_video }),
      );
      if (outcome.status === "failed") {
        recordEvent("save_failed", { task_id: task.task_id, post_id: request.post.id, reason: outcome.reason });
        diagnose("task_failed", { path: `materials/x/${request.post.id}/meta.json` });
        return { ok: false, action: "drop", reason: outcome.reason };
      }
      if (outcome.status === "conflict") return pauseOrHold(outcome.reason, outcome.path, outcome.error);
      if (outcome.status === "error") return pauseOrHold(t("fileError", colon(errorDetail(outcome.error))), outcome.path, outcome.error);
      for (const path of outcome.wrote) recordEvent(path.endsWith("note.json") ? "note_written" : path.endsWith("article.md") ? "article_written" : "meta_written", { task_id: task.task_id, post_id: request.post.id, path });
      recordEvent("material_saved", { task_id: task.task_id, post_id: request.post.id, created: outcome.created, ms: Math.round(clock() - started), queued_at: task.queued_at });
      // 上次已经写完、没来得及确认的任务重放时也没有写入，但它就是第一次收藏（saved_at 取自任务）。
      const unchanged = !outcome.created && outcome.wrote.length === 0 && outcome.meta.saved_at !== request.created_at;
      savedMetas.set(task.task_id, { meta: outcome.meta, unchanged });
      return { ok: true, detail: `素材 ${request.post.id}（${outcome.created ? "新保存" : outcome.wrote.length > 0 ? "已有，补写 " + outcome.wrote.length + " 个文件" : "已有，没有变化"}）` };
    }
    if (request.type === "save_interaction") {
      const more = merged.flatMap((t) => (t.request.type === "save_interaction" ? [t.request.record] : []));
      try {
        const outcome = await executeSaveInteractions(ws.root, [request.record, ...more], stampsOf(ws));
        if (outcome.status === "conflict") return pauseOrHold(outcome.reason, outcome.path, outcome.error);
        return { ok: true, detail: `${outcome.appended} 条互动` };
      } catch (error) {
        return pauseOrHold(t("fileError", colon(errorDetail(error))), interactionPath(request.record.at).join("/"), error);
      }
    }
    if (deps.dev === undefined) return { ok: false, action: "drop", reason: "调试任务，这个版本不执行" };
    let outcome: WriteOutcome;
    try {
      outcome = await deps.dev.writeSnapshot(ws.root, request, {
        stamps: stampsOf(ws),
        beforeLine: state.slowWrite
          ? async (i) => {
              log(`慢速写入：第 ${i + 1} 行前等待 3 秒`);
              await new Promise((r) => setTimeout(r, 3000));
            }
          : undefined,
      });
    } catch (error) {
      return pauseOrHold(t("fileError", colon(errorDetail(error))), null, error);
    }
    if (outcome.status === "conflict") return pauseOrHold(outcome.reason, outcome.path, undefined);
    return { ok: true, detail: outcome.status === "already" ? `${outcome.path}（已在文件中，未重复写入）` : `${outcome.path}（追加 ${outcome.appendedLines} 行）` };
  }

  /** 搁置的任务与排在它后面的任务：告诉网页“没有写入”（不带原因与路径）。 */
  function tellHeld(task: QueuedTask): void {
    if (toldHeld.has(task.task_id)) return;
    toldHeld.add(task.task_id);
    notifyTab(task, { state: "held" });
  }

  /** 按顺序执行待写队列（只有持锁、已授权、没有暂停时）。 */
  async function drain(): Promise<void> {
    if (!writable() || current === null) {
      await refreshQueue();
      return;
    }
    /** 这次写了互动日志的工作空间与文件。 */
    const logs = new Set<string>();
    let wroteIn: OpenWorkspace | null = null;
    await serial(async () => {
      // 在串行队列里、轮到执行时才读当前工作空间：排队期间可能已切换到另一个工作空间（实测遇到过）。
      // 核对 workspace_id 与写入用同一个工作空间，旧任务不会写进新工作空间。
      if (!writable() || current === null) return;
      const ws = current;
      await drainQueue({
        store: deps.queue,
        workspaceId: ws.workspace_id,
        now: deps.now,
        execute: (task, merged) => execute(ws, task, merged),
        beforeAck: state.pauseBeforeAck
          ? async (task) => {
              state.pausedTask = task.task_id;
              log(`已落盘、未确认：${task.task_id.slice(0, 8)}。现在可以关闭管理页，或点“继续确认”`);
              await new Promise<void>((resolve) => {
                continueAck = resolve;
              });
              state.pausedTask = null;
              continueAck = null;
            }
          : undefined,
        onSaved: (task, detail) => {
          log(`已保存：${detail}`);
          recordEvent("saved", { task_id: task.task_id, detail });
          if (task.request.type === "save_interaction") {
            wroteIn = ws;
            logs.add(interactionPath(task.request.record.at).join("/"));
          }
          if (task.request.type === "save_material") {
            const saved = savedMetas.get(task.task_id);
            savedMetas.delete(task.task_id);
            const postId = task.request.post.id;
            if (task.tab_id !== null) deps.notifyTab?.(task.tab_id, { type: "material_progress", post_id: postId, state: "saved", translated: task.request.translation !== null, unchanged: saved?.unchanged === true, article_partial: saved?.meta.article?.full_text === false, ...threadProgress(saved?.meta) });
            if (saved !== undefined) void afterMaterialSaved(ws, saved.meta, task.request.download, task.tab_id, saved.unchanged);
          } else if (task.tab_id !== null) deps.notifySaved(task.tab_id, task.task_id);
        },
        onHeld: tellHeld,
        onWaiting: tellHeld,
        onFailed: (task, reason) => {
          log(`保存失败（已出队）：${reason}`);
          if (task.request.type === "save_material" && task.tab_id !== null) {
            deps.notifyTab?.(task.tab_id, { type: "material_progress", post_id: task.request.post.id, state: "failed", reason });
          }
        },
      });
    });
    await refreshQueue();
    postQueue();
    if (wroteIn !== null) await peopleChanged(wroteIn, [...logs]);
  }

  /** 告诉其他窗口的边栏：队列变了。 */
  function postQueue(): void {
    if (current !== null && state.lock === "held") deps.notifyPanels?.({ workspace_id: current.workspace_id, kind: "queue", post_ids: [] });
  }

  /**
   * 重新检查环境，通过就继续执行（暂停的解除都经过这里）：恢复授权、拿到锁、窗口获得焦点、有新任务、用户点“重试”。
   * 不会重试搁置的任务。
   */
  async function resume(): Promise<void> {
    // 先核对共用的记录。同一个工作空间换了句柄（文件夹改名后重新选中）时锁不变，重新走一遍拿到锁之后的流程。
    if ((await followRecord()) && state.lock === "held") return takeOver();
    if (current === null) return refreshQueue();
    const ws = current;
    let wasPaused = false;
    // 读 workspace.json 与使用其中的设置在同一次串行操作里：不会用读到的旧设置盖掉刚保存的。
    const ready = await serial(async () => {
      const env = await checkEnvironment(ws.handle, ws.workspace_id);
      if (current !== ws) return false;
      setPermission(env.permission);
      wasPaused = state.paused !== null;
      setPaused(env.problem);
      if (env.workspaceJson === null) return false;
      state.workspace = { name: ws.name, workspace_id: ws.workspace_id, schema_version: env.schemaVersion };
      await applySettings(ws, settingsOf(env.workspaceJson));
      return current === ws;
    });
    if (!ready || current !== ws) return refreshQueue();
    if (!people.has(ws)) void people.refresh(ws);
    if (lock === null) {
      requestLock(ws); // 拿到后在 onLockAcquired 中继续
      return refreshQueue();
    }
    await drain();
    if (wasPaused) {
      await indexer.check();
      await resumeDownloads();
    }
  }

  /** 正在进行的外部改动扫描。 */
  let scanning: { ws: OpenWorkspace; done: Promise<void> } | null = null;
  /** 已经按哪次外部改动重新读过素材：路径 → 改动后的样子。 */
  const reread = new Map<string, string>();

  /** 更新 state.changes 中这些路径的结果，返回素材需要重新读的帖子 ID（只算新的改动）。 */
  function noteChanges(results: ReadonlyArray<[string, Awaited<ReturnType<typeof checkFile>>]>): string[] {
    if (results.length === 0) return [];
    const checked = new Set(results.map(([path]) => path));
    const changes = state.changes.filter((c) => !checked.has(c.path));
    const ids: string[] = [];
    for (const [path, found] of results) {
      if (found === null) {
        reread.delete(path);
        continue;
      }
      changes.push(found.change);
      const id = materialIdOf(path);
      if (id !== null && reread.get(path) !== found.signature) ids.push(id);
      reread.set(path, found.signature);
    }
    state.changes = changes.sort((a, b) => a.path.localeCompare(b.path));
    changed();
    return ids;
  }

  /** 扫描外部改动（契约 §4a），分批进行；上一次还没做完就等它，不再开始新的。 */
  function scan(): Promise<void> {
    if (current === null || state.permission !== "granted") return Promise.resolve();
    if (scanning !== null && scanning.ws === current) return scanning.done;
    const job = { ws: current, done: Promise.resolve() };
    scanning = job;
    job.done = runScan(job.ws).finally(() => {
      if (scanning === job) scanning = null;
    });
    return job.done;
  }

  async function runScan(ws: OpenWorkspace): Promise<void> {
    const stamps = stampsOf(ws);
    // 文件夹不见了时，每个文件都会像是“被删除”：先查环境。
    if ((await serial(() => environmentProblem(ws))) !== null) return;
    const recorded = [...(await stamps.all())];
    if (current !== ws) return;
    const paths = new Set(recorded.map(([path]) => path));
    state.changes = state.changes.filter((c) => paths.has(c.path));
    changed();
    const ids = new Set<string>();
    await inBatches(
      recorded,
      { serial, clock, proceed: () => current === ws && state.permission === "granted", valid: async () => (await environmentProblem(ws)) === null },
      // 读不到的不判断。
      ([path, stamp]) => checkFile(ws.root, stamps, path, stamp).then((found) => ({ found }), () => null),
      (results) => {
        for (const id of noteChanges(results.flatMap(([[path], r]) => (r === null ? [] : [[path, r.found] as [string, typeof r.found]])))) ids.add(id);
      },
      SCAN_BATCH_ITEMS,
    );
    if (ids.size > 0 && current === ws) await indexer.reread(ws, [...ids]);
    await people.refresh(ws);
  }

  /** 只重新检查这几个文件（处理了某条改动之后，不必全部扫描）。 */
  async function recheck(ws: OpenWorkspace, paths: readonly string[]): Promise<void> {
    const ids = await serial(async () => {
      if (current !== ws || (await environmentProblem(ws)) !== null) return [];
      const results: Array<[string, Awaited<ReturnType<typeof checkFile>>]> = [];
      for (const path of paths) results.push([path, await checkFile(ws.root, stampsOf(ws), path)]);
      return noteChanges(results);
    });
    if (ids.length > 0) await indexer.reread(ws, [...new Set(ids)]);
    if (paths.some(isPeoplePath)) await people.refresh(ws, paths);
  }

  /** 在串行队列中处理队列里的一条搁置任务；只有持锁的管理页能做。 */
  async function withHeldTask(taskId: string, job: (ws: OpenWorkspace, task: QueuedTask) => Promise<void>): Promise<void> {
    await serial(async () => {
      if (current === null || state.lock !== "held") return;
      const task = await deps.queue.get(taskId);
      if (task?.held !== undefined && task.workspace_id === current.workspace_id) await job(current, task);
    });
  }

  /** 用户点“重试”：按文件现状更新记录，再执行它与等待它的任务。 */
  async function retryTask(taskId: string): Promise<void> {
    let touched: { ws: OpenWorkspace; paths: string[] } | null = null;
    await withHeldTask(taskId, async (ws, task) => {
      // 环境有问题时不动记录：文件夹不见了会被当成“文件已删除”。
      if ((await environmentProblem(ws)) !== null) return;
      // 任务要写的文件一次全部更新：整个素材目录被删除时，不用逐个文件点“重试”。
      touched = { ws, paths: pathsOf(task) };
      for (const path of touched.paths) await acceptExternalChange(ws.root, stampsOf(ws), path);
      const { held: _held, ...rest } = task;
      await deps.queue.put(rest);
      toldHeld.delete(taskId);
      recordEvent("retry", { task_id: taskId });
    });
    await resume();
    const handled = touched as { ws: OpenWorkspace; paths: string[] } | null;
    if (handled !== null) await recheck(handled.ws, handled.paths);
  }

  /** 用户放弃一条搁置的任务：出队，不写任何文件，接着执行等待它的任务。 */
  async function discardTask(taskId: string): Promise<void> {
    await withHeldTask(taskId, async (_ws, task) => {
      await deps.queue.delete(taskId);
      log("已放弃一条没有保存的任务");
      diagnose("task_discarded", { path: task.held?.path });
      recordEvent("discarded", { task_id: taskId });
      notifyTab(task, { state: "discarded" });
    });
    await resume();
  }

  /** 放弃属于其他工作空间的任务；不给 taskIds 时放弃全部。 */
  async function discardForeign(taskIds?: readonly string[]): Promise<void> {
    await serial(async () => {
      if (state.lock === "waiting") return; // 另一个窗口的边栏负责写入，这里只能查看
      const id = current?.workspace_id;
      // 别的窗口刚换了工作空间、这里还没跟上时，属于新工作空间的任务不能放弃。
      const recorded = (await deps.kv.get<CurrentWorkspace>(CURRENT_KEY))?.workspace_id;
      for (const task of await deps.queue.list()) {
        if (task.workspace_id === id || task.workspace_id === recorded || (taskIds !== undefined && !taskIds.includes(task.task_id))) continue;
        await deps.queue.delete(task.task_id);
        log("已放弃一条属于其他工作空间的任务");
        diagnose("foreign_discarded");
        notifyTab(task, { state: "discarded" });
      }
    });
    await refreshQueue();
    postQueue();
  }

  /** 用户看过“有互动没有记录”，点了“知道了”。显示之后又漏了的，更新数字，请用户再看一次。 */
  async function dismissMissed(): Promise<void> {
    const id = current?.workspace_id;
    if (id === undefined) return;
    if ((await readMissed(deps.kv, id))?.count === state.missed?.count) await clearMissed(deps.kv, id);
    await refreshQueue();
    deps.notifyPanels?.({ workspace_id: id, kind: "queue", post_ids: [] });
  }

  /**
   * 修改设置（契约 §1.1）：在 workspace.json 的最新内容上只改给出的字段。没有写入时返回原因。
   * 文件被外部改动过：合规就在现有内容上改，不合规不写。
   */
  async function updateSettings(patch: Partial<Settings>): Promise<{ ok: true } | { ok: false; reason: string }> {
    return serial(async () => {
      if (current === null) return { ok: false, reason: t("editNoFolder") };
      if (state.lock !== "held") return { ok: false, reason: t("editReadOnly") };
      const ws = current;
      const env = await checkEnvironment(ws.handle, ws.workspace_id);
      const refuse = (reason: string, error?: unknown): { ok: false; reason: string } => {
        log(`设置没有保存：${reason}`);
        diagnose("settings_failed", { path: "workspace.json", error });
        return { ok: false, reason };
      };
      if (env.workspaceJson === null) {
        setPermission(env.permission);
        setPaused(env.problem);
        return refuse(env.problem!.reason);
      }
      let text: string;
      try {
        text = withSettings(env.workspaceJson, patch);
      } catch (error) {
        return refuse(technical(errorText(error)), error);
      }
      try {
        const handle = await fileAt(ws.root, ["workspace.json"], true);
        await writeWhole(handle, text);
        await stampsOf(ws).set("workspace.json", stampOf(await handle.getFile()));
      } catch (error) {
        const problem = await environmentProblem(ws, error);
        return refuse(problem?.reason ?? t("writeError", colon(errorDetail(error))), error);
      }
      await applySettings(ws, settingsOf(text));
      return { ok: true };
    });
  }

  // —— 素材：索引、媒体下载 ——

  const setMaterials = (patch: Partial<MaterialsState>): void => {
    Object.assign(state.materials, patch);
    changed();
  };

  const indexer = createMaterialIndexer<OpenWorkspace>({
    store: indexStore,
    serial,
    clock,
    now: deps.now,
    current: () => current,
    writer: () => state.lock === "held",
    outdated,
    environmentOk: async (ws) => (await environmentProblem(ws)) === null,
    get: () => state.materials.index,
    set: setMaterials,
    post: (message) => deps.notifyPanels?.(message),
    onRebuilt: (index) => {
      for (const { post_id } of index.errors.slice(0, 5)) diagnose("index_error", { path: `materials/x/${post_id}/meta.json`, error: "UnrecognizedFileError" });
      setMaterials({ status: `已从工作空间重建素材索引：${index.materials.length} 条素材，${index.incomplete.length} 个未完成的保存，耗时 ${index.rebuild_ms} 毫秒` });
      recordEvent("index_rebuilt", { materials: index.materials.length, incomplete: index.incomplete.length, errors: index.errors.length, ms: index.rebuild_ms });
    },
    onError: (error) => {
      log(`读写素材索引出错：${String(error)}`);
      diagnose("index_error", { error });
    },
  });

  // —— 用户档案与互动日志 ——

  const people = createPeopleReader<OpenWorkspace>({
    serial,
    clock,
    current: () => current,
    environmentOk: async (ws) => (await environmentProblem(ws)) === null,
    set: (next) => {
      state.people = next;
      changed();
    },
    onUnrecognized: (path) => {
      log(`无法识别，跳过了：${path}`);
      diagnose("people_unrecognized", { path, error: "UnrecognizedFileError" });
    },
    onError: (error) => log(`读用户档案与互动记录出错：${String(error)}`),
  });

  /** 本页写过这些文件：重读它们，并告诉其他窗口的边栏。 */
  async function peopleChanged(ws: OpenWorkspace, paths: readonly string[]): Promise<void> {
    await people.refresh(ws, paths);
    deps.notifyPanels?.({ workspace_id: ws.workspace_id, kind: "people", post_ids: [] });
  }

  async function userRequested(): Promise<Set<string>> {
    return new Set((await deps.kv.get<string[]>(USER_MEDIA_KEY)) ?? []);
  }
  /** 读出、修改、写回是一次操作：一个下载结束时，另一条素材可能正在加或清标记。 */
  const requesting = createSerial();
  function setUserRequested(update: (keys: Set<string>) => void): Promise<void> {
    return requesting(async () => {
      const keys = await userRequested();
      update(keys);
      await deps.kv.set(USER_MEDIA_KEY, [...keys]);
    });
  }

  function notifyMedia(postId: string, percent: number | null): void {
    const p = progress.get(postId);
    if (p === undefined || p.tab === null) return;
    const items = [...p.items.values()];
    const count = (s: MediaItem["state"]): number => items.filter((i) => i.state === s).length;
    deps.notifyTab?.(p.tab, {
      type: "material_progress",
      post_id: postId,
      state: "media",
      done: count("downloaded"),
      total: items.length,
      too_large: count("too_large"),
      failed: count("failed"),
      percent,
      note: items.length === 1 ? items[0]!.note : null,
      videos: p.videos,
      unchanged: p.unchanged,
      ...p.missing,
      article_partial: p.article_partial,
      ...p.thread,
    });
  }

  /** 这条素材现在有没有视频、GIF 没下载：与 query_marks 用同一份数据（刚更新过的索引）；还没有索引时读文件。读不出来为 null。 */
  async function missingNow(ws: OpenWorkspace, postId: string): Promise<MissingMedia | null> {
    const indexed = state.materials.index?.materials.find((m) => m.post_id === postId);
    if (indexed !== undefined) return missingMedia(indexed.media);
    const found = await scanMaterial(ws.handle, postId).catch(() => null);
    return found?.kind === "material" ? missingMedia(found.entry.media) : null;
  }

  const pageAbort = new AbortController();

  const mediaQueue = createMediaQueue({
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    onChange: () => setMaterials({ waiting: mediaQueue.waiting.length }),
    attempt: async (job, cancelled): Promise<JobAttempt> => {
      if (current === null || current.workspace_id !== job.workspace_id || !writable()) return { status: "skipped", reason: "工作空间不可写" };
      if (deps.fetch === undefined) return { status: "skipped", reason: "不能下载" };
      if (deleting.has(job.post_id)) return { status: "skipped", reason: "素材正在删除" };
      const ws = current;
      const meta = await readMeta(ws.handle, job.post_id);
      const media = meta?.media[job.index];
      if (media === undefined) return { status: "skipped", reason: "素材或媒体不存在" };
      if (media.status !== "pending") return { status: "skipped", reason: `状态为 ${media.status}` };
      // 文件已在（下载完、状态没更新时中断）：以文件为准。
      if (await mediaFileExists(ws.handle, media.file)) return { status: "downloaded", bytes: 0, ms: 0 };
      setMaterials({ download: { post_id: job.post_id, index: job.index, received: 0, total: null } });
      let lastNotified = -1;
      try {
        const outcome = await downloadMedia(ws.root, media, {
          fetch: deps.fetch,
          limit: limitFor(media.type, job.user, state.settings.gif_auto_limit_mb),
          quality: state.settings.video_quality,
          stamps: stampsOf(ws),
          now: clock,
          signal: AbortSignal.any([pageAbort.signal, cancelled]),
          onProgress: (received, total) => {
            state.materials.download = { post_id: job.post_id, index: job.index, received, total };
            const percent = total === null || total === 0 ? null : Math.min(100, Math.floor((received / total) * 100));
            if (percent !== lastNotified) {
              lastNotified = percent ?? -1;
              changed();
              notifyMedia(job.post_id, percent);
            }
          },
        });
        // 环境问题（磁盘已满、授权被收回、文件夹不见了）：暂停，媒体仍是待下载，解除后重新下载。
        if (outcome.status === "error" && outcome.cause !== undefined && !pageAbort.signal.aborted && !cancelled.aborted) {
          const problem = await environmentProblem(ws, outcome.cause);
          if (problem !== null) return { status: "skipped", reason: problem.reason };
        }
        return outcome;
      } finally {
        setMaterials({ download: null });
      }
    },
    finish: async (job, status, attempt) => {
      const media = `${job.post_id}#${job.index + 1}`;
      const paused = attempt.status === "skipped" && state.paused !== null;
      if (attempt.status === "downloaded") recordEvent("media_downloaded", { post_id: job.post_id, index: job.index, bytes: attempt.bytes, ms: attempt.ms, user: job.user });
      else if (attempt.status === "too_large") recordEvent("media_too_large", { post_id: job.post_id, index: job.index, bytes: attempt.bytes, limit: attempt.limit, user: job.user });
      else if (attempt.status === "error") recordEvent("media_failed", { post_id: job.post_id, index: job.index, reason: attempt.reason, user: job.user });
      else recordEvent("media_skipped", { post_id: job.post_id, index: job.index, reason: attempt.reason });
      if (attempt.status === "too_large" || attempt.status === "error") {
        const path = state.materials.index?.materials.find((m) => m.post_id === job.post_id)?.media[job.index]?.file;
        diagnose(attempt.status === "error" ? "media_failed" : "media_too_large", { path, error: attempt.status === "error" ? attempt.cause : undefined });
      }
      // 暂停时没有下载成：留着“用户点了下载”的标记，解除后仍按主动下载的上限。
      if (!paused) await setUserRequested((keys) => keys.delete(jobKey(job))).catch(() => {});
      const ws = current;
      if (status !== null && ws !== null && ws.workspace_id === job.workspace_id && writable()) {
        await writeMediaStatus(ws, job.post_id, job.index, status);
        await indexer.refresh(ws, job.post_id);
      }
      const missing = ws === null ? null : await missingNow(ws, job.post_id);
      const p = progress.get(job.post_id);
      if (p !== undefined && missing !== null) p.missing = missing;
      const item = p?.items.get(job.index);
      const label = item === undefined ? "" : t(MEDIA_NOUN[item.type]);
      const note =
        attempt.status === "too_large"
          ? t(job.user ? "noteTooLarge" : "noteTooLargeAuto", label, Math.round(attempt.limit / 1048576))
          : attempt.status === "error"
            ? t("noteDownloadFailed", label, colon(attempt.reason))
            : null;
      if (note !== null) log(`媒体 ${media}：${note}`);
      if (p === undefined) return;
      if (attempt.status !== "skipped") {
        if (item !== undefined) p.items.set(job.index, { type: item.type, state: attempt.status === "error" ? "failed" : attempt.status, note });
      } else if (!paused) p.items.delete(job.index); // 不用下载了；暂停的仍算待下载
      notifyMedia(job.post_id, null);
      if ([...p.items.values()].every((i) => i.state !== "pending")) progress.delete(job.post_id);
    },
  });

  /**
   * 在串行队列中更新一个媒体的状态。meta.json 被外部改动时不覆盖，媒体文件保留，列入“外部改动”，不算搁置的任务；
   * 下次保存或打开边栏时以文件为准。返回是否写成。
   */
  async function writeMediaStatus(ws: OpenWorkspace, postId: string, index: number, status: MediaStatus): Promise<boolean> {
    const path = `materials/x/${postId}/meta.json`;
    let failure: { reason: string; error: unknown } | null = null;
    try {
      const outcome = await serial(() => indexer.write(ws, postId, () => applyMediaStatus(ws.root, postId, index, status, stampsOf(ws))));
      if (outcome.status === "conflict") failure = outcome;
    } catch (error) {
      failure = { reason: String(error), error };
    }
    if (failure === null) return true;
    if ((await environmentProblem(ws, failure.error)) !== null) return false;
    log(`媒体状态没有写入：${failure.reason}（${path}）`);
    diagnose("media_status_conflict", { path, error: failure.error });
    await recheck(ws, [path]);
    if (!state.changes.some((c) => c.path === path)) state.changes = [...state.changes, { path, change: "modified" }];
    changed();
    return false;
  }

  /** 一条素材中待下载、文件还不在的媒体排进下载。 */
  async function queueMedia(ws: OpenWorkspace, meta: Meta, user: boolean, tab: number | null, unchanged = false): Promise<void> {
    const jobs: MediaJob[] = [];
    const requested = await userRequested();
    for (const [index, m] of meta.media.entries()) {
      if (m.status !== "pending") continue;
      const job: MediaJob = { workspace_id: ws.workspace_id, post_id: meta.post_id, index, user };
      job.user ||= requested.has(jobKey(job));
      jobs.push(job);
    }
    if (user && jobs.length > 0) await setUserRequested((keys) => jobs.forEach((j) => keys.add(jobKey(j))));
    if (jobs.length > 0 || tab !== null) {
      const missing = await missingNow(ws, meta.post_id);
      // 上一次收藏的媒体还没处理完时接着算：已有的结果（如 GIF 超限）不丢，重新下载的改回待下载。
      const old = progress.get(meta.post_id);
      const items = old?.items ?? new Map<number, MediaItem>();
      for (const { index } of jobs) items.set(index, { type: meta.media[index]!.type, state: "pending", note: null });
      // 没有下载、这次也不下载的视频单独说明；这次因超过上限或失败没有下载的已经计在 items 里。
      const videos = meta.media.filter((m, i) => m.type === "video" && (m.status === "on_demand" || m.status === "failed") && !items.has(i)).length;
      progress.set(meta.post_id, { tab: tab ?? old?.tab ?? null, items, videos, unchanged, missing: missing ?? old?.missing ?? { video_missing: false, gif_missing: false }, article_partial: meta.article?.full_text === false, thread: threadProgress(meta) });
    }
    // 开始下载时也通知一次：网页上的下载按钮随即去掉。
    notifyMedia(meta.post_id, null);
    if (jobs.length === 0) {
      if (progress.get(meta.post_id)?.items.size === 0) progress.delete(meta.post_id);
    }
    for (const job of jobs) mediaQueue.add(job);
  }

  async function afterMaterialSaved(ws: OpenWorkspace, meta: Meta, user: boolean, tab: number | null, unchanged: boolean): Promise<void> {
    await indexer.refresh(ws, meta.post_id);
    // 还没有索引：开始重建，不等它做完。
    if (state.materials.index === null) void indexer.rebuildIndex();
    await queueMedia(ws, meta, user, tab, unchanged);
  }

  // —— 边栏中编辑、删除、下载 ——

  const refuse = (code: Exclude<EditResult, { ok: true }>["code"], reason: string): EditResult => ({ ok: false, code, reason });

  /** 现在能不能改这个工作空间中的素材；能改时为 null。 */
  async function editProblem(ws: OpenWorkspace | null): Promise<EditResult | null> {
    if (ws === null) return refuse("environment", t("editNoFolder"));
    if (state.lock !== "held") return refuse("read_only", t("editReadOnly"));
    if (current !== ws) return refuse("environment", t("editSwitched"));
    const problem = await environmentProblem(ws);
    return problem === null ? null : refuse("environment", problem.reason);
  }

  /** 在串行队列中改一条素材，之后更新索引。没有做成时返回原因；环境问题照常暂停。 */
  async function editMaterial<T>(postId: string, job: (ws: OpenWorkspace) => Promise<EditOutcome<T>>, done: (ws: OpenWorkspace, value: T) => Promise<void> = async () => {}): Promise<EditResult> {
    const ws = current;
    const result = await serial(async (): Promise<EditResult | { value: T }> => {
      const problem = await editProblem(ws);
      if (problem !== null) return problem;
      if (!isPostId(postId)) return refuse("missing", t("editMissing"));
      const outcome = await indexer.write(ws!, postId, () => job(ws!));
      if (outcome.status === "done") return { value: outcome.value };
      if (outcome.status === "refused") return refuse(outcome.code, outcome.reason);
      const environment = await environmentProblem(ws!, outcome.error);
      if (environment !== null) return refuse("environment", environment.reason);
      log(`素材 ${postId}：${outcome.reason}`);
      diagnose("material_edit_failed", { error: outcome.error });
      return refuse("error", outcome.reason);
    });
    const refused = "ok" in result;
    if (ws !== null && !(refused && !result.ok && result.code === "read_only") && isPostId(postId)) await indexer.refresh(ws, postId);
    if (refused) return result;
    await done(ws!, result.value);
    return { ok: true };
  }

  /**
   * 编辑标签、备注：只改给出的字段。expected：编辑基线，要改的字段在用户开始编辑时的值。
   * 没有给出时取发起请求这一刻索引中的值（界面显示的就是它）；索引中没有这条素材时不改。
   */
  function updateNote(postId: string, patch: NotePatch, expected?: NotePatch): Promise<EditResult> {
    let base = expected;
    if (base === undefined) {
      const entry = state.materials.index?.materials.find((m) => m.post_id === postId);
      if (entry !== undefined) base = { ...(patch.tags !== undefined ? { tags: [...entry.tags] } : {}), ...(patch.note !== undefined ? { note: entry.note } : {}) };
    }
    return editMaterial(postId, async (ws) =>
      base === undefined ? { status: "refused", code: "missing", reason: t("editMissing") } : executeUpdateNote(ws.root, postId, patch, stampsOf(ws), base),
    );
  }

  /** 编辑一个用户的标签、备注（契约 §5a）：只改给出的字段。expected：编辑基线。user 的 handle、名称是现在知道的最新值。 */
  async function updateContact(user: ContactUser, patch: NotePatch, expected: NotePatch): Promise<EditResult> {
    const ws = current;
    const result = await serial(async (): Promise<EditResult> => {
      const problem = await editProblem(ws);
      if (problem !== null) return problem;
      const outcome = await executeUpdateContact(ws!.root, user, patch, stampsOf(ws!), expected, deps.now().toISOString());
      if (outcome.status === "done") return { ok: true };
      if (outcome.status === "refused") return refuse(outcome.code, outcome.reason);
      const environment = await environmentProblem(ws!, outcome.error);
      if (environment !== null) return refuse("environment", environment.reason);
      log(`用户的标签、备注没有保存：${outcome.reason}`);
      diagnose("contact_edit_failed", { error: outcome.error });
      return refuse("error", outcome.reason);
    });
    if (ws !== null && isPostId(user.rest_id) && (result.ok || result.code === "conflict")) await peopleChanged(ws, [contactPath(user.rest_id).join("/")]);
    return result;
  }

  /** 边栏中点“下载”：等同在网页上点“下载”，也用于重试失败的媒体。 */
  function downloadMaterial(postId: string): Promise<EditResult> {
    return editMaterial(
      postId,
      (ws) => executeMarkDownload(ws.root, postId, stampsOf(ws)),
      (ws, meta) => queueMedia(ws, meta, true, null),
    );
  }

  /** 这条素材有没有搁置的任务：删除后重试，素材又会出现。 */
  async function hasHeldTask(ws: OpenWorkspace, postId: string): Promise<boolean> {
    return (await deps.queue.list()).some((t) => t.held !== undefined && t.workspace_id === ws.workspace_id && t.request.type === "save_material" && t.request.post.id === postId);
  }

  /** 删除一条素材。询问由界面负责。 */
  async function deleteMaterial(postId: string): Promise<EditResult> {
    // 已经在排队的收藏先写完：否则删除之后它又会出现。
    await drain();
    const ws = current;
    const heldReason = t("editHeld");
    const problem = await serial(async () => (await editProblem(ws)) ?? ((await hasHeldTask(ws!, postId)) ? refuse("conflict", heldReason) : null));
    if (problem !== null || ws === null) return problem ?? refuse("environment", t("editNoFolder"));
    deleting.add(postId);
    try {
      // 网页上还显示着下载进度：告诉它不再继续。
      const tab = progress.get(postId)?.tab ?? null;
      progress.delete(postId);
      if (tab !== null) deps.notifyTab?.(tab, { type: "material_progress", post_id: postId, state: "discarded" });
      await mediaQueue.cancel(ws.workspace_id, postId);
      const result = await editMaterial(postId, async (w) => {
        // 等下载停下的时候可能又有任务搁置了。
        if (await hasHeldTask(w, postId)) return { status: "refused", code: "conflict", reason: heldReason };
        const outcome = await executeDelete(w.root, postId, stampsOf(w), await w.tracker.leftovers());
        if (outcome.status === "done") {
          await setUserRequested((keys) => keys.forEach((key) => key.startsWith(`${w.workspace_id}|${postId}|`) && keys.delete(key)));
          state.changes = state.changes.filter((c) => materialIdOf(c.path) !== postId);
        }
        return outcome;
      });
      if (result.ok) {
        log(`已删除素材 ${postId}`);
        recordEvent("material_deleted", { post_id: postId });
      }
      return result;
    } finally {
      deleting.delete(postId);
    }
  }

  /** 管理页打开时：继续下载所有待下载的媒体。 */
  async function resumeDownloads(): Promise<void> {
    if (current === null || !writable()) return;
    const ws = current;
    mediaQueue.retain(ws.workspace_id);
    const requested = await userRequested();
    for (const entry of state.materials.index?.materials ?? []) {
      for (const [index, m] of entry.media.entries()) {
        if (m.status !== "pending") continue;
        const job: MediaJob = { workspace_id: ws.workspace_id, post_id: entry.post_id, index, user: false };
        job.user = requested.has(jobKey(job));
        mediaQueue.add(job);
      }
    }
  }

  /** 调试：失败的媒体改回待下载并重新下载。 */
  async function retryFailedMedia(): Promise<void> {
    if (current === null || !writable()) {
      log("没有可写的工作空间");
      return;
    }
    const ws = current;
    let count = 0;
    for (const entry of state.materials.index?.materials ?? []) {
      for (const [index, m] of entry.media.entries()) {
        if (m.status !== "failed") continue;
        if (await writeMediaStatus(ws, entry.post_id, index, "pending")) count += 1;
      }
      if (entry.media.some((m) => m.status === "failed")) await indexer.refresh(ws, entry.post_id);
    }
    log(`把 ${count} 个失败的媒体改回待下载`);
    await resumeDownloads();
  }

  /** 清理上次没写完留下的 .crswap。失败只记诊断，不影响启动。 */
  async function cleanSwaps(ws: OpenWorkspace): Promise<void> {
    const store = deps.writing?.(ws.workspace_id);
    if (store === undefined) return;
    try {
      await serial(async () => {
        const paths = await ws.tracker.leftovers();
        if (paths.length === 0) return;
        const removed = await cleanSwapFiles(ws.root, paths, (path, error) => diagnose("swap_cleanup_failed", { path, error }));
        await store.remove(paths);
        if (removed.length > 0) log(`清理了 ${removed.length} 个没写完的临时文件`);
        recordEvent("swap_cleaned", { checked: paths, removed });
      });
    } catch (error) {
      diagnose("swap_cleanup_failed", { error });
    }
  }

  /** 模板更新后更新工作空间的说明文件（契约 §7）。失败不影响启动。 */
  async function refreshReadme(ws: OpenWorkspace): Promise<void> {
    try {
      if (await serial(() => updateReadme(ws.root, stampsOf(ws)))) log("更新了工作空间中的 README.md");
    } catch (error) {
      log(`README.md 没有更新：${String(error)}`);
      await environmentProblem(ws, error);
    }
  }

  /** 拿到锁之后（或锁不变、换了句柄之后）：清理、写队列、核对索引、继续下载，最后扫描外部改动。 */
  async function takeOver(): Promise<void> {
    if (current === null) return;
    const ws = current;
    // 等锁期间授权或文件夹可能变了：没有问题才清理。
    if ((await environmentProblem(ws)) === null) {
      await cleanSwaps(ws);
      await refreshReadme(ws);
    }
    await flushEvents();
    // 先写队列，再核对索引（没有时重建）。扫描全部文件最慢，放在最后；写入前本来就会核对要写的文件。
    await resume();
    await indexer.check();
    await resumeDownloads();
    await scan();
  }

  /** 拿到锁：先核对共用的记录，核对完才算可以写入。 */
  async function onLockAcquired(token: object): Promise<void> {
    if (lockToken !== token) return;
    const moved = await followRecord();
    // 换到了另一个工作空间：这把锁已放开，去申请新的。
    if (lockToken !== token) return moved ? resume() : undefined;
    state.lock = "held";
    log("拿到写入锁：本页负责写入");
    recordEvent("lock_acquired");
    await takeOver();
  }

  function requestLock(ws: OpenWorkspace): void {
    const token = {};
    lockToken = token;
    lock = acquireWriteLock(deps.locks, ws.workspace_id, {
      onAcquired: () => void onLockAcquired(token).catch((error: unknown) => log(`出错：${String(error)}`)),
      onWaiting: () => {
        if (lockToken !== token) return;
        state.lock = "waiting";
        log("另一个管理页正在写入：本页只读，等它关闭后接手");
        recordEvent("lock_waiting");
      },
    });
  }

  function showWorkspace(ws: OpenWorkspace): void {
    current = ws;
    state.workspace = { name: ws.name, workspace_id: ws.workspace_id, schema_version: null };
  }

  /**
   * 换到另一个工作空间（在串行队列中调用：正在进行的写入做完才放开旧锁）。ID 相同时锁不变。
   * claim：放开旧锁之前先申请新锁，等旧锁的窗口跟过来时排在后面（更换文件夹的窗口继续负责写入）。
   */
  async function switchTo(ws: OpenWorkspace, permission: PermissionState, claim: boolean): Promise<void> {
    const sameId = current?.workspace_id === ws.workspace_id;
    showWorkspace(ws);
    if (!sameId) {
      const old = lock;
      lock = null;
      lockToken = null;
      state.lock = "none";
      if (claim) requestLock(ws);
      old?.release();
    }
    setPermission(permission);
    setPaused(null);
    state.changes = [];
    // 到这里已经换过去了：缓存读不出来不算失败，resume 会从 workspace.json 读设置。
    state.settings = cachedSettingsFor(await deps.kv.get<CachedSettings>(SETTINGS_CACHE_KEY).catch(() => undefined), ws.workspace_id);
    mediaQueue.retain(ws.workspace_id);
    reread.clear();
    state.people = NO_PEOPLE;
    setMaterials({ index: (await indexStore.load(ws.workspace_id).catch(() => undefined)) ?? null, rebuilding: null });
  }

  /**
   * 这个 workspace_id 换成了另一个文件夹，例如恢复备份：原来文件夹的修改时间、“正在写的文件”记录与索引都不能用来判断它。
   * 在串行队列中、切换之前调用；之后没有切换成功时要调用 keepFolder。等待写入的任务不受影响。
   */
  async function forgetFolder(id: string): Promise<void> {
    // 先让旧文件夹过期，再清：没停下的写入不会把旧记录写回来。
    folders.set(id, (folders.get(id) ?? 0) + 1);
    // 清到一半、没有切换成功时，剩下的记录说不清属于哪个文件夹：没有这个记录，下次选择时会重新清。
    await deps.kv.set(folderKey(id), undefined);
    await deps.stamps(id).clear();
    const writing = deps.writing?.(id);
    if (writing !== undefined) await writing.remove(await writing.list());
    await indexStore.delete(id);
  }
  /** 没有切换成功：正打开着的还是原来的文件夹，照常记录修改时间、更新索引（正在进行的下载也没有中止）。 */
  function keepFolder(id: string): void {
    if (current?.workspace_id === id) folders.set(id, current.folder);
  }

  /** 核对各窗口共用的“当前工作空间”记录，与打开的不同就切换过去。返回有没有切换；申请写入锁由调用方继续。 */
  async function followRecord(): Promise<boolean> {
    return serial(async () => {
      const saved = await deps.kv.get<CurrentWorkspace>(CURRENT_KEY);
      if (saved === undefined || (current !== null && (await sameWorkspace(current, saved)))) return false;
      // 记录由更换文件夹的那个窗口清掉。
      if (current?.workspace_id === saved.workspace_id) {
        folders.set(saved.workspace_id, current.folder + 1);
        mediaQueue.drop(saved.workspace_id);
      }
      const ws = open(saved);
      const permission = await ws.handle.queryPermission({ mode: "readwrite" }).catch((): PermissionState => "denied");
      log(`另一个窗口换了工作空间：切换到“${ws.name}”`);
      recordEvent("workspace_followed");
      await switchTo(ws, permission, false);
      return true;
    });
  }

  return {
    state,

    /** 打开管理页时：读出保存的句柄，查询授权。 */
    async start(): Promise<void> {
      recordEvent("page_open", { user_agent: deps.userAgent });
      const saved = await deps.kv.get<CurrentWorkspace>(CURRENT_KEY);
      if (saved === undefined) {
        log("还没有选择工作空间");
        await refreshQueue();
        return;
      }
      const ws = open(saved);
      showWorkspace(ws);
      state.settings = cachedSettingsFor(await deps.kv.get<CachedSettings>(SETTINGS_CACHE_KEY), ws.workspace_id);
      setMaterials({ index: (await indexStore.load(ws.workspace_id).catch(() => undefined)) ?? null });
      const permission = await ws.handle.queryPermission({ mode: "readwrite" });
      setPermission(permission);
      recordPermission("open_query", permission);
      log(`打开管理页：授权状态 ${permission}`);
      await resume();
    },

    /** 用户点击“恢复授权”。 */
    async restorePermission(): Promise<void> {
      if (current === null) return;
      try {
        setPermission(await current.handle.requestPermission({ mode: "readwrite" }));
      } catch (error) {
        log(`申请授权出错：${String(error)}`);
        return;
      }
      recordPermission("request", state.permission);
      log(`申请授权结果：${state.permission}`);
      await resume();
    },

    /** 用户选择文件夹之后。 */
    async choose(handle: PermissionedDirHandle): Promise<ChooseResult> {
      // 只读的管理页不能换文件夹：当前工作空间是各窗口共用的记录，换了会有两个页面分别写两个文件夹。
      if (state.lock === "waiting") {
        log("另一个管理页正在写入：本页不能更换文件夹");
        return { ok: false, code: "read_only", detail: "" };
      }
      const permission = await handle.queryPermission({ mode: "readwrite" });
      recordPermission("picker", permission);
      if (permission !== "granted") {
        log(`选择后授权状态为 ${permission}，没有切换`);
        return { ok: false, code: "permission", detail: "" };
      }
      const hasWorkspace = await handle.getFileHandle("workspace.json").then(
        () => true,
        () => false,
      );
      if (!hasWorkspace && !(await isUninitialized(handle)) && !(await deps.confirm(handle.name))) {
        return { ok: false, code: "cancelled", detail: "" };
      }
      const wrote = new Map<string, Stamp>();
      let result: OpenResult;
      /** 清掉过记录、还没有切换成功的 workspace_id。 */
      let forgotten: string | null = null;
      try {
        // 打开与切换是同一次串行操作：排在后面的写入看到的已是新的工作空间。
        result = await serial(async () => {
          const opened = await openOrInitWorkspace(handle, deps.newId, { onWrote: (path, stamp) => wrote.set(path, stamp) });
          if (opened.status === "too_new" || opened.status === "too_old" || opened.status === "invalid") return opened;
          const id = opened.info.workspace_id;
          const known = await deps.kv.get<PermissionedDirHandle>(folderKey(id));
          const replaced = known === undefined || !(await isSameFolder(known, handle, false));
          try {
            if (replaced) {
              forgotten = id;
              await forgetFolder(id);
            }
            // 扩展写过的文件都记录修改时间（契约 §4a）；README.md 以后能不能更新也看它（§7）。
            for (const [path, stamp] of wrote) await deps.stamps(id).set(path, stamp);
            // 先写共用的记录，再放开旧锁：等锁的窗口拿到旧锁时读到的是新记录。
            await deps.kv.set(CURRENT_KEY, { handle, workspace_id: id, name: handle.name } satisfies CurrentWorkspace);
          } catch (error) {
            if (replaced) keepFolder(id);
            throw error;
          }
          forgotten = null;
          if (replaced) mediaQueue.drop(id);
          await switchTo(open({ handle, workspace_id: id, name: handle.name }), "granted", true);
          // 记不下来不算失败：下次选择时当作另一个文件夹，重新清一次记录。
          await deps.kv.set(folderKey(id), handle).catch((error: unknown) => log(`没有记下选中的文件夹：${String(error)}`));
          return opened;
        });
      } catch (error) {
        log(`打开工作空间出错：${String(error)}。没有切换`);
        // 原来文件夹的索引可能已经清掉：核对，没有就重建。
        if (forgotten !== null && current?.workspace_id === forgotten) void indexer.check();
        return { ok: false, code: isDiskFull(error) ? "disk" : "error", detail: errorDetail(error) };
      }
      if (result.status === "too_new") {
        log(`这个工作空间的格式版本是 ${result.schema_version}，高于本扩展支持的版本：请升级扩展。没有切换`);
        return { ok: false, code: "too_new", detail: String(result.schema_version) };
      }
      if (result.status === "too_old") {
        log(`这个工作空间的格式版本是 ${result.schema_version}，是开发期的工作空间：请选择一个新的文件夹。没有切换`);
        return { ok: false, code: "too_old", detail: String(result.schema_version) };
      }
      if (result.status === "invalid") {
        log(`workspace.json 无法识别（${result.reason}）：不初始化、不覆盖。没有切换`);
        return { ok: false, code: "invalid", detail: result.reason };
      }
      log(result.status === "created" ? `已初始化新工作空间“${handle.name}”` : `已打开已有工作空间“${handle.name}”（未重新初始化）`);
      await (state.lock === "held" ? takeOver() : resume());
      return { ok: true, created: result.status === "created" };
    },

    drain,
    resume,
    followRecord,
    retryTask,
    discardTask,
    discardForeign,
    dismissMissed,
    updateSettings,
    scan,
    refreshQueue,
    rebuildIndex: indexer.rebuildIndex,
    updateNote,
    updateContact,
    deleteMaterial,
    downloadMaterial,
    /** 其他窗口的边栏发来的通知：重新读 IndexedDB。不是当前工作空间的不管（拿到锁、获得焦点时会核对）。 */
    async onPanelMessage(raw: unknown): Promise<void> {
      const message = parsePanelMessage(raw);
      if (message === null || current?.workspace_id !== message.workspace_id) return;
      if (message.kind === "queue") await refreshQueue();
      else if (message.kind === "people") await people.refresh(current);
      else await indexer.onPeer(message);
    },
    retryFailedMedia,
    resumeDownloads,
    /** 调试：清空素材索引（模拟浏览器数据丢失）。 */
    async clearIndex(): Promise<void> {
      if (current !== null) await indexer.clear(current);
      setMaterials({ status: "素材索引已清空；点“重建素材索引”从工作空间重建" });
      recordEvent("index_cleared");
    },
    /** 当前工作空间中一个文件（媒体），供界面生成 blob: 地址。 */
    async mediaFile(file: string): Promise<Blob | null> {
      if (current === null || state.permission !== "granted") return null;
      const segments = file.split("/");
      if (segments[0] !== "media") return null;
      try {
        let dir = current.handle as unknown as FileSystemDirectoryHandle;
        for (const name of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
        return await (await dir.getFileHandle(segments[segments.length - 1])).getFile();
      } catch {
        return null;
      }
    },
    mediaQueue,
    /** 一个媒体的下载在不在进行：正在下载（含等待重试）、排队，或都不是（待下载但没有在排队的，要用户点“下载”）。 */
    mediaJob(postId: string, index: number): "active" | "waiting" | null {
      const match = (job: { workspace_id: string; post_id: string; index: number } | null): boolean =>
        job !== null && job.workspace_id === current?.workspace_id && job.post_id === postId && job.index === index;
      return match(mediaQueue.active) ? "active" : mediaQueue.waiting.some(match) ? "waiting" : null;
    },
    /** 页面关闭时中止正在进行的下载。 */
    stopDownloads(): void {
      mediaQueue.stop();
      pageAbort.abort();
    },

    async acceptChange(path: string): Promise<void> {
      if (current === null || !writable()) return;
      const ws = current;
      await serial(async () => {
        if ((await environmentProblem(ws)) !== null) return;
        await acceptExternalChange(ws.root, stampsOf(ws), path);
        noteChanges([[path, null]]);
      });
      // 按文件现在的内容更新这条素材。
      const postId = materialIdOf(path);
      if (postId !== null) await indexer.refresh(ws, postId);
      if (isPeoplePath(path)) await peopleChanged(ws, [path]);
      await drain();
    },

    setSlowWrite(value: boolean): void {
      state.slowWrite = value;
      changed();
    },
    setPauseBeforeAck(value: boolean): void {
      state.pauseBeforeAck = value;
      changed();
    },
    continueAck(): void {
      continueAck?.();
    },

    /** 当前工作空间的根目录（已授权时），不经过串行队列。只用于读取（测试入口 readFile、fileSize）。 */
    rootHandle(): PermissionedDirHandle | null {
      return current !== null && state.permission === "granted" ? current.handle : null;
    },

    /** 在串行队列中对工作空间根目录做一件事（实验用）。 */
    async withRoot<T>(job: (root: WsDirHandle) => Promise<T>): Promise<T | null> {
      if (current === null || !writable()) {
        log("没有可写的工作空间（未授权、未拿到写入锁或有问题）");
        return null;
      }
      const root = current.root;
      return serial(() => job(root));
    },
    log,
    recordEvent,
  };
}

export type Host = ReturnType<typeof createHost>;
