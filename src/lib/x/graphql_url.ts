// 从请求 URL 识别 X 网页的 GraphQL operation。纯函数，不发请求。

const GRAPHQL_PATH = /^\/i\/api\/graphql\/[^/]+\/([^/]+)\/?$/;

/**
 * 返回 `/i/api/graphql/<id>/<operation>` 中的 operation；不是 GraphQL 请求时返回 null。
 * 只看路径，忽略主机与查询串。operation 原样返回（不解码），由接收方按白名单格式校验。
 */
export function graphqlOperation(url: string, base: string): string | null {
  const { pathname } = new URL(url, base);
  const match = GRAPHQL_PATH.exec(pathname);
  return match?.[1] ?? null;
}

/** GraphQL GET 请求网址中 variables 的 userId 与 cursor（关注列表的请求）；没有或格式不对时为 null。 */
export function listVariables(url: string, base: string): { user_id: string | null; cursor: string | null } {
  try {
    const raw = new URL(url, base).searchParams.get("variables");
    const variables: unknown = raw === null ? null : JSON.parse(raw);
    if (typeof variables !== "object" || variables === null) return { user_id: null, cursor: null };
    const { userId, cursor } = variables as Record<string, unknown>;
    return {
      user_id: typeof userId === "string" && /^\d{1,25}$/.test(userId) ? userId : null,
      // 长度不在这里截断：过长的游标由发送方丢弃整条消息，截成 null 会被当作第一页。
      cursor: typeof cursor === "string" && cursor.length > 0 ? cursor : null,
    };
  } catch {
    return { user_id: null, cursor: null };
  }
}
