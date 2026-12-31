// 验收测试：素材详情的“复制路径”在 Windows 上用反斜杠。未实现时显示为 TODO。
//
// 接口：src/lib/ui/copy_path.ts
//   pathForCopy(file: string, windows: boolean): string   // 契约中的相对路径（正斜杠）→ 复制到剪贴板的文字
//   isWindows(nav: { userAgentData?: { platform?: string }; platform?: string }): boolean

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const PATH = join(import.meta.dirname, "..", "..", "src", "lib", "ui", "copy_path.ts");
const ready = existsSync(PATH);
const mod = (ready ? await import(pathToFileURL(PATH).href) : {}) as {
  pathForCopy(file: string, windows: boolean): string;
  isWindows(nav: { userAgentData?: { platform?: string }; platform?: string }): boolean;
};
const options = ready ? {} : { todo: "待实现" };

const FILE = "media/videos/2026-12/20261223_example_1000000000000000001_1.mp4";

test("Windows 上复制反斜杠：文件选择框不认正斜杠", options, () => {
  assert.equal(mod.pathForCopy(FILE, true), "media\\videos\\2026-12\\20261223_example_1000000000000000001_1.mp4");
});

test("其他系统原样复制", options, () => {
  assert.equal(mod.pathForCopy(FILE, false), FILE);
});

test("按 userAgentData 判断系统，取不到时看 platform", options, () => {
  assert.equal(mod.isWindows({ userAgentData: { platform: "Windows" } }), true);
  assert.equal(mod.isWindows({ userAgentData: { platform: "macOS" }, platform: "Win32" }), false, "userAgentData 优先");
  assert.equal(mod.isWindows({ platform: "Win32" }), true);
  assert.equal(mod.isWindows({ platform: "MacIntel" }), false);
  assert.equal(mod.isWindows({ platform: "Linux x86_64" }), false);
  assert.equal(mod.isWindows({}), false);
});
