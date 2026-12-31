import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { mediaStatusText, savedStatusText } from "../messaging/save_requests.ts";
import { FakeNode, fakeDocument } from "../../../tests/helpers/fake_document.ts";
import { button, createListRenderer, el } from "../ui/dom.ts";
import { problemText } from "../ui/material_list.ts";
import { live, localize, reasonText } from "../ui/text.ts";
import { chooseProblem } from "../ui/manager_host.ts";
import type { MaterialEntry } from "../workspace/material_scan.ts";
import { buildMeta, type MaterialPostInput } from "../workspace/material_format.ts";
import { unsavableReason } from "../workspace/material_check.ts";
import { colon, errorDetail, joinClauses, joinItems, language, parens, setLanguage, t, technical, textFor } from "./index.ts";

const CJK = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
afterEach(() => void setLanguage("zh_CN"));

test("换语言：返回有没有变，之后的文字用新的语言；没有这条文案时抛出", () => {
  assert.equal(setLanguage("zh_CN"), false);
  assert.equal(setLanguage("en"), true);
  assert.equal(language(), "en");
  assert.equal(t("settingsTitle"), textFor("en", "settingsTitle"));
  assert.throws(() => t("noSuchKey"));
});

test("标点按语言；没有说明时外层那句话后面什么都不加", () => {
  assert.deepEqual([colon("甲"), parens("甲"), joinItems(["甲", "乙"]), joinClauses(["甲", "乙"])], ["：甲", "（甲）", "甲、乙", "甲；乙"]);
  setLanguage("en");
  assert.deepEqual([colon("a"), parens("a"), joinItems(["a", "b"]), joinClauses(["a", "b"])], [": a", " (a)", "a, b", "a; b"]);
  assert.deepEqual([colon(""), parens("")], ["", ""]);
});

test("技术细节只在中文界面显示；浏览器给出的异常两种界面都显示", () => {
  const own = new Error("缺少发帖时间");
  const browser = new DOMException("The request is not allowed", "NotAllowedError");
  assert.equal(technical("细节"), "细节");
  assert.equal(errorDetail(own), "Error: 缺少发帖时间");
  setLanguage("en");
  assert.equal(technical("细节"), "");
  assert.equal(errorDetail(own), "");
  assert.equal(errorDetail(browser), "NotAllowedError: The request is not allowed");
});

test("英文界面：数据不全时仍判为不能保存，只留外层那句话", () => {
  const post = { id: "x" } as unknown as MaterialPostInput;
  assert.match(unsavableReason(post, "2026-12-31T00:00:00.000Z", null)!, /帖子 ID 不合规/);
  setLanguage("en");
  assert.equal(unsavableReason(post, "2026-12-31T00:00:00.000Z", null), "");
  assert.throws(() => buildMeta(post, "2026-12-31T00:00:00.000Z"), (error: Error) => error.message !== "" && !CJK.test(error.message));
});

test("英文界面：网页上的状态文字、换文件夹的说明都没有中文", () => {
  setLanguage("en");
  const media = { type: "material_progress", post_id: "1", state: "media", total: 3, done: 1, too_large: 1, failed: 1, percent: null, note: null, videos: 2, unchanged: false, video_missing: true, gif_missing: false, article_partial: false } as const;
  const texts = [
    mediaStatusText(media),
    mediaStatusText({ ...media, too_large: 0, failed: 0, percent: 40, thread: { count: 4, complete: false } }),
    savedStatusText(false),
    savedStatusText(true),
    chooseProblem({ ok: false, code: "invalid", detail: "workspace.json 不是 JSON" }),
    chooseProblem({ ok: false, code: "too_new", detail: "2" }),
  ];
  for (const text of texts) assert.ok(text !== "" && !CJK.test(text), text);
});

test("素材的文件有问题：按字段说明，不看中文字句", () => {
  const entry = { article: { full_text: true, markdown: null }, note_error: "Error: 坏了", problem: "随便" } as unknown as MaterialEntry;
  assert.match(problemText(entry), /note\.json.*坏了.*；.*article\.md/);
  setLanguage("en");
  assert.match(problemText(entry), /note\.json.*; .*article\.md/);
  assert.ok(!CJK.test(problemText(entry)));
  assert.equal(problemText({ article: null, problem: null } as unknown as MaterialEntry), "");
});

test("只生成一次的文字：换语言后由 localize 重写；一个节点以最后一次登记的为准", () => {
  const root = new FakeNode("div");
  const add = (node: unknown): FakeNode => (root.append(node as FakeNode), node as FakeNode);
  const title = add(el(fakeDocument, "h3", "", () => t("tagsTitle")));
  const act = add(button(fakeDocument, () => t("showMore"), () => {}));
  const fixed = add(el(fakeDocument, "p", "", "帖子的文字"));
  const twice = add(live(live(el(fakeDocument, "p", ""), (n) => (n.textContent = "旧")), (n) => (n.textContent = t("saved"))));
  setLanguage("en");
  localize({ querySelectorAll: () => root.children } as unknown as ParentNode);
  assert.deepEqual([title, act, fixed, twice].map((n) => n.textContent), [textFor("en", "tagsTitle"), textFor("en", "showMore"), "帖子的文字", textFor("en", "saved")]);
});

test("列表：内容没变不重新生成，换了语言重新生成", () => {
  const root = new FakeNode("div");
  let made = 0;
  const render = createListRenderer<number[]>(root as unknown as HTMLElement, (data) => (made++, data.map(() => el(fakeDocument, "p", "", t("saved")))));
  render([1]);
  render([1]);
  assert.equal(made, 1);
  setLanguage("en");
  render([1]);
  assert.equal(made, 2);
  assert.equal(root.textContent, textFor("en", "saved"));
});

test("没有保存的原因：换语言后不留旧语言的文字，改用同一类原因的概括", () => {
  const conflict = reasonText({ ok: false, code: "conflict", reason: "文件被外部修改" });
  const failed = reasonText({ ok: false, code: "error", reason: "读写文件出错" });
  assert.deepEqual([conflict(), failed()], ["：文件被外部修改", "：读写文件出错"]);
  setLanguage("en");
  assert.deepEqual([conflict(), failed()], [`: ${textFor("en", "fileModified")}`, ""]);
});
