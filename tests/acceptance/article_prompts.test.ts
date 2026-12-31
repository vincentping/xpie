// 验收测试：长文只存了摘要时的按钮与提示。
// post_buttons.ts 还没有 saveButton 时显示为 TODO。
//
// 接口（lib/ui/post_buttons.ts）：
//   saveButton(kind: "main" | "quote", marks: Marks | null, article: "summary" | "opened" | "full" | null)
//     → { label: string; saved: boolean; title: string; hint: string | null }
//   saved：用不用“已存”的绿色；title：悬停说明；hint：没有状态文字时显示在按钮旁的提示
//   article：这个网页现在知道的长文内容。summary 只见过摘要；opened 正开着这篇长文，却还没有读到全文；full 有全文；null 不是长文或没见过

import { test } from "node:test";
import assert from "node:assert/strict";
import * as postButtons from "../../src/lib/ui/post_buttons.ts";
import { mediaStatusText, savedStatusText } from "../../src/lib/messaging/save_requests.ts";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type View = { label: string; saved: boolean; title: string; hint: string | null };
const saveButton = (postButtons as Record<string, unknown>).saveButton as (kind: "main" | "quote", marks: object | null, article: string | null) => View;
const options = typeof saveButton === "function" ? {} : { todo: "待实现" };

const marks = (more: object = {}) => ({ saved: true, translated: false, noted: false, article_partial: false, video_missing: false, gif_missing: false, ...more });
const look = ({ label, saved, hint }: View) => ({ label, saved, hint });
const ARTICLE_STATES = [null, "summary", "opened", "full"];

test("没存过、已经存全的：文字与以前相同，没有提示", options, () => {
  for (const article of ARTICLE_STATES) {
    for (const none of [null, marks({ saved: false })]) {
      assert.deepEqual(look(saveButton("main", none, article)), { label: "存素材", saved: false, hint: null });
      assert.deepEqual(look(saveButton("quote", none, article)), { label: "存引用帖", saved: false, hint: null });
    }
    assert.deepEqual(look(saveButton("main", marks(), article)), { label: "已存素材", saved: true, hint: null });
    assert.deepEqual(look(saveButton("quote", marks(), article)), { label: "已存引用帖", saved: true, hint: null });
  }
});

test("只存了摘要：按钮写明现在能做什么，不用“已存”的绿色", options, () => {
  const partial = marks({ article_partial: true });
  for (const kind of ["main", "quote"] as const) {
    for (const article of [null, "summary"]) {
      assert.deepEqual(look(saveButton(kind, partial, article)), { label: "已存摘要", saved: false, hint: "打开长文，可以存全文" });
    }
    assert.deepEqual(look(saveButton(kind, partial, "full")), { label: "存全文", saved: false, hint: "之前只存了摘要" });
    // 已经打开了，不能再叫用户去打开。
    assert.deepEqual(look(saveButton(kind, partial, "opened")), { label: "已存摘要", saved: false, hint: "还没有读到全文；一直这样请刷新页面" });
  }
});

test("悬停说明跟着按钮变，都写明存在哪里", options, () => {
  const partial = marks({ article_partial: true });
  const full = saveButton("main", partial, "full").title;
  assert.match(full, /正文/);
  assert.match(full, /插图/);
  assert.match(saveButton("main", partial, "summary").title, /标题、摘要和封面.*打开长文/);
  for (const [m, article] of [[null, null], [marks(), null], [partial, "summary"], [partial, "opened"], [partial, "full"]] as const) {
    assert.match(saveButton("main", m, article).title, /^XPie：.*自己电脑的文件夹/);
  }
});

test("状态文字：摘要存好后不写“完成”，留给提示；进度与失败原因照常", options, () => {
  const media = { type: "material_progress", post_id: "1", state: "media", done: 1, total: 1, too_large: 0, failed: 0, percent: null, note: null, videos: 0, unchanged: false, video_missing: false, gif_missing: false, article_partial: true };
  const text = (more: object = {}) => mediaStatusText({ ...media, ...more } as never);
  const saved = savedStatusText as (unchanged: boolean, partial?: boolean) => string;
  assert.equal(saved(false, true), "");
  assert.equal(saved(true, true), "");
  assert.equal(text(), "");
  assert.equal(text({ done: 0, total: 0 }), "");
  assert.equal(text({ done: 0, percent: 40 }), "已保存 · 媒体 0/1 · 当前 40%");
  assert.equal(text({ done: 0, failed: 1 }), "已保存 · 媒体 0/1 · 1 个下载失败");
  assert.equal(text({ done: 0, failed: 1, note: "图片下载失败" }), "已保存 · 图片下载失败");
  // 不是只存了摘要的，与以前相同。
  assert.equal(saved(false), "已保存");
  assert.equal(saved(true), "已经存过，没有新内容");
  assert.equal(text({ article_partial: false }), "已保存 · 媒体 1/1 完成");
});

test("边栏与工作空间说明用同样的叫法", options, () => {
  const messages = JSON.parse(readFileSync(join(import.meta.dirname, "..", "..", "static", "_locales", "zh_CN", "messages.json"), "utf8"));
  assert.equal(messages.articlePartial.message, "长文 · 已存摘要");
  assert.match(messages.articlePartialHint.message, /“存全文”/);
  assert.doesNotMatch(messages.articlePartialHint.message, /已存素材/);
  assert.match(README_TEMPLATE, /“存全文”/);
});
