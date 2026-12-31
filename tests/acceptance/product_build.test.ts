// 验收测试：开发用的调试功能不进产品构建。
// 检查 dist/：npm test 会先做产品构建。
// package.json 中还没有 build:dev 时显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "..", "..");
const DIST = join(ROOT, "dist");
const scripts = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).scripts as Record<string, string>;
const options = scripts["build:dev"] === undefined ? { todo: "待实现 npm run build:dev" } : {};
const files = readdirSync(DIST).filter((name) => /\.(js|html)$/.test(name));

test("产品构建中没有调试界面、调试请求与 _poc 目录", options, () => {
  if (scripts["build:dev"] === undefined) return;
  assert.ok(files.length > 0, "dist/ 是空的：请先构建");
  for (const name of files) {
    const text = readFileSync(join(DIST, name), "utf8");
    for (const marker of ["__XPIE_DEV__", "_poc", "debug_write_snapshot", "report_sample", "xpie_debug_export", "XPie 调试", "PoC"]) {
      assert.ok(!text.includes(marker), `dist/${name} 中不应出现 ${marker}`);
    }
  }
});

test("产品构建中没有主动请求 X 接口的代码（关注同步只在开发与测试构建中）", options, () => {
  if (scripts["build:dev"] === undefined) return;
  for (const name of files) {
    const text = readFileSync(join(DIST, name), "utf8");
    for (const marker of ["friendships/lookup", "followers/list", "scroll_list"]) assert.ok(!text.includes(marker), `dist/${name} 中不应出现 ${marker}`);
  }
});

test("产品界面不用浏览器自带的 confirm、alert（询问统一用一个对话框）", options, () => {
  if (scripts["build:dev"] === undefined) return;
  const text = readFileSync(join(DIST, "manager.js"), "utf8");
  assert.ok(!/(?<![\w.$])(?:(?:window|win|globalThis)\.)?(?:confirm|alert)\(/.test(text));
});

const fixes = existsSync(join(ROOT, "src", "lib", "ui", "note_draft.ts")) ? {} : { todo: "待实现" };

test("产品构建不收发关注列表的消息，也不上报看到的每个请求", fixes, () => {
  for (const name of files) {
    const text = readFileSync(join(DIST, name), "utf8");
    for (const marker of ["report_list_page", "list_response", "list_template"]) assert.ok(!text.includes(marker), `dist/${name} 中不应出现 ${marker}`);
  }
  assert.ok(!/["'`]seen["'`]/.test(readFileSync(join(DIST, "page_bridge.js"), "utf8")), "page_bridge 不应发送 seen");
});

test("由浏览器限制扩展页面只能连接两个媒体主机", fixes, () => {
  const csp = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8")).content_security_policy?.extension_pages as string;
  const rules = new Map(csp.split(";").map((rule) => rule.trim().split(/\s+/)).filter(([name]) => name).map(([name, ...values]) => [name, values.sort()]));
  assert.deepEqual(rules.get("connect-src"), ["https://pbs.twimg.com", "https://video.twimg.com"]);
  assert.deepEqual(rules.get("default-src"), ["'self'"]);
  assert.deepEqual(rules.get("script-src") ?? ["'self'"], ["'self'"]);
  assert.deepEqual(rules.get("object-src") ?? ["'none'"], ["'none'"]);
  for (const name of ["img-src", "media-src"]) for (const value of rules.get(name) ?? []) assert.ok(["'self'", "blob:", "data:"].includes(value), `${name} ${value}`);
});

test("设置页写明反馈方式：在 X 上私信", fixes, () => {
  assert.match(JSON.parse(readFileSync(join(DIST, "_locales", "zh_CN", "messages.json"), "utf8")).aboutFeedback.message, /X.*私信.*@totoismi/);
});
