# 素材：收藏、写入、媒体下载与索引

规则见 [架构 §4、§5、§5a](../architecture.md)、[契约 §2、§4、§4.1、§4.2](../../contracts/workspace/README_zh.md)。代码分布在 `lib/store/`、`lib/messaging/`、`lib/workspace/`、`lib/ui/`，入口只负责接线。

## 1. 数据流

```
page_bridge → 内容脚本：解析响应（lib/x/timeline.ts，帖子带 lang 与 X 自带的译文；用户点 X 翻译按钮后的译文见 lib/x/grok_translation.ts）
  ├─ 内存：store/recent_posts.ts（最近的帖子：是否带媒体、引用的帖子、长文）→ 引用卡片、长文页面与嵌入的帖子有没有按钮；长文按钮的文字
  └─ report_capture（广播）
       ├─ Service Worker：store/post_cache.ts → 扩展源 IndexedDB 的帖子缓存（posts，含译文）
       └─ 管理页：诊断计数；开发构建中另有内存中的调试显示

帖子上的按钮（ui/post_buttons.ts，isTrusted）
  └─ 存素材 / 下载视频：save_post {post_id, download}
       └─ Service Worker：parseSavePost（来源、字段、频率）→ acceptSavePost：从帖子缓存取帖子与译文，
          没有就拒绝“请刷新页面后再存” → save_material 任务（帖子副本、created_at、译文、download）→ 待写队列 → queue_changed
            └─ 管理页（持写入锁）：串行队列中 executeSaveMaterial → 落盘 → 出队 → material_progress “已保存”
                 └─ 媒体下载队列（串行队列之外，并发 1）：downloadMedia（流式）→ media_status（串行队列中 applyMediaStatus）
                      → material_progress “媒体 n/m”、百分比
```

## 2. 文件

| 文件 | 职责 |
| --- | --- |
| `x/timeline.ts` | `XPost.lang`：`legacy.lang`，没有时为 `null`；`XPost.translation`：X 自带的译文（[x.md](x.md)） |
| `x/article.ts` | 长文的解析与校验（[x.md](x.md)） |
| `messaging/capture_requests.ts` | `report_capture` 中帖子的 `lang`：`null` 或语言代码（`^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$`），不合规整条丢弃；`article` 不合规时为 `null`，帖子照收 |
| `store/recent_posts.ts` | 内容脚本内存中的最近帖子，上限 2000 条（`MAX_RECENT_POSTS`），按最近看到淘汰。`articlePost(id)`：由帖子 ID 或长文 ID 查到长文所在的帖子，以及正文中嵌入的帖子（只见过摘要时为 `null`，表示还不知道）。`articleText(id)`：这个网页读到的是摘要还是全文 |
| `store/post_cache.ts` | 帖子缓存：`{id, post, translation, seen_at}`，`post` 即 `buildMeta` 的输入（作者名称取自同一响应的用户，响应中没有时保留缓存中同一作者的名称）；译文与长文见表后；上限 5000 条（`MAX_POST_CACHE`），超出按 `seen_at` 淘汰最旧的。存储接口 `PostCacheStore`，IndexedDB 实现在 `store/idb.ts`（`posts`，`seen_at` 索引） |
| `store/thread_cache.ts` | 串推缓存：`{conversation_id, replies, shown, tail, seen_at}`，只有 ID。`replies` 从所有帖子响应中收集作者对自己的回复，`shown`、`tail` 取自解析出的 `threads`；带着 `more` 再出现时 `tail` 作废。上限 500 串（`MAX_THREAD_CACHE`，内容脚本内存中的那份相同），每串最多记 2000 条回复（`MAX_THREAD_REPLIES`）。`threadChain` 从第一条往下连并判断是否齐了；`createRecentThreads` 是内容脚本内存中的一份，决定整串按钮。IndexedDB 表 `threads`，清空帖子缓存时一起清空 |
| `messaging/save_requests.ts` | `save_post`、`save_thread` 的生成与校验、`acceptSavePost`、`acceptSaveThread`（缓存 → 任务 → 入队，后者见 §3a）、`save_material` 任务、`material_progress` 的校验 |
| `workspace/material_format.ts` | `meta.json`、`note.json` 的内容与路径，接口见契约测试 `material_format.test.ts`；`buildMeta` 不合规时抛出 `UnsavableError`，`message` 是显示给用户的“不能保存：……”，`cause` 是具体原因。另有读取用的 `parseMeta`、`parseNote`：保留不认识的字段，编辑、补译文、更新媒体状态、补全长文写回时原样写出（契约 §8） |
| `workspace/thread_format.ts` | 整串写进 `meta.json` 的内容（契约 §4.4）：`withThread` 把这次读到的接在已存的后面，`threadTranslations` 挑出属于它的译文 |
| `workspace/material_check.ts` | 入队前的检查 `unsavableReason`（`buildMeta`、译文、长文，与写入时相同），以及写入时共用的 `buildArticle`。能保存时为 `null`；英文界面中原因是空文字 |
| `workspace/article_markdown.ts` | `article.md`：`renderArticle` 生成，`parseArticleMarkdown` 读回（边栏显示用），`articlePlainText` 取纯文字（搜索用）。写法见契约 §4.2。没有对应文件的媒体写成“没有保存” |
| `workspace/material_writer.ts` | `executeSaveMaterial`、`applyMediaStatus`、`mediaFileExists`、`writeChecked`（见 §3） |
| `workspace/media_download.ts` | 下载地址与主机检查、上限、流式下载 `downloadMedia`、下载队列 `createMediaQueue`（见 §4） |
| `workspace/material_scan.ts` | 读一条素材目录 `scanMaterial`、列目录名 `listMaterialIds`（见 §5） |
| `workspace/material_index.ts`、`material_indexer.ts`、`batches.ts` | 素材索引的存取、更新、核对与重建（见 §5） |
| `workspace/material_edit.ts` | 边栏中的编辑、删除、下载（见 §5a） |
| `ui/material_query.ts` | 搜索与筛选（见 §5a） |
| `workspace/host.ts` | 管理页接线：`save_material` 的执行与通知、索引的重建与增量更新、下载队列 |
| `ui/post_buttons.ts`、`logo.ts` | x.com 上的按钮与帖子 ID、XPie 标识（见 §6） |
| `ui/material_panel.ts`、`material_browser.ts`、`material_list.ts`、`material_detail.ts`、`article_view.ts`、`note_editor.ts`、`note_saver.ts`、`note_draft.ts`、`linked_text.ts`、`quoted_view.ts`、`media_urls.ts`、`copy_path.ts` | 素材页（见 §7） |

