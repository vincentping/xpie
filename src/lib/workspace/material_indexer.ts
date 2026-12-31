// 维护素材索引：平时只更新变化的那几条；打开边栏时核对目录名；没有索引、格式变了或用户要求时才完整重建。
// 读工作空间分批进行（batches.ts），不挡收藏。索引的每次更新都排在 indexing 队列里，先读文件再更新，后发生的写入总是最后生效。

import { inBatches, type BatchDeps } from "./batches.ts";
import type { PermissionedDirHandle } from "./fs_types.ts";
import { INDEX_FORMAT, indexOf, patchIndex, type IndexHead, type MaterialIndex, type MaterialIndexStore } from "./material_index.ts";
import { listMaterialIds, scanMaterial, type MaterialEntry, type ScannedMaterial } from "./material_scan.ts";
import { createSerial } from "./write_queue.ts";
import { MAX_PANEL_IDS, type PanelMessage } from "../messaging/panel_channel.ts";

/** 第一次重建（没有旧索引可看）时，隔多久把已读出的部分显示一次（毫秒）。 */
const PARTIAL_MS = 1000;

export type IndexerWorkspace = { handle: PermissionedDirHandle; workspace_id: string };

export type IndexerDeps<W extends IndexerWorkspace> = {
  store: MaterialIndexStore;
  serial: BatchDeps["serial"];
  clock(): number;
  now(): Date;
  current(): W | null;
  /** 同一个 workspace_id 已经换成了另一个文件夹：从旧文件夹读到的不再放进索引。 */
  outdated(ws: W): boolean;
  /** 本页负责写入：只有它更新 IndexedDB 中的索引、重建。 */
  writer(): boolean;
  /** 环境没有问题（授权、文件夹）；有问题时由 host 暂停。 */
  environmentOk(ws: W): Promise<boolean>;
  get(): MaterialIndex | null;
  set(patch: { index?: MaterialIndex | null; rebuilding?: { done: number; total: number } | null }): void;
  post(message: PanelMessage): void;
  onRebuilt(index: MaterialIndex): void;
  onError(error: unknown): void;
};

