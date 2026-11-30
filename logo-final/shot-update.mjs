// 探针：更新提示弹窗长什么样（普通版 / 强制版）。
// 用 CDP 在页面里替换 /api/update 的返回，不改服务端；每次用新 profile，localStorage 是干净的。
// 用法：PORT=3458 node logo-final/shot-update.mjs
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const NOTES = [
  "### 这一版改了什么",
  "- 修了装完桌面出现两个快捷方式的问题",
  "- 队列支持右键「移到队首」",
  "- 逐字歌词在没有译文时会留白，不再重复底栏",
  "",
  "| 文件 | 说明 |",
  "|---|---|",
  "| setup.exe | 安装版 |",
  "",
  "<!-- force-update -->",
].join("\n");

async function shoot({ forced, file }) {
  const port = 9900 + Math.floor(Math.random() * 90);
  const profile = path.join(process.env.TEMP, "edge-upd-" + Date.now() + Math.floor(Math.random() * 1000));
  const edge = spawn(
    EDGE,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--hide-scrollbars",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let ws;
  try {
    let page;
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) break;
      } catch {}
      await sleep(200);
    }
    ws = new WebSocket(page.webSocketDebuggerUrl);
    let seq = 0;
    const wait = new Map();
    await new Promise((res, rej) => {
      ws.onopen = res;
      ws.onerror = rej;
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.id && wait.has(m.id)) {
        wait.get(m.id)(m.result || m);
        wait.delete(m.id);
      }
    };
    const send = (method, params = {}) =>
      new Promise((res) => {
        const id = ++seq;
        wait.set(id, res);
        ws.send(JSON.stringify({ id, method, params }));
      });

    await send("Page.enable");
    await send("Runtime.enable");

    const payload = {
      current: "0.1",
      latest: "0.2",
      hasUpdate: true,
      forced,
      url: "https://github.com/zerolzzz/yiqi-listen/releases",
      name: "一起听 v0.2",
      publishedAt: "2026-12-01T09:00:00Z",
      notes: NOTES,
      assets: [],
      source: "network",
    };
    // 在页面脚本执行前替换 fetch，只拦 /api/update
    await send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(() => {
        const body = ${JSON.stringify(JSON.stringify(payload))};
        const real = window.fetch.bind(window);
        window.fetch = (input, init) => {
          const url = typeof input === "string" ? input : (input && input.url) || "";
          if (url.indexOf("/api/update") !== -1) {
            return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "application/json" } }));
          }
          return real(input, init);
        };
      })();`,
    });

    await send("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/cinema.html?host=${TOKEN}&desktop=1` });

    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const r = await send("Runtime.evaluate", {
        expression: `JSON.stringify({ready:document.readyState,has:!!document.querySelector("#updLayer")})`,
        returnByValue: true,
      });
      const v = JSON.parse(r.result?.value || "{}");
      if (v.has && v.ready === "complete") break;
    }
    // 等启动 5 秒后的那次检查
    await sleep(7000);

    const state = await send("Runtime.evaluate", {
      expression: `JSON.stringify({
        open: !document.querySelector("#updLayer").classList.contains("hidden"),
        forced: document.querySelector("#updCard").classList.contains("is-forced"),
        title: document.querySelector("#updTitle").textContent,
        sub: document.querySelector("#updSub").textContent,
        notesLen: document.querySelector("#updNotes").textContent.length,
        ignoreHidden: document.querySelector("#updIgnore").hidden,
        laterHidden: document.querySelector("#updLater").hidden,
        pill: document.querySelector("#updatePill").hidden ? "(hidden)" : document.querySelector("#updatePillText").textContent,
      })`,
      returnByValue: true,
    });
    console.log(file, state.result?.value);

    const shot = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(path.join(OUT, file), Buffer.from(shot.data, "base64"));
    console.log("saved", path.join(OUT, file));
  } finally {
    try {
      ws?.close();
    } catch {}
    edge.kill();
    await sleep(300);
    try {
      fs.rmSync(profile, { recursive: true, force: true });
    } catch {}
  }
}

await shoot({ forced: false, file: "update-normal.png" });
await shoot({ forced: true, file: "update-forced.png" });
