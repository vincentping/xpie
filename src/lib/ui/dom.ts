// 边栏各部分共用的 DOM 小工具。文字一律按文本插入。

import { language } from "../i18n/index.ts";
import { live } from "./text.ts";

export function byId<T extends HTMLElement = HTMLElement>(doc: Document, id: string): T {
  const element = doc.getElementById(id);
  if (element === null) throw new Error(`页面缺少 #${id}`);
  return element as T;
}

/** text 是函数时，换语言后重新写（text.ts 的 live）：给只生成一次的节点用。 */
export type Text = string | (() => string);
function write(node: HTMLElement, text: Text): void {
  if (typeof text === "string") node.textContent = text;
  else live(node, () => (node.textContent = text()));
}

export function el(doc: Document, tag: string, className: string, text: Text = ""): HTMLElement {
  const node = doc.createElement(tag);
  node.className = className;
  write(node, text);
  return node;
}

/** 外部链接（帖子、正文中的网址）：不影响边栏自己。 */
export function link(doc: Document, url: string, text: string): HTMLAnchorElement {
  const node = el(doc, "a", "", text) as HTMLAnchorElement;
  node.href = url;
  node.target = "_blank";
  node.rel = "noopener noreferrer";
  return node;
}

export function button(doc: Document, label: Text, onClick: () => void, options: { control?: string; disabled?: boolean } = {}): HTMLButtonElement {
  const node = doc.createElement("button");
  node.type = "button";
  write(node, label);
  node.disabled = options.disabled ?? false;
  if (options.control !== undefined) node.setAttribute("data-xpie-control", options.control);
  node.addEventListener("click", onClick);
  return node;
}

/**
 * 内容没变就不重新生成列表：状态变化很频繁（如下载进度），用户正要点的按钮不能被换掉。
 * data 是生成这一段用到的全部内容；换了语言也重新生成。
 */
export function createListRenderer<T>(container: HTMLElement, build: (data: T) => HTMLElement[]): (data: T) => void {
  let shown: string | null = null;
  return (data) => {
    const key = language() + JSON.stringify(data);
    if (key === shown) return;
    shown = key;
    container.replaceChildren(...build(data));
  };
}

/** 显示一段说明；空文字时隐藏。 */
export function showText(element: HTMLElement, text: string): void {
  element.textContent = text;
  element.hidden = text === "";
}

export function saveFile(doc: Document, name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = doc.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
