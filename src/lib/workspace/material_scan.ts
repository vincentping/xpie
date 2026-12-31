// 从工作空间重建素材索引（契约 §4、§4.1）。只读，不写、不删。
// 扫描 materials/x/*/：有 meta.json 的是素材；只有 note.json 的是“未完成的保存”（提示，不当作素材、不删除）。
// 媒体按 meta.json 中的路径找，以文件是否存在为准；不按文件名反推，也不扫描 media/ 找没被引用的文件。忽略 *.crswap。

import { isNotFound, type WsDirHandle } from "./fs_types.ts";
import { checkQuoted, checkReplyPrefix, isPostId, parseMeta, parseNote, pickLinks, type QuotedMeta, type TextLink, type ArticleMeta, type MediaStatus, type Meta, type MetaMedia, type Translation } from "./material_format.ts";
import { mediaFileExists } from "./material_writer.ts";

/** 整串中第一条以外的一条（契约 §4.4）。media 是素材的 media 中的序号。 */
export type IndexedThreadPost = {
  post_id: string;
  posted_at: string;
  text: string;
  lang: string | null;
  translation: Translation | null;
  media: number[];
  /** 正文开头由 X 自动加上的“@某人 ”，显示时去掉；没有时为空字符串。 */
  reply_prefix: string;
  links: TextLink[];
  quoted: QuotedMeta | null;
  article_title: string | null;
};

export type IndexedMedia = { type: MetaMedia["type"]; file: string; status: MediaStatus; exists: boolean };

/** 索引中的一条素材：界面需要的字段。 */
export type MaterialEntry = {
  post_id: string;
  url: string;
  saved_at: string;
  posted_at: string;
  author: Meta["author"];
  text: string;
  lang: string | null;
  translation: Translation | null;
  /** note.json 中有个人备注（非空）。网页回显用（query_marks）。 */
  noted: boolean;
  tags: string[];
  /** 个人备注全文，没有时为空字符串。 */
  note: string;
  media: IndexedMedia[];
  /** 长文，不是长文时为 null。markdown 是 article.md 的全文；只有摘要、或文件不在时为 null。 */
  article: (ArticleMeta & { markdown: string | null }) | null;
  /** 正文中短链接的真实网址，没有时为空数组；被引用的帖子，没有时为 null（契约 §4.3）。不合规的当作没有。 */
  links: TextLink[];
  quoted: QuotedMeta | null;
  /** 整串，不是整串时为 null。 */
  thread: { complete: boolean; posts: IndexedThreadPost[] } | null;
  /** 媒体是否齐全（契约 §4：“素材已保存”与“媒体是否齐全”分开判断）：视频按需下载，不计入。 */
  media_complete: boolean;
  /** note.json 存在却无法识别、长文的 article.md 不在时的说明（素材仍列出）。技术细节，只有中文；界面显示的由 material_list.ts 的 problemText 生成。 */
  problem: string | null;
  /** note.json 存在却无法识别时才有：具体原因。 */
  note_error?: string;
};

export type ScanResult = {
  materials: MaterialEntry[];
  /** 只有 note.json、没有 meta.json 的目录。 */
  incomplete: string[];
  /** 无法识别的目录：帖子 ID → 原因。 */
  errors: Array<{ post_id: string; reason: string }>;
};

async function dirIfExists(root: WsDirHandle, names: readonly string[]): Promise<WsDirHandle | null> {
  try {
    let dir = root;
    for (const name of names) dir = await dir.getDirectoryHandle(name);
    return dir;
  } catch (error) {
    if (isNotFound(error) || (error as { name?: unknown })?.name === "TypeMismatchError") return null;
    throw error;
  }
}

/** 0 字节的当作不存在：写入没有完成时留下的空文件（material_writer.ts 的 readText）。 */
async function textIfExists(dir: WsDirHandle, name: string): Promise<string | null> {
  try {
    const file = await (await dir.getFileHandle(name)).getFile();
    return file.size === 0 ? null : await file.text();
  } catch (error) {
    if (isNotFound(error) || (error as { name?: unknown })?.name === "TypeMismatchError") return null;
    throw error;
  }
}

/** 按 saved_at 倒序（同一时间按帖子 ID 倒序）。都是 ASCII，直接比较：上万条时比 localeCompare 快得多。 */
export function sortMaterials(list: MaterialEntry[]): MaterialEntry[] {
  const newer = (a: string, b: string): number => (a === b ? 0 : a > b ? -1 : 1);
  return list.sort((a, b) => newer(a.saved_at, b.saved_at) || newer(a.post_id, b.post_id));
}

