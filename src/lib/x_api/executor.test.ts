import { test } from "node:test";
import assert from "node:assert/strict";
import { accountFromCookies, commandUrl, cookieValue, executeScrollList, executeXApiCommand, listKindOfPath, parseXApiCommand, type XApiCommand } from "./executor.ts";
import { parseScrollOutcome } from "./scroll_sync.ts";

const EXT = "abcdefghijklmnopabcdefghijklmnop";
const MANAGER = { id: EXT, url: `chrome-extension://${EXT}/manager.html` };
const BEARER = `Bearer ${"A".repeat(40)}`;
const COOKIES = 'guest_id=v1%3A1; ct0=csrf123; twid=u%3D100; lang=en';

test("指令只接受本扩展管理页发来的登记类型；网址按字段拼出", () => {
  const page = { type: "fetch_list_page", channel: "rest", kind: "followers", base: "api.x.com", cursor: "-1" };
  assert.deepEqual(parseXApiCommand({ ...page, extra: "x" }, MANAGER, EXT), page);
  const lookup = { type: "fetch_lookup", base: "x.com/i/api", user_ids: ["1", "2"] };
  assert.deepEqual(parseXApiCommand(lookup, MANAGER, EXT), lookup);
  const badSenders = [
    { ...MANAGER, id: "other" },
    { ...MANAGER, url: `chrome-extension://${EXT}/other.html` },
    { ...MANAGER, url: `chrome-extension://${EXT}/side_panel.html` },
    { id: EXT, url: "https://x.com/home", tab: { id: 1 } },
  ];
  for (const sender of badSenders) assert.equal(parseXApiCommand(page, sender, EXT), null);
  // 不按 sender.tab 区分：e2e 在标签页中打开的 manager.html 也是管理页。
  assert.deepEqual(parseXApiCommand(page, { ...MANAGER, tab: { id: 1 } }, EXT), page);
  const bad = [
    { ...page, type: "fetch" },
    { ...page, channel: "graphql" },
    { ...page, kind: "blocked" },
    { ...page, base: "evil.example" },
    { ...page, cursor: "../x" },
    { ...page, url: "https://evil.example/" , type: "fetch_url" },
    { ...lookup, user_ids: [] },
    { ...lookup, user_ids: Array.from({ length: 101 }, (_, i) => String(i)) },
    { ...lookup, user_ids: ["1", "1"] },
    { ...lookup, user_ids: ["1,2"] },
  ];
  for (const message of bad) assert.equal(parseXApiCommand(message, MANAGER, EXT), null, JSON.stringify(message).slice(0, 80));
  assert.equal(
    commandUrl(page as Parameters<typeof commandUrl>[0]),
    "https://api.x.com/1.1/followers/list.json?count=200&cursor=-1&skip_status=true&include_user_entities=false",
  );
  assert.equal(commandUrl({ ...page, kind: "following", base: "x.com/i/api" } as Parameters<typeof commandUrl>[0]).split("?")[0], "https://x.com/i/api/1.1/friends/list.json");
  assert.equal(commandUrl(lookup as Parameters<typeof commandUrl>[0]), "https://x.com/i/api/1.1/friendships/lookup.json?user_id=1,2");
});

test("Cookie：ct0 与 twid", () => {
  assert.equal(cookieValue(COOKIES, "ct0"), "csrf123");
  assert.equal(accountFromCookies(COOKIES), "100");
  assert.equal(accountFromCookies('twid="u=200"'), "200");
  assert.equal(accountFromCookies("twid=u%3Dabc"), null);
  assert.equal(accountFromCookies("ct0=1"), null);
});

test("执行：带网页的 Bearer token 与 ct0，返回状态、正文、账号与速率限制头；不重试", async () => {
  const calls: Array<[string, RequestInit | undefined]> = [];
  const env = {
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push([url, init]);
      return new Response('{"users":[]}', { status: 429, headers: { "x-rate-limit-remaining": "0", "x-rate-limit-reset": "1797674400" } });
    }) as typeof fetch,
    cookies: () => COOKIES,
    bearer: () => BEARER,
  };
  const command = { type: "fetch_list_page", channel: "rest", kind: "following", base: "api.x.com", cursor: "-1" } as const;
  const outcome = await executeXApiCommand(command, env);
  assert.deepEqual(outcome, {
    ok: true,
    http_status: 429,
    body: '{"users":[]}',
    account_id: "100",
    rate_limit: { limit: null, remaining: 0, reset: 1797674400 },
  });
  assert.equal(calls.length, 1);
  const headers = calls[0]?.[1]?.headers as Record<string, string>;
  assert.equal(headers.authorization, BEARER);
  assert.equal(headers["x-csrf-token"], "csrf123");
  assert.equal(calls[0]?.[1]?.credentials, "include");
});

test("执行：没有 Bearer token、未登录、没有 ct0、请求失败", async () => {
  const command: XApiCommand = { type: "fetch_lookup", base: "api.x.com", user_ids: ["1"] };
  const never = (async () => {
    throw new Error("不应发请求");
  }) as typeof fetch;
  assert.equal((await executeXApiCommand(command, { fetch: never, cookies: () => COOKIES, bearer: () => null })).ok, false);
  const loggedOut = await executeXApiCommand(command, { fetch: never, cookies: () => "ct0=1", bearer: () => BEARER });
  assert.equal(loggedOut.ok && loggedOut.account_id, null);
  assert.equal((await executeXApiCommand(command, { fetch: never, cookies: () => "twid=u%3D1", bearer: () => BEARER })).ok, false);
  const failing = (async () => {
    throw new TypeError("network");
  }) as typeof fetch;
  assert.equal((await executeXApiCommand(command, { fetch: failing, cookies: () => COOKIES, bearer: () => BEARER })).ok, false);
});

