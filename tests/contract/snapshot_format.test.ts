// 契约测试：扩展写出的快照首行、用户行、末行与路径符合契约 §1、§2、§5.1。
//
// 被测模块：src/lib/workspace/snapshot_format.ts，接口见下方 SnapshotFormat。
// 快照的每一行都只由这个模块生成；写入代码只负责把它返回的行按顺序追加。
// 模块还不存在时，本文件的用例显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkSnapshot } from "./snapshot_validator.ts";

/** 被测模块的接口。参数不合规时抛出异常，不写出不合规的行。 */
interface SnapshotFormat {
  /** 快照文件相对工作空间根目录的路径段：`["social", accountId, "snapshots", kind, "YYYY-MM-DDTHH-mm-ssZ.jsonl"]`，文件名时间取 `started` 到秒。 */
  snapshotPath(kind: string, accountId: string, started: string): string[];
  /** 首行开始记录，含结尾的 `\n`。 */
  formatSnapshotStart(start: { kind: string; account_id: string; started: string; source: string }): string;
  /** 一行用户，含结尾的 `\n`；只写 `id` 与 `handle`，传入对象的其他字段不写。 */
  formatSnapshotUser(user: { id: string; handle: string }): string;
  /** 末行结束记录，含结尾的 `\n`。`count` 由调用方按 `id` 去重后计算。 */
  formatSnapshotEnd(end: { finished: string; complete: boolean; count: number }): string;
}

const MODULE = join(import.meta.dirname, "..", "..", "src", "lib", "workspace", "snapshot_format.ts");
const format: SnapshotFormat | undefined = existsSync(MODULE) ? await import(pathToFileURL(MODULE).href) : undefined;

function contract(name: string, fn: (f: SnapshotFormat) => void): void {
  if (format === undefined) test(name, { todo: "待实现 src/lib/workspace/snapshot_format.ts" }, () => {});
  else test(name, () => fn(format));
}

const ACCOUNT = "1000000000000000001";
const START = { kind: "followers", account_id: ACCOUNT, started: "2026-12-19T08:00:00.123Z", source: "rest" };
const USERS = [
  { id: "2000000000000000001", handle: "test_user_a" },
  { id: "2000000000000000002", handle: "test_user_b" },
];
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function assertOneLine(line: string): void {
  assert.equal(typeof line, "string");
  assert.ok(line.endsWith("\n"), "每行以 LF 结尾");
  assert.equal(line.indexOf("\n"), line.length - 1, "只有一行");
  assert.ok(!line.includes("\r"), "不含 CR");
}

// ---------- 组合成文件后由校验器检查 ----------

