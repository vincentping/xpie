// 把“导出调试数据”中的原始响应脱敏为 fixtures（docs/testing.md §3）。
//
// 用法（在仓库根目录）：
//   node tests/fixtures/tools/sanitize_x_export.mjs <导出文件> <输出目录> [--trim]
// 每个样本写成 <输出目录>/<operation>/sample_<序号>.json；检查没有泄漏后改名、移入 tests/fixtures/x/。
// --trim：时间线类响应只保留覆盖各类内容的条目与全部 cursor 条目。
//
// 原则：默认替换，按名单保留。
// - ID：整份导出中的每个真实 ID 一致地映射为同长度的假 ID（帖子、用户、会话、媒体），关系保持不变；
//   GraphQL 的 base64 id（如 "User:123"）解码后用假 ID 重新编码。
// - handle、名称：映射为 user_N、Name N。
// - 正文、长帖正文：占位文字（保留 &amp; 等实体的有无，供解析测试用）。
// - 链接：pbs.twimg.com、video.twimg.com 保留主机与目录，文件名替换（凭链接取不回原图）；其他主机一律 example.com。
// - 其他字符串：只有在整份导出中取值都像枚举（字母、数字、下划线）的字段才保留，且不在 DENY 名单中；其余替换为 "redacted"。
// - type 是结构字段（媒体类型、X Article 的块类型等），逐个取值判断，可含连字符（如 header-one）。
//   不能按“整份导出都像枚举”判断：导出中有一篇 X Article，全部媒体的 type 就都会被替换掉。
// - X 长文（article 的 content_state）：逐字符遮盖，长度、空白、标点、表情所占的长度都不变，样式与链接的偏移仍然有效；
//   图片说明、代码同样遮盖，代码围栏与语言名保留；块与 entity 的 key 保留（只是序号）。
// - 时间与计数（发帖与注册时间、粉丝数、浏览数、点赞数等）换成固定值：合在一起能认出是哪个账号、哪条帖子。
// - 其他数字（非字符串）保留：码率、尺寸、索引等。例外：地理位置（place、geo、coordinates）整个置为 null。
//
// 输出后必须人工检查（脚本会打印保留下来的字符串字段清单）。

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const [, , exportPath, outDir, ...flags] = process.argv;
if (!exportPath || !outDir) {
  console.error("用法：node sanitize_x_export.mjs <导出文件> <输出目录> [--trim]");
  process.exit(1);
}
const TRIM = flags.includes("--trim");

const ID_KEYS = new Set([
  "rest_id", "id_str", "conversation_id_str", "in_reply_to_status_id_str", "in_reply_to_user_id_str",
  "initial_tweet_id", "media_id", "quoted_status_id_str", "source_status_id_str", "source_user_id_str",
  "tweet_ids_str", "user_id_str", "mediaId", "tweetId", "allTweetIds", "edit_tweet_ids", "highlighted_tweets", "retweeted_status_id_str",
]);
const HANDLE_KEYS = new Set(["screen_name", "in_reply_to_screen_name"]);
const NAME_KEYS = new Set(["name"]);
const TEXT_KEYS = new Set(["full_text", "text"]);
/** 值不是枚举、但可以保留（再做 ID 替换）的字段。 */
const KEEP_KEYS = new Set([
  "created_at", "content_type", "contentType", "lang", "count", "version", "edits_remaining",
  "editable_until_msecs", "verified_since_msec", "sortIndex", "media_key", "childKeys", "feedbackKeys", "entryId",
  "source_language", "destination_language",
]);
/** X 自带的译文：换成占位中文；节选是全文的开头，全文带换行。 */
const TRANSLATION_KEYS = new Map([["translation", "译文占位第一行\n译文占位第二行"], ["preview_translation", "译文占位第一行"]]);
/** 即使取值像枚举也不保留的字段（用户写的内容）。 */
const DENY_KEYS = new Set([
  "location", "description", "title", "prompt", "confirmation", "advertiserName", "actionText", "preview_text",
  "string_value", "value", "display_url", "display", "key", "url", "expanded", "expanded_url",
  "impressionId", "impressionString", "prerollId", "uuid", "controllerData", "feedbackUrl", "ticker",
]);
/** 地理位置：坐标是数字，不能按“数字保留”处理。 */
const LOCATION_KEYS = new Set(["place", "geo", "coordinates"]);
const TYPE_VALUE = /^[A-Za-z][A-Za-z_-]{0,47}$/;
const MEDIA_HOSTS = new Set(["pbs.twimg.com", "video.twimg.com"]);
const ENUM = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;

const exported = JSON.parse(readFileSync(exportPath, "utf8"));
const samples = exported.samples.map((s) => ({ operation: s.operation, body: s.body }));

