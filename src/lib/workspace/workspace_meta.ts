// 工作空间的识别与初始化（契约 §1、§7、§8）：workspace.json 与根目录 README.md。

import { fileAt, fileIfExists, writeWhole, type WsDirHandle } from "./fs_types.ts";
import { compareStamp, stampOf, type Stamp, type StampStore } from "./file_stamps.ts";

/** 扩展支持的工作空间格式版本（契约 §8）。 */
export const SUPPORTED_SCHEMA_VERSION = 1;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function isWorkspaceId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export type WorkspaceInfo = { workspace_id: string; schema_version: number };

export type OpenResult =
  | { status: "created"; info: WorkspaceInfo }
  | { status: "existing"; info: WorkspaceInfo }
  /** 版本高于支持的版本：拒绝，提示升级扩展。 */
  | { status: "too_new"; schema_version: number }
  /** 开发期的版本 0：拒绝，请用户选一个新的文件夹（不迁移）。 */
  | { status: "too_old"; schema_version: number }
  /** workspace.json 无法识别：不重新初始化、不覆盖。 */
  | { status: "invalid"; reason: string };

/** 解析 workspace.json 的文本。 */
export function parseWorkspaceJson(text: string): WorkspaceInfo | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { error: "workspace.json 不是 JSON" };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { error: "workspace.json 不是对象" };
  const { schema_version, workspace_id } = data as Record<string, unknown>;
  if (!Number.isSafeInteger(schema_version) || (schema_version as number) < 0) return { error: "schema_version 不是非负整数" };
  if (!isWorkspaceId(workspace_id)) return { error: "workspace_id 不合规" };
  return { schema_version: schema_version as number, workspace_id };
}

export function workspaceJson(workspaceId: string): string {
  return JSON.stringify({ schema_version: SUPPORTED_SCHEMA_VERSION, workspace_id: workspaceId, settings: {} }, null, 2) + "\n";
}

