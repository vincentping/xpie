# XPie（X派）

XPie 是给中文 X（Twitter）创作者用的 Chrome 扩展。在 X 上刷到有用的帖子，一键把原文、图片视频和 X 提供的中文译文存进自己电脑上的一个文件夹；浏览时，X 页面上标出哪些帖子存过，边栏里显示自己给正在看的人写的备注、和他的互动、存过的他的帖子。

- 数据只在自己的电脑上：没有账号，没有服务器，不上传，不统计。文件是普通的 JSON 和媒体文件，附[格式说明](contracts/workspace/README.md)。
- 只做必须在 X 网页上做的事；不自动关注、点赞、转发、回复或发帖。
- 需要电脑版 Chrome 122 或更新的版本，界面是中文。

XPie 由个人开发，与 X 公司没有关系。

## 状态

第一个试用版（0.1.0）还没有发布。功能见[版本记录](CHANGELOG.md)，用法见[试用说明](docs/trial_guide.md)，数据怎样处理见[隐私政策](docs/privacy_policy.md)，已经知道的问题见试用说明的[已知问题](docs/trial_guide.md#已知问题)。

## 从源码构建

需要 Node 24 或更新的版本。

```bash
npm ci
npm run build      # 输出到 dist/
```

在 `chrome://extensions` 打开“开发者模式”，点“加载已解压的扩展程序”，选择 `dist/`。

## 文档

| 想知道 | 看 |
| --- | --- |
| 怎么安装、使用、备份，有哪些已知问题 | [试用说明](docs/trial_guide.md) |
| 读取什么、存在哪里 | [隐私政策](docs/privacy_policy.md) |
| 文件夹里的文件是什么格式 | [工作空间契约](contracts/workspace/README.md) |
| 由哪些部分组成，哪些规则不能破 | [架构](docs/architecture.md) |
| 某个模块现在怎样工作 | [模块文档](docs/modules/README.md) |
| 怎么构建、加载、调试、测试、打包 | [操作手册](docs/operations.md) |
| 测试怎么分层，测试数据怎么管 | [测试策略](docs/testing.md) |
| 某个词是什么意思 | [术语表](docs/glossary.md) |
| 每个版本有什么变化 | [版本记录](CHANGELOG.md) |

## 反馈

- 问题与建议请开 Issue，或在 X 上私信 [@totoismi](https://x.com/totoismi)。
- **Issue 是公开的**：不要贴自己的素材、备注、账号信息，或“导出调试数据”得到的文件。
- 暂不接受 PR，有想法请先开 Issue。

## 许可证

源码公开，使用 [MIT + No Capture License 1.1](LICENSE)：与 MIT 一样可以自由使用、修改、分发、出售，但不授权给许可证中定义的“Excluded Party”。它不是 OSI 认可的开源许可证。以 `LICENSE` 的原文为准。
