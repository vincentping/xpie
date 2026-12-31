// 验收测试：素材的搜索与筛选。
// 被测模块 src/lib/ui/material_query.ts（纯函数）：
//   type MaterialQuery = { text: string; tags: readonly string[]; media: "photo" | "animated_gif" | "video" | null; author_id: string | null }
//   queryMaterials(entries, query): MaterialEntry[]       符合全部条件的，保持原来的顺序
//   tagCounts(entries): Array<{ tag: string; count: number }>   按条数从多到少，条数相同按标签文字
// MaterialEntry 新增 tags: string[] 与 note: string。

import { test } from "node:test";
import assert from "node:assert/strict";
import * as materialQuery from "../../src/lib/ui/material_query.ts";

type Entry = Record<string, unknown> & { post_id: string };
type Query = { text: string; tags: readonly string[]; media: string | null; author_id: string | null };
type Module = { queryMaterials(entries: readonly Entry[], query: Query): Entry[]; tagCounts(entries: readonly Entry[]): Array<{ tag: string; count: number }> };

const mod = materialQuery as unknown as Module;
const check = (name: string, fn: (m: Module) => void): void => void test(name, () => fn(mod));

const entry = (post_id: string, patch: Record<string, unknown> = {}): Entry => ({
  post_id, url: "", saved_at: "", posted_at: "", author: { rest_id: "1", handle: "Alice_X", name: "Alice" },
  text: "", lang: "en", translation: null, tags: [], note: "", noted: false, media: [], media_complete: true, problem: null, ...patch,
});
const media = (type: string) => ({ type, file: "", status: "downloaded", exists: true });
const LIST = [
  entry("5", { text: "Shipping is a FEATURE", translation: { text: "交付是一种功能" }, tags: ["产品", "冷门标签"], media: [media("photo"), media("video")] }),
  entry("4", { text: "hello", note: "写周报时引用", noted: true, tags: ["产品"], media: [media("animated_gif")] }),
  entry("3", { text: "C++ (draft) [v2] 100%", author: { rest_id: "2", handle: "bob", name: null } }),
  entry("2", { text: "Ｆｕｌｌｗｉｄｔｈ", media: [media("video")] }),
];
const run = (m: Module, patch: Partial<Query>): string[] => m.queryMaterials(LIST, { text: "", tags: [], media: null, author_id: null, ...patch }).map((e) => e.post_id);

check("没有条件：全部列出，顺序不变", (m) => assert.deepEqual(run(m, {}), ["5", "4", "3", "2"]));

check("文字：在原文、译文、备注、标签、作者名称与 handle 中找，不分大小写", (m) => {
  for (const [text, ids] of [["feature", ["5"]], ["功能", ["5"]], ["周报", ["4"]], ["冷门", ["5"]], ["alice_x", ["5", "4", "2"]], ["@bob", ["3"]]] as const) assert.deepEqual(run(m, { text }), [...ids], text);
});

check("文字：空格分开的词都要有；首尾空白不算；全角空格同样分词", (m) => {
  assert.deepEqual(run(m, { text: "  shipping 功能 " }), ["5"]);
  assert.deepEqual(run(m, { text: "shipping　功能" }), ["5"]);
  assert.deepEqual(run(m, { text: "shipping hello" }), []);
});

check("文字：按字面匹配，不当作正则；全角与半角字母视为相同", (m) => {
  assert.deepEqual(run(m, { text: "c++ (draft) [v2]" }), ["3"]);
  assert.deepEqual(run(m, { text: ".*" }), []);
  assert.deepEqual(run(m, { text: "fullwidth" }), ["2"]);
});

check("标签：完全一致，选了几个就都要有", (m) => {
  assert.deepEqual(run(m, { tags: ["产品"] }), ["5", "4"]);
  assert.deepEqual(run(m, { tags: ["产品", "冷门标签"] }), ["5"]);
  assert.deepEqual(run(m, { tags: ["冷门"] }), []);
});

check("媒体类型、作者与文字同时起作用；作者按 rest_id", (m) => {
  assert.deepEqual(run(m, { media: "video" }), ["5", "2"]);
  assert.deepEqual(run(m, { author_id: "2" }), ["3"]);
  assert.deepEqual(run(m, { media: "video", tags: ["产品"], text: "alice" }), ["5"]);
});

check("标签条数：从多到少", (m) => assert.deepEqual(m.tagCounts(LIST), [{ tag: "产品", count: 2 }, { tag: "冷门标签", count: 1 }]));
