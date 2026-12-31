// Service Worker。只组装模块，业务逻辑在 lib/。
import { parseDebugWriteSnapshot } from "../lib/messaging/write_requests.ts";
import { acceptSavePost, acceptSaveThread, parseSavePost, parseSaveThread } from "../lib/messaging/save_requests.ts";
import { parseReportCapture, parseReportTranslation } from "../lib/messaging/capture_requests.ts";
import { addClickedTranslation, addToPostCache } from "../lib/store/post_cache.ts";
import { addToThreadCache } from "../lib/store/thread_cache.ts";
import { addToUserCache } from "../lib/store/user_cache.ts";
import { idbMaterialIndex, idbPostCache, idbThreadCache, idbUserCache } from "../lib/store/idb.ts";
import { INTERACTIONS_PER_WINDOW, INTERACTION_WINDOW_MS, acceptInteraction, parseReportInteraction } from "../lib/messaging/interaction_requests.ts";
import { createRateLimiter } from "../lib/messaging/requests.ts";
import { idbQueue, kvGet, kvSet } from "../lib/store/idb.ts";
import { createReminder, isCheckReminder } from "../lib/messaging/reminder.ts";
import { iconState, readUpdate, recordUpdate, updatedVersion } from "../lib/messaging/update_notice.ts";
import { REMIND_INTERACTIONS, recordMissed } from "../lib/workspace/missed_interactions.ts";
import { createSerial, enqueueTask } from "../lib/workspace/write_queue.ts";
import { CURRENT_KEY, type CurrentWorkspace } from "../lib/workspace/host.ts";
import { SETTINGS_QUERIES_PER_SECOND, answerQuerySettings, parseQuerySettings } from "../lib/messaging/settings_requests.ts";
import { SETTINGS_CACHE_KEY, cachedSettingsFor, type CachedSettings } from "../lib/workspace/settings.ts";
import { colon, errorDetail, resolveLanguage, setLanguage, t } from "../lib/i18n/index.ts";
import { computeMarks, parseQueryMarks, MARK_QUERIES_PER_SECOND } from "../lib/messaging/mark_requests.ts";

// 管理页只在边栏中显示。点工具栏图标总是打开边栏；不提供开关，也不在标签页中打开。
// 每次 Service Worker 启动都设一次，覆盖旧版本留下的设置（设置由浏览器保存）。
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error: unknown) => console.error("设置边栏失败", error));

// —— 待写队列（架构 §5）：内容脚本的写入请求先存进扩展源 IndexedDB，绑定当前 workspace_id，再通知管理页 ——

// —— 界面语言：拒绝的原因与图标的提示按设置的语言写 ——

setLanguage(resolveLanguage("system", chrome.i18n.getUILanguage()));
/** 生成文字之前调用：管理页可能刚改过设置。 */
async function followLanguage(): Promise<void> {
  const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
  const { language } = cachedSettingsFor(await kvGet<CachedSettings>(SETTINGS_CACHE_KEY), current?.workspace_id ?? null);
  setLanguage(resolveLanguage(language, chrome.i18n.getUILanguage()));
}

/** 入队检查与写入之间不能插入另一个入队。 */
const serial = createSerial();
/** 每个标签页 10 秒内最多 300 个写入请求。 */
const allow = createRateLimiter(300, 10_000);

function notifyManager(): void {
  chrome.runtime.sendMessage({ type: "queue_changed" }).catch(() => {
    // 管理页未打开：任务留在队列，管理页打开后落盘。
  });
}

// —— 工具栏图标上的提醒 ——

