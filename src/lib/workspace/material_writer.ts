// 写入素材（管理页，串行队列中；契约 §4、§4a）。
// 内容只由 material_format.ts 生成；这里只决定写什么、按什么顺序写：
// 先 note.json（有才写）、再 article.md（长文的全文）、最后 meta.json（提交标记）；之后每次修改都是单文件原子替换。
// 重放同一任务的结果与执行一次相同；不覆盖被外部改动的文件（file_stamps，提示用户）。

import { colon, parens, t, technical } from "../i18n/index.ts";
import { compareStamp, stampOf, type StampStore } from "./file_stamps.ts";
import { fileAt, fileIfExists, writeWhole, type WsDirHandle } from "./fs_types.ts";
import { buildArticle } from "./material_check.ts";
import {
  UnsavableError,
  buildMeta,
  errorText,
  formatMaterialJson,
  materialDir,
  mergeNote,
  parseMeta,
  parseNote,
  withLinksAndQuoted,
  withMediaStatus,
  type MediaStatus,
  type Meta,
  type Note,
} from "./material_format.ts";
import { threadTranslations, withThread } from "./thread_format.ts";
import type { SaveMaterialTask } from "../messaging/save_requests.ts";

export type SaveMaterialOutcome =
  /** created：这次写了 meta.json（首次保存）；wrote：写过的文件（相对工作空间根目录）。 */
  | { status: "saved"; created: boolean; meta: Meta; wrote: string[] }
  /** 重试也不会成功（帖子数据不全、译文不合规）：任务出队，不写任何文件。 */
  | { status: "failed"; reason: string }
  /** 文件被外部改动、已有文件无法识别：不覆盖，由用户处理。 */
  | { status: "conflict"; reason: string; path: string; error: ConflictName }
  /** 读写时出现异常：由 host 先查环境，再决定暂停还是搁置。path：当时在读写的文件。 */
  | { status: "error"; error: unknown; path: string | null };

/** 冲突的种类，写法与异常类型名相同，也用在诊断信息里。 */
export type ConflictName = "ExternalModifiedError" | "ExternalDeletedError" | "UnrecognizedFileError";

export class Conflict extends Error {
  readonly path: string;
  override readonly name: ConflictName;
  constructor(name: ConflictName, path: string, message: string) {
    super(message);
    this.name = name;
    this.path = path;
  }
}

/** 已有的文件认不出来；error 是校验或解析给出的原因。 */
const unrecognized = (error: unknown): string => t("fileUnrecognizedKept", parens(technical(errorText(error))));

const join = (segments: readonly string[]): string => segments.join("/");

/** 媒体文件路径（meta.json 的 file，相对工作空间根目录）转为路径段。 */
export function mediaSegments(file: string): string[] {
  const segments = file.split("/");
  if (segments[0] !== "media" || segments.length !== 4) throw new Error(`媒体路径不合规：${file}`);
  return segments;
}

/**
 * 媒体文件是否存在（存在即完整）。大小为 0 的不算：getFileHandle({create:true}) 会先建一个空文件，
 * 下载中途关闭页面时留下的就是它（内容在 .crswap 里，没有替换过来）。
 */
export async function mediaFileExists(root: WsDirHandle, file: string): Promise<boolean> {
  const found = await fileIfExists(root, mediaSegments(file)).catch(() => null);
  return found !== null && found.size > 0;
}

/**
 * 文件内容；不存在时为 null。0 字节的也当作不存在：打开写入流之前浏览器先建了空文件，磁盘已满或页面关闭时留下的就是它，
 * 里面没有可覆盖的内容（与快照、媒体一致）。扩展写过、后来被清空的仍会在 checkUnchanged 中算外部改动。
 */
export async function readText(root: WsDirHandle, segments: readonly string[]): Promise<string | null> {
  const file = await fileIfExists(root, segments);
  return file === null || file.size === 0 ? null : file.text();
}

