// 各窗口的边栏之间的通知：BroadcastChannel，只有扩展源的页面收得到，x.com 收不到。
// 只说什么变了，不带内容；收到的边栏自己重新读 IndexedDB（people 读工作空间中变过的文件）。

import { isPostId } from "../workspace/material_format.ts";

export const PANEL_CHANNEL = "xpie_panels";
/** 一次最多带的帖子 ID，再多就让对方整份重读。 */
export const MAX_PANEL_IDS = 200;

const KINDS = ["queue", "materials", "index", "people"] as const;

export type PanelMessage = {
  workspace_id: string;
  /** queue：待写队列；materials：post_ids 中的素材；index：整份索引；people：用户档案与互动日志。 */
  kind: (typeof KINDS)[number];
  post_ids: string[];
};

export function parsePanelMessage(value: unknown): PanelMessage | null {
  if (typeof value !== "object" || value === null) return null;
  const { workspace_id, kind, post_ids } = value as Record<string, unknown>;
  if (typeof workspace_id !== "string" || !(KINDS as readonly unknown[]).includes(kind)) return null;
  if (!Array.isArray(post_ids) || post_ids.length > MAX_PANEL_IDS || !post_ids.every(isPostId)) return null;
  return { workspace_id, kind: kind as PanelMessage["kind"], post_ids };
}
