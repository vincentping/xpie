// 边栏界面的判断（纯函数）：显示哪个视图、要不要红点、暂停时给哪些按钮、主题。界面在 shell.ts、setup_page.ts、settings_page.ts。

import type { HostState } from "../workspace/host.ts";
import type { Settings } from "../workspace/settings.ts";
import type { PauseKind } from "../workspace/write_queue.ts";

/** dev 只在开发与测试构建中有。 */
export type ViewName = "setup" | "main" | "users" | "settings" | "dev";

/**
 * 打开边栏时的第一个视图：已有工作空间直接进入素材页，没有时首次设置；还不知道时为 null。
 * started：host.start() 已经结束。
 */
export function firstView(state: Pick<HostState, "workspace">, started: boolean): "setup" | "main" | null {
  if (state.workspace !== null) return "main";
  return started ? "setup" : null;
}

/** 有需要用户处理的事（齿轮上的红点）：暂停、搁置、属于其他工作空间的任务、外部改动。返回文案的键与条数，写在齿轮的提示里；没有时不显示红点。 */
export function attentionReasons(state: Pick<HostState, "paused" | "held" | "foreign" | "changes">): Array<{ key: string; count: number }> {
  return [
    { key: "attentionPaused", count: state.paused === null ? 0 : 1 },
    { key: "writeIssues", count: state.held.length },
    { key: "attentionChanges", count: state.changes.length },
    { key: "foreignTitle", count: state.foreign.length },
  ].filter((reason) => reason.count > 0);
}

/** 暂停横条上的按钮。 */
export function pauseActions(kind: PauseKind): { restore: boolean; choose: boolean; retry: boolean } {
  return { restore: kind === "permission", choose: kind === "folder", retry: kind !== "permission" };
}

export function themeOf(setting: Settings["theme"], systemDark: boolean): "light" | "dark" {
  return setting === "system" ? (systemDark ? "dark" : "light") : setting;
}

/** 设置能不能改：要持有写入锁。 */
export function canEditSettings(state: Pick<HostState, "lock">): boolean {
  return state.lock === "held";
}

/** 首次设置何时完成、自动进入素材页：文件夹选好，并且知道本页能不能写入（或已经知道有问题）。 */
export function canStart(state: Pick<HostState, "workspace" | "lock" | "paused">): boolean {
  return state.workspace !== null && (state.lock !== "none" || state.paused !== null);
}
