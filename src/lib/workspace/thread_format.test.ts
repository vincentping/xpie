import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMeta, type MaterialPostInput, type Meta } from "./material_format.ts";
import { withThread } from "./thread_format.ts";

const SAVED = "2026-12-30T08:00:00.000Z";
const post = (n: number, photos: string[] = [], more: Partial<MaterialPostInput> = {}): MaterialPostInput => ({
  id: String(n),
  text: `第 ${n} 条`,
  lang: "zh",
  created_at: "2026-12-30T07:00:00.000Z",
  author: { rest_id: "9", handle: "writer", name: "作者" },
  conversation_id: "1",
  in_reply_to_post_id: n === 1 ? null : String(n - 1),
  quoted_post_id: null,
  media: photos.map((p) => ({ type: "photo", url: `https://pbs.twimg.com/media/${p}.jpg`, variants: [] })),
  ...more,
});
const head = (): Meta => buildMeta(post(1, ["head"]), SAVED);
const thread = (posts: MaterialPostInput[], complete = true) => ({ posts: posts.map((p) => ({ post: p, translation: null })), complete });
const ids = (meta: Meta): string[] => meta.thread?.posts.map((p) => p.post_id) ?? [];

test("超过 400 个媒体：存到放得下的那一条为止，标为没有存齐", () => {
  const many = Array.from({ length: 30 }, (_, i) => post(i + 2, Array.from({ length: 20 }, (_, k) => `${i}_${k}`)));
  const meta = withThread(head(), thread(many));
  // 第一条 1 个，加 19 条各 20 个是 381 个；第 20 条放不下。
  assert.deepEqual([meta.media.length, ids(meta).length, meta.thread?.complete], [381, 19, false]);
  assert.match(meta.media[380]!.file, /_writer_1_381\.jpg$/);
});

test("中间一条不能保存：已有的部分不动；能保存之后再补上", () => {
  const first = withThread(head(), thread([post(2), post(3)], false));
  const bad = post(4, [], { created_at: null });
  const same = withThread(first, thread([post(2), post(3), bad, post(5)]));
  assert.deepEqual(same, first);
  const more = withThread(first, thread([post(2), post(3), post(4), { ...bad, id: "5" }]));
  assert.deepEqual([ids(more), more.thread?.complete], [["2", "3", "4"], false]);
  const all = withThread(more, thread([post(2), post(3), post(4), post(5)]));
  assert.deepEqual([ids(all), all.thread?.complete], [["2", "3", "4", "5"], true]);
});

test("找不到已存的最后一条时不追加；没有追加时存齐的不变回去，没存齐的可以变成存齐", () => {
  const partial = withThread(head(), thread([post(2), post(3)], false));
  assert.equal(withThread(partial, thread([post(2)])), partial);
  const done = withThread(partial, thread([post(2), post(3)]));
  assert.equal(done.thread?.complete, true);
  assert.deepEqual(withThread(done, thread([post(2), post(3)], false)), done);
  // 作者又续写，还没有全部显示。
  assert.equal(withThread(done, thread([post(2), post(3), post(4)], false)).thread?.complete, false);
});

test("同一地址的媒体只有一项；不认识的字段原样保留", () => {
  const meta = withThread(head(), thread([post(2, ["head", "x", "x"])]));
  assert.deepEqual([meta.media.length, meta.thread?.posts[0]?.media], [2, [0, 1]]);
  const later = { ...meta, thread: { ...meta.thread!, later: 1 } } as Meta;
  assert.equal((withThread(later, thread([post(2), post(3)])).thread as unknown as { later: number }).later, 1);
});

test("一条都不能存时没有 thread", () => {
  assert.equal(Object.hasOwn(withThread(head(), thread([post(2, [], { created_at: null })])), "thread"), false);
});