// ---- 第一遍：收集 ID 与各字段的取值形态 ----
const idMap = new Map();
const nextByLength = new Map();
function mapId(original) {
  let fake = idMap.get(original);
  if (fake === undefined) {
    const n = (nextByLength.get(original.length) ?? 0) + 1;
    nextByLength.set(original.length, n);
    fake = original.length === 1 ? String(n % 10) : String(10n ** BigInt(original.length - 1) + BigInt(n));
    idMap.set(original, fake);
  }
  return fake;
}
function decodeGraphqlId(value) {
  try {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    const match = /^([A-Za-z]+):(\d+)$/.exec(decoded);
    return match ? { type: match[1], id: match[2] } : null;
  } catch {
    return null;
  }
}
const allEnum = new Map();
function scan(value, key) {
  if (Array.isArray(value)) return value.forEach((v) => scan(v, key));
  if (value !== null && typeof value === "object") return Object.entries(value).forEach(([k, v]) => scan(v, k));
  if (typeof value !== "string") return;
  allEnum.set(key, (allEnum.get(key) ?? true) && ENUM.test(value));
  if (ID_KEYS.has(key)) {
    for (const digits of value.match(/\d{5,}/g) ?? []) mapId(digits);
  } else if (key === "id") {
    const g = decodeGraphqlId(value);
    if (g) mapId(g.id);
  }
}
samples.forEach((s) => scan(s.body, ""));

// ---- 第二遍：替换 ----
const handleMap = new Map();
const nameMap = new Map();
const fileMap = new Map();
const mapped = (map, key, make) => {
  if (!map.has(key)) map.set(key, make(map.size + 1));
  return map.get(key);
};
/** 时间戳与计数：数字原样保留。其余保留字段中 7 位以上的数字一律映射（排序号、反馈键等也可能与 ID 重合）。 */
const RAW_NUMBER_KEYS = new Set(["created_at", "count", "version", "edits_remaining", "editable_until_msecs", "verified_since_msec"]);
// 一次替换：已知 ID 换成它的假 ID；其他 7 位以上的数字分配新的假值。不能先换已知 ID 再统一映射，
// 否则假 ID 会被再映射一次，条目 ID、排序号与帖子 ID 的对应关系就断了。
const mapAllIds = (s) => s.replace(/\d{5,}/g, (d) => idMap.get(d) ?? (d.length >= 7 ? mapId(d) : d));

function sanitizeUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return "https://example.com/redacted";
  }
  if (url.protocol !== "https:" || !MEDIA_HOSTS.has(url.hostname)) return "https://example.com/redacted";
  const parts = url.pathname.split("/").map((p) => p.replace(/\d{5,}/g, (d) => mapId(d)));
  const last = parts.length - 1;
  const dot = parts[last].lastIndexOf(".");
  const base = dot > 0 ? parts[last].slice(0, dot) : parts[last];
  const ext = dot > 0 ? parts[last].slice(dot) : "";
  if (base !== "") parts[last] = mapped(fileMap, base, (n) => `fixture_${n}`) + ext;
  const query = [...url.searchParams].filter(([k]) => ["format", "name", "tag"].includes(k));
  const search = query.length ? "?" + query.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&") : "";
  return `https://${url.hostname}${parts.join("/")}${search}`;
}

function sanitizeText(value, key) {
  const entities = /&(amp|lt|gt);/.test(value) ? " &amp; &lt;tag&gt;" : "";
  if (key === "text") return `Long post text ${"lorem ipsum ".repeat(30).trim()}${entities}`;
  return `Post text${entities}`;
}

