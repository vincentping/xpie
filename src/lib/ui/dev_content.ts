// x.com 页面上只在开发与测试构建中有的部分：上报看到的 operation、关注列表与原始响应样本；执行管理页的关注同步、复查指令；
// 左下角的调试按钮（测试快照）。产品构建中整个模块被 esbuild 去掉。

import type { BridgeHandlers } from "../messaging/bridge_channel.ts";
import { MAX_ITEMS_PER_CAPTURE, createSampleGate } from "../messaging/capture_requests.ts";
import { createSeenReporter } from "../messaging/requests.ts";
import { createTidClient } from "../messaging/tid_channel.ts";
import { buildDebugWriteSnapshot, parseEnqueueReply, parseTaskSaved, type DebugWriteSnapshot } from "../messaging/write_requests.ts";
import type { ListTemplate } from "../x/graphql_list.ts";
import { parseGraphqlListPage } from "../x/social_lists.ts";
import type { ContentKind } from "../x/timeline.ts";
import { accountFromCookies, executeScrollList, executeXApiCommand, parseXApiCommand } from "../x_api/executor.ts";
import type { SampledOperation, SampleOutcome } from "../messaging/capture_requests.ts";
import { mountDebugWriteButton, type DebugClick } from "./debug_write_button.ts";

export type ContentDev = {
  handlers: Pick<BridgeHandlers, "onSeen" | "onAuth" | "onListTemplate" | "onListResponse">;
  /** 按样本规则上报原始响应（只有响应体，不含请求体与请求头）。 */
  sample(operation: SampledOperation, outcome: SampleOutcome, httpStatus: number, kinds: ContentKind[], body: string | null): void;
};

export function mountContentDev(doc: Document, win: Window & typeof globalThis, send: (request: unknown) => void): ContentDev {
  /** 网页请求所带的 Bearer token（page_bridge 学到）；只用于执行管理页的指令。 */
  let bearer: string | null = null;
  /** 网页自己的 Followers / Following 请求的模板；只用于执行管理页的 GraphQL 列表指令。 */
  const templates = new Map<string, ListTemplate>();
  mountXApi(doc, win, { bearer: () => bearer, templates });
  mountDebugWrite(doc, win);
  const takeSample = createSampleGate();
  const sample: ContentDev["sample"] = (operation, outcome, httpStatus, kinds, body) => {
    if (body !== null && takeSample(operation, outcome, kinds)) send({ type: "report_sample", operation, outcome, http_status: httpStatus, kinds, body });
  };
  return {
    handlers: {
      onSeen: createSeenReporter(send),
      onAuth: (value) => {
        bearer = value;
      },
      onListTemplate: (template) => {
        templates.set(template.operation, template);
      },
      onListResponse: (message) => {
        const parsed =
          message.body === null
            ? { status: "unknown" as const, reason: "响应超过大小上限" }
            : message.status === 200
              ? parseGraphqlListPage(message.body)
              : { status: "unknown" as const, reason: `HTTP ${message.status}` };
        const result =
          parsed.status === "ok"
            ? parsed.page.next_cursor !== null && parsed.page.next_cursor.length > 200
              ? { status: "unknown" as const, reason: "游标过长" }
              : { status: "ok" as const, users: parsed.page.users.slice(0, MAX_ITEMS_PER_CAPTURE), next_cursor: parsed.page.next_cursor }
            : parsed;
        send({ type: "report_list_page", operation: message.operation, http_status: message.status, user_id: message.user_id, cursor: message.cursor, result });
        sample(message.operation, null, message.status, [], message.body);
      },
    },
    sample,
  };
}

