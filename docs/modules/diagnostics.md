# diagnostics：诊断信息

代码在 `src/lib/diagnostics/`。报告给需要帮助的用户导出，不含帖子、备注、关注列表、用户 ID、文件夹名；隐私要求由 `tests/acceptance/diagnostics_privacy.test.ts` 检查。

入口在边栏的设置页：先说明包含与不包含什么，可以展开查看全文，再导出为 `xpie_diagnostics_YYYYMMDD_HHMMSS.json`（本地时间）。查看与导出时各生成一次。

## 1. 文件

| 文件 | 职责 |
| --- | --- |
| `diagnostics.ts` | 报告的固定字段与代码清单（纯函数）。每个值按清单或格式检查，不合规就丢弃或记为 `unknown` |
| `diagnostic_log.ts` | 收集：事件存进 `EventStore`，通道的计数在内存中 |
| `listen.ts` | 管理页监听内容脚本的上报并计数，只取 operation、HTTP 状态与是否解析成功 |

`debug_export.ts` 是开发用的另一套导出，含真实数据，只在开发与测试构建中有（[README](README.md)）。

## 2. 报告的内容

- 格式与版本、导出时间、扩展版本；浏览器名称、版本与系统（从 User-Agent 中取，不带原文）。
- 工作空间：是否已选择、授权、写入锁、`schema_version`、素材条数。
- 待写队列：条数、搁置条数、属于其他工作空间的条数、暂停的种类。
- 各通道：每个 operation 解析成功与“未知”的次数、最近的 HTTP 状态。只接受扩展认识的 operation。
- 事件：时间、代码、去掉 ID 与文件名的路径、异常类型名。没有异常信息的文字。

## 3. 事件

存在扩展源 IndexedDB 的 `kv`（`diagnostic_events`），最多 200 条（`MAX_EVENTS`），旧的先丢。存之前就去掉 ID 与文件名（`redactPath`）：约定的路径只留结构（如 `materials/x/{id}/meta.json`），其他路径整个换成 `{path}`。

| 代码 | 何时 |
| --- | --- |
| `task_held`、`task_discarded`、`foreign_discarded` | 任务搁置；用户放弃搁置的任务、属于其他工作空间的任务 |
| `task_failed` | 保存失败，已出队 |
| `paused_permission`、`paused_folder`、`paused_disk`、`resumed` | 队列暂停与解除 |
| `permission_granted`、`permission_prompt`、`permission_denied` | 授权变化；打开边栏时本来就已授权的不记 |
| `media_failed`、`media_too_large`、`media_status_conflict` | 媒体下载失败、超限；状态因外部改动没有写进 `meta.json` |
| `material_edit_failed` | 边栏中编辑、删除、下载素材时读写出错 |
| `contact_edit_failed` | 边栏中编辑用户的标签、备注时读写出错 |
| `people_unrecognized` | 用户档案或互动日志中有无法识别的内容，跳过了 |
| `index_error` | 读写或重建索引出错，或有无法识别的素材（每次最多记 5 条） |
| `capture_unknown` | 解析返回“未知”。每次打开边栏每个 operation 只记一条，次数看通道计数 |
| `swap_cleanup_failed`、`settings_failed` | 清理 `.crswap` 失败；设置没有写入 |

新增事件先加进 `EVENT_CODES`，再更新本表。

## 4. 计数

只在边栏打开期间累计，不保存。

- 通道：`report_capture`、`report_action`、`report_list_page`（只在开发与测试构建中有）经同样的来源与字段校验后计数；一个响应拆成几条时只计第一条。
