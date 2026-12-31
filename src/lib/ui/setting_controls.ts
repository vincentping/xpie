// 设置项（契约 §1.1）：页面上带 data-xpie-setting="<字段名>" 的 <select> 与复选框，改了就写进 workspace.json。

import { errorDetail } from "../i18n/index.ts";
import type { Host } from "../workspace/host.ts";
import { DEFAULT_SETTINGS, type Settings } from "../workspace/settings.ts";
import { canEditSettings } from "./panel_state.ts";

type Field = keyof Settings;
type Control = HTMLInputElement | HTMLSelectElement;

function read(control: Control, field: Field): unknown {
  if (control.type === "checkbox") return (control as HTMLInputElement).checked;
  return typeof DEFAULT_SETTINGS[field] === "number" ? Number(control.value) : control.value;
}

function show(doc: Document, control: Control, field: Field, value: unknown): void {
  if (control.type === "checkbox") {
    (control as HTMLInputElement).checked = value === true;
    return;
  }
  const select = control as HTMLSelectElement;
  const text = String(value);
  // 文件里的 GIF 上限可以是 1–100 的任何整数：不在选项里的补一个。
  if (field === "gif_auto_limit_mb" && !Array.from(select.options).some((o) => o.value === text)) {
    const option = doc.createElement("option");
    option.value = text;
    option.textContent = `${text} MB`;
    select.append(option);
  }
  if (select.value !== text) select.value = text;
}

export function mountSettingControls(doc: Document, host: Host, options: { onChange(): void; onResult(problem: string | null): void }): { render(): void } {
  const controls = Array.from(doc.querySelectorAll<Control>("[data-xpie-setting]"));
  /** 正在保存的值：保存完之前界面显示它，不闪回旧值。值里的编号用来认出是不是最后一次修改。 */
  const pending = new Map<Field, { value: unknown; id: number }>();
  let lastId = 0;

  const valueOf = (field: Field): unknown => {
    const saving = pending.get(field);
    return saving !== undefined ? saving.value : host.state.settings[field];
  };

  const change = async (field: Field, value: unknown): Promise<void> => {
    const id = ++lastId;
    pending.set(field, { value, id });
    options.onChange();
    const result = await host.updateSettings({ [field]: value }).catch((error: unknown) => ({ ok: false as const, reason: errorDetail(error) }));
    if (pending.get(field)?.id === id) pending.delete(field);
    options.onResult(result.ok ? null : result.reason);
    options.onChange();
  };

  for (const control of controls) {
    const field = control.dataset.xpieSetting as Field;
    control.addEventListener("change", () => void change(field, read(control, field)));
  }

  return {
    render() {
      const editable = canEditSettings(host.state);
      for (const control of controls) {
        const field = control.dataset.xpieSetting as Field;
        show(doc, control, field, valueOf(field));
        control.disabled = !editable;
      }
    },
  };
}