contract("完整同步：路径、首行、用户行、末行组成的文件合规且完整", (f) => {
  const path = f.snapshotPath("followers", ACCOUNT, START.started);
  assert.deepEqual(path, ["social", ACCOUNT, "snapshots", "followers", "2026-12-19T08-00-00Z.jsonl"]);
  const text = f.formatSnapshotStart(START) + USERS.map(f.formatSnapshotUser).join("") + f.formatSnapshotEnd({ finished: "2026-12-19T08:00:05.000Z", complete: true, count: 2 });
  const check = checkSnapshot(encode(text), path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
});

contract("中断：只有首行与用户行，合规但不完整；续传追加后再写末行，count 按去重计算", (f) => {
  const path = f.snapshotPath("following", ACCOUNT, "2026-12-19T08:05:00Z");
  const start = f.formatSnapshotStart({ ...START, kind: "following", started: "2026-12-19T08:05:00Z", source: "graphql" });
  const interrupted = start + f.formatSnapshotUser(USERS[0]);
  let check = checkSnapshot(encode(interrupted), path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, false);

  const resumed = interrupted + USERS.map(f.formatSnapshotUser).join("") + f.formatSnapshotEnd({ finished: "2026-12-19T09:00:00Z", complete: true, count: 2 });
  check = checkSnapshot(encode(resumed), path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
});

contract("四种数据通道与两种方向都能写", (f) => {
  for (const kind of ["followers", "following"]) {
    for (const source of ["rest", "graphql", "intercept", "scroll"]) {
      const path = f.snapshotPath(kind, ACCOUNT, "2026-12-19T08:00:00Z");
      const text = f.formatSnapshotStart({ kind, account_id: ACCOUNT, started: "2026-12-19T08:00:00Z", source }) + f.formatSnapshotEnd({ finished: "2026-12-19T08:00:01Z", complete: true, count: 0 });
      assert.deepEqual(checkSnapshot(encode(text), path).errors, [], `${kind} / ${source}`);
    }
  }
});

// ---------- 单行 ----------

contract("每个函数返回恰好一行、以 LF 结尾", (f) => {
  assertOneLine(f.formatSnapshotStart(START));
  assertOneLine(f.formatSnapshotUser(USERS[0]));
  assertOneLine(f.formatSnapshotEnd({ finished: "2026-12-19T08:00:05Z", complete: false, count: 0 }));
});

contract("handle 中的换行、CR、引号、U+2028 不会拆成多行，读回来与原值相同", (f) => {
  const handle = 'a\nb\r"c"\u2028d😀';
  const line = f.formatSnapshotUser({ id: "2000000000000000001", handle });
  assertOneLine(line);
  assert.deepEqual(JSON.parse(line), { id: "2000000000000000001", handle });
});

contract("用户行只写 id 与 handle：传入的名称、简介、粉丝数等不写进快照", (f) => {
  const user = { id: "2000000000000000001", handle: "test_user_a", name: "Test", description: "bio", followers_count: 3 };
  assert.deepEqual(JSON.parse(f.formatSnapshotUser(user)), { id: "2000000000000000001", handle: "test_user_a" });
});

contract("首行与末行的字段与值", (f) => {
  assert.deepEqual(JSON.parse(f.formatSnapshotStart(START)), { _meta: true, ...START });
  assert.deepEqual(JSON.parse(f.formatSnapshotEnd({ finished: "2026-12-19T08:00:05Z", complete: true, count: 2 })), {
    _meta_end: true,
    finished: "2026-12-19T08:00:05Z",
    complete: true,
    count: 2,
  });
});

// ---------- 不合规的参数：抛出异常，不写出不合规的行 ----------

contract("首行：kind、account_id、started、source 不合规时抛出", (f) => {
  const bad: Record<string, unknown>[] = [
    { kind: "friends" },
    { kind: "../followers" },
    { account_id: "" },
    { account_id: "../1" },
    { account_id: "12a" },
    { account_id: 1000000000000000001 },
    { started: "2026-12-19 08:00:00" },
    { started: "2026-12-19T08:00:00+08:00" },
    { started: "not a time" },
    { source: "debug" },
    { source: "" },
  ];
  for (const patch of bad) {
    assert.throws(() => f.formatSnapshotStart({ ...START, ...patch } as never), Error, JSON.stringify(patch));
  }
});

contract("用户行：id 不是数字字符串、handle 为空时抛出", (f) => {
  for (const user of [
    { id: "abc", handle: "a" },
    { id: "../2", handle: "a" },
    { id: 2000000000000000001, handle: "a" },
    { id: "2000000000000000001", handle: "" },
    { id: "2000000000000000001" },
  ]) {
    assert.throws(() => f.formatSnapshotUser(user as never), Error, JSON.stringify(user));
  }
});

contract("末行：finished、complete、count 不合规时抛出", (f) => {
  const end = { finished: "2026-12-19T08:00:05Z", complete: true, count: 2 };
  for (const patch of [{ finished: "2026-12-19" }, { complete: "true" }, { count: -1 }, { count: 2.5 }, { count: "2" }, { count: Number.NaN }]) {
    assert.throws(() => f.formatSnapshotEnd({ ...end, ...patch } as never), Error, JSON.stringify(patch));
  }
});

contract("路径：账号或方向含路径片段、不合规时抛出，不生成工作空间外的路径", (f) => {
  for (const [kind, account, started] of [
    ["followers", "..", "2026-12-19T08:00:00Z"],
    ["followers", "1/2", "2026-12-19T08:00:00Z"],
    ["followers", "1\\2", "2026-12-19T08:00:00Z"],
    ["followers", "", "2026-12-19T08:00:00Z"],
    ["../followers", ACCOUNT, "2026-12-19T08:00:00Z"],
    ["followers", ACCOUNT, "2026-12-19T08:00:00"],
    ["followers", ACCOUNT, "../../x"],
  ]) {
    assert.throws(() => f.snapshotPath(kind, account, started), Error, `${kind} ${account} ${started}`);
  }
});
