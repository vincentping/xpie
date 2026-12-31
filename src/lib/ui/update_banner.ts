// 边栏顶部的“已更新到 X”：用户点“知道了”之前，每次打开都显示。判断与保存见 messaging/update_notice.ts。

import { language } from "../i18n/index.ts";
import { dismissUpdate, markUpdateSeen, readUpdate } from "../messaging/update_notice.ts";
import { byId } from "./dom.ts";
import { t } from "./text.ts";

type Options = {
  version: string;
  kv: Parameters<typeof readUpdate>[0] & Parameters<typeof dismissUpdate>[0];
  /** 看过了：请 Service Worker 重新判断图标标记。 */
  onSeen(): void;
  run(job: () => Promise<unknown>): void;
  onError(error: unknown): void;
};

const CHANGELOG = "https://github.com/vincentping/xpie/blob/main/CHANGELOG";

export function mountUpdateBanner(doc: Document, win: Window, { version, kv, onSeen, run, onError }: Options): { render(): void } {
  const banner = byId(doc, "updated");
  let updated = false;

  const render = (): void => {
    banner.hidden = !updated;
    byId<HTMLAnchorElement>(doc, "updated-link").href = `${CHANGELOG}${language() === "zh_CN" ? "_zh" : ""}.md`;
    // role="status"：文字没变时不重写，免得读屏软件重复念。
    const title = byId(doc, "updated-title");
    const text = updated ? t("updateTitle", version) : "";
    if (title.textContent !== text) title.textContent = text;
  };
  const load = async (): Promise<void> => {
    const notice = await readUpdate(kv, version);
    updated = notice !== null;
    render();
    if (notice === null || notice.seen) return;
    await markUpdateSeen(kv, version);
    onSeen();
  };
  const refresh = (): void => void load().catch(onError);

  byId(doc, "updated-ok").addEventListener("click", () =>
    run(async () => {
      await dismissUpdate(kv);
      updated = false;
      render();
    }),
  );
  // 另一个窗口的边栏中可能已经点掉了。
  win.addEventListener("focus", refresh);
  refresh();
  return { render };
}
