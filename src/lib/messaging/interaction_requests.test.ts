// report_interaction 的生成、校验与补全。
import { test } from "node:test";
import assert from "node:assert/strict";
import { addToPostCache, memoryPostCache } from "../store/post_cache.ts";
import type { ActionRecord } from "../x/actions.ts";
import { DEFAULT_SETTINGS } from "../workspace/settings.ts";
import { MAX_INTERACTION_TASKS, memoryQueueStore } from "../workspace/write_queue.ts";
import { acceptInteraction, buildReportInteractions, isUsersChanged, parseReportInteraction, type ReportInteraction } from "./interaction_requests.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const SENDER = { id: EXT, tab: { id: 7 }, url: "https://x.com/home" };
const WS = "11111111-1111-4111-8111-111111111111";
const AT = "2026-12-22T08:00:00.000Z";
const NOW = new Date(AT);
const LIKE: ActionRecord = { record_id: `like_11_${NOW.getTime()}`, type: "like", post_id: "11", created_post_id: null, at: AT };
const REPLY: ActionRecord = { record_id: "reply_30", type: "reply", post_id: "11", created_post_id: "30", at: AT };
const QUOTE: ActionRecord = { record_id: "quote_30", type: "quote", post_id: "12", created_post_id: "30", at: AT };
const CREATED = { text: "谢谢", reply_user_id: "9", reply_handle: "other" };

test("内容脚本：每条记录一个请求；正文只给回复与引用，对方只给回复", () => {
  assert.deepEqual(buildReportInteractions([LIKE], null, "me"), [{ type: "report_interaction", record: LIKE, my_handle: "me", text: null, user_id: null, handle: null }]);
  const both = buildReportInteractions([REPLY, QUOTE], CREATED, null);
  assert.deepEqual(both.map((r) => [r.record.type, r.text, r.user_id, r.handle, r.my_handle]), [["reply", "谢谢", "9", "other", null], ["quote", "谢谢", null, null, null]]);
  for (const request of both) assert.deepEqual(parseReportInteraction(request, SENDER, EXT), request);
});

test("校验来源、字段与长度；按字段生成新对象", () => {
  const good = buildReportInteractions([REPLY], CREATED, "me")[0]!;
  assert.deepEqual(parseReportInteraction({ ...good, extra: 1 }, SENDER, EXT), good);
  assert.equal(parseReportInteraction(good, { ...SENDER, id: "other" }, EXT), null);
  assert.equal(parseReportInteraction(good, { ...SENDER, url: "https://example.com/" }, EXT), null);
  const bad: Array<Partial<Record<keyof ReportInteraction, unknown>>> = [
    { type: "report_action" }, { record: { ...REPLY, type: "follow" } }, { record: { ...REPLY, post_id: "x" } }, { my_handle: "a b" }, { my_handle: 1 },
    { handle: "<b>" }, { user_id: "x" }, { text: 1 }, { text: "长".repeat(25001) }, { record: LIKE },
  ];
  for (const patch of bad) assert.equal(parseReportInteraction({ ...good, ...patch }, SENDER, EXT), null, JSON.stringify(patch).slice(0, 80));
});

async function cacheWithPost() {
  const cache = memoryPostCache();
  const post = {
    id: "11", author_id: "100", author_handle: "author", text: "原帖正文", lang: "zh", created_at: AT, conversation_id: "11", in_reply_to_post_id: null, in_reply_to_user_id: null,
    quoted_post_id: null, retweeted_post_id: null, media: [], translation: null, article: null,
    links: [],
  };
  await addToPostCache(cache, [post], [], 1);
  return cache;
}
const like = buildReportInteractions([LIKE], null, "me")[0]!;

test("补全：对方与原帖开头取自帖子缓存；回复优先用响应中的对方；缓存中没有时写 null", async () => {
  const queue = memoryQueueStore();
  const deps = { cache: await cacheWithPost(), queue, workspaceId: WS, settings: undefined, now: NOW };
  await acceptInteraction(like, deps);
  await acceptInteraction(buildReportInteractions([REPLY], CREATED, "me")[0]!, deps);
  await acceptInteraction(buildReportInteractions([QUOTE], CREATED, "me")[0]!, deps);
  const records = (await queue.list()).map((t) => (t.request.type === "save_interaction" ? t.request.record : null));
  assert.deepEqual(records.map((r) => [r?.type, r?.user_id, r?.handle, r?.post_excerpt, r?.text]), [
    ["like", "100", "author", "原帖正文", null],
    ["reply", "9", "other", "原帖正文", "谢谢"],
    ["quote", null, null, null, "谢谢"],
  ]);
});

test("同一条报两次只入队一次；没有工作空间、设置关闭时不入队", async () => {
  const queue = memoryQueueStore();
  const deps = { cache: memoryPostCache(), queue, workspaceId: WS as string | null, settings: undefined, now: NOW };
  assert.equal(await acceptInteraction(like, { ...deps, workspaceId: null }), null);
  assert.equal(await acceptInteraction(like, { ...deps, settings: { workspace_id: WS, settings: { ...DEFAULT_SETTINGS, record_interactions: false } } }), null);
  assert.equal((await queue.list()).length, 0);
  assert.equal((await acceptInteraction(like, deps))?.status, "queued");
  await acceptInteraction(like, deps);
  assert.equal((await queue.list()).length, 1);
});

test("漏记：名额已满或队列出错才算；没选文件夹、关闭记录、重复的不算", async () => {
  let missed = 0;
  const onMissed = async (): Promise<void> => void missed++;
  const queue = memoryQueueStore();
  const deps = { cache: memoryPostCache(), queue, workspaceId: WS as string | null, settings: undefined, now: NOW, onMissed };
  await acceptInteraction(like, { ...deps, workspaceId: null });
  await acceptInteraction(like, { ...deps, settings: { workspace_id: WS, settings: { ...DEFAULT_SETTINGS, record_interactions: false } } });
  await acceptInteraction(like, deps);
  await acceptInteraction(like, deps);
  assert.equal(missed, 0);
  const broken = { ...queue, get: async () => { throw new Error("x"); }, list: async () => { throw new Error("x"); }, put: async () => { throw new Error("x"); } };
  assert.equal((await acceptInteraction(like, { ...deps, queue: broken }))?.status, "rejected");
  assert.equal(missed, 1);
  const full = memoryQueueStore();
  for (let i = 0; i < MAX_INTERACTION_TASKS; i++) full.map.set(String(i), { task_id: String(i), seq: i, workspace_id: WS, tab_id: null, queued_at: "", bytes: 1, request: { type: "save_interaction" } } as never);
  assert.equal((await acceptInteraction(like, { ...deps, queue: full }))?.status, "rejected");
  assert.equal(missed, 2);
});

test("users_changed 只认本扩展 Service Worker 发的", () => {
  const worker = { id: EXT, url: `chrome-extension://${EXT}/background.js` };
  assert.equal(isUsersChanged({ type: "users_changed" }, worker, EXT), true);
  assert.equal(isUsersChanged({ type: "users_changed" }, SENDER, EXT), false);
  assert.equal(isUsersChanged({ type: "queue_changed" }, worker, EXT), false);
});
