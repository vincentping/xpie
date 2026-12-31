// 边栏中对一条素材的操作：编辑标签与备注、删除、下载没有下载的媒体（契约 §4）。
// 都在串行队列中执行，不经过待写队列，成败当场显示；不覆盖被外部改动的文件。

import { colon, errorDetail, parens, t, technical } from "../i18n/index.ts";
import type { StampStore } from "./file_stamps.ts";
import { isNotFound, type WsDirHandle } from "./fs_types.ts";
import { checkNotePatch, editNote, errorText, formatMaterialJson, noteDiffers, isPostId, materialDir, mediaPostId, parseMeta, type Meta, type NotePatch } from "./material_format.ts";
import { Conflict, markForDownload, mediaSegments, readNote, readText, reconcile, writeChecked } from "./material_writer.ts";
import { cleanSwapFiles } from "./swap_cleanup.ts";

/**
 * read_only：另一个窗口负责写入；conflict：文件被外部改动或无法识别、或有没有保存的任务；missing：素材不存在；
 * invalid：内容不合规；environment：授权、文件夹或磁盘的问题（同时暂停写入）；error：其他读写错误。
 */
export type EditResult = { ok: true } | { ok: false; code: "read_only" | "conflict" | "missing" | "invalid" | "environment" | "error"; reason: string };

/** 文件操作的结果。failed：读写时出现异常，由 host 先查环境。 */
export type EditOutcome<T> = { status: "done"; value: T } | { status: "refused"; code: "conflict" | "missing" | "invalid"; reason: string } | { status: "failed"; error: unknown; reason: string };

const missing = () => ({ status: "refused", code: "missing", reason: t("editMissing") }) as const;

export async function outcomeOf<T>(job: () => Promise<EditOutcome<T>>): Promise<EditOutcome<T>> {
  try {
    return await job();
  } catch (error) {
    if (error instanceof Conflict) return { status: "refused", code: "conflict", reason: error.message + parens(error.path) };
    return { status: "failed", error, reason: error instanceof RemoveError ? error.message : t("fileError", colon(errorDetail(error))) };
  }
}

/** 素材的 meta.json；不存在时为 null，无法识别时抛出冲突。 */
async function metaOf(root: WsDirHandle, postId: string): Promise<Meta | null> {
  const segments = [...materialDir(postId), "meta.json"];
  const text = await readText(root, segments);
  if (text === null) return null;
  try {
    return parseMeta(text, postId);
  } catch (error) {
    throw new Conflict("UnrecognizedFileError", segments.join("/"), t("fileUnrecognized", colon(technical(errorText(error)))));
  }
}

/**
 * 编辑：在 note.json 的最新内容上只改给出的字段。返回是否写了文件。
 * expected：编辑基线，要改的字段在用户开始编辑时的值；文件中已经不同就按冲突处理，不论有没有修改时间记录。
 */
export function executeUpdateNote(root: WsDirHandle, postId: string, patch: NotePatch, stamps: StampStore, expected: NotePatch): Promise<EditOutcome<boolean>> {
  return outcomeOf(async () => {
    if (!isPostId(postId)) return missing();
    let checked: NotePatch;
    try {
      checked = checkNotePatch(patch);
    } catch (error) {
      return { status: "refused", code: "invalid", reason: (error as Error).message };
    }
    const dir = materialDir(postId);
    if ((await readText(root, [...dir, "meta.json"])) === null) return missing();
    const segments = [...dir, "note.json"];
    const existing = await readNote(root, segments);
    const next = editNote(existing, checked);
    // 文件里已经是要写的内容（如草稿写完、还没删去时关闭了边栏）：不用写，也不算冲突。
    if (next === null) return { status: "done", value: false };
    if (noteDiffers(existing, expected)) throw new Conflict("ExternalModifiedError", segments.join("/"), t("fileModified"));
    await writeChecked(root, segments, formatMaterialJson(next), stamps);
    return { status: "done", value: true };
  });
}

/** 用户点“下载”：没有下载、失败的媒体改为待下载，文件不在的重新下载。返回更新后的 meta。 */
export function executeMarkDownload(root: WsDirHandle, postId: string, stamps: StampStore): Promise<EditOutcome<Meta>> {
  return outcomeOf(async () => {
    const meta = isPostId(postId) ? await metaOf(root, postId) : null;
    if (meta === null) return missing();
    const next = markForDownload(await reconcile(root, meta));
    if (JSON.stringify(next) !== JSON.stringify(meta)) await writeChecked(root, [...materialDir(postId), "meta.json"], formatMaterialJson(next), stamps);
    return { status: "done", value: next };
  });
}

class RemoveError extends Error {}

/** 删除一个文件与它的修改时间记录。先删记录：中断时不会把扩展自己删的文件报成“被外部删除”；没删成时还原。 */
async function removeFile(root: WsDirHandle, segments: readonly string[], stamps: StampStore): Promise<void> {
  const path = segments.join("/");
  const stamp = await stamps.get(path);
  await stamps.delete(path);
  try {
    let dir = root;
    for (const name of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
    await dir.removeEntry(segments.at(-1)!);
  } catch (error) {
    if (isNotFound(error)) return;
    if (stamp !== undefined) await stamps.set(path, stamp);
    throw new RemoveError(t("fileInUse", path, parens(errorDetail(error))), { cause: error });
  }
}

/**
 * 删除一条素材：先媒体，再 article.md（只有长文才有）、note.json，最后 meta.json，空了的素材目录也删除。
 * 只删文件名属于这条帖子的媒体；目录中有其他文件时保留目录。leftovers：没写完的文件，删掉它们的 .crswap。
 */
export function executeDelete(root: WsDirHandle, postId: string, stamps: StampStore, leftovers: readonly string[] = []): Promise<EditOutcome<null>> {
  return outcomeOf(async () => {
    const meta = isPostId(postId) ? await metaOf(root, postId) : null;
    if (meta === null) return missing();
    const files = meta.media.map((m) => m.file).filter((file) => mediaPostId(file) === postId);
    const dir = materialDir(postId);
    await cleanSwapFiles(root, [...files.filter((f) => leftovers.includes(f)), `${dir.join("/")}/meta.json`, `${dir.join("/")}/note.json`, `${dir.join("/")}/article.md`]);
    for (const file of files) await removeFile(root, mediaSegments(file), stamps);
    if (meta.article !== undefined) await removeFile(root, [...dir, "article.md"], stamps);
    await removeFile(root, [...dir, "note.json"], stamps);
    await removeFile(root, [...dir, "meta.json"], stamps);
    // 到这里素材已经删除：空目录没有删掉不算失败。
    try {
      const parent = await (await root.getDirectoryHandle("materials")).getDirectoryHandle("x");
      const names: string[] = [];
      for await (const name of (await parent.getDirectoryHandle(postId)).keys()) names.push(name);
      if (names.length === 0) await parent.removeEntry(postId);
    } catch {
      // 忽略：没有 meta.json 的目录不是素材。
    }
    return { status: "done", value: null };
  });
}
