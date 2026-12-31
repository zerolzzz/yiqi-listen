// 控制室（管理后台）视觉巡检：把每个面板在多种宽度下截图，方便看排版/按钮拥挤问题。
// 用法：node lan/tests/manual/shot-admin.mjs [宽度...]
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31983;
const CDP = 9351;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.join(os.tmpdir(), "yiqi-admin-shots");
const WIDTHS = (process.argv.slice(2).map(Number).filter(Boolean).length
  ? process.argv.slice(2).map(Number).filter(Boolean)
  : [1600, 1280, 1024, 390]);
const PANELS = ["overview", "room", "playback", "autoplay", "lyrics", "source", "people", "account"];
// EMBED=1：按影院版浮层里的样子打开（?embed=1），并在右上角压一个与
// cinema.css `.admin-close` 同尺寸的假 ✕，用来检查它会不会盖住顶栏按钮。
const ADMIN_URL = (extra = "") => `http://127.0.0.1:${PORT}/admin.html${process.env.EMBED ? "?embed=1" : ""}${extra}`;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "shot-admin-data-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "shot-admin-edge-"));
const checks = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const server = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
  cwd: REPO,
  env: {
    ...process.env,
    YIQI_LAN_BIND: "127.0.0.1",
    YIQI_LAN_PORT: String(PORT),
    YIQI_LAN_DATA_DIR: dataDir,
    YIQI_DISABLE_AUTO_POPULAR: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout.on("data", (d) => { log += d; });
server.stderr.on("data", (d) => { log += d; });

for (let i = 0; i < 100; i += 1) {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/state`);
    if (r.ok) break;
  } catch {}
  await sleep(120);
}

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
  async shot(name) {
    const res = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    const file = path.join(OUT, name);
    fs.writeFileSync(file, Buffer.from(res.data, "base64"));
    return file;
  }
}

const edge = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
  "--window-size=1600,1000", "about:blank",
], { stdio: "ignore" });

let target = null;
for (let i = 0; i < 80; i += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
    target = list.find((t) => t.type === "page");
    if (target) break;
  } catch {}
  await sleep(200);
}
if (!target) throw new Error("CDP 没起来");

const cdp = await Cdp.open(target.webSocketDebuggerUrl);
await cdp.send("Runtime.enable");
await cdp.send("Log.enable");
await cdp.send("Page.enable");

await cdp.send("Emulation.setDeviceMetricsOverride", { width: WIDTHS[0], height: 1000, deviceScaleFactor: 1, mobile: false });

// CINEMA=1：不复现整个巡检流程，只在真实影院版浮层里量一次「关闭 ✕ 是否压住顶栏按钮」。
if (process.env.CINEMA) {
  const w = WIDTHS[0];
  await cdp.send("Emulation.setDeviceMetricsOverride", { width: w, height: 700, deviceScaleFactor: 1, mobile: w < 700 });
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html` });
  await sleep(3000);
  await cdp.eval(`(() => {
    document.getElementById('adminLoginMask')?.classList.add('hidden');
    document.getElementById('adminFrame').src = '/admin.html?embed=1';
    document.getElementById('adminOverlay').classList.remove('hidden');
    return true;
  })()`);
  await sleep(2600);
  await cdp.eval(`document.querySelector('.boot-error')?.remove()`);
  await cdp.eval(`(() => { const m = document.getElementById('adminLoginMask'); if (m) m.style.display = 'none'; return true; })()`);
  const info = await cdp.eval(`(() => {
    const doc = document.getElementById('adminFrame').contentDocument;
    const x = document.getElementById('adminClose').getBoundingClientRect();
    const out = [];
    for (const el of doc.querySelectorAll('.topbar .actions > *')) {
      const b = el.getBoundingClientRect();
      const overlap = !(x.right <= b.left || x.left >= b.right || x.bottom <= b.top || x.top >= b.bottom);
      out.push({ id: el.id || el.className, overlap, gap: Math.round(x.left - b.right) });
    }
    return { embedClass: doc.body.className, overlaps: out.filter((o) => o.overlap).map((o) => o.id),
      nearest: Math.min(...out.map((o) => o.gap)) };
  })()`);
  console.log(`影院浮层 ${w}px：body=${info.embedClass || "(无)"} 重叠=${info.overlaps.length ? info.overlaps.join("/") : "无"} 最近间距 ${info.nearest}px`);
  await cdp.shot(`cinema-admin-${w}.png`);
  try { cdp.ws.close(); } catch {}
  try { edge.kill(); } catch {}
  try { server.kill(); } catch {}
  process.exit(info.overlaps.length ? 1 : 0);
}

