// 素材校验器自身的测试。
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMaterial, expectedMediaPath } from "./material_validator.ts";

const POST = "1870000000000000001";
const enc = (v: unknown): Uint8Array => new TextEncoder().encode(typeof v === "string" ? v : JSON.stringify(v, null, 2) + "\n");

const META = {
  post_id: POST,
  url: `https://x.com/i/status/${POST}`,
  posted_at: "2026-12-18T15:30:00Z",
  saved_at: "2026-12-20T08:00:00.000Z",
  author: { rest_id: "2000000000000000001", handle: "test_author", name: "Test Author" },
  text: "Shipping is a feature.\nSecond line 👇",
  lang: "en",
  conversation_id: POST,
  in_reply_to_post_id: null,
  quoted_post_id: null,
  media: [
    { type: "photo", url: "https://pbs.twimg.com/media/TestPhoto1.jpg", variants: [], file: `media/images/2026-12/20261220_test_author_${POST}_1.jpg`, status: "downloaded" },
    {
      type: "animated_gif",
      url: "https://pbs.twimg.com/tweet_video_thumb/TestGif.jpg",
      variants: [{ url: "https://video.twimg.com/tweet_video/TestGif.mp4", content_type: "video/mp4", bitrate: 0 }],
      file: `media/gifs/2026-12/20261220_test_author_${POST}_2.mp4`,
      status: "pending",
    },
  ],
  source: "intercept",
};
const NOTE = {
  translation: { text: "发布本身就是一种功能。", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-20T07:59:00.000Z" },
  tags: [],
  note: "",
};

const PHOTO_FILE = META.media[0].file;
const GIF_FILE = META.media[1].file;

/** 素材目录中的文件。meta、note 传 null 表示没有这个文件。 */
function material(meta: unknown = META, note: unknown = NOTE, extra: Record<string, Uint8Array> = {}): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>(Object.entries(extra));
  if (meta !== null) files.set("meta.json", enc(meta));
  if (note !== null) files.set("note.json", enc(note));
  return files;
}
/** 工作空间中存在的媒体文件（相对根目录）。默认只有第一张图片。 */
const exists = (...paths: string[]) => (path: string) => paths.includes(path);
const DEFAULT_MEDIA = exists(PHOTO_FILE);
const withMeta = (patch: Record<string, unknown>) => material({ ...META, ...patch });
const withNote = (patch: Record<string, unknown>) => material(META, { ...NOTE, ...patch });

function rejects(files: Map<string, Uint8Array>, expected: RegExp, postId = POST): void {
  const check = checkMaterial(files, postId, DEFAULT_MEDIA);
  assert.ok(check.errors.some((e) => expected.test(e)), `应报错 ${expected}，实际：${JSON.stringify(check.errors)}`);
}

test("完整素材：合规，没有警告", () => {
  const check = checkMaterial(material(), POST, DEFAULT_MEDIA);
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.warnings, []);
  assert.equal(check.state, "complete");
});

test("没有 note.json 的素材合规（收藏时没有译文就不写 note.json）", () => {
  const check = checkMaterial(material(META, null), POST, DEFAULT_MEDIA);
  assert.deepEqual(check.errors, []);
  assert.equal(check.state, "complete");
});

test("只有 note.json：未完成的保存，不是错误", () => {
  const check = checkMaterial(material(null, NOTE), POST);
  assert.deepEqual(check.errors, []);
  assert.equal(check.state, "incomplete");
  assert.ok(check.warnings.some((w) => /未完成的保存/.test(w)));
});

test("空目录不是素材", () => {
  assert.equal(checkMaterial(new Map(), POST).state, "not_material");
});

test("文件格式：BOM、CR、末尾缺 LF、非 JSON、非对象都报错", () => {
  const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...enc(META)]);
  rejects(material(null, null, { "meta.json": bom }), /BOM/);
  rejects(material(JSON.stringify(META).replace(/,/g, ",\r\n") + "\n"), /CR/);
  rejects(material(JSON.stringify(META)), /LF 结尾/);
  rejects(material("{not json\n"), /不是 JSON/);
  rejects(material("[1]\n"), /不是 JSON 对象/);
});

test("缺字段报错；不认识的字段、不认识的 source 与 engine 是警告（契约 §8）", () => {
  const { lang: _lang, ...missing } = META;
  rejects(material(missing), /字段应为/);
  const photo = META.media[0];
  const gif = META.media[1];
  const check = checkMaterial(
    material(
      { ...META, extra: 1, source: "future_source", author: { ...META.author, extra: 1 }, media: [{ ...photo, extra: 1 }, { ...gif, variants: [{ ...gif.variants[0], extra: 1 }] }] },
      { ...NOTE, extra: 1, translation: { ...NOTE.translation, extra: 1, engine: "future_engine" } },
    ),
    POST,
    DEFAULT_MEDIA,
  );
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.warnings.sort(), [
    "author：不认识的字段 extra",
    "media[0]：不认识的字段 extra",
    "media[1].variants[0]：不认识的字段 extra",
    "meta.json：不认识的字段 extra",
    "note.json：不认识的字段 extra",
    "source：不认识的值 future_source",
    "translation.engine：不认识的值 future_engine",
    "translation：不认识的字段 extra",
  ].sort());
});

