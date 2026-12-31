// 验收测试：管理页只在边栏中显示。
// 依据：架构 §2、§10。
// 检查构建产物 dist/ 与源码：运行前须先构建（npm test 负责）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const EXTENSION_DIR = join(import.meta.dirname, "..", "..");
const DIST = join(EXTENSION_DIR, "dist");
const SRC = join(EXTENSION_DIR, "src");
const STATIC = join(EXTENSION_DIR, "static");

const pending = existsSync(join(STATIC, "side_panel.html")) ? "static/side_panel.html 仍在" : false;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [path] : [];
  });
}

test("边栏显示 manager.html；没有第二个界面页面", { todo: pending }, () => {
  const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
  assert.equal(manifest.side_panel?.default_path, "manager.html");
  assert.ok(!existsSync(join(DIST, "side_panel.html")), "dist/ 中不应有 side_panel.html");
  assert.ok(!existsSync(join(STATIC, "side_panel.html")), "static/ 中不应有 side_panel.html");
  assert.ok(!existsSync(join(SRC, "entries", "side_panel.ts")), "src/entries/ 中不应有 side_panel.ts");
  const htmlPages = readdirSync(DIST).filter((name) => name.endsWith(".html")).sort();
  assert.deepEqual(htmlPages, ["manager.html"], "页面只有 manager.html（没有 offscreen.html）");
});

test("扩展代码不在标签页中打开管理页", { todo: pending }, () => {
  const offenders = sourceFiles(SRC).filter((file) => {
    const text = readFileSync(file, "utf8");
    return /\btabs\.create\s*\(/.test(text) || /\bwindows\.create\s*\(/.test(text) || /在新标签页中打开/.test(text);
  });
  assert.deepEqual(offenders, [], "这些文件仍在打开标签页或窗口，或界面上仍有“在新标签页中打开”");
  const html = readFileSync(join(STATIC, "manager.html"), "utf8");
  assert.ok(!/在新标签页中打开/.test(html), "manager.html 中仍有“在新标签页中打开”");
});

test("点工具栏图标打开边栏，不提供开关", { todo: pending }, () => {
  const background = readFileSync(join(SRC, "entries", "background.ts"), "utf8");
  assert.match(background, /setPanelBehavior\(\s*\{\s*openPanelOnActionClick:\s*true\s*\}\s*\)/);
  const offenders = sourceFiles(SRC).filter((file) => /openPanelOnActionClick:(?!\s*true\b)/.test(readFileSync(file, "utf8")));
  assert.deepEqual(offenders, [], "不应把 openPanelOnActionClick 设为 true 以外的值");
});
