// v31 截屏：歌词卷轴 / 译文轨 / 无歌词底栏歌名流光 / 纯音乐 / 占位微光。人工核对外观用。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9388);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.SHOT_DIR || path.join(process.cwd(), "tmp_dbg/shots31");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const token = fs.readFileSync(path.join(process.env.YIQI_LAN_DATA_DIR, "host-token.txt"), "utf8").trim();
fs.mkdirSync(OUT, { recursive: true });

async function cdpTargets() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch {}
    await sleep(250);
  }
  throw new Error("连不上 CDP");
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const waiting = new Map();
    ws.addEventListener("open", () => resolve({ send, close: () => ws.close() }));
    ws.addEventListener("error", reject);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve: res, reject: rej } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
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
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "页面脚本抛错");
  return result.result?.value;
}

async function shot(send, name) {
  await sleep(700);
  const data = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data.data, "base64"));
  console.log(`SHOT ${name}.png`);
}

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shot-v31-edge-"));
const edge = spawn(EDGE, [
  `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${profile}`,
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--window-size=1440,900",
  "about:blank",
], { stdio: "ignore" });

try {
  const target = await cdpTargets();
  const cdp = await connect(target.webSocketDebuggerUrl);
  const { send } = cdp;
  await send("Page.enable");
  await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
  await sleep(4200);

  // 1. 歌词卷轴（无译文）→ v31.3 起为竖轨寄语
  await evaluate(send, `window.YiqiCinema.debugFlux("the sky falls down tonight", 0, 1.2, false, "");`);
  await evaluate(send, `window.YiqiCinema.debugRailBlessing();`);
  await sleep(700);
  await shot(send, "1-scroll-rail");

  // 1b. 纯音乐竖轨也上寄语（盖过铭文）
  await evaluate(send, `window.YiqiCinema.debugNoSong("卡农 伴奏", "", "", "");`);
  await evaluate(send, `window.YiqiCinema.debugRailBlessing("琴声起处，客厅的灯都柔了三分");`);
  await sleep(700);
  await shot(send, "1b-rail-blessing-inst");

  // 2. 译文轨（有译文，原样）
  await evaluate(send, `window.YiqiCinema.debugFlux("the sky falls down tonight", 0, 1.2, false, "今夜天空坠落");`);
  await shot(send, "2-trans-rail");

  // 3. 无歌词底栏：歌名流光版式
  await evaluate(send, `window.YiqiCinema.debugNoSong("深海之城", "陈绮贞", "阿雅", "沙发海");`);
  await shot(send, "3-nosong-title");

  // 4. 纯音乐
  await evaluate(send, `window.YiqiCinema.debugNoSong("卡农 伴奏", "", "", "");`);
  await shot(send, "4-instrumental");

  // 5. 歌词加载占位微光
  await evaluate(send, `window.YiqiCinema.debugPending();`);
  await shot(send, "5-pending");

  // 底栏特写（放大 2 倍方便看细节）
  await evaluate(send, `window.YiqiCinema.debugNoSong("深海之城", "陈绮贞", "阿雅", "沙发海");`);
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 450, deviceScaleFactor: 2, mobile: false });
  await shot(send, "6-nosong-closeup");
  await send("Emulation.clearDeviceMetricsOverride");
} finally {
  try { edge.kill(); } catch {}
}
console.log("done");
