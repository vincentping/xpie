# intercept：page_bridge 的请求包装

代码在 `src/lib/intercept/`。约束见 [架构 §10](../architecture.md#10-仓库结构)：只在 page_bridge（MAIN world）中使用，不发请求、不使用 `chrome.*`；URL 与响应的解析交给 `lib/x/`，消息收发交给 `lib/messaging/`（[messaging.md](messaging.md)）。

## request_hooks.ts

`installRequestHooks(target, onOperation, { capture, captureRequestBody, onResponse, onTranslation })`

- 包装 `fetch`、`XMLHttpRequest.prototype.open`、`send`、`setRequestHeader`。只观察，不修改、不阻断、不重发请求。
- 每个 GraphQL 请求都调用 `onOperation`（产品构建中传入的是空函数，不上报 `seen`）。`capture(operation)` 为真时再读取响应体，交给 `onResponse(operation, status, body, requestBody, url)`，`url` 是网页传入的原始网址（fetch 的 `string`/`URL`/`Request`，XHR 的 `open` 参数）。page_bridge 读取的是 `CAPTURED_OPERATIONS`：HomeTimeline、HomeLatestTimeline、TweetDetail、UserOriginalsTimeline、UserRepliesTimeline、UserRepostsTimeline、UserTweets（后备）、UserByScreenName、SearchTimeline、Bookmarks、ListLatestTweetsTimeline；写操作；关注列表 `LIST_OPERATIONS`（Followers、Following；只在开发与测试构建中读取，产品构建的 page_bridge 没有这段代码），从 `url` 的 `variables` 中读出 `userId`、`cursor`。
- **fetch**：把原始 Promise 原样返回给网页。返回之前在这个 Promise 上注册一个 `then`，所以它先于网页自己的处理函数执行；在那里 `clone()` 出副本再读取文本，网页读取原 Response 不受影响。请求失败时不读取，失败原样传给网页。
- **XHR**：`open` 时登记该 XHR 当前要读取的 operation，每个 XHR 只加一个 `load` 监听。同一个 XHR 再次 `open` 其他请求时更新登记，不重复加监听。只读 `responseType` 为 `""`、`"text"`、`"json"` 的响应（json 用 `JSON.stringify` 还原为文本）。
- **请求体**：`captureRequestBody(operation)` 也为真时，同时读取网页发出的请求体。page_bridge 只对写操作（`WRITE_OPERATIONS`：FavoriteTweet、UnfavoriteTweet、CreateTweet、CreateRetweet、DeleteRetweet、CreateBookmark、DeleteBookmark）这样做，用来取 `variables.tweet_id` 等。fetch 读 `init.body`，XHR 在 `send` 时读参数，再次 `open` 时清掉。只读字符串，最多 `MAX_REQUEST_BODY_CHARS`（256 KiB 字符）；`Request` 对象、Blob、FormData 等不读，记为 `null`。不读请求头。
- **X 的翻译请求**：`onTranslation(status, requestBody, body)`。用户点 X 的翻译按钮时网页发出 `POST https://api.x.com/2/grok/translation.json`，主机、路径、方法都相符（`x/grok_translation.ts` 的 `isTranslationRequest`）才读。只看 fetch，不看 XHR；读 `init.body`（规则同上）与 HTTP 200 的响应副本，其他状态不读；不读请求头。它不是 GraphQL 请求，不调用 `onOperation`。
- 原始函数用 `Reflect.apply` 调用，`this` 与参数原样转发。参数个数也不变：`open(method, url)` 与 `open(method, url, undefined)` 的行为不同，所以用剩余参数转发。
- 只读取 `string`、`URL`、`Request` 三种输入的 URL。其他对象不读取，以免触发网页对象的 getter 或 `toString`。
- 自身逻辑全部包在 try/catch 中，回调出错不影响网页请求。
- **transaction-id**（`transaction_id.ts`）：`findTransactionIdGenerator(window)` 查找 X 网页自己生成 `x-client-transaction-id` 的函数，供 `tid_channel.ts` 的 page_bridge 侧使用（[messaging.md](messaging.md)）。
  - **拿到模块加载函数**：往 `webpackChunk_twitter_responsive_web` 推入一个带唯一符号的 chunk 回调。
  - **按代码特征查找**：在模块表中找代码同时含 `x-client-transaction-id` 和 `jf.x.com` 的模块，取它导出的、函数体含 `jf.x.com` 的函数。不写死模块编号和导出名。
  - **调用方式**：以 `("https://x.com", path, "GET")` 调用。这个函数用的是页面首次请求时创建并缓存的生成函数。
  - **找不到时**：返回 `null`。
  - **不做的事**：不加载新代码，不发请求。
- **Bearer token**（只在开发与测试构建中）：没有给 `onAuthorization` 时不读请求头，也不包装 `setRequestHeader`。GraphQL 请求带的 `authorization` 请求头交给 `onAuthorization`。XHR 在 `setRequestHeader` 时读，fetch 读 `init.headers`（普通对象或 Headers）。只看 GraphQL 请求，其他请求头（含 Cookie、csrf）不读。page_bridge 校验格式后，只在值变化时发 `auth` 消息。
