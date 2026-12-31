// 管理页（只在边栏中显示）。只组装模块，业务逻辑在 lib/。
import { createDiagnosticLog } from "../lib/diagnostics/diagnostic_log.ts";
import { listenForDiagnostics } from "../lib/diagnostics/listen.ts";
import { idbEvents, idbPostCache, idbThreadCache, idbUserCache, kvGet, kvSet } from "../lib/store/idb.ts";
import { colon, language, resolveLanguage, setLanguage } from "../lib/i18n/index.ts";
import { devWrites, mountDevPage } from "../lib/ui/dev_page.ts";
import { chooseProblem, createManagerHost } from "../lib/ui/manager_host.ts";
import { mountMaterialPanel } from "../lib/ui/material_panel.ts";
import { mountSettingControls } from "../lib/ui/setting_controls.ts";
import { mountSettingsPage } from "../lib/ui/settings_page.ts";
import { mountSetupPage } from "../lib/ui/setup_page.ts";
import { createDraftRestorer } from "../lib/ui/note_draft.ts";
import { installPanelZoom } from "../lib/ui/panel_zoom.ts";
import { mountShell } from "../lib/ui/shell.ts";
import { installTestHooks } from "../lib/ui/test_hooks.ts";
import { localize, t } from "../lib/ui/text.ts";
import { mountUpdateBanner } from "../lib/ui/update_banner.ts";
import { mountUsersPanel } from "../lib/ui/users_panel.ts";

/** 显示大小与宽窄布局：在挂载各面板之前。 */
const wide = installPanelZoom(window, localStorage);

/** 生成任何文字之前：页面中写好的文字与 <html lang> 跟着语言换。 */
function applyLanguage(): void {
  document.documentElement.lang = language() === "zh_CN" ? "zh-CN" : "en";
  localize(document);
}
setLanguage(resolveLanguage("system", chrome.i18n.getUILanguage()));
applyLanguage();
const { version } = chrome.runtime.getManifest();
const diagnostics = createDiagnosticLog({ store: idbEvents, now: () => new Date() });
listenForDiagnostics(chrome.runtime, diagnostics);

/** 选择文件夹、修改设置没有成功的说明；下一次操作时清掉。 */
const none = (): string => "";
let problem = none;
const panels: Array<() => void> = [];
const render = (): void => {
  if (setLanguage(resolveLanguage(host.state.settings.language, chrome.i18n.getUILanguage()))) applyLanguage();
  panels.forEach((panel) => panel());
};

const manager = createManagerHost(document, window, {
  onChange: render,
  diagnose: diagnostics.record,
  dev: typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ ? devWrites : undefined,
});
const { host } = manager;

const settings = mountSettingControls(document, host, {
  onChange: render,
  onResult: (reason) => {
    // 已经写好的原因不跟着换语言。
    const written = language();
    problem = reason === null ? none : () => t("settingNotSaved", colon(language() === written ? reason : ""));
  },
});

const chooseFolder = (): void =>
  manager.run(async () => {
    problem = none;
    render();
    const result = await manager.chooseFolder();
    problem = () => chooseProblem(result);
    // 从横条上选的，说明显示在设置页。
    if (problem() !== "" && (shell.current() === "main" || shell.current() === "users")) shell.show("settings");
    render();
  });
const shell = mountShell(document, window, manager, { version, chooseFolder });
const setup = mountSetupPage(document, manager, { chooseFolder, onStart: () => shell.enter() });
const settingsPage = mountSettingsPage(document, manager, {
  version,
  chooseFolder,
  report: () => diagnostics.report(host.state, { extension_version: version, user_agent: navigator.userAgent }),
});
// 两页互相打开：素材的作者 → 用户详情，用户存过的帖子 → 素材详情。
const materials = mountMaterialPanel(document, window, manager, {
  wide,
  openUser: (author) => {
    shell.show("users");
    users.open(author);
  },
});
const users = mountUsersPanel(document, window, manager, {
  wide,
  users: idbUserCache,
  openMaterial: (id) => {
    shell.show("main");
    materials.open(id);
  },
});
const updateBanner = mountUpdateBanner(document, window, {
  version,
  kv: { get: kvGet, set: kvSet },
  onSeen: manager.checkReminder,
  run: manager.run,
  onError: (error) => host.log(`读写更新提醒出错：${String(error)}`),
});
panels.push(
  updateBanner.render,
  shell.render,
  settings.render,
  () => setup.render(problem()),
  () => settingsPage.render(problem()),
  materials.render,
  users.render,
  // 上次关闭边栏时没写进文件的备注。
  createDraftRestorer(localStorage, host, (error) => host.log(`补写备注出错：${String(error)}`)),
);
// 开发与测试构建才有；产品构建中整段被去掉。
if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__) panels.push(mountDevPage(document, window, host, [idbPostCache, idbThreadCache], shell).render);
if (typeof __XPIE_TEST__ !== "undefined" && __XPIE_TEST__) installTestHooks(globalThis as unknown as Record<string, unknown>, host);
render();
