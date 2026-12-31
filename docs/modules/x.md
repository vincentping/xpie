# x：X 数据解析

代码在 `src/lib/x/`。纯函数，不发任何网络请求（架构 §10）。

## graphql_url.ts

`graphqlOperation(url, base)`：从 `/i/api/graphql/<id>/<operation>` 中取出 operation，不是 GraphQL 请求时返回 null。只看路径，忽略主机与查询串；不解码，由接收方按白名单格式校验。

## actions.ts

`parseWriteAction(operation, httpStatus, requestBody, responseBody, now)` 解析用户自己的一次写操作，返回 `{status:"confirmed", records}` 或 `{status:"unconfirmed", reason}`。以业务结果为准：HTTP 不是 2xx、响应不是 JSON 对象、含非空 `errors`、没有 `data`、或缺少下表的成功结果，都是“未确认”，不产生记录。

| operation | 成功结果（都在真实响应中确认过） | 记录 |
| --- | --- | --- |
| FavoriteTweet | `data.favorite_tweet === "Done"` | `like`；`post_id` 取请求的 `variables.tweet_id` |
| UnfavoriteTweet | `data.unfavorite_tweet === "Done"` | `unlike`；同上 |
| CreateBookmark | `data.tweet_bookmark_put === "Done"` | `bookmark`；同上 |
| DeleteBookmark | `data.tweet_bookmark_delete === "Done"` | `unbookmark`；同上 |
| CreateRetweet | `data.create_retweet.retweet_results.result.rest_id` | `repost`；`post_id` 取请求的 `variables.tweet_id`，`record_id` 为 `repost_<转发帖 ID>` |
| DeleteRetweet | `data.unretweet.source_tweet_results.result.rest_id` | `unrepost`；`post_id` 取这个原帖 ID |
| CreateTweet | `data.create_tweet.tweet_results.result` 是帖子对象（可包在 `TweetWithVisibilityResults` 中） | 有 `in_reply_to_status_id_str` 记 `reply`，有引用（`quoted_status_id_str` 或 `quoted_status_result`）记 `quote`，两者都有就记两条；`record_id` 为 `reply_<新帖 ID>`、`quote_<新帖 ID>`，`at` 取新帖的 `created_at`。普通发帖不是互动，确认成功但不产生记录 |

`post_id` 是被互动的帖子；`created_post_id` 是回复、引用、转发产生的自己的帖子 ID，其他类型为 `null`。点赞、加书签与三种取消没有自然键，`record_id` 为 `类型_帖子ID_毫秒`（看到响应的时间），在记录生成时确定。写进文件的字段见 [契约 §6](../../contracts/workspace/README_zh.md)。

`parseCreatedPost(responseBody)` 从 CreateTweet 的响应取自己写的正文与被回复的人，供互动日志使用（[users.md](users.md) §3）。

## profile_url.ts

`handleFromProfileUrl(url)`：`https://x.com/<handle>` 及主页的子页（回复、媒体、文章等）返回 handle，保留大小写；X 自己的页面、帖子、列表等为 `null`。内容脚本用它取登录账号。

`handleFromPageUrl(url)`：跟随浏览用。主页同上；一条帖子、长文及其子页（`/<handle>/status/<ID>`、`/<handle>/article/<ID>`，含图片、视频、引用列表）返回网址中的作者。`/i/status/`、`/i/article/` 的网址里没有作者，为 `null`。

## social_lists.ts

- `parseRestListPage(body)`：REST v1.1 `followers/list.json`、`friends/list.json`，格式为 `{users:[…], next_cursor_str}`。返回用户（`id_str`、`screen_name`、`name`、`followers_count`、`friends_count`）和 `next_cursor`，`next_cursor_str` 为 `"0"` 时 `next_cursor` 为 `null`。以下情况返回 unknown：响应不是 JSON 对象、含 `errors`、没有 `users` 数组、没有 `next_cursor_str`、任何一个用户缺少 `id_str`。
- `parseGraphqlListPage(body)`：网页自己请求的 GraphQL `Followers`、`Following`（`LIST_OPERATIONS`），不进帖子缓存。遍历 `data` 中的 `instructions`，用户类条目指 `entryId` 有以 `user-` 开头的段，或 `itemType` 为 `TimelineUser`；用户只取条目的 `itemContent.user_results.result`（`parseUserObject`，与时间线相同的用户字段），条目内部嵌套的其他用户不收。下一页取 `cursorType` 为 `Bottom` 的游标。末页只看 Bottom 游标：以 `0|` 开头时为末页，`next_cursor` 为 `null`（真实的末页仍有用户，不能靠“没有用户”判断）；没有用户、Bottom 游标正常的中间空页不是末页。以下情况返回 unknown：不是 JSON、没有 `data`、找不到 `instructions`、有用户类条目却一个用户都没识别出来、没有 Bottom 游标（判断不了是否末页）。解析回归测试：`tests/parsing/social_lists_20261219.test.ts`。
- `parseFriendshipsLookup(body)`：`friendships/lookup.json`，返回每个用户的 `connections`（如 `following`、`followed_by`）。不是数组或条目缺字段时返回 unknown。