/** 管理页的指令：只接受登记的类型，网址由 executor 按字段拼出。一次只执行一个。 */
function mountXApi(doc: Document, win: Window & typeof globalThis, deps: { bearer(): string | null; templates: ReadonlyMap<string, ListTemplate> }): void {
  /** 对 page_bridge 只有这一种请求（架构 §5a）：向 page_bridge 要 transaction-id。 */
  const tidClient = createTidClient(win, () => {
    const bytes = win.crypto.getRandomValues(new Uint8Array(16));
    return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  });
  let busy = false;
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    const command = parseXApiCommand(message, sender, chrome.runtime.id);
    if (command === null) return false;
    if (command.type === "scroll_list") {
      sendResponse(
        executeScrollList(command, {
          cookies: () => doc.cookie,
          path: () => win.location.pathname,
          scroll: () => win.scrollTo({ top: doc.documentElement.scrollHeight }),
        }),
      );
      return false;
    }
    if (busy) {
      sendResponse({ ok: false, error: "上一个请求还没完成" });
      return false;
    }
    busy = true;
    executeXApiCommand(command, {
      fetch: (...args) => win.fetch(...args),
      cookies: () => doc.cookie,
      bearer: deps.bearer,
      template: (kind) => deps.templates.get(kind === "followers" ? "Followers" : "Following") ?? null,
      transactionId: (path) => tidClient.request(path),
    })
      .then(sendResponse, (error: unknown) => sendResponse({ ok: false, error: String(error) }))
      .finally(() => {
        busy = false;
      });
    return true;
  });
}

/** 调试按钮 → Service Worker 的待写队列 → 管理页落盘（debug_write_snapshot）。 */
function mountDebugWrite(doc: Document, win: Window & typeof globalThis): void {
  const taskStatus = new Map<string, "排队中" | "已保存">();
  /** Alt+点击连发时让开始时间各差 1 秒：同名时虽然会加序号，但一秒内上百份会超过序号上限。 */
  let lastStartedSecond = 0;
  const debugButton = mountDebugWriteButton(doc, (click) => void onDebugClick(click));

  function showTaskStatus(extra = ""): void {
    let queued = 0;
    let saved = 0;
    for (const s of taskStatus.values()) s === "已保存" ? (saved += 1) : (queued += 1);
    debugButton.setStatus(`排队中 ${queued}，已保存 ${saved}${extra}`);
  }

  async function sendWrite(request: DebugWriteSnapshot): Promise<string> {
    let reply;
    try {
      reply = parseEnqueueReply(await chrome.runtime.sendMessage(request));
    } catch {
      return "发送失败（扩展已重新加载？请刷新页面）";
    }
    if (reply === null) return "没有有效的回复";
    if (reply.status === "rejected") return `已拒绝：${reply.reason}`;
    if (!taskStatus.has(reply.task_id)) taskStatus.set(reply.task_id, "排队中");
    return reply.status === "duplicate" ? "（重复投递，没有再次入队）" : "";
  }

  function spacedStarted(): Date {
    const second = Math.max(Math.floor(Date.now() / 1000), lastStartedSecond + 1);
    lastStartedSecond = second;
    return new Date(second * 1000 + (Date.now() % 1000));
  }

  async function onDebugClick(click: DebugClick): Promise<void> {
    const account = accountFromCookies(doc.cookie);
    if (account === null) {
      debugButton.setStatus("读不到当前登录账号（twid），请先登录");
      return;
    }
    const uuid = () => win.crypto.randomUUID();
    if (click.alt) {
      // 容量上限：连续发送 250 个合规任务。
      let rejected = 0;
      let lastReason = "";
      for (let i = 0; i < 250; i++) {
        const note = await sendWrite(buildDebugWriteSnapshot(account, spacedStarted(), uuid));
        if (note.startsWith("已拒绝")) {
          rejected += 1;
          lastReason = note;
        }
      }
      showTaskStatus(rejected > 0 ? `；${rejected} 个被拒绝（${lastReason}）` : "");
      return;
    }
    if (click.ctrl) {
      // 快照同名：两个不同的任务，开始时间在同一秒内（毫秒不同）。
      const now = Date.now();
      const second = Math.floor(now / 1000) * 1000;
      const notes = [await sendWrite(buildDebugWriteSnapshot(account, new Date(second + 100), uuid)), await sendWrite(buildDebugWriteSnapshot(account, new Date(second + 600), uuid))];
      showTaskStatus(`；同一秒的两个任务${notes.join("")}`);
      return;
    }
    const request = buildDebugWriteSnapshot(account, new Date(), uuid);
    let note = await sendWrite(request);
    if (click.shift) note += await sendWrite(request); // 同一任务投递两次（模拟重试）
    showTaskStatus(note ? `；${note}` : "");
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    const taskId = parseTaskSaved(message, sender, chrome.runtime.id);
    if (taskId === null) return false;
    taskStatus.set(taskId, "已保存");
    showTaskStatus();
    return false;
  });
}
