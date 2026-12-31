// 边栏的文案：都在 _locales/zh_CN/messages.json。页面中的固定文字写成 data-i18n="<键>"、data-i18n-title="<键>"。

export function t(key: string, ...values: Array<string | number>): string {
  return chrome.i18n.getMessage(key, values.map(String));
}

export function localize(root: ParentNode): void {
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-i18n]"))) element.textContent = t(element.dataset.i18n!);
  for (const element of Array.from(root.querySelectorAll<HTMLElement>("[data-i18n-title]"))) {
    const text = t(element.dataset.i18nTitle!);
    element.title = text;
    element.setAttribute("aria-label", text);
  }
}
