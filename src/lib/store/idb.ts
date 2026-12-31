// 扩展源 IndexedDB 的薄封装（只存目录句柄、运行状态、待写队列、文件修改时间记录、帖子缓存、串推缓存、素材索引、设置缓存、诊断事件与“正在写的文件”，都能重建或丢弃）。
// Service Worker 与管理页同源，共用这一个数据库。

import type { QueuedTask, QueueStore } from "../workspace/write_queue.ts";
import type { Stamp, StampStore } from "../workspace/file_stamps.ts";
import type { PostCacheEntry, PostCacheStore } from "./post_cache.ts";
import type { ThreadCacheStore, ThreadEntry } from "./thread_cache.ts";
import type { UserCacheEntry, UserCacheStore } from "./user_cache.ts";
import type { EventStore } from "../diagnostics/diagnostic_log.ts";
import type { DiagnosticEvent } from "../diagnostics/diagnostics.ts";
import type { WritingStore } from "../workspace/swap_cleanup.ts";
import { INDEX_FORMAT, indexOf, type IndexHead, type MaterialIndexStore } from "../workspace/material_index.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";

const DB_NAME = "xpie";
/** 2：加帖子缓存 posts。3：素材索引按条存放，删除旧的整份索引。4：加用户缓存 users。5：加串推缓存 threads。 */
const DB_VERSION = 5;
const KV = "kv";
const QUEUE = "queue";
const STAMPS = "stamps";
const POSTS = "posts";
const MATERIALS = "materials";
const USERS = "users";
const THREADS = "threads";

function promisify<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

let opening: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KV)) db.createObjectStore(KV);
      if (!db.objectStoreNames.contains(QUEUE)) db.createObjectStore(QUEUE, { keyPath: "task_id" });
      if (!db.objectStoreNames.contains(STAMPS)) db.createObjectStore(STAMPS);
      if (!db.objectStoreNames.contains(POSTS)) db.createObjectStore(POSTS, { keyPath: "id" }).createIndex("seen_at", "seen_at");
      if (!db.objectStoreNames.contains(MATERIALS)) db.createObjectStore(MATERIALS);
      if (!db.objectStoreNames.contains(USERS)) {
        const users = db.createObjectStore(USERS, { keyPath: "rest_id" });
        users.createIndex("seen_at", "seen_at");
        users.createIndex("handle_key", "handle_key");
      }
      if (!db.objectStoreNames.contains(THREADS)) db.createObjectStore(THREADS, { keyPath: "conversation_id" }).createIndex("seen_at", "seen_at");
      request.transaction!.objectStore(KV).delete(IDBKeyRange.bound("material_index|", "material_index|\uffff"));
    };
    request.onsuccess = () => {
      const db = request.result;
      // 另一个页面要升级版本时让出连接（否则升级被挡住）；下次使用时重新打开。
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error);
    };
  });
  return opening;
}

/** 关闭本页的数据库连接（测试入口 wipeExtensionData 删除数据库前）。之后再用会重新打开。 */
export async function closeDb(): Promise<void> {
  const pending = opening;
  opening = null;
  if (pending !== null) (await pending.catch(() => null))?.close();
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function run<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  const tx = db.transaction(store, mode);
  const result = promisify(fn(tx.objectStore(store)));
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
  return result;
}

export function kvGet<T>(key: string): Promise<T | undefined> {
  return run(KV, "readonly", (s) => s.get(key) as IDBRequest<T | undefined>);
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  await run(KV, "readwrite", (s) => s.put(value, key));
}

export async function kvDelete(key: string): Promise<void> {
  await run(KV, "readwrite", (s) => s.delete(key));
}

/** 在同一个事务中读出、修改、写回：几个页面或几处代码同时更新同一个键时不会互相覆盖。 */
async function kvUpdate<T>(key: string, update: (value: T | undefined) => T): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(KV, "readwrite");
  const store = tx.objectStore(KV);
  const request = store.get(key) as IDBRequest<T | undefined>;
  request.onsuccess = () => store.put(update(request.result), key);
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** 诊断事件：已去掉 ID 与文件名，见 diagnostics.ts。 */
const EVENTS_KEY = "diagnostic_events";
export const idbEvents: EventStore = {
  list: async () => (await kvGet<DiagnosticEvent[]>(EVENTS_KEY)) ?? [],
  append: (event, max) => kvUpdate<DiagnosticEvent[]>(EVENTS_KEY, (events = []) => [...events, event].slice(-max)),
};

