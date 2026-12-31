# Workspace contract

English | [简体中文](README_zh.md)

Changes to the contract are made in both versions together.

Status: `schema_version` 1 (final since 2026-12-22).

| Part | Status |
| --- | --- |
| `workspace.json`, `materials/`, `media/`, `contacts/`, `interactions/`, the root `README.md` (§1–§4a, §5a, §6, §7) | Final: changes follow the rules in §8 |
| `published/`, `social/` (§5) | Draft: not written by the product yet, may be changed freely; becomes final with the feature that uses it |

This document is the authoritative specification. The validators in the extension and the template of the workspace `README.md` must agree with it; contract tests check this.

Some documents and test titles linked from here are in Chinese only.

## 1. Ownership and formats

A workspace is a folder the user has set aside for XPie. **Only the extension writes to it, in the whole folder.** Notes the user writes in the extension's interface are also written by the extension. The user and other tools may read it but should not change it. The extension does not read or manage anything outside this folder.

- Raw records (snapshots, events, interaction log, published posts) are JSONL and append-only. JSONL files are UTF-8 without BOM, one record per line, each line (including the last) ending in LF. No CRLF, no blank lines.
- Except in snapshot files, every JSONL record has a `record_id`: the identity of that record, one per record. It must not change on replay: it is either generated together with the record content when the write task is created, or derived deterministically from the record's natural key, as the field definitions of each record type say. Before appending, the target file is checked for the same `record_id`; readers also use it to remove duplicates.
- The `task_id` of a write task is only for message retries and queue recovery and is not written to the workspace.
- Entities (saved posts, user profiles) are JSON, replaced atomically as a whole.
- Media are in their original file formats.
- The search index and caches are in IndexedDB, not in the workspace, and can be fully rebuilt from it.
- The root of the folder has a `README.md` written by the extension that describes the folder structure and file formats, for the user and any tool to read.
- User settings are in `workspace.json`, not in browser storage; when changing computers, they move with the folder. The display size of the side panel depends on the screen; it is not one of these settings and is kept only in the browser.
- `workspace_id` in `workspace.json` is generated at initialization and never changes; the write lock and the pending-write queue identify the workspace by it.
- A workspace is used in only one browser profile on one computer at a time. Writing from several computers at once through a cloud drive is not supported.
- If the folder the user chooses already has a `workspace.json`, it is recognized as an existing workspace: check `schema_version` (§8 decides whether to open, refuse or migrate), rebuild the index from the files, and do not initialize again.
- Initialization writes `README.md` first and `workspace.json` last; if interrupted, it may leave these two files at 0 bytes. A folder that contains only `README.md`, a 0-byte `workspace.json` and `*.crswap` counts as not fully initialized, and initialization continues (a 0-byte `README.md` is written again, one with content is kept). If there is anything else, a 0-byte `workspace.json` is treated as unrecognizable: no initialization, no overwriting.

### 1.1 `workspace.json`

Checked by the contract test `tests/contract/settings_format.test.ts`. A JSON object indented by two spaces, with one LF at the end. `schema_version` and `workspace_id` are required; `settings` is an object in which every field may be absent.

| `settings` field | Values | Default | Meaning |
| --- | --- | --- | --- |
| `auto_download_video` | boolean | `false` | Download videos automatically when saving a post |
| `video_quality` | `highest` \| `balanced` | `highest` | Quality of downloaded videos: the highest bitrate; or the highest bitrate not above 2 500 000, or the lowest if there is none |
| `gif_auto_limit_mb` | integer from 1 to 100 | `10` | Size limit (MB) for downloading GIFs automatically when saving a post |
| `show_save_button`, `show_marks` | boolean | `true` | The buttons (“Save post” and downloads) and the marks shown on X pages. The former `show_download_button` has been removed and is treated as an unknown field |
| `record_interactions` | boolean | `true` | Record the user's own likes, replies, reposts, quotes and bookmarks. When off, nothing more is recorded; existing records stay |
| `theme` | `system` \| `light` \| `dark` | `system` | Light or dark side panel |
| `language` | `system` \| `zh_CN` \| `en` | `system` | Interface language. `system`: Simplified Chinese when the browser's interface language is Chinese (including Traditional Chinese), English for all others |

- Missing or invalid fields take their default. This does not affect other fields and does not cause the file to be rewritten; it is written only when the user changes a setting.
- Writing changes only the fields the user changed; unknown fields are kept as they are.
- To add a setting, change this table first. Adding a setting with a default is a compatible change (§8).

