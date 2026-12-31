// 测量：createWritable 的行为、大文件的规模实验。只测量，不优化；
// 结果写进工作空间的 `_poc/` 目录。`_poc/` 只在开发与测试构建中有，不属于契约。

import { appendText, isNotFound, type WsDirHandle, type WsFileHandle } from "./fs_types.ts";
import { appendRecords, jsonlLine, recordIdsIn } from "./jsonl_append.ts";

export const POC_DIR = "_poc";

async function pocDir(root: WsDirHandle, ...sub: string[]): Promise<WsDirHandle> {
  let dir = await root.getDirectoryHandle(POC_DIR, { create: true });
  for (const name of sub) dir = await dir.getDirectoryHandle(name, { create: true });
  return dir;
}

function errorName(error: unknown): string {
  if (typeof error === "object" && error !== null) {
    const { name, message } = error as { name?: unknown; message?: unknown };
    return `${String(name)}: ${String(message)}`;
  }
  return String(error);
}

async function listNames(dir: WsDirHandle): Promise<string[]> {
  const names: string[] = [];
  for await (const name of dir.keys()) names.push(name);
  return names.sort();
}

/** 结果写到 `_poc/<name>`（整体替换）。 */
export async function writePocFile(root: WsDirHandle, name: string, text: string): Promise<void> {
  const handle = await (await pocDir(root)).getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
}

/** 追加一行到 `_poc/<name>`。 */
export async function appendPocLine(root: WsDirHandle, name: string, record: unknown): Promise<void> {
  const handle = await (await pocDir(root)).getFileHandle(name, { create: true });
  await appendText(handle, JSON.stringify(record) + "\n");
}

/** createWritable 是否支持独占模式；同一文件同时打开两个写入流的行为。 */
export async function probeCreateWritable(root: WsDirHandle): Promise<Record<string, unknown>> {
  const dir = await pocDir(root, "createwritable");
  const name = "probe.txt";
  const file = await dir.getFileHandle(name, { create: true });
  const text = async (): Promise<string> => (await file.getFile()).text();
  const result: Record<string, unknown> = {};

  // 1. 两个默认写入流同时打开。
  {
    const w1 = await file.createWritable();
    let w2;
    try {
      w2 = await file.createWritable();
      result.two_default_writables = "both opened";
    } catch (error) {
      result.two_default_writables = `second failed: ${errorName(error)}`;
    }
    await w1.write("A\n");
    await w2?.write("B\n");
    result.entries_while_open = await listNames(dir);
    result.content_while_open = await text();
    await w1.close();
    result.content_after_first_close = await text();
    if (w2) {
      try {
        await w2.close();
        result.content_after_second_close = await text();
      } catch (error) {
        result.second_close = errorName(error);
      }
    }
    result.entries_after_close = await listNames(dir);
  }

  // 2. 独占模式（mode: "exclusive"）。不支持的选项会被忽略，所以用第二个写入流能否打开来判断。
  {
    let exclusive;
    try {
      exclusive = await file.createWritable({ mode: "exclusive" });
      result.exclusive_open = "opened";
    } catch (error) {
      result.exclusive_open = `failed: ${errorName(error)}`;
    }
    if (exclusive) {
      for (const [label, options] of [
        ["default_while_exclusive", undefined],
        ["exclusive_while_exclusive", { mode: "exclusive" }],
      ] as const) {
        try {
          const other = await file.createWritable(options);
          result[label] = "opened（没有独占）";
          await other.abort();
        } catch (error) {
          result[label] = `rejected: ${errorName(error)}`;
        }
      }
      await exclusive.write("X\n");
      await exclusive.close();
      result.content_after_exclusive = await text();
    }
  }

  // 3. 默认写入流打开期间，能否以独占模式打开。
  {
    const siloed = await file.createWritable();
    try {
      const exclusive = await file.createWritable({ mode: "exclusive" });
      result.exclusive_while_default = "opened";
      await exclusive.abort();
    } catch (error) {
      result.exclusive_while_default = `rejected: ${errorName(error)}`;
    }
    await siloed.abort();
  }

  // 4. abort 后原内容不变。
  {
    const before = await text();
    const w = await file.createWritable();
    await w.write("never");
    await w.abort();
    result.abort_keeps_original = (await text()) === before;
  }

  await dir.removeEntry(name);
  result.entries_after_cleanup = await listNames(dir);
  return result;
}

