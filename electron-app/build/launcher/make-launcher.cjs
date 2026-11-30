'use strict';
// 用 Node SEA 把 launcher.js 注入 node.exe 副本，生成无黑框的原生启动器 exe。
const fs = require('node:fs');
const path = require('node:path');
const postject = require('postject');

const NODE_EXE = process.execPath;
const OUT = path.join(__dirname, 'yiqi-launcher.exe');
const BLOB = path.join(__dirname, 'sea-blob.bin');

async function main() {
  fs.copyFileSync(NODE_EXE, OUT);
  await postject.inject(
    OUT,
    'NODE_SEA_BLOB',
    fs.readFileSync(BLOB),
    { sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2' }
  );
  // 把 PE 子系统从 CUI(3) 改成 GUI(2)，双击不弹黑框
  const fd = fs.openSync(OUT, 'r+');
  const mz = Buffer.alloc(64); fs.readSync(fd, mz, 0, 64, 0);
  const peOff = mz.readUInt32LE(0x3c);
  const optOff = peOff + 4 + 20;
  const magic = Buffer.alloc(2); fs.readSync(fd, magic, 0, 2, optOff);
  const subsystemOff = optOff + (magic.readUInt16LE(0) === 0x20b ? 68 : 68 - 16);
  const sub = Buffer.alloc(2); fs.readSync(fd, sub, 0, 2, subsystemOff);
  const oldVal = sub.readUInt16LE(0);
  sub.writeUInt16LE(2, 0); // GUI
  fs.writeSync(fd, sub, 0, 2, subsystemOff);
  fs.closeSync(fd);
  console.log('LAUNCHER built:', OUT, 'size=', fs.statSync(OUT).size, 'subsystem', oldVal, '->2');
}
main().catch(e => { console.error('FAIL', e); process.exit(1); });
