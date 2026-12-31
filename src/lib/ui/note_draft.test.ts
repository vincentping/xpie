import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { executeUpdateContact } from "../workspace/contact_edit.ts";
import { memoryStampStore } from "../workspace/file_stamps.ts";
import { executeUpdateNote, type EditOutcome, type EditResult } from "../workspace/material_edit.ts";
import { createNoteSaver, type NoteState } from "./note_saver.ts";
import { createDraftRestorer, draftSlot, parseDraft, restoreDrafts, type DraftStorage } from "./note_draft.ts";

function memoryStorage(): DraftStorage & { map: Map<string, string>; full: boolean } {
  const map = new Map<string, string>();
  const storage = {
    map,
    full: false,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem(k: string, v: string) {
      if (storage.full) throw new DOMException("x", "QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
  };
  return storage;
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));
const failed = (code: string): EditResult => ({ ok: false, code, reason: "" }) as EditResult;
const fail = (error: unknown): void => assert.fail(String(error));
const user = () => ({ handle: "h", name: "名", existed: false });

test("草稿按工作空间、素材或用户区分；删去后读不到", () => {
  const s = memoryStorage();
  const slot = draftSlot(s, "w1", "material", "1");
  slot.write({ note: "写到一半", base: "旧" });
  assert.equal(slot.read()?.note, "写到一半");
  for (const other of [draftSlot(s, "w2", "material", "1"), draftSlot(s, "w1", "user", "1"), draftSlot(s, "w1", "material", "11")]) assert.equal(other.read(), null);
  slot.remove();
  assert.equal(slot.read(), null);
});

test("存满时去掉旧草稿，不抛出；无法识别的草稿当作没有", () => {
  const s = memoryStorage();
  const slot = draftSlot(s, "w", "material", "1");
  slot.write({ note: "a", base: "" });
  s.full = true;
  slot.write({ note: "ab", base: "" });
  assert.equal(slot.read(), null);
  for (const bad of [null, "", "{", "null", "1", '{"note":1,"base":""}', '{"note":"a"}']) assert.equal(parseDraft(bad), null, String(bad));
});

test("补写：成功与已不在的删去，冲突的留着；只处理这个工作空间的这一种", async () => {
  const s = memoryStorage();
  for (const id of ["1", "2", "3"]) draftSlot(s, "w", "material", id).write({ note: `n${id}`, base: "" });
  draftSlot(s, "other", "material", "4").write({ note: "x", base: "" });
  draftSlot(s, "w", "user", "5", user).write({ note: "x", base: "" });
  s.map.set("note_draft|w|material|../x", JSON.stringify({ note: "a", base: "" }));
  const saved: string[] = [];
  await restoreDrafts(s, "w", "material", async (id) => {
    saved.push(id);
    return id === "1" ? ({ ok: true } as EditResult) : failed(id === "2" ? "missing" : "conflict");
  });
  assert.deepEqual(saved, ["1", "2", "3"]);
  assert.deepEqual([...s.map.keys()].sort(), ["note_draft|other|material|4", "note_draft|w|material|3", "note_draft|w|user|5"]);
});

test("补写期间又输入了：新的草稿不删", async () => {
  const s = memoryStorage();
  const slot = draftSlot(s, "w", "material", "1");
  slot.write({ note: "a", base: "" });
  await restoreDrafts(s, "w", "material", async () => {
    slot.write({ note: "ab", base: "" });
    return { ok: true } as EditResult;
  });
  assert.equal(slot.read()?.note, "ab");
});

function fakeHost() {
  const calls: unknown[][] = [];
  const state = { workspace: { workspace_id: "w" }, lock: "waiting", paused: null, permission: "granted", people: { loaded: false, contacts: [] as Array<{ rest_id: string }>, errors: [] as string[] } };
  const host = {
    state,
    updateNote: async (...args: unknown[]) => (calls.push(["note", ...args]), { ok: true }),
    updateContact: async (...args: unknown[]) => (calls.push(["contact", ...args]), { ok: true }),
  };
  return { host: host as unknown as Parameters<typeof createDraftRestorer>[1], state, calls };
}

test("拿到写入锁、没有暂停才补写；只补一次；用户备注要等档案读完，带上 handle 与名称", async () => {
  const s = memoryStorage();
  draftSlot(s, "w", "material", "1").write({ note: "新", base: "旧" });
  draftSlot(s, "w", "user", "5", user).write({ note: "认识", base: "" });
  const { host, state, calls } = fakeHost();
  const check = createDraftRestorer(s, host, fail);
  check();
  await settle();
  assert.deepEqual(calls, [], "只读的边栏不补写");
  state.lock = "held";
  state.paused = { kind: "disk" } as never;
  check();
  await settle();
  assert.deepEqual(calls, [], "暂停时不补写");
  state.paused = null;
  check();
  check();
  await settle();
  assert.deepEqual(calls, [["note", "1", { note: "新" }, { note: "旧" }]]);
  state.people.loaded = true;
  check();
  await settle();
  assert.deepEqual(calls[1], ["contact", { rest_id: "5", handle: "h", name: "名" }, { note: "认识" }, { note: "" }]);
  assert.equal(calls.length, 2);
  assert.equal(s.map.size, 0);
});

test("用户档案后来被删：草稿也删去，不重建档案；档案读不出来时不当作被删", async () => {
  const s = memoryStorage();
  const had = () => ({ handle: null, name: null, existed: true });
  draftSlot(s, "w", "user", "5", had).write({ note: "a", base: "b" });
  draftSlot(s, "w", "user", "6", had).write({ note: "a", base: "b" });
  const { host, state, calls } = fakeHost();
  Object.assign(state, { lock: "held" });
  state.people.loaded = true;
  state.people.errors.push("contacts/6.json");
  createDraftRestorer(s, host, fail)();
  await settle();
  assert.deepEqual(calls.map((c) => (c[1] as { rest_id: string }).rest_id), ["6"]);
  assert.equal(draftSlot(s, "w", "user", "5").read(), null);
});

// —— 正打开着的编辑器 ——

/** 内存文件夹中的一条素材或一个用户，与一个按 note_editor.ts 的接法保存备注的编辑器（不碰 DOM）。 */
async function editing(kind: "material" | "user") {
  const s = memoryStorage();
  const root = new MemoryDir("ws");
  const stamps = memoryStampStore();
  const path = kind === "material" ? "materials/x/1/note.json" : "contacts/1.json";
  if (kind === "material") await root.externalWrite("materials/x/1/meta.json", "{}");
  const { host, state } = fakeHost();
  Object.assign(state, { lock: "held" });
  state.people.loaded = true;
  const result = async (job: () => Promise<EditOutcome<boolean>>): Promise<EditResult> => {
    if (state.paused !== null) return failed("environment");
    const outcome = await job();
    return outcome.status === "done" ? { ok: true } : failed(outcome.status === "refused" ? outcome.code : "error");
  };
  const write = (note: string, base: string) =>
    result(() =>
      kind === "material"
        ? executeUpdateNote(root, "1", { note }, stamps, { note: base })
        : executeUpdateContact(root, { rest_id: "1", handle: "h", name: "名" }, { note }, stamps, { note: base }, "2026-12-28T08:00:00.000Z"),
    );
  const restored: string[] = [];
  const restore = (_id: unknown, patch: { note: string }, base: { note: string }) => (restored.push(patch.note), write(patch.note, base.note));
  Object.assign(host, { updateNote: restore, updateContact: restore });

  const slot = draftSlot(s, "w", kind, "1", user);
  const box = { value: "" };
  const states: NoteState[] = [];
  const keep = (): void => (saver.dirty() ? slot.write({ note: box.value, base: saver.base() }) : slot.remove());
  const saver = createNoteSaver({
    value: () => box.value,
    save: write,
    onState: (now) => {
      states.push(now);
      if (now.kind === "saved") keep();
    },
    setTimer: () => 0,
    clearTimer: () => {},
  });
  const type = (text: string): void => {
    box.value = text;
    keep();
    saver.edited();
  };
  const release = slot.claim(() => void saver.flush());
  const saved = (): string | undefined => {
    const file = root.file(path);
    return file == null ? undefined : (JSON.parse(file.content) as { note: string }).note;
  };
  return { s, state, slot, saver, type, states, saved, restored, release, check: createDraftRestorer(s, host, fail) };
}

for (const kind of ["material", "user"] as const) {
  test(`暂停后恢复写入时正在输入（${kind}）：打开着的由编辑器自己存，补写不去写，接着输入也不报冲突`, async () => {
    const e = await editing(kind);
    e.state.paused = { kind: "folder" } as never;
    e.check();
    e.type("前半段");
    assert.equal(await e.saver.flush(), false);
    e.state.paused = null;
    e.check();
    e.type("前半段，后半段");
    await settle();
    assert.equal(await e.saver.flush(), true);
    assert.equal(e.saved(), "前半段，后半段");
    assert.deepEqual(e.restored, []);
    assert.ok(!e.states.some((now) => now.kind === "failed" && now.failure.code === "conflict"));
    assert.equal(e.s.map.size, 0);
  });

  test(`恢复写入后不再输入（${kind}）：自动再存一次；草稿因存满而没有也一样`, async () => {
    const e = await editing(kind);
    e.state.paused = { kind: "disk" } as never;
    e.check();
    e.s.full = true;
    e.type("写了一段");
    await e.saver.flush();
    assert.equal(e.slot.read(), null);
    e.state.paused = null;
    e.check();
    await settle();
    assert.equal(e.saved(), "写了一段");
    assert.equal(e.states.at(-1)?.kind, "saved");
  });
}

test("只跳过打开着的那一条；编辑器关闭后照常补写；重新打开时，旧编辑器的关闭不影响新的", async () => {
  const e = await editing("material");
  draftSlot(e.s, "w", "material", "2").write({ note: "另一条", base: "" });
  e.slot.write({ note: "这一条", base: "" });
  const ids: string[] = [];
  const save = async (id: string): Promise<EditResult> => (ids.push(id), { ok: true });
  const reopened = e.slot.claim(() => {});
  e.release();
  await restoreDrafts(e.s, "w", "material", save);
  assert.deepEqual(ids, ["2"]);
  reopened();
  await restoreDrafts(e.s, "w", "material", save);
  assert.deepEqual(ids, ["2", "1"]);
});
