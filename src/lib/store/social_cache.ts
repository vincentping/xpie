// 关注列表同步的结果：只在管理页内存中，不写工作空间。

import type { ListKind } from "../x/social_lists.ts";
import type { LookupRun, SyncResult } from "../x_api/list_sync.ts";
import type { PassiveListPage } from "../x_api/scroll_sync.ts";

/** 列表原始响应样本：每种通道、每种列表的前 2 页。 */
export const LIST_SAMPLES_PER_KIND = 2;
export type ListSample = { channel: string; kind: ListKind; page: number; http_status: number; body: string };

/** 被动收到的列表页：网页自己请求的 Followers / Following，含别人的列表；只留最近的这么多页。 */
export const MAX_PASSIVE_PAGES = 500;

export type SocialState = { runs: SyncResult[]; lookups: LookupRun[]; samples: ListSample[]; passive: PassiveListPage[] };

export function createSocialState(): SocialState {
  return { runs: [], lookups: [], samples: [], passive: [] };
}

export function addPassivePage(state: SocialState, page: PassiveListPage): void {
  state.passive.push(page);
  if (state.passive.length > MAX_PASSIVE_PAGES) state.passive.splice(0, state.passive.length - MAX_PASSIVE_PAGES);
}

/** 调试导出用的被动列表页摘要：不含用户，只记是否是自己的列表（account 为当前账号；未知时为 null）。 */
export function passiveSummary(state: SocialState, account: string | null) {
  return state.passive.map((p) => ({
    operation: p.operation,
    http_status: p.http_status,
    own: account === null ? null : p.user_id === account,
    first_page: p.cursor === null,
    status: p.result.status,
    users: p.result.status === "ok" ? p.result.users.length : null,
    has_next: p.result.status === "ok" ? p.result.next_cursor !== null : null,
    reason: p.result.status === "unknown" ? p.result.reason : null,
  }));
}

/** 每种方式最多完整跑一遍：这一种是否已经完整跑过。 */
export function hasCompleteRun(state: SocialState, channel: string, kind: ListKind): boolean {
  return state.runs.some((r) => r.channel === channel && r.kind === kind && r.status === "complete");
}

/** 保留样本：同一通道、同一列表只留前 LIST_SAMPLES_PER_KIND 页；返回是否保留。 */
export function addListSample(state: SocialState, sample: ListSample): boolean {
  const kept = state.samples.filter((s) => s.channel === sample.channel && s.kind === sample.kind).length;
  if (kept >= LIST_SAMPLES_PER_KIND) return false;
  state.samples.push(sample);
  return true;
}
