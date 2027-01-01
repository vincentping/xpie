# 模块

目录结构以 [架构 §10](../architecture.md#10-仓库结构) 为准；本页按实际代码列出模块，每个模块一行职责。

## 入口（`src/entries/`）

只组装 `lib/` 的模块，不写业务逻辑。

| 入口 | 运行环境 | 职责 |
| --- | --- | --- |
| `page_bridge.ts` | x.com 页面，MAIN world，`document_start` | 安装 fetch/XHR 包装，把看到的 GraphQL operation、时间线类的响应、写操作的请求体与响应发给内容脚本。读取 `authorization`、请求模板与生成 transaction-id 只在开发与测试构建中有 |
| `content.ts` | x.com 页面，ISOLATED world，`document_start` | 接收并校验 page_bridge 的消息；解析响应后发 `report_capture`、`report_action`、`report_interaction`、`report_list_page`；内存中保留最近解析的帖子；帖子、引用卡片与长文页面上的“存素材”与下载按钮与详情页的“存整串”（发 `save_post`、`save_thread`）；接收 `material_progress` 显示进度；`query_marks` 回显。开发与测试构建中另有 `ui/dev_content.ts` |
| `background.ts` | Service Worker | 每次启动把点工具栏图标设为打开边栏；`report_capture` 中的帖子与 X 给出的译文写进帖子缓存，用户写进用户缓存，没有选好文件夹时都不写；`report_interaction` 补全后入待写队列（[users.md](users.md)）；`report_translation` 中用户点 X 翻译按钮得到的译文补给缓存中的帖子；`save_post`、`save_thread` 从缓存取帖子与译文，生成 `save_material` 入待写队列；串推的先后写进串推缓存；`query_marks` 读素材索引，只回布尔标记；`query_settings` 读设置缓存，只回网页需要的设置。`debug_write_snapshot` 只在开发与测试构建中接受 |
| `manager.ts` | 管理页 `manager.html`，只在边栏中显示（manifest 的 `side_panel.default_path`） | 唯一的界面页面：首次设置、素材、用户、设置、写入异常的处理；累计诊断信息（[diagnostics.md](diagnostics.md)）。开发与测试构建中另有“开发”部分（`ui/dev_page.ts`）；测试构建中安装 `globalThis.xpieTest`（`ui/test_hooks.ts`） |

### 三种构建（`build.mjs`）

| 常量 | 产品 | 开发 | 测试 |
| --- | --- | --- | --- |
| `__XPIE_DEV__` | `false` | `true` | `true` |
| `__XPIE_TEST__` | `false` | `false` | `true` |

- 只在开发与测试构建中有的代码集中在 `ui/dev_content.ts`（x.com 上的调试按钮、`report_seen` 与 `report_sample`、执行管理页的关注同步指令）、`ui/dev_page.ts`（边栏的“开发”部分）和各入口中的少量判断。
- 判断一律直接写成 `typeof __XPIE_DEV__ !== "undefined" && __XPIE_DEV__`。先存进变量的话，esbuild 不会把代码从产品构建中去掉。
- “开发”部分的 HTML 在 `src/lib/ui/dev_page.html`，构建时合入 `manager.html` 的 `<!-- xpie:dev_page -->` 处；产品构建中换成空。标记不是恰好一处时构建报错。

### 管理页的界面（`static/manager.html`）

| 视图（`data-xpie-view`） | 内容 | 代码 |
| --- | --- | --- |
| `setup` | 首次设置，一页：选择文件夹、说明、小提示；没有选成的原因也显示在这里 | `ui/setup_page.ts` |
| `main` | 素材页：搜索与筛选、列表或媒体墙、详情、下载进度、未完成的保存（[materials.md](materials.md) §7） | `ui/material_panel.ts`、`ui/material_browser.ts`、`ui/material_detail.ts` |
| `users` | “用户”页：正在看的人、搜索、列表、详情（[users.md](users.md) §5） | `ui/users_panel.ts`、`ui/user_detail.ts` |
| `settings` | 齿轮进入，有返回：工作空间、下载、X 页面、互动记录、外观、权限说明、诊断信息、关于（版本号；项目主页与 GitHub 各一行，写出完整地址；反馈方式，其中的 `@totoismi` 是链接；诊断信息的位置） | `ui/settings_page.ts`、`ui/setting_controls.ts` |
| `dev` | “开发”页，只在开发与测试构建中有 | `ui/dev_page.ts`、`ui/dev_page.html` |

- 同一时间只有一个视图可见，由 `ui/shell.ts` 切换；判断（第一个视图、红点、暂停时的按钮、主题）是纯函数，在 `ui/panel_state.ts`。
- 打开边栏时：有工作空间直接进素材页；没有时进首次设置。选好文件夹，并且知道本页能不能写入（或已经知道有问题）后，自动进入素材页（`canStart`）；没有选成时留在首次设置，说明原因，用户自己取消的不说明。
- 框架：右侧竖排页签（带素材条数），顶部一行（标题、版本号、齿轮），`.pane` 滚动；素材详情固定在顶部一行下面，自己滚动。首次设置时不显示顶部一行；没有“开发”页签时也不显示页签栏。
- 横条在顶部，素材页、用户页与设置页都显示：更新后的提醒（见[下文](#更新后的提醒)）、只读说明、暂停的原因与按钮、“有 N 条没有保存”（点开列出每条，可重试、放弃）、操作的意外错误。
- 齿轮上的红点（`data-xpie-attention`）：暂停、搁置、属于其他工作空间的任务、外部改动。齿轮的提示写出原因与条数（`attentionReasons`）；设置页中“外部改动”“属于另一个工作空间”两节的标题前也有红点，暂停与搁置由横条说明。
- 界面标记 `data-xpie-control` 供端到端测试使用，产品构建中也有。同名的只有 `retry`、`discard`（每条任务各一个）；设置页与横条中选择文件夹的按钮分别叫 `change_folder`、`banner_choose_folder`。
- 文案见下文[“界面语言”](#界面语言)。
- 主题：`<html data-theme="light|dark">`，设置为 `system` 时跟随系统并随系统变化。
- 列表用 `ui/dom.ts` 的 `createListRenderer`：内容没变就不重新生成，否则下载进度等频繁的刷新会把用户正要点的按钮换掉。
- 宽布局：边栏宽度除以显示大小后够 900 像素时，`<html>` 上有 `wide` 类，设置页分两栏，素材页与用户页为列表与详情两栏。断点只在 `ui/panel_zoom.ts`；样式写在 `:root.wide` 与 `:root:not(.wide)` 中，代码用 `installPanelZoom` 返回的 `WideLayout`（`matches`、`onChange`），由 `manager.ts` 传给两个页面。
- 显示大小：见[下文](#显示大小)。
- 长文字折行，“开发”页的表格放在 `.scroll-x` 容器里横向滚动，页面本身没有横向滚动条。
- 询问用 `ui/dialog.ts` 的 `askUser`（`<dialog>`，同一时间只有一个，Esc 等于取消），不用 `confirm`、`alert`。
- 打开 `manager.html#debug` 时直接显示“开发”页并全部展开，随后去掉地址中的锚点：内容脚本只认地址恰好是 `manager.html` 的管理页（[messaging.md](messaging.md) §4b）。

只读的边栏（另一个窗口持有写入锁）不能改设置、重试、放弃，也不能更换文件夹（按钮禁用，`host.choose` 返回 `read_only`）：当前工作空间是各窗口共用的记录，写入的窗口更换后其他窗口跟着切换（[workspace.md](workspace.md) §3d）。“重建索引”也禁用：索引是各窗口共用的，由写入的边栏更新。

只读的边栏随写入的边栏更新素材与“等待写入”条数（`BroadcastChannel`，[workspace.md](workspace.md) §3d）；下载进度与重建进度只在写入的边栏显示。

## 界面语言

文案在 `static/_locales/zh_CN/messages.json` 与 `en/messages.json`，两份的键相同，由 `lib/i18n/index.ts` 查找。它们在构建时打进代码：`chrome.i18n.getMessage` 只跟随浏览器，不能在设置中切换。浏览器自己用的只有 manifest 中的名称与简介。`page_bridge` 不显示文字，不引用这个模块。

- **现在的语言**：管理页、内容脚本、Service Worker 各有一份，由入口调用 `setLanguage(resolveLanguage(设置, chrome.i18n.getUILanguage()))`。读到设置之前按 `system`。管理页在每次刷新开头调用；内容脚本在 `query_settings` 的回复有变化时调用；Service Worker 在处理入队、更新图标提示之前按设置缓存调用。模块的初始值是中文，单元测试不用先设置。
- **查文案**：代码中用 `t("键", …)`，HTML 中用 `data-i18n`、`data-i18n-title`。没有这个键时抛出；`panel_state.test.ts` 检查整个 `src/` 有没有缺少或多余的键。设置页“语言 / Language”与“跟随浏览器 / Browser language”两种界面中写法相同，直接写在 `manager.html`。
- **标点**：接在后面的说明用 `colon`、`parens`，几项连在一起用 `joinItems`、`joinClauses`；说明为空时什么都不加。
- **技术细节**：校验、解析给出的具体原因只有中文，显示前经过 `technical`（异常用 `errorDetail`），英文界面中为空，只留外层那句话；浏览器给出的异常原样显示。因此原因可能是空文字，判断有没有出错要看状态或 `null`。也不能靠匹配原因的文字判断情况，用错误类型、代码或单独的字段（例如 `UnsavableError`、`EditResult.code`、素材索引的 `note_error`）。
- **切换时不重新加载边栏**，正在写的备注与标签留在原处。每次刷新都重新生成的文字自然是新的；`createListRenderer` 在语言变了时重新生成；只生成一次的节点用 `ui/text.ts` 的 `live` 登记（`el`、`button` 的文字参数传函数即可），由 `localize` 重写。`<html lang>` 跟着变。
- **已经写好的原因**：编辑没有成功的原因，换语言后改用同一类原因的概括（`reasonText`）；X 页面上由 Service Worker、管理页给出的原因换语言后去掉。队列中搁置任务的原因保持写下时的语言。
- 不随界面语言变化的：工作空间中的文件、`console` 与“开发”页的日志、只在开发与测试构建中有的文字。

## 显示大小

代码：`ui/panel_zoom.ts`，由 `manager.ts` 在挂载各面板之前安装。浏览器的 Ctrl 加 + 只缩放当前网页，焦点在边栏里也一样，所以边栏自己拦下按键、放大界面。

- 按键：Ctrl 或 Cmd、没有 Alt，加 `+`、`=` 放大，`-`、`_` 缩小，`0` 恢复。五档：90、100、110、125、150（%）。认出的按键都 `preventDefault()`，到头时也一样，否则缩放的是 X 页面。在 `window` 的捕获阶段处理，输入框、询问框、大图、首次设置、只读的边栏中都有效。焦点在浏览器画的边栏标题栏上时收不到按键。
- 保存在扩展源 `localStorage` 的 `panel_zoom`，值不在五档中时按 100%；`localStorage` 存满时照常缩放，只是不保留。其他窗口的边栏经 `storage` 事件跟着变。不写工作空间，不进诊断信息，不发给网页。
- 放大：在 `<html>` 上设 CSS `zoom`，同时设变量 `--zoom`。写界面时要注意：
  - `vh`、`vw` 不随 `zoom` 变，一律写成 `calc(100vh / var(--zoom, 1))` 的形式。
  - 媒体查询不看 `zoom`，按宽度的布局用 `wide` 类。
  - `getBoundingClientRect` 是屏幕像素，`scrollTop`、`offsetHeight`、`style.height` 是放大前的像素；混着算时前者要除以 `currentCSSZoom`。这个属性从 Chromium 128 开始有，之前按 1 处理（122–127 没有实测）。

## 更新后的提醒

代码：`messaging/update_notice.ts`（判断与保存）、`ui/update_banner.ts`（边栏的横条）。只说明已经换成了新版本；不联网检查有没有新版本，也不自动打开标签页。

- Service Worker 在 `runtime.onInstalled` 中判断：`reason` 是 `update`、之前的版本号与现在的不同才算。首次安装、同版本重新加载、浏览器自己更新都不算。记在 `kv` 的 `update_notice`：`{version, seen}`；`version` 与现在的版本不同时当作没有。
- 图标：`seen` 为 `false` 时显示绿色圆点“•”，提示写明版本号。与互动的“!”由同一处（`createReminder` 与 `iconState`）判断和显示，“!”优先；底色每次都设。
- 打开边栏就把 `seen` 改为 `true`，再发 `check_reminder` 去掉圆点；还没选文件夹时也一样。
- 横条（`data-xpie-updated`）：版本号、一句话说明（文案 `updateSummary`，每次发布时改）、更新内容的链接（按界面语言指向 GitHub 上的 `CHANGELOG.md` 或 `CHANGELOG_zh.md`）。点“知道了”之前每次打开都显示；首次设置时不显示。边栏获得焦点时重新读一次，另一个窗口里点掉的也会消失。

## 业务模块（`src/lib/`）

| 模块 | 职责 | 详细 |
| --- | --- | --- |
| `workspace/` | 工作空间：授权、写入、待写队列、写入锁、写入异常、设置、外部改动检测；素材的写入、编辑、删除、媒体下载与索引；用户档案与互动日志；测量实验 | [workspace.md](workspace.md)、[materials.md](materials.md)、[users.md](users.md) |
| `x/` | X 数据解析（纯函数，不发请求）：从 URL 识别 GraphQL operation；从响应中解析帖子与用户的最小字段；从写操作的请求与响应解析互动记录；从网址认出主页与帖子的作者（`profile_url.ts`）；关注列表与关系复查的响应 | [x.md](x.md) |
| `x_api/` | 主动请求 X 接口：管理页的同步流程，内容脚本的执行方；管理页选目标标签页（`target_tab.ts`：本窗口的活动 x.com 标签页） | [x_api.md](x_api.md) |
| `intercept/` | page_bridge 的 fetch / XHR 包装：只观察，不修改、不阻断、不重发；查找 X 网页自己生成 transaction-id 的函数；只在 page_bridge 中使用 | [intercept.md](intercept.md) |
| `messaging/` | page_bridge 与内容脚本的消息约定、握手；内容脚本 → 扩展的业务请求与校验；管理页消息的来源校验（`manager_sender.ts`）；查询显示标记（`mark_requests.ts`）；互动记录（`interaction_requests.ts`）；图标标记（`reminder.ts`）；更新后的提醒（`update_notice.ts`）；各窗口边栏之间的通知（`panel_channel.ts`） | [messaging.md](messaging.md) |
| `store/` | 被动拦截结果的内存缓存与统计（`capture_cache.ts`，调试）；帖子缓存（`post_cache.ts`）与内容脚本内存中的最近帖子（`recent_posts.ts`）；用户缓存（`user_cache.ts`）；关注列表同步的结果（`social_cache.ts`）；扩展源 IndexedDB 的薄封装（`idb.ts`：目录句柄、待写队列、文件修改时间记录、帖子缓存、用户缓存、素材索引） | 下文、[workspace.md](workspace.md)、[materials.md](materials.md) |
| `diagnostics/` | 诊断信息：事件、计数与报告；开发构建中导出调试数据（`debug_export.ts`） | [diagnostics.md](diagnostics.md)、下文 |
| `i18n/` | 界面语言的判断、文案查找、标点与技术细节的写法，见[“界面语言”](#界面语言) |
| `ui/` | 界面：管理页（见上文）；帖子上的“存素材”与下载按钮、XPie 标识、网页使用的设置；只在开发与测试构建中有的调试界面 | 管理页：`shell.ts`、`panel_state.ts`、`manager_host.ts`（创建 `host`、选择文件夹、监听队列与焦点）、`setup_page.ts`、`settings_page.ts`、`setting_controls.ts`、`panel_zoom.ts`、`material_panel.ts`、`material_browser.ts`、`material_list.ts`、`material_detail.ts`、`material_query.ts`、`users_panel.ts`、`user_detail.ts`、`people.ts`、`profile_watch.ts`、`note_editor.ts`、`note_saver.ts`、`media_urls.ts`、`dialog.ts`、`dom.ts`、`text.ts`；网页：`post_buttons.ts`、`page_settings.ts`；调试：`dev_page.ts`、`dev_page.html`、`dev_content.ts`、`capture_view.ts`、`social_view.ts`、`seen_list.ts`、`debug_write_button.ts`；`test_hooks.ts`（测试构建的入口，见 [operations.md](../operations.md) §6） |


### store/capture_cache.ts

只在开发与测试构建中有。数据只在管理页内存中，关闭管理页即清空。帖子按 `id`、用户按 `rest_id` 去重，后到的覆盖先到的；各最多 5000 条，超出时淘汰最久未更新的。同时按 operation 统计响应数、无法识别数及最近的原因、HTTP ≥ 400 的次数、最大响应字符数、帖子数与用户数、条目帖子数、非条目帖子数、广告条目数，以及剔除的媒体数和按主机的次数（主机最多记 50 个）；`missingFields` 统计缺少各字段的条数，用来发现 X 的数据结构变了。原始样本保留哪些见 [messaging.md](messaging.md#report_sample)（`shouldKeepSample`）。管理页的样本列表显示每个样本的内容类型。写操作：互动记录按 `record_id` 去重，最多 5000 条；按 operation 统计响应数、成功数、未确认数及最近的原因、新记录数、重复数。

### diagnostics/debug_export.ts

只在开发与测试构建中有。管理页的“导出调试数据”按钮通过 `<a download>` 让浏览器下载一个 JSON 文件 `xpie_debug_YYYYMMDD_HHMMSS.json`，不需要 `downloads` 权限。内容：格式与版本、导出时间、扩展版本、User-Agent、网页请求过的 operation 名称与次数（`seen_operations`，含未采集的）、统计、缺失字段、原始样本（能解析为 JSON 的以对象保存，每个样本带 `kinds`：它包含的内容类型；写操作的样本带 `outcome`：成功或未确认）、写操作统计与互动记录（`action_stats`、`actions`）、缓存的帖子与用户。关注列表：每次同步的结果（`social_runs`，含用户，按接口返回顺序）、关系复查（`social_lookups`）、每种通道每种列表最前几页的原始响应（`social_samples`，页数见 [x_api.md](x_api.md#管理页上的操作)）、网页自己加载的列表页摘要（`social_passive`：operation、HTTP 状态、是否是自己的列表、是否第一页、人数、是否有下一页，不含用户；原文在 `samples` 中）。文件里没有请求头、请求体、Cookie 或 Bearer token：它们只用于发请求，不保存。文件含真实账号数据，不提交到仓库，脱敏后才能制作 fixtures。给用户用的诊断信息是另一份报告，不含这些内容（[diagnostics.md](diagnostics.md)）。

## 测试辅助（`tests/helpers/`）

| 文件 | 用途 |
| --- | --- |
| `chrome_mock.ts` | `chrome.runtime` / `tabs` / `windows` 的最小模拟，记录调用 |
| `fake_document.ts` | 最小 Document：生成节点用，设 `innerHTML` 会抛出 |
| `memory_fs.ts` | File System Access API 的内存实现（`createWritable` 关闭时整体替换、`NotFoundError`；写入可以是文本或字节，字节写入的文件在 `bytes` 中），供 `lib/workspace/` 的单元测试 |
| `fake_window.ts` | 最小 window：`postMessage` 异步派发，用于测试 page_bridge 与内容脚本的握手 |
| `playwright_extension.ts` | 端到端测试：`launchWithExtension()` 加载测试构建 `dist_test/`；`routeX(context, routes, media?)` 回放 x.com（按路径）与 `pbs.twimg.com`、`video.twimg.com`（按“主机 + 路径”），其他主机一律中止 |
