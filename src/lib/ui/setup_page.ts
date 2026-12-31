// 首次设置：一页。只有选择文件夹；选好才出现“开始使用”。

import { byId, showText } from "./dom.ts";
import type { ManagerHost } from "./manager_host.ts";
import { canStart } from "./panel_state.ts";
import { t } from "./text.ts";

export function mountSetupPage(doc: Document, manager: ManagerHost, options: { chooseFolder(): void; onStart(): void }): { render(problem: string): void } {
  const choose = byId(doc, "setup-choose");
  const start = byId(doc, "setup-start");
  choose.addEventListener("click", options.chooseFolder);
  start.addEventListener("click", options.onStart);
  return {
    render(problem) {
      const { state } = manager.host;
      const { workspace } = state;
      const unexpected = manager.actionError();
      choose.textContent = t(workspace === null ? "chooseFolder" : "chooseAnother");
      showText(byId(doc, "setup-chosen"), workspace === null ? "" : t("setupChosen", workspace.name));
      showText(byId(doc, "setup-error"), problem !== "" ? problem : unexpected === "" ? "" : t("actionFailed", unexpected));
      byId(doc, "setup-read-only").hidden = state.lock !== "waiting";
      start.hidden = !canStart(state);
    },
  };
}
