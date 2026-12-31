# x_api：主动请求 X 接口

代码在 `src/lib/x_api/`。约束见 [架构 §10](../architecture.md#10-仓库结构)：所有主动请求集中在这里；响应解析交给 `lib/x/`（`social_lists.ts`）。现有关注列表同步和关系复查，只在开发与测试构建中有；只读用户自己的列表，由用户手动触发。

## 分工

管理页驱动，x.com 标签页里的内容脚本带登录状态执行（架构 §2）：

```
管理页 list_sync.ts：翻页、等待、判定是否停止
  └─ chrome.tabs.sendMessage（边栏所在窗口的活动 x.com 标签页，target_tab.ts）
       └─ 内容脚本 executor.ts：校验指令 → 拼出固定网址 → fetch（带网页的 Bearer token 与 ct0）
            └─ 回复 {ok, http_status, body, account_id, rate_limit} → 管理页 parseFetchOutcome 校验
```

管理页找标签页用 `chrome.tabs.query({active: true, currentWindow: true, url: "https://x.com/*"})`（`target_tab.ts`）：只选边栏所在窗口当前显示的 x.com 标签页，不跨窗口挑选。查不到（当前标签页不是 x.com）时不发指令，提示用户切换到 x.com 标签页；内容脚本没有响应时提示刷新。url 过滤只需要已有的 x.com 主机权限，不需要 `tabs` 权限。自动滚动也发往这个标签页，它须是自己的 Followers / Following 页。

## executor.ts（内容脚本）

- **指令**（`parseXApiCommand`）：只接受本扩展管理页（来源校验见 [messaging.md §4b](messaging.md)：扩展 ID 相同、`sender.url` 是 `manager.html`）发来的四种指令：
  - `{type:"fetch_list_page", channel:"rest", kind, base, cursor}`：`kind` 是 `followers` 或 `following`；`base` 是 `api.x.com` 或 `x.com/i/api`；`cursor` 是数字（可带负号）。
  - `{type:"fetch_lookup", base, user_ids}`：1–100 个不重复的数字 ID。
  - `{type:"scroll_list", kind}`：不发请求。`executeScrollList` 读 Cookie `twid` 核对账号（不读 `ct0`），路径是 `/<handle>/followers` 或 `/<handle>/following` 且与 `kind` 一致（`listKindOfPath`）时把页面滚到底，回复 `{ok:true, account_id, on_list_page}`。未登录或不在对应列表页时不滚动。
  - `{type:"fetch_graphql_list_page", kind, cursor}`：`cursor` 为 `null`（第一页）或 1–200 个可见 ASCII 字符。
    - 网址由本标签页学到的网页模板拼出（`graphqlListUrl`），`userId` 为 `twid` 中的账号。
    - 发请求前向 page_bridge 要 transaction-id（`tid_channel.ts`），放进请求头 `x-client-transaction-id`，另加 `content-type: application/json`。其余请求头与 REST 相同。
    - 没学到模板、或生成不了 transaction-id 时不发请求，回复失败（“GraphQL 通道不可用”）。
  - REST 网址由 `commandUrl` 按字段拼出，不接受任意路径。列表每页 `count=200`。
- **请求**：`GET`，`credentials: "include"`，请求头 `authorization`（page_bridge 从网页自己的 GraphQL 请求中学到的 Bearer token）、`x-csrf-token`（Cookie `ct0`）、`x-twitter-auth-type: OAuth2Session`、`x-twitter-active-user: yes`。不重试。
- **账号**：Cookie `twid`（`u=<rest_id>`）。请求前读一次，没有就不发请求，回复 `account_id: null`；响应后再读一次，变了就回复新的。
- Cookie 与 Bearer token 只用于请求头和账号核对，不上报、不保存、不导出。
- 一次只执行一个指令；上一个没完成时，新指令直接回复失败。
- 回复中带速率限制响应头 `x-rate-limit-limit`、`-remaining`、`-reset`。

## list_sync.ts（管理页）

`syncRestList(kind, deps)`：REST v1.1 列表同步，依赖注入，便于单元测试。

- 从 `cursor=-1` 开始翻页，`next_cursor_str` 为 `"0"` 时完成。页间等 1.2–2 秒随机（`PAGE_DELAY_MIN_MS`、`PAGE_DELAY_MAX_MS`）。最多 50 页（安全上限）。
- **地址**：先用 `api.x.com`；第一页在那里返回 404 或请求没有完成（例如跨域被拒），换 `x.com/i/api`。之后不再换。
- **停止**（结果为“已停止”，不完整）：
  - 429：整个同步停止，不重试、不换地址或通道。
  - 401/403；账号与第一页时不同；未登录。
  - 某页无法解析（`parseRestListPage` 返回 unknown）。
  - 两个地址都 404；其他 HTTP 错误；请求没有完成；用户点“停止”。
- 结果：用户（按接口返回顺序，去重）、每页的地址、HTTP 状态、人数、耗时、速率限制头；总耗时。

`runLookup(ids, account, base, deps)`：一次 `friendships/lookup`。停止规则同上，`base` 沿用列表同步实际成功的地址。

`syncGraphqlList(kind, deps)`：GraphQL 列表同步。
- 从第一页（`cursor` 为 `null`）沿 Bottom 游标翻页，用 `parseGraphqlListPage` 解析，`0|` 末页时完整。页间 1.2–2 秒随机；最多 100 页。
- 停止规则与 REST 相同：429；401/403；账号变化；未登录；某页无法解析（包括 200 但只有 `errors`）；用户点“停止”。另外，404 为“不可用”，其他 HTTP 错误按错误停止，请求失败也停止。
- 不重试，不换地址。停止说明带页码、HTTP 状态与 `errors` 摘要（`errorsSummary`：code 与 message，最多 3 条），用来查被拒的原因。
- 第一页就失败（没学到模板、生成不了 transaction-id）时，原因为“通道不可用”（`not_ready`）。
- 管理页把每一页的原始响应都当作样本保留（页数见“管理页上的操作”），被拒的响应也保留。

`parseFetchOutcome`：管理页对内容脚本回复的校验；不合规，或响应体超过 8 MiB 字符（`MAX_LIST_BODY_CHARS`）时当作请求失败。

## scroll_sync.ts（管理页，拦截 + 自动滚动）

扩展不发请求：每一步发 `scroll_list` 让 x.com 标签页滚到底，网页自己请求下一页，响应经被动拦截（`report_list_page`）到达管理页。

- `assembleChain(pages, kind, account)`：只用 `user_id` 等于当前账号的页。从最近收到的第一页（请求没有 `cursor`）开始，沿 `next_cursor` 找请求游标相同、在它之后收到的页；末页（`next_cursor` 为 `null`）为完整。链上某页 unknown 时为 unknown，不当作空列表。
- `syncByScroll(kind, deps)`：账号取第一次滚动回复的 `account_id`。每次滚动后间隔 1.5–3.5 秒随机（`SCROLL_DELAY_MIN_MS`、`SCROLL_DELAY_MAX_MS`）。
- **停止**：开始后网页的这种列表请求返回 429（不论是谁的列表）；链上某页 unknown；没有自己列表的第一页（提示先在 x.com 刷新自己的列表页）；连续 5 次滚动没有新的一页（`MAX_IDLE_SCROLLS`）；账号变了；未登录；标签页不在对应列表页；用户点“停止”；300 次滚动（安全上限）。
- 结果与 REST 通道同一格式（`SyncResult`，`channel: "scroll"`），每页的地址记为 `x.com`，没有速率限制头。
- `scroll_list` 与其他指令一样只发往本窗口的活动 x.com 标签页（`target_tab.ts`）；它不是对应的列表页时，内容脚本回复不在列表页。
- x.com 标签页在后台时网页可能不加载下一页。管理页在边栏中，x.com 标签页就在旁边保持可见；页面说明请用户滚动期间让列表页保持为本窗口当前显示的标签页。

## 管理页上的操作

只在开发与测试构建中有。“关注列表”一节先选通道（REST v1.1、拦截 + 自动滚动、GraphQL），再点按钮：拉取 Followers、拉取 Following、复查前 100 个。每次开始前弹出确认：REST 提示主动请求的账号风险，滚动提示将在 x.com 标签页上自动滚动。这一节还显示网页自己加载过的列表页数（含别人的列表）。

- 同一通道、同一列表完整跑过一遍后，再点会被拒绝，以减少对账号的请求；停止的不算。
- 复查用最近一次列表同步的前 100 个 ID。
- 结果只在内存中（`lib/store/social_cache.ts`），每种通道、每种列表的前 2 页原始响应进调试导出。

GraphQL 通道要先在同一个 x.com 标签页里打开过自己的 Followers、Following 页，内容脚本才有模板；模板只在这个标签页的内存中。