test("meta.json：post_id 与目录名、url 必须一致", () => {
  rejects(material(), /与目录名/, "1870000000000000002");
  rejects(withMeta({ url: `https://x.com/test_author/status/${POST}` }), /url 应为/);
  rejects(withMeta({ post_id: "abc" }), /post_id 不是数字/);
});

test("meta.json：时间、作者、语言、关联帖子 ID、source", () => {
  rejects(withMeta({ posted_at: "2026-12-18 15:30:00" }), /posted_at/);
  rejects(withMeta({ saved_at: null }), /saved_at/);
  rejects(withMeta({ author: { rest_id: "x", handle: "a", name: "b" } }), /author.rest_id/);
  rejects(withMeta({ author: { rest_id: "1", handle: "", name: null } }), /author.handle/);
  rejects(withMeta({ lang: "English" }), /lang/);
  rejects(withMeta({ quoted_post_id: 123 }), /quoted_post_id/);
  for (const source of ["DOM", "", "a b", null, "x".repeat(33)]) rejects(withMeta({ source }), /source/);
  rejects(withMeta({ text: "x".repeat(25001) }), /text 超过/);
  assert.deepEqual(checkMaterial(withMeta({ lang: null, author: { rest_id: "1", handle: null, name: null }, media: [] }), POST).errors, []);
  assert.deepEqual(checkMaterial(withMeta({ lang: "zh-Hant" }), POST).errors, []);
});

test("links、quoted：可选；写了就要合规（契约 §4.3）", () => {
  const link = { url: "https://t.co/a1", expanded_url: "https://example.com/a" };
  const quoted = { post_id: "1870000000000000009", posted_at: "2026-12-18T15:30:00.000Z", author: { rest_id: "3", handle: "other", name: null }, text: "看 https://t.co/a1", lang: "zh" };
  const base = { text: "一 https://t.co/a1 二 https://t.co/b2", quoted_post_id: quoted.post_id };
  const ok = checkMaterial(withMeta({ ...base, links: [link, { ...link, url: "https://t.co/b2" }], quoted: { ...quoted, links: [link], article_title: "标题" } }), POST, DEFAULT_MEDIA);
  assert.deepEqual([ok.errors, ok.warnings], [[], []]);
  const bad = (patch: object, expected: RegExp) => rejects(withMeta({ ...base, ...patch }), expected);
  bad({ links: [] }, /links 应为非空数组/);
  bad({ links: null }, /links 应为非空数组/);
  bad({ links: [link, link] }, /重复/);
  bad({ links: [{ ...link, url: "https://t.co/b2" }, link] }, /顺序/);
  bad({ links: [{ ...link, url: "https://t.co/none" }] }, /不在正文中/);
  bad({ links: [{ ...link, expanded_url: "javascript:alert(1)" }] }, /expanded_url/);
  bad({ quoted: null }, /quoted 应为对象/);
  bad({ quoted: { ...quoted, post_id: "5" } }, /quoted\.post_id/);
  bad({ quoted: { ...quoted, posted_at: null } }, /quoted\.posted_at/);
  bad({ quoted: { ...quoted, author: null } }, /quoted\.author/);
});

test("media：主机、码率、状态", () => {
  const photo = META.media[0];
  const gif = META.media[1];
  rejects(withMeta({ media: [{ ...photo, url: "http://pbs.twimg.com/media/a.jpg" }] }), /url 应为 https:\/\/pbs/);
  rejects(withMeta({ media: [{ ...photo, url: "https://example.com/a.jpg" }] }), /url 应为 https:\/\/pbs/);
  rejects(withMeta({ media: [{ ...photo, variants: gif.variants }] }), /图片没有码率/);
  rejects(withMeta({ media: [photo, { ...gif, variants: [] }] }), /至少有一个码率/);
  rejects(withMeta({ media: [photo, { ...gif, variants: [{ ...gif.variants[0], url: "https://pbs.twimg.com/a.mp4" }] }] }), /video.twimg.com/);
  rejects(withMeta({ media: [photo, { ...gif, variants: [{ ...gif.variants[0], bitrate: -1 }] }] }), /bitrate/);
  rejects(withMeta({ media: [{ ...photo, status: "done" }] }), /status 不合规/);
  rejects(withMeta({ media: Array.from({ length: 21 }, (_, i) => ({ ...photo, file: expectedMediaPath("photo", META.saved_at, "test_author", POST, i, "jpg"), status: "pending" })) }), /超过 20 项/);
  const seven = Array.from({ length: 7 }, (_, i) => ({ ...photo, file: expectedMediaPath("photo", META.saved_at, "test_author", POST, i, "jpg"), status: "pending" }));
  assert.deepEqual(checkMaterial(withMeta({ media: seven }), POST).errors, [], "7 张图的轮播合规");
  // 用户点“下载”后视频也是 pending
  const video = { ...gif, type: "video", file: `media/videos/2026-12/20261220_test_author_${POST}_2.mp4`, status: "pending" };
  assert.deepEqual(checkMaterial(withMeta({ media: [photo, video] }), POST, DEFAULT_MEDIA).errors, []);
});

