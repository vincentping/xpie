// File System Access API 中本模块用到的子集。真实的 FileSystemDirectoryHandle 满足这些接口；
// 单元测试用 tests/helpers/memory_fs.ts 的内存实现。

export interface WsFile {
  readonly size: number;
  readonly lastModified: number;
  text(): Promise<string>;
}

export interface WsWritable {
  /** 文本按 UTF-8 写入；媒体下载按收到的字节块写入（流式）。 */
  write(data: string | Uint8Array): Promise<void>;
  seek(position: number): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface WsFileHandle {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<WsFile>;
  createWritable(options?: { keepExistingData?: boolean; mode?: string }): Promise<WsWritable>;
}

export interface WsDirHandle {
  readonly kind: "directory";
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<WsDirHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<WsFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  keys(): AsyncIterableIterator<string>;
}

/** 浏览器里的目录句柄另有授权相关方法（类型库中还没有）。 */
export interface PermissionedDirHandle extends WsDirHandle {
  queryPermission(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
  requestPermission(descriptor: { mode: "read" | "readwrite" }): Promise<PermissionState>;
}

export function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "NotFoundError";
}

// 路径段只允许这些字符：路径都由扩展根据校验过的 ID 生成，这里再挡一次。
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

export function isSafeSegment(segment: string): boolean {
  return SEGMENT.test(segment) && segment !== "." && segment !== "..";
}

function checkSegments(segments: readonly string[]): void {
  if (segments.length === 0) throw new Error("路径为空");
  for (const s of segments) if (!isSafeSegment(s)) throw new Error(`路径段不合规：${JSON.stringify(s)}`);
}

/** 工作空间内的文件句柄；create 为 true 时逐级创建目录与文件。不存在时抛出 NotFoundError。 */
export async function fileAt(root: WsDirHandle, segments: readonly string[], create: boolean): Promise<WsFileHandle> {
  checkSegments(segments);
  let dir = root;
  for (const name of segments.slice(0, -1)) dir = await dir.getDirectoryHandle(name, { create });
  return dir.getFileHandle(segments[segments.length - 1], { create });
}

/** 文件不存在时返回 null。 */
export async function fileIfExists(root: WsDirHandle, segments: readonly string[]): Promise<WsFile | null> {
  try {
    return await (await fileAt(root, segments, false)).getFile();
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** 整体写入（createWritable 写临时文件、关闭时替换，契约 §4a）。 */
export async function writeWhole(handle: WsFileHandle, text: string): Promise<void> {
  const writable = await handle.createWritable();
  try {
    await writable.write(text);
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  await writable.close();
}

/** 追加到文件末尾：保留原有内容，定位到末尾再写，关闭时替换（JSONL 只追加）。 */
export async function appendText(handle: WsFileHandle, text: string): Promise<void> {
  const size = (await handle.getFile()).size;
  const writable = await handle.createWritable({ keepExistingData: true });
  try {
    await writable.seek(size);
    await writable.write(text);
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  await writable.close();
}
