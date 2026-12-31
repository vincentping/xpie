import { test } from "node:test";
import assert from "node:assert/strict";
import { dismissUpdate, markUpdateSeen, readUpdate, recordUpdate } from "./update_notice.ts";

const memoryKv = () => {
  const map = new Map<string, unknown>();
  return { get: async <T>(k: string) => map.get(k) as T | undefined, set: async (k: string, v: unknown) => void map.set(k, v) };
};

test("更新提醒：打开边栏后算看过，点“知道了”后没有；又更新时重新提醒", async () => {
  const kv = memoryKv();
  assert.equal(await readUpdate(kv, "0.1.1"), null);
  await recordUpdate(kv, "0.1.1");
  assert.deepEqual(await readUpdate(kv, "0.1.1"), { version: "0.1.1", seen: false });
  await markUpdateSeen(kv, "0.1.1");
  assert.deepEqual(await readUpdate(kv, "0.1.1"), { version: "0.1.1", seen: true });
  await dismissUpdate(kv);
  assert.equal(await readUpdate(kv, "0.1.1"), null);
  await recordUpdate(kv, "0.1.2");
  assert.deepEqual(await readUpdate(kv, "0.1.2"), { version: "0.1.2", seen: false });
});

test("记下的不是现在的版本：当作没有", async () => {
  const kv = memoryKv();
  await recordUpdate(kv, "0.1.1");
  assert.equal(await readUpdate(kv, "0.1.2"), null);
});
