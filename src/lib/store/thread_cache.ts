// 串推缓存：一串中各条的先后、后面还有没有。只有 ID，内容在帖子缓存中（post_cache.ts）。
// 以会话 ID（即第一条的帖子 ID）为键。X 分几次给出一串，每次的响应都并进来。
// Service Worker 存在扩展源 IndexedDB 中，保存整串时用；内容脚本在内存中另有一份（createRecentThreads），决定按钮。

import type { SelfThread, XPost } from "../x/timeline.ts";

export const MAX_THREAD_CACHE = 500;
/** 一串最多记的回复数：热门会话里读者回复自己的也在内，不能无限增长。多出的不记，这一串就按没有存齐处理。 */
export const MAX_THREAD_REPLIES = 2000;

export type ThreadEntry = {
  conversation_id: string;
  /** 作者对自己的回复：[帖子, 它回复的帖子]。 */
  replies: Array<[string, string]>;
  /** 在 SelfThread 模块中出现过的。 */
  shown: string[];
  /** X 表明后面没有了的那一条；不知道时为 null。 */
  tail: string | null;
  /** 最近一次看到的时间（毫秒），淘汰按它。 */
  seen_at: number;
};

export interface ThreadCacheStore {
  get(conversationId: string): Promise<ThreadEntry | undefined>;
  put(entry: ThreadEntry): Promise<void>;
  count(): Promise<number>;
  /** 删除 seen_at 最小的 n 条。 */
  deleteOldest(n: number): Promise<void>;
  clear(): Promise<void>;
}

export function memoryThreadCache(): ThreadCacheStore {
  const map = new Map<string, ThreadEntry>();
  return {
    get: async (id) => structuredClone(map.get(id)),
    put: async (entry) => void map.set(entry.conversation_id, structuredClone(entry)),
    count: async () => map.size,
    deleteOldest: async (n) => {
      const oldest = [...map.values()].sort((a, b) => a.seen_at - b.seen_at).slice(0, Math.max(0, n));
      for (const e of oldest) map.delete(e.conversation_id);
    },
    clear: async () => map.clear(),
  };
}

type Seen = { replies: Array<[string, string]>; threads: SelfThread[] };

/** 一次响应中的串推信息，按会话分开。从中间一条打开时前面各条不在模块里，所以回复关系从所有帖子收集。 */
function byConversation(posts: readonly XPost[], threads: readonly SelfThread[]): Map<string, Seen> {
  const found = new Map<string, Seen>();
  const of = (id: string): Seen => found.get(id) ?? found.set(id, { replies: [], threads: [] }).get(id)!;
  for (const p of posts) {
    if (p.conversation_id === null || p.in_reply_to_post_id === null || p.author_id === null || p.in_reply_to_user_id !== p.author_id) continue;
    of(p.conversation_id).replies.push([p.id, p.in_reply_to_post_id]);
  }
  for (const t of threads) of(t.conversation_id).threads.push(t);
  return found;
}

function merge(old: ThreadEntry | undefined, id: string, seen: Seen, now: number): ThreadEntry {
  const replies = new Map([...(old?.replies ?? []), ...seen.replies]);
  const shown = new Set([...(old?.shown ?? []), ...seen.threads.flatMap((t) => t.post_ids)]);
  let tail = old?.tail ?? null;
  // 后来又带着“后面还有”出现：以前的结论作废。
  for (const t of seen.threads) tail = t.more ? null : (t.post_ids.at(-1) ?? null);
  return { conversation_id: id, replies: [...replies].slice(0, MAX_THREAD_REPLIES), shown: [...shown].slice(0, MAX_THREAD_REPLIES), tail, seen_at: now };
}

/** 一次 report_capture 的帖子与串推并进缓存，然后按上限淘汰。调用方须串行调用。 */
export async function addToThreadCache(store: ThreadCacheStore, posts: readonly XPost[], threads: readonly SelfThread[], now: number, max = MAX_THREAD_CACHE): Promise<void> {
  const found = byConversation(posts, threads);
  if (found.size === 0) return;
  for (const [id, seen] of found) await store.put(merge(await store.get(id), id, seen, now));
  const count = await store.count();
  if (count > max) await store.deleteOldest(count - max);
}

/** 帖子 ID 按数值比较（ID 随时间增大）。 */
const earlier = (a: string, b: string): number => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

/**
 * 从第一条起逐条往下连（含第一条）。同一条下面有几个作者自己的回复时，取在 SelfThread 模块中的；都在或都不在时取较早的。
 * complete：连到的最后一条就是 X 表明后面没有了的那一条。没见过模块、中间缺一条，都是 false。
 */
export function threadChain(entry: ThreadEntry): { post_ids: string[]; complete: boolean } {
  const next = new Map<string, string[]>();
  for (const [id, parent] of entry.replies) (next.get(parent) ?? next.set(parent, []).get(parent)!).push(id);
  const shown = new Set(entry.shown);
  const chain = new Set([entry.conversation_id]);
  for (let last = entry.conversation_id; ; ) {
    // 已经在串里的不再连：伪造的数据可能首尾相接。
    const children = (next.get(last) ?? []).filter((id) => !chain.has(id));
    const candidates = children.some((id) => shown.has(id)) ? children.filter((id) => shown.has(id)) : children;
    if (candidates.length === 0) return { post_ids: [...chain], complete: last !== entry.conversation_id && last === entry.tail };
    last = candidates.reduce((a, b) => (earlier(b, a) < 0 ? b : a));
    chain.add(last);
  }
}

/** 内容脚本内存中的串推：这个网页读到了哪些。刷新即清空。 */
export function createRecentThreads(max = MAX_THREAD_CACHE) {
  const map = new Map<string, ThreadEntry>();
  return {
    add(posts: readonly XPost[], threads: readonly SelfThread[]): void {
      for (const [id, seen] of byConversation(posts, threads)) {
        const entry = merge(map.get(id), id, seen, 0);
        map.delete(id); // 重新插入到末尾：最旧的在前
        map.set(id, entry);
      }
      while (map.size > max) map.delete(map.keys().next().value as string);
    },
    /** postId 是一串的第一条、且读到了至少两条时：后面还有没有。其他情况为 null。 */
    state(postId: string): "more" | "complete" | null {
      const entry = map.get(postId);
      if (entry === undefined) return null;
      const { post_ids, complete } = threadChain(entry);
      return post_ids.length < 2 ? null : complete ? "complete" : "more";
    },
  };
}