## graphql_list.ts

GraphQL 列表通道的纯函数：

- `listTemplateFromUrl(url, base)`：从网页自己的 `Followers`、`Following` 请求网址学模板。
  - 模板 `{operation, query_id, features, variables, field_toggles}`。`variables` 去掉 `userId`、`cursor`，其余只能是布尔值或 1–100 的整数；`features`、`fieldToggles` 只能含布尔值；`queryId` 10–40 个字符。每个对象最多 200 项，网址中每个参数不超过 64 Ki 字符。
  - 不合规时不学（`parseListTemplate`）。
- `graphqlListUrl(template, account, cursor)`：拼请求网址。`variables` 的顺序是 `userId`（当前账号）、`count`、`cursor`（第一页没有），其余照网页。
- `listPath(template)`：签名路径 `/i/api/graphql/<queryId>/<operation>`。
- `isTidPath`：签名路径只能是 Followers 或 Following。
- `isTransactionId`：transaction-id 的格式。要求是 Base64、不超过 200 字符，且解码后不以 `e:` 开头（X 生成出错时返回 `e:` 开头的值）。

## timeline.ts

`parseXResponse(operation, body)` 解析被动拦截到的响应，返回 `{status:"ok", posts, users}` 或 `{status:"unknown", reason}`。能解析的 operation 见 `CAPTURED_OPERATIONS`：HomeTimeline、HomeLatestTimeline、TweetDetail、UserOriginalsTimeline、UserRepliesTimeline、UserRepostsTimeline、UserTweets（后备）、UserByScreenName、SearchTimeline、Bookmarks、ListLatestTweetsTimeline、TweetResultByRestId（长文页面）。清单只在这里定义；X 改名时新名称加入、旧名称保留作后备。所有时间线类 operation 用同一套遍历解析，不预设外层结构。TweetResultByRestId 没有 `instructions`，帖子在 `data.tweetResult.result`，取不到时为 `unknown`。`ok` 结果另带 `kinds`：响应中出现的内容类型（`CONTENT_KINDS`：retweet、animated_gif、video、long_post、quote、reply；长帖指 `note_tweet` 中有正文），只在内容脚本中用来挑样本，不随 `report_capture` 发送。

**做法**：不按每个 operation 的固定路径取数据，而是遍历整个 `data`，收集“像帖子”和“像用户”的对象，按 ID 去重。三种时间线的外层结构不同，但帖子与用户对象的形状相同；被引用、被转发的帖子也会一并收集。遍历最深 64 层。

| 对象 | 判定 |
| --- | --- |
| 帖子 | 有字符串 `rest_id`，且 `legacy.full_text` 是字符串。`TweetWithVisibilityResults` 包装里的 `tweet` 也会被遍历到 |
| 用户 | 有字符串 `rest_id`，不是帖子，且 `__typename` 为 `User`，或 `legacy.screen_name` / `core.screen_name` 是字符串 |

**字段**：

