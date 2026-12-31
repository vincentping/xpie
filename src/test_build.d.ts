// esbuild 的 define（build.mjs）：__XPIE_TEST__ 只在测试构建中为 true，__XPIE_DEV__ 在开发与测试构建中为 true，产品构建都为 false。
// node --test 直接运行源码时没有定义，用到的地方一律写成 `typeof __XPIE_TEST__ !== "undefined" && __XPIE_TEST__`（__XPIE_DEV__ 同样）。
declare const __XPIE_TEST__: boolean;
declare const __XPIE_DEV__: boolean;
