// 验收测试（契约 §4.4）：存整串。
// 从 X 的响应走到 meta.json、note.json：解析 → 上报 → 帖子缓存与串推缓存 → 入队 → 落盘 → 索引 → 搜索。响应是构造的，结构与真实响应相同。
// 实现之前显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryDir } from "../helpers/memory_fs.ts";
import { HEAD, OTHER, USER, detailResponse, moreResponse, postId, range, rawPost, threadModule } from "../helpers/thread_samples.ts";
import { checkMeta, checkNote } from "../contract/material_validator.ts";
import { buildCaptureRequests, parseReportCapture } from "../../src/lib/messaging/capture_requests.ts";
import { computeMarks, parseMarksReply } from "../../src/lib/messaging/mark_requests.ts";
import * as requests from "../../src/lib/messaging/save_requests.ts";
import { addToPostCache, memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { queryMaterials } from "../../src/lib/ui/material_query.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { executeUpdateNote } from "../../src/lib/workspace/material_edit.ts";
import { scanMaterial } from "../../src/lib/workspace/material_scan.ts";
import { executeSaveMaterial } from "../../src/lib/workspace/material_writer.ts";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";
import { MAX_TASK_BYTES, memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import { parseXResponse } from "../../src/lib/x/timeline.ts";

const CACHE = join(import.meta.dirname, "..", "..", "src", "lib", "store", "thread_cache.ts");
const options = existsSync(CACHE) ? {} : { todo: "待实现" };
const save = requests as any;
const EXTENSION = "abcdefghijklmnopabcdefghijklmnop";
const SENDER = { id: EXTENSION, url: `https://x.com/writer/status/${HEAD}`, origin: "https://x.com", tab: { id: 1, url: `https://x.com/writer/status/${HEAD}` } } as never;
const zh = (text: string) => ({ grok_translated_post_with_availability: { is_available: true, data: { translation: text, destination_language: "zh", source_language: "en" } } });

async function workspace() {
  const { addToThreadCache, memoryThreadCache } = await import(CACHE);
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const cache = memoryPostCache();
  const threads = memoryThreadCache();
  let clock = Date.parse("2026-12-30T08:00:00.000Z");
  const read = (name: string): any => {
    try {
      return JSON.parse((root.file(`materials/x/${HEAD}/${name}`) as unknown as { content: string }).content);
    } catch {
      return null;
    }
  };
  const w = {
    root,
    cache,
    read,
    async see(body: string, operation: "TweetDetail" | "HomeTimeline" = "TweetDetail"): Promise<void> {
      for (const message of buildCaptureRequests(operation, 200, 1, parseXResponse(operation, body))) {
        const report = parseReportCapture(JSON.parse(JSON.stringify(message)), SENDER, EXTENSION) as any;
        assert.ok(report !== null && report.result.status === "ok", "上报没有通过校验");
        await addToPostCache(cache, report.result.posts, report.result.users, clock);
        await addToThreadCache(threads, report.result.posts, report.result.threads ?? [], clock);
      }
    },
    async accept(whole = true): Promise<{ reply: any; task: any }> {
      clock += 60_000;
      const queue = memoryQueueStore();
      const deps = { cache, threads, queue, workspaceId: "11111111-1111-4111-8111-111111111111", tabId: 1, uuid: () => crypto.randomUUID(), now: new Date(clock) };
      const reply = whole ? await save.acceptSaveThread({ type: "save_thread", post_id: HEAD }, deps) : await requests.acceptSavePost({ type: "save_post", post_id: HEAD, download: false }, deps);
      return { reply, task: [...queue.map.values()][0]?.request };
    },
    async run(task: any): Promise<any> {
      const outcome = await executeSaveMaterial(root, task, stamps);
      assert.equal(outcome.status, "saved", JSON.stringify(outcome));
      const [errors, warnings]: [string[], string[]] = [[], []];
      checkMeta(read("meta.json"), HEAD, errors, warnings);
      if (read("note.json") !== null) checkNote(read("note.json"), errors, warnings);
      assert.deepEqual([errors, warnings], [[], []]);
      return read("meta.json");
    },
    async save(whole = true): Promise<any> {
      const { reply, task } = await w.accept(whole);
      assert.equal(reply.status, "queued", JSON.stringify(reply));
      return w.run(task);
    },
    edit: (patch: { tags?: string[]; note?: string }, expected: object) => executeUpdateNote(root, HEAD, patch, stamps, expected),
    async entry(): Promise<any> {
      const scanned = await scanMaterial(root, HEAD);
      assert.ok(scanned.kind === "material");
      return scanned.entry;
    },
  };
  return w;
}
const ids = (meta: any): string[] => meta.thread.posts.map((p: any) => p.post_id);
const nth = (from: number, to: number): string[] => range(from, to, postId);

test("存整串：第一条是素材本身，其余各条按顺序在 thread 里；媒体都在 media 中，按序号对应", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1, { photos: ["a"] }), threadModule([rawPost(2), rawPost(3, { photos: ["b", "c"], video: "v" }), rawPost(4)])));
  const meta = await w.save();
  assert.deepEqual([meta.post_id, meta.text, meta.thread.complete, ids(meta)], [HEAD, "第 1 条正文", true, nth(2, 4)]);
  assert.deepEqual(meta.thread.posts[0], { post_id: postId(2), posted_at: "2026-12-30T08:00:00.000Z", text: "第 2 条正文", lang: "zh", quoted_post_id: null, media: [] });
  assert.deepEqual(meta.thread.posts[1].media, [1, 2, 3]);
  assert.deepEqual(meta.media.map((m: any) => [m.type, m.status]), [["photo", "pending"], ["photo", "pending"], ["photo", "pending"], ["video", "on_demand"]]);
  assert.match(meta.media[3].file, new RegExp(`_writer_${HEAD}_4\\.mp4$`));
});