/** 某个工作空间“正在写的文件”。 */
export function idbWriting(workspaceId: string): WritingStore {
  const key = `writing_files|${workspaceId}`;
  return {
    list: async () => (await kvGet<string[]>(key)) ?? [],
    add: (path) => kvUpdate<string[]>(key, (paths = []) => (paths.includes(path) ? paths : [...paths, path])),
    remove: (gone) => kvUpdate<string[]>(key, (paths = []) => paths.filter((p) => !gone.includes(p))),
  };
}

export const idbQueue: QueueStore = {
  list: async () => (await run(QUEUE, "readonly", (s) => s.getAll() as IDBRequest<QueuedTask[]>)).sort((a, b) => a.seq - b.seq),
  get: (taskId) => run(QUEUE, "readonly", (s) => s.get(taskId) as IDBRequest<QueuedTask | undefined>),
  put: async (task) => void (await run(QUEUE, "readwrite", (s) => s.put(task))),
  delete: async (taskId) => void (await run(QUEUE, "readwrite", (s) => s.delete(taskId))),
  deleteMany: async (taskIds) => {
    const tx = (await openDb()).transaction(QUEUE, "readwrite");
    for (const id of taskIds) tx.objectStore(QUEUE).delete(id);
    await done(tx);
  },
};

/** 某个工作空间的文件修改时间记录；键为 `${workspace_id}|${path}`。 */
export function idbStamps(workspaceId: string): StampStore {
  const prefix = `${workspaceId}|`;
  return {
    get: (path) => run(STAMPS, "readonly", (s) => s.get(prefix + path) as IDBRequest<Stamp | undefined>),
    set: async (path, stamp) => void (await run(STAMPS, "readwrite", (s) => s.put(stamp, prefix + path))),
    delete: async (path) => void (await run(STAMPS, "readwrite", (s) => s.delete(prefix + path))),
    all: async () => {
      const range = IDBKeyRange.bound(prefix, prefix + "\uffff");
      const db = await openDb();
      const tx = db.transaction(STAMPS, "readonly");
      const store = tx.objectStore(STAMPS);
      const [keys, values] = await Promise.all([promisify(store.getAllKeys(range)), promisify(store.getAll(range))]);
      return new Map(keys.map((k, i) => [String(k).slice(prefix.length), values[i] as Stamp]));
    },
    clear: async () => void (await run(STAMPS, "readwrite", (s) => s.delete(IDBKeyRange.bound(prefix, prefix + "\uffff")))),
  };
}

/**
 * 素材索引：materials 中每条素材一项，键 `${workspace_id}|${post_id}`；其余部分在 kv 的 `index_head|<workspace_id>`，
 * 要重新读的素材在 `index_stale|<workspace_id>`。
 */
const headKey = (workspaceId: string): string => `index_head|${workspaceId}`;
const staleKey = (workspaceId: string): string => `index_stale|${workspaceId}`;
const materialRange = (workspaceId: string): IDBKeyRange => IDBKeyRange.bound(`${workspaceId}|`, `${workspaceId}|\uffff`);

