// 边栏的显示大小：点一下边栏后，按 Ctrl（Mac 为 Cmd）加 +、-、0。
// 浏览器自己的缩放只作用于当前网页，所以由边栏拦下按键，用 CSS zoom 放大自己的界面。
// 宽窄布局的断点也只在这里：媒体查询不看 zoom，要按放大后剩下的宽度判断。

/** 能选的大小（%）。 */
export const ZOOM_LEVELS = [90, 100, 110, 125, 150] as const;
export type ZoomLevel = (typeof ZOOM_LEVELS)[number];
/** 放大后剩下多宽（CSS 像素）开始用宽布局。 */
const WIDE_FROM = 900;
/** 扩展源 localStorage 中的键。 */
const KEY = "panel_zoom";

/** 宽布局（列表与详情并排）是否生效；用法与 MediaQueryList 相近。 */
export type WideLayout = {
  readonly matches: boolean;
  /** 宽窄变化后调用；返回取消的函数。 */
  onChange(listener: () => void): () => void;
};

/** 存下的值不在五档中时按 100%。 */
export function parseZoom(raw: string | null): ZoomLevel {
  return ZOOM_LEVELS.find((level) => String(level) === raw) ?? 100;
}

/** 按键之后的大小（到头时不变）；不是缩放的按键为 null。 */
export function zoomAfterKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey">, now: ZoomLevel): ZoomLevel | null {
  if (!(event.ctrlKey || event.metaKey) || event.altKey) return null;
  const at = ZOOM_LEVELS.indexOf(now);
  switch (event.key) {
    case "+":
    case "=":
      return ZOOM_LEVELS[at + 1] ?? now;
    case "-":
    case "_":
      return ZOOM_LEVELS[at - 1] ?? now;
    case "0":
      return 100;
    default:
      return null;
  }
}

export function isWide(innerWidth: number, level: ZoomLevel): boolean {
  return (innerWidth * 100) / level >= WIDE_FROM;
}

/** 在挂载各面板之前调用：先设好上次的大小，第一次显示就是对的。 */
export function installPanelZoom(win: Window, storage: Pick<Storage, "getItem" | "setItem">): WideLayout {
  const root = win.document.documentElement;
  const listeners = new Set<() => void>();
  let level = parseZoom(storage.getItem(KEY));
  let wide = false;

  const layout = (): void => {
    const next = isWide(win.innerWidth, level);
    if (next === wide) return;
    wide = next;
    root.classList.toggle("wide", wide);
    for (const listener of listeners) listener();
  };
  const apply = (): void => {
    root.style.setProperty("zoom", String(level / 100));
    // vh、vw 不随 zoom 变，样式中要除以它。
    root.style.setProperty("--zoom", String(level / 100));
    layout();
  };

  // 捕获阶段：输入框、对话框里的处理挡不住它。
  win.addEventListener(
    "keydown",
    (event) => {
      const next = zoomAfterKey(event, level);
      if (next === null) return;
      // 到头时也拦下，否则浏览器会去缩放当前的 X 页面。
      event.preventDefault();
      if (next === level) return;
      level = next;
      apply();
      try {
        storage.setItem(KEY, String(level));
      } catch {
        // 存满了：这次照常缩放，只是下次打开不保留。
      }
    },
    { capture: true },
  );
  // 另一个窗口的边栏改了大小；key 为 null 是整个清空。
  win.addEventListener("storage", (event) => {
    if (event.key !== KEY && event.key !== null) return;
    level = parseZoom(storage.getItem(KEY));
    apply();
  });
  win.addEventListener("resize", layout);
  apply();

  return {
    get matches() {
      return wide;
    },
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
