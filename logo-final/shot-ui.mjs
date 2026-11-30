// 截图界面：影院版顶栏 + 控制室登录页，验证新 LOGO 显示
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3102);
// 数据目录可用 DATA_DIR 覆盖，默认取仓库内的 lan/data（服务运行后自动生成 host-token.txt）
const DATA = process.env.DATA_DIR || path.resolve("lan/data");
const TOKEN = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
const OUT = path.resolve("logo-final/ui-shots");
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
const port = 9700 + Math.floor(Math.random() * 200);
const profile = path.join(process.env.TEMP, "edge-shot-" + Date.now());
const edge = spawn(EDGE, [
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
try {
  let page;
  for (let i = 0; i < 60; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = l.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) break;
    } catch {}
    await sleep(200);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const wait = new Map();
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { wait.get(m.id)(m.result || m); wait.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq; wait.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  // 影院版
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${TOKEN}&desktop=1` });
  await sleep(6000);
  const shot1 = await send("Page.captureScreenshot", {
    format: "png", clip: { x: 0, y: 0, width: 1440, height: 120, scale: 2 },
  });
  fs.writeFileSync(path.join(OUT, "cinema-topbar.png"), Buffer.from(shot1.data, "base64"));
  console.log("cinema-topbar.png");

  // 控制室登录页
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/admin.html` });
  await sleep(2500);
  const shot2 = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "admin-login.png"), Buffer.from(shot2.data, "base64"));
  console.log("admin-login.png");
} finally {
  try { ws?.close(); } catch {}
  edge.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
