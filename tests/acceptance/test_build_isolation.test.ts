// 验收测试：测试构建的入口不进入产品构建。
// 检查产品构建 dist/：运行前须先构建（npm test 负责）。测试构建输出到 dist_test/，不在这里检查。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DIST = join(import.meta.dirname, "..", "..", "dist");
const scripts = readdirSync(DIST).filter((name) => name.endsWith(".js"));

test("产品构建中没有测试入口", () => {
  assert.ok(scripts.length > 0, "dist/ 中没有脚本：请先构建");
  for (const name of scripts) {
    const text = readFileSync(join(DIST, name), "utf8");
    for (const marker of ["xpieTest", "useOpfsWorkspace", "wipeExtensionData", "__XPIE_TEST__"]) {
      assert.ok(!text.includes(marker), `dist/${name} 中不应出现 ${marker}`);
    }
  }
});

test("产品构建中网页上的 Shadow DOM 为 closed", () => {
  for (const name of scripts) {
    const text = readFileSync(join(DIST, name), "utf8");
    assert.ok(!/mode\s*:\s*["']open["']/.test(text), `dist/${name} 中不应有 open 模式的 Shadow DOM`);
  }
});
