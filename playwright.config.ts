import { defineConfig } from "@playwright/test";

// 端到端测试：加载 dist/ 中的扩展，x.com 由 tests/helpers/playwright_extension.ts 的 routeX 回放。
// npm run e2e 先构建再运行。
export default defineConfig({
  testDir: "tests/e2e",
  workers: 1,
  timeout: 30_000,
  reporter: "list",
});
