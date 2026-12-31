// 解析测试：X 长文。
// 期望值由本文件从 fixture 的原始结构独立提取，或写死在 helpers/article_samples.ts。src/lib/x/article.ts 还不存在时显示为 TODO。
//
// 接口（src/lib/x/article.ts）：
//   XPost.article: XArticle | null            不是长文时为 null
//   checkArticle(value: unknown): XArticle | null   接收方（Service Worker）的校验：只保留约定的字段，不合规为 null，不影响帖子
// TweetResultByRestId 加入 CAPTURED_OPERATIONS：帖子在 data.tweetResult.result，没有 instructions。

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseXResponse, type CapturedOperation } from "../../src/lib/x/timeline.ts";
import { ARTICLE, EMBEDDED, POST, SUMMARY, rawPost, singleResponse, timelineResponse } from "../helpers/article_samples.ts";

type Obj = Record<string, any>;
const MODULE = join(import.meta.dirname, "..", "..", "src", "lib", "x", "article.ts");
const ready = existsSync(MODULE);
const options = ready ? {} : { todo: "待实现 src/lib/x/article.ts" };
const { checkArticle } = (ready ? await import(pathToFileURL(MODULE).href) : {}) as { checkArticle(value: unknown): Obj | null };

const DIR = join(import.meta.dirname, "..", "fixtures", "x", "TweetResultByRestId");
const FILES = ["20261223_article_images.json", "20261223_article_video.json", "20261223_article_code_posts.json"];

function postsOf(operation: string, body: string): Obj[] {
  const result = parseXResponse(operation as CapturedOperation, body);
  assert.equal(result.status, "ok", JSON.stringify(result));
  return result.status === "ok" ? (result.posts as unknown as Obj[]) : [];
}

test("构造的长文：结构、格式、链接、图片、视频、代码、嵌入帖子，以及保存不了的内容", options, () => {
  const [post, ...rest] = postsOf("TweetResultByRestId", singleResponse());
  assert.equal(rest.length, 0);
  assert.equal(post!.id, POST);
  assert.equal(post!.text, "https://t.co/abc");
  assert.deepEqual(post!.media, [], "长文的图不算帖子的媒体");
  assert.deepEqual(post!.article, ARTICLE);
});

test("列表中的长文只有标题、摘要与封面：blocks 为 null；X 生成的 summary_text 不取", options, () => {
  assert.deepEqual(postsOf("TweetDetail", timelineResponse(rawPost(false)))[0]!.article, SUMMARY);
  assert.ok(!JSON.stringify(postsOf("TweetDetail", timelineResponse(rawPost()))).includes("X 生成的总结"));
});

test("同一响应中一处只有摘要、一处有全文：取全文，与先后无关", options, () => {
  for (const order of [[false, true], [true, false]]) {
    const found = postsOf("TweetDetail", timelineResponse(...order.map(rawPost))).filter((p) => p.id === POST);
    assert.equal(found.length, 1);
    assert.deepEqual(found[0]!.article, ARTICLE);
  }
});

test("普通帖子没有长文；长文数据损坏时按没有全文处理，不影响帖子", options, () => {
  const plain = rawPost();
  delete plain.article;
  assert.equal(postsOf("TweetDetail", timelineResponse(plain))[0]!.article, null);
  for (const state of [null, "x", {}, { blocks: "x" }, { blocks: [] }]) {
    const broken = rawPost() as Obj;
    broken.article.article_results.result.content_state = state;
    const post = postsOf("TweetDetail", timelineResponse(broken))[0]!;
    assert.equal(post.id, POST);
    assert.equal(post.article.blocks, null, JSON.stringify(state));
  }
});

test("偏移越界、落在表情中间、重叠：文字一个不丢，不产生半个字符", options, () => {
  const text = "a😀b加粗c";
  for (const [offset, length] of [[2, 3], [0, 999], [-5, 3], [999, 1], [0, 2], [1, 1], [Number.NaN, 2]]) {
    const raw = rawPost() as Obj;
    const state = raw.article.article_results.result.content_state;
    state.blocks = [{ key: "a", type: "unstyled", text, data: {}, entityRanges: [{ key: 3, offset: 1, length: 4 }], inlineStyleRanges: [{ style: "Bold", offset, length }, { style: "Italic", offset: 0, length: 4 }] }];
    const block = postsOf("TweetDetail", timelineResponse(raw))[0]!.article.blocks.at(-1);
    assert.equal(block.spans.map((s: Obj) => s.text).join(""), text, `${offset},${length}`);
    for (const s of block.spans) assert.ok(s.text.isWellFormed(), JSON.stringify(s));
  }
});

test("不是 http(s) 的链接只留文字；主机不对的媒体不要，图片说明保留", options, () => {
  const raw = rawPost() as Obj;
  const result = raw.article.article_results.result;
  result.content_state.entityMap[0].value.data.url = "javascript:alert(1)";
  result.media_entities[1].media_info.original_img_url = "https://evil.example/one.jpg";
  const { blocks, media } = postsOf("TweetDetail", timelineResponse(raw))[0]!.article;
  assert.ok(!JSON.stringify([blocks, media]).includes("javascript:") && !JSON.stringify([blocks, media]).includes("evil"));
  assert.ok(blocks[1].spans.map((s: Obj) => s.text).join("").startsWith("第一段，加粗和链接。"));
  assert.ok(blocks.some((b: Obj) => b.type === "missing" && b.text === "图一的说明"));
});

