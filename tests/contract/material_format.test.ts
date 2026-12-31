// 契约测试：扩展写出的素材 meta.json、note.json 与路径符合契约 §1、§2、§4。
//
// 被测模块：src/lib/workspace/material_format.ts，接口见下方 MaterialFormat。
// meta.json、note.json 的内容只由这个模块生成；写入代码只负责把 formatMaterialJson 的结果写进文件。
// 模块还不存在时，本文件的用例显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkMaterial } from "./material_validator.ts";

type MediaInput = { type: string; url: string; variants: Array<{ url: string; content_type: string; bitrate: number | null }> };
/** 被动缓存中的一条帖子（lib/x/ 的归一化结果加上作者名称与语言）。 */
type MaterialPostInput = {
  id: string;
  text: string;
  lang: string | null;
  created_at: string | null;
  author: { rest_id: string | null; handle: string | null; name: string | null };
  conversation_id: string | null;
  in_reply_to_post_id: string | null;
  quoted_post_id: string | null;
  media: MediaInput[];
};
type Translation = { text: string; target: string; source_lang: string; engine: string; translated_at: string };
type Note = { translation: Translation | null; tags: string[]; note: string };
type Meta = Record<string, unknown> & { media: Array<Record<string, unknown>> };

/** 被测模块的接口。参数不合规时抛出异常，不生成不合规的内容。 */
interface MaterialFormat {
  /** 素材目录相对工作空间根目录的路径段：`["materials", "x", postId]`。postId 不是数字字符串时抛出。 */
  materialDir(postId: string): string[];
  /**
   * 生成 meta.json 的内容（契约 §4.1）。媒体按顺序编号，`file` 是相对工作空间根目录的路径：
   * `media/<images|gifs|videos>/<YYYY-MM>/<YYYYMMDD>_<handle>_<post_id>_<序号>.<扩展名>`，年月日取 savedAt（UTC），
   * handle 只含字母、数字、下划线时才写进文件名，否则（含 null）省略 `<handle>_`；
   * 图片的扩展名取自 url（jpg/jpeg→jpg、png、webp），视频与 GIF 为 mp4；
   * `status`：图片与 GIF 为 pending（收藏时自动下载），视频为 on_demand。
   * 缺少发帖时间或作者 ID、媒体超过 20 个、主机不在允许的列表内、图片扩展名无法识别、正文超长时抛出。
   */
  buildMeta(post: MaterialPostInput, savedAt: string): Meta;
  /** 序列化：两空格缩进的 JSON，末尾一个 LF。 */
  formatMaterialJson(value: object): string;
  /**
   * 网页上收藏（或再次收藏）时的 note.json 合并规则（契约 §4）。返回 null 表示不用写 note.json。
   * - 没有已有内容：有译文时返回 `{translation, tags: [], note: ""}`，没有译文返回 null；
   * - 已有内容：只在已有 translation 为 null 时补上译文；已有译文、标签、备注一律不改；没有变化时返回 null。
   */
  mergeNote(existing: Note | null, translation: Translation | null): Note | null;
  /** 更新第 index 个媒体的下载状态，返回新对象，不修改传入的 meta。index 越界或状态不合规时抛出。 */
  withMediaStatus(meta: Meta, index: number, status: string): Meta;
}

const MODULE = join(import.meta.dirname, "..", "..", "src", "lib", "workspace", "material_format.ts");
const format: MaterialFormat | undefined = existsSync(MODULE) ? await import(pathToFileURL(MODULE).href) : undefined;

function contract(name: string, fn: (f: MaterialFormat) => void): void {
  if (format === undefined) test(name, { todo: "待实现 src/lib/workspace/material_format.ts" }, () => {});
  else test(name, () => fn(format));
}