const kv = { get: kvGet, set: kvSet };
const { version } = chrome.runtime.getManifest();
const BADGE_COLORS: Record<string, string> = { "!": "#cf222e", "•": "#1a7f37" };
const refreshReminder = createReminder({
  workspaceId: async () => (await kvGet<CurrentWorkspace>(CURRENT_KEY))?.workspace_id ?? null,
  queue: idbQueue,
  kv,
  show: async (reminder) => {
    await followLanguage();
    const update = await readUpdate(kv, version);
    const { badge, title, values } = iconState(reminder, update === null || update.seen ? null : update.version);
    await chrome.action.setTitle({ title: t(title, ...values) });
    // 底色会一直留着：有标记时每次都设。
    const color = BADGE_COLORS[badge];
    if (color !== undefined) await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setBadgeText({ text: badge });
  },
});
const checkReminder = (): void => void refreshReminder().catch((error: unknown) => console.error("更新图标标记失败", error));
// 浏览器重启后标记不在了：登记 onStartup，浏览器启动时才会运行 Service Worker。
chrome.runtime.onStartup.addListener(checkReminder);
// 换上了新版本：记下来，图标显示圆点，边栏顶部说明。
chrome.runtime.onInstalled.addListener((details) => {
  const updated = updatedVersion(details, version);
  if (updated !== null) recordUpdate(kv, updated).then(checkReminder, (error: unknown) => console.error("记录更新失败", error));
});
checkReminder();
chrome.runtime.onMessage.addListener((message, sender) => {
  if (isCheckReminder(message, sender, chrome.runtime.id)) checkReminder();
  return false;
});

// —— 帖子缓存：内容脚本上报的帖子与作者写进扩展源 IndexedDB；收藏时内容取自这里。用户另存一份，供边栏由 handle 查用户 ——

const cacheSerial = createSerial();

chrome.runtime.onMessage.addListener((message, sender) => {
  const capture = parseReportCapture(message, sender, chrome.runtime.id);
  if (capture === null || capture.result.status !== "ok") return false;
  const { posts, users, threads = [] } = capture.result;
  cacheSerial(async () => {
    // 选好文件夹之前不缓存：帖子与用户都不留下。
    if ((await kvGet<CurrentWorkspace>(CURRENT_KEY)) === undefined) return;
    // 几份缓存互不影响：一份写失败，其他的照写。
    await addToPostCache(idbPostCache, posts, users, Date.now()).catch((error: unknown) => console.error("写帖子缓存失败", error));
    await addToThreadCache(idbThreadCache, posts, threads, Date.now()).catch((error: unknown) => console.error("写串推缓存失败", error));
    if (users.length === 0) return;
    await addToUserCache(idbUserCache, users, Date.now());
    chrome.runtime.sendMessage({ type: "users_changed" }).catch(() => {
      // 边栏未打开。
    });
  }).catch((error: unknown) => console.error("写用户缓存失败", error));
  return false;
});

/** 每个标签页 10 秒内最多 200 个，同管理页对上报的上限；用户手动点击远低于此。 */
const allowTranslations = createRateLimiter(200, 10_000);

// 用户点 X 翻译按钮后得到的译文：补给缓存中已有的帖子，与上面的写入排在同一个队列。
chrome.runtime.onMessage.addListener((message, sender) => {
  const clicked = parseReportTranslation(message, sender, chrome.runtime.id);
  if (clicked === null || !allowTranslations(String(sender.tab?.id ?? "none"))) return false;
  cacheSerial(() => addClickedTranslation(idbPostCache, clicked, Date.now())).catch((error: unknown) => console.error("写帖子缓存失败", error));
  return false;
});

// —— 收藏：save_post、save_thread（存整串）→ 帖子缓存 → save_material 任务进入待写队列 ——

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const parsed = parseSavePost(message, sender, chrome.runtime.id) ?? parseSaveThread(message, sender, chrome.runtime.id);
  if (parsed === null) return false;
  if (!parsed.ok) {
    sendResponse({ status: "rejected", reason: parsed.reason });
    return false;
  }
  if (!allow(String(sender.tab?.id ?? "none"))) {
    sendResponse({ status: "rejected", reason: t("rejectTooOften") });
    return false;
  }
  const request = parsed.request;
  serial(async () => {
    await followLanguage();
    // 先等已经收到的响应写进缓存：点“显示回复”后马上点“存整串”，也能带上新的几条。
    await cacheSerial(async () => {});
    const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
    // 缓存中没有就拒绝，不从 DOM 读。
    const deps = {
      cache: idbPostCache,
      queue: idbQueue,
      workspaceId: current?.workspace_id ?? null,
      tabId: sender.tab?.id ?? null,
      uuid: () => crypto.randomUUID(),
      now: new Date(),
    };
    return request.type === "save_thread" ? acceptSaveThread(request, { ...deps, threads: idbThreadCache }) : acceptSavePost(request, deps);
  }).then(
    (result) => {
      sendResponse(result);
      if (result.status !== "rejected") notifyManager();
    },
    (error: unknown) => sendResponse({ status: "rejected", reason: t("rejectQueueError", colon(errorDetail(error))) }),
  );
  return true;
});

