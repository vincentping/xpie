// 契约测试（契约 §4.4）：校验器认得出不合规的整串。
// 扩展写出的整串由 tests/acceptance/thread_material.test.ts 用同一个校验器检查。

import { test } from "node:test";
import assert from "node:assert/strict";
import { checkMaterial } from "./material_validator.ts";

const [HEAD, SECOND, THIRD] = ["1870000000000000001", "1870000000000000002", "1870000000000000003"];
const enc = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v, null, 2) + "\n");
const translation = { text: "译文", target: "zh-Hans", source_lang: "en", engine: "x_grok", translated_at: "2026-12-30T08:00:00.000Z" };
const make = (): any => ({
  meta: {
    post_id: HEAD,
    url: `https://x.com/i/status/${HEAD}`,
    posted_at: "2026-12-30T07:00:00.000Z",
    saved_at: "2026-12-30T08:00:00.000Z",
    author: { rest_id: "200001", handle: "writer", name: "作者" },
    text: "第一条",
    lang: "zh",
    conversation_id: HEAD,
    in_reply_to_post_id: null,
    quoted_post_id: null,
    media: [{ type: "photo", url: "https://pbs.twimg.com/media/a.jpg", variants: [], file: `media/images/2026-12/20261230_writer_${HEAD}_1.jpg`, status: "pending" }],
    source: "intercept",
    thread: {
      complete: true,
      posts: [
        { post_id: SECOND, posted_at: "2026-12-30T07:01:00.000Z", text: "@reader 第二条", lang: "zh", quoted_post_id: null, media: [0], reply_prefix: "@reader " },
        { post_id: THIRD, posted_at: "2026-12-30T07:02:00.000Z", text: "第三条", lang: null, quoted_post_id: null, media: [] },
      ],
    },
  },
  note: { translation: null, tags: [], note: "", thread_translations: { [SECOND]: translation } },
});
const check = (change: (m: any) => void = () => {}) => {
  const m = make();
  change(m);
  return checkMaterial(new Map([["meta.json", enc(m.meta)], ["note.json", enc(m.note)]]), HEAD);
};

test("合规的整串没有错误与警告", () => {
  assert.deepEqual(check(), { errors: [], warnings: [], state: "complete" });
});

const BAD: Array<[string, (m: any) => void, RegExp]> = [
  ["没有其余各条时不该有 thread", (m) => (m.meta.thread.posts = []), /thread\.posts/],
  ["complete 不是布尔值", (m) => (m.meta.thread.complete = "yes"), /complete/],
  ["帖子重复", (m) => (m.meta.thread.posts[1].post_id = SECOND), /重复/],
  ["第一条不该再写进 posts", (m) => (m.meta.thread.posts[0].post_id = HEAD), /重复/],
  ["媒体序号越界", (m) => (m.meta.thread.posts[0].media = [1]), /media 的序号/],
  ["reply_prefix 不是正文的开头", (m) => (m.meta.thread.posts[1].reply_prefix = "@reader "), /reply_prefix/],
  ["缺少字段", (m) => delete m.meta.thread.posts[0].text, /字段应为/],
  ["译文写成 null", (m) => (m.note.thread_translations[SECOND] = null), /应为对象/],
  ["没有译文时不该有空对象", (m) => (m.note.thread_translations = {}), /非空对象/],
];
for (const [name, change, pattern] of BAD)
  test(`不合规：${name}`, () => {
    assert.match(check(change).errors.join("\n"), pattern);
  });

test("译文属于还没有写进 thread 的帖子：是中断的补全，只警告", () => {
  const { errors, warnings } = check((m) => (m.note.thread_translations["1870000000000000009"] = translation));
  assert.deepEqual([errors, warnings.length], [[], 1]);
});
