// 管理页消息的来源校验：所有接受管理页消息的地方都用这里，不各写一份。
// 管理页只有一个页面 manager.html（在边栏中显示）。按“扩展 ID 相同、sender.url 是 manager.html”识别，
// 不按有没有 sender.tab 区分：内容脚本的 sender.url 是 x.com，冒充不了；e2e 在标签页中打开的 manager.html 也是扩展自己的页面。

export const MANAGER_PAGE = "manager.html";

/** chrome.runtime.MessageSender 中用到的字段。 */
export type ManagerSender = { id?: string; url?: string };

export function managerUrl(extensionId: string): string {
  return `chrome-extension://${extensionId}/${MANAGER_PAGE}`;
}

/** 发送方是本扩展的管理页。 */
export function isFromManager(sender: ManagerSender, extensionId: string): boolean {
  return typeof extensionId === "string" && extensionId !== "" && sender.id === extensionId && sender.url === managerUrl(extensionId);
}
