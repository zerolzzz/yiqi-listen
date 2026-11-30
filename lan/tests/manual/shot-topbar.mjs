/**
 * 顶栏右上角黑白模式按钮验证（v35）——直接连当前运行的桌面版服务（3000），
 * 不额外起临时服务，避免残留 Edge / 端口干扰。
 *
 *   node lan/tests/manual/shot-topbar.mjs
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.YIQI_PORT || 3000);
const DATA = process.env.YIQI_DATA || path.resolve("lan/data");
const OUT = path.join(os.tmpdir(), "yiqi-topbar-shots");
fs.mkdirSync(OUT, { recursive: true });

const edge = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
if (!edge) { console.error("找不到 Edge"); process.exit(1); }

const token = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
if (!token) { console.error("拿不到 host token"); process.exit(1); }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DEBUG_PORT = 9341;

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

const proc = spawn(edge, [
  "--headless=new",
  `--remote-debugging-port=${DEBUG_PORT}`,
  "--user-data-dir=" + fs.mkdtempSync(path.join(os.tmpdir(), "edge-topbar-")),
  "--window-size=1440,900",
  "--hide-scrollbars",
  "--no-first-run",
  "--no-default-browser-check",
  "about:blank",
], { stdio: "ignore" });

let target = null;
try {
  for (let i = 0; i < 50; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json();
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
  cdp.ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data);
    if (msg.method === "Runtime.exceptionThrown") {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text || "?");
    }
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${encodeURIComponent(token)}&desktop=1` });
  await sleep(4200);

  const before = await cdp.eval(`(() => {
    const t = document.getElementById("btnTheme");
    const g = document.getElementById("btnSettings");
    const box = (el) => { const r = el.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.top), left: Math.round(r.left) }; };
    return {
      themeBtn: Boolean(t),
      themeBox: t ? box(t) : null,
      gearBox: g ? box(g) : null,
      gapToGear: (t && g) ? Math.round(g.getBoundingClientRect().left - t.getBoundingClientRect().right) : null,
      iconChildren: document.querySelectorAll("#themeIcon > *").length,
      iconFirstTag: document.querySelector("#themeIcon > *")?.tagName || "",
      title: t?.title || "",
      paper: document.body.classList.contains("theme-paper"),
    };
  })()`);
  console.log("切换前:", JSON.stringify(before, null, 2));

  const clipOf = `(() => { const r = document.querySelector(".topright").getBoundingClientRect(); return { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 10), width: r.width + 32, height: r.height + 20 }; })()`;
  const clip = await cdp.eval(clipOf);
  let png = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 3 } });
  fs.writeFileSync(path.join(OUT, "topbar-dark.png"), Buffer.from(png.data, "base64"));

  await cdp.eval(`document.getElementById("btnTheme").click(), 1`);
  await sleep(1000);
  const after = await cdp.eval(`(() => ({
    paper: document.body.classList.contains("theme-paper"),
    iconFirstTag: document.querySelector("#themeIcon > *")?.tagName || "",
    title: document.getElementById("btnTheme")?.title || "",
    setThemeChecked: document.getElementById("setTheme")?.checked,
  }))()`);
  console.log("切换后:", JSON.stringify(after, null, 2));

  png = await cdp.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 3 } });
  fs.writeFileSync(path.join(OUT, "topbar-paper.png"), Buffer.from(png.data, "base64"));

  const full = await cdp.send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "full-paper.png"), Buffer.from(full.data, "base64"));

  // 切回深色，别把用户的主题改掉
  await cdp.eval(`document.getElementById("btnTheme").click(), 1`);
  await sleep(600);
  const backTo = await cdp.eval(`document.body.classList.contains("theme-paper")`);

  console.log("JS 异常:", errors.length ? errors : "无");
  console.log("已切回深色:", !backTo);
  console.log("截图输出:", OUT);
  cdp.ws.close();
} finally {
  proc.kill();
}
