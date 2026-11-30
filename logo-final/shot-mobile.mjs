// 截图手机端点歌房页面顶栏，验证新 LOGO 尺寸与显示
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3103);
const DATA = process.env.DATA || path.resolve("tmp-ui-data");
const TOKEN = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
const OUT = path.resolve("logo-final/ui-shots");
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
const port = 9700 + Math.floor(Math.random() * 200);
const profile = path.join(process.env.TEMP, "edge-shot-m-" + Date.now());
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
  await send("Emulation.setDeviceMetricsOverride", {
    width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/?host=${TOKEN}` });
  await sleep(5000);

  const info = await send("Runtime.evaluate", {
    expression: `(() => {
      const icon = document.querySelector(".brand-icon");
      const img = document.querySelector(".brand-icon img");
      const r1 = icon?.getBoundingClientRect();
      const r2 = img?.getBoundingClientRect();
      return {
        iconBox: r1 ? [Math.round(r1.width), Math.round(r1.height)] : null,
        imgBox: r2 ? [Math.round(r2.width), Math.round(r2.height)] : null,
        imgSrc: img?.getAttribute("src") || null,
        imgLoaded: img ? (img.complete && img.naturalWidth > 0) : false,
        natural: img ? [img.naturalWidth, img.naturalHeight] : null,
        bg: icon ? getComputedStyle(icon).backgroundColor : null,
      };
    })()`,
    returnByValue: true,
  });
  console.log("ICON", JSON.stringify(info.result?.value));

  const shot = await send("Page.captureScreenshot", {
    format: "png", clip: { x: 0, y: 0, width: 390, height: 90, scale: 3 },
  });
  fs.writeFileSync(path.join(OUT, "mobile-topbar.png"), Buffer.from(shot.data, "base64"));
  console.log("mobile-topbar.png");

  const full = await send("Page.captureScreenshot", { format: "png" });
  fs.writeFileSync(path.join(OUT, "mobile-full.png"), Buffer.from(full.data, "base64"));
  console.log("mobile-full.png");
} finally {
  try { ws?.close(); } catch {}
  edge.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
