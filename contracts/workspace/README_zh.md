# 工作空间契约

[English](README.md) | 简体中文

改契约时两个版本一起改。

状态：`schema_version` 1（2026-12-22 定稿）。

| 部分 | 状态 |
| --- | --- |
| `workspace.json`、`materials/`、`media/`、`contacts/`、`interactions/`、根目录 `README.md`（§1–§4a、§5a、§6、§7） | 已定稿：变更按 §8 的规则 |
| `published/`、`social/`（§5） | 草案：产品还不写入，可以直接修改；随对应功能定稿 |

本文件是规范的权威说明；扩展中的校验函数与工作空间内 `README.md` 的模板必须与之一致，由契约测试检查。

## 1. 归属与格式

工作空间是用户为 XPie 选定的一个专用文件夹，**整个文件夹只由扩展写入**。用户在扩展界面中写的备注也由扩展写入。用户和其他工具可以读取，但不应修改；扩展不读取、不管理这个文件夹以外的任何东西。

- 原始记录（快照、事件、互动日志、发布记录）为 JSONL，只追加。JSONL 文件为 UTF-8、无 BOM；每条记录一行，以 LF 结尾（包括最后一行），不用 CRLF，不留空行。
- 除快照文件外，每条 JSONL 记录带 `record_id`：这条记录的身份，每条各自一个。它在重放时必须不变：或在写入任务创建时随记录内容一起生成，或由记录的自然键确定性派生，由各记录类型的字段级定义规定。追加前检查目标文件中是否已有该 `record_id`；读取时也按它去重。
- 写入任务的 `task_id` 只用于消息重试与队列恢复，不写进工作空间。
- 实体（素材、用户档案）为 JSON，整体原子替换。
- 媒体为原始文件格式。
- 搜索索引与缓存在 IndexedDB，不在工作空间内，可从工作空间完整重建。
- 文件夹根目录有一份扩展写入的 `README.md`，说明目录结构与文件格式，供用户和任何工具阅读。
- 用户设置存在 `workspace.json`，不存浏览器存储；换电脑时设置随文件夹迁移。边栏的显示大小取决于屏幕，不算设置，只存在浏览器中。
- `workspace.json` 的 `workspace_id` 在初始化时生成、之后不变；写入锁与待写队列以它识别工作空间。
- 同一工作空间同一时间只在一台电脑的一个浏览器配置中使用；不支持经云盘在多台电脑上同时写入。
- 用户选择的文件夹已有 `workspace.json` 时，识别为已有工作空间：检查 `schema_version`（按 §8 决定打开、拒绝或迁移），从文件重建索引，不重新初始化。
- 初始化先写 `README.md`，最后写 `workspace.json`；中断时可能留下 0 字节的这两个文件。文件夹里只有 `README.md`、0 字节的 `workspace.json` 和 `*.crswap` 时，当作没有初始化完，继续初始化（0 字节的 `README.md` 重新写入，有内容的保留）。还有其他内容时，0 字节的 `workspace.json` 按无法识别处理：不初始化、不覆盖。

### 1.1 `workspace.json`

由契约测试 `tests/contract/settings_format.test.ts` 检查。两空格缩进的 JSON 对象，末尾一个 LF。`schema_version`、`workspace_id` 必有；`settings` 是对象，其中每个字段都可以没有。

| `settings` 字段 | 取值 | 默认 | 含义 |
| --- | --- | --- | --- |
| `auto_download_video` | 布尔值 | `false` | 收藏时自动下载视频 |
| `video_quality` | `highest` \| `balanced` | `highest` | 下载视频的画质：码率最高的；或码率不超过 2 500 000 的里面最高的，没有就取最低的 |
| `gif_auto_limit_mb` | 1–100 的整数 | `10` | 收藏时自动下载 GIF 的大小上限（MB） |
| `show_save_button`、`show_marks` | 布尔值 | `true` | X 页面上显示的按钮（“存素材”与下载）、标记；以前的 `show_download_button` 已删去，按不认识的字段处理 |
| `record_interactions` | 布尔值 | `true` | 记录用户自己的点赞、回复、转发、引用、加书签；关闭后不再记录，已有的保留 |
| `theme` | `system` \| `light` \| `dark` | `system` | 边栏的浅色、深色 |
| `language` | `system` \| `zh_CN` \| `en` | `system` | 界面语言。`system`：浏览器的界面语言是中文（含繁体）时用简体中文，其他都用英文 |

- 缺少或不合规的字段按默认值处理，不影响其他字段，也不因此改写文件；用户修改设置时才写。
- 写入时只改用户修改的字段，不认识的字段原样保留。
- 新增设置先改本表；新增带默认值的设置是兼容变更（§8）。

## 2. 目录结构

