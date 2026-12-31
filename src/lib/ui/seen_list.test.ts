import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_TRACKED, mergeCounts } from "./seen_list.ts";

test("合并次数，按次数降序、名称升序排列", () => {
  const total = new Map<string, number>();
  mergeCounts(total, { B: 1, A: 1 });
  assert.deepEqual(mergeCounts(total, { C: 3, B: 1 }), [
    ["C", 3],
    ["B", 2],
    ["A", 1],
  ]);
});

test("超过上限时丢弃次数最少的", () => {
  const total = new Map<string, number>();
  mergeCounts(total, { Hot: 100 });
  const counts = Object.fromEntries(Array.from({ length: MAX_TRACKED + 5 }, (_, i) => [`Op${i}`, 1]));
  const sorted = mergeCounts(total, counts);
  assert.equal(sorted.length, MAX_TRACKED);
  assert.equal(total.size, MAX_TRACKED);
  assert.deepEqual(sorted[0], ["Hot", 100]);
});
