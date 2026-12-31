// 备注的自动保存：停止输入一会儿、离开输入框或切换素材时保存；没有保存成功时保留输入的内容。只管时机，不碰界面与文件。

import type { EditResult } from "../workspace/material_edit.ts";

type Failure = Extract<EditResult, { ok: false }>;
export type NoteState = { kind: "idle" } | { kind: "editing" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; failure: Failure };

export type NoteSaverDeps = {
  /** 输入框现在的内容。 */
  value(): string;
  /** base：编辑基线，上次保存成功或载入的内容；文件已经不是它时，host 按冲突处理。 */
  save(text: string, base: string): Promise<EditResult>;
  onState(state: NoteState): void;
  setTimer(job: () => void, ms: number): number;
  clearTimer(id: number): void;
};

/** 停止输入多久后保存（毫秒）。 */
export const NOTE_WAIT_MS = 1000;

export function createNoteSaver(deps: NoteSaverDeps) {
  /** 已经保存的内容（文件中的），也是编辑基线：只在保存成功或换成文件内容（reset）时更新，索引刷新不改它。 */
  let saved = deps.value();
  let timer: number | null = null;
  let running: Promise<boolean> | null = null;

  const dirty = (): boolean => deps.value() !== saved;
  const stopTimer = (): void => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
  };

  async function run(): Promise<boolean> {
    // 保存期间又改了：接着保存最新的。
    while (dirty()) {
      const text = deps.value();
      deps.onState({ kind: "saving" });
      const result = await deps.save(text, saved).catch((error: unknown): EditResult => ({ ok: false, code: "error", reason: String(error) }));
      if (!result.ok) {
        deps.onState({ kind: "failed", failure: result });
        return false;
      }
      saved = text;
      deps.onState({ kind: "saved" });
    }
    return true;
  }

  /** 马上保存还没保存的内容；全部保存好（或没有要保存的）为 true。 */
  function flush(): Promise<boolean> {
    stopTimer();
    if (running === null) {
      running = run().finally(() => {
        running = null;
      });
    }
    return running;
  }

  return {
    dirty,
    flush,
    busy: (): boolean => running !== null,
    /** 输入框的内容变了。 */
    edited(): void {
      stopTimer();
      if (!dirty()) return;
      if (running === null) deps.onState({ kind: "editing" });
      timer = deps.setTimer(() => void flush(), NOTE_WAIT_MS);
    },
    /** 编辑基线。 */
    base: (): string => saved,
    /** 输入框已换成上次没写完的草稿：base 是它的编辑基线。 */
    restore(base: string): void {
      stopTimer();
      saved = base;
    },
    /** 输入框已换成文件中的内容。 */
    reset(): void {
      stopTimer();
      saved = deps.value();
      deps.onState({ kind: "idle" });
    },
    stop: stopTimer,
  };
}

export type NoteSaver = ReturnType<typeof createNoteSaver>;
