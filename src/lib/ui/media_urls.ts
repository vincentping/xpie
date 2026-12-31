// 本地媒体的 blob: 地址：只由工作空间中的文件生成，不使用别的地址；看不见时释放。

export type MediaElement = HTMLImageElement | HTMLVideoElement;
export type MediaSource = { mediaFile(file: string): Promise<Blob | null> };

/** 只接受 blob: 地址。 */
export function isBlobUrl(url: string | null): url is string {
  return typeof url === "string" && url.startsWith("blob:");
}

type UrlApi = { createObjectURL(blob: Blob): string; revokeObjectURL(url: string): void };

/** 一个媒体元素的地址：show() 读文件并设好地址，hide() 去掉并释放。 */
export function bindMedia(element: MediaElement, file: string, source: MediaSource, urls: UrlApi) {
  let url: string | null = null;
  let turn = 0;
  return {
    /** 返回能不能显示；中途又 hide() 的为 true（不是读不到）。 */
    async show(): Promise<boolean> {
      if (url !== null) return true;
      const mine = ++turn;
      const blob = await source.mediaFile(file);
      if (mine !== turn) return true;
      const made = blob === null ? null : urls.createObjectURL(blob);
      if (!isBlobUrl(made)) return false;
      url = made;
      element.setAttribute("src", url);
      return true;
    },
    hide(): void {
      turn += 1;
      if (url === null) return;
      element.removeAttribute("src");
      // 视频要重新 load() 才放开文件。
      if (element.tagName === "VIDEO") (element as HTMLVideoElement).load();
      urls.revokeObjectURL(url);
      url = null;
    },
  };
}
export type BoundMedia = ReturnType<typeof bindMedia>;

/** 列表与媒体墙的缩略图：靠近可见范围才读文件，离开后释放。 */
export function createThumbLoader(win: Window & typeof globalThis, root: Element, source: MediaSource) {
  const items = new Map<Element, { media: BoundMedia; visible: boolean }>();
  const observer = new win.IntersectionObserver(
    (records) => {
      for (const record of records) {
        const item = items.get(record.target);
        if (item === undefined) continue;
        item.visible = record.isIntersecting;
        if (item.visible) void item.media.show();
        else item.media.hide();
      }
    },
    { root, rootMargin: "400px 0px" },
  );
  return {
    /** box 靠近可见范围时显示 element。 */
    add(box: Element, element: MediaElement, file: string): void {
      items.set(box, { media: bindMedia(element, file, source, win.URL), visible: false });
      observer.observe(box);
    },
    remove(box: Element): void {
      observer.unobserve(box);
      items.get(box)?.media.hide();
      items.delete(box);
    },
    /** 全部去掉（整个列表要换掉时，比逐个去掉快得多）。 */
    reset(): void {
      observer.disconnect();
      for (const item of items.values()) item.media.hide();
      items.clear();
    },
    /** 恢复授权后，刚才读不到的再读一次。 */
    retry(): void {
      for (const item of items.values()) if (item.visible) void item.media.show();
    },
  };
}
export type ThumbLoader = ReturnType<typeof createThumbLoader>;
