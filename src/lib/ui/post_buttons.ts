// x.com 帖子上的“存素材”按钮与下载按钮。
// 一条帖子一个“存素材”；已存、有视频或 GIF 没下载时旁边出现“下载视频”“下载 GIF”。每组最前面是 XPie 标识（logo.ts）。
// 位置：帖子的操作栏旁边。操作栏是含 [data-testid="reply"] 的 [role="group"]，在这条帖子的 article 内、不在引用卡片内；
// 找不到操作栏就不显示，不猜。纯媒体帖子（没有正文）也有按钮。
// 帖子 ID 取自含 <time> 的状态链接、不在引用卡片内的那个（注入只依赖 data-testid 的唯一例外）。
// 引用卡片的“存引用帖”：被引用帖子的 ID 取自被动解析的数据（主帖的 quoted_post_id），它带媒体时显示在卡片下方。
// 长文：/article/ 页的操作栏不在 article 里，单独挂一个；长文中嵌入的帖子没有按钮。
// 长文只存了摘要时：按钮写“已存摘要”或“存全文”，旁边一句提示说明下一步。
// 串推：详情页第一条的旁边另有“存整串”；没有存齐时主按钮写“已存部分”。
// 只响应用户真实的点击（event.isTrusted）；状态与标记一律按文本插入。

import type { Marks } from "../messaging/mark_requests.ts";
import type { ArticlePost } from "../store/recent_posts.ts";
import type { PageSettings } from "../workspace/settings.ts";
import { createLogo } from "./logo.ts";

export const ARTICLE_SELECTOR = 'article[data-testid="tweet"]';
/** X 的引用卡片：article 内可点击的 div[role="link"]，里面有被引用帖作者的头像或名字（2026-12 实测）。 */
const QUOTE_CARD_SELECTOR = 'div[role="link"]';
const QUOTE_CARD_MARKERS = ['[data-testid="Tweet-User-Avatar"]', '[data-testid="User-Name"]'];
const ACTION_BAR_SELECTOR = '[role="group"]';
const REPLY_SELECTOR = '[data-testid="reply"]';
/** 注入元素的标记：避免重复注入，也让扫描跳过自己的元素。 */
const HOST_ATTRIBUTE = "data-xpie-post";

/** 测试构建中为 open（Playwright 才能找到按钮），产品构建为 closed。 */
const SHADOW_MODE: ShadowRootMode = typeof __XPIE_TEST__ !== "undefined" && __XPIE_TEST__ ? "open" : "closed";

