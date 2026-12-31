import { test } from "node:test";
import assert from "node:assert/strict";
import { PAGE_DELAY_MAX_MS, PAGE_DELAY_MIN_MS, errorsSummary, parseFetchOutcome, runLookup, syncGraphqlList, syncRestList, type FetchOutcome, type GraphqlPageRequest, type ListPageRequest } from "./list_sync.ts";

const RATE = { limit: 15, remaining: 14, reset: 1797674400 };

function page(ids: string[], next: string): FetchOutcome {
  const users = ids.map((id) => ({ id_str: id, screen_name: `u${id}`, name: `N${id}`, followers_count: 1, friends_count: 2 }));
  return { ok: true, http_status: 200, body: JSON.stringify({ users, next_cursor_str: next }), account_id: "100", rate_limit: RATE };
}

function status(code: number, account: string | null = "100"): FetchOutcome {
  return { ok: true, http_status: code, body: "{}", account_id: account, rate_limit: RATE };
}

/** 按顺序返回预设结果的假执行方，记录请求与等待。 */
function deps(responses: FetchOutcome[], options: { cancelAfter?: number } = {}) {
  const requests: ListPageRequest[] = [];
  const sleeps: number[] = [];
  let clock = 0;
  return {
    requests,
    sleeps,
    deps: {
      fetchPage: async (request: ListPageRequest) => {
        requests.push(request);
        clock += 100;
        const next = responses.shift();
        if (next === undefined) throw new Error("多发了请求");
        return next;
      },
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
      random: () => 0.5,
      now: () => clock,
      cancelled: () => options.cancelAfter !== undefined && requests.length >= options.cancelAfter,
    },
  };
}

test("翻到末页：按返回顺序去重，页间随机等待 1.2–2 秒", async () => {
  const d = deps([page(["1", "2"], "55"), page(["2", "3"], "0")]);
  const result = await syncRestList("followers", d.deps);
  assert.equal(result.status, "complete");
  assert.deepEqual(result.users.map((u) => u.rest_id), ["1", "2", "3"]);
  assert.deepEqual(d.requests.map((r) => r.cursor), ["-1", "55"]);
  assert.equal(result.pages.length, 2);
  assert.equal(result.account_id, "100");
  assert.equal(d.sleeps.length, 1);
  assert.ok(d.sleeps[0]! >= PAGE_DELAY_MIN_MS && d.sleeps[0]! <= PAGE_DELAY_MAX_MS);
  assert.deepEqual(result.pages[0]?.rate_limit, RATE);
});

test("429 立即停止，不重试、不换地址或通道", async () => {
  for (const at of [0, 1]) {
    const responses = at === 0 ? [status(429)] : [page(["1"], "55"), status(429)];
    const d = deps(responses);
    const result = await syncRestList("following", d.deps);
    assert.equal(result.status, "stopped");
    assert.equal(result.reason, "rate_limited");
    assert.equal(d.requests.length, at + 1, "429 之后不再发请求");
    assert.ok(d.requests.every((r) => r.base === "api.x.com"), "不换地址");
  }
});

test("同步中账号变化或登录失效时停止", async () => {
  const changed = deps([page(["1"], "55"), { ...page(["2"], "0"), account_id: "200" } as FetchOutcome]);
  const result = await syncRestList("followers", changed.deps);
  assert.equal(result.reason, "account_changed");
  assert.deepEqual(result.users.map((u) => u.rest_id), ["1"]);
  for (const outcome of [status(401), status(403)]) {
    assert.equal((await syncRestList("followers", deps([outcome]).deps)).reason, "unauthorized");
  }
  assert.equal((await syncRestList("followers", deps([status(200, null)]).deps)).reason, "not_logged_in");
});

test("无法解析的页结果为未知并停止，不产生空列表", async () => {
  for (const body of ["not json", "{}", '{"users":[{"screen_name":"x"}],"next_cursor_str":"0"}', '{"users":[],"next_cursor_str":"0","errors":[]}']) {
    const d = deps([{ ok: true, http_status: 200, body, account_id: "100", rate_limit: RATE }]);
    const result = await syncRestList("followers", d.deps);
    assert.equal(result.status, "stopped", body);
    assert.equal(result.reason, "unknown_page", body);
  }
});

