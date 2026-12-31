# 工作空间 fixtures

全部是构造的数据（ID、handle 为测试值），格式以 [工作空间契约](../../../contracts/workspace/README_zh.md) 为准；契约变了，这里同步修改。

| 目录 | 用途 |
| --- | --- |
| `snapshots_basic/` | 快照（契约 §5.1）：完整、续传含重复用户（时间带毫秒）、中断无末行、空列表各一份。契约测试 `tests/contract/snapshot_validator.test.ts` 用它们检查校验器 |
| `v1_basic/` | `schema_version` 1 的完整工作空间：带图片、译文、标签与备注的素材；GIF 与未下载的视频，作者没有 handle；纯文字、没有 `note.json` 的素材；存了全文的长文；一个用户档案；互动日志（含一对加书签与取消）。用于版本与兼容测试，也是以后迁移测试的起点。**定稿后不改**；格式升级时另建一套 |