```text
XPie-Workspace/
├── README.md                        # 扩展按模板写入：目录结构与文件格式说明
├── workspace.json                   # schema_version、workspace_id、设置
├── materials/x/{post_id}/
│   ├── meta.json                    # 原文、作者 rest_id、链接、时间、媒体清单与全部码率、媒体文件路径、来源
│   ├── article.md                   # 只有长文才有：标题、作者、原文链接与正文（§4.2）
│   └── note.json                    # 译文（含来源）、标签、个人备注
├── media/                           # 素材的媒体原件，按类型与保存月份存放
│   ├── images/YYYY-MM/              #   YYYYMMDD_{handle}_{post_id}_{序号}.jpg|png|webp
│   ├── gifs/YYYY-MM/                #   YYYYMMDD_{handle}_{post_id}_{序号}.mp4
│   └── videos/YYYY-MM/              #   YYYYMMDD_{handle}_{post_id}_{序号}.mp4
├── contacts/{rest_id}.json          # 仅为加过备注或标签的用户创建
├── published/{account_id}/YYYY-MM.jsonl   # 用户在 X 上发布的帖子（扩展拦截得到）
├── interactions/YYYY-MM.jsonl       # 用户自己的点赞、回复、转发、引用、加书签
└── social/{account_id}/
    ├── snapshots/followers/{时间}.jsonl
    ├── snapshots/following/{时间}.jsonl
    ├── events/YYYY-MM.jsonl
    ├── checks/YYYY-MM.jsonl
    ├── users.jsonl
    └── state.json
```

`{account_id}` 是登录账号的 `rest_id`，多账号互不干扰。文件名中的时间用 UTC，格式 `YYYY-MM-DDTHH-mm-ssZ`（冒号不能用于 Windows 文件名）；快照文件名的时间取首行的 `started`，精确到秒；同一目录中已有同名文件时，在时间后加序号 `_2`、`_3`……（如 `2026-12-19T08-00-00Z_2.jsonl`），`started` 不改。

## 3. 标识符

- 用户以 `rest_id` 为主键；handle 作为属性，变化时记 `renamed` 事件。
- 帖子以 post ID 为主键。
- 所有时间字段为 ISO 8601 UTC 字符串。

## 4. 素材

- `meta.json`：从 X 获取的事实，收藏后除补充媒体下载状态、把长文的摘要补成全文（§4.2）、补上原来没有的 `links` 与 `quoted`（§4.3）、补全整串（§4.4）外不再改变。至少包含：
  - `post_id`、`url`（原帖链接）；
  - `posted_at`（发帖时间）、`saved_at`（保存时间），两者分开；
  - `author`：`rest_id`，以及保存当时的 `handle` 与 `name`（之后改名不回写）；
  - 原文、语言、媒体清单与全部码率、`source`（数据通道）。
- **保存顺序与完整性**：
  - 首次保存：先写 `note.json`（本次附带的用户内容；没有则不写），长文再写 `article.md`（§4.2），**最后写 `meta.json`**。在 X 网页上收藏时只会附带译文；备注、标签只在管理页编辑，之后单独写入 `note.json`。`meta.json` 是提交标记：它存在，这次保存就是完整的，界面显示“已保存”。
  - 素材目录中只有 `note.json`、没有 `meta.json`：一次中断的保存。重建索引时列为“未完成的保存”并提示用户；不当作素材，不自动删除。
  - 之后逐个下载媒体，`meta.json` 记录每个媒体的下载状态；下载进度单独显示。媒体文件原子写入，存在即完整；状态与文件不一致时以文件为准，并在下一次写入时更正。
  - “素材已保存”与“媒体是否齐全”分开判断；媒体未齐的素材在索引与界面中标出，不当作完整素材。
  - 重放同一任务的结果与执行一次相同：补写尚未写入的内容，不覆盖之后的修改（写入任务按顺序执行）。
  - 再次收藏同一帖子时，只补缺失的媒体；不覆盖已有的 `note.json` 和已下载的媒体。
  - `note.json` 的合并规则见下方“字段级定义”。
- 保存的版本即为存档：原帖之后被编辑或删除，扩展不检测、不更新；用户可凭 `url` 自行比对。
- `note.json`：用户通过扩展添加的内容。译文来自 X，注明来源与时间；不覆盖原文。

### 4.1 字段级定义

由契约测试 `tests/contract/material_*.test.ts` 检查；校验器 `material_validator.ts` 可直接检查一个素材目录。新增字段先改本节。

两个文件都是两空格缩进的 JSON 对象，UTF-8、无 BOM、只用 LF、末尾一个 LF。除注明“可选”的以外，每个对象的字段**全部必有**；扩展新建文件时只写本节列出的字段。以后的版本可能新增可选字段，读取与改写时遇到不认识的字段按 §8 处理。

