// 被动拦截的业务请求：
// - report_capture：内容脚本解析出的帖子与用户（或“无法识别”）；
// - report_sample：原始响应样本及其包含的内容类型，供“导出调试数据”；
// - report_action：用户自己的一次写操作的解析结果：确认的互动记录，或“未确认”及原因；
// - report_list_page：网页自己请求的关注列表一页的解析结果；
// - report_translation：用户点 X 翻译按钮后得到的一条译文，接收方是 Service Worker。
// 接收方（管理页）校验 sender、字段与大小；不合规即丢弃。字段校验后生成新对象，多余字段不保留。

import { MAX_RESPONSE_CHARS } from "./bridge_protocol.ts";
import {
  ACTION_TYPES,
  isWriteOperation,
  type ActionRecord,
  type ActionResult,
  type ActionType,
  type WriteOperation,
} from "../x/actions.ts";
import { checkClickedTranslation, type ClickedTranslation } from "../x/grok_translation.ts";
import { isListOperation, type ListOperation } from "../x/social_lists.ts";
import { checkArticle } from "../x/article.ts";
import { checkReplyPrefix, pickLinks } from "../workspace/material_format.ts";
import { isFromXTab, type RequestSender } from "./requests.ts";
import {
  CONTENT_KINDS,
  checkPostTranslation,
  isCapturedOperation,
  isContentKind,
  type CapturedOperation,
  type ContentKind,
  type EntryCounts,
  type ParseResult,
  type SelfThread,
  type XMedia,
  type XMediaVariant,
  type XPost,
  type XUser,
} from "../x/timeline.ts";

/** 一条 report_capture 最多包含的帖子数与用户数；内容脚本超过时分多条发送。 */
export const MAX_ITEMS_PER_CAPTURE = 500;
/** 一条 report_capture 最多包含的串推段数；多出的丢掉。 */
export const MAX_THREADS_PER_CAPTURE = 20;
/** 单条帖子正文的最大字符数。 */
export const MAX_TEXT_CHARS = 50_000;
/** 单条帖子的最大媒体数与单个媒体的最大码率数。 */
export const MAX_MEDIA_PER_POST = 20;
export const MAX_VARIANTS_PER_MEDIA = 50;
/** 媒体链接只接受这些主机。 */
export const MEDIA_HOSTS = ["pbs.twimg.com", "video.twimg.com"];

/** 一条剔除统计最多记录的主机数；超出的计入 "(other)"。 */
export const MAX_DROPPED_HOSTS = 20;
/** 剔除原因不是主机未批准（非 https、格式不对、超出数量上限）时记在这个键下。 */
export const DROPPED_INVALID = "(invalid)";
export const DROPPED_OTHER = "(other)";
const HOST_KEY = /^[a-z0-9._-]{1,253}$/;

/** 内容脚本发送前剔除的媒体：总数与按主机的次数。 */
export type DroppedMedia = { count: number; hosts: Record<string, number> };

export type ReportCaptureRequest = {
  type: "report_capture";
  operation: CapturedOperation;
  http_status: number;
  size: number;
  result: ParseResult;
  dropped_media: DroppedMedia;
};

/** 有原始样本的 operation：时间线类、写操作、关注列表。 */
export type SampledOperation = CapturedOperation | WriteOperation | ListOperation;
/** 写操作样本的结果（成功与未确认各保留前几个）；时间线样本为 null。 */
export type SampleOutcome = "confirmed" | "unconfirmed" | null;

export type ReportSampleRequest = {
  type: "report_sample";
  operation: SampledOperation;
  outcome: SampleOutcome;
  http_status: number;
  /** 响应中出现的内容类型，用来补充样本。 */
  kinds: ContentKind[];
  body: string;
};

const ID = /^\d{1,25}$/;
const HANDLE = /^[A-Za-z0-9_]{1,50}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** 语言代码（X 的 legacy.lang，如 en、zh、und、qme）。 */
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const CONTENT_TYPE = /^[\w.+-]{1,50}\/[\w.+-]{1,50}$/;

/** 字段不合规时抛出，由外层统一转为 null。 */
class Invalid extends Error {}

function fail(): never {
  throw new Invalid();
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : fail();
}

