#!/usr/bin/env node
/**
 * 打包后自检：确保 dist/win-unpacked 里的前端与源码**逐字节一致**。
 *
 * 为什么需要（2026-11-28 真实事故）：
 *   1.7.2 的 Setup.exe 打包于 11-27 17:59，而 r42 的 logo-mark.svg / cover-default.svg
 *   是 11-28 13:29 才创建的 —— exe 里根本不可能有它们。
 *   当时是「手工把前端 robocopy 进 win-unpacked」，本地看着是新的、包却是旧的。
 *   这类问题肉眼完全看不出来，只能靠机器校验。
 *
 * 用法：
 *   node scripts/verify-build.mjs            校验 dist/win-unpacked
 *   node scripts/verify-build.mjs --strict   连同「源码里存在但产物里缺失」也算失败
 *
 * 退出码：0 全部一致；1 有差异（CI / npm run dist 会因此中断）。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const srcLan = path.resolve(appRoot, "..", "lan");
const distLan = path.join(appRoot, "dist", "win-unpacked", "resources", "lan");

const problems = [];

function readVersion(file, pattern) {
  try {
    const match = fs.readFileSync(file, "utf8").match(pattern);
    return match ? match[1] : "(未找到)";
  } catch {
    return "(文件缺失)";
  }
}

if (!fs.existsSync(distLan)) {
  console.error(`✗ 找不到打包产物：${distLan}`);
  console.error("  先执行 npm run dist");
  process.exit(1);
}

// ── 1. 三处版本号必须一致（源码 vs 产物）────────────────────────────────
const versionChecks = [
  ["public/cinema.js", /APP_BUILD = "([^"]+)"/],
  ["public/cinema.html", /\?v=([\w-]+)"/],
  ["server.mjs", /LAN_VERSION = "([^"]+)"/],
];

console.log("── 版本号 ──");
for (const [rel, pattern] of versionChecks) {
  const srcVer = readVersion(path.join(srcLan, rel), pattern);
  const distVer = readVersion(path.join(distLan, rel), pattern);
  const ok = srcVer === distVer && srcVer !== "(未找到)" && srcVer !== "(文件缺失)";
  console.log(`${ok ? "✓" : "✗"} ${rel.padEnd(24)} src=${srcVer.padEnd(22)} dist=${distVer}`);
  if (!ok) problems.push(`版本号不一致：${rel}（src=${srcVer} dist=${distVer}）`);
}

// ── 2. 前端静态资源逐字节比对 ──────────────────────────────────────────
console.log("\n── 静态资源 ──");
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith("_bak")) return []; // 手工备份目录不参与比对
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}

let same = 0;
let diff = 0;
let missing = 0;
const publicSrc = path.join(srcLan, "public");
for (const file of walk(publicSrc)) {
  const rel = path.relative(publicSrc, file);
  const target = path.join(distLan, "public", rel);
  if (!fs.existsSync(target)) {
    missing += 1;
    problems.push(`产物缺文件：public/${rel}`);
    console.log(`✗ 缺失  public/${rel}`);
    continue;
  }
  if (fs.readFileSync(file).equals(fs.readFileSync(target))) {
    same += 1;
  } else {
    diff += 1;
    problems.push(`内容不一致：public/${rel}`);
    console.log(`✗ 不一致 public/${rel}`);
  }
}
console.log(`  一致 ${same} 个 · 不一致 ${diff} 个 · 缺失 ${missing} 个`);

// ── 3. 后端 .mjs 逐个比对（漏打包会直接 MODULE_NOT_FOUND）─────────────────
console.log("\n── 后端模块 ──");
let jsSame = 0;
for (const name of fs.readdirSync(srcLan).filter((f) => f.endsWith(".mjs"))) {
  const target = path.join(distLan, name);
  if (!fs.existsSync(target)) {
    problems.push(`产物缺后端模块：${name}`);
    console.log(`✗ 缺失  ${name}`);
    continue;
  }
  if (fs.readFileSync(path.join(srcLan, name)).equals(fs.readFileSync(target))) {
    jsSame += 1;
  } else {
    problems.push(`后端模块内容不一致：${name}`);
    console.log(`✗ 不一致 ${name}`);
  }
}
console.log(`  一致 ${jsSame} 个`);

// ── 4. 安装包是否比产物旧（最容易踩的坑）────────────────────────────────
console.log("\n── 安装包新鲜度 ──");
const exeDir = path.join(appRoot, "dist");
const exes = fs.existsSync(exeDir)
  ? fs.readdirSync(exeDir).filter((f) => f.endsWith("-Setup.exe") || f.startsWith("一起听-Setup-") && f.endsWith(".exe"))
  : [];
if (!exes.length) {
  console.log("  （dist 下还没有 Setup.exe，跳过）");
} else {
  const newestExe = exes
    .map((f) => ({ f, t: fs.statSync(path.join(exeDir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t)[0];
  const newestSrc = walk(srcLan)
    .map((f) => fs.statSync(f).mtimeMs)
    .reduce((a, b) => Math.max(a, b), 0);
  const fresh = newestExe.t >= newestSrc;
  const fmt = (t) => new Date(t).toISOString().slice(0, 16).replace("T", " ");
  console.log(`${fresh ? "✓" : "✗"} ${newestExe.f}  ${fmt(newestExe.t)}`);
  console.log(`  最新源码  ${fmt(newestSrc)}`);
  if (!fresh) {
    problems.push(
      `安装包比源码旧：${newestExe.f}（${fmt(newestExe.t)}）< 源码（${fmt(newestSrc)}）—— 需要重新 npm run dist`,
    );
  }
}

// ── 结果 ──────────────────────────────────────────────────────────────
console.log("");
if (problems.length) {
  console.error(`✗ 自检未通过，共 ${problems.length} 项：`);
  for (const p of problems) console.error(`  · ${p}`);
  process.exit(1);
}
console.log("✓ 自检通过：产物与源码完全一致，安装包也是最新的");