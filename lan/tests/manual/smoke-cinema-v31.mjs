// 冒烟测试（v31）：歌词卷轴（无翻译时右缘降级）/ 无歌词底栏歌名流光版式 /
// 「找一下歌词」跨源搜词入口 / 歌词加载占位微光 / 纯音乐判定。
// 用法：YIQI_LAN_PORT=3101 YIQI_LAN_DATA_DIR=<临时目录> node lan/server.mjs 起服务，
//      再 YIQI_LAN_DATA_DIR=<同一目录> SMOKE_PORT=3101 node lan/tests/manual/smoke-cinema-v31.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3101);
const CDP = Number(process.env.SMOKE_CDP || 9387);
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

  const join = await (await fetch(`${BASE}/api/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId: "bbbb0000-0000-4000-8000-000000310001", nickname: `冒烟员${Date.now() % 100000}` }),
  })).json();
  check("普通用户能进房", Boolean(join?.token));
  const headers = { authorization: `Bearer ${join.token}`, "content-type": "application/json" };
  const smokeItem = { type: "music", title: "冒烟上传歌", artist: "不存在歌手", sourceKey: "kw", id: "smoke-custom-1" };

  // ── 接口层：/api/lyrics 的 forceSearch 参数要被接受（真没词也返回 200 空串） ──
  const noLyricRes = await fetch(`${BASE}/api/lyrics`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item: { type: "music", title: "冒烟无词歌", artist: "不存在歌手", sourceKey: "kw", id: "smoke-none-1" }, forceSearch: true }),
  });
  const noLyricBody = await noLyricRes.json();
  check("forceSearch 请求被接受", noLyricRes.status === 200 && typeof noLyricBody.lyric === "string",
    `status=${noLyricRes.status}`);

  // ── 接口层：自定义歌词上传 ──
  const noAuth = await fetch(`${BASE}/api/lyrics/custom`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item: smokeItem, lyric: "[00:01.00]x" }),
  });
  check("上传歌词未登录被拒", noAuth.status === 401, String(noAuth.status));

  const badRes = await fetch(`${BASE}/api/lyrics/custom`, {
    method: "POST",
    headers,
    body: JSON.stringify({ item: smokeItem, lyric: "就是一段纯文本\n没有时间轴\n" }),
  });
  const badBody = await badRes.json();
  check("纯文本（无时间轴）被拒", badRes.status === 400 && /时间轴/.test(badBody.error || ""),
    `${badRes.status} ${badBody.error || ""}`);

  const lrcText = "[00:01.00]第一句测试\n[00:04.00]第二句测试\n[00:08.00]第三句测试\n";
  const upRes = await fetch(`${BASE}/api/lyrics/custom`, {
    method: "POST",
    headers,
    body: JSON.stringify({ item: smokeItem, lyric: lrcText }),
  });
  const upBody = await upRes.json();
  check("标准 LRC 上传成功", upRes.status === 200 && upBody.ok === true, JSON.stringify(upBody));

  const after = await (await fetch(`${BASE}/api/lyrics`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item: smokeItem }),
  })).json();
  check("上传后歌词接口优先返回自定义词", /第一句测试/.test(after.lyric || ""), (after.lyric || "").slice(0, 40));

  const delRes = await fetch(`${BASE}/api/lyrics/custom`, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ item: smokeItem }),
  });
  check("删除自定义歌词成功", delRes.status === 200, String(delRes.status));
  const afterDel = await (await fetch(`${BASE}/api/lyrics`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item: smokeItem }),
  })).json();
  check("删除后回到无歌词", !(afterDel.lyric || "").trim(), "lyric 为空");

  // ── r79 · 搜索结果里挑的歌词：kind:"search" + origin 来源说明；/api/lyrics 回传 custom* 字段 ──
  const pickRes = await fetch(`${BASE}/api/lyrics/custom`, {
    method: "POST",
    headers,
    body: JSON.stringify({ item: smokeItem, lyric: lrcText, tlyric: "[00:01.00]trans one\n", kind: "search", origin: "网易云音乐 · 冒烟上传歌 - 不存在歌手" }),
  });
  const pickBody = await pickRes.json();
  check("搜索选用的歌词带来源保存",
    pickRes.status === 200 && pickBody.customKind === "search" && pickBody.customOrigin === "网易云音乐 · 冒烟上传歌 - 不存在歌手",
    JSON.stringify(pickBody));
  const picked = await (await fetch(`${BASE}/api/lyrics`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ item: smokeItem }),
  })).json();
  check("歌词接口回传 custom 来源字段",
    picked.custom === true && picked.customKind === "search"
      && picked.customOrigin === "网易云音乐 · 冒烟上传歌 - 不存在歌手" && /trans one/.test(picked.tlyric || ""),
    JSON.stringify({ custom: picked.custom, kind: picked.customKind, origin: picked.customOrigin }));
  await fetch(`${BASE}/api/lyrics/custom`, { method: "DELETE", headers, body: JSON.stringify({ item: smokeItem }) });
  const searchBad = await fetch(`${BASE}/api/lyrics/search`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  check("歌词搜索缺歌名返回 400", searchBad.status === 400, String(searchBad.status));

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v31-edge-"));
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
    try { await send("Emulation.setFocusEmulationEnabled", { enabled: true }); } catch { /* 旧内核不支持 */ }
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `window.__yiqiTopError = null;
        window.addEventListener("error", (e) => {
          if (!e.message && (e.target && (e.target.src || e.target.href))) return;
          window.__yiqiTopError = (window.__yiqiTopError ? window.__yiqiTopError + " || " : "") + (e.message || "error");
        }, true);`,
    });
    cdp.onEvent((msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        errors.push(msg.params.exceptionDetails?.exception?.description || "unknown");
      }
    });

    await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
    await sleep(4200);

    // ── 1. 无译文：竖轨直接留白（v31.2 卷轴降级已移除——底栏已有大字歌词，重复） ──
    const scroll = await evaluate(send, `
      window.YiqiCinema.debugFlux("the sky falls down tonight", 0, 1.2, false, "");
      await new Promise((r) => setTimeout(r, 500));
      const rail = document.querySelector("#transRail");
      return {
        isScroll: rail.classList.contains("is-scroll"),
        shown: rail.classList.contains("show"),
        transText: rail.querySelector(".trans-line").textContent,
      };
    `);
    check("无译文竖轨留白", !scroll.isScroll && !scroll.shown && !scroll.transText, JSON.stringify(scroll));

    // ── 1b. 竖轨寄语：种一条假寄语 → 无译文句的竖轨显示寄语（手写体模式） ──
    const rb = await evaluate(send, `
      return window.YiqiCinema.debugRailBlessing("月色落在琴键上，像一场没说完的话");
    `);
    check("竖轨寄语显示", rb.isBlessing && rb.shown && /月色落在琴键上/.test(rb.text), JSON.stringify(rb));
    // 该句带译文 → 译文优先，寄语让位
    const rbTrans = await evaluate(send, `
      window.YiqiCinema.debugFlux("la la la", 0, 1.2, false, "啦啦啦");
      await new Promise((r) => setTimeout(r, 500));
      const rail = document.querySelector("#transRail");
      return {
        mode: rail.classList.contains("is-blessing") ? "blessing" : "other",
        transText: rail.querySelector(".trans-line").textContent,
      };
    `);
    check("译文优先于寄语", rbTrans.mode !== "blessing" && rbTrans.transText === "啦啦啦", JSON.stringify(rbTrans));

    // ── 2. 该句带译文 → 自动切回译文轨 ──
    const trans = await evaluate(send, `
      window.YiqiCinema.debugFlux("la la la", 0, 1.2, false, "啦啦啦");
      await new Promise((r) => setTimeout(r, 500));
      const rail = document.querySelector("#transRail");
      return {
        isScroll: rail.classList.contains("is-scroll"),
        transText: rail.querySelector(".trans-line").textContent,
      };
    `);
    check("有译文自动切回译文轨", !trans.isScroll && trans.transText === "啦啦啦", JSON.stringify(trans));

    // ── 3. 无歌词底栏：歌名流光版式 ──
    const noSong = await evaluate(send, `
      return window.YiqiCinema.debugNoSong("深海之城", "陈绮贞", "阿雅", "沙发海");
    `);
    check("无歌词版式铺上", noSong.hasTrack && noSong.title === "深海之城", JSON.stringify(noSong));
    check("副行带歌手与点播人", /陈绮贞/.test(noSong.sub) && /阿雅 点播/.test(noSong.sub), noSong.sub);
    check("假波形有内容", noSong.bars > 40, String(noSong.bars));
    check("「找一下歌词」按钮存在", noSong.hasFind);

    // ── 4. 纯音乐判定：文案独立成行（v31.1），按钮保留（纯音乐也能上传歌词） ──
    const inst = await evaluate(send, `
      const r = window.YiqiCinema.debugNoSong("卡农 伴奏", "", "", "");
      r.hint = document.querySelector(".nosong-hint")?.textContent || "";
      r.motto = document.querySelector("#transRail .trans-line")?.textContent || "";
      r.railShown = document.querySelector("#transRail")?.classList.contains("show") || false;
      return r;
    `);
    check("纯音乐判定生效", /纯音乐/.test(inst.hint) && inst.hasFind, JSON.stringify(inst));
    check("纯音乐竖轨铭文", /纯音乐/.test(inst.motto) && inst.railShown, JSON.stringify({ motto: inst.motto, railShown: inst.railShown }));

    // ── 5. 找一下歌词（r79）：点击后打开搜索结果面板，并向 /api/lyrics/search 发请求 ──
    //   （不再自动用搜到的第一份词；结果面板里由用户挑，不直接等结果返回，避免依赖外网速度）
    const find = await evaluate(send, `
      window.YiqiCinema.debugNoSong("冒烟无词歌", "不存在歌手", "", "");
      const calls = [];
      const origFetch = window.fetch;
      window.fetch = function (url, options) {
        calls.push({ url: String(url), body: options && options.body ? String(options.body) : "" });
        return origFetch.apply(this, arguments);
      };
      const button = document.querySelector("#btnFindLyrics");
      if (!button) return { hasButton: false };
      button.click();
      await new Promise((r) => setTimeout(r, 600));
      const layer = document.querySelector("#lyricSearchLayer");
      const searchCalls = calls.filter((c) => c.url.includes("/api/lyrics/search"));
      let title = "";
      for (const c of searchCalls) {
        try { const b = JSON.parse(c.body); title = (b.item && b.item.title) || ""; } catch {}
      }
      return {
        hasButton: true,
        calls: searchCalls.length,
        title,
        layerShown: Boolean(layer && !layer.classList.contains("hidden")),
      };
    `);
    check("点击发出歌词搜索请求并打开结果面板",
      find.hasButton && find.calls >= 1 && find.title === "冒烟无词歌" && find.layerShown, JSON.stringify(find));
    await sleep(300);

    // ── 6. 歌词加载占位微光 ──
    const pending = await evaluate(send, `
      return window.YiqiCinema.debugPending();
    `);
    check("占位微光三根呼吸条", pending.bars === 3, JSON.stringify(pending));

    // ── 7. 页面无脚本异常 ──
    const topError = await evaluate(send, `return window.__yiqiTopError;`);
    check("页面无脚本异常", !topError && errors.length === 0,
      `${topError || ""} ${errors.join(" | ")}`.trim().slice(0, 200));
  } finally {
    try { edge.kill(); } catch {}
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
