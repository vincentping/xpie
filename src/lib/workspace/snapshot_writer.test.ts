// 测试快照的写入、重放与中断恢复。写出的文件用契约测试的校验器检查。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { checkSnapshot } from "../../../tests/contract/snapshot_validator.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { MAX_SNAPSHOT_SEQ, snapshotLines, writeSnapshot, type SnapshotPayload } from "./snapshot_writer.ts";

const PAYLOAD: SnapshotPayload = {
  kind: "followers",
  account_id: "1000000000000000001",
  started: "2026-12-19T08:00:00.123Z",
  finished: "2026-12-19T08:00:00.123Z",
  source: "rest",
  users: [
    { record_id: "a0000000-0000-4000-8000-000000000001", id: "2000000000000000001", handle: "xpie_test_a" },
    { record_id: "a0000000-0000-4000-8000-000000000002", id: "2000000000000000002", handle: "xpie_test_b" },
    { record_id: "a0000000-0000-4000-8000-000000000003", id: "2000000000000000001", handle: "xpie_test_a" },
  ],
};
const PATH = "social/1000000000000000001/snapshots/followers/2026-12-19T08-00-00Z.jsonl";

test("写出的快照合规且完整；count 按去重计算（3 行、2 人）", async () => {
  const root = new MemoryDir();
  const result = await writeSnapshot(root, PAYLOAD, { stamps: memoryStampStore() });
  assert.deepEqual(result, { status: "written", path: PATH, appendedLines: 5 });
  const check = checkSnapshot(new TextEncoder().encode(root.file(PATH)!.content), PATH.split("/"));
  assert.deepEqual(check.errors, []);
  assert.equal(check.complete, true);
  assert.equal(check.userLines, 3);
  assert.equal(check.distinctUsers, 2);
  assert.deepEqual(root.paths(), [PATH]);
});

test("record_id 不写进快照（契约 §5.1）", () => {
  assert.ok(!snapshotLines(PAYLOAD).join("").includes("record_id"));
});

test("已落盘、未确认：重放不重复落盘", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, PAYLOAD, { stamps });
  const content = root.file(PATH)!.content;
  const modified = root.file(PATH)!.lastModified;
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "already", path: PATH });
  assert.equal(root.file(PATH)!.content, content);
  assert.equal(root.file(PATH)!.lastModified, modified);
});

test("写入中途中断：已写的行完好；重放只补缺少的行", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const crash = new Error("管理页被关闭");
  await assert.rejects(
    writeSnapshot(root, PAYLOAD, {
      stamps,
      beforeLine: async (i) => {
        if (i === 2) throw crash;
      },
    }),
    crash,
  );
  const partial = root.file(PATH)!.content;
  assert.equal(partial.split("\n").length - 1, 2);
  assert.equal(checkSnapshot(new TextEncoder().encode(partial), PATH.split("/")).complete, false);

  const result = await writeSnapshot(root, PAYLOAD, { stamps });
  assert.deepEqual(result, { status: "written", path: PATH, appendedLines: 3 });
  assert.equal(root.file(PATH)!.content, snapshotLines(PAYLOAD).join(""));
});

test("写入流出错（未 close）：原文件不变", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await assert.rejects(writeSnapshot(root, PAYLOAD, { stamps, beforeLine: async (i) => { if (i === 1) root.file(PATH)!.failNextWrite = true; } }));
  assert.equal(root.file(PATH)!.content, snapshotLines(PAYLOAD)[0]);
  assert.equal(root.file(PATH)!.openWritables, 0);
});

test("追加后、记录修改时间前中断：内容仍是本任务的前缀，接着写", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await assert.rejects(writeSnapshot(root, PAYLOAD, { stamps, beforeLine: async (i) => { if (i === 3) throw new Error("x"); } }));
  await stamps.set(PATH, { lastModified: 1, size: 1 }); // 记录落后于文件
  assert.equal((await writeSnapshot(root, PAYLOAD, { stamps })).status, "written");
  assert.equal(root.file(PATH)!.content, snapshotLines(PAYLOAD).join(""));
});

test("文件被外部修改或删除：不写，报冲突", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await assert.rejects(writeSnapshot(root, PAYLOAD, { stamps, beforeLine: async (i) => { if (i === 2) throw new Error("x"); } }));
  root.file(PATH)!.externalEdit("用户改过\n");
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "conflict", path: PATH, reason: "文件被外部修改" });
  assert.equal(root.file(PATH)!.content, "用户改过\n");

  const dir = (await (await (await (await root.getDirectoryHandle("social")).getDirectoryHandle("1000000000000000001")).getDirectoryHandle("snapshots")).getDirectoryHandle("followers"));
  await dir.removeEntry("2026-12-19T08-00-00Z.jsonl");
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "conflict", path: PATH, reason: "文件被外部删除" });
  assert.equal(root.file(PATH), undefined);
});

