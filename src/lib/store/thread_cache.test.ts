import { test } from "node:test";
import assert from "node:assert/strict";
import { HEAD, OTHER, detailResponse, moreResponse, postId, range, rawPost, threadModule } from "../../../tests/helpers/thread_samples.ts";
import { parseXResponse } from "../x/timeline.ts";
import { addToThreadCache, createRecentThreads, memoryThreadCache, threadChain, type ThreadEntry } from "./thread_cache.ts";

function parse(body: string) {
  const parsed = parseXResponse("TweetDetail", body);
  assert.ok(parsed.status === "ok");
  return { posts: parsed.posts, threads: parsed.threads ?? [] };
}
async function chainAfter(...bodies: string[]) {
  const store = memoryThreadCache();
  for (const body of bodies) {
    const { posts, threads } = parse(body);
    await addToThreadCache(store, posts, threads, 1);
  }
  return threadChain((await store.get(HEAD))!);
}
const nth = (from: number, to: number): string[] => range(from, to, postId);
const entry = (more: Partial<ThreadEntry>): ThreadEntry => ({ conversation_id: "1", replies: [], shown: [], tail: null, seen_at: 0, ...more });

test("要点几次“显示回复”的长串：每次都接上，最后一次才算齐", async () => {
  const [a, b, c] = [detailResponse(rawPost(1), threadModule(range(2, 31), true)), moreResponse(postId(2), range(32, 61), true), moreResponse(postId(2), range(62, 70))];
  assert.deepEqual(await chainAfter(a, b), { post_ids: nth(1, 61), complete: false });
  assert.deepEqual(await chainAfter(a, b, c), { post_ids: nth(1, 70), complete: true });
});

test("存齐之后又带着“后面还有”出现，或作者又续写：不再算齐", async () => {
  const done = detailResponse(rawPost(1), threadModule(range(2, 5)));
  assert.equal((await chainAfter(done)).complete, true);
  assert.equal((await chainAfter(done, detailResponse(rawPost(1), threadModule(range(2, 5), true)))).complete, false);
  assert.deepEqual(await chainAfter(done, detailResponse(rawPost(1), rawPost(6))), { post_ids: nth(1, 6), complete: false });
});

test("模块中有一条读不出来：不能说后面没有了", () => {
  const broken = { ...rawPost(4), legacy: undefined };
  assert.deepEqual(parse(detailResponse(rawPost(1), threadModule([rawPost(2), rawPost(3), broken]))).threads, [{ conversation_id: HEAD, post_ids: nth(2, 3), more: true }]);
});

test("分叉按 ID 的数值取较早的；首尾相接的伪造数据不会死循环", () => {
  assert.deepEqual(threadChain(entry({ replies: [["100", "1"], ["99", "1"]] })).post_ids, ["1", "99"]);
  assert.deepEqual(threadChain(entry({ replies: [["2", "1"], ["3", "2"], ["1", "3"], ["2", "3"]], shown: ["1", "2"] })).post_ids, ["1", "2", "3"]);
  assert.deepEqual(threadChain(entry({ tail: "1" })), { post_ids: ["1"], complete: false });
});

test("网页内存中的串推：读到至少两条才有，只认第一条的 ID", () => {
  const recent = createRecentThreads();
  const add = (body: string): void => {
    const { posts, threads } = parse(body);
    recent.add(posts, threads);
  };
  add(detailResponse(rawPost(1), threadModule([rawPost(8, { author: OTHER, parent: HEAD })], true, "Tweet")));
  assert.equal(recent.state(HEAD), null);
  add(detailResponse(rawPost(1), threadModule(range(2, 3), true)));
  assert.deepEqual([recent.state(HEAD), recent.state(postId(2))], ["more", null]);
  add(moreResponse(postId(2), range(4, 5)));
  assert.equal(recent.state(HEAD), "complete");
});
