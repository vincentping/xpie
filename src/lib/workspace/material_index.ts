// 素材索引：按条存在扩展源 IndexedDB，随时可以丢弃、从工作空间重建。
// 这里是格式、存储接口与纯函数；什么时候读、什么时候重建见 material_indexer.ts。

import { sortMaterials, type MaterialEntry, type ScannedMaterial } from "./material_scan.ts";

/** 索引的格式版本：条目的字段变化时加一，旧的索引会重建。 */
export const INDEX_FORMAT = 6;

/** 索引中除素材以外的部分。没有它，或 format 不是现在的版本：当作没有索引。 */
export type IndexHead = {
  workspace_id: string;
  format: number;
  /** 只有 note.json 的目录。 */
  incomplete: string[];
  errors: Array<{ post_id: string; reason: string }>;
  rebuilt_at: string;
  /** 上次完整重建的耗时（毫秒）。 */
  rebuild_ms: number;
};
export type MaterialIndex = IndexHead & { materials: MaterialEntry[] };

export type IndexPatch = {
  put: MaterialEntry[];
  remove: string[];
  /** null：不改（还没有完整的索引时）。 */
  head: IndexHead | null;
  /** 已经按文件更新过、不再需要重新读的素材。 */
  fresh: string[];
};

export type MaterialIndexStore = {
  /** 没有索引或格式不是现在的版本时为 undefined。 */
  load(workspaceId: string): Promise<MaterialIndex | undefined>;
  /** 只读要查的几条；没有的不在结果里。 */
  read(workspaceId: string, postIds: readonly string[]): Promise<{ head: IndexHead | null; entries: MaterialEntry[] }>;
  /** 整份换掉。“要重新读”的标记不动：重建期间可能又写过。 */
  replace(index: MaterialIndex): Promise<void>;
  patch(workspaceId: string, patch: IndexPatch): Promise<void>;
  /** 写文件之前记下：写完、索引还没更新时关闭边栏，下次打开重新读这些素材。 */
  markStale(workspaceId: string, postId: string): Promise<void>;
  stale(workspaceId: string): Promise<string[]>;
  delete(workspaceId: string): Promise<void>;
};

export function memoryMaterialIndexStore(): MaterialIndexStore {
  const heads = new Map<string, IndexHead>();
  const entries = new Map<string, Map<string, MaterialEntry>>();
  const marks = new Map<string, Set<string>>();
  const of = (id: string): Map<string, MaterialEntry> => entries.get(id) ?? entries.set(id, new Map()).get(id)!;
  return {
    load: async (id) => {
      const head = heads.get(id);
      return head?.format === INDEX_FORMAT ? structuredClone(indexOf(head, [...of(id).values()])) : undefined;
    },
    read: async (id, postIds) => structuredClone({ head: heads.get(id) ?? null, entries: postIds.flatMap((p) => of(id).get(p) ?? []) }),
    replace: async (index) => {
      const { materials, ...head } = structuredClone(index);
      heads.set(index.workspace_id, head);
      entries.set(index.workspace_id, new Map(materials.map((m) => [m.post_id, m])));
    },
    patch: async (id, patch) => {
      for (const m of patch.put) of(id).set(m.post_id, structuredClone(m));
      for (const p of patch.remove) of(id).delete(p);
      if (patch.head !== null) heads.set(id, structuredClone(patch.head));
      for (const p of patch.fresh) marks.get(id)?.delete(p);
    },
    markStale: async (id, postId) => void (marks.get(id) ?? marks.set(id, new Set()).get(id)!).add(postId),
    stale: async (id) => [...(marks.get(id) ?? [])],
    delete: async (id) => {
      heads.delete(id);
      entries.delete(id);
      marks.delete(id);
    },
  };
}

export function indexOf(head: IndexHead, materials: MaterialEntry[]): MaterialIndex {
  return { ...head, materials: sortMaterials(materials) };
}

/** 把重新读到的几条放进索引，返回新的索引，不改原来的。 */
export function patchIndex(index: MaterialIndex, found: ReadonlyMap<string, ScannedMaterial>): MaterialIndex {
  const materials = index.materials.filter((m) => !found.has(m.post_id));
  const incomplete = index.incomplete.filter((id) => !found.has(id));
  const errors = index.errors.filter((e) => !found.has(e.post_id));
  for (const [post_id, result] of found) {
    if (result.kind === "material") materials.push(result.entry);
    else if (result.kind === "incomplete") incomplete.push(post_id);
    else if (result.kind === "error") errors.push({ post_id, reason: result.reason });
  }
  return { ...index, materials: sortMaterials(materials), incomplete, errors };
}
