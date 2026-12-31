import { test } from "node:test";
import assert from "node:assert/strict";
import { ZOOM_LEVELS, installPanelZoom, isWide, parseZoom, zoomAfterKey, type ZoomLevel } from "./panel_zoom.ts";

const key = (k: string, more: Partial<KeyboardEvent> = {}) => ({ key: k, ctrlKey: true, metaKey: false, altKey: false, ...more });

test("按键：一档一档变，到头不动；0 恢复", () => {
  const walk = (k: string, from: ZoomLevel): Array<number | null> => {
    const seen: Array<number | null> = [];
    for (let now = from, i = 0; i < 5; i += 1) {
      const next = zoomAfterKey(key(k), now);
      seen.push(next);
      now = next ?? now;
    }
    return seen;
  };
  for (const k of ["+", "="]) assert.deepEqual(walk(k, 90), [100, 110, 125, 150, 150], k);
  for (const k of ["-", "_"]) assert.deepEqual(walk(k, 150), [125, 110, 100, 90, 90], k);
  for (const level of ZOOM_LEVELS) assert.equal(zoomAfterKey(key("0"), level), 100);
});

test("按键：要有 Ctrl 或 Cmd、没有 Alt；其他键不管", () => {
  assert.equal(zoomAfterKey(key("+", { ctrlKey: false, metaKey: true }), 100), 110);
  assert.equal(zoomAfterKey(key("+", { ctrlKey: false }), 100), null);
  assert.equal(zoomAfterKey(key("+", { altKey: true }), 100), null);
  for (const k of ["a", "1", "Control", ")", "Process"]) assert.equal(zoomAfterKey(key(k), 100), null, k);
});

test("存下的值只认五档", () => {
  for (const level of ZOOM_LEVELS) assert.equal(parseZoom(String(level)), level);
  for (const bad of [null, "", "9999", "105", " 110", "110.0", "1.1", "NaN"]) assert.equal(parseZoom(bad), 100, String(bad));
});

test("宽布局看放大后剩下的宽度", () => {
  for (const [width, level, wide] of [[899, 100, false], [900, 100, true], [810, 90, true], [809, 90, false], [990, 110, true], [989, 110, false], [1349, 150, false], [1350, 150, true]] as const)
    assert.equal(isWide(width, level), wide, `${width} ${level}`);
});

function fakeWindow(innerWidth: number) {
  const handlers = new Map<string, (event: unknown) => void>();
  const style = new Map<string, string>();
  const classes = new Set<string>();
  const documentElement = {
    style: { setProperty: (name: string, value: string) => void style.set(name, value) },
    classList: { toggle: (name: string, on: boolean) => void (on ? classes.add(name) : classes.delete(name)) },
  };
  const win = { innerWidth, document: { documentElement }, addEventListener: (type: string, handler: (event: unknown) => void) => void handlers.set(type, handler) };
  const press = (k: string): boolean => {
    let prevented = false;
    handlers.get("keydown")!({ ...key(k), preventDefault: () => (prevented = true) });
    return prevented;
  };
  return { win, style, classes, press, fire: (type: string, event: unknown = {}) => handlers.get(type)!(event) };
}
function fakeStorage(value: string | null) {
  const s = { value, full: false, getItem: () => s.value, setItem: (_: string, v: string) => {
    if (s.full) throw new DOMException("x", "QuotaExceededError");
    s.value = v;
  } };
  return s;
}

test("安装时就设好大小与布局；存满时仍能缩放", () => {
  const f = fakeWindow(1000);
  const s = fakeStorage("125");
  const wide = installPanelZoom(f.win as unknown as Window, s);
  assert.deepEqual([f.style.get("zoom"), f.style.get("--zoom"), wide.matches, f.classes.has("wide")], ["1.25", "1.25", false, false]);
  s.full = true;
  assert.equal(f.press("-"), true);
  assert.deepEqual([f.style.get("zoom"), wide.matches, f.classes.has("wide"), s.value], ["1.1", true, true, "125"]);
  assert.equal(f.press("a"), false);
});

test("宽窄变了才通知；取消后不再通知；另一个窗口改的、整个清空的都跟着变", () => {
  const f = fakeWindow(1000);
  const s = fakeStorage(null);
  const wide = installPanelZoom(f.win as unknown as Window, s);
  const seen: boolean[] = [];
  const stop = wide.onChange(() => seen.push(wide.matches));
  f.press("+");
  assert.deepEqual(seen, []);
  f.press("+");
  assert.deepEqual(seen, [false]);
  f.win.innerWidth = 1200;
  f.fire("resize");
  assert.deepEqual(seen, [false, true]);

  s.value = "150";
  f.fire("storage", { key: "note_draft|x" });
  assert.equal(f.style.get("zoom"), "1.25");
  f.fire("storage", { key: "panel_zoom" });
  assert.deepEqual([f.style.get("zoom"), seen.at(-1)], ["1.5", false]);
  stop();
  s.value = null;
  f.fire("storage", { key: null });
  assert.deepEqual([f.style.get("zoom"), wide.matches, seen.length], ["1", true, 3]);
});
