// 网页内回显（架构 §5a“查询显示标记”）。
// 内容脚本 → Service Worker：query_marks（最多 100 个帖子 ID）；SW 从扩展源 IndexedDB 中的素材索引读取，
// 只回复每个 ID 的几个布尔值，不返回译文、备注、文件名、个数或任何文字。同一标签页每秒最多 5 次（SW 计数）。

import { isFromXTab, type RequestSender } from "./requests.ts";
import { isPostId } from "../workspace/material_format.ts";

export const MAX_MARK_IDS = 100;
/** 同一标签页每秒最多的查询次数。 */
export const MARK_QUERIES_PER_SECOND = 5;

export type QueryMarksRequest = { type: "query_marks"; post_ids: string[] };
/** video_missing、gif_missing：已存，且有视频、GIF 没有下载。 */
export type MissingMedia = { video_missing: boolean; gif_missing: boolean };
/** 存了整串；整串没有存齐。为 false 时不写。 */
export type ThreadMarks = { thread_saved?: boolean; thread_partial?: boolean };
/** article_partial：已存、是长文、只存了摘要。 */
export type Marks = { saved: boolean; translated: boolean; noted: boolean; article_partial: boolean } & MissingMedia & ThreadMarks;
export type MarksReply = { status: "ok"; marks: Record<string, Marks> } | { status: "rejected"; reason: string };

export function buildQueryMarks(postIds: readonly string[]): QueryMarksRequest {
  return { type: "query_marks", post_ids: [...postIds] };
}

/** 不是 query_marks 时返回 null；来源或字段不合规时返回拒绝原因；合规时只保留去重后的 ID。 */
export function parseQueryMarks(message: unknown, sender: RequestSender, extensionId: string): { ok: true; post_ids: string[] } | { ok: false; reason: string } | null {
  if (typeof message !== "object" || message === null || (message as { type?: unknown }).type !== "query_marks") return null;
  if (!isFromXTab(sender, extensionId)) return { ok: false, reason: "来源不是 x.com 页面中的本扩展" };
  const ids = (message as { post_ids?: unknown }).post_ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_MARK_IDS) return { ok: false, reason: `post_ids 应为 1–${MAX_MARK_IDS} 个帖子 ID` };
  if (!ids.every(isPostId)) return { ok: false, reason: "帖子 ID 不对" };
  return { ok: true, post_ids: [...new Set(ids as string[])] };
}

/** 索引中一条素材里回显要用的部分（旧索引没有 noted 时当作 false）。 */
export type MarkSource = { post_id: string; translation: unknown; noted?: boolean; media?: readonly MarkMedia[]; article?: { full_text: boolean } | null; thread?: { complete: boolean } | null };
type MarkMedia = { type: string; status: string; exists: boolean };

/** 视频、GIF 有没有“没下载”的：文件不在文件夹里（以文件为准），也不在等待下载。query_marks 与 material_progress 共用。 */
export function missingMedia(media: readonly MarkMedia[]): MissingMedia {
  const missing = (type: string): boolean => media.some((m) => m.type === type && !m.exists && m.status !== "pending");
  return { video_missing: missing("video"), gif_missing: missing("animated_gif") };
}

function threadMarks(thread: { complete: boolean } | null | undefined): ThreadMarks {
  return thread ? { thread_saved: true, ...(thread.complete ? {} : { thread_partial: true }) } : {};
}

/** 按索引回答；索引不在或查不到的 ID 都是 false。 */
export function computeMarks(postIds: readonly string[], materials: readonly MarkSource[] | null): Record<string, Marks> {
  const byId = new Map<string, MarkSource>();
  for (const m of materials ?? []) byId.set(m.post_id, m);
  const marks: Record<string, Marks> = {};
  for (const id of postIds) {
    const m = byId.get(id);
    marks[id] = { saved: m !== undefined, translated: m !== undefined && m.translation !== null && m.translation !== undefined, noted: m?.noted === true, article_partial: m?.article?.full_text === false, ...missingMedia(m?.media ?? []), ...threadMarks(m?.thread) };
  }
  return marks;
}

