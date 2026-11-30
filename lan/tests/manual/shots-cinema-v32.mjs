// v32 效果截图：右键菜单 / 拖拽中的占位符+拖行浮起。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9420);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = path.join(process.cwd(), "tmp_dbg", "shots32");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

function hostToken() {
  for (const name of ["host-token.txt", "host-token", "host_token.txt"]) {
    try { return fs.readFileSync(path.join(process.env.YIQI_LAN_DATA_DIR || "", name), "utf8").trim(); }
    catch { /* 继续 */ }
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
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shots-v32-edge-"));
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

    // 1. 右键菜单（搜索行）
    await evaluate(send, `
      window.YiqiCinema.debugSongCtx("search", 520, 300);
    `);
    await shot(send, "1-ctx-menu-search");

    // 2. 右键菜单（队列行，含移除）
    await evaluate(send, `window.YiqiCinema.debugSongCtx("queue", 520, 360);`);
    await shot(send, "2-ctx-menu-queue");

    // 3. 拖拽中的状态（造假队列行，停在拖动中途）
    await evaluate(send, `
      window.YiqiCinema.closeSongCtx();
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("queue");
      await new Promise(r => setTimeout(r, 400));
      const list = document.querySelector("#queueList");
      list.innerHTML = [1,2,3,4,5].map(n =>
        '<div class="queue-row is-draggable" data-queue-row="'+n+'">' +
        '<div class="r-thumb">♪</div><div class="r-main"><b>示例歌曲 '+n+'</b>' +
        '<span>歌手 · 点播人</span></div><span class="r-src">网易</span>' +
        '<button class="list-btn ghost">下载</button><button class="list-btn ghost">移除</button></div>').join("");
      const rows = [...list.querySelectorAll(".queue-row")];
      const r0 = rows[0].getBoundingClientRect();
      const r3 = rows[3].getBoundingClientRect();
      rows[0].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 3, pointerType: "mouse", button: 0, clientX: r0.left+80, clientY: r0.top+20 }));
      list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 3, pointerType: "mouse", clientX: r0.left+80, clientY: r0.top+40 }));
      list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 3, pointerType: "mouse", clientX: r0.left+80, clientY: r3.top+8 }));
      await new Promise(r => setTimeout(r, 250));
    `);
    await shot(send, "3-dragging");
  } finally {
    try { edge.kill(); } catch { /* ignore */ }
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
