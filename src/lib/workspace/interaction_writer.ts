// 写互动日志（边栏，串行队列中；契约 §1、§6）：同一个月的几条合并成一次追加，已在文件中的不重复写。

import { t } from "../i18n/index.ts";
import { compareStamp, stampOf, type StampStore } from "./file_stamps.ts";
import { fileAt, fileIfExists, type WsDirHandle } from "./fs_types.ts";
import { interactionPath, type Interaction } from "./interaction_format.ts";
import { appendRecords, recordIdsIn } from "./jsonl_append.ts";
import type { ConflictName } from "./material_writer.ts";

export type SaveInteractionsOutcome = { status: "saved"; path: string; appended: number } | { status: "conflict"; path: string; reason: string; error: ConflictName };

/** records 都在同一个月。读写时的异常照常抛出，由 host 先查环境。 */
export async function executeSaveInteractions(root: WsDirHandle, records: readonly [Interaction, ...Interaction[]], stamps: StampStore): Promise<SaveInteractionsOutcome> {
  const segments = interactionPath(records[0].at);
  const path = segments.join("/");
  const file = await fileIfExists(root, segments);
  const change = compareStamp(path, await stamps.get(path), file);
  if (change?.change === "deleted") return { status: "conflict", path, reason: t("fileDeleted"), error: "ExternalDeletedError" };
  const text = file === null ? "" : await file.text();
  // 第一条已在文件里、任务却还在队列中：上次写完、还没记下修改时间就中断了，是扩展自己写的。
  if (change !== null && !recordIdsIn(text).has(records[0].record_id)) return { status: "conflict", path, reason: t("fileModifiedLog"), error: "ExternalModifiedError" };
  if (text !== "" && !text.endsWith("\n")) return { status: "conflict", path, reason: t("fileCutOff"), error: "UnrecognizedFileError" };
  const handle = await fileAt(root, segments, true);
  const { appended } = await appendRecords(handle, records);
  await stamps.set(path, stampOf(await handle.getFile()));
  return { status: "saved", path, appended };
}
