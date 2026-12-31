// 边栏的框架：视图切换、右侧页签、顶部一行、横条（只读、暂停、没有保存）、搁置的任务、主题。
// 首次设置见 setup_page.ts，设置页见 settings_page.ts，素材列表见 material_panel.ts。

import { joinClauses } from "../i18n/index.ts";
import type { HeldTask, PostSummary } from "../workspace/write_queue.ts";
import { askUser } from "./dialog.ts";
import { button, byId, createListRenderer, el, showText } from "./dom.ts";
import type { ManagerHost } from "./manager_host.ts";
import { attentionReasons, firstView, pauseActions, themeOf, type ViewName } from "./panel_state.ts";
import { formatTime } from "./material_list.ts";
import { t } from "./text.ts";

/** 列表中认出是哪条帖子：作者与正文开头。 */
export function postLabel(task: PostSummary & { post_id: string | null }): string {
  if (task.post_id === null) return t("taskDebug");
  return t("postBy", task.author ?? t("postUnknownAuthor"), task.text === null || task.text === "" ? t("postNoText") : task.text);
}

export type Shell = {
  render(): void;
  show(view: ViewName): void;
  current(): ViewName | null;
  /** 首次设置完成，进入素材页。 */
  enter(): void;
  /** 加一个页签（“开发”页，只在开发与测试构建中用）。 */
  addTab(view: ViewName, label: string): void;
};

