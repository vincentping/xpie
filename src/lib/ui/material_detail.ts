// 素材详情：原文与译文、长文的正文、媒体、出处、标签与备注、删除。
// 打开一条时生成一次；之后素材变化只更新变化的部分，不打断正在播放的视频与正在输入的内容。

import { errorDetail, language } from "../i18n/index.ts";
import type { EditResult } from "../workspace/material_edit.ts";
import type { QuotedMeta } from "../workspace/material_format.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";
import type { Host } from "../workspace/host.ts";
import { parseArticleMarkdown } from "../workspace/article_markdown.ts";
import { renderArticleBlocks } from "./article_view.ts";
import { askUser } from "./dialog.ts";
import { button, createListRenderer, el, showText } from "./dom.ts";
import { authorName, formatTime, ownText, postUrl, problemText, sourceLine, threadLabel, typeLabel } from "./material_list.ts";
import { bindMedia, type BoundMedia, type MediaElement } from "./media_urls.ts";
import { isWindows, pathForCopy } from "./copy_path.ts";
import { draftSlot, writingStopped } from "./note_draft.ts";
import { createNoteEditor } from "./note_editor.ts";
import { renderQuoted } from "./quoted_view.ts";
import { live, reasonText, t } from "./text.ts";
import { renderTexts, renderThreadPost, type PostTexts } from "./thread_view.ts";

export type DetailOptions = {
  host: Host;
  /** 所有素材用过的标签，常用的在前。 */
  tags(): readonly string[];
  onBack(): void;
  onAuthor(author: MaterialEntry["author"]): void;
  onDeleted(): void;
  /** 执行用户的操作：意外错误显示在界面上。 */
  run(job: () => Promise<unknown>): void;
};

export type MaterialDetail = {
  readonly id: string;
  /** 素材或状态变化后调用。entry 为 null：素材已经不在了。返回 false 表示可以关掉。 */
  update(entry: MaterialEntry | null): boolean;
  /** 保存还没保存的标签与备注；没有保存成功时为 false，并让用户看到原因。 */
  flush(): Promise<boolean>;
  focus(): void;
  close(): void;
};

const megabytes = (bytes: number): string => (bytes / 1048576).toFixed(1);