export function createMaterialIndexer<W extends IndexerWorkspace>(deps: IndexerDeps<W>) {
  const { store } = deps;
  const indexing = createSerial();
  type Rebuild = { ws: W; /** 重建期间另外更新过的素材：以它为准。 */ newer: Map<string, ScannedMaterial>; done: Promise<boolean> };
  let rebuild: Rebuild | null = null;
  /** 每条素材的写入序号，写之前、写完各加一：从开始读到更新索引之间写过的，不去掉“要重新读”的标记。 */
  const writes = new Map<string, number>();
  /** 正在写的素材：这时读到的可能是旧内容，也不去掉标记。 */
  const writing = new Set<string>();
  const bump = (id: string): void => void writes.set(id, (writes.get(id) ?? 0) + 1);

  const isCurrent = (workspaceId: string): boolean => deps.current()?.workspace_id === workspaceId;
  const batchDeps = (ws: W): BatchDeps => ({
    serial: deps.serial,
    clock: deps.clock,
    proceed: () => deps.current() === ws,
    valid: () => deps.environmentOk(ws),
  });
  const headOf = ({ materials: _materials, ...head }: MaterialIndex): IndexHead => head;
  const post = (workspace_id: string, ids: string[]): void =>
    deps.post(ids.length > MAX_PANEL_IDS ? { workspace_id, kind: "index", post_ids: [] } : { workspace_id, kind: "materials", post_ids: ids });

  /** 把读到的结果放进索引（在 indexing 队列中）。written：读之前各素材的写入序号。 */
  async function apply(ws: W, found: ReadonlyMap<string, ScannedMaterial>, written: ReadonlyMap<string, number | undefined>): Promise<void> {
    if (found.size === 0 || !isCurrent(ws.workspace_id) || deps.outdated(ws)) return;
    const running = rebuild;
    const partial = running !== null && running.ws.workspace_id === ws.workspace_id;
    if (partial) for (const [id, result] of found) running.newer.set(id, result);
    const index = deps.get();
    if (index === null || index.workspace_id !== ws.workspace_id) return; // 正在重建的会用上 newer；没有索引时稍后重建
    const next = patchIndex(index, found);
    deps.set({ index: next });
    if (!deps.writer()) return;
    const ids = [...found.keys()];
    const put = [...found.values()].flatMap((r) => (r.kind === "material" ? [r.entry] : []));
    const kept = new Set(put.map((m) => m.post_id));
    await store.patch(ws.workspace_id, {
      put,
      remove: ids.filter((id) => !kept.has(id)),
      // 只显示了一部分的索引（rebuilt_at 为空）不完整，不能写成“有索引”。
      head: next.rebuilt_at === "" ? null : headOf(next),
      fresh: ids.filter((id) => !writing.has(id) && writes.get(id) === written.get(id)),
    });
    post(ws.workspace_id, ids);
  }

  /** 读一条；出错时为 null（保留原来的）。文件夹不见了时读到的“没有”不算数。 */
  const readOne = (ws: W, id: string): Promise<ScannedMaterial | null> => scanMaterial(ws.handle, id).catch(() => null);

  /** 重新读一条素材（写入之后）。 */
  function refresh(ws: W, postId: string): Promise<void> {
    return indexing(async () => {
      const written = new Map([[postId, writes.get(postId)]]);
      const found = await readOne(ws, postId);
      if (found === null || (found.kind === "none" && !(await deps.environmentOk(ws)))) return;
      await apply(ws, new Map([[postId, found]]), written);
    });
  }

  /** 分批重新读这些素材。返回是否全部读完。 */
  async function reread(ws: W, ids: readonly string[]): Promise<boolean> {
    return inBatches(
      ids,
      batchDeps(ws),
      async (id) => ({ written: writes.get(id), found: await readOne(ws, id) }),
      (results) => {
        const found = new Map(results.flatMap(([id, r]) => (r.found === null ? [] : [[id, r.found] as const])));
        return indexing(() => apply(ws, found, new Map(results.map(([id, r]) => [id, r.written]))));
      },
    );
  }

  async function runRebuild(job: Rebuild): Promise<boolean> {
    const { ws, newer } = job;
    const old = deps.get();
    const previous = old !== null && old.workspace_id === ws.workspace_id && old.rebuilt_at !== "" ? old : null;
    const started = deps.clock();
    const ids = await listMaterialIds(ws.handle);
    // 文件夹不见了时列出来是空的，不能拿来替换索引。
    if (!(await deps.environmentOk(ws))) return false;
    const found = new Map<string, ScannedMaterial>();
    const before = new Map(previous?.materials.map((m) => [m.post_id, m]));
    const build = (rebuiltAt: string): MaterialIndex => {
      const head: IndexHead = { workspace_id: ws.workspace_id, format: INDEX_FORMAT, incomplete: [], errors: [], rebuilt_at: rebuiltAt, rebuild_ms: Math.round(deps.clock() - started) };
      const materials: MaterialEntry[] = [];
      for (const [post_id, r] of new Map([...found, ...newer])) {
        if (r.kind === "material") materials.push(r.entry);
        else if (r.kind === "incomplete") head.incomplete.push(post_id);
        else if (r.kind === "error") head.errors.push({ post_id, reason: r.reason });
      }
      return indexOf(head, materials);
    };
    deps.set({ rebuilding: { done: 0, total: ids.length } });
    let shownAt = Number.NEGATIVE_INFINITY;
    const complete = await inBatches(
      ids,
      batchDeps(ws),
      // 一个文件读不出来（被别的程序占用）：原来有的保留，否则列为错误，不影响其他素材。
      (id) => scanMaterial(ws.handle, id).catch((error: unknown): ScannedMaterial => {
        const entry = before.get(id);
        return entry === undefined ? { kind: "error", reason: `读不出来：${String(error)}` } : { kind: "material", entry };
      }),
      (results, done) => {
        for (const [id, result] of results) found.set(id, result);
        const show = previous === null && done < ids.length && deps.clock() - shownAt >= PARTIAL_MS;
        if (show) shownAt = deps.clock();
        deps.set({ rebuilding: { done, total: ids.length }, ...(show ? { index: build("") } : {}) });
      },
    );
    if (!complete) return false;
    return indexing(async () => {
      if (deps.current() !== ws) return false;
      const index = build(deps.now().toISOString());
      // 从这里起新的写入直接更新这份索引。
      rebuild = null;
      deps.set({ index, rebuilding: null });
      await store.replace(index);
      deps.post({ workspace_id: ws.workspace_id, kind: "index", post_ids: [] });
      deps.onRebuilt(index);
      return true;
    });
  }

  /** 从工作空间完整重建。正在重建时等它，不重新开始。返回有没有建成；没建成时原来的索引不变。 */
  function rebuildIndex(): Promise<boolean> {
    const ws = deps.current();
    if (ws === null || !deps.writer()) return Promise.resolve(false);
    if (rebuild !== null && rebuild.ws === ws) return rebuild.done;
    const job: Rebuild = { ws, newer: new Map(), done: Promise.resolve(false) };
    rebuild = job;
    job.done = runRebuild(job)
      .catch((error: unknown) => {
        deps.onError(error);
        return false;
      })
      .then((ok) => {
        if (rebuild === job) rebuild = null;
        // 没建成：只显示了一部分的索引去掉，下次重新建。
        if (!ok && deps.current() === ws) deps.set({ rebuilding: null, ...(deps.get()?.rebuilt_at === "" ? { index: null } : {}) });
        return ok;
      });
    return job.done;
  }

  /** 拿到写入锁后：有索引就核对目录名，只读多出的、不见的、上次没更新完的；没有就重建。 */
  async function check(): Promise<void> {
    const ws = deps.current();
    if (ws === null || !deps.writer()) return;
    if (rebuild !== null && rebuild.ws === ws) return void (await rebuild.done);
    let stale: string[] = [];
    const loaded = await indexing(async () => {
      // 以 IndexedDB 为准：等锁期间可能是另一个窗口在更新。
      const index = await store.load(ws.workspace_id);
      if (index === undefined || deps.current() !== ws) return false;
      stale = await store.stale(ws.workspace_id);
      deps.set({ index });
      return true;
    }).catch((error: unknown) => {
      deps.onError(error);
      return false;
    });
    if (deps.current() !== ws) return;
    if (!loaded) return void (await rebuildIndex());
    const names = new Set(await listMaterialIds(ws.handle));
    // 文件夹不见了时每条都像是“不见了”。
    if (!(await deps.environmentOk(ws))) return;
    const index = deps.get();
    if (index === null) return;
    const known = new Set(index.materials.map((m) => m.post_id));
    const ids = new Set([...[...names].filter((id) => !known.has(id)), ...[...known].filter((id) => !names.has(id)), ...stale, ...index.incomplete, ...index.errors.map((e) => e.post_id)]);
    await reread(ws, [...ids]);
  }

  return {
    refresh,
    reread,
    rebuildIndex,
    /** 核对索引；读不出来时只记下，不影响之后的下载与扫描。 */
    check: () => check().catch(deps.onError),

    /**
     * 写一条素材的文件（在写入队列中，同一条不会同时写两次）。写之前先记下“要重新读”：
     * 写完、索引还没更新时关闭边栏，下次打开会重新读这条。记不下来不影响写入。
     */
    async write<T>(ws: W, postId: string, job: () => Promise<T>): Promise<T> {
      writing.add(postId);
      bump(postId);
      try {
        await store.markStale(ws.workspace_id, postId).catch(() => {});
        return await job();
      } finally {
        bump(postId);
        writing.delete(postId);
      }
    },

    /** 只读的边栏：另一个窗口更新了索引，按 IndexedDB 更新本页的。 */
    onPeer(message: PanelMessage): Promise<void> {
      return indexing(async () => {
        if (!isCurrent(message.workspace_id) || deps.writer()) return;
        const index = deps.get();
        if (message.kind === "index" || index === null) {
          const loaded = await store.load(message.workspace_id);
          if (isCurrent(message.workspace_id) && !deps.writer()) deps.set({ index: loaded ?? null });
          return;
        }
        const { head, entries } = await store.read(message.workspace_id, message.post_ids);
        const latest = deps.get();
        if (latest === null || !isCurrent(message.workspace_id) || deps.writer()) return;
        const found = new Map<string, ScannedMaterial>(message.post_ids.map((id) => [id, { kind: "none" }]));
        for (const entry of entries) found.set(entry.post_id, { kind: "material", entry });
        deps.set({ index: { ...patchIndex(latest, found), ...(head ?? {}) } });
      });
    },

    /** 清空索引（调试）。 */
    clear(ws: W): Promise<void> {
      return indexing(async () => {
        await store.delete(ws.workspace_id);
        deps.set({ index: null });
        deps.post({ workspace_id: ws.workspace_id, kind: "index", post_ids: [] });
      });
    },
  };
}
