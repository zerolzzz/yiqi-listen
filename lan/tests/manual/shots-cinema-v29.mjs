// v29 截屏：搜索历史下拉 / 下载页缓存列表 / 手机端搜索历史。人工核对外观用。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9357);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const OUT = process.env.SHOT_DIR || path.join(process.cwd(), "tmp_dbg/shots29");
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

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shot-v29-edge-"));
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
  try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch {}

  const shot = async (name) => {
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    const file = path.join(OUT, `${name}.png`);
    fs.writeFileSync(file, Buffer.from(data, "base64"));
    console.log(file);
  };
  const run = (expression) => send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });

  // ── 桌面：搜索历史下拉 ──
  await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
  await sleep(4500);
  await run(`
    window.YiqiCinema.openPanel("search");
    await new Promise((r) => setTimeout(r, 300));
    document.querySelector("#searchInput").focus();
    await new Promise((r) => setTimeout(r, 900));
    return true;
  `);
  await sleep(400);
  await shot("search-history");

  // ── 桌面：下载页缓存列表 ──
  await run(`
    window.YiqiCinema.closePanels();
    document.querySelector("#btnSettings").click();
    await new Promise((r) => setTimeout(r, 250));
    document.querySelector('#setupNav [data-pane="download"]').click();
    await new Promise((r) => setTimeout(r, 900));
    return true;
  `);
  await sleep(400);
  await shot("settings-download");

  // ── 手机：搜索历史 ──
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  await send("Page.navigate", { url: `${BASE}/` });
  await sleep(3000);
  // 手机端要先进房间才有会话（搜索历史按会话鉴权），
  // 否则 /api/search/history 会 401，历史区永远是空态。
  await run(`
    const clientId = crypto.randomUUID();
    const res = await fetch("/api/join", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ clientId, nickname: "截图" + Math.floor(Math.random() * 900 + 100) }),
    });
    const data = await res.json();
    if (data && data.token) localStorage.setItem("yiqi-lan-user-token", data.token);
    return Boolean(data && data.token);
  `);
  await send("Page.navigate", { url: `${BASE}/` });
  await sleep(4000);
  const probe = await run(`
    const input = document.querySelector("#musicQuery");
    const box = document.querySelector("#musicResults");
    const tokenStored = Boolean(localStorage.getItem("yiqi-lan-user-token"));
    const res = await fetch("/api/search/history");
    const info = { tokenStored, status: res.status, cls: box.className, before: box.textContent.slice(0, 30) };
    if (input) { input.focus(); input.dispatchEvent(new Event("focus")); }
    await new Promise((r) => setTimeout(r, 1500));
    info.after = box.textContent.slice(0, 60);
    info.tags = box.querySelectorAll(".sh-m-tag").length;
    if (input) input.scrollIntoView({ block: "center" });
    await new Promise((r) => setTimeout(r, 300));
    return info;
  `);
  console.log("PROBE", JSON.stringify(probe?.result?.value ?? probe));
  await sleep(500);
  await shot("mobile-search-history");

  close();
} finally {
  try { edge.kill(); } catch {}
}
