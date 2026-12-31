// 从 x.com 的网址认出“正在看谁”：主页，以及一条帖子或长文的作者。纯函数。

const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
/** X 自己的页面，写法与 handle 一样。 */
const RESERVED = new Set([
  "about", "account", "bookmarks", "communities", "compose", "download", "explore", "follower_requests", "hashtag", "home", "i", "intent", "jobs", "lists",
  "login", "logout", "messages", "notifications", "oauth", "privacy", "search", "settings", "share", "signup", "topics", "tos", "who_to_follow",
]);
/** 主页的子页。其他子页（帖子、列表、关注的人等）不算在看这个人的主页。 */
const SUBPAGES = new Set(["with_replies", "originals", "reposts", "media", "articles", "highlights", "likes", "affiliates", "superfollows", "photo", "header_photo"]);

/** 一条帖子或长文：/<handle>/status/<id>、/<handle>/article/<id>。 */
const POST_PAGES = new Set(["status", "article"]);
const POST_ID = /^\d{1,20}$/;

/** x.com 网址中的 handle 与其后的路径段；第一段不是 handle 时为 null。 */
function split(url: string | undefined): { handle: string; rest: string[] } | null {
  let parsed: URL;
  try {
    parsed = new URL(url ?? "");
  } catch {
    return null;
  }
  if (parsed.origin !== "https://x.com") return null;
  const [handle, ...rest] = parsed.pathname.split("/").filter((s) => s !== "");
  if (handle === undefined || !HANDLE.test(handle) || RESERVED.has(handle.toLowerCase())) return null;
  return { handle, rest };
}

/** 某人主页及其子页的 handle（保留大小写）；其他页面为 null。 */
export function handleFromProfileUrl(url: string | undefined): string | null {
  const found = split(url);
  if (found === null) return null;
  const [page, ...more] = found.rest;
  return page === undefined || (SUBPAGES.has(page) && more.length === 0) ? found.handle : null;
}

/** 正在看谁：主页同上；一条帖子、长文及其子页（图片、引用列表等）为网址中的作者；其他页面为 null。 */
export function handleFromPageUrl(url: string | undefined): string | null {
  const found = split(url);
  if (found === null) return null;
  const [page, id] = found.rest;
  return page !== undefined && POST_PAGES.has(page) && id !== undefined && POST_ID.test(id) ? found.handle : handleFromProfileUrl(url);
}
