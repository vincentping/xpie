// 验收测试：帖子上只有一个“存素材”按钮，视频没下载时才出现“下载视频”。
// 检查 dist/ 的几条：npm test 会先做产品构建。
// 设置中还有 show_download_button 时显示为 TODO。网页上的行为见 tests/e2e/material_loop.spec.ts。
//
// 接口（src/lib/messaging/mark_requests.ts）：Marks 增加两个布尔值
//   video_missing：已存，且有视频不在文件夹里、也不在等待下载
//   gif_missing：  同上，GIF

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_SETTINGS } from "../../src/lib/workspace/settings.ts";
import { computeMarks, parseMarksReply } from "../../src/lib/messaging/mark_requests.ts";
import { applyMediaStatus, executeSaveMaterial } from "../../src/lib/workspace/material_writer.ts";
import { memoryStampStore } from "../../src/lib/workspace/file_stamps.ts";
import { MemoryDir } from "../helpers/memory_fs.ts";

const DIST = join(import.meta.dirname, "..", "..", "dist");
const options = "show_download_button" in DEFAULT_SETTINGS ? { todo: "待实现" } : {};

type Media = { type: string; status: string; exists: boolean };
const marksOf = (media: Media[]) => (computeMarks as (ids: string[], list: unknown[]) => Record<string, Record<string, boolean>>)(["1"], [{ post_id: "1", translation: null, noted: false, media }])["1"]!;

test("标记说明视频、GIF 有没有下载：不在文件夹里、也不在等待下载的才算没有下载", options, () => {
  const missing = (...media: Media[]) => [marksOf(media).video_missing, marksOf(media).gif_missing];
  assert.deepEqual(missing(), [false, false]);
  assert.deepEqual(missing({ type: "video", status: "on_demand", exists: false }), [true, false]);
  assert.deepEqual(missing({ type: "video", status: "failed", exists: false }), [true, false]);
  assert.deepEqual(missing({ type: "video", status: "downloaded", exists: false }), [true, false], "文件被用户删掉了");
  assert.deepEqual(missing({ type: "video", status: "pending", exists: false }), [false, false], "等待下载");
  assert.deepEqual(missing({ type: "video", status: "on_demand", exists: true }), [false, false], "以文件为准");
  assert.deepEqual(missing({ type: "animated_gif", status: "on_demand", exists: false }), [false, true]);
  assert.deepEqual(missing({ type: "photo", status: "failed", exists: false }), [false, false], "图片不用“下载视频”");
  assert.deepEqual(missing({ type: "animated_gif", status: "failed", exists: false }, { type: "video", status: "on_demand", exists: false }), [true, true]);
});

test("标记只有布尔值；没有存过的都是 false；内容脚本只认布尔值", options, () => {
  const partial = existsSync(join(import.meta.dirname, "..", "..", "src", "lib", "x", "article.ts")) ? { article_partial: false } : {};
  assert.deepEqual((computeMarks as (ids: string[], list: null) => unknown)(["1"], null), { "1": { ...partial, saved: false, translated: false, noted: false, video_missing: false, gif_missing: false } });
  const reply = { status: "ok", marks: { "1": { saved: true, translated: false, noted: false, video_missing: true, gif_missing: "yes", file: "media/x.mp4" } } };
  assert.deepEqual(parseMarksReply(reply, ["1"]), { "1": { ...partial, saved: true, translated: false, noted: false, video_missing: true, gif_missing: false } });
});

test("再点一次“存素材”：下载失败的图片与 GIF 重新下载，没下载的视频不动", options, async () => {
  const root = new MemoryDir();
  const stamps = memoryStampStore();
  const url = (name: string) => `https://pbs.twimg.com/media/${name}.jpg`;
  const variants = [{ url: "https://video.twimg.com/v/a.mp4", content_type: "video/mp4", bitrate: 1000 }];
  const task = (id: string) => ({
    type: "save_material" as const, task_id: id, created_at: "2026-12-23T08:00:00.000Z", translation: null, download: false,
    post: {
      id: "1", author: { rest_id: "2", handle: "example", name: "Example" }, text: "x", lang: "en", created_at: "2026-12-20T08:00:00.000Z",
      conversation_id: "1", in_reply_to_post_id: null, quoted_post_id: null,
      media: [{ type: "photo", url: url("a"), variants: [] }, { type: "animated_gif", url: url("b"), variants }, { type: "video", url: url("c"), variants }],
    },
  });
  type Task = Parameters<typeof executeSaveMaterial>[1];
  type Root = Parameters<typeof executeSaveMaterial>[0];
  const save = async (id: string) => {
    const result = await executeSaveMaterial(root as unknown as Root, task(id) as unknown as Task, stamps);
    if (result.status !== "saved") throw new Error(JSON.stringify(result));
    return result.meta;
  };
  const first = await save("t1");
  assert.deepEqual(first.media.map((m) => m.status), ["pending", "pending", "on_demand"]);
  for (const index of [0, 1]) await applyMediaStatus(root as unknown as Root, "1", index, "failed", stamps);
  assert.deepEqual((await save("t2")).media.map((m) => m.status), ["pending", "pending", "on_demand"]);
});

test("用户看得到的文字不再用“收藏”，免得和 X 的书签混淆", options, () => {
  const files = [...readdirSync(DIST).filter((name) => /\.(js|html|json)$/.test(name)), "_locales/zh_CN/messages.json"];
  assert.ok(files.includes("content.js"));
  for (const file of files) {
    const lines = readFileSync(join(DIST, file), "utf8").split("\n").filter((line) => line.includes("收藏"));
    assert.deepEqual(lines, [], file);
  }
});

test("XPie 标识画在按钮里：不开放扩展文件给网页（网页能借此查出装了什么扩展）", options, () => {
  const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
  assert.equal("web_accessible_resources" in manifest, false);
  assert.match(readFileSync(join(DIST, "content.js"), "utf8"), /data-xpie-logo/);
});
