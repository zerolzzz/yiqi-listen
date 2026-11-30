// 冒烟测试（v22）：功能按钮搬进左栏底部 + 右缘歌词翻译竖轨 + 歌单每平台 50 张。
// 用法：node lan/tests/manual/smoke-cinema-trans.mjs  （需要本机装了 Edge）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31978;
const CDP = 9340;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-data-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-edge-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  const child = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: REPO,
    env: {
      ...process.env,
      YIQI_LAN_BIND: "127.0.0.1",
      YIQI_LAN_PORT: String(PORT),
      YIQI_LAN_DATA_DIR: dataDir,
      YIQI_DISABLE_AUTO_POPULAR: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let log = "";
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  return { child, getLog: () => log };
}

async function waitServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("server not up");
}

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const cdp = new Cdp(ws);
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        return;
      }
      cdp.events.push(msg);
    };
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "eval failed");
    return result.result.value;
  }
}

const { child: server, getLog } = startServer();
let edge;
let cdp;
try {
  await waitServer();

  // 服务端：每平台 50 张
  const pl = await (await fetch(`http://127.0.0.1:${PORT}/api/community/playlists`)).json();
  console.log("PLATFORMS", JSON.stringify(pl.platforms));

  const log = getLog();
  const token = (log.match(/host=([a-f0-9]{16,})/) || [])[1];
  if (!token) throw new Error("拿不到 host token\n" + log);

  edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
    "--window-size=1400,900", "about:blank",
  ], { stdio: "ignore" });

  let target = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(200);
  }
  if (!target) throw new Error("CDP 没起来");

  cdp = await Cdp.open(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${token}` });
  await sleep(3500);

  // 1) 结构：旧外置条没了、横排按钮行进了左栏、翻译竖轨就位、副标题删了
  const layout = await cdp.eval(`(() => ({
    oldExtBar: Boolean(document.querySelector('aside.ext-bar')),
    extRowInLeft: Boolean(document.querySelector('.left .ext-row')),
    extBtns: [...document.querySelectorAll('.ext-row .ext-btn')].map((b) => b.textContent.trim()),
    rowBelowProgress: (() => {
      const p = document.querySelector('.left .now-progress');
      return p?.nextElementSibling?.classList.contains('ext-row');
    })(),
    transRail: Boolean(document.querySelector('#transRail .trans-line')),
    railRight: (() => {
      const r = document.querySelector('#transRail');
      if (!r) return null;
      const rect = r.getBoundingClientRect();
      return { right: Math.round(window.innerWidth - rect.right), w: Math.round(rect.width) };
    })(),
    subtitleGone: !document.querySelector('.discover-title p'),
    cards: document.querySelectorAll('#cards .card.pl').length,
  }))()`);
  console.log("LAYOUT", JSON.stringify(layout));

  // 2) 翻译竖轨的渐入渐出逻辑：直接模拟「有译文 → 淡入 / 无译文 → 淡出」不可从外部调，
  //    这里验证 CSS 变量与过渡已就位（--trans-size / --flux-text 共用）。
  const railStyle = await cdp.eval(`(() => {
    const line = document.querySelector('#transRail .trans-line');
    const cs = getComputedStyle(line);
    return {
      transition: cs.transitionProperty,
      fontVar: getComputedStyle(document.body).getPropertyValue('--trans-size').trim(),
      opacityNow: cs.opacity,
    };
  })()`);
  console.log("RAILSTYLE", JSON.stringify(railStyle));

  // 3) 「功能」菜单贴着左栏按钮向上展开
  const menu = await cdp.eval(`(() => {
    document.querySelector('#tbMenu').click();
    return new Promise((r) => setTimeout(() => {
      const m = document.querySelector('#quickMenu');
      const a = document.querySelector('#tbMenu').getBoundingClientRect();
      const mr = m.getBoundingClientRect();
      const open = !m.classList.contains('hidden');
      r({
        open,
        aboveButton: mr.bottom <= a.top + 1,
        alignedLeft: Math.abs(mr.left - a.left) < 30,
        onScreen: mr.top >= 0 && mr.left >= 0,
      });
      document.body.click();
    }, 400));
  })()`);
  console.log("MENU", JSON.stringify(menu));

  const errors = cdp.events
    .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params.entry.level === "error"))
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.entry?.text);
  console.log("ERRORS", JSON.stringify(errors));
} catch (error) {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
} finally {
  try { cdp?.ws.close(); } catch {}
  try { edge?.kill(); } catch {}
  try { server.kill(); } catch {}
  await sleep(300);
  for (const dir of [dataDir, profile]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}
