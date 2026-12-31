// 管理页与浏览器的接线：创建 host（lib/workspace/host.ts）、选择文件夹、监听队列变化与窗口焦点。不碰界面，界面按 host.state 渲染。
// 管理页只在边栏中显示；每个窗口可以各开一个边栏，都用同一个目录句柄（扩展源 IndexedDB）与同一把写入锁，只有拿到锁的那个写入。

import { colon, errorDetail, parens, technical } from "../i18n/index.ts";
import { idbMaterialIndex, idbQueue, idbStamps, idbWriting, kvGet, kvSet } from "../store/idb.ts";
import { createHost, type ChooseResult, type Host, type HostDeps } from "../workspace/host.ts";
import type { MaterialProgress } from "../messaging/save_requests.ts";
import type { PermissionedDirHandle } from "../workspace/fs_types.ts";
import type { LockManagerLike } from "../workspace/write_lock.ts";
import { PANEL_CHANNEL } from "../messaging/panel_channel.ts";
import { CHECK_REMINDER } from "../messaging/reminder.ts";
import { isQueueChanged } from "../messaging/write_requests.ts";
import { askUser } from "./dialog.ts";
import { t } from "./text.ts";

type DirectoryPicker = (options: { mode: "readwrite"; id?: string }) => Promise<PermissionedDirHandle>;

export type ManagerHost = {
  host: Host;
  /** host.start() 是否已经结束。 */
  started(): boolean;
  /** 最近一次用户操作的意外错误的说明；没有时为空。 */
  actionError(): string;
  /** 执行用户的操作：意外错误显示在界面上，不留下没处理的异常。 */
  run(job: () => Promise<unknown>): void;
  /** 请 Service Worker 重新判断图标标记。 */
  checkReminder(): void;
  /** 打开系统的文件夹选择框，再切换过去。用户没有选时为 null。 */
  chooseFolder(): Promise<ChooseResult | null>;
};

export function createManagerHost(doc: Document, win: Window & typeof globalThis, options: { onChange(): void } & Pick<HostDeps, "diagnose" | "dev">): ManagerHost {
  let scheduled = false;
  let started = false;
  let actionError: { error: unknown } | null = null;
  const onChange = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      options.onChange();
    });
  };
  const sendToTab = (tabId: number, message: unknown): void => {
    chrome.tabs.sendMessage(tabId, message).catch(() => {
      // 发起的标签页已关闭或刷新：忽略。
    });
  };
  const checkReminder = (): void => {
    chrome.runtime.sendMessage(CHECK_REMINDER).catch(() => {
      // Service Worker 没有回复：忽略，下次启动时它会自己判断。
    });
  };
  // 其他窗口的边栏：同是扩展源的页面才收得到，自己发的自己收不到。
  const panels = new win.BroadcastChannel(PANEL_CHANNEL);
  const host: Host = createHost({
    kv: { get: kvGet, set: kvSet },
    queue: idbQueue,
    stamps: idbStamps,
    locks: win.navigator.locks as unknown as LockManagerLike,
    newId: () => win.crypto.randomUUID(),
    now: () => new Date(),
    confirm: (folderName) => askUser(doc, t("confirmNotEmpty", folderName), t("useAnyway")),
    notifySaved: (tabId, taskId) => sendToTab(tabId, { type: "task_saved", task_id: taskId }),
    notifyTab: (tabId: number, message: MaterialProgress) => sendToTab(tabId, message),
    // 只用于下载 meta.json 中列出的媒体（主机由 media_download.ts 检查）；不带 Cookie。
    fetch: (url, init) => win.fetch(url, init),
    materialIndex: idbMaterialIndex,
    notifyPanels: (message) => panels.postMessage(message),
    checkReminder,
    clock: () => win.performance.now(),
    onChange,
    userAgent: win.navigator.userAgent,
    pageId: win.crypto.randomUUID().slice(0, 8),
    writing: idbWriting,
    diagnose: options.diagnose,
    dev: options.dev,
  });
  /** 自动触发的操作（焦点、队列变化）：出错只记日志。 */
  const quietly = (job: Promise<unknown>): Promise<unknown> => job.catch((error: unknown) => host.log(`出错：${String(error)}`));

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (isQueueChanged(message, sender, chrome.runtime.id)) void quietly(host.resume());
    return false;
  });
  panels.addEventListener("message", (event) => void quietly(host.onPanelMessage(event.data)));
  // 获得焦点时：先核对共用的当前工作空间，检查外部改动，再重新检查环境、写入队列（期间可能有任务入队）。
  win.addEventListener("focus", () => void quietly(host.followRecord().then(async (moved) => {
    // 刚切换过来的先申请写入锁，拿到后会检查外部改动。
    // 扫描可能很久（上万个文件），不等它。
    if (!moved) void quietly(host.scan());
    await host.resume();
  })));
  // 实测记录：边栏随标签页切换、关闭时页面是否被隐藏或销毁。
  doc.addEventListener("visibilitychange", () => host.recordEvent("visibility", { state: doc.visibilityState }));
  win.addEventListener("pagehide", () => {
    host.recordEvent("pagehide");
    host.stopDownloads();
  });
  void quietly(host.start()).then(() => {
    started = true;
    onChange();
  });

  return {
    host,
    started: () => started,
    checkReminder,
    actionError: () => (actionError === null ? "" : t("actionFailed", colon(errorDetail(actionError.error)))),
    run(job) {
      actionError = null;
      onChange();
      job().catch((error: unknown) => {
        actionError = { error };
        host.log(`出错：${String(error)}`);
      });
    },
    async chooseFolder() {
      if (host.state.lock === "waiting") return { ok: false, code: "read_only", detail: "" };
      let handle: PermissionedDirHandle;
      try {
        handle = await (win as unknown as { showDirectoryPicker: DirectoryPicker }).showDirectoryPicker({ mode: "readwrite", id: "xpie_workspace" });
      } catch (error) {
        host.log(`没有选择文件夹：${String(error)}`);
        if ((error as { name?: unknown } | null)?.name === "AbortError") return null;
        return { ok: false, code: "error", detail: errorDetail(error) };
      }
      return host.choose(handle);
    },
  };
}

/** 没有切换到选中的文件夹时，给用户的说明；用户自己取消的不说明。 */
export function chooseProblem(result: ChooseResult | null): string {
  if (result === null || result.ok) return "";
  switch (result.code) {
    case "cancelled":
      return "";
    case "read_only":
      return t("chooseReadOnly");
    case "permission":
      return t("choosePermission");
    case "too_new":
      return t("chooseTooNew", result.detail);
    case "too_old":
      return t("chooseTooOld");
    case "invalid":
      return t("chooseInvalid", parens(technical(result.detail)));
    case "disk":
      return t("chooseDisk");
    case "error":
      return t("chooseError", colon(result.detail));
  }
}
