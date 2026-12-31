// 素材页的列表与媒体墙：搜索、筛选、虚拟滚动。
// 只生成可见范围附近的条目，离开的回收；索引变化时只换掉变化的那几条。

import { language } from "../i18n/index.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";
import type { MaterialIndex } from "../workspace/material_index.ts";
import { byId, createListRenderer, el, showText } from "./dom.ts";
import { renderCard, renderCell, typeLabel, type Rendered } from "./material_list.ts";
import { queryMaterials, tagCounts, type MaterialQuery } from "./material_query.ts";
import type { ThumbLoader } from "./media_urls.ts";
import { live, t } from "./text.ts";
import { offsetOf, windowOf } from "./virtual_window.ts";

/** 可见范围上下各多生成多高（像素）；最多生成多少行。 */
const OVERSCAN = 800;
const MAX_ROWS = { list: 60, wall: 30 };
/** 没量过的行高（像素）。 */
const GUESS = { list: 100, wall: 102 };
/** 停止输入多久后搜索（毫秒）。 */
const SEARCH_WAIT_MS = 200;
/** 标签先显示几个；展开后最多几个（更多的用搜索）。 */
const [TAGS_FEW, TAGS_MANY] = [8, 200];

const EMPTY: MaterialQuery = { text: "", tags: [], media: null, author_id: null };
type Cell = { key: string; entry: MaterialEntry; /** 媒体墙：第几个媒体。 */ media: number };

