// 带 record_id 的 JSONL 追加（契约 §1）：追加前读出目标文件已有的 record_id，只写缺少的记录。
// 覆盖“文件已写成功、队列尚未确认”的间隙：重放同一任务不重复落盘；一个任务的多条记录各有 record_id，
// 去重不会误删其中任何一条。用于事件、复查记录、互动日志等（快照不用，见 snapshot_writer.ts）。

import { appendText, type WsFileHandle } from "./fs_types.ts";

export type JsonlRecord = { record_id: string } & Record<string, unknown>;

/** 一行 JSON（含结尾 LF）；U+2028/2029 转义。 */
export function jsonlLine(record: JsonlRecord): string {
  return JSON.stringify(record).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + "\n";
}

/** 文件中已有的 record_id。无法解析的行跳过（读取方按 record_id 去重，契约 §1）。 */
export function recordIdsIn(text: string): Set<string> {
  const ids = new Set<string>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const value = JSON.parse(line) as { record_id?: unknown };
      if (typeof value.record_id === "string") ids.add(value.record_id);
    } catch {
      // 跳过
    }
  }
  return ids;
}

export type AppendResult = { appended: number; skipped: number };

/** 追加 records 中文件里还没有的（同一批里 record_id 重复的只写第一条）。一次写入。 */
export async function appendRecords(handle: WsFileHandle, records: readonly JsonlRecord[]): Promise<AppendResult> {
  const file = await handle.getFile();
  const text = await file.text();
  if (text !== "" && !text.endsWith("\n")) throw new Error("文件最后一行没有以 LF 结尾，不追加");
  const seen = recordIdsIn(text);
  let out = "";
  let skipped = 0;
  for (const record of records) {
    if (seen.has(record.record_id)) {
      skipped += 1;
      continue;
    }
    seen.add(record.record_id);
    out += jsonlLine(record);
  }
  if (out !== "") await appendText(handle, out);
  return { appended: records.length - skipped, skipped };
}