示例 `meta.json`：

```json
{
  "post_id": "1870000000000000001",
  "url": "https://x.com/i/status/1870000000000000001",
  "posted_at": "2026-12-18T15:30:00.000Z",
  "saved_at": "2026-12-20T08:00:00.000Z",
  "author": { "rest_id": "44196397", "handle": "example", "name": "Example" },
  "text": "Shipping is a feature. 👇",
  "lang": "en",
  "conversation_id": "1870000000000000001",
  "in_reply_to_post_id": null,
  "quoted_post_id": null,
  "media": [
    { "type": "photo", "url": "https://pbs.twimg.com/media/Abc.jpg", "variants": [], "file": "media/images/2026-12/20261220_example_1870000000000000001_1.jpg", "status": "downloaded" }
  ],
  "source": "intercept"
}
```

| `meta.json` 字段 | 定义 |
| --- | --- |
| `post_id` | 数字字符串，与目录名一致 |
| `url` | 固定为 `https://x.com/i/status/<post_id>`（不含 handle，作者改名后仍有效） |
| `posted_at`、`saved_at` | UTC 时间（§3），分别是发帖时间与保存时间 |
| `author` | `rest_id`：数字字符串；`handle`、`name`：保存当时的值，非空字符串或 `null`；之后改名不回写 |
| `text` | 原文全文（长帖取完整正文），原样保存，不转义、不改动；最多 25000 字符 |
| `lang` | X 标注的语言代码（如 `en`、`zh`、`und`），没有时为 `null` |
| `conversation_id`、`in_reply_to_post_id`、`quoted_post_id` | 数字字符串或 `null` |
| `article` | **可选**，只有长文才有，见 §4.2 |
| `links`、`quoted` | **可选**：正文中短链接的真实网址；被引用的帖子。见 §4.3 |
| `thread` | **可选**，只有存了整串才有，见 §4.4 |
| `media` | 最多 20 项（X 的多图轮播可以超过 4 张；20 是安全上限），顺序同原帖；长文最多 100 项，见 §4.2；整串最多 400 项，见 §4.4。每项：`type`：`photo` \| `video` \| `animated_gif`；`url`：`https://pbs.twimg.com/` 下的图片或封面地址；`variants`：图片为空数组，视频与 GIF 为全部码率，每项 `url`（`https://video.twimg.com/` 下）、`content_type`、`bitrate`（非负整数或 `null`）；`file`：媒体文件相对工作空间根目录的路径，见下方“媒体文件的位置”；`status`：见下表 |
| `source` | 数据通道，现在只写 `intercept`（被动拦截，术语表）；以后可能有新值，见 §8 |

| 媒体 `status` | 含义 |
| --- | --- |
| `pending` | 等待下载：图片、GIF 收藏时设定；视频与超限的 GIF 在用户点“下载视频”等下载按钮后设定；失败的图片与 GIF 在再次收藏时重新设定 |
| `downloaded` | 文件已写入 `file` |
| `on_demand` | 不自动下载，等用户点下载按钮（视频；超过自动下载上限的 GIF） |
| `failed` | 下载失败，可重试 |

状态与文件不一致时以文件为准：文件存在且不是 0 字节即已下载。下载中断时可能留下 0 字节的目标文件，读取方当作不存在，扩展下次会重新下载并覆盖它。

**媒体文件的位置**：`media/<类型目录>/<YYYY-MM>/<YYYYMMDD>_<handle>_<post_id>_<序号>.<扩展名>`。

- 类型目录：`photo` → `images`，`animated_gif` → `gifs`，`video` → `videos`。
- `YYYY-MM`、`YYYYMMDD` 取 `saved_at` 的 UTC 日期。
- `<handle>` 是 `author.handle`，只在它只含字母、数字、下划线时写入；为 `null` 或含其他字符时省略 `<handle>_` 这一段。
- 序号从 1 起，与 `media` 中的顺序一致。扩展名：图片为 `jpg` / `png` / `webp`（取自图片地址，`jpeg` 写作 `jpg`），视频与 GIF 为 `mp4`。
- 例：`media/images/2026-12/20261220_example_1870000000000000001_1.jpg`。
- 路径在首次保存时确定，写进 `meta.json`，之后不变（作者改名不改文件名）。读取方按 `meta.json` 中的路径找文件，不按文件名反推。
- `media/` 中的文件都是原件：用户要剪辑、修改时先复制出去，不在原处改（被修改会被外部改动检测发现）。`media/` 中没有任何 `meta.json` 引用的文件，读取方忽略。

