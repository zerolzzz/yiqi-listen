// 冒烟测试（v27）：播放模式 / 音量遥控 / 自建歌单。
// 用法：先起一个测试服务，再 node lan/tests/manual/smoke-cinema-v27.mjs
//   YIQI_LAN_PORT=3100 YIQI_LAN_DATA_DIR=... node lan/server.mjs
// 脚本会从服务日志读 host token，用无头 Edge 打开影院版逐项点击验证。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9343);
const EDGE = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0;
let fail = 0;
function check(name, ok, detail = "") {
  if (ok) { pass += 1; console.log(`PASS ${name}  ${detail}`); }
  else { fail += 1; console.log(`FAIL ${name}  ${detail}`); }
}

async function hostToken() {
  const state = await (await fetch(`${BASE}/api/state`)).json();
  if (state.roomName === undefined) throw new Error("服务没起来");
  // host token 在启动日志里；也可以直接读 data 目录的 token 文件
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
  const token = await hostToken();
  if (!token) throw new Error("拿不到 host token（检查 YIQI_LAN_DATA_DIR）");

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v27-edge-"));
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

    // 顶层错误会拦在 window.onerror，先把它捞出来 —— 否则只看到「YiqiCinema 未定义」
    const topError = await evaluate(send, `
      return {
        err: window.__yiqiTopError || null,
        bootError: (document.querySelector("#bootError")?.textContent || "").slice(0, 200),
      };
    `);
    if (topError?.err) console.log("页面顶层错误：", topError.err);
    if (topError?.bootError) console.log("bootError 面板：", topError.bootError);

    const boot = await evaluate(send, `
      return {
        hasApi: Boolean(window.YiqiCinema),
        isHost: window.YiqiCinema?.isHost,
        mode: window.YiqiCinema?.state?.playMode,
        volume: window.YiqiCinema?.state?.volume,
        buttons: {
          mode: Boolean(document.querySelector("#btnMode")),
          volume: Boolean(document.querySelector("#btnVolume")),
          volPop: Boolean(document.querySelector("#volPop")),
          modePane: Boolean(document.querySelector("#setPlayMode [data-mode]")),
          volSlider: Boolean(document.querySelector("#setVolume")),
          listsTab: Boolean(document.querySelector("#plazaTabLists")),
        },
      };
    `);
    check("影院版加载完成", boot?.hasApi === true, JSON.stringify(boot?.buttons));
    check("以播放主机身份打开", boot?.isHost === true);
    check("播放模式/音量控件都在", boot?.buttons?.mode && boot?.buttons?.volume && boot?.buttons?.modePane && boot?.buttons?.volSlider);
    check("收藏面板有「自建歌单」页签", boot?.buttons?.listsTab);

    // 1) 播放模式：点一下必须真的换一档（不假设当前是哪一档，服务端状态会被上一轮测试影响）
    const modeBefore = await evaluate(send, `return window.YiqiCinema?.state?.playMode;`);
    await evaluate(send, `document.querySelector("#btnMode").click(); return true;`);
    await sleep(900);
    const afterMode = await evaluate(send, `
      return {
        mode: window.YiqiCinema?.state?.playMode,
        icon: document.querySelector("#modeIcon")?.innerHTML?.length || 0,
        title: document.querySelector("#btnMode")?.title || "",
        pressed: document.querySelector("#setPlayMode .on")?.dataset?.mode || "",
      };
    `);
    check("点模式键切到下一档", Boolean(afterMode?.mode) && afterMode.mode !== modeBefore, `${modeBefore} → ${afterMode?.mode}`);
    check("模式图标跟着换", (afterMode?.icon || 0) > 40, `${afterMode?.icon}`);
    check("设置页四档同步高亮", afterMode?.pressed === afterMode?.mode, `${afterMode?.pressed} vs ${afterMode?.mode}`);

    // 2) 音量：拖到 42，服务端应该收到
    await evaluate(send, `
      const r = document.querySelector("#volRange");
      r.value = "42";
      r.dispatchEvent(new Event("input", { bubbles: true }));
      return true;
    `);
    await sleep(1200);
    const serverVolume = (await (await fetch(`${BASE}/api/state`)).json()).volume;
    const uiVolume = await evaluate(send, `
      return {
        label: document.querySelector("#volValue")?.textContent,
        fill: document.querySelector("#volRange")?.style.getPropertyValue("--fill"),
        setText: document.querySelector("#setVolumeText")?.textContent,
      };
    `);
    check("音量写回服务端", serverVolume === 42, String(serverVolume));
    check("音量气泡与设置页同步", uiVolume?.label === "42" && uiVolume?.setText === "42%", JSON.stringify(uiVolume));
    check("滑块有进度填充", uiVolume?.fill === "42%", uiVolume?.fill);

    // 3) 自建歌单：建一个、加一首、看卡片
    await evaluate(send, `
      window.YiqiCinema.openPanel("plaza");
      document.querySelector("#plazaTabLists").click();
      return true;
    `);
    await sleep(600);
    const hasForm = await evaluate(send, `return Boolean(document.querySelector("#newListForm"));`);
    check("自建歌单页有新建输入框", hasForm === true);

    await evaluate(send, `
      const input = document.querySelector("#newListName");
      input.value = "冒烟测试歌单";
      document.querySelector("#newListForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      return true;
    `);
    await sleep(1200);
    const afterCreate = await evaluate(send, `
      return {
        cards: document.querySelectorAll("#plazaBody [data-user-list]").length,
        tabText: document.querySelector("#plazaTabLists")?.textContent || "",
      };
    `);
    const snapshot = await (await fetch(`${BASE}/api/library`)).json();
    const listCount = Array.isArray(snapshot.lists) ? snapshot.lists.length : -1;
    check("新建后卡片数与服务端一致", afterCreate?.cards === listCount, `${afterCreate?.cards} vs ${listCount}`);
    check("页签上显示数量", new RegExp(`自建歌单 ${listCount}`).test(afterCreate?.tabText || ""), afterCreate?.tabText);
    check("服务端真的落库了", snapshot.lists?.some((l) => l.name === "冒烟测试歌单"), JSON.stringify(snapshot.lists?.map((l) => l.name)));

    // 4) 打开歌单详情：点哪张验哪张（列表按创建时间升序，第一张不一定是最新建的）
    const firstCard = await evaluate(send, `
      const card = document.querySelector("#plazaBody [data-user-list]");
      const name = card?.querySelector(".card-cap b")?.textContent || "";
      card?.click();
      return name;
    `);
    await sleep(700);
    const detail = await evaluate(send, `
      return {
        title: document.querySelector("#plTitle")?.textContent || "",
        rename: !document.querySelector("#plRename")?.classList.contains("hidden"),
        del: !document.querySelector("#plDelete")?.classList.contains("hidden"),
        favHidden: document.querySelector("#plFav")?.classList.contains("hidden"),
        sub: document.querySelector("#plSub")?.textContent || "",
      };
    `);
    check("详情页打开的是点中的那张", detail?.title === firstCard, `${firstCard} vs ${detail?.title}`);
    check("有重命名和删除按钮", detail?.rename === true && detail?.del === true, JSON.stringify(detail));
    check("自建歌单不显示「收藏歌单」", detail?.favHidden === true);
    check("副标题写明房间共用", /房间/.test(detail?.sub || ""), detail?.sub);

    check("页面没有 JS 异常", errors.length === 0, errors.slice(0, 2).join(" | "));
    cdp.close();
  } finally {
    try { edge.kill(); } catch { /* ignore */ }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

await main();
