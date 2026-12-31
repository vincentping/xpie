// 被动拦截结果的内存缓存（数据只在内存中，不写工作空间）。
// 帖子按 id、用户按 rest_id 去重，后到的覆盖先到的；数量有上限，超出时淘汰最久未更新的。

import type { CapturedOperation, ContentKind, XPost, XUser } from "../x/timeline.ts";
import type { ActionRecord, WriteOperation } from "../x/actions.ts";
import {
  shouldKeepSample,
  type ReportActionRequest,
  type ReportCaptureRequest,
  type ReportSampleRequest,
  type SampledOperation,
  type SampleOutcome,
} from "../messaging/capture_requests.ts";

export const MAX_CACHED_POSTS = 5000;
export const MAX_CACHED_USERS = 5000;

export type OperationStats = {
  operation: CapturedOperation;
  responses: number;
  unknown: number;
  last_unknown_reason: string | null;
  http_errors: number;
  max_size: number;
  posts: number;
  users: number;
  /** 时间线条目自身的帖子、收集到但不在条目中的帖子、广告条目（按响应累计）。 */
  entry_posts: number;
  non_entry_posts: number;
  promoted_entries: number;
  /** 内容脚本剔除的媒体数及按主机的次数；主机名只进调试导出，管理页只显示数量。 */
  dropped_media: number;
  dropped_hosts: Record<string, number>;
};

/** 每个 operation 最多记录的剔除主机数。 */
export const MAX_DROPPED_HOSTS_PER_OPERATION = 50;

export type CachedPost = { post: XPost; operation: CapturedOperation; seen_at: string };
export type CachedUser = { user: XUser; operation: CapturedOperation; seen_at: string };
export type Sample = {
  operation: SampledOperation;
  outcome: SampleOutcome;
  http_status: number;
  captured_at: string;
  kinds: ContentKind[];
  body: string;
};

/** 写操作的统计。 */
export type ActionStats = {
  operation: WriteOperation;
  responses: number;
  confirmed: number;
  unconfirmed: number;
  last_unconfirmed_reason: string | null;
  records: number;
  /** record_id 已存在、没有再记的次数。 */
  duplicates: number;
};
export type CachedAction = { record: ActionRecord; operation: WriteOperation; seen_at: string };
export const MAX_CACHED_ACTIONS = 5000;

export type CaptureCache = {
  /** 互动记录，按 record_id 去重。 */
  readonly actions: Map<string, CachedAction>;
  readonly actionStats: Map<WriteOperation, ActionStats>;
  readonly posts: Map<string, CachedPost>;
  readonly users: Map<string, CachedUser>;
  readonly stats: Map<CapturedOperation, OperationStats>;
  readonly samples: Sample[];
  rejected: number;
};

export function createCaptureCache(): CaptureCache {
  return { posts: new Map(), users: new Map(), stats: new Map(), samples: [], actions: new Map(), actionStats: new Map(), rejected: 0 };
}

function statsFor(cache: CaptureCache, operation: CapturedOperation): OperationStats {
  let stats = cache.stats.get(operation);
  if (stats === undefined) {
    stats = {
      operation,
      responses: 0,
      unknown: 0,
      last_unknown_reason: null,
      http_errors: 0,
      max_size: 0,
      posts: 0,
      users: 0,
      entry_posts: 0,
      non_entry_posts: 0,
      promoted_entries: 0,
      dropped_media: 0,
      dropped_hosts: {},
    };
    cache.stats.set(operation, stats);
  }
  return stats;
}

/** Map 按插入顺序迭代：删除再插入，使最近更新的排在最后；超过上限时删除最前面的。 */
function upsert<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

