# 用户：用户缓存、用户档案、互动记录与“用户”页

规则见 [架构 §5、§5a](../architecture.md)、[契约 §5a、§6](../../contracts/workspace/README_zh.md)。

## 1. 数据流

```
page_bridge → 内容脚本
  ├─ 时间线等响应 → report_capture
  │    └─ Service Worker（已选择文件夹时）：store/user_cache.ts → IndexedDB 的 users → users_changed → 边栏
  └─ 自己的点赞、回复、转发、引用、加书签（x/actions.ts，X 确认成功才算）→ report_interaction，每条记录一个请求
       └─ Service Worker：校验、频率 → acceptInteraction：从帖子缓存补对方与原帖开头 → save_interaction 任务 → 待写队列 → queue_changed
            └─ 边栏（持写入锁）：同一个月的合并 → executeSaveInteractions → interactions/YYYY-MM.jsonl → 重读这个文件

边栏打开、检查外部改动之后：workspace/people_reader.ts 读 contacts/、interactions/ → host.state.people → “用户”页
“用户”页编辑标签、备注：host.updateContact → 串行队列 → contacts/{rest_id}.json → 重读这个文件，通知其他窗口
```

## 2. 文件

| 文件 | 职责 |
| --- | --- |
| `store/user_cache.ts` | 用户缓存：`{rest_id, handle, name, seen_at}`，另有供查找的小写 `handle_key`；上限 5000 人（`MAX_USER_CACHE`），超出淘汰最久没看到的。`findByHandle` 不分大小写，同一 handle 有几条时取最近看到的。这次没有 handle、名称时保留已有的。IndexedDB 实现在 `store/idb.ts` |
| `messaging/interaction_requests.ts` | `report_interaction`、`users_changed` 的生成与校验，`acceptInteraction`（[messaging.md](messaging.md) §4d） |
| `x/profile_url.ts` | 从网址认出某人的主页，以及一条帖子或长文的作者，返回 handle（[x.md](x.md)） |
| `workspace/contact_format.ts`、`contact_edit.ts` | 用户档案的生成、解析、编辑；在串行队列中写入。标签与备注的规则、编辑基线、外部改动的处理与素材共用（[materials.md](materials.md)） |
| `workspace/interaction_format.ts` | 互动记录的生成、解析，取消的配对（`activeInteractions`） |
| `workspace/interaction_writer.ts` | 一批互动追加到一个月的日志，按 `record_id` 去重 |
| `workspace/people_reader.ts` | 把档案与日志读进内存 |
| `ui/people.ts` | 合成一个个人、搜索、排序（纯函数） |
| `ui/profile_watch.ts` | 活动标签页是谁的主页，或谁的帖子、长文 |
| `ui/users_panel.ts`、`user_detail.ts` | “用户”页的列表与详情 |
| `ui/note_editor.ts` | 标签与备注的编辑器，素材详情与用户详情共用 |

## 3. 互动记录

- **自己写的正文**（`parseCreatedPost`）：长帖取全文；去掉 X 自动加在回复开头的 @（只有显示范围之前全是 @ 时）与正文末尾的短链接中指向原帖（`quoted_status_permalink`）或自己的图片、视频（`legacy.entities.media`）的，连同前面的空白，只有图片时为空字符串；用户自己写的链接不动；超过 25000 字符（`MAX_TEXT_CHARS`）时截断。
- **对方**：回复优先用响应中的 ID 与 handle，其他取帖子缓存中的作者。都没有时写 `null`，记录照常保存，但“用户”页不知道它属于谁，不显示。
- **原帖开头**：取帖子缓存中的正文；长文取标题（正文只是一个链接），没有标题时仍用正文。
- **自己的账号**：左侧导航“个人资料”链接中的 handle；取不到时为 `null`。不读 Cookie。
- 不记录：没有选择文件夹、设置 `record_interactions` 关闭、普通发帖。
- 任务的 `task_id` 就是 `record_id`，同一条报两次只入队一次；落盘时再按 `record_id` 去重。上限见 [workspace.md](workspace.md) §4。
- **合并**（`drainQueue`）：同一工作空间、同一个月的互动任务一次写完，一起出队。日志被外部改动或最后一行不完整时不写，只搁置第一条，其他等它；重试见 [workspace.md](workspace.md) §3a。
- 写完、还没记下修改时间就中断时，文件的修改时间与记录不符，但任务的第一条已在文件里：当作扩展自己写的，继续追加。

## 3a. 漏记与提醒

