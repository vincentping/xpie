// 更新到新版本后的提醒：Service Worker 记下新版本号，图标显示圆点；用户打开边栏后去掉圆点，点“知道了”后边栏的提示也不再出现。
// 只说明已经换成了新版本，不联网检查有没有新版本。存在扩展源 IndexedDB 的 kv。

import type { Reminder } from "./reminder.ts";

type Kv = { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };

const KEY = "update_notice";
/** seen：更新之后打开过边栏，图标上不再显示。 */
export type UpdateNotice = { version: string; seen: boolean };

/** runtime.onInstalled 的参数与现在的版本号：版本真的变了才返回新版本号。同版本重新加载、浏览器自己更新时也会触发这个事件。 */
export function updatedVersion(details: { reason: string; previousVersion?: string }, current: string): string | null {
  return details.reason === "update" && details.previousVersion !== undefined && details.previousVersion !== current ? current : null;
}

/** 用户还没有点掉的更新；没有，或记下的不是现在的版本时为 null。 */
export async function readUpdate(kv: Pick<Kv, "get">, current: string): Promise<UpdateNotice | null> {
  const notice = (await kv.get<UpdateNotice | null>(KEY)) ?? null;
  return notice?.version === current ? notice : null;
}

export const recordUpdate = (kv: Pick<Kv, "set">, version: string): Promise<void> => kv.set(KEY, { version, seen: false } satisfies UpdateNotice);
export const markUpdateSeen = (kv: Pick<Kv, "set">, version: string): Promise<void> => kv.set(KEY, { version, seen: true } satisfies UpdateNotice);
export const dismissUpdate = (kv: Pick<Kv, "set">): Promise<void> => kv.set(KEY, null);

const REMINDER_TITLES = { missed: "remindMissed", full: "remindFull" } as const;

/** 图标的标记、提示文案的键与填入的内容。updated：图标上还没看过的新版本号。互动的提醒更要紧，两种都有时显示它。 */
export function iconState(reminder: Reminder, updated: string | null): { badge: string; title: string; values: string[] } {
  if (reminder !== null) return { badge: "!", title: REMINDER_TITLES[reminder], values: [] };
  if (updated !== null) return { badge: "•", title: "remindUpdated", values: [updated] };
  return { badge: "", title: "actionTitle", values: [] };
}