export function addCapture(cache: CaptureCache, request: ReportCaptureRequest, now: Date): void {
  const stats = statsFor(cache, request.operation);
  const seenAt = now.toISOString();
  // buildCaptureRequests 拆分时只有第一条带 size；之后的不重复计响应数。
  if (request.size > 0 || request.result.status === "unknown") stats.responses += 1;
  if (request.http_status >= 400 && request.size > 0) stats.http_errors += 1;
  stats.max_size = Math.max(stats.max_size, request.size);
  stats.dropped_media += request.dropped_media.count;
  for (const [host, n] of Object.entries(request.dropped_media.hosts)) {
    if (Object.hasOwn(stats.dropped_hosts, host) || Object.keys(stats.dropped_hosts).length < MAX_DROPPED_HOSTS_PER_OPERATION) {
      stats.dropped_hosts[host] = (stats.dropped_hosts[host] ?? 0) + n;
    }
  }
  if (request.result.status === "unknown") {
    stats.unknown += 1;
    stats.last_unknown_reason = request.result.reason;
    return;
  }
  stats.posts += request.result.posts.length;
  stats.users += request.result.users.length;
  stats.entry_posts += request.result.counts.entry_posts;
  stats.non_entry_posts += request.result.counts.non_entry_posts;
  stats.promoted_entries += request.result.counts.promoted_entries;
  for (const post of request.result.posts) {
    upsert(cache.posts, post.id, { post, operation: request.operation, seen_at: seenAt }, MAX_CACHED_POSTS);
  }
  for (const user of request.result.users) {
    upsert(cache.users, user.rest_id, { user, operation: request.operation, seen_at: seenAt }, MAX_CACHED_USERS);
  }
}

/** 记录一次写操作的结果：确认的记录按 record_id 去重，已有的不覆盖、不重复记。 */
export function addAction(cache: CaptureCache, request: ReportActionRequest, now: Date): void {
  let stats = cache.actionStats.get(request.operation);
  if (stats === undefined) {
    stats = { operation: request.operation, responses: 0, confirmed: 0, unconfirmed: 0, last_unconfirmed_reason: null, records: 0, duplicates: 0 };
    cache.actionStats.set(request.operation, stats);
  }
  stats.responses += 1;
  if (request.result.status === "unconfirmed") {
    stats.unconfirmed += 1;
    stats.last_unconfirmed_reason = request.result.reason;
    return;
  }
  stats.confirmed += 1;
  for (const record of request.result.records) {
    if (cache.actions.has(record.record_id)) {
      stats.duplicates += 1;
      continue;
    }
    stats.records += 1;
    cache.actions.set(record.record_id, { record, operation: request.operation, seen_at: now.toISOString() });
    while (cache.actions.size > MAX_CACHED_ACTIONS) {
      const oldest = cache.actions.keys().next().value;
      if (oldest === undefined) break;
      cache.actions.delete(oldest);
    }
  }
}

/** 按 shouldKeepSample 保留样本（每个 operation 前 2 个，另加每种内容类型第一个）；返回是否保留。 */
export function addSample(cache: CaptureCache, request: ReportSampleRequest, now: Date): boolean {
  if (!shouldKeepSample(cache.samples, request.operation, request.outcome, request.kinds)) return false;
  cache.samples.push({
    operation: request.operation,
    outcome: request.outcome,
    http_status: request.http_status,
    captured_at: now.toISOString(),
    kinds: [...request.kinds],
    body: request.body,
  });
  return true;
}

/** 缓存中缺少各字段的帖子数与用户数。 */
export function missingFields(cache: CaptureCache): Record<string, number> {
  const missing: Record<string, number> = {
    "帖子.author_id": 0,
    "帖子.author_handle": 0,
    "帖子.created_at": 0,
    "帖子.conversation_id": 0,
    "视频或 GIF 没有码率": 0,
    "用户.handle": 0,
    "用户.name": 0,
    "用户.followers_count": 0,
    "用户.following_count": 0,
  };
  const bump = (key: string, condition: boolean): void => {
    if (condition) missing[key] = (missing[key] ?? 0) + 1;
  };
  for (const { post } of cache.posts.values()) {
    bump("帖子.author_id", post.author_id === null);
    bump("帖子.author_handle", post.author_handle === null);
    bump("帖子.created_at", post.created_at === null);
    bump("帖子.conversation_id", post.conversation_id === null);
    bump("视频或 GIF 没有码率", post.media.some((m) => m.type !== "photo" && !m.variants.some((v) => v.bitrate !== null)));
  }
  for (const { user } of cache.users.values()) {
    bump("用户.handle", user.handle === null);
    bump("用户.name", user.name === null);
    bump("用户.followers_count", user.followers_count === null);
    bump("用户.following_count", user.following_count === null);
  }
  return missing;
}
