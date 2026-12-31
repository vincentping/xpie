import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeNode, fakeDocument } from "../../../tests/helpers/fake_document.ts";
import { MemoryDir } from "../../../tests/helpers/memory_fs.ts";
import { executeUpdateContact } from "../workspace/contact_edit.ts";
import { memoryStampStore } from "../workspace/file_stamps.ts";
import { executeUpdateNote, type EditOutcome, type EditResult } from "../workspace/material_edit.ts";
import { createDraftRestorer, draftSlot, writingStopped, type DraftKind, type DraftStorage } from "./note_draft.ts";
import { createNoteEditor } from "./note_editor.ts";

(globalThis as { chrome?: unknown }).chrome ??= { i18n: { getMessage: (key: string) => key, getUILanguage: () => "zh-CN" } };

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 5));

/** 打开边栏时的一条素材或一个用户：文件中的备注是“文件里的”，草稿以 base 为基线。写入停着。 */
async function opened(kind: DraftKind, note: string | null, base = "文件里的") {
  const map = new Map<string, string>();
  const storage: DraftStorage = {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
  const root = new MemoryDir("ws");
  const path = kind === "material" ? "materials/x/1/note.json" : "contacts/1.json";
  const at = "2026-12-28T08:00:00.000Z";
  const who = { rest_id: "1", handle: "h", name: "名" };
  await root.externalWrite("materials/x/1/meta.json", "{}");
  await root.externalWrite(path, JSON.stringify(kind === "material" ? { translation: null, tags: [], note: "文件里的" } : { ...who, tags: [], note: "文件里的", created_at: at, updated_at: at }));
  const state = { workspace: { workspace_id: "w" }, lock: "none", paused: { kind: "permission", reason: "" } as unknown, permission: "prompt", people: { loaded: true, contacts: [{ rest_id: "1" }], errors: [] } };
  const stamps = memoryStampStore();
  const save = async (patch: { note?: string }, expected: { note?: string }): Promise<EditResult> => {
    const outcome: EditOutcome<boolean> = kind === "material" ? await executeUpdateNote(root, "1", patch, stamps, expected) : await executeUpdateContact(root, who, patch, stamps, expected, at);
    return outcome.status === "done" ? { ok: true } : ({ ok: false, code: outcome.status === "refused" ? outcome.code : "error", reason: "" } as EditResult);
  };
  const unused = (): never => assert.fail("正打开着的由编辑器自己保存");
  const host = { state, updateNote: unused, updateContact: unused } as unknown as Parameters<typeof createDraftRestorer>[1];
  const slot = draftSlot(storage, "w", kind, "1", () => ({ handle: "h", name: "名", existed: true }));
  if (note !== null) slot.write({ note, base });
  const before = [...map];
  const editor = createNoteEditor(fakeDocument, globalThis as unknown as Window & typeof globalThis, {
    prefix: "",
    read: () => ({ tags: [], note: "文件里的" }),
    save,
    acceptFile: async () => {},
    editable: () => state.lock === "held",
    stopped: () => writingStopped(host.state),
    gone: () => false,
    suggestions: () => [],
    draft: slot,
    run: (job) => void job(),
  });
  const nodes = editor.nodes as unknown as FakeNode[];
  const hint = nodes.find((n) => n.attributes.has("data-xpie-note-pending"))!;
  const restore = createDraftRestorer(storage, host, (error) => assert.fail(String(error)));
  return {
    state,
    map,
    before,
    box: nodes.find((n) => n.tag === "textarea")!,
    text: () => nodes.filter((n) => !n.hidden).map((n) => n.textContent).join("\n"),
    /** 状态变化时边栏做的事，次序同 manager.ts。 */
    render(): boolean {
      editor.refresh();
      restore();
      return !hint.hidden;
    },
    hint: () => !hint.hidden,
    saved: () => (JSON.parse(root.file(path)!.content) as { note: string }).note,
  };
}

for (const kind of ["material", "user"] as const) {
  test(`写入停着、有草稿（${kind}）：写明有草稿，不显示内容，不改草稿；恢复写入后说明消失，草稿写进文件`, async () => {
    const e = await opened(kind, "草稿的内容");
    assert.equal(e.render(), true);
    assert.ok(e.text().includes("notePending"));
    assert.ok(!e.text().includes("草稿的内容"));
    assert.equal(e.box.value, "文件里的");
    assert.deepEqual([...e.map], e.before);
    Object.assign(e.state, { lock: "held", paused: null, permission: "granted" });
    assert.equal(e.render(), false);
    await settle();
    assert.equal(e.saved(), "草稿的内容");
    assert.equal(e.box.value, "草稿的内容");
    assert.equal(e.map.size, 0);
  });

  test(`另一个窗口正在写入（${kind}）：不说明；没有暂停、没有草稿、草稿与显示的相同时也不说明`, async () => {
    const e = await opened(kind, "草稿的内容");
    e.state.lock = "waiting";
    assert.equal(e.render(), false);
    Object.assign(e.state, { lock: "none", paused: null });
    assert.equal(e.render(), false);
    assert.deepEqual([...e.map], e.before);
    assert.equal((await opened(kind, null)).render(), false);
    assert.equal((await opened(kind, "文件里的", "更早的")).render(), false);
  });

  test(`停着时文件被外部改动过（${kind}）：恢复写入后按冲突说明，不覆盖，草稿留着`, async () => {
    const e = await opened(kind, "草稿的内容", "更早的");
    assert.equal(e.render(), true);
    Object.assign(e.state, { lock: "held", paused: null, permission: "granted" });
    assert.equal(e.render(), false);
    await settle();
    assert.equal(e.hint(), false);
    assert.ok(e.text().includes("loadFile"));
    assert.equal(e.saved(), "文件里的");
    assert.equal(e.map.size, 1);
  });
}