**没有选好文件夹时不缓存**：没有当前工作空间记录时，Service Worker 既不写帖子缓存，也不写用户缓存。选好文件夹之前浏览过的帖子要刷新页面后才能存。

**译文**：只来自 X，扩展自己不翻译，也不主动请求。帖子缓存中的 `translation` 是 `{text, target, source_lang, translated_at}` 或 `null`，`translated_at` 是第一次看到这份译文的时间。

- 再次看到同一条帖子：这次没有译文时保留已有的；译文与目标语言都没变时，时间也不变；有变化时换成新的。
- 旧版本写的缓存条目没有这个字段，按 `null` 处理。
- 收藏时由 Service Worker 写进任务，落盘规则见 §3。已收藏的素材不会自动补译文，再点一次“已存素材”才补。
- 用户点 X 的翻译按钮后得到的译文（`addClickedTranslation`，与帖子写入排在同一个串行队列）：只补给已在缓存中的帖子，`seen_at` 不变。已有同一目标语言的译文时保留已有的，目标语言不同时换成新的；之后再看到自带的译文，按上面的规则替换。`source_lang` 取帖子的 `lang`，没有或不合规时记 `und`。已知问题：实测一条日语帖点翻译后译文没有保存，原因未查明。
- `note.json` 的 `engine` 读取时接受任何合规的标识（小写字母、数字、下划线，1–32 个字符），扩展自己只写 `x_grok`（`checkTranslation`）。补译文只在文件中没有译文时发生。

**链接与被引用的帖子**（契约 §4.3）：帖子的 `links` 从解析、`report_capture`、帖子缓存一直带到任务，每一层都用 `pickLinks` 按契约挑，不合规的只丢那一项。`quoted` 在 `acceptSavePost` 中按 `quoted_post_id` 从帖子缓存取（`buildQuoted`）；缓存中没有，或缺作者 ID、发帖时间时不写。

**长文**：帖子缓存与任务中的 `post.article` 见 [x.md](x.md)。再次看到同一条帖子时，这次没有全文就保留已有的全文。扩展不主动请求全文，用户没有打开过的长文只有摘要。

## 3. 写入素材（`executeSaveMaterial`）

| 情况 | 做法 |
| --- | --- |
| `meta.json` 不存在 | 先 `buildMeta(post, created_at)`；抛出时任务以失败结束（`drop`，出队，原标签页显示原因），一个文件都不写。读已有的 `note.json`（上次中断留下的），`mergeNote` 有结果就先写 `note.json`；`download` 为 true 时把 `on_demand` / `failed` 的媒体改为 `pending`；长文有全文时写 `article.md`；最后写 `meta.json` |
| `meta.json` 已存在 | `mergeNote` 有变化才替换 `note.json`；媒体状态与文件不一致时以文件为准（文件在 → `downloaded`；记为 `downloaded` 而文件不在 → 图片与 GIF 改回 `pending`、视频改回 `on_demand`）；`download` 为 true 时同上改为 `pending`，为 false 时只把 `failed` 的图片与 GIF 改为 `pending`；设置 `auto_download_video` 打开时，`on_demand` 的视频也改为 `pending`（首次保存与再次收藏都是）；长文的补全见表后；`meta.json` 内容有变化才写（单文件原子替换） |
| 文件被外部改动、已有文件无法识别 | `conflict`：不覆盖，一个文件都不写；任务搁置，见 [workspace.md](workspace.md) §3a。0 字节的 `meta.json`、`note.json` 当作不存在（写入没有完成时留下的） |

