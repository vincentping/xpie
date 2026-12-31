// 解析回归：串推的真实响应（已脱敏、裁剪）。
// 三个 fixture 都是帖子详情页的 TweetDetail：complete 24 条一次给齐，另有一段带 ShowMore 的别人的回复；
// more 是 36 条中的前 31 条，串后有 ShowMore；rest 是点“显示回复”后补来的 5 条（TimelineAddToModule）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXResponse, type XPost } from "../../src/lib/x/timeline.ts";

const CACHE = join(import.meta.dirname, "..", "..", "src", "lib", "store", "thread_cache.ts");
const options = existsSync(CACHE) ? {} : { todo: "待实现" };
const load = (name: string): any => {
  const parsed = parseXResponse("TweetDetail", readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "TweetDetail", `20261230_thread_${name}.json`), "utf8"));
  assert.ok(parsed.status === "ok");
  return parsed;
};
/** 不用被测代码，按回复关系数出整串。 */
function chainOf(posts: XPost[]): string[] {
  const head = posts.find((p) => p.conversation_id === p.id && posts.some((q) => q.in_reply_to_post_id === p.id && q.author_id === p.author_id))!;
  const chain = [head.id];
  for (;;) {
    const next = posts.find((p) => p.in_reply_to_post_id === chain.at(-1) && p.author_id === head.author_id);
    if (next === undefined) return chain;
    chain.push(next.id);
  }
}

test("一次给齐的串推：识别出模块中的 23 条，后面没有了；别人的回复不算", options, () => {
  const parsed = load("complete");
  const chain = chainOf(parsed.posts);
  assert.equal(chain.length, 24);
  assert.deepEqual(parsed.threads, [{ conversation_id: chain[0], post_ids: chain.slice(1), more: false }]);
});

test("没给齐的串推：more 为 true；补来的一段接在后面，more 为 false", options, async () => {
  const first = load("more");
  const rest = load("rest");
  const chain = chainOf([...first.posts, ...rest.posts]);
  assert.equal(chain.length, 36);
  assert.deepEqual(first.threads, [{ conversation_id: chain[0], post_ids: chain.slice(1, 31), more: true }]);
  assert.deepEqual(rest.threads, [{ conversation_id: chain[0], post_ids: chain.slice(31), more: false }]);

  const { addToThreadCache, memoryThreadCache, threadChain } = await import(CACHE);
  const store = memoryThreadCache();
  await addToThreadCache(store, first.posts, first.threads, 1);
  assert.deepEqual(threadChain(await store.get(chain[0]!)), { post_ids: chain.slice(0, 31), complete: false });
  await addToThreadCache(store, rest.posts, rest.threads, 2);
  assert.deepEqual(threadChain(await store.get(chain[0]!)), { post_ids: chain, complete: true });
});

test("没有串推的响应没有 threads 字段", options, () => {
  const parsed = parseXResponse("TweetDetail", readFileSync(join(import.meta.dirname, "..", "fixtures", "x", "TweetDetail", "20261219_video_post.json"), "utf8"));
  assert.equal(Object.hasOwn(parsed, "threads"), false);
});
