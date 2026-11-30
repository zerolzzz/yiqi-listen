// 冒烟测试（v25）：设置窗分页导航 / 翻译外观独立存档 / 退出确认框 / 播放主机按钮。
// 用法：node lan/tests/manual/smoke-cinema-v25.mjs  （需要本机装了 Edge）
// 顺带把设置窗和整页截成 PNG，方便人眼确认排版。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31979;
const CDP = 9341;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.join(os.tmpdir(), "yiqi-v25-shots");

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-data-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-edge-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

function startServer() {
  const child = spawn(process.execPath, ["lan/server.mjs", "--no-open"], {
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
  child.stdout.on("data", (d) => { log += d; });
  child.stderr.on("data", (d) => { log += d; });
  return { child, getLog: () => log };
}

async function waitServer() {
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/state`);
      if (r.ok) return;
    } catch {}
    await sleep(100);
  }
  throw new Error("server not up");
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
  async shot(name, clip) {
    const params = { format: "png" };
    if (clip) params.clip = { ...clip, scale: 1 };
    const res = await this.send("Page.captureScreenshot", params);
    const file = path.join(OUT, name);
    fs.writeFileSync(file, Buffer.from(res.data, "base64"));
    return file;
  }
}

const { child: server, getLog } = startServer();
let edge;
let cdp;
const fails = [];
const check = (name, ok, detail) => {
  if (!ok) fails.push(`${name}${detail ? " → " + detail : ""}`);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? "  " + detail : ""}`);
};

try {
  await waitServer();
  const log = getLog();
  const token = (log.match(/host=([a-f0-9]{16,})/) || [])[1];
  if (!token) throw new Error("拿不到 host token\n" + log);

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
  if (!target) throw new Error("CDP 没起来");

  cdp = await Cdp.open(target.webSocketDebuggerUrl);
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Page.enable");
  await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${token}` });
  await sleep(3500);

  // 1) 账户按钮：两行身份信息 + 在线点
  const user = await cdp.eval(`(() => {
    const btn = document.querySelector('#btnUser');
    const meta = btn?.querySelector('.user-meta');
    return {
      hasMeta: Boolean(meta),
      name: document.querySelector('#userName')?.textContent.trim(),
      role: document.querySelector('#userRole')?.textContent.trim(),
      chev: Boolean(btn?.querySelector('.user-chev')),
    };
  })()`);
  check("账户按钮：两行信息 + 箭头", user.hasMeta && user.chev, JSON.stringify(user));
  check("账户按钮：身份文案", /在线/.test(user.role || ""), user.role);

  // 2) 设置窗：6 个分类，默认只有一页可见
  await cdp.eval(`document.querySelector('#btnSettings').click()`);
  await sleep(500);
  const nav = await cdp.eval(`(() => {
    const btns = [...document.querySelectorAll('#setupNav button')];
    const panes = [...document.querySelectorAll('#setupPanes .set-pane')];
    const visible = panes.filter((p) => p.offsetParent !== null);
    const sheet = document.querySelector('#panelSettings').getBoundingClientRect();
    return {
      btns: btns.map((b) => b.textContent.trim()),
      paneIds: panes.map((p) => p.dataset.pane),
      visibleCount: visible.length,
      visible: visible.map((p) => p.dataset.pane),
      width: Math.round(sheet.width),
      scrollable: (() => {
        const box = document.querySelector('#setupPanes');
        return { h: box.clientHeight, sh: box.scrollHeight };
      })(),
    };
  })()`);
  check("设置窗：左栏 6 个分类", nav.btns.length === 6, JSON.stringify(nav.btns));
  check("设置窗：分页数量与分类一致", nav.paneIds.length === 6, JSON.stringify(nav.paneIds));
  check("设置窗：同时只有一页可见", nav.visibleCount === 1, JSON.stringify(nav.visible));
  check("设置窗：宽度加大到 700+", nav.width >= 680, `${nav.width}px`);

  await cdp.shot("01-settings-room.png");
  const sheetRect = await cdp.eval(`(() => {
    const r = document.querySelector('#panelSettings').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
  await cdp.shot("02-settings-room-clip.png", sheetRect);

  // 3) 点「歌词翻译」→ 只显示翻译页，预览用 --trans-* 变量
  const transPane = await cdp.eval(`(() => {
    document.querySelector('#setupNav button[data-pane="trans"]').click();
    return new Promise((r) => setTimeout(() => {
      const pane = document.querySelector('.set-pane[data-pane="trans"]');
      const prev = pane.querySelector('.trans-preview span');
      const cs = prev ? getComputedStyle(prev) : null;
      r({
        active: pane.classList.contains('on'),
        others: [...document.querySelectorAll('.set-pane.on')].length,
        navOn: document.querySelector('#setupNav button.on')?.dataset.pane,
        previewSize: cs?.fontSize,
        previewMode: cs?.writingMode,
      });
    }, 320));
  })()`);
  check("设置窗：切到翻译页", transPane.active && transPane.others === 1 && transPane.navOn === "trans", JSON.stringify(transPane));
  check("翻译预览：竖排 + 用 --trans-size", transPane.previewMode === "vertical-lr" && transPane.previewSize === "26px", `${transPane.previewMode} ${transPane.previewSize}`);
  await cdp.shot("03-settings-trans-clip.png", sheetRect);

  // 其余分页逐页截图，看排版有没有挤/溢出
  for (const pane of ["play", "lyric", "window", "download"]) {
    await cdp.eval(`document.querySelector('#setupNav button[data-pane="${pane}"]').click()`);
    await sleep(280);
    const rect = await cdp.eval(`(() => {
      const r = document.querySelector('#panelSettings').getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
    })()`);
    await cdp.shot(`0${4 + ["play", "lyric", "window", "download"].indexOf(pane)}-settings-${pane}.png`, rect);
  }
  await cdp.eval(`document.querySelector('#setupNav button[data-pane="trans"]').click()`);

  // 4) 翻译外观独立：改翻译 → trans 变量变、flux 变量不动
  const indep = await cdp.eval(`(() => {
    const before = {
      trans: getComputedStyle(document.body).getPropertyValue('--trans-size').trim(),
      fluxFont: getComputedStyle(document.body).getPropertyValue('--flux-text').trim(),
    };
    document.querySelector('#setTransSize button[data-tsize="huge"]').click();
    const color = document.querySelector('#setTransColor');
    color.value = '#ff8800';
    color.dispatchEvent(new Event('change', { bubbles: true }));
    const body = document.body.style;
    return {
      before,
      transSize: body.getPropertyValue('--trans-size').trim(),
      transText: body.getPropertyValue('--trans-text').trim(),
      fluxText: body.getPropertyValue('--flux-text').trim(),
      transStore: JSON.parse(localStorage.getItem('yiqi-cinema-trans-style') || '{}'),
      fluxStore: JSON.parse(localStorage.getItem('yiqi-cinema-flux-style') || '{}'),
      colorLabel: document.querySelector('#setTransColorText').textContent.trim(),
    };
  })()`);
  check("翻译字号独立生效", indep.transSize === "35.9px", indep.transSize);
  check("翻译字色独立生效", indep.transText.toLowerCase() === "#ff8800", indep.transText);
  check("流光字色没被带着改", indep.fluxText !== "#ff8800", indep.fluxText);
  check("两份存档分开", indep.transStore.size === "huge" && indep.fluxStore.size !== "huge", JSON.stringify([indep.transStore.size, indep.fluxStore.size]));
  check("翻译字色标签回写", indep.colorLabel === "#ff8800", indep.colorLabel);

  // 5) 恢复默认按钮
  const reset = await cdp.eval(`(() => {
    document.querySelector('#btnTransReset').click();
    const body = document.body.style;
    return { size: body.getPropertyValue('--trans-size').trim(), text: body.getPropertyValue('--trans-text').trim(),
      store: JSON.parse(localStorage.getItem('yiqi-cinema-trans-style') || '{}') };
  })()`);
  check("翻译恢复默认", reset.size === "26.0px" && reset.store.size === "normal", JSON.stringify(reset));

  // 6) 退出确认框：没有说明文字，标题 + 三个按钮
  await cdp.eval(`document.querySelector('#panelSettings').classList.add('hidden')`);
  const quit = await cdp.eval(`(() => {
    window.__quitConfirm && window.__quitConfirm();
    return new Promise((r) => setTimeout(() => {
      const card = document.querySelector('#quitCard');
      const layer = document.querySelector('#quitOverlay');
      const rect = card.getBoundingClientRect();
      r({
        open: !layer.classList.contains('hidden'),
        title: card.querySelector('#quitTitle')?.textContent.trim(),
        paragraphs: card.querySelectorAll('p').length,
        descGone: !document.querySelector('#quitDesc'),
        btns: [...card.querySelectorAll('.quit-btn')].map((b) => b.textContent.trim()),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
    }, 360));
  })()`);
  check("退出框：说明文字已删", quit.descGone && quit.paragraphs === 0, `p=${quit.paragraphs}`);
  check("退出框：标题 + 3 个按钮", quit.open && quit.btns.length === 3, JSON.stringify(quit.btns));
  await cdp.shot("04-quit.png");
  const quitRect = await cdp.eval(`(() => {
    const r = document.querySelector('#quitCard').getBoundingClientRect();
    return { x: Math.round(r.x) - 12, y: Math.round(r.y) - 12, width: Math.round(r.width) + 24, height: Math.round(r.height) + 24 };
  })()`);
  await cdp.shot("05-quit-clip.png", quitRect);
  await cdp.eval(`document.querySelector('#quitCancel').click()`);

  // 7) 顶栏账户按钮截图
  const userRect = await cdp.eval(`(() => {
    const r = document.querySelector('#btnUser').getBoundingClientRect();
    return { x: Math.round(r.x) - 10, y: Math.round(r.y) - 10, width: Math.round(r.width) + 20, height: Math.round(r.height) + 20 };
  })()`);
  await cdp.shot("06-user-clip.png", userRect);

  const errors = cdp.events
    .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params.entry.level === "error"))
    .map((e) => e.params.exceptionDetails?.exception?.description || e.params.entry?.text);
  check("无 JS 异常", errors.length === 0, JSON.stringify(errors));
} catch (error) {
  console.error("FAILED:", error.message);
  process.exitCode = 1;
} finally {
  try { cdp?.ws.close(); } catch {}
  try { edge?.kill(); } catch {}
  try { server.kill(); } catch {}
  await sleep(300);
  for (const dir of [dataDir, profile]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  console.log(`\n截图目录：${OUT}`);
  console.log(fails.length ? `\n${fails.length} 项未通过：\n- ${fails.join("\n- ")}` : "\n全部通过");
  if (fails.length) process.exitCode = 1;
}
