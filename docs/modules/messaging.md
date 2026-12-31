# messaging：page_bridge、内容脚本与扩展之间的消息

代码在 `src/lib/messaging/`。信任边界的规则见 [架构 §5a](../architecture.md#5a-网页侧的信任边界)。

## 1. 数据流

```
网页 fetch / XHR
  └─ lib/intercept/request_hooks.ts（MAIN world）：识别 operation；时间线类读取响应体，写操作另读请求体，见 intercept.md
       └─ bridge_channel.ts createBridgeSender：window.postMessage seen / response / action
            └─ bridge_channel.ts listenToBridge（ISOLATED）：校验
                 ├─ seen → requests.ts createSeenReporter：100 ms 内合并次数 → report_seen
                 └─ response → lib/x/timeline.ts 解析 → capture_requests.ts → report_capture；
                               按样本规则挑出的原文 → report_sample
                 └─ action → lib/x/actions.ts 解析 → report_action；成功、未确认各前 2 个原文 → report_sample
                                                      → interaction_requests.ts → report_interaction（只由 Service Worker 处理，§4d）
                 └─ translation → lib/x/grok_translation.ts 解析 → report_translation（只由 Service Worker 处理）
                 └─ list_response → lib/x/social_lists.ts parseGraphqlListPage → report_list_page；前 2 个原文 → report_sample
                      └─ 管理页：校验 sender、字段与频率 → lib/store/capture_cache.ts（内存）→ lib/ui/ 显示
```

业务请求用 `chrome.runtime.sendMessage` 广播，管理页直接接收。Service Worker 只处理其中的 `report_capture`（把帖子写进帖子缓存，见 [materials.md](materials.md)；把用户写进用户缓存，见 [users.md](users.md)）、`report_interaction`（§4d）与 `report_translation`（给缓存中的帖子补译文）。管理页未打开时没有接收方，内容脚本忽略这个错误，这段时间的上报管理页不显示，帖子缓存照常写入。写入类请求经 Service Worker 与待写队列，见 §4a。

## 2. 消息约定（`bridge_protocol.ts`）

`seen`、`auth`、`list_response`、`list_template` 只在开发与测试构建中有：产品构建的 page_bridge 不发，内容脚本收到也丢弃，相关代码由 esbuild 的 `minifySyntax` 去掉（`tests/acceptance/product_build.test.ts` 检查）。这几处直接写 `typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__`，存进变量再判断就去不掉。

| 方向 | 消息 |
| --- | --- |
| page_bridge → 内容脚本 | `{channel:"xpie", type:"list_response", operation, status, user_id, cursor, body}`；`{channel:"xpie", type:"list_template", template}`；`{channel:"xpie", type:"seen", operation}`；`{channel:"xpie", type:"response", operation, status, size, body}`；`{channel:"xpie", type:"action", operation, status, request_body, body}`；`{channel:"xpie", type:"translation", request_body, body}`；`{channel:"xpie", type:"auth", bearer}`；`{channel:"xpie", type:"bridge_hello"}` |
| 内容脚本 → page_bridge | `{channel:"xpie", type:"content_ready"}` |

内容脚本的校验：`event.source === window`；`channel`、`type` 是约定值；`operation` 是字符串且匹配 `^[A-Za-z0-9_]{1,64}$`。不符合就丢弃。通过校验后生成只含约定字段的新对象，多余字段不往下传。

`response` 的额外校验：`operation` 必须在 `CAPTURED_OPERATIONS` 中；`status` 是 100–599 的整数；`body` 是字符串，长度等于 `size`，且不超过 `MAX_RESPONSE_CHARS`（8 MiB 字符）。超过上限时 page_bridge 只发送 `size`，`body` 为 `null`，内容脚本把它记为“无法识别：响应超过大小上限”。

`action`（用户自己的写操作）的额外校验：`operation` 必须在 `WRITE_OPERATIONS` 中；`status` 同上；`request_body` 为 `null` 或不超过 `MAX_REQUEST_BODY_CHARS`（[intercept.md](intercept.md)）的字符串，`body` 为 `null` 或不超过 `MAX_ACTION_RESPONSE_CHARS`（1 MiB）的字符串。响应超过上限时 page_bridge 发 `null`，内容脚本记为“未确认：响应超过大小上限”。握手前缓存时，请求体与响应体都计入 `MAX_QUEUED_BODY_CHARS`。

`list_response`（网页自己请求的 Followers / Following）：`{operation, status, user_id, cursor, body}`。`operation` 必须在 `LIST_OPERATIONS` 中；`user_id`、`cursor` 由 page_bridge 从请求网址的 `variables` 中读出（`listVariables`），`user_id` 为 `null` 或纯数字，`cursor` 为 `null` 或不超过 200 字符；`body` 为 `null`（超过 `MAX_RESPONSE_CHARS`）或字符串。游标超过 200 字符时 page_bridge 不发这条消息：截成 `null` 会被当作第一页。

`list_template`：网页自己的 Followers、Following 请求的模板（见 [x.md](x.md) `graphql_list.ts`），page_bridge 只在模板变化时发送，内容脚本用 `parseListTemplate` 校验，存在本标签页的内存中，只用于执行管理页的 GraphQL 列表指令。

`translation`（用户点 X 翻译按钮后网页自己的请求）：`request_body`、`body` 都必须是字符串，上限同 `action`。没有字符串请求体或超过上限时 page_bridge 不发送。握手前缓存时同样计入 `MAX_QUEUED_BODY_CHARS`。

`auth`：`bearer` 必须匹配 `^Bearer [A-Za-z0-9%=_-]{20,300}$`。网页能伪造这条消息，后果只是内容脚本代管理页发的请求失败，不会越权。

## 2a. 内容脚本 → page_bridge：transaction-id（`tid_channel.ts`，架构 §5a）

除了这一项，page_bridge 只上报数据，不接受内容脚本的请求。

| 方向 | 消息 |
| --- | --- |
| 内容脚本 → page_bridge | `{channel:"xpie", type:"tid_request", nonce, path}` |
| page_bridge → 内容脚本 | `{channel:"xpie", type:"tid", nonce, value}`，`value` 为 `null` 表示生成不了 |

- `nonce`：32 位十六进制，内容脚本用 `crypto.getRandomValues` 生成。
- `path`：只能是 `/i/api/graphql/<queryId>/Followers` 或 `…/Following`（`isTidPath`）。内容脚本发送前校验，不合规就不发；page_bridge 收到后再校验，不合规就不回应。
- **page_bridge 侧**（`installTidResponder`）：
  - 只理会来源是本窗口的请求。
  - 第一次请求时才查找生成函数（`findTransactionIdGenerator`，见 [intercept.md](intercept.md)）。
  - 找不到、调用出错、结果不合规（包括 X 返回的 `e:` 出错值）时，回复 `null`。
  - 不发请求，不接触凭据。
- **内容脚本侧**（`createTidClient`）：
  - 只接受 `nonce` 与待处理请求匹配、`value` 为合规 transaction-id（`isTransactionId`）的回复；其他回复丢弃。
  - 3 秒（`TID_TIMEOUT_MS`）没有回复时按 `null` 处理。
- **网页伪造消息的后果**：网页能伪造回复，后果只是请求失败；伪造请求不会让 page_bridge 为非列表路径生成 ID。

## 3. 先后顺序：握手（`bridge_channel.ts`）

page_bridge 在 `document_start` 注入 MAIN world，网页脚本随后可能马上发请求；ISOLATED 内容脚本什么时候就绪不确定。处理方式：

1. page_bridge 启动时发出 `bridge_hello`。在收到 `content_ready` 之前，把消息按顺序缓存起来，最多 200 条（`MAX_QUEUED`），响应体合计最多 32 MiB 字符（`MAX_QUEUED_BODY_CHARS`），超出的丢弃。
2. 内容脚本启动时发出 `content_ready`，之后每收到一次 `bridge_hello` 也回复 `content_ready`。
3. page_bridge 第一次收到来源是本窗口的 `content_ready` 时，按顺序发出缓存，之后直接发送。

不论哪一方先就绪，握手都能完成：page_bridge 先就绪，就由内容脚本启动时发的 `content_ready` 触发；内容脚本先就绪，就由它对 `bridge_hello` 的回复触发。单元测试覆盖了这两种顺序。

已知局限：网页可以伪造 `content_ready`。后果只是缓存提前发出，如果内容脚本这时还没就绪，这部分 operation 会丢失；不会越权。

## 4. 业务请求

内容脚本发给管理页的请求见下表，另有 §4a、§4a1、§4c、§4d。`report_seen`、`report_sample`、`report_list_page` 只在开发与测试构建中有；产品构建中 `report_capture`、`report_action` 除了写帖子缓存与用户缓存，只用来累计诊断计数。管理页对每个请求都校验发送方：`sender.id` 等于本扩展 ID，有 `sender.tab`，且 `sender.url` 的 origin 是 `https://x.com`。不合规的一律不处理，开发构建中计入“被拒绝的请求”。

| 请求 | 内容 | 代码 |
| --- | --- | --- |
| `report_seen` | 一段时间内看到的 operation 及次数 | `requests.ts` |
| `report_capture` | 一个响应的解析结果：帖子与用户，或“无法识别”及原因 | `capture_requests.ts` |
| `report_sample` | 一个原始响应体，供“导出调试数据” | `capture_requests.ts` |
| `report_action` | 用户自己的一次写操作的解析结果：确认的互动记录，或“未确认”及原因 | `capture_requests.ts` |
| `report_list_page` | 网页自己请求的关注列表一页的解析结果 | `capture_requests.ts` |
| `report_translation` | 用户点 X 翻译按钮后得到的一条译文；接收方是 Service Worker，不是管理页 | `capture_requests.ts` |

### 频率上限

都按标签页分开计（`createRateLimiter`），数值只写在这里：

| 请求 | 接收方 | 上限 | 超过时 |
| --- | --- | --- | --- |
| 本节的上报（`report_translation` 除外），合计 | 管理页 | 10 秒内 200 个 | 不计入诊断计数；开发构建中不显示，计入“被拒绝的请求” |
| `report_translation` | Service Worker | 10 秒内 200 个 | 丢弃，没有回复 |
| `save_post`、`save_thread`、`debug_write_snapshot`，合计（§4a） | Service Worker | 10 秒内 300 个 | 拒绝：“请求过于频繁” |
| `report_interaction`（§4d） | Service Worker | 10 秒内 60 个（`INTERACTIONS_PER_WINDOW`） | 丢弃，没有回复，也不算漏记 |
| `query_marks`（§4a1） | Service Worker | 每秒 5 次（`MARK_QUERIES_PER_SECOND`） | 拒绝；内容脚本自己也按这个频率发 |
| `query_settings`（§4c） | Service Worker | 每秒 5 次（`SETTINGS_QUERIES_PER_SECOND`） | 拒绝 |

Service Worker 用 `report_capture` 更新帖子、串推与用户缓存，这一步不限频率，由各缓存的条数上限约束。

### report_seen

`{type:"report_seen", counts: {<operation>: <次数>}}`。`counts` 是普通对象，包含 1–64 个 operation（`MAX_OPERATIONS_PER_REPORT`）；每个键都符合 operation 格式，每个值是 1–10000 之间的整数（`MAX_COUNT_PER_OPERATION`）。内容脚本的 `createSeenReporter` 发出的请求一定能通过校验：不同 operation 达到 64 个时提前发送，单个 operation 的次数封顶 10000。

管理页最多保留 500 个不同的 operation（`ui/seen_list.ts` 的 `MAX_TRACKED`），超出时丢弃次数最少的。

### report_capture

`{type:"report_capture", operation, http_status, size, result, dropped_media}`，`result` 是 `lib/x/timeline.ts` 的 `ParseResult`（ok 时含条目统计 `counts`），`dropped_media` 是 `{count, hosts}`。帖子的 `translation`（[x.md](x.md)）不合规时只丢译文、记为 `null`，帖子照收；长文 `article` 同样处理（`checkArticle`，[x.md](x.md)）；其他字段不合规时整条丢弃。串推 `result.threads` 逐段校验（最多 20 段，每段最多 500 个 ID），不合规的只丢那一段；一个响应拆成几条时只放在第一条里。帖子的 `reply_prefix` 不合规时只丢这一项。

**内容脚本发送前**（`dropInvalidMedia`）：逐个检查媒体，用的是与接收方相同的规则。不合规的媒体只剔除它自己，帖子保留，并计数：主机未批准的按主机名记，其他原因（非 `https`、格式不对、超出数量上限）记在 `(invalid)` 下，最多记 20 个主机，超出的记在 `(other)` 下。这样一个意外的主机（例如卡片或广告媒体）不会让同一响应中的其他帖子被拒绝。

**接收方（管理页）校验**：按字段重新生成对象，任何一处不合规就整条拒绝。

- ID 是 1–25 位数字；handle 匹配 `^[A-Za-z0-9_]{1,50}$`；时间是 ISO 8601（UTC，毫秒）；正文最多 50000 字符；名称最多 200 字符；计数是非负整数。
- 每条帖子最多 20 个媒体，每个媒体最多 50 个码率；媒体类型只有 photo、video、animated_gif。
- 媒体与码率链接必须是 `https`，主机为 `pbs.twimg.com` 或 `video.twimg.com`。这里只记录链接，不下载。
- `dropped_media.hosts` 的键是小写主机名（`[a-z0-9._-]`）或 `(invalid)`、`(other)`，值是正整数。
- 每条请求最多 500 条帖子、500 个用户。内容脚本的 `buildCaptureRequests` 超过时拆成多条，`size`、`counts`、`dropped_media` 只放在第一条，其余为 0。

剔除的主机名只写进调试导出（`stats[].dropped_hosts`），管理页只显示剔除数量。

### report_sample

`{type:"report_sample", operation, outcome, http_status, kinds, body}`，`body` 最多 `MAX_RESPONSE_CHARS` 字符；`kinds` 是这个响应包含的内容类型，只接受 `CONTENT_KINDS` 中的值、不能重复。`operation` 是时间线类、写操作或关注列表；`outcome` 对写操作必须是 `"confirmed"` 或 `"unconfirmed"`，对时间线必须是 `null`。写操作的样本只有响应体，不含请求体。样本规则（`shouldKeepSample`）：每个 operation 前 2 个，写操作按成功、未确认分开计数（两种响应的结构不同）；之后的响应含有已存样本中都没有的内容类型时也保留。内容脚本发送前（`createSampleGate`，按本标签页）和管理页存储前（`addSample`，按已存样本）用同一条规则。

### report_action

`{type:"report_action", operation, http_status, result}`。`operation` 必须在 `WRITE_OPERATIONS` 中。`result` 是 `{status:"confirmed", records}`（最多 4 条，`MAX_RECORDS_PER_ACTION`）或 `{status:"unconfirmed", reason}`（原因最多 200 字符）。每条记录 `{record_id, type, post_id, created_post_id, at}`：

- `type`：`like`、`unlike`、`reply`、`quote`、`repost`、`unrepost`、`bookmark`、`unbookmark` 之一。
- `record_id`：形如 `类型_数字ID` 或 `类型_数字ID_毫秒`，前缀必须与 `type` 一致。
- `post_id`：纯数字 ID。
- `created_post_id`：回复、引用、转发必须是纯数字 ID，且 `record_id` 等于 `类型_<它>`；其他类型必须为 `null`。
- `at`：ISO 8601 时间。

管理页按 `record_id` 去重，已有的不覆盖，记为“重复”（`addAction`）。

### report_list_page

只在开发与测试构建中发送：产品构建的 page_bridge 不读取关注与粉丝列表。

`{type:"report_list_page", operation, http_status, user_id, cursor, result}`。`operation` 是 `Followers` 或 `Following`；`user_id`（这是谁的列表）为 `null` 或纯数字；`cursor`（请求的游标，第一页为 `null`）不超过 200 字符。`result` 是 `{status:"ok", users, next_cursor}`（用户最多 `MAX_ITEMS_PER_CAPTURE` 个，字段同 `report_capture` 的用户）或 `{status:"unknown", reason}`；HTTP 不是 200 或响应超过上限时内容脚本记为 unknown。别人的列表也上报，管理页只把 `user_id` 等于当前账号的页用于同步结果（`lib/x_api/scroll_sync.ts`），其余只计数。管理页存最近 500 页（`addPassivePage`）。

### report_translation

`{type:"report_translation", post_id, text, target}`。`post_id` 是 1–20 位数字，`target` 是 `zh-Hans`、`zh-Hant` 或 `en`，`text` 不能只有空白，长度上限与自带的译文相同（[x.md](x.md#timelinets)），与内容脚本解析时用同一个函数（`checkClickedTranslation`）；多余字段不保留。不合规的丢弃，没有回复；频率上限见[上文](#频率上限)。网页能伪造这条译文，后果只是缓存中帖子的译文内容不对，与伪造 `report_capture` 相同，不会越权。

## 4a. 写入类请求（`write_requests.ts`、`save_requests.ts`）

写入类请求经 Service Worker 与待写队列（架构 §5），不由管理页直接处理；管理页的监听忽略它们。

| 方向 | 消息 |
| --- | --- |
| 内容脚本 → Service Worker | `{type:"save_post", post_id, download}`：存素材（`download: false`）、下载视频或 GIF（`true`）。不带译文 |
| 内容脚本 → Service Worker | `{type:"save_thread", post_id}`：存整串，只带第一条的 ID |
| 内容脚本 → Service Worker | `{type:"debug_write_snapshot", task_id, snapshot:{kind:"followers", account_id, started, finished, source:"rest", users:[{record_id, id, handle}]}}`：调试请求，只在开发与测试构建中 |
| Service Worker → 内容脚本（回复） | `{status:"queued"\|"duplicate", task_id, pending}` 或 `{status:"rejected", reason}` |
| Service Worker → 管理页 | `{type:"queue_changed"}`：有新任务；管理页校验 `sender.id`、无 `sender.tab`、URL 是本扩展 |
| 管理页 → 内容脚本 | `{type:"task_saved", task_id}`（调试快照已保存）；`{type:"material_progress", post_id, state:"saved", translated, unchanged, article_partial}`（`unchanged`：以前收藏过，这次没有写入任何内容；`translated`：这次收藏的任务带了译文，网页据此显示“译”标记）、`{…, state:"failed", reason}`、`{…, state:"held"}`、`{…, state:"discarded"}`、`{…, state:"media", done, total, too_large, failed, percent, note, videos, unchanged, video_missing, gif_missing, article_partial}`（`videos`：没有下载、这次也不下载的视频个数，不计入 `total`；`video_missing`、`gif_missing`、`article_partial` 含义同 §4a1，网页据此更新下载按钮与“只存了摘要”标记）（素材已保存、失败、没有写入等用户处理、用户已放弃、媒体进度）。`held`、`discarded` 不带原因与路径，接收方也不保留。都用 `chrome.tabs.sendMessage`，不需要 tabs 权限；内容脚本按 §4b 校验发送方是管理页 |

`save_thread` 的校验（`parseSaveThread`）与 `save_post` 相同，网页给出的名单与内容都不保留；两者共用一个[频率上限](#频率上限)。Service Worker 先等已经收到的响应写进缓存再处理，点“显示回复”后马上点整串按钮也能带上新的几条。`acceptSaveThread` 的规则见 [materials.md](materials.md) §3a。

`material_progress` 的 `saved` 与 `media` 在素材有 `thread` 时带可选的 `thread: {count, complete}`（`count` 含第一条），不合规时只丢这一项。`count` 与媒体计数的上限就是整串的条数与媒体数上限（[materials.md](materials.md) §3a），百分比不超过 100。

`save_post` 的校验（`parseSavePost`）：发送方同 §4（本扩展、在 x.com 标签页中），否则拒绝；`post_id` 是 1–20 位数字；`download` 是布尔值。不合规时回复 `{status:"rejected", reason}`。按字段生成新对象，多余字段（路径、地址、帖子内容、译文）不保留。帖子内容与译文只取自帖子缓存，写进任务的译文 `engine` 固定为 `x_grok`；缓存中没有时拒绝“请刷新页面后再存”（`acceptSavePost`）。入队前做与写入时相同的检查，不能保存的当场拒绝并说明（[materials.md](materials.md) §2）。

`debug_write_snapshot` 的校验（`parseDebugWriteSnapshot`）：发送方同 §4；`task_id`、每个 `record_id` 是 UUID，`record_id` 不重复；1–100 行用户，`handle` 最多 50 字符；整份快照能由 `snapshot_format.ts` 生成（路径与每一行都合规）；`finished` 不早于 `started`。按字段生成新对象，多余字段（如 `path`）不往下传。频率上限见[上文](#频率上限)，队列上限见 [workspace.md](workspace.md) §4。

## 4a1. 查询显示标记（`mark_requests.ts`，架构 §5a）

| 方向 | 消息 |
| --- | --- |
| 内容脚本 → Service Worker | `{type:"query_marks", post_ids}` |
| Service Worker → 内容脚本（回复） | `{status:"ok", marks:{<post_id>:{saved, translated, noted, article_partial, video_missing, gif_missing, thread_saved?, thread_partial?}}}` 或 `{status:"rejected", reason}` |

校验（`parseQueryMarks`）：发送方同 §4（本扩展、在 x.com 标签页中）；`post_ids` 是 1–100 个 1–20 位数字字符串，去重；频率上限见[上文](#频率上限)。Service Worker 读扩展源 IndexedDB 中当前工作空间的素材索引（只读要查的几条），只回布尔值，不回译文、备注、文件名、个数或任何文字；`video_missing`、`gif_missing`：已存，且有视频、GIF 的文件不在，也不在等待下载（`missingMedia`）；`article_partial`：是长文，只存了摘要；`thread_saved`、`thread_partial`：存了整串、整串没有存齐，为 `false` 时不写；索引不在、查不到的 ID 都是 `false`。内容脚本用 `parseMarksReply` 只取请求过的 ID，值强制为布尔。

## 4b. 管理页消息的来源校验（`manager_sender.ts`）

管理页只有一个页面 `manager.html`，只在边栏中显示。所有接受管理页消息的地方都用 `isFromManager(sender, extensionId)`：`sender.id` 等于本扩展 ID，且 `sender.url` 恰好是 `chrome-extension://<扩展 ID>/manager.html`（带查询串、锚点或其他路径都不算）。不看有没有 `sender.tab`：内容脚本的 `sender.url` 是 x.com，冒充不了；e2e 在标签页中打开的 `manager.html` 也是扩展自己的页面。

使用方：Service Worker 的 `isCheckReminder`（`reminder.ts`），内容脚本的 `parseXApiCommand`（`x_api/executor.ts`）、`parseTaskSaved`（`write_requests.ts`）与 `parseMaterialProgress`（`save_requests.ts`）。
`queue_changed`（Service Worker → 管理页）不是管理页发出的消息，仍按“本扩展、没有 `sender.tab`”校验。

调试按钮只响应 `event.isTrusted` 的点击；`account_id` 由内容脚本从 `twid` 解析。按住 Shift、Ctrl、Alt 点击的作用见 [workspace.md](workspace.md) §3“调试按钮”。

## 4c. 网页设置（架构 §5a）

| 方向 | 消息 | 代码 |
| --- | --- | --- |
| 内容脚本 → Service Worker | `{type:"query_settings"}` | `settings_requests.ts` |
| Service Worker → 内容脚本（回复） | `{status:"ok", workspace_selected, settings:{show_save_button, show_marks, language}}` 或 `{status:"rejected", reason}` | `settings_requests.ts` |

- 校验发送方（同 §4），并且不接受多余字段。
- `query_settings`：频率上限见[上文](#频率上限)。Service Worker 读管理页写的设置缓存（[workspace.md](workspace.md) §6），不回其他设置、文件夹名与工作空间 ID；没有缓存、缓存属于别的工作空间时按默认值。内容脚本用 `parseSettingsReply` 校验回复。内容脚本在页面加载、窗口重新获得焦点时查询（`ui/page_settings.ts`）；读到之前不挂按钮，1 秒没有回复或查不到时按默认值；有变化时先换语言（[README](README.md#界面语言)），再重挂按钮，状态文字按新的语言重新生成。

## 4d. 互动记录与用户缓存（`interaction_requests.ts`）

| 方向 | 消息 |
| --- | --- |
| 内容脚本 → Service Worker | `{type:"report_interaction", record, my_handle, text, user_id, handle}`，没有回复 |
| Service Worker → 管理页 | `{type:"users_changed"}`：用户缓存有更新；来源校验同 `queue_changed` |
| 管理页 → Service Worker | `{type:"check_reminder"}`：队列、漏记、当前文件夹或设置可能变了，或用户看过了更新提醒，请重新判断图标标记（`reminder.ts`，[users.md](users.md) §3a）；按 §4b 校验 |

- 一条互动记录一个请求；`record` 与 `report_action` 中的记录相同，用同一个校验。`report_action` 照常发送，只用来计数。
- `text` 只有回复、引用可以有，长度上限见 [users.md](users.md) §3；`user_id`、`handle`（被回复的人）只有回复可以有；`my_handle` 是当时登录的账号。ID 是 1–20 位数字，handle 是 1–50 个字母、数字、下划线。发送方校验同 §4，不合规的丢弃，多余字段不保留。
- 频率上限见[上文](#频率上限)。
- 网页能伪造这个请求，后果只是日志中多出不实的记录；路径由记录的时间生成，不接受路径。

## 5. 管理页 → 内容脚本的指令

方向与上面的业务请求相反：管理页用 `chrome.tabs.sendMessage` 发给 x.com 标签页的内容脚本，内容脚本执行后用 `sendResponse` 回复。指令有 `fetch_list_page`、`fetch_lookup`、`fetch_graphql_list_page`、`scroll_list` 四种，校验、执行与回复格式见 [x_api.md](x_api.md)。