// —— 互动记录：report_interaction → 从帖子缓存补全 → save_interaction 任务进入待写队列 ——

const allowInteractions = createRateLimiter(INTERACTIONS_PER_WINDOW, INTERACTION_WINDOW_MS);

chrome.runtime.onMessage.addListener((message, sender) => {
  const request = parseReportInteraction(message, sender, chrome.runtime.id);
  if (request === null || !allowInteractions(String(sender.tab?.id ?? "none"))) return false;
  serial(async () => {
    const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
    const settings = await kvGet<CachedSettings>(SETTINGS_CACHE_KEY);
    const workspaceId = current?.workspace_id ?? null;
    const now = new Date();
    return acceptInteraction(request, {
      cache: idbPostCache,
      queue: idbQueue,
      workspaceId,
      settings,
      now,
      onMissed: async () => {
        if (workspaceId !== null) await recordMissed(kv, workspaceId, now);
      },
    });
  }).then(
    (result) => {
      if (result === null || result.status === "duplicate") return;
      // 边栏开着时（如写入暂停）也马上显示漏记的说明。
      notifyManager();
      if (result.status === "rejected") console.warn("互动没有记录", result.reason);
      if (result.status === "rejected" || result.pending >= REMIND_INTERACTIONS) checkReminder();
    },
    (error: unknown) => console.error("互动没有记录", error),
  );
  return false;
});

// 调试快照：只在开发与测试构建中接受。
if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const request = parseDebugWriteSnapshot(message, sender, chrome.runtime.id);
    if (request === null) return false;
    if (!allow(String(sender.tab?.id ?? "none"))) {
      sendResponse({ status: "rejected", reason: "请求过于频繁" });
      return false;
    }
    serial(async () => {
      const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
      return enqueueTask(idbQueue, request, { workspace_id: current?.workspace_id ?? null, tab_id: sender.tab?.id ?? null, now: new Date() });
    }).then(
      (result) => {
        sendResponse(result);
        if (result.status !== "rejected") notifyManager();
      },
      (error: unknown) => sendResponse({ status: "rejected", reason: t("rejectQueueError", colon(errorDetail(error))) }),
    );
    return true;
  });
}

// —— 网页内回显：query_marks 只回复布尔标记，数据来自管理页维护的素材索引 ——

const allowMarks = createRateLimiter(MARK_QUERIES_PER_SECOND, 1000);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const parsed = parseQueryMarks(message, sender, chrome.runtime.id);
  if (parsed === null) return false;
  if (!parsed.ok) {
    sendResponse({ status: "rejected", reason: parsed.reason });
    return false;
  }
  if (!allowMarks(String(sender.tab?.id ?? "none"))) {
    sendResponse({ status: "rejected", reason: "请求过于频繁" });
    return false;
  }
  void (async () => {
    const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
    // 只读要查的几条，不读整份索引。
    return computeMarks(parsed.post_ids, current === undefined ? null : (await idbMaterialIndex.read(current.workspace_id, parsed.post_ids)).entries);
  })().then(
    (marks) => sendResponse({ status: "ok", marks }),
    (error: unknown) => sendResponse({ status: "rejected", reason: `查询失败：${String(error)}` }),
  );
  return true;
});

// —— 网页设置：query_settings 只回显示开关与是否已选择工作空间，数据来自管理页的缓存 ——

const allowSettings = createRateLimiter(SETTINGS_QUERIES_PER_SECOND, 1000);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  const parsed = parseQuerySettings(message, sender, chrome.runtime.id);
  if (parsed === null) return false;
  if (!parsed.ok) {
    sendResponse({ status: "rejected", reason: parsed.reason });
    return false;
  }
  if (!allowSettings(String(sender.tab?.id ?? "none"))) {
    sendResponse({ status: "rejected", reason: "请求过于频繁" });
    return false;
  }
  void (async () => {
    const current = await kvGet<CurrentWorkspace>(CURRENT_KEY);
    return answerQuerySettings(current?.workspace_id ?? null, await kvGet<CachedSettings>(SETTINGS_CACHE_KEY));
  })().then(sendResponse, (error: unknown) => sendResponse({ status: "rejected", reason: `查询失败：${String(error)}` }));
  return true;
});
