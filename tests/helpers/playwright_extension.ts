// 端到端测试基础设施：加载扩展的测试构建；把 x.com 与媒体主机路由到回放数据。

import { chromium } from "@playwright/test";
import type { BrowserContext } from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";

/** 测试构建（node build.mjs --test）：__XPIE_TEST__ 为 true，管理页有 globalThis.xpieTest。 */
const DIST = join(import.meta.dirname, "..", "..", "dist_test");

/** Linux 上 Chromium 的界面语言看环境变量 LANGUAGE，其他系统看 --lang；locale 是网页看到的语言。 */
const browserLanguage = (language: string) => ({ locale: language, env: { ...process.env, LANGUAGE: language.replace("-", "_") } as Record<string, string> });

export type XRoute = { status?: number; contentType?: string; body: string | Buffer };

/** 回放的媒体主机（其他主机一律中止：自动化测试不访问真实网站）。 */
const MEDIA_HOSTS = new Set(["pbs.twimg.com", "video.twimg.com"]);

/**
 * 用全新的用户数据目录启动 Chromium 并加载 dist_test/ 中的扩展。调用方负责 context.close()。
 * language：浏览器的界面语言（chrome.i18n.getUILanguage()）。默认固定为中文，不跟随运行测试的机器。
 */
export async function launchWithExtension(language: "zh-CN" | "en-US" = "zh-CN"): Promise<{ context: BrowserContext; extensionId: string }> {
  if (!existsSync(join(DIST, "manifest.json"))) {
    throw new Error(`找不到 ${DIST}/manifest.json：请先做测试构建 node build.mjs --test（npm run e2e 会先构建）`);
  }
  // 用户数据目录传空字符串：Playwright 新建临时目录，关闭后自行清理。
  // channel "chromium" 使用完整 Chromium 的新无头模式，支持加载扩展。
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    ...browserLanguage(language),
    args: [`--lang=${language}`, `--disable-extensions-except=${DIST}`, `--load-extension=${DIST}`],
  });
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker"));
    return { context, extensionId: new URL(worker.url()).host };
  } catch (error) {
    await context.close();
    throw error;
  }
}

/**
 * 路由所有 http(s) 请求：x.com 下命中 routes（按 pathname，忽略查询串）的按 XRoute 返回，未命中的返回 404；
 * pbs.twimg.com、video.twimg.com 命中 media（按“主机 + 路径”，如 "pbs.twimg.com/media/a.jpg"，忽略查询串）的按 XRoute 返回，
 * 未命中的返回 404；其他主机一律中止。自动化测试不访问任何真实网站。
 */
export async function routeX(context: BrowserContext, routes: Record<string, XRoute>, media: Record<string, XRoute> = {}): Promise<void> {
  await context.route(
    (url) => url.protocol === "http:" || url.protocol === "https:",
    async (route) => {
      const url = new URL(route.request().url());
      const isX = url.protocol === "https:" && url.hostname === "x.com";
      const isMedia = url.protocol === "https:" && MEDIA_HOSTS.has(url.hostname);
      if (!isX && !isMedia) {
        await route.abort("blockedbyclient");
        return;
      }
      const table = isX ? routes : media;
      const key = isX ? url.pathname : `${url.hostname}${url.pathname}`;
      const hit = Object.hasOwn(table, key) ? table[key] : undefined;
      if (hit === undefined) {
        await route.fulfill({ status: 404, contentType: "text/plain", body: "" });
        return;
      }
      await route.fulfill({ status: hit.status ?? 200, contentType: hit.contentType, body: hit.body });
    },
  );
}
