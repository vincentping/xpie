// 契约测试用的自写校验：社交快照文件（契约 §1、§2、§5.1）。
// 这是独立于扩展代码的第二份实现：契约改了，先改契约，再改这里，最后改扩展。
//
// 也可以在命令行检查扩展实际写出的文件：
//   node tests/contract/snapshot_validator.ts <快照文件>... [--path social/<account_id>/snapshots/<kind>/<文件名>]
// 不传 --path 时，按文件路径的最后五段核对目录与文件名（路径中须含 social/）。

import { readFileSync } from "node:fs";

export const SNAPSHOT_KINDS = ["followers", "following"] as const;
/** 术语表“数据通道”。 */
export const SOURCES = ["rest", "graphql", "intercept", "scroll"] as const;

export interface SnapshotCheck {
  /** 写入方的错误：扩展不应写出这样的文件。 */
  errors: string[];
  /** 读取方的判定：有有效的结束记录且 `complete: true`（§5.1）。有错误时一律为 false。 */
  complete: boolean;
  /** 用户行（含续传造成的重复）。 */
  userLines: number;
  /** 按 `id` 去重后的用户数。 */
  distinctUsers: number;
}

const DIGITS = /^[0-9]{1,20}$/;
// 契约 §3：ISO 8601 UTC。接受到秒或到毫秒（`Date.prototype.toISOString()` 的形式）。
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;
// 契约 §2：文件名中的时间 `YYYY-MM-DDTHH-mm-ssZ`；同名时加序号 `_2`、`_3`……。
const FILE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z(?:_([2-9]|[1-9]\d+))?\.jsonl$/;

const META_KEYS = ["_meta", "account_id", "kind", "source", "started"];
const USER_KEYS = ["handle", "id"];
const END_KEYS = ["_meta_end", "complete", "count", "finished"];