test("TweetResultByRestId 没有帖子时为 unknown，不当作空结果", options, () => {
  for (const data of [{}, { tweetResult: {} }, { tweetResult: { result: { __typename: "TweetTombstone" } } }]) assert.equal(parseXResponse("TweetResultByRestId" as CapturedOperation, JSON.stringify({ data })).status, "unknown");
});

for (const file of FILES) {
  test(`真实响应 ${file}：文字、代码、图片说明都在，媒体与嵌入帖子齐全`, options, () => {
    const body = readFileSync(join(DIR, file), "utf8");
    const raw = JSON.parse(body).data.tweetResult.result as Obj;
    const result = raw.article.article_results.result as Obj;
    const post = postsOf("TweetResultByRestId", body).find((p) => p.id === raw.rest_id)!;
    const { blocks, media } = post.article as { blocks: Obj[]; media: Obj[] };
    assert.equal(post.article.id, result.rest_id);
    assert.notEqual(post.article.id, post.id);

    const wanted = result.content_state.blocks.filter((b: Obj) => b.type !== "atomic").map((b: Obj) => b.text as string).filter((t: string) => t.trim() !== "");
    assert.deepEqual(blocks.filter((b) => "spans" in b).map((b) => b.spans.map((s: Obj) => s.text).join("")), wanted);

    const entities = new Map<string, Obj>(result.content_state.entityMap.map((e: Obj) => [e.key, e.value]));
    const atoms: Obj[] = result.content_state.blocks.filter((b: Obj) => b.type === "atomic").flatMap((b: Obj) => b.entityRanges.map((r: Obj) => entities.get(String(r.key))));
    const of = (type: string) => atoms.filter((e) => e.type === type).map((e) => e.data);
    assert.deepEqual(blocks.filter((b) => b.type === "post").map((b) => b.post_id), of("TWEET").map((d) => d.tweetId));
    assert.equal(blocks.filter((b) => b.type === "divider").length, of("DIVIDER").length);
    const code = blocks.filter((b) => b.type === "code");
    assert.equal(code.length, of("MARKDOWN").length);
    code.forEach((b, i) => assert.ok(of("MARKDOWN")[i].markdown.includes(b.text) && !b.text.startsWith("```")));

    const urls = new Map<string, string>(result.media_entities.map((m: Obj) => [m.media_id, m.media_info.original_img_url ?? m.media_info.preview_image.original_img_url]));
    const inline = blocks.filter((b) => b.type === "media").slice(1); // 第一个是封面
    assert.equal(media[blocks[0]!.media]!.url, result.cover_media.media_info.original_img_url);
    assert.deepEqual(inline.map((b) => media[b.media]!.url), of("MEDIA").flatMap((d) => d.mediaItems.map((m: Obj) => urls.get(m.mediaId))));
    assert.deepEqual(inline.map((b) => b.caption).filter((c) => c !== ""), of("MEDIA").map((d) => d.caption ?? "").filter((c) => c !== ""));
    assert.equal(blocks.filter((b) => b.type === "missing").length, 0);
    const links = result.content_state.blocks.filter((b: Obj) => b.type !== "atomic").flatMap((b: Obj) => b.entityRanges).length;
    assert.equal(blocks.flatMap((b) => b.spans ?? []).filter((s: Obj) => s.url !== undefined).length, links);
  });
}

test("接收方校验：合规的原样通过，多余字段去掉，不合规为 null", options, () => {
  assert.deepEqual(checkArticle(structuredClone(ARTICLE)), ARTICLE);
  assert.deepEqual(checkArticle(structuredClone(SUMMARY)), SUMMARY);
  assert.deepEqual(checkArticle({ ...structuredClone(ARTICLE), extra: 1, path: "../x" }), ARTICLE);
  const bad = (change: (a: Obj) => void): void => {
    const copy = structuredClone(ARTICLE) as Obj;
    change(copy);
    assert.equal(checkArticle(copy), null, String(change));
  };
  bad((a) => (a.id = "../1"));
  bad((a) => (a.media[0].url = "https://evil.example/a.jpg"));
  bad((a) => (a.media[3].variants[0].url = "http://video.twimg.com/a.mp4"));
  bad((a) => (a.blocks[0].media = 99));
  bad((a) => (a.blocks[1].spans[3].url = "javascript:alert(1)"));
  bad((a) => (a.blocks[2].type = "html"));
  bad((a) => (a.blocks.find((b: Obj) => b.type === "post").post_id = `${EMBEDDED}/x`));
  bad((a) => (a.blocks[2].spans[0].text = "字".repeat(200_001)));
  bad((a) => (a.blocks = Array.from({ length: 5001 }, () => ({ type: "divider" }))));
  bad((a) => (a.media = Array.from({ length: 81 }, () => a.media[0])));
  for (const value of [null, undefined, "x", [], {}]) assert.equal(checkArticle(value), null);
});

test("超过上限的长文按只有摘要处理（契约 §4.2）", options, () => {
  const raw = rawPost() as Obj;
  raw.article.article_results.result.content_state.blocks[1].text = "字".repeat(200_001);
  assert.deepEqual(postsOf("TweetDetail", timelineResponse(raw))[0]!.article, SUMMARY);
});
