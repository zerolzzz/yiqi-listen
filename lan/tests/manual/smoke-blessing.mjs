// AI 寄语端到端验证：起临时服务 + 无头 Edge，打开影院版注入一份带寄语的 state，
// 检查竖排短句淡入、切歌立即撤销、设置窗分类可用。不调用真实 DeepSeek（单测已覆盖）。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(import.meta.dirname, "../../..");
const PORT = 31984;
const CDP = 9354;
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = path.join(os.tmpdir(), "yiqi-blessing-shots");
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "blessing-data-"));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "blessing-edge-"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
function check(name, ok, detail = "") {
  checks.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
}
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
let serverLog = "";
server.stdout.on("data", (chunk) => { serverLog += chunk; });
server.stderr.on("data", (chunk) => { serverLog += chunk; });

for (let index = 0; index < 100; index += 1) {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/api/state`);
    if (response.ok) break;
  } catch {}
  await sleep(120);
}

const token = ["host-token.txt", "host-token", "host_token.txt"]
  .map((name) => path.join(dataDir, name))
  .map((file) => { try { return fs.readFileSync(file, "utf8").trim(); } catch { return ""; } })
  .find(Boolean);
if (!token) throw new Error("拿不到 host token：" + serverLog.slice(-500));

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    const cdp = new Cdp(ws);
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && cdp.pending.has(msg.id)) {
        const { resolve, reject } = cdp.pending.get(msg.id);
        cdp.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      }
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
    const result = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(result.data, "base64"));
  }
}

const edge = spawn(EDGE, [
  "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
  `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
  "--window-size=1440,900", "about:blank",
], { stdio: "ignore" });

