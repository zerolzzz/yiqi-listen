// 冒烟测试（v28）：设置窗补页 —— 通用 / 快捷键 / 关于。
// 用法：先起一个测试服务，再 node lan/tests/manual/smoke-cinema-v28.mjs
//   YIQI_LAN_PORT=3100 YIQI_LAN_DATA_DIR=... node lan/server.mjs
// 脚本会从服务日志读 host token，用无头 Edge 打开影院版逐项点击验证。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9344);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) { pass += 1; console.log(`PASS ${name}  ${detail}`); }
  else { fail += 1; console.log(`FAIL ${name}  ${detail}`); }
}

function hostToken() {
  for (const name of ["host-token.txt", "host-token", "host_token.txt"]) {
    const file = path.join(process.env.YIQI_LAN_DATA_DIR || "", name);
    try { return fs.readFileSync(file, "utf8").trim(); } catch { /* 继续找 */ }
  }
  return "";
}

/* ---------- 极简 CDP ---------- */
async function cdpTargets() {
  for (let i = 0; i < 60; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${CDP}/json/list`)).json();
      const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) return page;
    } catch { /* 还没起来 */ }
    await sleep(250);
  }
  throw new Error("连不上 CDP");
}

function connect(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 0;
    const waiting = new Map();
    const events = [];
    ws.addEventListener("open", () => resolve({ send, onEvent: (fn) => events.push(fn), close: () => ws.close() }));
    ws.addEventListener("error", reject);
    ws.addEventListener("message", (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id && waiting.has(msg.id)) {
        const { resolve: res, reject: rej } = waiting.get(msg.id);
        waiting.delete(msg.id);
        if (msg.error) rej(new Error(msg.error.message));
        else res(msg.result);
      } else if (msg.method) {
        for (const fn of events) fn(msg);
      }
    });
    function send(method, params = {}) {
      seq += 1;
      const id = seq;
      return new Promise((res, rej) => {
        waiting.set(id, { resolve: res, reject: rej });
        ws.send(JSON.stringify({ id, method, params }));
        setTimeout(() => {
          if (waiting.has(id)) { waiting.delete(id); rej(new Error(`${method} 超时`)); }
        }, 20000);
      });
    }
  });
}

async function evaluate(send, expression) {
  const result = await send("Runtime.evaluate", {
    expression: `(async () => { ${expression} })()`,
    awaitPromise: true,
    returnByValue: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.exception?.description || "页面脚本抛错");
  }
  return result.result?.value;
}

async function main() {
  const token = hostToken();
  if (!token) throw new Error("拿不到 host token（检查 YIQI_LAN_DATA_DIR）");

  // 接口层先验：/api/info 必须挡掉没有 host token 的请求
  const anon = await fetch(`${BASE}/api/info`);
  check("/api/info 挡住非主机", anon.status === 403, String(anon.status));
  const owner = await (await fetch(`${BASE}/api/info`, { headers: { "x-host-token": token } })).json();
  check("/api/info 主机能读", Number(owner?.port) === PORT, `${owner?.port} / ${owner?.version}`);
  check("/api/info 字段齐全", Boolean(owner?.dataDir) && Boolean(owner?.dbFile) && Number(owner?.uptimeSeconds) >= 0,
    `${owner?.dataDir}`);

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v28-edge-"));
  const edge = spawn(EDGE, [
    `--remote-debugging-port=${CDP}`,
    `--user-data-dir=${profile}`,
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--window-size=1440,900",
    "about:blank",
  ], { stdio: "ignore" });

  const errors = [];
  try {
    const target = await cdpTargets();
    const cdp = await connect(target.webSocketDebuggerUrl);
    const { send } = cdp;
    await send("Runtime.enable");
    await send("Page.enable");
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__yiqiTopError = null;
        window.addEventListener("error", (e) => {
          window.__yiqiTopError = (window.__yiqiTopError ? window.__yiqiTopError + " || " : "") +
            (e.message || "error") + " @" + (e.filename || "").split("/").pop() + ":" + e.lineno + ":" + e.colno;
        }, true);`,
    });
    cdp.onEvent((msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        errors.push(msg.params.exceptionDetails?.exception?.description || "unknown");
      }
    });

    await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
    await sleep(4000);

    const topError = await evaluate(send, `
      return { err: window.__yiqiTopError || null,
        bootError: (document.querySelector("#bootError")?.textContent || "").slice(0, 200) };
    `);
    if (topError?.err) console.log("页面顶层错误：", topError.err);
    if (topError?.bootError) console.log("bootError 面板：", topError.bootError);

    const boot = await evaluate(send, `
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 400));
      return {
        hasApi: Boolean(window.YiqiCinema),
        isHost: window.YiqiCinema?.isHost,
        navItems: [...document.querySelectorAll("#setupNav button")].map((b) => b.dataset.pane),
        panes: [...document.querySelectorAll("#setupPanes .set-pane")].map((p) => p.dataset.pane),
        scaleButtons: document.querySelectorAll("#setUiScale [data-scale]").length,
        keyRows: document.querySelectorAll("#keysTable .k-row").length,
        aboutRows: Boolean(document.querySelector("#aboutDataDir")),
      };
    `);
    check("影院版加载完成", boot?.hasApi === true);
    check("以播放主机身份打开", boot?.isHost === true);
    const wantPanes = ["room", "play", "lyric", "trans", "general", "keys", "window", "download", "about"];
    check("设置窗有 9 个分类", wantPanes.every((p) => boot?.navItems?.includes(p)), JSON.stringify(boot?.navItems));
    check("导航与分页一一对应", JSON.stringify(boot?.navItems) === JSON.stringify(boot?.panes),
      `${boot?.navItems?.length} vs ${boot?.panes?.length}`);

    // ── 通用页 ─────────────────────────────────────────────
    await evaluate(send, `
      document.querySelector('#setupNav [data-pane="general"]').click();
      await new Promise((r) => setTimeout(r, 300));
      return true;
    `);
    const general = await evaluate(send, `
      return {
        active: document.querySelector("#setupPanes .set-pane.on")?.dataset.pane,
        scaleButtons: document.querySelectorAll("#setUiScale [data-scale]").length,
        currentScale: document.querySelector("#setUiScale .on")?.dataset?.scale || "",
        autoRowHidden: document.querySelector("#rowAutoLaunch")?.classList.contains("hidden"),
        trayRowHidden: document.querySelector("#rowCloseTray")?.classList.contains("hidden"),
        groupHidden: document.querySelector("#groupLaunch")?.classList.contains("hidden"),
        note: document.querySelector("#setLaunchNote")?.textContent || "",
        hasElectron: Boolean(window.electronAPI),
      };
    `);
    check("切到『通用』页", general?.active === "general");
    check("缩放有五档且当前档高亮", general?.scaleButtons === 5 && general?.currentScale === "1",
      `${general?.scaleButtons} / ${general?.currentScale}`);
    // 浏览器里没有 electronAPI：整组「启动与关闭」必须收起来，别留空卡片或点了没反应的开关
    check("无桌面壳时整组隐藏启动与关闭", general?.hasElectron ? true : general?.groupHidden === true,
      JSON.stringify({ electron: general?.hasElectron, group: general?.groupHidden }));
    check("隐藏时不留空卡片", general?.hasElectron ? true : general?.groupHidden === true,
      JSON.stringify({ electron: general?.hasElectron, group: general?.groupHidden }));
    // 只是把整组藏起来，两个开关本身必须还在 DOM 里 —— 桌面版还要用
    check("桌面专属开关仍在 DOM 里", general?.autoRowHidden === false && general?.trayRowHidden === false,
      JSON.stringify({ auto: general?.autoRowHidden, tray: general?.trayRowHidden }));

    // 点 110%：浏览器降级走 CSS zoom，同时写 localStorage
    await evaluate(send, `
      document.querySelector('#setUiScale [data-scale="1.1"]').click();
      await new Promise((r) => setTimeout(r, 300));
      return true;
    `);
    const zoomed = await evaluate(send, `
      return {
        zoom: document.documentElement.style.zoom,
        current: document.querySelector("#setUiScale .on")?.dataset?.scale,
        stored: localStorage.getItem("yiqi-cinema-ui-scale"),
      };
    `);
    check("点 110% 立刻生效", zoomed?.zoom === "1.1" && zoomed?.current === "1.1", JSON.stringify(zoomed));
    check("缩放档位记住了", zoomed?.stored === "1.1", zoomed?.stored);
    // 复原，避免影响后面的点击坐标
    await evaluate(send, `
      document.querySelector('#setUiScale [data-scale="1"]').click();
      await new Promise((r) => setTimeout(r, 200));
      return true;
    `);

    // ── 快捷键页 ───────────────────────────────────────────
    await evaluate(send, `
      document.querySelector('#setupNav [data-pane="keys"]').click();
      await new Promise((r) => setTimeout(r, 300));
      return true;
    `);
    const keysPane = await evaluate(send, `
      const rows = [...document.querySelectorAll("#keysTable .k-row")];
      return {
        rows: rows.length,
        caps: rows.map((r) => r.querySelector(".k-caps")?.textContent?.trim() || ""),
        names: rows.map((r) => r.querySelector(".k-name span")?.textContent || ""),
        enabled: document.querySelector("#setHotkeys")?.checked,
        off: document.querySelector("#keysTable")?.classList.contains("is-off"),
      };
    `);
    check("快捷键表有 12 条", keysPane?.rows === 12, String(keysPane?.rows));
    check("每条都有键帽", (keysPane?.caps || []).every((c) => c.length > 0), JSON.stringify(keysPane?.caps?.slice(0, 4)));
    check("有 Ctrl 组合键", (keysPane?.caps || []).some((c) => c.includes("Ctrl")), JSON.stringify(keysPane?.caps));
    check("默认勾选启用", keysPane?.enabled === true && keysPane?.off === false);

    // 关掉设置窗再按键 —— 浮层开着时快捷键故意让路
    await evaluate(send, `window.YiqiCinema.closePanels(); return true;`);
    await sleep(400);
    const overlayClosed = await evaluate(send, `return document.body.classList.contains("has-overlay");`);
    check("设置窗关掉后无浮层遮挡", overlayClosed === false);

    // 音量 ↑：服务端音量必须 +5
    const volBefore = (await (await fetch(`${BASE}/api/state`)).json()).volume;
    await evaluate(send, `
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", code: "ArrowUp", bubbles: true }));
      return true;
    `);
    await sleep(900);
    const volAfter = (await (await fetch(`${BASE}/api/state`)).json()).volume;
    const expectVol = Math.min(100, volBefore + 5);
    check("↑ 键把主机音量加 5", volAfter === expectVol, `${volBefore} → ${volAfter}（期望 ${expectVol}）`);

    // M 切换播放模式
    const modeBefore = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    await evaluate(send, `
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", bubbles: true }));
      return true;
    `);
    await sleep(900);
    const modeAfter = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    check("M 键切换播放模式", Boolean(modeAfter) && modeAfter !== modeBefore, `${modeBefore} → ${modeAfter}`);

    // 输入框里打字不该触发（焦点在搜索框时按 M）
    await evaluate(send, `
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 350));
      document.querySelector("#searchInput").focus();
      return true;
    `);
    await sleep(200);
    const modeBeforeTyping = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    await evaluate(send, `
      document.querySelector("#searchInput").dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", bubbles: true }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", bubbles: true }));
      return true;
    `);
    await sleep(700);
    const modeAfterTyping = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    check("输入框里按 M 不切模式", modeAfterTyping === modeBeforeTyping, `${modeBeforeTyping} → ${modeAfterTyping}`);

    // 关掉快捷键开关后 M 应该彻底失效
    await evaluate(send, `
      window.YiqiCinema.closePanels?.();
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 350));
      document.querySelector('#setupNav [data-pane="keys"]').click();
      await new Promise((r) => setTimeout(r, 200));
      const box = document.querySelector("#setHotkeys");
      box.checked = false;
      box.dispatchEvent(new Event("change", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 150));
      return document.querySelector("#keysTable").classList.contains("is-off");
    `).then((off) => check("关掉开关后对照表变灰", off === true));

    await evaluate(send, `window.YiqiCinema.closePanels?.(); return true;`);
    await sleep(300);
    const modeBeforeOff = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    await evaluate(send, `
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "m", code: "KeyM", bubbles: true }));
      return true;
    `);
    await sleep(700);
    const modeAfterOff = (await (await fetch(`${BASE}/api/state`)).json()).playMode;
    check("关掉后 M 键不再生效", modeAfterOff === modeBeforeOff, `${modeBeforeOff} → ${modeAfterOff}`);
    // 恢复，别把开关状态留给下一轮
    await evaluate(send, `localStorage.setItem("yiqi-cinema-hotkeys", "1"); return true;`);

    // ── 关于页 ─────────────────────────────────────────────
    await evaluate(send, `
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 350));
      document.querySelector('#setupNav [data-pane="about"]').click();
      await new Promise((r) => setTimeout(r, 900));
      return true;
    `);
    const about = await evaluate(send, `
      const t = (id) => document.querySelector(id)?.textContent || "";
      return {
        active: document.querySelector("#setupPanes .set-pane.on")?.dataset.pane,
        build: t("#aboutBuild"),
        server: t("#aboutServer"),
        runtime: t("#aboutRuntime"),
        port: t("#aboutPort"),
        uptime: t("#aboutUptime"),
        dataDir: t("#aboutDataDir"),
        db: t("#aboutDb"),
        cache: t("#aboutCache"),
        sub: t("#aboutSub"),
        buttons: ["#btnAboutCopy", "#btnAboutDataDir", "#btnAboutRefresh"]
          .filter((sel) => !document.querySelector(sel)),
      };
    `);
    check("切到『关于』页", about?.active === "about");
    check("界面版本填上了", /^\d{8}-r\d+$/.test(about?.build || ""), about?.build);
    check("服务版本从 /api/info 来", /^\d{4}\./.test(about?.server || ""), about?.server);
    check("端口与服务端一致", Number(about?.port) === PORT, `${about?.port}`);
    // 别硬编码目录名：测试用 YIQI_LAN_DATA_DIR 指到哪就该认哪，只验「是个绝对路径」
    check("数据目录显示的是真路径",
      /^[A-Za-z]:[\\/]/.test(about?.dataDir || "") || (about?.dataDir || "").startsWith("/"),
      about?.dataDir);
    check("数据库路径填上了", /yiqi-lan\.sqlite$/.test(about?.db || ""), about?.db);
    check("缓存行不再混进数据库路径", !/sqlite/.test(about?.cache || ""), about?.cache);
    check("已运行时长可读", /秒|分|小时|天/.test(about?.uptime || ""), about?.uptime);
    check("三个按钮都在", (about?.buttons || []).length === 0, JSON.stringify(about?.buttons));

    check("页面没有 JS 异常", errors.length === 0, errors.slice(0, 2).join(" | "));
    cdp.close();
  } finally {
    try { edge.kill(); } catch { /* ignore */ }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

await main();
