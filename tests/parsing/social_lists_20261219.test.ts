// 解析回归测试：GraphQL Followers / Following 的一页。
// 真实响应来自 2026-12-19（已脱敏、每页裁到 5 个用户）；文件名带 constructed 的按真实响应改写。
// 期望值由测试按响应结构独立提取，不调用被测代码。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseGraphqlListPage } from "../../src/lib/x/social_lists.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");
const read = (path: string): string => readFileSync(join(FIXTURES, path), "utf8");

type Json = Record<string, any>;

/** 按真实结构取条目：data.user.result.timeline.timeline.instructions[].entries[]。 */
function entries(body: string): Json[] {
  const instructions: Json[] = JSON.parse(body).data.user.result.timeline.timeline.instructions;
  return instructions.flatMap((i) => (Array.isArray(i.entries) ? i.entries : []));
}

function expectedUsers(body: string) {
  return entries(body)
    .filter((e) => e.entryId.startsWith("user-"))
    .map((e) => {
      const u = e.content.itemContent.user_results.result;
      return {
        rest_id: u.rest_id,
        handle: u.core.screen_name,
        name: u.core.name,
        followers_count: u.relationship_counts.followers,
        following_count: u.relationship_counts.following,
      };
    });
}

const bottomCursor = (body: string): string | undefined => entries(body).find((e) => e.content.cursorType === "Bottom")?.content.value;

function ok(body: string) {
  const result = parseGraphqlListPage(body);
  assert.equal(result.status, "ok", result.status === "unknown" ? result.reason : "");
  return (result as Extract<typeof result, { status: "ok" }>).page;
}

// ---------- 真实响应 ----------

for (const path of ["Followers/20261219_page1.json", "Followers/20261219_page2.json", "Following/20261219_page1.json", "Following/20261219_page2.json"]) {
  test(`${path}：按条目顺序解析出全部用户与字段；下一页游标取 Bottom 游标`, () => {
    const body = read(path);
    const page = ok(body);
    const expected = expectedUsers(body);
    assert.equal(expected.length, 5);
    assert.deepEqual(page.users, expected);
    assert.equal(page.next_cursor, bottomCursor(body));
    assert.notEqual(page.next_cursor, null);
  });
}

test("第一页的 TimelineClearCache、TimelineTerminateTimeline 指令不影响解析", () => {
  const body = read("Followers/20261219_page1.json");
  const types = JSON.parse(body).data.user.result.timeline.timeline.instructions.map((i: Json) => i.type);
  assert.deepEqual(types, ["TimelineClearCache", "TimelineTerminateTimeline", "TimelineAddEntries"]);
  assert.equal(ok(body).users.length, 5);
});

// ---------- 末页（最后一页仍有用户，Bottom 游标以 0| 开头） ----------

test("末页：Bottom 游标以 0| 开头时 next_cursor 为 null，这一页的用户照常解析", () => {
  const body = read("Following/20261219_constructed_end_page.json");
  const page = ok(body);
  assert.equal(page.next_cursor, null);
  assert.deepEqual(page.users, expectedUsers(body));
});

// ---------- 判不了末页时不能当作完整 ----------

test("中间的空页：没有用户、Bottom 游标正常时不是末页，next_cursor 为该游标", () => {
  const body = read("Followers/20261219_constructed_empty_page.json");
  const page = ok(body);
  assert.deepEqual(page.users, []);
  assert.equal(page.next_cursor, "redacted");
});

test("有用户却没有 Bottom 游标：无法判断是否末页，返回无法识别", () => {
  const result = parseGraphqlListPage(read("Followers/20261219_constructed_no_bottom_cursor.json"));
  assert.equal(result.status, "unknown");
});

// ---------- 结构变化 ----------

test("结构变化：用户对象改名后一个都识别不出时，返回无法识别", () => {
  const body = read("Followers/20261219_page2.json").replaceAll('"user_results"', '"user_results_v2"');
  assert.equal(parseGraphqlListPage(body).status, "unknown");
});

test("结构变化：条目改名后仍按 itemType 为 TimelineUser 识别用户类条目，用户对象也改名时返回无法识别", () => {
  const body = read("Followers/20261219_page2.json").replaceAll('"user_results"', '"user_results_v2"').replaceAll('"entryId": "user-', '"entryId": "account-');
  assert.equal(parseGraphqlListPage(body).status, "unknown");
});

test("不是 JSON、只有 errors：返回无法识别，不返回空列表", () => {
  assert.equal(parseGraphqlListPage("<html>").status, "unknown");
  assert.equal(parseGraphqlListPage(JSON.stringify({ errors: [{ code: 88, message: "Rate limit exceeded" }] })).status, "unknown");
});
