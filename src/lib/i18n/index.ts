// 界面语言的判断与文案查找。文案在 static/_locales/<语言>/messages.json，构建时打进代码：
// chrome.i18n.getMessage 只跟随浏览器的语言，不能在设置中切换；扩展页面与内容脚本也不能在运行时读这两个文件。
// 每个入口（管理页、内容脚本、Service Worker）各有一份“现在的语言”，由入口按设置调用 setLanguage。

import en from "../../../static/_locales/en/messages.json" with { type: "json" };
import zh from "../../../static/_locales/zh_CN/messages.json" with { type: "json" };

export type Language = "zh_CN" | "en";
/** 设置 language 的取值（契约 §1.1）。 */
export type LanguageSetting = "system" | Language;

const CATALOGS: Record<Language, Record<string, { message: string }>> = { zh_CN: zh, en };

/** browserLanguage：浏览器的界面语言（chrome.i18n.getUILanguage()）。中文（含繁体）用简体中文，其他用英文。 */
export function resolveLanguage(setting: LanguageSetting, browserLanguage: string): Language {
  if (setting !== "system") return setting;
  return /^zh(?:-|$)/i.test(browserLanguage) ? "zh_CN" : "en";
}

/** 占位符是 $1–$9；填入的内容原样显示。 */
export function textFor(language: Language, key: string, ...values: Array<string | number>): string {
  const message = CATALOGS[language][key]?.message;
  if (message === undefined) throw new Error(`没有这条文案：${key}`);
  return message.replace(/\$([1-9])/g, (_all, n: string) => String(values[Number(n) - 1] ?? ""));
}

let current: Language = "zh_CN";

export const language = (): Language => current;

/** 返回语言有没有变。 */
export function setLanguage(next: Language): boolean {
  const changed = next !== current;
  current = next;
  return changed;
}

/** 按现在的语言查文案。 */
export function t(key: string, ...values: Array<string | number>): string {
  return textFor(current, key, ...values);
}

// —— 技术细节：扩展自己的校验与解析给出的具体原因，只有中文。英文界面不显示，只留外层那句话 ——

export const technical = (detail: string): string => (current === "zh_CN" ? detail : "");

/**
 * 读写文件、请求网络等出现的异常。浏览器给出的（NotFoundError、TypeError 等）本来就是英文，两种界面都显示；
 * 扩展自己抛出的是普通的 Error，按技术细节处理。
 */
export function errorDetail(error: unknown): string {
  return error instanceof Error && error.name === "Error" ? technical(String(error)) : String(error);
}

/** 接在一句话后面的说明；没有说明时什么都不加。 */
export const colon = (detail: string): string => (detail === "" ? "" : t("detailColon", detail));
export const parens = (detail: string): string => (detail === "" ? "" : t("detailParens", detail));

export const joinItems = (items: readonly string[]): string => items.join(t("itemSeparator"));
export const joinClauses = (items: readonly string[]): string => items.join(t("clauseSeparator"));
