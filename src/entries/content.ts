// ISOLATED world，document_start。只组装模块，业务逻辑在 lib/。
import { colon, language, resolveLanguage, setLanguage, t, type LanguageSetting } from "../lib/i18n/index.ts";
import { listenToBridge } from "../lib/messaging/bridge_channel.ts";
import { buildCaptureRequests, dropInvalidMedia } from "../lib/messaging/capture_requests.ts";
import { parseCreatedPost, parseWriteAction } from "../lib/x/actions.ts";
import { handleFromProfileUrl } from "../lib/x/profile_url.ts";
import { buildReportInteractions } from "../lib/messaging/interaction_requests.ts";
import { parseXResponse } from "../lib/x/timeline.ts";
import { parseClickedTranslation } from "../lib/x/grok_translation.ts";
import { parseEnqueueReply } from "../lib/messaging/write_requests.ts";
import { createControlsRegistry, mountPostButtons, type ButtonClick, type Controls } from "../lib/ui/post_buttons.ts";
import { createRecentPosts } from "../lib/store/recent_posts.ts";
import { createRecentThreads } from "../lib/store/thread_cache.ts";
import { buildSavePost, buildSaveThread, mediaStatusText, parseMaterialProgress, savedStatusText } from "../lib/messaging/save_requests.ts";
import { buildQueryMarks, createMarksBatcher, marksAfterMedia, marksAfterSave, parseMarksReply, type Marks } from "../lib/messaging/mark_requests.ts";
import { createPageSettings } from "../lib/ui/page_settings.ts";
import { mountContentDev } from "../lib/ui/dev_content.ts";

function send(request: unknown): void {
  try {
    // 管理页未打开时没有接收方，忽略错误。
    chrome.runtime.sendMessage(request).catch(() => {});
  } catch {
    // 扩展已重新加载等情况下 chrome.runtime 不可用，忽略。
  }
}

/** 当前登录的账号：左侧导航“个人资料”链接中的 handle，不读 Cookie；取不到时为 null。 */
function myHandle(): string | null {
  return handleFromProfileUrl(document.querySelector<HTMLAnchorElement>('a[data-testid="AppTabBar_Profile_Link"]')?.href);
}

/** 调试功能只在开发与测试构建中有；产品构建中整段被去掉。 */
const dev = typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ ? mountContentDev(document, window, send) : null;
/** 最近解析到的帖子：是否带媒体、引用了哪条帖子。 */
const recentPosts = createRecentPosts();
/** 这个网页读到的串推：决定有没有“存整串”。 */
const recentThreads = createRecentThreads();
let postButtons: { refresh(): void } | null = null;

listenToBridge(window, {
  ...dev?.handlers,
  onResponse: (message) => {
    const parsed =
      message.body === null
        ? { status: "unknown" as const, reason: `响应超过大小上限（${message.size} 字符）` }
        : parseXResponse(message.operation, message.body);
    const { result, dropped } = dropInvalidMedia(parsed);
    // 引用卡片的按钮取自同一份解析结果，不从 DOM 读。
    if (result.status === "ok" && result.posts.length > 0) {
      recentPosts.add(result.posts);
      recentThreads.add(result.posts, result.threads ?? []);
      postButtons?.refresh();
    }
    for (const request of buildCaptureRequests(message.operation, message.status, message.size, result, dropped)) send(request);
    dev?.sample(message.operation, null, message.status, parsed.status === "ok" ? (parsed.kinds ?? []) : [], message.body);
  },
  // 用户点 X 翻译按钮后的译文：由 Service Worker 补进帖子缓存。
  onTranslation: (message) => {
    const clicked = parseClickedTranslation(message.request_body, message.body);
    if (clicked !== null) send({ type: "report_translation", ...clicked });
  },
  onAction: (message) => {
    const result =
      message.body === null
        ? { status: "unconfirmed" as const, reason: "响应超过大小上限" }
        : parseWriteAction(message.operation, message.status, message.request_body, message.body, new Date());
    send({ type: "report_action", operation: message.operation, http_status: message.status, result });
    if (result.status === "confirmed" && result.records.length > 0) {
      const created = message.operation === "CreateTweet" && message.body !== null ? parseCreatedPost(message.body) : null;
      for (const request of buildReportInteractions(result.records, created, myHandle())) send(request);
    }
    dev?.sample(message.operation, result.status, message.status, [], message.body);
  },
});

/** 读到设置之前按浏览器的语言。 */
const followLanguage = (setting: LanguageSetting): boolean => setLanguage(resolveLanguage(setting, chrome.i18n.getUILanguage()));
followLanguage("system");

/** 按钮与标记的显示开关、界面语言：页面加载、重新获得焦点时向 Service Worker 查询。 */
const pageSettings = createPageSettings({
  query: (request) => chrome.runtime.sendMessage(request),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  onChange: () => {
    followLanguage(pageSettings.current()?.language ?? "system");
    // 设置变了，按钮会重新生成，状态文字随之按新的语言写。
    postButtons?.refresh();
  },
});
void pageSettings.refresh();
window.addEventListener("focus", () => void pageSettings.refresh());

