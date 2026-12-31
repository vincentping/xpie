// 长文的 article.md（契约 §4.2）：写出、读回（边栏排版用）、纯文字（搜索用）。纯函数。
// 读回只认扩展自己写的这几种格式，不是通用的 Markdown 解析；认不出的当作文字，不抛出。

import { isHttpUrl, type ArticleBlock, type ArticleSpan, type TextBlockType } from "../x/article.ts";
import { isPostId, type ArticleMeta, type Meta } from "./material_format.ts";

export type ViewMedia = { type: "media"; file: string; media_type: "photo" | "video" | "animated_gif"; caption: string };
/** 与 ArticleBlock 相同，只有媒体不同：直接是文件路径。 */
export type ViewBlock = Exclude<ArticleBlock, { type: "media" }> | ViewMedia;

const MISSING = "这里的内容没有保存，请看原文";
/** 素材目录 materials/x/<帖子ID>/ 到工作空间根目录。 */
const ROOT = "../../../";
const LINE_BREAK = /\r\n?|[\n\u2028\u2029]/;
/** 标点、符号与空白：放在加粗、斜体的标记外面，否则别的软件不认。 */
const EDGE = /^[\s\p{P}\p{S}]$/u;

// —— 写 ——

/** 让文字按原样显示：在 Markdown 中有含义的字符前加反斜杠。单词中间的 _ 没有含义，不加。 */
function escape(text: string): string {
  return text
    .replace(/[\\`*[\]<>~|]/g, "\\$&")
    .replace(/&(?=#?\w+;)/g, "\\&")
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\_");
}

/** 只在行首有含义的写法：标题、列表、分隔线。整行拼好之后才能判断。 */
function escapeLineStart(line: string): string {
  return line
    .replace(/^(?:#{1,6}|[-+])(?=\s|$)|^[-=]+(?=\s*$)/, "\\$&")
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, "$1\\$2");
}

const oneLine = (text: string): string => text.split(LINE_BREAK).map((line) => line.trim()).filter((line) => line !== "").join(" ");

function escapeUrl(url: string): string {
  return url.replace(/[()<>\\\s\u0000-\u001f]/g, (c) => `%${c === "(" || c === ")" ? c.charCodeAt(0).toString(16) : encodeURIComponent(c).slice(1)}`).replace(/&(?=#?\w+;)/g, "\\&");
}

/** 段内文字与格式，每个元素一行；空行不保留。 */
function renderLines(spans: readonly ArticleSpan[]): string[] {
  let out = "";
  /** out 的末尾是加粗、斜体的结束标记：后面紧接着的一段不能再加标记。 */
  let marked = false;
  const plain = (text: string): void => {
    if (text === "") return;
    out += escape(text);
    marked = false;
  };
  for (let i = 0; i < spans.length; i += 1) {
    const { url, bold, italic } = spans[i]!;
    let text = spans[i]!.text.split(LINE_BREAK).join("\n");
    if (url !== undefined) {
      // 链接内不再加粗：同一个链接被格式分成几段的，合成一个。
      while (spans[i + 1]?.url === url) text += spans[(i += 1)]!.text;
      const core = text.trim();
      const lead = text.length - text.trimStart().length;
      plain(text.slice(0, lead));
      if (core !== "") {
        // 前面的 ! 会让链接变成图片。
        if (out.endsWith("!")) out = `${out.slice(0, -1)}\\!`;
        out += `[${escape(oneLine(core))}](${escapeUrl(url)})`;
        marked = false;
        plain(text.slice(lead + core.length));
      }
      continue;
    }
    const mark = bold === true ? (italic === true ? "***" : "**") : italic === true ? "*" : "";
    const [lead] = /^[\s\p{P}\p{S}]*/u.exec(text)!;
    const chars = mark === "" ? [] : Array.from(text.slice(lead.length));
    while (chars.length > 0 && EDGE.test(chars.at(-1)!)) chars.pop();
    const core = chars.join("");
    if (mark === "" || core === "" || core.includes("\n") || (marked && lead === "")) {
      plain(text);
      continue;
    }
    plain(lead);
    out += `${mark}${escape(core)}${mark}`;
    marked = true;
    plain(text.slice(lead.length + core.length));
  }
  return out
    .split("\n")
    .map((line) => line.trimEnd().replace(/^[ \t]+/, ""))
    .filter((line) => line !== "")
    .map(escapeLineStart);
}

const heading = (level: string, lines: readonly string[]): string => `${level} ${lines.join(" ").replace(/(?<=\s)#+$/, "\\$&")}`;

function renderCode(lang: string, code: string): string {
  const text = code.replace(/\r\n?/g, "\n");
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), ([run]) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
}

function renderMedia(file: string | undefined, caption: string): string {
  const text = escape(oneLine(caption));
  if (file === undefined) return `（${MISSING}${text === "" ? "" : `：${text}`}）`;
  if (file.startsWith("media/images/")) return `![${text}](${ROOT}${file})`;
  return `[${file.startsWith("media/gifs/") ? "GIF" : "视频"}${text === "" ? "" : `：${text}`}](${ROOT}${file})`;
}

/** article.md 的内容。files[i]：XArticle.media[i] 的文件路径（meta.media[].file），没有保存的为 undefined。 */
export function renderArticle(meta: Meta & { article: ArticleMeta }, blocks: readonly ArticleBlock[], files: ReadonlyArray<string | undefined>): string {
  const { rest_id, handle, name } = meta.author;
  const at = handle === null ? "" : `@${handle}`;
  const who = name === null ? at || rest_id : `${name}${at === "" ? "" : ` (${at})`}`;
  const head = [`- 作者：${escape(oneLine(who))}`, `- 原文：<${meta.url}>`, `- 发布时间：${meta.posted_at}`, `- 保存时间：${meta.saved_at}`];
  const parts = [heading("#", [escapeLineStart(escape(oneLine(meta.article.title))) || "长文"]), head.join("\n"), "---"];

  /** 上一块是哪种列表：同类的接着写，中间不空行。 */
  let previous: string | null = null;
  let number = 0;
  const item = (type: "bullet" | "number", lines: readonly string[]): void => {
    number = previous === type ? number + 1 : 1;
    const marker = type === "bullet" ? "- " : `${number}. `;
    const text = marker + lines.join(`  \n${" ".repeat(marker.length)}`);
    if (previous === type) parts.push(`${parts.pop()}\n${text}`);
    else parts.push(text);
  };
  for (const block of blocks) {
    if ("spans" in block) {
      const lines = renderLines(block.spans);
      if (lines.length === 0) continue;
      if (block.type === "bullet" || block.type === "number") item(block.type, lines);
      else if (block.type === "quote") parts.push(`> ${lines.join("  \n> ")}`);
      else if (block.type === "paragraph") parts.push(lines.join("  \n"));
      else parts.push(heading(block.type === "heading1" ? "##" : "###", lines));
    } else if (block.type === "code") parts.push(renderCode(block.lang, block.text));
    else if (block.type === "divider") parts.push("---");
    else if (block.type === "media") parts.push(renderMedia(files[block.media], block.caption));
    else if (block.type === "post") parts.push(`<https://x.com/i/status/${block.post_id}>`);
    else parts.push(renderMedia(undefined, block.text));
    previous = block.type;
  }
  return `${parts.join("\n\n")}\n`;
}

// —— 读 ——

const unescape = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** 转义、链接、加粗与斜体；都不是时取到下一个有含义的字符之前。 */
const INLINE = /\\([!-/:-@[-`{-~])|\[((?:\\.|[^[\]\\\n])+)\]\(((?:\\&|[^()\s\\])+)\)|(\*{1,3})((?:\\.|[^*\\\n])+)\4(?!\*)|([^\\[*]+|[^])/gy;

function parseSpans(text: string): ArticleSpan[] {
  const spans: ArticleSpan[] = [];
  const push = (span: ArticleSpan): void => {
    const last = spans.at(-1);
    if (last !== undefined && last.bold === span.bold && last.italic === span.italic && last.url === span.url) last.text += span.text;
    else spans.push(span);
  };
  for (const [all, escaped, label, address, mark, marked] of text.matchAll(INLINE)) {
    const url = address === undefined ? undefined : unescape(address);
    if (escaped !== undefined) push({ text: escaped });
    else if (label !== undefined && isHttpUrl(url)) push({ text: unescape(label), url });
    else if (mark !== undefined) push({ text: unescape(marked!), ...(mark.length >= 2 ? { bold: true } : {}), ...(mark.length !== 2 ? { italic: true } : {}) });
    else push({ text: label === undefined ? all : unescape(all) });
  }
  return spans;
}

const MEDIA_LINE = /^(!?)\[((?:\\.|[^[\]\\])*)\]\(\.\.\/\.\.\/\.\.\/(media\/(images|gifs|videos)\/\w[\w-]*\/\w[\w.-]*)\)$/;
const MISSING_LINE = new RegExp(`^（${MISSING}(?:：([^\\n]*))?）$`);
const POST_LINE = /^<https:\/\/x\.com\/i\/status\/(\d+)>$/;

/** 单独成段的一行：媒体、嵌入的帖子、没有保存的内容；都不是时为 null。 */
function parseSpecial(line: string): ViewBlock | null {
  const [, image, label = "", file, folder] = MEDIA_LINE.exec(line) ?? [];
  if (file !== undefined && (image === "!") === (folder === "images")) {
    const text = unescape(label);
    if (folder === "images") return { type: "media", file, media_type: "photo", caption: text };
    return { type: "media", file, media_type: folder === "gifs" ? "animated_gif" : "video", caption: text.replace(/^(?:视频|GIF)(?:：|$)/, "") };
  }
  const post = POST_LINE.exec(line)?.[1];
  if (isPostId(post)) return { type: "post", post_id: post };
  const missing = MISSING_LINE.exec(line);
  return missing === null ? null : { type: "missing", text: unescape(missing[1] ?? "") };
}

/** 解析扩展自己写的 article.md，返回开头的 --- 之后的内容；没有 --- 时为 null。 */
export function parseArticleMarkdown(text: string): ViewBlock[] | null {
  const lines = text.split(/\r?\n/);
  const start = lines.indexOf("---");
  if (start < 0) return null;
  const blocks: ViewBlock[] = [];
  /** 正在读的一段文字。 */
  let open: { type: TextBlockType; lines: string[] } | null = null;
  const close = (): void => {
    if (open === null) return;
    const special = open.type === "paragraph" && open.lines.length === 1 ? parseSpecial(open.lines[0]!) : null;
    blocks.push(special ?? { type: open.type, spans: parseSpans(open.lines.join("\n")) });
    open = null;
  };
  const begin = (type: TextBlockType, line: string): void => {
    close();
    open = { type, lines: [line] };
  };
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i]!.trimEnd();
    const current = open as { type: TextBlockType; lines: string[] } | null;
    const fence = /^(`{3,})([^`]*)$/.exec(line);
    const [, marker, rest = ""] = /^(#{2,3}|-|\d{1,9}\.|>) (.*)$/s.exec(line) ?? [];
    if (line === "") close();
    else if (fence !== null) {
      close();
      const code: string[] = [];
      const isEnd = (x: string): boolean => /^`{3,}\s*$/.test(x) && x.trim().length >= fence[1]!.length;
      for (i += 1; i < lines.length && !isEnd(lines[i]!); i += 1) code.push(lines[i]!);
      blocks.push({ type: "code", lang: fence[2]!.trim(), text: code.join("\n") });
    } else if (line === "---") {
      close();
      blocks.push({ type: "divider" });
    } else if (marker === ">") {
      if (current?.type === "quote") current.lines.push(rest);
      else begin("quote", rest);
    } else if (marker !== undefined) begin(marker === "##" ? "heading1" : marker === "###" ? "heading2" : marker === "-" ? "bullet" : "number", rest);
    else if (current !== null && current.type !== "heading1" && current.type !== "heading2") current.lines.push(line.replace(/^[ \t]+/, ""));
    else begin("paragraph", line);
  }
  close();
  return blocks;
}

/** 正文的纯文字（搜索用）：没有标记与转义，含代码与图片说明，不含开头部分与地址。 */
export function articlePlainText(text: string): string {
  return (parseArticleMarkdown(text) ?? [])
    .map((b) => ("spans" in b ? b.spans.map((s) => s.text).join("") : b.type === "media" ? b.caption : b.type === "code" || b.type === "missing" ? b.text : ""))
    .filter((part) => part !== "")
    .join("\n");
}
