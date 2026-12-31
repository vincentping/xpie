// workspace.json 中的用户设置（契约 §1.1）。纯函数：解析、修改 workspace.json 的文本、发给网页的部分。

import type { LanguageSetting } from "../i18n/index.ts";
import { parseWorkspaceJson } from "./workspace_meta.ts";

export type VideoQuality = "highest" | "balanced";

export type Settings = {
  auto_download_video: boolean;
  video_quality: VideoQuality;
  /** 1–100 的整数（MB）。 */
  gif_auto_limit_mb: number;
  /** X 页面上的全部按钮：“存素材”、下载、引用卡片。 */
  show_save_button: boolean;
  show_marks: boolean;
  /** 记录用户自己的点赞、回复、转发、引用、加书签。 */
  record_interactions: boolean;
  theme: "system" | "light" | "dark";
  /** 界面语言。system：跟随浏览器。 */
  language: LanguageSetting;
};

export type PageSettings = Pick<Settings, "show_save_button" | "show_marks" | "language">;

export const DEFAULT_SETTINGS: Readonly<Settings> = Object.freeze({
  auto_download_video: false,
  video_quality: "highest",
  gif_auto_limit_mb: 10,
  show_save_button: true,
  show_marks: true,
  record_interactions: true,
  theme: "system",
  language: "system",
});

const isBoolean = (v: unknown): boolean => typeof v === "boolean";
const oneOf = (...values: string[]) => (v: unknown): boolean => typeof v === "string" && values.includes(v);

const VALID: { readonly [K in keyof Settings]: (value: unknown) => boolean } = {
  auto_download_video: isBoolean,
  video_quality: oneOf("highest", "balanced"),
  gif_auto_limit_mb: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 100,
  show_save_button: isBoolean,
  show_marks: isBoolean,
  record_interactions: isBoolean,
  theme: oneOf("system", "light", "dark"),
  language: oneOf("system", "zh_CN", "en"),
};

const FIELDS = Object.keys(DEFAULT_SETTINGS) as Array<keyof Settings>;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 缺少或不合规的字段取默认值，不影响其他字段；只返回契约中的字段。 */
export function parseSettings(value: unknown): Settings {
  const given = isObject(value) ? value : {};
  return Object.fromEntries(FIELDS.map((k) => [k, Object.hasOwn(given, k) && VALID[k](given[k]) ? given[k] : DEFAULT_SETTINGS[k]])) as Settings;
}

/** workspace.json 文本中的设置；文本无法识别时抛出。 */
export function settingsOf(workspaceJsonText: string): Settings {
  return parseSettings((JSON.parse(workspaceJsonText) as { settings?: unknown }).settings);
}

/** 在 workspace.json 的文本上修改设置：其他内容（含不认识的字段）原样保留。值不合规或文本无法识别时抛出。 */
export function withSettings(workspaceJsonText: string, patch: Partial<Settings>): string {
  const info = parseWorkspaceJson(workspaceJsonText);
  if ("error" in info) throw new Error(info.error);
  const data = JSON.parse(workspaceJsonText) as Record<string, unknown>;
  if (data.settings !== undefined && !isObject(data.settings)) throw new Error("workspace.json 的 settings 不是对象");
  for (const [key, value] of Object.entries(patch)) {
    if (!Object.hasOwn(VALID, key)) throw new Error(`没有这项设置：${key}`);
    if (!VALID[key as keyof Settings](value)) throw new Error(`设置 ${key} 的值不合规`);
  }
  return JSON.stringify({ ...data, settings: { ...data.settings, ...patch } }, null, 2) + "\n";
}

/** 网页需要的部分（架构 §5a 的 query_settings）；其他设置不发给网页。 */
export function pageSettings(settings: Settings): PageSettings {
  const { show_save_button, show_marks, language } = settings;
  return { show_save_button, show_marks, language };
}

/** 扩展源 IndexedDB 中的设置缓存（kv）：管理页写，Service Worker 回答 query_settings 时读。 */
export const SETTINGS_CACHE_KEY = "current_settings";
export type CachedSettings = { workspace_id: string; settings: Settings };

/** 缓存属于这个工作空间时取它，否则取默认值。 */
export function cachedSettingsFor(cached: CachedSettings | undefined, workspaceId: string | null): Settings {
  return parseSettings(cached !== undefined && cached.workspace_id === workspaceId ? cached.settings : undefined);
}
