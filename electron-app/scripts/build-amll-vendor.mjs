#!/usr/bin/env node
/**
 * 构建随包分发的 AMLL（Apple Music-like Lyrics）核心 bundle → lan/public/vendor/amll/
 *
 * 来源：@applemusic-like-lyrics/core 0.5.2（AGPL-3.0-only，https://github.com/amll-dev/applemusic-like-lyrics）
 * 修改：沿用 YAQMC scripts/patch-dependencies.mjs 的本地修改（见下方 REPLACEMENTS）——
 *       从未成为当前行的歌词行先用 opacity 渲染，首次激活时才创建逐字 mask 动画，
 *       降低打开歌词时的内存峰值。本脚本即该修改的源码（对应源码 = 上游 npm 包 + 本脚本）。
 *
 * 产物（全部进库，verify-build 会逐字节比对到 dist）：
 *   amll-core.bundle.mjs   esbuild 打成的单文件 ESM（含 pixi 等依赖）
 *   style.css              上游 dist/style.css 原样拷贝
 *   LICENSE-AGPL-3.0.txt   上游 LICENSE 原文
 *   NOTICE.md              来源、修改、依赖版本与许可证
 *   versions.json          锁定版本 + 产物 sha256
 *
 * 用法：
 *   node electron-app/scripts/build-amll-vendor.mjs                # 复用工作目录里已装的依赖
 *   node electron-app/scripts/build-amll-vendor.mjs --install      # 先按锁定版本 npm install
 *   node electron-app/scripts/build-amll-vendor.mjs --work <dir>   # 指定依赖工作目录（默认 %TEMP%/yiqi-amll-build）
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..");
const outDir = path.join(repoRoot, "lan", "public", "vendor", "amll");

const AMLL_VERSION = "0.5.2";
const MARKER = "/* yaqmc-patch: amll-inactive-line-opacity */";

// 锁定版本：与 YAQMC 解析到的一致（@pixi/* 7.4.3，@pixi/filter-bulge-pinch 5.1.1）。
const PACKAGES = {
  "@applemusic-like-lyrics/core": AMLL_VERSION,
  "@pixi/app": "7.4.3",
  "@pixi/core": "7.4.3",
  "@pixi/display": "7.4.3",
  "@pixi/filter-blur": "7.4.3",
  "@pixi/filter-bulge-pinch": "5.1.1",
  "@pixi/filter-color-matrix": "7.4.3",
  "@pixi/sprite": "7.4.3",
  "@ungap/structured-clone": "1.3.3",
  "bezier-easing": "3.0.0",
  "gl-matrix": "4.0.0-beta.2",
  esbuild: "0.25.12",
};

const REPLACEMENTS = [
  [
    "\tgenerateWebAnimationBasedMaskImage() {\n",
    `\tgenerateWebAnimationBasedMaskImage() {\n\t\t${MARKER}\n\t\tif (!this.isEnabled && !this.maskAnimated) {\n\t\t\tfor (const word of this.splittedWords) if (word.mainElement) word.mainElement.style.opacity = "var(--dark-mask-alpha, 1)";\n\t\t\treturn;\n\t\t}\n`,
  ],
  [
    "\tasync enable(maskAnimationTime = this.lyricPlayer.getCurrentTime(), shouldPlay = this.lyricPlayer.getIsPlaying()) {\n\t\tthis.isEnabled = true;\n",
    `\tasync enable(maskAnimationTime = this.lyricPlayer.getCurrentTime(), shouldPlay = this.lyricPlayer.getIsPlaying()) {\n\t\tthis.isEnabled = true;\n\t\tif (!this.maskAnimated && this.splittedWords.length > 0 && this.lyricPlayer.supportMaskImage) {\n\t\t\tthis.maskAnimated = true;\n\t\t\tfor (const word of this.splittedWords) if (word.mainElement) word.mainElement.style.opacity = "";\n\t\t\tthis.generateWebAnimationBasedMaskImage();\n\t\t}\n`,
  ],
  ["\tdisposeElements() {\n", "\tdisposeElements() {\n\t\tthis.maskAnimated = false;\n"],
];

