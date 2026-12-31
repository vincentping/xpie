// 浏览器写入中断时留下的 .crswap（契约 §4a）。
// trackWrites 包住工作空间根目录：之后经它打开的每个写入流（文本、JSONL 追加、媒体下载）都先记下路径，关闭或中止后删去；
// 拿到写入锁后按留下的记录清理（host.ts），不扫描整个工作空间，也不删扩展没写过的文件的 .crswap。

import { isNotFound, type WsDirHandle, type WsFileHandle, type WsWritable } from "./fs_types.ts";

/** “正在写的文件”的记录，按工作空间保存；管理页用 IndexedDB 实现，测试用内存。 */
export interface WritingStore {
  list(): Promise<string[]>;
  add(path: string): Promise<void>;
  remove(paths: readonly string[]): Promise<void>;
}

export function memoryWritingStore(): WritingStore & { set: Set<string> } {
  const set = new Set<string>();
  return {
    set,
    list: async () => [...set],
    add: async (path) => void set.add(path),
    remove: async (paths) => paths.forEach((p) => set.delete(p)),
  };
}

/** 删除 paths 中各文件对应的临时文件（`<文件名>.crswap`、`<文件名>.<数字>.crswap`），返回删掉的路径；目录不存在时跳过。一个失败不影响其他。 */
export async function cleanSwapFiles(root: WsDirHandle, paths: readonly string[], onError: (path: string, error: unknown) => void = () => {}): Promise<string[]> {
  const byDir = new Map<string, Set<string>>();
  for (const path of paths) {
    const at = path.lastIndexOf("/");
    const dir = path.slice(0, Math.max(at, 0));
    byDir.set(dir, (byDir.get(dir) ?? new Set()).add(path.slice(at + 1)));
  }
  const removed: string[] = [];
  for (const [dirPath, names] of byDir) {
    const prefix = dirPath === "" ? "" : `${dirPath}/`;
    try {
      let dir = root;
      for (const name of dirPath === "" ? [] : dirPath.split("/")) dir = await dir.getDirectoryHandle(name);
      const swaps: string[] = [];
      for await (const name of dir.keys()) {
        const target = /^(.+?)(?:\.\d+)?\.crswap$/.exec(name)?.[1];
        if (target !== undefined && names.has(target)) swaps.push(name);
      }
      for (const name of swaps) {
        try {
          await dir.removeEntry(name);
          removed.push(prefix + name);
        } catch (error) {
          if (!isNotFound(error)) onError(prefix + name.replace(/(?:\.\d+)?\.crswap$/, ""), error);
        }
      }
    } catch (error) {
      if (!isNotFound(error)) for (const name of names) onError(prefix + name, error);
    }
  }
  return removed;
}

/** 本页的写入记录。active 是此刻真正打开着的写入流：清理时跳过它们。 */
export type WriteTracker = {
  readonly active: ReadonlyMap<string, number>;
  track(root: WsDirHandle): WsDirHandle;
  /** 上次留下的：在记录里、但本页没有打开着。 */
  leftovers(): Promise<string[]>;
};

export function createWriteTracker(store: WritingStore): WriteTracker {
  const active = new Map<string, number>();

  // 记录只为清理服务：记不下来不影响写入。
  const begin = async (path: string): Promise<void> => {
    active.set(path, (active.get(path) ?? 0) + 1);
    await store.add(path).catch(() => {});
  };
  /** clean：没有留下临时文件，可以删去记录；否则留着，下次拿到写入锁时清理。 */
  const end = async (path: string, clean: boolean): Promise<void> => {
    const left = (active.get(path) ?? 1) - 1;
    if (left > 0) active.set(path, left);
    else active.delete(path);
    if (clean && left <= 0) await store.remove([path]).catch(() => {});
  };

  const trackWritable = (writable: WsWritable, path: string): WsWritable => {
    let done = false;
    const finish = async (action: () => Promise<void>): Promise<void> => {
      try {
        await action();
      } catch (error) {
        if (!done) {
          done = true;
          await end(path, false);
        }
        throw error;
      }
      if (done) return;
      done = true;
      await end(path, true);
    };
    return {
      write: (data) => writable.write(data),
      seek: (position) => writable.seek(position),
      close: () => finish(() => writable.close()),
      abort: () => finish(() => writable.abort()),
    };
  };

  const trackFile = (handle: WsFileHandle, path: string): WsFileHandle => ({
    kind: "file",
    name: handle.name,
    getFile: () => handle.getFile(),
    createWritable: async (options) => {
      await begin(path);
      try {
        return trackWritable(await handle.createWritable(options), path);
      } catch (error) {
        await end(path, true);
        throw error;
      }
    },
  });

  const trackDir = (dir: WsDirHandle, prefix: string): WsDirHandle => ({
    kind: "directory",
    name: dir.name,
    getDirectoryHandle: async (name, options) => trackDir(await dir.getDirectoryHandle(name, options), `${prefix}${name}/`),
    getFileHandle: async (name, options) => trackFile(await dir.getFileHandle(name, options), prefix + name),
    removeEntry: (name, options) => dir.removeEntry(name, options),
    keys: () => dir.keys(),
  });

  return {
    active,
    track: (root) => trackDir(root, ""),
    leftovers: async () => (await store.list()).filter((path) => !active.has(path)),
  };
}