/** 根目录 README.md 的模板（契约 §7）：先英文、后中文，两部分内容相同，改一处要改两处。 */
export const README_TEMPLATE = `# XPie workspace

This folder is managed by the XPie Chrome extension. **Please do not edit, move or delete the files in it**: when XPie finds that a file was changed outside XPie, it only tells you; it does not repair the file. You can read, back up or copy the whole folder with any tool at any time. The second half of this file says the same in Chinese.

**Mind your privacy**: this folder holds other people's posts, your interaction history and your private notes. Do not share it. Later versions will also keep your followers and following.

## Folder structure

\`\`\`text
README.md                          This file
workspace.json                     Format version schema_version, workspace ID workspace_id, settings
materials/x/{post_id}/             Saved posts
  meta.json                        Original text, author, link, times, quoted post, media list (with the path of every media file); a post is fully saved only if this file exists
  note.json                        Translation provided by X, tags, your note
  article.md                       Articles only: title, author, link to the original and text (Markdown); images point to files in media/
media/                             Original images, GIFs and videos of saved posts, by type and month saved
  images/YYYY-MM/                  Images: YYYYMMDD_{handle}_{post_id}_{n}.jpg / .png / .webp
  gifs/YYYY-MM/                    GIFs (silent looping MP4): YYYYMMDD_{handle}_{post_id}_{n}.mp4
  videos/YYYY-MM/                  Videos: YYYYMMDD_{handle}_{post_id}_{n}.mp4
contacts/{rest_id}.json            People you added tags or a note to
interactions/YYYY-MM.jsonl         Your own likes, replies, reposts, quotes and bookmarks, by month (UTC)
published/{account_id}/YYYY-MM.jsonl     Posts you published on X (not until a later version)
social/{account_id}/               Followers and following (not until a later version)
  snapshots/followers/{time}.jsonl Snapshots of your followers
  snapshots/following/{time}.jsonl Snapshots of who you follow
  events/YYYY-MM.jsonl             Changes (new follows, unfollows, renames and so on)
  checks/YYYY-MM.jsonl             Records of rechecks
  users.jsonl                      Latest profile of each user
  state.json                       Current relationships and sync state
\`\`\`

{post_id} is the numeric ID of a post; {account_id} and {rest_id} are numeric IDs of X users. Times in file names are UTC, written as YYYY-MM-DDTHH-mm-ssZ. The time in a snapshot's name is when that sync started (to the second); snapshots started in the same second would share a name, so a number is added after the time, such as 2026-12-19T08-00-00Z_2.jsonl. The number only keeps the files apart and says nothing about their order; for the order, see started in the first line of each file.

## Links and quoted posts

- X replaces every web address in a post with a short link starting with https://t.co/. text in meta.json keeps them as they are; links maps each short link url to the real address expanded_url. Without links, the field is absent.
- For a post that quotes someone else's, quoted is the quoted post: ID post_id, time posted_at, author author, text text, language lang, links links, and for an article its title article_title. If the quoted post could not be seen when saving (deleted, for example), this field is absent and there is only quoted_post_id.
- quoted does not include the images and videos of the quoted post. To keep them, click "Save quoted post" on X.

## Articles

- The text of an article on X is saved as article.md, which any text editor or Markdown app can open. The cover and images are in \`media/\`; the text refers to them by relative path.
- article in meta.json holds the article's id, title title, summary preview, and full_text. If full_text is false, only the summary was saved and there is no article.md: open the article on X and click "Save full article" to complete it.
- XPie writes a few fixed words in article.md in Chinese: \`作者\` means author, \`原文\` means link to the original, \`发布时间\` means time posted, \`保存时间\` means time saved, \`长文\` (article) stands in for a missing title, \`视频\` means video, and \`这里的内容没有保存，请看原文\` means "the content here was not saved; see the original".
- Embedded posts are kept only as links. Where you see \`这里的内容没有保存\`, read the original.

## Threads

A thread is a series of posts in which the author keeps replying to themselves. "Save thread" saves it as one item: {post_id} is the ID of the first post, the usual fields in meta.json are those of the first post, and tags and the note are about the whole thread.

- thread in meta.json holds the second and later posts; it is absent when only a single post was saved. posts lists them in reply order. Each has its post ID post_id, time posted_at, text text, language lang and the ID of the post it quotes quoted_post_id, and may have links links, the quoted post quoted and an article title article_title (not the article's text). They all have the same author as the first post.
- media of each post in posts lists the positions of its images, GIFs and videos in the top-level media, starting at 0. All media file names of a thread use the ID of the first post.
- reply_prefix is the "@someone " that X adds at the start of text and does not show on the page; it is absent when there is none.
- translation in note.json is the translation of the first post; thread_translations holds those of the others, keyed by post ID, and is absent when there are none.
- complete is true when the whole thread was saved. false means it may be incomplete: open the first post on X, click "Show replies" at the end of the thread, then click "Complete thread"; the new posts are added at the end.

## Media files

- \`media/\` holds the original media of saved posts. **To edit a file, copy it somewhere else first; do not edit it here**: XPie reports edits made here as outside changes.
- File names: YYYYMMDD is the date saved (UTC), {handle} is the author's handle at that time (left out if it has characters other than letters, digits and underscores), {n} is its position in the post (starting at 1). The path of every media file is in the meta.json of its post.
- To post a media file on X: open the saved post in the XPie side panel and click "Copy path" next to the media. On X, click to upload, go to this folder in the window that opens, paste the path into the "File name" box and press Enter. The file is now selected.
- The post ID in a file name opens the original post: https://x.com/i/status/<post ID> (for example, 20261220_example_1870000000000000001_1.jpg comes from https://x.com/i/status/1870000000000000001).
- \`gifs/\` holds mp4 files: a GIF on X is really a silent looping mp4, and keeping it as it is gives the best quality and the smallest size. If you need a .gif, convert it with another tool.
- Videos are not downloaded by default. After saving a post, click "Download video" next to it on X, or turn on "Download videos automatically when saving" in XPie's settings.

## People

contacts/{rest_id}.json holds the tags tags and the note note you wrote about a user. It is created when you first add a tag or a note. handle and name are the user's handle and name at the last save; created_at and updated_at are when the file was created and last changed. The file stays after you clear all tags and the note.

## Interaction history

Each line of interactions/YYYY-MM.jsonl is one action of your own. Only actions X confirmed are recorded:

- type: like, unlike, reply, quote, repost, unrepost, bookmark, unbookmark. Undoing something does not delete the earlier record; it adds another one.
- post_id is the post you interacted with; created_post_id is your own post created by a reply, quote or repost.
- user_id and handle are the other person; my_handle is the account you were signed in with.
- text is what you wrote in a reply or quote; post_excerpt is the start of the original post (the title if it is an article), at most 200 characters.
- direction is always out for now (started by you), and source is always intercept for now; at is the time. Unknown values are null.

To stop recording, turn off "Record my interactions" in XPie's settings. Existing records are not deleted.

## Settings in workspace.json

Every item in settings may be absent; the default then applies. Change them on XPie's settings page, not in the file.

- auto_download_video: download videos automatically when saving a post, true or false (default).
- video_quality: quality of downloaded videos, highest (default, the highest bitrate) or balanced (the highest bitrate not above 2500000, or the lowest if there is none).
- gif_auto_limit_mb: size limit for downloading GIFs automatically when saving a post, a whole number from 1 to 100, in MB, 10 by default.
- show_save_button: whether to show buttons such as "Save post" and "Download video" on X, true (default) or false.
- show_marks: whether to show marks on X for posts that are saved, are translated, have a note, are articles with only the summary saved, or are threads saved fully or partly, true (default) or false.
- record_interactions: whether to record your own likes, replies, reposts, quotes and bookmarks, true (default) or false.
- theme: appearance of the XPie side panel, system (default, follows your system), light or dark.
- language: language of XPie, system (default, follows the browser: Simplified Chinese if it is in Chinese, English otherwise), zh_CN or en. It does not affect what is in this folder.

## Files left by an interrupted write

\`*.crswap\` files and 0-byte files are left behind when writing is interrupted. They are not data:

- \`.crswap\` files are temporary files of the browser. You can delete them.
- XPie downloads 0-byte media files again.

## File formats

- All text files are UTF-8 without BOM, with LF line endings.
- \`.jsonl\` files have one JSON record per line and are only appended to. Except in snapshots, every record has a unique record_id; use it to remove duplicates when reading.
- The first line of a snapshot is the start record (\`_meta\`), then one user per line (\`id\`, \`handle\`), and the last line is the end record (\`_meta_end\`). A snapshot without an end record is incomplete.
- \`.json\` files are replaced as a whole. meta.json, note.json and the files about people are JSON indented by two spaces.
- A folder of a saved post with note.json but no meta.json is an interrupted save, not a complete item.
- All times are ISO 8601 in UTC.

# XPie 工作空间

这个文件夹由 XPie（X派）Chrome 扩展管理。**请不要修改、移动或删除其中的文件**：扩展发现文件被外部改动时只会提示，不会自动修复。可以随时用任何工具读取、备份或复制整个文件夹。

**注意隐私**：文件夹中有他人的帖子、你的互动记录和你的私人备注，不要外传；以后的版本还会有关注与粉丝关系。

## 目录结构

\`\`\`text
README.md                          本说明
workspace.json                     格式版本 schema_version、工作空间 ID workspace_id、设置
materials/x/{post_id}/             保存的帖子（素材）
  meta.json                        原文、作者、链接、时间、被引用的帖子、媒体清单（含每个媒体文件的路径）；它存在才表示保存完整
  note.json                        X 给出的译文、标签、个人备注
  article.md                       只有长文才有：标题、作者、原文链接与正文（Markdown）；图片指向 media/ 中的文件
media/                             素材的图片、GIF、视频原件，按类型与保存月份存放
  images/YYYY-MM/                  图片：YYYYMMDD_{handle}_{post_id}_{序号}.jpg / .png / .webp
  gifs/YYYY-MM/                    GIF（无声循环的 MP4）：YYYYMMDD_{handle}_{post_id}_{序号}.mp4
  videos/YYYY-MM/                  视频：YYYYMMDD_{handle}_{post_id}_{序号}.mp4
contacts/{rest_id}.json            加过标签或备注的用户
interactions/YYYY-MM.jsonl         你自己的点赞、回复、转发、引用和书签，按月份（UTC）存放
published/{account_id}/YYYY-MM.jsonl     你在 X 上发布的帖子（以后的版本才会有）
social/{account_id}/               关注与粉丝（以后的版本才会有）
  snapshots/followers/{时间}.jsonl 粉丝列表快照
  snapshots/following/{时间}.jsonl 关注列表快照
  events/YYYY-MM.jsonl             关系变化（新关注、取关、改名等）
  checks/YYYY-MM.jsonl             关系复查记录
  users.jsonl                      用户的最新资料
  state.json                       当前关系表与同步状态
\`\`\`

{post_id} 是帖子的数字 ID，{account_id}、{rest_id} 是 X 用户的数字 ID；文件名中的时间是 UTC，格式 YYYY-MM-DDTHH-mm-ssZ。快照文件名的时间是这次同步的开始时间（到秒）；同一秒开始的快照会同名，这时在时间后加序号，如 2026-12-19T08-00-00Z_2.jsonl。序号只用来区分文件，不表示先后，先后看文件第一行的 started。

## 链接与引用

- X 把帖子里的网址都换成 https://t.co/ 开头的短链接。meta.json 的 text 保留原样；links 是这些短链接 url 与真实网址 expanded_url 的对应，没有链接时没有这个字段。
- 存的是引用别人的帖子时，quoted 是被引用的帖子：ID post_id、发帖时间 posted_at、作者 author、文字 text、语言 lang、链接 links，长文另有标题 article_title。保存时看不到被引用的帖子（已删除等）就没有这个字段，只有 quoted_post_id。
- quoted 不含被引用帖子的图片和视频，要存时在 X 上点它的“存引用帖”。

## 长文

- 长文（X 的 Article）的正文存成 article.md，可以用任何文本编辑器或 Markdown 软件打开。封面与插图在 \`media/\` 中，正文里是相对路径。
- meta.json 的 article 是长文的 id、标题 title、摘要 preview 与 full_text。full_text 为 false 表示只存了摘要，没有 article.md：在 X 上打开这篇长文，再点“存全文”就会补全。
- 嵌入的帖子只留链接；标着“这里的内容没有保存”的地方请看原文。

## 整串

作者连续回复自己、连成一串的帖子，点“存整串”后存成一条素材：{post_id} 是第一条的 ID，meta.json 里原有的字段都是第一条的，标签与备注针对整串。

- meta.json 的 thread 是第二条起的各条，只存单条时没有这个字段。posts 按回复的先后排列，每条有帖子 ID post_id、发帖时间 posted_at、文字 text、语言 lang、被引用帖子的 ID quoted_post_id，可能还有链接 links、被引用的帖子 quoted、长文标题 article_title（不含长文正文）。作者都与第一条相同。
- posts 中每条的 media 是它的图片、GIF、视频在顶层 media 中的序号，从 0 起。整串的媒体文件名都用第一条的 ID。
- reply_prefix 是 text 开头由 X 自动加上、网页不显示的“@某人 ”，没有时没有这个字段。
- note.json 的 translation 是第一条的译文；thread_translations 是其余各条的，以帖子 ID 为键，一条都没有时没有这个字段。
- complete 为 true 表示整串都存下了；为 false 表示可能不完整：在 X 上打开第一条，点串尾的“显示回复”，再点“补全整串”，新的几条会接在后面。

## 媒体文件

- \`media/\` 中是素材的媒体原件。**要剪辑或修改时，先复制到别处再改，不要在原处修改**：扩展会把原处的改动当作外部改动提示。
- 文件名：YYYYMMDD 是保存日期（UTC），{handle} 是作者当时的 handle（含字母、数字、下划线以外的字符时省略），{序号} 是它在帖子中的顺序（从 1 起）。每个媒体文件的路径记在对应素材的 meta.json 中。
- 要把某个媒体发到 X 上：在 XPie 边栏点开这条素材，点媒体旁的“复制路径”；在 X 上点上传，在弹出的窗口中进入这个文件夹，把复制的路径粘贴到“文件名”框，按回车，就选中了这个文件。
- 用文件名中的帖子 ID 可以打开原帖：https://x.com/i/status/<帖子ID>（如 20261220_example_1870000000000000001_1.jpg 的原帖是 https://x.com/i/status/1870000000000000001）。
- \`gifs/\` 中是 mp4：X 的 GIF 本来就是无声循环的 mp4，原样保存画质最好、体积最小；需要 .gif 时用其他工具转换。
- 视频默认不下载，存素材之后，在 X 页面上点帖子旁的“下载视频”才下载；也可以在 XPie 的设置中打开“存素材时自动下载视频”。

## 用户档案

contacts/{rest_id}.json 是你给某个用户写的标签 tags 与备注 note，第一次加标签或备注时创建。handle 与 name 是最近一次保存时他的 handle 与名称，created_at、updated_at 是创建时间与最近一次修改的时间。标签和备注都清空后文件保留。

## 互动记录

interactions/YYYY-MM.jsonl 每行是你自己的一次操作，只记 X 确认成功的：

- type：like（点赞）、unlike（取消点赞）、reply（回复）、quote（引用）、repost（转发）、unrepost（取消转发）、bookmark（加书签）、unbookmark（取消书签）。取消不删除原来的记录，而是再加一条。
- post_id 是被互动的帖子；created_post_id 是回复、引用、转发产生的你自己的帖子。
- user_id、handle 是对方，my_handle 是你当时登录的账号。
- text 是回复、引用时你写的正文；post_excerpt 是原帖开头（原帖是长文时是标题），最多 200 个字符。
- direction 现在都是 out（你发起的），source 现在都是 intercept；at 是时间。不知道的写 null。

不想记录时，在 XPie 的设置中关闭“记录我的互动”，已有的记录不会删除。

## workspace.json 中的设置

settings 中的每一项都可以没有，没有时按默认值。在 XPie 的设置页中修改，不要直接改文件。

- auto_download_video：存素材时自动下载视频，true 或 false（默认）。
- video_quality：下载视频的画质，highest（默认，码率最高的）或 balanced（码率不超过 2500000 的里面最高的，没有就取最低的）。
- gif_auto_limit_mb：存素材时自动下载 GIF 的大小上限，1–100 的整数，单位 MB，默认 10。
- show_save_button：X 页面上是否显示“存素材”“下载视频”等按钮，true（默认）或 false。
- show_marks：X 页面上是否显示已存、有译文、有备注、长文只存了摘要、整串有没有存齐的标记，true（默认）或 false。
- record_interactions：是否记录你自己的点赞、回复、转发、引用和书签，true（默认）或 false。
- theme：XPie 边栏的外观，system（默认，跟随系统）、light 或 dark。
- language：XPie 的界面语言，system（默认，跟随浏览器：中文用简体中文，其他用英文）、zh_CN 或 en。不影响这个文件夹里的内容。

## 写入中断留下的文件

\`*.crswap\` 与 0 字节的文件是写入中断时留下的，不是数据：

- \`.crswap\` 是浏览器的临时文件，可以删除。
- 0 字节的媒体，XPie 会重新下载。

## 文件格式

- 所有文本文件为 UTF-8、无 BOM、换行符 LF。
- \`.jsonl\` 每行一条 JSON 记录，只追加不修改；除快照外，每条记录有唯一的 record_id，读取时按它去重。
- 快照第一行是开始记录（\`_meta\`），中间每行一个用户（\`id\`、\`handle\`），最后一行是结束记录（\`_meta_end\`）；没有结束记录的快照不完整。
- \`.json\` 文件整体替换；素材的 meta.json、note.json 与用户档案为两空格缩进的 JSON。
- 只有 note.json、没有 meta.json 的素材目录是一次中断的保存，不是完整的素材。
- 所有时间为 ISO 8601 UTC。
`;