function list(value: unknown, max: number): unknown[] {
  return Array.isArray(value) && value.length <= max ? value : fail();
}

function id(value: unknown): string {
  return typeof value === "string" && ID.test(value) ? value : fail();
}

function nullable<T>(value: unknown, check: (v: unknown) => T): T | null {
  return value === null ? null : check(value);
}

function handle(value: unknown): string {
  return typeof value === "string" && HANDLE.test(value) ? value : fail();
}

function text(value: unknown, max: number): string {
  return typeof value === "string" && value.length <= max ? value : fail();
}

function count(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : fail();
}

function status(value: unknown): number {
  return Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599 ? (value as number) : fail();
}

function mediaUrl(value: unknown): string {
  if (typeof value !== "string" || value.length > 2048) fail();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    fail();
  }
  return url.protocol === "https:" && MEDIA_HOSTS.includes(url.hostname) ? value : fail();
}

function variant(value: unknown): XMediaVariant {
  const v = record(value);
  const contentType = typeof v.content_type === "string" && CONTENT_TYPE.test(v.content_type) ? v.content_type : fail();
  return { url: mediaUrl(v.url), content_type: contentType, bitrate: nullable(v.bitrate, count) };
}

function media(value: unknown): XMedia {
  const m = record(value);
  const type = m.type === "photo" || m.type === "video" || m.type === "animated_gif" ? m.type : fail();
  return { type, url: mediaUrl(m.url), variants: list(m.variants, MAX_VARIANTS_PER_MEDIA).map(variant) };
}

function post(value: unknown): XPost {
  const p = record(value);
  const body = text(p.text, MAX_TEXT_CHARS);
  const prefix = checkReplyPrefix(p.reply_prefix, body);
  const time = nullable(p.created_at, (v) => (typeof v === "string" && ISO_TIME.test(v) ? v : fail()));
  return {
    id: id(p.id),
    author_id: nullable(p.author_id, id),
    author_handle: nullable(p.author_handle, handle),
    text: body,
    lang: nullable(p.lang, (v) => (typeof v === "string" && LANG.test(v) ? v : fail())),
    created_at: time,
    conversation_id: nullable(p.conversation_id, id),
    in_reply_to_post_id: nullable(p.in_reply_to_post_id, id),
    in_reply_to_user_id: nullable(p.in_reply_to_user_id, id),
    quoted_post_id: nullable(p.quoted_post_id, id),
    retweeted_post_id: nullable(p.retweeted_post_id, id),
    media: list(p.media, MAX_MEDIA_PER_POST).map(media),
    translation: checkPostTranslation(p.translation), // 不合规时只丢译文，不丢帖子
    article: checkArticle(p.article), // 同上：只丢长文
    links: pickLinks(p.links, body), // 同上：只丢不合规的那一项
    ...(prefix === null ? {} : { reply_prefix: prefix }),
  };
}

function user(value: unknown): XUser {
  const u = record(value);
  return {
    rest_id: id(u.rest_id),
    handle: nullable(u.handle, handle),
    name: nullable(u.name, (v) => text(v, 200)),
    followers_count: nullable(u.followers_count, count),
    following_count: nullable(u.following_count, count),
  };
}

function entryCounts(value: unknown): EntryCounts {
  const c = record(value);
  return {
    entry_posts: count(c.entry_posts),
    non_entry_posts: count(c.non_entry_posts),
    promoted_entries: count(c.promoted_entries),
  };
}

/** 串推逐段校验：不合规的只丢那一段，帖子照收。 */
function selfThreads(value: unknown): SelfThread[] {
  const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);
  const threads: SelfThread[] = [];
  for (const item of Array.isArray(value) ? (value as unknown[]).slice(0, MAX_THREADS_PER_CAPTURE) : []) {
    const { conversation_id, post_ids, more } = (item ?? {}) as Record<string, unknown>;
    if (!isId(conversation_id) || typeof more !== "boolean") continue;
    if (!Array.isArray(post_ids) || post_ids.length === 0 || post_ids.length > MAX_ITEMS_PER_CAPTURE || !post_ids.every(isId)) continue;
    threads.push({ conversation_id, post_ids: [...post_ids], more });
  }
  return threads;
}

