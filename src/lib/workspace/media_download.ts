// 媒体下载（管理页，在串行队列之外，并发 1；架构 §5a 授权表“下载媒体”）。
// 地址只取自 meta.json，下载前再次检查协议与主机；不带 Cookie；边下载边写入（响应流接到 createWritable 的写入流），
// 不把整个文件读进内存；超过上限或失败时 abort()，不留下半个文件。状态更新由调用方以 media_status 任务进入串行队列。

import { colon, errorDetail, t, technical } from "../i18n/index.ts";
import { stampOf, type StampStore } from "./file_stamps.ts";
import { fileAt, fileIfExists, type WsDirHandle, type WsFileHandle, type WsWritable } from "./fs_types.ts";
import { PHOTO_HOST, VIDEO_HOST, type MediaStatus, type MetaMedia } from "./material_format.ts";
import { mediaSegments } from "./material_writer.ts";
import { DEFAULT_SETTINGS, type VideoQuality } from "./settings.ts";

const MB = 1024 * 1024;
/** 自动下载的上限：图片 20 MB；视频 100 MB（只在设置“存素材时自动下载视频”打开时才自动下载）。GIF 的上限取自设置，默认 10 MB。 */
export const AUTO_LIMITS = { photo: 20 * MB, video: 100 * MB };
/** 画质“均衡”的码率上限（契约 §1.1 video_quality）。 */
export const BALANCED_MAX_BITRATE = 2_500_000;
/** 用户点“下载”时单个文件的上限。 */
export const USER_LIMIT = 500 * MB;

export function limitFor(type: MetaMedia["type"], user: boolean, gifAutoLimitMb: number = DEFAULT_SETTINGS.gif_auto_limit_mb): number {
  if (user) return USER_LIMIT;
  return type === "animated_gif" ? gifAutoLimitMb * MB : AUTO_LIMITS[type];
}

function hostIs(url: string, host: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === host && parsed.username === "" && parsed.password === "" && parsed.port === "";
  } catch {
    return false;
  }
}

/**
 * 要下载的地址：图片为 `<url>?name=orig`（最高质量）；GIF 为 video/mp4 中码率最高的一个；
 * 视频按设置的画质：最高的，或不超过 2 500 000 的里面最高的（没有就取最低的）。
 * 协议或主机不对时返回错误，不下载。
 */
export function downloadUrl(media: Pick<MetaMedia, "type" | "url" | "variants">, quality: VideoQuality = "highest"): { ok: true; url: string } | { ok: false; reason: string } {
  if (media.type === "photo") {
    if (!hostIs(media.url, PHOTO_HOST)) return { ok: false, reason: technical(`图片地址不是 https://${PHOTO_HOST}/`) };
    const url = new URL(media.url);
    url.search = "";
    url.hash = "";
    url.searchParams.set("name", "orig");
    return { ok: true, url: url.href };
  }
  const mp4 = media.variants.filter((v) => v.content_type === "video/mp4");
  if (mp4.length === 0) return { ok: false, reason: technical("没有 video/mp4 码率") };
  const rate = (v: (typeof mp4)[number]): number => v.bitrate ?? -1;
  const highest = (list: typeof mp4): (typeof mp4)[number] => list.reduce((a, b) => (rate(b) > rate(a) ? b : a));
  let best = highest(mp4);
  if (media.type === "video" && quality === "balanced") {
    const known = mp4.filter((v) => v.bitrate !== null);
    const small = known.filter((v) => rate(v) <= BALANCED_MAX_BITRATE);
    if (small.length > 0) best = highest(small);
    else if (known.length > 0) best = known.reduce((a, b) => (rate(b) < rate(a) ? b : a));
  }
  if (!hostIs(best.url, VIDEO_HOST)) return { ok: false, reason: technical(`码率地址不是 https://${VIDEO_HOST}/`) };
  return { ok: true, url: best.url };
}

/** fetch 中用到的部分。 */
export type FetchResponseLike = {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  body: ReadableStream<Uint8Array> | null;
};
export type FetchLike = (url: string, init: { credentials: "omit"; signal: AbortSignal; cache?: RequestCache }) => Promise<FetchResponseLike>;

export type DownloadOutcome =
  | { status: "downloaded"; bytes: number; ms: number }
  /** 超过上限：已中止，没有留下文件。 */
  | { status: "too_large"; bytes: number; limit: number }
  /** cause：读写文件或网络抛出的异常（host 用来判断是不是环境问题）。 */
  | { status: "error"; reason: string; retry: boolean; cause?: unknown };

