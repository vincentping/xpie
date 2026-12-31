import { test } from "node:test";
import assert from "node:assert/strict";
import { buildQueryMarks, computeMarks, createMarksBatcher, marksAfterMedia, marksAfterSave, parseMarksReply, parseQueryMarks, MAX_MARK_IDS, type Marks } from "./mark_requests.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const NONE = { article_partial: false, video_missing: false, gif_missing: false };
const X_TAB = { id: EXT, tab: { id: 1 }, url: "https://x.com/home" };

test("parseQueryMarks：不是 query_marks 时返回 null", () => {
  assert.equal(parseQueryMarks({ type: "save_post" }, X_TAB, EXT), null);
  assert.equal(parseQueryMarks(null, X_TAB, EXT), null);
});

test("parseQueryMarks：合规的请求去重后接受", () => {
  assert.deepEqual(parseQueryMarks(buildQueryMarks(["1", "2", "1"]), X_TAB, EXT), { ok: true, post_ids: ["1", "2"] });
});

test("parseQueryMarks：超过 100 个、空列表、非数字 ID、非数组都拒绝", () => {
  const ids = Array.from({ length: MAX_MARK_IDS + 1 }, (_, i) => String(i + 1));
  assert.equal(parseQueryMarks(buildQueryMarks(ids), X_TAB, EXT)?.ok, false);
  assert.equal(parseQueryMarks(buildQueryMarks(ids.slice(0, MAX_MARK_IDS)), X_TAB, EXT)?.ok, true);
  assert.equal(parseQueryMarks({ type: "query_marks", post_ids: [] }, X_TAB, EXT)?.ok, false);
  assert.equal(parseQueryMarks({ type: "query_marks", post_ids: ["12a"] }, X_TAB, EXT)?.ok, false);
  assert.equal(parseQueryMarks({ type: "query_marks", post_ids: [12] }, X_TAB, EXT)?.ok, false);
  assert.equal(parseQueryMarks({ type: "query_marks", post_ids: ["1".repeat(21)] }, X_TAB, EXT)?.ok, false);
  assert.equal(parseQueryMarks({ type: "query_marks", post_ids: "1" }, X_TAB, EXT)?.ok, false);
});

test("parseQueryMarks：来源不是 x.com 标签页中的本扩展时拒绝", () => {
  assert.equal(parseQueryMarks(buildQueryMarks(["1"]), { id: "other", tab: { id: 1 }, url: "https://x.com/" }, EXT)?.ok, false);
  assert.equal(parseQueryMarks(buildQueryMarks(["1"]), { id: EXT, url: "chrome-extension://x/manager.html" }, EXT)?.ok, false);
  assert.equal(parseQueryMarks(buildQueryMarks(["1"]), { id: EXT, tab: { id: 1 }, url: "https://evil.example/" }, EXT)?.ok, false);
});

test("computeMarks：只返回布尔值；查不到、索引不在都是 false", () => {
  const index = [
    { post_id: "1", translation: { text: "译文" }, noted: true, text: "原文" },
    { post_id: "2", translation: null },
  ];
  const marks = computeMarks(["1", "2", "3"], index);
  assert.deepEqual(marks, {
    "1": { saved: true, translated: true, noted: true, ...NONE },
    "2": { saved: true, translated: false, noted: false, ...NONE },
    "3": { saved: false, translated: false, noted: false, ...NONE },
  });
  assert.ok(!JSON.stringify(marks).includes("译文") && !JSON.stringify(marks).includes("原文"));
  assert.deepEqual(computeMarks(["1"], null), { "1": { saved: false, translated: false, noted: false, ...NONE } });
});

test("parseMarksReply：只取请求过的 ID，值强制为布尔", () => {
  const reply = { status: "ok", marks: { "1": { saved: true, translated: "yes", noted: 1, text: "x" }, "9": { saved: true } } };
  assert.deepEqual(parseMarksReply(reply, ["1", "2"]), { "1": { saved: true, translated: false, noted: false, ...NONE } });
  assert.equal(parseMarksReply({ status: "rejected", reason: "x" }, ["1"]), null);
  assert.equal(parseMarksReply(undefined, ["1"]), null);
});