function result(value: unknown): ParseResult {
  const r = record(value);
  if (r.status === "unknown") return { status: "unknown", reason: text(r.reason, 200) };
  if (r.status !== "ok") fail();
  const threads = selfThreads(r.threads);
  return {
    status: "ok",
    posts: list(r.posts, MAX_ITEMS_PER_CAPTURE).map(post),
    users: list(r.users, MAX_ITEMS_PER_CAPTURE).map(user),
    counts: entryCounts(r.counts),
    ...(threads.length === 0 ? {} : { threads }),
  };
}

function isHostKey(key: string): boolean {
  return HOST_KEY.test(key) || key === DROPPED_INVALID || key === DROPPED_OTHER;
}

function droppedMedia(value: unknown): DroppedMedia {
  const d = record(value);
  const hosts = record(d.hosts);
  const entries = Object.entries(hosts);
  if (entries.length > MAX_DROPPED_HOSTS + 2) fail();
  for (const [key, n] of entries) {
    if (!isHostKey(key) || count(n) < 1) fail();
  }
  return { count: count(d.count), hosts: Object.fromEntries(entries) as Record<string, number> };
}

/** 内容类型列表：只接受登记的类型，不重复。 */
function contentKinds(value: unknown): ContentKind[] {
  const kinds = list(value, CONTENT_KINDS.length).map((k) => (isContentKind(k) ? k : fail()));
  return new Set(kinds).size === kinds.length ? kinds : fail();
}

function operation(value: unknown): CapturedOperation {
  return isCapturedOperation(value) ? value : fail();
}

function sampledOperation(value: unknown): SampledOperation {
  return isCapturedOperation(value) || isWriteOperation(value) || isListOperation(value) ? value : fail();
}

function outcome(value: unknown, op: SampledOperation): SampleOutcome {
  if (isWriteOperation(op)) return value === "confirmed" || value === "unconfirmed" ? value : fail();
  return value === null ? null : fail();
}

// —— report_action ——

export type ReportActionRequest = {
  type: "report_action";
  operation: WriteOperation;
  http_status: number;
  result: ActionResult;
};

/** 一次写操作最多产生的记录数（回复兼引用时为 2）。 */
export const MAX_RECORDS_PER_ACTION = 4;
const RECORD_ID = /^(like|unlike|reply|quote|repost|unrepost|bookmark|unbookmark)_\d{1,25}(?:_\d{1,16})?$/;

function actionRecord(value: unknown): ActionRecord {
  const r = record(value);
  const type = (ACTION_TYPES as readonly unknown[]).includes(r.type) ? (r.type as ActionType) : fail();
  const recordId = typeof r.record_id === "string" && RECORD_ID.test(r.record_id) && r.record_id.startsWith(`${type}_`) ? r.record_id : fail();
  const at = typeof r.at === "string" && ISO_TIME.test(r.at) ? r.at : fail();
  // created_post_id：回复、引用、转发必须有，且与 record_id 中的新帖 ID 一致；其他类型必须为 null。
  const createsPost = type === "reply" || type === "quote" || type === "repost";
  const createdPostId = createsPost ? id(r.created_post_id) : r.created_post_id === null ? null : fail();
  if (createdPostId !== null && recordId !== `${type}_${createdPostId}`) fail();
  return { record_id: recordId, type, post_id: id(r.post_id), created_post_id: createdPostId, at };
}

