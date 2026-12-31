// 验收测试：用户点 X 翻译按钮后得到的译文（架构 §5a）。
// 实现之前显示为 TODO。端到端见 tests/e2e/material_loop.spec.ts。
//
// 接口：
// - lib/x/grok_translation.ts
//     isTranslationRequest(url: string, method: unknown, base: string): boolean
//     parseClickedTranslation(requestBody: string | null, responseBody: string): { post_id; text; target } | null
// - lib/intercept/request_hooks.ts：HookOptions.onTranslation?(status: number, requestBody: string | null, body: string): void，只看 fetch
// - lib/messaging/capture_requests.ts
//     parseReportTranslation(message, sender, extensionId): { type: "report_translation"; post_id; text; target } | null
// - lib/store/post_cache.ts
//     addClickedTranslation(store, { post_id, text, target }, now: number): Promise<void>

import { TRANSLATION_TARGETS } from "../../src/lib/workspace/material_format.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { installRequestHooks } from "../../src/lib/intercept/request_hooks.ts";
import * as captureModule from "../../src/lib/messaging/capture_requests.ts";
import * as cacheModule from "../../src/lib/store/post_cache.ts";
import type { XPost, XUser } from "../../src/lib/x/timeline.ts";

const MODULE = join(import.meta.dirname, "..", "..", "src", "lib", "x", "grok_translation.ts");
const ready = existsSync(MODULE);
const options = ready ? {} : { todo: "待实现" };

type Clicked = { post_id: string; text: string; target: string };
type Api = {
  isTranslationRequest(url: string, method: unknown, base: string): boolean;
  parseClickedTranslation(requestBody: string | null, responseBody: string): Clicked | null;
};
const api = (ready ? await import(pathToFileURL(MODULE).href) : {}) as Api;
const { parseReportTranslation } = captureModule as unknown as { parseReportTranslation(message: unknown, sender: unknown, extensionId: string): (Clicked & { type: string }) | null };
const { addClickedTranslation } = cacheModule as unknown as { addClickedTranslation(store: cacheModule.PostCacheStore, clicked: Clicked, now: number): Promise<void> };

const ID = "1870000000000000001";
const URL_ = "https://api.x.com/2/grok/translation.json";
const BASE = "https://x.com/home";
const request = (patch: object = {}) => JSON.stringify({ content_type: "POST", id: ID, dst_lang: "zh", ...patch });
const response = (text: unknown = "译文") => JSON.stringify({ result: { content_type: "POST", text, entities: {} } });

test("只认这一个请求：主机、路径、方法都要相符", options, () => {
  assert.equal(api.isTranslationRequest(URL_, "POST", BASE), true);
  assert.equal(api.isTranslationRequest(URL_, "post", BASE), true, "fetch 的方法名不分大小写");
  for (const [url, method] of [
    [URL_, "GET"], [URL_, undefined], ["/2/grok/translation.json", "POST"], ["http://api.x.com/2/grok/translation.json", "POST"],
    ["https://api.x.com.example.com/2/grok/translation.json", "POST"], ["https://api.x.com/2/grok/translation.json/x", "POST"], ["https://api.x.com/2/grok/add_response.json", "POST"],
  ] as const) assert.equal(api.isTranslationRequest(url, method, BASE), false, `${String(method)} ${url}`);
});

test("帖子 ID 与目标语言取自请求体，译文取自响应；实体按正文的规则还原", options, () => {
  assert.deepEqual(api.parseClickedTranslation(request(), response("甲 &amp; 乙\n第二行")), { post_id: ID, text: "甲 & 乙\n第二行", target: "zh-Hans" });
  for (const dst_lang of ["zh-Hant", "zh-hant"]) assert.equal(api.parseClickedTranslation(request({ dst_lang }), response())?.target, "zh-Hant");
});

const english = "todo" in options || !(TRANSLATION_TARGETS as readonly string[]).includes("en") ? { todo: "待保存英文译文" } : {};
test("点 X 的翻译按钮得到的英文译文同样保存", english, () => {
  assert.deepEqual(api.parseClickedTranslation(request({ dst_lang: "en" }), response("Shipping")), { post_id: ID, text: "Shipping", target: "en" });
});

test("任何一项缺失或不合规就丢弃，不猜", options, () => {
  for (const body of [null, "", "{", "[]", request({ id: undefined }), request({ id: 1870000000000000001 }), request({ id: "../1" }), request({ dst_lang: undefined }), request({ dst_lang: "ja" }), request({ content_type: "BIO" }), request({ content_type: undefined })]) {
    assert.equal(api.parseClickedTranslation(body, response()), null, String(body));
  }
  for (const body of ["", "{", "null", "{}", '{"result":null}', '{"errors":[{}]}', response(""), response("  \n"), response(1), response("x".repeat(50001))]) {
    assert.equal(api.parseClickedTranslation(request(), body), null, body.slice(0, 40));
  }
});