const PATH_2 = PATH.replace("Z.jsonl", "Z_2.jsonl");
const PATH_3 = PATH.replace("Z.jsonl", "Z_3.jsonl");
const OTHER: SnapshotPayload = { ...PAYLOAD, started: "2026-12-19T08:00:00.456Z", finished: "2026-12-19T08:00:00.900Z", users: PAYLOAD.users.slice(1, 2) };

function checkFile(root: MemoryDir, path: string) {
  return checkSnapshot(new TextEncoder().encode(root.file(path)!.content), path.split("/"));
}

test("撞名：同名文件是别的同步写的，不覆盖，按 _2 另建；首行 started 不改", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, OTHER, { stamps });
  const before = root.file(PATH)!.content;
  const result = await writeSnapshot(root, PAYLOAD, { stamps });
  assert.deepEqual(result, { status: "written", path: PATH_2, appendedLines: 5 });
  assert.equal(root.file(PATH)!.content, before);
  assert.equal(root.file(PATH_2)!.content, snapshotLines(PAYLOAD).join(""));
  assert.equal(JSON.parse(root.file(PATH_2)!.content.split("\n")[0]).started, PAYLOAD.started);
  assert.deepEqual(checkFile(root, PATH_2).errors, []);
  assert.equal(checkFile(root, PATH_2).complete, true);
});

test("撞名：同名文件不是扩展写的（没有记录），同样另建，不阻塞", async () => {
  const root = new MemoryDir();
  await writeSnapshot(root, OTHER, { stamps: memoryStampStore() });
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps: memoryStampStore() }), { status: "written", path: PATH_2, appendedLines: 5 });
});

test("撞名两次：按 _3 另建", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, OTHER, { stamps });
  await writeSnapshot(root, { ...OTHER, users: PAYLOAD.users.slice(0, 1) }, { stamps });
  assert.deepEqual(root.paths(), [PATH, PATH_2]);
  assert.equal((await writeSnapshot(root, PAYLOAD, { stamps })).path, PATH_3);
  assert.deepEqual(checkFile(root, PATH_3).errors, []);
});

test("另建后重放：找到 _2 中本任务的文件，不重复新建", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, OTHER, { stamps });
  await writeSnapshot(root, PAYLOAD, { stamps });
  const modified = root.file(PATH_2)!.lastModified;
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "already", path: PATH_2 });
  assert.deepEqual(root.paths(), [PATH, PATH_2]);
  assert.equal(root.file(PATH_2)!.lastModified, modified);
});

test("另建后写入中途中断：重放只在 _2 补缺少的行", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, OTHER, { stamps });
  await assert.rejects(writeSnapshot(root, PAYLOAD, { stamps, beforeLine: async (i) => { if (i === 2) throw new Error("管理页被关闭"); } }));
  assert.equal(root.file(PATH_2)!.content.split("\n").length - 1, 2);
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "written", path: PATH_2, appendedLines: 3 });
  assert.deepEqual(root.paths(), [PATH, PATH_2]);
  assert.equal(root.file(PATH_2)!.content, snapshotLines(PAYLOAD).join(""));
});

test("另建后已落盘、未确认，且原名文件之后又被别的同步续写：重放仍找到 _2，不重复", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  // 别的同步中断（没有末行），本任务另建 _2 并写完；之后别的同步续传，原名文件变长。
  await assert.rejects(writeSnapshot(root, OTHER, { stamps, beforeLine: async (i) => { if (i === 2) throw new Error("x"); } }));
  await writeSnapshot(root, PAYLOAD, { stamps });
  await writeSnapshot(root, OTHER, { stamps });
  assert.equal(checkFile(root, PATH).complete, true);
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "already", path: PATH_2 });
  assert.deepEqual(root.paths(), [PATH, PATH_2]);
});

test("扩展写过的同名文件被外部修改：分不清是不是本任务的，不另建，报冲突", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  await writeSnapshot(root, OTHER, { stamps });
  root.file(PATH)!.externalEdit("用户改过\n");
  assert.deepEqual(await writeSnapshot(root, PAYLOAD, { stamps }), { status: "conflict", path: PATH, reason: "文件被外部修改" });
  assert.deepEqual(root.paths(), [PATH]);
});

test("序号用完：报冲突，不再新建", async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  for (let seq = 1; seq <= MAX_SNAPSHOT_SEQ; seq++) {
    const name = seq === 1 ? PATH : PATH.replace("Z.jsonl", `Z_${seq}.jsonl`);
    await root.externalWrite(name, "别的内容\n");
  }
  const result = await writeSnapshot(root, PAYLOAD, { stamps });
  assert.equal(result.status, "conflict");
  assert.equal(root.paths().length, MAX_SNAPSHOT_SEQ);
});

test("不合规的任务：抛出，不创建任何文件", async () => {
  const root = new MemoryDir();
  await assert.rejects(writeSnapshot(root, { ...PAYLOAD, account_id: "../1" }, { stamps: memoryStampStore() }));
  await assert.rejects(writeSnapshot(root, { ...PAYLOAD, users: [{ record_id: "x", id: "1", handle: "" }] }, { stamps: memoryStampStore() }));
  assert.deepEqual(root.paths(), []);
});
