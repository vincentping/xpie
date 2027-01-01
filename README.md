# XPie

English | [简体中文](README_zh.md)

XPie is a Chrome extension for people who create on X (Twitter). When you come across a useful post, one click saves its text, images, videos and the translation X provides (Chinese or English) to a folder on your own computer. As you browse, X pages show which posts you have saved, and the side panel shows your notes about the person you are viewing, your interactions with them, and the posts of theirs you have saved.

- Your data stays on your own computer: no account, no server, no uploads, no analytics. The files are ordinary JSON and media files, and their [format is documented](contracts/workspace/README.md).
- XPie only does what has to be done on X pages. It never follows, likes, reposts, replies or posts for you.
- To use it, all you need is desktop Chrome or Edge, version 122 or later. The interface comes in English and Simplified Chinese. It follows your browser's language by default, and you can change it in the settings.

Project page: <https://vincentping.com/projects/xpie>. XPie is made by an individual developer and is not affiliated with X Corp.

## Status

Install XPie from the [Chrome Web Store](https://chromewebstore.google.com/detail/xpie/feelbjmcihnafngaofijmnlmjjcfalje) or [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/xpie/pklbfmkpcecmimoipgmkkellkoiogggd). Zip files are on the [Releases](https://github.com/vincentping/xpie/releases) page. See the [changelog](CHANGELOG.md) for features, the [user guide](docs/trial_guide.md) for how to use it, the [privacy policy](docs/privacy_policy.md) for how data is handled, and [Known issues](docs/trial_guide.md#known-issues) in the user guide for problems we know about.

## Build from source

This section is only for people who want to build or change the code. To use XPie, see the [user guide](docs/trial_guide.md).

Building needs Node 24 or later:

```bash
npm ci
npm run build      # output goes to dist/
```

Open `chrome://extensions`, turn on “Developer mode”, click “Load unpacked” and choose `dist/`.

## Documentation

| What you want to know | Where to look |
| --- | --- |
| How to install, use and back up XPie, and its known issues | [User guide](docs/trial_guide.md) |
| What it reads and where that is kept | [Privacy policy](docs/privacy_policy.md) |
| The format of the files in the folder | [Workspace contract](contracts/workspace/README.md) |
| What XPie is made of, and which rules must not be broken | [Architecture](docs/architecture.md) (Chinese) |
| How a module works today | [Module docs](docs/modules/README.md) (Chinese) |
| How to build, load, debug, test and package | [Operations](docs/operations.md) (Chinese) |
| How tests are layered and test data is managed | [Testing](docs/testing.md) (Chinese) |
| What a term means | [Glossary](docs/glossary.md) (Chinese) |
| What changed in each version | [Changelog](CHANGELOG.md) |

The architecture, module docs, operations, testing and glossary documents are in Chinese only.

## Feedback

- For problems and suggestions, open an issue or send a direct message to [@totoismi](https://x.com/totoismi) on X.
- **Issues are public.** Do not post your saved posts, notes or account details, or the file you get from “导出调试数据” (Export debug data, in development builds).
- Pull requests are not accepted for now. If you have an idea, open an issue first.

## License

XPie is open source under the [MIT + No Capture License 1.1](LICENSE). As with MIT, you may use, modify, distribute and sell it, but no rights are granted to an “Excluded Party” as defined in the license. The text of `LICENSE` is what applies.
