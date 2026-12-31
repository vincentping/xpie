// 生成规模测试用的工作空间（docs/testing.md §4“规模”）。全部是构造的内容，不含真实数据。
// 用法（在仓库根目录）：node tests/fixtures/tools/make_workspace.mjs <空目录或新目录> <条数>
// 内容固定：同样的条数每次生成的素材相同。每 10 条：6 条带图片，1 条 GIF，1 条未下载的视频，2 条没有媒体；七成有译文，每条 0–2 个标签。
// 第 777 条有唯一的标签“冷门标签777”，备注含“只出现一次的备注”。GIF 是占位文件，不能播放。

import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { deflateSync, crc32 } from "node:zlib";
import { TRANSLATION_ENGINE, buildMeta, formatMaterialJson, withMediaStatus } from "../../../src/lib/workspace/material_format.ts";
import { README_TEMPLATE, workspaceJson } from "../../../src/lib/workspace/workspace_meta.ts";

const [target, countText] = process.argv.slice(2);
const count = Number(countText);
if (target === undefined || !Number.isInteger(count) || count < 1 || count > 100_000) {
  console.error("用法：node tests/fixtures/tools/make_workspace.mjs <空目录或新目录> <条数 1–100000>");
  process.exit(1);
}
await mkdir(target, { recursive: true });
if ((await readdir(target)).length > 0) {
  console.error("目录不是空的，没有写入");
  process.exit(1);
}

/** 1200×800 的纯色 PNG：解码后的大小接近真实图片，文件很小。 */
function png(r, g, b) {
  const [w, h] = [1200, 800];
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
const images = [png(200, 80, 80), png(80, 160, 90), png(70, 110, 200), png(210, 170, 60)];
const sentences = ["Shipping is a feature, and patience is one too.", "Small tools beat big plans.", "Write the test before the fix.", "Good defaults remove most settings.", "A slow page is a broken page."];
const translated = ["交付是一种功能，耐心也是。", "小工具胜过大计划。", "先写测试，再修问题。", "好的默认值能省掉大部分设置。", "慢的页面就是坏的页面。"];
const pick = (list, i, n) => Array.from({ length: n }, (_, k) => list[(i + k * 3) % list.length]).join(" ");

async function put(path, data) {
  const file = join(target, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

async function material(i) {
  const id = String(1_900_000_000_000_000_000n + BigInt(i));
  // 每小时一条，往前排：保存时间都不同，跨多个月。
  const savedAt = new Date(Date.UTC(2026, 11, 1) - i * 3_600_000).toISOString();
  const kind = i % 10;
  const video = (name, bitrate) => [{ url: `https://video.twimg.com/${name}.mp4`, content_type: "video/mp4", bitrate }];
  const media = kind < 6 ? [{ type: "photo", url: `https://pbs.twimg.com/media/scale_${i}.png`, variants: [] }]
    : kind === 6 ? [{ type: "animated_gif", url: `https://pbs.twimg.com/scale_${i}.jpg`, variants: video(`gif_${i}`, 0) }]
    : kind === 7 ? [{ type: "video", url: `https://pbs.twimg.com/scale_${i}.jpg`, variants: video(`video_${i}`, 2_000_000) }] : [];
  let meta = buildMeta({
    id, text: `#${i} ${pick(sentences, i, 2 + (i % 6))}`, lang: "en", created_at: savedAt,
    author: { rest_id: String(2_000_000_000 + (i % 500)), handle: `scale_user_${i % 500}`, name: `Scale User ${i % 500}` },
    conversation_id: id, in_reply_to_post_id: null, quoted_post_id: null, media,
  }, savedAt);
  if (kind < 7) {
    await put(meta.media[0].file, kind < 6 ? images[i % 4] : Buffer.from("placeholder"));
    meta = withMediaStatus(meta, 0, "downloaded");
  }
  const tags = [...(i % 3 === 0 ? [`标签${i % 40}`] : []), ...(i % 7 === 0 ? ["待整理"] : []), ...(i === 777 ? ["冷门标签777"] : [])];
  const note = i === 777 ? "只出现一次的备注" : i % 11 === 0 ? `备注 ${i}` : "";
  const translation = i % 10 < 7 ? { text: `${i} ${pick(translated, i, 2 + (i % 6))}`, target: "zh-Hans", source_lang: "en", engine: TRANSLATION_ENGINE, translated_at: savedAt } : null;
  if (translation !== null || tags.length > 0 || note !== "") await put(`materials/x/${id}/note.json`, formatMaterialJson({ translation, tags, note }));
  await put(`materials/x/${id}/meta.json`, formatMaterialJson(meta));
}

await put("README.md", README_TEMPLATE);
for (let start = 0; start < count; start += 64) await Promise.all(Array.from({ length: Math.min(64, count - start) }, (_, k) => material(start + k)));
await put("workspace.json", workspaceJson(crypto.randomUUID()));
console.log(`已生成 ${count} 条素材：${target}`);
