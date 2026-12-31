// 一条帖子能不能存成素材（契约 §4）。纯函数，不碰文件：Service Worker 入队前检查，写入时用同样的函数生成内容。

import { renderArticle } from "./article_markdown.ts";
import { buildMeta, checkTranslation, withArticle, type MaterialPostInput, type Meta, type Translation } from "./material_format.ts";
import type { ArticleBlock, XArticle } from "../x/article.ts";

/** 有全文的长文：补上长文信息的 meta 与 article.md 的内容。表示不了时抛出。 */
export function buildArticle(meta: Meta, article: XArticle, blocks: readonly ArticleBlock[]): { meta: Meta; markdown: string } {
  const full = withArticle(meta, article);
  return { meta: full, markdown: renderArticle(full, blocks, article.media.map((m) => full.media.find((x) => x.url === m.url)?.file)) };
}

/** 数据不全、不能保存的原因，可直接显示给用户；能保存时为 null。 */
export function unsavableReason(post: MaterialPostInput, savedAt: string, translation: Translation | null): string | null {
  try {
    const meta = buildMeta(post, savedAt);
    if (translation !== null) checkTranslation(translation);
    const article = post.article ?? null;
    if (article !== null && article.blocks !== null) buildArticle(meta, article, article.blocks);
    return null;
  } catch (error) {
    // 界面上前面已经写着“没有保存：”。
    return (error instanceof Error ? error.message : String(error)).replace(/^不能保存：/, "");
  }
}