- `acceptInteraction` 因名额已满或队列出错没有记下时，调用 `recordMissed`。没有选文件夹、关闭了记录、数据不合规、超过频率的不算。
- 边栏顶部的横条（`data-xpie-missed`）写明漏了多少条、从什么时候开始；点“知道了”清掉。显示之后又漏了的，先更新数字，要再点一次。
- 工具栏图标的标记“!”只由 Service Worker 判断（`messaging/reminder.ts`）：当前文件夹等待写入的互动达到 1500 条（`REMIND_INTERACTIONS`），或有漏记。鼠标提示写明是哪一种，两种都有时写漏记。
- 同一处还显示“刚更新到新版本”的绿色圆点（[README](README.md#更新后的提醒)）。两种都有时显示“!”。
- 判断的时机：Service Worker 启动、浏览器启动（`runtime.onStartup`）、漏记或入队后达到这个数、管理页的 `check_reminder`（每次刷新队列后发，含写完、换文件夹、点“知道了”）。

## 4. 读进内存（`people_reader.ts`）

- 文件不多，不建索引。第一次读全部；之后按修改时间与大小只重读变过的文件。时机：打开边栏、检查外部改动之后、写入之后（只读写过的文件）、收到其他窗口的通知（`panel_channel.ts` 的 `people`）。只读的边栏也读。
- 分批读，不挡收藏；文件夹不见了时保留已读的内容。
- 无法识别的档案跳过；日志中认不出的行跳过，同一文件的其他行照常显示。这些文件列在 `state.people.errors`，“用户”页写明路径，诊断记 `people_unrecognized`。`direction` 不是 `out` 的行留给以后的版本，跳过但不算错误。

## 5. “用户”页

- **正在看的人**：`chrome.tabs.query` 取本窗口的活动标签页，在切换标签页与网址变化时重查。没有 `tabs` 权限，只有 x.com 才给网址。按 handle 查用户缓存，查不到显示“正在读取”，收到 `users_changed` 时再查。
- 主页显示本人，一条帖子或长文显示作者，点进回复显示写回复的人；首页、搜索等列表，以及网址里没有作者的 `/i/status/`、`/i/article/` 不显示。同一个人的主页与帖子之间切换，卡片不重画。
- **跟随浏览**：直接显示正在看的人的详情，没有“返回”；不切换页签，在素材页时也在后台跟随。`users_panel.ts` 中由四项决定显示谁（`wanted`）：用户自己点开的人（`pinned`，点“返回”或卡片后清除）→ 窄布局中点了“全部用户”（`listing`，X 上换人后清除）或搜索框有文字时是名单 → 正在看的人（`viewing`）→ 名单。
- 换人统一由 `settle` 做：先保存再换，保存期间又换了人时只显示最后一个。没有保存成功时记下 `stuck`、留在原处，不抢焦点；保存成功、放弃（编辑器的 `onSettled`）或 X 上又换了人时再试。用户在边栏中的操作走 `choose`：没有保存成功时这次操作不生效。
- 窄布局跟随时，详情在搜索框下面，名单与切换按钮不显示；还没有读到他时只有“正在读取”的卡片。宽布局左边一直是名单。
- **名称**：用户缓存中的最新，其次档案，再次互动记录。
- **列表**：默认显示“互动过的”，打开边栏期间保留用户选的那个。“互动过的”按最近一次没有取消的互动，“有备注的”按档案的 `updated_at`，都是新的在前；按钮上的数字是符合搜索条件的人数。先显示 100 人，点“显示更多”再加。
- **详情**：互动时间线与存过的帖子各先显示 50 条。用过几个账号互动时，每条写明是哪个账号。没有互动、没有存过帖子时写明；档案与日志或素材索引还没读完时不写，日志有认不出的内容时改写原因。原帖开头末尾的短链接一律不显示（`expandLinks`，`links` 按空数组），只有短链接的不留空框：记录里没有 `links`，分不清是 X 自动加的还是作者写的；要看就点“打开原帖”。文件不变。点帖子进素材详情；素材详情的作者名进用户详情。
- 没有保存成功的标签、备注会留住当前详情：换人、返回之前先保存，失败就留在原处。只打了字、没有按回车的标签不算修改，换人后不保留。切换页签不受影响，输入还在。
- 界面标记：`data-xpie-viewing`、`data-xpie-user-list`、`data-xpie-user="<rest_id>"`、`data-xpie-user-detail`、`data-xpie-interaction="<类型>"`；“全部用户”按钮 `users_all`；控件名以 `user_`、`users_` 开头，不与素材页重复。

## 6. 已知局限

- 选好文件夹之前打开的主页或帖子，其作者没有进用户缓存，卡片会一直“正在读取”，刷新 X 页面后正常。
- 用户改了 handle、缓存中还是旧的时，新网址要等 X 再次加载他的资料才认得出来。