/** 一条互动记录（report_interaction 共用）；不合规时为 null。 */
export function parseActionRecord(value: unknown): ActionRecord | null {
  try {
    return actionRecord(value);
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

function actionResult(value: unknown): ActionResult {
  const r = record(value);
  if (r.status === "unconfirmed") return { status: "unconfirmed", reason: text(r.reason, 200) };
  if (r.status !== "confirmed") fail();
  return { status: "confirmed", records: list(r.records, MAX_RECORDS_PER_ACTION).map(actionRecord) };
}

export function parseReportAction(message: unknown, sender: RequestSender, extensionId: string): ReportActionRequest | null {
  if (!isFromXTab(sender, extensionId)) return null;
  try {
    const m = record(message);
    if (m.type !== "report_action") return null;
    return {
      type: "report_action",
      operation: isWriteOperation(m.operation) ? m.operation : fail(),
      http_status: status(m.http_status),
      result: actionResult(m.result),
    };
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

export function parseReportCapture(message: unknown, sender: RequestSender, extensionId: string): ReportCaptureRequest | null {
  if (!isFromXTab(sender, extensionId)) return null;
  try {
    const m = record(message);
    if (m.type !== "report_capture") return null;
    return {
      type: "report_capture",
      operation: operation(m.operation),
      http_status: status(m.http_status),
      size: count(m.size),
      result: result(m.result),
      dropped_media: droppedMedia(m.dropped_media),
    };
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

export type ReportTranslationRequest = { type: "report_translation" } & ClickedTranslation;

export function parseReportTranslation(message: unknown, sender: RequestSender, extensionId: string): ReportTranslationRequest | null {
  if (!isFromXTab(sender, extensionId) || typeof message !== "object" || message === null) return null;
  if ((message as { type?: unknown }).type !== "report_translation") return null;
  const clicked = checkClickedTranslation(message);
  return clicked === null ? null : { type: "report_translation", ...clicked };
}

export function parseReportSample(message: unknown, sender: RequestSender, extensionId: string): ReportSampleRequest | null {
  if (!isFromXTab(sender, extensionId)) return null;
  try {
    const m = record(message);
    if (m.type !== "report_sample") return null;
    const op = sampledOperation(m.operation);
    return {
      type: "report_sample",
      operation: op,
      outcome: outcome(m.outcome, op),
      http_status: status(m.http_status),
      kinds: contentKinds(m.kinds),
      body: text(m.body, MAX_RESPONSE_CHARS),
    };
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}

/** 剔除原因归到哪个键：主机未批准时用主机名，否则用 DROPPED_INVALID。 */
function dropKey(media: unknown): string {
  try {
    const url = new URL(String(record(media).url));
    if (url.protocol === "https:" && !MEDIA_HOSTS.includes(url.hostname) && HOST_KEY.test(url.hostname)) return url.hostname;
  } catch {
    // 落到 DROPPED_INVALID。
  }
  return DROPPED_INVALID;
}

/**
 * 内容脚本侧：发送前剔除不合规的媒体（主机未批准、非 https、格式不对、超出数量上限），
 * 只剔除媒体本身，帖子保留。接收方的校验不放宽：意外的主机只影响那个媒体，不会让同一响应中的其他帖子被拒绝。
 */
export function dropInvalidMedia(parsed: ParseResult): { result: ParseResult; dropped: DroppedMedia } {
  const dropped: DroppedMedia = { count: 0, hosts: {} };
  if (parsed.status !== "ok") return { result: parsed, dropped };
  const note = (key: string): void => {
    dropped.count += 1;
    const known = Object.hasOwn(dropped.hosts, key);
    const slot = known || Object.keys(dropped.hosts).length < MAX_DROPPED_HOSTS ? key : DROPPED_OTHER;
    dropped.hosts[slot] = (dropped.hosts[slot] ?? 0) + 1;
  };
  const posts = parsed.posts.map((p) => {
    const kept: XMedia[] = [];
    for (const m of p.media) {
      if (kept.length >= MAX_MEDIA_PER_POST) {
        note(DROPPED_INVALID);
        continue;
      }
      try {
        kept.push(media(m));
      } catch (error) {
        if (!(error instanceof Invalid)) throw error;
        const badVariant = Array.isArray(m.variants) ? m.variants.find((v) => dropKey(v) !== DROPPED_INVALID) : undefined;
        note(dropKey(m) !== DROPPED_INVALID ? dropKey(m) : badVariant !== undefined ? dropKey(badVariant) : DROPPED_INVALID);
      }
    }
    return kept.length === p.media.length ? p : { ...p, media: kept };
  });
  return { result: { ...parsed, posts }, dropped };
}

/** 内容脚本侧：把一次解析结果拆成若干条 report_capture，每条不超过上限。大小、条目统计、剔除统计与串推只放在第一条。 */
export function buildCaptureRequests(
  operation: CapturedOperation,
  httpStatus: number,
  size: number,
  parsed: ParseResult,
  dropped: DroppedMedia = { count: 0, hosts: {} },
): ReportCaptureRequest[] {
  if (parsed.status === "unknown") {
    return [{ type: "report_capture", operation, http_status: httpStatus, size, result: parsed, dropped_media: dropped }];
  }
  const requests: ReportCaptureRequest[] = [];
  const total = Math.max(parsed.posts.length, parsed.users.length, 1);
  const none: EntryCounts = { entry_posts: 0, non_entry_posts: 0, promoted_entries: 0 };
  for (let start = 0; start < total; start += MAX_ITEMS_PER_CAPTURE) {
    const end = start + MAX_ITEMS_PER_CAPTURE;
    const first = start === 0;
    requests.push({
      type: "report_capture",
      operation,
      http_status: httpStatus,
      size: first ? size : 0,
      result: {
        status: "ok",
        posts: parsed.posts.slice(start, end),
        users: parsed.users.slice(start, end),
        counts: first ? parsed.counts : none,
        ...(first && parsed.threads !== undefined ? { threads: parsed.threads } : {}),
      },
      dropped_media: first ? dropped : { count: 0, hosts: {} },
    });
  }
  return requests;
}

/** 每个 operation 保留的前几个样本。 */
export const SAMPLES_PER_OPERATION = 2;

type SampleKey = { operation: SampledOperation; outcome: SampleOutcome; kinds: readonly ContentKind[] };

/**
 * 是否保留一个样本：每个 operation 的前 SAMPLES_PER_OPERATION 个保留（写操作按成功、
 * 未确认分开计数，两种响应的结构不同）；之后的响应
 * 含有已保留样本中都没有的内容类型时也保留（每种类型保留第一个含它的响应）。
 * 内容脚本（发送前）与管理页（存储前）用同一条规则。
 */
export function shouldKeepSample(kept: readonly SampleKey[], operation: SampledOperation, outcome: SampleOutcome, kinds: readonly ContentKind[]): boolean {
  if (kept.filter((s) => s.operation === operation && s.outcome === outcome).length < SAMPLES_PER_OPERATION) return true;
  const covered = new Set(kept.flatMap((s) => s.kinds));
  return kinds.some((kind) => !covered.has(kind));
}

/** 内容脚本侧的样本闸门：记住本标签页已放行的样本，按 shouldKeepSample 判断。 */
export function createSampleGate(): (operation: SampledOperation, outcome: SampleOutcome, kinds: readonly ContentKind[]) => boolean {
  const taken: SampleKey[] = [];
  return (operation, outcome, kinds) => {
    if (!shouldKeepSample(taken, operation, outcome, kinds)) return false;
    taken.push({ operation, outcome, kinds: [...kinds] });
    return true;
  };
}

// —— report_list_page ——

export type ListPageReport =
  | { status: "ok"; users: XUser[]; next_cursor: string | null }
  | { status: "unknown"; reason: string };

export type ReportListPageRequest = {
  type: "report_list_page";
  operation: ListOperation;
  http_status: number;
  /** 请求网址 variables 中的 userId：这是谁的列表。管理页只把等于当前账号的页用于同步结果。 */
  user_id: string | null;
  /** 请求的游标；第一页为 null。 */
  cursor: string | null;
  result: ListPageReport;
};

function nullableCursor(value: unknown): string | null {
  return value === null ? null : typeof value === "string" && value.length > 0 && value.length <= 200 ? value : fail();
}

function listPageReport(value: unknown): ListPageReport {
  const r = record(value);
  if (r.status === "unknown") return { status: "unknown", reason: text(r.reason, 200) };
  if (r.status !== "ok") fail();
  return { status: "ok", users: list(r.users, MAX_ITEMS_PER_CAPTURE).map(user), next_cursor: nullableCursor(r.next_cursor) };
}

export function parseReportListPage(message: unknown, sender: RequestSender, extensionId: string): ReportListPageRequest | null {
  if (!isFromXTab(sender, extensionId)) return null;
  try {
    const m = record(message);
    if (m.type !== "report_list_page") return null;
    return {
      type: "report_list_page",
      operation: isListOperation(m.operation) ? m.operation : fail(),
      http_status: status(m.http_status),
      user_id: nullable(m.user_id, id),
      cursor: nullableCursor(m.cursor),
      result: listPageReport(m.result),
    };
  } catch (error) {
    if (error instanceof Invalid) return null;
    throw error;
  }
}
