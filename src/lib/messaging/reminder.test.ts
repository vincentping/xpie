import { test } from "node:test";
import assert from "node:assert/strict";
import { REMIND_INTERACTIONS, clearMissed, recordMissed } from "../workspace/missed_interactions.ts";
import { memoryQueueStore, type QueuedTask } from "../workspace/write_queue.ts";
import { CHECK_REMINDER, createReminder, isCheckReminder, type Reminder } from "./reminder.ts";

function setup() {
  const map = new Map<string, unknown>();
  const kv = { get: async <T>(k: string) => map.get(k) as T | undefined, set: async (k: string, v: unknown) => void map.set(k, v) };
  const queue = memoryQueueStore();
  const shown: Reminder[] = [];
  const s = { kv, queue, shown, id: "a" as string | null };
  const check = createReminder({ workspaceId: async () => s.id, queue, kv, show: async (r) => void shown.push(r) });
  const add = async (n: number, workspace_id: string, type = "save_interaction"): Promise<void> => {
    for (let i = 0; i < n; i++) await queue.put({ task_id: `${workspace_id}_${type}_${i}`, workspace_id, request: { type } } as unknown as QueuedTask);
  };
  return Object.assign(s, { check, add });
}
const now = new Date("2026-12-28T08:00:00.000Z");

test("图标标记：达到数值才显示，只算当前文件夹的互动；写完后去掉", async () => {
  const s = setup();
  await s.add(REMIND_INTERACTIONS - 1, "a");
  await s.add(5, "a", "save_material");
  await s.add(5, "b");
  await s.check();
  await s.queue.put({ task_id: "last", workspace_id: "a", request: { type: "save_interaction" } } as unknown as QueuedTask);
  await s.check();
  await s.queue.delete("last");
  await s.check();
  assert.deepEqual(s.shown, [null, "full", null]);
});

test("图标标记：有漏记时说明漏记，点过“知道了”后去掉；换文件夹后按新的判断", async () => {
  const s = setup();
  await recordMissed(s.kv, "a", now);
  await s.check();
  s.id = "b";
  await s.check();
  s.id = null;
  await s.check();
  s.id = "a";
  await s.check();
  await clearMissed(s.kv, "a");
  await s.check();
  assert.deepEqual(s.shown, ["missed", null, null, "missed", null]);
});

test("判断期间又有请求：结束后再判断一次，最后显示的是最新情况", async () => {
  const s = setup();
  const first = s.check();
  await recordMissed(s.kv, "a", now);
  await Promise.all([first, s.check(), s.check()]);
  assert.equal(s.shown.at(-1), "missed");
  assert.ok(s.shown.length <= 2);
});

test("只接受管理页的 check_reminder", () => {
  const manager = { id: "x", url: "chrome-extension://x/manager.html" };
  assert.equal(isCheckReminder(CHECK_REMINDER, manager, "x"), true);
  assert.equal(isCheckReminder({ type: "other" }, manager, "x"), false);
  assert.equal(isCheckReminder(null, manager, "x"), false);
  assert.equal(isCheckReminder(CHECK_REMINDER, { id: "x", url: "https://x.com/home", tab: { id: 1 } } as never, "x"), false);
});
