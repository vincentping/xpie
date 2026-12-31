# Changelog

English | [简体中文](CHANGELOG_zh.md)

Versions are numbered `0.x.y`: y goes up for fixes, x for new features. Release notes for users come with each release.

## 0.2.0 (2026-12-31)

- Zoom the side panel: click inside it, then press Ctrl (Cmd on Mac) with +, - or 0.
- The side panel no longer shows the short link X adds to the end of posts with images or videos.

## 0.1.0 (2026-12-31)

The first trial version. Needs Chrome or Edge, version 122 or later.

- Saving posts: click “Save post” on a post on X (or “Save quoted post” on the one it quotes) to save its text, author, link, images, GIFs and the translation X provides (Chinese or English) to a folder the user chose. For videos, click “Download video” after saving, or turn on automatic downloads.
- Threads: when an author keeps replying to themselves, click “Save thread” on the post's own page to save the whole series as one item and read it in order in the side panel. If X has not shown all of it, XPie says it may be incomplete; click “Show replies” and complete it.
- Articles: open an article to save its full text as `article.md`. If it has not been opened, only the summary is saved.
- Library page: search and filters, list and media wall, original text and translation, tags, notes, copying paths, deleting. Works offline.
- People page: add tags and notes to X users; it follows your browsing and shows the person you are viewing.
- Interaction history: records the user's own likes, replies, reposts, quotes and bookmarks. Can be turned off.
- Marks on X pages for posts that are saved, are translated or have a note. Can be turned off.
- Saving a post that quotes another also saves the quoted post's author, time and text. Short links in the text are shown as, and open, the real addresses.
- Notes are kept as drafts while you type: closing the side panel right after writing loses nothing, and the draft is written to the file the next time it opens. If another program changed the file, it is not overwritten.
- After switching to a backup of the folder, XPie works as usual and does not report every file in the backup as changed.
- When something can't be saved, XPie says why on the spot. When too many interactions are waiting, the toolbar icon shows a reminder; if any were missed, XPie says how many and since when.
- Feedback: send a direct message to @totoismi on X.
- Settings, appearance and diagnostics export.
- After an update, the toolbar icon shows a dot and the side panel says which version is running. XPie does not check for new versions online. “About” links to the project page and GitHub.
- The interface comes in English and Simplified Chinese. It follows the browser by default and can be changed in the settings.
- The workspace format is final as `schema_version` 1. Version 0, used during development, can no longer be opened and is not migrated. Fields added by later versions are kept as they are by this one.
- Only data needed by existing features is read: follower and following lists are not read, and posts and users you browse are not cached until a folder is chosen.
