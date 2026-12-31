// 待写队列：幂等、工作空间绑定、容量上限。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { writeSnapshot } from "./snapshot_writer.ts";
import {
  DEFAULT_LIMITS,
  createSerial,
  drainQueue,
  enqueueTask,
  memoryQueueStore,
  sortOutQueue,
  type QueuedTask,
} from "./write_queue.ts";
import { buildDebugWriteSnapshot, parseDebugWriteSnapshot, parseEnqueueReply, parseTaskSaved, isQueueChanged, type DebugWriteSnapshot } from "../messaging/write_requests.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const SENDER = { id: EXT, tab: { id: 7 }, url: "https://x.com/home" };
const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-19T08:00:00Z");

let n = 0;
function uuid(): string {
  n += 1;
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function request(overrides: Partial<DebugWriteSnapshot["snapshot"]> = {}, taskId = uuid()): DebugWriteSnapshot {
  return {
    type: "debug_write_snapshot",
    task_id: taskId,
    snapshot: {
      kind: "followers",
      account_id: "1000000000000000001",
      started: `2026-12-19T08:00:${String(n % 60).padStart(2, "0")}.000Z`,
      finished: "2026-12-19T09:00:00.000Z",
      source: "rest",
      users: [
        { record_id: uuid(), id: "2000000000000000001", handle: "xpie_test_a" },
        { record_id: uuid(), id: "2000000000000000002", handle: "xpie_test_b" },
        { record_id: uuid(), id: "2000000000000000001", handle: "xpie_test_a" },
      ],
      ...overrides,
    },
  };
}

// ---------- 请求校验 ----------

test("合规的请求：按字段生成新对象，多余字段不保留", () => {
  const r = request();
  const parsed = parseDebugWriteSnapshot({ ...r, extra: 1, snapshot: { ...r.snapshot, extra: 2 } }, SENDER, EXT);
  assert.deepEqual(parsed, r);
});

test("发送方不是 x.com 标签页中的本扩展：拒绝", () => {
  const r = request();
  assert.equal(parseDebugWriteSnapshot(r, { ...SENDER, id: "other" }, EXT), null);
  assert.equal(parseDebugWriteSnapshot(r, { id: EXT, url: "https://x.com/home" }, EXT), null);
  assert.equal(parseDebugWriteSnapshot(r, { ...SENDER, url: "https://evil.example/" }, EXT), null);
});

test("不合规的字段：拒绝（路径片段、非数字 ID、重复 record_id、非 UUID、通道不对、时间倒序）", () => {
  const r = request();
  const bad: unknown[] = [
    { ...r, type: "write_file" },
    { ...r, task_id: "1" },
    { ...r, snapshot: { ...r.snapshot, account_id: "../1" } },
    { ...r, snapshot: { ...r.snapshot, kind: "following" } },
    { ...r, snapshot: { ...r.snapshot, source: "graphql" } },
    { ...r, snapshot: { ...r.snapshot, started: "2026-12-19" } },
    { ...r, snapshot: { ...r.snapshot, finished: "2026-12-18T00:00:00Z" } },
    { ...r, snapshot: { ...r.snapshot, users: [] } },
    { ...r, snapshot: { ...r.snapshot, users: [{ ...r.snapshot.users[0], id: "abc" }] } },
    { ...r, snapshot: { ...r.snapshot, users: [{ ...r.snapshot.users[0], handle: "" }] } },
    { ...r, snapshot: { ...r.snapshot, users: [{ ...r.snapshot.users[0], record_id: "x" }] } },
    { ...r, snapshot: { ...r.snapshot, users: [r.snapshot.users[0], r.snapshot.users[0]] } },
    { ...r, snapshot: { ...r.snapshot, users: Array.from({ length: 101 }, () => ({ ...r.snapshot.users[0], record_id: uuid() })) } },
    { ...r, path: "../../etc" },
  ];
  for (const message of bad.slice(0, -1)) assert.equal(parseDebugWriteSnapshot(message, SENDER, EXT), null, JSON.stringify(message).slice(0, 120));
  // 多余字段（如 path）不起作用：生成的对象里没有它。
  assert.equal("path" in (parseDebugWriteSnapshot(bad.at(-1), SENDER, EXT) ?? {}), false);
});

test("内容脚本生成的测试任务能通过校验：4 行用户、一个重复 id、每条记录各有 record_id", () => {
  const r = buildDebugWriteSnapshot("1000000000000000001", NOW, uuid);
  assert.deepEqual(parseDebugWriteSnapshot(r, SENDER, EXT), r);
  assert.equal(r.snapshot.users.length, 4);
  assert.equal(new Set(r.snapshot.users.map((u) => u.id)).size, 3);
  assert.equal(new Set(r.snapshot.users.map((u) => u.record_id)).size, 4);
});

test("回复与通知的校验", () => {
  const id = uuid();
  assert.deepEqual(parseEnqueueReply({ status: "queued", task_id: id, pending: 2 }), { status: "queued", task_id: id, pending: 2 });
  assert.equal(parseEnqueueReply({ status: "queued", task_id: "x", pending: 2 }), null);
  assert.equal(parseEnqueueReply(undefined), null);
  const manager = { id: EXT, url: `chrome-extension://${EXT}/manager.html` };
  assert.equal(parseTaskSaved({ type: "task_saved", task_id: id }, manager, EXT), id);
  assert.equal(parseTaskSaved({ type: "task_saved", task_id: id }, { id: EXT, url: `chrome-extension://${EXT}/side_panel.html` }, EXT), null);
  assert.equal(parseTaskSaved({ type: "task_saved", task_id: id }, { ...manager, id: "other" }, EXT), null);
  assert.equal(parseTaskSaved({ type: "task_saved", task_id: id }, { ...manager, tab: {} }, EXT), id); // 不按 sender.tab 区分
  assert.equal(parseTaskSaved({ type: "task_saved", task_id: id }, { id: EXT, url: "https://x.com/" }, EXT), null);
  assert.equal(isQueueChanged({ type: "queue_changed" }, { id: EXT, url: `chrome-extension://${EXT}/background.js` }, EXT), true);
  assert.equal(isQueueChanged({ type: "queue_changed" }, SENDER, EXT), false);
});

// ---------- 入队 ----------

test("入队绑定当前 workspace_id；没有工作空间时拒绝", async () => {
  const store = memoryQueueStore();
  const r = request();
  assert.deepEqual(await enqueueTask(store, r, { workspace_id: null, tab_id: 7, now: NOW }), { status: "rejected", reason: "还没有选择文件夹：先点 XPie 图标选择文件夹" });
  assert.deepEqual(await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW }), { status: "queued", task_id: r.task_id, pending: 1 });
  const [task] = await store.list();
  assert.equal(task.workspace_id, WS_A);
  assert.equal(task.seq, 1);
  assert.equal(task.tab_id, 7);
});