| `note.json` 字段 | 定义 |
| --- | --- |
| `translation` | `null`，或对象：`text`（非空，最多 50000 字符）、`target`（`zh-Hans` \| `zh-Hant` \| `en`，跟随用户在 X 的设置，与 XPie 的界面语言无关；一条帖子只有一份译文）、`source_lang`（原文语言代码）、`engine`（现在只写 `x_grok`：X 提供的译文；以后可能有新值，见 §8）、`translated_at`（扩展第一次看到这份译文的 UTC 时间；X 不提供翻译的时间） |
| `tags` | 字符串数组，最多 50 个，每个 1–50 字符、首尾无空白、不重复 |
| `note` | 个人备注，字符串，最多 10000 字符，可为空 |
| `thread_translations` | **可选**，整串中其余各条的译文，见 §4.4 |

**`note.json` 的合并规则**：

- 网页上收藏（含再次收藏）时只可能附带译文。没有 `note.json` 时：有译文才写，写为 `{translation, tags: [], note: ""}`；没有译文不写。已有 `note.json` 时：只在 `translation` 为 `null` 时补上译文；已有的译文、标签、备注一律不改；没有变化就不写。
- 修改标签、备注只能在管理页中进行，每次是 `note.json` 的单文件原子替换。

**删除素材**：只在管理页中进行。依次删除属于这条帖子的媒体文件、`article.md`（`meta.json` 有 `article` 时）、`note.json`、`meta.json`，最后删除空的素材目录。媒体文件名中的帖子 ID 与素材不符的不删；目录中有其他文件时保留目录。中断时 `meta.json` 还在，素材仍然有效，缺少的媒体按“文件不存在”处理。

**素材目录中的其他文件**：素材目录中只有 `meta.json`、`note.json`，长文另有 `article.md`；媒体在 `media/` 下。`*.crswap` 忽略；其他文件不是契约的一部分，读取方忽略。

### 4.2 长文

X 的长文（Article）是附在一条帖子上的文章。素材仍以帖子 ID 为主键，`meta.json` 的 `text` 是帖子自己的正文（通常只有一个链接）。由契约测试 `article_format.test.ts` 检查。

`meta.json` 的 `article`（字段全部必有；不是长文时没有 `article`，不写 `null`）：

| 字段 | 定义 |
| --- | --- |
| `id` | 长文自己的 ID，数字字符串，与 `post_id` 不同 |
| `title` | 标题，最多 1000 字符，可为空 |
| `preview` | X 给出的摘要（正文开头），最多 2000 字符，可为空 |
| `full_text` | `true`：同一目录中有 `article.md`；`false`：只存了摘要 |

**媒体**：`media` 先是帖子自己的（最多 20 项），接着是封面，然后是插图，按正文中第一次出现的顺序；同一地址只有一项。封面与插图最多 80 项，超出的在正文中写成“没有保存”。

**补全**：只有摘要的素材，再次保存时如果有全文，就写 `article.md`，然后更新 `meta.json`：`article` 的四个字段换成新的，新媒体加在 `media` 末尾。`saved_at`、`text`、已有媒体的顺序与路径不变；新媒体的文件名也用原来的 `saved_at`。`full_text` 已经是 `true` 的，正文、标题与媒体清单都不再改。

**中断与缺失**：
- 有 `article.md`、`full_text` 却是 `false` 或没有 `meta.json`：写入时中断，不当作有全文；再次保存会重新写。
- `full_text` 为 `true`、文件却不在：标出，不自动重建。

`article.md` 中扩展写的固定文字（“作者”“原文”“这里的内容没有保存”等）一律是中文，不随界面语言变化：读回正文时要靠它们识别没有保存的内容。

`article.md` 是 UTF-8、无 BOM、只用 LF、末尾一个 LF 的 Markdown：

```markdown
# 标题

- 作者：Example (@example)
- 原文：<https://x.com/i/status/1870000000000000001>
- 发布时间：2026-12-18T15:30:00.000Z
- 保存时间：2026-12-20T08:00:00.000Z

---

![](../../../media/images/2026-12/20261220_example_1870000000000000001_1.jpg)

正文第一段，**加粗**，[链接](https://example.com/)。
```

- 第一行 `# 标题`，没有标题时为 `# 长文`。没有名称时作者写 `@handle`，没有 handle 时只写名称，都没有时写 `rest_id`。两个时间取自 `meta.json`。
- 第一个 `---` 之后是正文。有封面时，封面是正文的第一项。
- 块之间空一行；连续的同类列表项之间不空行。

