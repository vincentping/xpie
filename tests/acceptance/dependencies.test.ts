// 验收测试：没有运行时依赖；开发依赖只有清单中的五个。
// 依赖越少越好：新增依赖要先说明理由，得到同意后再改这里的清单。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const EXTENSION_DIR = join(import.meta.dirname, "..", "..");
const pkg = JSON.parse(readFileSync(join(EXTENSION_DIR, "package.json"), "utf8"));

// 开发依赖清单（全部）。
const APPROVED_DEV_DEPENDENCIES = [
  "esbuild",
  "typescript",
  "@types/chrome",
  "@playwright/test",
  "@types/node",
];

function keys(field: string): string[] {
  const value = pkg[field];
  if (value === undefined) return [];
  assert.equal(typeof value, "object", `${field} 应为对象`);
  return Object.keys(value);
}

test("没有运行时依赖", () => {
  assert.deepEqual(keys("dependencies"), []);
});

test("没有 peer、可选或打包依赖", () => {
  assert.deepEqual(keys("peerDependencies"), []);
  assert.deepEqual(keys("optionalDependencies"), []);
  assert.equal(pkg.bundleDependencies ?? pkg.bundledDependencies, undefined);
});

test("开发依赖只有清单中的五个", () => {
  assert.deepEqual(keys("devDependencies").sort(), [...APPROVED_DEV_DEPENDENCIES].sort());
});

test("engines 要求 Node 24 及以上", () => {
  const node = pkg.engines?.node;
  assert.equal(typeof node, "string", "缺少 engines.node");
  assert.match(node, /^>=\s*24(\.0){0,2}$/);
});

test("ES 模块（type: module）", () => {
  assert.equal(pkg.type, "module");
});