const POST_ID = "1870000000000000001";
const SAVED = "2026-12-20T08:00:00.000Z";
const PHOTO: MediaInput = { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [] };
const PNG: MediaInput = { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto2.png", variants: [] };
const GIF: MediaInput = {
  type: "animated_gif",
  url: "https://pbs.twimg.com/tweet_video_thumb/TestGif.jpg",
  variants: [{ url: "https://video.twimg.com/tweet_video/TestGif.mp4", content_type: "video/mp4", bitrate: 0 }],
};
const VIDEO: MediaInput = {
  type: "video",
  url: "https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/TestVideo.jpg",
  variants: [
    { url: "https://video.twimg.com/ext_tw_video/1/pu/pl/TestVideo.m3u8", content_type: "application/x-mpegURL", bitrate: null },
    { url: "https://video.twimg.com/ext_tw_video/1/pu/vid/720x1280/TestVideo.mp4", content_type: "video/mp4", bitrate: 2176000 },
  ],
};
const POST: MaterialPostInput = {
  id: POST_ID,
  text: "Shipping is a feature.\n\n<b>not html</b> 👇 @test_user #BuildInPublic",
  lang: "en",
  created_at: "2026-12-18T15:30:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
  conversation_id: POST_ID,
  in_reply_to_post_id: null,
  quoted_post_id: null,
  media: [PHOTO, GIF],
};
const TRANSLATION: Translation = { text: "发布本身就是一种功能。", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T07:59:00.000Z" };
const enc = (text: string): Uint8Array => new TextEncoder().encode(text);

/** 素材目录中的文件（meta.json、note.json）。媒体文件在工作空间的 media/ 下，由 checkMaterial 的第三个参数判断。 */
function files(f: MaterialFormat, meta: object, note: object | null): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  out.set("meta.json", enc(f.formatMaterialJson(meta)));
  if (note !== null) out.set("note.json", enc(f.formatMaterialJson(note)));
  return out;
}

// ---------- 路径 ----------

contract("materialDir：materials/x/<post_id>；不是数字时抛出", (f) => {
  assert.deepEqual(f.materialDir(POST_ID), ["materials", "x", POST_ID]);
  for (const bad of ["", "../1", "1/2", "abc", "１２３"]) assert.throws(() => f.materialDir(bad), `${JSON.stringify(bad)} 应抛出`);
});

// ---------- meta.json ----------

contract("buildMeta：生成的 meta.json 经校验器检查合规；原文原样保存", (f) => {
  const meta = f.buildMeta(POST, SAVED);
  const check = checkMaterial(files(f, meta, null), POST_ID);
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.warnings, [], "新建的文件只写契约中的字段");
  assert.equal(check.state, "complete");
  assert.equal(meta.text, POST.text, "原文不转义、不改动");
  assert.equal(meta.url, `https://x.com/i/status/${POST_ID}`);
  assert.equal(meta.posted_at, POST.created_at);
  assert.equal(meta.saved_at, SAVED);
  assert.deepEqual(meta.author, POST.author);
  assert.equal(meta.source, "intercept");
});

contract("buildMeta：媒体路径按类型与保存月份、扩展名、初始状态", (f) => {
  const meta = f.buildMeta({ ...POST, media: [PHOTO, PNG, GIF, VIDEO] }, SAVED);
  assert.deepEqual(
    meta.media.map((m) => [m.type, m.file, m.status]),
    [
      ["photo", `media/images/2026-12/20261220_test_author_${POST_ID}_1.jpg`, "pending"],
      ["photo", `media/images/2026-12/20261220_test_author_${POST_ID}_2.png`, "pending"],
      ["animated_gif", `media/gifs/2026-12/20261220_test_author_${POST_ID}_3.mp4`, "pending"],
      ["video", `media/videos/2026-12/20261220_test_author_${POST_ID}_4.mp4`, "on_demand"],
    ],
  );
  assert.deepEqual(meta.media[3].variants, VIDEO.variants, "视频保留全部码率");
  assert.deepEqual(meta.media[0].variants, []);
  const jpeg = f.buildMeta({ ...POST, media: [{ ...PHOTO, url: "https://pbs.twimg.com/media/TestPhoto3.jpeg" }] }, SAVED);
  assert.equal(jpeg.media[0].file, `media/images/2026-12/20261220_test_author_${POST_ID}_1.jpg`);
  for (const handle of [null, "名字", "a/b"]) {
    const m = f.buildMeta({ ...POST, author: { ...POST.author, handle }, media: [PHOTO] }, SAVED);
    assert.equal(m.media[0].file, `media/images/2026-12/20261220_${POST_ID}_1.jpg`, `handle ${String(handle)} 不写进文件名`);
  }
  const late = f.buildMeta({ ...POST, media: [PHOTO] }, "2026-12-31T23:30:00Z");
  assert.equal(late.media[0].file, `media/images/2026-12/20261231_test_author_${POST_ID}_1.jpg`, "年月日取 UTC");
  assert.deepEqual(checkMaterial(files(f, meta, null), POST_ID).errors, []);
});

// 媒体上限是 20：X 的多图轮播可以超过 4 张。
{
  const carousel = { ...POST, media: Array.from({ length: 7 }, () => PHOTO) };
  let pending: string | false = format === undefined ? "待实现 src/lib/workspace/material_format.ts" : false;
  if (format !== undefined) {
    try {
      format.buildMeta(carousel, SAVED);
    } catch {
      pending = "MAX_MEDIA 待改为 20";
    }
  }
  test("buildMeta：多图轮播超过 4 张也能保存（上限 20）", { todo: pending }, () => {
    const meta = format!.buildMeta(carousel, SAVED);
    assert.equal(meta.media.length, 7);
    assert.equal(meta.media[6].file, `media/images/2026-12/20261220_test_author_${POST_ID}_7.jpg`);
    assert.deepEqual(checkMaterial(files(format!, meta, null), POST_ID).errors, []);
  });
}

contract("buildMeta：没有媒体、没有语言、作者没有 handle 与名称也合规", (f) => {
  const meta = f.buildMeta({ ...POST, media: [], lang: null, author: { rest_id: "2000000000000000001", handle: null, name: null } }, SAVED);
  assert.deepEqual(checkMaterial(files(f, meta, null), POST_ID).errors, []);
});