| 内容 | 写法 |
| --- | --- |
| 大标题、小标题 | `## `、`### ` |
| 列表 | `- `；`1. `、`2. `……，被其他内容隔开后从 1 重新编号 |
| 引用 | 每行以 `> ` 开头 |
| 加粗、斜体、两者都有 | `**文字**`、`*文字*`、`***文字***`；两端的标点与空白放在标记外面。紧挨着上一段带格式的文字时，后一段不加标记；跨越换行的不加标记 |
| 链接 | `[文字](地址)`，只限 `http`、`https`；链接内不再加粗 |
| 段内换行 | 行尾两个空格；空行不保留。标题中的换行变成空格 |
| 代码 | 围栏，标明语言；围栏比代码中最长的一串反引号多一个，至少三个 |
| 分隔线 | `---` |
| 图片 | `![说明](../../../media/images/…)` |
| 视频、GIF | `[视频](../../../media/videos/…)`、`[GIF](../../../media/gifs/…)`，有说明时为 `[视频：说明](…)`。视频没下载时，这个文件还不存在 |
| 嵌入的帖子 | `<https://x.com/i/status/<帖子ID>>`，单独一行 |
| 保存不了的内容 | `（这里的内容没有保存，请看原文）`，有说明时为 `（这里的内容没有保存，请看原文：说明）` |

正文中恰好像标记的字符用反斜杠转义，显示出来与原文相同。文字不丢；表示不了的格式可以丢。正文、说明、代码与链接地址合计最多 20 万字符、5000 块，超过的按只有摘要处理。

### 4.3 链接与被引用的帖子

2026-12-28 定义，是兼容变更（§8），不加版本。没有时不写这两个字段，不写 `null` 或空数组；以前存的素材没有它们，照常合规。

`links`：对象数组，最多 100 项，顺序同正文中第一次出现的顺序，`url` 不重复。

| 字段 | 定义 |
| --- | --- |
| `url` | 正文中的短链接，`https://t.co/` 开头，与 `text` 中的写法一致 |
| `expanded_url` | X 给出的真实网址，只限 `http`、`https`，最多 4096 字符；不合规的整项不写 |

- `text` 仍原样保存，不替换。媒体自己的短链接不在 `links` 中。

`quoted`：保存时 X 的响应里有被引用的帖子才写；没有（已删除、不可见）就只有 `quoted_post_id`。

| 字段（除注明外必有） | 定义 |
| --- | --- |
| `post_id` | 与 `quoted_post_id` 相同 |
| `posted_at`、`author`、`text`、`lang` | 规则与 `meta.json` 的同名字段相同（§4.1） |
| `links` | **可选**，规则同上，对应 `quoted.text` |
| `article_title` | **可选**，被引用的是长文时的标题，最多 1000 字符（正文只是一个链接） |

- 不含它的图片、视频，也不含它再引用的帖子。要存这些，把它单独存成素材。
- **再次保存时补上**：已有素材没有 `quoted` 或 `links`、这次有时补写；`links` 只补 `url` 出现在已存 `text` 中的。已有的不改。

### 4.4 整串

2026-12-30 定义，是兼容变更（§8），不加版本。由契约测试 `thread_format.test.ts` 检查；扩展写出的内容由验收测试 `thread_material.test.ts` 用同一个校验器检查。扩展的实现见 [materials](../../docs/modules/materials.md)。

串推（作者从第一条起逐条回复自己）存成一条素材：主键是**第一条**的帖子 ID，`meta.json` 原有的字段都是第一条的；第二条起在可选字段 `thread` 中。不是整串时没有 `thread`，不写 `null`。

```json
"thread": {
  "complete": false,
  "posts": [
    { "post_id": "1870000000000000002", "posted_at": "2026-12-18T15:31:00.000Z", "text": "@reader 第二条", "lang": "zh", "quoted_post_id": null, "media": [1, 2], "reply_prefix": "@reader " }
  ]
}
```

| `thread` 字段 | 定义 |
| --- | --- |
| `complete` | `true`：保存时 X 表明后面没有了，并且从第一条到最后一条都连上了；`false`：可能不完整 |
| `posts` | 1–199 项，按回复的先后排列，`post_id` 不重复，也不含第一条 |

| `posts` 每项（除注明外必有） | 定义 |
| --- | --- |
| `post_id`、`posted_at`、`text`、`lang`、`quoted_post_id` | 规则与 `meta.json` 的同名字段相同（§4.1） |
| `media` | 这一条的媒体在顶层 `media` 中的序号，从 0 起，按原帖顺序，不重复；没有媒体时为空数组 |
| `reply_prefix` | **可选**：`text` 开头由 X 自动加上、网页不显示的“@某人 ”（可以有几个，含末尾的空格）。`text` 仍原样保存，显示时去掉这一段。用户自己写的 @ 不算 |
| `links`、`quoted` | **可选**，规则同 §4.3 |
| `article_title` | **可选**，这一条是长文时的标题，1–1000 字符。不存它的正文，要存时单独存成素材 |