export type DownloadOptions = {
  fetch: FetchLike;
  limit: number;
  /** 视频画质（设置 video_quality），默认最高。 */
  quality?: VideoQuality;
  stamps: StampStore;
  now(): number;
  /** received：已收到的字节；total：Content-Length（没有时为 null）。 */
  onProgress?(received: number, total: number | null): void;
  /** 外部中止（如页面关闭）。 */
  signal?: AbortSignal;
};

/** 下载一个媒体写进 meta.json 中 file 指定的位置（目录不存在时创建）。 */
export async function downloadMedia(root: WsDirHandle, media: MetaMedia, options: DownloadOptions): Promise<DownloadOutcome> {
  const source = downloadUrl(media, options.quality);
  if (!source.ok) return { status: "error", reason: source.reason, retry: false };
  let segments: string[];
  try {
    segments = mediaSegments(media.file);
  } catch (error) {
    return { status: "error", reason: technical(String(error)), retry: false };
  }
  const started = options.now();
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  options.signal?.addEventListener("abort", onAbort);
  try {
    let response: FetchResponseLike;
    try {
      response = await options.fetch(source.url, { credentials: "omit", signal: controller.signal, cache: "no-store" });
    } catch (error) {
      return { status: "error", reason: t("downloadRequestFailed", colon(errorDetail(error))), retry: true, cause: error };
    }
    if (!response.ok || response.body === null) {
      return { status: "error", reason: `HTTP ${response.status}`, retry: response.status >= 500 || response.status === 429 || response.status === 0 };
    }
    const lengthHeader = response.headers.get("content-length");
    const total = lengthHeader !== null && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : null;
    if (total !== null && total > options.limit) {
      controller.abort();
      return { status: "too_large", bytes: total, limit: options.limit };
    }

    let existed: boolean;
    let handle: WsFileHandle;
    let writable: WsWritable;
    try {
      existed = (await fileIfExists(root, segments)) !== null;
      handle = await fileAt(root, segments, true);
      writable = await handle.createWritable();
    } catch (error) {
      controller.abort();
      return { status: "error", reason: t("downloadWriteFailed", colon(errorDetail(error))), retry: true, cause: error };
    }
    const reader = response.body.getReader();
    let received = 0;
    const cleanup = async (): Promise<void> => {
      controller.abort();
      await reader.cancel().catch(() => {});
      await writable.abort().catch(() => {});
      // getFileHandle({create:true}) 已建了一个空文件：这次新建的就删掉，不留下“存在却不完整”的文件。
      if (!existed) {
        const parent = await fileParent(root, segments);
        await parent?.removeEntry(segments[segments.length - 1]).catch(() => {});
      }
    };
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        // Content-Length 没有或不准时按实际收到的字节判断。
        if (received > options.limit) {
          await cleanup();
          return { status: "too_large", bytes: received, limit: options.limit };
        }
        await writable.write(value);
        options.onProgress?.(received, total);
      }
      if (total !== null && received !== total) {
        await cleanup();
        return { status: "error", reason: t("downloadIncomplete", received, total), retry: true };
      }
      await writable.close();
    } catch (error) {
      await cleanup();
      return { status: "error", reason: t("downloadInterrupted", colon(errorDetail(error))), retry: true, cause: error };
    }
    await options.stamps.set(media.file, stampOf(await handle.getFile()));
    return { status: "downloaded", bytes: received, ms: Math.round(options.now() - started) };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
  }
}

