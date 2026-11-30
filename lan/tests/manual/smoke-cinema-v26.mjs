// 冒烟测试（v26）：长译文竖排自适应 / 翻译独立自定义字体入口 / 播放主机按钮重设计。
// 用法：node lan/tests/manual/smoke-cinema-v26.mjs  （需要本机装了 Edge）
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31980;
const CDP = 9342;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.join(os.tmpdir(), "yiqi-v26-shots");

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
  waitEvent(method, timeout = 5000) {
    const started = Date.now();
    return new Promise((resolve, reject) => {
      const tick = () => {
        const hit = this.events.find((e) => e.method === method);
        if (hit) { this.events = this.events.filter((e) => e !== hit); resolve(hit.params); return; }
        if (Date.now() - started > timeout) { reject(new Error("等待事件超时：" + method)); return; }
        setTimeout(tick, 50);
      };
      tick();
    });
  }
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "eval failed");
    return result.result.value;
  }
  async shot(name, clip) {
    const params = { format: "png" };
    if (clip) params.clip = { ...clip, scale: 2 };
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
  const token = (getLog().match(/host=([a-f0-9]{16,})/) || [])[1];
  if (!token) throw new Error("拿不到 host token\n" + getLog());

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

  // 1) 短译文：保持设置里的字号（26px）
  const shortFit = await cdp.eval(`(() => {
    const el = document.querySelector('#transRail .trans-line');
    el.textContent = '与你重逢之时';
    window.dispatchEvent(new Event('resize'));
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    const rail = document.querySelector('#transRail').getBoundingClientRect();
    return { size: parseFloat(getComputedStyle(el).fontSize), inside: r.left >= rail.left - 1 && r.right <= rail.right + 1 };
  })()`);
  check("短译文：字号仍是 26px", Math.abs(shortFit.size - 26) < 0.6, `${shortFit.size}px`);
  check("短译文：整句在轨道内", shortFit.inside, JSON.stringify(shortFit));

  // 2) 长译文：自动缩小字号，且整句仍在轨道内（以前会被裁掉）
  const longFit = await cdp.eval(`(() => {
    const el = document.querySelector('#transRail .trans-line');
    el.textContent = '这是一句特别长的翻译歌词用来测试竖排轨道在放不下的时候会不会自动把字号压小而不是把后半句直接裁掉看不见了';
    window.dispatchEvent(new Event('resize'));
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    const rail = document.querySelector('#transRail').getBoundingClientRect();
    const rects = [...range.getClientRects()].map((x) => ({ l: Math.round(x.left), t: Math.round(x.top), w: Math.round(x.width), h: Math.round(x.height) }));
    const tail = document.createRange();
    tail.setStart(el.firstChild, el.firstChild.length - 3);
    tail.setEnd(el.firstChild, el.firstChild.length);
    const tr = tail.getBoundingClientRect();
    return {
      size: parseFloat(getComputedStyle(el).fontSize),
      clipped: document.querySelector('#transRail').classList.contains('is-clipped'),
      left: Math.round(r.left), railLeft: Math.round(rail.left),
      right: Math.round(r.right), railRight: Math.round(rail.right),
      top: Math.round(r.top), railTop: Math.round(rail.top),
      bottom: Math.round(r.bottom), railBottom: Math.round(rail.bottom),
      height: Math.round(r.height), railHeight: Math.round(rail.height),
      textLen: el.textContent.length,
      elW: Math.round(el.getBoundingClientRect().width), elClientW: el.clientWidth, elScrollW: el.scrollWidth,
      elH: Math.round(el.getBoundingClientRect().height), elClientH: el.clientHeight, elScrollH: el.scrollHeight,
      rects,
      tailText: el.firstChild.textContent.slice(-3),
      tailRect: { l: Math.round(tr.left), t: Math.round(tr.top), b: Math.round(tr.bottom) },
    };
  })()`);
  check("长译文：字号被自动压小", longFit.size < 25, `${longFit.size}px`);
  check("长译文：没有溢出轨道（不再被裁）", longFit.left >= longFit.railLeft - 1 && longFit.right <= longFit.railRight + 1, JSON.stringify(longFit));
  // 截图看真实观感：竖轨只有在 .show 时才可见
  await cdp.eval(`document.querySelector('#transRail').classList.add('show')`);
  await sleep(500);
  const railClip = await cdp.eval(`(() => {
    const r = document.querySelector('#transRail').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
  await cdp.shot("01-trans-long.png", railClip);
  // 放大看轨道最底部，确认最后几个字有没有被切
  await cdp.shot("01b-trans-long-bottom.png", {
    x: railClip.x, y: railClip.y + railClip.height - 150, width: railClip.width, height: 150,
  });

  // 3) 翻译页：字体下拉 + 独立的自定义字体入口
  await cdp.eval(`document.querySelector('#btnSettings').click()`);
  await sleep(400);
  await cdp.eval(`document.querySelector('#setupNav button[data-pane="trans"]').click()`);
  await sleep(300);
  const sheetClip = await cdp.eval(`(() => {
    const r = document.querySelector('#panelSettings').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  })()`);
  await cdp.shot("04-settings-trans.png", sheetClip);
  const fontUi = await cdp.eval(`(() => {
    const pick = document.querySelector('#btnTransFontPick');
    const clear = document.querySelector('#btnTransFontClear');
    const name = document.querySelector('#setTransFontName');
    const select = document.querySelector('#setTransFont');
    const custom = [...select.options].find((o) => o.value === 'custom');
    return {
      hasPick: Boolean(pick && pick.offsetParent !== null),
      clearDisabled: Boolean(clear?.disabled),
      name: name?.textContent.trim(),
      customLabel: custom?.textContent.trim(),
      fontVar: getComputedStyle(document.body).getPropertyValue('--trans-font').trim(),
    };
  })()`);
  check("翻译页：有「选择字体文件」按钮", fontUi.hasPick, JSON.stringify(fontUi));
  check("翻译页：未装字体时清除按钮不可用", fontUi.clearDisabled === true, String(fontUi.clearDisabled));
  check("翻译页：自定义字体文案指向本页", /下面选文件/.test(fontUi.customLabel || ""), fontUi.customLabel);

  // 4) 选「自定义」但没有文件时，会去弹文件选择框（这里只验证不抛异常、档位不被写坏）
  const beforeFont = await cdp.eval(`document.querySelector('#setTransFont').value`);
  await cdp.eval(`(() => {
    const s = document.querySelector('#setTransFont');
    s.value = 'custom';
    s.dispatchEvent(new Event('change'));
  })()`);
  await sleep(300);
  const afterFont = await cdp.eval(`document.querySelector('#setTransFont').value`);
  check("翻译字体：没文件时档位回滚、不存空设置", afterFont === beforeFont, `${beforeFont} → ${afterFont}`);

  // 5) 真实字体文件流程：拦截文件选择框，喂一个系统字体进去
  const FONT_FILE = "C:/Windows/Fonts/simkai.ttf";
  await cdp.send("DOM.enable");
  // headless 弹不出系统文件框：把 input.click 截下来拿到那个 input，再直接把文件塞进去
  await cdp.eval(`(() => {
    const orig = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function () {
      if (this.type === 'file') { window.__fileInput = this; return; }
      return orig.call(this);
    };
    return true;
  })()`);
  await cdp.eval(`document.querySelector('#btnTransFontPick').click()`);
  await sleep(200);
  const handle = await cdp.send("Runtime.evaluate", { expression: "window.__fileInput" });
  if (!handle.result?.objectId) throw new Error("没拿到文件 input");
  await cdp.send("DOM.setFileInputFiles", { files: [FONT_FILE], objectId: handle.result.objectId });
  await sleep(2500);
  const fontApplied = await cdp.eval(`(() => {
    return {
      select: document.querySelector('#setTransFont').value,
      name: document.querySelector('#setTransFontName').textContent.trim(),
      clearDisabled: document.querySelector('#btnTransFontClear').disabled,
      fontVar: getComputedStyle(document.body).getPropertyValue('--trans-font').trim(),
      loaded: document.fonts.check('16px YiqiTransCustom'),
    };
  })()`);
  check("翻译字体：选文件后切到自定义", fontApplied.select === "custom", JSON.stringify(fontApplied));
  check("翻译字体：字体族真的装上了", fontApplied.loaded && /YiqiTransCustom/.test(fontApplied.fontVar), fontApplied.fontVar);
  check("翻译字体：已加载的文件名显示出来", /simkai/.test(fontApplied.name), fontApplied.name);
  check("翻译字体：清除按钮变可用", fontApplied.clearDisabled === false, String(fontApplied.clearDisabled));

  // 6) 刷新后从 IndexedDB 恢复
  await cdp.eval(`location.reload()`);
  await sleep(3500);
  const fontRestored = await cdp.eval(`(() => ({
    select: document.querySelector('#setTransFont')?.value,
    fontVar: getComputedStyle(document.body).getPropertyValue('--trans-font').trim(),
    loaded: document.fonts.check('16px YiqiTransCustom'),
  }))()`);
  check("翻译字体：刷新后仍在（IndexedDB 存档）", fontRestored.select === "custom" && /YiqiTransCustom/.test(fontRestored.fontVar) && fontRestored.loaded, JSON.stringify(fontRestored));

  // 7) 账户按钮：新样式（透明底 + 胶囊 + 瓷白头像）
  await sleep(200);
  const userBox = await cdp.eval(`(() => {
    const btn = document.querySelector('#btnUser');
    const cs = getComputedStyle(btn);
    const avatar = btn.querySelector('.avatar');
    const acs = getComputedStyle(avatar);
    const r = btn.getBoundingClientRect();
    return {
      height: Math.round(r.height),
      width: Math.round(r.width),
      radius: cs.borderRadius,
      borderWidth: cs.borderTopWidth,
      borderColor: cs.borderTopColor,
      avatarBg: acs.backgroundImage.slice(0, 40),
      avatarSize: Math.round(avatar.getBoundingClientRect().width),
      meta: [...btn.querySelectorAll('.user-meta > *')].map((n) => n.textContent.trim()),
    };
  })()`);
  check("账户按钮：高度收窄到 34px", userBox.height === 34, `${userBox.height}px`);
  check("账户按钮：胶囊圆角", /999px|17px/.test(userBox.radius), userBox.radius);
  check("账户按钮：默认描边透明（不画框）", /rgba\(0, 0, 0, 0\)|transparent/.test(userBox.borderColor || ""), `${userBox.borderWidth} ${userBox.borderColor}`);
  check("账户按钮：头像用渐变而非纯白块", /gradient/.test(userBox.avatarBg), userBox.avatarBg);
  check("账户按钮：两行信息仍在", userBox.meta.length === 2, JSON.stringify(userBox.meta));

  const userRect = await cdp.eval(`(() => {
    const r = document.querySelector('#btnUser').getBoundingClientRect();
    return { x: Math.round(r.x) - 10, y: Math.round(r.y) - 8, width: Math.round(r.width) + 20, height: Math.round(r.height) + 16 };
  })()`);
  await cdp.shot("02-user-chip.png", userRect);
  await cdp.shot("03-full.png");

  // 6) 全程 0 个 JS 异常
  const errors = cdp.events
    .filter((e) => e.method === "Runtime.exceptionThrown" || (e.method === "Log.entryAdded" && e.params?.entry?.level === "error"))
    .map((e) => e.params?.exceptionDetails?.exception?.description || e.params?.entry?.text || "")
    .filter(Boolean);
  check("没有 JS 异常", errors.length === 0, errors.slice(0, 3).join(" | "));

  console.log("\n截图目录：" + OUT);
} finally {
  try { cdp?.ws.close(); } catch {}
  try { edge?.kill(); } catch {}
  try { server.kill(); } catch {}
}

if (fails.length) {
  console.error("\n失败项：\n" + fails.join("\n"));
  process.exit(1);
}
console.log("\n全部通过");
