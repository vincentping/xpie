// 契约测试：用户档案 contacts/{rest_id}.json（契约 §5a）。
// 模块未实现时显示为 TODO。被测模块 src/lib/workspace/contact_format.ts，接口见 Mod。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

type Contact = { rest_id: string; handle: string | null; name: string | null; tags: string[]; note: string; created_at: string; updated_at: string };
type User = { rest_id: string; handle: string | null; name: string | null };
type Mod = {
  /** 相对工作空间根目录的路径段。rest_id 不是数字字符串时抛出。 */
  contactPath(restId: string): string[];
  /** 解析文件文本；不合规或 rest_id 与文件名不符时抛出。不认识的字段保留在返回的对象上。 */
  parseContact(text: string, restId: string): Contact;
  /** 只改 patch 中给出的字段，同时把 handle、name 更新为 user 的值（为 null 时保留已有的）。标签与备注都没有变化时返回 null；不合规时抛出。不修改传入的对象。 */
  editContact(existing: Contact | null, user: User, patch: { tags?: string[]; note?: string }, now: string): Contact | null;
};
const PATH = join(import.meta.dirname, "..", "..", "src", "lib", "workspace", "contact_format.ts");
const ready = existsSync(PATH);
const m = (ready ? await import(pathToFileURL(PATH).href) : {}) as Mod;
const options = ready ? {} : { todo: "待实现" };

const USER: User = { rest_id: "44196397", handle: "example", name: "Example" };
const T1 = "2026-12-22T08:00:00.000Z";
const T2 = "2026-12-23T08:00:00.000Z";
const FIRST: Contact = { ...USER, tags: ["AI"], note: "", created_at: T1, updated_at: T1 };

test("路径由数字 ID 生成", options, () => {
  assert.deepEqual(m.contactPath("44196397"), ["contacts", "44196397.json"]);
  for (const bad of ["", "example", "../1", "1/2"]) assert.throws(() => m.contactPath(bad), bad);
});

test("第一次加标签时创建；没有内容时不创建", options, () => {
  assert.deepEqual(m.editContact(null, USER, { tags: ["AI"] }, T1), FIRST);
  assert.equal(m.editContact(null, USER, { tags: [], note: "" }, T1), null);
});

test("编辑：只改给出的字段，创建时间不变；改名后更新，名称未知时保留", options, () => {
  assert.deepEqual(m.editContact(FIRST, { ...USER, handle: "renamed", name: null }, { note: "见过面" }, T2), { ...FIRST, handle: "renamed", note: "见过面", updated_at: T2 });
  assert.equal(m.editContact(FIRST, { ...USER, handle: "renamed" }, { tags: ["AI"] }, T2), null, "只有改名不写文件");
  assert.deepEqual(m.editContact(FIRST, USER, { tags: [] }, T2), { ...FIRST, tags: [], updated_at: T2 }, "清空后文件保留");
  assert.equal(FIRST.note, "");
});

test("标签与备注的上限与素材相同", options, () => {
  for (const patch of [{ tags: ["a", "a"] }, { tags: [" a"] }, { tags: [""] }, { tags: Array.from({ length: 51 }, (_, i) => `t${i}`) }, { note: "x".repeat(10001) }]) assert.throws(() => m.editContact(FIRST, USER, patch, T2));
});

test("解析：不合规时抛出；不认识的字段在编辑后保留（§8）", options, () => {
  const text = JSON.stringify({ ...FIRST, future: { a: 1 } });
  assert.deepEqual(m.editContact(m.parseContact(text, USER.rest_id), USER, { note: "新" }, T2), { ...FIRST, future: { a: 1 }, note: "新", updated_at: T2 });
  assert.throws(() => m.parseContact(text, "1"));
  for (const patch of [{ tags: "AI" }, { note: 1 }, { handle: "" }, { created_at: "昨天" }, { updated_at: undefined }]) assert.throws(() => m.parseContact(JSON.stringify({ ...FIRST, ...patch }), USER.rest_id), JSON.stringify(patch));
  for (const bad of ["", "{", "[]", "null"]) assert.throws(() => m.parseContact(bad, USER.rest_id));
});
