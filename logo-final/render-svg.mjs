// 用 Edge headless 把 SVG 渲染成多尺寸透明 PNG
// 用法: node render-svg.mjs <svg路径> <输出目录> <尺寸,逗号分隔>
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const [svgPath, outDir, sizesArg] = process.argv.slice(2);
if (!svgPath || !outDir) {
  console.error("usage: node render-svg.mjs <svg> <outDir> <sizes>");
  process.exit(1);
}
const sizes = (sizesArg || "512").split(",").map((s) => Number(s.trim())).filter(Boolean);
const svg = fs.readFileSync(svgPath, "utf8");
const inner = svg.replace(/^<\?xml[^>]*>\s*/i, "");
const html = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
svg{display:block;width:100vw;height:100vh}
</style></head><body>${inner}</body></html>`;
fs.mkdirSync(outDir, { recursive: true });
// 临时 HTML 必须放纯 ASCII 路径，Edge 对 file:// 的中文路径会报「未找到文件」
const tmpDir = fs.mkdtempSync(path.join(process.env.TEMP || outDir, "yiqi-render-"));
const htmlPath = path.join(tmpDir, "render.html");
fs.writeFileSync(htmlPath, html, "utf8");

const port = 9600 + Math.floor(Math.random() * 300);
const profile = path.join(process.env.TEMP || outDir, "edge-render-" + Date.now());
const edge = spawn(EDGE, [
  `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`,
  "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars",
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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
  if (!page) throw new Error("CDP 未就绪");

  ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const waiting = new Map();
  await new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && waiting.has(m.id)) { waiting.get(m.id)(m.result || m); waiting.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq; waiting.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.navigate", { url: "file:///" + encodeURI(htmlPath.replace(/\\/g, "/")) });
  await sleep(900);

  for (const size of sizes) {
    await send("Emulation.setDefaultBackgroundColorOverride", {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });
    await send("Emulation.setDeviceMetricsOverride", {
      width: size, height: size, deviceScaleFactor: 1, mobile: false,
    });
    await sleep(250);
    const shot = await send("Page.captureScreenshot", {
      format: "png", captureBeyondViewport: false, fromSurface: true, omitBackground: true,
    });
    if (!shot || !shot.data) throw new Error("截图失败 size=" + size);
    const out = path.join(outDir, `logo-${size}.png`);
    fs.writeFileSync(out, Buffer.from(shot.data, "base64"));
    console.log("OK", out);
  }
} finally {
  try { ws?.close(); } catch {}
  edge.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
}
