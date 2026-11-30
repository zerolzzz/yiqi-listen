// 冒烟测试（v34）：歌单详情曲目右键菜单 / 双击点播并存入当前歌单 / 点按视觉反馈。
// 用法：先起测试服务，再 node lan/tests/manual/smoke-cinema-v34.mjs
//   YIQI_LAN_PORT=3101 YIQI_LAN_DATA_DIR=... node lan/server.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9430);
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

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v34-edge-"));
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

    // ── 1. 歌单详情曲目右键菜单：点播 + 下载 + 喜欢（「加入歌单」弹窗已删除）──
    // 先注入自建歌单上下文，菜单才会出「存入当前歌单」
    await evaluate(send, `
      window.YiqiCinema.debugSetDetail([{ type:"music", title:"调试歌曲", artist:"调试歌手", sourceKey:"wy", id:"dbg-1" }], true);
    `);
    const ctxDetail = await evaluate(send, `return window.YiqiCinema.debugSongCtx("detail", 300, 200);`);
    check("曲目右键菜单渲染", ctxDetail.shown && /调试歌曲/.test(ctxDetail.title), ctxDetail.title);
    check("曲目菜单含点播/下载/喜欢",
      ctxDetail.acts.includes("add")
      && ctxDetail.acts.includes("download") && ctxDetail.acts.includes("fav"),
      JSON.stringify(ctxDetail.acts));
    check("曲目菜单有「点播这首歌」文案", ctxDetail.labels.some((s) => /点播/.test(s)), JSON.stringify(ctxDetail.labels));
    check("曲目菜单不再有「加入我的歌单」弹窗入口", !ctxDetail.acts.includes("toList")
      && !ctxDetail.labels.some((s) => /加入我的歌单/.test(s)), JSON.stringify(ctxDetail.labels));
    check("自建歌单里曲目菜单含「存入当前歌单」", ctxDetail.acts.includes("toCurrent"), JSON.stringify(ctxDetail.acts));

    // ── 2. 点按视觉反馈：高亮 + 波纹 ──
    const tap = await evaluate(send, `
      // 造一行假曲目，验证高亮类挂上去、波纹浮层出现
      const body = document.querySelector("#plBody");
      body.innerHTML = '<div class="pl-detail"><div class="pd-row" data-detail-rank="0"><b>反馈测试歌</b></div></div>';
      const r = window.YiqiCinema.debugTapFeedback(0, 500, 400);
      return r;
    `);
    check("点按高亮类生效", tap.tapped === true, JSON.stringify(tap));
    check("波纹浮层出现", tap.ripples >= 1, JSON.stringify(tap));

    // 波纹 700ms 后自动清理（动画结束）
    const tapClean = await evaluate(send, `
      await new Promise((r) => setTimeout(r, 880));
      return {
        ripples: document.querySelectorAll(".tap-ripple").length,
        tapped: document.querySelector("#plBody .pd-row")?.classList.contains("is-tapped"),
      };
    `);
    check("波纹与高亮自动清理", tapClean.ripples === 0 && tapClean.tapped === false, JSON.stringify(tapClean));

    // ── 3. 双击曲目：只点播（不自动存歌单），拦截 fetch 断言 ──
    const dbl = await evaluate(send, `
      // 注入真曲目上下文（detailSongAt 从 playlistDetail.songs 取），并铺上 DOM 行
      const injected = window.YiqiCinema.debugSetDetail([
        { type:"music", title:"双击点播歌", artist:"双击歌手", sourceKey:"wy", id:"dbg-dbl-1" }
      ], true);
      const body = document.querySelector("#plBody");
      const calls = [];
      const orig = window.fetch;
      window.fetch = function(url, opts) {
        const u = String(url);
        if (opts?.method === "POST" && (u.includes("/api/queue") || u.includes("/api/library/lists/"))) {
          calls.push(u);
        }
        return orig.apply(this, arguments);
      };
      body.querySelector(".pd-row").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 400, clientY: 300 }));
      await new Promise((r) => setTimeout(r, 500));
      window.fetch = orig;
      return { calls, injected };
    `);
    check("双击曲目发出点播请求", dbl.calls.some((u) => u.includes("/api/queue")), JSON.stringify(dbl.calls));
    check("双击曲目不再自动存歌单", !dbl.calls.some((u) => u.includes("/api/library/lists/")),
      JSON.stringify(dbl.calls));
    check("双击曲目带出点按波纹", await evaluate(send, `return document.querySelectorAll(".tap-ripple").length >= 1;`), "");

    // ── 4. 搜索行双击也带波纹（整体风格一致）──
    const searchTap = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 200));
      const box = document.querySelector("#searchResults");
      box.innerHTML = '<article class="result-row" data-song-index="0"><div class="meta"><strong>搜索反馈歌</strong></div></article>';
      document.querySelectorAll(".tap-ripple").forEach((n) => n.remove());
      box.querySelector(".result-row").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 300, clientY: 250 }));
      await new Promise((r) => setTimeout(r, 100));
      return {
        tapped: box.querySelector(".result-row").classList.contains("is-tapped"),
        ripples: document.querySelectorAll(".tap-ripple").length,
      };
    `);
    check("搜索行双击有高亮+波纹", searchTap.tapped && searchTap.ripples >= 1, JSON.stringify(searchTap));

    // ── 4b. 加入歌单弹窗已彻底删除：DOM 里既无入口按钮，也弹不出选择器 ──
    const noPicker = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 200));
      return {
        rowListBtns: document.querySelectorAll('#searchResults [data-add-list]').length,
        pickers: document.querySelectorAll('.quit-layer .pick-card').length,
      };
    `);
    check("搜索结果已无「加入歌单」入口按钮", noPicker.rowListBtns === 0, JSON.stringify(noPicker));
    check("页面里不再有「加入歌单」选择器弹窗", noPicker.pickers === 0, JSON.stringify(noPicker));

    // ── 5. 菜单项点击：toCurrent 直接存入当前歌单，不弹选择器 ──
    const ctxAction = await evaluate(send, `
      window.YiqiCinema.debugSetDetail([{ type:"music", title:"存入测试歌", artist:"存入歌手", sourceKey:"wy", id:"dbg-store-1" }], true);
      window.YiqiCinema.debugSongCtx("detail", 300, 200);
      document.querySelector('#songCtx [data-ctx-act="toCurrent"]')?.click();
      await new Promise((r) => setTimeout(r, 200));
      return {
        menuHidden: document.querySelector("#songCtx").classList.contains("hidden"),
        pickerOpen: Boolean(document.querySelector(".quit-card.pick-card")),
      };
    `);
    check("「存入当前歌单」直接生效且不弹选择器", ctxAction.menuHidden && !ctxAction.pickerOpen, JSON.stringify(ctxAction));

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
