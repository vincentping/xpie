// 用户缓存（架构 §5a“被动采集”）：report_capture 中的用户，由 Service Worker 写进扩展源 IndexedDB，与帖子缓存排在同一个串行队列。
// 用来由主页网址中的 handle 查 rest_id，以及显示名称。只是缓存，可以随时清空。

import type { XUser } from "../x/timeline.ts";

export const MAX_USER_CACHE = 5000;

export type UserCacheEntry = {
  rest_id: string;
  handle: string | null;
  name: string | null;
  /** 最近一次看到的时间（毫秒），淘汰按它。 */
  seen_at: number;
  /** 小写的 handle，供索引查找；没有 handle 时没有这个字段。 */
  handle_key?: string;
};

export interface UserCacheStore {
  getMany(ids: readonly string[]): Promise<UserCacheEntry[]>;
  /** handle_key 等于 key 的全部条目：handle 会换人用，可能有几条。 */
  withHandle(key: string): Promise<UserCacheEntry[]>;
  all(): Promise<UserCacheEntry[]>;
  putMany(entries: UserCacheEntry[]): Promise<void>;
  count(): Promise<number>;
  /** 删除 seen_at 最小的 n 条。 */
  deleteOldest(n: number): Promise<void>;
}

export function memoryUserCache(): UserCacheStore & { map: Map<string, UserCacheEntry> } {
  const map = new Map<string, UserCacheEntry>();
  return {
    map,
    getMany: async (ids) => ids.flatMap((id) => map.get(id) ?? []),
    withHandle: async (key) => [...map.values()].filter((u) => u.handle_key === key),
    all: async () => [...map.values()],
    putMany: async (entries) => entries.forEach((e) => map.set(e.rest_id, structuredClone(e))),
    count: async () => map.size,
    deleteOldest: async (n) => {
      for (const e of [...map.values()].sort((a, b) => a.seen_at - b.seen_at).slice(0, n)) map.delete(e.rest_id);
    },
  };
}

/** 写进缓存，然后按上限淘汰。这次没有 handle、名称时保留已有的。 */
export async function addToUserCache(store: UserCacheStore, users: readonly XUser[], now: number, max = MAX_USER_CACHE): Promise<void> {
  if (users.length === 0) return;
  const old = new Map((await store.getMany(users.map((u) => u.rest_id))).map((u) => [u.rest_id, u]));
  await store.putMany(
    users.map(({ rest_id, handle, name }) => {
      const known = handle ?? old.get(rest_id)?.handle ?? null;
      return { rest_id, handle: known, name: name ?? old.get(rest_id)?.name ?? null, seen_at: now, ...(known === null ? {} : { handle_key: known.toLowerCase() }) };
    }),
  );
  const count = await store.count();
  if (count > max) await store.deleteOldest(count - max);
}

/** 按 handle 查用户，不分大小写；有几条时取最近看到的。 */
export async function findByHandle(store: UserCacheStore, handle: string): Promise<UserCacheEntry | null> {
  const found = await store.withHandle(handle.toLowerCase());
  return found.reduce<UserCacheEntry | null>((best, u) => (best === null || u.seen_at > best.seen_at ? u : best), null);
}