test("marksAfterSave：有译文只看这次收藏带没带；已有的译文、备注标记保留", () => {
  assert.deepEqual(marksAfterSave(undefined, false, false), { saved: true, translated: false, noted: false, ...NONE });
  assert.deepEqual(marksAfterSave({ saved: true, translated: false, noted: true, ...NONE }, true, false), { saved: true, translated: true, noted: true, ...NONE });
  assert.deepEqual(marksAfterSave({ saved: true, translated: true, noted: false, ...NONE }, false, false), { saved: true, translated: true, noted: false, ...NONE });
});

test("视频、GIF 有没有下载：再次保存先保持原样，媒体进度到了再更新", () => {
  const before: Marks = { saved: true, translated: true, noted: true, article_partial: false, video_missing: true, gif_missing: true };
  assert.deepEqual(marksAfterSave(before, false, false), before);
  assert.deepEqual(marksAfterMedia(before, NONE), { saved: true, translated: true, noted: true, ...NONE });
  assert.deepEqual(marksAfterMedia(undefined, { ...NONE, video_missing: true }), { saved: true, translated: false, noted: false, ...NONE, video_missing: true });
  // 长文只存了摘要：以这次收到的为准，补全后去掉。
  assert.equal(marksAfterSave(undefined, false, true).article_partial, true);
  assert.equal(marksAfterMedia({ ...before, article_partial: true }, NONE).article_partial, false);
});

function fakeClock() {
  let time = 0;
  const timers: Array<{ at: number; fn: () => void }> = [];
  return {
    now: () => time,
    setTimer: (fn: () => void, ms: number) => void timers.push({ at: time + ms, fn }),
    async advance(ms: number) {
      const end = time + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const next = timers[0];
        if (next === undefined || next.at > end) break;
        timers.shift();
        time = next.at;
        next.fn();
        await Promise.resolve();
      }
      time = end;
    },
  };
}

test("createMarksBatcher：300 毫秒内出现的帖子合并成一次查询；查过的不再查", async () => {
  const clock = fakeClock();
  const calls: string[][] = [];
  const got: Record<string, Marks> = {};
  const batcher = createMarksBatcher({
    query: async (ids) => {
      calls.push(ids);
      return Object.fromEntries(ids.map((id) => [id, { saved: true, translated: false, noted: false, ...NONE }]));
    },
    onMarks: (m) => Object.assign(got, m),
    setTimer: clock.setTimer,
    now: clock.now,
  });
  batcher.add("1");
  await clock.advance(100);
  batcher.add("2");
  batcher.add("1");
  await clock.advance(300);
  assert.deepEqual(calls, [["1", "2"]]);
  assert.deepEqual(Object.keys(got), ["1", "2"]);
  batcher.add("2");
  await clock.advance(1000);
  assert.equal(calls.length, 1);
  batcher.forget("2");
  batcher.add("2");
  await clock.advance(300);
  assert.deepEqual(calls[1], ["2"]);
});

test("createMarksBatcher：每次最多 100 个，每秒最多 5 次", async () => {
  const clock = fakeClock();
  const calls: Array<{ at: number; n: number }> = [];
  const batcher = createMarksBatcher({
    query: async (ids) => {
      calls.push({ at: clock.now(), n: ids.length });
      return {};
    },
    onMarks: () => {},
    setTimer: clock.setTimer,
    now: clock.now,
    delayMs: 0,
  });
  for (let i = 1; i <= 750; i++) batcher.add(String(i));
  await clock.advance(5000);
  assert.ok(calls.every((c) => c.n <= MAX_MARK_IDS));
  assert.equal(calls.reduce((s, c) => s + c.n, 0), 750);
  for (const c of calls) assert.ok(calls.filter((d) => d.at > c.at - 1000 && d.at <= c.at).length <= 5, JSON.stringify(calls));
});
