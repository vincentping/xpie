// 任务排队期间切换工作空间，旧任务不写进新工作空间（实测遇到过的问题的回归测试）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { buildDebugWriteSnapshot } from "../messaging/write_requests.ts";
import { memoryStampStore, type StampStore } from "./file_stamps.ts";
import { writeSnapshot } from "./snapshot_writer.ts";
import { createHost, type HostDeps } from "./host.ts";
import { enqueueTask, memoryQueueStore } from "./write_queue.ts";
import type { LockManagerLike } from "./write_lock.ts";

class GrantedDir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}

/** 只有一个页面：锁总是立即授予，持有到释放。 */
function soloLocks(): LockManagerLike {
  return { request: (name, _options, callback) => Promise.resolve(callback({ name })) };
}

async function until(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !condition(); i++) await new Promise((r) => setTimeout(r, 1));
  assert.ok(condition(), "等待超时");
}

const ACCOUNT = "1000000000000000001";
const snapshots = (dir: MemoryDir) => dir.paths().filter((p) => p.startsWith("social/"));

test("排队期间切换到另一个工作空间：旧任务不写进新工作空间，留在队列中", async () => {
  const kv = new Map<string, unknown>();
  const queue = memoryQueueStore();
  const stampStores = new Map<string, StampStore>();
  const deps: HostDeps = {
    kv: { get: async <T>(k: string) => kv.get(k) as T | undefined, set: async (k, v) => void kv.set(k, v) },
    queue,
    stamps: (id) => stampStores.get(id) ?? stampStores.set(id, memoryStampStore()).get(id)!,
    locks: soloLocks(),
    newId: () => crypto.randomUUID(),
    now: () => new Date(),
    confirm: () => true,
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
    dev: { writeEvents: async () => {}, writeSnapshot: (root, request, options) => writeSnapshot(root, request.snapshot, options) },
  };
  const host = createHost(deps);
  const ws1 = new GrantedDir("测试1");
  const ws2 = new GrantedDir("测试2");
  const workspaceId = () => (kv.get("current_workspace") as { workspace_id: string }).workspace_id;

  await host.choose(ws2);
  await until(() => host.state.lock === "held");
  const ws2Id = workspaceId();
  // 等拿到锁后自动触发的那次写入结束（随后会重建索引），免得它和下面的写入交错
  await until(() => host.state.materials.index !== null);

  // 任务 A：写进测试2，停在“已落盘、未确认”。
  host.setPauseBeforeAck(true);
  const a = buildDebugWriteSnapshot(ACCOUNT, new Date("2026-12-19T08:00:00.000Z"), () => crypto.randomUUID());
  await enqueueTask(queue, a, { workspace_id: ws2Id, tab_id: 1, now: new Date() });
  void host.drain();
  await until(() => host.state.pausedTask === a.task_id);

  // 这时用户选择测试1（要等 A 确认后才执行；实测中选了不止一次），任务 B 入队，仍绑定测试2，并触发一次写入。
  // B 轮到执行时，切换已经完成。
  const switching = Promise.all([host.choose(ws1), host.choose(ws1)]);
  await new Promise((r) => setTimeout(r, 20)); // 让两次切换先排进串行队列（实测中用户选文件夹早于 B 十几秒）
  const b = buildDebugWriteSnapshot(ACCOUNT, new Date("2026-12-19T08:00:05.000Z"), () => crypto.randomUUID());
  await enqueueTask(queue, b, { workspace_id: ws2Id, tab_id: 1, now: new Date() });
  const drainB = host.drain();

  host.setPauseBeforeAck(false);
  host.continueAck();
  await switching;
  await drainB;
  await until(() => host.state.lock === "held");
  await host.drain();

  assert.notEqual(workspaceId(), ws2Id);
  assert.equal(snapshots(ws2).length, 1, "A 在测试2");
  assert.deepEqual(snapshots(ws1), [], "B 没有写进测试1");
  assert.deepEqual((await queue.list()).map((t) => t.task_id), [b.task_id]);
  assert.equal(host.state.foreign.length, 1);
});
