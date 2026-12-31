// chrome.* 的最小模拟（测试策略 §2 第 5 条）：只模拟用到的 API，并记录调用。

import type { XTabApi } from "../../src/lib/x_api/target_tab.ts";

export type Call = { api: string; args: unknown[] };

export type MockTab = { id: number; windowId: number; active: boolean; url: string };

/**
 * chrome.tabs 的 query / sendMessage。currentWindow 指 windowId 为 currentWindowId 的窗口（边栏所在窗口）。
 * 与真实浏览器一样，没有 tabs 权限时 url 过滤只匹配有主机权限的网址；这里按 url 前缀匹配 "https://x.com/"。
 */
export function createTabsApi(
  tabs: MockTab[],
  currentWindowId: number,
  reply: (tabId: number, message: unknown) => Promise<unknown> = async () => ({ ok: true }),
): { api: XTabApi; calls: Call[] } {
  const calls: Call[] = [];
  const api: XTabApi = {
    query: async (filter) => {
      calls.push({ api: "tabs.query", args: [filter] });
      const prefix = filter.url.replace(/\*$/, "");
      return tabs
        .filter((t) => (!filter.active || t.active) && (!filter.currentWindow || t.windowId === currentWindowId) && t.url.startsWith(prefix))
        .map((t) => ({ id: t.id }));
    },
    sendMessage: async (tabId, message) => {
      calls.push({ api: "tabs.sendMessage", args: [tabId, message] });
      return reply(tabId, message);
    },
  };
  return { api, calls };
}
