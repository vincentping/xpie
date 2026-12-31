// 长文测试共用的数据。
// raw*：按真实结构构造的 X 响应片段；ARTICLE：解析后的结构。

export const POST = "1000000000000000801";
export const ARTICLE_ID = "1000000000000000901";
export const EMBEDDED = "1000000000000000802";

const range = (offset: number, length: number) => ({ offset, length });
const image = (id: string, file: string) => ({ media_id: id, media_info: { __typename: "ApiImage", original_img_url: `https://pbs.twimg.com/media/${file}`, original_img_width: 800, original_img_height: 600 } });
const VIDEO_URL = "https://video.twimg.com/amplify_video/803/vid/avc1/640x360/a.mp4";

/** 帖子对象的 article 字段。full 为 false 时是列表中的样子：没有 content_state 与 media_entities。 */
export function rawArticle(full = true): Record<string, unknown> {
  const block = (key: string, type: string, text: string, more: object = {}) => ({ key, type, text, data: {}, entityRanges: [], inlineStyleRanges: [], ...more });
  const atomic = (key: string, entity: number) => block(key, "atomic", " ", { entityRanges: [{ key: entity, ...range(0, 1) }] });
  const result = {
    rest_id: ARTICLE_ID, id: "QXJ0aWNsZQ==", title: "如何写 *长文* <b>", preview_text: "第一段的开头……", summary_text: "X 生成的总结，不保存",
    lifecycle_state: { modified_at_secs: 1798012800 }, metadata: { first_published_at_secs: 1798012800 },
    cover_media: image("70", "cover.jpg"),
  };
  if (!full) return { article_results: { result } };
  return {
    article_results: {
      result: {
        ...result,
        media_entities: [
          image("72", "two.png"),
          image("71", "one.jpg"),
          { media_id: "73", media_info: { __typename: "ApiVideo", preview_image: { original_img_url: "https://pbs.twimg.com/amplify_video_thumb/803/img/v.jpg" }, variants: [{ content_type: "application/x-mpegURL", url: "https://video.twimg.com/amplify_video/803/pl/a.m3u8" }, { bit_rate: 832000, content_type: "video/mp4", url: VIDEO_URL }] } },
        ],
        content_state: {
          blocks: [
            block("a1", "unstyled", "第一段，加粗和链接。\n第二行\n\n另起一段", { inlineStyleRanges: [{ style: "Bold", ...range(4, 2) }], entityRanges: [{ key: 3, ...range(7, 2) }] }),
            block("a2", "header-one", "大标题"),
            block("a3", "header-two", "小标题"),
            block("a4", "unordered-list-item", "甲"), block("a5", "unordered-list-item", "乙"),
            block("a6", "ordered-list-item", "一"), block("a7", "ordered-list-item", "二"),
            block("a8", "blockquote", "引文"),
            atomic("a9", 0), atomic("b1", 1), atomic("b2", 2), atomic("b3", 4), atomic("b4", 5), atomic("b5", 6),
            block("b6", "atomic", ""),
            atomic("b7", 7), atomic("b8", 8),
            block("b9", "unstyled", ""),
            block("c1", "unstyled", "结尾 <img src=x onerror=alert(1)>"),
          ],
          // 顺序故意与 key 不同（真实响应就是这样）。
          entityMap: [
            { key: "3", value: { type: "LINK", mutability: "Mutable", data: { url: "https://example.com/a_(b)?q=1&amp=2" } } },
            { key: "0", value: { type: "MEDIA", mutability: "Immutable", data: { caption: "图一的说明", mediaItems: [{ mediaId: "71", localMediaId: "x", mediaCategory: "DraftTweetImage" }] } } },
            { key: "1", value: { type: "MEDIA", mutability: "Immutable", data: { mediaItems: [{ mediaId: "72" }, { mediaId: "73" }] } } },
            { key: "2", value: { type: "DIVIDER", mutability: "Immutable", data: {} } },
            { key: "4", value: { type: "MARKDOWN", mutability: "Mutable", data: { markdown: "```python\nprint('*x*')\n\n# 注释\n```" } } },
            { key: "5", value: { type: "TWEET", mutability: "Immutable", data: { tweetId: EMBEDDED } } },
            { key: "6", value: { type: "MEDIA", mutability: "Immutable", data: { caption: "找不到的图", mediaItems: [{ mediaId: "99" }] } } },
            { key: "7", value: { type: "SOMETHING_NEW", mutability: "Immutable", data: {} } },
            { key: "8", value: { type: "MEDIA", mutability: "Immutable", data: { mediaItems: [{ mediaId: "71" }] } } },
          ],
        },
      },
    },
  };
}

