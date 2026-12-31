import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_PANEL_IDS, parsePanelMessage } from "./panel_channel.ts";

test("窗口之间的通知：只留工作空间 ID、种类与帖子 ID；不合规的丢弃", () => {
  assert.deepEqual(parsePanelMessage({ workspace_id: "w", kind: "materials", post_ids: ["1"], text: "多余" }), { workspace_id: "w", kind: "materials", post_ids: ["1"] });
  for (const bad of [null, "queue", {}, { workspace_id: 1, kind: "queue", post_ids: [] }, { workspace_id: "w", kind: "other", post_ids: [] }, { workspace_id: "w", kind: "materials", post_ids: ["../x"] }, { workspace_id: "w", kind: "materials", post_ids: Array(MAX_PANEL_IDS + 1).fill("1") }]) {
    assert.equal(parsePanelMessage(bad), null);
  }
});
