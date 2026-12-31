// 用户档案与互动日志读进内存（契约 §5a、§6）。文件不多，不建索引：打开边栏时读全部，之后只重读变过的文件。
// 读工作空间分批进行（batches.ts），不挡收藏。无法识别的文件跳过并列出，不影响其他。只读，不写。

import { inBatches, type BatchDeps } from "./batches.ts";
import { parseContact, type Contact } from "./contact_format.ts";
import { fileIfExists, isNotFound, type PermissionedDirHandle } from "./fs_types.ts";
import { parseInteractions, type Interaction } from "./interaction_format.ts";
import { createSerial } from "./write_queue.ts";

export type PeopleState = {
  /** 已经读过一遍。 */
  loaded: boolean;
  contacts: readonly Contact[];
  /** 原始记录，包含取消的（显示前用 activeInteractions）。 */
  interactions: readonly Interaction[];
  /** 无法识别、或有认不出的行的文件（相对工作空间根目录）。 */
  errors: readonly string[];
};
export const NO_PEOPLE: PeopleState = { loaded: false, contacts: [], interactions: [], errors: [] };

export type PeopleWorkspace = { handle: PermissionedDirHandle; workspace_id: string };
type FileContent = { signature: string; contact: Contact | null; interactions: Interaction[]; bad: boolean };

const CONTACT = /^contacts\/(\d{1,20})\.json$/;
const MONTH = /^interactions\/\d{4}-\d{2}\.jsonl$/;

export function isPeoplePath(path: string): boolean {
  return CONTACT.test(path) || MONTH.test(path);
}

async function namesIn(root: PermissionedDirHandle, dir: string): Promise<string[]> {
  const paths: string[] = [];
  try {
    for await (const name of (await root.getDirectoryHandle(dir)).keys()) if (isPeoplePath(`${dir}/${name}`)) paths.push(`${dir}/${name}`);
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
  return paths.sort();
}

function parseFile(path: string, text: string): Omit<FileContent, "signature"> {
  const id = CONTACT.exec(path)?.[1];
  if (id === undefined) {
    const { records, bad } = parseInteractions(text);
    return { contact: null, interactions: records, bad: bad > 0 };
  }
  try {
    return { contact: parseContact(text, id), interactions: [], bad: false };
  } catch {
    return { contact: null, interactions: [], bad: true };
  }
}

export type PeopleReaderDeps<W extends PeopleWorkspace> = {
  serial: BatchDeps["serial"];
  clock(): number;
  current(): W | null;
  environmentOk(ws: W): Promise<boolean>;
  set(state: PeopleState): void;
  /** 新发现的无法识别的文件。 */
  onUnrecognized(path: string): void;
  onError(error: unknown): void;
};

export function createPeopleReader<W extends PeopleWorkspace>(deps: PeopleReaderDeps<W>) {
  const reading = createSerial();
  let files = new Map<string, FileContent>();
  /** files 属于哪个工作空间；没有读过时为 null。 */
  let owner: W | null = null;

  async function read(ws: W, only?: readonly string[]): Promise<void> {
    if (deps.current() !== ws) return;
    const partial = only !== undefined && owner === ws;
    const paths = partial ? only.filter(isPeoplePath) : [...(await namesIn(ws.handle, "contacts")), ...(await namesIn(ws.handle, "interactions"))];
    // 文件夹不见了时列出来是空的。
    if (!(await deps.environmentOk(ws))) return;
    const old = owner === ws ? files : new Map<string, FileContent>();
    const next = new Map(partial ? old : []);
    const complete = await inBatches(
      paths,
      { serial: deps.serial, clock: deps.clock, proceed: () => deps.current() === ws, valid: () => deps.environmentOk(ws) },
      async (path): Promise<FileContent | null> => {
        const known = old.get(path);
        try {
          const file = await fileIfExists(ws.handle, path.split("/"));
          // 0 字节是写入没有完成时留下的，当作不存在（契约 §4a）。
          if (file === null || file.size === 0) return null;
          const signature = `${file.lastModified}|${file.size}`;
          return known?.signature === signature ? known : { signature, ...parseFile(path, await file.text()) };
        } catch {
          // 暂时读不出来（被别的程序占用）：留着原来的，下次再读。
          return known ?? { signature: "", contact: null, interactions: [], bad: true };
        }
      },
      (results) => {
        for (const [path, content] of results) {
          if (content === null) next.delete(path);
          else next.set(path, content);
        }
      },
    );
    if (!complete || deps.current() !== ws) return;
    const errors = [...next].flatMap(([path, f]) => (f.bad ? [path] : []));
    for (const path of errors) if (old.get(path)?.bad !== true) deps.onUnrecognized(path);
    files = next;
    owner = ws;
    const contents = [...next.values()];
    deps.set({ loaded: true, contacts: contents.flatMap((f) => f.contact ?? []), interactions: contents.flatMap((f) => f.interactions), errors });
  }

  return {
    /** 重读变过的文件；only：只看这几个。不能在写入队列中等它（它自己要排进写入队列）。 */
    refresh: (ws: W, only?: readonly string[]): Promise<void> => reading(() => read(ws, only)).catch(deps.onError),
    /** 这个工作空间已经读过。 */
    has: (ws: W): boolean => owner === ws,
  };
}