async function fileParent(root: WsDirHandle, segments: readonly string[]): Promise<WsDirHandle | null> {
  try {
    let dir = root;
    for (const name of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
    return dir;
  } catch {
    return null;
  }
}

// —— 下载队列：并发 1，失败重试 2 次（间隔递增），仍失败记为 failed ——

export type MediaJob = {
  workspace_id: string;
  post_id: string;
  index: number;
  /** 用户点了“下载”：按 500 MB 上限。 */
  user: boolean;
};

export const jobKey = (job: Pick<MediaJob, "workspace_id" | "post_id" | "index">): string => `${job.workspace_id}|${job.post_id}|${job.index}`;

/** 一次尝试的结果；final 状态由队列决定。 */
export type JobAttempt =
  | { status: "downloaded"; bytes: number; ms: number }
  | { status: "too_large"; bytes: number; limit: number }
  /** 不用再下载（已下载、状态已不是 pending、素材不在等）。 */
  | { status: "skipped"; reason: string }
  | { status: "error"; reason: string; retry: boolean; cause?: unknown };

export type MediaQueueDeps = {
  /** signal：这个任务被取消（素材要删除）时中止。 */
  attempt(job: MediaJob, signal: AbortSignal): Promise<JobAttempt>;
  /** 结束：要写进 meta.json 的状态（skipped 时为 null）。 */
  finish(job: MediaJob, status: MediaStatus | null, attempt: JobAttempt): Promise<void>;
  sleep(ms: number): Promise<void>;
  onChange?(): void;
};

/** 重试间隔（毫秒）：第 1 次重试前、第 2 次重试前。 */
export const RETRY_DELAYS = [2000, 6000];

export function createMediaQueue(deps: MediaQueueDeps) {
  const waiting: MediaJob[] = [];
  let active: MediaJob | null = null;
  /** 正在进行的那个已经取消，正在停下：可以重新加入同一个媒体。 */
  let dropped = false;
  let cancelActive: () => void = () => {};
  /** 正在进行的那个的结束。 */
  let finished: Promise<void> = Promise.resolve();
  let running = false;
  let stopped = false;

  async function runOne(job: MediaJob): Promise<void> {
    let attempt: JobAttempt = { status: "error", reason: technical("没有执行"), retry: false };
    const controller = new AbortController();
    const { signal } = controller;
    const cancelled = new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve()));
    cancelActive = () => controller.abort();
    for (let i = 0; i <= RETRY_DELAYS.length && !signal.aborted; i++) {
      if (i > 0) await Promise.race([deps.sleep(RETRY_DELAYS[i - 1]), cancelled]);
      if (stopped) return;
      if (signal.aborted) break;
      try {
        attempt = await deps.attempt(job, signal);
      } catch (error) {
        attempt = { status: "error", reason: errorDetail(error), retry: true, cause: error };
      }
      if (attempt.status !== "error" || !attempt.retry) break;
    }
    if (signal.aborted) attempt = { status: "skipped", reason: "已取消" };
    const status: MediaStatus | null =
      attempt.status === "downloaded" ? "downloaded" : attempt.status === "too_large" ? "on_demand" : attempt.status === "error" ? "failed" : null;
    await deps.finish(job, status, attempt);
  }

  async function pump(): Promise<void> {
    if (running) return;
    running = true;
    try {
      while (!stopped && waiting.length > 0) {
        active = waiting.shift()!;
        dropped = false;
        deps.onChange?.();
        finished = runOne(active).catch(() => {});
        await finished;
        active = null;
        deps.onChange?.();
      }
    } finally {
      running = false;
    }
  }

  return {
    /** 加入队列；同一个媒体已在队列中或正在下载时不重复加入（user 取两者之一为 true）。 */
    add(job: MediaJob): void {
      if (stopped) return;
      const key = jobKey(job);
      if (active !== null && !dropped && jobKey(active) === key) return;
      const queued = waiting.find((j) => jobKey(j) === key);
      if (queued !== undefined) {
        queued.user ||= job.user;
        return;
      }
      waiting.push({ ...job });
      deps.onChange?.();
      void pump();
    },
    get active(): MediaJob | null {
      return active;
    },
    get waiting(): readonly MediaJob[] {
      return waiting;
    },
    /** 只保留属于当前工作空间的任务（切换工作空间时）。 */
    retain(workspaceId: string): void {
      for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i].workspace_id !== workspaceId) waiting.splice(i, 1);
    },
    /** 去掉一个工作空间的全部任务，正在下载的中止，不等它结束（换成了另一个文件夹）。 */
    drop(workspaceId: string): void {
      for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i].workspace_id === workspaceId) waiting.splice(i, 1);
      if (active?.workspace_id !== workspaceId) return;
      dropped = true;
      cancelActive();
    },
    /** 取消一条素材的全部下载：排队中的去掉，正在下载的中止，等它结束后返回。不能在串行队列中等它（结束时可能要写状态）。 */
    async cancel(workspaceId: string, postId: string): Promise<void> {
      const match = (job: MediaJob): boolean => job.workspace_id === workspaceId && job.post_id === postId;
      for (let i = waiting.length - 1; i >= 0; i--) if (match(waiting[i])) waiting.splice(i, 1);
      deps.onChange?.();
      const job = active;
      if (job === null || !match(job)) return;
      cancelActive();
      await finished;
    },
    stop(): void {
      stopped = true;
      waiting.length = 0;
    },
    /** 测试用：等队列空。 */
    async idle(): Promise<void> {
      while (running || waiting.length > 0) await new Promise((r) => setTimeout(r, 0));
    },
  };
}

export type MediaQueue = ReturnType<typeof createMediaQueue>;
