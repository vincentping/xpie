# XPie User Guide

English | [简体中文](trial_guide_zh.md)

For version: 0.2.0

XPie is a small tool in Chrome's side panel. It does two things:

- **Saves posts**: save useful posts from X to a folder on your own computer, with their text, translation, images and videos. Add tags, write notes and search them anytime, even offline.
- **Remembers people**: write notes about people on X and keep a record of your interactions with them. Open someone's profile or post, and the side panel shows what you wrote about them and what you have talked about.

Your data stays on your computer and is not uploaded. See the [privacy policy](privacy_policy.md).

## Before you start

- **What you need**: desktop Chrome or Edge, version 122 or later. Tested on Windows; not yet verified on macOS.
- **Interface language**: follows your browser's language by default. You can also choose 简体中文 or English for “语言 / Language” under “Settings → Appearance”. X pages that are already open change when you return to them.
- **It does not act on X for you**: XPie never likes, follows, reposts or posts on its own, and does not request extra posts from X. However, X makes no promises about third-party extensions, so we can't guarantee that using one carries no risk at all for your account.
- **When X changes its site, some features may stop working for a while.** What is already saved in your folder is not affected.

## Install

### From the Chrome Web Store or Microsoft Edge Add-ons

This is the recommended way; XPie then updates itself.