await cdp.send("Page.navigate", { url: ADMIN_URL() });
await sleep(2500);

// 登录（出厂 admin/admin），把 token 塞进 sessionStorage 再刷新，跳过弹窗
const loginInfo = await cdp.eval(`(async () => {
  const r = await fetch('/api/admin/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin', clientId: 'shot-script' }),
  });
  const d = await r.json();
  if (d.token) sessionStorage.setItem('yiqi-lan-admin-token', d.token);
  return { ok: r.ok, token: Boolean(d.token), error: d.error || '' };
})()`);
console.log("登录：" + JSON.stringify(loginInfo));

// THEME=light：切换纸白主题（admin.js 把选择存在 localStorage 的 yiqi-admin-theme）
const THEME = process.env.THEME === "light" ? "light" : "";
const SHOT = (name) => (THEME ? `${THEME}-${name}` : name);
if (THEME) await cdp.eval(`localStorage.setItem('yiqi-admin-theme', 'light')`);

for (const width of WIDTHS) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width, height: 1000, deviceScaleFactor: Number(process.env.DPR || 1), mobile: width < 700,
  });
  await cdp.send("Page.navigate", { url: ADMIN_URL() });
  await sleep(2200);
  const logged = await cdp.eval(`(async () => {
    const t = sessionStorage.getItem('yiqi-lan-admin-token');
    if (!t) return 'no-token';
    const btn = document.querySelector('.nav[data-p]');
    return btn ? 'ready' : 'waiting';
  })()`);
  if (logged === "no-token") console.log("⚠ 会话掉了，宽度 " + width);

  if (process.env.EMBED) {
    // 复刻影院版浮层的关闭键：cinema.css `.admin-close` 是 right:18px / top:14px / 32×32，
    // 绝对定位在 iframe 之上（父页面看不到 iframe 里的按钮，只能这边让位）。
    await cdp.eval(`(() => {
      document.getElementById('__embedClose')?.remove();
      const x = document.createElement('button');
      x.id = '__embedClose';
      x.textContent = '✕';
      x.style.cssText = 'position:fixed;right:18px;top:14px;width:32px;height:32px;z-index:9999;'
        + 'display:grid;place-items:center;border:1px solid #6b6b6b;border-radius:8px;'
        + 'background:#232323;color:#ddd;font:14px system-ui;cursor:pointer';
      document.body.appendChild(x);
    })()`);
    const hit = await cdp.eval(`(() => {
      const a = document.getElementById('__embedClose').getBoundingClientRect();
      const out = [];
      for (const el of document.querySelectorAll('.topbar .actions > *')) {
        const b = el.getBoundingClientRect();
        const overlap = !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
        out.push({ id: el.id || el.className, overlap, gap: Math.round(a.left - b.right) });
      }
      return out;
    })()`);
    const clash = hit.filter((h) => h.overlap);
    checks.push({ width, panel: "embed-close", overflow: 0, crushed: clash.map((c) => c.id), bad: clash.length > 0 });
    console.log(`${clash.length ? "FAIL" : "PASS"} ${width} embed-close ` +
      (clash.length
        ? `✕ 盖住了：${clash.map((c) => c.id).join(" / ")}`
        : `✕ 与顶栏按钮无重叠（最近间距 ${Math.min(...hit.map((h) => h.gap))}px）`));
  }
  for (const panel of PANELS) {
    const clicked = await cdp.eval(`(() => {
      const b = document.querySelector('.nav[data-p="${panel}"]');
      if (!b) return false;
      b.click();
      document.querySelector('#loginModal')?.classList.add('hide');
      return true;
    })()`);
    if (!clicked) { console.log(`⚠ 找不到面板 ${panel}`); continue; }
    await sleep(500);
    await cdp.shot(SHOT(`${width}-${panel}.png`));
  }

  if (process.env.CHECK) {
    for (const panel of PANELS) {
      await cdp.eval(`document.querySelector('.nav[data-p="${panel}"]')?.click()`);
      await sleep(350);
      const result = await cdp.eval(`(() => {
        const doc = document.documentElement;
        const overflow = doc.scrollWidth - window.innerWidth;
        // 标题被挤成「一 个 字 一 行」的竖条：左侧标签区宽度 < 80 且文字超过 4 个字
        const crushed = [];
        for (const row of document.querySelectorAll('.panel.on .row')) {
          const k = row.querySelector('.k');
          const b = row.querySelector('.k b');
          if (!k || !b) continue;
          const text = (b.textContent || '').trim();
          if (text.length < 5) continue;
          const rect = b.getBoundingClientRect();
          const cs = getComputedStyle(b);
          const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.55;
          if (rect.width > 0 && rect.height > lineH * 2.6) crushed.push(text);
        }
        return { overflow, crushed, title: document.querySelector('#pageTitle')?.textContent };
      })()`);
      const bad = result.overflow > 1 || result.crushed.length;
      checks.push({ width, panel, ...result, bad });
      console.log(`${bad ? "FAIL" : "PASS"} ${width} ${panel} 横向溢出 ${result.overflow}px` +
        (result.crushed.length ? ` · 标签竖排：${result.crushed.join(" / ")}` : ""));
    }
  }

  if (process.env.PENDING) {
    await cdp.eval(`(() => {
      document.querySelector('.nav[data-p="room"]').click();
      const input = document.querySelector('#roomNameInput');
      input.value = '改过的房间名';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      const seg = document.querySelector('#shutdownSeg button[data-v="30"]');
      seg?.click();
      return true;
    })()`);
    await sleep(600);
    await cdp.eval(`document.querySelector('#confirmCancel')?.click()`);
    await sleep(300);
    await cdp.shot(SHOT(`${width}-pending.png`));
    console.log("pending 截图已出：" + width);
  }

  if (process.env.PROBE) {
    await cdp.eval(`document.querySelector('.nav[data-p="people"]').click()`);
    await sleep(400);
    const who = await cdp.eval(`(() => {
      const node = document.querySelector('#memberRows .who');
      if (!node) return null;
      return [...node.children].map((n) => {
        const r = n.getBoundingClientRect();
        return { cls: n.className, x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height), text: n.textContent.trim().slice(0, 8) };
      });
    })()`);
    console.log(width, "who", JSON.stringify(who));
    await cdp.eval(`document.querySelector('.nav[data-p="playback"]').click()`);
    await sleep(400);
    const info = await cdp.eval(`(() => {
      const cs = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : null; };
      const rect = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; };
      return {
        railMask: cs('.rail', 'maskImage') || cs('.rail', 'webkitMaskImage'),
        railOverflowX: cs('.rail', 'overflowX'),
        cardContainer: cs('.card', 'containerType'),
        topbarH: rect('.topbar')?.h,
        brand: rect('.brand'),
        actions: rect('.actions'),
        stats: rect('.stats'),
        segSixCols: cs('.seg.six', 'gridTemplateColumns'),
        grid8Cols: cs('.seg.grid8', 'gridTemplateColumns'),
        mixCols: cs('.mix', 'gridTemplateColumns'),
        mainMax: cs('.main', '--main-max'),
        panelW: rect('.panel.on')?.w,
        rowGap: cs('.row', 'columnGap'),
      };
    })()`);
    console.log(width, JSON.stringify(info));
  }
}

const errors = cdp.events
  .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params?.entry?.level === "error"))
  .map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.entry?.text || "")
  .filter(Boolean);
console.log("JS 异常：" + (errors.length ? errors.slice(0, 5).join(" | ") : "无"));
console.log("截图目录：" + OUT);

try { cdp.ws.close(); } catch {}
try { edge.kill(); } catch {}
try { server.kill(); } catch {}

const failed = checks.filter((c) => c.bad);
if (checks.length) {
  console.log(`\n布局检查：${checks.length - failed.length}/${checks.length} 通过`);
  if (failed.length) {
    console.error("失败项：" + failed.map((f) => `${f.width}/${f.panel}`).join("、"));
    process.exit(1);
  }
}
