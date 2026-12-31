// “用户”页：正在看的人、搜索、列表、详情，接到 host.state、用户缓存与活动标签页上。
// 跟随浏览：直接显示正在看的人的详情；用户自己点开的人不换掉。不切换页签。

import { joinItems } from "../i18n/index.ts";
import { isUsersChanged } from "../messaging/interaction_requests.ts";
import { findByHandle, type UserCacheEntry, type UserCacheStore } from "../store/user_cache.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";
import type { PeopleState } from "../workspace/people_reader.ts";
import { byId, createListRenderer, el, showText } from "./dom.ts";
import type { ManagerHost } from "./manager_host.ts";
import { excerpt, formatTime } from "./material_list.ts";
import { tagCounts } from "./material_query.ts";
import type { WideLayout } from "./panel_zoom.ts";
import { buildPeople, listPeople, withLatestName, type PeopleList, type Person, type PersonName } from "./people.ts";
import { watchProfile } from "./profile_watch.ts";
import { live, t } from "./text.ts";
import { nameOf, openUserDetail, type UserDetail } from "./user_detail.ts";

/** 列表先显示多少人；点“显示更多”再加这么多。 */
const PAGE = 100;
const SEARCH_WAIT_MS = 200;
/** 用户缓存更新很频繁（X 每次加载内容）：列表中的名称隔一会儿才重读。 */
const NAMES_WAIT_MS = 2000;

type CardData = { id: string; name: string; handle: string | null; time: string; tags: readonly string[]; note: string; counts: string };

