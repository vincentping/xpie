import { test } from "node:test";
import assert from "node:assert/strict";
import { graphqlOperation, listVariables } from "./graphql_url.ts";

const BASE = "https://x.com/home";

test("识别相对与绝对 URL 中的 operation，忽略查询串", () => {
  assert.equal(graphqlOperation("/i/api/graphql/abc123/HomeTimeline?variables=%7B%7D", BASE), "HomeTimeline");
  assert.equal(graphqlOperation("https://x.com/i/api/graphql/def456/UserByScreenName", BASE), "UserByScreenName");
});

test("非 GraphQL 路径返回 null", () => {
  assert.equal(graphqlOperation("/home", BASE), null);
  assert.equal(graphqlOperation("/i/api/1.1/friends/list.json", BASE), null);
  assert.equal(graphqlOperation("/i/api/graphql/abc123", BASE), null);
  assert.equal(graphqlOperation("/i/api/graphql/abc123/Op/extra", BASE), null);
});

test("listVariables：从 variables 读出 userId 与 cursor；没有或格式不对时为 null", () => {
  const url = (v: unknown) => `/i/api/graphql/q/Followers?variables=${encodeURIComponent(JSON.stringify(v))}&features=%7B%7D`;
  assert.deepEqual(listVariables(url({ userId: "100", count: 20 }), BASE), { user_id: "100", cursor: null });
  assert.deepEqual(listVariables(url({ userId: "100", cursor: "1|2" }), BASE), { user_id: "100", cursor: "1|2" });
  assert.deepEqual(listVariables(url({ userId: 100, cursor: "" }), BASE), { user_id: null, cursor: null });
  assert.deepEqual(listVariables("/i/api/graphql/q/Followers?variables=%7Bbroken", BASE), { user_id: null, cursor: null });
  assert.deepEqual(listVariables("/i/api/graphql/q/Followers", BASE), { user_id: null, cursor: null });
});