const STATUS_ID = /\/status\/(\d{1,20})(?:[/?#]|$)/;

/** 状态链接中的帖子 ID（`/<handle>/status/<数字>`、`/i/status/<数字>`、`/i/web/status/<数字>`）。 */
export function statusIdFromHref(href: string | null): string | null {
  if (href === null) return null;
  return STATUS_ID.exec(href)?.[1] ?? null;
}

/** 网址中的 ID：帖子详情页的是帖子 ID；长文页的可能是帖子的，也可能是长文自己的。其他页面为 null。 */
export function pageIdOf(pathname: string): { kind: "status" | "article"; id: string } | null {
  const [, kind, id] = /^\/[^/]+\/(status|article)\/(\d{1,20})(?:\/|$)/.exec(pathname) ?? [];
  return id === undefined ? null : { kind: kind as "status" | "article", id };
}

/** querySelector / closest 中用到的部分（单元测试用最小实现）。 */
export type ElementLike = {
  querySelectorAll(selector: string): ArrayLike<ElementLike>;
  querySelector(selector: string): ElementLike | null;
  closest(selector: string): ElementLike | null;
  getAttribute(name: string): string | null;
};

export type ArticlePosts = {
  /** 这条帖子（转发时是原帖）的 ID；找不到为 null。 */
  main: string | null;
  /** 这条帖子的操作栏；找不到为 null（不显示按钮）。 */
  actionBar: ElementLike | null;
  /** 引用卡片；没有为 null。 */
  quoteCard: ElementLike | null;
};

/** 在帖子卡片（article）中找帖子 ID、操作栏与引用卡片。 */
export function findArticlePosts(article: ElementLike): ArticlePosts {
  const inArticle = (el: ElementLike): boolean => el.closest(ARTICLE_SELECTOR) === article;
  let actionBar: ElementLike | null = null;
  const bars = Array.from(article.querySelectorAll(ACTION_BAR_SELECTOR)).filter((bar) => inArticle(bar) && bar.querySelector(REPLY_SELECTOR) !== null);
  let quoteCard: ElementLike | null = null;
  for (const card of Array.from(article.querySelectorAll(QUOTE_CARD_SELECTOR))) {
    if (!inArticle(card) || !QUOTE_CARD_MARKERS.some((m) => card.querySelector(m) !== null)) continue;
    // 含操作栏的不是卡片（是整条帖子的外层）。
    if (bars.some((bar) => bar.closest(QUOTE_CARD_SELECTOR) === card)) continue;
    quoteCard = card;
    break;
  }
  const inCard = (el: ElementLike): boolean => quoteCard !== null && el.closest(QUOTE_CARD_SELECTOR) === quoteCard;
  actionBar = bars.find((bar) => !inCard(bar)) ?? null;
  let main: string | null = null;
  for (const link of Array.from(article.querySelectorAll('a[href*="/status/"]'))) {
    if (!inArticle(link) || inCard(link) || link.querySelector("time") === null) continue;
    const id = statusIdFromHref(link.getAttribute("href"));
    if (id !== null) {
      main = id;
      break;
    }
  }
  return { main, actionBar, quoteCard };
}

/** 长文页面（/article/）的操作栏：第一条不属于任何帖子卡片的；没有时为 null。 */
export function findReadingBar(root: Pick<ElementLike, "querySelectorAll">): ElementLike | null {
  return Array.from(root.querySelectorAll(ACTION_BAR_SELECTOR)).find((bar) => bar.querySelector(REPLY_SELECTOR) !== null && bar.closest(ARTICLE_SELECTOR) === null) ?? null;
}

/** 只响应用户真实的点击：网页脚本合成的事件 isTrusted 为 false，忽略。 */
export function trustedOnly<E extends { isTrusted: boolean }>(handler: (event: E) => void): (event: E) => void {
  return (event) => {
    if (event.isTrusted) handler(event);
  };
}

export type ButtonAction = "save" | "download" | "save_thread";
export type ButtonClick = { action: ButtonAction; post_id: string };

/** 一组按钮（一条帖子或一张引用卡片）。 */
export type Controls = {
  post_id: string;
  kind: "main" | "quote";
  /** 状态文字；为空时在同一个位置显示提示。 */
  setStatus(text: string): void;
  /** 回显：按钮的文字见 saveButton；有视频或 GIF 没下载时出现下载按钮；整串按钮见 threadButton；有译文、有备注时旁边显示小标记（引用卡片不显示）。 */
  setMarks(marks: Marks): void;
  /** 这个网页读到的长文、串推或网址变了：按钮与提示跟着变。 */
  refresh(): void;
  readonly connected: boolean;
};

const STYLE = `
  :host { all: initial; display: block; }
  .box { font: 13px/1.5 system-ui, sans-serif; color: inherit; margin: 4px 0; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  button { font: 12px system-ui, sans-serif; cursor: pointer; border: 1px solid #8899a6; border-radius: 9999px; background: transparent; color: #1d9bf0; padding: 1px 8px; }
  button.saved { color: #00ba7c; border-color: #00ba7c; }
  .marks { display: contents; }
  .mark { font-size: 11px; color: #71767b; border: 1px solid #cfd9de; border-radius: 4px; padding: 0 4px; }
  .status { font-size: 12px; color: #71767b; }
`;

function stopAll(host: HTMLElement): void {
  // 点击注入的按钮不能触发 X 的“打开帖子”等处理。
  for (const type of ["click", "mousedown", "mouseup", "pointerdown", "pointerup", "touchstart", "keydown"]) {
    host.addEventListener(type, (event) => event.stopPropagation());
  }
}

/** 按设置，这一组里有没有要显示的内容；没有就不挂。引用卡片不单独显示标记。 */
export function showsAny(kind: "main" | "quote", s: PageSettings): boolean {
  return s.show_save_button || (kind === "main" && s.show_marks);
}

/** 下载按钮的文字：已存、有视频没下载时“下载视频”，只有 GIF 没下载时“下载 GIF”；其他情况没有这个按钮，为 null。 */
export function downloadLabel(m: Marks): string | null {
  if (!m.saved) return null;
  return m.video_missing ? "下载视频" : m.gif_missing ? "下载 GIF" : null;
}

const LABELS = {
  main: { save: "存素材", saved: "已存素材" },
  quote: { save: "存引用帖", saved: "已存引用帖" },
};
const SUMMARY_LABEL = "已存摘要";
const THREAD_LABELS = { partial: "已存部分", saved: "已存整串" };
const WHERE = "存到自己电脑的文件夹里，与 X 的书签无关";
const TITLES = {
  main: `XPie：把这条帖子的原文、图片、GIF 和 X 给出的中文译文${WHERE}`,
  quote: `XPie：把被引用的这条帖子的原文、图片、GIF 和 X 给出的中文译文${WHERE}`,
  saved: `XPie：已${WHERE}。再点一次会补上译文，并重新下载失败的图片和 GIF`,
  full: `XPie：把这篇长文的正文和插图${WHERE}。之前只存了标题、摘要和封面`,
  summary: `XPie：这篇长文的标题、摘要和封面已${WHERE}。打开长文后，可以再存全文和插图`,
  opened: `XPie：这篇长文的标题、摘要和封面已${WHERE}。这个网页还没有读到全文，读到后可以再存全文和插图`,
  thread: `XPie：把作者连续回复自己的这一串存成一条素材，${WHERE}`,
  thread_partial: `XPie：这一串的一部分已${WHERE}，可能不完整`,
  thread_saved: `XPie：这一串已${WHERE}。作者又续写时，打开这条帖子再点一次会补上`,
  thread_rest: `XPie：把这一串还没有存的几条补在后面，${WHERE}`,
  download: `XPie：下载这条帖子中还没有下载的媒体，${WHERE}`,
};

/** 这个网页现在知道的长文内容：只见过摘要；正开着这篇长文，却还没有读到全文；有全文。不是长文或没见过为 null。 */
export type ArticleState = "summary" | "opened" | "full" | null;
/**
 * 串推。list：不在这一串的详情页；unread：在详情页，还没有读到至少两条；
 * more、complete：在详情页，后面还有没加载的，或已经加载完。
 */
export type ThreadState = "list" | "unread" | "more" | "complete";
/** thread：整串按钮，null 为没有。 */
export type SaveButtonView = { label: string; saved: boolean; title: string; hint: string | null; thread: { label: string; title: string } | null };

const isLoaded = (thread: ThreadState): boolean => thread === "more" || thread === "complete";

/** 整串按钮：只在详情页、读到至少两条之后有；已经存齐的没有。 */
function threadButton(marks: Marks | null, thread: ThreadState): SaveButtonView["thread"] {
  if (!isLoaded(thread)) return null;
  if (marks?.saved !== true || marks.thread_saved !== true) return { label: "存整串", title: TITLES.thread };
  return marks.thread_partial === true ? { label: "补全整串", title: TITLES.thread_rest } : null;
}

function threadHint(marks: Marks | null, thread: ThreadState): string | null {
  if (marks?.saved !== true || marks.thread_saved !== true) return thread === "more" ? "这一串还没有全部显示：点串尾的“显示回复”，再存整串" : null;
  if (marks.thread_partial !== true) return null;
  if (thread === "list") return "打开这条帖子，可以补全整串";
  if (thread === "unread") return "还没有读到这一串；一直这样请刷新页面";
  return thread === "more" ? "点串尾的“显示回复”，再点“补全整串”" : "之前没有存齐";
}

/** “存素材”按钮的文字、是否用“已存”的绿色、悬停说明，没有状态文字时旁边的提示，以及整串按钮。 */
export function saveButton(kind: "main" | "quote", marks: Marks | null, article: ArticleState, thread: ThreadState = "list"): SaveButtonView {
  const own = ownButton(kind, marks, article);
  return { ...own, hint: own.hint ?? threadHint(marks, thread), thread: threadButton(marks, thread) };
}

/** 主按钮。长文只存了摘要时先说长文的：全文存好之后再说整串的。 */
function ownButton(kind: "main" | "quote", marks: Marks | null, article: ArticleState): Omit<SaveButtonView, "thread"> {
  if (marks === null || !marks.saved) return { label: LABELS[kind].save, saved: false, title: TITLES[kind], hint: null };
  if (!marks.article_partial) {
    if (marks.thread_partial === true) return { label: THREAD_LABELS.partial, saved: false, title: TITLES.thread_partial, hint: null };
    if (marks.thread_saved === true) return { label: THREAD_LABELS.saved, saved: true, title: TITLES.thread_saved, hint: null };
    return { label: LABELS[kind].saved, saved: true, title: TITLES.saved, hint: null };
  }
  if (article === "full") return { label: "存全文", saved: false, title: TITLES.full, hint: "之前只存了摘要" };
  return {
    label: SUMMARY_LABEL,
    saved: false,
    title: article === "opened" ? TITLES.opened : TITLES.summary,
    hint: article === "opened" ? "还没有读到全文；一直这样请刷新页面" : "打开长文，可以存全文",
  };
}

function createControls(doc: Document, postId: string, kind: "main" | "quote", settings: PageSettings, article: () => ArticleState, thread: () => ThreadState, onClick: (click: ButtonClick) => void): { host: HTMLElement; controls: Controls } {
  const host = doc.createElement("div");
  host.setAttribute(HOST_ATTRIBUTE, kind);
  stopAll(host);
  const shadow = host.attachShadow({ mode: SHADOW_MODE });
  const style = doc.createElement("style");
  style.textContent = STYLE;
  const box = doc.createElement("div");
  box.className = "box";
  const row = doc.createElement("div");
  row.className = "row";
  /** 存过整串后，在详情页点主按钮等于点整串按钮：作者又续写时这样补上。 */
  const actionOf = (action: ButtonAction): ButtonAction => (action === "save" && current?.thread_saved === true && isLoaded(thread()) ? "save_thread" : action);
  const make = (action: ButtonAction, label: string, title: string): HTMLButtonElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.title = title;
    button.setAttribute("data-xpie-action", action);
    if (kind === "quote") button.setAttribute("data-xpie-quote", "true");
    button.addEventListener(
      "click",
      trustedOnly(() => onClick({ action: actionOf(action), post_id: postId })),
    );
    return button;
  };
  const logo = createLogo(doc);
  const save = settings.show_save_button ? make("save", LABELS[kind].save, TITLES[kind]) : null;
  let download: HTMLButtonElement | null = null;
  let whole: HTMLButtonElement | null = null;
  const marks = doc.createElement("span");
  marks.className = "marks";
  const status = doc.createElement("span");
  status.className = "status";
  let current: Marks | null = null;
  let statusText = "";
  if (save !== null) row.append(save);
  row.append(marks, status);
  /** 标识在最前面；只有标记时也有，什么都没有时不显示。 */
  const placeLogo = (): void => {
    if (save !== null || marks.childElementCount > 0 || status.textContent !== "") row.prepend(logo);
    else logo.remove();
  };
  /** 按钮与旁边的一句话：有状态文字时显示状态文字，没有时显示提示；整串没有存齐时两样都显示；没有按钮时不提示。 */
  const renderSave = (): void => {
    const view = save === null ? null : saveButton(kind, current, article(), thread());
    if (save !== null && view !== null) {
      save.textContent = view.label;
      save.classList.toggle("saved", view.saved);
      save.title = view.title;
      if (view.thread === null) {
        whole?.remove();
        whole = null;
      } else {
        if (whole === null) {
          whole = make("save_thread", view.thread.label, view.thread.title);
          marks.before(whole);
        }
        whole.textContent = view.thread.label;
        whole.title = view.thread.title;
      }
    }
    const hint = view?.hint ?? "";
    status.textContent = current?.thread_partial === true ? [statusText, hint].filter((s) => s !== "").join(" · ") : statusText || hint;
    placeLogo();
  };
  renderSave();
  box.append(row);
  shadow.append(style, box);
  return {
    host,
    controls: {
      post_id: postId,
      kind,
      setStatus: (text) => {
        statusText = text;
        renderSave();
      },
      refresh: renderSave,
      setMarks: (m) => {
        current = m;
        if (save !== null) {
          // 不需要时下载按钮不在页面上（不只是隐藏）。
          const label = downloadLabel(m);
          if (label === null) {
            download?.remove();
            download = null;
          } else {
            if (download === null) {
              download = make("download", label, TITLES.download);
              save.after(download);
            }
            download.textContent = label;
          }
        }
        const badges: HTMLElement[] = [];
        const badge = (label: string, title: string): void => {
          const span = doc.createElement("span");
          span.className = "mark";
          span.textContent = label;
          span.title = title;
          badges.push(span);
        };
        if (kind === "main" && settings.show_marks) {
          if (m.saved && save === null) badge(...savedBadge(m));
          if (m.translated) badge("译", "XPie：这条素材已有译文");
          if (m.noted) badge("注", "XPie：这条素材有备注");
        }
        marks.replaceChildren(...badges);
        renderSave();
      },
      get connected() {
        return host.isConnected;
      },
    },
  };
}

/** 没有按钮时的“已存”标记：文字与悬停说明。 */
function savedBadge(m: Marks): [string, string] {
  if (m.article_partial) return [SUMMARY_LABEL, TITLES.summary];
  if (m.thread_partial === true) return [THREAD_LABELS.partial, TITLES.thread_partial];
  return [m.thread_saved === true ? THREAD_LABELS.saved : LABELS.main.saved, `XPie：已${WHERE}`];
}

export type PostButtonsDeps = {
  /** 网页使用的设置；还没读到时为 null，先不挂按钮，免得关掉的按钮闪一下。变化后调用 refresh()。 */
  settings(): PageSettings | null;
  /** 内容脚本内存中这条帖子是否带媒体（引用卡片带媒体才有按钮）；不知道（还没解析到）时为 false。 */
  hasMedia(postId: string): boolean;
  /** 被动解析的数据中这条帖子引用的帖子 ID；不知道或没有时为 null。 */
  quotedPost(postId: string): string | null;
  /** 帖子 ID 或长文 ID → 长文所在的帖子与嵌入的帖子；没有解析到时为 null。 */
  articlePost(id: string): ArticlePost | null;
  /** 这个网页读到的这条长文是只有摘要还是有全文；不是长文或没有见过为 null。 */
  articleText(postId: string): "summary" | "full" | null;
  /** 这条帖子所在会话的第一条的 ID；没有见过为 null。 */
  conversationOf(postId: string): string | null;
  /** 这条帖子是一串的第一条、且这个网页读到了至少两条时：后面还有没有；其他情况为 null。 */
  threadText(postId: string): "more" | "complete" | null;
  onClick(click: ButtonClick, controls: Controls): void;
  /** 新挂上一组按钮时（用来显示这条帖子已有的状态与标记）。 */
  onMount?(controls: Controls): void;
};

/**
 * 为页面上每条帖子挂上按钮，并持续跟随 X 加载的新帖子。返回 refresh()：新解析到帖子后调用，补上引用卡片的按钮，并更新已挂按钮的文字（读到全文后变成“存全文”）。
 */
export function mountPostButtons(doc: Document, deps: PostButtonsDeps): { scan(): void; refresh(): void } {
  type Mounted = { main: string | null; quote: string | null; settings: PageSettings; bar: Element | null; mainHost: HTMLElement | null; hosts: HTMLElement[]; controls: Controls[] };
  /** article → 已挂的按钮（X 会复用 article 元素，帖子 ID 变了就重挂）。 */
  const mounted = new WeakMap<Element, Mounted>();
  /** 长文页面上的主按钮。 */
  let reading: Mounted | null = null;
  /** 网址对应的帖子：正开着的就是它。每次扫描时更新。 */
  let opened: string | null = null;
  const articleState = (postId: string): ArticleState => {
    const text = deps.articleText(postId);
    return text !== "full" && postId === opened ? "opened" : text;
  };

  /** 详情页所在会话的第一条；不在详情页时为 null。每次扫描时更新。页面下方可能有别的串推的开头，它们不算。 */
  let head: string | null = null;
  const threadState = (postId: string, kind: "main" | "quote"): ThreadState => (kind === "main" && postId === head ? (deps.threadText(postId) ?? "unread") : "list");

  /** 让一处的按钮与要显示的一致，返回新的记录。没有变化时不动；只是操作栏换了时把原来的按钮移过去。 */
  const sync = (old: Mounted | undefined | null, main: string | null, bar: Element | null, quote: string | null, card: Element | null, settings: PageSettings): Mounted => {
    if (old && old.main === main && old.quote === quote && old.settings === settings && old.hosts.every((h) => h.isConnected)) {
      if (bar !== null && old.bar !== bar && old.mainHost !== null) bar.after(old.mainHost);
      old.bar = bar;
      for (const c of old.controls) c.refresh();
      return old;
    }
    for (const h of old?.hosts ?? []) h.remove();
    const entry: Mounted = { main, quote, settings, bar, mainHost: null, hosts: [], controls: [] };
    const attach = (postId: string, kind: "main" | "quote", after: Element): HTMLElement | null => {
      if (!showsAny(kind, settings)) return null;
      const { host, controls } = createControls(doc, postId, kind, settings, () => articleState(postId), () => threadState(postId, kind), (click) => deps.onClick(click, controls));
      after.after(host);
      entry.hosts.push(host);
      entry.controls.push(controls);
      deps.onMount?.(controls);
      return host;
    };
    if (main !== null && bar !== null) entry.mainHost = attach(main, "main", bar);
    if (quote !== null && card !== null) attach(quote, "quote", card);
    return entry;
  };

  const mountArticle = (article: Element, settings: PageSettings, hidden: (postId: string) => boolean): void => {
    const posts = findArticlePosts(article as unknown as ElementLike);
    // 在另一条帖子里面的是长文中嵌入的帖子：它的数据不在缓存中，点了也存不了。
    const nested = article.parentElement?.closest(ARTICLE_SELECTOR) != null;
    const main = posts.actionBar !== null && posts.main !== null && !nested && !hidden(posts.main) ? posts.main : null;
    const quotedId = main !== null && posts.quoteCard !== null ? deps.quotedPost(main) : null;
    const quote = quotedId !== null && deps.hasMedia(quotedId) ? quotedId : null;
    const old = mounted.get(article);
    if (old === undefined && main === null) return;
    mounted.set(article, sync(old, main, posts.actionBar as unknown as Element | null, quote, posts.quoteCard as unknown as Element | null, settings));
  };

  const scan = (): void => {
    const settings = deps.settings();
    if (settings === null) return;
    // 每次都看现在的网址：站内切换页面时不会重新加载。
    const page = pageIdOf(doc.location.pathname);
    const current = page === null ? null : deps.articlePost(page.id);
    opened = current?.post_id ?? (page?.kind === "status" ? page.id : null);
    head = page?.kind === "status" ? (deps.conversationOf(page.id) ?? page.id) : null;
    const bar = page?.kind === "article" && current !== null ? (findReadingBar(doc as unknown as ElementLike) as unknown as Element | null) : null;
    if (bar !== null || reading !== null) reading = sync(reading, bar === null ? null : current!.post_id, bar, null, null, settings);
    if (bar === null) reading = null;
    const hidden = (postId: string): boolean => {
      if (page?.kind !== "article") return current?.embedded?.has(postId) === true;
      // 长文页面：还不知道嵌入了哪些帖子时都不显示；这条帖子自己的按钮已经挂在操作栏后面。
      return current === null || current.embedded === null || current.embedded.has(postId) || (bar !== null && postId === current.post_id);
    };
    for (const article of Array.from(doc.querySelectorAll(ARTICLE_SELECTOR))) mountArticle(article, settings, hidden);
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = (): void => {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      scan();
    }, 300);
  };
  const start = (): void => {
    scan();
    doc.defaultView?.navigation?.addEventListener("currententrychange", schedule);
    new MutationObserver((records) => {
      // 只是自己挂上的元素变化时不必重扫。
      if (records.every((r) => [...r.addedNodes, ...r.removedNodes].every((n) => (n as Element).hasAttribute?.(HOST_ATTRIBUTE)))) return;
      schedule();
    }).observe(doc.documentElement, { childList: true, subtree: true });
  };
  if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
  return { scan, refresh: scan };
}

/** 按帖子 ID 找到页面上所有显示这条帖子的按钮组（同一条帖子可能出现多次）。 */
export function createControlsRegistry() {
  const byPost = new Map<string, Set<Controls>>();
  return {
    add(controls: Controls): void {
      const set = byPost.get(controls.post_id) ?? new Set();
      set.add(controls);
      byPost.set(controls.post_id, set);
    },
    each(postId: string, fn: (controls: Controls) => void): void {
      const set = byPost.get(postId);
      if (set === undefined) return;
      for (const c of [...set]) {
        if (!c.connected) set.delete(c);
        else fn(c);
      }
    },
  };
}