export function isUtcTime(value: unknown): value is string {
  return typeof value === "string" && UTC_TIME.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function keysAre(record: Record<string, unknown>, expected: string[]): boolean {
  const keys = Object.keys(record).sort();
  return keys.length === expected.length && keys.every((k, i) => k === expected[i]);
}

/** 文件名中的时间 → 到秒的 ISO 时间（忽略同名序号）；不合规时为 null。 */
export function fileNameTime(name: string): string | null {
  const m = FILE_TIME.exec(name);
  if (!m) return null;
  const iso = `${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`;
  return isUtcTime(iso) ? iso : null;
}

/**
 * 检查一份快照文件。
 * @param bytes 文件的原始字节（检查编码、BOM 与换行符）
 * @param path 可选：相对工作空间根目录的路径段，如 `["social","123","snapshots","followers","2026-12-18T15-30-00Z.jsonl"]`
 */
export function checkSnapshot(bytes: Uint8Array, path?: readonly string[]): SnapshotCheck {
  const errors: string[] = [];
  const result = (userLines = 0, ids = new Set<string>(), complete = false): SnapshotCheck => ({
    errors,
    complete: errors.length === 0 && complete,
    userLines,
    distinctUsers: ids.size,
  });

  // §1 文件格式：UTF-8、无 BOM、每条记录一行、以 LF 结尾。
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) errors.push("文件以 BOM 开头");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    errors.push("不是有效的 UTF-8");
    return result();
  }
  if (text.length === 0) {
    errors.push("空文件：至少应有首行开始记录");
    return result();
  }
  if (text.includes("\r")) errors.push("含 CR：换行符只用 LF");
  if (!text.endsWith("\n")) errors.push("最后一行没有以 LF 结尾");

  const lines = text.replace(/^\uFEFF/, "").split("\n");
  if (lines[lines.length - 1] === "") lines.pop();

  const records: unknown[] = [];
  lines.forEach((line, i) => {
    if (line.trim() === "") {
      errors.push(`第 ${i + 1} 行是空行`);
      records.push(undefined);
      return;
    }
    try {
      records.push(JSON.parse(line.replace(/\r$/, "")));
    } catch {
      errors.push(`第 ${i + 1} 行不是 JSON`);
      records.push(undefined);
    }
  });

  // 首行：开始记录。
  const meta = records[0];
  let started: string | undefined;
  if (!isRecord(meta) || meta._meta !== true) {
    errors.push("第 1 行不是开始记录（`_meta: true`）");
  } else {
    if (!keysAre(meta, META_KEYS)) errors.push(`开始记录的字段应为 ${META_KEYS.join("、")}，实际为 ${Object.keys(meta).sort().join("、")}`);
    if (!SNAPSHOT_KINDS.includes(meta.kind as never)) errors.push(`开始记录的 kind 不合规：${JSON.stringify(meta.kind)}`);
    if (typeof meta.account_id !== "string" || !DIGITS.test(meta.account_id)) errors.push(`开始记录的 account_id 不是数字字符串：${JSON.stringify(meta.account_id)}`);
    if (!isUtcTime(meta.started)) errors.push(`开始记录的 started 不是 UTC 时间：${JSON.stringify(meta.started)}`);
    else started = meta.started;
    if (!SOURCES.includes(meta.source as never)) errors.push(`开始记录的 source 不在术语表中：${JSON.stringify(meta.source)}`);

    // §2 路径：social/{account_id}/snapshots/{kind}/{started 到秒}.jsonl
    if (path) {
      const [root, account, snapshots, kind, name] = path;
      if (path.length !== 5 || root !== "social" || snapshots !== "snapshots") errors.push(`路径不是 social/{account_id}/snapshots/{kind}/{时间}.jsonl：${path.join("/")}`);
      if (account !== meta.account_id) errors.push(`路径中的账号 ${account} 与开始记录的 account_id 不一致`);
      if (kind !== meta.kind) errors.push(`路径中的方向 ${kind} 与开始记录的 kind 不一致`);
      const t = typeof name === "string" ? fileNameTime(name) : null;
      if (t === null) errors.push(`文件名不是 YYYY-MM-DDTHH-mm-ssZ.jsonl 或 YYYY-MM-DDTHH-mm-ssZ_N.jsonl（N ≥ 2）：${name}`);
      else if (started !== undefined && t !== started.slice(0, 19) + "Z") errors.push(`文件名时间 ${name} 与 started ${started} 不一致（到秒）`);
    }
  }

  // 中间：用户行；末行：结束记录（可以没有）。
  let endIndex = -1;
  const ids = new Set<string>();
  let userLines = 0;
  for (let i = 1; i < records.length; i++) {
    const record = records[i];
    if (record === undefined) continue;
    if (!isRecord(record)) {
      errors.push(`第 ${i + 1} 行不是对象`);
      continue;
    }
    if ("_meta" in record) {
      errors.push(`第 ${i + 1} 行是第二条开始记录：续传只追加用户行`);
      continue;
    }
    if ("_meta_end" in record) {
      if (endIndex !== -1) errors.push(`第 ${i + 1} 行是第二条结束记录`);
      else endIndex = i;
      continue;
    }
    if (endIndex !== -1) errors.push(`第 ${i + 1} 行在结束记录之后：结束记录必须是最后一行`);
    userLines++;
    if (!keysAre(record, USER_KEYS)) errors.push(`第 ${i + 1} 行用户的字段应为 ${USER_KEYS.join("、")}，实际为 ${Object.keys(record).sort().join("、")}`);
    if (typeof record.id !== "string" || !DIGITS.test(record.id)) errors.push(`第 ${i + 1} 行用户的 id 不是数字字符串：${JSON.stringify(record.id)}`);
    else ids.add(record.id);
    if (typeof record.handle !== "string" || record.handle.length === 0) errors.push(`第 ${i + 1} 行用户的 handle 不是非空字符串`);
  }

  if (endIndex === -1) return result(userLines, ids, false); // 没有结束记录：不完整，但不是错误（中断或进行中）。

  const end = records[endIndex] as Record<string, unknown>;
  if (end._meta_end !== true) errors.push("结束记录的 `_meta_end` 不是 true");
  if (!keysAre(end, END_KEYS)) errors.push(`结束记录的字段应为 ${END_KEYS.join("、")}，实际为 ${Object.keys(end).sort().join("、")}`);
  if (!isUtcTime(end.finished)) errors.push(`结束记录的 finished 不是 UTC 时间：${JSON.stringify(end.finished)}`);
  else if (started !== undefined && Date.parse(end.finished) < Date.parse(started)) errors.push("结束记录的 finished 早于 started");
  if (typeof end.complete !== "boolean") errors.push("结束记录的 complete 不是布尔值");
  if (!Number.isSafeInteger(end.count) || (end.count as number) < 0) errors.push(`结束记录的 count 不是非负整数：${JSON.stringify(end.count)}`);
  else if (end.count !== ids.size) errors.push(`结束记录的 count 为 ${end.count}，按 id 去重后的用户数为 ${ids.size}`);
  return result(userLines, ids, end.complete === true);
}

// ---------- 命令行 ----------

function pathFromFile(file: string): string[] | undefined {
  const parts = file.split(/[\\/]/);
  const i = parts.lastIndexOf("social");
  return i === -1 ? undefined : parts.slice(i);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const args = process.argv.slice(2);
  let explicitPath: string[] | undefined;
  const files: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--path") explicitPath = args[++i]?.split("/");
    else files.push(args[i]);
  }
  if (files.length === 0) {
    console.error("用法：node tests/contract/snapshot_validator.ts <快照文件>... [--path social/<account_id>/snapshots/<kind>/<文件名>]");
    process.exit(2);
  }
  let failed = false;
  for (const file of files) {
    const path = explicitPath ?? pathFromFile(file);
    const check = checkSnapshot(readFileSync(file), path);
    const status = check.errors.length > 0 ? "不合规" : check.complete ? "合规，完整" : "合规，不完整";
    console.log(`${file}：${status}；用户行 ${check.userLines}，去重后 ${check.distinctUsers}${path ? "" : "；未核对路径"}`);
    for (const e of check.errors) console.log(`  - ${e}`);
    if (check.errors.length > 0) failed = true;
  }
  process.exit(failed ? 1 : 0);
}
