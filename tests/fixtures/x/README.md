# X 响应 fixtures

规则见 [测试策略 §3](../../../docs/testing.md#3-fixtures)；脱敏工具见 `../tools/sanitize_x_export.mjs`。原始导出含真实账号数据，不提交到仓库。

文件名带 `constructed` 的是人工构造的，其余是真实响应脱敏后的结果：ID、handle、名称、正文、媒体文件名已替换，发帖与注册时间、粉丝数、点赞数等换成固定值，结构与帖子、用户之间的关系保持原样。

| 文件 | 来源 | 说明 |
| --- | --- | --- |
| `HomeTimeline/20261219_for_you_trimmed.json` | 真实响应 | 裁剪到覆盖各类内容的条目 |
| `TweetDetail/20261219_video_post.json`、`20261219_long_post.json` | 真实响应 | |
| `UserByScreenName/20261219_public_account.json` | 真实响应 | |
| `TweetDetail/20261219_animated_gif.json` | 真实响应 | |
| `UserOriginalsTimeline/`、`UserRepliesTimeline/`、`UserRepostsTimeline/`、`HomeLatestTimeline/` 下的 `20261219_*.json` | 真实响应 | 裁剪 |
| `FavoriteTweet/`、`UnfavoriteTweet/`、`CreateTweet/`（回复、引用）、`DeleteRetweet/` 下的 `20261219_success.json` 等 | 真实响应 | 写操作的成功响应；请求体不在导出中，测试里构造 |
| `CreateRetweet/20261219_success.json`、`DeleteRetweet/20261219_success.json` | 真实响应 | |
| 写操作目录下带 `constructed` 的 | 构造 | 按真实成功响应改写的失败响应 |
| `Followers/`、`Following/` 下的 `20261219_page1.json`、`20261219_page2.json` | 真实响应 | 每页裁到 5 个用户；他人的注册时间（`core.created_at`）与各项计数改为构造值 |
| `Followers/`、`Following/` 下带 `constructed` 的 | 构造 | 按真实页改写：末页（Bottom 游标以 `0\|` 开头）、中间空页、没有 Bottom 游标 |
| `HomeTimeline/20261220_constructed_material_loop.json` | 构造 | 核心闭环端到端测试用 |
| `SearchTimeline/20261220_latest.json`、`20261220_top.json`、`20261220_media.json` | 真实响应 | 裁剪；依次为搜索“最新”、“热门”、含 GIF 与 7 张图轮播的一页 |
| `Bookmarks/20261220_bookmarks.json`、`ListLatestTweetsTimeline/20261220_list.json` | 真实响应 | 裁剪；分别含 6 张、9 张图的帖子 |
| `HomeLatestTimeline/20261222_x_translated_zh.json`、`SearchTimeline/20261222_x_translated_zh_hant.json` | 真实响应 | 裁剪；X 显示语言分别为简体、繁体中文，含自带译文、带节选的长帖与没有译文的帖子；译文换成占位中文 |
| `TweetResultByRestId/20261223_article_images.json`、`20261223_article_video.json`、`20261223_article_code_posts.json` | 真实响应 | 三篇长文的全文（中文带图；带视频；带代码与嵌入帖子）。正文逐字符遮盖，长度与偏移不变 |
| `TweetDetail/20261230_thread_complete.json` | 真实响应 | 24 条的串推，一次给齐；另有一段带“显示回复”的别人的回复。裁剪，下同 |
| `TweetDetail/20261230_thread_more.json`、`20261230_thread_rest.json` | 真实响应 | 同一个 36 条的串推：前 31 条，与点“显示回复”后补来的 5 条（`TimelineAddToModule`）。两个文件一起脱敏，ID 对得上 |

**已知限制**：`HomeTimeline/20261219_for_you_trimmed.json`、`UserByScreenName/20261219_public_account.json` 与 `TweetDetail/` 下的三个 `20261219_*.json` 生成时脱敏工具有一个缺陷（已修复），条目 ID（`entryId`）、`sortIndex`、`childKeys`、`feedbackKeys`、`media_key` 中的数字被映射了两次，与帖子 ID、媒体 ID 对不上。帖子、用户、引用、回复、转发之间的关系不受影响。原始导出已删除，无法重新生成；测试不要依赖这几个字段与帖子 ID 的对应关系。其他 fixtures 没有这个问题。