export const idbMaterialIndex: MaterialIndexStore = {
  load: async (id) => {
    const tx = (await openDb()).transaction([KV, MATERIALS], "readonly");
    const [head, materials] = await Promise.all([
      promisify(tx.objectStore(KV).get(headKey(id)) as IDBRequest<IndexHead | undefined>),
      promisify(tx.objectStore(MATERIALS).getAll(materialRange(id)) as IDBRequest<MaterialEntry[]>),
    ]);
    return head?.format === INDEX_FORMAT ? indexOf(head, materials) : undefined;
  },
  read: async (id, postIds) => {
    const tx = (await openDb()).transaction([KV, MATERIALS], "readonly");
    const store = tx.objectStore(MATERIALS);
    const [head, ...entries] = await Promise.all([
      promisify(tx.objectStore(KV).get(headKey(id)) as IDBRequest<IndexHead | undefined>),
      ...postIds.map((p) => promisify(store.get(`${id}|${p}`) as IDBRequest<MaterialEntry | undefined>)),
    ]);
    return { head: head ?? null, entries: entries.filter((e) => e !== undefined) };
  },
  replace: async ({ materials, ...head }) => {
    const tx = (await openDb()).transaction([KV, MATERIALS], "readwrite");
    const store = tx.objectStore(MATERIALS);
    store.delete(materialRange(head.workspace_id));
    for (const m of materials) store.put(m, `${head.workspace_id}|${m.post_id}`);
    tx.objectStore(KV).put(head, headKey(head.workspace_id));
    await done(tx);
  },
  patch: async (id, { put, remove, head, fresh }) => {
    const tx = (await openDb()).transaction([KV, MATERIALS], "readwrite");
    const store = tx.objectStore(MATERIALS);
    const kv = tx.objectStore(KV);
    for (const m of put) store.put(m, `${id}|${m.post_id}`);
    for (const p of remove) store.delete(`${id}|${p}`);
    if (head !== null) kv.put(head, headKey(id));
    if (fresh.length > 0) {
      const request = kv.get(staleKey(id)) as IDBRequest<string[] | undefined>;
      request.onsuccess = () => {
        if (request.result === undefined) return;
        const gone = new Set(fresh);
        const left = request.result.filter((p) => !gone.has(p));
        if (left.length < request.result.length) kv.put(left, staleKey(id));
      };
    }
    await done(tx);
  },
  markStale: (id, postId) => kvUpdate<string[]>(staleKey(id), (ids = []) => (ids.includes(postId) ? ids : [...ids, postId])),
  stale: async (id) => (await kvGet<string[]>(staleKey(id))) ?? [],
  delete: async (id) => {
    const tx = (await openDb()).transaction([KV, MATERIALS], "readwrite");
    tx.objectStore(MATERIALS).delete(materialRange(id));
    tx.objectStore(KV).delete(headKey(id));
    tx.objectStore(KV).delete(staleKey(id));
    await done(tx);
  },
};

/** 按 seen_at 从旧到新删除 n 条（帖子缓存、串推缓存、用户缓存）。 */
async function deleteOldest(name: string, n: number): Promise<void> {
  if (n <= 0) return;
  const tx = (await openDb()).transaction(name, "readwrite");
  let left = n;
  const request = tx.objectStore(name).index("seen_at").openCursor();
  request.onsuccess = () => {
    const cursor = request.result;
    if (cursor === null || left <= 0) return;
    cursor.delete();
    left -= 1;
    cursor.continue();
  };
  await done(tx);
}

/** 用户缓存：Service Worker 写入，边栏只读。 */
export const idbUserCache: UserCacheStore = {
  getMany: async (ids) => {
    const store = (await openDb()).transaction(USERS, "readonly").objectStore(USERS);
    const found = await Promise.all(ids.map((id) => promisify(store.get(id) as IDBRequest<UserCacheEntry | undefined>)));
    return found.filter((u) => u !== undefined);
  },
  withHandle: (key) => run(USERS, "readonly", (s) => s.index("handle_key").getAll(key) as IDBRequest<UserCacheEntry[]>),
  all: () => run(USERS, "readonly", (s) => s.getAll() as IDBRequest<UserCacheEntry[]>),
  putMany: async (entries) => {
    const tx = (await openDb()).transaction(USERS, "readwrite");
    for (const entry of entries) tx.objectStore(USERS).put(entry);
    await done(tx);
  },
  count: () => run(USERS, "readonly", (s) => s.count()),
  deleteOldest: (n) => deleteOldest(USERS, n),
};

/** 帖子缓存：Service Worker 写入，管理页的调试按钮可以清空。 */
export const idbPostCache: PostCacheStore = {
  get: (id) => run(POSTS, "readonly", (s) => s.get(id) as IDBRequest<PostCacheEntry | undefined>),
  putMany: async (entries) => {
    const db = await openDb();
    const tx = db.transaction(POSTS, "readwrite");
    const store = tx.objectStore(POSTS);
    for (const entry of entries) store.put(entry);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  },
  count: () => run(POSTS, "readonly", (s) => s.count()),
  deleteOldest: (n) => deleteOldest(POSTS, n),
  clear: async () => void (await run(POSTS, "readwrite", (s) => s.clear())),
};

/** 串推缓存：只有 ID，内容在帖子缓存中。写入与清空的时机同帖子缓存。 */
export const idbThreadCache: ThreadCacheStore = {
  get: (id) => run(THREADS, "readonly", (s) => s.get(id) as IDBRequest<ThreadEntry | undefined>),
  put: async (entry) => void (await run(THREADS, "readwrite", (s) => s.put(entry))),
  count: () => run(THREADS, "readonly", (s) => s.count()),
  deleteOldest: (n) => deleteOldest(THREADS, n),
  clear: async () => void (await run(THREADS, "readwrite", (s) => s.clear())),
};
