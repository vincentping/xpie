// 主机与协议检查；自动下载与主动下载的上限；超限改为 on_demand；失败重试后记为 failed；流式、原子写入。
import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir, MemoryFileHandle } from "../../../tests/helpers/memory_fs.ts";
import { memoryStampStore } from "./file_stamps.ts";
import type { MetaMedia } from "./material_format.ts";
import { RETRY_DELAYS, USER_LIMIT, createMediaQueue, downloadMedia, downloadUrl, limitFor, type FetchLike, type JobAttempt, type MediaJob } from "./media_download.ts";

const PHOTO: MetaMedia = { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [], file: "media/images/2026-12/20261220_a_1_1.jpg", status: "pending" };
const GIF: MetaMedia = {
  type: "animated_gif",
  url: "https://pbs.twimg.com/tweet_video_thumb/G.jpg",
  variants: [{ url: "https://video.twimg.com/tweet_video/G.mp4", content_type: "video/mp4", bitrate: 0 }],
  file: "media/gifs/2026-12/20261220_a_1_2.mp4",
  status: "pending",
};
const VIDEO: MetaMedia = {
  type: "video",
  url: "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/V.jpg",
  variants: [
    { url: "https://video.twimg.com/ext_tw_video/1/pu/pl/V.m3u8", content_type: "application/x-mpegURL", bitrate: null },
    { url: "https://video.twimg.com/ext_tw_video/1/pu/vid/480x852/V.mp4", content_type: "video/mp4", bitrate: 832000 },
    { url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/V.mp4", content_type: "video/mp4", bitrate: 2176000 },
  ],
  file: "media/videos/2026-12/20261220_a_1_3.mp4",
  status: "pending",
};

function stream(chunks: Uint8Array[], failAfter?: number): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (failAfter !== undefined && i === failAfter) {
        controller.error(new Error("连接断开"));
        return;
      }
      if (i < chunks.length) controller.enqueue(chunks[i++]);
      else controller.close();
    },
  });
}

type Call = { url: string; credentials: string };

function fakeFetch(respond: (url: string) => { status?: number; length?: number | null; chunks?: Uint8Array[]; failAfter?: number; throws?: boolean }): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = async (url, init) => {
    calls.push({ url, credentials: init.credentials });
    const r = respond(url);
    if (r.throws) throw new TypeError("Failed to fetch");
    const chunks = r.chunks ?? [];
    const size = chunks.reduce((s, c) => s + c.length, 0);
    const length = r.length === undefined ? size : r.length;
    return {
      ok: (r.status ?? 200) < 300,
      status: r.status ?? 200,
      headers: { get: (name: string) => (name.toLowerCase() === "content-length" && length !== null ? String(length) : null) },
      body: stream(chunks, r.failAfter),
    };
  };
  return { fetch, calls };
}

const bytes = (n: number, fill = 1): Uint8Array => new Uint8Array(n).fill(fill);
const options = (fetch: FetchLike, limit = USER_LIMIT) => ({ fetch, limit, stamps: memoryStampStore(), now: () => 0 });