const kept = new Map();
function sanitizeString(value, key) {
  if (HANDLE_KEYS.has(key)) return mapped(handleMap, value, (n) => `user_${n}`);
  if (NAME_KEYS.has(key)) return mapped(nameMap, value, (n) => `Name ${n}`);
  if (TRANSLATION_KEYS.has(key)) return TRANSLATION_KEYS.get(key);
  if (TEXT_KEYS.has(key)) return sanitizeText(value, key);
  if (key === "id") {
    const g = decodeGraphqlId(value);
    return g ? Buffer.from(`${g.type}:${mapId(g.id)}`).toString("base64") : "redacted";
  }
  if (ID_KEYS.has(key)) {
    if (/^\d+$/.test(value)) return mapId(value);
    if (/^card:\/\/\d+$/.test(value)) return `card://${mapId(value.slice(7))}`;
    return /^https?:/.test(value) ? sanitizeUrl(value) : "redacted";
  }
  if (/^[a-z]+:\/\//i.test(value)) return sanitizeUrl(value);
  if (key === "entryId") return mapAllIds(value).replace(/(promoted-tweet-\d+)-[0-9a-f]+$/, "$1-0");
  if (KEEP_KEYS.has(key)) return RAW_NUMBER_KEYS.has(key) ? value : mapAllIds(value);
  if (key === "type" ? TYPE_VALUE.test(value) : !DENY_KEYS.has(key) && allEnum.get(key) === true) {
    kept.set(key, (kept.get(key) ?? new Set()).add(value));
    return value;
  }
  return "redacted";
}

/** 逐字符遮盖：汉字、假名等换成“字”，字母换成 a，数字换成 0，表情换成同样长度的表情；空白与 ASCII、中文标点保留。 */
const mask = (text) =>
  text
    .replace(/\p{Extended_Pictographic}/gu, (c) => (c.length === 2 ? "😀" : "☆"))
    .replace(/\p{L}|\p{M}/gu, (c) => (c.length === 2 ? "𠀀" : /[\u3040-\u9fff\uac00-\ud7af]/.test(c) ? "字" : "a"))
    .replace(/\p{N}/gu, (c) => (c.length === 2 ? "𠀀" : "0"));
const maskCode = (text) => text.replace(/^(?!\s*```).*$/gm, mask);
/** content_state：按已知的字段处理，不认识的字符串一律 redacted。 */
function sanitizeContentState(value, key) {
  if (Array.isArray(value)) return value.map((v) => sanitizeContentState(v, key));
  if (value !== null && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitizeContentState(v, k)]));
  if (typeof value !== "string") return value;
  if (key === "text" || key === "caption") return mask(value);
  if (key === "markdown") return maskCode(value);
  if (key === "key" && /^[a-z0-9]{1,8}$/.test(value)) return value;
  if (key === "mediaId" || key === "tweetId") return mapId(value);
  if (["type", "style", "mutability", "mediaCategory"].includes(key) && TYPE_VALUE.test(value)) return value;
  return key === "url" ? "https://example.com/redacted" : "redacted";
}

/** 时间与计数换成固定值（粉丝数与关注数不同，测试才能发现两者弄反）；不是这类字段时为 undefined。 */
function constantStat(value, key) {
  if (typeof value === "object" || typeof value === "boolean") return undefined;
  if (key === "created_at") return "Wed Dec 23 08:00:00 +0000 2026";
  if (/_m?secs$|_msec$/.test(key)) return typeof value === "string" ? "1798012800000" : 1798012800;
  if (key === "followers") return 1234;
  if (key === "following") return 56;
  if (/^(?:count|tweets|media_tweets|.*_count)$/.test(key)) return typeof value === "string" ? "7" : 7;
  return undefined;
}

function sanitize(value, key) {
  if (constantStat(value, key) !== undefined) return constantStat(value, key);
  if (LOCATION_KEYS.has(key)) return null;
  if (key === "content_state") return sanitizeContentState(value, key);
  if (Array.isArray(value)) return value.map((v) => sanitize(v, key));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sanitize(v, k)]));
  }
  return typeof value === "string" ? sanitizeString(value, key) : value;
}

// ---- 裁剪：时间线只保留覆盖各类内容的条目 ----
function hasManyMedia(value) {
  if (value === null || typeof value !== "object") return false;
  if (value.extended_entities?.media?.length > 4) return true;
  return Object.values(value).some(hasManyMedia);
}
const FEATURES = {
  photo: (s) => s.includes('"type":"photo"'),
  video: (s) => s.includes('"type":"video"'),
  animated_gif: (s) => s.includes('"type":"animated_gif"'),
  note_tweet: (s) => s.includes('"note_tweet_results"'),
  quote: (s) => s.includes('"quoted_status_result"'),
  nested_quote: (s) => s.includes('"nested_quoted_tweet_results"'),
  retweet: (s) => s.includes('"retweeted_status_result"'),
  reply: (s) => /"in_reply_to_status_id_str":"\d+"/.test(s),
  visibility_wrapper: (s) => s.includes('"TweetWithVisibilityResults"'),
  translated: (s) => s.includes('"translation":'),
  translated_long: (s) => s.includes('"preview_translation":'),
  promoted: (s) => s.includes("promoted"),
  many_media: (s) => hasManyMedia(JSON.parse(s)), // 5 个以上媒体的轮播（契约 §4.1）
};
function trimEntries(body) {
  const report = {};
  const visit = (value) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value.entries) && value.entries.some((e) => typeof e?.entryId === "string")) {
      const covered = new Set();
      let plain = 0;
      value.entries = value.entries.filter((entry) => {
        const id = String(entry.entryId);
        if (id.startsWith("cursor-")) return true;
        const s = JSON.stringify(entry);
        const features = Object.entries(FEATURES).filter(([, test]) => test(s)).map(([name]) => name);
        const adds = features.filter((f) => !covered.has(f));
        if (adds.length > 0 || (features.length === 0 && plain < 2)) {
          features.forEach((f) => covered.add(f));
          if (features.length === 0) plain += 1;
          return true;
        }
        return false;
      });
      Object.assign(report, Object.fromEntries([...covered].map((f) => [f, true])));
    }
    Object.values(value).forEach(visit);
  };
  visit(body);
  return report;
}

const counters = new Map();
for (const { operation, body } of samples) {
  const clean = sanitize(body, "");
  const coverage = TRIM && operation !== "UserByScreenName" ? trimEntries(clean) : null;
  const n = (counters.get(operation) ?? 0) + 1;
  counters.set(operation, n);
  const dir = join(outDir, operation);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `sample_${n}.json`);
  // 紧凑格式：深层嵌套的响应加缩进后体积是原来的三倍多。
  writeFileSync(file, JSON.stringify(clean) + "\n");
  console.log(file, coverage ? `覆盖：${Object.keys(coverage).join(", ")}` : "");
}
console.log("\n保留下来的枚举字段（请检查没有用户内容）：");
for (const [key, values] of [...kept].sort()) console.log(`  ${key}: ${[...values].slice(0, 8).join(", ")}${values.size > 8 ? " …" : ""}`);
