'use strict';
// 一起听 · 无黑框启动器
//
// 背景：本机 Chromium sandbox 初始化失败（STATUS_BREAKPOINT 0x80000003），
// Electron 主程序双击即崩。--no-sandbox 作为命令行参数可规避，但写进 JS 无效
// （sandbox 在 JS 执行前初始化）。因此用 Node SEA 把本脚本注入 node.exe 副本，
// 生成 GUI 子系统原生 exe，由它 spawn 真正的 Electron 主程序并强制带该参数。
//
// 本文件由 postject 注入，运行时 process.execPath = 启动器自身路径。
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const here = path.dirname(process.execPath);       // 安装目录
const core = path.join(here, 'yiqi-core.exe');      // 真正的 Electron 主程序
const args = ['--no-sandbox', '--disable-gpu-sandbox'];

// 透传参数（预留；正常双击无参）
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a !== '--no-sandbox' && a !== '--disable-gpu-sandbox') args.push(a);
}

if (!fs.existsSync(core)) {
  process.exit(2);
}

const child = spawn(core, args, {
  cwd: here,
  env: process.env,
  stdio: 'ignore',
  windowsHide: false,
  detached: false,
});
child.on('error', () => process.exit(1));
child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(typeof code === 'number' ? code : 0);
});
