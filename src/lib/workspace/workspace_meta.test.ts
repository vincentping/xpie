// 已有工作空间不重新初始化；版本过高时拒绝。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { memoryStampStore, stampOf } from "./file_stamps.ts";
import { DEFAULT_SETTINGS } from "./settings.ts";
import { README_TEMPLATE, SUPPORTED_SCHEMA_VERSION, isUninitialized, openOrInitWorkspace, parseWorkspaceJson, updateReadme, workspaceJson } from "./workspace_meta.ts";

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

test("空文件夹：写 README.md 与 workspace.json（schema_version 1、workspace_id）", async () => {
  const root = new MemoryDir();
  assert.equal(await isUninitialized(root), true);
  const result = await openOrInitWorkspace(root, () => ID_A);
  assert.deepEqual(result, { status: "created", info: { workspace_id: ID_A, schema_version: 1 } });
  assert.deepEqual(root.paths(), ["README.md", "workspace.json"]);
  assert.deepEqual(JSON.parse(root.file("workspace.json")!.content), { schema_version: 1, workspace_id: ID_A, settings: {} });
  assert.equal(root.file("README.md")!.content, README_TEMPLATE);
  assert.equal(await isUninitialized(root), false);
});

test("已有工作空间：识别，不重新初始化，不改动任何文件", async () => {
  const root = new MemoryDir();
  await openOrInitWorkspace(root, () => ID_A);
  const before = root.file("workspace.json")!.lastModified;
  root.file("README.md")!.externalEdit("用户改过的 README");
  const result = await openOrInitWorkspace(root, () => ID_B);
  assert.deepEqual(result, { status: "existing", info: { workspace_id: ID_A, schema_version: 1 } });
  assert.equal(root.file("workspace.json")!.lastModified, before);
  assert.equal(root.file("README.md")!.content, "用户改过的 README");
});

test("版本高于支持的版本：拒绝，不改动", async () => {
  const root = new MemoryDir();
  const text = JSON.stringify({ schema_version: SUPPORTED_SCHEMA_VERSION + 1, workspace_id: ID_A });
  await root.externalWrite("workspace.json", text);
  assert.deepEqual(await openOrInitWorkspace(root, () => ID_B), { status: "too_new", schema_version: 2 });
  assert.equal(root.file("workspace.json")!.content, text);
  assert.deepEqual(root.paths(), ["workspace.json"]);
});

test("开发期的版本 0：拒绝，不改动", async () => {
  const root = new MemoryDir();
  const text = JSON.stringify({ schema_version: 0, workspace_id: ID_A });
  await root.externalWrite("workspace.json", text);
  assert.deepEqual(await openOrInitWorkspace(root, () => ID_B), { status: "too_old", schema_version: 0 });
  assert.equal(root.file("workspace.json")!.content, text);
  assert.deepEqual(root.paths(), ["workspace.json"]);
});

test("workspace.json 无法识别：不重新初始化、不覆盖", async () => {
  for (const text of ["not json", "[]", '{"schema_version":0}', '{"schema_version":-1,"workspace_id":"' + ID_A + '"}', '{"schema_version":"0","workspace_id":"' + ID_A + '"}']) {
    const root = new MemoryDir();
    await root.externalWrite("workspace.json", text);
    const result = await openOrInitWorkspace(root, () => ID_B);
    assert.equal(result.status, "invalid", text);
    assert.equal(root.file("workspace.json")!.content, text);
  }
});

test("初始化中断（只写了 README.md）后再次打开：补写 workspace.json，保留 README.md", async () => {
  const root = new MemoryDir();
  await root.externalWrite("README.md", README_TEMPLATE);
  assert.equal((await openOrInitWorkspace(root, () => ID_A)).status, "created");
  assert.equal(root.file("README.md")!.content, README_TEMPLATE);
});

test("README.md 模板包含契约 §7 要求的内容", () => {
  assert.match(README_TEMPLATE, /由 XPie（X派）Chrome 扩展管理/);
  assert.match(README_TEMPLATE, /请不要修改/);
  assert.match(README_TEMPLATE, /不要外传/);
  for (const path of ["workspace.json", "materials/x/{post_id}/", "contacts/{rest_id}.json", "snapshots/followers/{时间}.jsonl", "events/YYYY-MM.jsonl", "checks/YYYY-MM.jsonl", "users.jsonl", "state.json"]) {
    assert.ok(README_TEMPLATE.includes(path), path);
  }
});

test("workspace.json 读写一致", () => {
  assert.deepEqual(parseWorkspaceJson(workspaceJson(ID_A)), { schema_version: 1, workspace_id: ID_A });
});

test("初始化中断留下的内容不算“不是空的”；有别的内容才算（契约 §1）", async () => {
  const root = new MemoryDir();
  await root.externalWrite("README.md", "");
  await root.externalWrite("workspace.json", "");
  await root.externalWrite("workspace.json.crswap", "x");
  assert.equal(await isUninitialized(root), true);
  assert.equal((await openOrInitWorkspace(root, () => ID_A)).status, "created");
  assert.equal(root.file("README.md")!.content, README_TEMPLATE, "0 字节的 README.md 重新写入");
  await root.externalWrite("photo.jpg", "x");
  root.file("workspace.json")!.externalEdit("");
  assert.equal(await isUninitialized(root), false);
  assert.equal((await openOrInitWorkspace(root, () => ID_B)).status, "invalid");
  assert.equal(root.file("workspace.json")!.content, "");
});

test("新建时告诉调用方写了哪些文件；保留的 README.md 不算", async () => {
  const root = new MemoryDir();
  await root.externalWrite("README.md", "我的说明");
  const wrote: string[] = [];
  await openOrInitWorkspace(root, () => ID_A, { onWrote: (path) => void wrote.push(path) });
  assert.deepEqual(JSON.parse(root.file("workspace.json")!.content).settings, {});
  assert.deepEqual(wrote, ["workspace.json"]);
});

test("更新 README.md（契约 §7）：扩展写过且没被改动才更新；改过、删除、没有记录的不动", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await root.externalWrite("README.md", "旧模板");
  assert.equal(await updateReadme(root, stamps), false, "没有记录：不是扩展写的，或记录已丢失");
  await stamps.set("README.md", stampOf(await root.file("README.md")!.getFile()));
  assert.equal(await updateReadme(root, stamps), true);
  assert.equal(root.file("README.md")!.content, README_TEMPLATE);
  assert.equal(await updateReadme(root, stamps), false, "已是新模板");
  root.file("README.md")!.externalEdit("用户改过");
  assert.equal(await updateReadme(root, stamps), false);
  assert.equal(root.file("README.md")!.content, "用户改过");
  root.children.delete("README.md");
  assert.equal(await updateReadme(root, stamps), false);
  assert.equal(root.file("README.md"), undefined, "删除的不重新创建");
});

test("README.md 模板：说明每一项设置、GIF 的格式、写入中断留下的文件（契约 §7）", () => {
  for (const field of Object.keys(DEFAULT_SETTINGS)) assert.ok(README_TEMPLATE.includes(field), field);
  for (const text of [".crswap", "0 字节", "无声循环的 mp4", "https://x.com/i/status/", "先复制"]) assert.ok(README_TEMPLATE.includes(text), text);
});
