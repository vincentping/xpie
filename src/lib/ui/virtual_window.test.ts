// 虚拟滚动的范围。
import { test } from "node:test";
import assert from "node:assert/strict";
import { offsetOf, windowOf } from "./virtual_window.ts";

const fixed = (h: number) => () => h;

test("只生成可见范围上下各 overscan 的行，其余算进占位", () => {
  const w = windowOf(1000, fixed(100), 5000, 5800, 800, 100);
  assert.deepEqual(w, { start: 42, end: 66, before: 4200, after: 93400 });
  assert.equal(w.before + (w.end - w.start) * 100 + w.after, 100000);
});

test("顶部与底部", () => {
  assert.deepEqual(windowOf(1000, fixed(100), 0, 800, 800, 100), { start: 0, end: 16, before: 0, after: 98400 });
  const end = windowOf(1000, fixed(100), 99200, 100000, 800, 100);
  assert.deepEqual([end.start, end.end, end.after], [984, 1000, 0]);
});

test("滚动位置超过了总高度（筛选后行数变少）：显示最后几行", () => {
  const w = windowOf(10, fixed(100), 50000, 50800, 200, 100);
  assert.equal(w.end, 10);
  assert.ok(w.start < 10 && w.start >= 0);
  assert.equal(w.before, w.start * 100);
});

test("行高很小也最多生成 maxRows 行；没有行时为空", () => {
  const w = windowOf(10000, fixed(1), 0, 800, 800, 60);
  assert.equal(w.end - w.start, 60);
  assert.deepEqual(windowOf(0, fixed(100), 0, 800, 800, 60), { start: 0, end: 0, before: 0, after: 0 });
});

test("各行高度不同；offsetOf 与 before 一致", () => {
  const h = (i: number) => (i % 2 === 0 ? 50 : 150);
  const w = windowOf(100, h, 1000, 1400, 0, 100);
  assert.equal(w.before, offsetOf(w.start, h));
  assert.ok(offsetOf(w.start, h) <= 1000 && offsetOf(w.start + 1, h) > 1000);
  assert.ok(offsetOf(w.end, h) >= 1400);
});
