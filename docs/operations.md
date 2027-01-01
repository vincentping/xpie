# 操作手册

写怎么装、怎么构建、怎么加载、怎么跑测试，具体到命令；原理见 [模块文档](modules/README.md)。命令都在仓库根目录执行。

## 1. 环境要求

| 项目 | 要求 |
| --- | --- |
| Node | ≥ 24；仓库根目录 `.nvmrc` 写的是 `24` |
| npm | 随 Node 24 安装的版本（11.x） |
| 浏览器 | Chrome / Edge 122 或更新（依据见 §3）；端到端测试用 Playwright 自带的 Chromium |
| 系统 | 开发在 WSL2（Linux）上进行 |

## 2. 安装

### Node 24（用 nvm）

```bash
source ~/.nvm/nvm.sh
nvm install 24
cd <仓库目录>
nvm use            # 读 .nvmrc，切换到 Node 24
node -v            # 应为 v24.x
```

`nvm use` 只对当前终端有效。不想每次切换，可以执行 `nvm alias default 24`，但这样会影响本机其他项目。

### 依赖

```bash
npm ci             # 按 package-lock.json 安装开发依赖；运行时依赖为零
```

npm 11 会提示 `esbuild` 的 postinstall 没有执行（`allowScripts`）。不用处理：esbuild 的二进制来自平台包 `@esbuild/linux-x64`，`npx esbuild --version` 能输出版本号就说明可用。

开发依赖只有五个：`esbuild`、`typescript`、`@types/chrome`、`@types/node`、`@playwright/test`。依赖尽量少，运行时依赖为零。

### 端到端测试用的浏览器

```bash
npx playwright install chromium            # 下载 Chromium 到 ~/.cache/ms-playwright
sudo npx playwright install-deps chromium  # 只需一次：安装 Chromium 依赖的系统库
```

## 3. 构建与开发模式

| 命令 | 作用 |
| --- | --- |
| `npm run build` | **产品构建**（没有调试功能）：清空 `dist/`，把 `static/` 原样复制过去，用 esbuild 把 `src/entries/*.ts` 各打成一个文件，并去掉不会执行的分支（`minifySyntax`，不改名字）。`package.json` 与 `manifest.json` 版本号不一致时直接报错 |
| `npm run build:dev` | **开发构建**，也输出到 `dist/`（目录不变，扩展 ID 不变）：另有调试按钮、边栏的“开发”部分、关注同步、`_poc/` 日志。需要看原始响应、导出调试数据时用它 |
| `npm run watch` | 开发构建，然后持续监视：`src/` 改动自动重新打包，`static/` 改动自动重新复制。产物带内联 sourcemap |
| `npm run package` | 产品构建，再打成 `release/xpie_<版本号>.zip`（不入库），见 §6a |
| `npm run typecheck` | `tsc --noEmit`，检查 `src/`、`tests/` 与 `playwright.config.ts` |
| `node build.mjs --test` | 测试构建，输出到 `dist_test/`（不入库）：`__XPIE_TEST__` 与 `__XPIE_DEV__` 都为 `true`，管理页有 `globalThis.xpieTest`，网页按钮的 Shadow DOM 为 open。只给端到端测试用，不要加载到日常浏览器 |

版本号同时写在 `package.json` 与 `static/manifest.json`，两处一起改。

**最低 Chrome 版本**是 122，写在 `static/manifest.json` 的 `minimum_chrome_version`，`build.mjs` 的 `target` 与它一致，两处一起改。依据（2026-12-23 查证）：

