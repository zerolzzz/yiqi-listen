// 冒烟测试：起局域网服务 + 无头 Edge，验证 cinema 的「本地歌曲」分段与浮层真的能渲染、能点。
// 用法：node lan/tests/manual/smoke-cinema-local.mjs  （需要本机装了 Edge）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31977;
const CDP = 9339;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-data-"));
const musicDir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-music-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-edge-"));

fs.writeFileSync(path.join(musicDir, "周杰伦 - 晴天.mp3"), Buffer.alloc(1024, 1));
fs.mkdirSync(path.join(musicDir, "专辑"), { recursive: true });
fs.writeFileSync(path.join(musicDir, "专辑", "陈奕迅 - 十年.flac"), Buffer.alloc(2048, 2));
fs.writeFileSync(path.join(musicDir, "封面.jpg"), Buffer.alloc(8, 3));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  const child = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
    cwd: REPO,
    env: {
      ...process.env,
      YIQI_LAN_BIND: "127.0.0.1",
      YIQI_LAN_PORT: String(PORT),
      YIQI_LAN_DATA_DIR: dataDir,
      YIQI_LAN_DOWNLOAD_DIR: musicDir,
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

  // 1) 顶栏「本地歌曲」打开浮层
  const panel = await cdp.eval(`(() => {
    document.querySelector('#nav .pill[data-panel="chart"]').click();
    return new Promise((r) => setTimeout(() => r({
      title: document.querySelector('#panelChart h3')?.textContent,
      rows: document.querySelectorAll('#chartBody .local-row').length,
      first: document.querySelector('#chartBody .local-row')?.innerText.replace(/\\n/g, ' | '),
      meta: document.querySelector('#chartBody .set-row b')?.textContent,
    }), 1200));
  })()`);
  console.log("PANEL", JSON.stringify(panel));

  // 2) 关掉浮层，切到发现音乐的「本地歌曲」分段
  const grid = await cdp.eval(`(() => {
    document.querySelector('#panelChart .sheet-x').click();
    document.querySelector('#discoverTabs [data-discover="local"]').click();
    return new Promise((r) => setTimeout(() => r({
      rows: document.querySelectorAll('#cards .local-row').length,
      cardsClass: document.querySelector('#cards').className,
      meta: document.querySelector('#queueMeta')?.textContent,
      filtersHidden: document.querySelector('#plFilters')?.classList.contains('hidden'),
    }), 1500));
  })()`);
  console.log("GRID", JSON.stringify(grid));

  // 3) 点第一首的「＋ 点歌」，看队列是否真的进了
  const queued = await cdp.eval(`(() => {
    const btn = document.querySelector('#cards .local-row .loc-add');
    let net = null;
    const raw = window.fetch;
    window.fetch = async (...args) => {
      const res = await raw(...args);
      if (String(args[0]).includes('/api/queue')) net = { url: String(args[0]), status: res.status };
      return res;
    };
    btn.click();
    return new Promise((r) => setTimeout(async () => {
      window.fetch = raw;
      const state = await (await fetch('/api/state')).json();
      r({ net, toast: document.querySelector('#toast')?.textContent, token: Boolean(localStorage.getItem('yiqi-cinema-user-token') || localStorage.getItem('yiqi-lan-token')), queue: (state.queue || []).map((q) => q.title), now: state.playback?.current?.title || '' });
    }, 1800));
  })()`);
  console.log("QUEUED", JSON.stringify(queued));

  // 4) 红心：搜索区之外的收藏路径不可测，这里只验证本地列表红心能点亮
  const heart = await cdp.eval(`(() => {
    document.querySelector('#cards .local-row .rs-fav').click();
    return new Promise((r) => setTimeout(() => r({
      on: document.querySelector('#cards .local-row .rs-fav')?.classList.contains('on'),
      stored: JSON.parse(localStorage.getItem('yiqi-cinema-liked-songs') || '[]').length,
    }), 600));
  })()`);
  console.log("HEART", JSON.stringify(heart));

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
  for (const dir of [dataDir, musicDir, profile]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}
