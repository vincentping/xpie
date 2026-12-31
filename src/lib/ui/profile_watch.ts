// 跟随浏览（架构 §5a“跟随浏览”）：当前窗口的活动标签页是谁的主页，或谁的帖子、长文。
// 只用 chrome.tabs 的查询与事件；没有 tabs 权限，只有已有主机权限的 x.com 才给网址，其他网站的网址拿不到。

import { handleFromPageUrl } from "../x/profile_url.ts";

/** onChange 在换了人（或打开其他页面，为 null）时调用；同一个人的主页与帖子之间切换不调用。 */
export function watchProfile(onChange: (handle: string | null) => void): void {
  let handle: string | null = null;
  let turn = 0;
  const check = async (): Promise<void> => {
    const mine = ++turn;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    // 查询期间又换了标签页：以最后一次为准。
    if (mine !== turn) return;
    const next = handleFromPageUrl(tab?.url);
    // 手输的网址大小写可能不同，仍是同一个人。
    if (next?.toLowerCase() === handle?.toLowerCase()) return;
    handle = next;
    onChange(handle);
  };
  const quietly = (): void => void check().catch(() => {});
  chrome.tabs.onActivated.addListener(quietly);
  chrome.tabs.onUpdated.addListener((_id, change, tab) => {
    // X 换页不重新加载，网址变化也会通知。
    if (tab.active && (change.url !== undefined || change.status !== undefined)) quietly();
  });
  quietly();
}
