// 内容脚本使用的设置（架构 §5a“query_settings”）：页面加载与重新获得焦点时查询，有变化才通知。
// 查不到时：还没有任何设置就按默认值，已有的保留。

import { buildQuerySettings, parseSettingsReply, type QuerySettingsRequest } from "../messaging/settings_requests.ts";
import { DEFAULT_SETTINGS, pageSettings, type PageSettings } from "../workspace/settings.ts";

/** 这么久没有回复就先按默认值显示按钮（毫秒）；之后收到的回复仍会用上。 */
export const SETTINGS_TIMEOUT_MS = 1000;

export function createPageSettings(deps: { query(request: QuerySettingsRequest): Promise<unknown>; setTimer(fn: () => void, ms: number): void; onChange(): void }) {
  let current: PageSettings | null = null;
  const use = (next: PageSettings): void => {
    // 没有变化时保持同一个对象：按钮按它是否变化决定要不要重挂。
    if (current !== null && JSON.stringify(current) === JSON.stringify(next)) return;
    current = next;
    deps.onChange();
  };
  const useDefaults = (): void => {
    if (current === null) use(pageSettings({ ...DEFAULT_SETTINGS }));
  };
  return {
    current: (): PageSettings | null => current,
    async refresh(): Promise<void> {
      if (current === null) deps.setTimer(useDefaults, SETTINGS_TIMEOUT_MS);
      let reply: unknown = null;
      try {
        reply = await deps.query(buildQuerySettings());
      } catch {
        // 扩展已重新加载等：按查不到处理。
      }
      const parsed = parseSettingsReply(reply);
      if (parsed === null) useDefaults();
      else use(parsed.settings);
    },
  };
}
