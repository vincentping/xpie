// 解析回归测试：帖子上 X 自带的中文译文。
// 期望值由本文件从 fixture 的原始结构独立提取，不取自被测代码的输出。XPost 还没有 translation 字段时显示为 TODO。
//
// 接口：XPost.translation: { text: string; target: "zh-Hans" | "zh-Hant" | "en"; source_lang: string } | null
// - 取自帖子对象的 grok_translated_post_with_availability；is_available 为 true 才有。
// - 目标语言 zh → zh-Hans，zh-hant → zh-Hant（不分大小写）；其他语言为 null。
// - text 取 translation（全文），不取 preview_translation（节选）；&amp; 等实体按正文的规则还原。
// - 字段缺失、类型不对、空白、超过 50000 字符时为 null，不影响帖子的其他字段。

import { TRANSLATION_TARGETS } from "../../src/lib/workspace/material_format.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXResponse } from "../../src/lib/x/timeline.ts";
import type { CapturedOperation, XPost } from "../../src/lib/x/timeline.ts";

type Translation = { text: string; target: string; source_lang: string };
type Obj = Record<string, any>;

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const read = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");
const ZH = "HomeLatestTimeline/20261222_x_translated_zh.json";
const HANT = "SearchTimeline/20261222_x_translated_zh_hant.json";
const ENGLISH = "ListLatestTweetsTimeline/20261220_list.json"; // 译文的目标语言是英文

function posts(operation: CapturedOperation, body: string): Array<XPost & { translation?: Translation | null }> {
  const result = parseXResponse(operation, body);
  assert.equal(result.status, "ok");
  return result.status === "ok" ? result.posts : [];
}
const implemented = posts("HomeLatestTimeline", read(ZH)).every((p) => "translation" in p);
const options = implemented ? {} : { todo: "待在 XPost 中加入 translation" };

function visitPosts(value: unknown, fn: (post: Obj) => void): void {
  if (Array.isArray(value)) value.forEach((v) => visitPosts(v, fn));
  else if (value !== null && typeof value === "object") {
    const o = value as Obj;
    if (typeof o.rest_id === "string" && typeof o.legacy?.full_text === "string") fn(o);
    Object.values(o).forEach((v) => visitPosts(v, fn));
  }
}

for (const [operation, path, code, target] of [
  ["HomeLatestTimeline", ZH, "zh", "zh-Hans"],
  ["SearchTimeline", HANT, "zh-hant", "zh-Hant"],
] as const) {
  test(`${path}：有译文的帖子取全文与语言，没有的为 null`, options, () => {
    const body = read(path);
    const expected = new Map<string, Translation | null>();
    visitPosts(JSON.parse(body), (o) => {
      const g = o.grok_translated_post_with_availability;
      if (g?.is_available === true) assert.equal(g.data.destination_language, code);
      expected.set(o.rest_id, g?.is_available === true ? { text: g.data.translation, target, source_lang: g.data.source_language } : null);
    });
    const found = posts(operation, body);
    assert.equal(found.length, expected.size);
    assert.ok([...expected.values()].some((t) => t !== null) && [...expected.values()].some((t) => t === null), "fixture 中两种都应有");
    for (const p of found) assert.deepEqual(p.translation, expected.get(p.id), p.id);
  });
}

const english = implemented && (TRANSLATION_TARGETS as readonly string[]).includes("en") ? {} : { todo: "待保存英文译文" };
test("X 给出的英文译文同样保存", english, () => {
  const body = read(ENGLISH);
  const expected = new Map<string, Translation | null>();
  visitPosts(JSON.parse(body), (o) => {
    const g = o.grok_translated_post_with_availability;
    if (g?.is_available === true) assert.equal(g.data.destination_language, "en");
    expected.set(o.rest_id, g?.is_available === true ? { text: g.data.translation, target: "en", source_lang: g.data.source_language } : null);
  });
  const found = posts("ListLatestTweetsTimeline", body);
  assert.ok(found.some((p) => p.translation !== null));
  for (const p of found) assert.deepEqual(p.translation, expected.get(p.id), p.id);
});

test("译文的目标语言不是中文或英文：为 null", options, () => {
  const json = JSON.parse(read(ENGLISH));
  visitPosts(json, (o) => {
    const g = o.grok_translated_post_with_availability;
    if (g?.is_available === true) g.data.destination_language = "ja";
  });
  const found = posts("ListLatestTweetsTimeline", JSON.stringify(json));
  assert.ok(found.length > 0);
  for (const p of found) assert.equal(p.translation, null);
});

test("译文字段不合规时为 null，帖子照常解析", options, () => {
  const change = (fn: (data: Obj, wrapper: Obj) => void) => {
    const json = JSON.parse(read(HANT));
    visitPosts(json, (o) => {
      const g = o.grok_translated_post_with_availability;
      if (g?.is_available === true) fn(g.data, g);
    });
    return posts("SearchTimeline", JSON.stringify(json));
  };
  const count = posts("SearchTimeline", read(HANT)).length;
  const bad: Array<[string, (data: Obj, wrapper: Obj) => void]> = [
    ["没有 data", (_d, w) => delete w.data],
    ["不可用", (_d, w) => (w.is_available = false)],
    ["没有 translation，只有节选", (d) => ((d.preview_translation = "节选"), delete d.translation)],
    ["类型不对", (d) => (d.translation = { text: "x" })],
    ["空白", (d) => (d.translation = " \n ")],
    ["超长", (d) => (d.translation = "字".repeat(50001))],
    ["目标语言缺失", (d) => delete d.destination_language],
    ["原文语言不对", (d) => (d.source_language = "<script>")],
  ];
  for (const [name, fn] of bad) {
    const found = change(fn);
    assert.equal(found.length, count, name);
    for (const p of found) assert.equal(p.translation, null, name);
  }
  for (const p of change((d) => (d.translation = "甲 &amp; 乙 &lt;b&gt;")).filter((p) => p.translation !== null)) assert.equal(p.translation!.text, "甲 & 乙 <b>");
});