/**
 * 打开用户选择的文件夹：已有 workspace.json 时识别为已有工作空间，不重新初始化；
 * 没有时初始化：先写 README.md（已有内容则保留），最后写 workspace.json（它有内容即初始化完成）。
 * 0 字节的 workspace.json：文件夹里没有别的内容时是上次初始化中断留下的，继续初始化；否则按无法识别处理（契约 §1）。
 */
export async function openOrInitWorkspace(
  root: WsDirHandle,
  newId: () => string,
  options: { onWrote?: (path: string, stamp: Stamp) => void } = {},
): Promise<OpenResult> {
  const existing = await fileIfExists(root, ["workspace.json"]);
  if (existing !== null && !(existing.size === 0 && (await isUninitialized(root)))) {
    const parsed = parseWorkspaceJson(await existing.text());
    if ("error" in parsed) return { status: "invalid", reason: parsed.error };
    if (parsed.schema_version > SUPPORTED_SCHEMA_VERSION) return { status: "too_new", schema_version: parsed.schema_version };
    // 版本 1 是第一个正式版本，更低的只有开发期的 0，不迁移。
    if (parsed.schema_version < SUPPORTED_SCHEMA_VERSION) return { status: "too_old", schema_version: parsed.schema_version };
    return { status: "existing", info: parsed };
  }
  const workspaceId = newId();
  if (!isWorkspaceId(workspaceId)) throw new Error("生成的 workspace_id 不合规");
  const write = async (name: string, text: string): Promise<void> => {
    const handle = await fileAt(root, [name], true);
    await writeWhole(handle, text);
    options.onWrote?.(name, stampOf(await handle.getFile()));
  };
  const readme = await fileIfExists(root, ["README.md"]);
  if (readme === null || readme.size === 0) await write("README.md", README_TEMPLATE);
  await write("workspace.json", workspaceJson(workspaceId));
  return { status: "created", info: { workspace_id: workspaceId, schema_version: SUPPORTED_SCHEMA_VERSION } };
}

/**
 * 文件夹是空的，或只有初始化中断留下的内容（契约 §1）：README.md、0 字节的 workspace.json、*.crswap。
 * 不是时，管理页在初始化前先请用户确认。
 */
export async function isUninitialized(root: WsDirHandle): Promise<boolean> {
  for await (const name of root.keys()) {
    if (name === "README.md" || name.endsWith(".crswap")) continue;
    if (name !== "workspace.json") return false;
    if ((await fileIfExists(root, [name]))?.size !== 0) return false;
  }
  return true;
}

/** 扩展更新模板后更新已有工作空间的 README.md（契约 §7）：只在扩展写过、之后没有被外部改动时。返回是否更新了。 */
export async function updateReadme(root: WsDirHandle, stamps: StampStore): Promise<boolean> {
  const recorded = await stamps.get("README.md");
  const file = await fileIfExists(root, ["README.md"]);
  if (recorded === undefined || file === null || compareStamp("README.md", recorded, file) !== null) return false;
  if ((await file.text()) === README_TEMPLATE) return false;
  const handle = await fileAt(root, ["README.md"], true);
  await writeWhole(handle, README_TEMPLATE);
  await stamps.set("README.md", stampOf(await handle.getFile()));
  return true;
}
