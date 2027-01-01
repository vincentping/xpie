// 首次设置：一页，只有选择文件夹。选好后由 shell.ts 自动进入素材页；没有选成时在这里说明原因。

import { byId, showText } from "./dom.ts";
import type { ManagerHost } from "./manager_host.ts";

export function mountSetupPage(doc: Document, manager: ManagerHost, options: { chooseFolder(): void }): { render(problem: string): void } {
  byId(doc, "setup-choose").addEventListener("click", options.chooseFolder);
  return {
    render(problem) {
      showText(byId(doc, "setup-error"), problem !== "" ? problem : manager.actionError());
    },
  };
}
