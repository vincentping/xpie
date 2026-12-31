import { test } from "node:test";
import assert from "node:assert/strict";
import { graphqlListUrl, isTidPath, isTransactionId, listPath, listTemplateFromUrl, parseListTemplate } from "./graphql_list.ts";

const QID = "RE3xAAAAAAAAAAAAAAAAAA";
const enc = (v: unknown) => encodeURIComponent(JSON.stringify(v));
const WEB_URL = `/i/api/graphql/${QID}/Followers?variables=${enc({ userId: "100", count: 20, cursor: "1|2", includePromotedContent: false, withGrokTranslatedBio: false })}&features=${enc({ a_enabled: true, b: false })}`;

test("从网页自己的请求学模板：去掉 userId 与 cursor，保留其余 variables、features", () => {
  const template = listTemplateFromUrl(WEB_URL, "https://x.com/me/followers");
  assert.deepEqual(template, {
    operation: "Followers",
    query_id: QID,
    features: { a_enabled: true, b: false },
    variables: { count: 20, includePromotedContent: false, withGrokTranslatedBio: false },
    field_toggles: null,
  });
  assert.equal(listPath(template!), `/i/api/graphql/${QID}/Followers`);
  // 不是列表 operation、features 有非布尔值、variables 有字符串值、queryId 不合规：不学。
  assert.equal(listTemplateFromUrl(WEB_URL.replace("/Followers", "/CreateTweet"), "https://x.com"), null);
  assert.equal(listTemplateFromUrl(WEB_URL.replace(enc({ a_enabled: true, b: false }), enc({ a: "x" })), "https://x.com"), null);
  assert.equal(listTemplateFromUrl(`/i/api/graphql/${QID}/Following?variables=${enc({ userId: "1", q: "x" })}&features=%7B%7D`, "https://x.com"), null);
  assert.equal(listTemplateFromUrl(WEB_URL.replace(QID, "a/b"), "https://x.com"), null);
  assert.equal(parseListTemplate({ operation: "Followers", query_id: QID, features: {}, variables: { userId: "1" }, field_toggles: null }), null);
});

test("拼网址：userId 为当前账号，第一页没有 cursor；features 照网页", () => {
  const template = listTemplateFromUrl(WEB_URL, "https://x.com")!;
  const first = new URL(graphqlListUrl(template, "100", null));
  assert.equal(first.origin + first.pathname, `https://x.com/i/api/graphql/${QID}/Followers`);
  assert.deepEqual(JSON.parse(first.searchParams.get("variables")!), { userId: "100", count: 20, includePromotedContent: false, withGrokTranslatedBio: false });
  assert.deepEqual(JSON.parse(first.searchParams.get("features")!), { a_enabled: true, b: false });
  assert.equal(first.searchParams.get("fieldToggles"), null);
  const next = new URL(graphqlListUrl(template, "100", "1|2"));
  assert.equal(JSON.parse(next.searchParams.get("variables")!).cursor, "1|2");
});

test("签名路径与 transaction-id 的格式", () => {
  assert.ok(isTidPath(`/i/api/graphql/${QID}/Following`));
  assert.ok(!isTidPath(`/i/api/graphql/${QID}/Followers/`));
  assert.ok(isTransactionId(btoa("x".repeat(70))));
  assert.ok(!isTransactionId(btoa("e:TypeError: x")), "X 生成出错时的值");
  assert.ok(!isTransactionId("a b"));
  assert.ok(!isTransactionId("A".repeat(201)));
  assert.ok(!isTransactionId(""));
});
