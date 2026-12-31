// MAIN world，document_start。只组装模块，业务逻辑在 lib/。
import { installRequestHooks } from "../lib/intercept/request_hooks.ts";
import { createBridgeSender } from "../lib/messaging/bridge_channel.ts";
import { isWriteOperation } from "../lib/x/actions.ts";
import { isCapturedOperation } from "../lib/x/timeline.ts";
import { isListOperation } from "../lib/x/social_lists.ts";
import { listVariables } from "../lib/x/graphql_url.ts";
import { listTemplateFromUrl } from "../lib/x/graphql_list.ts";
import { installTidResponder } from "../lib/messaging/tid_channel.ts";
import { findTransactionIdGenerator } from "../lib/intercept/transaction_id.ts";

// 看到的每个请求（seen）、关注与粉丝列表的响应、关注同步与复查的主动请求（登录凭据、请求模板、transaction-id）只在开发与测试构建中有。
// 下面都直接写出常量：先存进变量的话，esbuild 不会把这些代码从产品构建中去掉。

try {
  const sender = createBridgeSender(window);
  installRequestHooks(window, typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ ? sender.seen : () => {}, {
    capture: (operation) => isCapturedOperation(operation) || isWriteOperation(operation) || (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ && isListOperation(operation)),
    captureRequestBody: isWriteOperation,
    onAuthorization: typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ ? (value) => sender.auth(value) : undefined,
    onTranslation: (_status, requestBody, body) => sender.translation(requestBody, body),
    onResponse: (operation, status, body, requestBody, url) => {
      if (isCapturedOperation(operation)) sender.response(operation, status, body);
      else if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__ && isListOperation(operation)) {
        const { user_id: userId, cursor } = listVariables(url, window.location.href);
        sender.listResponse(operation, status, body, userId, cursor);
        const template = listTemplateFromUrl(url, window.location.href);
        if (template !== null) sender.listTemplate(template);
      }
      else if (isWriteOperation(operation)) sender.action(operation, status, body, requestBody);
    },
  });
} catch {
  // 安装失败不影响网页。
}

// page_bridge 只上报数据，这是唯一的例外（架构 §5a）：回应内容脚本的 tid_request，只生成 Followers / Following 的 transaction-id。
try {
  if (typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__) installTidResponder(window, () => findTransactionIdGenerator(window));
} catch {
  // 安装失败时 GraphQL 通道“不可用”，不影响其他功能。
}
