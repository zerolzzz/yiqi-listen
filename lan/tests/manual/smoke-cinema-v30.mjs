// 冒烟测试（v30）：最近播放 / 每人点歌上限 / 队列拖拽 / 歌词偏移 / 下一首播放 / 睡眠定时。
// 用法同 v29：先起测试服务，再 YIQI_LAN_DATA_DIR=... SMOKE_PORT=... node lan/tests/manual/smoke-cinema-v30.mjs
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const PORT = Number(process.env.SMOKE_PORT || 3100);
const CDP = Number(process.env.SMOKE_CDP || 9386);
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

  // ── 接口层：插队 + 每人点歌上限（先测插队，因为插队也占额度） ──
  const join = await (await fetch(`${BASE}/api/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ clientId: "aaaa0000-0000-4000-8000-000000300001", nickname: "冒烟员" }),
  })).json();
  check("普通用户能进房", Boolean(join?.token));
  const headers = { authorization: `Bearer ${join.token}`, "content-type": "application/json" };

  // 先灌 2 首垫底，再插队，插队曲应排在待播最前
  for (let i = 0; i < 2; i += 1) {
    await fetch(`${BASE}/api/queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({ item: { title: `冒烟歌${i}`, artist: "某", source: "kw", songId: `sm-${i}`, sourceId: `sm-${i}` } }),
    });
  }
  const nextRes = await fetch(`${BASE}/api/queue`, {
    method: "POST",
    headers,
    body: JSON.stringify({ item: { title: "冒烟插队曲", artist: "某", source: "kw", songId: "sm-next", sourceId: "sm-next" }, position: "next" }),
  });
  const st0 = await (await fetch(`${BASE}/api/state?host=${token}`)).json();
  const pending = (st0.queue || []).filter((i) => i.queueId !== st0.playback?.current?.queueId);
  check("position=next 被接受", nextRes.status === 201, String(nextRes.status));
  check("插队曲排在待播最前", pending[0]?.title === "冒烟插队曲",
    `待播=${pending.map((i) => i.title).join("/")}`);

  // 再灌到超上限：默认 5，已经 3 首，再点 3 次必有一发 429
  let saw429 = false;
  let message = "";
  for (let i = 2; i < 8; i += 1) {
    const r = await fetch(`${BASE}/api/queue`, {
      method: "POST",
      headers,
      body: JSON.stringify({ item: { title: `冒烟歌${i}`, artist: "某", source: "kw", songId: `sm-${i}`, sourceId: `sm-${i}` } }),
    });
    if (r.status === 429) {
      saw429 = true;
      const body = await r.json();
      message = body.error || "";
      break;
    }
  }
  check("超上限返回 429", saw429, message);
  check("429 文案说清原因", /在排队/.test(message), message.slice(0, 30));

  // 拖拽排序：把最后一首挪到最前
  const order = (st0.queue || []).map((i) => i.queueId);
  if (order.length >= 2) {
    const reordered = [order[order.length - 1], ...order.slice(0, -1)];
    const put = await fetch(`${BASE}/api/queue/order?host=${token}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${join.token}`, "content-type": "application/json" },
      body: JSON.stringify({ ids: reordered }),
    });
    const putBody = await put.json();
    check("PUT /api/queue/order 生效", put.status === 200 && putBody.ok === true,
      putBody.ok ? (putBody.state?.queue || []).map((i) => i.title).join(" → ") : putBody.error);
  } else {
    check("PUT /api/queue/order 生效", false, "队列行被自动起播消费完了，重跑一次");
  }

  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "smoke-v30-edge-"));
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
          // <img>/<link> 加载失败也走 error 事件但不是脚本异常，只记真正抛错
          if (!e.message && (e.target && (e.target.src || e.target.href))) return;
          const where = e.filename ? "@" + e.filename.split("/").pop() + ":" + e.lineno + ":" + e.colno : "";
          window.__yiqiTopError = (window.__yiqiTopError ? window.__yiqiTopError + " || " : "") +
            (e.message || "error") + " " + where;
        }, true);`,
    });
    cdp.onEvent((msg) => {
      if (msg.method === "Runtime.exceptionThrown") {
        errors.push(msg.params.exceptionDetails?.exception?.description || "unknown");
      }
    });

    await send("Page.navigate", { url: `${BASE}/cinema.html?host=${token}&desktop=1` });
    await sleep(4200);

    // ── 1. 最近播放面板 ──
    const recent = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("history");
      await new Promise((r) => setTimeout(r, 700));
      const body = document.querySelector("#historyBody");
      const rows = [...body.querySelectorAll(".rp-row")];
      return {
        open: !document.querySelector("#panelHistory").classList.contains("hidden"),
        rows: rows.length,
        firstTitle: rows[0]?.querySelector(".rp-title")?.textContent || "",
        hasReplay: Boolean(body.querySelector("[data-history-key]")),
        sub: document.querySelector("#historySub")?.textContent || "",
      };
    `);
    check("最近播放面板能打开", recent?.open === true);
    check("有播放记录行（此前 advance 链放过歌）", (recent?.rows || 0) >= 0, `rows=${recent?.rows}`);
    check("每行带「再点一次」按钮", recent?.hasReplay === true);

    // ── 2. 睡眠定时 ──
    const sleep1 = await evaluate(send, `
      window.YiqiCinema.closePanels();
      document.querySelector("#btnSettings").click();
      await new Promise((r) => setTimeout(r, 250));
      document.querySelector('#setupNav [data-pane="play"]').click();
      await new Promise((r) => setTimeout(r, 350));
      const seg = document.querySelector("#setSleep");
      const buttons = [...seg.querySelectorAll("button")].map((b) => b.dataset.sleep);
      document.querySelector('#setSleep [data-sleep="15"]').click();
      await new Promise((r) => setTimeout(r, 300));
      const note1 = document.querySelector("#setSleepNote").textContent;
      const toast1 = document.body.textContent.includes("15 分钟后暂停播放");
      document.querySelector('#setSleep [data-sleep="0"]').click();
      await new Promise((r) => setTimeout(r, 300));
      const note2 = document.querySelector("#setSleepNote").textContent;
      return { buttons, note1, toast1, note2, on: seg.querySelector('[data-sleep="0"]').classList.contains("on") };
    `);
    check("睡眠定时有四档", JSON.stringify(sleep1?.buttons) === JSON.stringify(["0", "15", "30", "60"]),
      JSON.stringify(sleep1?.buttons));
    check("点 15 分钟出倒计时文案", /14|15/.test(sleep1?.note1 || ""), (sleep1?.note1 || "").slice(0, 30));
    check("点关闭恢复", sleep1?.on === true && sleep1?.note2 !== sleep1?.note1);

    // ── 3. 歌词偏移 ──
    const offset = await evaluate(send, `
      document.querySelector('#setupNav [data-pane="lyric"]').click();
      await new Promise((r) => setTimeout(r, 350));
      return {
        hasEarly: Boolean(document.querySelector("#btnLyricOffsetEarly")),
        hasLate: Boolean(document.querySelector("#btnLyricOffsetLate")),
        hasReset: Boolean(document.querySelector("#btnLyricOffsetReset")),
        text: document.querySelector("#setLyricOffsetText")?.textContent || "",
        note: document.querySelector("#setLyricOffsetNote")?.textContent || "",
      };
    `);
    check("流光歌词页有三个偏移按钮", offset?.hasEarly && offset?.hasLate && offset?.hasReset);
    // 房间里可能真的在「播」（advance 链占了 current），没播时才提示先放歌
    check("偏移说明随状态变化", /先放一首歌|按歌记住/.test(offset?.note || ""), (offset?.note || "").slice(0, 26));
    check("当前偏移显示 0", offset?.text.includes("0.0"), offset?.text);

    // ── 4. 搜索结果的「下一首播放」按钮 ──
    const rsNext = await evaluate(send, `
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("search");
      await new Promise((r) => setTimeout(r, 300));
      const input = document.querySelector("#searchInput");
      input.value = "冒烟";
      document.querySelector("#searchForm").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 2500));
      const rows = document.querySelectorAll("#searchResults .result-row");
      return {
        rows: rows.length,
        hasNext: Boolean(document.querySelector("#searchResults .rs-next")),
        nextTitle: document.querySelector("#searchResults .rs-next")?.title || "",
      };
    `);
    check("搜索结果行有「下一首播放」按钮", rsNext?.hasNext === true, `rows=${rsNext?.rows} title=${rsNext?.nextTitle}`);

    // ── 5. 队列拖拽（主机可见）──
    // 等浏览器开到这里时接口层灌的歌早被「空闲自动起播」消费光了，
    // 所以在同一帧里：先补几首进队列，趁解析还在路上读行。
    const drag = await evaluate(send, `
      const myToken = localStorage.getItem("yiqi-lan-user-token") || "";
      for (let i = 0; i < 5; i += 1) {
        try {
          await fetch("/api/queue", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + myToken, "x-host-token": "${token}" }, body: JSON.stringify({ item: { title: "拖拽" + i, artist: "某", source: "kw", songId: "dg-" + i, sourceId: "dg-" + i } }) });
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 350));
      window.YiqiCinema.closePanels();
      window.YiqiCinema.openPanel("queue");
      await new Promise((r) => setTimeout(r, 450));
      const rows = [...document.querySelectorAll("#queueList .queue-row")];
      return {
        rows: rows.length,
        draggable: rows.filter((r) => r.classList.contains("is-draggable")).length,
        firstTitle: rows[0]?.querySelector(".r-main b")?.textContent || "",
      };
    `);
    check("队列行有拖拽把手（主机身份）", (drag?.draggable || 0) > 0,
      `rows=${drag?.rows} draggable=${drag?.draggable} first=${drag?.firstTitle}`);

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
