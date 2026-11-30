// 探针：底栏歌词是否水平居中（普通行 / 逐字流光行 两种结构）
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3000);
const DATA = process.env.DATA_DIR || path.resolve("lan/data");
const TOKEN = fs.readFileSync(path.join(DATA, "host-token.txt"), "utf8").trim();
const OUT = path.resolve("logo-final/ui-shots");
fs.mkdirSync(OUT, { recursive: true });

const EDGE = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find((p) => fs.existsSync(p));
const port = 9900 + Math.floor(Math.random() * 90);
const profile = path.join(process.env.TEMP, "edge-lyr-" + Date.now());
const edge = spawn(EDGE, [
  `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
  "--headless=new", "--disable-gpu", "--no-first-run", "--hide-scrollbars", "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
try {
  let page;
  for (let i = 0; i < 60; i++) {
    try {
      const l = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = l.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
      if (page) break;
    } catch {}
    await sleep(200);
  }
  ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const wait = new Map();
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && wait.has(m.id)) { wait.get(m.id)(m.result || m); wait.delete(m.id); }
  };
  const send = (method, params = {}) => new Promise((res) => {
    const id = ++seq; wait.set(id, res);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Page.enable");
  await send("Runtime.enable");

  const url = `http://127.0.0.1:${PORT}/cinema.html?host=${TOKEN}&desktop=1`;
  await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url });
  // 等页面真的就绪：#lyricsView 出现且 body 有内容
  let ready = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    const r = await send("Runtime.evaluate", {
      expression: `JSON.stringify({href:location.href,ready:document.readyState,has:!!document.querySelector("#lyricsView")})`,
      returnByValue: true,
    });
    const v = JSON.parse(r.result?.value || "{}");
    if (v.has && v.ready === "complete") { ready = true; break; }
  }
  console.log("READY", ready);
  await sleep(1500);

  const probe = await send("Runtime.evaluate", {
    expression: `(() => {
      const view = document.querySelector("#lyricsView");
      const dock = document.querySelector("#lyricDock");
      const track = document.querySelector("#lyricsTrack");
      if (!view || !dock || !track) return { err: "missing nodes" };
      const dockR = dock.getBoundingClientRect();
      const res = { dock: [Math.round(dockR.left), Math.round(dockR.width)], cases: [] };

      const txtRect = (el) => {
        const r = document.createRange(); r.selectNodeContents(el);
        const b = r.getBoundingClientRect();
        return { left: b.left, right: b.right, width: b.width };
      };

      const buildPlain = (text, active) => {
        view.classList.remove("is-fluxing");
        track.className = "lyrics-track";
        track.innerHTML = '<div class="lyric-row' + (active ? ' is-active' : '') + '"><span class="lyric-line">' + text + '</span></div>';
        const line = track.querySelector(".lyric-line");
        const b = line.getBoundingClientRect();
        const t = txtRect(line);
        return { box: [b.left, b.width], ink: [t.left, t.width] };
      };

      const buildFlux = (text) => {
        view.classList.add("is-fluxing");
        track.className = "lyrics-track";
        const chars = [...text].map(c => '<span class="lyric-ch"><b>' + c + '</b><em>' + c + '</em><s>' + c + '</s></span>').join("");
        track.innerHTML = '<div class="lyric-row is-active"><span class="lyric-line is-flux"><span class="lyric-chars">' + chars + '</span></span></div>';
        const line = track.querySelector(".lyric-line");
        const wrap = track.querySelector(".lyric-chars");
        line.style.setProperty("--flux-size", "40px");
        line.style.setProperty("--flux-spacing", "0.12em");
        const b = line.getBoundingClientRect();
        const w = wrap.getBoundingClientRect();
        const t = txtRect(wrap);
        const cs = getComputedStyle(line);
        return { box: [b.left, b.width], wrap: [w.left, w.width], ink: [t.left, t.width], spacing: cs.letterSpacing };
      };

      const cases = [];
      for (const text of ["嗯", "你好", "可惜不是你", "我落泪情绪零碎 周杰伦"]) {
        const r = buildPlain(text, true);
        cases.push({ kind: "plain-active", text, ...r });
      }
      for (const text of ["嗯", "你好", "可惜不是你"]) {
        const r = buildFlux(text);
        cases.push({ kind: "flux", text, ...r });
      }
      res.cases = cases;
      res.dockCenter = Math.round(dockR.left + dockR.width / 2);
      return res;
    })()`,
    returnByValue: true,
  });
  console.log("PROBE", JSON.stringify(probe.result?.value, null, 1));

  const shotDock = async (name) => {
    const r = await send("Page.captureScreenshot", { format: "png", clip: { x: 0, y: 900 - 140, width: 1440, height: 140, scale: 1 } });
    fs.writeFileSync(path.join(OUT, name), Buffer.from(r.data, "base64"));
    console.log(name);
  };

  // 逐字流光 + 短句：看是否居中
  await send("Runtime.evaluate", {
    expression: `(() => {
      const view = document.querySelector("#lyricsView");
      const track = document.querySelector("#lyricsTrack");
      view.classList.add("is-fluxing");
      const chars = [..."可惜不是你"].map(c => '<span class="lyric-ch"><b>' + c + '</b><em>' + c + '</em><s>' + c + '</s></span>').join("");
      track.innerHTML = '<div class="lyric-row is-active"><span class="lyric-line is-flux"><span class="lyric-chars">' + chars + '</span></span></div>';
      const line = track.querySelector(".lyric-line");
      line.style.setProperty("--flux-size", "44px");
      line.style.setProperty("--flux-spacing", "0.12em");
    })()`,
    returnByValue: true,
  });
  await sleep(400);
  await shotDock("lyric-center-flux.png");

  // 无歌词版式：确认右边不再被双重让位挤窄
  await send("Runtime.evaluate", {
    expression: `(() => {
      const view = document.querySelector("#lyricsView"), track = document.querySelector("#lyricsTrack");
      view.classList.remove("is-fluxing"); view.classList.add("is-nosong");
      track.className = "lyrics-track is-nosong";
      const bars = [...Array(72)].map((_, i) => '<i style="height:' + (8 + Math.abs(Math.sin(i / 7)) * 22).toFixed(1) + 'px;opacity:.5"></i>').join("");
      track.innerHTML = '<div class="nosong-main"><div class="nosong-title">我落泪情绪零碎</div><div class="nosong-sub">周杰伦 ·《跨时代》 · 小明 点播</div></div>'
        + '<div class="nosong-wave">' + bars + '</div><div class="nosong-time">01:23</div>'
        + '<button class="nosong-find">找一下歌词</button><button class="nosong-find">上传歌词</button>';
    })()`,
    returnByValue: true,
  });
  await sleep(400);
  await shotDock("lyric-center-nosong.png");

  // 待机（空轨道）
  await send("Runtime.evaluate", {
    expression: `(() => {
      const view = document.querySelector("#lyricsView");
      view.classList.remove("is-fluxing"); view.classList.remove("is-nosong");
      document.querySelector("#lyricsTrack").innerHTML = "";
    })()`,
    returnByValue: true,
  });
  await sleep(300);
  await shotDock("lyric-center-idle.png");
} finally {
  try { ws?.close(); } catch {}
  edge.kill();
  await sleep(300);
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
