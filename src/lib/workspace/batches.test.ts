import { test } from "node:test";
import assert from "node:assert/strict";
import { BATCH_ITEMS, BATCH_MS, READ_CONCURRENCY, inBatches, type BatchDeps } from "./batches.ts";
import { createSerial } from "./write_queue.ts";

function deps(patch: Partial<BatchDeps> = {}): BatchDeps {
  return { serial: createSerial(), clock: () => 0, proceed: () => true, valid: async () => true, ...patch };
}
const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

test("读得快时按个数分批；批与批之间让出串行队列，后来的操作不用等全部读完", async () => {
  const d = deps();
  const sizes: number[] = [];
  let doneAt = -1;
  const all = inBatches(range(BATCH_ITEMS * 3), d, async (i) => {
    if (i === 0) void d.serial(async () => void (doneAt = sizes.length));
    return i;
  }, (results) => void sizes.push(results.length));
  assert.equal(await all, true);
  assert.deepEqual(sizes, [BATCH_ITEMS, BATCH_ITEMS, BATCH_ITEMS]);
  assert.equal(doneAt, 1, "插在第一批之后");
});

test("读得慢时按时间分批，每批至少读一个；同时读的个数有上限", async () => {
  let now = 0;
  let running = 0;
  let most = 0;
  const seen: number[] = [];
  const batches: number[] = [];
  await inBatches(range(20), deps({ clock: () => now }), async (i) => {
    most = Math.max(most, ++running);
    await Promise.resolve();
    now += BATCH_MS;
    running -= 1;
    seen.push(i);
  }, (results) => void batches.push(results.length));
  assert.deepEqual(seen.sort((a, b) => a - b), range(20), "每个读一次");
  assert.ok(batches.every((n) => n >= 1 && n <= READ_CONCURRENCY), String(batches));
  assert.ok(most <= READ_CONCURRENCY);
});

test("一批读完后环境有问题：这一批的结果不用，停下；换了工作空间也停下", async () => {
  let checks = 0;
  const used: number[] = [];
  const read = async (i: number): Promise<number> => i;
  const apply = (results: Array<[number, number]>): void => void used.push(...results.map(([i]) => i));
  assert.equal(await inBatches(range(BATCH_ITEMS * 3), deps({ valid: async () => ++checks < 2 }), read, apply), false);
  assert.equal(used.length, BATCH_ITEMS);
  assert.equal(await inBatches(range(3), deps({ proceed: () => false }), read, apply), false);
  assert.equal(used.length, BATCH_ITEMS);
});