## 2. Folder structure

```text
XPie-Workspace/
├── README.md                        # written by the extension from a template: folder structure and file formats
├── workspace.json                   # schema_version, workspace_id, settings
├── materials/x/{post_id}/
│   ├── meta.json                    # original text, author rest_id, link, times, media list with all bitrates, media file paths, source
│   ├── article.md                   # articles only: title, author, link to the original and text (§4.2)
│   └── note.json                    # translation (with its source), tags, personal note
├── media/                           # original media of saved posts, by type and month saved
│   ├── images/YYYY-MM/              #   YYYYMMDD_{handle}_{post_id}_{n}.jpg|png|webp
│   ├── gifs/YYYY-MM/                #   YYYYMMDD_{handle}_{post_id}_{n}.mp4
│   └── videos/YYYY-MM/              #   YYYYMMDD_{handle}_{post_id}_{n}.mp4
├── contacts/{rest_id}.json          # created only for users with a note or tags
├── published/{account_id}/YYYY-MM.jsonl   # posts the user published on X (intercepted by the extension)
├── interactions/YYYY-MM.jsonl       # the user's own likes, replies, reposts, quotes and bookmarks
└── social/{account_id}/
    ├── snapshots/followers/{time}.jsonl
    ├── snapshots/following/{time}.jsonl
    ├── events/YYYY-MM.jsonl
    ├── checks/YYYY-MM.jsonl
    ├── users.jsonl
    └── state.json
```

`{account_id}` is the `rest_id` of the signed-in account, so several accounts do not interfere with each other. Times in file names are UTC in the format `YYYY-MM-DDTHH-mm-ssZ` (colons are not allowed in Windows file names). The time in a snapshot's file name is `started` from its first line, to the second. If the same folder already has a file with that name, a number is added after the time, `_2`, `_3` and so on (for example `2026-12-19T08-00-00Z_2.jsonl`); `started` does not change.

## 3. Identifiers

- Users are keyed by `rest_id`. The handle is an attribute; when it changes, a `renamed` event is recorded.
- Posts are keyed by post ID.
- All time fields are ISO 8601 strings in UTC.

## 4. Saved posts

- `meta.json`: facts obtained from X. After saving, it does not change except to update media download status, complete an article's summary with its full text (§4.2), add `links` and `quoted` that were missing (§4.3) and complete a thread (§4.4). It contains at least:
  - `post_id` and `url` (link to the original post);
  - `posted_at` (time posted) and `saved_at` (time saved), kept separately;
  - `author`: `rest_id`, and the `handle` and `name` at the time of saving (later renames are not written back);
  - the original text, language, media list with all bitrates, and `source` (data channel).
- **Save order and completeness**:
  - First save: write `note.json` first (user content that comes with this save; not written if there is none), then `article.md` for an article (§4.2), and **`meta.json` last**. Only a translation can come with a save made on an X page; notes and tags are edited only on the manager page and are written to `note.json` separately afterwards. `meta.json` is the commit mark: if it exists, the save is complete and the interface shows it as saved.
  - A post folder with `note.json` but no `meta.json` is an interrupted save. When the index is rebuilt, it is listed as an unfinished save and the user is told; it does not count as a saved post and is not deleted automatically.
  - Media are then downloaded one by one, and `meta.json` records the download status of each; download progress is shown separately. Media files are written atomically: if one exists, it is complete. When status and file disagree, the file wins, and the status is corrected at the next write.
  - “Post saved” and “media complete” are judged separately. A saved post with missing media is marked in the index and the interface and is not treated as complete.
  - Replaying a task gives the same result as running it once: it writes what is not there yet and does not overwrite later changes (write tasks run in order).
  - Saving the same post again only fills in missing media; it does not overwrite an existing `note.json` or media already downloaded.
  - For how `note.json` is merged, see the field definitions below.
- The saved version is the archive: if the original is later edited or deleted, the extension does not detect it and does not update; the user can compare by following `url`.
- `note.json`: content the user adds through the extension. Translations come from X, with their source and time; they do not replace the original text.

### 4.1 Field definitions

Checked by the contract tests `tests/contract/material_*.test.ts`; the validator `material_validator.ts` can check a post folder directly. To add a field, change this section first.

Both files are JSON objects indented by two spaces, UTF-8 without BOM, LF only, with one LF at the end. Unless marked “optional”, **all** fields of every object are **required**; when creating a file, the extension writes only the fields listed in this section. Later versions may add optional fields; unknown fields met when reading or rewriting are handled as in §8.

