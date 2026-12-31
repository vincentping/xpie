// 验收测试（契约 §4.3）：保存链接的真实网址与被引用的帖子。
// 从 X 的响应走到 meta.json，经过每一道校验：解析 → 上报 → 帖子缓存 → 入队 → 落盘 → 索引 → 搜索。响应是构造的，字段位置与脱敏样本相同。
// 实现之前显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { MemoryDir } from "../helpers/memory_fs.ts";
import { checkMeta } from "../contract/material_validator.ts";
import { buildCaptureRequests, parseReportCapture } from "../../src/lib/messaging/capture_requests.ts";
import { acceptSavePost, type SaveMaterialTask } from "../../src/lib/messaging/save_requests.ts";
import { addToPostCache, memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { queryMaterials } from "../../src/lib/ui/material_query.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { scanMaterial } from "../../src/lib/workspace/material_scan.ts";
import { executeSaveMaterial } from "../../src/lib/workspace/material_writer.ts";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";
import { memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import { parseXResponse } from "../../src/lib/x/timeline.ts";

const options = existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "ui", "note_draft.ts")) ? {} : { todo: "待实现" };
const EXTENSION = "abcdefghijklmnopabcdefghijklmnop";
const SENDER = { id: EXTENSION, url: "https://x.com/home", origin: "https://x.com", tab: { id: 1, url: "https://x.com/home" } } as never;
const [A, B] = ["1000000000000000901", "1000000000000000902"];
const url = (short: string, expanded: unknown) => ({ url: `https://t.co/${short}`, expanded_url: expanded, display_url: "…", indices: [0, 1] });

function tweet(id: string, text: string, urls: unknown[], extra: object = {}) {
  return {
    __typename: "Tweet",
    rest_id: id,
    core: { user_results: { result: { __typename: "User", rest_id: `7${id.slice(-1)}`, core: { screen_name: `user_${id.slice(-1)}`, name: `作者 ${id.slice(-1)}` }, legacy: {} } } },
    legacy: { full_text: text, lang: "en", created_at: "Wed Oct 10 20:19:24 +0000 2018", conversation_id_str: id, entities: { urls } },
    ...extra,
  };
}
const response = (result: unknown) =>
  JSON.stringify({ data: { home: { home_timeline_urt: { instructions: [{ type: "TimelineAddEntries", entries: [{ entryId: "tweet-1", content: { itemContent: { itemType: "TimelineTweet", tweet_results: { result } } } }] }] } } } });

function workspace() {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const cache = memoryPostCache();
  const path = `materials/x/${A}/meta.json`;
  return {
    root,
    async see(result: unknown): Promise<void> {
      const parsed = parseXResponse("HomeTimeline", response(result));
      for (const message of buildCaptureRequests("HomeTimeline", 200, 1, parsed)) {
        const report = parseReportCapture(JSON.parse(JSON.stringify(message)), SENDER, EXTENSION);
        assert.ok(report !== null && report.result.status === "ok", "上报没有通过校验");
        await addToPostCache(cache, report.result.posts, report.result.users, Date.now());
      }
    },
    async save(): Promise<Record<string, any>> {
      const queue = memoryQueueStore();
      const reply = await acceptSavePost({ type: "save_post", post_id: A, download: false }, { cache, queue, workspaceId: "11111111-1111-4111-8111-111111111111", tabId: 1, uuid: () => crypto.randomUUID(), now: new Date("2026-12-28T08:00:00.000Z") });
      assert.equal(reply.status, "queued");
      const outcome = await executeSaveMaterial(root, [...queue.map.values()][0]!.request as SaveMaterialTask, stamps);
      assert.equal(outcome.status, "saved");
      const meta = JSON.parse((root.file(path) as unknown as { content: string }).content);
      const errors: string[] = [];
      const warnings: string[] = [];
      checkMeta(meta, A, errors, warnings);
      assert.deepEqual([errors, warnings], [[], []]);
      return meta;
    },
  };
}

