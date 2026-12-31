import { test } from "node:test";
import assert from "node:assert/strict";
import { findTransactionIdGenerator } from "./transaction_id.ts";

/** 模拟 X 的 webpack 模块表：模块编号、导出名都是随意的，只有代码特征相同。 */
function fakeWebpack(modules: Record<string, { factory: unknown; exports: Record<string, unknown> }>) {
  const require = Object.assign((id: string) => modules[id]!.exports, {
    m: Object.fromEntries(Object.entries(modules).map(([id, m]) => [id, m.factory])),
  });
  const chunks: unknown[] = [];
  chunks.push = (...items: unknown[]) => {
    for (const item of items) (item as [unknown, unknown, (r: unknown) => void])[2](require);
    return chunks.length;
  };
  return { webpackChunk_twitter_responsive_web: chunks };
}

test("按代码特征找到生成函数，用 x.com 与 GET 调用；不依赖模块编号与导出名", async () => {
  const calls: unknown[][] = [];
  async function generate(host: string, path: string, method: string) {
    calls.push([host, path, method]);
    if (host.includes("jf.x.com")) return "jf";
    return "dGlk";
  }
  const win = fakeWebpack({
    "1": { factory: function other() { return "x-client-transaction-id"; }, exports: { a: () => "jf.x.com" } },
    "777": {
      factory: function filter() { return ["x-client-transaction-id", "jf.x.com"]; },
      exports: { Zz: 1, q: function notIt() { return 0; }, kk: generate },
    },
  });
  const generator = findTransactionIdGenerator(win);
  assert.ok(generator);
  assert.equal(await generator("/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/Followers"), "dGlk");
  assert.deepEqual(calls, [["https://x.com", "/i/api/graphql/RE3xAAAAAAAAAAAAAAAAAA/Followers", "GET"]]);
});

test("找不到时返回 null：没有模块表、没有带特征的模块、模块里没有带特征的函数", () => {
  assert.equal(findTransactionIdGenerator({}), null);
  assert.equal(findTransactionIdGenerator({ webpackChunk_twitter_responsive_web: "x" }), null);
  assert.equal(findTransactionIdGenerator(fakeWebpack({ "1": { factory: function f() { return "nothing"; }, exports: {} } })), null);
  assert.equal(
    findTransactionIdGenerator(fakeWebpack({ "2": { factory: function f() { return ["x-client-transaction-id", "jf.x.com"]; }, exports: { a: () => 1 } } })),
    null,
  );
});
