// “正在写”的记录。打开写入流之前记下，关闭或中止后删去；文本、JSONL 追加、媒体下载都经过。清理本身见 tests/acceptance/swap_cleanup.test.ts。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { appendText, fileAt, writeWhole } from "./fs_types.ts";
import { memoryStampStore } from "./file_stamps.ts";
import { downloadMedia } from "./media_download.ts";
import { cleanSwapFiles, createWriteTracker, memoryWritingStore } from "./swap_cleanup.ts";

const META = ["materials", "x", "1", "meta.json"];

test("打开写入流之前已记下路径；关闭、中止、写入失败后删去", async () => {
  const root = new MemoryDir();
  const store = memoryWritingStore();
  const tracker = createWriteTracker(store);
  const tracked = tracker.track(root);
  const handle = await fileAt(tracked, META, true);
  assert.deepEqual([...store.set], [], "只拿句柄不算在写");

  const file = root.file(META.join("/"))!;
  const original = file.createWritable.bind(file);
  file.createWritable = async (options) => {
    assert.deepEqual([...store.set], [META.join("/")], "浏览器建 .crswap 时已有记录");
    return original(options);
  };
  const writable = await handle.createWritable();
  await writable.write("x");
  assert.deepEqual([...tracker.active.keys()], [META.join("/")]);
  await writable.close();
  assert.deepEqual([...store.set], []);
  assert.equal(tracker.active.size, 0);

  await (await handle.createWritable()).abort();
  assert.deepEqual([...store.set], []);

  file.failNextWrite = true;
  await assert.rejects(writeWhole(handle, "y"));
  assert.deepEqual([...store.set], [], "失败时 abort()，也删去");
  await appendText(handle, "z\n");
  assert.deepEqual([...store.set], []);
  assert.equal(file.content, "xz\n");
});

test("关闭时出错：留着记录，下次清理；打开失败：没有临时文件，删去", async () => {
  const root = new MemoryDir();
  const store = memoryWritingStore();
  const handle = await fileAt(createWriteTracker(store).track(root), META, true);
  const file = root.file(META.join("/"))!;
  const original = file.createWritable.bind(file);
  file.createWritable = async (options) => ({ ...(await original(options)), close: async () => { throw new DOMException("x", "QuotaExceededError"); } });
  await assert.rejects(writeWhole(handle, "x"));
  assert.deepEqual([...store.set], [META.join("/")]);
  await store.remove([...store.set]);
  file.createWritable = async () => { throw new DOMException("x", "QuotaExceededError"); };
  await assert.rejects(writeWhole(handle, "x"));
  assert.deepEqual([...store.set], []);
});

test("媒体下载也经过；下载中的文件不算上次留下的", async () => {
  const root = new MemoryDir();
  const store = memoryWritingStore();
  await store.add("materials/x/9/meta.json"); // 上次关闭页面时留下的
  const tracker = createWriteTracker(store);
  const path = "media/images/2026-12/20261220_a_1_1.jpg";
  let during: string[] | null = null;
  const outcome = await downloadMedia(
    tracker.track(root),
    { type: "photo", url: "https://pbs.twimg.com/media/A.jpg", variants: [], file: path, status: "pending" },
    {
      fetch: async () => ({ ok: true, status: 200, headers: { get: () => null }, body: new ReadableStream({ start: (c) => { c.enqueue(new Uint8Array([1])); c.close(); } }) }),
      limit: 100,
      stamps: memoryStampStore(),
      now: () => 0,
      onProgress: () => {
        during ??= [...store.set];
        void tracker.leftovers().then((left) => assert.deepEqual(left, ["materials/x/9/meta.json"]));
      },
    },
  );
  assert.equal(outcome.status, "downloaded");
  assert.ok(during!.includes(path));
  assert.deepEqual([...store.set], ["materials/x/9/meta.json"]);
});

test("清理：一个删不掉时报告，其他照常删除", async () => {
  const root = new MemoryDir();
  await root.externalWrite("materials/x/1/meta.json.crswap", "");
  await root.externalWrite("materials/x/2/meta.json.1.crswap", "");
  const dir = (root.children.get("materials") as MemoryDir).children.get("x") as MemoryDir;
  (dir.children.get("1") as MemoryDir).removeEntry = async () => { throw new DOMException("x", "NoModificationAllowedError"); };
  const errors: string[] = [];
  const removed = await cleanSwapFiles(root, ["materials/x/1/meta.json", "materials/x/2/meta.json"], (path) => errors.push(path));
  assert.deepEqual(removed, ["materials/x/2/meta.json.1.crswap"]);
  assert.deepEqual(errors, ["materials/x/1/meta.json"]);
});
