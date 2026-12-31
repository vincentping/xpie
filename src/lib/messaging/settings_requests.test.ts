// query_settings 校验来源与字段；只回网页需要的设置。
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerQuerySettings, buildQuerySettings, parseQuerySettings, parseSettingsReply } from "./settings_requests.ts";
import { parseSettings } from "../workspace/settings.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const X_TAB = { id: EXT, tab: { id: 7 }, url: "https://x.com/home" };
const DEFAULTS = { show_save_button: true, show_marks: true, language: "system" };

test("只接受来自 x.com 页面、不带其他字段的请求", () => {
  assert.deepEqual(parseQuerySettings(buildQuerySettings(), X_TAB, EXT), { ok: true });
  assert.equal(parseQuerySettings({ type: "query_marks" }, X_TAB, EXT), null, "其他请求不处理");
  assert.equal(parseQuerySettings(null, X_TAB, EXT), null);
  for (const [message, sender] of [
    [{ type: "query_settings", field: "theme" }, X_TAB],
    [buildQuerySettings(), { ...X_TAB, url: "https://evil.example/" }],
    [buildQuerySettings(), { ...X_TAB, id: "other" }],
  ] as const) assert.equal(parseQuerySettings(message, sender, EXT)?.ok, false);
});

test("回复：来自缓存，只有网页需要的字段，不带工作空间 ID 与其他设置", () => {
  const settings = parseSettings({ show_save_button: false, show_marks: false, language: "en", theme: "dark", auto_download_video: true });
  const reply = answerQuerySettings("ws", { workspace_id: "ws", settings });
  assert.deepEqual(reply, { status: "ok", workspace_selected: true, settings: { show_save_button: false, show_marks: false, language: "en" } });
  assert.deepEqual(parseSettingsReply(reply), { workspace_selected: true, settings: { show_save_button: false, show_marks: false, language: "en" } });
});

test("没有工作空间、没有缓存、缓存属于别的工作空间：按默认值", () => {
  const other = { workspace_id: "old", settings: parseSettings({ show_marks: false }) };
  assert.deepEqual(answerQuerySettings(null, other), { status: "ok", workspace_selected: false, settings: DEFAULTS });
  assert.deepEqual(answerQuerySettings("ws", undefined), { status: "ok", workspace_selected: true, settings: DEFAULTS });
  assert.deepEqual(answerQuerySettings("ws", other), { status: "ok", workspace_selected: true, settings: DEFAULTS });
});

test("内容脚本：被拒绝或格式不对的回复为 null；不合规的字段取默认值", () => {
  for (const bad of [undefined, null, { status: "rejected", reason: "x" }, { status: "ok" }]) assert.equal(parseSettingsReply(bad), null);
  assert.deepEqual(parseSettingsReply({ status: "ok", workspace_selected: false, settings: { show_marks: "no", show_save_button: false } }), {
    workspace_selected: false,
    settings: { ...DEFAULTS, show_save_button: false },
  });
});
