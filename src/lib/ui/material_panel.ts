// 素材页：把列表（material_browser.ts）与详情（material_detail.ts）接到 host.state 上。
// 状态变化很频繁（如下载进度）：索引没有变时只更新进度，不重新筛选。

import type { MaterialEntry } from "../workspace/material_scan.ts";
import type { ManagerHost } from "./manager_host.ts";
import { byId, createListRenderer, el } from "./dom.ts";
import { mountMaterialBrowser } from "./material_browser.ts";
import { openDetail, type MaterialDetail } from "./material_detail.ts";
import { renderIncomplete } from "./material_list.ts";
import { createThumbLoader } from "./media_urls.ts";
import type { WideLayout } from "./panel_zoom.ts";
import { t } from "./text.ts";

export function mountMaterialPanel(doc: Document, win: Window & typeof globalThis, manager: ManagerHost, options: { wide: WideLayout; openUser(author: MaterialEntry["author"]): void }): { render(): void; open(id: string): void } {
  const { host } = manager;
  const { wide } = options;
  const page = byId(doc, "mat");
  const box = byId(doc, "mat-detail");
  const status = byId(doc, "mat-progress");
  const pane = page.closest<HTMLElement>(".pane")!;
  const thumbs = createThumbLoader(win, pane, host);
  let detail: MaterialDetail | null = null;
  /** 最近一次打开、返回的标记：保存备注时用户又点了别的，以最后一次为准。 */
  let turn = 0;
  let workspace: string | null = null;
  let granted = false;

  const browser = mountMaterialBrowser(doc, win, { pane, thumbs, open: (id) => manager.run(() => open(id)), onView: (view) => page.classList.toggle("wall", view === "wall") });
  const find = (id: string) => host.state.materials.index?.materials.find((m) => m.post_id === id) ?? null;

  function close(): void {
    detail?.close();
    detail = null;
    page.classList.remove("has-detail");
    browser.setCurrent(null);
  }

  /** 离开正在看的一条之前先保存标签与备注；没有保存成功时留在原处。 */
  async function leave(): Promise<boolean> {
    const mine = ++turn;
    return (detail === null || (await detail.flush())) && mine === turn;
  }

  async function open(id: string): Promise<void> {
    if (detail?.id === id || !(await leave())) return;
    const entry = find(id);
    if (entry === null) return;
    detail?.close();
    detail = openDetail(doc, win, box, entry, {
      host,
      wide,
      tags: browser.tags,
      run: manager.run,
      onBack: () => manager.run(back),
      onAuthor: options.openUser,
      onDeleted: close,
    });
    page.classList.add("has-detail");
    browser.setCurrent(id);
    // 媒体墙让出右侧后会重新排列。
    if (wide.matches) browser.reveal(id)?.scrollIntoView({ block: "nearest" });
    detail.focus();
  }

  async function back(): Promise<void> {
    if (detail === null || !(await leave())) return;
    const { id } = detail;
    close();
    browser.reveal(id)?.focus({ preventScroll: true });
  }

  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || detail === null) return;
    // 对话框、大图自己处理 Esc；搜索框的 Esc 是清空；素材页没有显示时不管。
    if (doc.querySelector("dialog[open]") !== null || event.target === byId(doc, "mat-search") || page.closest<HTMLElement>("[data-xpie-view]")!.hidden) return;
    event.preventDefault();
    manager.run(back);
  });

  // 顶部一行与横条的高度会变：详情、搜索框接在它下面。
  const top = byId(doc, "top");
  new win.ResizeObserver(() => doc.documentElement.style.setProperty("--top-h", `${top.offsetHeight}px`)).observe(top);

  const renderUnfinished = createListRenderer<readonly string[]>(byId(doc, "mat-incomplete"), (ids) => {
    const list = el(doc, "ul", "");
    renderIncomplete(doc, list, ids);
    return Array.from(list.children) as HTMLElement[];
  });

  const statusText = (): string => {
    const { rebuilding, download, waiting } = host.state.materials;
    if (rebuilding !== null) return t("rebuilding", rebuilding.done, rebuilding.total);
    if (download === null) return waiting > 0 ? t("downloadsWaiting", waiting) : "";
    const received = (download.received / 1048576).toFixed(1);
    const now = download.total === null ? t("downloading", received) : t("downloadingOf", received, (download.total / 1048576).toFixed(1));
    return waiting > 0 ? now + t("downloadsMore", waiting) : now;
  };

  const render = (): void => {
    const { index } = host.state.materials;
    const text = statusText();
    if (status.textContent !== text) status.textContent = text;
    // 换了工作空间：正在看的那一条不在这里。
    const id = host.state.workspace?.workspace_id ?? null;
    if (id !== workspace) {
      workspace = id;
      close();
    }
    browser.setIndex(index);
    if (detail !== null) {
      const entry = find(detail.id);
      // 第一次重建期间索引不完整，没有读到不等于不在。
      const unknown = entry === null && (index === null || index.rebuilt_at === "");
      if (!unknown && !detail.update(entry)) close();
    }
    // 读到授权之前媒体文件读不出来。
    const now = host.state.permission === "granted";
    if (now && !granted) thumbs.retry();
    granted = now;
    byId(doc, "mat-incomplete-section").hidden = index === null || index.incomplete.length === 0;
    renderUnfinished(index?.incomplete ?? []);
  };

  win.addEventListener("pagehide", () => thumbs.reset());
  render();
  return { render, open: (id) => manager.run(() => open(id)) };
}
