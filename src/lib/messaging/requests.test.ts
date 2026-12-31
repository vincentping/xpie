import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_COUNT_PER_OPERATION,
  MAX_OPERATIONS_PER_REPORT,
  createRateLimiter,
  createSeenReporter,
  parseReportSeen,
  type ReportSeenRequest,
} from "./requests.ts";

const ID = "abcdefghijklmnopabcdefghijklmnop";
const X_TAB = { id: ID, tab: { id: 1 }, url: "https://x.com/home" };

test("合规的 report_seen 被接受，返回新对象", () => {
  const message = { type: "report_seen", counts: { HomeTimeline: 2 }, extra: true };
  assert.deepEqual(parseReportSeen(message, X_TAB, ID), { type: "report_seen", counts: { HomeTimeline: 2 } });
});

test("发送方不是本扩展在 x.com 标签页中的内容脚本时拒绝", () => {
  const message = { type: "report_seen", counts: { HomeTimeline: 1 } };
  const senders = [
    { ...X_TAB, id: "other" },
    { id: ID, url: "https://x.com/home" }, // 没有 tab：扩展页面或 Service Worker
    { ...X_TAB, url: "https://evil.example/x.com" },
    { ...X_TAB, url: "http://x.com/home" },
    { ...X_TAB, url: "https://x.com.evil.example/" },
    { ...X_TAB, url: undefined },
    { ...X_TAB, url: "not a url" },
  ];
  for (const sender of senders) assert.equal(parseReportSeen(message, sender, ID), null, JSON.stringify(sender));
});

test("字段不合规时拒绝", () => {
  const tooMany = Object.fromEntries(Array.from({ length: MAX_OPERATIONS_PER_REPORT + 1 }, (_, i) => [`Op${i}`, 1]));
  const bad: unknown[] = [
    null,
    "report_seen",
    { type: "other", counts: { A: 1 } },
    { type: "report_seen" },
    { type: "report_seen", counts: [] },
    { type: "report_seen", counts: {} },
    { type: "report_seen", counts: tooMany },
    { type: "report_seen", counts: { "Bad<img src=x>Op": 1 } },
    { type: "report_seen", counts: { "../../EvilPath": 1 } },
    { type: "report_seen", counts: { A: 0 } },
    { type: "report_seen", counts: { A: 1.5 } },
    { type: "report_seen", counts: { A: "1" } },
    { type: "report_seen", counts: { A: MAX_COUNT_PER_OPERATION + 1 } },
  ];
  for (const message of bad) assert.equal(parseReportSeen(message, X_TAB, ID), null, JSON.stringify(message));
});

test("上报器合并同一时段的次数，发送一次", () => {
  const sent: ReportSeenRequest[] = [];
  const pending: Array<() => void> = [];
  const report = createSeenReporter((r) => sent.push(r), (flush) => pending.push(flush));
  report("A");
  report("B");
  report("A");
  assert.equal(sent.length, 0);
  assert.equal(pending.length, 1);
  pending.shift()?.();
  assert.deepEqual(sent, [{ type: "report_seen", counts: { A: 2, B: 1 } }]);
  report("C");
  pending.shift()?.();
  assert.deepEqual(sent[1], { type: "report_seen", counts: { C: 1 } });
});

test("上报器发出的请求总能通过接收方校验（不同 operation 超上限时提前发送）", () => {
  const sent: ReportSeenRequest[] = [];
  const pending: Array<() => void> = [];
  const report = createSeenReporter((r) => sent.push(r), (flush) => pending.push(flush));
  for (let i = 0; i < MAX_OPERATIONS_PER_REPORT + 10; i++) report(`Op${i}`);
  for (let i = 0; i < MAX_COUNT_PER_OPERATION + 10; i++) report("Hot");
  while (pending.length > 0) pending.shift()?.();
  assert.ok(sent.length >= 2);
  for (const request of sent) assert.notEqual(parseReportSeen(request, X_TAB, ID), null);
});

test("频率限制：同一标签页在窗口内超过上限被拒绝，窗口过后恢复；不同标签页互不影响", () => {
  let time = 0;
  const allow = createRateLimiter(3, 1000, () => time);
  assert.deepEqual([allow("1"), allow("1"), allow("1"), allow("1")], [true, true, true, false]);
  assert.equal(allow("2"), true);
  time = 999;
  assert.equal(allow("1"), false);
  time = 1000;
  assert.equal(allow("1"), true);
});
