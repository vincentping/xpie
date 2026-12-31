// “用户”页的人：把用户档案、互动记录、用户缓存合成一个个人，再搜索、排序。纯函数。

import type { UserCacheEntry } from "../store/user_cache.ts";
import type { Contact } from "../workspace/contact_format.ts";
import { activeInteractions, type Interaction } from "../workspace/interaction_format.ts";
import { fold } from "./material_query.ts";

export type PersonName = { rest_id: string; handle: string | null; name: string | null };
export type Person = PersonName & {
  contact: Contact | null;
  /** 没有取消的互动，从新到旧。 */
  interactions: readonly Interaction[];
};
export type PeopleList = "noted" | "interacted";

/** 有标签或备注。都清空的档案不算（契约 §5a）。 */
export const hasNotes = (person: Person): boolean => person.contact !== null && (person.contact.tags.length > 0 || person.contact.note !== "");

/** 有档案或互动过的人。不知道对方是谁（user_id 为 null）的互动不属于任何人。 */
export function buildPeople(contacts: readonly Contact[], interactions: readonly Interaction[]): Map<string, Person> {
  const people = new Map<string, Person>();
  for (const contact of contacts) people.set(contact.rest_id, { rest_id: contact.rest_id, handle: contact.handle, name: contact.name, contact, interactions: [] });
  const byUser = new Map<string, Interaction[]>();
  for (const record of activeInteractions(interactions)) {
    if (record.user_id === null) continue;
    const list = byUser.get(record.user_id);
    if (list === undefined) byUser.set(record.user_id, [record]);
    else list.push(record);
  }
  for (const [rest_id, records] of byUser) {
    const contact = people.get(rest_id)?.contact ?? null;
    // 互动比档案新时，handle 用互动中的。
    const latest = records.find((r) => r.handle !== null);
    const newer = latest !== undefined && (contact === null || contact.handle === null || Date.parse(latest.at) > Date.parse(contact.updated_at));
    people.set(rest_id, { rest_id, handle: newer ? latest.handle : (contact?.handle ?? null), name: contact?.name ?? null, contact, interactions: records });
  }
  return people;
}

/** 用户缓存中是最近看到的 handle 与名称，优先用它。 */
export function withLatestName<T extends PersonName>(person: T, seen: Pick<UserCacheEntry, "handle" | "name"> | undefined): T {
  return seen === undefined ? person : { ...person, handle: seen.handle ?? person.handle, name: seen.name ?? person.name };
}

/** 显示的名称；没有名称时用 handle，都没有时为 null。 */
export const personLabel = (person: PersonName): string | null => person.name ?? (person.handle === null ? null : `@${person.handle}`);

function matches(person: Person, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = fold([person.name ?? "", person.handle === null ? "" : `@${person.handle}`, person.contact?.note ?? "", ...(person.contact?.tags ?? [])].join("\n"));
  return words.every((word) => text.includes(word));
}

/** 一个列表：有备注的按最近修改，互动过的按最近互动，都是新的在前。文字按空白分词，每个词都要出现。 */
export function listPeople(people: Iterable<Person>, list: PeopleList, text: string): Person[] {
  const words = fold(text).split(/\s+/).filter((word) => word !== "");
  const time = (p: Person): number => Date.parse(list === "noted" ? p.contact!.updated_at : p.interactions[0]!.at);
  return [...people]
    .filter((p) => (list === "noted" ? hasNotes(p) : p.interactions.length > 0) && matches(p, words))
    .map((p) => ({ p, at: time(p) }))
    .sort((a, b) => b.at - a.at)
    .map(({ p }) => p);
}
