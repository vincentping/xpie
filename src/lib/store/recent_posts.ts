// 内容脚本内存中的最近帖子：是否带媒体、引用的帖子（决定引用卡片有没有按钮），取自被动解析的结果，不从 DOM 读。
// 长文的 ID、嵌入的帖子（决定长文页面的按钮）、有没有读到全文（决定按钮的文字）也在这里。
// 与发给 Service Worker 写进帖子缓存的是同一份解析结果。只在本页内存中，刷新即清空；上限 MAX_RECENT_POSTS 条。

import { embeddedPosts, preferArticle, type XArticle } from "../x/article.ts";
import type { XPost } from "../x/timeline.ts";

export const MAX_RECENT_POSTS = 2000;

export type RecentPost = { has_media: boolean; quoted_post_id: string | null; conversation_id: string | null; article: XArticle | null };
/** 长文所在的帖子，与正文中嵌入的帖子（不含它自己）。embedded 为 null：只见过摘要，不知道嵌入了哪些。 */
export type ArticlePost = { post_id: string; embedded: ReadonlySet<string> | null };

export function createRecentPosts(max = MAX_RECENT_POSTS) {
  const map = new Map<string, RecentPost>();
  return {
    add(posts: readonly XPost[]): void {
      for (const p of posts) {
        const article = preferArticle(map.get(p.id)?.article, p.article);
        map.delete(p.id); // 重新插入到末尾：Map 按插入顺序，最旧的在前
        map.set(p.id, { has_media: p.media.length > 0, quoted_post_id: p.quoted_post_id, conversation_id: p.conversation_id, article });
      }
      while (map.size > max) map.delete(map.keys().next().value as string);
    },
    get(id: string): RecentPost | undefined {
      return map.get(id);
    },
    /** 这个网页读到的长文内容：只有摘要，还是有全文；不是长文或没有见过为 null。 */
    articleText(id: string): "summary" | "full" | null {
      const article = map.get(id)?.article ?? null;
      return article === null ? null : article.blocks === null ? "summary" : "full";
    },
    /** 网址中的 ID 可能是帖子的，也可能是长文自己的：两种都认。没有见过或不是长文时为 null。 */
    articlePost(id: string): ArticlePost | null {
      let post_id = id;
      let article = map.get(id)?.article ?? null;
      if (article === null) for (const [key, p] of map) if (p.article?.id === id) [post_id, article] = [key, p.article];
      if (article === null) return null;
      return { post_id, embedded: article.blocks === null ? null : new Set(embeddedPosts(article).filter((x) => x !== post_id)) };
    },
    get size(): number {
      return map.size;
    },
  };
}

export type RecentPosts = ReturnType<typeof createRecentPosts>;
