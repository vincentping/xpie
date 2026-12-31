// 管理页：被动拦截的调试显示。内容一律按文本渲染。

import type { CaptureCache } from "../store/capture_cache.ts";
import { missingFields } from "../store/capture_cache.ts";
import type { ActionRecord, ActionType } from "../x/actions.ts";
import type { ContentKind, XMedia, XPost, XUser } from "../x/timeline.ts";

const KIND_LABELS: Record<ContentKind, string> = {
  retweet: "转发",
  animated_gif: "GIF",
  video: "视频",
  long_post: "长帖",
  quote: "引用",
  reply: "回复",
};

/** 列表中显示的最近帖子数与用户数。 */
export const RECENT_SHOWN = 30;

export type CaptureViewElements = {
  stats: HTMLElement;
  missing: HTMLElement;
  posts: HTMLElement;
  users: HTMLElement;
  summary: HTMLElement;
  actionStats: HTMLElement;
  actions: HTMLElement;
};

const ACTION_LABELS: Record<ActionType, string> = {
  like: "点赞",
  unlike: "取消点赞",
  reply: "回复",
  quote: "引用",
  repost: "转发",
  unrepost: "取消转发",
  bookmark: "加书签",
  unbookmark: "取消书签",
};

/** 一条互动记录的单行描述。 */
export function describeAction(record: ActionRecord): string {
  const created = record.created_post_id === null ? "" : ` | 新帖 ${record.created_post_id}`;
  return `${record.at} | ${ACTION_LABELS[record.type]} | 帖子 ${record.post_id}${created} | ${record.record_id}`;
}

function cell(doc: Document, tag: "td" | "th", text: string): HTMLElement {
  const element = doc.createElement(tag);
  element.textContent = text;
  return element;
}

function row(doc: Document, tag: "td" | "th", values: string[]): HTMLElement {
  const tr = doc.createElement("tr");
  tr.append(...values.map((v) => cell(doc, tag, v)));
  return tr;
}

function item(doc: Document, text: string): HTMLElement {
  const li = doc.createElement("li");
  li.textContent = text;
  return li;
}

function describeMedia(media: XMedia): string {
  if (media.type === "photo") return "photo";
  const bitrates = media.variants.map((v) => (v.bitrate === null ? v.content_type : String(v.bitrate)));
  return `${media.type}（${bitrates.join(" / ") || "无码率"}）`;
}

/** 一条帖子的单行描述。 */
export function describePost(post: XPost): string {
  const parts = [`${post.id}`, `@${post.author_handle ?? "?"}`, post.created_at ?? "无时间"];
  if (post.in_reply_to_post_id !== null) parts.push(`回复 ${post.in_reply_to_post_id}`);
  if (post.conversation_id !== null && post.conversation_id !== post.id) parts.push(`会话 ${post.conversation_id}`);
  if (post.quoted_post_id !== null) parts.push(`引用 ${post.quoted_post_id}`);
  if (post.retweeted_post_id !== null) parts.push(`转发 ${post.retweeted_post_id}`);
  if (post.media.length > 0) parts.push(`媒体 ${post.media.map(describeMedia).join("，")}`);
  const text = post.text.length > 140 ? `${post.text.slice(0, 140)}…` : post.text;
  parts.push(text.replace(/\s+/g, " "));
  return parts.join(" | ");
}

export function describeUser(user: XUser): string {
  return `${user.rest_id} | @${user.handle ?? "?"} | ${user.name ?? "无名称"} | 粉丝 ${user.followers_count ?? "?"} | 关注 ${user.following_count ?? "?"}`;
}

function latest<T>(map: Map<string, T>, n: number): T[] {
  return [...map.values()].slice(-n).reverse();
}

export function renderCapture(view: CaptureViewElements, cache: CaptureCache): void {
  const doc = view.stats.ownerDocument;
  const header = row(doc, "th", [
    "operation",
    "响应",
    "无法识别",
    "最近的原因",
    "HTTP ≥ 400",
    "最大响应（字符）",
    "帖子",
    "条目帖子",
    "非条目帖子",
    "广告条目",
    "用户",
    "剔除媒体",
  ]);
  const rows = [...cache.stats.values()].map((s) =>
    row(doc, "td", [
      s.operation,
      String(s.responses),
      String(s.unknown),
      s.last_unknown_reason ?? "",
      String(s.http_errors),
      String(s.max_size),
      String(s.posts),
      String(s.entry_posts),
      String(s.non_entry_posts),
      String(s.promoted_entries),
      String(s.users),
      // 只显示数量；主机名见调试导出。
      String(s.dropped_media),
    ]),
  );
  view.stats.replaceChildren(header, ...rows);

  view.missing.replaceChildren(...Object.entries(missingFields(cache)).map(([field, n]) => item(doc, `${field}：${n}`)));
  view.posts.replaceChildren(...latest(cache.posts, RECENT_SHOWN).map((p) => item(doc, `[${p.operation}] ${describePost(p.post)}`)));
  view.users.replaceChildren(...latest(cache.users, RECENT_SHOWN).map((u) => item(doc, `[${u.operation}] ${describeUser(u.user)}`)));

  const samples =
    cache.samples
      .map((s) => {
        const kinds = s.kinds.map((k) => KIND_LABELS[k]).join("、");
        const outcome = s.outcome === null ? "" : s.outcome === "confirmed" ? "；成功" : "；未确认";
        return `${s.operation}（${s.body.length} 字符${outcome}${kinds === "" ? "" : `；${kinds}`}）`;
      })
      .join("，") || "无";
  view.summary.textContent =
    `缓存帖子 ${cache.posts.size}，用户 ${cache.users.size}；原始样本：${samples}；被拒绝的请求：${cache.rejected}`;

  const actionHeader = row(doc, "th", ["operation", "响应", "成功", "未确认", "最近的原因", "新记录", "重复"]);
  const actionRows = [...cache.actionStats.values()].map((a) =>
    row(doc, "td", [
      a.operation,
      String(a.responses),
      String(a.confirmed),
      String(a.unconfirmed),
      a.last_unconfirmed_reason ?? "",
      String(a.records),
      String(a.duplicates),
    ]),
  );
  view.actionStats.replaceChildren(actionHeader, ...actionRows);
  view.actions.replaceChildren(...latest(cache.actions, RECENT_SHOWN).map((a) => item(doc, `[${a.operation}] ${describeAction(a.record)}`)));
}
