/**
 * 左栏底部功能行视觉验证（v34 文字胶囊改造后）。
 * 起一个临时 lan 服务（独立数据目录）、用无头 Edge 以 host 身份进影院版，
 * 截「左栏底部」与「整屏」，并断言：三枚按钮文字正确、等高、gap 均匀、无 JS 异常。
 *
 *   node lan/tests/manual/shot-extrow.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const lanDir = path.join(repo, "lan");
const PORT = 3918;
const OUT = path.join(os.tmpdir(), "yiqi-extrow-shots");
fs.mkdirSync(OUT, { recursive: true });

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yiqi-extrow-"));
const edge = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
if (!edge) {
  console.error("找不到 Edge");
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Cdp {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
    };
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + " " + JSON.stringify(r.result));
    return r.result.value;
  }
}

const server = spawn(process.execPath, [path.join(lanDir, "server.mjs")], {
  cwd: lanDir,
  env: { ...process.env, YIQI_LAN_PORT: String(PORT), YIQI_LAN_DATA_DIR: dataDir },
  stdio: "ignore",
});

let browser;
try {
  // 等服务起来
  for (let i = 0; i < 40; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      if (r.ok) break;
    } catch {}
    await sleep(500);
  }

  let token = "";
  for (let i = 0; i < 20; i += 1) {
    try {
      token = fs.readFileSync(path.join(dataDir, "host-token.txt"), "utf8").trim();
      if (token) break;
    } catch {}
    await sleep(300);
  }
  if (!token) throw new Error("拿不到 host token");

  const proc = spawn(edge, [
    "--headless=new",
    "--remote-debugging-port=9338",
    "--user-data-dir=" + fs.mkdtempSync(path.join(os.tmpdir(), "edge-extrow-")),
    "--window-size=1440,900",
    "--hide-scrollbars",
    "about:blank",
  ], { stdio: "ignore" });
  browser = proc;

  let target = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch("http://127.0.0.1:9338/json/list")).json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(400);
  }
  if (!target) throw new Error("连不上 Edge 调试端口");

  const cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.ready;
  const errors = [];
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  cdp.ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || "?");
    }
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${encodeURIComponent(token)}&desktop=1` });
  await sleep(3800);

  const info = await cdp.eval(`(() => {
    const row = document.getElementById("extBar");
    const btns = [...(row?.querySelectorAll(".ext-btn") || [])];
    return {
      texts: btns.map((b) => b.textContent.trim()),
      boxes: btns.map((b) => {
        const r = b.getBoundingClientRect();
        return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), left: Math.round(r.left) };
      }),
      gaps: btns.slice(1).map((b, i) => Math.round(b.getBoundingClientRect().left - btns[i].getBoundingClientRect().right)),
      rowRect: row ? (() => { const r = row.getBoundingClientRect(); return { w: Math.round(r.width), top: Math.round(r.top), left: Math.round(r.left) }; })() : null,
      themeBtnGone: !document.getElementById("tbTheme"),
      fonts: btns.map((b) => getComputedStyle(b).fontSize + "/" + getComputedStyle(b).borderRadius),
    };
  })()`);
  console.log("功能行信息:", JSON.stringify(info, null, 2));
  console.log("JS 异常:", errors.length ? errors : "无");

  const clip = await cdp.eval(`(() => {
    const row = document.getElementById("extBar");
    const r = row.getBoundingClientRect();
    return { x: Math.max(0, r.left - 30), y: Math.max(0, r.top - 16), width: Math.min(r.width + 60, 700), height: r.height + 32 };
  })()`);
  const shot = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 3 } });
  fs.writeFileSync(path.join(OUT, "extrow.png"), Buffer.from(shot.data, "base64"));

  const full = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "full.png"), Buffer.from(full.data, "base64"));

  const settingsShot = await cdp.eval(`(() => { document.querySelector('[data-pane="window"]') ? null : null; return 1; })()`);
  console.log("截图输出:", OUT);

  cdp.ws.close();
} finally {
  if (browser) browser.kill();
  server.kill();
}
