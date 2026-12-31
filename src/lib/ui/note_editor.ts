// 标签与备注的编辑器：素材详情与用户详情共用。标签回车就保存，备注自动保存；文件被外部改动时不覆盖；没有保存成功的输入一直保留。

import { errorDetail } from "../i18n/index.ts";
import type { EditResult } from "../workspace/material_edit.ts";
import type { NotePatch } from "../workspace/material_format.ts";
import { button, createListRenderer, el } from "./dom.ts";
import { createNoteSaver, type NoteState } from "./note_saver.ts";
import type { DraftSlot } from "./note_draft.ts";
import { live, reasonText, t } from "./text.ts";

type Failure = Extract<EditResult, { ok: false }>;
/** 输入标签时最多提示几个已有的。 */
const MAX_SUGGESTIONS = 200;

export type NoteEditorOptions = {
  /** 控件名的前缀：素材为空，用户为 user_。 */
  prefix: string;
  /** 文件中现在的内容。 */
  read(): { tags: readonly string[]; note: string };
  /** expected：编辑基线。 */
  save(patch: NotePatch, expected: NotePatch): Promise<EditResult>;
  /** 认可被外部改动过的文件；完成后 read() 是文件里的内容。 */
  acceptFile(): Promise<void>;
  editable(): boolean;
  /** 写入停着（note_draft.ts 的 writingStopped）：有没写进文件的草稿时说明。 */
  stopped(): boolean;
  /** 文件已经不在，不能再载入。 */
  gone(): boolean;
  /** 已经用过的标签，常用的在前。 */
  suggestions(): readonly string[];
  /** 备注的草稿。 */
  draft: DraftSlot;
  /** 标签或备注保存成功，或放弃了没有保存的修改。 */
  onSettled?(): void;
  /** 执行用户的操作：意外错误显示在界面上。 */
  run(job: () => Promise<unknown>): void;
};

const plain = (text: string): string => text.replace(/\r\n?/g, "\n");

