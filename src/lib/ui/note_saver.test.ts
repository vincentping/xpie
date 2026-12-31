// 备注自动保存的时机：不丢输入、不同时保存两次。
import { test } from "node:test";
import assert from "node:assert/strict";
import type { EditResult } from "../workspace/material_edit.ts";
import { createNoteSaver, type NoteState } from "./note_saver.ts";

function setup(answer: (text: string) => Promise<EditResult> = async () => ({ ok: true })) {
  const box = { value: "原来的" };
  const written: string[] = [];
  const states: NoteState["kind"][] = [];
  const timers = new Map<number, () => void>();
  let next = 1;
  const saver = createNoteSaver({
    value: () => box.value,
    save: (text) => {
      written.push(text);
      return answer(text);
    },
    onState: (s) => states.push(s.kind),
    setTimer: (job) => {
      timers.set(next, job);
      return next++;
    },
    clearTimer: (id) => void timers.delete(id),
  });
  const type = (text: string): void => {
    box.value = text;
    saver.edited();
  };
  return { box, written, states, timers, saver, type };
}

test("停止输入后只保存一次；改回原来的内容不保存", async () => {
  const s = setup();
  s.type("一");
  s.type("一二");
  assert.equal(s.timers.size, 1);
  [...s.timers.values()][0]!();
  assert.equal(await s.saver.flush(), true);
  assert.deepEqual(s.written, ["一二"]);
  assert.deepEqual(s.states, ["editing", "editing", "saving", "saved"]);
  s.type("一二三");
  s.type("一二");
  assert.equal(s.timers.size, 0);
  assert.equal(await s.saver.flush(), true);
  assert.equal(s.written.length, 1);
});

test("保存期间继续输入：接着保存最新的，不同时保存两次", async () => {
  const done: Array<(r: EditResult) => void> = [];
  const s = setup(() => new Promise((r) => done.push(r)));
  s.type("一");
  const first = s.saver.flush();
  s.type("一二");
  const second = s.saver.flush();
  assert.equal(done.length, 1);
  done[0]!({ ok: true });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(done.length, 2);
  done[1]!({ ok: true });
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.deepEqual(s.written, ["一", "一二"]);
  assert.equal(s.saver.dirty(), false);
});

test("没有保存成功：输入的内容还在，说明原因，之后可以再保存或换成文件里的内容", async () => {
  let ok = false;
  const s = setup(async () => {
    if (!ok) throw new Error("读不到");
    return { ok: true };
  });
  s.type("新的");
  assert.equal(await s.saver.flush(), false);
  assert.equal(s.box.value, "新的");
  assert.equal(s.saver.dirty(), true);
  assert.equal(s.states.at(-1), "failed");
  ok = true;
  assert.equal(await s.saver.flush(), true);
  s.type("又改");
  s.box.value = "文件里的";
  s.saver.reset();
  assert.equal(s.timers.size, 0);
  assert.equal(await s.saver.flush(), true);
  assert.deepEqual(s.written, ["新的", "新的"]);
});

test("编辑基线：传上次保存成功的内容；失败不改基线，reset 后换成文件的内容", async () => {
  const bases: string[] = [];
  let fail = false;
  const box = { value: "原来的" };
  const saver = createNoteSaver({
    value: () => box.value,
    save: async (_text, base) => {
      bases.push(base);
      return fail ? { ok: false, code: "conflict", reason: "文件被外部修改，没有覆盖" } : { ok: true };
    },
    onState: () => {},
    setTimer: () => 0,
    clearTimer: () => {},
  });
  box.value = "一";
  assert.equal(await saver.flush(), true);
  box.value = "一二";
  fail = true;
  assert.equal(await saver.flush(), false);
  assert.equal(await saver.flush(), false);
  // 用户载入文件里的内容：基线换成它。
  box.value = "外部的";
  saver.reset();
  fail = false;
  box.value = "外部的，接着写";
  assert.equal(await saver.flush(), true);
  assert.deepEqual(bases, ["原来的", "一", "一", "外部的"]);
});
