// 设置页（齿轮）：工作空间、外部改动、属于其他工作空间的任务、诊断信息、关于。设置项见 setting_controls.ts。

import type { ExternalChange } from "../workspace/file_stamps.ts";
import type { ForeignTask } from "../workspace/write_queue.ts";
import { colon } from "../i18n/index.ts";
import { diagnosticsFileName } from "../diagnostics/diagnostics.ts";
import { askUser } from "./dialog.ts";
import { button, byId, createListRenderer, el, saveFile, showText } from "./dom.ts";
import type { ManagerHost } from "./manager_host.ts";
import { postLabel } from "./shell.ts";
import { live, t } from "./text.ts";

const PERMISSION: Record<string, string> = { granted: "permissionGranted", prompt: "permissionPrompt", denied: "permissionDenied" };

const PROJECT_URL = "https://vincentping.com/projects/xpie";
const GITHUB_URL = "https://github.com/vincentping/xpie";

/** “关于”中的一行：text 是整行文字，其中的 link.shown 显示为链接。换语言后重新生成。 */
function linkLine(doc: Document, id: string, link: { name: string; href: string; shown: string }, text: () => string): void {
  live(byId(doc, id), (line) => {
    const whole = text();
    const at = whole.indexOf(link.shown);
    if (at === -1) throw new Error(`#${id} 的文字中没有 ${link.shown}`);
    const a = doc.createElement("a");
    a.href = link.href;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = link.shown;
    a.setAttribute("data-xpie-link", link.name);
    line.replaceChildren(whole.slice(0, at), a, whole.slice(at + link.shown.length));
  });
}

export function mountSettingsPage(
  doc: Document,
  manager: ManagerHost,
  options: { version: string; chooseFolder(): void; report(): Promise<Record<string, unknown>> },
): { render(problem: string): void } {
  const { host, run } = manager;

  const renderChanges = createListRenderer<{ changes: ExternalChange[]; writable: boolean }>(byId(doc, "set-changes"), ({ changes, writable }) =>
    changes.map((change) => {
      const item = el(doc, "li", "row-item");
      item.append(
        el(doc, "span", "", t(change.change === "deleted" ? "changeDeleted" : "changeModified")),
        el(doc, "span", "path", change.path),
        " ",
        button(doc, t("acknowledge"), () => run(() => host.acceptChange(change.path)), { disabled: !writable }),
      );
      return item;
    }),
  );

  const renderForeign = createListRenderer<{ foreign: ForeignTask[]; readOnly: boolean }>(byId(doc, "set-foreign"), ({ foreign, readOnly }) =>
    foreign.map((task) => {
      const item = el(doc, "li", "row-item");
      item.append(
        el(doc, "span", "", postLabel(task)),
        " ",
        button(
          doc,
          t("discard"),
          () =>
            run(async () => {
              if (await askUser(doc, t("confirmDiscardForeign"), t("discard"))) await host.discardForeign([task.task_id]);
            }),
          { control: "discard_foreign", disabled: readOnly },
        ),
      );
      return item;
    }),
  );

  /** 上一次重建的结果。 */
  let rebuiltText: (() => string) | null = null;
  byId(doc, "set-choose").addEventListener("click", options.chooseFolder);
  byId(doc, "set-restore").addEventListener("click", () => run(() => host.restorePermission()));
  byId(doc, "set-rebuild").addEventListener("click", () =>
    run(async () => {
      rebuiltText = null;
      showText(byId(doc, "set-rebuilt"), "");
      // 没有重建成（文件夹不见了等）：原因在横条上。
      const rebuilt = await host.rebuildIndex();
      const index = host.state.materials.index;
      if (rebuilt && index !== null) {
        const [total, errors] = [index.materials.length, index.errors.length];
        rebuiltText = () => (errors === 0 ? t("rebuilt", total) : t("rebuiltErrors", total, errors));
      }
      showText(byId(doc, "set-rebuilt"), rebuiltText?.() ?? "");
    }),
  );
  byId(doc, "set-foreign-all").addEventListener("click", () =>
    run(async () => {
      // 只放弃询问时列出的这些：询问期间新来的不算。
      const ids = host.state.foreign.map((task) => task.task_id);
      if (await askUser(doc, t("confirmDiscardAllForeign", ids.length), t("discardAll"))) await host.discardForeign(ids);
    }),
  );
  byId(doc, "about-version").textContent = options.version;
  linkLine(doc, "about-project", { name: "about_project", href: PROJECT_URL, shown: PROJECT_URL }, () => t("aboutProject") + colon(PROJECT_URL));
  linkLine(doc, "about-github", { name: "about_github", href: GITHUB_URL, shown: GITHUB_URL }, () => t("aboutGithub") + colon(GITHUB_URL));
  linkLine(doc, "about-feedback", { name: "about_feedback", href: "https://x.com/totoismi", shown: "@totoismi" }, () => t("aboutFeedback"));

  // —— 诊断信息：查看的与导出的是同一种报告，导出时重新生成 ——
  const details = byId<HTMLDetailsElement>(doc, "diag-details");
  const reportText = async (): Promise<string> => {
    const text = JSON.stringify(await options.report(), null, 2) + "\n";
    byId(doc, "diag-text").textContent = text;
    return text;
  };
  details.addEventListener("toggle", () => {
    if (details.open) run(reportText);
  });
  byId(doc, "diag-export").addEventListener("click", () =>
    run(async () => {
      saveFile(doc, diagnosticsFileName(new Date()), await reportText());
    }),
  );

  return {
    render(problem) {
      const { state } = host;
      const readOnly = state.lock === "waiting";
      const granted = state.permission === "granted";
      showText(byId(doc, "settings-error"), problem);
      showText(byId(doc, "set-folder"), state.workspace === null ? "" : t("folderName", state.workspace.name));
      showText(byId(doc, "set-permission"), Object.hasOwn(PERMISSION, state.permission) ? t(PERMISSION[state.permission]!) : "");
      byId(doc, "set-queue").textContent = t("queueCount", state.queue.count);
      byId<HTMLButtonElement>(doc, "set-choose").disabled = readOnly;
      byId(doc, "set-restore").hidden = granted || state.workspace === null;
      byId<HTMLButtonElement>(doc, "set-rebuild").disabled = !granted || state.lock !== "held" || state.materials.rebuilding !== null;
      const { rebuilding } = state.materials;
      const line = rebuilding !== null ? t("rebuilding", rebuilding.done, rebuilding.total) : (rebuiltText?.() ?? "");
      if (byId(doc, "set-rebuilt").textContent !== line) showText(byId(doc, "set-rebuilt"), line);
      byId(doc, "set-changes-section").hidden = state.changes.length === 0;
      renderChanges({ changes: state.changes, writable: state.lock === "held" && granted && state.paused === null });
      byId(doc, "set-foreign-section").hidden = state.foreign.length === 0;
      byId(doc, "set-foreign-title").textContent = t("foreignTitle", state.foreign.length);
      renderForeign({ foreign: state.foreign, readOnly });
      byId<HTMLButtonElement>(doc, "set-foreign-all").disabled = readOnly;
    },
  };
}
