// 按 record_id 去重的 JSONL 追加。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { fileAt } from "./fs_types.ts";
import { appendRecords, jsonlLine, recordIdsIn } from "./jsonl_append.ts";

const records = [
  { record_id: "r1", type: "followed_me", user_id: "1" },
  { record_id: "r2", type: "followed_me", user_id: "2" },
  { record_id: "r3", type: "followed_me", user_id: "1" },
];

test("一个任务的多条记录全部写入；重放不重复", async () => {
  const root = new MemoryDir();
  const handle = await fileAt(root, ["social", "1", "events", "2026-12.jsonl"], true);
  assert.deepEqual(await appendRecords(handle, records), { appended: 3, skipped: 0 });
  assert.deepEqual(await appendRecords(handle, records), { appended: 0, skipped: 3 });
  const text = root.file("social/1/events/2026-12.jsonl")!.content;
  assert.equal(text, records.map(jsonlLine).join(""));
  assert.deepEqual([...recordIdsIn(text)], ["r1", "r2", "r3"]);
});

test("已落盘一部分时重放：只补缺少的，不丢任何一条", async () => {
  const root = new MemoryDir();
  const handle = await fileAt(root, ["a.jsonl"], true);
  await appendRecords(handle, [records[1]]);
  assert.deepEqual(await appendRecords(handle, records), { appended: 2, skipped: 1 });
  assert.deepEqual([...recordIdsIn(root.file("a.jsonl")!.content)].sort(), ["r1", "r2", "r3"]);
});

test("内容相同但 record_id 不同的两条记录都保留", async () => {
  const root = new MemoryDir();
  const handle = await fileAt(root, ["a.jsonl"], true);
  await appendRecords(handle, [{ record_id: "x1", v: 1 }, { record_id: "x2", v: 1 }]);
  assert.equal(root.file("a.jsonl")!.content.split("\n").length - 1, 2);
});

test("最后一行没有 LF：不追加，原文件不变", async () => {
  const root = new MemoryDir();
  const handle = await root.externalWrite("a.jsonl", '{"record_id":"r1"}');
  await assert.rejects(appendRecords(handle, records));
  assert.equal(root.file("a.jsonl")!.content, '{"record_id":"r1"}');
});

test("换行与 U+2028 转义后仍是一行", () => {
  const line = jsonlLine({ record_id: "r", text: "a\nb\u2028c" });
  assert.equal(line.indexOf("\n"), line.length - 1);
  assert.equal(JSON.parse(line).text, "a\nb\u2028c");
});
