// XPie 标识：直接画在按钮所在的 Shadow DOM 里，不用 web_accessible_resources，不请求任何地址。
// 蓝底圆角方块加白色字母 P；以后换图标只改这里的 SHAPES。

const SVG = "http://www.w3.org/2000/svg";
const SHAPES: ReadonlyArray<{ tag: string; attrs: Record<string, string> }> = [
  { tag: "rect", attrs: { width: "16", height: "16", rx: "4", fill: "#1d9bf0" } },
  { tag: "path", attrs: { d: "M4.8 3h4.1a3.3 3.3 0 0 1 0 6.6H7V13H4.8zM7 5v2.6h1.8a1.3 1.3 0 0 0 0-2.6z", fill: "#fff", "fill-rule": "evenodd" } },
];

/** 与文字同高，悬停显示“XPie”，不能点。 */
export function createLogo(doc: Document): HTMLElement {
  const logo = doc.createElement("span");
  logo.setAttribute("data-xpie-logo", "");
  logo.title = "XPie";
  logo.style.cssText = "display: inline-flex; flex: none; width: 1em; height: 1em; cursor: default;";
  const svg = doc.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 16 16", width: "100%", height: "100%", "aria-hidden": "true" })) svg.setAttribute(name, value);
  for (const { tag, attrs } of SHAPES) {
    const shape = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  logo.append(svg);
  return logo;
}