- 作者与第一条相同，不重复写；会话 ID 就是第一条的 ID。
- **媒体**：各条的媒体都在顶层 `media` 中，接在第一条的后面；同一地址只有一项。有 `thread` 时 `media` 最多 400 项。文件名中的帖子 ID 是第一条的，序号是在 `media` 中的顺序，所以下载、删除的规则不变。
- **译文**：第一条的仍在 `note.json` 的 `translation`；其余各条在可选字段 `thread_translations`：以帖子 ID 为键、值与 `translation` 的对象相同，一条都没有时不写这个字段。标签与备注针对整串。

**再次保存**：

- 只在 `thread.posts` 末尾追加，已有的各条不改、不删、不重排；`saved_at` 与已有媒体的顺序、路径不变。作者后来又续写的，也这样补上。
- 以前只存了第一条的，直接加上 `thread`，标签、备注保留。对整串再点单条的“存素材”，不影响 `thread`。
- 在这次读到的串里找不到已存的最后一条时，不追加。
- `complete` 按追加后的结果更新；没有追加时，已经是 `true` 的不改回 `false`。
- 译文只补没有的；已有的不改。
- 中间有一条不能保存，或超过条数、媒体数、单个写入任务的大小时，从那一条起不写，`complete` 为 `false`。

**中断**：先写 `note.json`，最后写 `meta.json`（§4）。`thread_translations` 中有 `thread` 里没有的帖子，是写入时中断，读取方忽略；再次保存会补上。

## 4a. 完整性

- 写入用 `createWritable()`（先写临时文件、关闭时替换），JSONL 只追加。
- 写入中断时，浏览器可能留下 `<文件名>.crswap` 临时文件。它不是数据，可以删除；读取方忽略 `*.crswap`；扩展拿到写入锁后清理自己没写完的文件对应的临时文件。
- 写入中断还可能留下 0 字节的目标文件（浏览器先建空文件，再写内容）。0 字节的 `meta.json`、`note.json`、`article.md` 当作不存在，扩展可以重新写入；媒体见 §4.1，`workspace.json` 见 §1。扩展写过、后来变成 0 字节的，仍算外部修改。
- 扩展记录自己写入的每个文件的修改时间；扫描发现文件被外部修改或删除时，向用户提示，**不自动覆盖、不自动修复**。
- 用户重新选择的不是同一个文件夹时（例如恢复备份，`workspace_id` 相同），原来的修改时间记录作废，按第一次打开处理。
- 这一检测依据 `lastModified`，是尽力而为：能发现常见的误改与误删，不能防止并发写入（见 §1 单机使用）。
- 格式由契约测试检查。

## 5. 社交数据

### 5.1 快照

首行为开始记录，中间每行一个用户（只含 ID 与少量关键字段），末行为结束记录：

```jsonl
{"_meta":true,"kind":"followers","account_id":"123","started":"2026-12-18T15:30:00Z","source":"rest"}
{"id":"44196397","handle":"example"}
{"id":"783214","handle":"another"}
{"_meta_end":true,"finished":"2026-12-18T15:31:12Z","complete":true,"count":2}
```

字段级定义（由契约测试 `tests/contract/snapshot_*.test.ts` 检查）：

| 行 | 字段（全部必有，不含其他字段） |
| --- | --- |
| 首行 | `_meta`：`true`；`kind`：`followers` \| `following`，与目录名一致；`account_id`：数字字符串，与目录名一致；`started`：UTC 时间；`source`：`rest` \| `graphql` \| `intercept` \| `scroll`（见 [术语表](../../docs/glossary.md)） |
| 用户行 | `id`：数字字符串；`handle`：非空字符串，同步当时的 handle。其他资料在 `users.jsonl`（§5.4） |
| 末行 | `_meta_end`：`true`；`finished`：UTC 时间，不早于 `started`；`complete`：布尔值；`count`：非负整数，等于按 `id` 去重后的用户数 |

UTC 时间写到秒或毫秒均可（`2026-12-18T15:30:00Z`、`2026-12-18T15:30:00.000Z`）。新增字段先改本节。

- 首行 `_meta` 写入后不改；一个文件只有一条，续传不再写。
- 末行 `_meta_end` 是该次同步唯一的权威结束记录，必须是文件的最后一行；一个文件最多一条。
- **没有有效 `_meta_end` 的快照一律视为不完整。**
- `complete: true` 表示**采集完成**，当且仅当：从头翻到末页；中途没有无法解析的页；`count` 等于按 `id` 去重后的用户行数。它不证明列表在同一时刻的准确集合（同步期间列表可能变化）。
- **只有 `complete: true` 的快照参与流失计算**；不完整的只用于发现新增。完整快照中未见的人须经复查才产生取关事件（§5.2）。
- 中断（429、账号变化、用户取消）时不写 `_meta_end`；续传接着追加到同一个文件，使用与首行相同的 `source`。续传可能重复写入同一用户，读取时按 `id` 去重。放弃续传、开始新同步时，旧文件保持无末行，即不完整。
- 无法解析的页不写入用户行。

