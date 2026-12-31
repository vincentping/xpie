// XPie 标识：直接画在按钮所在的 Shadow DOM 里，不用 web_accessible_resources，不请求任何地址。
// 图形与 static/icons/ 的图标相同：花边的派，顶上两道刀痕交叉成“叉”，露出莓红色的馅。换图标时两处一起换。

const SVG = "http://www.w3.org/2000/svg";
const SHAPES: ReadonlyArray<{ tag: string; attrs: Record<string, string> }> = [
  { tag: "path", attrs: { fill: "#e08a1e", d: "M115.0 64.0A12.5 12.5 0 0 1 109.9 86.1A12.5 12.5 0 0 1 95.8 103.9A12.5 12.5 0 0 1 75.3 113.7A12.5 12.5 0 0 1 52.7 113.7A12.5 12.5 0 0 1 32.2 103.9A12.5 12.5 0 0 1 18.1 86.1A12.5 12.5 0 0 1 13.0 64.0A12.5 12.5 0 0 1 18.1 41.9A12.5 12.5 0 0 1 32.2 24.1A12.5 12.5 0 0 1 52.7 14.3A12.5 12.5 0 0 1 75.3 14.3A12.5 12.5 0 0 1 95.8 24.1A12.5 12.5 0 0 1 109.9 41.9A12.5 12.5 0 0 1 115.0 64.0Z" } },
  { tag: "circle", attrs: { cx: "64", cy: "64", r: "43", fill: "#ffc45c" } },
  { tag: "path", attrs: { fill: "#c2255c", d: "M39 42C56 44 80 62 90 89C70 82 48 66 39 42Z" } },
  { tag: "path", attrs: { fill: "#c2255c", d: "M91 37C86 58 64 82 38 91C44 69 64 46 91 37Z" } },
];

/** 与文字同高，悬停显示“XPie”，不能点。 */
export function createLogo(doc: Document): HTMLElement {
  const logo = doc.createElement("span");
  logo.setAttribute("data-xpie-logo", "");
  logo.title = "XPie";
  logo.style.cssText = "display: inline-flex; flex: none; width: 1em; height: 1em; cursor: default;";
  const svg = doc.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: "6 6 116 116", width: "100%", height: "100%", "aria-hidden": "true" })) svg.setAttribute(name, value);
  for (const { tag, attrs } of SHAPES) {
    const shape = doc.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attrs)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  logo.append(svg);
  return logo;
}
