// 边栏的文字：文案见 lib/i18n/。页面中的固定文字写成 data-i18n="<键>"、data-i18n-title="<键>"。
// 切换语言时不重新加载页面（正在写的备注、标签不能丢）：每次状态变化都会重新生成的文字自然是新的，只生成一次的用 live 登记。

import type { EditResult } from "../workspace/material_edit.ts";
import { colon, language, t, type Language } from "../i18n/index.ts";

export { t };

/** 节点 → 换语言后重新写它的文字。 */
const updates = new WeakMap<Node, () => void>();

/** 马上写一次，换语言后再写。一个节点登记一次，后来的替换前面的。 */
export function live<T extends Node>(node: T, write: (node: T) => void): T {
  updates.set(node, () => write(node));
  write(node);
  return node;
}

/** 按现在的语言重新写 root 里的固定文字与登记过的文字。 */
export function localize(root: ParentNode): void {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("*"))) {
    const { i18n, i18nTitle } = element.dataset ?? {};
    if (i18n !== undefined) element.textContent = t(i18n);
    if (i18nTitle !== undefined) {
      const text = t(i18nTitle);
      element.title = text;
      element.setAttribute("aria-label", text);
    }
    updates.get(element)?.();
  }
}

const REASONS: Record<Extract<EditResult, { ok: false }>["code"], string | null> = {
  read_only: "editReadOnly",
  conflict: "fileModified",
  missing: "editMissing",
  invalid: "editInvalid",
  environment: null,
  error: null,
};

/** 编辑没有做成的原因，接在外层那句话后面。原因是已经写好的文字：换语言后改用同一类原因的概括。 */
export function reasonText({ code, reason }: Extract<EditResult, { ok: false }>, written: Language = language()): () => string {
  return () => {
    if (language() === written) return colon(reason);
    const key = REASONS[code];
    return key === null ? "" : colon(t(key));
  };
}
