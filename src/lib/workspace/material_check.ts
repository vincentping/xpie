// 一条帖子能不能存成素材（契约 §4）。纯函数，不碰文件：Service Worker 入队前检查，写入时用同样的函数生成内容。

import { technical } from "../i18n/index.ts";
import { renderArticle } from "./article_markdown.ts";
import { UnsavableError, buildMeta, checkTranslation, errorText, withArticle, type MaterialPostInput, type Meta, type Translation } from "./material_format.ts";
import type { ArticleBlock, XArticle } from "../x/article.ts";

/** 有全文的长文：补上长文信息的 meta 与 article.md 的内容。表示不了时抛出。 */
export function buildArticle(meta: Meta, article: XArticle, blocks: readonly ArticleBlock[]): { meta: Meta; markdown: string } {
  const full = withArticle(meta, article);
  return { meta: full, markdown: renderArticle(full, blocks, article.media.map((m) => full.media.find((x) => x.url === m.url)?.file)) };
}

/** 数据不全、不能保存的原因，接在“没有保存”后面显示；能保存时为 null，英文界面不显示原因，为空文字。 */
export function unsavableReason(post: MaterialPostInput, savedAt: string, translation: Translation | null): string | null {
  try {
    const meta = buildMeta(post, savedAt);
    if (translation !== null) checkTranslation(translation);
    const article = post.article ?? null;
    if (article !== null && article.blocks !== null) buildArticle(meta, article, article.blocks);
    return null;
  } catch (error) {
    return technical(errorText(error instanceof UnsavableError ? error.cause : error));
  }
}
