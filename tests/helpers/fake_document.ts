// 单元测试用的最小 Document：只有生成节点用到的部分。设 innerHTML 会抛出：外部文字只能按文本插入。

export class FakeNode {
  readonly tag: string;
  className = "";
  href = "";
  target = "";
  rel = "";
  value = "";
  hidden = false;
  readonly attributes = new Map<string, string>();
  readonly children: FakeNode[] = [];
  private own = "";
  constructor(tag: string, text = "") {
    this.tag = tag;
    this.own = text;
  }
  get textContent(): string {
    return this.own + this.children.map((c) => c.textContent).join("");
  }
  set textContent(text: string) {
    this.children.length = 0;
    this.own = text;
  }
  set innerHTML(_html: string) {
    throw new Error("不能插入 HTML");
  }
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  append(...nodes: Array<FakeNode | string>): void {
    this.children.push(...nodes.map((n) => (typeof n === "string" ? new FakeNode("#text", n) : n)));
  }
  replaceChildren(...nodes: Array<FakeNode | string>): void {
    this.children.length = 0;
    this.append(...nodes);
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node));
  }
  /** 不派发事件。 */
  addEventListener(): void {}
  /** 自己与所有后代中的这种元素。 */
  all(tag: string): FakeNode[] {
    return [...(this.tag === tag ? [this] : []), ...this.children.flatMap((c) => c.all(tag))];
  }
}

export const fakeDocument = {
  createElement: (tag: string) => new FakeNode(tag),
  activeElement: null,
  visibilityState: "visible",
  addEventListener() {},
  removeEventListener() {},
  createTextNode: (text: string) => new FakeNode("#text", text),
} as unknown as Document;