- 长文的补全：`meta.json` 没有 `article` 或 `full_text` 为 `false`，而任务带全文时，写 `article.md`、更新 `article`，新媒体加在 `media` 末尾；已有媒体的顺序、路径与状态不动。摘要阶段存的封面后来换了，两张都保留。已有全文的不再改，`article.md` 不见了也不重建。任务只有摘要时不给旧素材补 `article` 字段。
- 已有素材缺 `links`、`quoted` 而任务带着时补上，已有的不改（`withLinksAndQuoted`）。
- 动手写之前，先核对这次要写的每个文件有没有外部改动。
- 新写 `meta.json` 时，`download: true` 的 `pending` 直接写进第一次的 `meta.json`，不是先写 `on_demand` 再改：结果相同，少一次写入。
- 写过的每个文件记录修改时间（`file_stamps.ts`），供外部改动检测；媒体文件下载完也记录（在原处修改会被发现）。
- 单个任务与待写队列的上限见 [workspace.md](workspace.md#4-上限) §4，失败的三种处理见 §3a。

## 3a. 整串（契约 §4.4）

- **入队**（`acceptSaveThread`）：第一条与 `save_post` 相同；其余各条按 `threadChain` 的次序从帖子缓存取，连同各自的译文与被引用的帖子，放进任务的 `thread: {posts, complete}`。长文只带标题。某一条不在缓存里、作者与第一条不同、不能保存（`unsavableReason`），或加上它会超过 `MAX_TASK_BYTES` 时，存到它前面为止，`complete` 为 `false`。一条都没有时拒绝。
- **落盘**：仍是 `executeSaveMaterial`。`withThread` 只在末尾追加；找不到已存的最后一条时不追加；第一条之后最多 199 条（`MAX_THREAD_POSTS`，连第一条共 200 条）、整条素材最多 400 个媒体（`MAX_THREAD_MEDIA`），超过时从那一条起不写。媒体接在 `media` 末尾，同一地址只有一项，文件名用第一条的 ID。
- **译文**：`mergeNote` 的第三个参数是其余各条的译文，写进 `note.json` 的 `thread_translations`，只补没有的。
- **已知限制**：一串超过上面的条数、媒体数或单个任务的大小时，按钮一直是“补全整串”，再点也不会增加，网页上不说明原因。

## 4. 媒体下载

- 对象：`meta.json` 中 `status` 为 `pending` 的媒体；下载前重新读 `meta.json`，状态已不是 `pending` 就跳过；文件已存在（大小大于 0）就直接记为 `downloaded`。
- 地址（`downloadUrl`）：图片为 `<url>?name=orig`（去掉原有查询串），主机须是 `pbs.twimg.com`；GIF 取 `video/mp4` 中 `bitrate` 最高的；视频按设置 `video_quality`：`highest` 取最高的，`balanced` 取不超过 2 500 000 的里面最高的，没有就取最低的；主机须是 `video.twimg.com`。协议须是 `https`，不能带用户名、密码、端口。不符合就不发请求，记为 `failed`。
- 请求：`credentials: "omit"`、`cache: "no-store"`；`AbortController`，边栏关闭（`pagehide`）时中止。
- 写入：`getFileHandle({create:true})`（目录按需创建）→ `createWritable()` → 逐块 `reader.read()` → `writable.write(chunk)` → `close()`，不把整个文件读进内存；按收到的字节报进度。
- 上限（`limitFor`）：自动下载图片 20 MB、视频 100 MB（`AUTO_LIMITS`；视频只在 `auto_download_video` 打开时自动下载），GIF 按设置 `gif_auto_limit_mb`（默认 10 MB）；用户主动下载（网页上的下载按钮、边栏中的“下载”）单个文件 500 MB（`USER_LIMIT`）。先看 `Content-Length`，超过就不开始写；没有或不准时按收到的字节判断。超过时 `abort()`，状态改为 `on_demand`，原标签页说明没有下载（§6）。
- 失败：中止写入流（`abort()`），这次新建的空文件删掉；收到的字节少于 `Content-Length` 也算失败。网络错误、5xx、429 重试 2 次（间隔 2 秒、6 秒），404 等不重试，最后记为 `failed`。
- 环境问题（授权、文件夹、磁盘已满）：不算失败，队列暂停，媒体仍是 `pending`，“用户主动下载”的标记保留，解除后重新下载。
- 状态更新：结束后在串行队列中 `applyMediaStatus`（状态已是目标值时不写，重放结果不变），再增量更新索引。`meta.json` 被外部改动时不覆盖，媒体文件保留，列入“外部改动”，不算搁置的任务；下次保存这条素材时以文件为准。
- “用户主动下载”的标记：任务的 `download` 为 true 时，这些媒体的键（`workspace_id|post_id|序号`）存进扩展源 IndexedDB 的 `kv`（`media_user_requested`），边栏重开后继续下载时仍按用户主动下载的上限；下载结束即删除。不写进工作空间。
- 管理页拿到写入锁后：执行待写队列 → 核对索引 → 把索引中所有 `pending` 的媒体排进下载。开发构建的“重试失败的媒体”把 `failed` 改回 `pending` 后同样排进下载。

## 5. 素材索引

代码：`workspace/material_index.ts`（格式、存储接口、纯函数）、`workspace/material_indexer.ts`（何时读、何时重建）、`workspace/batches.ts`（分批）、`store/idb.ts` 的 `idbMaterialIndex`。

- **存放**：扩展源 IndexedDB 的 `materials`，每条素材一项（键 `<workspace_id>|<帖子 ID>`）；其余部分（格式版本 `INDEX_FORMAT`、未完成的保存、无法识别的、上次重建的时间与耗时）在 `kv` 的 `index_head|<workspace_id>`。没有它或版本不同，当作没有索引。
- **每条**：帖子 ID、链接、时间、作者、原文、语言、译文、标签 `tags`、备注全文 `note`、`noted`（备注非空，网页回显用）、媒体（类型、路径、状态、文件是否存在）、媒体是否齐全（视频不计入）、长文 `article`（标题、摘要、是否有全文、`article.md` 的内容；不是长文时为 `null`）、链接 `links`（没有时为空数组）、被引用的帖子 `quoted`（没有时为 `null`）、整串 `thread`（`{complete, posts}`，每条带自己的 `translation`；不是整串时为 `null`）。改了字段就把 `INDEX_FORMAT` 加一。
- **打开边栏**：先显示现有索引。拿到写入锁、写完待写队列后核对（`check`）：以 IndexedDB 中的为准，列一次 `materials/x/` 的目录名，只读多出的、不见的、无法识别的、未完成的，以及“要重新读”的。之后继续下载，最后扫描外部改动。
- **收藏、编辑、删除、媒体状态变化后**只重读这一条（`refresh`）。更新都排在 `indexing` 队列里，先读文件再更新，所以后发生的写入总是最后生效。
- **要重新读的标记**（`index_stale|<workspace_id>`）：写素材文件之前记下，索引更新后去掉；读文件之后又写过、或正在写（`indexer.write`）时不去掉。文件写完、索引还没更新时关闭边栏，核对目录名和外部改动扫描都发现不了，靠它补上。
- **完整重建**（`rebuildIndex`）：没有索引、格式变了、用户点“重建索引”时。只有负责写入的边栏能做；正在重建时再要求，等同一次。期间进度在 `state.materials.rebuilding`；没有旧索引时每秒把已读出的部分显示一次，有旧索引时一直显示旧的。期间更新过的素材以更新的为准。中途文件夹不见了、换了工作空间就停下，原来的索引不变。一个文件读不出来时保留原来的那条，不影响其他素材。
- **分批**（`inBatches`）：重建、核对、外部改动扫描每批占用一次串行队列，读满 100 毫秒或 64 个（扫描 500 个）就让出，一批之内同时读 4 个。每批读完检查环境，不通过时这一批的结果不用。
- **怎么读一条**（`scanMaterial`）：有 `meta.json` 的是素材；只有 `note.json`（或 `meta.json` 是 0 字节）的列为“未完成的保存”；`meta.json` 无法识别的列为错误，都不删除。媒体按 `meta.json` 的 `file` 找，大小大于 0 才算存在；不扫描 `media/`。长文的 `full_text` 为 `true` 而 `article.md` 不在时，写进这条素材的 `problem`；`note.json` 无法识别时原因另记在 `note_error`。`problem` 只有中文，界面显示的由 `problemText`（`ui/material_list.ts`）按字段生成。目录名不是数字的跳过。按 `saved_at` 倒序。
- Service Worker 回答 `query_marks` 时只读要查的几条，只回布尔值；没有的都答 `false`。
- 其他窗口的边栏怎样跟着更新，见 [workspace.md](workspace.md) §3d。
- “清空素材索引”删除 IndexedDB 中的索引（模拟浏览器数据丢失），之后点“重建素材索引”从目录恢复。
- 实测日志（`_poc/events.jsonl`，开发与测试构建）：`task_received`（含 `queued_at`）、`note_written`、`meta_written`、`material_saved`（耗时）、`save_failed`、`media_downloaded`（字节、耗时、是否主动）、`media_too_large`、`media_failed`、`media_skipped`、`index_rebuilt`（条数、耗时）、`index_cleared`、`post_cache_cleared`、`material_deleted`；写入异常与清理：`held`、`retry`、`discarded`、`paused`、`resumed`、`swap_cleaned`。

## 5a. 边栏中的编辑、删除与下载

`host.updateNote`、`host.deleteMaterial`、`host.downloadMaterial`，文件操作在 `workspace/material_edit.ts`，界面见 §7。

- 都在串行队列中执行，不经过待写队列；返回 `{ok: true}` 或 `{ok: false, code, reason}`，`reason` 可以直接显示。只有持锁的边栏能做；环境问题照常暂停（`environment`）。
- **编辑**：`updateNote(postId, patch, expected?)`，只改给出的字段，先读 `note.json` 的最新内容。标签个数、标签与备注的长度上限见[契约 §4.1](../../contracts/workspace/README_zh.md#41-字段级定义)。没有变化不写；被外部改动或无法识别时不写（`conflict`）。用户要用文件里的内容时调用 `acceptChange(<note.json 的路径>)`，它更新修改时间记录并重读这条素材。
- **编辑基线**：`expected` 是要改的字段在用户开始编辑时的值。在串行队列中读出文件后先比较（`noteDiffers`：没有 `note.json` 按空的标签与备注比较，备注的 `\r\n` 按 `\n` 比较），不同就是 `conflict`，不论有没有修改时间记录；修改时间检查照旧。文件里已经是要写的内容时直接算成功，不写也不比较（草稿写完、还没删去时关闭了边栏）。省略 `expected` 时取发起请求这一刻索引中的值，索引中没有这条素材时按 `missing` 拒绝，不会变成“允许覆盖”。
- **删除**：先写完待写队列；有搁置的任务时拒绝；中止并等这条素材的下载停下，然后依次删媒体、`article.md`（`meta.json` 有 `article` 字段时才删）、`note.json`、`meta.json`、空目录。文件名中的帖子 ID（`mediaPostId`）不符的媒体不删，目录里有其他文件时保留目录。修改时间记录在删文件之前去掉，没删成时还原，所以中断后不会把自己删的文件报成“被外部删除”。没删完时素材仍列出，可以再删。网页上还显示着这条的下载进度时，发 `discarded`，显示“已放弃”。
- **下载**：把没有下载、失败、文件不在的媒体改为待下载，按用户主动下载的上限（§4）排进下载队列。

搜索与筛选是纯函数（`ui/material_query.ts`）：文字按空白分词、每个词都要出现，全角半角与大小写视为相同，范围是原文、译文、长文的标题、摘要与正文、被引用帖子的文字、标题与作者、整串中每一条的这些内容、备注、标签、作者名称与 `@handle`；标签完全一致；媒体类型与作者 `rest_id`。每条素材整理好的文字缓存在 `WeakMap` 中。

## 6. x.com 上的按钮（`ui/post_buttons.ts`）

- 扫描 `article[data-testid="tweet"]`（`MutationObserver`，300 毫秒合并；新解析到帖子后也重扫一次）。嵌套在别的 article 里的元素不算。X 在站内切换页面时不重新加载，所以网址变化（`navigation` 的 `currententrychange`）也触发重扫，每次扫描都看当时的网址。
- 引用卡片：article 中含 `[data-testid="Tweet-User-Avatar"]` 或 `[data-testid="User-Name"]` 的 `div[role="link"]`，且里面没有操作栏（2026-12-21 实测）。
- 帖子 ID：article 中含 `<time>`、不在引用卡片里的 `a[href*="/status/"]`，取 `/status/<数字>`。
- 操作栏：article 中含 `[data-testid="reply"]`、不在引用卡片里的 `[role="group"]`。找不到 ID 或操作栏就不挂按钮。有几条时用最上面的；它比下面的晚出现时，把已挂的按钮移过去，不新建。
- 长文页面（`/<handle>/article/<ID>`、`/i/article/<ID>`）：操作栏不在 article 里，取第一条不属于任何帖子卡片的（`findReadingBar`）挂主按钮。网址中的 ID 由 `recentPosts.articlePost` 对应到帖子，对应不上就不挂。
- 长文中嵌入的帖子没有按钮：在另一条帖子的 article 里面的，或 ID 在当前长文的正文中的。长文页面上还不知道嵌入了哪些帖子时（只见过摘要），帖子卡片都不挂。
- 这条帖子：操作栏后面挂一个 Shadow DOM（产品构建 closed，测试构建 open），依次是 XPie 标识、主按钮、下载按钮、整串按钮、“译”“注”标记、状态文字与提示；纯媒体帖子同样有。按钮带 `data-xpie-action="save|download|save_thread"`。各种情况下的文字与点击结果见下面三节。
- 引用卡片：`recent_posts` 中主帖的 `quoted_post_id` 不为空、且被引用的帖子带媒体时，卡片后面挂一组同样的按钮（没有整串按钮；另带 `data-xpie-quote="true"`），`post_id` 为被引用的帖子；不显示“译”“注”。
- XPie 标识（`ui/logo.ts`，`data-xpie-logo`）：SVG，花边的派，顶上两道交叉的刀痕露出莓红色的馅，与 `static/icons/` 的图标是同一个图形，换图标时两处一起换。没有按钮、标记和状态文字时不显示。
- 回显：新挂上的帖子 ID（含引用卡片的）攒 300 毫秒发一次 `query_marks`（`messaging/mark_requests.ts` 的 `createMarksBatcher`：不超过 [messaging.md](messaging.md) §4a1 的个数与频率，查过的不再查）。之后在本页保存、下载时按 `material_progress` 更新，不重新查：`saved` 后标为已存，媒体进度带来 `video_missing`、`gif_missing`，两种都带 `article_partial`；开始下载时就发一次进度，下载按钮随即去掉，失败或超过上限时再出现。在边栏中下载、删除不通知网页，刷新后才更新。
- X 复用 article 元素：每次扫描重新取 ID，变了就重挂。
- 点击只认 `event.isTrusted`（`trustedOnly`）；外层拦截点击、指针、键盘事件的冒泡，避免触发 X 打开帖子。
- 设置：`show_save_button` 控制全部按钮（存素材、下载、引用卡片）；`show_marks` 关掉时不查询，也不显示“译”“注”，只有在本页存过的显示已存的按钮文字与下载按钮；按钮关掉而标记打开时，已存显示为单独的标记（“已存素材”“已存摘要”“已存部分”或“已存整串”），没有提示；都关掉时不挂按钮组。读到设置之前不挂；设置变化时重挂，状态与标记恢复。

### 按钮与提示

主按钮、整串按钮与提示由纯函数 `saveButton` 决定，悬停说明跟着按钮变，写明存在自己电脑的文件夹里。主按钮从上往下取第一个符合的：

| 情况 | 主按钮 | 提示 |
| --- | --- | --- |
| 没存过 | 存素材 | 见下表 |
| 长文只存了摘要，这个网页没有读到全文 | 已存摘要 | 打开长文，可以存全文 |
| 长文只存了摘要，正开着这篇长文，还没有读到全文 | 已存摘要 | 还没有读到全文；一直这样请刷新页面 |
| 长文只存了摘要，这个网页已经读到全文 | 存全文 | 之前只存了摘要 |
| 存过整串，没有存齐 | 已存部分 | 见下表 |
| 存过整串，已存齐 | 已存整串（绿色） | 无 |
| 其他已存的 | 已存素材（绿色） | 见下表 |

引用卡片用同一套规则，“存素材”“已存素材”换成“存引用帖”“已存引用帖”。

整串按钮与提示按这个网页读到的情况（`saveButton` 的参数 `thread`）；主按钮已有提示（长文）时，提示用主按钮的：

| `thread` | 没存过整串（没存过，或只存了第一条） | 存过整串，没有存齐 |
| --- | --- | --- |
| `list`：不在这一串的详情页 | 没有按钮，没有提示 | 没有按钮；“打开这条帖子，可以补全整串” |
| `unread`：在详情页，还没有读到至少两条 | 没有按钮，没有提示 | 没有按钮；“还没有读到这一串；一直这样请刷新页面” |
| `more`：在详情页，后面还有没加载的 | 存整串；“这一串还没有全部显示：点串尾的“显示回复”，再存整串” | 补全整串；“点串尾的“显示回复”，再点“补全整串”” |
| `complete`：在详情页，已加载完 | 存整串，没有提示 | 补全整串；“之前没有存齐” |

整串已存齐时没有整串按钮，也没有提示。

- 有没有读到全文取自 `recentPosts.articleText`，“正开着”按网址对应的帖子判断（网址中是长文 ID 时也能对应）。
- 只有详情页（`/status/`）所在会话的第一条不是 `list`：会话取自 `recentPosts` 的 `conversation_id`，所以从中间一条打开时也在第一条旁边，页面下方其他串推的开头不算。引用卡片总是 `list`。
- 每次扫描时更新，没有重挂的按钮也调用 `refresh()`：读到全文、读到串推或站内切换页面后，已挂的按钮跟着变，不用刷新；例如打开过长文再回到列表，那里的按钮也是“存全文”。
- 下载按钮（`downloadLabel`）：已存，且 `video_missing` 时为“下载视频”，只有 `gif_missing` 时为“下载 GIF”，否则不在页面上（不是隐藏）。“没下载”的规则在 `mark_requests.ts` 的 `missingMedia`：文件不在，状态也不是 `pending`；`query_marks` 与媒体进度共用。

### 点击结果

| 点哪个 | 发出 | 结果 |
| --- | --- | --- |
| 存素材、存引用帖 | `save_post`，`download: false` | 新建素材。图片、GIF 自动下载，视频不下载（设置 `auto_download_video` 打开时也下载），上限见 §4；帖子缓存中有译文时一起写进 `note.json`。长文没有读到全文时只存标题、摘要与封面，有全文时连同正文与插图 |
| 已存素材、已存引用帖、已存摘要 | 同上 | 补译文，重新下载失败或文件不在的图片与 GIF；没下载的视频不动（同一设置打开时也下载）。都不缺时不写文件 |
| 存全文 | 同上 | 全文写进 `article.md`，插图自动下载 |
| 存整串、补全整串 | `save_thread` | 见 §3a；补全只在末尾追加 |
| 已存部分、已存整串 | 在详情页读到这一串时（`more`、`complete`）发 `save_thread`，同整串按钮；否则同“已存素材” | 作者又续写时，在详情页点“已存整串”补上 |
| 下载视频、下载 GIF | `save_post`，`download: true` | 下载这条素材全部没下载的媒体，含超过自动下载上限的 GIF，按用户主动下载的上限（§4）。下载中按钮不在，失败或超过上限时再出现 |

存过整串、又在详情页读到这一串时，第一条是长文而主按钮写“已存摘要”“存全文”的，点了同样发 `save_thread`，长文的全文也一起补上。其余补写的内容（真实网址、被引用的帖子等）见 §3。

### 状态文字

同一帖子出现多处时一起更新。有状态文字时显示状态文字，没有时在同一个位置显示提示；整串没有存齐时两样都显示。没有按钮时不提示。

| 何时 | 文字 |
| --- | --- |
| 点击后 | “发送中……”→“排队中（队列 N 条；没有写入时请打开边栏查看）” |
| 没有排队 | “没有保存：<原因>”；扩展已重新加载时为“发送失败（扩展已重新加载？请刷新页面）”；Service Worker 的回复不合规时为“没有有效的回复” |
| 已写进文件夹 | “已保存”；这次没有写入任何内容时为“已经存过，没有新内容” |
| 下载媒体 | “已保存 · 媒体 n/m · 当前 x%”→“已保存 · 媒体 n/m 完成” |
| 写入失败、搁置、放弃 | “保存失败：<原因>”；“没有写入，请在边栏中处理”；“已放弃” |

- 媒体的文字由 `mediaStatusText` 生成。n 只计已下载的，有没下载的就不写“完成”，并一直写明个数与原因（“· 1 个超过上限，没有下载 · 1 个下载失败”）；没有下载的视频在其他媒体处理完后写明（“· 视频没有下载”）。只有一个媒体时写完整说明（“已保存 · GIF 超过 1 MB，没有自动下载”，数字是当时的上限）。没有处理完时再次收藏，前面的结果接着算。
- 存过整串的，“已保存”“已经存过，没有新内容”都换成“已存 N 条”，没有存齐时为“已存 N 条，可能不完整”；后面照旧接媒体进度。
- 长文只存了摘要、要下载的都下载好了时，状态文字为空，于是显示提示。存过整串的除外：第一条只存了摘要，状态文字仍是“已存 N 条”，不为空。

## 7. 素材页

`ui/material_panel.ts` 把列表与详情接到 `host.state`；状态变化很频繁，索引对象没有换时只更新进度。

**列表与媒体墙**（`ui/material_browser.ts`，元素在 `ui/material_list.ts`）

- 搜索停顿 200 毫秒后执行，输入法组字期间不执行。标签先显示条数最多的 8 个，展开后最多 200 个，选中的总会显示。
- 虚拟滚动：只生成可见范围上下各 800 像素内的行（列表最多 60 行，媒体墙最多 30 行），其余用列表首尾两个占位 `li.spacer` 撑开高度；离开范围的条目移除，缩略图随之释放。范围由 `ui/virtual_window.ts` 的纯函数 `windowOf` 算出。
  - 列表的行高逐条量出后按 key 记下，没量过的用平均值估计；媒体墙一行的高度（含行间距）量一次，列数从网格的 `grid-template-columns` 读出。宽度变化（`ResizeObserver`）时作废重量。量出的与估计不同时只再算一次占位；占位变化引起的跳动由浏览器的滚动锚定抵消。
  - 边栏放大后，量出的位置与高度先除以列表的 `currentCSSZoom`，再与 `scrollTop`、占位的高度一起算（[显示大小](README.md#显示大小)）。
  - 滚动、列表或 `.pane` 的大小变化、焦点进入列表时在下一帧重新计算。Tab 走到边上的一条时浏览器先把它滚进视野，后面的条目随即生成，所以可以一路 Tab 下去。
  - 要回到某一条（返回、宽布局中打开）用 `reveal(postId)`：没有生成时先滚过去再生成。
  - 改变搜索条件时回到顶部；切换列表与媒体墙时全部重新生成。
- 索引变化时按条目对象比较，只换掉变化的几条，其余元素不动。
- 不给列表条目用 `content-visibility: auto`：成批移除时浏览器的耗时随条数平方增长（Chromium，1 万条约 1.1 秒，去掉后约 0.14 秒）。
- 有译文时先显示译文，再显示一行原文；预览把连续的空白（含空行）折叠成一个空格，只取前 400 个字符（`excerpt`）。长文先显示标题，再显示摘要，不显示正文里那个 `t.co` 链接（`ownText`），下面写“长文”“长文 · 已存摘要”或“长文的正文不在了”。整串写“整串 N 条”，没有存齐时加“可能不完整”。详情与文件中的正文不变。
- 缩略图（`ui/media_urls.ts`）：靠近可见范围（400 像素）才读文件、生成 `blob:` 地址，离开后释放。视频与 GIF 显示第一帧。

**详情**（`ui/material_detail.ts`）

- 固定在顶部一行下面，自己滚动。窄布局盖住列表，列表用 `visibility: hidden` 藏起来，布局与滚动位置不变，顶部按钮是“返回”；宽布局在列表右侧，按钮是“关闭详情”。顶部一行的高度由 `ResizeObserver` 写进 `--top-h`。
- 打开时生成一次，之后只更新变化的部分，不打断播放与输入。
- 正文、译文中的短链接显示成真实网址，可以点（`ui/linked_text.ts`，只限 `http`、`https`）；列表中也显示真实网址，但不能点。
- 帖子带图片或视频时，X 在正文末尾加一个指向它的短链接。正文、译文末尾、`links` 中没有的短链接当作这一种，不显示，连同前面的空白，连着几个的都去掉（`withoutAutoLinks`；列表、详情、引用框、整串各条都一样）。去掉后没有文字的，不显示“原文”“译文”或引用的正文。不在末尾又不知道真实网址的照原样：不能确定是谁加的。只改显示，文件与搜索不变。
- 被引用的帖子（`ui/quoted_view.ts`，`data-xpie-quoted`）：作者、时间、打开原帖、文字，长文显示标题；长文的正文只有链接时不显示。
- 媒体：图片点开看大图（再点切换原始大小）；没有文件的显示原因与“下载缺失媒体”，正在下载或排队（`host.mediaJob`）时不显示按钮。它会下载这条素材所有没有下载的媒体（`host.downloadMaterial` 按帖子）。
- 长文（`[data-xpie-article]`）：标题、“复制路径”（`copy_article_path`，复制 `article.md` 的路径）与正文。`parseArticleMarkdown` 解析文件，`ui/article_view.ts` 逐个创建元素；文件被改得认不出来时按原样显示文字。索引中的长文没变就不重排，下载进度不打断阅读。
  - 正文中的图片、视频用与媒体区相同的控件；已在正文中显示的媒体，下面的媒体区只留路径与“复制路径”。`article.md` 中的文件不在素材的媒体清单里时不读它，显示提示。
  - 链接只接受 `http`、`https`，新开标签页。代码横向滚动，长网址折行，不撑宽边栏。
  - 只有摘要时显示标题、摘要与补全的办法。
- 整串（`ui/thread_view.ts`）：第一条照单条显示，下面依次是第二条起的各条（`data-xpie-thread-post`），每条有时间、打开原帖、原文、译文、被引用的帖子，图片与视频在自己那条下面；去掉 `reply_prefix`。没有存齐时写明怎样补全。补全后只加新的几条，已有的不重新生成。第一条与后面某一条用同一张图片时，图片只显示在后面那条下面（顶层清单中只有一项，看不出第一条也有）。
- 每个媒体下显示它在工作空间中的路径（契约中的正斜杠）与“复制路径”。复制出去的文字由 `ui/copy_path.ts` 决定：Windows 上换成反斜杠（文件选择框不认正斜杠），其他系统原样；按 `navigator.userAgentData.platform` 判断，没有时看 `navigator.platform`。用法：在 X 的上传框中进入工作空间文件夹，粘贴到“文件名”框，回车。
- 作者名打开他的用户详情（[users.md](users.md) §5）。
- 标签与备注的编辑器是 `ui/note_editor.ts`，用户详情共用；下面几条对两处都适用。
- 标签按顺序一个一个保存。备注（`ui/note_saver.ts`）停止输入 1 秒、离开输入框、边栏隐藏时保存；保存期间又改了就接着保存。标签输入框下方提示“输入完成后按回车添加，标签出现在上方才算添加”：中文输入法的第一次回车只结束组字。
- **备注草稿**（`ui/note_draft.ts`）：每次输入（组字中的除外）把内容与编辑基线同步写进扩展的 `localStorage`，键 `note_draft|<workspace_id>|material|<帖子 ID>`（用户为 `user|<rest_id>`）；保存成功、改回原样、放弃修改、删除素材后删去。内容不进诊断信息。
  - 边栏拿到写入锁、没有暂停时补写当前工作空间的全部草稿（`createDraftRestorer`），按草稿的基线核对，不用点开那条；素材或用户已经不在时删去草稿。用户的草稿要等档案读完再补写。只读的边栏不补写。
  - 本页正打开着的那一条不由补写去写：编辑器打开时用 `DraftSlot.claim` 登记，关闭时去掉。恢复写入（含暂停解除）时改为通知编辑器自己再存一次，没有草稿的（`localStorage` 存满）也存；组字中的不存，组完字照常保存。编辑器有自己的编辑基线，由别处替它写了，下一次保存就会误报冲突。
  - 没有写成的（文件被改过）留着。打开那条时放回输入框并再试一次，按冲突说明显示。
  - 写入暂停、本页没有写入锁也不是在等锁（`writingStopped`，例如打开边栏时没有授权），而这一条有草稿且与显示的备注不同时，备注下面显示一行说明（文案键 `notePending`，`data-xpie-note-pending`）。只读取草稿，不放进输入框。在等锁时不说明：可能是另一个窗口正在输入的。恢复写入后说明消失，草稿照上面的规则写入。
  - `localStorage` 存满时不存草稿，仍按上面的时机保存。
- 编辑基线：标签是界面上显示的标签（`tagBase`），备注是保存器上次保存成功或载入的内容；都随保存一起传给 `updateNote`。没有没保存的修改时才跟着索引更新，保存成功或用户载入文件内容后更新。
- 标签保存失败时，失败状态一直保留到重试成功或用户放弃，不随请求结束消失。切换、返回之前先等标签与备注保存完；有没保存成功的就留在原处。`conflict` 时可以“载入文件里的内容”，其他原因可以“放弃这次修改”，都不提供覆盖；标签与备注各自载入、各自放弃，放弃标签修改不清掉没保存的备注。
- 删除前先放开正在播放的媒体文件。没有删成时，已取消的下载不会自动继续，媒体旁有“下载”。
- 素材在别处被删除时详情关闭；有没保存的备注时留着，供用户复制。
- Esc 返回；对话框、大图打开时只关它们，在搜索框中时不返回。

所有文字按 `textContent` 插入；媒体地址只接受 `blob:`（`bindMedia`），“打开原帖”的地址由帖子 ID 组成。只读的边栏可以搜索、查看，编辑、下载、删除禁用。

设置页有“重建索引”。开发构建的“素材调试”中有“重建素材索引”“清空素材索引”“清空帖子缓存”“重试失败的媒体”。