let target = null;
for (let index = 0; index < 80; index += 1) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
    target = list.find((item) => item.type === "page");
    if (target) break;
  } catch {}
  await sleep(200);
}
if (!target) throw new Error("CDP 没起来");
const cdp = await Cdp.open(target.webSocketDebuggerUrl);
await cdp.send("Runtime.enable");
await cdp.send("Page.enable");
await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
const errors = [];
cdp.ws.addEventListener?.("message", (event) => {
  const msg = JSON.parse(event.data);
  if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.text);
});
await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${encodeURIComponent(token)}&desktop=1` });

let ready = false;
for (let index = 0; index < 80; index += 1) {
  try { ready = await cdp.eval(`Boolean(window.YiqiCinema && window.YiqiCinema.state)`); } catch {}
  if (ready) break;
  await sleep(200);
}
check("影院版启动完成", ready);

const config = await cdp.eval(`(() => {
  const nav = [...document.querySelectorAll('#setupNav button')].map((b) => b.dataset.pane);
  const panes = [...document.querySelectorAll('#setupPanes .set-pane')].map((p) => p.dataset.pane);
  return { nav, panes, mounted: Boolean(window.YiqiBlessing && document.getElementById('blessing')) };
})()`);
check("AI 寄语分类在导航与面板里", config.nav.includes("blessing") && config.panes.includes("blessing"),
  `${config.nav.length} 项 / ${config.panes.length} 项`);
check("导航与面板顺序一致", JSON.stringify(config.nav) === JSON.stringify(config.panes));
check("寄语层已挂载", config.mounted);

// 注入一份「点播歌 + 寄语」状态（真实接口要用户自己的 key，这里只验渲染和计时）
const shown = await cdp.eval(`(() => {
  const s = JSON.parse(JSON.stringify(window.YiqiCinema.state));
  const serverTime = Number(s.serverTime) || Date.now();
  s.playback.current = { type: 'music', sourceKey: 'wy', id: 'smoke-1', title: '测试歌曲', artist: '测试歌手' };
  s.aiBlessing = { enabled: true, style: 'gentle', configured: true,
    current: { text: '这首歌替你说出没讲完的话', songKey: 'music:wy:smoke-1', clientKey: 'music:wy:smoke-1', style: 'gentle', expiresAt: serverTime + 10000 } };
  window.YiqiCinema.renderState(s);
  const el = document.getElementById('blessing');
  return { show: el.classList.contains('show'), text: el.querySelector('.blessing-line')?.textContent.trim() || "",
    mode: getComputedStyle(el.querySelector('.blessing-line')).writingMode,
    font: getComputedStyle(el).fontFamily,
    sign: el.querySelector('.blessing-sign')?.textContent || "" };
})()`);
check("寄语淡入并显示短句", shown.show && shown.text === "这首歌替你说出没讲完的话", JSON.stringify(shown));
check("寄语横排且用手写字体", !/vertical/.test(shown.mode) && /YiqiHand/.test(shown.font), `${shown.mode} / ${shown.font}`);
check("底部署名标出 DeepSeek", shown.sign === "—— DeepSeek", shown.sign);
await sleep(700);
await cdp.shot("blessing-shown.png");

// 自动播放的歌（requesterId=__popular__）服务端不会给 current，这里模拟切歌后 current 消失
const cleared = await cdp.eval(`(() => {
  const s = JSON.parse(JSON.stringify(window.YiqiCinema.state));
  s.playback.current = { type: 'music', sourceKey: 'wy', id: 'another-song', title: '下一首', artist: '测试' };
  window.YiqiCinema.renderState(s);
  return document.getElementById('blessing').classList.contains('show');
})()`);
check("切歌后立即撤销寄语", !cleared);
await sleep(700);

// 寄语到期后：current 变 null，但封面必须露出来，不能误判回加载占位（封面消失 bug）
const afterExpire = await cdp.eval(`(() => {
  const s = JSON.parse(JSON.stringify(window.YiqiCinema.state));
  s.playback.current = { type: 'music', sourceKey: 'wy', id: 'expired-song', title: '到期歌', artist: '测试',
    requesterId: 'someone', requesterName: '测试用户' };
  s.aiBlessing = { enabled: true, style: 'gentle', configured: true, current: null, fontUrl: '' };
  // 先模拟这首歌已经配过寄语（markSeen），再 renderState，验证不会重新 setLoading
  window.YiqiBlessing.markSeen('music:wy:expired-song');
  window.YiqiCinema.renderState(s);
  const el = document.getElementById('blessing');
  return { loading: el.classList.contains('is-loading'),
    isBlessing: document.querySelector('.coverwrap').classList.contains('is-blessing') };
})()`);
check("寄语到期后封面露出、不误判加载占位",
  !afterExpire.loading && !afterExpire.isBlessing, JSON.stringify(afterExpire));
await sleep(400);

// 重播同一首歌：markSeen 过的歌，切回来重新显示寄语（seen 只是挡「到期后回 loading」，不挡「重播重显」）
const replay = await cdp.eval(`(() => {
  const s = JSON.parse(JSON.stringify(window.YiqiCinema.state));
  const serverTime = Number(s.serverTime) || Date.now();
  s.playback.current = { type: 'music', sourceKey: 'wy', id: 'expired-song', title: '到期歌', artist: '测试',
    requesterId: 'someone', requesterName: '测试用户' };
  s.aiBlessing = { enabled: true, style: 'gentle', configured: true,
    current: { text: '重播又见这句', songKey: 'music:wy:expired-song', clientKey: 'music:wy:expired-song',
      style: 'gentle', expiresAt: serverTime + 10000 }, fontUrl: '' };
  window.YiqiCinema.renderState(s);
  const el = document.getElementById('blessing');
  return { show: el.classList.contains('show'), text: el.querySelector('.blessing-line')?.textContent.trim() || "" };
})()`);
check("重播同一首歌重新显示寄语", replay.show && replay.text === "重播又见这句", JSON.stringify(replay));
await sleep(400);
await cdp.eval(`window.YiqiBlessing.hide()`);
await sleep(300);

// 加载占位：这首歌该配寄语（非系统随机 + 已开 + 已填 key）但寄语还没生成出来
const loading = await cdp.eval(`(() => {
  const s = JSON.parse(JSON.stringify(window.YiqiCinema.state));
  s.playback.current = { type: 'music', sourceKey: 'wy', id: 'loading-song', title: '加载中歌', artist: '测试',
    requesterId: 'someone', requesterName: '测试用户' };
  s.aiBlessing = { enabled: true, style: 'gentle', configured: true, current: null, fontUrl: '' };
  window.YiqiCinema.renderState(s);
  const el = document.getElementById('blessing');
  return { loading: el.classList.contains('is-loading'),
    face: el.querySelector('.blessing-loading-face')?.textContent || "",
    text: el.querySelector('.blessing-loading-text')?.textContent || "" };
})()`);
check("寄语空窗期显示加载占位（颜文字 + 歌词梗）",
  loading.loading && loading.face === "(๑•̀ㅂ•́)و" && loading.text.includes("一首歌的时间"),
  JSON.stringify(loading));
await sleep(700);
await cdp.shot("blessing-loading.png");
await cdp.eval(`window.YiqiBlessing.setLoading(false)`);
await sleep(400);

await cdp.shot("blessing-hidden.png");

// TV 大屏：只验挂载与竖排渲染（renderState 的 hook 与影院版同一份共享逻辑）
await cdp.send("Page.navigate", { url: `http://127.0.0.1:${PORT}/tv.html` });
let tvReady = false;
for (let index = 0; index < 80; index += 1) {
  try { tvReady = await cdp.eval(`Boolean(window.YiqiBlessing && document.getElementById('blessing'))`); } catch {}
  if (tvReady) break;
  await sleep(200);
}
check("TV 大屏寄语层已挂载", tvReady);
if (tvReady) {
  const tv = await cdp.eval(`(() => {
    const now = Date.now();
    window.YiqiBlessing.update({ text: '晚风把这首歌吹向你', clientKey: 'music:wy:tv', expiresAt: now + 10000 },
      now, 'music:wy:tv');
    const el = document.getElementById('blessing');
    const line = el.querySelector('.blessing-line');
    return { show: el.classList.contains('show'), sign: el.querySelector('.blessing-sign')?.textContent || '',
      mode: line ? getComputedStyle(line).writingMode : '', font: getComputedStyle(el).fontFamily };
  })()`);
  check("TV 寄语横排 + 手写字体 + 署名", tv.show && !/vertical/.test(tv.mode)
    && /YiqiHand/.test(tv.font) && tv.sign === "—— DeepSeek", JSON.stringify(tv));
  // TV 空闲时显示二维码、.cover 是隐藏的；截图期间强制切到封面并模拟服务端持续推同一条
  await cdp.eval(`(() => {
    document.getElementById('qrStage').style.display = 'none';
    document.getElementById('cover').style.display = 'block';
    window.__blessingTimer = setInterval(() => {
      const now = Date.now();
      window.YiqiBlessing.update({ text: '晚风把这首歌吹向你', clientKey: 'music:wy:tv', expiresAt: now + 10000 },
        now, 'music:wy:tv');
    }, 100);
    return true;
  })()`);
  await sleep(700);
  await cdp.shot("blessing-tv.png");
  await cdp.eval(`clearInterval(window.__blessingTimer)`);
}

check("页面无 JS 异常", errors.length === 0, errors.slice(0, 2).join(" / "));
console.log(`截图目录：${OUT}`);
const failed = checks.filter((item) => !item.ok);
console.log(`\n结果：${checks.length - failed.length} 通过 / ${failed.length} 失败`);

try { cdp.ws.close(); } catch {}
try { edge.kill(); } catch {}
try { server.kill(); } catch {}
process.exit(failed.length ? 1 : 0);
