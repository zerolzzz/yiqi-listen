// 流光（逐字）渲染冒烟测试：走 debugFlux / debugPaintFlux 两个调试入口，
// 验证窗口化绘制之后「未唱的字是暗的、光只在窗口内、位置倒退能重新点亮」。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31979;
const CDP = 9341;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "flux-data-"));
const musicDir = fs.mkdtempSync(path.join(os.tmpdir(), "flux-music-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "flux-edge-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
  cwd: REPO,
  env: {
    ...process.env,
    YIQI_LAN_BIND: "127.0.0.1",
    YIQI_LAN_PORT: String(PORT),
    YIQI_LAN_DATA_DIR: dataDir,
    YIQI_LAN_DOWNLOAD_DIR: musicDir,
    YIQI_DISABLE_AUTO_POPULAR: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (d) => { log += d; });
server.stderr.on("data", (d) => { log += d; });

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const cdp = new Cdp(ws);
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
        return;
      }
      cdp.events.push(msg);
    };
    return cdp;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "eval failed");
    return result.result.value;
  }
}

let edge;
let cdp;
try {
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/api/state`)).ok) break; } catch {}
    await sleep(100);
  }
  const token = (log.match(/host=([a-f0-9]{16,})/) || [])[1];
  if (!token) throw new Error("no host token\n" + log);

  edge = spawn(EDGE, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
    "--window-size=1400,900", "about:blank",
  ], { stdio: "ignore" });

  let target = null;
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(200);
  }
  cdp = await Cdp.open(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${token}` });
  await sleep(3000);

  const text = "别在意那些曾经 当你努力就会更加幸运";
  const first = await cdp.eval(`YiqiCinema.debugFlux(${JSON.stringify(text)}, 0, 1.2)`);
  console.log("MID", JSON.stringify({ chars: first.chars, isFlux: first.isFlux, g: first.g, o: first.o }));

  const late = await cdp.eval(`YiqiCinema.debugPaintFlux(3.6)`);
  console.log("LATE", JSON.stringify({ g: late.g }));

  const back = await cdp.eval(`YiqiCinema.debugPaintFlux(0.4)`);
  console.log("BACK", JSON.stringify({ g: back.g }));

  const dim = await cdp.eval(`getComputedStyle(document.querySelector('.lyric-ch')).getPropertyValue('--o')`);
  console.log("FIRST-CHAR-o", JSON.stringify(dim));

  const errors = cdp.events
    .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params.entry.level === "error"))
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.entry?.text);
  console.log("ERRORS", JSON.stringify(errors));
} catch (error) {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
} finally {
  try { cdp?.ws.close(); } catch {}
  try { edge?.kill(); } catch {}
  try { server.kill(); } catch {}
  await sleep(300);
  for (const dir of [dataDir, musicDir, profile]) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
}