test("链接：另存真实网址，原文不变；按正文顺序，不重复，不合规的与不在正文中的不写", options, async () => {
  const text = "看 https://t.co/b2 和 https://t.co/a1 还有 https://t.co/b2 https://t.co/bad";
  const w = workspace();
  await w.see(tweet(A, text, [url("a1", "https://example.com/a?x=1&y=2"), url("b2", "http://example.org/b"), url("b2", "http://example.org/b"), url("bad", "javascript:alert(1)"), url("none", "https://example.com/none")]));
  const meta = await w.save();
  assert.equal(meta.text, text);
  assert.deepEqual(meta.links, [
    { url: "https://t.co/b2", expanded_url: "http://example.org/b" },
    { url: "https://t.co/a1", expanded_url: "https://example.com/a?x=1&y=2" },
  ]);
});

test("长帖：链接取自长帖自己的列表", options, async () => {
  const text = `${"长".repeat(300)} https://t.co/long`;
  const w = workspace();
  await w.see(tweet(A, "长…", [], { note_tweet: { note_tweet_results: { result: { id: "n", text, entity_set: { urls: [url("long", "https://example.com/long")] } } } } }));
  const meta = await w.save();
  assert.deepEqual([meta.text, meta.links], [text, [{ url: "https://t.co/long", expanded_url: "https://example.com/long" }]]);
});

test("没有链接、没有引用时不写这两个字段", options, async () => {
  const w = workspace();
  await w.see(tweet(A, "普通帖子", []));
  const meta = await w.save();
  assert.deepEqual([Object.hasOwn(meta, "links"), Object.hasOwn(meta, "quoted")], [false, false]);
});

test("引用帖：连同被引用帖子的作者、文字、链接一起存；边栏能搜到", options, async () => {
  const w = workspace();
  await w.see(tweet(A, "说得对", [], { quoted_status_result: { result: tweet(B, "被引用的独特原文 https://t.co/q1", [url("q1", "https://example.com/q")]) } }));
  const meta = await w.save();
  assert.deepEqual(meta.quoted, {
    post_id: B,
    posted_at: "2018-10-10T20:19:24.000Z",
    author: { rest_id: "72", handle: "user_2", name: "作者 2" },
    text: "被引用的独特原文 https://t.co/q1",
    lang: "en",
    links: [{ url: "https://t.co/q1", expanded_url: "https://example.com/q" }],
  });
  const scanned = await scanMaterial(w.root, A);
  assert.equal(scanned.kind, "material");
  const entries = scanned.kind === "material" ? [scanned.entry] : [];
  const find = (text: string) => queryMaterials(entries, { text, tags: [], media: null, author_id: null }).length;
  assert.deepEqual([find("独特原文"), find("@user_2"), find("没有这句")], [1, 1, 0]);
});

test("被引用的帖子看不到时只留 ID，照常保存", options, async () => {
  const w = workspace();
  const quoting = tweet(A, "说得对", []);
  Object.assign(quoting.legacy, { quoted_status_id_str: B });
  await w.see(quoting);
  const meta = await w.save();
  assert.deepEqual([meta.quoted_post_id, Object.hasOwn(meta, "quoted")], [B, false]);
});

test("以前存的素材：再存一次就补上，已有的不改", options, async () => {
  const w = workspace();
  const text = "说得对 https://t.co/a1";
  await w.see(tweet(A, text, []));
  const before = await w.save();
  assert.equal(before.links, undefined);
  const quoted = (words: string) => ({ quoted_status_result: { result: tweet(B, words, []) } });
  // 先补链接，之后才看到被引用的帖子（以前只有 ID 的情况由 quoted_post_id 为同一个值时补）。
  await w.see(tweet(A, text, [url("a1", "https://example.com/a")]));
  const first = await w.save();
  assert.deepEqual(first, { ...before, links: [{ url: "https://t.co/a1", expanded_url: "https://example.com/a" }] });
  const other = workspace();
  const only = tweet(A, text, []);
  Object.assign(only.legacy, { quoted_status_id_str: B });
  await other.see(only);
  await other.save();
  await other.see(tweet(A, text, [], quoted("原文")));
  assert.equal((await other.save()).quoted.text, "原文");
  await other.see(tweet(A, text, [], quoted("后来改过的原文")));
  assert.equal((await other.save()).quoted.text, "原文");
});

test("工作空间的说明写明这两个字段", options, () => {
  assert.match(README_TEMPLATE, /links/);
  assert.match(README_TEMPLATE, /quoted/);
});
