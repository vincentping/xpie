import { test } from "node:test";
import assert from "node:assert/strict";
import { isFromManager, managerUrl } from "./manager_sender.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const OTHER = "ponmlkjihgfedcbaponmlkjihgfedcba";

test("扩展 ID 相同且 URL 是 manager.html 才是管理页；有没有 sender.tab 不影响", () => {
  assert.equal(managerUrl(EXT), `chrome-extension://${EXT}/manager.html`);
  assert.equal(isFromManager({ id: EXT, url: managerUrl(EXT) }, EXT), true);
  // e2e 在标签页中打开的 manager.html 带 sender.tab，仍是管理页。
  assert.equal(isFromManager({ id: EXT, url: managerUrl(EXT), tab: { id: 3 } } as { id: string; url: string }, EXT), true);
});

test("其他扩展、x.com 页面、side_panel.html 等其他 URL 被拒", () => {
  const rejected = [
    { id: OTHER, url: managerUrl(EXT) }, // 其他扩展冒用 URL
    { id: OTHER, url: managerUrl(OTHER) }, // 其他扩展自己的 manager.html
    { id: EXT, url: "https://x.com/home" }, // 本扩展的内容脚本
    { id: EXT, url: `chrome-extension://${EXT}/side_panel.html` }, // 已删除的边栏页面
    { id: EXT, url: `chrome-extension://${EXT}/offscreen.html` },
    { id: EXT, url: `chrome-extension://${EXT}/background.js` },
    { id: EXT, url: `${managerUrl(EXT)}?x=1` },
    { id: EXT, url: `${managerUrl(EXT)}#a` },
    { id: EXT, url: `chrome-extension://${EXT}/sub/manager.html` },
    { id: EXT },
    { url: managerUrl(EXT) },
    {},
  ];
  for (const sender of rejected) assert.equal(isFromManager(sender, EXT), false, JSON.stringify(sender));
  assert.equal(isFromManager({ id: "", url: "chrome-extension:///manager.html" }, ""), false);
});
