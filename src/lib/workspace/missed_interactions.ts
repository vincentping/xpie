// 漏记的互动：名额已满或入队出错、没有记下的，按工作空间记条数与第一次的时间，存在扩展源 IndexedDB。
// 用户在边栏中点“知道了”才清掉。没有选文件夹、关闭了记录的不算。

export type MissedInteractions = { count: number; /** 第一次漏记的时间（UTC）。 */ since: string };

type Kv = { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void> };

/** 等待写入的互动达到多少条时在工具栏图标上提醒；上限见 write_queue.ts 的 MAX_INTERACTION_TASKS。 */
export const REMIND_INTERACTIONS = 1500;

const keyOf = (workspaceId: string): string => `missed_interactions|${workspaceId}`;

export async function readMissed(kv: Kv, workspaceId: string): Promise<MissedInteractions | null> {
  return (await kv.get<MissedInteractions | null>(keyOf(workspaceId))) ?? null;
}

/** 漏记了一条。调用方须串行调用。 */
export async function recordMissed(kv: Kv, workspaceId: string, now: Date): Promise<void> {
  const before = await readMissed(kv, workspaceId);
  await kv.set(keyOf(workspaceId), { count: (before?.count ?? 0) + 1, since: before?.since ?? now.toISOString() } satisfies MissedInteractions);
}

export async function clearMissed(kv: Kv, workspaceId: string): Promise<void> {
  await kv.set(keyOf(workspaceId), null);
}

/** 图标上要不要显示标记。pending：当前工作空间等待写入的互动条数。 */
export function needsReminder(pending: number, missed: Pick<MissedInteractions, "count"> | null): boolean {
  return pending >= REMIND_INTERACTIONS || missed !== null;
}
