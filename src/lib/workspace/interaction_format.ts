// 互动日志 interactions/YYYY-MM.jsonl 的记录与路径（契约 §6）。纯函数，不碰文件系统。

import { ACTION_TYPES, type ActionType } from "../x/actions.ts";
import { MAX_TEXT_CHARS, isPostId, isUtcTime } from "./material_format.ts";

/** 解析出的一次操作（x/actions.ts 的 ActionRecord）。 */
export type InteractionAction = { record_id: string; type: string; post_id: string; created_post_id: string | null; at: string };
export type InteractionContext = {
  /** 对方，与当时登录的账号；不知道时为 null。 */
  user_id: string | null;
  handle: string | null;
  my_handle: string | null;
  /** 回复、引用时自己写的正文。 */
  text: string | null;
  /** 原帖的正文，只留开头。 */
  post_text: string | null;
};
export type Interaction = {
  record_id: string;
  type: ActionType;
  direction: "out";
  post_id: string;
  created_post_id: string | null;
  user_id: string | null;
  handle: string | null;
  my_handle: string | null;
  text: string | null;
  post_excerpt: string | null;
  at: string;
  source: "intercept";
};

export const MAX_EXCERPT_CHARS = 200;
const RECORD_ID = /^[a-z]+(?:_\d{1,25}){1,2}$/;

function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** 相对工作空间根目录的路径段，年月取 at 的 UTC 日期。 */
export function interactionPath(at: string): string[] {
  must(isUtcTime(at), `时间不是 UTC 时间：${JSON.stringify(at)}`);
  return ["interactions", `${at.slice(0, 7)}.jsonl`];
}

const nameOrNull = (value: unknown): boolean => value === null || (typeof value === "string" && value !== "" && value.length <= 200);

function checkAction(a: InteractionAction): void {
  must(typeof a.record_id === "string" && RECORD_ID.test(a.record_id), `record_id 不合规：${JSON.stringify(a.record_id)}`);
  must((ACTION_TYPES as readonly unknown[]).includes(a.type), `互动类型不合规：${JSON.stringify(a.type)}`);
  must(isPostId(a.post_id), "帖子 ID 不合规");
  must(a.created_post_id === null || isPostId(a.created_post_id), "新帖 ID 不合规");
  must(isUtcTime(a.at), "时间不是 UTC 时间");
}

/** 生成一条记录；不合规时抛出。 */
export function buildInteraction(action: InteractionAction, context: InteractionContext): Interaction {
  checkAction(action);
  const { user_id, handle, my_handle, text, post_text } = context;
  must(user_id === null || isPostId(user_id), "用户 ID 不合规");
  must(nameOrNull(handle) && nameOrNull(my_handle), "handle 应为非空字符串或 null");
  must(text === null || action.type === "reply" || action.type === "quote", "只有回复、引用有自己写的正文");
  must(text === null || (typeof text === "string" && text.length <= MAX_TEXT_CHARS), `正文最多 ${MAX_TEXT_CHARS} 字符`);
  return {
    record_id: action.record_id,
    type: action.type as ActionType,
    direction: "out",
    post_id: action.post_id,
    created_post_id: action.created_post_id,
    user_id,
    handle,
    my_handle,
    text,
    // 按码位截取：一个字符最多占两个 UTF-16 单元，先截短，免得拆开整篇长文。
    post_excerpt: post_text === null ? null : Array.from(post_text.slice(0, MAX_EXCERPT_CHARS * 2)).slice(0, MAX_EXCERPT_CHARS).join(""),
    at: action.at,
    source: "intercept",
  };
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === "string";

/** 解析一个日志文件。认不出的行跳过，bad 是它们的行数；direction 不是 out 的是以后的版本写的，不读也不算认不出。 */
export function parseInteractions(text: string): { records: Interaction[]; bad: number } {
  const records: Interaction[] = [];
  let bad = 0;
  for (const line of text.split("\n")) {
    if (line === "") continue;
    try {
      const r = JSON.parse(line) as Interaction;
      if ((r as { direction: unknown }).direction !== "out") {
        must(typeof r.direction === "string", "direction 不合规");
        continue;
      }
      checkAction(r);
      must((r.user_id === null || isPostId(r.user_id)) && [r.handle, r.my_handle, r.text, r.post_excerpt].every(textOrNull), "字段不合规");
      records.push(r);
    } catch {
      bad += 1;
    }
  }
  return { records, bad };
}

const CANCELS: Partial<Record<ActionType, ActionType>> = { unlike: "like", unrepost: "repost", unbookmark: "bookmark" };

/**
 * 显示用：取消与同一帖子之前最近一条未取消的点赞、转发、书签抵消，两条都不显示；没有对应的取消也不显示。
 * 按时间从新到旧；输入不要求有序，record_id 重复的只算一条。
 */
export function activeInteractions(records: readonly Interaction[]): Interaction[] {
  const unique = [...new Map(records.map((r) => [r.record_id, r])).values()];
  const timed = unique.map((r) => ({ r, time: Date.parse(r.at) })).sort((a, b) => a.time - b.time);
  /** `类型|帖子` → 还没有取消的记录，后面的较新。 */
  const open = new Map<string, Interaction[]>();
  const gone = new Set<Interaction>();
  for (const { r } of timed) {
    const cancelled = CANCELS[r.type];
    if (cancelled !== undefined) {
      gone.add(r);
      const last = open.get(`${cancelled}|${r.post_id}`)?.pop();
      if (last !== undefined) gone.add(last);
    } else if (r.type === "like" || r.type === "repost" || r.type === "bookmark") {
      const key = `${r.type}|${r.post_id}`;
      open.set(key, [...(open.get(key) ?? []), r]);
    }
  }
  return timed.map(({ r }) => r).filter((r) => !gone.has(r)).reverse();
}
