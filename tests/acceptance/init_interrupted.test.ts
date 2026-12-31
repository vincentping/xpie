// 验收测试：初始化工作空间中断后留下的 0 字节文件（契约 §1）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../helpers/memory_fs.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { SUPPORTED_SCHEMA_VERSION } from "../../src/lib/workspace/workspace_meta.ts";
import { createHost, type HostDeps } from "../../src/lib/workspace/host.ts";
import { memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import type { LockManagerLike } from "../../src/lib/workspace/write_lock.ts";
import type { PermissionedDirHandle } from "../../src/lib/workspace/fs_types.ts";

class TestDir extends MemoryDir {
  async queryPermission(): Promise<PermissionState> {
    return "granted";
  }
  async requestPermission(): Promise<PermissionState> {
    return "granted";
  }
}

const locks: LockManagerLike = { request: (name, _options, callback) => Promise.resolve(callback({ name })) };

/** 选择 root；asked：是否询问过“文件夹不是空的”，一律回答取消。 */
async function choose(root: TestDir): Promise<{ selected: boolean; asked: boolean }> {
  const kv = new Map<string, unknown>();
  let asked = false;
  const host = createHost({
    kv: { get: async (k: string) => kv.get(k), set: async (k: string, v: unknown) => void kv.set(k, v) },
    queue: memoryQueueStore(),
    stamps: () => memoryStampStore(),
    locks,
    newId: () => crypto.randomUUID(),
    now: () => new Date("2026-12-20T08:00:00.000Z"),
    confirm: () => {
      asked = true;
      return false;
    },
    notifySaved: () => {},
    onChange: () => {},
    userAgent: "test",
    pageId: "test",
  } as unknown as HostDeps);
  await host.choose(root as unknown as PermissionedDirHandle);
  return { selected: host.state.workspace !== null, asked };
}

const empty = (root: TestDir, name: string) => root.getFileHandle(name, { create: true });

test("只有 0 字节的 README.md：当作空文件夹，不询问，重新写入两个文件", async () => {
  const root = new TestDir("ws");
  await empty(root, "README.md");
  const result = await choose(root);
  assert.equal(result.selected, true);
  assert.equal(result.asked, false);
  assert.ok(root.file("README.md")!.content.length > 0);
  assert.equal(JSON.parse(root.file("workspace.json")!.content).schema_version, SUPPORTED_SCHEMA_VERSION);
});

test("README.md 与 0 字节的 workspace.json：当作没有初始化完，不询问，继续初始化", async () => {
  const root = new TestDir("ws");
  await empty(root, "README.md");
  root.file("README.md")!.externalEdit("# 已写好的说明\n");
  await empty(root, "workspace.json");
  const result = await choose(root);
  assert.equal(result.selected, true);
  assert.equal(result.asked, false);
  assert.equal(root.file("README.md")!.content, "# 已写好的说明\n", "已有内容的 README.md 保留");
  assert.ok(root.file("workspace.json")!.content.length > 0);
});

test("文件夹里有其他内容时，0 字节的 workspace.json 仍按无法识别处理：不初始化、不覆盖", async () => {
  const root = new TestDir("ws");
  await empty(root, "workspace.json");
  await root.getDirectoryHandle("materials", { create: true });
  const result = await choose(root);
  assert.equal(result.selected, false);
  assert.equal(root.file("workspace.json")!.content, "");
});
