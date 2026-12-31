// 用户详情：名称、标签与备注、互动时间线、存过的帖子。
// 打开一个人时生成一次；之后只更新变化的部分，不打断正在输入的内容。

import { joinItems, language } from "../i18n/index.ts";
import type { Host } from "../workspace/host.ts";
import type { ActionType } from "../x/actions.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";
import { button, createListRenderer, el, showText } from "./dom.ts";
import { expandLinks } from "./linked_text.ts";
import { excerpt, formatTime, postUrl, renderCard } from "./material_list.ts";
import { createThumbLoader } from "./media_urls.ts";
import { draftSlot, writingStopped } from "./note_draft.ts";
import { createNoteEditor } from "./note_editor.ts";
import type { WideLayout } from "./panel_zoom.ts";
import { personLabel, type Person } from "./people.ts";
import { live, t } from "./text.ts";

/** 时间线、存过的帖子先显示多少条；点“显示更多”再加这么多。 */
const PAGE = 50;
const TYPE_LABELS: Record<ActionType, string> = { like: "actLike", unlike: "actUnlike", reply: "actReply", quote: "actQuote", repost: "actRepost", unrepost: "actUnrepost", bookmark: "actBookmark", unbookmark: "actUnbookmark" };

export type UserDetailOptions = {
  host: Host;
  wide: WideLayout;
  tags(): readonly string[];
  onBack(): void;
  /** 标签或备注保存成功，或放弃了没有保存的修改。 */
  onSettled(): void;
  onMaterial(postId: string): void;
  run(job: () => Promise<unknown>): void;
};
export type UserDetail = {
  readonly id: string;
  /** materials 为 null：素材索引还没有读完。pinned：用户自己点开的，有“返回”；跟随浏览显示的没有。 */
  update(person: Person, materials: readonly MaterialEntry[] | null, pinned: boolean): void;
  /** 恢复授权后重新读缩略图。 */
  retry(): void;
  /** takeFocus 为 false：没有保存成功时只显示原因，不抢焦点。 */
  flush(takeFocus: boolean): Promise<boolean>;
  focus(): void;
  close(): void;
};

/** 显示名称；都不知道时用 ID。 */
export const nameOf = (person: Person): string => personLabel(person) ?? t("userId", person.rest_id);

/** X 主页的地址。handle 可能来自被改过的文件，不合规时用 ID 打开。 */
export function profileUrl(person: Pick<Person, "rest_id" | "handle">): string {
  return person.handle !== null && /^[A-Za-z0-9_]{1,50}$/.test(person.handle) ? `https://x.com/${person.handle}` : `https://x.com/i/user/${person.rest_id}`;
}

