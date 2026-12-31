// 帖子缓存（架构 §4、§5a 授权表“被动采集”）：内容脚本上报的帖子与作者，由 Service Worker 写进扩展源 IndexedDB。
// 收藏时内容取自这里，不从 DOM 读。它是缓存：可以随时清空，清空后只影响“没刷新的页面上点收藏”。
// 以帖子 ID 为键；上限 MAX_POST_CACHE 条，超出按最近看到的时间淘汰最旧的。

import type { MaterialPostInput } from "../workspace/material_format.ts";
import { preferArticle } from "../x/article.ts";
import type { ClickedTranslation } from "../x/grok_translation.ts";
import { isSourceLang, type PostTranslation, type XPost, type XUser } from "../x/timeline.ts";

export const MAX_POST_CACHE = 5000;

/** translated_at：第一次看到这份译文的时间（UTC）；X 不提供翻译的时间。 */
export type CachedTranslation = PostTranslation & { translated_at: string };

export type PostCacheEntry = {
  id: string;
  post: MaterialPostInput;
  /** X 给出的中文译文。旧版本写的条目没有这个字段，按 null 处理。 */
  translation: CachedTranslation | null;
  /** 最近一次看到的时间（毫秒），淘汰按它。 */
  seen_at: number;
};

/** 缓存的存储：Service Worker 用 IndexedDB（store/idb.ts），测试用内存。 */
export interface PostCacheStore {
  get(id: string): Promise<PostCacheEntry | undefined>;
  /** 同一批写入（已有的覆盖）。 */
  putMany(entries: PostCacheEntry[]): Promise<void>;
  count(): Promise<number>;
  /** 删除 seen_at 最小的 n 条。 */
  deleteOldest(n: number): Promise<void>;
  clear(): Promise<void>;
}

export function memoryPostCache(): PostCacheStore & { map: Map<string, PostCacheEntry> } {
  const map = new Map<string, PostCacheEntry>();
  return {
    map,
    get: async (id) => {
      const entry = map.get(id);
      return entry === undefined ? undefined : structuredClone(entry);
    },
    putMany: async (entries) => {
      for (const e of entries) map.set(e.id, structuredClone(e));
    },
    count: async () => map.size,
    deleteOldest: async (n) => {
      const oldest = [...map.values()].sort((a, b) => a.seen_at - b.seen_at).slice(0, n);
      for (const e of oldest) map.delete(e.id);
    },
    clear: async () => map.clear(),
  };
}

/** 一条解析出的帖子转为缓存中的形状；作者名称取自同一响应的用户（buildMeta 需要 author.name）。 */
export function toMaterialPost(post: XPost, users: ReadonlyMap<string, XUser>): MaterialPostInput {
  const author = post.author_id === null ? undefined : users.get(post.author_id);
  return {
    id: post.id,
    text: post.text,
    lang: post.lang,
    created_at: post.created_at,
    author: { rest_id: post.author_id, handle: post.author_handle ?? author?.handle ?? null, name: author?.name ?? null },
    conversation_id: post.conversation_id,
    in_reply_to_post_id: post.in_reply_to_post_id,
    quoted_post_id: post.quoted_post_id,
    media: post.media.map((m) => ({ type: m.type, url: m.url, variants: m.variants.map((v) => ({ ...v })) })),
    article: post.article,
    links: post.links,
    ...(post.reply_prefix === undefined ? {} : { reply_prefix: post.reply_prefix }),
  };
}

/** 再次看到同一条帖子时的译文：这次没有就留着已有的；内容与目标语言都没变时，时间也不变。 */
function mergeTranslation(old: CachedTranslation | null, seen: PostTranslation | null, now: number): CachedTranslation | null {
  if (seen === null || (old !== null && old.text === seen.text && old.target === seen.target)) return old;
  return { ...seen, translated_at: new Date(now).toISOString() };
}

/**
 * 一次 report_capture 的帖子写进缓存，然后按上限淘汰。
 * 这次响应里没有作者资料、而缓存中同一作者已有名称时，保留已有的名称；译文见 mergeTranslation，长文见 preferArticle。
 */
export async function addToPostCache(store: PostCacheStore, posts: readonly XPost[], users: readonly XUser[], now: number, max = MAX_POST_CACHE): Promise<void> {
  if (posts.length === 0) return;
  const byId = new Map(users.map((u) => [u.rest_id, u]));
  const entries = await Promise.all(
    posts.map(async (p): Promise<PostCacheEntry> => {
      const post = toMaterialPost(p, byId);
      const old = await store.get(p.id);
      if (post.author.name === null && old !== undefined && old.post.author.rest_id === post.author.rest_id) post.author.name = old.post.author.name;
      // 看过全文后，列表中的摘要不覆盖它。旧版本写的条目没有 article。
      post.article = preferArticle(old?.post.article, p.article);
      return { id: p.id, post, translation: mergeTranslation(old?.translation ?? null, p.translation, now), seen_at: now };
    }),
  );
  await store.putMany(entries);
  const count = await store.count();
  if (count > max) await store.deleteOldest(count - max);
}

/**
 * 用户点 X 翻译按钮后得到的译文：只补给已在缓存中的帖子，seen_at 不变。
 * 已有同一目标语言的译文时保留已有的：自带的译文已确认是全文。原文语言取帖子的语言，没有或不合规时记 und（未确定）。
 * 调用方须与 addToPostCache 串行。
 */
export async function addClickedTranslation(store: PostCacheStore, clicked: ClickedTranslation, now: number): Promise<void> {
  const entry = await store.get(clicked.post_id);
  if (entry === undefined || entry.translation?.target === clicked.target) return;
  const source_lang = isSourceLang(entry.post.lang) ? entry.post.lang : "und";
  await store.putMany([{ ...entry, translation: { text: clicked.text, target: clicked.target, source_lang, translated_at: new Date(now).toISOString() } }]);
}