/** 一条长文帖子（GraphQL 的 Tweet 对象）。 */
export function rawPost(full = true): Record<string, unknown> {
  return {
    __typename: "Tweet", rest_id: POST,
    core: { user_results: { result: { __typename: "User", rest_id: "44196397", core: { name: "Example", screen_name: "example" }, legacy: {} } } },
    legacy: { full_text: "https://t.co/abc", lang: "zxx", created_at: "Wed Dec 23 08:00:00 +0000 2026", conversation_id_str: POST, user_id_str: "44196397", id_str: POST, entities: {} },
    article: rawArticle(full),
  };
}

/** TweetResultByRestId：直接加载 /article/ 页时唯一带全文的响应。 */
export const singleResponse = (full = true): string => JSON.stringify({ data: { tweetResult: { result: rawPost(full) } } });

/** 列表与详情页的 instructions 结构。 */
export function timelineResponse(...posts: object[]): string {
  const entries = posts.map((result, i) => ({ entryId: `tweet-${i}`, sortIndex: String(100 - i), content: { entryType: "TimelineTimelineItem", itemContent: { itemType: "TimelineTweet", tweet_results: { result } } } }));
  return JSON.stringify({ data: { threaded_conversation_with_injections_v2: { instructions: [{ type: "TimelineAddEntries", entries }] } } });
}

const photo = (file: string) => ({ type: "photo", url: `https://pbs.twimg.com/media/${file}`, variants: [] });
/** rawArticle() 应解析成的结构：封面在最前，之后按正文中第一次出现的顺序；同一张图只有一项。 */
export const ARTICLE = {
  id: ARTICLE_ID,
  title: "如何写 *长文* <b>",
  preview: "第一段的开头……",
  media: [
    photo("cover.jpg"), photo("one.jpg"), photo("two.png"),
    { type: "video", url: "https://pbs.twimg.com/amplify_video_thumb/803/img/v.jpg", variants: [{ url: "https://video.twimg.com/amplify_video/803/pl/a.m3u8", content_type: "application/x-mpegURL", bitrate: null }, { url: VIDEO_URL, content_type: "video/mp4", bitrate: 832000 }] },
  ],
  blocks: [
    { type: "media", media: 0, caption: "" },
    { type: "paragraph", spans: [{ text: "第一段，" }, { text: "加粗", bold: true }, { text: "和" }, { text: "链接", url: "https://example.com/a_(b)?q=1&amp=2" }, { text: "。\n第二行\n\n另起一段" }] },
    { type: "heading1", spans: [{ text: "大标题" }] },
    { type: "heading2", spans: [{ text: "小标题" }] },
    { type: "bullet", spans: [{ text: "甲" }] },
    { type: "bullet", spans: [{ text: "乙" }] },
    { type: "number", spans: [{ text: "一" }] },
    { type: "number", spans: [{ text: "二" }] },
    { type: "quote", spans: [{ text: "引文" }] },
    { type: "media", media: 1, caption: "图一的说明" },
    { type: "media", media: 2, caption: "" },
    { type: "media", media: 3, caption: "" },
    { type: "divider" },
    { type: "code", lang: "python", text: "print('*x*')\n\n# 注释" },
    { type: "post", post_id: EMBEDDED },
    { type: "missing", text: "找不到的图" },
    { type: "missing", text: "" },
    { type: "media", media: 1, caption: "" },
    { type: "paragraph", spans: [{ text: "结尾 <img src=x onerror=alert(1)>" }] },
  ],
};
export const SUMMARY = { ...ARTICLE, media: [ARTICLE.media[0]!], blocks: null };
