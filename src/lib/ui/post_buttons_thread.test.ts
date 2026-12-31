// 整串按钮：按钮与提示表中的每一行，点击发出的操作，以及站内切换详情页后按钮跟着变。
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Marks } from "../messaging/mark_requests.ts";
import { DEFAULT_SETTINGS } from "../workspace/settings.ts";
import { mountPostButtons, saveButton, type ButtonClick, type Controls } from "./post_buttons.ts";

const marks = (more: Partial<Marks> = {}): Marks => ({ saved: true, translated: false, noted: false, article_partial: false, video_missing: false, gif_missing: false, ...more });
const FIRST_ONLY = marks();
const PARTIAL = marks({ thread_saved: true, thread_partial: true });
const DONE = marks({ thread_saved: true });
const MORE = "这一串还没有全部显示：点串尾的“显示回复”，再存整串";

test("按钮与提示：每一种情况", () => {
  const look = (...args: Parameters<typeof saveButton>) => {
    const { label, saved, hint, thread } = saveButton(...args);
    return [label, saved, thread?.label ?? null, hint];
  };
  assert.deepEqual(look("main", null, null, "complete"), ["存素材", false, "存整串", null]);
  assert.deepEqual(look("main", null, null, "more"), ["存素材", false, "存整串", MORE]);
  assert.deepEqual(look("main", FIRST_ONLY, null, "complete"), ["已存素材", true, "存整串", null]);
  assert.deepEqual(look("main", FIRST_ONLY, null, "more"), ["已存素材", true, "存整串", MORE]);
  assert.deepEqual(look("main", PARTIAL, null, "more"), ["已存部分", false, "补全整串", "点串尾的“显示回复”，再点“补全整串”"]);
  assert.deepEqual(look("main", PARTIAL, null, "complete"), ["已存部分", false, "补全整串", "之前没有存齐"]);
  assert.deepEqual(look("main", PARTIAL, null, "list"), ["已存部分", false, null, "打开这条帖子，可以补全整串"]);
  assert.deepEqual(look("main", PARTIAL, null, "unread"), ["已存部分", false, null, "还没有读到这一串；一直这样请刷新页面"]);
  for (const thread of ["list", "unread", "more", "complete"] as const) assert.deepEqual(look("main", DONE, null, thread), ["已存整串", true, null, null]);
  for (const thread of ["list", "unread"] as const) assert.deepEqual(look("main", null, null, thread), ["存素材", false, null, null]);
  // 第一条是长文、只存了摘要：先说长文的。
  assert.deepEqual(look("main", { ...PARTIAL, article_partial: true }, "full", "complete"), ["存全文", false, "补全整串", "之前只存了摘要"]);
});

/** 最小元素树：只有挂按钮用到的部分。 */
class El {
  parent: El | null = null;
  kids: El[] = [];
  attrs: Record<string, string> = {};
  className = "";
  title = "";
  style: Record<string, string> = {};
  type = "";
  shadow: El | null = null;
  own = "";
  readonly listeners: Array<[string, (event: object) => void]> = [];
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  get classList() {
    return { toggle: (name: string, on: boolean) => void (this.className = on ? name : "") };
  }
  get textContent(): string {
    return this.own + this.kids.map((k) => k.textContent).join("");
  }
  set textContent(text: string) {
    this.kids = [];
    this.own = text;
  }
  get childElementCount(): number {
    return this.kids.length;
  }
  get parentElement(): El | null {
    return this.parent;
  }
  get isConnected(): boolean {
    return this === root || this.parent?.isConnected === true;
  }
  getAttribute = (name: string): string | null => this.attrs[name] ?? null;
  hasAttribute = (name: string): boolean => name in this.attrs;
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  addEventListener(type: string, fn: (event: object) => void): void {
    this.listeners.push([type, fn]);
  }
  attachShadow(): El {
    return (this.shadow = new El("#shadow"));
  }
  remove(): void {
    if (this.parent !== null) this.parent.kids = this.parent.kids.filter((k) => k !== this);
    this.parent = null;
  }
  private insert(at: number, nodes: El[]): void {
    this.kids.splice(at, 0, ...nodes);
    for (const n of nodes) n.parent = this;
  }
  append(...nodes: El[]): void {
    nodes.forEach((n) => n.remove());
    this.insert(this.kids.length, nodes);
  }
  prepend(...nodes: El[]): void {
    nodes.forEach((n) => n.remove());
    this.insert(0, nodes);
  }
  replaceChildren(...nodes: El[]): void {
    this.kids = [];
    this.append(...nodes);
  }
  after(node: El): void {
    node.remove();
    this.parent!.insert(this.parent!.kids.indexOf(this) + 1, [node]);
  }
  before(node: El): void {
    node.remove();
    this.parent!.insert(this.parent!.kids.indexOf(this), [node]);
  }
  matches(selector: string): boolean {
    const [, tag, attr, op, value] = /^([a-z]*)(?:\[([a-z-]+)(\*?=)"([^"]*)"\])?$/.exec(selector)!;
    if (tag !== "" && tag !== this.tag) return false;
    if (attr === undefined) return true;
    const actual = this.attrs[attr];
    return actual !== undefined && (op === "=" ? actual === value : actual.includes(value!));
  }
  querySelectorAll(selector: string): El[] {
    return this.kids.flatMap((k) => [...(k.matches(selector) ? [k] : []), ...k.querySelectorAll(selector)]);
  }
  querySelector(selector: string): El | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): El | null {
    return this.matches(selector) ? this : (this.parent?.closest(selector) ?? null);
  }
}
const h = (tag: string, attrs: Record<string, string> = {}, ...kids: El[]): El => {
  const node = new El(tag);
  node.attrs = attrs;
  node.append(...kids);
  return node;
};
const root = new El("html");
const article = (id: string): El =>
  h("article", { "data-testid": "tweet" }, h("a", { href: `/writer/status/${id}` }, h("time")), h("div", { role: "group" }, h("button", { "data-testid": "reply" })));