test("网页的请求不受影响；只读这一个请求的请求体", options, async () => {
  const seen: unknown[] = [];
  const operations: string[] = [];
  const calls: unknown[][] = [];
  const reply = new Response(response(), { status: 200 });
  const target = {
    fetch: (async (...args: unknown[]) => {
      calls.push(args);
      return calls.length === 1 ? reply : new Response(response(), { status: 200 });
    }) as typeof fetch,
    XMLHttpRequest: class { open(): void {} setRequestHeader(): void {} } as never,
    location: { href: BASE },
  };
  installRequestHooks(target, (operation) => operations.push(operation), { onTranslation: (...args: unknown[]) => seen.push(args) } as never);
  const init = { method: "POST", body: request() };
  const result = await target.fetch(URL_, init);
  assert.equal(result, reply, "网页拿到原来的 Response");
  assert.equal(calls[0]![1], init);
  assert.equal(await result.text(), response());
  const other = { method: "POST", get body(): string { throw new Error("不应读取其他请求的请求体"); } };
  await target.fetch("https://api.x.com/2/grok/add_response.json", other as never);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(seen, [[200, request(), response()]]);
  assert.deepEqual(operations, []);
});

test("上报的校验：只接受 X 页面中的本扩展，只保留约定的字段", options, () => {
  const extension = "abcdefghijklmnopabcdefghijklmnop";
  const sender = { id: extension, url: BASE, tab: { id: 1, url: BASE }, frameId: 0 };
  const message = { type: "report_translation", post_id: ID, text: "译文", target: "zh-Hans" };
  assert.deepEqual(parseReportTranslation({ ...message, source_lang: "en", path: "x" }, sender, extension), message);
  assert.equal(parseReportTranslation(message, { ...sender, id: "other" }, extension), null);
  assert.equal(parseReportTranslation(message, { ...sender, url: "https://example.com/", tab: { id: 1, url: "https://example.com/" } }, extension), null);
  for (const patch of [{ type: "x" }, { post_id: "abc" }, { text: " " }, { text: "x".repeat(50001) }, { target: "ja" }]) assert.equal(parseReportTranslation({ ...message, ...patch }, sender, extension), null, JSON.stringify(patch).slice(0, 40));
});

// —— 写进帖子缓存 ——

const T1 = Date.parse("2026-12-22T08:00:00.000Z");
const T2 = Date.parse("2026-12-22T09:00:00.000Z");
const USER: XUser = { rest_id: "44196397", handle: "example", name: "Example", followers_count: null, following_count: null };
const CLICKED: Clicked = { post_id: ID, text: "点击得到的译文", target: "zh-Hans" };
async function cache(lang: string | null, translation: object | null = null) {
  const store = cacheModule.memoryPostCache();
  const post = {
    id: ID, author_id: "44196397", author_handle: "example", text: "text", lang, created_at: "2026-12-22T07:00:00.000Z", conversation_id: ID,
    in_reply_to_post_id: null, in_reply_to_user_id: null, quoted_post_id: null, retweeted_post_id: null, media: [], translation,
  } as unknown as XPost;
  await cacheModule.addToPostCache(store, [post], [USER], T1);
  return { store, post };
}

test("只更新已在缓存中的帖子；原文语言取缓存中帖子的语言，没有或不合规时为 und", options, async () => {
  for (const [lang, source_lang] of [["ja", "ja"], ["und", "und"], [null, "und"], ["English!", "und"]] as const) {
    const { store } = await cache(lang);
    const before = (await store.get(ID))!;
    await addClickedTranslation(store, CLICKED, T2);
    assert.deepEqual(await store.get(ID), { ...before, translation: { text: CLICKED.text, target: "zh-Hans", source_lang, translated_at: "2026-12-22T09:00:00.000Z" } }, String(lang));
  }
  const { store } = await cache("ja");
  await addClickedTranslation(store, { ...CLICKED, post_id: "1870000000000000002" }, T2);
  assert.equal(await store.count(), 1);
});

test("缓存中已有同一目标语言的译文时不替换；目标语言不同时换成新的", options, async () => {
  const own = { text: "自带的译文", target: "zh-Hans", source_lang: "en" };
  const { store } = await cache("en", own);
  await addClickedTranslation(store, CLICKED, T2);
  assert.equal((await store.get(ID))!.translation!.text, "自带的译文");
  await addClickedTranslation(store, { ...CLICKED, text: "點擊得到的譯文", target: "zh-Hant" }, T2);
  assert.deepEqual([(await store.get(ID))!.translation!.text, (await store.get(ID))!.translation!.target], ["點擊得到的譯文", "zh-Hant"]);
});

test("点击得到的译文：帖子再次出现而没有译文时保留；后来有自带译文时换成自带的", options, async () => {
  const { store, post } = await cache("en");
  await addClickedTranslation(store, CLICKED, T1);
  await cacheModule.addToPostCache(store, [{ ...post, translation: null }], [USER], T2);
  assert.equal((await store.get(ID))!.translation!.text, CLICKED.text);
  await cacheModule.addToPostCache(store, [{ ...post, translation: { text: "自带的译文", target: "zh-Hans", source_lang: "en" } } as unknown as XPost], [USER], T2);
  assert.equal((await store.get(ID))!.translation!.text, "自带的译文");
});