test("api.x.com 第一页 404 时换 x.com/i/api；两个都 404 时通道不可用", async () => {
  const fallback = deps([status(404), page(["1"], "0")]);
  const ok = await syncRestList("following", fallback.deps);
  assert.equal(ok.status, "complete");
  assert.deepEqual(fallback.requests.map((r) => r.base), ["api.x.com", "x.com/i/api"]);
  assert.equal(ok.pages[0]?.base, "x.com/i/api");
  const both = await syncRestList("following", deps([status(404), status(404)]).deps);
  assert.equal(both.reason, "unavailable");
  // 第一页之后的 404 不换地址。
  const later = deps([page(["1"], "55"), status(404)]);
  assert.equal((await syncRestList("following", later.deps)).reason, "unavailable");
  assert.equal(later.requests.length, 2);
});

test("其他 HTTP 错误、请求失败、用户停止：都停止", async () => {
  assert.equal((await syncRestList("followers", deps([status(500)]).deps)).reason, "http_error");
  const failed = deps([{ ok: false, error: "跨域被拒" }, { ok: false, error: "没有打开的 x.com 标签页" }]);
  assert.equal((await syncRestList("followers", failed.deps)).reason, "fetch_failed");
  assert.deepEqual(failed.requests.map((r) => r.base), ["api.x.com", "x.com/i/api"], "第一个地址请求失败时换第二个");
  const cancel = deps([page(["1"], "55"), page(["2"], "0")], { cancelAfter: 1 });
  const result = await syncRestList("followers", cancel.deps);
  assert.equal(result.reason, "cancelled");
  assert.equal(cancel.requests.length, 1);
});

test("内容脚本的回复：合规时生成新对象，不合规时当作请求失败", () => {
  const ok = { ok: true, http_status: 200, body: "{}", account_id: "100", rate_limit: { limit: 15, remaining: null, reset: 1 }, extra: 1 };
  const { extra: _, ...expected } = ok;
  assert.deepEqual(parseFetchOutcome(ok), expected);
  assert.deepEqual(parseFetchOutcome({ ok: false, error: "x" }), { ok: false, error: "x" });
  for (const bad of [null, "x", { ...ok, http_status: 700 }, { ...ok, body: 1 }, { ...ok, account_id: "abc" }, { ...ok, rate_limit: { limit: -1 } }]) {
    assert.equal(parseFetchOutcome(bad).ok, false, JSON.stringify(bad));
  }
});

test("friendships/lookup：账号不符、429 停止；成功时返回关系", async () => {
  const outcome = (o: Partial<Extract<FetchOutcome, { ok: true }>>): FetchOutcome => ({
    ok: true,
    http_status: 200,
    body: JSON.stringify([{ id_str: "1", screen_name: "a", connections: ["followed_by"] }]),
    account_id: "100",
    rate_limit: RATE,
    ...o,
  });
  const run = (o: FetchOutcome) => runLookup(["1"], "100", "api.x.com", { fetchLookup: async () => o, now: () => 0 });
  const ok = await run(outcome({}));
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.relationships, [{ rest_id: "1", handle: "a", connections: ["followed_by"] }]);
  assert.equal((await run(outcome({ account_id: "200" }))).reason, "account_changed");
  assert.equal((await run(outcome({ http_status: 429 }))).reason, "rate_limited");
  assert.equal((await run(outcome({ body: "{}" }))).reason, "unknown_page");
});

// —— GraphQL ——