test("下载地址：图片 ?name=orig；视频与 GIF 取 video/mp4 中码率最高的", () => {
  assert.deepEqual(downloadUrl(PHOTO), { ok: true, url: "https://pbs.twimg.com/media/TestPhoto1.jpg?name=orig" });
  assert.deepEqual(downloadUrl({ ...PHOTO, url: "https://pbs.twimg.com/media/A.png?format=png&name=small" }), { ok: true, url: "https://pbs.twimg.com/media/A.png?name=orig" });
  assert.deepEqual(downloadUrl(VIDEO), { ok: true, url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/V.mp4" });
  assert.deepEqual(downloadUrl(GIF), { ok: true, url: "https://video.twimg.com/tweet_video/G.mp4" });
});

test("画质“均衡”：取不超过 2 500 000 的里面最高的，没有就取最低的；GIF 不受影响", () => {
  const v = (bitrate: number | null, name: string) => ({ content_type: "video/mp4", bitrate, url: `https://video.twimg.com/${name}.mp4` });
  const pick = (variants: MetaMedia["variants"], type: MetaMedia["type"] = "video") => {
    const got = downloadUrl({ type, url: VIDEO.url, variants }, "balanced");
    return got.ok ? got.url.split("/").at(-1) : got.reason;
  };
  assert.equal(pick([v(832_000, "low"), v(2_500_000, "mid"), v(10_368_000, "high")]), "mid.mp4");
  assert.equal(pick([v(5_000_000, "a"), v(3_000_000, "b")]), "b.mp4");
  assert.equal(pick([v(null, "only")]), "only.mp4", "码率都不知道时仍能下载");
  assert.equal(pick([v(1, "x"), v(9_000_000, "y")], "animated_gif"), "y.mp4");
});

test("协议或主机不对时不下载（meta.json 被改过、或格式合规的恶意数据）", () => {
  for (const url of ["http://pbs.twimg.com/media/a.jpg", "https://evil.example/a.jpg", "https://pbs.twimg.com.evil.example/a.jpg", "https://user@pbs.twimg.com/a.jpg", "https://pbs.twimg.com:8443/a.jpg", "https://video.twimg.com/a.jpg", "javascript:alert(1)"]) {
    assert.equal(downloadUrl({ ...PHOTO, url }).ok, false, url);
  }
  assert.equal(downloadUrl({ ...GIF, variants: [{ url: "https://pbs.twimg.com/a.mp4", content_type: "video/mp4", bitrate: 1 }] }).ok, false);
  assert.equal(downloadUrl({ ...GIF, variants: [{ url: "https://evil.example/a.mp4", content_type: "video/mp4", bitrate: 1 }] }).ok, false);
  assert.equal(downloadUrl({ ...VIDEO, variants: [VIDEO.variants[0]] }).ok, false, "没有 mp4");
});

test("上限：自动下载图片 20 MB、GIF 10 MB，视频 100 MB（设置打开时）；GIF 上限取自设置；用户点“下载”500 MB", () => {
  assert.equal(limitFor("photo", false), 20 * 1024 * 1024);
  assert.equal(limitFor("animated_gif", false), 10 * 1024 * 1024);
  assert.equal(limitFor("animated_gif", false, 25), 25 * 1024 * 1024);
  assert.equal(limitFor("video", false), 100 * 1024 * 1024);
  assert.equal(limitFor("animated_gif", true, 1), 500 * 1024 * 1024, "主动下载不受自动上限影响");
  for (const type of ["photo", "animated_gif", "video"] as const) assert.equal(limitFor(type, true), 500 * 1024 * 1024);
});

test("下载成功：写到 meta.json 的 file 位置（目录按需创建），不带 Cookie，记录修改时间", async () => {
  const root = new MemoryDir();
  const { fetch, calls } = fakeFetch(() => ({ chunks: [bytes(3, 1), bytes(2, 2)] }));
  const opts = options(fetch);
  const progress: number[] = [];
  const outcome = await downloadMedia(root, PHOTO, { ...opts, onProgress: (received) => progress.push(received) });
  assert.equal(outcome.status, "downloaded");
  assert.deepEqual([...root.file(PHOTO.file)!.bytes!], [1, 1, 1, 2, 2]);
  assert.deepEqual(calls, [{ url: "https://pbs.twimg.com/media/TestPhoto1.jpg?name=orig", credentials: "omit" }]);
  assert.deepEqual(progress, [3, 5]);
  assert.ok(opts.stamps.map.has(PHOTO.file));
  assert.deepEqual(root.paths(), [PHOTO.file]);
});

test("流式：每收到一块就写一块，不先把整个文件读进内存；关闭前原文件不变（原子写入）", async () => {
  const root = new MemoryDir();
  const writes: number[] = [];
  const original = MemoryFileHandle.prototype.createWritable;
  MemoryFileHandle.prototype.createWritable = async function (this: MemoryFileHandle, o?: { keepExistingData?: boolean }) {
    const w = await original.call(this, o);
    const file = this;
    return {
      ...w,
      write: async (data: string | Uint8Array) => {
        writes.push(typeof data === "string" ? data.length : data.length);
        assert.equal(file.bytes, null, "关闭前文件还没有内容");
        await w.write(data);
      },
    };
  };
  try {
    const { fetch } = fakeFetch(() => ({ chunks: [bytes(4), bytes(4), bytes(4)] }));
    assert.equal((await downloadMedia(root, VIDEO, options(fetch))).status, "downloaded");
  } finally {
    MemoryFileHandle.prototype.createWritable = original;
  }
  assert.deepEqual(writes, [4, 4, 4]);
  assert.equal(root.file(VIDEO.file)!.bytes!.length, 12);
});

test("Content-Length 超过上限：不写文件，too_large", async () => {
  const root = new MemoryDir();
  const { fetch } = fakeFetch(() => ({ chunks: [bytes(10)], length: 11 * 1024 * 1024 }));
  const outcome = await downloadMedia(root, GIF, options(fetch, limitFor("animated_gif", false)));
  assert.equal(outcome.status, "too_large");
  assert.deepEqual(root.paths(), []);
});

test("没有 Content-Length：按实际收到的字节判断，超过时 abort()，不留下文件", async () => {
  const root = new MemoryDir();
  const { fetch } = fakeFetch(() => ({ chunks: [bytes(6), bytes(6), bytes(6)], length: null }));
  const outcome = await downloadMedia(root, GIF, options(fetch, 10));
  assert.deepEqual(outcome, { status: "too_large", bytes: 12, limit: 10 });
  assert.deepEqual(root.paths(), [], "新建的空文件也删掉");
});

test("Content-Length 不准（实际更大）：同样按收到的字节中止", async () => {
  const root = new MemoryDir();
  const { fetch } = fakeFetch(() => ({ chunks: [bytes(8), bytes(8)], length: 5 }));
  const outcome = await downloadMedia(root, PHOTO, options(fetch, 10));
  assert.equal(outcome.status, "too_large");
  assert.deepEqual(root.paths(), []);
});

test("下载中途断开：abort()，不留下半个文件；已有的完整文件不受影响", async () => {
  const root = new MemoryDir();
  const { fetch } = fakeFetch(() => ({ chunks: [bytes(4), bytes(4)], failAfter: 1 }));
  const outcome = await downloadMedia(root, PHOTO, options(fetch));
  assert.equal(outcome.status, "error");
  assert.ok(outcome.status === "error" && outcome.retry);
  assert.deepEqual(root.paths(), []);

  await root.externalWrite(PHOTO.file, "old complete file");
  await downloadMedia(root, PHOTO, options(fetch));
  assert.equal(root.file(PHOTO.file)!.content, "old complete file");
});

test("收到的字节少于 Content-Length：当作失败，不留下文件", async () => {
  const root = new MemoryDir();
  const { fetch } = fakeFetch(() => ({ chunks: [bytes(4)], length: 8 }));
  const outcome = await downloadMedia(root, PHOTO, options(fetch));
  assert.equal(outcome.status, "error");
  assert.deepEqual(root.paths(), []);
});

test("HTTP 错误、主机不对：不写文件；404 不重试，5xx 重试", async () => {
  const root = new MemoryDir();
  const r404 = await downloadMedia(root, PHOTO, options(fakeFetch(() => ({ status: 404 })).fetch));
  assert.ok(r404.status === "error" && !r404.retry);
  const r503 = await downloadMedia(root, PHOTO, options(fakeFetch(() => ({ status: 503 })).fetch));
  assert.ok(r503.status === "error" && r503.retry);
  const { fetch, calls } = fakeFetch(() => ({ chunks: [bytes(1)] }));
  const evil = await downloadMedia(root, { ...PHOTO, url: "https://evil.example/a.jpg" }, options(fetch));
  assert.ok(evil.status === "error" && !evil.retry);
  assert.equal(calls.length, 0, "主机不对时不发请求");
  const badPath = await downloadMedia(root, { ...PHOTO, file: "../workspace.json" }, options(fetch));
  assert.equal(badPath.status, "error");
  assert.deepEqual(root.paths(), []);
});

// —— 下载队列 ——

const JOB: MediaJob = { workspace_id: "ws", post_id: "1", index: 0, user: false };

test("队列：并发 1，按加入顺序；同一个媒体不重复加入", async () => {
  let running = 0;
  let maxRunning = 0;
  const order: string[] = [];
  const queue = createMediaQueue({
    sleep: async () => {},
    attempt: async (job) => {
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      await new Promise((r) => setTimeout(r, 2));
      running -= 1;
      order.push(`${job.post_id}#${job.index}`);
      return { status: "downloaded", bytes: 1, ms: 1 };
    },
    finish: async () => {},
  });
  queue.add(JOB);
  queue.add({ ...JOB, index: 1 });
  queue.add({ ...JOB, index: 1, user: true });
  queue.add({ ...JOB, post_id: "2" });
  await queue.idle();
  assert.equal(maxRunning, 1);
  assert.deepEqual(order, ["1#0", "1#1", "2#0"]);
});

test("失败重试 2 次（间隔递增），仍失败记为 failed；超限记为 on_demand；成功记为 downloaded", async () => {
  const sleeps: number[] = [];
  const finished: Array<[string, string | null]> = [];
  const results = new Map<number, JobAttempt[]>([
    [0, [{ status: "error", reason: "x", retry: true }, { status: "error", reason: "x", retry: true }, { status: "error", reason: "x", retry: true }]],
    [1, [{ status: "error", reason: "x", retry: true }, { status: "downloaded", bytes: 1, ms: 1 }]],
    [2, [{ status: "too_large", bytes: 99, limit: 10 }]],
    [3, [{ status: "error", reason: "404", retry: false }]],
  ]);
  const attempts = new Map<number, number>();
  const queue = createMediaQueue({
    sleep: async (ms) => void sleeps.push(ms),
    attempt: async (job) => {
      const n = attempts.get(job.index) ?? 0;
      attempts.set(job.index, n + 1);
      return results.get(job.index)![n];
    },
    finish: async (job, status) => void finished.push([String(job.index), status]),
  });
  for (const index of [0, 1, 2, 3]) queue.add({ ...JOB, index });
  await queue.idle();
  assert.deepEqual(finished, [["0", "failed"], ["1", "downloaded"], ["2", "on_demand"], ["3", "failed"]]);
  assert.deepEqual([...attempts.values()], [3, 2, 1, 1]);
  assert.deepEqual(sleeps, [...RETRY_DELAYS, RETRY_DELAYS[0]]);
  assert.ok(RETRY_DELAYS[1] > RETRY_DELAYS[0], "间隔递增");
});

test("队列：跳过的媒体不改状态；stop() 后不再下载", async () => {
  const finished: Array<string | null> = [];
  let calls = 0;
  const queue = createMediaQueue({
    sleep: async () => {},
    attempt: async () => {
      calls += 1;
      return { status: "skipped", reason: "状态为 downloaded" };
    },
    finish: async (_job, status) => void finished.push(status),
  });
  queue.add(JOB);
  await queue.idle();
  assert.deepEqual(finished, [null]);
  queue.stop();
  queue.add({ ...JOB, index: 5 });
  await queue.idle();
  assert.equal(calls, 1);
});

test("换成另一个文件夹：去掉这个工作空间的任务，中止正在下载的，同一个媒体可以马上重新加入", async () => {
  const log: string[] = [];
  let first = true;
  const queue = createMediaQueue({
    sleep: async () => {},
    attempt: (job, signal) => {
      log.push(`${job.workspace_id}_${job.index}`);
      if (!first) return Promise.resolve({ status: "downloaded" } as JobAttempt);
      first = false;
      return new Promise((resolve) => signal.addEventListener("abort", () => resolve({ status: "error", reason: "中止", retry: true })));
    },
    finish: async (job, status) => void log.push(`${job.index}:${status}`),
  });
  queue.add({ ...JOB, index: 0 });
  queue.add({ ...JOB, index: 1 });
  queue.add({ ...JOB, workspace_id: "other", index: 2 });
  await new Promise((r) => setTimeout(r, 1));
  queue.drop(JOB.workspace_id);
  queue.add({ ...JOB, index: 0 });
  await queue.idle();
  assert.deepEqual(log.filter((l) => l.includes("_")), [`${JOB.workspace_id}_0`, "other_2", `${JOB.workspace_id}_0`]);
  assert.ok(!log.includes("0:failed"), "中止的不记为失败");
  assert.ok(log.includes("0:downloaded"));
});