/** 一个页面：两串的开头 11、21 都在页面上，11 的第二条是 12。 */
function page(path: string) {
  (globalThis as { MutationObserver?: unknown }).MutationObserver = class {
    observe(): void {}
  };
  root.replaceChildren(article("11"), article("12"), article("21"));
  const location = { pathname: path };
  const doc = { location, readyState: "complete", defaultView: null, documentElement: root, createElement: (tag: string) => new El(tag), createElementNS: (_ns: string, tag: string) => new El(tag), querySelectorAll: (s: string) => root.querySelectorAll(s) };
  const read = new Map<string, "more" | "complete">([["11", "more"], ["21", "complete"]]);
  const clicks: ButtonClick[] = [];
  const controls = new Map<string, Controls>();
  const buttons = mountPostButtons(doc as unknown as Document, {
    settings: () => SETTINGS,
    hasMedia: () => false,
    quotedPost: () => null,
    articlePost: () => null,
    articleText: () => null,
    conversationOf: (id) => ({ "11": "11", "12": "11", "21": "21" })[id] ?? null,
    threadText: (id) => read.get(id) ?? null,
    onClick: (click) => clicks.push(click),
    onMount: (c) => controls.set(c.post_id, c),
  });
  const shadowOf = (id: string): El => {
    const art = root.kids.find((a) => a.querySelector("a")!.attrs.href!.endsWith(`/${id}`))!;
    return art.querySelectorAll("div").find((d) => d.shadow !== null)!.shadow!;
  };
  const button = (id: string, action: string): El | null => shadowOf(id).querySelector(`button[data-xpie-action="${action}"]`);
  return {
    clicks,
    controls,
    read,
    button,
    text: (id: string) => shadowOf(id).textContent,
    whole: () => ["11", "12", "21"].filter((id) => button(id, "save_thread") !== null),
    go(to: string) {
      location.pathname = to;
      buttons.refresh();
    },
    refresh: () => buttons.refresh(),
    click: (id: string, action: string) => button(id, action)!.listeners.forEach(([type, fn]) => type === "click" && fn({ isTrusted: true })),
  };
}
const SETTINGS = { show_save_button: DEFAULT_SETTINGS.show_save_button, show_marks: DEFAULT_SETTINGS.show_marks } as never;

test("只在这一串的详情页、第一条的旁边；站内切换页面后跟着变", () => {
  const p = page("/writer/status/11");
  assert.deepEqual(p.whole(), ["11"], "页面下方别的串推的开头不算");
  p.go("/writer/status/21");
  assert.deepEqual(p.whole(), ["21"]);
  p.go("/writer/status/12");
  assert.deepEqual(p.whole(), ["11"], "从中间一条打开时，在第一条的旁边");
  p.go("/home");
  assert.deepEqual(p.whole(), []);
});

test("读到之前没有；读到、加载完之后跟着变", () => {
  const p = page("/writer/status/11");
  assert.match(p.text("11"), /显示回复/);
  p.read.set("11", "complete");
  p.refresh();
  assert.doesNotMatch(p.text("11"), /显示回复/);
  p.read.delete("11");
  p.refresh();
  assert.deepEqual(p.whole(), []);
});

test("没有存齐时状态与提示同时显示；存过整串后点主按钮等于点整串按钮，列表中不是", () => {
  const p = page("/writer/status/11");
  p.click("11", "save");
  p.click("11", "save_thread");
  p.controls.get("11")!.setMarks(PARTIAL);
  p.controls.get("11")!.setStatus("已存 5 条，可能不完整");
  assert.match(p.text("11"), /已存部分补全整串已存 5 条，可能不完整 · 点串尾的“显示回复”，再点“补全整串”$/);
  p.click("11", "save");
  p.controls.get("11")!.setMarks(DONE);
  assert.deepEqual(p.whole(), []);
  p.click("11", "save");
  p.go("/home");
  p.click("11", "save");
  assert.deepEqual(p.clicks.map((c) => c.action), ["save", "save_thread", "save_thread", "save_thread", "save"]);
});