| 输出 | 来源 |
| --- | --- |
| `id` | `rest_id` |
| `author_id`、`author_handle` | `core.user_results.result` 中的用户；没有时 `author_id` 取 `legacy.user_id_str` |
| `text` | 长帖优先用 `note_tweet.note_tweet_results.result.text`；否则用 `legacy.full_text`，并把 `&amp;`、`&lt;`、`&gt;` 还原 |
| `links` | 正文中短链接的真实网址：`legacy.entities.urls`；长帖取 `note_tweet` 结果的 `entity_set.urls`。每项 `{url, expanded_url}`，不合规的只丢那一项，没有时为空数组 |
| `lang` | `legacy.lang`（X 标注的语言，如 `en`、`zh`、`und`、`qme`），没有时为 `null`（素材的 `lang`） |
| `reply_prefix` | 可选：`legacy.display_text_range` 起点（按码位计）之前的那段，且整段都是“@某人 ”、正文以它开头时才有（`checkReplyPrefix`） |
| `created_at` | `legacy.created_at` 转为 ISO 8601（UTC） |
| `conversation_id`、`in_reply_to_post_id`、`in_reply_to_user_id` | `legacy.conversation_id_str`、`in_reply_to_status_id_str`、`in_reply_to_user_id_str`（Thread 关系） |
| `quoted_post_id` | `quoted_status_result.result`（可能有包装），否则 `legacy.quoted_status_id_str` |
| `retweeted_post_id` | `legacy.retweeted_status_result.result`（可能有包装） |
| `media` | `legacy.extended_entities.media`（没有时用 `entities.media`）：`type`、`media_url_https`、`video_info.variants` 的全部码率（`url`、`content_type`、`bitrate`，m3u8 没有 bitrate） |
| `translation` | X 自带的译文：帖子对象的 `grok_translated_post_with_availability`，见下文；没有时为 `null` |
| `article` | X 长文：帖子对象的 `article.article_results.result`，见 [article.ts](#articlets)；不是长文时为 `null`。同一条帖子在一个响应中出现几次时，用有全文的那处 |
| 用户 `handle`、`name` | 先取 `core.screen_name` / `core.name`（新结构），再取 `legacy` 的 |
| 用户 `followers_count`、`following_count` | `relationship_counts.followers`、`relationship_counts.following`（2026-12 的结构）；没有时用 `legacy.followers_count`、`legacy.friends_count` |

拿不到的字段为 `null`，不会让整个响应失败；管理页的“缺少字段的条数”会显示出来。

**自带的译文**：`{text, target, source_lang}` 或 `null`。

- 只在 `is_available === true` 时取 `data`。不看 `is_translatable`：实测它不能预测有没有译文。
- `text` 取 `data.translation`，还原 `&amp;`、`&lt;`、`&gt;`，其他原样保留。不取 `preview_translation`：它只是长帖开头的节选。
- `target` 由 `data.destination_language` 换算，不分大小写：`zh` → `zh-Hans`，`zh-hant` → `zh-Hant`，`en` → `en`；其他语言不保存。
- `source_lang` 取 `data.source_language`，须是语言代码，最多 35 字符。
- 缺字段、类型不对、只有空白、还原后超过 50000 字符：`null`，帖子的其他字段照常。规则在 `checkPostTranslation`，`report_capture` 的接收方用同一个函数。
- 同一条帖子在一个响应中出现几次时，哪一处带译文就用哪一处的。
- 英语帖有没有自带译文，取决于用户在 X 的“应用和帖子语言”：勾选了英语就没有。

**条目统计**（ok 结果的 `counts`，用来区分条目自身的帖子与附带收集到的帖子）：

| 字段 | 含义 |
| --- | --- |
| `entry_posts` | 时间线条目自身的帖子：某个 `itemContent.tweet_results.result`（可能有包装）就是这条帖子。条目在 `entries` 里，或在模块条目的 `items` 里，都算 |
| `non_entry_posts` | 收集到、但不是任何条目自身的帖子，例如被引用、被转发的原帖 |
| `promoted_entries` | 带 `promotedMetadata` 的条目数（广告） |

**“无法识别”**：以下情况返回 unknown，不返回空列表：响应不是 JSON；没有 `data`（例如只有 `errors`）；时间线类 operation 在 `data` 中找不到任何 `instructions` 数组；时间线类 operation 有帖子类条目却一条帖子都没识别出来（说明帖子结构变了）。帖子类条目：`entryId` 中有以 `tweet-` 开头的词段（在开头或紧跟 `-`，如 `tweet-`、`promoted-tweet-`、模块中的 `profile-conversation-<id>-tweet-<id>`），或 `itemType` 为 `TimelineTweet`，满足一条即可；UserByScreenName 没有 `data.user.result` 用户对象。时间线里有 `instructions` 但没有帖子类条目（例如只有 cursor），是 ok 的空列表。

主要字段的路径与真实响应核对过（`tests/parsing/` 的回归测试）。`note_tweet` 的正文原样使用，X 有没有转义其中的 `&`、`<`、`>` 没有核实过。

**串推**：只处理 `TweetDetail`。遍历时记下每个会话模块的条目：打开时的 `content.items`，点“显示回复”后 `TimelineAddToModule` 的 `moduleItems`。`selfThreads` 从中取 `tweetDisplayType` 为 `SelfThread` 的各条，得到 `threads: [{conversation_id, post_ids, more}]`（不含第一条），没有时不写这个字段。`more`：这一段里有 `cursorType` 为 `ShowMore` 的游标，或有一条的数据读不出来。别人的回复模块也可能有 `ShowMore`，但不是 `SelfThread`，不算。从中间一条打开时，前面各条是独立条目，不在 `threads` 中，要靠回复关系连（`store/thread_cache.ts`，见 [materials.md](materials.md) §2）。

## article.ts

帖子对象的 `article` 解析成 `XArticle`（类型见源码）。上限见[契约 §4.2](../../contracts/workspace/README_zh.md)。X 的正文是 Draft.js 的 `blocks` 与 `entityMap`：

| X 的数据 | 解析为 |
| --- | --- |
| `header-one`、`header-two` | `heading1`、`heading2` |
| `unordered-list-item`、`ordered-list-item`、`blockquote` | `bullet`、`number`、`quote`；不处理嵌套 |
| `unstyled` 与不认识的块类型 | `paragraph`；空白的跳过 |
| `atomic` + `MEDIA` | 每个 `mediaItems` 一块 `media`；说明只放在第一块 |
| `atomic` + `DIVIDER`、`TWEET` | `divider`、`post`（嵌入的帖子，只有 ID） |
| `atomic` + `MARKDOWN` | `code`；整段是一个围栏时去掉围栏、取出语言，否则原样放进 `text` |
| `atomic` + 其他类型，或媒体找不到、主机与扩展名不合规、超过上限 | `missing`，`text` 是它的说明 |
| `atomic`，没有 entity | 有文字时为 `paragraph`，没有则跳过 |
| `Bold`、`Italic`、`LINK`（只限 `http`、`https`） | 段内格式；其他格式忽略，文字保留 |

- `entityMap` 是数组，按其中的 `key` 查，不能按下标。码率字段叫 `bit_rate`，与帖子的 `bitrate` 不同。
- 有全文时，封面是 `media` 的第一项，也是 `blocks` 的第一块；其余媒体按正文中第一次出现的顺序，地址相同的只算一项。只有摘要时 `media` 只有封面。
- 文字一个字都不能丢。偏移按 UTF-16 处理：越界的截到范围内，落在表情中间的退到表情之前。含表情时 X 怎么计偏移没有验证过，错位只影响格式的范围。
- X 生成的 `summary_text`、图片的 `alt_text` 不保存。

函数：

- `parseArticle(value)`：帖子对象的 `article` → `XArticle` 或 `null`。只有摘要时 `blocks` 为 `null`；正文超过上限、或整理后一块都没有时，也按只有摘要处理。标题、摘要超过上限时截断，不截在表情中间。
- `checkArticle(value)`：接收方重新校验，按字段生成新对象。不合规时为 `null`，帖子照收。
- `preferArticle(old, seen)`：两份中有全文的优先，都有或都没有时取后看到的。帖子缓存与内容脚本的最近帖子共用。
- `embeddedPosts(article)`：正文中嵌入的帖子 ID。
- GIF（`ApiGif`）按与视频相同的结构处理，**没有真实数据验证过**：没有找到带 GIF 的长文。

## grok_translation.ts

用户点 X 的翻译按钮后，网页自己发出的翻译请求。请求体是 JSON 字符串 `{content_type, id, dst_lang}`，响应是 `{result: {content_type, text, entities}}`，一次返回。

- `isTranslationRequest(url, method, base)`：是不是 `POST https://api.x.com/2/grok/translation.json`。
- `parseClickedTranslation(requestBody, responseBody)`：返回 `{post_id, text, target}` 或 `null`。`post_id` 取请求体的 `id`，`target` 由请求体的 `dst_lang` 换算，`text` 取响应的 `result.text`；换算、还原实体、空白与长度的规则与自带的译文相同（`toTranslationTarget`、`decodeEntities`、`checkTranslationText`）。请求体的 `content_type` 只接受 `POST`。任何一项缺失或不合规就丢弃。
- 请求与响应都没有原文语言，写进帖子缓存时取帖子的语言（[materials.md](materials.md) §2）。