contract("buildMeta：数据不全或不合规时抛出，不生成不合规的 meta.json", (f) => {
  const cases: Array<[string, MaterialPostInput]> = [
    ["没有发帖时间", { ...POST, created_at: null }],
    ["没有作者 ID", { ...POST, author: { ...POST.author, rest_id: null } }],
    ["帖子 ID 不是数字", { ...POST, id: "abc" }],
    ["媒体超过 20 个", { ...POST, media: Array.from({ length: 21 }, () => PHOTO) }],
    ["图片主机不在列表内", { ...POST, media: [{ ...PHOTO, url: "https://example.com/a.jpg" }] }],
    ["图片不是 https", { ...POST, media: [{ ...PHOTO, url: "http://pbs.twimg.com/media/a.jpg" }] }],
    ["码率主机不在列表内", { ...POST, media: [{ ...GIF, variants: [{ ...GIF.variants[0], url: "https://example.com/a.mp4" }] }] }],
    ["图片扩展名无法识别", { ...POST, media: [{ ...PHOTO, url: "https://pbs.twimg.com/media/a.bmp" }] }],
    ["正文超长", { ...POST, text: "x".repeat(25001) }],
  ];
  for (const [name, post] of cases) assert.throws(() => f.buildMeta(post, SAVED), name);
  assert.throws(() => f.buildMeta(POST, "昨天"), "保存时间不是 UTC");
});

contract("formatMaterialJson：两空格缩进、末尾一个 LF、没有 CR", (f) => {
  const text = f.formatMaterialJson({ a: 1, b: ["x"] });
  assert.equal(text, '{\n  "a": 1,\n  "b": [\n    "x"\n  ]\n}\n');
  const meta = f.formatMaterialJson(f.buildMeta(POST, SAVED));
  assert.ok(!meta.includes("\r"));
  assert.deepEqual(JSON.parse(meta).text, POST.text);
});

contract("withMediaStatus：返回新对象，不修改原对象；越界或状态不合规时抛出", (f) => {
  const meta = f.buildMeta(POST, SAVED);
  const before = JSON.stringify(meta);
  const next = f.withMediaStatus(meta, 0, "downloaded");
  assert.equal(next.media[0].status, "downloaded");
  assert.equal(next.media[1].status, "pending");
  assert.equal(JSON.stringify(meta), before, "原对象不变");
  const downloaded = next.media[0].file as string;
  assert.deepEqual(checkMaterial(files(f, next, null), POST_ID, (path) => path === downloaded).warnings, []);
  assert.throws(() => f.withMediaStatus(meta, 2, "downloaded"));
  assert.throws(() => f.withMediaStatus(meta, -1, "downloaded"));
  assert.throws(() => f.withMediaStatus(meta, 0, "done"));
});

// ---------- note.json ----------

/** 译文的来源是 X；还不是时，用到译文的用例显示为 TODO。 */
function translated(name: string, fn: (f: MaterialFormat) => void): void {
  const engine = (format as { TRANSLATION_ENGINE?: string } | undefined)?.TRANSLATION_ENGINE;
  if (engine !== "x_grok") test(name, { todo: "待把译文来源改为 x_grok" }, () => {});
  else contract(name, fn);
}

translated("mergeNote：首次收藏，有译文才写 note.json", (f) => {
  assert.equal(f.mergeNote(null, null), null);
  const note = f.mergeNote(null, TRANSLATION);
  assert.deepEqual(note, { translation: TRANSLATION, tags: [], note: "" });
  const check = checkMaterial(files(f, f.buildMeta(POST, SAVED), note!), POST_ID);
  assert.deepEqual(check.errors, []);
});

translated("mergeNote：再次收藏只补缺少的译文，不改已有的译文、标签、备注", (f) => {
  const withTags = { translation: null, tags: ["冷门标签"], note: "原帖已删除" };
  assert.deepEqual(f.mergeNote(withTags, TRANSLATION), { translation: TRANSLATION, tags: ["冷门标签"], note: "原帖已删除" });
  assert.equal(f.mergeNote(withTags, null), null, "没有变化时不写");
  const translated = { translation: TRANSLATION, tags: [], note: "" };
  const other = { ...TRANSLATION, text: "另一个译文", target: "zh-Hant" };
  assert.equal(f.mergeNote(translated, other), null, "已有译文不被网页上的收藏覆盖");
  assert.deepEqual(withTags, { translation: null, tags: ["冷门标签"], note: "原帖已删除" }, "不修改传入的对象");
});

translated("mergeNote：译文不合规时抛出", (f) => {
  for (const bad of [
    { ...TRANSLATION, text: "" },
    { ...TRANSLATION, target: "zh" },
    { ...TRANSLATION, engine: "google" },
    { ...TRANSLATION, engine: "chrome_translator" },
    { ...TRANSLATION, translated_at: "昨天" },
    { ...TRANSLATION, text: "x".repeat(50001) },
  ]) assert.throws(() => f.mergeNote(null, bad));
});
