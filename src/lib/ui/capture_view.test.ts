import { test } from "node:test";
import assert from "node:assert/strict";
import { describePost, describeUser } from "./capture_view.ts";

test("帖子与用户的单行描述", () => {
  const text = describePost({
    id: "2",
    author_id: "1",
    author_handle: "a",
    text: "第一行\n第二行",
    lang: "zh",
    created_at: "2026-12-19T00:00:00.000Z",
    conversation_id: "1",
    in_reply_to_post_id: "1",
    in_reply_to_user_id: "1",
    quoted_post_id: null,
    retweeted_post_id: null,
    media: [
      { type: "animated_gif", url: "https://pbs.twimg.com/a.jpg", variants: [{ url: "https://video.twimg.com/a.mp4", content_type: "video/mp4", bitrate: 0 }] },
    ],
    translation: null, article: null,
    links: [],
  });
  assert.equal(text, "2 | @a | 2026-12-19T00:00:00.000Z | 回复 1 | 会话 1 | 媒体 animated_gif（0） | 第一行 第二行");
  assert.equal(
    describeUser({ rest_id: "1", handle: null, name: "N", followers_count: 3, following_count: null }),
    "1 | @? | N | 粉丝 3 | 关注 ?",
  );
});
