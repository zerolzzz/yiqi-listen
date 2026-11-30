'use strict';
// electron-builder afterPack 钩子：
// 把真正的 Electron 主程序改名为 yiqi-core.exe，再把无黑框 SEA 启动器
// 复制为主程序原名（一起听.exe）。这样 NSIS 生成的快捷方式、卸载器、图标、
// 文件关联全部指向启动器，双击即带 --no-sandbox，避免 sandbox 崩溃。
const fs = require('node:fs');
const path = require('node:path');

module.exports = async function afterPack(context) {
  const outDir = context.appOutDir;
  const launcherSrc = path.join(__dirname, 'yiqi-launcher.exe');
  const productExe = path.join(outDir, '一起听.exe');
  const coreExe = path.join(outDir, 'yiqi-core.exe');

  if (!fs.existsSync(launcherSrc)) {
    throw new Error('[afterPack] 启动器不存在，请先运行 make-launcher: ' + launcherSrc);
  }
  if (!fs.existsSync(productExe)) {
    throw new Error('[afterPack] 主程序不存在: ' + productExe);
  }

  // 幂等：若已经交换过则跳过
  if (fs.existsSync(coreExe)) {
    console.log('[afterPack] 已交换过，跳过');
    return;
  }

  fs.renameSync(productExe, coreExe);
  fs.copyFileSync(launcherSrc, productExe);
  console.log('[afterPack] 已交换: 主程序 -> yiqi-core.exe, 启动器 -> 一起听.exe');
  console.log('[afterPack] core=%d launcher=%d',
    fs.statSync(coreExe).size, fs.statSync(productExe).size);
};
