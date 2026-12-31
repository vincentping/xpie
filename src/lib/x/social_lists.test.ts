import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFriendshipsLookup, parseGraphqlListPage, parseRestListPage } from "./social_lists.ts";

test("REST 列表页：用户按返回顺序；next_cursor_str 为 0 是末页", () => {
  const body = JSON.stringify({
    users: [{ id_str: "1", screen_name: "a", name: "A", followers_count: 3, friends_count: 4 }],
    next_cursor_str: "0",
  });
  assert.deepEqual(parseRestListPage(body), {
    status: "ok",
    page: { users: [{ rest_id: "1", handle: "a", name: "A", followers_count: 3, following_count: 4 }], next_cursor: null },
  });
  const more = parseRestListPage(JSON.stringify({ users: [], next_cursor_str: "1700000000000000000" }));
  assert.equal(more.status === "ok" && more.page.next_cursor, "1700000000000000000");
});

test("REST 列表页：结构不对时返回 unknown", () => {
  for (const body of ["x", "[]", "{}", '{"users":[]}', '{"users":[{"id":1}],"next_cursor_str":"0"}', '{"errors":[{"code":88}]}']) {
    assert.equal(parseRestListPage(body).status, "unknown", body);
  }
});

test("friendships/lookup：关系列表；结构不对时返回 unknown", () => {
  const body = JSON.stringify([
    { id_str: "1", screen_name: "a", connections: ["following", "followed_by"] },
    { id_str: "2", screen_name: "b", connections: ["none", "<b>"] },
  ]);
  assert.deepEqual(parseFriendshipsLookup(body), {
    status: "ok",
    relationships: [
      { rest_id: "1", handle: "a", connections: ["following", "followed_by"] },
      { rest_id: "2", handle: "b", connections: ["none"] },
    ],
  });
  for (const bad of ["x", "{}", '[{"id_str":"1"}]', '{"errors":[]}']) assert.equal(parseFriendshipsLookup(bad).status, "unknown", bad);
});

// —— GraphQL Followers / Following（构造的响应；真实响应的测试见 tests/parsing/） ——

function gqlUser(id: string) {
  return { __typename: "User", rest_id: id, core: { screen_name: `u${id}`, name: `N${id}` }, relationship_counts: { followers: 1, following: 2 }, legacy: {} };
}

function gqlPage(ids: string[], bottom: string | null, extraEntries: unknown[] = []) {
  const entries: unknown[] = ids.map((id) => ({
    entryId: `user-${id}`,
    content: { entryType: "TimelineTimelineItem", itemContent: { itemType: "TimelineUser", user_results: { result: gqlUser(id) } } },
  }));
  entries.push({ entryId: "cursor-top-1", content: { entryType: "TimelineTimelineCursor", value: "top", cursorType: "Top" } });
  if (bottom !== null) entries.push({ entryId: "cursor-bottom-1", content: { entryType: "TimelineTimelineCursor", value: bottom, cursorType: "Bottom" } });
  entries.push(...extraEntries);
  return JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions: [{ type: "TimelineAddEntries", entries }] } } } } } });
}

test("GraphQL 列表页：按条目顺序收用户，下一页取 Bottom 游标；末页只看 Bottom 游标的 0|", () => {
  const result = parseGraphqlListPage(gqlPage(["3", "1", "2"], "1|1700"));
  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.deepEqual(result.page.users.map((u) => u.rest_id), ["3", "1", "2"]);
  assert.equal(result.page.next_cursor, "1|1700");
  assert.equal(result.page.users[0]?.handle, "u3");
  const end = parseGraphqlListPage(gqlPage([], "0|1700"));
  assert.deepEqual(end, { status: "ok", page: { users: [], next_cursor: null } });
  // 没有用户、Bottom 游标正常的中间空页不是末页（不能误判为完整）。
  const empty = parseGraphqlListPage(gqlPage([], "1|1700"));
  assert.deepEqual(empty, { status: "ok", page: { users: [], next_cursor: "1|1700" } });
  // 没有 Bottom 游标：判断不了是否末页。
  assert.equal(parseGraphqlListPage(gqlPage(["4"], null)).status, "unknown");
  // 有用户、Bottom 游标以 "0|" 开头的也是末页。
  const last = parseGraphqlListPage(gqlPage(["4"], "0|1700"));
  assert.equal(last.status === "ok" && last.page.next_cursor, null);
});

test("GraphQL 列表页：条目内部嵌套的其他用户不收", () => {
  const nested = {
    entryId: "user-9",
    content: { itemContent: { itemType: "TimelineUser", user_results: { result: { ...gqlUser("9"), affiliates: { user_results: { result: gqlUser("99") } } } } } },
  };
  const result = parseGraphqlListPage(gqlPage([], "x", [nested]));
  assert.deepEqual(result.status === "ok" && result.page.users.map((u) => u.rest_id), ["9"]);
});

test("GraphQL 列表页：结构变了时返回 unknown，不当作空列表", () => {
  const renamed = gqlPage(["1"], "x").replaceAll('"rest_id"', '"rest_id_v2"');
  for (const body of ["x", "{}", '{"errors":[{"code":88}]}', '{"data":{"user":{}}}', renamed]) {
    assert.equal(parseGraphqlListPage(body).status, "unknown", body.slice(0, 60));
  }
  // 只靠 itemType 判定用户类条目。
  const opaque = gqlPage(["1"], "x").replaceAll('"user-1"', '"e-1"').replaceAll('"rest_id"', '"rest_id_v2"');
  assert.equal(parseGraphqlListPage(opaque).status, "unknown");
});
