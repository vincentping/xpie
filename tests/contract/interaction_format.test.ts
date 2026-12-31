// 契约测试：互动日志 interactions/YYYY-MM.jsonl（契约 §6）。
// 模块未实现时显示为 TODO。被测模块 src/lib/workspace/interaction_format.ts，接口见 Mod。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Action = { record_id: string; type: string; post_id: string; created_post_id: string | null; at: string };
type Context = { user_id: string | null; handle: string | null; my_handle: string | null; text: string | null; post_text: string | null };
type Interaction = Action & { direction: "out"; user_id: string | null; handle: string | null; my_handle: string | null; text: string | null; post_excerpt: string | null; source: "intercept" };
type Mod = {
  /** 相对工作空间根目录的路径段，年月取 at 的 UTC 日期。at 不是 UTC 时间时抛出。 */
  interactionPath(at: string): string[];
  /** 生成一条记录；类型、ID、时间不合规，或正文超长时抛出。 */
  buildInteraction(action: Action, context: Context): Interaction;
  /** 显示用：去掉取消的点赞、转发和取消记录本身，按时间从新到旧。输入不要求有序，record_id 重复的只算一条。 */
  activeInteractions(records: readonly Interaction[]): Interaction[];
};
const PATH = join(import.meta.dirname, "..", "..", "src", "lib", "workspace", "interaction_format.ts");
const ready = existsSync(PATH);
const m = (ready ? await import(pathToFileURL(PATH).href) : {}) as Mod;
const options = ready ? {} : { todo: "待实现" };

const P = "1870000000000000001";
const OWN = "1870000000000000002";
const AT = "2026-12-22T08:00:00.000Z";
const LIKE: Action = { record_id: `like_${P}_1`, type: "like", post_id: P, created_post_id: null, at: AT };
const CONTEXT: Context = { user_id: "44196397", handle: "example", my_handle: "me", text: null, post_text: "Shipping is a feature." };

test("路径按 UTC 月份", options, () => {
  assert.deepEqual(m.interactionPath(AT), ["interactions", "2026-12.jsonl"]);
  assert.throws(() => m.interactionPath("2026-12"));
});

test("字段与契约一致；不知道的写 null", options, () => {
  assert.deepEqual(m.buildInteraction(LIKE, CONTEXT), { ...LIKE, direction: "out", user_id: "44196397", handle: "example", my_handle: "me", text: null, post_excerpt: "Shipping is a feature.", source: "intercept" });
  const reply = m.buildInteraction({ record_id: `reply_${OWN}`, type: "reply", post_id: P, created_post_id: OWN, at: AT }, { user_id: null, handle: null, my_handle: null, text: "同意", post_text: null });
  assert.deepEqual([reply.user_id, reply.handle, reply.my_handle, reply.text, reply.post_excerpt], [null, null, null, "同意", null]);
});

test("原帖开头最多 200 个字符，不截断在一个字符中间", options, () => {
  assert.equal(m.buildInteraction(LIKE, { ...CONTEXT, post_text: "😀".repeat(300) }).post_excerpt, "😀".repeat(200));
});

test("不合规时抛出", options, () => {
  for (const patch of [{ type: "follow" }, { post_id: "../1" }, { created_post_id: "x" }, { at: "昨天" }, { record_id: "" }]) assert.throws(() => m.buildInteraction({ ...LIKE, ...patch }, CONTEXT), JSON.stringify(patch));
  assert.throws(() => m.buildInteraction(LIKE, { ...CONTEXT, user_id: "example" }));
  assert.throws(() => m.buildInteraction(LIKE, { ...CONTEXT, text: "x".repeat(25001) }));
});

test("显示：取消的点赞与转发不出现，取消后再点的出现，重复的只算一条", options, () => {
  const make = (type: string, minute: number, post_id = P) => m.buildInteraction({ record_id: `${type}_${post_id}_${minute}`, type, post_id, created_post_id: null, at: `2026-12-22T08:${String(minute).padStart(2, "0")}:00.000Z` }, CONTEXT);
  const ids = (list: Interaction[]) => m.activeInteractions(list).map((r) => r.record_id);
  assert.deepEqual(ids([make("like", 1), make("unlike", 2)]), []);
  assert.deepEqual(ids([make("like", 3), make("unlike", 2), make("like", 1)]), [`like_${P}_3`]);
  assert.deepEqual(ids([make("unlike", 1), make("like", 2), make("like", 2)]), [`like_${P}_2`], "没有对应的取消不影响之后的");
  assert.deepEqual(ids([make("like", 1), make("repost", 2), make("unrepost", 3), make("unlike", 4, OWN)]), [`like_${P}_1`]);
  assert.deepEqual(ids([make("like", 1), make("reply", 5), make("quote", 3)]), [`reply_${P}_5`, `quote_${P}_3`, `like_${P}_1`]);
});