### 5.2 关系事件 `events/YYYY-MM.jsonl`

关系变化的唯一事实记录，只追加。

| `type` | 含义 |
| --- | --- |
| `followed_me` / `unfollowed_me` | 对方关注 / 取关我。`unfollowed_me` 只在完整快照中未见、且 `friendships/lookup` 复查确认后记录 |
| `i_followed` / `i_unfollowed` | 我关注 / 取关对方（用户在 X 网页上手动完成后记录；从快照发现时同样须复查确认） |
| `renamed` | handle 或名称变化 |
| `unavailable` | 连续多次查不到（停用、封禁、删除），不计为取关 |

每条：`{"record_id","type","user_id","at","prev_seen","source"}`。`at` 为观察到变化的时间（取关事件为复查确认的时间），`prev_seen` 为上一次确认原状态的时间，真实变化发生在两者之间。事件只记确认的变化；复查结果（含“仍在”与“复查失败”）记在 §5.3。

### 5.3 复查记录 `checks/YYYY-MM.jsonl`

每次复查的每个对象一条，只追加：`{"record_id","kind","user_id","result","at","source"}`。

| 字段 | 含义 |
| --- | --- |
| `kind` | 关系方向：`followers`（对方是否关注我）\| `following`（我是否关注对方） |
| `result` | `present` 仍在 \| `absent` 已不存在 \| `not_found` 查无此人 \| `failed` 复查失败（429、接口不可用、无法解析） |
| `at` | 得到结果的时间 |

每个（用户，`kind`）的关系状态由快照、复查记录、事件按时间顺序重放得出：

| 当前状态 | 观察 | 新状态 | 写入 |
| --- | --- | --- | --- |
| 任意 | 在任何快照中出现 | `present`，更新最近确认时间 | 新出现时写 `followed_me` / `i_followed` |
| `present` | 一份完整快照中未出现 | `pending` | — |
| `pending` | 复查 `present` | `present`，更新最近确认时间 | 复查记录 |
| `pending` | 复查 `absent` | `gone` | 复查记录 + `unfollowed_me` / `i_unfollowed`（`prev_seen` 为最近确认时间） |
| `pending` | 复查 `failed` | `pending`（界面显示“本次未见”） | 复查记录 |
| `pending` | 复查 `not_found` | `pending`；连续多次后为 `unavailable`（不计为取关） | 复查记录；转为 `unavailable` 时写 `unavailable` 事件 |
| 任意 | 用户在 X 网页上自己关注 / 取关（拦截到的写操作） | `present` / `gone`（仅 `following` 方向） | `i_followed` / `i_unfollowed` |

每次同步结束时复查所有处于 `pending` 的对象，不只是本次新缺失的。

### 5.4 `users.jsonl`

每个用户的最新资料（handle、名称、简介、粉丝数、关注数、是否认证等），每次同步后整体重写（原子替换）。

### 5.5 `state.json`

当前关系表、各类同步的最后时间、断点 cursor。

- 关系表（含每个对象的状态与最近确认时间）与同步时间可由快照、复查记录与事件重建（§5.3）。
- 断点 cursor 是运行状态，不能重建（快照与事件不记录分页 cursor）。丢失或损坏时重新同步；旧的不完整快照保留，不参与流失计算。

## 5a. 用户档案

`contacts/{rest_id}.json`：用户第一次给某人加标签或备注时创建。两空格缩进的 JSON，末尾一个 LF；由契约测试 `contact_format.test.ts` 检查。

| 字段（全部必有） | 定义 |
| --- | --- |
| `rest_id` | 数字字符串，与文件名一致 |
| `handle`、`name` | 最近一次保存档案时的值，非空字符串或 `null` |
| `tags`、`note` | 规则与素材的 `note.json` 相同（§4.1） |
| `created_at`、`updated_at` | UTC 时间：创建时间；标签或备注最近一次修改的时间 |

- 只在标签或备注有变化时写。标签和备注都清空后文件保留，界面不列为“有备注的”。
- 不认识的字段按 §8 保留。

## 6. 互动日志

`interactions/YYYY-MM.jsonl`，只追加，年月取 `at` 的 UTC 日期。只记用户自己的操作，以 X 确认成功为准；由契约测试 `interaction_format.test.ts` 检查。

