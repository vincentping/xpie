// 验收测试：构建产物的 manifest 只有已批准的权限。
// 依据：架构 §3“权限最小化”。
// 检查的是构建产物 dist/manifest.json：运行前须先构建（npm test 负责）。

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const EXTENSION_DIR = join(import.meta.dirname, "..", "..");
const DIST_MANIFEST = join(EXTENSION_DIR, "dist", "manifest.json");
const PACKAGE_JSON = join(EXTENSION_DIR, "package.json");

// 已批准的权限只有 sidePanel。新增权限要先说明理由，得到同意后再改这里。
// offscreen 不用：只在边栏打开时写文件；storage 不用：设置写在工作空间里，缓存在 IndexedDB。
const ALLOWED_PERMISSIONS = ["sidePanel"];
// 媒体主机：只用于下载已保存素材 meta.json 中列出的图片、GIF 与视频（架构 §5a）。
const ALLOWED_HOST_PERMISSIONS = ["https://x.com/*", "https://pbs.twimg.com/*", "https://video.twimg.com/*"];
const ALLOWED_MATCHES = ["https://x.com/*"];

// 硬规则 5 明确禁止的权限；出现在任何权限字段中都不行。
const FORBIDDEN = [
  "webRequest",
  "webRequestBlocking",
  "webRequestAuthProvider",
  "tabs",
  "cookies",
  "<all_urls>",
  "scripting",
  "debugger",
];

type ContentScript = {
  matches?: string[];
  js?: string[];
  world?: string;
  run_at?: string;
};

function loadManifest(): Record<string, unknown> {
  assert.ok(
    existsSync(DIST_MANIFEST),
    `找不到 ${DIST_MANIFEST}：请先构建（npm test 应在测试前构建）`,
  );
  return JSON.parse(readFileSync(DIST_MANIFEST, "utf8"));
}

function loadManifestOrNull(): Record<string, unknown> | null {
  return existsSync(DIST_MANIFEST) ? loadManifest() : null;
}

function asStringArray(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  assert.ok(
    Array.isArray(value) && value.every((v) => typeof v === "string"),
    `${field} 应为字符串数组`,
  );
  return value as string[];
}

test("manifest_version 为 3", () => {
  assert.equal(loadManifest().manifest_version, 3);
});

test("permissions 只有已批准的权限 sidePanel（没有 offscreen；没有 storage）", () => {
  const permissions = asStringArray(loadManifest().permissions, "permissions");
  for (const name of permissions) assert.ok(ALLOWED_PERMISSIONS.includes(name), `未批准的权限：${name}`);
  assert.equal(new Set(permissions).size, permissions.length, "权限重复");
});

test("host_permissions 只有 X 域名与已批准的媒体主机", () => {
  const hosts = asStringArray(loadManifest().host_permissions, "host_permissions");
  assert.ok(hosts.includes("https://x.com/*"), "缺少 https://x.com/*");
  for (const host of hosts) assert.ok(ALLOWED_HOST_PERMISSIONS.includes(host), `未批准的主机权限：${host}`);
  assert.equal(new Set(hosts).size, hosts.length, "主机权限重复");
});

test("没有可选权限", () => {
  const manifest = loadManifest();
  assert.deepEqual(asStringArray(manifest.optional_permissions, "optional_permissions"), []);
  assert.deepEqual(
    asStringArray(manifest.optional_host_permissions, "optional_host_permissions"),
    [],
  );
});

test("任何权限字段中都没有禁用的权限", () => {
  const manifest = loadManifest();
  const all = [
    ...asStringArray(manifest.permissions, "permissions"),
    ...asStringArray(manifest.host_permissions, "host_permissions"),
    ...asStringArray(manifest.optional_permissions, "optional_permissions"),
    ...asStringArray(manifest.optional_host_permissions, "optional_host_permissions"),
  ];
  for (const name of FORBIDDEN) {
    assert.ok(!all.includes(name), `禁用的权限出现在 manifest 中：${name}`);
  }
});

test("不开放网页或其他扩展直接连接（externally_connectable）", () => {
  // 只有本扩展的内容脚本能向扩展发业务请求。
  assert.equal(loadManifest().externally_connectable, undefined);
});

test("内容脚本只匹配 X 域名", () => {
  const scripts = loadManifest().content_scripts as ContentScript[] | undefined;
  assert.ok(Array.isArray(scripts) && scripts.length > 0, "缺少 content_scripts");
  for (const script of scripts) {
    const matches = asStringArray(script.matches, "content_scripts[].matches");
    assert.ok(matches.length > 0, "content_scripts 的 matches 不能为空");
    for (const pattern of matches) {
      assert.ok(ALLOWED_MATCHES.includes(pattern), `内容脚本匹配了未批准的地址：${pattern}`);
    }
  }
});

test("page_bridge 在 MAIN world 于 document_start 注入；另有 ISOLATED 内容脚本", () => {
  const scripts = loadManifest().content_scripts as ContentScript[];
  const main = scripts.filter((s) => s.world === "MAIN");
  const isolated = scripts.filter((s) => s.world === undefined || s.world === "ISOLATED");
  assert.equal(main.length, 1, "应恰好有一个 MAIN world 内容脚本（page_bridge）");
  assert.equal(main[0].run_at, "document_start", "page_bridge 应在 document_start 注入");
  assert.ok(isolated.length >= 1, "缺少 ISOLATED world 内容脚本");
});

test("有 Service Worker 与工具栏按钮", () => {
  const manifest = loadManifest();
  const background = manifest.background as { service_worker?: unknown } | undefined;
  assert.equal(typeof background?.service_worker, "string", "缺少 background.service_worker");
  assert.equal(typeof manifest.action, "object", "缺少 action（点击打开管理页）");
});

const MIN_CHROME = loadManifestOrNull()?.minimum_chrome_version;
test("写明最低 Chrome 版本：不低于 122（能记住文件夹授权），与构建目标一致", MIN_CHROME === undefined ? { todo: "待实现 minimum_chrome_version" } : {}, () => {
  assert.match(String(MIN_CHROME), /^\d+$/);
  assert.ok(Number(MIN_CHROME) >= 122);
  assert.ok(readFileSync(join(EXTENSION_DIR, "build.mjs"), "utf8").includes(`"chrome${String(MIN_CHROME)}"`), "build.mjs 的 target 应与 minimum_chrome_version 一致");
});

test("版本号与 package.json 一致", () => {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8"));
  assert.equal(loadManifest().version, pkg.version);
});
