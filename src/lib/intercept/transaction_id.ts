// page_bridge 中查找 X 网页自己生成 x-client-transaction-id 的函数。
// X 的请求过滤器模块导出一个 (host, path, method) 函数，
// 它调用页面首次请求时创建并缓存的生成函数。模块编号与导出名每次发版都可能变，所以按代码特征查找，不写死。
// 只调用这个函数，不加载新代码、不发请求。

import type { TidGenerator } from "../messaging/tid_channel.ts";

type WebpackRequire = ((id: string) => unknown) & { m?: Record<string, unknown> };

/** 模块代码同时含这两个特征的，才是生成 transaction-id 的过滤器模块。 */
const MODULE_MARKS = ["x-client-transaction-id", "jf.x.com"];
/** 导出的函数中含这个特征的，是 (host, path, method) 生成函数。 */
const FUNCTION_MARK = "jf.x.com";

function source(value: unknown): string {
  try {
    return Function.prototype.toString.call(value);
  } catch {
    return "";
  }
}

/** 用 webpack 的 chunk 回调拿到模块加载函数。网页没有 webpack 模块表时返回 null。 */
function webpackRequire(win: object): WebpackRequire | null {
  const chunks = (win as Record<string, unknown>).webpackChunk_twitter_responsive_web;
  if (!Array.isArray(chunks) || typeof chunks.push !== "function") return null;
  let found: WebpackRequire | null = null;
  chunks.push([[Symbol("xpie")], {}, (require: WebpackRequire) => {
    found = require;
  }]);
  return typeof found === "function" ? found : null;
}

/** 返回生成函数；找不到时返回 null（该通道“不可用”）。 */
export function findTransactionIdGenerator(win: object): TidGenerator | null {
  try {
    const require = webpackRequire(win);
    if (require === null || typeof require.m !== "object" || require.m === null) return null;
    for (const [id, factory] of Object.entries(require.m)) {
      const code = source(factory);
      if (!MODULE_MARKS.every((mark) => code.includes(mark))) continue;
      const exports = require(id);
      if (typeof exports !== "object" || exports === null) continue;
      for (const key of Object.keys(exports)) {
        const fn = (exports as Record<string, unknown>)[key];
        if (typeof fn === "function" && source(fn).includes(FUNCTION_MARK)) {
          return (path: string) => Promise.resolve((fn as (host: string, path: string, method: string) => unknown)("https://x.com", path, "GET"));
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}