test("别人的回复、作者回复别人的，都不在整串里", options, async () => {
  const w = await workspace();
  const comment = rawPost(8, { author: OTHER, parent: HEAD, text: "读者的回复" });
  const answer = rawPost(9, { parent: postId(8), replyTo: OTHER, text: "作者的答复" });
  const selfReply = rawPost(10, { author: OTHER, parent: postId(8), replyTo: OTHER, text: "读者又回复自己" });
  await w.see(detailResponse(rawPost(1), threadModule(range(2, 3)), threadModule([comment, answer, selfReply], true, "Tweet")));
  const meta = await w.save();
  assert.deepEqual([ids(meta), meta.thread.complete], [nth(2, 3), true]);
});

test("没有加载完：先存已有的，标为没有存齐；点“显示回复”后再存一次补在末尾，已有的不动", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1, { photos: ["a"] }), threadModule(range(2, 31, (n) => rawPost(n, n === 5 ? { photos: ["b"] } : {})), true)));
  const first = await w.save();
  assert.deepEqual([ids(first).length, first.thread.complete], [30, false]);
  await w.see(moreResponse(postId(2), range(32, 36, (n) => rawPost(n, n === 33 ? { photos: ["c"] } : {}))));
  const second = await w.save();
  assert.deepEqual([ids(second), second.thread.complete], [nth(2, 36), true]);
  assert.deepEqual(second.thread.posts.slice(0, 30), first.thread.posts);
  assert.deepEqual(second.media.slice(0, 2), first.media);
  assert.deepEqual([second.saved_at, second.media.length, second.thread.posts[31].media], [first.saved_at, 3, [2]]);
  // 重新打开页面，X 又只给前 31 条：已经存齐的不会变回去。
  await w.see(detailResponse(rawPost(1), threadModule(range(2, 31), true)));
  assert.deepEqual(await w.save(), second);
});

test("看不出是否齐了就不算齐：没见过串推模块，或中间缺了一条", options, async () => {
  const list = await workspace();
  await list.see(detailResponse(rawPost(1), rawPost(2)));
  assert.equal((await list.save()).thread.complete, false);

  const gap = await workspace();
  await gap.see(detailResponse(rawPost(1), threadModule([rawPost(2), rawPost(4), rawPost(5)])));
  const meta = await gap.save();
  assert.deepEqual([ids(meta), meta.thread.complete], [[postId(2)], false]);
});