/** 扩展写过、之后被外部修改或删除的文件：抛出冲突（契约 §4a）。 */
export async function checkUnchanged(root: WsDirHandle, segments: readonly string[], stamps: StampStore): Promise<void> {
  const path = join(segments);
  const change = compareStamp(path, await stamps.get(path), await fileIfExists(root, segments));
  if (change === null) return;
  if (change.change === "deleted") throw new Conflict("ExternalDeletedError", path, t("fileDeleted"));
  throw new Conflict("ExternalModifiedError", path, t("fileModified"));
}

/** 整体替换一个文件；被外部改动的不覆盖。 */
export async function writeChecked(root: WsDirHandle, segments: readonly string[], text: string, stamps: StampStore): Promise<void> {
  await checkUnchanged(root, segments, stamps);
  const handle = await fileAt(root, segments, true);
  await writeWhole(handle, text);
  await stamps.set(join(segments), stampOf(await handle.getFile()));
}

/** 状态与文件不一致时以文件为准：文件存在即已下载；记为已下载、文件却不在时改回待下载（视频改回按需）。 */
export async function reconcile(root: WsDirHandle, meta: Meta): Promise<Meta> {
  let next = meta;
  for (const [i, m] of meta.media.entries()) {
    const exists = await mediaFileExists(root, m.file);
    if (exists && m.status !== "downloaded") next = withMediaStatus(next, i, "downloaded");
    if (!exists && m.status === "downloaded") next = withMediaStatus(next, i, m.type === "video" ? "on_demand" : "pending");
  }
  return next;
}

/** 用户点了下载按钮：按需与失败的媒体改为待下载。 */
export function markForDownload(meta: Meta): Meta {
  let next = meta;
  for (const [i, m] of meta.media.entries()) {
    if (m.status === "on_demand" || m.status === "failed") next = withMediaStatus(next, i, "pending");
  }
  return next;
}

/** 再点一次“存素材”：下载失败的图片与 GIF 改为待下载，没下载的视频不动（契约 §4）。 */
function retryFailed(meta: Meta): Meta {
  let next = meta;
  for (const [i, m] of meta.media.entries()) if (m.type !== "video" && m.status === "failed") next = withMediaStatus(next, i, "pending");
  return next;
}

/** 设置“存素材时自动下载视频”打开时：还没下载的视频改为待下载。 */
function markVideos(meta: Meta): Meta {
  let next = meta;
  for (const [i, m] of meta.media.entries()) if (m.type === "video" && m.status === "on_demand") next = withMediaStatus(next, i, "pending");
  return next;
}

export async function readNote(root: WsDirHandle, segments: readonly string[]): Promise<Note | null> {
  const text = await readText(root, segments);
  if (text === null) return null;
  try {
    return parseNote(text);
  } catch (error) {
    throw new Conflict("UnrecognizedFileError", join(segments), unrecognized(error));
  }
}

