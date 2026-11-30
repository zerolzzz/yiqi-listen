// 设置窗三张截屏（通用 / 快捷键 / 关于），人工核对外观用。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9345);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.SHOT_DIR || path.join(process.cwd(), "tmp_dbg/shots");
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shot-v28-edge-"));
const edge = spawn(EDGE, [
  `--remote-debugging-port=${CDP}`,
  `--user-data-dir=${profile}`,
  "--headless=new",
  "--disable-gpu",
  "--hide-scrollbars",
  "--force-device-scale-factor=1",
  "--no-first-run",
  "--window-size=1360,900",
  "about:blank",
], { stdio: "ignore" });

try {
  const target = await cdpTargets();
  const { send, close } = await connect(target.webSocketDebuggerUrl);
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
  await sleep(4500);

  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    console.log(file);
  };

  for (const [pane, name] of [["general", "settings-general"], ["keys", "settings-keys"], ["about", "settings-about"]]) {
    await send("Runtime.evaluate", {
      expression: `(async () => {
        const sheet = document.querySelector("#panelSettings");
        if (sheet.classList.contains("hidden")) document.querySelector("#btnSettings").click();
        await new Promise((r) => setTimeout(r, 250));
        document.querySelector('#setupNav [data-pane="${pane}"]').click();
        await new Promise((r) => setTimeout(r, 700));
        return true;
      })()`,
      awaitPromise: true,
    });
    await sleep(400);
    await shot(name);
  }
  close();
} finally {
  try { edge.kill(); } catch {}
}