test("从中间一条打开：前面的是独立条目，后面的在模块里，也能存下整串", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), rawPost(2), rawPost(3), threadModule(range(4, 6))));
  const meta = await w.save();
  assert.deepEqual([ids(meta), meta.thread.complete], [nth(2, 6), true]);
});

test("分叉：取 X 放在串推里的那一支；看不出来时取较早的", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), threadModule([rawPost(2), rawPost(5, { parent: postId(2) })]), threadModule([rawPost(4, { parent: postId(2) })], false, "Tweet")));
  assert.deepEqual(ids(await w.save()), [postId(2), postId(5)]);
  const unknown = await workspace();
  await unknown.see(detailResponse(rawPost(1), rawPost(3, { parent: HEAD }), rawPost(2)));
  assert.deepEqual(ids(await unknown.save()), [postId(2)]);
});

test("以前只存了第一条：再存整串时合到同一条素材，标签、备注与保存时间都在", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1, { photos: ["a"], extra: zh("第一条译文") }), threadModule(range(2, 3))));
  const single = await w.save(false);
  assert.equal(Object.hasOwn(single, "thread"), false);
  assert.equal((await w.edit({ tags: ["选题"], note: "我的备注" }, { tags: [], note: "" })).status, "done");
  const { thread, ...rest } = await w.save();
  assert.deepEqual([rest, thread.posts.length], [single, 2]);
  assert.deepEqual([w.read("note.json").tags, w.read("note.json").note], [["选题"], "我的备注"]);
  // 反过来：存了整串，再点单条的“存素材”，整串不变。
  const before = w.read("meta.json");
  assert.deepEqual(await w.save(false), before);
});

test("译文：每条各自的译文存进 note.json 的 thread_translations；后来才有的补上，已有的不改；编辑备注不丢", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1, { extra: zh("译一") }), threadModule([rawPost(2, { extra: zh("译二") }), rawPost(3)])));
  await w.save();
  const note = w.read("note.json");
  assert.equal(note.translation.text, "译一");
  assert.deepEqual(Object.keys(note.thread_translations), [postId(2)]);
  assert.deepEqual([note.thread_translations[postId(2)].text, note.thread_translations[postId(2)].engine], ["译二", "x_grok"]);
  await w.see(detailResponse(rawPost(1), threadModule([rawPost(2, { extra: zh("改过的译二") }), rawPost(3, { extra: zh("译三") })])));
  await w.save();
  assert.equal((await w.edit({ note: "备注" }, { note: "" })).status, "done");
  const after = w.read("note.json").thread_translations;
  assert.deepEqual([after[postId(2)].text, after[postId(3)].text], ["译二", "译三"]);
});

test("每条各自的链接、引用、长文标题与开头的“@某人”", options, async () => {
  const w = await workspace();
  const quotedId = "1000000000000009001";
  const quoted = { ...rawPost(1, { id: quotedId, author: OTHER, text: "被引用的原文" }) } as any;
  quoted.legacy.conversation_id_str = quotedId;
  const second = rawPost(2, {
    text: "@reader @someone 你好 https://t.co/a1",
    legacy: { display_text_range: [17, 39], entities: { urls: [{ url: "https://t.co/a1", expanded_url: "https://example.com/a" }] } },
    extra: { quoted_status_result: { result: quoted } },
  });
  // 自己写的 @：没有被 X 藏起来的，不当作自动带上的。
  const third = rawPost(3, { text: "@reader 谢谢你", legacy: { display_text_range: [0, 11] } });
  const fourth = rawPost(4, { text: "https://t.co/b2", extra: { article: { article_results: { result: { rest_id: "55001", title: "一篇长文", preview_text: "摘要" } } } } });
  await w.see(detailResponse(rawPost(1), threadModule([second, third, fourth])));
  const [two, three, four] = (await w.save()).thread.posts;
  assert.equal(two.text, "@reader @someone 你好 https://t.co/a1");
  assert.equal(two.reply_prefix, "@reader @someone ");
  assert.deepEqual(two.links, [{ url: "https://t.co/a1", expanded_url: "https://example.com/a" }]);
  assert.deepEqual([two.quoted_post_id, two.quoted.post_id, two.quoted.text], [quotedId, quotedId, "被引用的原文"]);
  assert.equal(Object.hasOwn(three, "reply_prefix"), false);
  assert.equal(four.article_title, "一篇长文");
});

