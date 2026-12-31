// 验收测试：试用包。
// 接口：
//   npm run package = node build.mjs && node package.mjs
//   node package.mjs [--out <目录>]：把现有的 dist/ 打成 <目录>/xpie_<版本号>.zip，默认目录 release/；
//     只打包，不构建（其他测试同时在读 dist/）；相同的 dist/ 每次得到逐字节相同的包。
// 检查 dist/：npm test 会先做产品构建。没有 package.mjs 时显示为 TODO。

import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

const ROOT = join(import.meta.dirname, "..", "..");
const DIST = join(ROOT, "dist");
const SCRIPT = join(ROOT, "package.mjs");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const options = existsSync(SCRIPT) ? {} : { todo: "待实现 npm run package" };

const temporary: string[] = [];
after(() => temporary.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function pack(): Buffer {
  const out = mkdtempSync(join(tmpdir(), "xpie_package_"));
  temporary.push(out);
  execFileSync(process.execPath, [SCRIPT, "--out", out], { cwd: ROOT, stdio: "pipe" });
  assert.deepEqual(readdirSync(out), [`xpie_${pkg.version}.zip`]);
  return readFileSync(join(out, `xpie_${pkg.version}.zip`));
}

/** 按中央目录读出 zip 中的文件，核对大小与 CRC。 */
function unzip(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  assert.ok(end >= 0, "不是 zip");
  const files = new Map<string, Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50, "中央目录损坏");
    const [method, crc, packed, size, nameLength] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 20), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28)];
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    assert.equal(zip.readUInt32LE(local), 0x04034b50, `${name} 的文件头损坏`);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const raw = zip.subarray(start, start + packed);
    assert.ok(method === 0 || method === 8, `${name} 的压缩方式不支持`);
    const data = method === 8 ? inflateRawSync(raw) : Buffer.from(raw);
    assert.deepEqual([data.length, crc32(data)], [size, crc], `${name} 的大小或校验和不符`);
    assert.ok(!files.has(name), `重复的文件 ${name}`);
    if (!name.endsWith("/")) files.set(name, data);
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

test("npm run package：先做产品构建，再打包", options, () => {
  assert.equal(pkg.scripts.package, "node build.mjs && node package.mjs");
});

test("包的内容就是产品构建：manifest.json 在根目录，不多不少", options, () => {
  const files = unzip(pack());
  const dist = (readdirSync(DIST, { recursive: true }) as string[]).filter((name) => statSync(join(DIST, name)).isFile());
  assert.deepEqual([...files.keys()].sort(), dist.map((name) => relative(DIST, join(DIST, name)).replaceAll("\\", "/")).sort());
  for (const [name, data] of files) assert.ok(data.equals(readFileSync(join(DIST, name))), `${name} 与 dist/ 不同`);
  assert.equal(JSON.parse(files.get("manifest.json")!.toString("utf8")).version, pkg.version);
});

test("包里没有 source map、源码、临时文件与本机路径", options, () => {
  for (const [name, data] of unzip(pack())) {
    assert.match(name, /\.(js|html|css|json|png)$/, `不应打包 ${name}`);
    if (name.endsWith(".png")) continue;
    const text = data.toString("utf8");
    for (const marker of ["sourceMappingURL", ROOT, homedir(), "wsl.localhost"]) assert.ok(!text.includes(marker), `${name} 中不应出现 ${marker}`);
  }
});

test("相同的 dist/ 打两次得到相同的包（用 SHA-256 核对发出的包）", options, () => {
  assert.ok(pack().equals(pack()));
});
