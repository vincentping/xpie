// 解析回归测试用：在真实响应的基础上构造“X 改版”的变体。

type Json = unknown;

function mapJson(value: Json, visit: (record: Record<string, unknown>) => Record<string, unknown>): Json {
  if (Array.isArray(value)) return value.map((v) => mapJson(v, visit));
  if (value === null || typeof value !== "object") return value;
  const record = visit(value as Record<string, unknown>);
  return Object.fromEntries(Object.entries(record).map(([k, v]) => [k, mapJson(v, visit)]));
}

function isPostObject(record: Record<string, unknown>): boolean {
  const legacy = record.legacy as { full_text?: unknown } | undefined;
  return typeof record.rest_id === "string" && typeof legacy?.full_text === "string";
}

/** 把所有帖子对象的 legacy 改名，模拟帖子结构变了、外层时间线结构不变。 */
export function withRenamedPostLegacy(body: string): string {
  return JSON.stringify(
    mapJson(JSON.parse(body), (record) => {
      if (!isPostObject(record)) return record;
      const { legacy, ...rest } = record;
      return { ...rest, legacy_v2: legacy };
    }),
  );
}

/** 把所有条目的 entryId 改成不含 tweet 字样的编号，模拟 X 改了条目命名。 */
export function withOpaqueEntryIds(body: string): string {
  let n = 0;
  return JSON.stringify(
    mapJson(JSON.parse(body), (record) =>
      typeof record.entryId === "string" && !record.entryId.startsWith("cursor-")
        ? { ...record, entryId: `entry-${++n}` }
        : record,
    ),
  );
}