test("边栏：整串是一条素材，每一条的正文、译文、引用都能搜到", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), threadModule([rawPost(2, { text: "只在第二条里的词", extra: zh("只在译文里的词") }), rawPost(3)], true)));
  await w.save();
  const entry = await w.entry();
  assert.deepEqual([entry.thread.complete, entry.thread.posts.map((p: any) => p.translation?.text ?? null)], [false, ["只在译文里的词", null]]);
  const find = (text: string): number => queryMaterials([entry], { text, tags: [], media: null, author_id: null }).length;
  assert.deepEqual([find("第二条里"), find("译文里的词"), find("没有这句")], [1, 1, 0]);
});

test("中断后重放：结果与执行一次相同；再存一次没有变化时不写文件", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1, { photos: ["a"] }), threadModule([rawPost(2, { photos: ["b"], extra: zh("译二") })])));
  const { task } = await w.accept();
  const once = await w.run(task);
  const note = w.read("note.json");
  assert.deepEqual([await w.run(task), w.read("note.json")], [once, note]);
  const again = await executeSaveMaterial(w.root, (await w.accept()).task, memoryStampStore());
  assert.ok(again.status === "saved" && again.wrote.length === 0);
});

test("很长的串：超过任务大小或 200 条时存前面的，标为没有存齐；不整串拒绝", options, async () => {
  const big = await workspace();
  await big.see(detailResponse(rawPost(1), threadModule(range(2, 60, (n) => rawPost(n, { text: "长".repeat(20_000) })))));
  const { reply, task } = await big.accept();
  assert.equal(reply.status, "queued", JSON.stringify(reply));
  assert.ok(new TextEncoder().encode(JSON.stringify(task)).length <= MAX_TASK_BYTES);
  const cut = await big.run(task);
  assert.ok(ids(cut).length >= 5 && ids(cut).length < 59);
  assert.deepEqual([ids(cut), cut.thread.complete], [nth(2, ids(cut).length + 1), false]);

  const many = await workspace();
  await many.see(detailResponse(rawPost(1), threadModule(range(2, 230))));
  const meta = await many.save();
  assert.deepEqual([ids(meta).length, meta.thread.complete], [199, false]);
});

test("某一条的数据不在缓存里或不能保存：存到它前面为止", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), threadModule([rawPost(2), rawPost(3, { legacy: { created_at: null } }), rawPost(4)])));
  const meta = await w.save();
  assert.deepEqual([ids(meta), meta.thread.complete], [[postId(2)], false]);
  const evicted = await workspace();
  await evicted.see(detailResponse(rawPost(1), threadModule(range(2, 4))));
  evicted.cache.map.delete(postId(4));
  assert.deepEqual(ids(await evicted.save()), nth(2, 3));
});

test("save_thread 只带第一条的 ID；来源、ID 不对时拒绝；不是串推、没有选文件夹时说明原因", options, async () => {
  assert.deepEqual(save.buildSaveThread(HEAD), { type: "save_thread", post_id: HEAD });
  assert.deepEqual(save.parseSaveThread({ type: "save_thread", post_id: HEAD, posts: [postId(2)], text: "伪造" }, SENDER, EXTENSION), { ok: true, request: { type: "save_thread", post_id: HEAD } });
  assert.equal(save.parseSaveThread({ type: "save_post", post_id: HEAD }, SENDER, EXTENSION), null);
  assert.equal(save.parseSaveThread({ type: "save_thread", post_id: "../x" }, SENDER, EXTENSION).ok, false);
  assert.equal(save.parseSaveThread({ type: "save_thread", post_id: HEAD }, { id: EXTENSION, url: "https://example.com/" }, EXTENSION).ok, false);
  const w = await workspace();
  await w.see(detailResponse(rawPost(1)));
  assert.equal((await w.accept()).reply.status, "rejected");
});