test("同一任务投递两次：只入队一次", async () => {
  const store = memoryQueueStore();
  const r = request();
  await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW });
  assert.equal((await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW })).status, "duplicate");
  assert.equal((await store.list()).length, 1);
});

test("条数上限：超过即拒绝并提示，已接受的任务不丢", async () => {
  const store = memoryQueueStore();
  const limits = { ...DEFAULT_LIMITS, maxTasks: 3 };
  const accepted: string[] = [];
  for (let i = 0; i < 3; i++) {
    const r = request();
    assert.equal((await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW }, limits)).status, "queued");
    accepted.push(r.task_id);
  }
  const result = await enqueueTask(store, request(), { workspace_id: WS_A, tab_id: 7, now: NOW }, limits);
  assert.equal(result.status, "rejected");
  assert.match((result as { reason: string }).reason, /等待写入的已满/);
  assert.deepEqual((await store.list()).map((t) => t.task_id), accepted);
});

test("字节数上限与单个任务上限", async () => {
  const store = memoryQueueStore();
  const one = request();
  const size = new TextEncoder().encode(JSON.stringify(one)).length;
  const limits = { maxTasks: 100, maxBytes: size * 2 + 10, maxTaskBytes: size + 100 };
  assert.equal((await enqueueTask(store, one, { workspace_id: WS_A, tab_id: 7, now: NOW }, limits)).status, "queued");
  assert.equal((await enqueueTask(store, request(), { workspace_id: WS_A, tab_id: 7, now: NOW }, limits)).status, "queued");
  assert.equal((await enqueueTask(store, request(), { workspace_id: WS_A, tab_id: 7, now: NOW }, limits)).status, "rejected");
  assert.equal((await store.list()).length, 2);
  const big = request({ users: Array.from({ length: 100 }, () => ({ record_id: uuid(), id: "2000000000000000001", handle: "h".repeat(50) })) });
  assert.deepEqual(await enqueueTask(memoryQueueStore(), big, { workspace_id: WS_A, tab_id: 7, now: NOW }, limits), { status: "rejected", reason: "任务过大" });
});

test("默认上限可以容纳最大的合规任务", async () => {
  const big = request({ users: Array.from({ length: 100 }, () => ({ record_id: uuid(), id: "20000000000000000011", handle: "h".repeat(50) })) });
  assert.ok(parseDebugWriteSnapshot(big, SENDER, EXT));
  assert.equal((await enqueueTask(memoryQueueStore(), big, { workspace_id: WS_A, tab_id: 7, now: NOW })).status, "queued");
});