/** 执行 save_material。autoVideo：设置“存素材时自动下载视频”（契约 §1.1），打开时没下载的视频也改为待下载。 */
export async function executeSaveMaterial(root: WsDirHandle, task: SaveMaterialTask, stamps: StampStore, options: { autoVideo?: boolean } = {}): Promise<SaveMaterialOutcome> {
  let dir: string[];
  try {
    dir = materialDir(task.post.id);
  } catch (error) {
    return { status: "failed", reason: technical(String(error)) };
  }
  const metaSegments = [...dir, "meta.json"];
  const noteSegments = [...dir, "note.json"];
  const articleSegments = [...dir, "article.md"];
  const wrote: string[] = [];
  const wanted = (meta: Meta): Meta => (task.download ? markForDownload(meta) : retryFailed(options.autoVideo === true ? markVideos(meta) : meta));
  /** 正在读写的文件：出现异常时告诉用户是哪个。 */
  let at = join(metaSegments);
  try {
    const existingMeta = await readText(root, metaSegments);
    let meta: Meta;
    let created = false;
    if (existingMeta === null) {
      // 先生成 meta：数据不全时以失败结束，一个文件都不写。
      try {
        meta = buildMeta(task.post, task.created_at);
      } catch (error) {
        return { status: "failed", reason: errorText(error) };
      }
      created = true;
    } else {
      try {
        meta = parseMeta(existingMeta, task.post.id);
      } catch (error) {
        throw new Conflict("UnrecognizedFileError", join(metaSegments), unrecognized(error));
      }
    }

    // 长文的全文：首次保存时写；以前只存了摘要（或那时还不支持长文）的补全。已有全文的不再改。
    const article = task.post.article ?? null;
    let markdown: string | null = null;
    let base = created ? meta : withLinksAndQuoted(meta, task.post);
    if (article !== null && article.blocks !== null && (created || meta.article?.full_text !== true)) {
      try {
        ({ meta: base, markdown } = buildArticle(base, article, article.blocks));
      } catch (error) {
        return { status: "failed", reason: new UnsavableError(error).message };
      }
    }
    // 整串（契约 §4.4）：在长文的封面与插图之后，各条的媒体都接在 media 末尾。
    if (task.thread !== undefined) base = withThread(base, task.thread);

    at = join(noteSegments);
    const existingNote = await readNote(root, noteSegments);
    let merged: Note | null;
    try {
      merged = mergeNote(existingNote, task.translation, threadTranslations(base, task.thread));
    } catch (error) {
      return { status: "failed", reason: t("translationInvalid", colon(technical(String(error)))) };
    }
    const next = wanted(created ? base : await reconcile(root, base));
    const writeMeta = created || JSON.stringify(next) !== JSON.stringify(meta);
    // 要写的文件都先核对一遍再动手：有冲突时一个文件都不写（放弃时也就什么都没写）。
    if (merged !== null) await checkUnchanged(root, noteSegments, stamps);
    if (markdown !== null) await checkUnchanged(root, articleSegments, stamps);
    if (writeMeta) await checkUnchanged(root, metaSegments, stamps);

    if (merged !== null) {
      await writeChecked(root, noteSegments, formatMaterialJson(merged), stamps);
      wrote.push(join(noteSegments));
    }
    if (markdown !== null) {
      at = join(articleSegments);
      await writeChecked(root, articleSegments, markdown, stamps);
      wrote.push(at);
    }
    at = join(metaSegments);
    if (writeMeta) {
      await writeChecked(root, metaSegments, formatMaterialJson(next), stamps);
      wrote.push(join(metaSegments));
      meta = next;
    }
    return { status: "saved", created, meta, wrote };
  } catch (error) {
    if (error instanceof Conflict) return { status: "conflict", reason: error.message, path: error.path, error: error.name };
    return { status: "error", error, path: at };
  }
}

export type MediaStatusOutcome = { status: "written" | "unchanged"; meta: Meta } | { status: "missing" } | { status: "conflict"; reason: string; path: string; error: ConflictName };

/**
 * media_status 任务：更新一个媒体的下载状态（单文件原子替换）。状态已是目标值时不写，重放结果不变。
 * meta.json 不存在（素材被删除）时不创建。
 */
export async function applyMediaStatus(root: WsDirHandle, postId: string, index: number, status: MediaStatus, stamps: StampStore): Promise<MediaStatusOutcome> {
  const segments = [...materialDir(postId), "meta.json"];
  const text = await readText(root, segments);
  if (text === null) return { status: "missing" };
  let meta: Meta;
  try {
    meta = parseMeta(text, postId);
  } catch (error) {
    return { status: "conflict", reason: unrecognized(error), path: join(segments), error: "UnrecognizedFileError" };
  }
  if (meta.media[index]?.status === status) return { status: "unchanged", meta };
  const next = withMediaStatus(meta, index, status);
  try {
    await writeChecked(root, segments, formatMaterialJson(next), stamps);
  } catch (error) {
    if (error instanceof Conflict) return { status: "conflict", reason: error.message, path: error.path, error: error.name };
    throw error;
  }
  return { status: "written", meta: next };
}

/** 读一条素材的 meta.json；不存在时为 null。 */
export async function readMeta(root: WsDirHandle, postId: string): Promise<Meta | null> {
  const text = await readText(root, [...materialDir(postId), "meta.json"]);
  return text === null ? null : parseMeta(text, postId);
}