test("伪造的串推信息不能越权：不合规的只丢这一段；别的作者的帖子连不进来", options, async () => {
  const parsed = parseXResponse("TweetDetail", detailResponse(rawPost(1), threadModule(range(2, 3)))) as any;
  const [message] = buildCaptureRequests("TweetDetail", 200, 1, parsed) as any[];
  for (const bad of ["x", [{ conversation_id: "../a", post_ids: [postId(2)], more: false }], [{ conversation_id: HEAD, post_ids: ["<b>"], more: false }], [{ conversation_id: HEAD, post_ids: [postId(2)], more: "no" }]]) {
    const report = parseReportCapture({ ...message, result: { ...message.result, threads: bad } }, SENDER, EXTENSION) as any;
    assert.deepEqual([report.result.posts.length, report.result.threads ?? []], [3, []]);
  }
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), threadModule([rawPost(2, { author: OTHER, replyTo: OTHER, parent: HEAD }), rawPost(3)])));
  assert.equal((await w.accept()).reply.status, "rejected");
});

test("网页标记：存了整串时多一两个布尔值，不含条数与文字；普通素材没有", options, async () => {
  const w = await workspace();
  await w.see(detailResponse(rawPost(1), threadModule(range(2, 3), true)));
  await w.save();
  const marks = computeMarks([HEAD, postId(2)], [await w.entry()]) as any;
  assert.deepEqual([marks[HEAD].thread_saved, marks[HEAD].thread_partial], [true, true]);
  assert.ok(Object.values(marks[HEAD]).every((v) => typeof v === "boolean"));
  assert.equal(marks[postId(2)].saved, false);
  assert.deepEqual(parseMarksReply({ status: "ok", marks }, [HEAD]), { [HEAD]: marks[HEAD] });
  await w.see(moreResponse(postId(2), [rawPost(4)]));
  await w.save();
  const done = computeMarks([HEAD], [await w.entry()]) as any;
  assert.deepEqual([done[HEAD].thread_saved, Object.hasOwn(done[HEAD], "thread_partial")], [true, false]);
});

test("进度：写明已存多少条；没有存齐时写“可能不完整”；超过 100 个媒体也能显示", options, () => {
  const saved = { type: "material_progress", post_id: HEAD, state: "saved", translated: false, unchanged: false, article_partial: false };
  const manager = { id: EXTENSION, url: `chrome-extension://${EXTENSION}/manager.html` };
  const text = (thread: unknown): string => {
    const p = requests.parseMaterialProgress({ ...saved, thread }, manager, EXTENSION) as any;
    return save.savedStatusText(p.unchanged, p.article_partial, p.thread);
  };
  assert.equal(text({ count: 24, complete: true }), "已存 24 条");
  assert.equal(text({ count: 31, complete: false }), "已存 31 条，可能不完整");
  assert.equal(text({ count: "31", complete: false }), "已保存");
  const media = { type: "material_progress", post_id: HEAD, state: "media", done: 120, total: 150, too_large: 0, failed: 0, percent: null, note: null, videos: 0, unchanged: false, video_missing: false, gif_missing: false, article_partial: false, thread: { count: 60, complete: true } };
  assert.equal(requests.mediaStatusText(requests.parseMaterialProgress(media, manager, EXTENSION) as any), "已存 60 条 · 媒体 120/150");
});

test("串推缓存有上限，淘汰最久没看到的", options, async () => {
  const { addToThreadCache, memoryThreadCache } = await import(CACHE);
  const store = memoryThreadCache();
  for (let i = 0; i < 4; i++) {
    const raw = rawPost(2, { id: `900000000000000010${i}`, parent: `90000000000000000${i}` }) as any;
    raw.legacy.conversation_id_str = `90000000000000000${i}`;
    const parsed = parseXResponse("TweetDetail", detailResponse(raw)) as any;
    await addToThreadCache(store, parsed.posts, [], i, 3);
  }
  assert.deepEqual([await store.count(), await store.get("900000000000000000")], [3, undefined]);
  await store.clear();
  assert.equal(await store.count(), 0);
});

test("工作空间的说明写明整串", options, () => {
  assert.match(README_TEMPLATE, /thread_translations/);
  assert.match(README_TEMPLATE, /complete/);
  assert.match(README_TEMPLATE, /整串/);
});
