// 内容脚本只响应 isTrusted 的点击；帖子 ID 取自含 <time> 的状态链接，按钮挂在操作栏旁，找不到就不显示按钮。
import { test } from "node:test";
import assert from "node:assert/strict";
import { downloadLabel, findArticlePosts, findReadingBar, pageIdOf, statusIdFromHref, trustedOnly, type ElementLike } from "./post_buttons.ts";

/** 最小元素树：只支持本模块用到的几种选择器。 */
class Node implements ElementLike {
  parent: Node | null = null;
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly children: Node[];
  constructor(tag: string, attrs: Record<string, string> = {}, children: Node[] = []) {
    this.tag = tag;
    this.attrs = attrs;
    this.children = children;
    for (const c of children) c.parent = this;
  }
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  matches(selector: string): boolean {
    const m = /^([a-z]*)(?:\[([a-z-]+)(\*?=)"([^"]*)"\])?$/.exec(selector);
    if (m === null) throw new Error(`不支持的选择器：${selector}`);
    const [, tag, attr, op, value] = m;
    if (tag !== "" && tag !== this.tag) return false;
    if (attr === undefined) return true;
    const actual = this.attrs[attr];
    if (actual === undefined) return false;
    return op === "=" ? actual === value : actual.includes(value);
  }
  descendants(): Node[] {
    return this.children.flatMap((c) => [c, ...c.descendants()]);
  }
  querySelectorAll(selector: string): Node[] {
    return this.descendants().filter((n) => n.matches(selector));
  }
  querySelector(selector: string): Node | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  closest(selector: string): Node | null {
    for (let n: Node | null = this; n !== null; n = n.parent) if (n.matches(selector)) return n;
    return null;
  }
}

const h = (tag: string, attrs: Record<string, string> = {}, ...children: Node[]): Node => new Node(tag, attrs, children);
const article = (...children: Node[]): Node => h("article", { "data-testid": "tweet" }, ...children);
const timeLink = (href: string): Node => h("a", { href }, h("time", { datetime: "2026-12-18T15:30:00.000Z" }));
const text = (): Node => h("div", { "data-testid": "tweetText" });

test("statusIdFromHref：/<handle>/status/<数字>、/i/status/<数字>；其他不算", () => {
  assert.equal(statusIdFromHref("/example/status/1870000000000000001"), "1870000000000000001");
  assert.equal(statusIdFromHref("/example/status/1870000000000000001/photo/1"), "1870000000000000001");
  assert.equal(statusIdFromHref("https://x.com/i/status/42?s=20"), "42");
  assert.equal(statusIdFromHref("/example/status/abc"), null);
  assert.equal(statusIdFromHref("/example"), null);
  assert.equal(statusIdFromHref(null), null);
});

const bar = (): Node => h("div", { role: "group" }, h("button", { "data-testid": "reply" }), h("button", { "data-testid": "like" }));
const avatar = (): Node => h("div", { "data-testid": "Tweet-User-Avatar" });
const userName = (): Node => h("div", { "data-testid": "User-Name" });

test("普通帖子：ID 取自含 <time> 的状态链接；不含 <time> 的状态链接（如“显示更多”、分析）不算；操作栏是含 reply 的 role=group", () => {
  const actions = bar();
  const a = article(h("a", { href: "/example/status/111/analytics" }, h("span")), timeLink("/example/status/222"), text(), h("div", { role: "group" }, h("span")), actions);
  const posts = findArticlePosts(a);
  assert.equal(posts.main, "222");
  assert.equal(posts.actionBar, actions);
  assert.equal(posts.quoteCard, null);
});

test("纯媒体帖子（没有正文）也找得到 ID 与操作栏", () => {
  const actions = bar();
  const posts = findArticlePosts(article(timeLink("/example/status/223"), h("div", { "data-testid": "tweetPhoto" }), actions));
  assert.equal(posts.main, "223");
  assert.equal(posts.actionBar, actions);
});

test("找不到操作栏：actionBar 为 null（不显示按钮，不猜）", () => {
  assert.equal(findArticlePosts(article(timeLink("/example/status/224"), text())).actionBar, null);
});

