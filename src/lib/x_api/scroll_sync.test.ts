import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_IDLE_SCROLLS, SCROLL_DELAY_MAX_MS, SCROLL_DELAY_MIN_MS, assembleChain, syncByScroll, type PassiveListPage, type ScrollOutcome } from "./scroll_sync.ts";

const user = (id: string) => ({ rest_id: id, handle: `u${id}`, name: null, followers_count: null, following_count: null });

function page(o: { user_id?: string | null; cursor?: string | null; ids?: string[]; next?: string | null; at?: number; status?: number; unknown?: boolean; operation?: "Followers" | "Following" }): PassiveListPage {
  return {
    type: "report_list_page",
    operation: o.operation ?? "Followers",
    http_status: o.status ?? 200,
    user_id: o.user_id === undefined ? "100" : o.user_id,
    cursor: o.cursor ?? null,
    result: o.unknown ? { status: "unknown", reason: "结构变了" } : { status: "ok", users: (o.ids ?? []).map(user), next_cursor: o.next === undefined ? null : o.next },
    received_at: o.at ?? 0,
  };
}

test("按游标串起自己列表的页；别人的列表、另一种列表不进入", () => {
  const pages = [
    page({ user_id: "999", ids: ["x"], next: "c1", at: 1 }),
    page({ ids: ["1", "2"], next: "c1", at: 2 }),
    page({ operation: "Following", ids: ["f"], next: null, at: 3 }),
    page({ cursor: "c1", ids: ["2", "3"], next: "c2", at: 4 }),
    page({ cursor: "c2", ids: [], next: null, at: 5 }),
  ];
  const chain = assembleChain(pages, "followers", "100");
  assert.equal(chain.status, "complete");
  assert.deepEqual(chain.status === "complete" && chain.users.map((u) => u.rest_id), ["1", "2", "3"]);
  assert.equal(assembleChain(pages.slice(0, 4), "followers", "100").status, "partial");
  assert.equal(assembleChain([pages[0]!], "followers", "100").status, "no_first_page");
  assert.equal(assembleChain([page({ ids: ["1"], next: "c1" }), page({ cursor: "c1", unknown: true, at: 1 })], "followers", "100").status, "unknown");
  // 有两个第一页时用最近的。
  const twice = assembleChain([page({ ids: ["old"], next: null, at: 1 }), page({ ids: ["new"], next: null, at: 9 })], "followers", "100");
  assert.deepEqual(twice.status === "complete" && twice.users.map((u) => u.rest_id), ["new"]);
});

/** 每次滚动后“网页”送来预设的下一页。 */
function scrollDeps(arrivals: PassiveListPage[][], options: { outcome?: (n: number) => ScrollOutcome; initial?: PassiveListPage[] } = {}) {
  const pages: PassiveListPage[] = [...(options.initial ?? [])];
  const sleeps: number[] = [];
  let scrolls = 0;
  let clock = 10;
  return {
    sleeps,
    get scrolls() {
      return scrolls;
    },
    deps: {
      scroll: async (): Promise<ScrollOutcome> => {
        scrolls += 1;
        clock += 1;
        for (const p of arrivals.shift() ?? []) pages.push({ ...p, received_at: clock });
        return options.outcome?.(scrolls) ?? { ok: true, account_id: "100", on_list_page: true };
      },
      pages: () => pages,
      sleep: async (ms: number) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
      now: () => clock,
      cancelled: () => false,
    },
  };
}

test("滚动到末页：完整；滚动间隔 1.5–3.5 秒随机", async () => {
  const d = scrollDeps([[], [page({ cursor: "c1", ids: ["3"], next: "c2" })], [page({ cursor: "c2", next: null })]], {
    initial: [page({ ids: ["1", "2"], next: "c1", at: 5 })],
  });
  const result = await syncByScroll("followers", d.deps);
  assert.equal(result.status, "complete");
  assert.equal(result.channel, "scroll");
  assert.deepEqual(result.users.map((u) => u.rest_id), ["1", "2", "3"]);
  assert.equal(result.pages.length, 3);
  assert.ok(d.sleeps.every((ms) => ms >= SCROLL_DELAY_MIN_MS && ms <= SCROLL_DELAY_MAX_MS));
});

test("网页的列表请求遇到 429：停止，不再滚动", async () => {
  const d = scrollDeps([[page({ cursor: "c1", status: 429, unknown: true })], [page({ cursor: "c1", ids: ["3"] })]], {
    initial: [page({ ids: ["1"], next: "c1", at: 5 })],
  });
  const result = await syncByScroll("followers", d.deps);
  assert.equal(result.reason, "rate_limited");
  assert.equal(d.scrolls, 1);
});

test("账号变化、不在列表页、没有第一页、某页无法识别、长时间没有新页：停止", async () => {
  const initial = [page({ ids: ["1"], next: "c1", at: 5 })];
  const changed = scrollDeps([[], []], { initial, outcome: (n) => ({ ok: true, account_id: n === 1 ? "100" : "200", on_list_page: true }) });
  assert.equal((await syncByScroll("followers", changed.deps)).reason, "account_changed");
  const wrong = scrollDeps([[]], { initial, outcome: () => ({ ok: true, account_id: "100", on_list_page: false }) });
  assert.equal((await syncByScroll("followers", wrong.deps)).reason, "wrong_page");
  assert.equal((await syncByScroll("followers", scrollDeps([[]]).deps)).reason, "no_first_page");
  const unknown = scrollDeps([[page({ cursor: "c1", unknown: true })]], { initial });
  const stopped = await syncByScroll("followers", unknown.deps);
  assert.equal(stopped.reason, "unknown_page");
  assert.deepEqual(stopped.users, [], "无法识别时不当作完整的部分结果之外的数据");
  const stalled = scrollDeps([], { initial });
  const result = await syncByScroll("followers", stalled.deps);
  assert.equal(result.reason, "stalled");
  assert.equal(stalled.scrolls, MAX_IDLE_SCROLLS + 1);
  assert.equal(result.status, "stopped");
});
