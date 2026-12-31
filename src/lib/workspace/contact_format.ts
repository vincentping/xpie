// 用户档案 contacts/{rest_id}.json 的内容与路径（契约 §5a）。纯函数，不碰文件系统。
// 标签与备注的规则和素材的 note.json 相同，共用 checkNotePatch。

import { checkNotePatch, isPostId, isUtcTime, type NotePatch } from "./material_format.ts";

/** 从文件读出的可能还有不认识的字段（契约 §8），改写时原样保留。 */
export type Contact = { rest_id: string; handle: string | null; name: string | null; tags: string[]; note: string; created_at: string; updated_at: string };
export type ContactUser = Pick<Contact, "rest_id" | "handle" | "name">;

function must(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** 相对工作空间根目录的路径段。 */
export function contactPath(restId: string): string[] {
  must(isPostId(restId), `用户 ID 不合规：${JSON.stringify(restId)}`);
  return ["contacts", `${restId}.json`];
}

const nameOrNull = (value: unknown): boolean => value === null || (typeof value === "string" && value !== "");

/** 解析文件文本；不合规或 rest_id 与文件名不符时抛出。 */
export function parseContact(text: string, restId: string): Contact {
  const value: unknown = JSON.parse(text);
  must(typeof value === "object" && value !== null && !Array.isArray(value), "用户档案不是对象");
  const contact = value as Contact;
  must(isPostId(contact.rest_id) && contact.rest_id === restId, `rest_id 与文件名 ${restId} 不一致`);
  must(nameOrNull(contact.handle) && nameOrNull(contact.name), "handle、name 应为非空字符串或 null");
  must(contact.tags !== undefined && contact.note !== undefined, "缺少 tags 或 note");
  checkNotePatch(contact);
  must(isUtcTime(contact.created_at) && isUtcTime(contact.updated_at), "created_at、updated_at 应为 UTC 时间");
  return contact;
}

/** 只改给出的字段，同时更新 handle、name（未知时保留已有的）。标签与备注都没有变化时返回 null，不用写。 */
export function editContact(existing: Contact | null, user: ContactUser, patch: NotePatch, now: string): Contact | null {
  must(isPostId(user.rest_id) && (existing === null || existing.rest_id === user.rest_id), "用户 ID 不合规");
  must(isUtcTime(now), `时间不是 UTC 时间：${JSON.stringify(now)}`);
  const checked = checkNotePatch(patch);
  const tags = checked.tags ?? [...(existing?.tags ?? [])];
  const note = checked.note ?? existing?.note ?? "";
  if (JSON.stringify(tags) === JSON.stringify(existing?.tags ?? []) && note === (existing?.note ?? "")) return null;
  const handle = user.handle || (existing?.handle ?? null);
  const name = user.name || (existing?.name ?? null);
  return { ...existing, rest_id: user.rest_id, handle, name, tags, note, created_at: existing?.created_at ?? now, updated_at: now };
}