export function mountUsersPanel(doc: Document, win: Window & typeof globalThis, manager: ManagerHost, options: { wide: WideLayout; users: UserCacheStore; openMaterial(postId: string): void }) {
  const { host } = manager;
  const { wide } = options;
  const page = byId(doc, "users");
  const box = byId(doc, "users-detail");
  const search = byId<HTMLInputElement>(doc, "users-search");
  const list = byId(doc, "users-list");
  const more = byId(doc, "users-more");
  const tabs: Record<PeopleList, HTMLElement> = { noted: byId(doc, "users-noted"), interacted: byId(doc, "users-interacted") };
  live(search, () => (search.placeholder = t("usersSearchPlaceholder")));

  let people = new Map<string, Person>();
  let source: PeopleState | null = null;
  /** 用户缓存中的名称（按 rest_id）。 */
  let names = new Map<string, UserCacheEntry>();
  let materialsOf = new Map<string, MaterialEntry[]>();
  let index: unknown = undefined;
  let which: PeopleList = "interacted";
  let max = PAGE;
  /** 正在看的人（主页，或帖子的作者）；entry 为 null 是还没有读到这个人。 */
  let viewing: { handle: string; entry: UserCacheEntry | null } | null = null;
  /** 活动标签页现在是谁；查过用户缓存之后才成为 viewing。 */
  let watched: string | null = null;
  /** 用户自己点开的人（名单、素材的作者）：点“返回”之前不跟随。 */
  let pinned: PersonName | null = null;
  /** 点了“全部用户”（窄布局）：X 上换人或点卡片之前显示名单。 */
  let listing = false;
  let detail: UserDetail | null = null;
  /** 打开详情时知道的名称：没有档案、没有互动、缓存中也没有的人用它。 */
  let opened: PersonName | null = null;
  let turn = 0;
  /** 正在换人（先保存再换）。 */
  let settling = false;
  /** 标签、备注没有保存成功，留在原处；保存成功、放弃，或 X 上又换了人之后再试。 */
  let stuck = false;
  let workspace: string | null = null;
  let granted = false;

  const all = byId(doc, "users-all");
  const tools = byId(doc, "users-tools");
  new win.ResizeObserver(() => page.style.setProperty("--users-tools-h", `${tools.offsetHeight}px`)).observe(tools);

  const onError = (error: unknown): void => host.log(`读用户缓存出错：${String(error)}`);
  const personOf = (who: PersonName): Person => withLatestName(people.get(who.rest_id) ?? { ...who, contact: null, interactions: [] }, names.get(who.rest_id));

  // —— 列表与卡片 ——
  const cardData = (person: Person, time: string): CardData => ({
    id: person.rest_id,
    name: nameOf(person),
    handle: person.handle,
    time: time === "" ? "" : formatTime(time).slice(0, 10),
    tags: person.contact?.tags ?? [],
    note: excerpt(person.contact?.note ?? ""),
    counts: [
      ...(person.interactions.length > 0 ? [t("countInteractions", person.interactions.length)] : []),
      ...((materialsOf.get(person.rest_id)?.length ?? 0) > 0 ? [t("countMaterials", materialsOf.get(person.rest_id)!.length)] : []),
    ].join(" · "),
  });
  const card = (data: CardData): HTMLElement => {
    const button = el(doc, "button", "mat-card");
    button.setAttribute("type", "button");
    button.setAttribute("data-xpie-user", data.id);
    const body = el(doc, "span", "mat-body");
    const head = el(doc, "span", "mat-head");
    head.append(el(doc, "span", "author", data.name));
    if (data.time !== "") head.append(el(doc, "span", "time", data.time));
    body.append(head);
    if (data.handle !== null && `@${data.handle}` !== data.name) body.append(el(doc, "span", "hint", `@${data.handle}`));
    if (data.note !== "") body.append(el(doc, "span", "mat-text", data.note));
    const foot = el(doc, "span", "mat-foot");
    for (const tag of data.tags) foot.append(el(doc, "span", "tag", tag));
    if (data.counts !== "") foot.append(el(doc, "span", "", data.counts));
    if (foot.childElementCount > 0) body.append(foot);
    button.append(body);
    return button;
  };
  const markCurrent = (): void => {
    for (const node of Array.from(page.querySelectorAll<HTMLElement>("[data-xpie-user]"))) {
      if (node.dataset.xpieUser === detail?.id) node.setAttribute("aria-current", "true");
      else node.removeAttribute("aria-current");
    }
  };
  const renderList = createListRenderer<CardData[]>(list, (cards) =>
    cards.map((data) => {
      const item = el(doc, "li", "");
      item.append(card(data));
      return item;
    }),
  );
  const renderViewing = createListRenderer<{ handle: string; card: CardData | null } | null>(byId(doc, "users-viewing-card"), (data) => {
    if (data === null) return [];
    if (data.card !== null) return [card(data.card)];
    const waiting = el(doc, "div", "viewing-wait");
    waiting.append(el(doc, "b", "", `@${data.handle}`), el(doc, "p", "hint", t("viewingLoading")));
    return [waiting];
  });

  function paint(): void {
    const loaded = host.state.people.loaded;
    // 窄布局跟随时，搜索框下面只有这个人（或“正在读取”），没有名单。
    const following = !wide.matches && pinned === null && (detail !== null || (viewing !== null && viewing.entry === null && !showsList()));
    page.classList.toggle("following", following);
    byId(doc, "users-names").hidden = following;
    byId(doc, "users-lists").hidden = following;
    all.hidden = !following || viewing === null;
    byId(doc, "users-viewing").hidden = viewing === null || (following && detail !== null);
    renderViewing(viewing === null ? null : { handle: viewing.handle, card: viewing.entry === null ? null : cardData(personOf(viewing.entry), "") });

    const named = [...people.values()].map((p) => withLatestName(p, names.get(p.rest_id)));
    const found = { noted: listPeople(named, "noted", search.value), interacted: listPeople(named, "interacted", search.value) };
    for (const name of ["noted", "interacted"] as const) {
      const label = t(name === "noted" ? "usersNoted" : "usersInteracted", found[name].length);
      if (tabs[name].textContent !== label) tabs[name].textContent = label;
      tabs[name].setAttribute("aria-pressed", String(name === which));
    }
    const focused = list.contains(doc.activeElement) ? (doc.activeElement as HTMLElement).dataset.xpieUser : undefined;
    renderList(found[which].slice(0, max).map((p) => cardData(p, which === "noted" ? p.contact!.updated_at : p.interactions[0]!.at)));
    if (focused !== undefined && !list.contains(doc.activeElement)) list.querySelector<HTMLElement>(`[data-xpie-user="${focused}"]`)?.focus({ preventScroll: true });
    more.hidden = found[which].length <= max;
    const empty = found[which].length > 0 || !loaded ? "" : search.value.trim() !== "" ? t("usersNoResults") : t(which === "noted" ? "usersNotedEmpty" : "usersInteractedEmpty");
    showText(byId(doc, "users-empty"), empty);
    const errors = byId(doc, "users-errors");
    const text = host.state.people.errors.length === 0 ? "" : t("peopleUnreadable", joinItems(host.state.people.errors));
    if (errors.textContent !== text) showText(errors, text);

    if (detail !== null && opened !== null) detail.update(personOf(opened), index == null ? null : (materialsOf.get(opened.rest_id) ?? []), pinned !== null);
    markCurrent();
  }

  // —— 详情 ——
  function close(): void {
    detail?.close();
    detail = null;
    opened = null;
    page.classList.remove("has-detail");
    markCurrent();
  }
  /** 窄布局中要显示名单，而不是正在看的人。 */
  const showsList = (): boolean => !wide.matches && (listing || search.value.trim() !== "");
  /** 现在应当显示谁的详情；null 是不显示（名单，或还没有读到他）。 */
  const wanted = (): PersonName | null => pinned ?? (showsList() ? null : (viewing?.entry ?? null));

  function swap(next: PersonName | null): void {
    close();
    if (next === null) return;
    opened = { rest_id: next.rest_id, handle: next.handle, name: next.name };
    detail = openUserDetail(doc, win, box, personOf(opened), {
      host,
      wide,
      tags: () => tagCounts(host.state.people.contacts).map((c) => c.tag),
      onBack: () => manager.run(back),
      onSettled: () => {
        if (!stuck) return;
        stuck = false;
        settle().catch(onError);
      },
      onMaterial: options.openMaterial,
      run: manager.run,
    });
    page.classList.add("has-detail");
  }
  /** 换成应当显示的人：先保存标签与备注，没有保存成功时留在原处。保存期间又换了人时，只显示最后一个。 */
  async function settle(): Promise<void> {
    if (!settling && !stuck) {
      settling = true;
      try {
        while (detail?.id !== wanted()?.rest_id) {
          const leaving = detail;
          if (leaving !== null && !(await leaving.flush(false)) && leaving === detail) {
            stuck = true;
            break;
          }
          const next = wanted();
          if (detail?.id !== next?.rest_id) swap(next);
        }
      } finally {
        settling = false;
      }
    }
    paint();
  }
  /** 用户在边栏中的操作：离开现在的人（to 不是他）之前先保存，没有保存成功时什么都不改，为 false。 */
  async function choose(to: string | null, change: () => void): Promise<boolean> {
    const mine = ++turn;
    const leaving = detail;
    if (leaving !== null && leaving.id !== to && !(await leaving.flush(true)) && leaving === detail) return false;
    if (mine !== turn) return false;
    change();
    stuck = false;
    await settle();
    return true;
  }
  async function open(who: PersonName): Promise<void> {
    if (await choose(who.rest_id, () => (pinned = who))) detail?.focus();
  }
  /** 点“正在看的人”卡片：回到跟随。宽布局的搜索只筛选左边，不清空。 */
  async function follow(who: PersonName): Promise<void> {
    const done = await choose(who.rest_id, () => {
      pinned = null;
      listing = false;
      if (!wide.matches) search.value = "";
    });
    if (done) detail?.focus();
  }
  async function back(): Promise<void> {
    if (pinned === null) return;
    const id = pinned.rest_id;
    if (!(await choose(null, () => (pinned = null)))) return;
    if (detail !== null) detail.focus();
    else (list.querySelector<HTMLElement>(`[data-xpie-user="${id}"]`) ?? search).focus({ preventScroll: true });
  }

  page.querySelector(".browse")!.addEventListener("click", (event) => {
    const id = (event.target as Element).closest<HTMLElement>("[data-xpie-user]")?.dataset.xpieUser;
    if (id === undefined) return;
    const who = people.get(id) ?? (viewing?.entry?.rest_id === id ? viewing.entry : null);
    if (who === null) return;
    const name = { rest_id: id, handle: who.handle, name: who.name };
    manager.run(() => (byId(doc, "users-viewing").contains(event.target as Node) ? follow(name) : open(name)));
  });
  for (const name of ["noted", "interacted"] as const) {
    tabs[name].addEventListener("click", () => {
      which = name;
      max = PAGE;
      paint();
    });
  }
  more.addEventListener("click", () => {
    max += PAGE;
    paint();
  });
  let timer = 0;
  const later = (): void => {
    win.clearTimeout(timer);
    timer = win.setTimeout(() => {
      max = PAGE;
      settle().catch(onError);
    }, SEARCH_WAIT_MS);
  };
  search.addEventListener("compositionend", later);
  search.addEventListener("input", (event) => {
    if (!(event as InputEvent).isComposing) later();
  });
  doc.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || pinned === null) return;
    if (doc.querySelector("dialog[open]") !== null || event.target === search || page.closest<HTMLElement>("[data-xpie-view]")!.hidden) return;
    event.preventDefault();
    manager.run(back);
  });

  all.addEventListener("click", () =>
    manager.run(async () => {
      if (await choose(null, () => (listing = true))) search.focus({ preventScroll: true });
    }),
  );
  wide.onChange(() => void settle().catch(onError));

  // —— 用户缓存与活动标签页 ——
  async function readNames(): Promise<void> {
    names = new Map((await options.users.all()).map((u) => [u.rest_id, u]));
    paint();
  }
  let namesTimer: number | null = null;
  function namesLater(): void {
    namesTimer ??= win.setTimeout(() => {
      namesTimer = null;
      readNames().catch(onError);
    }, NAMES_WAIT_MS);
  }
  /** 查到以后才换：已经认识的人不闪“正在读取”。 */
  async function lookUp(): Promise<void> {
    const handle = watched;
    let entry: UserCacheEntry | null = null;
    if (handle !== null) {
      entry = await findByHandle(options.users, handle).catch((error: unknown) => {
        onError(error);
        return null;
      });
      if (watched !== handle) return;
    }
    if ((viewing?.handle ?? null) !== handle) {
      // X 上换了人。
      listing = false;
      stuck = false;
    } else entry ??= viewing?.entry ?? null;
    if (entry !== null) names.set(entry.rest_id, entry);
    viewing = handle === null ? null : { handle, entry };
    await settle();
  }
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (isUsersChanged(message, sender, chrome.runtime.id)) {
      lookUp().catch(onError);
      namesLater();
    }
    return false;
  });
  watchProfile((handle) => {
    watched = handle;
    lookUp().catch(onError);
  });
  readNames().catch(onError);

  const render = (): void => {
    const { state } = host;
    const id = state.workspace?.workspace_id ?? null;
    const switched = id !== workspace;
    if (switched) {
      workspace = id;
      pinned = null;
      listing = false;
      stuck = false;
      close();
    }
    if (state.people !== source) {
      source = state.people;
      people = buildPeople(source.contacts, source.interactions);
    }
    if (state.materials.index !== index) {
      index = state.materials.index;
      materialsOf = new Map();
      for (const entry of state.materials.index?.materials ?? []) {
        const mine = materialsOf.get(entry.author.rest_id);
        if (mine === undefined) materialsOf.set(entry.author.rest_id, [entry]);
        else mine.push(entry);
      }
    }
    const now = state.permission === "granted";
    if (now && !granted) detail?.retry();
    granted = now;
    paint();
    // 换了工作空间：详情已关掉，按新的内容重新显示正在看的人。
    if (switched) settle().catch(onError);
  };
  render();
  return { render, open: (who: PersonName): void => manager.run(() => open(who)) };
}
