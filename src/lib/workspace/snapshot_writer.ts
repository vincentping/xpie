// 写一份快照（测试快照 debug_write_snapshot）。行只由 snapshot_format.ts 生成，这里只按顺序追加。
//
// 重放：快照行不带 record_id（契约 §5.1：首末行按位置识别）。任务内容是确定的，预期文件内容也就确定；
// 文件现有内容是预期内容的整行前缀时，只追加缺少的行；已经完整时什么都不写。
// 同名文件（契约 §2）：按原名、_2、_3……的顺序找；内容是本任务前缀的就是本任务写过的文件，接着写；
// 内容不是前缀、扩展也没记录到外部改动的，是别的同步写的，跳过试下一个序号；遇到第一个不存在的名字就在那里新建。
// 扩展写过的文件被外部修改或删除时，分不清是不是本任务的，不写，报冲突（契约 §4a：不覆盖、不自动修复）。

import { appendText, fileAt, fileIfExists, type WsDirHandle, type WsFile } from "./fs_types.ts";
import { compareStamp, stampOf, type StampStore } from "./file_stamps.ts";
import { formatSnapshotEnd, formatSnapshotStart, formatSnapshotUser, snapshotPath } from "./snapshot_format.ts";

/** 任务携带的一条用户记录。record_id 在任务创建时生成，只存在于待写队列，不写进快照。 */
export type SnapshotRecord = { record_id: string; id: string; handle: string };

export type SnapshotPayload = {
  kind: string;
  account_id: string;
  started: string;
  finished: string;
  source: string;
  users: SnapshotRecord[];
};

/** 快照的全部行：首行、用户行（按任务顺序，含重复）、末行（count 按 id 去重）。不合规时抛出。 */
export function snapshotLines(payload: SnapshotPayload): string[] {
  const count = new Set(payload.users.map((u) => u.id)).size;
  return [
    formatSnapshotStart({ kind: payload.kind, account_id: payload.account_id, started: payload.started, source: payload.source }),
    ...payload.users.map((u) => formatSnapshotUser({ id: u.id, handle: u.handle })),
    formatSnapshotEnd({ finished: payload.finished, complete: true, count }),
  ];
}

export type WriteOutcome =
  | { status: "written"; path: string; appendedLines: number }
  | { status: "already"; path: string }
  | { status: "conflict"; path: string; reason: string };

export type WriteOptions = {
  stamps: StampStore;
  /** 每追加一行之前调用（调试开关“慢速写入”，用来在写入中途关闭管理页）。 */
  beforeLine?: (index: number) => Promise<void>;
};

/** 同名序号的上限：超过时报冲突，不无限地试下去。 */
export const MAX_SNAPSHOT_SEQ = 100;

type Slot =
  | { status: "ours" | "free"; segments: string[]; path: string; text: string; current: WsFile | null }
  | { status: "conflict"; path: string; reason: string };

/** 按原名、_2、_3……找本任务写过的文件；没有就返回第一个空着的名字。 */
async function locate(root: WsDirHandle, payload: SnapshotPayload, expected: string, stamps: StampStore): Promise<Slot> {
  for (let seq = 1; seq <= MAX_SNAPSHOT_SEQ; seq++) {
    const segments = snapshotPath(payload.kind, payload.account_id, payload.started, seq);
    const path = segments.join("/");
    const current = await fileIfExists(root, segments);
    const external = compareStamp(path, await stamps.get(path), current);
    if (current === null) {
      // 扩展写过、现在不在了：可能是本任务的文件被删除，不重新创建，也不另起序号。
      if (external?.change === "deleted") return { status: "conflict", path, reason: "文件被外部删除" };
      return { status: "free", segments, path, text: "", current };
    }
    const text = await current.text();
    // 内容仍是本任务的整行前缀时接着写：修改时间与记录不符，可能是上次追加后、记录修改时间前中断。
    if (expected.startsWith(text) && (text === "" || text.endsWith("\n"))) return { status: "ours", segments, path, text, current };
    if (external !== null) return { status: "conflict", path, reason: "文件被外部修改" };
    // 别的同步写的同名文件：不覆盖，试下一个序号。
  }
  const last = snapshotPath(payload.kind, payload.account_id, payload.started, MAX_SNAPSHOT_SEQ).join("/");
  return { status: "conflict", path: last, reason: `同名文件超过 ${MAX_SNAPSHOT_SEQ} 个` };
}

export async function writeSnapshot(root: WsDirHandle, payload: SnapshotPayload, options: WriteOptions): Promise<WriteOutcome> {
  const lines = snapshotLines(payload);
  const expected = lines.join("");
  const slot = await locate(root, payload, expected, options.stamps);
  if (slot.status === "conflict") return slot;
  const { segments, path, text, current } = slot;
  if (text === expected) {
    if (current !== null) await options.stamps.set(path, stampOf(current));
    return { status: "already", path };
  }
  // 已写的整行数：从这里接着追加。
  let done = text === "" ? 0 : text.split("\n").length - 1;
  const handle = await fileAt(root, segments, true);
  let appended = 0;
  for (; done < lines.length; done++) {
    await options.beforeLine?.(done);
    await appendText(handle, lines[done]);
    appended += 1;
    await options.stamps.set(path, stampOf(await handle.getFile()));
  }
  return { status: "written", path, appendedLines: appended };
}
