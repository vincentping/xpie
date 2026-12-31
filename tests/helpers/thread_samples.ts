// 串推的构造数据：结构与真实响应相同。

export const USER = "4400001";
export const OTHER = "4400002";
/** 第 n 条的帖子 ID；第 1 条也是会话 ID。 */
export const postId = (n: number): string => String(1000000000000001000n + BigInt(n));
export const HEAD = postId(1);

export type PostOptions = {
  id?: string;
  /** 回复哪一条；第 1 条不用。 */
  parent?: string | null;
  author?: string;
  replyTo?: string;
  text?: string;
  photos?: string[];
  video?: string;
  extra?: Record<string, unknown>;
  legacy?: Record<string, unknown>;
};

export function rawPost(n: number, o: PostOptions = {}): Record<string, unknown> {
  const author = o.author ?? USER;
  const parent = o.parent === undefined ? (n === 1 ? null : postId(n - 1)) : o.parent;
  const media = [
    ...(o.photos ?? []).map((name) => ({ type: "photo", media_url_https: `https://pbs.twimg.com/media/${name}.png` })),
    ...(o.video === undefined ? [] : [{ type: "video", media_url_https: `https://pbs.twimg.com/ext_tw_video_thumb/${o.video}.jpg`, video_info: { variants: [{ url: `https://video.twimg.com/ext_tw_video/${o.video}.mp4`, content_type: "video/mp4", bitrate: 832000 }] } }]),
  ];
  return {
    __typename: "Tweet",
    rest_id: o.id ?? postId(n),
    core: { user_results: { result: { __typename: "User", rest_id: author, core: { screen_name: author === USER ? "writer" : "reader", name: author === USER ? "作者" : "读者" }, legacy: {} } } },
    legacy: {
      full_text: o.text ?? `第 ${n} 条正文`,
      lang: "zh",
      created_at: "Wed Dec 30 08:00:00 +0000 2026",
      conversation_id_str: HEAD,
      user_id_str: author,
      ...(parent === null ? {} : { in_reply_to_status_id_str: parent, in_reply_to_user_id_str: o.replyTo ?? USER }),
      ...(media.length === 0 ? {} : { extended_entities: { media } }),
      ...o.legacy,
    },
    ...o.extra,
  };
}

const content = (raw: unknown, display: string) => ({ itemType: "TimelineTweet", tweetDisplayType: display, tweet_results: { result: raw } });
const entry = (raw: any, display = "SelfThread") => ({ entryId: `tweet-${raw.rest_id}`, content: { itemContent: content(raw, display) } });
const items = (name: string, posts: any[], display: string, more: boolean) => [
  ...posts.map((p) => ({ entryId: `${name}-tweet-${p.rest_id}`, item: { itemContent: content(p, display) } })),
  ...(more ? [{ entryId: `${name}-cursor-showmore-1`, item: { itemContent: { itemType: "TimelineTimelineCursor", cursorType: "ShowMore", value: "cursor", displayTreatment: { actionText: "显示回复" } } } }] : []),
];
/** 会话模块：串推其余各条（SelfThread），或别人的回复（Tweet）。more：后面还有。 */
export const threadModule = (posts: any[], more = false, display = "SelfThread") => {
  const name = `conversationthread-${posts[0].rest_id}`;
  return { entryId: name, content: { displayType: "VerticalConversation", items: items(name, posts, display, more) } };
};
const wrap = (instructions: unknown[]): string => JSON.stringify({ data: { threaded_conversation_with_injections_v2: { instructions } } });

/** 打开帖子详情页的响应。entries 依次为独立条目（传帖子）或 threadModule 的结果。 */
export const detailResponse = (...entries: any[]): string => wrap([{ type: "TimelineAddEntries", entries: entries.map((e) => (e.entryId === undefined ? entry(e) : e)) }]);
/** 点“显示回复”后的响应：补在模块 first 后面。 */
export const moreResponse = (first: string, posts: any[], more = false): string => {
  const name = `conversationthread-${first}`;
  return wrap([{ type: "TimelineAddToModule", moduleEntryId: name, moduleItems: items(name, posts, "SelfThread", more) }]);
};
export const range = (from: number, to: number, make: (n: number) => unknown = (n) => rawPost(n)): any[] => Array.from({ length: to - from + 1 }, (_, i) => make(from + i));
