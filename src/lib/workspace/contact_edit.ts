// 边栏中编辑用户的标签与备注（契约 §5a，规则同素材）：在串行队列中执行，不经过待写队列，不覆盖被外部改动的文件。

import { contactPath, editContact, parseContact, type Contact, type ContactUser } from "./contact_format.ts";
import type { StampStore } from "./file_stamps.ts";
import type { WsDirHandle } from "./fs_types.ts";
import { outcomeOf, type EditOutcome } from "./material_edit.ts";
import { checkNotePatch, formatMaterialJson, isPostId, noteDiffers, type NotePatch } from "./material_format.ts";
import { Conflict, readText, writeChecked } from "./material_writer.ts";

/** 返回是否写了文件。expected：编辑基线，要改的字段在用户开始编辑时的值；文件中已经不同就按冲突处理。 */
export function executeUpdateContact(root: WsDirHandle, user: ContactUser, patch: NotePatch, stamps: StampStore, expected: NotePatch, now: string): Promise<EditOutcome<boolean>> {
  return outcomeOf(async () => {
    if (!isPostId(user.rest_id)) return { status: "refused", code: "missing", reason: "不知道这个用户的 ID" };
    let checked: NotePatch;
    try {
      checked = checkNotePatch(patch);
    } catch (error) {
      return { status: "refused", code: "invalid", reason: (error as Error).message };
    }
    const segments = contactPath(user.rest_id);
    const path = segments.join("/");
    const text = await readText(root, segments);
    let existing: Contact | null = null;
    if (text !== null) {
      try {
        existing = parseContact(text, user.rest_id);
      } catch (error) {
        throw new Conflict("UnrecognizedFileError", path, `文件内容无法识别，没有覆盖：${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const next = editContact(existing, user, checked, now);
    // 文件里已经是要写的内容（如草稿写完、还没删去时关闭了边栏）：不用写，也不算冲突。
    if (next === null) return { status: "done", value: false };
    if (noteDiffers(existing, expected)) throw new Conflict("ExternalModifiedError", path, "文件被外部修改，没有覆盖");
    await writeChecked(root, segments, formatMaterialJson(next), stamps);
    return { status: "done", value: true };
  });
}
