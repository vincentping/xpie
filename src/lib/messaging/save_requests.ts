// 收藏（架构 §5a 授权表“收藏帖子”“下载媒体”）。
// 内容脚本 → Service Worker：save_post（帖子 ID、是否下载全部媒体）；SW 回复入队结果（EnqueueReply）。
// save_thread：存整串，只带第一条的 ID；哪些帖子属于这一串由 SW 按串推缓存判断。
// SW 从帖子缓存取帖子数据与 X 给出的译文，生成写入任务 save_material 进入待写队列；管理页落盘。
// 管理页 → 内容脚本：material_progress（已保存、失败、媒体进度）。
// 请求只能带约定的字段：不能指定路径、下载地址、帖子内容或译文。

import { t, technical } from "../i18n/index.ts";
import { isFromXTab, type RequestSender } from "./requests.ts";
import { isFromManager } from "./manager_sender.ts";
import type { EnqueueReply } from "./write_requests.ts";
import type { PostCacheEntry, PostCacheStore } from "../store/post_cache.ts";
import { threadChain, type ThreadCacheStore } from "../store/thread_cache.ts";
import { MAX_TASK_BYTES, enqueueTask, jsonBytes, type QueueStore } from "../workspace/write_queue.ts";
import { unsavableReason } from "../workspace/material_check.ts";
import { MAX_THREAD_MEDIA, MAX_THREAD_POSTS, TRANSLATION_ENGINE, buildQuoted, isPostId, type QuotedMeta, type MaterialPostInput, type Translation } from "../workspace/material_format.ts";

export type SavePostRequest = { type: "save_post"; post_id: string; download: boolean };

export type SaveThreadRequest = { type: "save_thread"; post_id: string };
export type ParseThreadResult = { ok: true; request: SaveThreadRequest } | { ok: false; reason: string };

export type ParseSaveResult = { ok: true; request: SavePostRequest } | { ok: false; reason: string };

/** 内容脚本：生成 save_post。 */
export function buildSavePost(postId: string, download: boolean): SavePostRequest {
  return { type: "save_post", post_id: postId, download };
}

/**
 * Service Worker：校验 save_post。不是 save_post 时返回 null（交给其他处理）；
 * 是 save_post 但来源或字段不合规时返回拒绝原因。合规时按字段生成新对象，多余字段（包括译文）不保留。
 */
export function parseSavePost(message: unknown, sender: RequestSender, extensionId: string): ParseSaveResult | null {
  if (typeof message !== "object" || message === null || (message as { type?: unknown }).type !== "save_post") return null;
  if (!isFromXTab(sender, extensionId)) return { ok: false, reason: technical("来源不是 x.com 页面中的本扩展") };
  const { post_id, download } = message as Record<string, unknown>;
  if (!isPostId(post_id)) return { ok: false, reason: technical("帖子 ID 不对") };
  if (typeof download !== "boolean") return { ok: false, reason: technical("download 应为布尔值") };
  return { ok: true, request: { type: "save_post", post_id, download } };
}

/** 内容脚本：生成 save_thread。 */
export function buildSaveThread(postId: string): SaveThreadRequest {
  return { type: "save_thread", post_id: postId };
}

/** Service Worker：校验 save_thread，返回值同 parseSavePost。网页给出的名单与内容都不保留。 */
export function parseSaveThread(message: unknown, sender: RequestSender, extensionId: string): ParseThreadResult | null {
  if (typeof message !== "object" || message === null || (message as { type?: unknown }).type !== "save_thread") return null;
  if (!isFromXTab(sender, extensionId)) return { ok: false, reason: technical("来源不是 x.com 页面中的本扩展") };
  const { post_id } = message as Record<string, unknown>;
  if (!isPostId(post_id)) return { ok: false, reason: technical("帖子 ID 不对") };
  return { ok: true, request: { type: "save_thread", post_id } };
}

/** 整串中第一条以外的一条：与单条的任务一样，是缓存中的副本。 */
export type ThreadTaskPost = { post: MaterialPostInput; translation: Translation | null };

/** 写入任务（进入待写队列）：帖子数据与译文是缓存中的副本，之后缓存被淘汰也不影响落盘。 */
export type SaveMaterialTask = {
  type: "save_material";
  task_id: string;
  /** 作为 saved_at，重放时不变。 */
  created_at: string;
  post: MaterialPostInput;
  translation: Translation | null;
  /** 用户点了“下载视频”“下载 GIF”：没有下载的媒体改为待下载，按主动下载的上限。只在任务与下载队列中，不写进工作空间。 */
  download: boolean;
  /** 存整串时才有：第一条以外的各条，按先后。complete：X 表明后面没有了，且中间没有缺。 */
  thread?: { posts: ThreadTaskPost[]; complete: boolean };
};

/** 缓存中的译文 → 任务中的译文。旧版本写的缓存条目没有这个字段。 */
function translationOf(cached: PostCacheEntry): Translation | null {
  const translation = cached.translation ?? null;
  return translation === null ? null : { ...translation, engine: TRANSLATION_ENGINE };
}

