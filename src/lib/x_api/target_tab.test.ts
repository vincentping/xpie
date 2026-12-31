import { test } from "node:test";
import assert from "node:assert/strict";
import { createTabsApi, type MockTab } from "../../../tests/helpers/chrome_mock.ts";
import { NOT_X_TAB, X_TAB_NO_RESPONSE, X_TAB_QUERY, findXTab, sendToXTab } from "./target_tab.ts";

const COMMAND = { type: "scroll_list", kind: "followers" };
type Result = { ok: true; reply: unknown } | { ok: false; error: string };
const ok = (reply: unknown): Result => ({ ok: true, reply });
const fail = (error: string): Result => ({ ok: false, error });

test("查询条件是当前窗口的活动 x.com 标签页", () => {
  assert.deepEqual(X_TAB_QUERY, { active: true, currentWindow: true, url: "https://x.com/*" });
});

test("只选当前窗口的活动 x.com 标签页，不跨窗口", async () => {
  const tabs: MockTab[] = [
    { id: 1, windowId: 1, active: true, url: "https://x.com/home" }, // 另一个窗口的活动 x.com
    { id: 2, windowId: 2, active: false, url: "https://x.com/me/followers" }, // 本窗口的非活动 x.com
    { id: 3, windowId: 2, active: true, url: "https://x.com/me/following" }, // 本窗口的活动 x.com
  ];
  const { api, calls } = createTabsApi(tabs, 2, async () => "pong");
  assert.deepEqual(await sendToXTab(api, COMMAND, ok, fail), { ok: true, reply: "pong" });
  assert.deepEqual(calls, [
    { api: "tabs.query", args: [X_TAB_QUERY] },
    { api: "tabs.sendMessage", args: [3, COMMAND] },
  ]);
});

test("当前窗口的活动标签页不是 x.com 时提示，不发指令（即使别处有 x.com 标签页）", async () => {
  const tabs: MockTab[] = [
    { id: 1, windowId: 1, active: true, url: "https://x.com/home" },
    { id: 2, windowId: 2, active: false, url: "https://x.com/home" },
    { id: 3, windowId: 2, active: true, url: "https://example.com/" },
  ];
  const { api, calls } = createTabsApi(tabs, 2);
  assert.deepEqual(await findXTab(api), { ok: false, error: NOT_X_TAB });
  assert.deepEqual(await sendToXTab(api, COMMAND, ok, fail), { ok: false, error: NOT_X_TAB });
  assert.equal(calls.filter((c) => c.api === "tabs.sendMessage").length, 0);
});

test("没有任何标签页时同样提示", async () => {
  const { api, calls } = createTabsApi([], 1);
  assert.deepEqual(await sendToXTab(api, COMMAND, ok, fail), { ok: false, error: NOT_X_TAB });
  assert.equal(calls.length, 1);
});

test("内容脚本没有响应时提示刷新", async () => {
  const { api } = createTabsApi([{ id: 5, windowId: 1, active: true, url: "https://x.com/home" }], 1, async () => {
    throw new Error("Could not establish connection");
  });
  assert.deepEqual(await sendToXTab(api, COMMAND, ok, fail), { ok: false, error: X_TAB_NO_RESPONSE });
});
