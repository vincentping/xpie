// 管理页：从内容脚本的上报中累计诊断计数。只取 operation、HTTP 状态与是否解析成功，内容不保存。

import { parseReportAction, parseReportCapture, parseReportListPage } from "../messaging/capture_requests.ts";
import { createRateLimiter, type RequestSender } from "../messaging/requests.ts";
import type { DiagnosticLog } from "./diagnostic_log.ts";

type RuntimeLike = {
  id: string;
  onMessage: { addListener(listener: (message: unknown, sender: chrome.runtime.MessageSender) => boolean): void };
};

/** 处理一条消息；now 只供测试。 */
export function createDiagnosticReceiver(extensionId: string, log: Pick<DiagnosticLog, "channel">, now?: () => number): (message: unknown, sender: RequestSender) => void {
  /** 每个标签页 10 秒内最多 200 个上报；内容脚本正常时远低于此。 */
  const allowReports = createRateLimiter(200, 10_000, now);
  return (message, sender) => {
    const type = typeof message === "object" && message !== null ? (message as { type?: unknown }).type : null;
    const tab = String((sender.tab as { id?: number } | undefined)?.id ?? "none");
    if (type === "report_capture") {
      const capture = parseReportCapture(message, sender, extensionId);
      if (capture === null || !allowReports(tab)) return;
      // 一个响应可能拆成几个请求（buildCaptureRequests），只有第一个带响应大小：只计它。
      if (capture.result.status !== "ok") log.channel(capture.operation, false, capture.http_status);
      else if (capture.size > 0) log.channel(capture.operation, true, capture.http_status);
    } else if (type === "report_action") {
      const action = parseReportAction(message, sender, extensionId);
      if (action !== null && allowReports(tab)) log.channel(action.operation, action.result.status === "confirmed", action.http_status);
    } else if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ && type === "report_list_page") {
      const page = parseReportListPage(message, sender, extensionId);
      if (page !== null && allowReports(tab)) log.channel(page.operation, page.result.status === "ok", page.http_status);
    }
  };
}

export function listenForDiagnostics(runtime: RuntimeLike, log: Pick<DiagnosticLog, "channel">): void {
  const receive = createDiagnosticReceiver(runtime.id, log);
  runtime.onMessage.addListener((message, sender) => {
    receive(message, sender);
    return false;
  });
}
