// 验收测试：只保存 X 的译文，去掉 Chrome 内置翻译。
// 实现之前显示为 TODO。
//
// 接口：
// - PostCacheEntry.translation: { text; target; source_lang; translated_at } | null。translated_at 是扩展看到译文的时间。
// - save_post 只有 post_id 与 download：译文由 Service Worker 从帖子缓存取，网页消息不能带译文。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { addToPostCache, memoryPostCache } from "../../src/lib/store/post_cache.ts";
import { acceptSavePost, parseSavePost } from "../../src/lib/messaging/save_requests.ts";
import { memoryQueueStore } from "../../src/lib/workspace/write_queue.ts";
import type { XPost, XUser } from "../../src/lib/x/timeline.ts";

const ROOT = join(import.meta.dirname, "..", "..");
const ID = "1870000000000000001";
const WS = "11111111-1111-4111-8111-111111111111";
const T1 = Date.parse("2026-12-22T08:00:00.000Z");
const T2 = Date.parse("2026-12-22T09:00:00.000Z");
const ZH = { text: "译文", target: "zh-Hans", source_lang: "en" };
const USER: XUser = { rest_id: "44196397", handle: "example", name: "Example", followers_count: null, following_count: null };

function post(translation: object | null): XPost {
  return {
    id: ID, author_id: "44196397", author_handle: "example", text: "Shipping is a feature", lang: "en", created_at: "2026-12-22T07:00:00.000Z",
    conversation_id: ID, in_reply_to_post_id: null, in_reply_to_user_id: null, quoted_post_id: null, retweeted_post_id: null, media: [], translation,
  } as unknown as XPost;
}
async function cached(...seen: Array<[object | null, number]>) {
  const cache = memoryPostCache();
  for (const [translation, at] of seen) await addToPostCache(cache, [post(translation)], [USER], at);
  return cache;
}
const translationOf = async (cache: Awaited<ReturnType<typeof cached>>) => ((await cache.get(ID)) as { translation?: unknown }).translation;

const probe = await translationOf(await cached([ZH, T1]));
const options = probe === undefined ? { todo: "待把译文写进帖子缓存" } : {};

test("译文随帖子写进缓存，记下看到它的时间", options, async () => {
  assert.deepEqual(probe, { ...ZH, translated_at: "2026-12-22T08:00:00.000Z" });
  assert.equal(await translationOf(await cached([null, T1])), null);
});

test("后来的响应没有译文时保留已有的；有新译文时换成新的，内容相同则时间不变", options, async () => {
  assert.deepEqual(await translationOf(await cached([ZH, T1], [null, T2])), { ...ZH, translated_at: "2026-12-22T08:00:00.000Z" });
  assert.deepEqual(await translationOf(await cached([ZH, T1], [ZH, T2])), { ...ZH, translated_at: "2026-12-22T08:00:00.000Z" });
  const hant = { text: "譯文", target: "zh-Hant", source_lang: "en" };
  assert.deepEqual(await translationOf(await cached([ZH, T1], [hant, T2])), { ...hant, translated_at: "2026-12-22T09:00:00.000Z" });
});

test("收藏：译文取自缓存；网页消息中夹带的译文被忽略", options, async () => {
  const run = async (translation: object | null) => {
    const extension = "abcdefghijklmnopabcdefghijklmnop";
    const sender = { id: extension, url: "https://x.com/home", tab: { id: 1, url: "https://x.com/home" }, frameId: 0 };
    const message = { type: "save_post", post_id: ID, download: false, translation: { text: "伪造的译文", target: "zh-Hans", source_lang: "en", translated_at: "2026-12-22T08:00:00.000Z" } };
    const parsed = parseSavePost(message, sender as never, extension);
    assert.ok(parsed !== null && parsed.ok, JSON.stringify(parsed));
    assert.ok(!("translation" in parsed.request));
    const queue = memoryQueueStore();
    const reply = await acceptSavePost(parsed.request, { cache: await cached([translation, T1]), queue, workspaceId: WS, tabId: 1, uuid: () => "22222222-2222-4222-8222-222222222222", now: new Date(T2) });
    assert.notEqual(reply.status, "rejected");
    const text = JSON.stringify([...queue.map.values()]);
    assert.ok(!text.includes("伪造的译文"));
    return text;
  };
  const withTranslation = await run(ZH);
  assert.ok(withTranslation.includes('"engine":"x_grok"') && withTranslation.includes('"translated_at":"2026-12-22T08:00:00.000Z"'));
  assert.ok((await run(null)).includes('"translation":null'));
});

const removed = !existsSync(join(ROOT, "src", "lib", "translate"));
test("Chrome 内置翻译已删除：源码与产品构建中都没有", removed ? {} : { todo: "待删除 src/lib/translate/" }, () => {
  if (!removed) assert.fail("src/lib/translate/ 还在");
  const files = [
    ...readdirSync(join(ROOT, "src"), { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") || f.endsWith(".html")).map((f) => join(ROOT, "src", f)),
    ...readdirSync(join(ROOT, "dist"), { recursive: true, encoding: "utf8" }).filter((f) => /\.(js|html|json)$/.test(f)).map((f) => join(ROOT, "dist", f)),
  ];
  assert.ok(files.length > 10);
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const marker of ["LanguageDetector", "Translator.create", "chrome_translator", "show_translate_button", "translation_target", "download_model", "report_diagnostic"]) {
      assert.ok(!text.includes(marker), `${file} 中不应出现 ${marker}`);
    }
  }
});