const BANNER =
  "/*! AMLL core 0.5.2 (AGPL-3.0-only) + pixi 7.4.3, bundled for Yiqi. " +
  "Modified per THIRD_PARTY_NOTICES.md; see NOTICE.md / LICENSE-AGPL-3.0.txt next to this file. */";

export function patchSource(source) {
  if (source.includes(MARKER)) return source;
  let patched = source;
  for (const [find, replace] of REPLACEMENTS) {
    const count = patched.split(find).length - 1;
    if (count !== 1) {
      throw new Error(`AMLL patch anchor matched ${count} times: ${find.trim().slice(0, 60)}`);
    }
    patched = patched.replace(find, () => replace);
  }
  return patched;
}

function parseArgs(argv) {
  const args = { install: false, work: path.join(os.tmpdir(), "yiqi-amll-build") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--install") args.install = true;
    else if (a === "--work") args.work = path.resolve(argv[++i] ?? "");
    else throw new Error(`未知参数：${a}`);
  }
  return args;
}

function sha256(buf) {
  return createHash("sha256").update(buf).digest("hex");
}

function ensureDependencies(workDir, forceInstall) {
  const manifestPath = path.join(workDir, "package.json");
  const manifest = {
    name: "yiqi-amll-vendor-build",
    private: true,
    version: "1.0.0",
    type: "module",
    description: "Builds the vendored AMLL 0.5.2 bundle for Yiqi (lan/public/vendor/amll).",
    dependencies: PACKAGES,
  };
  const wanted = JSON.stringify(manifest, null, 2) + "\n";
  mkdirSync(workDir, { recursive: true });
  const current = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
  const needInstall =
    forceInstall ||
    !existsSync(path.join(workDir, "node_modules", "@applemusic-like-lyrics", "core", "package.json")) ||
    current !== wanted;
  if (current !== wanted) writeFileSync(manifestPath, wanted);
  if (needInstall) {
    console.log(`[amll-vendor] npm install（${workDir}）…`);
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const r = spawnSync(npm, ["install", "--no-audit", "--no-fund"], {
      cwd: workDir,
      stdio: "inherit",
      shell: process.platform === "win32",
    });
    if (r.status !== 0) throw new Error(`npm install 失败（exit ${r.status}）`);
  }
  for (const [name, version] of Object.entries(PACKAGES)) {
    const pkgPath = path.join(workDir, "node_modules", name, "package.json");
    if (!existsSync(pkgPath)) throw new Error(`缺少依赖：${name}@${version}`);
    const actual = JSON.parse(readFileSync(pkgPath, "utf8")).version;
    if (actual !== version) throw new Error(`${name} 版本不符：期望 ${version}，实际 ${actual}`);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  ensureDependencies(args.work, args.install);

  const coreDir = path.join(args.work, "node_modules", "@applemusic-like-lyrics", "core");
  for (const file of ["amll-core.mjs", "amll-core.cjs"]) {
    const target = path.join(coreDir, "dist", file);
    const source = readFileSync(target, "utf8");
    const patched = patchSource(source);
    if (patched !== source) {
      writeFileSync(target, patched);
      console.log(`[amll-vendor] patched ${file}`);
    }
  }

  const require = createRequire(path.join(args.work, "package.json"));
  const esbuild = require("esbuild");
  const result = await esbuild.build({
    absWorkingDir: args.work,
    entryPoints: [path.join(coreDir, "dist", "amll-core.mjs")],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: ["chrome134"],
    minify: true,
    charset: "utf8",
    legalComments: "eof",
    write: false,
    define: { "process.env.NODE_ENV": '"production"' },
    banner: { js: BANNER },
    logLevel: "warning",
  });
  if (result.outputFiles.length !== 1) throw new Error("esbuild 输出数量异常");
  const bundle = Buffer.from(result.outputFiles[0].contents);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, "amll-core.bundle.mjs"), bundle);
  copyFileSync(path.join(coreDir, "dist", "style.css"), path.join(outDir, "style.css"));
  copyFileSync(path.join(coreDir, "LICENSE"), path.join(outDir, "LICENSE-AGPL-3.0.txt"));

  const bundled = [
    "@applemusic-like-lyrics/core",
    "@pixi/app",
    "@pixi/core",
    "@pixi/display",
    "@pixi/filter-blur",
    "@pixi/filter-bulge-pinch",
    "@pixi/filter-color-matrix",
    "@pixi/sprite",
    "@ungap/structured-clone",
    "bezier-easing",
    "gl-matrix",
  ];
  const rows = bundled.map((name) => {
    const p = JSON.parse(readFileSync(path.join(args.work, "node_modules", name, "package.json"), "utf8"));
    return `| \`${name}\` | ${p.version} | ${p.license ?? "(未声明)"} |`;
  });
  const styleBuf = readFileSync(path.join(outDir, "style.css"));
  const notice = `# AMLL vendor（lan/public/vendor/amll）

本目录是随「一起听」分发的第三方歌词渲染器打包产物，由 \`electron-app/scripts/build-amll-vendor.mjs\` 生成。

## 来源与许可证

- 上游项目：Apple Music-like Lyrics — <https://github.com/amll-dev/applemusic-like-lyrics>
- 组件：\`@applemusic-like-lyrics/core\` ${AMLL_VERSION}（npm 官方包，未改上游源码仓库）
- 许可证：GNU Affero General Public License v3 only（\`AGPL-3.0-only\`），全文见同目录 \`LICENSE-AGPL-3.0.txt\`

## 本地修改（对应源码）

与 YAQMC（<https://github.com/YAQMC/YAQMC>，GPL-3.0-or-later）的 \`scripts/patch-dependencies.mjs\` 相同的修改，
只作用于 \`amll-core.mjs\` / \`amll-core.cjs\`（构建时在 esbuild 打包前打补丁，标记 \`${MARKER}\`）：

1. \`generateWebAnimationBasedMaskImage()\`：从未激活的行（\`!this.isEnabled && !this.maskAnimated\`）直接用
   \`--dark-mask-alpha\` 的 opacity 绘制逐字元素并提前返回，不再为它们创建渐变 mask 与 Web Animation。
2. \`enable()\`：首次激活时才置 \`maskAnimated = true\`、恢复 opacity 并生成 mask 动画。
3. \`disposeElements()\`：重置 \`maskAnimated = false\`。

修改的源码即 \`electron-app/scripts/build-amll-vendor.mjs\`；对应源码 = 上游 npm 包 \`@applemusic-like-lyrics/core@${AMLL_VERSION}\` + 该脚本。

## 打包进 \`amll-core.bundle.mjs\` 的依赖

| 包 | 版本 | 许可证 |
| --- | --- | --- |
${rows.join("\n")}

（\`esbuild\` ${PACKAGES.esbuild} 仅用于构建，不进入产物。）

## 重新构建

\`\`\`powershell
node electron-app/scripts/build-amll-vendor.mjs --install
\`\`\`

依赖装在 \`%TEMP%\\yiqi-amll-build\`（可用 \`--work\` 指定），产物写入本目录。
`;
  writeFileSync(path.join(outDir, "NOTICE.md"), notice);
  const versions = {
    amll: AMLL_VERSION,
    packages: Object.fromEntries(Object.entries(PACKAGES).filter(([n]) => n !== "esbuild")),
    builder: "esbuild " + PACKAGES.esbuild,
    sha256: {
      "amll-core.bundle.mjs": sha256(bundle),
      "style.css": sha256(styleBuf),
    },
  };
  writeFileSync(path.join(outDir, "versions.json"), JSON.stringify(versions, null, 2) + "\n");

  console.log(`[amll-vendor] amll-core.bundle.mjs ${bundle.length} bytes sha256=${sha256(bundle).slice(0, 16)}…`);
  console.log(`[amll-vendor] → ${outDir}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(`[amll-vendor] 失败：${err?.stack ?? err}`);
    process.exit(1);
  });
}