// ---------- 执行 ----------

async function setup(): Promise<{ store: ReturnType<typeof memoryQueueStore>; root: MemoryDir; stamps: ReturnType<typeof memoryStampStore> }> {
  return { store: memoryQueueStore(), root: new MemoryDir(), stamps: memoryStampStore() };
}

function executor(root: MemoryDir, stamps: ReturnType<typeof memoryStampStore>, writes: string[] = []) {
  return async (task: QueuedTask) => {
    if (task.request.type !== "debug_write_snapshot") throw new Error("只测调试快照");
    const outcome = await writeSnapshot(root, task.request.snapshot, { stamps });
    writes.push(outcome.status);
    return outcome.status === "conflict" ? { ok: false as const, action: "hold" as const, reason: outcome.reason, path: outcome.path } : { ok: true as const, detail: outcome.path };
  };
}

test("按入队顺序执行；落盘后确认出队；通知已保存", async () => {
  const { store, root, stamps } = await setup();
  const r1 = request();
  const r2 = request();
  await enqueueTask(store, r1, { workspace_id: WS_A, tab_id: 7, now: NOW });
  await enqueueTask(store, r2, { workspace_id: WS_A, tab_id: 8, now: NOW });
  const saved: Array<[number | null, string]> = [];
  const summary = await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps), onSaved: (t) => saved.push([t.tab_id, t.task_id]) });
  assert.deepEqual(summary.saved, [r1.task_id, r2.task_id]);
  assert.deepEqual(saved, [[7, r1.task_id], [8, r2.task_id]]);
  assert.equal((await store.list()).length, 0);
  assert.equal(root.paths().length, 2);
});

test("已落盘、未确认时管理页关闭：任务仍在队列；重新打开后重放不重复落盘", async () => {
  const { store, root, stamps } = await setup();
  const r = request();
  await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW });
  const closed = new Error("管理页被关闭");
  await assert.rejects(drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps), beforeAck: async () => { throw closed; } }), closed);
  assert.equal((await store.list()).length, 1);
  const [path] = root.paths();
  const content = root.file(path)!.content;

  const writes: string[] = [];
  const summary = await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps, writes) });
  assert.deepEqual(summary.saved, [r.task_id]);
  assert.deepEqual(writes, ["already"]);
  assert.equal(root.file(path)!.content, content);
  assert.equal((await store.list()).length, 0);
});

test("同一任务出队后再次投递：再次执行也不重复落盘", async () => {
  const { store, root, stamps } = await setup();
  const r = request();
  await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW });
  await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps) });
  const [path] = root.paths();
  const content = root.file(path)!.content;
  await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW });
  const writes: string[] = [];
  await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps, writes) });
  assert.deepEqual(writes, ["already"]);
  assert.equal(root.file(path)!.content, content);
});

test("workspace_id 不符的任务不落盘，留在队列中，其他任务照常执行", async () => {
  const { store, root, stamps } = await setup();
  const old = request();
  const current = request();
  await enqueueTask(store, old, { workspace_id: WS_A, tab_id: 7, now: NOW });
  await enqueueTask(store, current, { workspace_id: WS_B, tab_id: 7, now: NOW });
  const summary = await drainQueue({ store, workspaceId: WS_B, now: () => NOW, execute: executor(root, stamps) });
  assert.deepEqual(summary.saved, [current.task_id]);
  assert.deepEqual(summary.foreign.map((t) => t.task_id), [old.task_id]);
  assert.deepEqual((await store.list()).map((t) => t.task_id), [old.task_id]);
  assert.equal(root.paths().length, 1);
});

test("两个标签页在同一秒开始的快照：后一个按 _2 另建，不阻塞队列；重放不重复", async () => {
  const { store, root, stamps } = await setup();
  const r1 = request({ started: "2026-12-19T08:00:00.100Z" });
  const r2 = request({ started: "2026-12-19T08:00:00.700Z" });
  await enqueueTask(store, r1, { workspace_id: WS_A, tab_id: 7, now: NOW });
  await enqueueTask(store, r2, { workspace_id: WS_A, tab_id: 8, now: NOW });
  const summary = await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps) });
  assert.deepEqual(summary.saved, [r1.task_id, r2.task_id]);
  assert.deepEqual(summary.held, []);
  const base = "social/1000000000000000001/snapshots/followers/2026-12-19T08-00-00Z";
  assert.deepEqual(root.paths(), [`${base}.jsonl`, `${base}_2.jsonl`]);

  // 两个任务都再投递一次：各自找到自己的文件，不新建。
  const writes: string[] = [];
  await enqueueTask(store, r1, { workspace_id: WS_A, tab_id: 7, now: NOW });
  await enqueueTask(store, r2, { workspace_id: WS_A, tab_id: 8, now: NOW });
  await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: executor(root, stamps, writes) });
  assert.deepEqual(writes, ["already", "already"]);
  assert.equal(root.paths().length, 2);
});