| 字段（全部必有） | 定义 |
| --- | --- |
| `record_id` | 回复、引用、转发由新帖 ID 派生（`reply_<ID>` 等）；点赞、加书签与三种取消为 `类型_帖子ID_毫秒`，生成时确定 |
| `type` | `like` \| `unlike` \| `reply` \| `quote` \| `repost` \| `unrepost` \| `bookmark` \| `unbookmark`（书签） |
| `direction` | 现在只写 `out`（我发起）；`in`（对方发起）留给以后 |
| `post_id` | 被互动的帖子 |
| `created_post_id` | 回复、引用、转发产生的自己的帖子；其他为 `null` |
| `user_id`、`handle` | 对方的 `rest_id` 与当时的 handle；不知道时为 `null` |
| `my_handle` | 当时登录的账号；取不到时为 `null`。多个账号的记录在同一个文件里，靠它区分 |
| `text` | 回复、引用时自己写的正文，最多 25000 字符；其他为 `null` |
| `post_excerpt` | 原帖开头，最多 200 个字符（不截断在一个字符中间）；原帖是长文时取标题（正文只是一个链接）；不知道时为 `null` |
| `at` | UTC 时间：回复、引用取新帖的发布时间，其他取看到响应的时间 |
| `source` | 现在只写 `intercept` |

- 取消不删除原记录，追加一条 `unlike`、`unrepost` 或 `unbookmark`。显示时与同一 `post_id` 之前最近一条未取消的 `like`、`repost` 或 `bookmark` 抵消；没有对应的只是不显示。
- 同一批多条合并写入，写入前按 `record_id` 去重（§1）。

## 7. 工作空间 `README.md` 必须包含

全文先英文、后中文，两部分内容相同，不随界面语言变化。英文部分从 `# XPie workspace` 一行开始，中文部分从 `# XPie 工作空间` 一行开始；英文部分中的中文只有 `article.md` 里的固定文字，放在反引号中并说明意思。

- 这个文件夹由 XPie 管理，请勿修改其中的文件。
- `media/` 中是素材的媒体原件，按类型（图片、GIF、视频）与保存月份存放；要剪辑或修改时先复制出去，不要在原处修改。文件名中的帖子 ID 可以打开原帖：`https://x.com/i/status/<帖子ID>`。
- `gifs/` 中是 mp4：X 的 GIF 本来就是无声循环的 mp4，原样保存画质最好、体积最小；需要 `.gif` 时用其他工具转换。
- 目录结构与各文件格式（与本契约一致），含 `workspace.json` 的各项设置（§1.1）。产品还不写入的目录标明“以后的版本才会有”。
- 整串（§4.4）：`thread` 的 `complete` 与 `posts`、`reply_prefix`、媒体序号，`note.json` 的 `thread_translations`；`complete` 为 `false` 时怎样补全。
- `*.crswap` 与 0 字节的文件是写入中断时留下的，不是数据：`.crswap` 可以删除，0 字节的媒体扩展会重新下载（§4a、§4.1）。
- 文件夹含他人的帖子与私人备注，注意不要外传；以后的版本还会有关注与粉丝关系。

扩展更新模板后，已有工作空间中的 `README.md` 只有在扩展写过、之后没有被外部改动时才更新；否则保留原样。是否写过以浏览器中的写入记录为准：换过电脑或浏览器数据被清空后没有记录，也保留原样。

## 8. 版本

`workspace.json` 的 `schema_version` 为整数。当前版本是 1。

| 打开的工作空间 | 处理 |
| --- | --- |
| 版本 0 | 开发期格式：拒绝打开，不改任何文件，提示选择一个新的文件夹 |
| 与扩展支持的版本相同 | 打开 |
| 低于支持的版本（1 以上） | 迁移，见下 |
| 高于支持的版本 | 拒绝打开，不改任何文件，提示升级扩展；不提供只读打开 |

选择文件夹时与平时检查环境时都按此判断。

**兼容变更**不加版本：新增可选字段、新增目录、新增带默认值的设置，以及 `source`、`engine` 的新值（小写字母、数字、下划线，1–32 字符）。其他变更都是不兼容的，版本加一，包括 `type`、`status`、`target` 的新值。

**不认识的内容**（`workspace.json`、`meta.json`、`note.json`、`contacts/*.json`，含 `author`、`media[]`、`variants[]`、`translation` 等嵌套对象）：

- 读取时忽略不认识的字段，不算不合规；`source`、`engine` 接受任何合规的标识。
- 改写已有文件时原样保留不认识的字段与值；不认识的目录与文件不动（删除素材见 §4.1）。
- 认识的字段照常检查；缺少必有字段仍是不合规。
- 互动日志只追加、不改写已有的行；行中不认识的字段忽略。

**迁移**：第一个版本没有可迁移的来源，由引入版本 2 的扩展实现，规则如下。

- 迁移前把受影响文件备份到工作空间的备份目录（目录名随第一次迁移定义）；迁移失败时还原备份、不写任何文件并提示；全部完成后最后更新 `workspace.json` 的版本号。