export function mountShell(doc: Document, win: Window & typeof globalThis, manager: ManagerHost, options: { version: string; chooseFolder(): void }): Shell {
  const { host, run } = manager;
  const rail = byId(doc, "rail");
  const top = byId(doc, "top");
  const title = byId(doc, "page-title");
  const back = byId(doc, "back");
  const gear = byId(doc, "gear");
  const count = byId(doc, "count-main");
  const issues = byId(doc, "write-issues");
  const heldPanel = byId(doc, "held-panel");
  const labels = new Map<ViewName, () => string>([
    ["main", () => t("tabMaterials")],
    ["users", () => t("tabUsers")],
    ["settings", () => t("settingsTitle")],
  ]);
  const systemDark = win.matchMedia("(prefers-color-scheme: dark)");

  let view: ViewName | null = null;
  /** 首次设置已完成（或打开时已有工作空间）。 */
  let entered = false;
  let heldOpen = false;
  /** 从设置返回到哪里。 */
  let previous: ViewName = "main";

  byId(doc, "version").textContent = options.version;

  const show = (next: ViewName): void => {
    // 首次设置没有完成时，只能进入“开发”页。
    const target = !entered && next !== "dev" ? "setup" : next;
    if (target === "settings" && view !== "settings" && view !== null) previous = view;
    view = target;
    render();
    for (const pane of Array.from(doc.querySelectorAll(".pane"))) pane.scrollTop = 0;
  };

  const renderHeld = createListRenderer<{ held: HeldTask[]; readOnly: boolean }>(byId(doc, "held"), ({ held, readOnly }) =>
    held.map((task) => {
      const item = el(doc, "li", "row-item");
      item.setAttribute("data-xpie-held", task.post_id ?? "");
      item.append(el(doc, "div", "who", postLabel(task)), el(doc, "div", "", task.reason));
      if (task.path !== null) item.append(el(doc, "div", "path", task.path));
      if (task.waiting > 0) item.append(el(doc, "div", "hint", t("heldWaiting", task.waiting)));
      const buttons = el(doc, "div", "buttons");
      buttons.append(
        button(doc, t("retry"), () => run(() => host.retryTask(task.task_id)), { control: "retry", disabled: readOnly }),
        button(
          doc,
          t("discard"),
          () =>
            run(async () => {
              if (await askUser(doc, t("confirmDiscard"), t("discard"))) await host.discardTask(task.task_id);
            }),
          { control: "discard", disabled: readOnly },
        ),
      );
      item.append(buttons);
      return item;
    }),
  );

  const renderBanners = (): void => {
    const { state } = host;
    const { paused, held, missed } = state;
    const readOnly = state.lock === "waiting";
    byId(doc, "read-only").hidden = !readOnly;
    const problem = manager.actionError();
    showText(byId(doc, "action-error"), problem);

    byId(doc, "paused").hidden = paused === null;
    if (paused !== null) {
      const texts = { permission: () => t("pausedPermission"), folder: () => t("pausedFolder", paused.reason), disk: () => t("pausedDisk") };
      const text = texts[paused.kind]();
      // role="status"：文字没变时不重写，免得读屏软件重复念。
      const line = byId(doc, "paused-text");
      if (line.textContent !== text) line.textContent = text;
      const actions = pauseActions(paused.kind);
      byId(doc, "paused-restore").hidden = !actions.restore;
      byId(doc, "paused-choose").hidden = !actions.choose;
      byId<HTMLButtonElement>(doc, "paused-choose").disabled = readOnly;
      byId(doc, "paused-retry").hidden = !actions.retry;
    }

    byId(doc, "missed").hidden = missed === null;
    if (missed !== null) {
      const text = t("missedInteractions", missed.count, formatTime(missed.since));
      const line = byId(doc, "missed-text");
      if (line.textContent !== text) line.textContent = text;
    }

    if (held.length === 0) heldOpen = false;
    issues.hidden = held.length === 0;
    issues.textContent = t("writeIssues", held.length);
    issues.setAttribute("aria-expanded", String(heldOpen));
    heldPanel.hidden = !heldOpen;
    renderHeld({ held, readOnly });
  };

  const render = (): void => {
    const { state } = host;
    if (!entered) {
      const first = firstView(state, manager.started());
      // 首次设置中选好文件夹后仍留在这一页，等用户点“开始使用”。
      if (first === "main" && view !== "setup") {
        entered = true;
        view ??= "main";
      } else if (first === "setup") view ??= "setup";
    }
    doc.documentElement.dataset.theme = themeOf(state.settings.theme, systemDark.matches);
    for (const element of Array.from(doc.querySelectorAll<HTMLElement>("[data-xpie-view]"))) element.hidden = element.dataset.xpieView !== view;
    const tabs = Array.from(rail.querySelectorAll<HTMLElement>("[data-page]"));
    for (const tab of tabs) tab.setAttribute("aria-selected", String(tab.dataset.page === view));
    // 首次设置时没有别的页可去，不显示页签（开发构建中有“开发”页）。
    doc.body.classList.toggle("no-rail", !entered && tabs.every((tab) => tab.dataset.page !== "dev"));
    top.hidden = view === null || view === "setup";
    title.textContent = view === null ? "" : (labels.get(view)?.() ?? "");
    back.hidden = view !== "settings";
    gear.hidden = view === "settings" || !entered;
    const reasons = attentionReasons(state).map(({ key, count }) => t(key, count));
    byId(doc, "attention").hidden = reasons.length === 0;
    const gearTitle = reasons.length === 0 ? t("settingsTitle") : t("settingsTitleAttention", joinClauses(reasons));
    if (gear.title !== gearTitle) {
      gear.title = gearTitle;
      gear.setAttribute("aria-label", gearTitle);
    }
    const materials = state.materials.index?.materials.length ?? null;
    count.hidden = materials === null;
    count.textContent = String(materials ?? "");
    renderBanners();
  };

  rail.addEventListener("click", (event) => {
    const page = (event.target as Element).closest<HTMLElement>("[data-page]")?.dataset.page;
    if (page !== undefined) show(page as ViewName);
  });
  gear.addEventListener("click", () => show("settings"));
  back.addEventListener("click", () => show(previous));
  issues.addEventListener("click", () => {
    heldOpen = !heldOpen;
    render();
  });
  byId(doc, "paused-restore").addEventListener("click", () => run(() => host.restorePermission()));
  byId(doc, "paused-choose").addEventListener("click", options.chooseFolder);
  byId(doc, "paused-retry").addEventListener("click", () => run(() => host.resume()));
  byId(doc, "missed-ok").addEventListener("click", () => run(() => host.dismissMissed()));
  systemDark.addEventListener("change", render);

  return {
    render,
    show,
    current: () => view,
    enter() {
      entered = true;
      show("main");
    },
    addTab(name, label) {
      labels.set(name, () => label);
      const tab = button(doc, label, () => {});
      tab.setAttribute("role", "tab");
      tab.dataset.page = name;
      rail.append(tab);
      render();
    },
  };
}
