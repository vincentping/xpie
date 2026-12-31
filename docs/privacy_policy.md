# XPie Privacy Policy

English | [简体中文](privacy_policy_zh.md)

Effective date: December 31, 2026. Applies to XPie 0.1.0 and later.

XPie is a browser extension for Microsoft Edge and Chrome that helps you save useful posts from X (Twitter) to a folder on your own computer, and keeps your notes about people on X and your interactions with them. It is made by an individual developer and is not affiliated with X Corp.

**In short: your data stays on your own computer. XPie has no server, does not upload your data, and does not track how you use it.**

## What XPie reads

While you browse x.com, XPie reads content the page has already received:

- Posts: the text (including articles you have opened), the translation X provides (Chinese or English), the time posted, the addresses of images and videos, and which post it replies to or quotes;
- When you click X's translate button, the translation X returns and which post it belongs to;
- Public account information: account ID, username, display name, and the numbers of following and followers.

This comes from the home timeline, posts, profiles, search results, bookmarks and lists you browse. XPie starts keeping the posts and people you have seen temporarily in the browser only after you choose a folder to save to.

**Your own interactions.** When you like, reply, repost, quote or bookmark on X, or undo a like, repost or bookmark, XPie reads the content and result of that action. Once X confirms it, XPie records:

- what you did, when, and on which post;
- the other person's account ID and username, and the start of their post (up to 200 characters; for an article, its title);
- for replies and quotes, the text you wrote;
- the username you were signed in with (taken from the “Profile” link on the left of the X page).

When you undo a like, repost or bookmark, the side panel no longer shows the original entry, but both records stay in your folder. If you delete a reply of yours on X, what was already recorded is not deleted.

Interaction history is on by default. It starts only after you choose a folder, and you can turn it off in the settings at any time. It records only what you do, not what others do to you.

**Who you are viewing.** While the side panel is open, XPie checks the address of the current tab to tell whose profile or post you are viewing, so that it can show your notes about them. XPie can only see addresses on X (including X images and videos opened on their own). It cannot see those of other sites, and it does not save the addresses you visit.

XPie **does not read** your password, cookies or direct messages, and does not record what you do on other sites.

## Where data is kept

| Place | What | How long |
| --- | --- | --- |
| The folder you chose | Posts you saved (for a post that quotes another, also the quoted author and text), translations, images, GIFs and videos; the tags and notes you wrote about posts and people; your interaction history; XPie's settings | Until you delete it |
| XPie's own storage in the browser | Recently seen posts (up to 5,000, used when you click “Save post”); which posts make up recently seen threads (up to 500 threads, post IDs only, used when you click “Save thread”); the account ID, username and display name of recently seen people (up to 5,000); saved posts and interactions waiting to be written to the folder; notes you just wrote that are not in the folder yet; the search index of your library; recent errors (up to 200, without post content or accounts) | The oldest are deleted when there are too many; the browser deletes everything when you remove the extension |

The files in the folder are not encrypted. Anyone who can use your computer can open them. If you put the folder in a synced location such as OneDrive, that service uploads the files to its servers, which XPie does not control.

## What data is used for

Only for the features you see: saving, showing, searching and organizing your saved posts, showing your notes about people and your interactions with them, and marking on X pages which posts you have already saved.

XPie does not sell data, does not use it for advertising or to assess credit, and does not pass it on to any third party.

This policy applies to XPie in both Microsoft Edge and Chrome. XPie's use of data complies with the [Microsoft Edge Add-ons developer policies](https://learn.microsoft.com/en-us/legal/microsoft-edge/extensions/developer-policies) and the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including its Limited Use requirements.

## Network connections

XPie itself connects only to X's image and video servers (pbs.twimg.com and video.twimg.com), to download media in posts you saved. These downloads do not include your sign-in information, but, as when you view images and videos normally, X can see your network address and which files are downloaded.

X's page code is technically able to read the buttons and the marks XPie shows on X pages, such as “Saved”, “Translated” and “Note” (including whether a video was downloaded, whether a thread was saved completely, and how many posts were just saved). Tags, notes and interaction history are shown only in the browser side panel and are never put into X's pages. You can turn the marks off in the settings.

## What each permission is for

| Permission | Purpose |
| --- | --- |
| x.com | Show buttons and marks under posts, read posts and account information the page has already received, record your own interactions, and tell whose profile or post you are viewing |
| pbs.twimg.com, video.twimg.com | Download the images, GIFs and videos in posts you saved |
| Side panel (sidePanel) | Show XPie in the browser's side panel |
| The folder you chose | Save and read your saved posts, notes about people, interaction history and settings. XPie does not read or write files outside this folder |

## Diagnostics

If something goes wrong, you can export diagnostics from the settings. They are only saved as a file and are **never sent automatically**. Whether to send the file to us is up to you, and you can view its full text before exporting.

- Included: versions of XPie, the browser and the system; folder access and saving status; the number of saved posts; how many times reading X data succeeded and failed (including how many of each kind of action, such as likes and replies, were recorded, without their content or who they were with); the types and times of recent errors.
- Not included: post content, tags and notes, the content of your interaction history, accounts and user IDs, folder names.

Feedback and diagnostics you send us are used only to deal with your problem.

## How to delete data

- Delete a saved post: open it in the side panel and click “Delete from library”.
- Delete tags and notes about a person: clear them in the side panel. A file with only the account ID, username, name and times stays in `contacts` in your folder; you can delete it yourself if you don't want it.
- Stop recording interactions: turn off “Record my interactions” in the settings. What is already recorded stays.
- Delete interaction history: XPie has no button for this. Close the side panel first, then delete the `interactions` folder inside your folder. The next time you open the side panel, XPie says that files were changed outside XPie; click “Got it” in the settings.
- Delete everything in the browser: remove XPie at `chrome://extensions`.
- Delete all saved posts, notes and interaction history: after removing XPie, delete the folder you chose yourself. Removing the extension does **not** delete this folder.

## Other people's content

Your folder will contain other people's posts and your private notes about others. Keep it safe and do not make it public.

The posts you save belong to their authors. Before reposting them, making them public or using them in other ways, follow copyright law and X's rules. Do not make posts from protected accounts public.

## Changes to this policy

If a later version reads new data or uses data for new purposes, we will update this policy first and tell you in the release notes and in the extension.

## Contact

For questions or suggestions, send a direct message to [@totoismi](https://x.com/totoismi) on X.