test("执行：请求期间账号变化时返回新账号", async () => {
  let cookies = COOKIES;
  const env = {
    fetch: (async () => {
      cookies = "ct0=x; twid=u%3D200";
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
    cookies: () => cookies,
    bearer: () => BEARER,
  };
  const outcome = await executeXApiCommand({ type: "fetch_lookup", base: "api.x.com", user_ids: ["1"] }, env);
  assert.equal(outcome.ok && outcome.account_id, "200");
});

test("scroll_list：只接受管理页发来的、登记的列表种类；只在自己账号已登录、页面对应时滚动", () => {
  assert.deepEqual(parseXApiCommand({ type: "scroll_list", kind: "followers", extra: "x" }, MANAGER, EXT), { type: "scroll_list", kind: "followers" });
  assert.equal(parseXApiCommand({ type: "scroll_list", kind: "verified_followers" }, MANAGER, EXT), null);
  assert.equal(parseXApiCommand({ type: "scroll_list", kind: "followers" }, { id: EXT, url: "https://x.com/me/followers", tab: {} }, EXT), null);

  assert.equal(listKindOfPath("/me/followers"), "followers");
  assert.equal(listKindOfPath("/me/following/"), "following");
  assert.equal(listKindOfPath("/me/verified_followers"), null);
  assert.equal(listKindOfPath("/me/followers/extra"), null);

  let scrolled = 0;
  const env = (cookies: string, path: string) => ({ cookies: () => cookies, path: () => path, scroll: () => void (scrolled += 1) });
  assert.deepEqual(executeScrollList({ type: "scroll_list", kind: "followers" }, env(COOKIES, "/me/followers")), { ok: true, account_id: "100", on_list_page: true });
  assert.equal(scrolled, 1);
  assert.deepEqual(executeScrollList({ type: "scroll_list", kind: "following" }, env(COOKIES, "/me/followers")), { ok: true, account_id: "100", on_list_page: false });
  assert.deepEqual(executeScrollList({ type: "scroll_list", kind: "followers" }, env("ct0=a", "/me/followers")), { ok: true, account_id: null, on_list_page: true });
  assert.equal(scrolled, 1);
  // 结果中没有 ct0。
  assert.ok(!JSON.stringify(executeScrollList({ type: "scroll_list", kind: "followers" }, env(COOKIES, "/me/followers"))).includes("csrf123"));

  assert.deepEqual(parseScrollOutcome({ ok: true, account_id: "100", on_list_page: true, extra: 1 }), { ok: true, account_id: "100", on_list_page: true });
  assert.equal(parseScrollOutcome({ ok: true, account_id: "abc", on_list_page: true }).ok, false);
  assert.equal(parseScrollOutcome(null).ok, false);
});

test("GraphQL 指令：只接受列表种类与合规游标；按网页模板拼网址，带 transaction-id；结果不含 ct0", async () => {
  assert.deepEqual(parseXApiCommand({ type: "fetch_graphql_list_page", kind: "followers", cursor: null, x: 1 }, MANAGER, EXT), { type: "fetch_graphql_list_page", kind: "followers", cursor: null });
  assert.ok(parseXApiCommand({ type: "fetch_graphql_list_page", kind: "following", cursor: "1849|1849" }, MANAGER, EXT));
  for (const cursor of ["", "a b", "x".repeat(201), 1]) {
    assert.equal(parseXApiCommand({ type: "fetch_graphql_list_page", kind: "following", cursor }, MANAGER, EXT), null);
  }
  assert.equal(parseXApiCommand({ type: "fetch_graphql_list_page", kind: "likes", cursor: null }, MANAGER, EXT), null);

  const template = { operation: "Following" as const, query_id: "28TzAAAAAAAAAAAAAAAAAA", features: { f: true }, variables: { count: 20 }, field_toggles: null };
  const calls: Array<[string, Record<string, string>]> = [];
  const paths: string[] = [];
  const env = {
    fetch: (async (url: string, init?: RequestInit) => {
      calls.push([url, init?.headers as Record<string, string>]);
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
    cookies: () => COOKIES,
    bearer: () => BEARER,
    template: (kind: string) => (kind === "following" ? template : null),
    transactionId: async (path: string) => {
      paths.push(path);
      return "dGlkdGlk";
    },
  };
  const outcome = await executeXApiCommand({ type: "fetch_graphql_list_page", kind: "following", cursor: "1|2" }, env);
  assert.equal(outcome.ok && outcome.http_status, 200);
  assert.deepEqual(paths, ["/i/api/graphql/28TzAAAAAAAAAAAAAAAAAA/Following"]);
  const [url, headers] = calls[0]!;
  const parsed = new URL(url);
  assert.equal(parsed.pathname, "/i/api/graphql/28TzAAAAAAAAAAAAAAAAAA/Following");
  assert.deepEqual(JSON.parse(parsed.searchParams.get("variables")!), { userId: "100", count: 20, cursor: "1|2" });
  assert.equal(headers["x-client-transaction-id"], "dGlkdGlk");
  assert.equal(headers["x-csrf-token"], "csrf123");
  assert.ok(!JSON.stringify(outcome).includes("csrf123"), "结果中没有 ct0");

  // 没学到模板、生成不了 transaction-id：不发请求，回复不可用。
  const noTemplate = await executeXApiCommand({ type: "fetch_graphql_list_page", kind: "followers", cursor: null }, env);
  assert.equal(noTemplate.ok, false);
  const noTid = await executeXApiCommand({ type: "fetch_graphql_list_page", kind: "following", cursor: null }, { ...env, transactionId: async () => null });
  assert.equal(noTid.ok, false);
  assert.ok(!noTid.ok && noTid.error.includes("不可用"));
  assert.equal(calls.length, 1);
});
