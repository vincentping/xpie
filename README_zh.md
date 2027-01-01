# XPie（X派）

[English](README.md) | 简体中文

XPie 是给 X（Twitter）创作者用的免费开源 Chrome / Edge 扩展。在 X 上刷到有用的帖子，一键把原文、图片、动图（GIF）和 X 提供的译文（中文或英文）存进自己电脑上的一个文件夹。视频再点一下就能下载，也可以设为自动下载。作者连着发的一串帖子，也能一次存下，以后按顺序连着读。

浏览时，X 页面上标出哪些帖子存过，边栏里显示自己给正在看的人写的备注、和他的互动、存过的他的帖子。

- 数据只在自己的电脑上：没有账号，没有服务器，不上传，不统计。文件是普通的 JSON 和媒体文件，附[格式说明](contracts/workspace/README_zh.md)。
- 只做必须在 X 网页上做的事；不自动关注、点赞、转发、回复或发帖。
- 使用时只需要电脑版 Chrome 或 Edge，122 或更新的版本。界面有简体中文与英文，默认跟随浏览器的语言，可以在设置中切换。
- X 改版后，部分功能可能暂时失效，已经存下的内容不受影响。X 对第三方扩展没有承诺，不能保证完全没有账号风险。
- 只在 Windows 上测试过，macOS 还没有验证。

项目主页：<https://vincentping.com/cn/projects/xpie>。XPie 由个人开发，与 X 公司没有关系。

## 安装

1. 打开自己浏览器对应的商店页面，添加 XPie：
   - **Chrome**：[Chrome 应用商店](https://chromewebstore.google.com/detail/xpie/feelbjmcihnafngaofijmnlmjjcfalje)
   - **Edge**：[Edge 加载项商店](https://microsoftedge.microsoft.com/addons/detail/xpie/pklbfmkpcecmimoipgmkkellkoiogggd)
2. 打开 [x.com](https://x.com) 并登录，点工具栏的 XPie 图标，新建一个空文件夹，用来存素材。
3. 刷新 X 页面，在帖子下面点“存素材”。

其他用法见[使用说明](docs/trial_guide_zh.md)。打不开商店时，可以[用压缩包安装](docs/trial_guide_zh.md#用压缩包安装)。

## 从源码构建

这一节只给想自己构建或修改代码的人看。只是使用 XPie 的话，看[使用说明](docs/trial_guide_zh.md)。

构建需要 Node 24 或更新的版本：

```bash
npm ci
npm run build      # 输出到 dist/
```

在 `chrome://extensions` 打开“开发者模式”，点“加载已解压的扩展程序”，选择 `dist/`。

## 文档

| 想知道 | 看 |
| --- | --- |
| 怎么安装、使用、备份，有哪些已知问题 | [使用说明](docs/trial_guide_zh.md) |
| 读取什么、存在哪里 | [隐私政策](docs/privacy_policy_zh.md) |
| 文件夹里的文件是什么格式 | [工作空间契约](contracts/workspace/README_zh.md) |
| 由哪些部分组成，哪些规则不能破 | [架构](docs/architecture.md) |
| 某个模块现在怎样工作 | [模块文档](docs/modules/README.md) |
| 怎么构建、加载、调试、测试、打包 | [操作手册](docs/operations.md) |
| 测试怎么分层，测试数据怎么管 | [测试策略](docs/testing.md) |
| 某个词是什么意思 | [术语表](docs/glossary.md) |
| 每个版本有什么变化 | [版本记录](CHANGELOG_zh.md) |

架构、模块文档、操作手册、测试策略与术语表只有中文。

## 反馈

- 问题与建议请开 Issue，或在 X 上私信 [@totoismi](https://x.com/totoismi)。
- **Issue 是公开的**：不要贴自己的素材、备注、账号信息，或“导出调试数据”得到的文件。
- 暂不接受 PR，有想法请先开 Issue。

## 许可证

XPie 是开源的，使用 [MIT + No Capture License 1.1](LICENSE)：与 MIT 一样可以自由使用、修改、分发、出售，但不授权给许可证中定义的“Excluded Party”。以 `LICENSE` 的原文为准。
