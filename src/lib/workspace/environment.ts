// 写入环境的检查：授权、文件夹还在不在、是不是记录的那个工作空间、磁盘是否已满。
// 任务失败时先查环境：环境有问题就暂停整个队列，否则文件夹一移走，所有任务都会被误判为“文件被删除”。

import { colon, t, technical } from "../i18n/index.ts";
import { fileIfExists, type PermissionedDirHandle } from "./fs_types.ts";
import { SUPPORTED_SCHEMA_VERSION, parseWorkspaceJson } from "./workspace_meta.ts";
import type { PauseKind } from "./write_queue.ts";

export type Paused = { kind: PauseKind; reason: string };

export type Environment = {
  permission: PermissionState;
  /** 没有问题时为 null。 */
  problem: Paused | null;
  /** 没有问题时是 workspace.json 的文本与格式版本。 */
  workspaceJson: string | null;
  schemaVersion: number | null;
};

export async function checkEnvironment(handle: PermissionedDirHandle, workspaceId: string): Promise<Environment> {
  const permission = await handle.queryPermission({ mode: "readwrite" }).catch((): PermissionState => "denied");
  const bad = (kind: PauseKind, reason: string): Environment => ({ permission, problem: { kind, reason }, workspaceJson: null, schemaVersion: null });
  if (permission !== "granted") return bad("permission", t("envPermission"));
  let text: string | null;
  try {
    text = (await (await fileIfExists(handle, ["workspace.json"]))?.text()) ?? null;
  } catch {
    return bad("folder", t("envUnreadable"));
  }
  if (text === null) return bad("folder", t("envMissing"));
  const info = parseWorkspaceJson(text);
  if ("error" in info) return bad("folder", t("envInvalid", colon(technical(info.error))));
  if (info.workspace_id !== workspaceId) return bad("folder", t("envOther"));
  if (info.schema_version > SUPPORTED_SCHEMA_VERSION) return bad("folder", t("envTooNew"));
  if (info.schema_version < SUPPORTED_SCHEMA_VERSION) return bad("folder", t("envTooOld"));
  return { permission, problem: null, workspaceJson: text, schemaVersion: info.schema_version };
}

/** 磁盘已满（浏览器配额也报这个）。 */
export function isDiskFull(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "QuotaExceededError";
}

export const diskFull = (): Paused => ({ kind: "disk", reason: t("envDisk") });
