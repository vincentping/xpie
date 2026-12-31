// 外部改动检测（契约 §4a，尽力而为）：记录扩展自己写入的每个文件的修改时间与大小；
// 扫描时与实际文件比较，发现被修改或删除就提示，不自动覆盖、不自动修复。

import { fileIfExists, type WsDirHandle, type WsFile } from "./fs_types.ts";

export type Stamp = { lastModified: number; size: number };

/** 按工作空间保存的记录；管理页用 IndexedDB 实现，测试用内存。键是用 / 连接的路径。 */
export interface StampStore {
  get(path: string): Promise<Stamp | undefined>;
  set(path: string, stamp: Stamp): Promise<void>;
  delete(path: string): Promise<void>;
  all(): Promise<Map<string, Stamp>>;
  clear(): Promise<void>;
}

export function memoryStampStore(): StampStore & { map: Map<string, Stamp> } {
  const map = new Map<string, Stamp>();
  return {
    map,
    get: async (path) => map.get(path),
    set: async (path, stamp) => void map.set(path, stamp),
    delete: async (path) => void map.delete(path),
    all: async () => new Map(map),
    clear: async () => map.clear(),
  };
}

export function stampOf(file: WsFile): Stamp {
  return { lastModified: file.lastModified, size: file.size };
}

export type ExternalChange = { path: string; change: "modified" | "deleted" };

/** 与记录比较：没有记录的文件不判断（不是扩展写的，或记录已丢失）。 */
export function compareStamp(path: string, recorded: Stamp | undefined, file: WsFile | null): ExternalChange | null {
  if (recorded === undefined) return null;
  if (file === null) return { path, change: "deleted" };
  if (file.lastModified !== recorded.lastModified || file.size !== recorded.size) return { path, change: "modified" };
  return null;
}

/**
 * 检查一个文件。recorded 是分批扫描开始时读出的记录：看起来不一样时再读一次现在的记录，免得把扫描期间扩展自己的写入当成外部改动。
 * signature：改动后的样子，用来判断是不是新的改动。
 */
export async function checkFile(root: WsDirHandle, stamps: StampStore, path: string, recorded?: Stamp): Promise<{ change: ExternalChange; signature: string } | null> {
  const file = await fileIfExists(root, path.split("/"));
  if (recorded !== undefined && compareStamp(path, recorded, file) === null) return null;
  const change = compareStamp(path, await stamps.get(path), file);
  return change === null ? null : { change, signature: file === null ? "deleted" : `${file.lastModified}|${file.size}` };
}

/** 一次扫描所有记录过的文件（测试用；边栏分批扫描，见 host.ts）。 */
export async function scanExternalChanges(root: WsDirHandle, stamps: StampStore): Promise<ExternalChange[]> {
  const changes: ExternalChange[] = [];
  for (const [path, stamp] of await stamps.all()) {
    const found = await checkFile(root, stamps, path, stamp);
    if (found !== null) changes.push(found.change);
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/** 用户确认知道了：按文件现状重新记录；已删除的不再跟踪。之后扩展才会再写这个文件。 */
export async function acceptExternalChange(root: WsDirHandle, stamps: StampStore, path: string): Promise<void> {
  const file = await fileIfExists(root, path.split("/"));
  if (file === null) await stamps.delete(path);
  else await stamps.set(path, stampOf(file));
}
