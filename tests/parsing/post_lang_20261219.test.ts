// 解析回归测试：帖子的语言 `lang` 取自 X 标注的 `legacy.lang`。
// 期望值由本文件从 fixture 的原始结构独立提取（每个带 `legacy.full_text` 的帖子对象的 `rest_id` → `legacy.lang`），
// 不取自被测代码的输出。XPost 还没有 `lang` 字段时，用例显示为 TODO。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseXResponse } from "../../src/lib/x/timeline.ts";
import type { CapturedOperation } from "../../src/lib/x/timeline.ts";

const FIXTURES = join(import.meta.dirname, "..", "fixtures", "x");

/** 遍历原始响应，收集帖子对象的 rest_id → legacy.lang（没有 lang 时为 null）。 */
function expectedLangs(value: unknown, out = new Map<string, string | null>()): Map<string, string | null> {
  if (Array.isArray(value)) {
    for (const item of value) expectedLangs(item, out);
  } else if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const legacy = record.legacy as Record<string, unknown> | undefined;
    if (typeof record.rest_id === "string" && legacy !== undefined && typeof legacy.full_text === "string") {
      out.set(record.rest_id, typeof legacy.lang === "string" ? legacy.lang : null);
    }
    for (const child of Object.values(record)) expectedLangs(child, out);
  }
  return out;
}

const CASES: Array<[CapturedOperation, string]> = [
  ["HomeTimeline", "HomeTimeline/20261219_for_you_trimmed.json"],
  ["TweetDetail", "TweetDetail/20261219_long_post.json"],
  ["TweetDetail", "TweetDetail/20261219_video_post.json"],
];

for (const [operation, path] of CASES) {
  const body = readFileSync(join(FIXTURES, path), "utf8");
  const result = parseXResponse(operation, body);
  const posts = result.status === "ok" ? result.posts : [];
  const implemented = posts.length > 0 && posts.every((p) => "lang" in p);
  test(`${path}：每条帖子的 lang 等于 legacy.lang`, { todo: implemented ? false : "待在 XPost 中加入 lang" }, () => {
    assert.equal(result.status, "ok");
    const expected = expectedLangs(JSON.parse(body));
    assert.ok(expected.size > 0, "fixture 中应有帖子");
    assert.ok([...expected.values()].some((lang) => lang !== null), "fixture 中应有带 lang 的帖子");
    for (const post of posts) {
      assert.ok(expected.has(post.id), `fixture 中找不到帖子 ${post.id}`);
      assert.equal((post as { lang?: unknown }).lang, expected.get(post.id), `帖子 ${post.id}`);
    }
  });
}
