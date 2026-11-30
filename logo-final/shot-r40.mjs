// 截图 r40：顶栏品牌区（放大细看比例）+ 待机页封面（桌面 / 窄屏两种）
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3111);
const DATA = process.env.DATA_DIR || path.resolve("tmp-r40");
const TOKEN = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
const OUT = path.resolve("logo-final/ui-shots");
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
const port = 9900 + Math.floor(Math.random() * 90);
const profile = path.join(process.env.TEMP, "edge-r40-" + Date.now());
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

  const shoot = async (name, clip, dpr = 2) => {
    const r = await send("Page.captureScreenshot", {
      format: "png", ...(clip ? { clip: { ...clip, scale: dpr } } : {}),
    });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
    console.log(name);
  };

  const url = `http://127.0.0.1:${PORT}/cinema.html?host=${TOKEN}&desktop=1`;

  // ── 桌面 1440x900：顶栏 + 待机页 ──
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  await sleep(9000);
  await shoot("r40-topbar.png", { x: 0, y: 0, width: 460, height: 96 }, 3);
  await shoot("r40-idle-desktop.png", { x: 0, y: 0, width: 1440, height: 900 }, 1);

  // ── 窄屏 390x844：对齐用户截图视角 ──
  await send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send("Page.navigate", { url });
  await sleep(6000);
  await shoot("r40-idle-narrow.png", null, 1);

  // 尺寸自查
  const probe = await send("Runtime.evaluate", {
    expression: `(() => {
      const img = document.querySelector(".brand .note");
      const b = document.querySelector(".brand b");
      if (!img || !b) return { err: "no brand" };
      const ri = img.getBoundingClientRect(), rb = b.getBoundingClientRect();
      const cover = document.querySelector("#cover img");
      return {
        logoBox: [Math.round(ri.width), Math.round(ri.height)],
        textBox: [Math.round(rb.width), Math.round(rb.height)],
        textFont: getComputedStyle(b).fontSize,
        logoLoaded: img.complete && img.naturalWidth > 0,
        logoNatural: [img.naturalWidth, img.naturalHeight],
        coverSrc: cover ? cover.getAttribute("src") : null,
        coverLoaded: cover ? (cover.complete && cover.naturalWidth > 0) : null,
        coverNatural: cover ? [cover.naturalWidth, cover.naturalHeight] : null,
      };
    })()`,
    returnByValue: true,
  });
  console.log("PROBE", JSON.stringify(probe.result?.value));
} finally {
  try { ws?.close(); } catch {}
  edge.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