/** 被引用的帖子与主帖在同一个响应里，本来就在缓存中；没有时只留它的 ID。 */
async function quotedOf(cached: PostCacheEntry, cache: PostCacheStore): Promise<QuotedMeta | null> {
  const id = cached.post.quoted_post_id;
  const quoted = id === null ? undefined : await cache.get(id);
  return quoted === undefined ? null : buildQuoted(quoted.post);
}

export function buildSaveMaterialTask(request: Pick<SavePostRequest, "download">, cached: PostCacheEntry, uuid: () => string, now: Date, quoted: QuotedMeta | null = null): SaveMaterialTask {
  return {
    type: "save_material",
    task_id: uuid(),
    created_at: now.toISOString(),
    post: { ...structuredClone(cached.post), ...(quoted === null ? {} : { quoted }) },
    translation: translationOf(cached),
    download: request.download,
  };
}

const rejected = (key: string): EnqueueReply => ({ status: "rejected", reason: t(key) });

export type AcceptDeps = { cache: PostCacheStore; queue: QueueStore; workspaceId: string | null; tabId: number | null; uuid(): string; now: Date };

/**
 * Service Worker：一个合规的 save_post → 从帖子缓存取帖子 → save_material 任务入队。调用方须串行调用（同 enqueueTask）。
 */
export async function acceptSavePost(
  request: SavePostRequest,
  deps: AcceptDeps,
): Promise<EnqueueReply> {
  if (deps.workspaceId === null) return rejected("rejectNoFolder");
  const cached = await deps.cache.get(request.post_id);
  // 不从 DOM 读。
  if (cached === undefined) return rejected("rejectNotRead");
  const task = buildSaveMaterialTask(request, cached, deps.uuid, deps.now, await quotedOf(cached, deps.cache));
  // 不能保存的当场说明，不等边栏写入时才发现。
  const reason = unsavableReason(task.post, task.created_at, task.translation);
  if (reason !== null) return { status: "rejected", reason };
  return enqueueTask(deps.queue, task, { workspace_id: deps.workspaceId, tab_id: deps.tabId, now: deps.now });
}

/**
 * Service Worker：一个合规的 save_thread → 按串推缓存找出各条，内容与译文取自帖子缓存 → 带 thread 的 save_material 任务入队。
 * 某一条不在缓存里、作者不同、不能保存，或放不进一个任务时，存到它前面为止，标为没有存齐。调用方须串行调用。
 */
export async function acceptSaveThread(request: SaveThreadRequest, deps: AcceptDeps & { threads: ThreadCacheStore }): Promise<EnqueueReply> {
  if (deps.workspaceId === null) return rejected("rejectNoFolder");
  const first = await deps.cache.get(request.post_id);
  if (first === undefined) return rejected("rejectNotRead");
  const task = buildSaveMaterialTask({ download: false }, first, deps.uuid, deps.now, await quotedOf(first, deps.cache));
  const reason = unsavableReason(task.post, task.created_at, task.translation);
  if (reason !== null) return { status: "rejected", reason };

  const entry = await deps.threads.get(request.post_id);
  const chain = entry === undefined ? { post_ids: [], complete: false } : threadChain(entry);
  const ids = chain.post_ids.slice(1);
  const posts: ThreadTaskPost[] = [];
  // 先算上第一条与空的 thread，剩下的才给其余各条。
  let bytes = jsonBytes({ ...task, thread: { posts, complete: false } });
  for (const id of ids.slice(0, MAX_THREAD_POSTS)) {
    const cached = await deps.cache.get(id);
    if (cached === undefined || cached.post.author.rest_id !== first.post.author.rest_id) break;
    const quoted = await quotedOf(cached, deps.cache);
    const { article } = cached.post;
    // 长文只存标题（契约 §4.4），正文与插图不必放进任务。
    const post = { ...cached.post, article: article ? { ...article, blocks: null, media: [] } : null, ...(quoted === null ? {} : { quoted }) };
    const item: ThreadTaskPost = { post, translation: translationOf(cached) };
    if (unsavableReason(item.post, task.created_at, item.translation) !== null) break;
    bytes += jsonBytes(item) + 1; // 加上分隔的逗号
    if (bytes > MAX_TASK_BYTES) break;
    posts.push(item);
  }
  if (posts.length === 0) return rejected("rejectThreadNotRead");
  task.thread = { posts, complete: chain.complete && posts.length === ids.length };
  return enqueueTask(deps.queue, task, { workspace_id: deps.workspaceId, tab_id: deps.tabId, now: deps.now });
}

// —— 管理页 → 内容脚本 ——

/** 存过整串的素材：共多少条（含第一条）、有没有存齐。 */
export type ThreadProgress = { count: number; complete: boolean };