function gqlBody(ids: string[], bottom: string | null): string {
  const entries: unknown[] = ids.map((id) => ({
    entryId: `user-${id}`,
    content: { itemContent: { itemType: "TimelineUser", user_results: { result: { __typename: "User", rest_id: id, core: { screen_name: `u${id}`, name: `N${id}` } } } } },
  }));
  if (bottom !== null) entries.push({ entryId: "cursor-bottom-1", content: { cursorType: "Bottom", value: bottom } });
  return JSON.stringify({ data: { user: { result: { timeline: { timeline: { instructions: [{ type: "TimelineAddEntries", entries }] } } } } } });
}

function gql(body: string, status = 200, account: string | null = "100"): FetchOutcome {
  return { ok: true, http_status: status, body, account_id: account, rate_limit: RATE };
}

function gqlDeps(responses: FetchOutcome[]) {
  const requests: GraphqlPageRequest[] = [];
  let clock = 0;
  return {
    requests,
    deps: {
      fetchPage: async (request: GraphqlPageRequest) => {
        requests.push(request);
        clock += 100;
        return responses.shift() ?? { ok: false as const, error: "没有更多响应" };
      },
      sleep: async () => {},
      random: () => 0.5,
      now: () => clock,
      cancelled: () => false,
    },
  };
}

test("GraphQL：从第一页（cursor 为 null）沿 Bottom 游标翻到 0| 末页", async () => {
  const d = gqlDeps([gql(gqlBody(["1", "2"], "1|a")), gql(gqlBody([], "1|b")), gql(gqlBody(["3"], "0|z"))]);
  const result = await syncGraphqlList("following", d.deps);
  assert.equal(result.status, "complete");
  assert.equal(result.channel, "graphql");
  assert.deepEqual(result.users.map((u) => u.rest_id), ["1", "2", "3"]);
  assert.deepEqual(d.requests.map((r) => r.cursor), [null, "1|a", "1|b"]);
  assert.deepEqual(result.pages.map((p) => p.rate_limit.remaining), [14, 14, 14]);
});

test("GraphQL：429、401/403、404 与其他错误停止，不重试；说明带 HTTP 状态与 errors", async () => {
  const rejected = JSON.stringify({ errors: [{ code: 353, message: "This request requires a matching csrf cookie and header." }] });
  for (const [code, reason] of [[429, "rate_limited"], [401, "unauthorized"], [403, "unauthorized"], [404, "unavailable"], [500, "http_error"]] as const) {
    const d = gqlDeps([gql(rejected, code), gql(gqlBody(["9"], "0|z"))]);
    const result = await syncGraphqlList("followers", d.deps);
    assert.equal(result.reason, reason);
    assert.equal(d.requests.length, 1, "不重试");
    assert.ok(result.detail?.includes(`HTTP ${code}`) && result.detail.includes("353"), result.detail ?? "");
  }
  assert.equal(errorsSummary("x"), null);
});

test("GraphQL：200 但只有 errors、无法解析时为未知；账号变化、未登录、通道不可用时停止", async () => {
  const onlyErrors = await syncGraphqlList("followers", gqlDeps([gql(JSON.stringify({ errors: [{ code: 336, message: "x" }] }))]).deps);
  assert.equal(onlyErrors.reason, "unknown_page");
  assert.ok(onlyErrors.detail?.includes("336"));
  const changed = await syncGraphqlList("followers", gqlDeps([gql(gqlBody(["1"], "1|a")), gql(gqlBody(["2"], "0|z"), 200, "200")]).deps);
  assert.equal(changed.reason, "account_changed");
  assert.equal((await syncGraphqlList("followers", gqlDeps([gql(gqlBody(["1"], "0|z"), 200, null)]).deps)).reason, "not_logged_in");
  const unavailable = await syncGraphqlList("followers", gqlDeps([{ ok: false, error: "GraphQL 通道不可用：生成不了 transaction-id" }]).deps);
  assert.equal(unavailable.reason, "not_ready");
  assert.equal(unavailable.detail, "GraphQL 通道不可用：生成不了 transaction-id");
  const noBottom = await syncGraphqlList("followers", gqlDeps([gql(gqlBody(["1"], null))]).deps);
  assert.equal(noBottom.reason, "unknown_page", "没有 Bottom 游标判断不了是否完整");
});
