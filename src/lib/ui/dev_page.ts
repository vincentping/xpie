// 边栏的“开发”部分：调试功能，只在开发与测试构建中有；界面在 dev_page.html，由 build.mjs 合入 manager.html。
// 产品构建中整个模块被 esbuild 去掉。打开 manager.html#debug 时全部展开。

import { buildDebugExport, debugExportFileName } from "../diagnostics/debug_export.ts";
import { parseReportAction, parseReportCapture, parseReportListPage, parseReportSample } from "../messaging/capture_requests.ts";
import { createRateLimiter, parseReportSeen } from "../messaging/requests.ts";
import { addAction, addCapture, addSample, createCaptureCache } from "../store/capture_cache.ts";
import { renderCapture } from "./capture_view.ts";
import { addListSample, addPassivePage, createSocialState, hasCompleteRun } from "../store/social_cache.ts";
import { parseScrollOutcome, syncByScroll, type ScrollOutcome } from "../x_api/scroll_sync.ts";
import { lookupStatusText, renderSocial, syncStatusText } from "./social_view.ts";
import { REST_BASES, parseFetchOutcome, runLookup, syncGraphqlList, syncRestList, type FetchOutcome } from "../x_api/list_sync.ts";
import { MAX_LOOKUP_IDS, type XApiCommand } from "../x_api/executor.ts";
import { sendToXTab as sendToActiveXTab, type XTabApi } from "../x_api/target_tab.ts";
import type { ListKind } from "../x/social_lists.ts";
import { mergeCounts, renderSeenList } from "./seen_list.ts";
import { appendPocLine, probeCreateWritable, runScaleExperiment, writePocFile } from "../workspace/poc_experiments.ts";
import { writeSnapshot } from "../workspace/snapshot_writer.ts";
import type { Host, HostDeps } from "../workspace/host.ts";
import type { PostCacheStore } from "../store/post_cache.ts";
import { askUser } from "./dialog.ts";
import type { Shell } from "./shell.ts";

/** 只在开发与测试构建中执行的写入：实测记录（_poc/events.jsonl）与调试快照。 */
export const devWrites: NonNullable<HostDeps["dev"]> = {
  writeEvents: async (root, entries) => {
    for (const entry of entries) await appendPocLine(root, "events.jsonl", entry);
  },
  writeSnapshot: (root, request, options) => writeSnapshot(root, request.snapshot, options),
};

