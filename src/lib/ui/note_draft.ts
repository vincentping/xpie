// 备注草稿：输入时同步存进扩展自己的 localStorage，写进文件或用户放弃修改后删去；关闭边栏时来不及写的，下次打开自动补写。
// 按工作空间与素材（或用户）区分，各窗口的边栏共用。草稿带编辑基线：文件已经不是它时不覆盖。内容不进诊断信息。

import type { Host } from "../workspace/host.ts";
import type { EditResult } from "../workspace/material_edit.ts";
import { isPostId } from "../workspace/material_format.ts";

export type DraftKind = "material" | "user";
/** base：编辑基线，开始编辑时文件中的备注。 */
export type NoteDraft = { note: string; base: string };
/** 用户档案另记当时知道的 handle、名称（补写时要写进档案），以及那时有没有档案。 */
export type StoredDraft = NoteDraft & { handle: string | null; name: string | null; existed: boolean };

/** 一条素材或一个用户的草稿。 */
export type DraftSlot = {
  read(): NoteDraft | null;
  write(draft: NoteDraft): void;
  remove(): void;
  /** 编辑器打开着这一条：草稿不由补写去写，恢复写入时改为调用 save，由编辑器自己保存。返回关闭编辑器时调用的函数。 */
  claim(save: () => void): () => void;
};

export type DraftStorage = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

/** 本页正打开着的编辑器：草稿的键 → 让它自己保存。 */
const editors = new Map<string, () => void>();

const prefixOf = (workspaceId: string, kind: DraftKind): string => `note_draft|${workspaceId}|${kind}|`;

export function parseDraft(text: string | null): StoredDraft | null {
  if (text === null) return null;
  try {
    const { note, base, handle, name, existed } = JSON.parse(text) as Record<string, unknown>;
    if (typeof note !== "string" || typeof base !== "string") return null;
    return { note, base, handle: typeof handle === "string" ? handle : null, name: typeof name === "string" ? name : null, existed: existed === true };
  } catch {
    return null;
  }
}

/** user：写草稿时用户现在的 handle、名称与有没有档案；素材不用给。 */
export function draftSlot(storage: DraftStorage, workspaceId: string, kind: DraftKind, id: string, user: () => Omit<StoredDraft, keyof NoteDraft> = () => ({ handle: null, name: null, existed: true })): DraftSlot {
  const key = prefixOf(workspaceId, kind) + id;
  return {
    read: () => parseDraft(storage.getItem(key)),
    write(draft) {
      try {
        storage.setItem(key, JSON.stringify({ ...draft, ...user() } satisfies StoredDraft));
      } catch {
        // 存满了：照常在停止输入后写文件。旧的草稿不是现在的内容，去掉。
        storage.removeItem(key);
      }
    },
    remove: () => storage.removeItem(key),
    claim(save) {
      editors.set(key, save);
      return () => {
        if (editors.get(key) === save) editors.delete(key);
      };
    },
  };
}

/**
 * 补写一种草稿。save 按草稿的基线核对后写文件；素材或用户已经不在（missing）时删去草稿，
 * 其他没有写成的留着，用户打开那条时放回输入框（note_editor.ts）。
 * 正打开着的那一条跳过：编辑器有自己的编辑基线，替它写了，它下一次保存就会误报冲突。
 */
export async function restoreDrafts(storage: DraftStorage, workspaceId: string, kind: DraftKind, save: (id: string, draft: StoredDraft) => Promise<EditResult>): Promise<void> {
  const prefix = prefixOf(workspaceId, kind);
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i)).filter((key) => key !== null && key.startsWith(prefix)) as string[];
  for (const key of keys) {
    const text = storage.getItem(key);
    if (text === null || editors.has(key)) continue;
    const id = key.slice(prefix.length);
    const draft = parseDraft(text);
    if (draft !== null && isPostId(id)) {
      const result = await save(id, draft);
      if (!result.ok && result.code !== "missing") continue;
    }
    // 补写期间用户又输入了：那是新的草稿，不删。
    if (storage.getItem(key) === text) storage.removeItem(key);
  }
}

/**
 * 写入暂停，而且本页没有写入锁、也不是在等锁：没写进文件的草稿不会显示在输入框中，要另外说明。
 * 在等锁时不说明：草稿可能是正在写入的那个窗口里正输入的。
 */
export const writingStopped = ({ paused, lock }: Pick<Host["state"], "paused" | "lock">): boolean => paused !== null && lock === "none";

type DraftHost = Pick<Host, "state" | "updateNote" | "updateContact">;

/**
 * 返回状态变化时调用的函数：边栏拿到写入锁、没有暂停时补写当前工作空间的草稿，每次变成可以写入时做一次；
 * 正打开着的编辑器这时也自己再存一次（暂停期间没有存成的内容，localStorage 存满时没有草稿）。
 * 用户的草稿要等用户档案读完，才知道档案还在不在。
 */
export function createDraftRestorer(storage: DraftStorage, host: DraftHost, onError: (error: unknown) => void): () => void {
  const done: Record<DraftKind, string | null> = { material: null, user: null };

  const saveMaterial = (id: string, draft: StoredDraft): Promise<EditResult> => host.updateNote(id, { note: draft.note }, { note: draft.base });
  const saveUser = async (id: string, draft: StoredDraft): Promise<EditResult> => {
    const { contacts, errors } = host.state.people;
    const contact = contacts.find((c) => c.rest_id === id);
    if (draft.existed && contact === undefined && !errors.includes(`contacts/${id}.json`)) return { ok: false, code: "missing", reason: "" };
    const { handle, name } = draft;
    return host.updateContact({ rest_id: id, handle, name }, { note: draft.note }, { note: draft.base });
  };

  return () => {
    const { workspace, lock, paused, permission, people } = host.state;
    const id = workspace !== null && lock === "held" && paused === null && permission === "granted" ? workspace.workspace_id : null;
    const start = (kind: DraftKind, ready: string | null, save: typeof saveMaterial): void => {
      if (done[kind] === ready) return;
      done[kind] = ready;
      if (ready === null) return;
      for (const [key, saveOpen] of [...editors]) if (key.startsWith(prefixOf(ready, kind))) saveOpen();
      // 换了工作空间时停下：剩下的草稿不属于现在的文件夹。
      const guarded = (key: string, draft: StoredDraft): Promise<EditResult> =>
        host.state.workspace?.workspace_id === ready ? save(key, draft) : Promise.resolve({ ok: false, code: "environment", reason: "" });
      restoreDrafts(storage, ready, kind, guarded).catch(onError);
    };
    start("material", id, saveMaterial);
    start("user", people.loaded ? id : null, saveUser);
  };
}