/** 读一条素材目录的结果。none：不是素材（没有 meta.json 与 note.json，或目录不在）。 */
export type ScannedMaterial = { kind: "material"; entry: MaterialEntry } | { kind: "incomplete" } | { kind: "none" } | { kind: "error"; reason: string };

export async function scanMaterial(root: WsDirHandle, postId: string): Promise<ScannedMaterial> {
  const dir = await dirIfExists(root, ["materials", "x", postId]);
  if (dir === null) return { kind: "none" };
  const metaText = await textIfExists(dir, "meta.json");
  const noteText = await textIfExists(dir, "note.json");
  if (metaText === null) return noteText === null ? { kind: "none" } : { kind: "incomplete" };
  let meta: Meta;
  try {
    meta = parseMeta(metaText, postId);
  } catch (error) {
    return { kind: "error", reason: `meta.json 无法识别：${String(error)}` };
  }
  let translation: Translation | null = null;
  let tags: string[] = [];
  let noteBody = "";
  let translations: Record<string, Translation> = {};
  let problem: string | null = null;
  let noteError: string | null = null;
  if (noteText !== null) {
    try {
      const note = parseNote(noteText);
      translation = note.translation;
      translations = note.thread_translations ?? {};
      tags = note.tags;
      noteBody = note.note;
    } catch (error) {
      noteError = String(error);
      problem = `note.json 无法识别：${noteError}`;
    }
  }
  let article: MaterialEntry["article"] = null;
  if (meta.article !== undefined) {
    const { id, title, preview, full_text } = meta.article;
    article = { id, title, preview, full_text, markdown: full_text ? await textIfExists(dir, "article.md") : null };
    if (full_text && article.markdown === null) problem = [problem, "article.md 不在了：长文的正文读不出来"].filter((x) => x !== null).join("；");
  }
  const media: IndexedMedia[] = [];
  for (const m of meta.media) {
    let exists = false;
    try {
      exists = await mediaFileExists(root, m.file);
    } catch {
      exists = false;
    }
    media.push({ type: m.type, file: m.file, status: m.status, exists });
  }
  return {
    kind: "material",
    entry: {
      post_id: meta.post_id,
      url: meta.url,
      saved_at: meta.saved_at,
      posted_at: meta.posted_at,
      author: { rest_id: meta.author.rest_id, handle: meta.author.handle, name: meta.author.name },
      text: meta.text,
      lang: meta.lang,
      translation,
      noted: noteBody.trim() !== "",
      tags,
      note: noteBody,
      media,
      article,
      links: pickLinks(meta.links, meta.text),
      quoted: checkQuoted(meta.quoted),
      thread:
        meta.thread === undefined
          ? null
          : {
              complete: meta.thread.complete,
              posts: meta.thread.posts.map((p) => ({
                post_id: p.post_id,
                posted_at: p.posted_at,
                text: p.text,
                lang: p.lang,
                translation: (Object.hasOwn(translations, p.post_id) ? translations[p.post_id] : null) ?? null,
                media: p.media,
                reply_prefix: checkReplyPrefix(p.reply_prefix, p.text) ?? "",
                links: pickLinks(p.links, p.text),
                quoted: checkQuoted(p.quoted),
                article_title: typeof p.article_title === "string" ? p.article_title : null,
              })),
            },
      media_complete: media.every((m) => m.exists || m.type === "video"),
      problem,
      ...(noteError === null ? {} : { note_error: noteError }),
    },
  };
}

/** materials/x/ 下的素材目录名（帖子 ID），只列目录、不读文件。 */
export async function listMaterialIds(root: WsDirHandle): Promise<string[]> {
  const base = await dirIfExists(root, ["materials", "x"]);
  if (base === null) return [];
  const names: string[] = [];
  for await (const name of base.keys()) if (isPostId(name)) names.push(name);
  return names.sort();
}

/** 一次扫描整个 materials/x/（测试用；边栏分批读，见 material_indexer.ts）。 */
export async function scanMaterials(root: WsDirHandle): Promise<ScanResult> {
  const result: ScanResult = { materials: [], incomplete: [], errors: [] };
  for (const name of await listMaterialIds(root)) {
    const found = await scanMaterial(root, name);
    if (found.kind === "material") result.materials.push(found.entry);
    else if (found.kind === "incomplete") result.incomplete.push(name);
    else if (found.kind === "error") result.errors.push({ post_id: name, reason: found.reason });
  }
  sortMaterials(result.materials);
  return result;
}
