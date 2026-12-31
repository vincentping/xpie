// 验收测试：后台不写工作空间。
// 检查源码与构建产物 dist/：运行前须先构建（npm test 负责）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const EXTENSION_DIR = join(import.meta.dirname, "..", "..");
const SRC = join(EXTENSION_DIR, "src");
const STATIC = join(EXTENSION_DIR, "static");
const DIST = join(EXTENSION_DIR, "dist");

function files(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, keep);
    return keep(entry.name) ? [path] : [];
  });
}

test("没有后台写入探针与 offscreen 页面", () => {
  for (const path of [
    join(SRC, "entries", "offscreen.ts"),
    join(SRC, "lib", "workspace", "sw_probe.ts"),
    join(SRC, "lib", "workspace", "offscreen_probe.ts"),
    join(STATIC, "offscreen.html"),
    join(DIST, "offscreen.html"),
    join(DIST, "offscreen.js"),
  ]) {
    assert.ok(!existsSync(path), `不应存在：${relative(EXTENSION_DIR, path)}`);
  }
});

test("源码中不使用 chrome.offscreen，也没有探针消息", () => {
  const offenders = files(SRC, (name) => name.endsWith(".ts")).filter((file) => {
    const text = readFileSync(file, "utf8");
    return /\bchrome\.offscreen\b/.test(text) || /run_sw_probe|run_offscreen_probe|offscreen_probe/.test(text);
  });
  assert.deepEqual(offenders.map((file) => relative(EXTENSION_DIR, file)), []);
});

test("Service Worker 不持有工作空间句柄写文件", () => {
  // Service Worker 只做消息路由与待写队列（架构 §2、§5）。写文件的 API 不应出现在 background 的源码中。
  const text = readFileSync(join(SRC, "entries", "background.ts"), "utf8");
  assert.ok(!/createWritable|getFileHandle|getDirectoryHandle|removeEntry/.test(text), "background.ts 不应直接操作工作空间文件");
  assert.ok(!/onStartup[\s\S]{0,400}(probe|write)/i.test(text), "浏览器启动时不应运行写入相关的代码");
});