test("找不到含 <time> 的状态链接（如部分广告）：main 为 null，不显示按钮", () => {
  const a = article(h("a", { href: "/ad/status/333" }, h("span")), h("time"), text(), bar());
  assert.equal(findArticlePosts(a).main, null);
});

test("引用卡片：含头像或作者名的 div[role=link]；卡片内的状态链接与操作栏不算这条帖子的", () => {
  const card = h("div", { role: "link" }, avatar(), userName(), timeLink("/quoted/status/444"), text());
  const actions = bar();
  // 详情页中这条帖子的时间链接在正文与卡片之后。
  const a = article(text(), card, timeLink("/example/status/555"), actions);
  const posts = findArticlePosts(a);
  assert.equal(posts.main, "555");
  assert.equal(posts.quoteCard, card);
  assert.equal(posts.actionBar, actions);
});

test("只有作者名（没有头像）的卡片也算；不含头像和作者名的 div[role=link] 不算", () => {
  const card = h("div", { role: "link" }, userName(), h("time"));
  assert.equal(findArticlePosts(article(timeLink("/e/status/1"), card, bar())).quoteCard, card);
  const other = h("div", { role: "link" }, h("span"));
  assert.equal(findArticlePosts(article(timeLink("/e/status/1"), other, bar())).quoteCard, null);
});

test("含操作栏的 div[role=link] 是帖子的外层，不是引用卡片", () => {
  const outer = h("div", { role: "link" }, avatar(), userName(), timeLink("/e/status/2"), bar());
  const posts = findArticlePosts(article(outer));
  assert.equal(posts.quoteCard, null);
  assert.equal(posts.main, "2");
  assert.notEqual(posts.actionBar, null);
});

test("嵌套在别的 article 里的元素不算这条帖子的", () => {
  const inner = article(timeLink("/other/status/777"), text(), bar());
  const outer = article(inner);
  assert.equal(findArticlePosts(outer).main, null);
  assert.equal(findArticlePosts(outer).actionBar, null);
  assert.equal(findArticlePosts(inner).main, "777");
});

test("只响应 isTrusted 的点击：网页脚本合成的点击被忽略", () => {
  const clicks: string[] = [];
  const handler = trustedOnly((event: { isTrusted: boolean; name: string }) => clicks.push(event.name));
  handler({ isTrusted: false, name: "合成" });
  handler({ isTrusted: true, name: "真实" });
  assert.deepEqual(clicks, ["真实"]);
});

test("下载按钮：已存、有视频没下载时“下载视频”，只有 GIF 时“下载 GIF”，其他情况没有", () => {
  const label = (saved: boolean, video_missing: boolean, gif_missing: boolean) => downloadLabel({ saved, translated: false, noted: false, article_partial: false, video_missing, gif_missing });
  assert.equal(label(true, true, true), "下载视频");
  assert.equal(label(true, false, true), "下载 GIF");
  assert.equal(label(true, false, false), null);
  assert.equal(label(false, true, true), null);
});

test("网址中的 ID：帖子详情页与长文页；其他页面为 null", () => {
  assert.deepEqual(pageIdOf("/example/status/12"), { kind: "status", id: "12" });
  assert.deepEqual(pageIdOf("/example/status/12/photo/1"), { kind: "status", id: "12" });
  assert.deepEqual(pageIdOf("/example/article/12"), { kind: "article", id: "12" });
  assert.deepEqual(pageIdOf("/i/article/12/"), { kind: "article", id: "12" });
  for (const path of ["/home", "/example", "/example/status/abc", "/article/12", "/a/b/article/12", "/example/article/12x"]) assert.equal(pageIdOf(path), null, path);
});

test("长文页面的操作栏：第一条不在帖子卡片里的；没有时为 null", () => {
  const actions = bar();
  const embedded = article(timeLink("/e/status/7"), bar());
  assert.equal(findReadingBar(h("main", {}, h("div", { role: "group" }), embedded, actions, bar())), actions);
  assert.equal(findReadingBar(h("main", {}, embedded)), null);
});