export type MaterialProgress =
  /** translated：这次收藏的任务（save_post）带了译文；unchanged：以前收藏过，这次没有写入任何内容；article_partial：长文只存了摘要。 */
  | { type: "material_progress"; post_id: string; state: "saved"; translated: boolean; unchanged: boolean; article_partial: boolean; thread?: ThreadProgress }
  | { type: "material_progress"; post_id: string; state: "failed"; reason: string }
  /** held：没有写入，等用户在边栏中处理；discarded：用户放弃了。不带原因与路径。 */
  | { type: "material_progress"; post_id: string; state: "held" }
  | { type: "material_progress"; post_id: string; state: "discarded" }
  /**
   * done：已下载的个数；too_large、failed：超过上限、下载失败而没有下载的个数；total：这条素材要下载的个数，三者之和等于它时处理完；
   * percent：正在下载的那个的百分比（不知道大小时为 null）；note：只有一个媒体、没有下载时的完整说明；
   * videos：没有下载、这次也不下载的视频个数，不计入 total；unchanged：同上，没有要下载的媒体时用；
   * video_missing、gif_missing：现在有没有视频、GIF 没下载，网页据此显示下载按钮；article_partial：同上。
   */
  | { type: "material_progress"; post_id: string; state: "media"; done: number; total: number; too_large: number; failed: number; percent: number | null; note: string | null; videos: number; unchanged: boolean; video_missing: boolean; gif_missing: boolean; article_partial: boolean; thread?: ThreadProgress };

const threadText = (thread: ThreadProgress): string => t(thread.complete ? "statusThread" : "statusThreadPart", thread.count);

/** 网页按钮旁的“已保存”；存过整串的写明条数；再次收藏而没有写入任何内容时说明没有新内容。长文只存了摘要时为空，留给按钮的提示。 */
export function savedStatusText(unchanged: boolean, partial = false, thread?: ThreadProgress): string {
  return thread !== undefined ? threadText(thread) : partial ? "" : t(unchanged ? "statusUnchanged" : "saved");
}

/** 网页按钮旁的媒体状态。没有下载的不算“完成”，说明一直保留。长文只存了摘要、要下载的都下载好了时为空。 */
export function mediaStatusText(p: Extract<MaterialProgress, { state: "media" }>): string {
  if (p.article_partial && p.done === p.total && p.thread === undefined) return "";
  const saved = p.thread === undefined ? t("saved") : threadText(p.thread);
  const videos = p.videos === 0 ? [] : [p.videos === 1 ? t("statusVideoMissing") : t("statusVideosMissing", p.videos)];
  if (p.total === 0) return [savedStatusText(p.unchanged, false, p.thread), ...videos].join(" · ");
  const finished = p.done + p.too_large + p.failed >= p.total;
  if (finished && p.total === 1 && p.note !== null) return [saved, p.note, ...videos].join(" · ");
  const parts = [saved, t(p.done === p.total ? "statusMediaDone" : "statusMedia", p.done, p.total)];
  if (!finished && p.percent !== null) parts.push(t("statusPercent", p.percent));
  if (p.too_large > 0) parts.push(t("statusTooLarge", p.too_large));
  if (p.failed > 0) parts.push(t("statusDownloadFailed", p.failed));
  if (finished) parts.push(...videos);
  return parts.join(" · ");
}

const isCount = (v: unknown, max: number): v is number => Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max;

/** 不合规时只丢这一项，进度照常显示。 */
function parseThread(value: unknown): { thread?: ThreadProgress } {
  const { count, complete } = (value ?? {}) as Record<string, unknown>;
  return isCount(count, MAX_THREAD_POSTS + 1) && typeof complete === "boolean" ? { thread: { count, complete } } : {};
}

export function parseMaterialProgress(message: unknown, sender: { id?: string; tab?: unknown; url?: string }, extensionId: string): MaterialProgress | null {
  if (!isFromManager(sender, extensionId)) return null;
  if (typeof message !== "object" || message === null) return null;
  const m = message as Record<string, unknown>;
  if (m.type !== "material_progress" || !isPostId(m.post_id)) return null;
  if (m.state === "saved") return { type: "material_progress", post_id: m.post_id, state: "saved", translated: m.translated === true, unchanged: m.unchanged === true, article_partial: m.article_partial === true, ...parseThread(m.thread) };
  if (m.state === "failed" && typeof m.reason === "string") return { type: "material_progress", post_id: m.post_id, state: "failed", reason: m.reason.slice(0, 200) };
  if (m.state === "held" || m.state === "discarded") return { type: "material_progress", post_id: m.post_id, state: m.state };
  const count = (v: unknown): v is number => isCount(v, MAX_THREAD_MEDIA);
  if (m.state === "media" && count(m.done) && count(m.total) && count(m.too_large) && count(m.failed) && count(m.videos) && m.done + m.too_large + m.failed <= m.total && (m.percent === null || isCount(m.percent, 100)) && (m.note === null || typeof m.note === "string")) {
    return { type: "material_progress", post_id: m.post_id, state: "media", done: m.done, total: m.total, too_large: m.too_large, failed: m.failed, percent: m.percent as number | null, note: m.note === null ? null : (m.note as string).slice(0, 200), videos: m.videos, unchanged: m.unchanged === true, video_missing: m.video_missing === true, gif_missing: m.gif_missing === true, article_partial: m.article_partial === true, ...parseThread(m.thread) };
  }
  return null;
}