Example `meta.json`:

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

| `meta.json` field | Definition |
| --- | --- |
| `post_id` | Numeric string, same as the folder name |
| `url` | Always `https://x.com/i/status/<post_id>` (without the handle, so it still works after the author changes it) |
| `posted_at`, `saved_at` | UTC times (§3): when the post was posted and when it was saved |
| `author` | `rest_id`: numeric string; `handle`, `name`: the values at the time of saving, non-empty string or `null`; later renames are not written back |
| `text` | Full original text (for long posts, the complete text), stored as is, not escaped or altered; at most 25000 characters |
| `lang` | Language code given by X (such as `en`, `zh`, `und`), `null` if there is none |
| `conversation_id`, `in_reply_to_post_id`, `quoted_post_id` | Numeric string or `null` |
| `article` | **Optional**, only for articles, see §4.2 |
| `links`, `quoted` | **Optional**: real addresses of the short links in the text; the quoted post. See §4.3 |
| `thread` | **Optional**, only when a thread was saved, see §4.4 |
| `media` | At most 20 items (an X carousel can have more than 4 images; 20 is a safe upper limit), in the order of the original post; at most 100 for articles, see §4.2; at most 400 for threads, see §4.4. Each item: `type`: `photo` \| `video` \| `animated_gif`; `url`: address of the image or cover under `https://pbs.twimg.com/`; `variants`: empty array for images, all bitrates for videos and GIFs, each with `url` (under `https://video.twimg.com/`), `content_type` and `bitrate` (non-negative integer or `null`); `file`: path of the media file relative to the workspace root, see “Location of media files” below; `status`: see the next table |
| `source` | Data channel, currently always `intercept` (passive interception, see the glossary); there may be new values later, see §8 |

| Media `status` | Meaning |
| --- | --- |
| `pending` | Waiting to download: set for images and GIFs when saving; for videos and GIFs over the limit, after the user clicks a download button such as “Download video”; set again for failed images and GIFs when the post is saved again |
| `downloaded` | The file has been written to `file` |
| `on_demand` | Not downloaded automatically, waits for the user to click a download button (videos; GIFs over the automatic download limit) |
| `failed` | Download failed, can be retried |

When status and file disagree, the file wins: a file that exists and is not 0 bytes is downloaded. An interrupted download may leave a 0-byte target file; readers treat it as missing, and the extension downloads it again and overwrites it next time.

**Location of media files**: `media/<type folder>/<YYYY-MM>/<YYYYMMDD>_<handle>_<post_id>_<n>.<extension>`.

- Type folder: `photo` → `images`, `animated_gif` → `gifs`, `video` → `videos`.
- `YYYY-MM` and `YYYYMMDD` are the UTC date of `saved_at`.
- `<handle>` is `author.handle` and is written only if it consists of letters, digits and underscores; if it is `null` or has other characters, the `<handle>_` part is left out.
- `<n>` starts at 1 and follows the order in `media`. Extensions: `jpg` / `png` / `webp` for images (taken from the image address, with `jpeg` written as `jpg`), `mp4` for videos and GIFs.
- Example: `media/images/2026-12/20261220_example_1870000000000000001_1.jpg`.
- The path is decided at the first save, written to `meta.json` and never changes (files are not renamed when the author is). Readers find files by the path in `meta.json` and do not work it out from file names.
- Files in `media/` are originals: to cut or edit one, the user copies it elsewhere first and does not edit it in place (edits are found by the check for outside changes). Readers ignore files in `media/` that no `meta.json` refers to.

| `note.json` field | Definition |
| --- | --- |
| `translation` | `null`, or an object: `text` (non-empty, at most 50000 characters), `target` (`zh-Hans` \| `zh-Hant` \| `en`; follows the user's settings on X, not XPie's interface language; a post has only one translation), `source_lang` (language code of the original), `engine` (currently always `x_grok`: the translation provided by X; there may be new values later, see §8), `translated_at` (UTC time when the extension first saw this translation; X does not say when it was translated) |
| `tags` | Array of strings, at most 50, each 1–50 characters with no whitespace at the start or end, no duplicates |
| `note` | Personal note, string, at most 10000 characters, may be empty |
| `thread_translations` | **Optional**, translations of the other posts of a thread, see §4.4 |

**How `note.json` is merged**:

- Saving on a web page (including saving again) can only bring a translation with it. If there is no `note.json`: write it only if there is a translation, as `{translation, tags: [], note: ""}`; without a translation, do not write it. If there is a `note.json`: only add the translation when `translation` is `null`; an existing translation, tags and note are never changed; if nothing changes, do not write.
- Tags and notes can only be changed on the manager page; each change is an atomic replacement of the single file `note.json`.

**Deleting a saved post**: only on the manager page. Delete, in order, the media files that belong to the post, `article.md` (if `meta.json` has `article`), `note.json`, `meta.json`, and finally the empty post folder. Media files whose file name has a different post ID are not deleted; if the folder has other files, it is kept. If interrupted, `meta.json` is still there and the saved post is still valid; missing media are treated as “file does not exist”.

**Other files in a post folder**: a post folder has only `meta.json` and `note.json`, plus `article.md` for articles; media are under `media/`. `*.crswap` is ignored; other files are not part of the contract and readers ignore them.

### 4.2 Articles

An X article is attached to a post. The saved item is still keyed by the post ID, and `text` in `meta.json` is the text of the post itself (usually just a link). Checked by the contract test `article_format.test.ts`.

`article` in `meta.json` (all fields required; if the post is not an article there is no `article`, and `null` is not written):

| Field | Definition |
| --- | --- |
| `id` | The article's own ID, numeric string, different from `post_id` |
| `title` | Title, at most 1000 characters, may be empty |
| `preview` | The summary given by X (start of the text), at most 2000 characters, may be empty |
| `full_text` | `true`: the same folder has `article.md`; `false`: only the summary was saved |

**Media**: `media` has the post's own media first (at most 20), then the cover, then the images in the text in order of first appearance; each address appears only once. Cover and images in the text are at most 80; any beyond that are written in the text as “not saved”.

**Completing**: when an item with only the summary is saved again and the full text is available, write `article.md`, then update `meta.json`: the four fields of `article` are replaced by the new ones, and new media are added at the end of `media`. `saved_at`, `text` and the order and paths of existing media do not change; file names of new media also use the original `saved_at`. Once `full_text` is `true`, the text, title and media list no longer change.

**Interrupted or missing**:
- `article.md` exists but `full_text` is `false` or there is no `meta.json`: the write was interrupted; not treated as having the full text; saving again writes it again.
- `full_text` is `true` but the file is missing: this is shown, and the file is not rebuilt automatically.

The fixed words the extension writes in `article.md` (`作者`, `原文`, `这里的内容没有保存` and so on) are always in Chinese and do not follow the interface language, because they are used to recognize content that was not saved when the text is read back.

`article.md` is Markdown in UTF-8 without BOM, LF only, with one LF at the end:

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

In the example, `标题` is the article's title and the last line is the start of its text. The fixed labels mean: `作者` author, `原文` original, `发布时间` time posted, `保存时间` time saved.

- The first line is `# <title>`, or `# 长文` (“article”) if there is no title. Without a name, the author is written as `@handle`; without a handle, only the name; without both, `rest_id`. The two times come from `meta.json`.
- The text starts after the first `---`. If there is a cover, it is the first item of the text.
- Blocks are separated by a blank line; consecutive list items of the same kind have no blank line between them.

| Content | How it is written |
| --- | --- |
| Heading, subheading | `## `, `### ` |
| List | `- `; `1. `, `2. ` and so on, numbered from 1 again after other content in between |
| Quote | Every line starts with `> ` |
| Bold, italic, both | `**text**`, `*text*`, `***text***`; punctuation and whitespace at the ends go outside the marks. When formatted text directly follows other formatted text, the second part gets no marks; nor does text that spans a line break |
| Link | `[text](address)`, only `http` and `https`; no bold inside links |
| Line break within a paragraph | Two spaces at the end of the line; blank lines are not kept. Line breaks in headings become spaces |
| Code | Fenced, with the language; the fence has one more backtick than the longest run of backticks in the code, and at least three |
| Divider | `---` |
| Image | `![caption](../../../media/images/…)` |
| Video, GIF | `[视频](../../../media/videos/…)` (“video”), `[GIF](../../../media/gifs/…)`; with a caption, `[视频：caption](…)`. If the video has not been downloaded, this file does not exist yet |
| Embedded post | `<https://x.com/i/status/<post ID>>` on its own line |
| Content that can't be saved | `（这里的内容没有保存，请看原文）` (“the content here was not saved; see the original”); with a caption, `（这里的内容没有保存，请看原文：caption）` |

