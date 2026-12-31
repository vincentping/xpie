// “复制路径”复制出去的文字：Windows 的文件选择框不认正斜杠，换成反斜杠；
// 界面上显示的仍是契约中的正斜杠路径。

type NavigatorLike = { userAgentData?: { platform?: string }; platform?: string };

/** 契约中的相对路径（正斜杠）→ 复制到剪贴板的文字。 */
export function pathForCopy(file: string, windows: boolean): string {
  return windows ? file.replaceAll("/", "\\") : file;
}

/** 按 userAgentData.platform 判断；没有时看 platform。 */
export function isWindows(nav: NavigatorLike): boolean {
  const platform = nav.userAgentData?.platform ?? nav.platform ?? "";
  return /^win/i.test(platform);
}