test("media.file：按类型分目录、按保存月份分子目录，文件名为 保存日期_handle_帖子ID_序号", () => {
  const photo = META.media[0];
  const gif = META.media[1];
  const bad = (file: string, media = [{ ...photo, file }]) => rejects(withMeta({ media }), /file 应为/);
  bad(`media/1.jpg`);
  bad(`media/gifs/2026-12/20261220_test_author_${POST}_1.jpg`); // 图片放进了 gifs
  bad(`media/images/2026-11/20261220_test_author_${POST}_1.jpg`); // 月份不是保存月份
  bad(`media/images/2026-12/20261218_test_author_${POST}_1.jpg`); // 日期不是保存日期
  bad(`media/images/2026-12/20261220_other_${POST}_1.jpg`); // handle 不是作者的
  bad(`media/images/2026-12/20261220_${POST}_1.jpg`); // 作者有 handle 却省略
  bad(`media/images/2026-12/20261220_test_author_1870000000000000002_1.jpg`); // 帖子 ID 不对
  bad(`media/images/2026-12/20261220_test_author_${POST}_2.jpg`); // 序号不对
  bad(`media/images/2026-12/20261220_test_author_${POST}_1.gif`); // 图片扩展名
  bad(`media/images/2026-12/20261220_test_author_${POST}_1.mp4`);
  bad(`materials/x/${POST}/media/1.jpg`);
  rejects(withMeta({ media: [photo, { ...gif, file: `media/gifs/2026-12/20261220_test_author_${POST}_2.gif` }] }), /file 应为/);
  for (const ext of ["png", "webp"]) {
    const file = `media/images/2026-12/20261220_test_author_${POST}_1.${ext}`;
    assert.deepEqual(checkMaterial(withMeta({ media: [{ ...photo, file }] }), POST, exists(file)).errors, [], ext);
  }
  // handle 为 null 或含 X 不允许的字符时，文件名省略 handle
  const noHandle = `media/images/2026-12/20261220_${POST}_1.jpg`;
  for (const handle of [null, "名字", "a b"]) {
    const meta = { ...META, author: { ...META.author, handle }, media: [{ ...photo, file: noHandle }] };
    assert.deepEqual(checkMaterial(material(meta), POST, exists(noHandle)).errors, [], String(handle));
  }
  // 年月日取 saved_at 的 UTC
  const lateFile = `media/images/2026-12/20261231_test_author_${POST}_1.jpg`;
  assert.deepEqual(checkMaterial(withMeta({ saved_at: "2026-12-31T23:30:00Z", media: [{ ...photo, file: lateFile }] }), POST, exists(lateFile)).errors, []);
});

test("下载状态与文件不一致：警告，不是错误（以文件为准）", () => {
  const missingFile = checkMaterial(material(), POST, exists());
  assert.deepEqual(missingFile.errors, []);
  assert.ok(missingFile.warnings.some((w) => w.includes(PHOTO_FILE) && /文件不存在/.test(w)));
  const extraFile = checkMaterial(material(), POST, exists(PHOTO_FILE, GIF_FILE));
  assert.ok(extraFile.warnings.some((w) => w.includes(GIF_FILE) && /文件已存在/.test(w)));
  assert.deepEqual(checkMaterial(material(), POST).warnings, [], "不传 mediaExists 时不核对媒体文件");
});

test("素材目录中契约之外的文件：警告；.crswap 忽略", () => {
  const check = checkMaterial(material(META, NOTE, { "meta.json.crswap": new Uint8Array([1]), "notes.txt": new Uint8Array([1]), "media/1.jpg": new Uint8Array([1]) }), POST, DEFAULT_MEDIA);
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.warnings.sort(), ["契约之外的文件：media/1.jpg", "契约之外的文件：notes.txt"]);
});

test("note.json：译文、标签、备注", () => {
  rejects(withNote({ translation: { ...NOTE.translation, text: "" } }), /translation.text/);
  rejects(withNote({ translation: { ...NOTE.translation, target: "zh" } }), /translation.target/);
  for (const engine of ["X Grok", "", null, "x".repeat(33)]) rejects(withNote({ translation: { ...NOTE.translation, engine } }), /translation.engine/);
  rejects(withNote({ translation: { ...NOTE.translation, translated_at: "昨天" } }), /translated_at/);
  const { engine: _e, ...noEngine } = NOTE.translation;
  rejects(withNote({ translation: noEngine }), /translation 的字段/);
  rejects(withNote({ tags: ["a", "a"] }), /重复/);
  rejects(withNote({ tags: [" a"] }), /首尾无空白/);
  rejects(withNote({ tags: [""] }), /首尾无空白/);
  rejects(withNote({ note: "x".repeat(10001) }), /note 超过/);
  rejects(withNote({ note: null }), /note 不是字符串/);
  const { note: _n, ...missing } = NOTE;
  rejects(material(META, missing), /note.json 的字段/);
  assert.deepEqual(checkMaterial(withNote({ translation: null, tags: ["冷门标签"], note: "原帖已删除" }), POST).errors, []);
});
