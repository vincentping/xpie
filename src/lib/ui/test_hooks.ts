// 测试构建的入口：管理页在 globalThis.xpieTest 上提供端到端测试要用的函数。
// 只在 __XPIE_TEST__ 为 true 时由 manager.ts 安装；产品构建中这个模块被 esbuild 去掉
// （tests/acceptance/test_build_isolation.test.ts）。函数名与行为以 tests/e2e/material_loop.spec.ts 开头的说明为准。

import type { Host } from "../workspace/host.ts";
import type { PermissionedDirHandle } from "../workspace/fs_types.ts";
import { closeDb, idbQueue } from "../store/idb.ts";

type Dir = FileSystemDirectoryHandle;

async function fileAt(root: PermissionedDirHandle | null, path: string): Promise<File | null> {
  if (root === null) return null;
  const segments = path.split("/").filter((s) => s !== "");
  if (segments.length === 0 || segments.some((s) => s === "." || s === "..")) return null;
  try {
    let dir = root as unknown as Dir;
    for (const name of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(name);
    return await (await dir.getFileHandle(segments[segments.length - 1]!)).getFile();
  } catch {
    return null;
  }
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    // 其他页面（Service Worker）的连接收到 versionchange 后关闭（idb.ts），删除随后完成。
  });
}

export function installTestHooks(target: Record<string, unknown>, host: Host): void {
  target.xpieTest = {
    /** 用 OPFS 下名为 name 的子目录作为工作空间，走与“选择文件夹”相同的后续流程。 */
    async useOpfsWorkspace(name: string): Promise<void> {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(name, { create: true });
      await host.choose(dir as unknown as PermissionedDirHandle);
    },
    setPauseBeforeAck(on: boolean): void {
      host.setPauseBeforeAck(on);
    },
    async readFile(path: string): Promise<string | null> {
      return (await (await fileAt(host.rootHandle(), path))?.text()) ?? null;
    },
    async fileSize(path: string): Promise<number | null> {
      return (await fileAt(host.rootHandle(), path))?.size ?? null;
    },
    /** 模拟浏览器数据丢失：删除扩展源的全部 IndexedDB；不碰 OPFS 中的工作空间。 */
    async wipeExtensionData(): Promise<void> {
      host.stopDownloads();
      await closeDb();
      for (const db of await indexedDB.databases()) if (db.name !== undefined) await deleteDatabase(db.name);
    },
    async materialCount(): Promise<number> {
      return host.state.materials.index?.materials.length ?? 0;
    },
    async queueLength(): Promise<number> {
      return (await idbQueue.list()).length;
    },
  };
}
