// File System Access API 的内存实现，供 lib/workspace/ 的单元测试使用。
// 行为按 Chrome：createWritable 写临时副本、close 时整体替换，abort 或未关闭时原文件不变；
// 找不到时抛出 name 为 NotFoundError 的 DOMException。只实现 fs_types.ts 中的接口。

import type { WsDirHandle, WsFile, WsFileHandle, WsWritable } from "../../src/lib/workspace/fs_types.ts";

type Node = MemoryDir | MemoryFileHandle;

let clock = 1_700_000_000_000;
/** 每次写入的修改时间都不同，便于测试外部改动检测。 */
function tick(): number {
  clock += 1000;
  return clock;
}

function notFound(name: string): DOMException {
  return new DOMException(`找不到 ${name}`, "NotFoundError");
}

export class MemoryFileHandle implements WsFileHandle {
  readonly kind = "file" as const;
  readonly name: string;
  content = "";
  /** 最近一次以字节写入（媒体）时的内容；以文本写入时为 null。 */
  bytes: Uint8Array | null = null;
  lastModified = tick();
  /** 正在打开的写入流数量（观察用）。 */
  openWritables = 0;
  /** 测试可设：下一次 write 时抛出，模拟写入中途失败。 */
  failNextWrite = false;

  constructor(name: string) {
    this.name = name;
  }

  async getFile(): Promise<WsFile> {
    const text = this.content;
    const size = this.bytes !== null ? this.bytes.length : new TextEncoder().encode(text).length;
    return { size, lastModified: this.lastModified, text: async () => text };
  }

  async createWritable(options?: { keepExistingData?: boolean }): Promise<WsWritable> {
    const bytes = options?.keepExistingData ? (this.bytes ?? new TextEncoder().encode(this.content)) : new Uint8Array(0);
    let binary = false;
    let buffer = Array.from(bytes);
    let position = 0;
    let done = false;
    this.openWritables += 1;
    const finish = (): void => {
      done = true;
      this.openWritables -= 1;
    };
    return {
      write: async (data: string | Uint8Array) => {
        if (done) throw new TypeError("写入流已关闭");
        if (this.failNextWrite) {
          this.failNextWrite = false;
          throw new DOMException("模拟写入失败", "InvalidStateError");
        }
        if (typeof data !== "string") binary = true;
        const add = Array.from(typeof data === "string" ? new TextEncoder().encode(data) : data);
        while (buffer.length < position) buffer.push(0);
        buffer = [...buffer.slice(0, position), ...add, ...buffer.slice(position + add.length)];
        position += add.length;
      },
      seek: async (p: number) => {
        position = p;
      },
      close: async () => {
        if (done) throw new TypeError("写入流已关闭");
        finish();
        const out = new Uint8Array(buffer);
        this.bytes = binary ? out : null;
        this.content = new TextDecoder().decode(out);
        this.lastModified = tick();
      },
      abort: async () => {
        if (!done) finish();
      },
    };
  }

  /** 模拟外部编辑器修改。 */
  externalEdit(text: string): void {
    this.content = text;
    this.bytes = null;
    this.lastModified = tick();
  }
}

export class MemoryDir implements WsDirHandle {
  readonly kind = "directory" as const;
  readonly name: string;
  readonly children = new Map<string, Node>();

  constructor(name = "root") {
    this.name = name;
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<WsDirHandle> {
    const node = this.children.get(name);
    if (node instanceof MemoryDir) return node;
    if (node !== undefined) throw new DOMException(`${name} 不是目录`, "TypeMismatchError");
    if (!options?.create) throw notFound(name);
    const dir = new MemoryDir(name);
    this.children.set(name, dir);
    return dir;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<WsFileHandle> {
    const node = this.children.get(name);
    if (node instanceof MemoryFileHandle) return node;
    if (node !== undefined) throw new DOMException(`${name} 不是文件`, "TypeMismatchError");
    if (!options?.create) throw notFound(name);
    const file = new MemoryFileHandle(name);
    this.children.set(name, file);
    return file;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.children.delete(name)) throw notFound(name);
  }

  async *keys(): AsyncIterableIterator<string> {
    for (const key of [...this.children.keys()]) yield key;
  }

  /** 测试用：按路径取文件（不存在时为 undefined）。 */
  file(path: string): MemoryFileHandle | undefined {
    const parts = path.split("/");
    let node: Node | undefined = this;
    for (const part of parts) {
      if (!(node instanceof MemoryDir)) return undefined;
      node = node.children.get(part);
    }
    return node instanceof MemoryFileHandle ? node : undefined;
  }

  /** 测试用：模拟外部程序写入一个文件（逐级创建目录）。 */
  async externalWrite(path: string, text: string): Promise<MemoryFileHandle> {
    const parts = path.split("/");
    let dir: MemoryDir = this;
    for (const part of parts.slice(0, -1)) dir = (await dir.getDirectoryHandle(part, { create: true })) as MemoryDir;
    const file = (await dir.getFileHandle(parts[parts.length - 1], { create: true })) as MemoryFileHandle;
    file.externalEdit(text);
    return file;
  }

  /** 测试用：所有文件的路径。 */
  paths(prefix = ""): string[] {
    const out: string[] = [];
    for (const [name, node] of this.children) {
      if (node instanceof MemoryDir) out.push(...node.paths(`${prefix}${name}/`));
      else out.push(`${prefix}${name}`);
    }
    return out.sort();
  }
}
