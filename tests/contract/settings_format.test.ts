// 契约测试：workspace.json 的 settings（契约 §1.1）。
// 模块未实现时显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";

type Settings = Record<string, unknown>;
type Mod = {
  DEFAULT_SETTINGS: Settings;
  /** 缺少或不合规的字段取默认值；只返回契约中的字段。 */
  parseSettings(value: unknown): Settings;
  /** 在 workspace.json 的文本上修改设置：其他内容（含不认识的字段）原样保留。 */
  withSettings(workspaceJsonText: string, patch: Settings): string;
  /** 网页需要的部分；其他设置不发给网页。 */
  pageSettings(settings: Settings): Settings;
};

const PATH = "../../src/lib/workspace/settings.ts";
const mod: Mod | undefined = await import(PATH).then(
  (m) => m as Mod,
  (error: { code?: string }) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return undefined;
    throw error;
  },
);
function contract(name: string, fn: (m: Mod) => void): void {
  if (mod === undefined) test(name, { todo: "待实现 src/lib/workspace/settings.ts" }, () => {});
  // 没有译文简繁与“翻译”按钮两项设置。
  else if ("translation_target" in mod.DEFAULT_SETTINGS) test(name, { todo: "待删去翻译的设置" }, () => {});
  else test(name, () => fn(mod));
}

const DEFAULTS = {
  auto_download_video: false,
  video_quality: "highest",
  gif_auto_limit_mb: 10,
  show_save_button: true,
  // 已删去的设置。
  ...(mod !== undefined && "show_download_button" in mod.DEFAULT_SETTINGS ? { show_download_button: true } : {}),
  show_marks: true,
  theme: "system",
  // 界面语言，见文件末尾。
  ...(mod !== undefined && "language" in mod.DEFAULT_SETTINGS ? { language: "system" } : {}),
  // 记录互动的开关，见文件末尾。
  ...(mod === undefined || "record_interactions" in mod.DEFAULT_SETTINGS ? { record_interactions: true } : {}),
};
const ID = "11111111-1111-4111-8111-111111111111";

contract("默认值与契约 §1.1 一致", (m) => {
  assert.deepEqual({ ...m.DEFAULT_SETTINGS }, DEFAULTS);
  for (const empty of [undefined, null, {}, [], "x"]) assert.deepEqual(m.parseSettings(empty), DEFAULTS);
});

contract("合规的值照用；不合规的字段单独取默认值，不影响其他字段", (m) => {
  const custom = { ...DEFAULTS, auto_download_video: true, video_quality: "balanced", gif_auto_limit_mb: 50, show_marks: false, theme: "dark" };
  assert.deepEqual(m.parseSettings(custom), custom);
  assert.deepEqual(
    m.parseSettings({ auto_download_video: "yes", video_quality: "8k", gif_auto_limit_mb: 0, show_marks: 1, theme: "dark" }),
    { ...DEFAULTS, theme: "dark" },
  );
  for (const bad of [101, 1.5, -1, "10", null]) assert.equal(m.parseSettings({ gif_auto_limit_mb: bad }).gif_auto_limit_mb, 10);
});

contract("修改设置：只改给出的字段，保留版本、ID 与不认识的字段", (m) => {
  const before = JSON.stringify({ schema_version: 1, workspace_id: ID, future: { a: 1 }, settings: { theme: "dark", future_setting: "keep" } });
  const text = m.withSettings(before, { show_marks: false });
  assert.ok(text.endsWith("}\n") && !text.includes("\r"));
  assert.equal(text, JSON.stringify(JSON.parse(text), null, 2) + "\n");
  assert.deepEqual(JSON.parse(text), { schema_version: 1, workspace_id: ID, future: { a: 1 }, settings: { theme: "dark", future_setting: "keep", show_marks: false } });
});

contract("修改设置：不合规的值与无法识别的 workspace.json 抛出，不产生内容", (m) => {
  const ok = JSON.stringify({ schema_version: 1, workspace_id: ID, settings: {} });
  assert.throws(() => m.withSettings(ok, { theme: "pink" }));
  assert.throws(() => m.withSettings(ok, { unknown_setting: 1 }));
  assert.throws(() => m.withSettings("{broken", { theme: "dark" }));
});

contract("以前的翻译设置当作不认识的字段：读取时忽略，修改其他设置时原样保留", (m) => {
  const old = { translation_target: "zh-Hant", show_translate_button: false };
  assert.deepEqual(m.parseSettings(old), DEFAULTS);
  const text = m.withSettings(JSON.stringify({ schema_version: 1, workspace_id: ID, settings: old }), { theme: "dark" });
  assert.deepEqual(JSON.parse(text).settings, { ...old, theme: "dark" });
  assert.throws(() => m.withSettings(text, { translation_target: "zh-Hans" }));
});

contract("发给网页的只有网页要用的设置（架构 §5a）", (m) => {
  assert.deepEqual(Object.keys(m.pageSettings(DEFAULTS)).filter((k) => k !== "show_download_button" && k !== "language").sort(), ["show_marks", "show_save_button"]);
});

test("“显示下载按钮”已删去：当作不认识的字段，读取时忽略，改其他设置时保留", mod !== undefined && !("show_download_button" in mod.DEFAULT_SETTINGS) ? {} : { todo: "待实现" }, () => {
  const old = { show_download_button: false };
  assert.deepEqual(mod!.parseSettings(old), DEFAULTS);
  assert.equal("show_download_button" in mod!.pageSettings(DEFAULTS), false);
  const text = mod!.withSettings(JSON.stringify({ schema_version: 1, workspace_id: ID, settings: old }), { theme: "dark" });
  assert.deepEqual(JSON.parse(text).settings, { ...old, theme: "dark" });
});

test("记录互动的开关：默认开，不合规时取默认值，不发给网页", mod !== undefined && "record_interactions" in mod.DEFAULT_SETTINGS ? {} : { todo: "待实现" }, () => {
  assert.equal(mod!.parseSettings({}).record_interactions, true);
  assert.equal(mod!.parseSettings({ record_interactions: false }).record_interactions, false);
  assert.equal(mod!.parseSettings({ record_interactions: "no" }).record_interactions, true);
  assert.equal("record_interactions" in mod!.pageSettings(mod!.parseSettings({})), false);
});

test("界面语言：默认跟随浏览器，不合规时取默认值，发给网页", mod !== undefined && "language" in mod.DEFAULT_SETTINGS ? {} : { todo: "待实现 language" }, () => {
  assert.equal(mod!.parseSettings({}).language, "system");
  for (const language of ["system", "zh_CN", "en"]) {
    assert.equal(mod!.parseSettings({ language }).language, language);
    assert.equal(mod!.pageSettings(mod!.parseSettings({ language })).language, language);
  }
  for (const bad of ["zh", "EN", "ja", "", 1, null]) assert.equal(mod!.parseSettings({ language: bad }).language, "system", String(bad));
  const text = JSON.stringify({ schema_version: 1, workspace_id: ID, settings: {} });
  assert.equal(JSON.parse(mod!.withSettings(text, { language: "en" })).settings.language, "en");
  assert.throws(() => mod!.withSettings(text, { language: "ja" }));
});