Characters in the text that happen to look like Markdown are escaped with a backslash, so they appear as in the original. No text is lost; formatting that can't be expressed may be lost. Text, captions, code and link addresses together are at most 200,000 characters and 5000 blocks; anything beyond is treated as having only the summary.

### 4.3 Links and quoted posts

Defined on 2026-12-28 as a compatible change (§8), without a version increase. When there is nothing to write, these two fields are left out; `null` or an empty array is not written. Posts saved earlier do not have them and are still valid.

`links`: array of objects, at most 100, in order of first appearance in the text, with no duplicate `url`.

| Field | Definition |
| --- | --- |
| `url` | The short link in the text, starting with `https://t.co/`, written as in `text` |
| `expanded_url` | The real address given by X, only `http` and `https`, at most 4096 characters; an item that does not qualify is left out entirely |

- `text` is still stored as is, with no replacement. The short links of the media themselves are not in `links`.

`quoted`: written only if X's response at the time of saving contained the quoted post; if not (deleted, not visible), there is only `quoted_post_id`.

| Field (required unless noted) | Definition |
| --- | --- |
| `post_id` | Same as `quoted_post_id` |
| `posted_at`, `author`, `text`, `lang` | Same rules as the fields of the same name in `meta.json` (§4.1) |
| `links` | **Optional**, same rules as above, for `quoted.text` |
| `article_title` | **Optional**, the title when the quoted post is an article, at most 1000 characters (its text is just a link) |

- It does not include the quoted post's images and videos, or the post it quotes in turn. To keep those, save it as an item of its own.
- **Added when saving again**: if a saved post has no `quoted` or `links` and this save has them, they are added; for `links`, only those whose `url` appears in the saved `text`. What is already there is not changed.

### 4.4 Threads

Defined on 2026-12-30 as a compatible change (§8), without a version increase. Checked by the contract test `thread_format.test.ts`; what the extension writes is checked by the acceptance test `thread_material.test.ts` with the same validator. For the implementation, see [materials](../../docs/modules/materials.md).

A thread (the author replying to themselves post after post, starting from the first) is saved as one item, keyed by the post ID of the **first** post. All the usual fields of `meta.json` are those of the first post; the second and later posts are in the optional field `thread`. When it is not a thread there is no `thread`, and `null` is not written.

```json
"thread": {
  "complete": false,
  "posts": [
    { "post_id": "1870000000000000002", "posted_at": "2026-12-18T15:31:00.000Z", "text": "@reader 第二条", "lang": "zh", "quoted_post_id": null, "media": [1, 2], "reply_prefix": "@reader " }
  ]
}
```

| `thread` field | Definition |
| --- | --- |
| `complete` | `true`: when saving, X showed that nothing follows, and every post from the first to the last was connected; `false`: may be incomplete |
| `posts` | 1–199 items in reply order, with no duplicate `post_id`, not including the first post |

| Each item of `posts` (required unless noted) | Definition |
| --- | --- |
| `post_id`, `posted_at`, `text`, `lang`, `quoted_post_id` | Same rules as the fields of the same name in `meta.json` (§4.1) |
| `media` | Positions of this post's media in the top-level `media`, starting at 0, in the order of the original post, no duplicates; empty array if there is no media |
| `reply_prefix` | **Optional**: the “@someone ” that X adds at the start of `text` and does not show on the page (there can be several; includes the trailing space). `text` is still stored as is; this part is removed when showing it. An @ the user wrote does not count |
| `links`, `quoted` | **Optional**, same rules as §4.3 |
| `article_title` | **Optional**, the title when this post is an article, 1–1000 characters. Its text is not saved; to keep it, save it as an item of its own |

- The author is the same as that of the first post and is not repeated; the conversation ID is the ID of the first post.
- **Media**: media of all posts are in the top-level `media`, after those of the first post; each address appears only once. With `thread`, `media` has at most 400 items. The post ID in file names is that of the first post, and the number is the position in `media`, so the rules for downloading and deleting stay the same.
- **Translations**: the first post's is still in `translation` of `note.json`; the others are in the optional field `thread_translations`, keyed by post ID, with the same object as `translation` as the value. If there are none, the field is not written. Tags and the note are about the whole thread.

**Saving again**:

- Posts are only added at the end of `thread.posts`; existing ones are not changed, deleted or reordered. `saved_at` and the order and paths of existing media do not change. Posts the author adds later are added the same way.
- If only the first post was saved before, `thread` is simply added; tags and the note are kept. Clicking “Save post” for the single post of a saved thread does not affect `thread`.
- If the last saved post is not found in the thread as read this time, nothing is added.
- `complete` is updated for the result after adding; when nothing is added, `true` is not changed back to `false`.
- Translations are only added where missing; existing ones are not changed.
- If a post in the middle can't be saved, or the limit on posts, media or the size of a single write task is reached, nothing is written from that post on, and `complete` is `false`.

**Interrupted**: `note.json` is written first and `meta.json` last (§4). If `thread_translations` has posts that are not in `thread`, the write was interrupted; readers ignore them, and saving again adds the posts.

## 4a. Integrity

- Files are written with `createWritable()` (to a temporary file that replaces the original on close); JSONL is only appended to.
- When writing is interrupted, the browser may leave a temporary file `<file name>.crswap`. It is not data and can be deleted. Readers ignore `*.crswap`; after getting the write lock, the extension cleans up the temporary files of files it did not finish writing.
- An interrupted write may also leave a 0-byte target file (the browser creates an empty file first, then writes the content). A 0-byte `meta.json`, `note.json` or `article.md` is treated as missing, and the extension may write it again; for media see §4.1, for `workspace.json` see §1. A file the extension wrote that later became 0 bytes still counts as changed from outside.
- The extension records the modification time of every file it writes. When a scan finds that a file was changed or deleted from outside, it tells the user and **does not overwrite or repair it automatically**.
- When the folder the user chooses again is not the same folder (for example, a restored backup with the same `workspace_id`), the earlier record of modification times is discarded and the folder is treated as opened for the first time.
- This check relies on `lastModified` and is best effort: it finds common accidental edits and deletions but can't prevent concurrent writes (see §1 on use on one computer).
- The formats are checked by contract tests.

## 5. Social data

### 5.1 Snapshots

The first line is the start record, each line in the middle is one user (only the ID and a few key fields), and the last line is the end record:

```jsonl
{"_meta":true,"kind":"followers","account_id":"123","started":"2026-12-18T15:30:00Z","source":"rest"}
{"id":"44196397","handle":"example"}
{"id":"783214","handle":"another"}
{"_meta_end":true,"finished":"2026-12-18T15:31:12Z","complete":true,"count":2}
```

Field definitions (checked by the contract tests `tests/contract/snapshot_*.test.ts`):

| Line | Fields (all required, no others) |
| --- | --- |
| First line | `_meta`: `true`; `kind`: `followers` \| `following`, same as the folder name; `account_id`: numeric string, same as the folder name; `started`: UTC time; `source`: `rest` \| `graphql` \| `intercept` \| `scroll` (see the [glossary](../../docs/glossary.md)) |
| User line | `id`: numeric string; `handle`: non-empty string, the handle at the time of the sync. Other profile data is in `users.jsonl` (§5.4) |
| Last line | `_meta_end`: `true`; `finished`: UTC time, not before `started`; `complete`: boolean; `count`: non-negative integer, the number of users after removing duplicates by `id` |

UTC times may be written to the second or the millisecond (`2026-12-18T15:30:00Z`, `2026-12-18T15:30:00.000Z`). To add a field, change this section first.

- The first line `_meta` is not changed once written; a file has only one, and resuming does not write another.
- The last line `_meta_end` is the only authoritative end record of that sync and must be the last line of the file; a file has at most one.
- **A snapshot without a valid `_meta_end` is always treated as incomplete.**
- `complete: true` means **collection finished**, if and only if: the list was read from the start to the last page; there were no unreadable pages on the way; and `count` equals the number of user lines after removing duplicates by `id`. It does not prove the exact set of the list at a single moment (the list may change during the sync).
- **Only snapshots with `complete: true` are used to work out who was lost**; incomplete ones are used only to find new people. People missing from a complete snapshot must be rechecked before an unfollow event is recorded (§5.2).
- When interrupted (429, account changed, cancelled by the user), `_meta_end` is not written; resuming appends to the same file, with the same `source` as the first line. Resuming may write the same user again; readers remove duplicates by `id`. If resuming is given up and a new sync starts, the old file keeps having no last line, that is, it stays incomplete.
- Unreadable pages are not written as user lines.

### 5.2 Relationship events `events/YYYY-MM.jsonl`

The only record of relationship changes as facts, append-only.

