// 冒烟测试（v29）：阻止休眠 / 搜索历史 / MediaSession / 下一首缓存列表。
// 用法：先起一个测试服务，再 node lan/tests/manual/smoke-cinema-v29.mjs
//   YIQI_LAN_PORT=3100 YIQI_LAN_DATA_DIR=... node lan/server.mjs
// 脚本从数据目录读 host token，用无头 Edge 打开影院版逐项验证。
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9356);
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

  // ── 接口层 ──
  const anonCache = await fetch(`${BASE}/api/cache/jobs`);
  check("/api/cache/jobs 挡住非主机", anonCache.status === 403, String(anonCache.status));
  const jobs = await (await fetch(`${BASE}/api/cache/jobs`, { headers: { "x-host-token": token } })).json();
  check("/api/cache/jobs 字段齐全",
    typeof jobs?.count === "number" && typeof jobs?.capBytes === "number" && Array.isArray(jobs?.recent),
    `count=${jobs?.count} cap=${jobs?.capBytes} recent=${jobs?.recent?.length}`);

  // 先塞一条搜索历史，页面打开后应该能看到
  await fetch(`${BASE}/api/search/history`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-host-token": token },
    body: JSON.stringify({ term: "冒烟测试专用词", platform: "tx" }),
  });
  const hist = await (await fetch(`${BASE}/api/search/history`, { headers: { "x-host-token": token } })).json();
  check("搜索历史能写能读", (hist?.items || []).some((e) => e.term === "冒烟测试专用词"),
    `${hist?.items?.length} 条`);

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v29-edge-"));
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
    // 无头模式下页面默认没有系统焦点，element.focus() 只改 activeElement、
    // 不派发 focus 事件 —— 不打开这个，所有 focus 相关的断言都会假失败。
    try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch { /* 旧内核不支持 */ }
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
    await sleep(4200);

    const topError = await evaluate(send, `return window.__yiqiTopError || "";`);
    check("页面没有顶层 JS 报错", !topError, topError);

    // ── 1. 阻止休眠 ──
    const keep = await evaluate(send, `
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 200));
      document.querySelector('#setupNav [data-pane="general"]').click();
      await new Promise((r) => setTimeout(r, 350));
      const box = document.querySelector("#setKeepAwake");
      const note = document.querySelector("#setKeepAwakeNote");
      return {
        exists: Boolean(box),
        checked: box ? box.checked : null,
        note: note ? note.textContent : "",
        stored: localStorage.getItem("yiqi-cinema-keep-awake"),
      };
    `);
    check("通用页有「阻止休眠」开关", keep?.exists === true);
    check("默认就是开的", keep?.checked === true, `stored=${keep?.stored}`);

    const toggled = await evaluate(send, `
      const box = document.querySelector("#setKeepAwake");
      box.checked = false;
      box.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 120));
      const off = localStorage.getItem("yiqi-cinema-keep-awake");
      box.checked = true;
      box.dispatchEvent(new Event("change"));
      await new Promise((r) => setTimeout(r, 120));
      return { off, on: localStorage.getItem("yiqi-cinema-keep-awake") };
    `);
    check("关掉后写入 0", toggled?.off === "0", toggled?.off);
    check("再打开写回 1", toggled?.on === "1", toggled?.on);
    check("浏览器里写明只能防息屏", /浏览器/.test(keep?.note || ""), (keep?.note || "").slice(0, 24));

    // ── 2. MediaSession ──
    const media = await evaluate(send, `
      const session = navigator.mediaSession;
      return {
        has: Boolean(session),
        hasMeta: typeof MediaMetadata === "function",
        hasPosition: Boolean(session && "setPositionState" in session),
        state: session ? session.playbackState : "",
      };
    `);
    check("浏览器支持 MediaSession", media?.has === true && media?.hasMeta === true);
    check("支持 setPositionState", media?.hasPosition === true);
    // 没在放歌时应该是 paused（renderState 会把状态推给系统）
    check("播放状态已同步给系统", media?.state === "paused" || media?.state === "playing", media?.state);

    // ── 3. 搜索历史下拉 ──
    const dropdown = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 400));
      const input = document.querySelector("#searchInput");
      input.value = "";
      input.focus();
      await new Promise((r) => setTimeout(r, 900));
      const box = document.querySelector("#searchHistory");
      const rows = [...box.querySelectorAll(".sh-row")].map((r) => r.dataset.term);
      return {
        visible: !box.classList.contains("hidden"),
        focused: document.activeElement === input,
        rows,
        hint: box.textContent.slice(0, 60),
      };
    `);
    check("聚焦搜索框后历史下拉出现", dropdown?.visible === true,
      `focused=${dropdown?.focused} hint=${JSON.stringify(dropdown?.hint)}`);
    check("下拉里有刚搜过的词", (dropdown?.rows || []).includes("冒烟测试专用词"),
      JSON.stringify(dropdown?.rows));

    const picked = await evaluate(send, `
      const row = [...document.querySelectorAll("#searchHistory .sh-row")]
        .find((r) => r.dataset.term === "冒烟测试专用词");
      if (!row) return { ok: false };
      row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 250));
      return {
        ok: true,
        value: document.querySelector("#searchInput").value,
        closed: document.querySelector("#searchHistory").classList.contains("hidden"),
      };
    `);
    check("点历史词能填进搜索框", picked?.value === "冒烟测试专用词", picked?.value);
    check("选完之后下拉收起", picked?.closed === true);

    // ── 4. 下一首缓存列表 ──
    const cache = await evaluate(send, `
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 200));
      document.querySelector('#setupNav [data-pane="download"]').click();
      await new Promise((r) => setTimeout(r, 800));
      return {
        summary: document.querySelector("#cacheSummary").textContent,
        hasClear: Boolean(document.querySelector("#btnClearCache")),
        hasRefresh: Boolean(document.querySelector("#btnRefreshCache")),
        activeHidden: document.querySelector("#cacheActiveRow").classList.contains("hidden"),
        recent: document.querySelector("#cacheRecent").children.length,
      };
    `);
    check("下载页显示缓存统计", /\d+ 首 · .+ \/ .+/.test(cache?.summary || ""), cache?.summary);
    check("有刷新和清空按钮", cache?.hasClear === true && cache?.hasRefresh === true);
    check("没有任务时隐藏进度行", cache?.activeHidden === true);

    const finalError = await evaluate(send, `return window.__yiqiTopError || "";`);
    check("全程没有 JS 异常", !finalError && errors.length === 0,
      finalError || errors.slice(0, 2).join(" | "));
  } finally {
    try { edge.kill(); } catch { /* 已经退了 */ }
  }

  console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("冒烟测试崩了：", error);
  process.exitCode = 1;
});
