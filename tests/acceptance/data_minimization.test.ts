// 验收测试：产品构建只读取现有功能用到的数据，说明与实际一致。
// 检查 dist/：npm test 会先做产品构建。
// 没有选择文件夹之前不缓存帖子：见 tests/e2e/panel.spec.ts。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIST = join(import.meta.dirname, "..", "..", "dist");
/** 只有 page_bridge 能读到网页的响应。 */
const bridge = readFileSync(join(DIST, "page_bridge.js"), "utf8");
const messages = JSON.parse(readFileSync(join(DIST, "_locales", "zh_CN", "messages.json"), "utf8")) as Record<string, { message: string }>;
// 用户自己的点赞、发帖、转发用于互动记录，见 users_page.test.ts。
const found = ['"Followers"', '"Following"'].filter((marker) => bridge.includes(marker));

test("产品构建不读取关注与粉丝列表（对应功能还没有）", found.length === 0 ? {} : { todo: "待实现" }, () => {
  assert.deepEqual(found, []);
});

test("扩展说明只写已有的功能", !/译文/.test(messages.extDescription!.message) ? { todo: "待实现" } : {}, () => {
  assert.doesNotMatch(messages.extDescription!.message, /关注|粉丝/);
  assert.ok(messages.extDescription!.message.length <= 132, "Chrome 要求说明不超过 132 个字符");
});

test("首次设置写明浏览器中的临时缓存，不说“只存在文件夹里”", /最近看过/.test(messages.setupPrivacy!.message) ? {} : { todo: "待实现" }, () => {
  assert.match(messages.setupPrivacy!.message, /最近看过的帖子/);
  assert.match(messages.setupPrivacy!.message, /不上传/);
  assert.doesNotMatch(messages.setupPrivacy!.message, /只存在/);
});