// ---------- 规模实验 ----------

export type ScaleResult = {
  lines: number;
  bytes: number;
  generate_ms: number;
  /** 追加一行（含按 record_id 检查重复）：appendRecords 的总耗时。 */
  append_checked_ms: number;
  /** 拆开：读出全文、解析出全部 record_id、只追加写入（不检查）。 */
  read_ms: number;
  parse_ids_ms: number;
  append_only_ms: number;
  /** 从文件重建一份简单索引（user_id → 最近一条事件）。 */
  rebuild_index_ms: number;
  index_size: number;
};

function hex(n: number, width: number): string {
  return n.toString(16).padStart(width, "0");
}

/** 社交事件格式（契约 §5.2）的一行；record_id 由序号确定。 */
export function eventLine(i: number): string {
  const user = 1_000_000_000_000_000_000n + BigInt(i % 50_000);
  const at = new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString();
  return jsonlLine({
    record_id: `${hex(i, 8)}-0000-4000-8000-${hex(i, 12)}`,
    type: i % 3 === 0 ? "unfollowed_me" : "followed_me",
    user_id: user.toString(),
    at,
    prev_seen: i % 3 === 0 ? at : null,
    source: "rest",
  });
}

async function generate(handle: WsFileHandle, lines: number): Promise<void> {
  const writable = await handle.createWritable();
  const CHUNK = 10_000;
  for (let start = 0; start < lines; start += CHUNK) {
    let chunk = "";
    for (let i = start; i < Math.min(lines, start + CHUNK); i++) chunk += eventLine(i);
    await writable.write(chunk);
  }
  await writable.close();
}

function rebuildIndex(text: string): Map<string, { type: string; at: string }> {
  const index = new Map<string, { type: string; at: string }>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const e = JSON.parse(line) as { user_id: string; type: string; at: string };
    index.set(e.user_id, { type: e.type, at: e.at });
  }
  return index;
}

export async function runScaleExperiment(
  root: WsDirHandle,
  sizes: readonly number[],
  now: () => number,
  onProgress: (text: string) => void,
): Promise<ScaleResult[]> {
  const dir = await pocDir(root, "scale");
  const results: ScaleResult[] = [];
  for (const lines of sizes) {
    const name = `events_${lines}.jsonl`;
    const handle = await dir.getFileHandle(name, { create: true });
    onProgress(`生成 ${lines} 行…`);
    let t = now();
    await generate(handle, lines);
    const generate_ms = now() - t;
    const bytes = (await handle.getFile()).size;

    onProgress(`${lines} 行：追加一行（含检查）…`);
    t = now();
    const appended = await appendRecords(handle, [{ record_id: `new-${lines}-a`, type: "followed_me", user_id: "1", at: new Date().toISOString(), prev_seen: null, source: "rest" }]);
    const append_checked_ms = now() - t;
    if (appended.appended !== 1) throw new Error("追加失败");

    onProgress(`${lines} 行：分项计时…`);
    t = now();
    const text = await (await handle.getFile()).text();
    const read_ms = now() - t;
    t = now();
    const ids = recordIdsIn(text);
    const parse_ids_ms = now() - t;
    if (ids.size !== lines + 1) throw new Error(`record_id 数量不对：${ids.size}`);
    t = now();
    await appendText(handle, jsonlLine({ record_id: `new-${lines}-b`, type: "followed_me", user_id: "1", at: new Date().toISOString(), prev_seen: null, source: "rest" }));
    const append_only_ms = now() - t;

    onProgress(`${lines} 行：重建索引…`);
    t = now();
    const index = rebuildIndex(await (await handle.getFile()).text());
    const rebuild_index_ms = now() - t;

    results.push({ lines, bytes, generate_ms, append_checked_ms, read_ms, parse_ids_ms, append_only_ms, rebuild_index_ms, index_size: index.size });
    try {
      await dir.removeEntry(name);
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  return results;
}
