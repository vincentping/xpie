// 两个管理页只有一个拿到写入锁；持锁的页面关闭后另一个接手。
import { test } from "node:test";
import assert from "node:assert/strict";
import { acquireWriteLock, lockName, type LockManagerLike } from "./write_lock.ts";

/** Web Locks 的最小模拟：独占锁，ifAvailable、signal，按请求顺序授予。 */
function fakeLocks(): LockManagerLike & { holder: () => string | null } {
  type Waiter = { name: string; grant: () => void; signal?: AbortSignal };
  const held = new Map<string, symbol>();
  const waiters: Waiter[] = [];
  let holderLabel: string | null = null;
  const next = (name: string): void => {
    const i = waiters.findIndex((w) => w.name === name && !w.signal?.aborted);
    if (i !== -1) waiters.splice(i, 1)[0].grant();
  };
  const api: LockManagerLike = {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const run = (): void => {
          const token = Symbol(name);
          held.set(name, token);
          Promise.resolve(callback({ name }))
            .then(resolve, reject)
            .finally(() => {
              held.delete(name);
              next(name);
            });
        };
        if (!held.has(name)) return run();
        if (options.ifAvailable) {
          Promise.resolve(callback(null)).then(resolve, reject);
          return;
        }
        options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
        waiters.push({ name, grant: run, signal: options.signal });
      });
    },
  };
  return Object.assign(api, { holder: () => holderLabel, setHolder: (l: string | null) => (holderLabel = l) });
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const WS = "11111111-1111-4111-8111-111111111111";

test("锁名含 workspace_id", () => {
  assert.equal(lockName(WS), `xpie_workspace_${WS}`);
});

test("第一个管理页拿到锁；第二个只读等待；第一个关闭后第二个接手", async () => {
  const locks = fakeLocks();
  const events: string[] = [];
  const a = acquireWriteLock(locks, WS, { onAcquired: () => events.push("a 写入"), onWaiting: () => events.push("a 只读") });
  await flush();
  const b = acquireWriteLock(locks, WS, { onAcquired: () => events.push("b 写入"), onWaiting: () => events.push("b 只读") });
  await flush();
  assert.deepEqual(events, ["a 写入", "b 只读"]);
  assert.equal(a.isHeld(), true);
  assert.equal(b.isHeld(), false);

  a.release(); // 关闭页面时浏览器释放锁；这里用 release 模拟
  await flush();
  await flush();
  assert.deepEqual(events, ["a 写入", "b 只读", "b 写入"]);
  assert.equal(b.isHeld(), true);
  assert.equal(a.isHeld(), false);
});

test("不同工作空间的锁互不影响", async () => {
  const locks = fakeLocks();
  const events: string[] = [];
  acquireWriteLock(locks, WS, { onAcquired: () => events.push("a"), onWaiting: () => events.push("a 等") });
  acquireWriteLock(locks, "22222222-2222-4222-8222-222222222222", { onAcquired: () => events.push("b"), onWaiting: () => events.push("b 等") });
  await flush();
  assert.deepEqual(events.sort(), ["a", "b"]);
});

test("等待中放弃（切换工作空间）：之后不会再拿到锁", async () => {
  const locks = fakeLocks();
  const events: string[] = [];
  const a = acquireWriteLock(locks, WS, { onAcquired: () => events.push("a"), onWaiting: () => {} });
  await flush();
  const b = acquireWriteLock(locks, WS, { onAcquired: () => events.push("b"), onWaiting: () => events.push("b 等") });
  await flush();
  b.release();
  a.release();
  await flush();
  await flush();
  assert.deepEqual(events, ["a", "b 等"]);
});
