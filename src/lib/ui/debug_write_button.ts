// x.com 页面上的调试按钮：写一份测试快照，旁边显示“排队中”“已保存”。
// Shadow DOM 注入，按文本渲染；只响应用户真实的点击（event.isTrusted）。

export type DebugButton = { setStatus(text: string): void };

export type DebugClick = { shift: boolean; alt: boolean; ctrl: boolean };

export function mountDebugWriteButton(doc: Document, onClick: (click: DebugClick) => void): DebugButton {
  const host = doc.createElement("div");
  host.style.cssText = "position:fixed;left:8px;bottom:8px;z-index:2147483647;";
  const shadow = host.attachShadow({ mode: "closed" });
  const box = doc.createElement("div");
  box.style.cssText = "font:12px system-ui,sans-serif;background:#fff;color:#000;border:1px solid #999;border-radius:4px;padding:4px 6px;opacity:.9;";
  const button = doc.createElement("button");
  button.type = "button";
  button.textContent = "XPie 调试：写测试快照";
  button.title = "点击：写一份测试快照。Shift+点击：同一任务投递两次。Alt+点击：连续发送 250 个任务（容量上限）。Ctrl+点击：两个不同的任务在同一秒开始（快照同名）。";
  const status = doc.createElement("span");
  status.style.marginLeft = "6px";
  button.addEventListener("click", (event) => {
    if (!event.isTrusted) return;
    onClick({ shift: event.shiftKey, alt: event.altKey, ctrl: event.ctrlKey });
  });
  box.append(button, status);
  shadow.append(box);
  const attach = (): void => {
    (doc.body ?? doc.documentElement).append(host);
  };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", attach, { once: true });
  else attach();
  return {
    setStatus: (text) => {
      status.textContent = text;
    },
  };
}
