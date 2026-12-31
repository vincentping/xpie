// 管理页统一的询问对话框：<dialog>，按文本显示，同一时间只有一个。不用浏览器自带的对话框。

import { button, el } from "./dom.ts";
import { t } from "./text.ts";

/** 问一个问题；点确定为 true，点取消或按 Esc 为 false。 */
export function askUser(doc: Document, text: string, okLabel = t("ok")): Promise<boolean> {
  const dialog = doc.createElement("dialog");
  const message = el(doc, "p", "", text);
  message.style.whiteSpace = "pre-wrap";
  const row = el(doc, "div", "buttons");
  row.append(button(doc, t("cancel"), () => dialog.close(""), { control: "dialog_cancel" }), button(doc, okLabel, () => dialog.close("ok"), { control: "dialog_confirm" }));
  dialog.append(message, row);
  // 上一个还开着时先按取消关掉。
  for (const open of Array.from(doc.querySelectorAll<HTMLDialogElement>("dialog[open]"))) open.close("");
  doc.body.append(dialog);
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      dialog.remove();
      resolve(dialog.returnValue === "ok");
    });
    dialog.showModal();
  });
}
