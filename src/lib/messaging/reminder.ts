// 工具栏图标上的提醒：当前工作空间等待写入的互动快满了，或有漏记的。
// 只由 Service Worker 判断与显示；边栏写完、换文件夹、用户点“知道了”之后发 check_reminder 请它重新判断。

import { isFromManager, type ManagerSender } from "./manager_sender.ts";
import { needsReminder, readMissed } from "../workspace/missed_interactions.ts";
import type { QueueStore } from "../workspace/write_queue.ts";

export const CHECK_REMINDER = { type: "check_reminder" } as const;

/** Service Worker：来自管理页的 check_reminder。 */
export function isCheckReminder(message: unknown, sender: ManagerSender, extensionId: string): boolean {
  return isFromManager(sender, extensionId) && typeof message === "object" && message !== null && (message as { type?: unknown }).type === CHECK_REMINDER.type;
}

/** missed：有互动没有记录；full：快积满了；null：不显示。 */
export type Reminder = "missed" | "full" | null;

export type ReminderDeps = {
  workspaceId(): Promise<string | null>;
  queue: Pick<QueueStore, "list">;
  kv: Parameters<typeof readMissed>[0];
  show(reminder: Reminder): Promise<void>;
};

/** 返回“重新判断”。判断期间又有请求时，结束后再判断一次：最后显示的总是最新的情况。 */
export function createReminder(deps: ReminderDeps): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;

  async function check(): Promise<void> {
    const id = await deps.workspaceId();
    if (id === null) return deps.show(null);
    const pending = (await deps.queue.list()).filter((t) => t.workspace_id === id && t.request.type === "save_interaction").length;
    const missed = await readMissed(deps.kv, id);
    await deps.show(!needsReminder(pending, missed) ? null : missed !== null ? "missed" : "full");
  }

  async function run(): Promise<void> {
    try {
      do {
        again = false;
        await check();
      } while (again);
    } finally {
      running = null;
    }
  }

  return () => {
    if (running !== null) again = true;
    else running = run();
    return running!;
  };
}
