// 写入环境的检查：授权、文件夹还在不在、是不是记录的那个工作空间、磁盘是否已满。
// 任务失败时先查环境：环境有问题就暂停整个队列，否则文件夹一移走，所有任务都会被误判为“文件被删除”。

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
  if (permission !== "granted") return bad("permission", "没有这个文件夹的授权");
  let text: string | null;
  try {
    text = (await (await fileIfExists(handle, ["workspace.json"]))?.text()) ?? null;
  } catch {
    return bad("folder", "文件夹读不到（被移动、改名或删除？）");
  }
  if (text === null) return bad("folder", "文件夹不见了，或里面没有 workspace.json（被移动、改名或删除？）");
  const info = parseWorkspaceJson(text);
  if ("error" in info) return bad("folder", `workspace.json 无法识别：${info.error}`);
  if (info.workspace_id !== workspaceId) return bad("folder", "这个文件夹不是原来的工作空间（workspace_id 不符）");
  if (info.schema_version > SUPPORTED_SCHEMA_VERSION) return bad("folder", "工作空间的格式版本高于本扩展支持的版本，请升级扩展");
  if (info.schema_version < SUPPORTED_SCHEMA_VERSION) return bad("folder", "这是开发期的工作空间，请选择一个新的文件夹");
  return { permission, problem: null, workspaceJson: text, schemaVersion: info.schema_version };
}

/** 磁盘已满（浏览器配额也报这个）。 */
export function isDiskFull(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "QuotaExceededError";
}

export const DISK_FULL: Paused = { kind: "disk", reason: "磁盘空间不够" };