export function mountDevPage(doc: Document, win: Window & typeof globalThis, host: Host, postCaches: ReadonlyArray<Pick<PostCacheStore, "clear">>, shell: Pick<Shell, "addTab" | "show">): { render(): void } {
  const byId = (id: string): HTMLElement => {
    const element = doc.getElementById(id);
    if (element === null) throw new Error(`dev_page.html 缺少 #${id}`);
    return element;
  };

  const seenList = byId("seen-list");
  const seenEmpty = byId("seen-empty");
  const captureView = {
    stats: byId("capture-stats"),
    missing: byId("capture-missing"),
    posts: byId("capture-posts"),
    users: byId("capture-users"),
    summary: byId("capture-summary"),
    actionStats: byId("action-stats"),
    actions: byId("action-records"),
  };

  const seenTotal = new Map<string, number>();
  const cache = createCaptureCache();
  /** 每个标签页 10 秒内最多 200 个请求；内容脚本正常时远低于此。 */
  const allow = createRateLimiter(200, 10_000);

  let renderScheduled = false;
  function scheduleRender(): void {
    if (renderScheduled) return;
    renderScheduled = true;
    setTimeout(() => {
      renderScheduled = false;
      renderCapture(captureView, cache);
    }, 200);
  }

  const social = createSocialState();

  /** 由别处处理的请求，不计为被拒绝。 */
  const HANDLED_ELSEWHERE = new Set(["save_post", "save_thread", "report_translation", "debug_write_snapshot", "query_marks", "query_settings", "report_interaction", "users_changed", "queue_changed", "task_saved"]);

  chrome.runtime.onMessage.addListener((message, sender) => {
    if (typeof message === "object" && message !== null && HANDLED_ELSEWHERE.has((message as { type?: unknown }).type as string)) return false;
    const tabKey = String(sender.tab?.id ?? "none");
    const seen = parseReportSeen(message, sender, chrome.runtime.id);
    const capture = seen === null ? parseReportCapture(message, sender, chrome.runtime.id) : null;
    const sample = seen === null && capture === null ? parseReportSample(message, sender, chrome.runtime.id) : null;
    const action = seen === null && capture === null && sample === null ? parseReportAction(message, sender, chrome.runtime.id) : null;
    const listPage = seen === null && capture === null && sample === null && action === null ? parseReportListPage(message, sender, chrome.runtime.id) : null;
    if (seen === null && capture === null && sample === null && action === null && listPage === null) {
      cache.rejected += 1;
      scheduleRender();
      return false;
    }
    if (!allow(tabKey)) {
      cache.rejected += 1;
      scheduleRender();
      return false;
    }
    const now = new Date();
    if (seen !== null) renderSeenList(seenList, seenEmpty, mergeCounts(seenTotal, seen.counts));
    if (capture !== null) addCapture(cache, capture, now);
    if (sample !== null) addSample(cache, sample, now);
    if (action !== null) addAction(cache, action, now);
    if (listPage !== null) {
      addPassivePage(social, { ...listPage, received_at: now.getTime() });
      renderPassive();
    }
    if (capture !== null || sample !== null || action !== null) scheduleRender();
    return false;
  });

  byId("export-debug").addEventListener("click", () => {
    const now = new Date();
    const data = buildDebugExport(cache, {
      extension_version: chrome.runtime.getManifest().version,
      user_agent: navigator.userAgent,
      now,
      seen: seenTotal,
      social,
    });
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = doc.createElement("a");
    link.href = url;
    link.download = debugExportFileName(now);
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  renderCapture(captureView, cache);

  // —— 关注列表 ——

  const socialView = { runs: byId("social-runs"), lookups: byId("social-lookups") };
  const socialStatus = byId("social-status");
  let socialRunning = false;
  let socialCancel = false;

  function setStatus(text: string): void {
    socialStatus.textContent = text;
  }

  /** chrome.tabs 中用到的部分：只发往边栏所在窗口的活动 x.com 标签页（target_tab.ts）。不需要 tabs 权限。 */
  const xTabs: XTabApi = {
    query: (filter) => chrome.tabs.query(filter),
    sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message),
  };

  function sendToXTab(command: XApiCommand): Promise<FetchOutcome> {
    return sendToActiveXTab(xTabs, command, parseFetchOutcome, (error): FetchOutcome => ({ ok: false, error }));
  }

  const RISK = "将用当前登录账号，在 x.com 页面中主动请求 X 接口拉取列表。主动请求有账号风险（可能被限流）。继续吗？";

  function renderPassive(): void {
    const count = (op: string) => social.passive.filter((p) => p.operation === op).length;
    byId("social-passive").textContent = `网页自己加载的列表页：Followers ${count("Followers")} 页，Following ${count("Following")} 页（含别人的列表；只有自己的列表进入同步结果）。`;
  }

  /** 把滚动指令发给边栏所在窗口的活动 x.com 标签页（须是自己的列表页）。 */
  function scrollXTab(kind: ListKind): Promise<ScrollOutcome> {
    return sendToActiveXTab(xTabs, { type: "scroll_list", kind }, parseScrollOutcome, (error): ScrollOutcome => ({ ok: false, error }));
  }

  const SCROLL_NOTICE = "将在 x.com 标签页上自动滚动你自己的列表页，网页自己加载下一页（扩展不发请求）。继续吗？";

  async function startScroll(kind: ListKind): Promise<void> {
    if (!(await askUser(doc, SCROLL_NOTICE))) return;
    socialRunning = true;
    socialCancel = false;
    setStatus(`正在滚动 ${kind}…`);
    const result = await syncByScroll(kind, {
      scroll: () => scrollXTab(kind),
      pages: () => social.passive,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: Math.random,
      now: Date.now,
      cancelled: () => socialCancel,
      onProgress: (p) => setStatus(`正在滚动 ${kind}：已 ${p.pages} 页，${p.users} 人…`),
    });
    social.runs.push(result);
    socialRunning = false;
    setStatus(syncStatusText(result));
    renderSocial(socialView, social);
  }

  async function startGraphql(kind: ListKind): Promise<void> {
    if (!(await askUser(doc, RISK))) return;
    socialRunning = true;
    socialCancel = false;
    setStatus(`正在用 GraphQL 拉取 ${kind}…`);
    let page = 0;
    const result = await syncGraphqlList(kind, {
      fetchPage: async (request) => {
        const outcome = await sendToXTab({ type: "fetch_graphql_list_page", ...request });
        // 被拒的响应也留样本（要看被拒时的结构）。
        if (outcome.ok && outcome.http_status !== 0) {
          page += 1;
          addListSample(social, { channel: "graphql", kind, page, http_status: outcome.http_status, body: outcome.body });
        }
        return outcome;
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: Math.random,
      now: Date.now,
      cancelled: () => socialCancel,
      onProgress: (p) => setStatus(`正在用 GraphQL 拉取 ${kind}：已 ${p.pages} 页，${p.users} 人…`),
    });
    social.runs.push(result);
    socialRunning = false;
    setStatus(syncStatusText(result));
    renderSocial(socialView, social);
  }

  async function startSync(kind: ListKind): Promise<void> {
    if (socialRunning) return;
    const selected = (byId("social-channel") as HTMLSelectElement).value;
    const channel = selected === "scroll" ? "scroll" : selected === "graphql" ? "graphql" : "rest";
    if (hasCompleteRun(social, channel, kind)) {
      setStatus(`${kind} 用 ${channel} 已经完整跑过一遍；每种方式最多跑一遍。`);
      return;
    }
    if (channel === "scroll") return startScroll(kind);
    if (channel === "graphql") return startGraphql(kind);
    if (!(await askUser(doc, RISK))) return;
    socialRunning = true;
    socialCancel = false;
    setStatus(`正在拉取 ${kind}…`);
    let page = 0;
    const result = await syncRestList(kind, {
      fetchPage: async (request) => {
        const outcome = await sendToXTab({ type: "fetch_list_page", ...request });
        if (outcome.ok && outcome.http_status >= 200 && outcome.http_status < 300) {
          page += 1;
          addListSample(social, { channel, kind, page, http_status: outcome.http_status, body: outcome.body });
        }
        return outcome;
      },
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      random: Math.random,
      now: Date.now,
      cancelled: () => socialCancel,
      onProgress: (p) => setStatus(`正在拉取 ${kind}：已 ${p.pages} 页，${p.users} 人…`),
    });
    social.runs.push(result);
    socialRunning = false;
    setStatus(syncStatusText(result));
    renderSocial(socialView, social);
  }

  async function startLookup(): Promise<void> {
    if (socialRunning) return;
    const source = [...social.runs].reverse().find((r) => r.users.length > 0 && r.account_id !== null);
    if (source === undefined || source.account_id === null) {
      setStatus("先拉取一次列表，复查用列表中的前 100 个 ID。");
      return;
    }
    if (!(await askUser(doc, RISK))) return;
    socialRunning = true;
    setStatus("正在复查…");
    const ids = source.users.slice(0, MAX_LOOKUP_IDS).map((u) => u.rest_id);
    // 复查走 REST：沿用 REST 同步实际成功的地址；来源不是 REST 时用 api.x.com。
    const base = REST_BASES.find((b) => b === source.pages[0]?.base) ?? "api.x.com";
    const lookup = await runLookup(ids, source.account_id, base, {
      fetchLookup: (base, userIds) => sendToXTab({ type: "fetch_lookup", base, user_ids: userIds }),
      now: Date.now,
    });
    social.lookups.push(lookup);
    socialRunning = false;
    setStatus(lookupStatusText(lookup));
    renderSocial(socialView, social);
  }

  byId("social-followers").addEventListener("click", () => void startSync("followers"));
  byId("social-following").addEventListener("click", () => void startSync("following"));
  byId("social-lookup").addEventListener("click", () => void startLookup());
  byId("social-stop").addEventListener("click", () => {
    socialCancel = true;
  });
  renderSocial(socialView, social);
  renderPassive();

  // —— 工作空间与素材的调试 ——

  const experimentStatus = byId("ws-experiment");

  function stamp(): string {
    return new Date().toISOString().replace(/[:.]/g, "-");
  }

  byId("ws-probe-writable").addEventListener("click", async () => {
    experimentStatus.textContent = "createWritable 实验进行中…";
    const result = await host
      .withRoot(async (root) => {
        const r = { at: new Date().toISOString(), user_agent: navigator.userAgent, ...(await probeCreateWritable(root)) };
        await writePocFile(root, `createwritable_${stamp()}.json`, JSON.stringify(r, null, 2) + "\n");
        return r;
      })
      .catch((error: unknown) => ({ error: String(error) }));
    experimentStatus.textContent = result === null ? "" : `createWritable：${JSON.stringify(result)}`;
  });

  byId("ws-scale").addEventListener("click", async () => {
    if (!(await askUser(doc, "规模实验会在工作空间的 _poc/scale/ 下生成最大约 170 MB 的文件（测完即删），需要几十秒到几分钟。继续吗？"))) return;
    const results = await host
      .withRoot(async (root) => {
        const machine = {
          user_agent: navigator.userAgent,
          hardware_concurrency: navigator.hardwareConcurrency,
          device_memory_gb: (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? null,
        };
        const rows = await runScaleExperiment(root, [10_000, 100_000, 1_000_000], () => performance.now(), (text) => {
          experimentStatus.textContent = `规模实验：${text}`;
        });
        const record = { at: new Date().toISOString(), workspace: root.name, machine, results: rows };
        await writePocFile(root, `scale_${stamp()}.json`, JSON.stringify(record, null, 2) + "\n");
        return rows;
      })
      .catch((error: unknown) => {
        experimentStatus.textContent = `规模实验出错：${String(error)}`;
        return null;
      });
    if (results !== null) {
      experimentStatus.textContent = results
        .map((r) => `${r.lines} 行 ${(r.bytes / 1048576).toFixed(1)} MB：追加一行（含检查）${r.append_checked_ms.toFixed(0)} ms，重建索引 ${r.rebuild_index_ms.toFixed(0)} ms`)
        .join("；");
    }
  });

  const materialStatus = byId("mat-debug-status");
  byId("mat-rebuild").addEventListener("click", () => void host.rebuildIndex());
  byId("mat-clear-index").addEventListener("click", () => void host.clearIndex());
  byId("mat-retry").addEventListener("click", () => void host.retryFailedMedia());
  byId("mat-clear-cache").addEventListener("click", () => {
    void Promise.all(postCaches.map((cache) => cache.clear())).then(
      () => {
        materialStatus.textContent = "帖子缓存已清空：没刷新的页面上存素材会提示刷新";
        host.recordEvent("post_cache_cleared");
      },
      (error: unknown) => {
        materialStatus.textContent = `清空帖子缓存出错：${String(error)}`;
      },
    );
  });

  const continueAck = byId("ws-continue");
  continueAck.addEventListener("click", () => host.continueAck());
  byId("ws-slow").addEventListener("change", (e) => host.setSlowWrite((e.target as HTMLInputElement).checked));
  byId("ws-pause").addEventListener("change", (e) => host.setPauseBeforeAck((e.target as HTMLInputElement).checked));

  shell.addTab("dev", "开发");

  if (win.location.hash === "#debug") {
    for (const details of Array.from(byId("dev-page").querySelectorAll("details"))) details.open = true;
    shell.show("dev");
    // 去掉锚点：内容脚本只认地址恰好是 manager.html 的管理页（isFromManager）。
    win.history.replaceState(null, "", win.location.pathname);
  }

  return {
    render: () => {
      const { state } = host;
      continueAck.hidden = state.pausedTask === null;
      byId("ws-summary").textContent = `workspace_id ${state.workspace?.workspace_id ?? "—"}；授权 ${state.permission}；写入锁 ${state.lock}；队列 ${state.queue.count} 条，${(state.queue.bytes / 1024).toFixed(1)} KiB`;
      byId("mat-status").textContent = state.materials.status;
      byId("ws-log").replaceChildren(
        ...state.log.map((line) => {
          const item = doc.createElement("li");
          item.textContent = line;
          return item;
        }),
      );
    },
  };
}
