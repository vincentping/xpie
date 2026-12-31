// 构建：src/entries/* 各打成一个文件，原样复制 static/，输出到 dist/。
// 用法：node build.mjs [--dev | --test] [--watch]。三种构建：
//   不带参数：产品构建，输出到 dist/；--dev：开发构建，也输出到 dist/（换目录会换扩展 ID），__XPIE_DEV__ 为 true；
//   --test：测试构建，输出到 dist_test/，__XPIE_TEST__ 与 __XPIE_DEV__ 都为 true（管理页的 globalThis.xpieTest、网页按钮的 open Shadow DOM）。
// 产品构建中两个常量都为 false，相关代码被 esbuild 去掉（tests/acceptance/test_build_isolation、product_build 检查）。
// 管理页的“开发”部分（src/lib/ui/dev_page.html）只在开发与测试构建中合入 manager.html。
import * as esbuild from "esbuild";
import { cpSync, readdirSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = import.meta.dirname;
const SRC_ENTRIES = join(ROOT, "src", "entries");
const STATIC = join(ROOT, "static");
const isWatch = process.argv.includes("--watch");
const isTest = process.argv.includes("--test");
const isDev = isTest || process.argv.includes("--dev");
const DEV_PAGE = join(ROOT, "src", "lib", "ui", "dev_page.html");
const DEV_MARKER = "<!-- xpie:dev_page -->";
const DIST = join(ROOT, isTest ? "dist_test" : "dist");

function checkVersion() {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const manifest = JSON.parse(readFileSync(join(STATIC, "manifest.json"), "utf8"));
  if (pkg.version !== manifest.version) {
    throw new Error(`版本号不一致：package.json ${pkg.version}，manifest.json ${manifest.version}`);
  }
}

function copyStatic() {
  checkVersion();
  cpSync(STATIC, DIST, { recursive: true });
  const html = readFileSync(join(STATIC, "manager.html"), "utf8");
  if (html.split(DEV_MARKER).length !== 2) throw new Error(`manager.html 中应恰好有一处 ${DEV_MARKER}`);
  writeFileSync(join(DIST, "manager.html"), html.replace(DEV_MARKER, () => (isDev ? readFileSync(DEV_PAGE, "utf8") : "")));
}

const entryPoints = readdirSync(SRC_ENTRIES)
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
  .map((name) => join(SRC_ENTRIES, name));

const options = {
  entryPoints,
  outdir: DIST,
  bundle: true,
  format: "iife",
  // 与 manifest.json 的 minimum_chrome_version 一致（依据见 docs/operations.md §3）。
  target: "chrome122",
  charset: "utf8",
  // 去掉不会执行的分支（只在开发与测试构建中有的部分）；不改名字，代码仍可读。
  minifySyntax: !isDev,
  sourcemap: isWatch ? "inline" : false,
  logLevel: "info",
  define: { __XPIE_TEST__: isTest ? "true" : "false", __XPIE_DEV__: isDev ? "true" : "false" },
};

rmSync(DIST, { recursive: true, force: true });
copyStatic();

if (isWatch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const recopy = () => {
    try {
      copyStatic();
      console.log("static/ 已重新复制");
    } catch (error) {
      console.error(error);
    }
  };
  watch(STATIC, { recursive: true }, recopy);
  if (isDev) watch(DEV_PAGE, recopy);
  console.log("监视中：src/ 与 static/ 的改动会自动构建到 dist/");
} else {
  await esbuild.build(options);
}