export function openDetail(doc: Document, win: Window & typeof globalThis, box: HTMLElement, first: MaterialEntry, options: DetailOptions): MaterialDetail {
  const { host, run } = options;
  const id = first.post_id;
  let entry = first;
  let gone = false;
  let deleting = false;
  let closed = false;

  // —— 复制：成功后按钮上短暂显示“已复制” ——
  const copyButton = (label: string, text: () => string, control?: string): HTMLButtonElement => {
    let copied = false;
    const node: HTMLButtonElement = button(
      doc,
      () => t(copied ? "copied" : label),
      () =>
        run(async () => {
          await win.navigator.clipboard.writeText(text());
          const show = (now: boolean): void => {
            copied = now;
            node.textContent = t(copied ? "copied" : label);
          };
          show(true);
          win.setTimeout(() => show(false), 1500);
        }),
      { control },
    );
    return node;
  };

  const copyPathButton = (path: string, control?: string): HTMLButtonElement =>
    copyButton("copyPath", () => pathForCopy(path, isWindows(win.navigator as Navigator & { userAgentData?: { platform?: string } })), control);

  // —— 顶部与出处 ——
  const bar = el(doc, "div", "detail-bar");
  // 窄布局中详情盖住列表，是“返回”；宽布局中列表就在旁边，是“关闭详情”。
  const backButton = button(doc, "", options.onBack, { control: "detail_back" });
  const wide = win.matchMedia("(min-width: 900px)");
  const labelBack = (): void => {
    live(backButton, () => (backButton.textContent = wide.matches ? t("closeDetail") : t("back")));
  };
  labelBack();
  wide.addEventListener("change", labelBack);
  bar.append(backButton);
  const goneLine = el(doc, "p", "error");
  goneLine.hidden = true;
  const who = el(doc, "div", "detail-who");
  const authorButton = button(doc, "", () => options.onAuthor(entry.author));
  live(authorButton, () => {
    authorButton.textContent = authorName(first.author);
    authorButton.title = t("viewUser");
  });
  authorButton.className = "link author";
  authorButton.setAttribute("data-xpie-control", "view_author");
  who.append(authorButton);
  if (first.author.handle !== null && first.author.name !== null) who.append(el(doc, "span", "hint", `@${first.author.handle}`));
  const times = el(doc, "p", "hint", () => t("detailTimes", formatTime(first.posted_at), formatTime(first.saved_at)));
  const link = el(doc, "a", "", () => t("openPost")) as HTMLAnchorElement;
  link.href = postUrl(first);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const source = el(doc, "div", "buttons source");
  source.append(link, copyButton("copySource", () => sourceLine(entry), "copy_source"));

  // —— 原文与译文 ——
  const texts = el(doc, "div", "detail-texts");
  const refreshTexts = createListRenderer<PostTexts>(texts, (data) => renderTexts(doc, data));

  // —— 被引用的帖子 ——
  const quotedBox = el(doc, "div", "");
  const refreshQuoted = createListRenderer<QuotedMeta | null>(quotedBox, (quoted) => (quoted === null ? [] : [renderQuoted(doc, quoted)]));

  // —— 媒体 ——
  const mediaBox = el(doc, "div", "detail-media");
  const mediaError = el(doc, "p", "error");
  mediaError.setAttribute("role", "alert");
  mediaError.hidden = true;
  /** 显示没有做成的原因；换语言后跟着变。 */
  const failed = (line: HTMLElement, key: string, result: Extract<EditResult, { ok: false }>): void => {
    const reason = reasonText(result);
    live(line, () => {
      // 已经清掉的不再写回来。
      if (!line.hidden || line.textContent === "") showText(line, t(key, reason()));
    });
  };
  /** full：显示媒体与路径；inline：在长文的正文里，不带路径；path：已经在正文里显示，只留路径。 */
  type MediaMode = "full" | "inline" | "path";
  type Shown = { key: string; node: HTMLElement; bound: BoundMedia | null; refresh(): void };
  let shown: Shown[] = [];
  let requesting = false;

  const download = (): void =>
    run(async () => {
      requesting = true;
      showText(mediaError, "");
      refreshMedia();
      try {
        const result = await host.downloadMaterial(id);
        if (!result.ok) failed(mediaError, "downloadRefused", result);
      } finally {
        requesting = false;
        refreshMedia();
      }
    });

  function enlarge(file: string): void {
    const viewer = doc.createElement("dialog");
    viewer.className = "viewer";
    const image = doc.createElement("img");
    image.alt = t("mediaPhoto");
    image.title = t("zoomHint");
    const bound = bindMedia(image, file, host, win.URL);
    // 先适应窗口，点一下按原来的大小看。
    image.addEventListener("click", () => viewer.classList.toggle("full"));
    viewer.append(button(doc, t("close"), () => viewer.close()), image);
    viewer.addEventListener("click", (event) => {
      if (event.target === viewer) viewer.close();
    });
    viewer.addEventListener("close", () => {
      bound.hide();
      viewer.remove();
    });
    doc.body.append(viewer);
    viewer.showModal();
    void bound.show();
  }

  function mediaItem(index: number, mode: MediaMode): Shown {
    const media = entry.media[index]!;
    const node = el(doc, "div", "media-item");
    const path = el(doc, "div", "media-path");
    path.append(el(doc, "span", "path", media.file), copyPathButton(media.file));
    if (mode !== "inline") node.append(path);
    if (mode === "path") return { key: "", node, bound: null, refresh: () => {} };
    if (media.exists) {
      const element = doc.createElement(media.type === "photo" ? "img" : "video") as MediaElement;
      element.className = "media-view";
      const missing = el(doc, "p", "hint", t("mediaUnreadable"));
      missing.hidden = true;
      if (media.type === "photo") {
        (element as HTMLImageElement).alt = t("mediaPhoto");
        const zoom = button(doc, "", () => enlarge(media.file));
        zoom.className = "zoom";
        zoom.title = t("zoom");
        zoom.append(element);
        node.append(zoom);
      } else {
        const video = element as HTMLVideoElement;
        if (media.type === "animated_gif") {
          // GIF 是无声循环的 MP4。
          video.muted = true;
          video.loop = true;
          video.autoplay = true;
        } else {
          video.controls = true;
          video.preload = "metadata";
        }
        video.playsInline = true;
        video.setAttribute("aria-label", typeLabel(media.type));
        node.append(video);
      }
      node.append(missing);
      if (mode === "full") node.append(path);
      const bound = bindMedia(element, media.file, host, win.URL);
      const show = (): void => void bound.show().then((ok) => (missing.hidden = ok));
      show();
      return { key: "", node, bound, refresh: () => !missing.hidden && show() };
    }

    const line = el(doc, "span", "");
    const progress = doc.createElement("progress");
    progress.max = 100;
    const start = button(doc, t("downloadMissing"), download, { control: "download_media" });
    start.title = t("downloadHint");
    const row = el(doc, "div", "media-missing");
    row.append(line, start);
    node.append(row, progress);
    if (mode === "full") node.append(path);
    const refresh = (): void => {
      const now = entry.media[index] ?? media;
      const job = host.mediaJob(id, index);
      const active = host.state.materials.download;
      const mine = active !== null && active.post_id === id && active.index === index ? active : null;
      const label = typeLabel(media.type);
      const text =
        job === "active"
          ? mine === null || mine.total === null
            ? t("mediaDownloading", label, megabytes(mine?.received ?? 0))
            : t("mediaDownloadingOf", label, megabytes(mine.received), megabytes(mine.total))
          : job === "waiting"
            ? t("mediaQueued", label)
            : now.status === "failed"
              ? t("mediaFailed", label)
              : now.status === "downloaded"
                ? t("mediaLost", label)
                : t("mediaMissing", label);
      if (line.textContent !== text) line.textContent = text;
      progress.hidden = job !== "active";
      if (mine !== null && mine.total !== null && mine.total > 0) progress.value = Math.min(100, (mine.received / mine.total) * 100);
      else progress.removeAttribute("value");
      start.hidden = job !== null;
      start.disabled = requesting || !editable();
    };
    refresh();
    return { key: "", node, bound: null, refresh };
  }

  // —— 长文 ——
  const articleBox = el(doc, "article", "detail-article");
  articleBox.setAttribute("data-xpie-article", "");
  /** 正文或整串中放媒体的位置：文件不在素材的清单中（article.md 被改过）时 shown 为 null，不去读它。 */
  type Slot = { file: string; box: HTMLElement; shown: Shown | null };
  let slots: Slot[] = [];
  const releaseSlots = (slots: readonly Slot[]): void => {
    for (const slot of slots) {
      slot.shown?.bound?.hide();
      slot.shown = null;
    }
  };
  let articleKey: string | null = null;
  /** 正文没变就不重排：下载进度不会打断正在看的内容。 */
  function refreshArticle(): void {
    const { article } = entry;
    articleBox.hidden = article === null;
    const key = language() + JSON.stringify(article);
    if (key === articleKey) return;
    articleKey = key;
    releaseSlots(slots);
    slots = [];
    articleBox.replaceChildren();
    if (article === null) return;
    articleBox.append(el(doc, "h2", "", article.title.trim() || t("article")));
    const { markdown } = article;
    if (markdown === null) {
      articleBox.append(el(doc, "p", "", article.preview));
      if (!article.full_text) articleBox.append(el(doc, "p", "hint", t("articlePartialHint")));
      return;
    }
    const path = el(doc, "div", "buttons");
    path.append(copyPathButton(`materials/x/${id}/article.md`, "copy_article_path"));
    const blocks = parseArticleMarkdown(markdown);
    const body = el(doc, "div", "article-body");
    // 文件被改得认不出来时，按原样显示文字。
    if (blocks === null) body.append(el(doc, "p", "", markdown));
    else
      body.append(
        ...renderArticleBlocks(doc, blocks, ({ file }) => {
          const box = el(doc, "div", "article-media");
          slots.push({ file, box, shown: null });
          return box;
        }),
      );
    articleBox.append(path, body);
  }
  function refreshSlots(slots: readonly Slot[], mode: MediaMode): void {
    for (const slot of slots) {
      const index = entry.media.findIndex((m) => m.file === slot.file);
      const media = entry.media[index];
      if (media === undefined) {
        if (slot.box.childElementCount === 0) slot.box.append(el(doc, "p", "hint", t("mediaUnreadable")));
        continue;
      }
      const key = `${language()}|${index}|${media.type}|${media.exists}`;
      if (slot.shown?.key !== key) {
        slot.shown?.bound?.hide();
        slot.shown = { ...mediaItem(index, mode), key };
        slot.box.replaceChildren(slot.shown.node);
      }
      slot.shown.refresh();
    }
  }

  // —— 整串的其余各条 ——
  const threadBox = el(doc, "div", "detail-thread");
  const threadTitle = el(doc, "h2", "");
  const threadHint = el(doc, "p", "hint", () => t("threadPartialHint"));
  const threadList = el(doc, "div", "");
  threadBox.append(threadTitle, threadHint, threadList);
  type ThreadPart = { key: string; node: HTMLElement; slots: Slot[] };
  let threadParts: ThreadPart[] = [];
  function refreshThread(): void {
    const { thread } = entry;
    threadBox.hidden = thread === null;
    threadTitle.textContent = thread === null ? "" : threadLabel(thread);
    threadHint.hidden = thread?.complete !== false;
    const old = threadParts;
    threadParts = (thread?.posts ?? []).map((post, i) => {
      const key = language() + JSON.stringify(post);
      if (old[i]?.key === key) return old[i];
      const { node, media } = renderThreadPost(doc, post, i + 2);
      return { key, node, slots: media.map((box, k) => ({ file: entry.media[post.media[k]!]?.file ?? "", box, shown: null })) };
    });
    // 只换变化的：补全整串时，正在播放的视频不会停下。
    for (const part of old) if (!threadParts.includes(part)) releaseSlots(part.slots);
    replaceChanged(threadList, threadParts.map((part) => part.node));
  }

  /** 让 box 里依次是 nodes，已经在原位的不动（移动正在播放的视频会让它停下）。 */
  function replaceChanged(box: HTMLElement, nodes: readonly HTMLElement[]): void {
    nodes.forEach((node, i) => {
      const at = box.children[i];
      if (at === undefined) box.append(node);
      else if (at !== node) at.replaceWith(node);
    });
    while (box.children.length > nodes.length) box.lastElementChild!.remove();
  }

  function refreshMedia(): void {
    if (closed || deleting) return;
    refreshSlots(slots, "inline");
    for (const part of threadParts) refreshSlots(part.slots, "full");
    const inline = new Set(slots.map((s) => s.file));
    // 整串中其余各条的媒体在各自那条下面，这里只有第一条的。
    const elsewhere = new Set(entry.thread?.posts.flatMap((p) => p.media));
    const own = [...entry.media.keys()].filter((i) => !elsewhere.has(i));
    const modes = own.map((i): MediaMode => (inline.has(entry.media[i]!.file) ? "path" : "full"));
    const keys = own.map((i, k) => {
      const m = entry.media[i]!;
      return `${language()}|${modes[k] === "path" ? `path|${m.file}` : `${m.type}|${m.file}|${m.exists}`}`;
    });
    if (keys.length !== shown.length || keys.some((key, i) => key !== shown[i]!.key)) {
      const old = shown;
      shown = keys.map((key, i) => {
        const same = old[i]?.key === key ? old[i] : undefined;
        if (same !== undefined) return same;
        old[i]?.bound?.hide();
        return { ...mediaItem(own[i]!, modes[i]!), key };
      });
      for (const extra of old.slice(keys.length)) extra.bound?.hide();
      replaceChanged(mediaBox, shown.map(({ node }) => node));
    }
    for (const item of shown) item.refresh();
  }
  const releaseMedia = (): void => {
    releaseSlots(slots);
    for (const part of threadParts) releaseSlots(part.slots);
    for (const item of shown) item.bound?.hide();
    shown = [];
    mediaBox.replaceChildren();
  };

  // —— 标签与备注 ——
  const editable = (): boolean => host.state.lock === "held" && !gone && !deleting;
  const editor = createNoteEditor(doc, win, {
    prefix: "",
    read: () => entry,
    save: (patch, expected) => host.updateNote(id, patch, expected),
    acceptFile: () => host.acceptChange(`materials/x/${id}/note.json`),
    editable,
    stopped: () => writingStopped(host.state),
    gone: () => gone,
    suggestions: options.tags,
    draft: draftSlot(win.localStorage, host.state.workspace?.workspace_id ?? "", "material", id),
    run,
  });

  // —— 删除 ——
  const deleteError = el(doc, "p", "error");
  deleteError.setAttribute("role", "alert");
  deleteError.hidden = true;
  const deleteButton = button(
    doc,
    () => t("deleteMaterial"),
    () =>
      run(async () => {
        const files = entry.media.filter((m) => m.exists).length;
        if (!(await askUser(doc, files === 0 ? t("confirmDelete") : t("confirmDeleteMedia", files), t("delete"))) || closed) return;
        deleting = true;
        editor.pause();
        showText(deleteError, "");
        // 正在播放的视频占着文件，先放开。
        releaseMedia();
        refreshState();
        const result = await host.deleteMaterial(id).catch((error: unknown): EditResult => ({ ok: false, code: "error", reason: errorDetail(error) }));
        deleting = false;
        if (result.ok) editor.discardDraft();
        if (closed) return;
        if (result.ok) return options.onDeleted();
        failed(deleteError, "notDeleted", result);
        refreshState();
        refreshMedia();
        editor.resume();
      }),
    { control: "delete_material" },
  );
  deleteButton.classList.add("danger");

  const problem = el(doc, "p", "error");
  function refreshState(): void {
    const can = editable();
    deleteButton.disabled = !can;
    showText(problem, problemText(entry));
    showText(goneLine, gone ? t("materialGone") : "");
    editor.refresh();
  }

  const danger = el(doc, "div", "detail-danger");
  danger.append(deleteButton, deleteError);
  box.replaceChildren(bar, goneLine, who, times, source, problem, texts, quotedBox, articleBox, mediaBox, threadBox, mediaError, ...editor.nodes, danger);
  box.scrollTop = 0;
  box.hidden = false;

  function update(next: MaterialEntry | null): boolean {
    if (closed || deleting) return true;
    if (next === null) {
      // 素材被删除：没有保存的备注留给用户复制，其他情况直接关掉。
      if (!editor.unsaved()) return false;
      gone = true;
    } else {
      gone = false;
      if (next !== entry) {
        entry = next;
        editor.sync();
      }
    }
    refreshTexts({ text: ownText(entry) === "" && entry.article !== null ? null : entry.text, lang: entry.lang, translation: entry.translation?.text ?? null, target: entry.translation?.target ?? null, links: entry.links });
    refreshQuoted(entry.quoted);
    refreshState();
    refreshArticle();
    refreshThread();
    refreshMedia();
    return true;
  }
  update(first);

  return {
    id,
    update,
    flush: async () => gone || deleting || editor.flush(),
    focus: () => box.focus({ preventScroll: true }),
    close() {
      closed = true;
      editor.close();
      wide.removeEventListener("change", labelBack);
      releaseMedia();
      box.hidden = true;
      box.replaceChildren();
    },
  };
}
