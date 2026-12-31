// 验收测试：界面有简体中文与英文，在设置中切换。实现之前显示为 TODO。
//
// 接口（src/lib/i18n/index.ts）：
// - resolveLanguage(setting: "system" | "zh_CN" | "en", browserLanguage: string): "zh_CN" | "en"
// - textFor(language: "zh_CN" | "en", key: string, ...values: Array<string | number>): string
// 文案仍在 static/_locales/<语言>/messages.json，占位符是 $1–$9。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { README_TEMPLATE } from "../../src/lib/workspace/workspace_meta.ts";

type Messages = Record<string, { message: string }>;
type Mod = { resolveLanguage(setting: string, browser: string): string; textFor(language: string, key: string, ...values: Array<string | number>): string };

const STATIC = join(import.meta.dirname, "..", "..", "static");
const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
const path = (language: string) => join(STATIC, "_locales", language, "messages.json");
const messages = (language: string) => JSON.parse(readFileSync(path(language), "utf8")) as Messages;

const ready = existsSync(path("en")) ? {} : { todo: "待写 static/_locales/en/messages.json" };

const MODULE = "../../src/lib/i18n/index.ts";
const mod = await import(MODULE).then(
  (m) => m as Mod,
  (error: { code?: string }) => {
    if (error.code === "ERR_MODULE_NOT_FOUND") return undefined;
    throw error;
  },
);
const lookup = mod === undefined ? { todo: "待实现 src/lib/i18n/index.ts" } : {};

test("两种语言的文案键相同，占位符相同，没有空的", ready, () => {
  const [zh, en] = [messages("zh_CN"), messages("en")];
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  const placeholders = (text: string) => [...new Set(text.match(/\$\d/g) ?? [])].sort();
  for (const [key, { message }] of Object.entries(en)) {
    assert.notEqual(message.trim(), "", key);
    assert.deepEqual(placeholders(message), placeholders(zh[key]!.message), key);
  }
});

test("英文文案中没有中文与全角标点；只有语言选项“简体中文”用它自己的名字", ready, () => {
  for (const [key, { message }] of Object.entries(messages("en"))) {
    assert.ok(!CJK.test(message.replaceAll("简体中文", "")), `${key}：${message}`);
  }
});

test("扩展名称与简介：manifest 默认用英文，长度不超过浏览器的上限", ready, () => {
  assert.equal(JSON.parse(readFileSync(join(STATIC, "manifest.json"), "utf8")).default_locale, "en");
  for (const language of ["zh_CN", "en"]) {
    assert.ok(messages(language).extName!.message.length <= 75, language);
    assert.ok(messages(language).extDescription!.message.length <= 132, language);
  }
});

test("跟随浏览器：中文（含繁体）用简体中文，其他用英文；选定后不看浏览器", lookup, () => {
  for (const browser of ["zh-CN", "zh", "zh-TW", "zh-Hant-HK", "ZH-cn"]) assert.equal(mod!.resolveLanguage("system", browser), "zh_CN", browser);
  for (const browser of ["en-US", "en", "ja", "de-DE", "", "zha"]) assert.equal(mod!.resolveLanguage("system", browser), "en", browser);
  assert.equal(mod!.resolveLanguage("en", "zh-CN"), "en");
  assert.equal(mod!.resolveLanguage("zh_CN", "en-US"), "zh_CN");
});

test("按语言查文案并填入内容；内容里的 $ 原样显示", lookup, () => {
  for (const language of ["zh_CN", "en"]) {
    const catalog = messages(language);
    assert.equal(mod!.textFor(language, "settingsTitle"), catalog.settingsTitle!.message);
    assert.equal(mod!.textFor(language, "mediaDownloadingOf", "A$2$&", 3, 4), catalog.mediaDownloadingOf!.message.replace(/\$(\d)/g, (_all, n: string) => ["A$2$&", "3", "4"][Number(n) - 1]!));
  }
});

const HEADING = "\n# XPie 工作空间\n";
test("工作空间的 README.md：英文部分与中文部分说的是同样的文件与字段", README_TEMPLATE.startsWith("# XPie workspace\n") ? {} : { todo: "待加上英文部分" }, () => {
  const [en, zh, ...rest] = README_TEMPLATE.split(HEADING) as [string, string];
  assert.ok(zh !== undefined && rest.length === 0, "先英文、后中文，各一部分");
  const names = (text: string) => [...new Set(text.match(/[a-z]+(?:_[a-z]+)+|[a-z]+\.(?:jsonl?|md)|(?:materials|media|contacts|interactions|published|social)\//g))].sort();
  assert.deepEqual(names(en), names(zh));
  assert.ok(!CJK.test(en.replace(/`[^`\n]*`/g, "")), "英文部分的中文只能是反引号中的固定文字");
  assert.ok(en.includes("这里的内容没有保存"));
});