/**
 * 内容脚本：一次收藏落盘后的标记。translated 是这次收藏的任务带了译文，不是本页此刻有没有译文：
 * 收藏之后才看到的译文没有保存。已有的译文与备注不会因再次收藏而消失（契约 §4）。
 * 视频、GIF 有没有下载先保持原样，由随后的媒体进度更新（marksAfterMedia）。
 */
export function marksAfterSave(before: Marks | undefined, translated: boolean, article_partial: boolean, thread?: { complete: boolean }): Marks {
  return { saved: true, translated: translated || before?.translated === true, noted: before?.noted === true, article_partial, video_missing: before?.video_missing === true, gif_missing: before?.gif_missing === true, ...threadMarks(thread) };
}

/** 内容脚本：收到媒体进度后的标记。有媒体进度说明素材已经保存。 */
export function marksAfterMedia(before: Marks | undefined, media: MissingMedia & { article_partial: boolean; thread?: { complete: boolean } }): Marks {
  return { saved: true, translated: before?.translated === true, noted: before?.noted === true, article_partial: media.article_partial, video_missing: media.video_missing, gif_missing: media.gif_missing, ...threadMarks(media.thread) };
}

/** 内容脚本：校验 SW 的回复，只取请求过的 ID 与布尔值。 */
export function parseMarksReply(reply: unknown, asked: readonly string[]): Record<string, Marks> | null {
  if (typeof reply !== "object" || reply === null || (reply as { status?: unknown }).status !== "ok") return null;
  const marks = (reply as { marks?: unknown }).marks;
  if (typeof marks !== "object" || marks === null) return null;
  const out: Record<string, Marks> = {};
  for (const id of asked) {
    const m = (marks as Record<string, unknown>)[id];
    if (typeof m !== "object" || m === null) continue;
    const { saved, translated, noted, article_partial, video_missing, gif_missing, thread_saved, thread_partial } = m as Record<string, unknown>;
    out[id] = { saved: saved === true, translated: translated === true, noted: noted === true, article_partial: article_partial === true, video_missing: video_missing === true, gif_missing: gif_missing === true, ...(thread_saved === true ? { thread_saved } : {}), ...(thread_partial === true ? { thread_partial } : {}) };
  }
  return out;
}

/**
 * 内容脚本：新出现的帖子攒一批再查（delayMs 内合并成一次，每次最多 100 个），每秒不超过 5 次。
 * 已经查过或正在查的 ID 不再查；forget(id) 之后会重新查。
 */
export function createMarksBatcher(deps: {
  query(postIds: string[]): Promise<Record<string, Marks> | null>;
  onMarks(marks: Record<string, Marks>): void;
  setTimer(fn: () => void, ms: number): unknown;
  now(): number;
  delayMs?: number;
}) {
  const delay = deps.delayMs ?? 300;
  const known = new Set<string>();
  const pending = new Set<string>();
  const sentAt: number[] = [];
  let scheduled = false;

  const flush = (): void => {
    scheduled = false;
    const time = deps.now();
    while (sentAt.length > 0 && time - sentAt[0]! >= 1000) sentAt.shift();
    if (sentAt.length >= MARK_QUERIES_PER_SECOND) {
      schedule(1000 - (time - sentAt[0]!));
      return;
    }
    const batch = [...pending].slice(0, MAX_MARK_IDS);
    for (const id of batch) pending.delete(id);
    if (batch.length === 0) return;
    sentAt.push(time);
    void deps.query(batch).then(
      (marks) => {
        if (marks === null) {
          for (const id of batch) known.delete(id); // 失败：下次出现时再查
          return;
        }
        deps.onMarks(marks);
      },
      () => {
        for (const id of batch) known.delete(id);
      },
    );
    if (pending.size > 0) schedule(delay);
  };
  const schedule = (ms: number): void => {
    if (scheduled) return;
    scheduled = true;
    deps.setTimer(flush, Math.max(0, ms));
  };

  return {
    add(postId: string): void {
      if (known.has(postId)) return;
      known.add(postId);
      pending.add(postId);
      schedule(delay);
    },
    forget(postId: string): void {
      known.delete(postId);
    },
  };
}
