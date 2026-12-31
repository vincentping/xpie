// 打包：把现有的 dist/ 打成 xpie_<版本号>.zip。只打包，不构建；npm run package 会先做产品构建。
// 用法：node package.mjs [--out <目录>]，默认输出到 release/。
// 文件排序、时间固定，相同的 dist/ 得到逐字节相同的包，可以用 SHA-256 核对发出的是哪一个。
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";

const ROOT = import.meta.dirname;
const DIST = join(ROOT, "dist");
const ALLOWED = new Set([".js", ".html", ".css", ".json", ".png"]);
/** zip 中的日期：1980-01-01 00:00，格式能表示的最早时间。 */
const DOS_DATE = 0x21;
const UTF8_NAMES = 0x0800;
const DEFLATE = 8;
const VERSION = 20;

function outDir() {
  const args = process.argv.slice(2);
  if (args.length === 0) return join(ROOT, "release");
  if (args.length !== 2 || args[0] !== "--out") throw new Error("用法：node package.mjs [--out <目录>]");
  return resolve(args[1]);
}

function distFiles() {
  if (!existsSync(join(DIST, "manifest.json"))) throw new Error("没有 dist/：先执行 npm run build");
  const names = readdirSync(DIST, { recursive: true })
    .filter((name) => statSync(join(DIST, name)).isFile())
    .map((name) => name.replaceAll("\\", "/"))
    .sort();
  const files = names.map((name) => ({ name, data: readFileSync(join(DIST, name)) }));
  for (const { name, data } of files) {
    if (!ALLOWED.has(extname(name))) throw new Error(`dist/ 中有不该打包的文件：${name}`);
    if (extname(name) === ".js" && data.includes("sourceMappingURL")) throw new Error(`${name} 带有 source map，不是产品构建：先执行 npm run build`);
  }
  // 开发构建的管理页有“开发”部分，产品构建没有。
  if (files.some(({ name, data }) => name === "manager.html" && data.includes('id="dev-page"'))) throw new Error("dist/ 是开发构建：先执行 npm run build");
  return files;
}

function zip(files) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const path = Buffer.from(name, "utf8");
    const packed = deflateRawSync(data, { level: 9 });
    // 文件头与中央目录共有的 26 字节：版本、标志、压缩方式、时间、日期、CRC、两个大小、名称长度、附加长度。
    const common = Buffer.alloc(26);
    common.writeUInt16LE(VERSION, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(DEFLATE, 4);
    common.writeUInt16LE(DOS_DATE, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(path.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, path, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    central.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, VERSION, 0]), common, tail, path]));
    locals.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const { version } = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
const files = distFiles();
const bytes = zip(files);
const out = outDir();
mkdirSync(out, { recursive: true });
const target = join(out, `xpie_${version}.zip`);
writeFileSync(target, bytes);
console.log(`${target}\n${files.length} 个文件，${bytes.length} 字节\nSHA-256 ${createHash("sha256").update(bytes).digest("hex")}`);