export function mountMaterialBrowser(doc: Document, win: Window & typeof globalThis, options: { pane: HTMLElement; thumbs: ThumbLoader; open(postId: string): void; onView(view: "list" | "wall"): void }) {
  const list = byId(doc, "mat-list");
  const more = byId(doc, "mat-more");
  const search = byId<HTMLInputElement>(doc, "mat-search");
  const tagBox = byId(doc, "mat-tags");
  const viewButtons = { list: byId(doc, "mat-view-list"), wall: byId(doc, "mat-view-wall") };
  const mediaButtons = Array.from(doc.querySelectorAll<HTMLElement>("[data-xpie-media-filter]"));
  live(search, () => (search.placeholder = t("searchPlaceholder")));

  let index: MaterialIndex | null = null;
  /** 列表与标签的顺序是按哪种语言生成的。 */
  let shownIn = language();
  let query: MaterialQuery = EMPTY;
  let view: "list" | "wall" = "list";
  let counts: ReturnType<typeof tagCounts> = [];
  let tagsOpen = false;
  let cells: Cell[] = [];
  let found = 0;
  let currentId: string | null = null;
  const nodes = new Map<string, { entry: MaterialEntry; node: HTMLElement }>();

  // —— 虚拟滚动 ——
  /** 列表：每条量过的高度（按 key）；宽度变了就作废。媒体墙：一行的高度（含行间距）与列数。 */
  const heights = new Map<string, number>();
  let average = GUESS.list;
  let rowHeight = GUESS.wall;
  let columns = 1;
  let width = -1;
  const spacer = (): HTMLElement => {
    const node = el(doc, "li", "spacer");
    node.setAttribute("aria-hidden", "true");
    return node;
  };
  const top = spacer();
  const bottom = spacer();
  list.append(top, bottom);
  const rows = (): number => (view === "list" ? cells.length : Math.ceil(cells.length / columns));
  const heightOf = (row: number): number => (view === "list" ? (heights.get(cells[row]!.key) ?? average) : rowHeight);
  /** getBoundingClientRect 是屏幕像素，scrollTop、style.height 是放大前的：前者要除以它。Chromium 128 之前没有这个属性，那时前者也是放大前的，按 1 处理。 */
  const scale = (): number => list.currentCSSZoom ?? 1;
  /** 列表第一行的顶部在 pane 内容中的位置。 */
  const listTop = (): number => (list.getBoundingClientRect().top - options.pane.getBoundingClientRect().top) / scale() + options.pane.scrollTop;
  const gap = (): number => (view === "wall" ? parseFloat(win.getComputedStyle(list).rowGap) || 0 : 0);
  function measureColumns(): void {
    const now = list.clientWidth;
    if (now === width) return;
    width = now;
    heights.clear();
    columns = view === "list" ? 1 : Math.max(1, win.getComputedStyle(list).gridTemplateColumns.split(" ").filter((x) => x !== "").length);
  }
  /** 量一下生成了的条目；返回有没有和原来的估计不同。 */
  function measure(): boolean {
    let changed = false;
    const zoom = scale();
    if (view === "list") {
      let sum = 0;
      let count = 0;
      for (const [key, { node }] of nodes) {
        const h = node.getBoundingClientRect().height / zoom;
        if (h <= 0) continue;
        if (heights.get(key) !== h) changed = true;
        heights.set(key, h);
        sum += h;
        count += 1;
      }
      if (count > 0) average = (average + sum / count) / 2;
    } else {
      const first = nodes.values().next().value;
      const h = first === undefined ? 0 : first.node.getBoundingClientRect().height / zoom;
      if (h > 0 && Math.abs(h + gap() - rowHeight) > 0.5) {
        rowHeight = h + gap();
        changed = true;
      }
    }
    return changed;
  }

  const buttonOf = (node: HTMLElement): HTMLElement => node.firstElementChild as HTMLElement;
  const mark = (node: HTMLElement, postId: string): void => {
    if (postId === currentId) buttonOf(node).setAttribute("aria-current", "true");
    else buttonOf(node).removeAttribute("aria-current");
  };
  const drop = (key: string): void => {
    const { node } = nodes.get(key)!;
    options.thumbs.remove(node);
    node.remove();
    nodes.delete(key);
  };
  const dropAll = (): void => {
    options.thumbs.reset();
    for (const { node } of nodes.values()) node.remove();
    nodes.clear();
  };

  /** 按滚动位置算出要生成的行，让页面中的条目与之一致；没有变化的条目不动。 */
  function paint(again = true): void {
    // 素材页没有显示时量不出位置：保持原样。
    if (list.offsetParent === null && nodes.size > 0) return;
    measureColumns();
    const pane = options.pane;
    const y = pane.scrollTop - listTop();
    const w = windowOf(rows(), heightOf, y, y + pane.clientHeight, OVERSCAN, MAX_ROWS[view]);
    const g = gap();
    top.style.height = `${Math.max(0, w.before - g)}px`;
    top.hidden = w.before === 0;
    bottom.style.height = `${Math.max(0, w.after - g)}px`;
    bottom.hidden = w.after === 0;
    const shown = view === "list" ? cells.slice(w.start, w.end) : cells.slice(w.start * columns, w.end * columns);
    const wanted = new Map(shown.map((c) => [c.key, c.entry]));
    const focused = doc.activeElement;
    let refocus: string | null = null;
    for (const [key, { entry, node }] of [...nodes]) {
      if (wanted.get(key) === entry) continue;
      if (node.contains(focused)) refocus = key;
      drop(key);
    }
    let at = top.nextElementSibling;
    for (const { key, entry, media } of shown) {
      let node = nodes.get(key)?.node;
      if (node === undefined) {
        const made: Rendered = view === "list" ? renderCard(doc, entry) : renderCell(doc, entry, media);
        node = made.node;
        nodes.set(key, { entry, node });
        if (made.thumb !== null) options.thumbs.add(node, made.thumb.element, made.thumb.file);
        mark(node, entry.post_id);
      }
      if (node === at) at = at.nextElementSibling;
      else list.insertBefore(node, at);
    }
    if (refocus !== null) {
      const node = nodes.get(refocus)?.node;
      if (node !== undefined) buttonOf(node).focus({ preventScroll: true });
    }
    more.hidden = true;
    // 量出的高度与估计不同：占位要跟着改（只再算一次）。
    if (measure() && again) paint(false);
  }
  let scheduled = false;
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    win.requestAnimationFrame(() => {
      scheduled = false;
      paint();
    });
  };
  options.pane.addEventListener("scroll", schedule, { passive: true });
  const resized = new win.ResizeObserver(schedule);
  resized.observe(list);
  // 缩小后能看到的更多，列表的宽度却可能没变（宽布局中有上限）。
  resized.observe(options.pane);
  // Tab 走到边上的一条时，浏览器把它滚进视野；接着补上它后面的条目。
  list.addEventListener("focusin", schedule);

  const renderTags = createListRenderer<{ shown: Array<{ tag: string; count: number; on: boolean }>; rest: number; open: boolean }>(tagBox, ({ shown, rest, open }) => {
    const chips = shown.map(({ tag, count, on }) => {
      const chip = el(doc, "button", "chip", tag);
      chip.setAttribute("type", "button");
      chip.setAttribute("aria-pressed", String(on));
      chip.dataset.tag = tag;
      chip.append(el(doc, "span", "chip-count", String(count)));
      return chip;
    });
    if (rest > 0 || open) {
      const toggle = el(doc, "button", "chip more", open ? t("tagsLess") : t("tagsMore", rest));
      toggle.setAttribute("type", "button");
      toggle.setAttribute("aria-expanded", String(open));
      chips.push(toggle);
    }
    return chips;
  });

  function paintTools(): void {
    const max = tagsOpen ? TAGS_MANY : TAGS_FEW;
    const selected = new Set(query.tags);
    const top = counts.slice(0, max);
    const listed = new Set(top.map((c) => c.tag));
    // 选中的总要显示，才能取消。
    const extra = query.tags.filter((tag) => !listed.has(tag)).map((tag) => ({ tag, count: counts.find((c) => c.tag === tag)?.count ?? 0 }));
    const active = doc.activeElement;
    const focused = tagBox.contains(active) ? ((active as HTMLElement).dataset.tag ?? "") : null;
    renderTags({ shown: [...extra, ...top].map((c) => ({ ...c, on: selected.has(c.tag) })), rest: Math.max(0, counts.length - TAGS_FEW), open: tagsOpen });
    // 重新生成后焦点还在原来的标签上。
    if (focused !== null && !tagBox.contains(doc.activeElement)) {
      const chips = Array.from(tagBox.children) as HTMLElement[];
      (chips.find((c) => (c.dataset.tag ?? "") === focused) ?? chips[0])?.focus({ preventScroll: true });
    }
    tagBox.hidden = tagBox.childElementCount === 0;

    for (const button of mediaButtons) button.setAttribute("aria-pressed", String(button.dataset.xpieMediaFilter === query.media));
    for (const name of ["list", "wall"] as const) viewButtons[name].setAttribute("aria-pressed", String(name === view));
    list.className = `plain ${view === "list" ? "mat-list" : "mat-wall"}`;

    const filtered = query.text.trim() !== "" || query.tags.length > 0 || query.media !== null;
    byId(doc, "mat-result").hidden = !filtered;
    const text = t("found", found);
    const line = byId(doc, "mat-found");
    if (line.textContent !== text) line.textContent = text;
    const nothing = index === null || cells.length > 0 ? "" : index.materials.length === 0 ? t("materialsEmpty") : filtered ? t("noResults") : t("noMedia");
    showText(byId(doc, "mat-empty"), nothing);
  }

  function refresh(reset: boolean): void {
    const matched = index === null ? [] : queryMaterials(index.materials, query);
    if (view === "list") {
      cells = matched.map((entry) => ({ key: entry.post_id, entry, media: 0 }));
      found = matched.length;
    } else {
      cells = matched.flatMap((entry) => entry.media.flatMap((m, i) => (query.media === null || m.type === query.media ? [{ key: `${entry.post_id}#${i}`, entry, media: i }] : [])));
      found = matched.filter((entry) => entry.media.length > 0).length;
    }
    if (reset) options.pane.scrollTop = 0;
    paintTools();
    paint();
  }

  const setQuery = (patch: Partial<MaterialQuery>): void => {
    query = { ...query, ...patch };
    refresh(true);
  };

  // —— 搜索：停顿后执行；输入法组字期间不搜索 ——
  let timer = 0;
  const later = (): void => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      if (search.value !== query.text) setQuery({ text: search.value });
    }, SEARCH_WAIT_MS);
  };
  search.addEventListener("compositionstart", () => win.clearTimeout(timer));
  search.addEventListener("compositionend", later);
  search.addEventListener("input", (event) => {
    if (!(event as InputEvent).isComposing) later();
  });

  tagBox.addEventListener("click", (event) => {
    const chip = (event.target as Element).closest<HTMLElement>("button");
    if (chip === null) return;
    const { tag } = chip.dataset;
    if (tag === undefined) {
      tagsOpen = !tagsOpen;
      paintTools();
    } else setQuery({ tags: query.tags.includes(tag) ? query.tags.filter((x) => x !== tag) : [...query.tags, tag] });
  });
  for (const button of mediaButtons) {
    const type = button.dataset.xpieMediaFilter as NonNullable<MaterialQuery["media"]>;
    live(button, () => (button.textContent = typeLabel(type)));
    button.addEventListener("click", () => setQuery({ media: query.media === type ? null : type }));
  }
  const setView = (next: "list" | "wall"): void => {
    if (next === view) return;
    dropAll();
    view = next;
    width = -1;
    options.onView(view);
    refresh(true);
  };
  viewButtons.list.addEventListener("click", () => setView("list"));
  viewButtons.wall.addEventListener("click", () => setView("wall"));
  byId(doc, "mat-clear").addEventListener("click", () => {
    win.clearTimeout(timer);
    search.value = "";
    setQuery(EMPTY);
    search.focus({ preventScroll: true });
  });
  list.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-xpie-material]")?.dataset.xpieMaterial;
    if (id !== undefined) options.open(id);
  });

  const nodeOf = (postId: string): HTMLElement | null => {
    for (const { entry, node } of nodes.values()) if (entry.post_id === postId) return buttonOf(node);
    return null;
  };

  return {
    /** 索引或语言换了才重新筛选。 */
    setIndex(next: MaterialIndex | null): void {
      if (next === index && shownIn === language()) return;
      if (shownIn !== language()) dropAll();
      shownIn = language();
      index = next;
      counts = next === null ? [] : tagCounts(next.materials);
      refresh(false);
    },
    tags: (): readonly string[] => counts.map((c) => c.tag),
    /** 标出正在看的一条。 */
    setCurrent(postId: string | null): void {
      currentId = postId;
      for (const { entry, node } of nodes.values()) mark(node, entry.post_id);
    },
    nodeOf,
    /** 这一条现在没有生成时，先滚过去再生成（返回、宽布局打开时用）。 */
    reveal(postId: string): HTMLElement | null {
      const found = nodeOf(postId);
      if (found !== null) return found;
      const at = cells.findIndex((c) => c.entry.post_id === postId);
      if (at < 0) return null;
      const row = view === "list" ? at : Math.floor(at / columns);
      options.pane.scrollTop = listTop() + offsetOf(row, heightOf) - options.pane.clientHeight / 3;
      paint();
      return nodeOf(postId);
    },
  };
}
