// 整串在 meta.json 中的内容（契约 §4.4）：第一条是素材本身，其余各条在 thread 中。纯函数，不碰文件。

import type { SaveMaterialTask } from "../messaging/save_requests.ts";
import {
  MAX_ARTICLE_TITLE_CHARS,
  MAX_THREAD_MEDIA,
  MAX_THREAD_POSTS,
  buildMedia,
  buildMeta,
  checkReplyPrefix,
  type MaterialPostInput,
  type Meta,
  type MetaMedia,
  type ThreadPostMeta,
  type Translation,
} from "./material_format.ts";

/** 其余各条中的一条；media 是加上它之后的顶层清单。不能保存，或媒体超过上限时为 null。 */
function buildThreadPost(meta: Meta, media: readonly MetaMedia[], post: MaterialPostInput): { post: ThreadPostMeta; media: MetaMedia[] } | null {
  let own: Meta;
  try {
    // 检查与单条相同；长文只留标题，不要它的封面。
    own = buildMeta({ ...post, article: null }, meta.saved_at);
  } catch {
    return null;
  }
  const all = [...media];
  const indexes = new Set<number>();
  for (const m of own.media) {
    let at = all.findIndex((x) => x.url === m.url);
    if (at === -1) at = all.push(buildMedia(m, all.length, meta.saved_at, meta.author.handle, meta.post_id)) - 1;
    indexes.add(at);
  }
  if (all.length > MAX_THREAD_MEDIA) return null;
  const prefix = checkReplyPrefix(post.reply_prefix, own.text);
  const title = post.article?.title.slice(0, MAX_ARTICLE_TITLE_CHARS) ?? "";
  return {
    media: all,
    post: {
      post_id: own.post_id,
      posted_at: own.posted_at,
      text: own.text,
      lang: own.lang,
      quoted_post_id: own.quoted_post_id,
      media: [...indexes],
      ...(prefix === null ? {} : { reply_prefix: prefix }),
      ...(own.links === undefined ? {} : { links: own.links }),
      ...(own.quoted === undefined ? {} : { quoted: own.quoted }),
      ...(title.trim() === "" ? {} : { article_title: title }),
    },
  };
}

/**
 * 把这次读到的串接在已存的后面：只追加，已有的不改；找不到已存的最后一条时不追加。
 * 有一条不能保存或超过上限时，从那一条起不写。没有变化时内容不变。
 */
export function withThread(meta: Meta, thread: NonNullable<SaveMaterialTask["thread"]>): Meta {
  const old = meta.thread;
  const saved = old?.posts ?? [];
  const last = saved.at(-1)?.post_id;
  const from = last === undefined ? 0 : thread.posts.findIndex(({ post }) => post.id === last) + 1;
  if (last !== undefined && from === 0) return meta;
  const ids = new Set([meta.post_id, ...saved.map((p) => p.post_id)]);
  const posts = [...saved];
  let media = meta.media;
  let cut = false;
  for (const { post } of thread.posts.slice(from)) {
    const next = posts.length < MAX_THREAD_POSTS && !ids.has(post.id) ? buildThreadPost(meta, media, post) : null;
    if (next === null) {
      cut = true;
      break;
    }
    ids.add(post.id);
    posts.push(next.post);
    media = next.media;
  }
  if (posts.length === 0) return meta;
  // 没有追加时，已经存齐的不改回去。
  const complete = (thread.complete && !cut) || (posts.length === saved.length && old?.complete === true);
  return { ...meta, media, thread: { ...old, complete, posts } };
}

/** 这次读到的译文中，属于 meta 里其余各条的。 */
export function threadTranslations(meta: Meta, thread: SaveMaterialTask["thread"]): Map<string, Translation> {
  const ids = new Set(meta.thread?.posts.map((p) => p.post_id));
  return new Map((thread?.posts ?? []).flatMap(({ post, translation }) => (translation !== null && ids.has(post.id) ? [[post.id, translation] as const] : [])));
}