export function createNoteEditor(doc: Document, win: Window & typeof globalThis, options: NoteEditorOptions) {
  const { editable, run } = options;
  const first = options.read();
  let closed = false;

  /** 没有保存的原因；文件被外部改动时可以换成文件里的内容，不提供覆盖。 */
  const showFailure = (line: HTMLElement, failure: Failure | null, revert: () => void): void => {
    line.hidden = failure === null;
    line.replaceChildren();
    if (failure === null) return;
    const reason = reasonText(failure);
    line.append(el(doc, "span", "", () => t("notSaved", reason())));
    if (!options.gone()) line.append(button(doc, () => t(failure.code === "conflict" ? "loadFile" : "revertInput"), revert));
  };

  const tagRow = el(doc, "div", "chips");
  const tagInput = doc.createElement("input");
  tagInput.type = "text";
  live(tagInput, () => {
    tagInput.placeholder = t("tagPlaceholder");
    tagInput.setAttribute("aria-label", t("tagPlaceholder"));
  });
  tagInput.setAttribute("data-xpie-control", `${options.prefix}tag_input`);
  const suggestions = doc.createElement("datalist");
  suggestions.id = `${options.prefix}tag-suggestions`;
  tagInput.setAttribute("list", suggestions.id);
  // 中文输入法的第一次回车只是结束组字。
  const tagHint = el(doc, "p", "hint", () => t("tagEnterHint"));
  const tagError = el(doc, "p", "error");
  tagError.setAttribute("role", "alert");
  tagError.hidden = true;

  /** 标签的编辑基线：用户看到的标签。保存成功、载入文件内容，或没有没保存的标签修改时才跟着索引更新。 */
  let tagBase: readonly string[] = [...first.tags];
  /** 没有保存成功的标签修改：一直保留，直到重试成功或用户放弃。 */
  let tagFailure: Failure | null = null;
  /** 标签的修改一次一个：每次都在最新的基线上改。没有在改时为 null；结果为有没有保存成功。 */
  let tagging: Promise<boolean> | null = null;

  const showTagFailure = (): void => showFailure(tagError, tagFailure, () => (tagFailure?.code === "conflict" ? loadTags() : dropTagEdit()));
  /** 放弃这次标签修改：不动还没保存的备注。 */
  const dropTagEdit = (): void => {
    tagFailure = null;
    tagInput.value = "";
    showTagFailure();
    tagBase = [...options.read().tags];
    refreshTags();
    options.onSettled?.();
  };
  /** 被外部改动：认可现在的文件，标签换成文件里的。备注不动。 */
  const loadTags = (): void =>
    run(async () => {
      await options.acceptFile();
      if (closed) return;
      dropTagEdit();
    });
  /** 被外部改动：认可现在的文件，备注换成文件里的。标签不动。 */
  const loadNote = (): void =>
    run(async () => {
      await options.acceptFile();
      if (closed) return;
      dropNoteEdit();
    });
  /** 放弃这次备注修改：换回文件里的，不动标签。 */
  const dropNoteEdit = (): void => {
    note.value = options.read().note;
    saver.reset();
    keepDraft();
  };

  const changeTags = (change: (tags: readonly string[]) => string[], onFailed: () => void = () => {}): void => {
    const before = tagging ?? Promise.resolve(true);
    const job = before.then(async () => {
      const base = tagBase;
      const next = change(base);
      if (closed || JSON.stringify(next) === JSON.stringify(base)) return true;
      const result = await options.save({ tags: next }, { tags: [...base] }).catch((error: unknown): EditResult => ({ ok: false, code: "error", reason: errorDetail(error) }));
      if (closed) return true;
      if (result.ok) {
        tagBase = next;
        tagFailure = null;
      } else {
        tagFailure = result;
        onFailed();
      }
      showTagFailure();
      refreshTags();
      if (result.ok) options.onSettled?.();
      return result.ok;
    });
    tagging = job;
    void job.then(() => {
      if (tagging === job) tagging = null;
    });
  };
  const renderTags = createListRenderer<{ tags: readonly string[]; editable: boolean }>(tagRow, (data) =>
    data.tags.map((tag) => {
      const chip = el(doc, "span", "tag", tag);
      const remove = button(doc, "×", () => changeTags((tags) => tags.filter((x) => x !== tag)), { disabled: !data.editable });
      remove.title = t("removeTag", tag);
      remove.setAttribute("aria-label", remove.title);
      chip.append(remove);
      return chip;
    }),
  );
  const refreshTags = (): void => {
    const hadFocus = tagRow.contains(doc.activeElement);
    renderTags({ tags: tagBase, editable: editable() });
    if (hadFocus && !tagRow.contains(doc.activeElement)) tagInput.focus({ preventScroll: true });
  };
  tagInput.addEventListener("focus", () => {
    suggestions.replaceChildren(
      ...options
        .suggestions()
        .filter((tag) => !tagBase.includes(tag))
        .slice(0, MAX_SUGGESTIONS)
        .map((tag) => {
          const option = doc.createElement("option");
          option.value = tag;
          return option;
        }),
    );
  });
  tagInput.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    const tag = tagInput.value.trim();
    if (tag === "" || !editable()) return;
    tagInput.value = "";
    changeTags(
      (tags) => (tags.includes(tag) ? [...tags] : [...tags, tag]),
      () => {
        if (tagInput.value === "") tagInput.value = tag;
      },
    );
  });

  const note = doc.createElement("textarea");
  note.rows = 5;
  note.value = first.note;
  live(note, () => {
    note.placeholder = t("notePlaceholder");
    note.setAttribute("aria-label", t("noteTitle"));
  });
  note.setAttribute("data-xpie-control", `${options.prefix}note_input`);
  const noteState = el(doc, "span", "hint");
  noteState.setAttribute("role", "status");
  const noteError = el(doc, "p", "error");
  noteError.setAttribute("role", "alert");
  noteError.hidden = true;
  /** 写入停着时草稿不放进只读的输入框（分不清哪些已写进文件），只写明有草稿。 */
  const pendingHint = el(doc, "p", "hint", () => t("notePending"));
  pendingHint.setAttribute("data-xpie-note-pending", "");
  pendingHint.hidden = true;
  /** 只读取草稿，不改动。 */
  const refreshPending = (): void => {
    const draft = options.stopped() ? options.draft.read() : null;
    pendingHint.hidden = draft === null || draft.note === note.value;
  };
  let composing = false;
  const saver = createNoteSaver({
    value: () => note.value,
    save: (text, base) => options.save({ note: text }, { note: base }),
    onState: (state: NoteState) => {
      live(noteState, () => (noteState.textContent = state.kind === "saving" ? t("saving") : state.kind === "saved" ? t("saved") : ""));
      if (state.kind === "saved") keepDraft();
      if (state.kind === "saving" || state.kind === "editing") return;
      showFailure(noteError, state.kind === "failed" ? state.failure : null, () => {
        if (state.kind !== "failed") return;
        if (state.failure.code === "conflict") return loadNote();
        dropNoteEdit();
      });
      if (state.kind !== "failed") options.onSettled?.();
    },
    setTimer: (job, ms) => win.setTimeout(job, ms),
    clearTimer: (timer) => win.clearTimeout(timer),
  });
  /** 每次输入都同步存草稿：马上关闭边栏也不丢。没有要保存的内容时删去。 */
  const keepDraft = (): void => {
    if (saver.dirty()) options.draft.write({ note: note.value, base: saver.base() });
    else options.draft.remove();
  };
  /** 看过有没有草稿。只读的边栏不看：那可能是另一个窗口正在输入的。 */
  let draftChecked = false;
  const loadDraft = (): void => {
    if (draftChecked || !editable()) return;
    draftChecked = true;
    const draft = options.draft.read();
    if (draft === null || saver.dirty()) return;
    if (draft.note === note.value) return options.draft.remove();
    note.value = draft.note;
    saver.restore(draft.base);
    // 按草稿的基线核对：文件没变就写进去，变了就按冲突说明。
    void saver.flush();
  };
  // 恢复写入时由这里保存，不由补写去写（note_draft.ts）。组字中的不存：组完字会自己保存。
  const release = options.draft.claim(() => {
    if (closed || composing || !editable()) return;
    loadDraft();
    void saver.flush();
  });
  note.addEventListener("compositionstart", () => {
    composing = true;
    saver.stop();
  });
  note.addEventListener("compositionend", () => {
    composing = false;
    keepDraft();
    saver.edited();
  });
  note.addEventListener("input", () => {
    if (composing) return;
    keepDraft();
    saver.edited();
  });
  note.addEventListener("blur", () => void saver.flush());
  // 边栏被隐藏或关闭：尽量保存。
  const onHidden = (): void => {
    if (doc.visibilityState === "hidden") void saver.flush();
  };
  doc.addEventListener("visibilitychange", onHidden);

  const tagTitle = el(doc, "h3", "", () => t("tagsTitle"));
  const noteTitle = el(doc, "h3", "");
  noteTitle.append(el(doc, "span", "", () => t("noteTitle")), noteState);

  return {
    nodes: [tagTitle, tagRow, tagInput, suggestions, tagHint, tagError, noteTitle, note, pendingHint, noteError] as HTMLElement[],
    /** 能不能改变了：更新控件。 */
    refresh(): void {
      const can = editable();
      tagInput.disabled = !can;
      tagHint.hidden = !can;
      // 只读时仍可以选中、复制备注。
      note.readOnly = !can;
      loadDraft();
      refreshPending();
      refreshTags();
    },
    /** 文件中的内容变了：没有正在输入的内容时跟着更新；有的话保留编辑基线。之后调用 refresh。 */
    sync(): void {
      const now = options.read();
      if (!saver.dirty() && !saver.busy() && plain(now.note) !== note.value) {
        note.value = now.note;
        saver.reset();
      } else if (saver.dirty() && !saver.busy() && plain(now.note) === note.value) {
        // 文件里已经是输入的内容（打开这条之前开始的补写刚写完）。
        saver.reset();
        keepDraft();
      }
      if (tagging === null && tagFailure === null) tagBase = [...now.tags];
    },
    /** 有没有保存成功的修改。 */
    unsaved: (): boolean => saver.dirty() || tagFailure !== null,
    /** 暂停、继续自动保存（删除素材期间）。 */
    pause: (): void => saver.stop(),
    resume: (): void => saver.edited(),
    /** 保存还没保存的标签与备注；没有保存成功时为 false，并让用户看到原因。takeFocus 为 false 时不抢焦点（不是用户在边栏中的操作）。 */
    async flush(takeFocus = true): Promise<boolean> {
      // 刚按回车的标签也要保存完；没有保存成功的标签修改要重试成功或明确放弃。
      if (tagging !== null) await tagging;
      if (tagFailure !== null) {
        showTagFailure();
        tagError.scrollIntoView({ block: "center" });
        if (takeFocus) tagInput.focus({ preventScroll: true });
        return false;
      }
      if (await saver.flush()) return true;
      noteError.scrollIntoView({ block: "center" });
      if (takeFocus) note.focus({ preventScroll: true });
      return false;
    },
    /** 素材已删除：草稿也不要了。 */
    discardDraft: (): void => options.draft.remove(),
    close(): void {
      closed = true;
      release();
      saver.stop();
      doc.removeEventListener("visibilitychange", onHidden);
    },
  };
}
