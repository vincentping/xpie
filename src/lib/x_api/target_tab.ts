// 管理页给 x.com 标签页发指令时选哪个标签页。
// 只选边栏所在窗口的活动 x.com 标签页，不跨窗口挑选。url 过滤只需要 x.com 的主机权限，不申请 tabs 权限。

export const X_TAB_QUERY = { active: true, currentWindow: true, url: "https://x.com/*" } as const;

export const NOT_X_TAB = "当前窗口的活动标签页不是 x.com：请在边栏所在窗口切换到 x.com 标签页后再试";
export const X_TAB_NO_RESPONSE = "x.com 页面没有响应，请刷新 x.com 页面";

/** 用到的 chrome.tabs 接口；便于单元测试注入模拟。 */
export type XTabApi = {
  query(filter: typeof X_TAB_QUERY): Promise<Array<{ id?: number }>>;
  sendMessage(tabId: number, message: unknown): Promise<unknown>;
};

export type XTabTarget = { ok: true; tabId: number } | { ok: false; error: string };

/** 当前窗口的活动 x.com 标签页；不是 x.com 时返回提示。 */
export async function findXTab(api: Pick<XTabApi, "query">): Promise<XTabTarget> {
  const tabs = await api.query(X_TAB_QUERY);
  const id = tabs[0]?.id;
  return id === undefined ? { ok: false, error: NOT_X_TAB } : { ok: true, tabId: id };
}

/** 把指令发给当前窗口的活动 x.com 标签页的内容脚本，回复交给 parse 校验。不是 x.com 时不发，返回提示。 */
export async function sendToXTab<T>(api: XTabApi, message: unknown, parse: (reply: unknown) => T, fail: (error: string) => T): Promise<T> {
  const target = await findXTab(api);
  if (!target.ok) return fail(target.error);
  let reply: unknown;
  try {
    reply = await api.sendMessage(target.tabId, message);
  } catch {
    return fail(X_TAB_NO_RESPONSE);
  }
  return parse(reply);
}
