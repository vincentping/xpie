// 契约测试：快照校验器本身是否按契约 §1、§2、§5.1 判定。
// fixtures 是构造的工作空间片段：tests/fixtures/workspace/snapshots_basic/。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkSnapshot } from "./snapshot_validator.ts";

const ROOT = join(import.meta.dirname, "..", "fixtures", "workspace", "snapshots_basic");
const ACCOUNT = "1000000000000000001";
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function fixture(kind: string, name: string): { bytes: Uint8Array; text: string; path: string[] } {
  const path = ["social", ACCOUNT, "snapshots", kind, name];
  const bytes = readFileSync(join(ROOT, ...path));
  return { bytes, text: new TextDecoder().decode(bytes), path };
}

const COMPLETE = fixture("followers", "2026-12-18T15-30-00Z.jsonl");
const CONTINUED = fixture("followers", "2026-12-19T08-00-00Z.jsonl");
const INTERRUPTED = fixture("following", "2026-12-18T15-32-00Z.jsonl");
const EMPTY_LIST = fixture("following", "2026-12-19T08-05-00Z.jsonl");

/** 改写 COMPLETE 的文本后检查，应有错误且错误信息含 `expected`。 */
function rejects(text: string, expected: RegExp, path: readonly string[] = COMPLETE.path): void {
  const check = checkSnapshot(encode(text), path);
  assert.ok(check.errors.some((e) => expected.test(e)), `应报错 ${expected}，实际：${JSON.stringify(check.errors)}`);
  assert.equal(check.complete, false, "有错误时不能判为完整");
}

const lines = (text: string): string[] => text.split("\n").slice(0, -1);
const join_ = (ls: string[]): string => ls.join("\n") + "\n";
const replaceLine = (text: string, index: number, record: unknown): string => {
  const ls = lines(text);
  ls[index < 0 ? ls.length + index : index] = JSON.stringify(record);
  return join_(ls);
};
const parsed = (text: string, index: number): Record<string, unknown> => {
  const ls = lines(text);
  return JSON.parse(ls[index < 0 ? ls.length + index : index]);
};

// ---------- 合规的文件 ----------

test("完整快照：合规且完整", () => {
  const check = checkSnapshot(COMPLETE.bytes, COMPLETE.path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
  assert.equal(check.distinctUsers, 3);
});

test("续传造成的重复用户：合规；count 等于按 id 去重后的人数；时间可以带毫秒，文件名到秒", () => {
  const check = checkSnapshot(CONTINUED.bytes, CONTINUED.path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
  assert.equal(check.userLines, 4);
  assert.equal(check.distinctUsers, 3);
});

test("没有结束记录：合规，但不完整（§5.1）", () => {
  const check = checkSnapshot(INTERRUPTED.bytes, INTERRUPTED.path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, false);
});

test("空列表的完整快照：合规，count 为 0", () => {
  const check = checkSnapshot(EMPTY_LIST.bytes, EMPTY_LIST.path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
});

test("complete: false 的结束记录：合规，不完整", () => {
  const end = { ...parsed(COMPLETE.text, -1), complete: false };
  const check = checkSnapshot(encode(replaceLine(COMPLETE.text, -1, end)), COMPLETE.path);
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, false);
});

test("handle 中的换行、引号、U+2028 经 JSON 转义后仍是一行", () => {
  const text = replaceLine(COMPLETE.text, 1, { id: "2000000000000000001", handle: 'a\n"b"\u2028c' });
  assert.deepEqual(checkSnapshot(encode(text), COMPLETE.path).errors, []);
});

// ---------- 文件格式（§1） ----------

test("文件格式：BOM、CR、末尾缺 LF、空行、非 JSON、非 UTF-8、空文件都报错", () => {
  rejects("\uFEFF" + COMPLETE.text, /BOM/);
  rejects(COMPLETE.text.replaceAll("\n", "\r\n"), /CR/);
  rejects(COMPLETE.text.slice(0, -1), /LF 结尾/);
  rejects(COMPLETE.text.replace("\n", "\n\n"), /空行/);
  rejects(COMPLETE.text.replace('"handle":"test_user_a"}', '"handle":"test_user_a"'), /不是 JSON/);
  const bad = new Uint8Array([...COMPLETE.bytes.slice(0, 10), 0xff, ...COMPLETE.bytes.slice(10)]);
  assert.ok(checkSnapshot(bad, COMPLETE.path).errors.some((e) => /UTF-8/.test(e)));
  rejects("", /空文件/);
});

// ---------- 首行（§5.1） ----------

test("首行：不是开始记录时报错", () => {
  rejects(join_(lines(COMPLETE.text).slice(1)), /第 1 行不是开始记录/);
});

test("首行：kind、account_id、started、source 不合规时报错", () => {
  const meta = parsed(COMPLETE.text, 0);
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ ...meta, kind: "friends" }, /kind/],
    [{ ...meta, account_id: 1000000000000000001 }, /account_id/],
    [{ ...meta, account_id: "../1" }, /account_id/],
    [{ ...meta, started: "2026-12-18 15:30:00" }, /started/],
    [{ ...meta, started: "2026-12-18T15:30:00+08:00" }, /started/],
    [{ ...meta, started: "2026-02-30T15:30:00Z" }, /started/],
    [{ ...meta, source: "debug" }, /source/],
    [{ ...meta, _meta: "true" }, /开始记录/],
  ];
  for (const [record, expected] of bad) rejects(replaceLine(COMPLETE.text, 0, record), expected);
});