| `type` | Meaning |
| --- | --- |
| `followed_me` / `unfollowed_me` | The other person followed / unfollowed me. `unfollowed_me` is recorded only after they were missing from a complete snapshot and a recheck with `friendships/lookup` confirmed it |
| `i_followed` / `i_unfollowed` | I followed / unfollowed the other person (recorded after the user does it by hand on X; if found from a snapshot, it must also be confirmed by a recheck) |
| `renamed` | The handle or name changed |
| `unavailable` | Not found several times in a row (deactivated, suspended, deleted); does not count as an unfollow |

Each record: `{"record_id","type","user_id","at","prev_seen","source"}`. `at` is when the change was observed (for unfollow events, when the recheck confirmed it), and `prev_seen` is when the earlier state was last confirmed; the real change happened between the two. Events record only confirmed changes; recheck results (including “still there” and “recheck failed”) are in §5.3.

### 5.3 Recheck records `checks/YYYY-MM.jsonl`

One record per person per recheck, append-only: `{"record_id","kind","user_id","result","at","source"}`.

| Field | Meaning |
| --- | --- |
| `kind` | Direction of the relationship: `followers` (whether they follow me) \| `following` (whether I follow them) |
| `result` | `present` still there \| `absent` no longer there \| `not_found` no such user \| `failed` recheck failed (429, endpoint unavailable, unreadable) |
| `at` | When the result was obtained |

The relationship state of each (user, `kind`) is obtained by replaying snapshots, recheck records and events in time order:

| Current state | Observation | New state | Written |
| --- | --- | --- | --- |
| Any | Appears in any snapshot | `present`, last confirmed time updated | `followed_me` / `i_followed` if new |
| `present` | Missing from a complete snapshot | `pending` | — |
| `pending` | Recheck `present` | `present`, last confirmed time updated | Recheck record |
| `pending` | Recheck `absent` | `gone` | Recheck record + `unfollowed_me` / `i_unfollowed` (`prev_seen` is the last confirmed time) |
| `pending` | Recheck `failed` | `pending` (the interface shows “not seen this time”) | Recheck record |
| `pending` | Recheck `not_found` | `pending`; `unavailable` after several times in a row (does not count as an unfollow) | Recheck record; an `unavailable` event when it becomes `unavailable` |
| Any | The user follows / unfollows on X (intercepted write) | `present` / `gone` (`following` direction only) | `i_followed` / `i_unfollowed` |

At the end of every sync, everyone in `pending` is rechecked, not only those newly missing this time.

### 5.4 `users.jsonl`

The latest profile of each user (handle, name, bio, follower count, following count, whether verified and so on), rewritten as a whole after each sync (atomic replacement).

### 5.5 `state.json`

The current relationship table, the last time of each kind of sync, and the resume cursor.