1. Open the store page for your browser and click the button to add XPie:
   - Chrome: [Chrome Web Store](https://chromewebstore.google.com/detail/xpie/feelbjmcihnafngaofijmnlmjjcfalje)
   - Edge: [Microsoft Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/xpie/pklbfmkpcecmimoipgmkkellkoiogggd)
2. Click the puzzle icon in the toolbar and pin XPie.
3. **Reload any X pages that are already open.**

If Enhanced protection is on in Chrome, you may see “This extension is not trusted by Enhanced Safe Browsing” when installing. It means XPie is not yet on Chrome's trusted list, not that a problem was found. If you opened the store from the link above, you can click “Continue to install”.

If you use both Chrome and Edge, do not let them use the same XPie folder at the same time.

### From a zip file

Most people don't need this. Use it if you can't open the store, or want a new version that is still waiting for store review.

1. Download the latest `xpie_<version>.zip` from [Releases](https://github.com/vincentping/xpie/releases). Create a folder for the XPie program, for example `XPie app`, and unzip the file into it. **Do not move or delete this folder after installing**, or XPie will stop working.
2. Type `chrome://extensions` in Chrome's address bar and press Enter.
3. Turn on “Developer mode” in the top right corner.
4. Click “Load unpacked” and choose the folder you just unzipped into (you can see `manifest.json` in it).
5. Click the puzzle icon in the toolbar and pin XPie.
6. **Reload any X pages that are already open.**

## First use

1. Open x.com and log in, then click the XPie icon in the toolbar. The side panel appears on the right.
2. Click “Choose folder” and **create a new, empty folder** just for XPie, for example `XPie library`. Do not choose the folder that holds the program.
3. When the browser asks, allow XPie to edit files.
4. Click “Get started”, then reload the X page once more.

Once you have chosen a folder, XPie automatically records your own likes, replies, reposts, quotes and bookmarks. If you don't want this, turn off “Record my interactions” in the settings.

After restarting the browser, if the side panel says that XPie needs your permission again, click “Restore access”. When the browser gives you a choice, choose to allow it on every visit, and you won't have to do this again.

**Where to put the folder**

- Do not put it in a synced location such as OneDrive, iCloud, Dropbox or Nutstore. Syncing may change files at the same time as XPie.
- On Windows, “Desktop” and “Documents” may already be synced by OneDrive. If you are not sure, put it somewhere else, for example `D:\XPie library`.

## Everyday use

### Saving posts

A new button with the XPie logo, “Save post”, appears under each post. Click it, and the text, translation and images are saved to your folder, along with GIFs up to 10 MB.

- **Videos are not downloaded by default.** After saving, “Download video” appears next to the button; click it when you need the video. To download videos every time, turn on “Download videos automatically when saving” in the settings.
- If a post quotes someone else's, the quoted author and text are saved with it, but not the images and videos. When the quoted post has images or videos, “Save quoted post” appears under the quoted card; click it to save that post as an item of its own.
- Single files over 500 MB are not downloaded.
- **Open an article before saving it**, so that the title, text and images are all saved. If you save it straight from the home timeline or search results, you only get the title, summary and cover, and the button changes to “Summary saved”. Open the article and click “Save full article” to complete it.
- **A thread can be saved in one go.** When an author keeps replying to themselves in a row, open the first post and you will see “Save thread”. The whole thread is saved as one item that you can read in order in the side panel. X does not show all of a long thread at first: click “Show replies” at the end of the thread, then click “Save thread”. It is fine to have saved only part of it: the button changes to “Complete thread”; click it again and the new posts are added at the end.
- **Keep the side panel open while saving.** When it is closed, posts wait in a queue and are written to your folder the next time you open it.

**How is this different from X bookmarks?** A bookmark only marks the post on X. If the original is deleted, you can't see it any more. “Save post” keeps the content on your own computer, so it stays even if the original is deleted. The two don't affect each other: bookmarking does not save the post, and saving does not add a bookmark. When you bookmark a post, XPie only adds a line to your interaction history; see “Remembering people” below.

### Finding and organizing

- In the side panel you can search text, translations, tags, notes and authors, or show only images, GIFs or videos.
- Click a saved post to see its text and translation, add tags and write a note. Press Enter after typing a tag; notes save automatically.
- Drag the edge of the side panel to make it wider. When it is wide enough, the list and details appear side by side.
- Text too small? Click inside the side panel, then press Ctrl with + to zoom in, - to zoom out, or 0 to reset (Cmd on Mac). Click the panel's content first: otherwise, or if you click the title bar at the very top, the X page zooms instead. The size is remembered in this browser, so set it again on a new computer.
- Do not edit the files in the folder directly. To edit an image or video, copy it somewhere else first.
- To post a saved video or image on X: open the saved post in the side panel and click “Copy path” next to the media. On X, click to upload, go to your XPie folder in the window that opens (from the second time on, it is usually already there), paste the path into the “File name” box and press Enter. The file is now selected. (Verified on Windows. On a Mac you can try pressing Cmd+Shift+G and then pasting; this has not been verified.)

### Remembering people

Click “People” in the side panel.

- **Open someone's profile or post**, and the side panel shows them right away: the tags and note you wrote about them, your interactions with them, and the posts of theirs you have saved. When you open a reply, it shows the person who wrote the reply.
- **Write tags and notes**: press Enter after typing a tag; notes save automatically. The other person can't see what you write.
- **Find people**: type a name, tag or note in the search box. On the home timeline, people under “Interacted” and “With notes” are listed below; while you are viewing someone, click “Everyone” to see them.

**What interaction history records**

- Only what you do yourself: likes, replies, reposts, quotes and bookmarks. Replies and quotes are recorded together with the text you wrote. After you undo a like, repost or bookmark, the side panel no longer shows that entry, but the record stays in your folder. If you delete a reply of yours on X, what was already recorded is not deleted.
- Not what others do to you, and not follows, direct messages or the ordinary posts you publish.
- Only what you do after installing XPie, in this browser. Earlier interactions, and those on your phone, are not included.
- Interactions are also recorded while the side panel is closed, and written to your folder the next time you open it. When too many are waiting, a mark appears on the XPie icon in the toolbar; just open the side panel. If you never open it, later interactions can't be recorded.
- If you don't want this, turn off “Record my interactions” in the settings. What is already recorded is not deleted.

### Translations

Translations come from X itself; XPie does not translate anything. When X provides a Chinese or English translation, it is saved with the post. Translations into other languages are not saved, and if X provides no translation, only the original text is saved.

X decides whether the translation is in Chinese or English: Chinese if X's display language is Chinese, English if it is English. XPie's own interface language makes no difference. Each saved post has only one translation, and one that is already saved is not replaced by a later one.

**A post is not translated automatically?** Open the post, click X's own translate button, and click “Save post” once you see the translation. The translation is saved with it. If the post is already saved, click “Saved” again after translating to add the translation. Note:

- The home timeline usually has no translate button; you have to open the post. To get Chinese translations, X's display language also has to be set to Chinese first.
- Once a translation is saved, a “Translated” mark appears next to the button. Occasionally a translation is not saved; we have seen this with a Japanese post. The text and images are not affected.

**English posts are never translated into Chinese automatically?** This is usually because English is ticked in X's own language settings, in the list of languages for apps and posts. To have X translate them automatically, tick Simplified Chinese there first, then untick English. Note:

- It may take a few minutes to work, and you need to reload the page before translations appear.
- X's display language may change to Chinese as well.

### Marks on X pages

Posts that are saved, are translated or have a note show marks. X's page code is technically able to read these marks, but not the content of your tags and notes. If you don't want them, turn them off in the settings. After that, once you reload the page, “Saved” and “Download video” are no longer shown either; you can download videos from the side panel.

## Backing up and changing computers

Your saved posts, notes about people and interaction history are all in the folder you chose, so **copying the whole folder is a backup**. We suggest copying it to an external drive or similar from time to time.

To move to a new computer:

1. On the old computer, open the side panel, check that “Waiting to be written” in the settings is 0, then close the browser.
2. Copy the whole XPie folder to the new computer.
3. Install XPie on the new computer, click “Choose folder” and choose the folder you copied. Your saved posts, tags, notes, interaction history and settings all come back.

A folder can be used in only one browser on one computer at a time.

To restore a backup: click “Change folder” in the settings and choose the backup folder. Anything saved after the backup is not in it, so keep your original folder before restoring.

## Updating

### Zip version

1. Check that “Waiting to be written” in the settings is 0.
2. Empty the program folder and unzip the new file into **the same folder**. Do not touch your XPie library folder.
3. At `chrome://extensions`, click the reload button on the XPie card.
4. Reload any X pages that are already open.

**Do not remove XPie and install it again**: removing it deletes saved posts and interactions that are not in the folder yet, and you would have to choose the folder again.

### Moving from the zip version to the store version

1. Check that “Waiting to be written” is 0.
2. Remove the zip version at `chrome://extensions`.
3. Install from the store and choose your existing XPie library folder.

**Do not enable both versions at the same time**, or they will both write to the same folder. The store version updates itself from then on.

## Common questions

| What you see | What to do |
| --- | --- |
| No “Save thread” | It only appears when you open the first post of the thread, not on the home timeline or in search results. If it is still missing, reload the page |
| No button under posts | Reload the X page, and check that “Show the “Save post” button” is on in the settings |
| A message says “Reload the page and save again” | Reload the X page and click again |
| It keeps showing “Queued” | Open the side panel and follow what it says |
| The “People” page keeps showing “Loading…” | Reload the X page |
| Nothing is recorded after a like or reply | Check that “Record my interactions” is on in the settings. Interactions are recorded only from when you reload the X page |
| A message says the folder is gone | Put the folder back, or choose it again |
| The side panel says it is view-only | XPie is saving from another window. Close the side panel in that window |
| A message says “Files changed outside XPie” | Another program changed files in the folder. XPie will not overwrite them. Check them under “Changes made outside XPie” in the settings and click “Got it”; only then does XPie write to those files again |
| Posts can't be saved after X changes its site | Tell us, and include diagnostics |

## Known issues

**After clicking X's translate button, the saved post has no translation.** This happens occasionally. So far we have seen it with only one Japanese post, and the cause is not known yet. The text and images are not affected. Look for the “Translated” mark next to “Saved”: if it is not there, the translation was not saved. Try reloading the page, translating again, and clicking “Saved” again once the translation appears. This is not guaranteed to work.

**A thread keeps showing “Partly saved”, and clicking “Complete thread” changes nothing.** There are two cases. What is already saved is not affected in either:

- **You did not open it from the first post.** When you open the last post of a thread, XPie can't tell whether more follows and tells you to click “Show replies”, but the page has no such button. Open the first post, then click “Complete thread”.
- **The thread is too long.** A thread can have up to 200 posts and 400 images and videos, and fewer posts if each is several thousand characters long. The rest can't be saved with it. If you want those posts, open them on X and click “Save post” on each.

## Feedback

Send a direct message to [@totoismi](https://x.com/totoismi) on X.

Please tell us what you did, what you saw and what you expected. If there was an error, export a file under “Settings → Diagnostics” and send it along. It does not contain posts, notes, accounts or folder names, and you can view its full text before sending.

If you take screenshots, check them for other people's posts, your private notes and your interaction history.

## If you stop using XPie

1. Remove XPie at `chrome://extensions`. Its data in the browser is deleted with it.
2. Your XPie library folder is **not** deleted; whether to keep it is up to you. Besides saved posts, it holds your notes about people and your interaction history. The files are ordinary text, images and videos, and you can open them without XPie.
