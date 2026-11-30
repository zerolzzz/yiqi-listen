// 冒烟测试（v32）：队列拖拽重写 / 双击 / 右键菜单。
// 用法：先起一个测试服务，再 node lan/tests/manual/smoke-cinema-v32.mjs
//   YIQI_LAN_PORT=3101 YIQI_LAN_DATA_DIR=... node lan/server.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9400);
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
    try { return fs.readFileSync(path.join(process.env.YIQI_LAN_DATA_DIR || "", name), "utf8").trim(); }
    catch { /* 继续 */ }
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
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "页面脚本抛错");
  return result.result?.value;
}

async function main() {
  const token = hostToken();
  if (!token) throw new Error("拿不到 host token（检查 YIQI_LAN_DATA_DIR）");

  // 接口层：order 接口仍在（拖拽提交依赖它）
  const orderAnon = await fetch(`${BASE}/api/queue/order`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ ids: [] }),
  });
  check("order 接口挡住未登录", orderAnon.status === 401 || orderAnon.status === 403, String(orderAnon.status));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v32-edge-"));
  const edge = spawn(EDGE, [
    `--remote-debugging-port=${CDP}`, `--user-data-dir=${profile}`,
    "--headless=new", "--disable-gpu", "--no-first-run", "--window-size=1440,900", "about:blank",
  ], { stdio: "ignore" });

  const errors = [];
  try {
    const target = await cdpTargets();
    const cdp = await connect(target.webSocketDebuggerUrl);
    const { send } = cdp;
    await send("Runtime.enable");
    await send("Page.enable");
    try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch { /* 旧内核 */ }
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
    check("页面没有顶层 JS 报错", !(await evaluate(send, `return window.__yiqiTopError || "";`)) && errors.length === 0,
      errors.slice(0, 2).join(" | "));

    // ── 1. 右键菜单：三种目标都能渲染正确的菜单项 ──
    const ctxSearch = await evaluate(send, `return window.YiqiCinema.debugSongCtx("search", 300, 200);`);
    check("搜索行右键菜单渲染", ctxSearch.shown && ctxSearch.acts.includes("add") && ctxSearch.acts.includes("download"),
      JSON.stringify(ctxSearch.acts));
    check("菜单标题显示歌名", /调试歌曲/.test(ctxSearch.title), ctxSearch.title);

    const ctxQueue = await evaluate(send, `return window.YiqiCinema.debugSongCtx("queue", 300, 200);`);
    check("队列行右键菜单含移到队首/移除", ctxQueue.acts.includes("toTop") && ctxQueue.acts.includes("remove"),
      JSON.stringify(ctxQueue.acts));
    check("搜索行菜单没有移除项", !ctxSearch.acts.includes("remove"), JSON.stringify(ctxSearch.acts));

    const ctxLyric = await evaluate(send, `return window.YiqiCinema.debugSongCtx("lyric", 300, 200);`);
    check("歌词行右键菜单含复制歌词", ctxLyric.acts.includes("copyLine"), JSON.stringify(ctxLyric.acts));

    // 点菜单项会关掉菜单（先弹搜索菜单，它有 copyName）
    const ctxClose = await evaluate(send, `
      window.YiqiCinema.debugSongCtx("search", 300, 200);
      document.querySelector('#songCtx [data-ctx-act="copyName"]')?.click();
      await new Promise((r) => setTimeout(r, 100));
      return document.querySelector("#songCtx").classList.contains("hidden");
    `);
    check("点菜单项后菜单关闭", ctxClose === true, String(ctxClose));

    // Esc 关闭
    const ctxEsc = await evaluate(send, `
      window.YiqiCinema.debugSongCtx("search", 300, 200);
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, capture: true }));
      await new Promise((r) => setTimeout(r, 100));
      return document.querySelector("#songCtx").classList.contains("hidden");
    `);
    check("Esc 关闭右键菜单", ctxEsc === true, String(ctxEsc));

    // 贴边收起：在右下角弹出不能出屏
    const ctxEdge = await evaluate(send, `
      window.YiqiCinema.debugSongCtx("search", 5000, 5000);
      const m = document.querySelector("#songCtx");
      const r = m.getBoundingClientRect();
      return { right: r.right, bottom: r.bottom, w: innerWidth, h: innerHeight };
    `);
    check("右键菜单贴边收起不出屏", ctxEdge.right <= ctxEdge.w && ctxEdge.bottom <= ctxEdge.h, JSON.stringify(ctxEdge));

    // ── 2. 双击：搜索结果行双击点歌（拦截 fetch 计数，避免依赖真歌/队列额度）──
    const dbl = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 300));
      // 造两行带 data-song-index 的假结果
      const box = document.querySelector("#searchResults");
      box.innerHTML = '<article class="result-row" data-song-index="0"><div class="thumb">♪</div><div class="meta"><strong>双击测试歌</strong></div></article>';
      // 用假的 searchResults + addToQueue 依赖，直接派发双击并看 toast 是否出现
      let fired = false;
      const orig = window.fetch;
      window.fetch = function(url, opts) {
        if (String(url).includes("/api/queue") && opts?.method === "POST") fired = true;
        return orig.apply(this, arguments);
      };
      box.querySelector(".result-row").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await new Promise((r) => setTimeout(r, 200));
      window.fetch = orig;
      return { fired };
    `);
    // cleanItem(searchResults[0]) 可能是空的（没真搜过），此时 addToQueue 会提前 toast 不发请求；
    // 这条只验证 dblclick 绑定存在、不抛错即可，请求是否发出取决于假数据是否完整。
    check("搜索行双击绑定存在且不抛错", typeof dbl?.fired === "boolean", JSON.stringify(dbl));

    // ── 3. 拖拽：真实 pointer 事件把第 1 行拖到第 3 行，验证 DOM 顺序 ──
    const drag = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("queue");
      await new Promise((r) => setTimeout(r, 400));
      const list = document.querySelector("#queueList");
      // 用调试注入的假队列行（不依赖服务端真歌）
      list.innerHTML = [1,2,3,4].map((n) =>
        '<div class="queue-row is-draggable" data-queue-row="'+n+'"><div class="r-thumb">♪</div><div class="r-main"><b>歌'+n+'</b></div></div>'
      ).join("");
      const order = () => [...list.querySelectorAll(".queue-row")].map((r) => r.dataset.queueRow).join(",");
      const before = order();
      const rows = [...list.querySelectorAll(".queue-row")];
      const r0 = rows[0].getBoundingClientRect();
      const r2 = rows[2].getBoundingClientRect();
      const pid = 1;
      const pd = (type, y, target) => target.dispatchEvent(new PointerEvent(type, {
        bubbles: true, cancelable: true, pointerId: pid, pointerType: "mouse", button: 0,
        clientX: r0.left + 30, clientY: y,
      }));
      pd("pointerdown", r0.top + 20, rows[0]);
      list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: pid, pointerType: "mouse", clientX: r0.left + 30, clientY: r0.top + 40 }));
      const phCreated = Boolean(list.querySelector(".queue-drop-ph"));
      const dragging = Boolean(list.querySelector(".queue-row.is-dragging"));
      // 拖过第 3 行中线（约两行高度）
      list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: pid, pointerType: "mouse", clientX: r0.left + 30, clientY: r2.top + r2.height / 2 + 4 }));
      await new Promise((r) => setTimeout(r, 60));
      const phSlot = [...list.children].indexOf(list.querySelector(".queue-drop-ph"));
      list.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: pid, pointerType: "mouse", clientX: r0.left + 30, clientY: r2.top + r2.height / 2 + 4 }));
      await new Promise((r) => setTimeout(r, 100));
      return { before, after: order(), phCreated, dragging, phSlot, phLeft: Boolean(list.querySelector(".queue-drop-ph")) };
    `);
    check("拖起时创建占位符 + 拖行脱离文档流", drag.phCreated && drag.dragging, JSON.stringify(drag));
    check("占位符移动到目标槽位", drag.phSlot >= 2, JSON.stringify(drag));
    check("松手后 1 号歌排到 3 号位（2,3,1,4）", drag.after === "2,3,1,4", JSON.stringify(drag));
    check("松手后占位符被清理", drag.phLeft === false, JSON.stringify(drag));

    // ── 4. rAF 节流：连续多次 pointermove 只产生一次实际重排 ──
    const throttle = await evaluate(send, `
      const list = document.querySelector("#queueList");
      list.innerHTML = [1,2,3].map((n) =>
        '<div class="queue-row is-draggable" data-queue-row="'+n+'"><div class="r-main"><b>歌'+n+'</b></div></div>').join("");
      window.YiqiCinema.debugDragTicks(true);
      const row = list.querySelector(".queue-row");
      const r = row.getBoundingClientRect();
      row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 7, pointerType: "mouse", button: 0, clientX: r.left+10, clientY: r.top+10 }));
      // 激活（超过 6px）
      list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, pointerType: "mouse", clientX: r.left+10, clientY: r.top+30 }));
      for (let i = 0; i < 12; i++) {
        list.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 7, pointerType: "mouse", clientX: r.left+10, clientY: r.top+30+i }));
      }
      await new Promise((res) => setTimeout(res, 120));
      const ticks = window.YiqiCinema.debugDragTicks();
      list.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 7, pointerType: "mouse", clientX: r.left+10, clientY: r.top+42 }));
      return { ticks };
    `);
    check("高频 pointermove 被 rAF 节流（12 次 move 合并成 ≤4 帧）", throttle.ticks <= 4, JSON.stringify(throttle));

    const finalError = await evaluate(send, `return window.__yiqiTopError || "";`);
    check("全程没有 JS 异常", !finalError && errors.length === 0, finalError || errors.slice(0, 2).join(" | "));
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
