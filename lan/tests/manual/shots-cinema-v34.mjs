// v34 效果截图：歌单详情曲目右键菜单 / 点按波纹与高亮 / 「加入歌单」选择器。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9432);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(process.cwd(), "tmp_dbg", "shots34");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

function hostToken() {
  for (const name of ["host-token.txt", "host-token", "host_token.txt"]) {
    try { return fs.readFileSync(path.join(process.env.YIQI_LAN_DATA_DIR || "", name), "utf8").trim(); }
    catch { /* continue */ }
  }
  return "";
}
async function cdpTargets() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* wait */ }
    await sleep(250);
  }
  throw new Error("连不上 CDP");
}
function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const waiting = new Map();
    ws.addEventListener("open", () => resolve({ send }));
    ws.addEventListener("error", reject);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve: res, reject: rej } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message)); else res(msg.result);
      }
    });
    function send(method, params = {}) {
      seq += 1;
      const id = seq;
      return new Promise((res, rej) => {
        waiting.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => { if (waiting.has(id)) { waiting.delete(id); rej(new Error(`${method} 超时`)); } }, 20000);
      });
    }
  });
}
async function evaluate(send, expression) {
  const result = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`, awaitPromise: true, returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "页面抛错");
  return result.result?.value;
}
async function shot(send, name) {
  const { data } = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  console.log("SHOT", file);
}

async function main() {
  const token = hostToken();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shots-v34-edge-"));
  const edge = spawn(EDGE, [
    `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
    "--headless=new", "--disable-gpu", "--no-first-run", "--window-size=1440,900", "about:blank",
  ], { stdio: "ignore" });
  try {
    const target = await cdpTargets();
    const { send } = await connect(target.webSocketDebuggerUrl);
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
    await sleep(4000);

    const songs = [
      { type: "music", title: "晴天", artist: "周杰伦", sourceKey: "wy", id: "dbg-qingtian" },
      { type: "music", title: "海阔天空", artist: "Beyond", sourceKey: "wy", id: "dbg-hktk" },
      { type: "music", title: "Bohemian Rhapsody", artist: "Queen", sourceKey: "wy", id: "dbg-bohemian" },
    ];

    // 1. 曲目右键菜单（含存入当前歌单）
    await evaluate(send, `
      window.YiqiCinema.debugSetDetail(${JSON.stringify(songs)}, true);
      window.YiqiCinema.debugSongCtx("detail", 560, 360);
    `);
    await shot(send, "1-ctx-menu-detail");

    // 2. 点按高亮 + 波纹（动画中途抓帧）
    await evaluate(send, `
      window.YiqiCinema.closeSongCtx();
      window.YiqiCinema.debugSetDetail(${JSON.stringify(songs)}, true);
      const row = document.querySelector('#plBody .pd-row[data-detail-rank="1"]');
      const r = row.getBoundingClientRect();
      window.YiqiCinema.debugTapFeedback(1, r.left + 120, r.top + 18);
    `);
    await sleep(200);
    await shot(send, "2-tap-ripple");

    // 3. 加入歌单选择器（右键 toList 弹出）
    await evaluate(send, `
      window.YiqiCinema.debugSongCtx("detail", 560, 360);
      document.querySelector('#songCtx [data-ctx-act="toList"]')?.click();
      await new Promise(r => setTimeout(r, 150));
    `);
    await shot(send, "3-add-to-list");
  } finally {
    try { edge.kill(); } catch { /* ignore */ }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
