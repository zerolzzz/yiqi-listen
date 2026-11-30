// 截图：手机点歌页 + 浏览器版（网页）界面。用于 README。
// 用法：PORT=3458 node logo-final/shot-pages.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || path.resolve("lan/data");
const TOKEN = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
const OUT = path.resolve("screenshots");
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function capture({ file, url, width, height, dpr = 2, mobile = false, ua, wait = 4000 }) {
  const port = 9700 + Math.floor(Math.random() * 200);
  const profile = path.join(process.env.TEMP, "edge-page-" + Date.now() + Math.floor(Math.random() * 1000));
  const edge = spawn(
    EDGE,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--hide-scrollbars",
      "--force-device-scale-factor=1",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let ws;
  try {
    let page;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) break;
      } catch {}
      await sleep(200);
    }
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let seq = 0;
    const waiters = new Map();
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && waiters.has(m.id)) {
        waiters.get(m.id)(m.result || m);
        waiters.delete(m.id);
      }
    };
    const send = (method, params = {}) =>
      new Promise((res) => {
        const id = ++seq;
        waiters.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: dpr,
      mobile,
      screenWidth: width,
      screenHeight: height,
    });
    if (ua) await send("Emulation.setUserAgentOverride", { userAgent: ua });

    await send("Page.navigate", { url });
    for (let i = 0; i < 60; i++) {
      await sleep(400);
      const r = await send("Runtime.evaluate", {
        expression: "document.readyState",
        returnByValue: true,
      });
      if (r.result?.value === "complete") break;
    }
    await sleep(wait);

    const jpeg = file.endsWith(".jpg");
    const shot = await send("Page.captureScreenshot", {
      format: jpeg ? "jpeg" : "png",
      ...(jpeg ? { quality: 86 } : {}),
      captureBeyondViewport: false,
    });
    fs.writeFileSync(path.join(OUT, file), Buffer.from(shot.data, "base64"));
    console.log("saved", file);
  } finally {
    try {
      ws?.close();
    } catch {}
    edge.kill();
    await sleep(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
  }
}

const base = `http://127.0.0.1:${PORT}`;

await capture({
  file: "mobile.jpg",
  url: `${base}/?host=${encodeURIComponent(TOKEN)}`,
  width: 390,
  height: 844,
  dpr: 3,
  mobile: true,
  ua:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 " +
    "(KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
});

await capture({
  file: "web.jpg",
  url: `${base}/cinema.html?host=${encodeURIComponent(TOKEN)}&desktop=1`,
  width: 1440,
  height: 900,
  dpr: 1,
  mobile: false,
});
