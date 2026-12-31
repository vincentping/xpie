// 诊断信息的收集（管理页）：事件存在扩展源 IndexedDB，最多 200 条；各通道的计数只在边栏打开期间累计。
// 存进去之前就去掉 ID、文件名与自由文字（diagnostics.ts 的 cleanEvent）。

import {
  buildDiagnostics,
  cleanEvent,
  errorName,
  type ChannelCount,
  type DiagnosticEvent,
  type EventCode,
} from "./diagnostics.ts";
import type { HostState } from "../workspace/host.ts";

export const MAX_EVENTS = 200;

export interface EventStore {
  list(): Promise<DiagnosticEvent[]>;
  /** 加一条，只留最新的 max 条；读与写在同一个事务中（几个窗口的边栏可能同时写）。 */
  append(event: DiagnosticEvent, max: number): Promise<void>;
}

export function memoryEventStore(): EventStore & { events: DiagnosticEvent[] } {
  const events: DiagnosticEvent[] = [];
  return {
    events,
    list: async () => [...events],
    append: async (event, max) => {
      events.push(event);
      events.splice(0, Math.max(0, events.length - max));
    },
  };
}

export type EventDetail = { path?: string | null; error?: unknown };

export function createDiagnosticLog(deps: { store: EventStore; now(): Date }) {
  const channels = new Map<string, ChannelCount>();
  /** 已经记过“解析返回未知”的 operation：每次打开边栏每种只记一条，次数看通道计数，免得挤掉其他事件。 */
  const unknownNoted = new Set<string>();

  const record = (code: EventCode, detail: EventDetail = {}): void => {
    const event = cleanEvent({
      at: deps.now().toISOString(),
      code,
      ...(typeof detail.path === "string" ? { path: detail.path } : {}),
      ...(detail.error !== undefined ? { error: errorName(detail.error) } : {}),
    });
    if (event !== null) deps.store.append(event, MAX_EVENTS).catch(() => {}); // 记不下来不影响功能
  };

  return {
    record,
    /** 一个响应的解析结果。 */
    channel(operation: string, ok: boolean, httpStatus: number): void {
      const entry = channels.get(operation) ?? { operation, ok: 0, unknown: 0, last_http_status: null };
      entry[ok ? "ok" : "unknown"] += 1;
      entry.last_http_status = httpStatus;
      channels.set(operation, entry);
      if (!ok && !unknownNoted.has(operation)) {
        unknownNoted.add(operation);
        record("capture_unknown");
      }
    },
    /** 生成报告：state 是管理页的状态。 */
    async report(state: HostState, env: { extension_version: string; user_agent: string }): Promise<Record<string, unknown>> {
      return buildDiagnostics({
        now: deps.now(),
        extension_version: env.extension_version,
        user_agent: env.user_agent,
        workspace: {
          selected: state.workspace !== null,
          permission: state.permission,
          lock: state.lock,
          schema_version: state.workspace?.schema_version ?? null,
          materials: state.materials.index?.materials.length ?? 0,
        },
        queue: { count: state.queue.count, held: state.held.length, foreign: state.foreign.length, paused: state.paused?.kind ?? null },
        channels: [...channels.values()],
        events: await deps.store.list(),
      });
    },
  };
}

export type DiagnosticLog = ReturnType<typeof createDiagnosticLog>;