- The relationship table (including each person's state and last confirmed time) and the sync times can be rebuilt from snapshots, recheck records and events (§5.3).
- The resume cursor is running state and can't be rebuilt (snapshots and events do not record page cursors). If it is lost or damaged, the sync starts over; the old incomplete snapshot is kept and is not used to work out who was lost.

## 5a. User profiles

`contacts/{rest_id}.json`: created when the user first adds a tag or note to someone. JSON indented by two spaces, with one LF at the end; checked by the contract test `contact_format.test.ts`.

| Field (all required) | Definition |
| --- | --- |
| `rest_id` | Numeric string, same as the file name |
| `handle`, `name` | The values when the profile was last saved, non-empty string or `null` |
| `tags`, `note` | Same rules as in the `note.json` of saved posts (§4.1) |
| `created_at`, `updated_at` | UTC times: when it was created; when the tags or note were last changed |

- Written only when the tags or note change. After both are cleared the file stays, and the interface does not list the person under “With notes”.
- Unknown fields are kept as in §8.

## 6. Interaction log

`interactions/YYYY-MM.jsonl`, append-only; the year and month are the UTC date of `at`. Only the user's own actions, and only once X confirms them; checked by the contract test `interaction_format.test.ts`.

| Field (all required) | Definition |
| --- | --- |
| `record_id` | For replies, quotes and reposts, derived from the new post's ID (`reply_<ID>` and so on); for likes, bookmarks and the three undo actions, `type_postID_milliseconds`, fixed when generated |
| `type` | `like` \| `unlike` \| `reply` \| `quote` \| `repost` \| `unrepost` \| `bookmark` \| `unbookmark` |
| `direction` | Currently always `out` (started by me); `in` (started by the other person) is reserved for later |
| `post_id` | The post interacted with |
| `created_post_id` | The user's own post created by a reply, quote or repost; `null` for others |
| `user_id`, `handle` | The other person's `rest_id` and their handle at the time; `null` when unknown |
| `my_handle` | The account signed in at the time; `null` when not available. Records of several accounts are in the same file and are told apart by this |
| `text` | The text the user wrote in a reply or quote, at most 25000 characters; `null` for others |
| `post_excerpt` | Start of the original post, at most 200 characters (never cut in the middle of a character); the title if the original is an article (its text is just a link); `null` when unknown |
| `at` | UTC time: for replies and quotes, when the new post was published; for others, when the response was seen |
| `source` | Currently always `intercept` |

- Undoing does not delete the earlier record; it appends an `unlike`, `unrepost` or `unbookmark`. When shown, it cancels out the latest earlier `like`, `repost` or `bookmark` of the same `post_id` that has not been undone; one with no match is simply not shown.
- Several records of the same batch are written together, with duplicates removed by `record_id` before writing (§1).

## 7. What the workspace `README.md` must contain

The whole file is in English first, then Chinese. The two parts say the same and do not follow the interface language. The English part starts at the line `# XPie workspace` and the Chinese part at the line `# XPie 工作空间`. The only Chinese in the English part is the fixed words used in `article.md`, in backticks and with their meaning explained.

- This folder is managed by XPie; do not change the files in it.
- `media/` holds the original media of saved posts, by type (images, GIFs, videos) and month saved; to cut or edit one, copy it elsewhere first and do not edit it in place. The post ID in a file name opens the original post: `https://x.com/i/status/<post ID>`.
- `gifs/` holds mp4 files: an X GIF is really a silent looping mp4, and keeping it as is gives the best quality and smallest size; if a `.gif` is needed, convert it with another tool.
- The folder structure and the format of each file (consistent with this contract), including every setting in `workspace.json` (§1.1). Folders the product does not write yet are marked as coming in a later version.
- Threads (§4.4): `complete` and `posts` of `thread`, `reply_prefix`, media positions, and `thread_translations` in `note.json`; how to complete the thread when `complete` is `false`.
- `*.crswap` and 0-byte files are left by interrupted writes and are not data: `.crswap` can be deleted, and the extension downloads 0-byte media again (§4a, §4.1).
- The folder contains other people's posts and private notes and should not be shared; later versions will also have follower and following relationships.

After the extension updates the template, the `README.md` in an existing workspace is updated only if the extension wrote it and it has not been changed from outside since; otherwise it is left as is. Whether the extension wrote it is decided by the write record in the browser: after changing computers, or if browser data was cleared, there is no record, and the file is also left as is.

## 8. Versions

`schema_version` in `workspace.json` is an integer. The current version is 1.

| Workspace being opened | What happens |
| --- | --- |
| Version 0 | Format used during development: refuse to open, change no files, ask the user to choose a new folder |
| Same as the version the extension supports | Open |
| Lower than the supported version (1 or above) | Migrate, see below |
| Higher than the supported version | Refuse to open, change no files, ask the user to update the extension; there is no read-only mode |

The same check applies when choosing a folder and in regular checks of the environment.

**Compatible changes** do not increase the version: new optional fields, new folders, new settings with defaults, and new values of `source` and `engine` (lowercase letters, digits and underscores, 1–32 characters). All other changes are incompatible and increase the version by one, including new values of `type`, `status` and `target`.

**Unknown content** (`workspace.json`, `meta.json`, `note.json`, `contacts/*.json`, including nested objects such as `author`, `media[]`, `variants[]` and `translation`):

- When reading, unknown fields are ignored and do not make a file invalid; `source` and `engine` accept any valid identifier.
- When rewriting an existing file, unknown fields and values are kept as they are; unknown folders and files are not touched (for deleting saved posts, see §4.1).
- Known fields are checked as usual; a missing required field still makes a file invalid.
- The interaction log is only appended to, and existing lines are not rewritten; unknown fields in a line are ignored.

**Migration**: the first version has nothing to migrate from. Migration will be implemented by the extension that introduces version 2, under these rules.

- Before migrating, back up the affected files to a backup folder in the workspace (its name will be defined with the first migration). If migration fails, restore the backup, write no files and tell the user. Update the version number in `workspace.json` last, after everything else is done.