/** 三个任务：A1、A2 写同一组快照（同一秒开始），B 写另一组。 */
async function threeTasks(): Promise<{ store: ReturnType<typeof memoryQueueStore>; ids: [string, string, string] }> {
  const store = memoryQueueStore();
  const a1 = request({ started: "2026-12-19T08:00:00.100Z" });
  const a2 = request({ started: "2026-12-19T08:00:00.700Z" });
  const b = request({ started: "2026-12-19T09:00:00.000Z" });
  for (const r of [a1, a2, b]) await enqueueTask(store, r, { workspace_id: WS_A, tab_id: 7, now: NOW });
  return { store, ids: [a1.task_id, a2.task_id, b.task_id] };
}

test("执行失败（未知异常）：任务搁置，写同一目标的任务等待，其他任务照常执行", async () => {
  const { store, ids } = await threeTasks();
  const [a1, a2, b] = ids;
  const calls: string[] = [];
  const held: string[] = [];
  const waiting: string[] = [];
  const deps = {
    store,
    workspaceId: WS_A,
    now: () => NOW,
    execute: async (task: QueuedTask) => {
      calls.push(task.task_id);
      if (task.task_id === a1) throw new Error("读不了");
      return { ok: true as const, detail: "" };
    },
    onHeld: (task: QueuedTask) => void held.push(task.task_id),
    onWaiting: (task: QueuedTask) => void waiting.push(task.task_id),
  };
  const summary = await drainQueue(deps);
  assert.deepEqual(calls, [a1, b]);
  assert.deepEqual(summary.saved, [b]);
  assert.deepEqual([held, waiting], [[a1], [a2]]);
  const stored = (await store.get(a1))!.held!;
  assert.match(stored.reason, /读不了/);
  assert.deepEqual([stored.path, stored.held_at], [null, NOW.toISOString()]);

  // 再执行一遍队列：搁置的任务不自动重试，等它的任务仍等待。
  await drainQueue(deps);
  assert.deepEqual(calls, [a1, b]);
  assert.deepEqual((await store.list()).map((t) => t.task_id), [a1, a2]);
});

test("环境问题：暂停，停在这个任务前，不搁置", async () => {
  const { store, ids } = await threeTasks();
  let calls = 0;
  const summary = await drainQueue({ store, workspaceId: WS_A, now: () => NOW, execute: async () => {
    calls += 1;
    return { ok: false, action: "pause", reason: "没有授权" };
  } });
  assert.equal(calls, 1);
  assert.equal(summary.paused?.task.task_id, ids[0]);
  assert.deepEqual(summary.held, []);
  const tasks = await store.list();
  assert.deepEqual(tasks.map((t) => t.task_id), ids);
  assert.ok(tasks.every((t) => t.held === undefined));
});

test("sortOutQueue：搁置的任务带等待条数；其他工作空间的单独列出，不算等待", async () => {
  const { store, ids } = await threeTasks();
  const other = request({ started: "2026-12-19T08:00:00.200Z" });
  await enqueueTask(store, other, { workspace_id: WS_B, tab_id: 7, now: NOW });
  const first = (await store.get(ids[0]))!;
  await store.put({ ...first, held: { reason: "冲突", path: "materials/x/1/meta.json", held_at: NOW.toISOString() } });
  const { held, foreign } = sortOutQueue(await store.list(), WS_A);
  assert.deepEqual(held.map((h) => [h.task_id, h.waiting, h.path]), [[ids[0], 1, "materials/x/1/meta.json"]]);
  assert.deepEqual(foreign.map((f) => [f.task_id, f.workspace_id]), [[other.task_id, WS_B]]);
  assert.equal(sortOutQueue(await store.list(), null).foreign.length, 4);
});

test("串行执行：前一个完成后才开始下一个，失败不影响后续", async () => {
  const serial = createSerial();
  const log: string[] = [];
  const slow = serial(async () => {
    log.push("a start");
    await new Promise((r) => setTimeout(r, 20));
    log.push("a end");
  });
  const failing = serial(async () => {
    log.push("b");
    throw new Error("b");
  });
  const after = serial(async () => {
    log.push("c");
  });
  await slow;
  await assert.rejects(failing);
  await after;
  assert.deepEqual(log, ["a start", "a end", "b", "c"]);
});