// —— 帖子上的“存素材”与下载按钮 ——

/** 每条帖子在本页的按钮上的状态文字；换语言后重新生成。 */
const postStatus = new Map<string, () => string>();
const registry = createControlsRegistry();

function setPostStatus(postId: string, text: () => string): void {
  postStatus.set(postId, text);
  registry.each(postId, (c) => c.setStatus(text()));
}

/** 扩展其他部分给出的原因已经是写好的文字：换语言后不再显示它，只留外层那句话。 */
function given(reason: string): () => string {
  const written = language();
  return () => (language() === written ? reason : "");
}

async function onSave(click: ButtonClick): Promise<void> {
  setPostStatus(click.post_id, () => t("statusSending"));
  let reply;
  try {
    reply = parseEnqueueReply(await chrome.runtime.sendMessage(click.action === "save_thread" ? buildSaveThread(click.post_id) : buildSavePost(click.post_id, click.action === "download")));
  } catch {
    setPostStatus(click.post_id, () => t("statusSendFailed"));
    return;
  }
  if (reply === null) setPostStatus(click.post_id, () => t("statusNoReply"));
  else if (reply.status === "rejected") {
    const reason = given(reply.reason);
    setPostStatus(click.post_id, () => t("notSaved", colon(reason())));
  } else {
    const { pending } = reply;
    setPostStatus(click.post_id, () => t("statusQueued", pending));
  }
}

// —— 网页内回显。新出现的帖子攒一批查询，结果只有布尔标记 ——

const marks = new Map<string, Marks>();
/** 在本页存过的帖子：“显示标记”关闭时，只有它们显示“已存素材”与下载按钮。 */
const savedHere = new Set<string>();

function showMarks(controls: Controls): void {
  const m = marks.get(controls.post_id);
  if (m !== undefined && (savedHere.has(controls.post_id) || pageSettings.current()?.show_marks === true)) controls.setMarks(m);
}

function applyMarks(postId: string, m: Marks): void {
  marks.set(postId, m);
  registry.each(postId, showMarks);
}

/** 管理页通知这条帖子已经写进文件夹。 */
function applySaved(postId: string, m: Marks): void {
  savedHere.add(postId);
  applyMarks(postId, m);
}

const marksBatcher = createMarksBatcher({
  query: async (ids) => {
    try {
      return parseMarksReply(await chrome.runtime.sendMessage(buildQueryMarks(ids)), ids);
    } catch {
      return null; // 扩展已重新加载等：不显示标记
    }
  },
  onMarks: (result) => {
    for (const [id, m] of Object.entries(result)) applyMarks(id, m);
  },
  setTimer: (fn, ms) => setTimeout(fn, ms),
  now: () => Date.now(),
});

postButtons = mountPostButtons(document, {
  settings: pageSettings.current,
  hasMedia: (postId) => recentPosts.get(postId)?.has_media ?? false,
  quotedPost: (postId) => recentPosts.get(postId)?.quoted_post_id ?? null,
  articlePost: recentPosts.articlePost,
  articleText: recentPosts.articleText,
  conversationOf: (postId) => recentPosts.get(postId)?.conversation_id ?? null,
  threadText: recentThreads.state,
  onMount: (controls) => {
    registry.add(controls);
    const status = postStatus.get(controls.post_id);
    if (status !== undefined) controls.setStatus(status());
    showMarks(controls);
    if (pageSettings.current()?.show_marks) marksBatcher.add(controls.post_id);
  },
  onClick: (click) => void onSave(click),
});

chrome.runtime.onMessage.addListener((message, sender) => {
  const progress = parseMaterialProgress(message, sender, chrome.runtime.id);
  if (progress === null) return false;
  if (progress.state === "saved") {
    setPostStatus(progress.post_id, () => savedStatusText(progress.unchanged, progress.article_partial, progress.thread));
    applySaved(progress.post_id, marksAfterSave(marks.get(progress.post_id), progress.translated, progress.article_partial, progress.thread));
  } else if (progress.state === "failed") {
    const reason = given(progress.reason);
    setPostStatus(progress.post_id, () => t("statusFailed", colon(reason())));
  } else if (progress.state === "held") setPostStatus(progress.post_id, () => t("statusHeld"));
  else if (progress.state === "discarded") setPostStatus(progress.post_id, () => t("statusDiscarded"));
  else {
    const note = given(progress.note ?? "");
    setPostStatus(progress.post_id, () => mediaStatusText({ ...progress, note: note() === "" ? null : note() }));
    applySaved(progress.post_id, marksAfterMedia(marks.get(progress.post_id), progress));
  }
  return false;
});
