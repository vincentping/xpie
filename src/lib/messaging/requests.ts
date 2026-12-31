// 内容脚本 → 扩展的业务请求：来源校验、频率上限，以及 report_seen。
// 接收方校验 sender 与字段；不合规即丢弃。

import { isValidOperation } from "./bridge_protocol.ts";

/** 一次上报最多包含的不同 operation 数。 */
export const MAX_OPERATIONS_PER_REPORT = 64;
/** 一次上报中单个 operation 的最大次数。 */
export const MAX_COUNT_PER_OPERATION = 10_000;

export type ReportSeenRequest = { type: "report_seen"; counts: Record<string, number> };

/** chrome.runtime.MessageSender 中用到的字段。 */
export type RequestSender = { id?: string; tab?: unknown; url?: string };

/** 发送方须是本扩展在 x.com 标签页中的内容脚本。 */
export function isFromXTab(sender: RequestSender, extensionId: string): boolean {
  if (sender.id !== extensionId || sender.tab === undefined || typeof sender.url !== "string") return false;
  try {
    return new URL(sender.url).origin === "https://x.com";
  } catch {
    return false;
  }
}

/** 校验 report_seen：发送方须是本扩展在 x.com 标签页中的内容脚本。合规时返回新对象。 */
export function parseReportSeen(message: unknown, sender: RequestSender, extensionId: string): ReportSeenRequest | null {
  if (!isFromXTab(sender, extensionId)) return null;
  if (typeof message !== "object" || message === null) return null;
  const { type, counts } = message as Record<string, unknown>;
  if (type !== "report_seen") return null;
  if (typeof counts !== "object" || counts === null || Array.isArray(counts)) return null;
  const entries = Object.entries(counts);
  if (entries.length === 0 || entries.length > MAX_OPERATIONS_PER_REPORT) return null;
  for (const [operation, count] of entries) {
    if (!isValidOperation(operation)) return null;
    if (!Number.isSafeInteger(count) || (count as number) < 1 || (count as number) > MAX_COUNT_PER_OPERATION) {
      return null;
    }
  }
  return { type: "report_seen", counts: Object.fromEntries(entries) as Record<string, number> };
}

/**
 * 内容脚本侧：累计 operation 次数，合并后上报。
 * 第一次计数后经 schedule 安排一次发送；累计的不同 operation 达到上限时立即发送。
 */
export function createSeenReporter(
  send: (request: ReportSeenRequest) => void,
  schedule: (flush: () => void) => void = (flush) => setTimeout(flush, 100),
): (operation: string) => void {
  let counts = new Map<string, number>();
  let scheduled = false;

  const flush = (): void => {
    scheduled = false;
    if (counts.size === 0) return;
    const request: ReportSeenRequest = { type: "report_seen", counts: Object.fromEntries(counts) };
    counts = new Map();
    send(request);
  };

  return (operation) => {
    if (!counts.has(operation) && counts.size >= MAX_OPERATIONS_PER_REPORT) flush();
    counts.set(operation, Math.min((counts.get(operation) ?? 0) + 1, MAX_COUNT_PER_OPERATION));
    if (!scheduled) {
      scheduled = true;
      schedule(flush);
    }
  };
}

/**
 * 接收方按标签页限制请求频率：每个标签页在 windowMs 内最多 limit 个请求，超过的拒绝。
 * 返回 allow(key)；key 一般用 sender.tab.id。
 */
export function createRateLimiter(
  limit: number,
  windowMs: number,
  now: () => number = Date.now,
): (key: string) => boolean {
  const history = new Map<string, number[]>();
  return (key) => {
    const time = now();
    const recent = (history.get(key) ?? []).filter((t) => time - t < windowMs);
    if (recent.length >= limit) {
      history.set(key, recent);
      return false;
    }
    recent.push(time);
    history.set(key, recent);
    // 标签页关闭后不再出现的 key：表太大时清掉已过期的。
    if (history.size > 1000) {
      for (const [k, times] of history) if (times.every((t) => time - t >= windowMs)) history.delete(k);
    }
    return true;
  };
}
