// 写入锁（架构 §5）：管理页用 Web Locks API 获取以 workspace_id 命名的锁，拿到锁才写入；
// 拿不到时只读并提示，同时排队等待：持锁的页面关闭（锁自动释放）后接手。

/** navigator.locks 中用到的部分。 */
export interface LockManagerLike {
  request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: unknown) => Promise<unknown>): Promise<unknown>;
}

export function lockName(workspaceId: string): string {
  return `xpie_workspace_${workspaceId}`;
}

export type LockCallbacks = {
  /** 拿到锁：可以写入。 */
  onAcquired(): void;
  /** 锁被另一个管理页持有：只读，等待。 */
  onWaiting(): void;
};

export type WriteLock = {
  /** 放弃锁或放弃等待（切换工作空间时）。 */
  release(): void;
  isHeld(): boolean;
};

export function acquireWriteLock(locks: LockManagerLike, workspaceId: string, callbacks: LockCallbacks): WriteLock {
  const name = lockName(workspaceId);
  let held = false;
  let released = false;
  let releaseHeld: () => void = () => {};
  const abort = new AbortController();
  const holdUntilReleased = async (): Promise<void> => {
    if (released) return;
    held = true;
    callbacks.onAcquired();
    await new Promise<void>((resolve) => {
      releaseHeld = resolve;
    });
    held = false;
  };

  void locks
    .request(name, { ifAvailable: true }, async (lock) => {
      if (lock !== null) return holdUntilReleased();
      if (released) return;
      callbacks.onWaiting();
      // 在回调外排队等待，避免嵌套请求同名锁。
      queueMicrotask(() => {
        if (released) return;
        locks.request(name, { signal: abort.signal }, async () => holdUntilReleased()).catch(() => {});
      });
    })
    .catch(() => {});

  return {
    release: () => {
      released = true;
      abort.abort();
      releaseHeld();
    },
    isHeld: () => held,
  };
}