test("首行：缺字段或多出字段都报错（新增字段先改契约）", () => {
  const { source: _source, ...missing } = parsed(COMPLETE.text, 0);
  rejects(replaceLine(COMPLETE.text, 0, missing), /字段应为/);
  rejects(replaceLine(COMPLETE.text, 0, { ...parsed(COMPLETE.text, 0), cursor: "abc" }), /字段应为/);
});

test("续传不写第二条开始记录", () => {
  const ls = lines(COMPLETE.text);
  ls.splice(2, 0, ls[0]);
  rejects(join_(ls), /第二条开始记录/);
});

// ---------- 用户行（§5.1） ----------

test("用户行：id 必须是数字字符串，handle 必须是非空字符串，不含其他字段", () => {
  const bad: [unknown, RegExp][] = [
    [{ id: 2000000000000000001, handle: "test_user_a" }, /id/],
    [{ id: "abc", handle: "test_user_a" }, /id/],
    [{ id: "2000000000000000001", handle: "" }, /handle/],
    [{ id: "2000000000000000001" }, /字段应为/],
    [{ id: "2000000000000000001", handle: "test_user_a", name: "Test" }, /字段应为/],
    [["2000000000000000001", "test_user_a"], /不是对象/],
  ];
  for (const [record, expected] of bad) rejects(replaceLine(COMPLETE.text, 1, record), expected);
});

// ---------- 末行（§5.1） ----------

test("末行：结束记录之后还有行、或有两条结束记录时报错", () => {
  const ls = lines(COMPLETE.text);
  rejects(join_([...ls, ls[1]]), /在结束记录之后/);
  rejects(join_([...ls, ls[ls.length - 1]]), /第二条结束记录/);
});

test("末行：count 与按 id 去重后的人数不一致时报错", () => {
  const end = parsed(COMPLETE.text, -1);
  rejects(replaceLine(COMPLETE.text, -1, { ...end, count: 4 }), /count 为 4/);
  const ls = lines(COMPLETE.text);
  ls.splice(2, 0, ls[1]); // 重复一行：去重后仍是 3
  assert.deepEqual(checkSnapshot(encode(join_(ls)), COMPLETE.path).errors, []);
});

test("末行：finished、complete、count 不合规，或缺字段、多字段时报错", () => {
  const end = parsed(COMPLETE.text, -1);
  const bad: [Record<string, unknown>, RegExp][] = [
    [{ ...end, finished: "2026-12-18T15:31:12" }, /finished/],
    [{ ...end, finished: "2026-12-18T15:29:59Z" }, /早于 started/],
    [{ ...end, complete: "true" }, /complete/],
    [{ ...end, count: "3" }, /count/],
    [{ ...end, count: -1 }, /count/],
    [{ ...end, count: 2.5 }, /count/],
    [{ ...end, _meta_end: 1 }, /_meta_end/],
    [{ _meta_end: true, finished: end.finished, count: 3 }, /字段应为/],
    [{ ...end, cursor: "abc" }, /字段应为/],
  ];
  for (const [record, expected] of bad) rejects(replaceLine(COMPLETE.text, -1, record), expected);
});

// ---------- 路径（§2） ----------

test("路径：账号、方向、文件名时间必须与首行一致", () => {
  const [root, account, snapshots, kind, name] = COMPLETE.path;
  rejects(COMPLETE.text, /账号/, [root, "1000000000000000002", snapshots, kind, name]);
  rejects(COMPLETE.text, /方向/, [root, account, snapshots, "following", name]);
  rejects(COMPLETE.text, /文件名不是/, [root, account, snapshots, kind, "2026-12-18T15:30:00Z.jsonl"]);
  rejects(COMPLETE.text, /文件名时间/, [root, account, snapshots, kind, "2026-12-18T15-30-01Z.jsonl"]);
  rejects(COMPLETE.text, /路径不是/, ["social", account, kind, name]);
});

test("路径：同名时的序号 _2、_3……合规；_0、_1、_02、非数字不合规", () => {
  const [root, account, snapshots, kind, name] = COMPLETE.path;
  const base = name.replace(/\.jsonl$/, "");
  for (const seq of ["_2", "_3", "_10"]) {
    assert.deepEqual(checkSnapshot(encode(COMPLETE.text), [root, account, snapshots, kind, `${base}${seq}.jsonl`]).errors, [], seq);
  }
  for (const seq of ["_0", "_1", "_02", "_a", "-2", "_"]) {
    rejects(COMPLETE.text, /文件名不是/, [root, account, snapshots, kind, `${base}${seq}.jsonl`]);
  }
  // 序号不改变时间的核对
  rejects(COMPLETE.text, /文件名时间/, [root, account, snapshots, kind, "2026-12-18T15-30-01Z_2.jsonl"]);
});
