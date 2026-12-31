// “用户”页的人：合并、排序、搜索。
import { test } from "node:test";
import assert from "node:assert/strict";
import type { Contact } from "../workspace/contact_format.ts";
import { buildInteraction, type Interaction } from "../workspace/interaction_format.ts";
import { buildPeople, listPeople, personLabel, withLatestName } from "./people.ts";
import { profileUrl } from "./user_detail.ts";

const contact = (rest_id: string, patch: Partial<Contact>): Contact => ({ rest_id, handle: `h${rest_id}`, name: null, tags: [], note: "", created_at: "2026-12-20T00:00:00.000Z", updated_at: "2026-12-20T00:00:00.000Z", ...patch });
let n = 0;
const act = (type: string, user_id: string | null, at: string, post_id = "5", handle: string | null = "act"): Interaction =>
  buildInteraction({ record_id: `${type}_${post_id}_${++n}`, type, post_id, created_post_id: null, at }, { user_id, handle, my_handle: null, text: null, post_text: null });

const CONTACTS = [
  contact("1", { tags: ["设计"], updated_at: "2026-12-21T00:00:00.000Z" }),
  contact("2", { note: "会议上认识 ＡＢＣ", name: "Ada", updated_at: "2026-12-22T00:00:00.000Z" }),
  contact("3", {}),
];

test("有备注的：有标签或备注，按最近修改排序；都清空的不列", () => {
  assert.deepEqual(listPeople(buildPeople(CONTACTS, []).values(), "noted", "").map((p) => p.rest_id), ["2", "1"]);
});

test("互动过的：按最近互动排序；取消了的、不知道对方是谁的不算", () => {
  const people = buildPeople(CONTACTS, [
    act("like", "1", "2026-12-20T01:00:00.000Z", "10"), act("like", "4", "2026-12-21T01:00:00.000Z", "11"),
    act("like", "3", "2026-12-22T01:00:00.000Z", "12"), act("unlike", "3", "2026-12-22T02:00:00.000Z", "12"), act("like", null, "2026-12-22T03:00:00.000Z", "13"),
  ]);
  assert.deepEqual(listPeople(people.values(), "interacted", "").map((p) => p.rest_id), ["4", "1"]);
  assert.equal(people.get("4")?.handle, "act");
  assert.equal(people.get("1")?.handle, "h1", "档案比互动新时用档案中的 handle");
});

test("搜索 handle、名称、标签、备注；全角半角与大小写相同，每个词都要出现", () => {
  const people = [...buildPeople(CONTACTS, []).values()];
  const run = (text: string): string[] => listPeople(people, "noted", text).map((p) => p.rest_id);
  assert.deepEqual([run("@H1"), run("ada"), run("设计"), run("abc 认识"), run("abc 设计")], [["1"], ["2"], ["1"], ["2"], []]);
});

test("用户缓存中较新的名称优先；没有名称时显示 handle", () => {
  const [person] = [...buildPeople([contact("1", { name: "旧名" })], []).values()];
  assert.equal(personLabel(withLatestName(person!, { handle: "new", name: null })), "旧名");
  assert.equal(withLatestName(person!, { handle: "new", name: "新名" }).handle, "new");
  assert.equal(personLabel({ rest_id: "1", handle: "x", name: null }), "@x");
  assert.equal(personLabel({ rest_id: "1", handle: null, name: null }), null);
});

test("主页地址：handle 不合规时用 ID", () => {
  assert.equal(profileUrl({ rest_id: "1", handle: "a_b" }), "https://x.com/a_b");
  assert.equal(profileUrl({ rest_id: "1", handle: "a/b?c" }), "https://x.com/i/user/1");
});