export function openUserDetail(doc: Document, win: Window & typeof globalThis, box: HTMLElement, first: Person, options: UserDetailOptions): UserDetail {
  const { host, run, wide } = options;
  let person = first;
  let materials: readonly MaterialEntry[] | null = null;
  let timelineMax = PAGE;
  let materialMax = PAGE;
  const thumbs = createThumbLoader(win, box, host);

  const outside = (text: string, href: string): HTMLAnchorElement => {
    const link = el(doc, "a", "", text) as HTMLAnchorElement;
    link.href = href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  };

  const bar = el(doc, "div", "detail-bar");
  const back = button(doc, "", options.onBack, { control: "user_back" });
  const labelBack = (): void => void live(back, () => (back.textContent = wide.matches ? t("closeDetail") : t("back")));
  labelBack();
  const stopLabel = wide.onChange(labelBack);
  bar.append(back);

  const who = el(doc, "div", "detail-who");
  const renderWho = createListRenderer<{ name: string; handle: string | null; href: string }>(who, ({ name, handle, href }) => {
    const link = outside(name, href);
    link.className = "author";
    link.title = t("openProfile");
    link.setAttribute("data-xpie-control", "open_profile");
    const at = handle === null ? null : `@${handle}`;
    return at === null || at === name ? [link] : [link, el(doc, "span", "hint", at)];
  });
  const problem = el(doc, "p", "error");
  problem.hidden = true;

  const editor = createNoteEditor(doc, win, {
    prefix: "user_",
    read: () => person.contact ?? { tags: [], note: "" },
    save: (patch, expected) => host.updateContact({ rest_id: person.rest_id, handle: person.handle, name: person.name }, patch, expected),
    acceptFile: () => host.acceptChange(`contacts/${first.rest_id}.json`),
    editable: () => host.state.lock === "held" && host.state.people.loaded,
    stopped: () => writingStopped(host.state),
    gone: () => false,
    suggestions: options.tags,
    draft: draftSlot(win.localStorage, host.state.workspace?.workspace_id ?? "", "user", first.rest_id, () => ({ handle: person.handle, name: person.name, existed: person.contact !== null })),
    onSettled: options.onSettled,
    run,
  });

  const timelineTitle = el(doc, "h3", "");
  const noTimeline = el(doc, "p", "hint");
  const timeline = el(doc, "ul", "plain timeline");
  type Row = { id: string; type: ActionType; at: string; my: string | null; text: string | null; post: string | null; post_id: string };
  const renderTimeline = createListRenderer<Row[]>(timeline, (rows) =>
    rows.map((row) => {
      const item = el(doc, "li", "row-item");
      item.setAttribute("data-xpie-interaction", row.type);
      const head = el(doc, "div", "act-head");
      head.append(el(doc, "b", "", t(TYPE_LABELS[row.type])), el(doc, "span", "hint", formatTime(row.at)));
      if (row.my !== null) head.append(el(doc, "span", "hint", t("actAs", row.my)));
      head.append(outside(t("openPost"), postUrl(row)));
      item.append(head);
      if (row.text !== null && row.text !== "") item.append(el(doc, "div", "act-text", row.text));
      // 记录里没有 links，分不清末尾的短链接是谁加的，一律不显示；只有短链接的不留空框。
      const post = excerpt(expandLinks(row.post ?? "", []));
      if (post !== "") item.append(el(doc, "div", "act-post", post));
      return item;
    }),
  );
  const moreTimeline = button(doc, () => t("showMore"), () => {
    timelineMax += PAGE;
    refresh();
  });

  const materialTitle = el(doc, "h3", "");
  const noMaterials = el(doc, "p", "hint", () => t("noUserMaterials"));
  const list = el(doc, "ul", "plain mat-list");
  let shown: readonly MaterialEntry[] = [];
  let shownIn = language();
  const renderMaterials = (): void => {
    const next = (materials ?? []).slice(0, materialMax);
    // 索引更新时没有变的条目还是同一个对象。
    if (shownIn === language() && next.length === shown.length && next.every((entry, i) => entry === shown[i])) return;
    const focused = list.contains(doc.activeElement) ? (doc.activeElement as HTMLElement).dataset.xpieMaterial : undefined;
    shown = next;
    shownIn = language();
    thumbs.reset();
    list.replaceChildren(
      ...next.map((entry) => {
        const { node, thumb } = renderCard(doc, entry);
        if (thumb !== null) thumbs.add(node, thumb.element, thumb.file);
        return node;
      }),
    );
    if (focused !== undefined) list.querySelector<HTMLElement>(`[data-xpie-material="${focused}"]`)?.focus({ preventScroll: true });
  };
  list.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-xpie-material]")?.dataset.xpieMaterial;
    if (id !== undefined) options.onMaterial(id);
  });
  const moreMaterials = button(doc, () => t("showMore"), () => {
    materialMax += PAGE;
    refresh();
  });

  function refresh(): void {
    renderWho({ name: nameOf(person), handle: person.handle, href: profileUrl(person) });
    // 档案文件无法识别时读不到标签与备注，要告诉用户，不当作没有。
    const { loaded, errors } = host.state.people;
    showText(problem, errors.includes(`contacts/${person.rest_id}.json`) ? t("contactUnreadable", `contacts/${person.rest_id}.json`) : "");
    editor.refresh();
    const { interactions } = person;
    timelineTitle.textContent = t("timelineTitle", interactions.length);
    // 还没读完时不能说没有；日志有认不出的内容时，说明原因。
    timelineTitle.hidden = !loaded;
    const unread = errors.filter((path) => path.startsWith("interactions/"));
    showText(noTimeline, !loaded || interactions.length > 0 ? "" : unread.length > 0 ? t("peopleUnreadable", joinItems(unread)) : t("noInteractions"));
    // 用过几个账号时才写明是哪个。
    const several = new Set(interactions.map((r) => r.my_handle)).size > 1;
    renderTimeline(
      interactions.slice(0, timelineMax).map((r) => ({ id: r.record_id, type: r.type, at: r.at, my: several ? r.my_handle : null, text: r.text, post: r.post_excerpt, post_id: r.post_id })),
    );
    moreTimeline.hidden = interactions.length <= timelineMax;
    materialTitle.textContent = t("userMaterials", materials?.length ?? 0);
    materialTitle.hidden = materials === null;
    noMaterials.hidden = !loaded || materials === null || materials.length > 0;
    renderMaterials();
    moreMaterials.hidden = (materials?.length ?? 0) <= materialMax;
  }

  box.replaceChildren(bar, who, problem, ...editor.nodes, timelineTitle, noTimeline, timeline, moreTimeline, materialTitle, noMaterials, list, moreMaterials);
  box.scrollTop = 0;
  box.hidden = false;

  return {
    id: first.rest_id,
    update(next, saved, pinned) {
      bar.hidden = !pinned;
      person = next;
      materials = saved;
      editor.sync();
      refresh();
    },
    retry: () => thumbs.retry(),
    flush: (takeFocus) => editor.flush(takeFocus),
    focus: () => box.focus({ preventScroll: true }),
    close() {
      editor.close();
      thumbs.reset();
      stopLabel();
      box.hidden = true;
      box.replaceChildren();
    },
  };
}
