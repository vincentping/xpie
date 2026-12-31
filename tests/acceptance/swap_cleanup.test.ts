// 验收测试：清理浏览器留下的 .crswap。
// 模块未实现时显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../helpers/memory_fs.ts";

/** 删除 paths 中各文件对应的临时文件，返回删掉的路径；目录不存在时跳过。 */
type Clean = (root: MemoryDir, paths: readonly string[]) => Promise<string[]>;

const PATH = "../../src/lib/workspace/swap_cleanup.ts";
const clean: Clean | undefined = await import(PATH).then(
  (m) => (m as { cleanSwapFiles: Clean }).cleanSwapFiles,
  (error: { code?: string }) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return undefined;
    throw error;
  },
);
const options = clean === undefined ? { todo: "待实现 src/lib/workspace/swap_cleanup.ts" } : {};

test("只删除给出的文件对应的 .crswap，其他文件都不动", options, async () => {
  if (clean === undefined) return;
  const root = new MemoryDir();
  const keep = [
    "materials/x/41/meta.json",
    "materials/x/41/note.json",
    "materials/x/41/meta.json.crswap",
    "materials/x/41/note.json.crswap.txt",
    "materials/x/41/note.json.a.crswap",
    "materials/x/42/note.json.crswap",
    "用户的文件.crswap",
  ];
  const swaps = ["materials/x/41/note.json.crswap", "materials/x/41/note.json.2.crswap"];
  for (const path of [...keep, ...swaps]) await root.externalWrite(path, "x");
  const removed = await clean(root, ["materials/x/41/note.json", "media/videos/2026-12/missing.mp4"]);
  assert.deepEqual([...removed].sort(), [...swaps].sort());
  assert.deepEqual(root.paths(), [...keep].sort());
});

test("目标文件还不存在时，它的临时文件也清理；不建目录", options, async () => {
  if (clean === undefined) return;
  const root = new MemoryDir();
  await root.externalWrite("media/videos/2026-12/a.mp4.crswap", "x");
  assert.deepEqual(await clean(root, ["media/videos/2026-12/a.mp4", "contacts/1.json"]), ["media/videos/2026-12/a.mp4.crswap"]);
  assert.equal(root.children.has("contacts"), false);
});
