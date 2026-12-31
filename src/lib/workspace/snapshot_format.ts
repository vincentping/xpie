// 社交快照的路径与每一行（契约 §1、§2、§5.1）。快照的每一行都只由这个模块生成；
// 写入代码只把返回的行按顺序追加。参数不合规时抛出异常，不写出不合规的行。
// 接口由契约测试 tests/contract/snapshot_format.test.ts 规定。

export const SNAPSHOT_KINDS = ["followers", "following"] as const;
export type SnapshotKind = (typeof SNAPSHOT_KINDS)[number];
/** 术语表“数据通道”。 */
export const SNAPSHOT_SOURCES = ["rest", "graphql", "intercept", "scroll"] as const;
export type SnapshotSource = (typeof SNAPSHOT_SOURCES)[number];

const DIGITS = /^[0-9]{1,20}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

/** ISO 8601 UTC，到秒或到毫秒，且是真实存在的时间。 */
export function isUtcTime(value: unknown): value is string {
  if (typeof value !== "string" || !UTC_TIME.test(value)) return false;
  const time = Date.parse(value);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 19) === value.slice(0, 19);
}

export function isDigitsId(value: unknown): value is string {
  return typeof value === "string" && DIGITS.test(value);
}

function requireKind(kind: unknown): SnapshotKind {
  if (!SNAPSHOT_KINDS.includes(kind as SnapshotKind)) throw new Error(`快照方向不合规：${JSON.stringify(kind)}`);
  return kind as SnapshotKind;
}

function requireAccount(accountId: unknown): string {
  if (!isDigitsId(accountId)) throw new Error(`account_id 不是数字字符串：${JSON.stringify(accountId)}`);
  return accountId;
}

function requireTime(value: unknown, field: string): string {
  if (!isUtcTime(value)) throw new Error(`${field} 不是 UTC 时间：${JSON.stringify(value)}`);
  return value;
}

/** 一行 JSON（含结尾的 LF）。JSON.stringify 会转义换行与 CR；U+2028/2029 也转义，免得被当作行分隔。 */
function line(record: Record<string, unknown>): string {
  return JSON.stringify(record).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029") + "\n";
}

/**
 * 快照文件相对工作空间根目录的路径段：`["social", accountId, "snapshots", kind, "YYYY-MM-DDTHH-mm-ssZ.jsonl"]`。
 * `seq`（2 起）是同名时的序号（契约 §2）：`…Z_2.jsonl`；省略或为 1 时不加序号。
 */
export function snapshotPath(kind: string, accountId: string, started: string, seq = 1): string[] {
  const k = requireKind(kind);
  const account = requireAccount(accountId);
  const time = requireTime(started, "started");
  if (!Number.isSafeInteger(seq) || seq < 1) throw new Error(`快照文件名序号不合规：${JSON.stringify(seq)}`);
  const suffix = seq === 1 ? "" : `_${seq}`;
  const name = `${time.slice(0, 10)}T${time.slice(11, 13)}-${time.slice(14, 16)}-${time.slice(17, 19)}Z${suffix}.jsonl`;
  return ["social", account, "snapshots", k, name];
}

export function formatSnapshotStart(start: { kind: string; account_id: string; started: string; source: string }): string {
  const kind = requireKind(start.kind);
  const account_id = requireAccount(start.account_id);
  const started = requireTime(start.started, "started");
  if (!SNAPSHOT_SOURCES.includes(start.source as SnapshotSource)) throw new Error(`source 不在术语表中：${JSON.stringify(start.source)}`);
  return line({ _meta: true, kind, account_id, started, source: start.source });
}

export function formatSnapshotUser(user: { id: string; handle: string }): string {
  if (!isDigitsId(user.id)) throw new Error(`用户 id 不是数字字符串：${JSON.stringify(user.id)}`);
  if (typeof user.handle !== "string" || user.handle.length === 0) throw new Error("用户 handle 不是非空字符串");
  return line({ id: user.id, handle: user.handle });
}

export function formatSnapshotEnd(end: { finished: string; complete: boolean; count: number }): string {
  const finished = requireTime(end.finished, "finished");
  if (typeof end.complete !== "boolean") throw new Error("complete 不是布尔值");
  if (!Number.isSafeInteger(end.count) || end.count < 0) throw new Error(`count 不是非负整数：${JSON.stringify(end.count)}`);
  return line({ _meta_end: true, finished, complete: end.complete, count: end.count });
}
