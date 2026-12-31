import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_PASSIVE_PAGES, addListSample, addPassivePage, createSocialState, hasCompleteRun, passiveSummary } from "./social_cache.ts";
import type { SyncResult } from "../x_api/list_sync.ts";

test("样本每种通道、每种列表只留前 2 页", () => {
  const state = createSocialState();
  const sample = { channel: "rest", kind: "followers" as const, page: 1, http_status: 200, body: "{}" };
  assert.deepEqual([addListSample(state, sample), addListSample(state, sample), addListSample(state, sample)], [true, true, false]);
  assert.equal(addListSample(state, { ...sample, kind: "following" }), true);
});

test("每种方式最多完整跑一遍：停止的不算", () => {
  const state = createSocialState();
  const run = { channel: "rest", kind: "followers", status: "stopped" } as SyncResult;
  state.runs.push(run);
  assert.equal(hasCompleteRun(state, "rest", "followers"), false);
  state.runs.push({ ...run, status: "complete" });
  assert.equal(hasCompleteRun(state, "rest", "followers"), true);
  assert.equal(hasCompleteRun(state, "rest", "following"), false);
});

test("被动列表页只留最近的 MAX_PASSIVE_PAGES 页；摘要不含用户", () => {
  const state = createSocialState();
  const user = { rest_id: "7", handle: "someone", name: "Some One", followers_count: null, following_count: null };
  for (let i = 0; i < MAX_PASSIVE_PAGES + 3; i++) {
    addPassivePage(state, {
      type: "report_list_page",
      operation: "Followers",
      http_status: 200,
      user_id: i % 2 === 0 ? "100" : "200",
      cursor: i === 0 ? null : `c${i}`,
      result: { status: "ok", users: [user], next_cursor: null },
      received_at: i,
    });
  }
  assert.equal(state.passive.length, MAX_PASSIVE_PAGES);
  assert.equal(state.passive[0]!.received_at, 3);
  const summary = passiveSummary(state, "200");
  assert.equal(summary[0]!.own, true);
  assert.equal(summary[1]!.own, false);
  assert.ok(!JSON.stringify(summary).includes("someone"));
});
