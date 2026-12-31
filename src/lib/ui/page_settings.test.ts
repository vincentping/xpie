// 网页使用设置：读到之前不显示按钮；查不到按默认值；没有变化不通知。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPageSettings } from "./page_settings.ts";
import { showsAny } from "./post_buttons.ts";
import { DEFAULT_SETTINGS, pageSettings } from "../workspace/settings.ts";

const DEFAULTS = pageSettings({ ...DEFAULT_SETTINGS });

function setup(query: () => Promise<unknown>) {
  let changes = 0;
  const timers: Array<() => void> = [];
  const settings = createPageSettings({ query, setTimer: (fn) => void timers.push(fn), onChange: () => void (changes += 1) });
  return { settings, timers, changes: () => changes };
}

test("读到之前为 null；读到后通知；内容没变时不通知、对象不变", async () => {
  let reply = { status: "ok", workspace_selected: true, settings: { ...DEFAULTS, show_save_button: false } };
  const s = setup(async () => structuredClone(reply));
  assert.equal(s.settings.current(), null);
  await s.settings.refresh();
  const first = s.settings.current();
  assert.equal(first?.show_save_button, false);
  await s.settings.refresh();
  assert.equal(s.settings.current(), first);
  assert.equal(s.changes(), 1);
  reply = { ...reply, settings: { ...DEFAULTS, show_marks: false } };
  await s.settings.refresh();
  assert.equal(s.settings.current()?.show_marks, false);
  assert.equal(s.changes(), 2);
});

test("查不到、被拒绝：第一次按默认值，之后保留已有的", async () => {
  const replies: unknown[] = [{ status: "rejected", reason: "请求过于频繁" }, { status: "ok", workspace_selected: true, settings: { ...DEFAULTS, show_marks: false } }];
  const s = setup(async () => {
    if (replies.length === 0) throw new Error("扩展已重新加载");
    return replies.shift();
  });
  await s.settings.refresh();
  assert.deepEqual(s.settings.current(), DEFAULTS);
  await s.settings.refresh();
  await s.settings.refresh();
  assert.equal(s.settings.current()?.show_marks, false);
});

test("一直没有回复：到时间先按默认值", () => {
  const s = setup(() => new Promise(() => {}));
  void s.settings.refresh();
  assert.equal(s.settings.current(), null);
  s.timers.forEach((fn) => fn());
  assert.deepEqual(s.settings.current(), DEFAULTS);
});

test("全部关掉时不挂按钮；引用卡片只看“存素材”按钮的开关", () => {
  const off = { ...DEFAULTS, show_save_button: false, show_marks: false };
  assert.equal(showsAny("main", off), false);
  assert.equal(showsAny("main", { ...off, show_marks: true }), true);
  assert.equal(showsAny("quote", { ...off, show_marks: true }), false);
  assert.equal(showsAny("quote", { ...off, show_save_button: true }), true);
});
