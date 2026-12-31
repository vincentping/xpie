import { test } from "node:test";
import assert from "node:assert/strict";
import { lookupStatusText, syncStatusText } from "./social_view.ts";
import type { LookupRun, SyncResult } from "../x_api/list_sync.ts";
import { NOT_X_TAB } from "../x_api/target_tab.ts";

const base: SyncResult = { status: "stopped", reason: "fetch_failed", detail: NOT_X_TAB, kind: "following", channel: "scroll", account_id: null, users: [], pages: [], started_at: 0, elapsed_ms: 0 };

test("状态行：停止时写出原因；当前标签页不是 x.com 的提示原样显示", () => {
  assert.equal(syncStatusText(base), `following 已停止，结果不完整：${NOT_X_TAB}`);
  assert.equal(syncStatusText({ ...base, reason: "cancelled", detail: null }), "following 已停止，结果不完整：已手动停止");
  assert.equal(syncStatusText({ ...base, status: "complete", reason: null, detail: null }), "following 完成：0 人，0 页。");
  assert.equal(syncStatusText({ ...base, channel: "graphql", reason: "not_ready", detail: "没有模板" }), "GraphQL 通道不可用：没有模板");
});

test("复查状态行：停止时写出原因", () => {
  const lookup: LookupRun = { status: "stopped", reason: "fetch_failed", detail: NOT_X_TAB, account_id: null, requested: 1, relationships: [], http_status: null, elapsed_ms: 0, rate_limit: null };
  assert.equal(lookupStatusText(lookup), `复查已停止：${NOT_X_TAB}`);
  assert.equal(lookupStatusText({ ...lookup, status: "ok", reason: null, detail: null }), "复查完成：0 个。");
});
