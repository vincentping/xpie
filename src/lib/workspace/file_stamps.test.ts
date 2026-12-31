// 外部改动检测（契约 §4a）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { acceptExternalChange, memoryStampStore, scanExternalChanges, stampOf } from "./file_stamps.ts";
import { fileAt, writeWhole } from "./fs_types.ts";

test("扩展写入后没有改动；外部修改与删除被发现；没有记录的文件不判断", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  for (const path of ["a.json", "dir/b.jsonl", "dir/c.jsonl"]) {
    const handle = await fileAt(root, path.split("/"), true);
    await writeWhole(handle, "x\n");
    await stamps.set(path, stampOf(await handle.getFile()));
  }
  await root.externalWrite("other.txt", "用户自己放的");
  assert.deepEqual(await scanExternalChanges(root, stamps), []);

  root.file("dir/b.jsonl")!.externalEdit("x\ny\n");
  await (await root.getDirectoryHandle("dir")).removeEntry("c.jsonl");
  assert.deepEqual(await scanExternalChanges(root, stamps), [
    { path: "dir/b.jsonl", change: "modified" },
    { path: "dir/c.jsonl", change: "deleted" },
  ]);
  // 不自动修复
  assert.equal(root.file("dir/b.jsonl")!.content, "x\ny\n");
  assert.equal(root.file("dir/c.jsonl"), undefined);

  await acceptExternalChange(root, stamps, "dir/b.jsonl");
  await acceptExternalChange(root, stamps, "dir/c.jsonl");
  assert.deepEqual(await scanExternalChanges(root, stamps), []);
  assert.equal(stamps.map.has("dir/c.jsonl"), false);
});

test("路径段含 .. 或分隔符时不访问", async () => {
  const root = new MemoryDir();
  await assert.rejects(fileAt(root, ["..", "x"], true));
  await assert.rejects(fileAt(root, ["a/b"], true));
  await assert.rejects(fileAt(root, ["a\\b"], true));
  await assert.rejects(fileAt(root, [], true));
  assert.deepEqual(root.paths(), []);
});
