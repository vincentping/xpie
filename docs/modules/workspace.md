# workspace：工作空间的授权、写入与待写队列

素材的写入、媒体下载与索引见 [materials.md](materials.md)。

代码在 `src/lib/workspace/`。规则见 [架构 §5](../architecture.md#5-写入与恢复)、[契约](../../contracts/workspace/README_zh.md)。管理页 `manager.html` 只在边栏中显示；每个浏览器窗口可以各开一个边栏，它们共用同一个目录句柄与同一把写入锁，只有持锁的那个写入。

## 1. 数据流

```
x.com 上的“存素材”与下载按钮（开发构建中另有调试快照按钮；内容脚本，isTrusted）
  └─ save_post / debug_write_snapshot
       └─ Service Worker：校验 → 串行入队到扩展源 IndexedDB（绑定当前 workspace_id）→ 回复“排队中” → 广播 queue_changed
            └─ 管理页（边栏中，持写入锁、已授权）：按 seq 顺序执行 → 落盘 → 确认出队 → 通知原标签页
```

管理页没打开时任务留在队列里，打开（或获得焦点、点横条上的“重试”）时落盘。

## 2. 文件

| 文件 | 职责 |
| --- | --- |
| `fs_types.ts` | File System Access API 用到的子集（写入流可写文本或字节块）；按路径段取文件（每段须匹配 `^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$`，挡住 `..` 与分隔符）；整体写入、追加（`createWritable({keepExistingData:true})` + `seek(size)`） |
| `workspace_meta.ts` | 识别与初始化：有 `workspace.json` 时识别为已有工作空间，不改任何文件；版本高于 `SUPPORTED_SCHEMA_VERSION`（1）时拒绝（`too_new`），开发期的版本 0 也拒绝（`too_old`），都不改文件、没有迁移代码；无法识别时不覆盖。初始化先写 `README.md`（已有内容则保留），最后写 `workspace.json`（`schema_version`、`workspace_id`、`settings`：空对象）。初始化中断留下的内容见 §3c。`README_TEMPLATE` 是契约 §7 的说明模板，`updateReadme` 更新已有工作空间中的（§3c） |
| `snapshot_format.ts` | 快照的路径与每一行（契约 §2、§5.1）；`snapshotPath` 的第 4 个参数是同名序号（2 起）。参数不合规时抛出 |
| `snapshot_writer.ts` | 写测试快照：逐行追加；同名时按序号另建；重放时找到本任务写过的文件，只补缺少的行（见 §3） |
| `jsonl_append.ts` | 带 `record_id` 的 JSONL 追加：追加前读出已有的 `record_id`，只写缺少的；一次写入。用于互动日志与规模实验，供以后的事件、复查记录 |
| `file_stamps.ts` | 外部改动检测：记录扩展写过的每个文件的 `lastModified` 与大小（IndexedDB，按工作空间），扫描时比较；被改动的文件提示、不覆盖，用户点“我知道了”后按现状重新记录 |
| `write_queue.ts` | 待写队列：入队（按 `task_id` 去重、上限）、按顺序执行（`drainQueue`，失败分出队、搁置、暂停，见 §3a）、串行执行器、界面用的搁置与其他工作空间任务列表（`sortOutQueue`）。名额只算同一个 `workspace_id` 的任务，回复中的 `pending` 也一样。队列中的请求：`debug_write_snapshot`、`save_material`、`save_interaction`（同一个月的合并执行） |
| `environment.ts` | 写入环境的检查：授权、`workspace.json` 是否读得到、ID 与版本；磁盘已满的判断（§3a） |
| `settings.ts` | `workspace.json` 的 `settings`：解析、修改、发给网页的部分、缓存（§6） |
| `missed_interactions.ts` | 漏记的互动：按工作空间记条数与第一次的时间，存在 `kv` 的 `missed_interactions\|<workspace_id>`；要不要提醒的判断（[users.md](users.md) §3a） |
| `swap_cleanup.ts` | “正在写的文件”的记录与 `.crswap` 清理（§3b） |
| `write_lock.ts` | 写入锁：Web Locks，锁名 `xpie_workspace_<workspace_id>`；先 `ifAvailable` 试，拿不到就只读并排队等待；切换后旧申请的回调不起作用（`host.ts` 的 `lockToken`） |
| `host.ts` | 管理页的写入控制逻辑（不碰 DOM；单元测试 `host.test.ts`、`host_exceptions.test.ts`、`host_materials.test.ts`、`host_folder.test.ts`、`material_scan.test.ts`）：读出句柄、`queryPermission`、恢复授权、选择文件夹、写入锁、执行队列、写入异常、设置、扫描外部改动、调试开关；素材的索引与媒体下载（materials.md）。拿到写入锁后先核对当前工作空间（§3d），再依次：检查环境、清理 `.crswap` → 补写实测日志（开发构建）→ 执行队列 → 核对素材索引（没有时重建）→ 继续下载待下载的媒体 → 扫描外部改动 |
| `material_format.ts`、`material_writer.ts`、`media_download.ts`、`material_scan.ts` | 素材，见 [materials.md](materials.md) |
| `contact_format.ts`、`contact_edit.ts`、`interaction_format.ts`、`interaction_writer.ts`、`people_reader.ts` | 用户档案与互动日志，见 [users.md](users.md) |
| `poc_experiments.ts` | 测量实验：`createWritable` 并发与独占模式、规模实验、实测日志；结果写进工作空间的 `_poc/`。只在开发与测试构建中有 |

界面：`lib/ui/manager_host.ts`（创建 `host` 并接上浏览器 API：选择文件夹、下载用的 `fetch`、`material_progress` 的发送、素材索引的存储；监听队列变化与窗口焦点）、渲染见 [README](README.md)“管理页的界面”、`lib/ui/debug_write_button.ts`（x.com 上的调试按钮，开发构建）。IndexedDB 封装在 `lib/store/idb.ts`：数据库 `xpie`（版本 5；升级到 5 时加串推缓存 `threads`；升级到 4 时加用户缓存 `users`；升级到 3 时删除旧的整份素材索引），`kv`（当前工作空间的句柄与 ID、实验记录、素材索引的其余部分 `index_head|<workspace_id>` 与要重新读的 `index_stale|<workspace_id>`、主动下载的媒体 `media_user_requested`、设置缓存 `current_settings`、诊断事件 `diagnostic_events`、正在写的文件 `writing_files|<workspace_id>`、上次选的文件夹 `workspace_folder|<workspace_id>`、漏记的互动 `missed_interactions|<workspace_id>`）、`queue`（待写队列，键 `task_id`）、`stamps`（文件修改时间记录，键 `<workspace_id>|<路径>`）、`materials`（素材索引，每条素材一项，materials.md §5）、`posts`（帖子缓存，键帖子 ID，索引 `seen_at`）。另一个页面要升级版本时，已打开的连接让出（`onversionchange` 时关闭）。

## 3. 幂等与恢复

- **重复投递**：同一 `task_id` 已在队列中时不再入队；已出队后再投递，执行时发现文件已完整，不重复写。
- **已落盘、未确认**：任务落盘后、出队前中断，重新打开管理页后重放，文件已完整，不再写（`already`）。
- **写入中途中断**：每行追加是一次 `createWritable` → `close`，关闭时整体替换，中断时文件停在某个整行；重放只补缺少的行。
- **快照不用 `record_id`**（契约 §5.1）：任务中的每条用户记录有 `record_id`，只存在于队列，不写进文件；快照的重放靠“已有内容是预期内容的前缀”按位置判断。
- **同名文件**：按原名、`_2`、`_3`……依次看：内容是本任务预期内容的整行前缀（含空文件），就是本任务写过的文件，接着写或判定已完整；内容不是前缀、也没有外部改动记录的，是别的同步写的，跳过；遇到第一个不存在的名字就在那里新建。首行 `started` 不改。序号上限 100（`MAX_SNAPSHOT_SEQ`），用完报冲突。
  - 已知局限：两个任务的 `started` 精确到毫秒都相同、`source` 也相同时，首行完全一样，另一个任务只写了首行的文件会被当成本任务的。调试按钮生成的任务不会这样；做正式的关注同步时要再看是否需要处理（例如首行之外再比对任务信息）。
- **外部改动**：扩展写过的文件被删除时不重新创建，也不另起序号；被修改、内容不再是本任务的前缀时不写。两种情况都分不清那个文件是不是本任务的，所以报冲突、不另建，任务搁置（§3a）。
- **工作空间绑定**：任务的 `workspace_id` 与当前不符时跳过、留在队列，不影响其他任务；界面单独列出，可由用户逐条或全部放弃。管理页的写入（`host.ts` 的 `drain`）与外部改动扫描在串行队列里、轮到执行时才读当前工作空间，核对 `workspace_id` 与写入用同一个工作空间；排队期间切换了工作空间，旧任务也不会写进新工作空间（`host.test.ts`）。
- **临时文件**：`createWritable` 写入时 Chrome 在同一目录建 `<文件名>.crswap`，关闭时替换。页面在写入流打开期间被关闭时通常会被清除，但实测中残留过；清理见 §3b。
- **空文件**：`getFileHandle({create:true})` 先建一个 0 字节的文件，写入流打不开（磁盘已满）或页面关闭时会留下它。快照当作本任务的文件接着写；素材的 `meta.json`、`note.json`、`article.md` 与媒体当作不存在。扩展写过、后来被清空的仍算外部改动。
- **调试按钮**：点击用当前时间；Shift+点击把同一任务发两次，用来实测重复投递；Ctrl+点击发两个开始时间在同一秒内的不同任务，用来实测同名；Alt+点击连发 250 个任务，用来实测容量上限，开始时间各差 1 秒（否则一秒内上百份会用完序号）。

## 3a. 写入异常

| 结果 | 何时 | 队列 |
| --- | --- | --- |
| 出队（`drop`） | 重试也不会成功：帖子数据不全、译文不合规。入队前已用同样的检查挡掉（`material_check.ts`），这里只剩以前排进来的 | 出队，后面照常执行；网页显示“保存失败”及原因 |
| 暂停（`pause`） | 授权不是 `granted`（`permission`）；`workspace.json` 读不到、无法识别、ID 不符或版本太高（`folder`）；异常是 `QuotaExceededError`（`disk`） | 停在这个任务前，不改任务；`state.paused` |
| 搁置（`hold`） | 其余：文件被外部改动、已有文件无法识别、未知异常 | 原因、相对路径、时间存进任务的 `held`（关闭边栏后仍在）；写同一目标（同一个素材目录、同一秒开始的同一份快照，`targetOf`）的后续任务等待，其他照常执行；`state.held` |

- 冲突与异常都先用 `checkEnvironment` 查环境，再决定暂停还是搁置。读写异常带上当时的文件路径。
- `resume()` 先核对当前工作空间（§3d），再重新检查环境，通过就继续执行并继续下载媒体；还没拿到写入锁时去申请。触发：恢复授权、选择文件夹、拿到锁、窗口获得焦点、`queue_changed`、点横条上的“重试”。不重试搁置的任务。
- `retryTask`：环境有问题时只暂停，不动记录；否则按文件现状更新这个任务要写的全部文件（`pathsOf`：素材的 `meta.json` 与 `note.json`，任务带长文全文时还有 `article.md`）的修改时间记录、去掉 `held`，再执行它与等待它的任务。
- `discardTask`：出队，不写文件，接着执行等待它的任务。`discardForeign(taskIds?)`：放弃属于其他工作空间的任务，不给参数时全部放弃。
- 通知网页：搁置的任务与等待它的任务各发一次 `held`，放弃后发 `discarded`。
- 素材要写的文件都先核对一遍再动手，有冲突时一个文件都不写。
- 扫描外部改动、重建索引之前也先查环境：文件夹不见了时，不会把每个文件都报成“被删除”，也不会用空的结果替换索引。
- 媒体下载遇到环境问题时暂停，媒体仍是 `pending`；媒体状态写入冲突见 [materials.md](materials.md) §4。

## 3b. `.crswap` 清理

- 工作空间的根目录用 `createWriteTracker().track()` 包一层，`host.ts` 的写入都经过它：打开写入流之前把路径记进 `writing_files|<workspace_id>`，关闭或中止后删去；关闭时出错的留着。初始化工作空间（`openOrInitWorkspace`）不经过。
- 拿到写入锁、环境没有问题时，删除记录中各文件对应的 `<文件名>.crswap`、`<文件名>.<数字>.crswap`，再清空记录。本页正在写的文件跳过。
- 清理失败只记诊断事件，不影响启动。没有记录的 `.crswap` 不动。

## 3c. 选择文件夹、初始化与 `README.md`

- `choose()` 返回 `ChooseResult`：没有授权、版本太高（`too_new`）或是开发期的版本 0（`too_old`）、`workspace.json` 无法识别、磁盘已满、用户取消时不切换，原来的工作空间不变，界面按 `code` 说明原因。
- 文件夹是空的，或只有 `README.md`、0 字节的 `workspace.json`、`*.crswap`（`isUninitialized`，契约 §1）时直接初始化，不询问；0 字节的 `README.md` 重新写入。有别的内容且没有 `workspace.json` 时先问用户；有别的内容而 `workspace.json` 是 0 字节时按无法识别处理。
- **同一个 `workspace_id`、另一个文件夹**（例如恢复备份）：每次选好后把句柄记进 `workspace_folder|<workspace_id>`。没有记录，或与这次选的不是同一个（`isSameEntry`；比较出错也算不同）时，在切换的同一次串行操作中清掉这个 ID 的修改时间记录、“正在写的文件”记录与素材索引，再按第一次打开处理；和“当前工作空间”是哪个无关，中间换过别的文件夹也认得出。等待写入的任务不动。
  - 旧文件夹中还没停下的事不会影响新的：每个 ID 记着换过几次文件夹，旧的 `OpenWorkspace` 过期后不再改修改时间记录、不更新索引；排队的下载去掉，正在下载的中止（`mediaQueue.drop`）。
  - 文件夹改名或移动后重新选中，也按另一个文件夹处理。
  - 次序：旧文件夹标为过期、去掉 `workspace_folder` → 清记录 → 写 `current_workspace` → 中止旧文件夹的下载 → 切换 → 记下新的 `workspace_folder`。写成 `current_workspace` 才算切换成功；之后读设置缓存、记 `workspace_folder` 出错都不算失败。
  - 没有切换成功时，原来的文件夹去掉过期标记，照常存素材、更新索引、记录修改时间，下载不中断；索引已清掉的在后台重建。已清掉的修改时间记录不恢复：在那之前写的文件，扩展再写一次之后才能重新发现外部改动。下次选择这个 ID 的任何一个文件夹都会重新清一次记录。
- 初始化写的文件都记录修改时间，之后被外部改动会列出。
- `README.md` 的模板（`README_TEMPLATE`）先英文、后中文，内容相同，不随界面语言变化；改一处要改两处，`tests/acceptance/english_ui.test.ts` 核对两部分的文件名与字段名。
- 更新 `README.md`（契约 §7）：拿到写入锁后，有修改时间记录、文件与记录一致、内容不是现在的模板时才更新。没有记录时（扩展开始做这份记录之前建的工作空间、换过电脑，或浏览器数据被清空）分不清是不是用户改过，保留原样。

## 3d. 多个窗口共用的当前工作空间

- 记录在扩展源 IndexedDB 的 `kv`（`current_workspace`：句柄、`workspace_id`、文件夹名），各窗口的边栏都以它为准。
- `followRecord()` 核对记录，与打开的不同就切换。在这些时候执行：拿到写入锁（核对完才把 `state.lock` 设为 `held`）、`resume()`（有新任务、窗口获得焦点、点“重试”等）。
- “不同”指 `workspace_id` 不同，或 ID 相同而文件夹不同（`isSameEntry`，如改名后在另一个窗口重新选中）。ID 相同时写入锁不变，只换句柄。
- 切换（`switchTo`）在串行队列中进行，正在进行的写入做完才放开旧锁。跟随的窗口放开旧锁后再按原有规则申请新锁。
- 更换文件夹（`choose`）：初始化或打开、写记录、申请新锁、放开旧锁，是同一次串行操作。先申请新锁，所以更换的窗口继续负责写入，等旧锁的窗口跟过来后仍然只读。
- 网页设置的缓存只由打开着记录中那个工作空间的边栏更新。`discardForeign` 不放弃属于记录中工作空间的任务。

- **通知其他边栏**：负责写入的边栏在队列、素材、整份索引、用户档案与互动日志变化后，用 `BroadcastChannel`（`xpie_panels`，`messaging/panel_channel.ts`）发 `{workspace_id, kind: "queue" | "materials" | "index" | "people", post_ids}`，不带内容。只读的边栏收到后自己重新读 IndexedDB（`people` 重读工作空间中变过的文件）；不是当前工作空间的不管。一次超过 200 条时改发 `index`。频道只在扩展源内，x.com 收不到。

## 3e. 外部改动扫描

- 窗口获得焦点、拿到写入锁时扫描（`scan`），分批进行（[materials.md](materials.md) §5）；上一次没做完时不再开始新的。扫描期间扩展自己写的文件不会算成外部改动：看起来不一样时再读一次现在的记录。
- 改动的文件属于某条素材时重新读这条，同一次改动只读一次。用户点“知道了”（`acceptChange`）后也重读。
- 重试搁置的任务、媒体状态冲突之后只检查相关的文件（`recheck`），不全部扫描。

## 4. 上限

| 项目 | 值 |
| --- | --- |
| 待写队列条数 | 200（`MAX_QUEUE_TASKS`） |
| 待写队列字节数 | 8 MiB（`MAX_QUEUE_BYTES`，按任务 JSON 的 UTF-8 字节） |
| 互动（`save_interaction`） | 2000 条（`MAX_INTERACTION_TASKS`）、字节数同上，与上面两项分开计，互不占用（`INTERACTION_LIMITS`） |
| 单个任务 | 1 MiB（`MAX_TASK_BYTES`；10 万字的中文长文约 300 KB） |

请求频率的上限见 [messaging.md](messaging.md#频率上限)。条数与字节数按工作空间分开算。超过时拒绝并回复原因（“等待写入的已满 N 条，请打开边栏处理”），已在队列中的任务不受影响。

## 5. `_poc/`（开发与测试构建）

- 产品构建不写 `_poc/`；它不属于契约：`events.jsonl`（每个管理页的打开、授权、写入锁、写入、可见性变化，素材与媒体事件见 [materials.md](materials.md) §5，标明页面 ID（每个边栏一个随机 ID，字段 `page_id`）；没拿到锁的页面在拿到锁后补写）、`createwritable_*.json`、`scale_*.json`、探测文件。

## 6. 设置（契约 §1.1）

- `updateSettings(patch)`：在串行队列中执行，只有持锁的管理页能改；写入前重新读 `workspace.json`，在最新内容上只改给出的字段，不认识的字段原样保留。文件无法识别、值不合规、没有持锁时不写，返回原因。写完更新修改时间记录，不会被当成外部改动。
- 每次 `resume()` 都从 `workspace.json` 重新读设置，所以在外部改的设置在边栏获得焦点后生效。
- 缓存：`current_settings` 存 `{workspace_id, settings}`，供 Service Worker 回答 `query_settings`，并决定拒绝原因与图标提示的语言；切换工作空间、设置变化时更新，更新后请 Service Worker 重写图标提示。
- 已生效的：`auto_download_video`、`video_quality`、`gif_auto_limit_mb`（[materials.md](materials.md) §4）。`record_interactions`（[users.md](users.md) §3）。`theme` 用于边栏；`language` 用于全部界面（[README](README.md#界面语言)）；显示开关与 `language` 由内容脚本经 `query_settings` 取用（[messaging.md](messaging.md) §4c）。
- 界面：`ui/setting_controls.ts`。没有持锁时不能改。以前的 `translation_target`、`show_translate_button` 当作不认识的字段。
