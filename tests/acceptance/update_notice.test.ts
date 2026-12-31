// 验收测试：扩展更新到新版本后的提醒，与“关于”中的地址。实现之前显示为 TODO。
//
// 接口（src/lib/messaging/update_notice.ts，纯函数）：
// - updatedVersion(details: { reason: string; previousVersion?: string }, current: string): string | null
//   runtime.onInstalled 的参数与现在的版本号；版本真的变了才返回新版本号。
// - iconState(reminder: "missed" | "full" | null, updated: string | null): { badge: string; title: string; values: string[] }
//   图标的标记、提示文案的键与填入的内容。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Icon = { badge: string; title: string; values: string[] };
type Mod = {
  updatedVersion(details: { reason: string; previousVersion?: string }, current: string): string | null;
  iconState(reminder: "missed" | "full" | null, updated: string | null): Icon;
};

const MODULE = "../../src/lib/messaging/update_notice.ts";
const mod = await import(MODULE).then(
  (m) => m as Mod,
  (error: { code?: string }) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return undefined;
    throw error;
  },
);
const options = mod === undefined ? { todo: "待实现 src/lib/messaging/update_notice.ts" } : {};

const STATIC = join(import.meta.dirname, "..", "..", "static");
const read = (...path: string[]) => readFileSync(join(STATIC, ...path), "utf8");

test("只有版本号变了才算更新：首次安装、同版本重新加载、浏览器更新都不算", options, () => {
  assert.equal(mod!.updatedVersion({ reason: "update", previousVersion: "0.1.0" }, "0.1.1"), "0.1.1");
  assert.equal(mod!.updatedVersion({ reason: "update", previousVersion: "0.1.1" }, "0.1.1"), null);
  assert.equal(mod!.updatedVersion({ reason: "update" }, "0.1.1"), null);
  assert.equal(mod!.updatedVersion({ reason: "install" }, "0.1.1"), null);
  assert.equal(mod!.updatedVersion({ reason: "chrome_update" }, "0.1.1"), null);
});

test("图标：没有事时不显示；更新显示圆点；互动的提醒更要紧，两种都有时显示它", options, () => {
  assert.deepEqual(mod!.iconState(null, null), { badge: "", title: "actionTitle", values: [] });
  assert.deepEqual(mod!.iconState(null, "0.1.1"), { badge: "•", title: "remindUpdated", values: ["0.1.1"] });
  for (const updated of [null, "0.1.1"]) {
    assert.deepEqual(mod!.iconState("missed", updated), { badge: "!", title: "remindMissed", values: [] });
    assert.deepEqual(mod!.iconState("full", updated), { badge: "!", title: "remindFull", values: [] });
  }
});

test("两种语言都有更新提醒与地址的文字；标题与图标提示写明版本号", options, () => {
  for (const language of ["zh_CN", "en"]) {
    const messages = JSON.parse(read("_locales", language, "messages.json")) as Record<string, { message: string }>;
    for (const key of ["updateTitle", "updateSummary", "updateLink", "remindUpdated", "aboutProject", "aboutGithub"]) assert.ok(messages[key], `${language} ${key}`);
    for (const key of ["updateTitle", "remindUpdated"]) assert.match(messages[key]!.message, /\$1/, `${language} ${key}`);
  }
});

test("提醒不需要新的权限", options, () => {
  assert.deepEqual(JSON.parse(read("manifest.json")).permissions, ["sidePanel"]);
});