| 用到的 | 从哪个版本起 | 出处 |
| --- | --- | --- |
| 记住文件夹授权，重启后不用重选 | **122** | [Chrome 文档](https://developer.chrome.com/blog/persistent-permissions-for-the-file-system-access-api) |
| `AbortSignal.any` | 116 | [MDN 兼容性数据](https://github.com/mdn/browser-compat-data/blob/main/api/AbortSignal.json) |
| `sidePanel`、`setPanelBehavior` | 114 | [Chrome 文档](https://developer.chrome.com/docs/extensions/reference/api/sidePanel)、[MDN 兼容性数据](https://github.com/mdn/browser-compat-data/blob/main/webextensions/api/sidePanel.json) |
| manifest 中 `content_scripts` 的 `"world": "MAIN"` | 111 | [MDN 兼容性数据](https://github.com/mdn/browser-compat-data/blob/main/webextensions/manifest/content_scripts.json) |

浏览器低于这个版本时，商店不提供安装；已安装的收不到更新，也没有提示（[Chrome 文档](https://developer.chrome.com/docs/extensions/reference/manifest/minimum-chrome-version)）。

## 4. 在 Chrome 中加载未打包扩展

1. 先构建：`npm run build`；要用调试功能时改用 `npm run build:dev`。两者都输出到 `dist/`，重新加载扩展即可切换。`npm test` 会做一次产品构建，之后要再执行一次 `build:dev`。
2. 打开 `chrome://extensions`，打开右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”，选择 `dist/` 目录。Windows 上的 Chrome 可以直接选 WSL 路径 `\\wsl.localhost\<发行版名>\<仓库路径>\dist`，不需要复制到 Windows 盘。
4. 点击工具栏上的 XPie 图标，在当前窗口的边栏中打开管理页 `manager.html`。第一次打开显示首次设置，选好文件夹后自动进入素材页。开发构建右侧多一个“开发”页签，下文的调试按钮都在里面。管理页只在边栏中显示，没有“在新标签页中打开”，也没有改变图标行为的开关。也可以从 Chrome 右上角的边栏按钮里选 “XPie（X派）”。
   - 需要大视图时，拖动边栏左侧的边线把边栏拉宽（最宽约占窗口三分之二）；放大前的宽度够 900 像素时（100% 时就是 900，150% 时要 1350）管理页换成两栏，x.com 被挤窄后显示为单栏布局，仍能浏览。
   - 每个窗口可以各开一个边栏；只有一个持写入锁写入，其余只读。
   - 管理页给 x.com 发的指令（关注同步、自动滚动）只发往边栏所在窗口当前显示的 x.com 标签页；当前标签页不是 x.com 时会提示。
5. 改代码并重新构建后，在 `chrome://extensions` 点 XPie 卡片上的刷新按钮，再刷新 x.com 页面。

## 5. 用开发构建调试与自查

自动化测试覆盖不到的（X 的真实页面、系统的文件夹选择框、授权提示）要在浏览器里手动看。下面的“开发”页签、调试按钮、导出调试数据和 `_poc/` 日志只在开发构建中有（`npm run build:dev`）。用新建的空文件夹作工作空间，不要用存着自己素材的。

### 导出调试数据

1. 先打开边栏，再打开、滚动要看的 x.com 页面：边栏没打开期间的上报不保留。
2. 在“开发”页点“导出调试数据”，得到 `xpie_debug_<日期>_<时间>.json`，内容见[模块文档](modules/README.md#diagnosticsdebug_exportts)。文件含真实账号数据，不要提交到仓库，也不要发给别人。

`seen_operations` 只含扩展能识别的 GraphQL 请求。要录新 operation 的响应，先把它加进 `lib/x/timeline.ts` 的 `CAPTURED_OPERATIONS`：不在清单里的只计次数，导出中没有响应。要确认 X 的请求路径格式有没有变，看浏览器开发者工具的 Network 面板；`performance.getEntriesByType("resource")` 在 x.com 上返回 0 条，不能用。

### 工作空间

1. 在边栏的首次设置中点“选择文件夹”选中测试用的空文件夹（已经选过时在设置页点“更换文件夹”）。
2. 在 x.com 页面左下角点“XPie 调试：写测试快照”，旁边显示“排队中 / 已保存”。Shift+点击：同一任务投递两次；Ctrl+点击：两个不同任务在同一秒开始，第二份快照文件名带 `_2`；Alt+点击：连发 250 个任务（容量上限）。
3. 检查快照：`node tests/contract/snapshot_validator.ts <工作空间>/social/<account_id>/snapshots/followers/*.jsonl`（`*` 同时匹配带序号的文件）。
4. 测量结果在工作空间的 `_poc/` 下（见 [modules/workspace.md](modules/workspace.md) §5）。
5. 两个窗口的写入锁：每个窗口各点一次工具栏图标，各开一个边栏；只有一个持锁写入，另一个只读，关闭持锁的边栏后另一个接手。

### 素材

模块说明见 [modules/materials.md](modules/materials.md)。每种情况下按钮的文字、提示、状态文字与点击结果，见 [materials.md §6](modules/materials.md#6-xcom-上的按钮uipost_buttonsts)；下载大小的上限见 [§4](modules/materials.md#4-媒体下载)。每一步都对照按钮、提示与状态文字，再看写进工作空间的文件。

| 做什么 | 检查什么 |
| --- | --- |
| 看首页、详情页上的帖子，含纯媒体帖子与引用了带媒体帖子的 | 该有按钮的都有；引用卡片下有自己的一组 |
| 存一条带图片、GIF 的，再存一条带视频的 | 图片、GIF 自动下载，视频没有下载，出现下载按钮；有译文的写进了 `note.json` |
| 点下载按钮 | 媒体文件完整，下载完按钮消失 |
| 对存过的再点一次主按钮 | 都不缺时文件的修改时间不变 |
| 刷新页面 | 已存的按钮，以及“译”“注”标记仍在（由 `query_marks` 查出） |
| 在列表中存一篇长文 → 打开它 → 存全文 → 不刷新，回到列表 | 每一步的按钮与提示；`article.md` 与插图；长文中嵌入的帖子没有按钮 |
| 打开一串还没有全部显示的串推，在第一条旁边存整串 → 点串尾的“显示回复” → 补全 | 条数与次序同网页一致；补全前后的按钮、提示与“可能不完整” |

自带的译文与点击得到的译文，取决于 X 的语言设置：

- 点击得到的：X 的显示语言须是简体中文、繁体中文或英文（译文的目标语言跟着显示语言）。在帖子详情页点 X 的翻译按钮，译文出来后再点“存素材”。
- 自带的：X 的“应用和帖子语言”中勾选了英语时，英语帖不会自带译文。X 要求至少留一种语言，所以先勾简体中文再去掉英语；显示语言可能跟着变，改回时两项都要核对。改完可能要过几分钟译文才出现。帖子正文已经显示为中文的，就是自带译文的。

边栏“开发”页的“素材调试”：

| 按钮 | 作用 |
| --- | --- |
| 重建素材索引 | 从工作空间重新扫描 `materials/x/`，日志写条数与耗时 |
| 清空素材索引 | 删除 IndexedDB 中的索引（模拟浏览器数据丢失），之后点“重建素材索引” |
| 清空帖子缓存 | 删除 Service Worker 的帖子缓存；没刷新的页面上存素材会提示刷新 |
| 重试失败的媒体 | 把 `failed` 的媒体改回待下载并重新下载 |

“工作空间调试”里的“落盘后暂停确认”同样作用于收藏。

检查写下的文件：

- 日志：`<工作空间>/_poc/events.jsonl`（事件名见 [modules/materials.md](modules/materials.md) §5）。`task_received` 的 `queued_at` 到 `material_saved` 的 `at` 是排队到落盘的耗时；`media_downloaded` 带字节与耗时；`index_rebuilt` 带条数与耗时。
- 素材格式：执行 `node tests/contract/material_validator.ts <工作空间>/materials/x/*`（媒体文件按工作空间根目录核对）。
- 媒体：`<工作空间>/media/images|gifs|videos/<YYYY-MM>/`；可用 `ffprobe` 检查视频是否完整（如已安装）。

### 用户页

产品构建就能看。在日常使用中核对，不为测试去点赞或回复。模块说明见 [modules/users.md](modules/users.md)。

1. 重新加载扩展，刷新 x.com 页面，打开边栏的“用户”页。
2. 连续打开几个人的主页与帖子：直接显示这个人（帖子是作者，回复是写回复的人）的标签与备注、互动记录、存过的帖子，每次都是对的人；没有的写明“没有互动记录”“没有存过他的帖子”。回到首页后显示名单。
3. 加标签与备注，关掉边栏再打开，还在。备注写到一半点进别人的帖子，再回来，写的内容还在。
4. 点“全部用户”或搜索，显示名单；从名单点开一个人，X 上换人时不变，点“返回”后跟上现在的人。
5. 平时点赞、回复各一条之后，在“互动过的”中点开对方：类型、时间、自己写的正文、原帖开头正确（长文是标题），能打开原帖；取消点赞后那一条不再显示。加书签同样记一条，不会存素材；取消后不再显示。
6. 文件：`<工作空间>/contacts/<用户 ID>.json`、`<工作空间>/interactions/<YYYY-MM>.jsonl`，格式见工作空间的 `README.md`。

## 6. 测试

| 命令 | 内容 |
| --- | --- |
| `npm test` | 产品构建 → 类型检查 → `node --test` 运行 `src/**/*.test.ts` 与 `tests/**/*.test.ts`（单元、解析回归、契约、验收测试） |
| `npm run e2e` | 测试构建（`dist_test/`）→ Playwright 运行 `tests/e2e/`（无头 Chromium 加载 `dist_test/`，x.com、`pbs.twimg.com`、`video.twimg.com` 由 `routeX` 回放，不访问任何真实网站）。浏览器语言固定为中文，不跟随本机；英文界面的用例自己指定 |

常用变体：

```bash
# 端到端测试并行跑（每条用例各开一个浏览器）；与 npm test 用不同的输出目录，可以同时跑
node build.mjs --test && npx playwright test --fully-parallel --workers=4
node --test src/lib/messaging/requests.test.ts   # 只跑一个测试文件（先 npm run build，验收测试才需要 dist/）
npx playwright test --repeat-each=10            # 端到端测试重复跑，检查稳定性
npx playwright test --headed                    # 显示浏览器窗口（WSL 需要 WSLg）
```

测试构建的入口（管理页的 `globalThis.xpieTest`，`src/lib/ui/test_hooks.ts`）：`useOpfsWorkspace(name)` 用 OPFS 下的子目录作工作空间（走“选择文件夹”之后的同一流程）、`setPauseBeforeAck(on)`、`readFile(path)`、`fileSize(path)`、`wipeExtensionData()`（删除扩展源的全部 IndexedDB，不碰 OPFS）、`materialCount()`、`queueLength()`。源码中用 `typeof __XPIE_TEST__ !== "undefined" && __XPIE_TEST__` 判断（`node --test` 直接跑源码时没有这个常量）；产品构建中这些代码被去掉，`tests/acceptance/test_build_isolation.test.ts` 检查。

测试文件由 Node 直接运行（类型剥离），相对导入必须写 `.ts` 后缀，不能用 `enum`、`namespace`、参数属性等需要编译的语法（tsconfig 的 `erasableSyntaxOnly` 会报错）。

## 6a. 发布

只从已提交、工作区干净的代码打包。

1. **改版本号**：`package.json` 与 `static/manifest.json` 一起改；`package-lock.json` 用 `npm install --package-lock-only` 更新。修复加 y，新功能加 x。
2. **写更新说明**：`CHANGELOG.md` 与 `CHANGELOG_zh.md` 写这一版的变化；给用户看的更新说明另写，贴在发布页上。两种语言文案中的 `updateSummary` 改成这一版的一句话说明：更新后显示在边栏顶部。
   用户看得到的功能有增减时，逐份核对下表；它们的读者不同，各写各的，但说法要一致。表中的文档都有英文与中文（文件名加 `_zh`）两份，要一起改。

   | 材料 | 写到什么程度 |
   | --- | --- |
   | `CHANGELOG.md` | 一句话，给开发看 |
   | 发布页上的更新说明 | 一句话，给用户看 |
   | `docs/trial_guide.md` | 怎样用；不能用时怎么办；已知问题（解决后移除） |
   | `docs/privacy_policy.md` | 只在读取、保存或显示的数据有变化时改 |
   | `contracts/workspace/README.md` 与工作空间 `README.md` 模板 | 只在文件格式有变化时改 |
3. **检查并提交**：`npm test`、`npm run e2e` 全部通过，没有 TODO 与跳过；提交。
4. **打包**：`npm run package`。输出 zip 的路径、文件数与 SHA-256。
5. **核对**：记下提交号与 SHA-256。同一份代码再打一次，SHA-256 应相同；拿到别人手里的包时用 `sha256sum <文件>` 对照（Windows 用 `certutil -hashfile <文件> SHA256`）。把 zip 解压到新文件夹，在 `chrome://extensions` 加载，能打开边栏。
6. **打 tag**：决定发出后，在打包用的那个提交上 `git tag v<版本号>`，并推送这个 tag。

`package.mjs` 只打包现有的 `dist/`，不构建；`dist/` 是开发构建或带 source map 时报错。zip 用 `node:zlib` 写，文件排序、时间固定，所以相同的 `dist/` 得到逐字节相同的包。`node package.mjs --out <目录>` 可以换输出目录。

## 7. 排查

| 现象 | 处理 |
| --- | --- |
| `npm test` 报语法错误或找不到模块 | 检查 `node -v` 是否为 24；不是就执行 `nvm use` |
| Playwright 报找不到浏览器 | `npx playwright install chromium` |
| Playwright 启动 Chromium 时报缺少 `.so` 系统库 | `sudo npx playwright install-deps chromium` |
| 提示“还没有选择文件夹：先点 XPie 图标选择文件夹” | 打开边栏，在首次设置中选择文件夹 |
| 一直“排队中” | 边栏中的管理页没打开，或没授权、没拿到写入锁（看边栏顶部的横条）；队列在管理页打开或获得焦点时落盘 |
| 按钮旁显示“没有写入，请在边栏中处理” | 点边栏顶部的“有 N 条没有保存”，每条有原因与文件路径。看过文件后点“重试”：按文件现状继续，只补缺少的部分；不需要就点“放弃” |
| 边栏显示“写入暂停” | 按原因处理：恢复授权、把文件夹移回原处或重新选择、腾出磁盘空间，再点横条上的“重试”（切回边栏时也会自动检查） |
| 找不到调试按钮或边栏的“开发”页签 | 加载的是产品构建：执行 `npm run build:dev` 后重新加载扩展 |
| 点“存素材”提示“缓存中没有这条帖子：请刷新页面后再存” | 帖子缓存里没有（扩展重新加载过、清空过帖子缓存，或页面在扩展加载前打开）：刷新 x.com 页面 |
| 打开长文后仍是“已存摘要”，没有变成“存全文” | 带全文的响应没有被解析到：刷新长文页面。长文超过上限（[契约 §4.2](../contracts/workspace/README_zh.md)）时只能存摘要，刷新也不变。在另一个标签页存了全文的，原来的标签页也要刷新才更新 |
| `/article/` 页面没有按钮 | 还没有解析到这篇长文：刷新页面。长文中嵌入的帖子没有按钮，属于正常情况；要存的话点开那条帖子 |
| 素材显示“长文的正文不在了” | `article.md` 被移走或删除。放回原处后重建索引；扩展不重建它，再存一次也不会 |
| 帖子上没有按钮 | 部分广告没有，属于正常情况；X 改版后认不出帖子 ID 或操作栏时也没有。引用卡片下没有：主帖还没被解析到，或被引用的帖子不带媒体。规则见 [materials.md §6](modules/materials.md#6-xcom-上的按钮uipost_buttonsts) |
| 存过的帖子不显示“已存素材”，或视频没下载却没有“下载视频” | “显示标记”关闭时，刷新后都不显示，属于正常情况。回显读的是素材索引：边栏要至少打开过一次、拿到写入锁并重建过索引；刷新 x.com 页面后重新查询 |
| 点“存素材”后马上提示不能保存及原因 | 帖子数据不全（如缺发帖时间、媒体主机不在列表内）：没有排队，也没有写任何文件。刷新页面后再试一次 |
| 提示“等待写入的已满 N 条，请打开边栏处理” | 当前文件夹等待写入的满了：打开边栏，等它写完；有搁置的先处理 |
| 工具栏图标上有绿色圆点 | 刚更新到新版本，打开边栏就消失；边栏顶部的说明点“知道了”后不再出现 |
| 工具栏图标上有“!” | 鼠标停在图标上看说明。“互动快积满了”：打开边栏，写完后消失；“有互动没有记录”：打开边栏，看过横条后点“知道了” |
| 重新打开边栏后，某条素材的备注显示“没有保存” | 上次没写进文件的草稿，而文件后来被改过：点“载入文件里的内容”用文件里的；要用自己写的，先复制再载入、粘贴 |
| 换成备份后重建了索引 | 正常：备份是另一个文件夹，原来的修改时间记录与索引不能用 |
| 边栏或下载报 `Content Security Policy` 错误 | `static/manifest.json` 的 `content_security_policy` 只允许连接两个媒体主机，这是有意的限制 |
| 媒体一直“待下载” | 边栏关闭时下载中止；重新打开边栏后继续。队列暂停时（边栏顶部有原因）也不下载。仍不行时用开发构建看 `_poc/events.jsonl` 中的 `media_failed`，或点“重试失败的媒体” |
| 存素材后没有译文 | X 没有给这条帖子中文或英文译文，属于正常情况。英语帖都没有时，看 X 的“应用和帖子语言”是否勾选了英语。X 的显示语言是中文或英文时，也可以在帖子详情页先点 X 自己的翻译按钮（首页没有），译文出来后再点“存素材”；存过的再点一次“已存素材”就会补上。已知问题：点过翻译仍可能没有保存（见过一条日语帖，原因未查明） |
| 选文件夹时或横条上提示“这是开发期的工作空间，请选择一个新的文件夹” | 开发期间建的工作空间是版本 0，不再打开，也不迁移；里面的文件没有改动。选一个新建的空文件夹 |
| 帖子上没有某个按钮，或没有“已存素材”等标记 | 看设置页“X 页面”中的开关；改过后回到 X 页面或刷新才生效 |
| 设置项是灰的，改不了 | 另一个窗口的边栏正在写入，或写入暂停：看边栏顶部的横条 |
| 关注同步提示“当前窗口的活动标签页不是 x.com” | 在边栏所在窗口切换到 x.com 标签页再点；指令不跨窗口发送 |
| 管理页没有显示 operation | 管理页要先打开（未打开期间的上报不保留）；在 x.com 页面的开发者工具 Console 中检查是否有报错 |
| “正在看的人”一直是“正在读取” | 选好文件夹之前打开的主页或帖子，或 X 没有重新加载这个人的资料：刷新 x.com 页面 |
| 点赞、回复、加书签后没有互动记录 | 看设置页“记录我的互动”是否打开；重新加载扩展后要刷新 x.com 页面；边栏关着时先排队，打开后才写入；对方不明的记录只在文件里，不在“用户”页显示 |
| “用户”页提示有无法识别的内容 | 按写出的路径看那个文件：档案被改坏时修好或移走；日志中认不出的行不影响其他行 |
| 构建报“版本号不一致” | 让 `package.json` 与 `static/manifest.json` 的 `version` 相同 |
