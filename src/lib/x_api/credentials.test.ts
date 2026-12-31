// 登录凭据只在内容脚本中使用。执行指令返回给管理页的结果、经同步写进内存的结果、调试导出中，
// 都不出现 ct0 的值与 Bearer token（只出现从 twid 解析出的账号 rest_id）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { executeXApiCommand, type XApiCommand } from "./executor.ts";
import { parseFetchOutcome, runLookup, syncRestList } from "./list_sync.ts";
import { buildDebugExport } from "../diagnostics/debug_export.ts";
import { createCaptureCache } from "../store/capture_cache.ts";
import { addListSample, createSocialState } from "../store/social_cache.ts";

const CT0 = "f00dfacecafe0123456789abcdef0123456789abcdef0123456789abcdef0123";
const BEARER = `Bearer ${"Q".repeat(60)}%3Dsecret`;
const COOKIES = `guest_id=v1%3A1; ct0=${CT0}; twid=u%3D100`;

/** 假的 X：列表两页、lookup 一次；响应体中不含凭据（真实 X 也不会回显）。 */
const fakeFetch = (async (url: string) => {
  if (url.includes("friendships/lookup")) {
    return new Response(JSON.stringify([{ id_str: "1", screen_name: "a", connections: ["followed_by"] }]), { status: 200 });
  }
  const body = url.includes("cursor=-1")
    ? { users: [{ id_str: "1", screen_name: "a", name: "A" }], next_cursor_str: "55" }
    : { users: [{ id_str: "2", screen_name: "b", name: "B" }], next_cursor_str: "0" };
  return new Response(JSON.stringify(body), { status: 200, headers: { "x-rate-limit-remaining": "9" } });
}) as typeof fetch;

const env = { fetch: fakeFetch, cookies: () => COOKIES, bearer: () => BEARER };

function assertNoCredentials(text: string, where: string): void {
  assert.ok(!text.includes(CT0), `${where} 中出现了 ct0 的值`);
  assert.ok(!text.includes(BEARER) && !text.includes("Q".repeat(60)), `${where} 中出现了 Bearer token`);
  assert.ok(!text.includes("u%3D100"), `${where} 中出现了 twid 原文`);
}

test("执行指令的结果、同步结果与调试导出中都没有 ct0 的值和 Bearer token", async () => {
  const social = createSocialState();
  let page = 0;
  // 内容脚本 → sendResponse 的 JSON 序列化 → 管理页 parseFetchOutcome，与真实链路相同。
  const viaMessage = async (command: XApiCommand) => {
    const outcome = await executeXApiCommand(command, env);
    const wire = JSON.stringify(outcome);
    assertNoCredentials(wire, "返回给管理页的结果");
    return parseFetchOutcome(JSON.parse(wire));
  };
  const run = await syncRestList("followers", {
    fetchPage: async (request) => {
      const outcome = await viaMessage({ type: "fetch_list_page", ...request });
      if (outcome.ok) addListSample(social, { channel: "rest", kind: "followers", page: ++page, http_status: outcome.http_status, body: outcome.body });
      return outcome;
    },
    sleep: async () => {},
    random: () => 0,
    now: () => 0,
    cancelled: () => false,
  });
  assert.equal(run.status, "complete");
  assert.equal(run.account_id, "100");
  social.runs.push(run);
  social.lookups.push(
    await runLookup(["1"], "100", "api.x.com", { fetchLookup: (base, ids) => viaMessage({ type: "fetch_lookup", base, user_ids: ids }), now: () => 0 }),
  );
  const exported = JSON.stringify(
    buildDebugExport(createCaptureCache(), { extension_version: "0.1.0", user_agent: "test", now: new Date(0), social }),
  );
  assertNoCredentials(exported, "调试导出");
  assert.ok(exported.includes('"account_id":"100"'), "只有账号 rest_id");
});

test("请求失败、未登录时的结果中也没有凭据", async () => {
  const command: XApiCommand = { type: "fetch_lookup", base: "api.x.com", user_ids: ["1"] };
  const failing = { ...env, fetch: (async () => { throw new TypeError(`network ${CT0}`.slice(0, 7)); }) as typeof fetch };
  for (const e of [failing, { ...env, cookies: () => `ct0=${CT0}` }, { ...env, bearer: () => null }]) {
    assertNoCredentials(JSON.stringify(await executeXApiCommand(command, e)), "失败结果");
  }
});
