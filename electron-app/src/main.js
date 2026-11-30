"use strict";

/**
 * 一起听 · 桌面安装版主进程
 *
 * 职责：
 *  1. 单实例锁。
 *  2. 用自带 resources/runtime/node.exe 拉起零 npm 依赖的 LAN 后端
 *     （lan/server.mjs --no-open），用户机不预装 Node 也能装完即用。
 *  3. 轮询 GET /api/state 直到 200（20s 超时），读 host-token.txt。
 *  4. 开 BrowserWindow 加载 cinema.html?host=<token>&desktop=1。
 *  5. IPC + 模拟 WebView2 window.chrome.webview 桥接（协议见 windows-app/CINEMA.md）。
 *  6. 托盘；退出时先 POST /api/host/shutdown（带 x-host-token），再 kill 子进程。
 *
 * 已核实的服务端事实（lan/server.mjs）：
 *  - process.env: YIQI_LAN_DATA_DIR / YIQI_LAN_PORT / YIQI_LAN_BIND /
 *    YIQI_LAN_PUBLIC_URL / YIQI_DISABLE_AUTO_POPULAR。
 *  - YIQI_LAN_PORT 默认 3000，端口必须 1024..65535；server.on("error") 只打印
 *    「启动失败」并置 exitCode=1，**自身没有占用回退**，因此空闲端口由本文件探测。
 *  - hostTokenFile = path.join(dataDir, "host-token.txt")，首次启动自动生成。
 *  - POST /api/host/shutdown 需要 isHost：请求头 x-host-token 或 ?host=<token>。
 *  - GET /api/state 无需鉴权，可作探活。
 *  - node:sqlite 在 Node 22.5+ 可用；本机 v22.23.1 不加 flag 也能 import，
 *    但保留 --experimental-sqlite 以兼容 22.5~22.x 早期版本（仅一条无害警告）。
 */

const {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  nativeTheme,
  dialog,
  clipboard,
  shell,
  protocol,
  powerSaveBlocker,
} = require("electron");

// screen 模块在 app 'ready' 之前访问会抛
// "The 'screen' module can't be used before the app 'ready' event"（Electron 35）。
// 顶层只保留变量，真正的取值放到 whenReady 回调开头（见下方 screen = ...）。
let screen;
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");

const APP_TITLE = "一起听";

// 数据目录迁到 D 盘：默认 userData 在 C:\Users\<用户>\AppData\Roaming\一起听，
// C 盘空间紧张，把整套数据（数据库/字体/音频缓存/设置）迁到 D:\一起听数据。
// 必须在任何 app.getPath("userData") 调用之前 setPath（Electron 要求 ready 前设置）。
function resolveDataRoot() {
  const candidates = ["D:\\一起听数据", "D:\\一起听-Data"];
  for (const dir of candidates) {
    try {
      const drive = dir.slice(0, 2);
      if (fs.existsSync(drive)) { fs.mkdirSync(dir, { recursive: true }); return dir; }
    } catch {}
  }
  return "";
}

/**
 * 一次性把 1.6.x 的旧数据搬到新目录（2026-11-28）。
 *
 * 为什么必须搬：1.7.0 起 userData 从 %APPDATA%\一起听 改到 D:\一起听数据，
 * 但当时只做了 setPath、没搬文件。老用户升级后程序在新目录建了一个空库，
 * 表现是「收藏清零、自建歌单消失、管理员口令变回 admin、自定义字体没了」，
 * 而旧数据其实还完整躺在 C 盘 —— 用户根本不知道该去哪找。
 *
 * 只搬「不可再生」的四项：
 *   lan-data（sqlite：收藏/歌单/口令/历史）、cinema-ui-prefs.json、desktop-lyrics.json。
 * 不搬 Cache / GPUCache / edge-cinema 之类的可再生缓存（几百 MB，重装更快）。
 *
 * ⚠️ 不用 fs.cpSync：实测 Node 22.23.1 (Windows) 上，把目录 cpSync 到
 * **尚不存在**的目标路径会触发原生崩溃（exit 0xC0000409，连 try/catch 都拦不住）。
 * 这里改成「先建目录 + 逐项 copyFileSync」的稳妥写法。
 *
 * 幂等保证：搬完写 .migrated-from-appdata 标记。以后无论启动多少次都不会重复搬，
 * 也不会拿旧的 C 盘数据覆盖用户在新目录里后来的改动。
 */
function copyDirSafely(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDirSafely(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
    // 符号链接/设备文件一律跳过：用户数据里不该有，备份场景也不需要
  }
}

function migrateLegacyUserData(oldUserData, newRoot) {
  if (!oldUserData || !newRoot) return;
  const marker = path.join(newRoot, ".migrated-from-appdata");
  try {
    if (fs.existsSync(marker)) return;
    const legacyDb = path.join(oldUserData, "lan-data", "yiqi-lan.sqlite");
    if (!fs.existsSync(legacyDb)) return; // 全新安装 / 已经迁过：没东西可搬
    const targets = ["lan-data", "cinema-ui-prefs.json", "desktop-lyrics.json"];
    for (const name of targets) {
      const from = path.join(oldUserData, name);
      const to = path.join(newRoot, name);
      if (!fs.existsSync(from)) continue;
      // 新目录里已经有同名数据（用户在新版里先用过）就不覆盖，宁可少搬也不丢新数据
      if (fs.existsSync(to)) {
        // 备份到新根目录下、而不是与目标同级：同级会被下面的复制覆盖掉
        const backup = path.join(newRoot, `${name}.pre-migrate-${Date.now()}`);
        try { fs.renameSync(to, backup); } catch {}
      }
      const stat = fs.statSync(from);
      if (stat.isDirectory()) copyDirSafely(from, to);
      else fs.copyFileSync(from, to);
    }
    fs.writeFileSync(marker, new Date().toISOString(), "utf8");
    traceStartup("migrate", `已从 ${oldUserData} 迁入旧数据`);
  } catch (error) {
    // 迁移失败绝不能拦住启动：宁可让用户用新空库，也要能打开软件
    traceStartup("migrate", `迁移失败（继续启动）：${error.message}`);
  }
}

// getPath("userData") 必须在 setPath 之前取，否则拿到的已经是新目录
const _legacyUserData = (() => {
  try { return app.getPath("userData"); } catch { return ""; }
})();
const _dataRoot = resolveDataRoot();
if (_dataRoot) {
  try {
    app.setPath("userData", _dataRoot);
    migrateLegacyUserData(_legacyUserData, _dataRoot);
  } catch {}
}

const STARTUP_TIMEOUT_MS = 20000;
const POLL_INTERVAL_MS = 200;
const SHUTDOWN_WAIT_MS = 400; // server.mjs 延时 80ms 后 close + db.close + exit(0)
const SQLITE_FLAG = "--experimental-sqlite";
// 访客地址要稳定：优先固定端口 3000（与防火墙脚本一致），被占用才回退随机端口。
const DEFAULT_LAN_PORT = 3000;

let mainWindow = null;
let tray = null;
let lyricsWindow = null;
let trayLyricsItem = null;
let trayLockItem = null;
let trayMaterialItem = null;
let trayYieldItem = null;
/** 材质单选项的模板对象（Menu 的 submenu.items 要到 buildFromTemplate 之后才存在）。 */
let trayMaterialRadios = [];
let serverProcess = null;
let serverPort = 0;
let hostToken = "";
let dataDir = "";
let nodeExe = "";
let serverScript = "";
/** 后端连续崩溃重启的次数：成功稳定 30 秒后归零（见 spawnServer 内注释）。 */
let serverRestartCount = 0;
const MAX_SERVER_RESTARTS = 3;
let probeExe = "";
let isTopmost = false;
let lyricsVisible = false;
let shuttingDown = false;
/**
 * 「已经确认过退出」的闸门。
 * 只有用户亲手点窗口的 ✕（页面顶栏的 close 键 / Alt+F4）才走确认框；
 * 托盘「退出 一起听」、启动失败、系统注销关机这些程序化退出路径会先置位这里，
 * 免得程序自己想退出时还被自己的确认框挡住。
 */
let quitConfirmed = false;
/** 正在页面上等用户点确认（防止连点 ✕ 重复发询问）。 */
let quitPrompting = false;
/** 退出确认的单边兜底：页面 JS 卡死 / 回执丢失时 5s 后转原生确认框。 */
let quitFallbackTimer = null;
/** 「收进托盘」第一次生效时弹的气泡提示只弹一次，别每关一次窗就叮一下。 */
let trayHintShown = false;

/**
 * 阻止系统休眠的 blocker 句柄。
 * 一起听是「投屏放着不管」的场景：Windows 默认 15 分钟息屏、30 分钟睡眠，
 * 一睡音频断、SSE 断，手机和 TV 同时黑屏，用户会以为崩了。
 * 只在播放中持有，暂停/停止立刻释放 —— 常驻会白耗电，笔记本用户会骂。
 */
let keepAwakeBlocker = null;

/**
 * @param {boolean} on 是否要阻止休眠
 * @param {"app"|"display"} mode app=系统不睡但允许息屏，display=连屏幕都不关
 */
function setKeepAwake(on, mode) {
  const kind = mode === "display" ? "prevent-display-sleep" : "prevent-app-suspension";
  const release = () => {
    if (!keepAwakeBlocker) return;
    try { powerSaveBlocker.stop(keepAwakeBlocker.id); } catch { /* 已经被系统回收 */ }
    keepAwakeBlocker = null;
  };
  if (!on) {
    release();
    return { on: false, mode: "" };
  }
  // 同一档位重复调用不要反复 start/stop，否则每次 state 广播都抖一下电源策略。
  if (keepAwakeBlocker) {
    if (keepAwakeBlocker.mode === kind && powerSaveBlocker.isStarted(keepAwakeBlocker.id)) {
      return { on: true, mode: kind };
    }
    release();
  }
  const id = powerSaveBlocker.start(kind);
  keepAwakeBlocker = { id, mode: kind };
  return { on: powerSaveBlocker.isStarted(id), mode: kind };
}
/** 渲染进程崩溃自愈的退避计数，did-finish-load 时清零。 */
let reloadAttempts = 0;
let startupError = "";
let serverLog = [];

// --- 原生探针（全屏让位 / 亚克力材质）的运行时状态 ---
let probeProcess = null;
let probeBuffer = "";
let probePending = [];
let probeRestarts = 0;
let lyricsWatchdogTimer = null;
let probeAvailable = false;
let lyricsYielded = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 输出管道可能随时断掉：双击 exe 时 stdout 可能是 detached 句柄，用 shell/后台任务
 * 启动时管道会随父进程退出而关闭。Node 的流写入失败是**异步 emit 的 'error' 事件**，
 * 不是同步 throw —— 只在 write 外面 try/catch 抓不到 EPIPE，会直接崩掉主进程。
 * 所以这里挂一次性 error 监听把管道错误吞掉，并把 stdoutBroken 置位做短路。
 */
let stdoutBroken = false;

for (const stream of [process.stdout, process.stderr]) {
  if (!stream) continue;
  stream.on("error", () => {
    stdoutBroken = true;
  });
}

function pushLog(tag, buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
  for (const line of text.split(/\r?\n/)) {
    if (line.trim()) serverLog.push(`[${tag}] ${line}`);
  }
  if (serverLog.length > 200) serverLog = serverLog.slice(-200);
  if (stdoutBroken) return;
  try {
    process.stdout.write(text);
  } catch {
    stdoutBroken = true;
  }
}

/**
 * 启动日志：写到 userData/startup.log（每次启动覆盖）。
 * 「双击没反应」这类故障在用户机上没有任何窗口可看，只能靠这份文件定位。
 */
function traceStartup(tag, extra) {
  try {
    const file = path.join(app.getPath("userData"), "startup.log");
    const line = `${new Date().toISOString()} [${tag}]${extra ? " " + extra : ""}\n`;
    if (tag === "boot") fs.writeFileSync(file, line, "utf8");
    else fs.appendFileSync(file, line, "utf8");
  } catch {}
}

function appIcon() {
  const candidates = [
    path.join(__dirname, "..", "build", "icon.ico"),
    path.join(process.resourcesPath || "", "build", "icon.ico"),
  ];
  for (const file of candidates) {
    try {
      const image = nativeImage.createFromPath(file);
      if (!image.isEmpty()) return image;
    } catch {}
  }
  return nativeImage.createEmpty();
}

/** 打包后所有额外资源都在 process.resourcesPath；npm start 时回退到源码树。 */
function resolvePaths() {
  const packaged = app.isPackaged;
  const resourceRoot = packaged ? process.resourcesPath : app.getAppPath();
  nodeExe = path.join(resourceRoot, "runtime", "node.exe");
  serverScript = packaged
    ? path.join(resourceRoot, "lan", "server.mjs")
    : path.join(app.getAppPath(), "..", "lan", "server.mjs");
  dataDir = path.join(app.getPath("userData"), "lan-data");
  fs.mkdirSync(dataDir, { recursive: true });
  // 原生探针：源码树在 build/，打包后在 resources/build/。
  probeExe = path.join(resourceRoot, "build", "yiqi-window-probe.exe");
}

/* ---------- 歌词外观偏好 + 自定义字体 ----------
 *
 * 为什么不让网页自己存 localStorage：页面地址是 http://127.0.0.1:<随机端口>/，
 * 每次启动端口都会变，而 localStorage / IndexedDB 是按「协议+主机+端口」隔离的——
 * 换端口 = 换站点，用户调好的字号、字色、字体下次打开全没了。
 * 所以桌面版把偏好写进 userData 的 JSON，自定义字体文件也复制到 userData 下，
 * 再通过自定义协议 yiqi-font:// 提供给页面（页面拿不到 fs，只能读这一个目录）。
 */
const FLUX_FONT_SCHEME = "yiqi-font";
const FLUX_FONT_FAMILY = "YiqiFluxCustom";
const FLUX_FONT_BASENAME = "yiqi-flux-custom";
const FLUX_FONT_EXTS = ["ttf", "otf", "ttc", "woff", "woff2"];

function uiPrefsPath() {
  return path.join(app.getPath("userData"), "cinema-ui-prefs.json");
}
function fluxFontDir() {
  return path.join(app.getPath("userData"), "flux-fonts");
}

function readUiPrefs() {
  try {
    const raw = fs.readFileSync(uiPrefsPath(), "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeUiPrefs(next) {
  try {
    const file = uiPrefsPath();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), "utf8");
    return true;
  } catch (error) {
    pushLog("prefs", `写偏好失败：${error.message}`);
    return false;
  }
}

/** 当前自定义字体的状态（页面启动时问一次） */
function fluxFontInfo() {
  const prefs = readUiPrefs();
  const custom = prefs.customFont && typeof prefs.customFont === "object" ? prefs.customFont : null;
  if (!custom || !custom.file) return { ok: false };
  const dir = fluxFontDir();
  const target = path.join(dir, custom.file);
  if (!fs.existsSync(target)) return { ok: false };
  return {
    ok: true,
    name: String(custom.name || custom.file),
    family: FLUX_FONT_FAMILY,
    url: `${FLUX_FONT_SCHEME}://font/${encodeURIComponent(custom.file)}`,
    size: fs.statSync(target).size,
  };
}

function clearFluxFont() {
  const dir = fluxFontDir();
  try {
    for (const name of fs.readdirSync(dir)) {
      if (name.startsWith(FLUX_FONT_BASENAME)) fs.rmSync(path.join(dir, name), { force: true });
    }
  } catch {}
  const prefs = readUiPrefs();
  prefs.customFont = null;
  // 字体文件都没了，档位也一并落回「跟随界面」——否则下次启动会先读到
  // font:"custom" 再回落，白闪一下
  if (prefs.fluxStyle && prefs.fluxStyle.font === "custom") prefs.fluxStyle.font = "system";
  writeUiPrefs(prefs);
  return { ok: true };
}

/** 自定义协议：只允许读 flux-fonts 目录里的文件 */
function registerFluxFontProtocol() {
  protocol.handle(FLUX_FONT_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      const name = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
      const dir = fluxFontDir();
      const target = path.join(dir, path.basename(name));
      if (!target.startsWith(dir) || !fs.existsSync(target)) {
        return new Response("not found", { status: 404 });
      }
      const ext = path.extname(target).slice(1).toLowerCase();
      const type = ext === "woff"
        ? "font/woff"
        : ext === "woff2"
          ? "font/woff2"
          : ext === "ttc"
            ? "font/collection"
            : "font/ttf";
      const body = fs.readFileSync(target);
      return new Response(body, { status: 200, headers: { "content-type": type } });
    } catch (error) {
      return new Response(`error: ${error.message}`, { status: 500 });
    }
  });
}

/**
 * 优先占用固定端口 3000：防火墙脚本与文档都按 3000 配置，二维码地址也稳定。
 * 3000 被别的程序占用时回退到内核随机端口，并在启动日志里提示需重新放行防火墙。
 */
function findFreePort(preferred) {
  return new Promise((resolve, reject) => {
    const tryRandom = () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.on("error", reject);
      fallback.listen(0, "127.0.0.1", () => {
        const address = fallback.address();
        const port = address && typeof address === "object" ? address.port : 0;
        fallback.close(() => {
          if (port > 0) resolve(port);
          else reject(new Error("无法获取空闲端口"));
        });
      });
    };
    if (!preferred) return tryRandom();
    const probe = net.createServer();
    probe.unref();
    probe.on("error", tryRandom);
    probe.listen(preferred, "0.0.0.0", () => {
      probe.close(() => resolve(preferred));
    });
  });
}

function spawnServer(port) {
  const args = [SQLITE_FLAG, serverScript, "--no-open"];
  const env = {
    ...process.env,
    // 绑定所有网卡：手机/其他电脑扫二维码即可访问。管理接口、主机操作
    // 分别有 requireAdmin / isHost 鉴权，hostToken 不进二维码，访客拿不到主机权限。
    YIQI_LAN_BIND: "0.0.0.0",
    YIQI_LAN_PORT: String(port),
    YIQI_LAN_DATA_DIR: dataDir,
  };
  const child = spawn(nodeExe, args, {
    env,
    cwd: path.dirname(serverScript),
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => pushLog("server", chunk));
  child.stderr?.on("data", (chunk) => pushLog("server:err", chunk));
  child.on("error", (error) => {
    startupError = `node.exe 启动失败：${error.message}`;
    pushLog("spawn", `${startupError}\n`);
  });

  /**
   * 后端崩溃自愈（2026-11-28）。
   *
   * 之前的缺口：server.mjs 里任何一个未捕获异常（最典型的是读流打开失败——
   * 用户删了正在放的本地歌、清理工具删了 audio-cache）都会让 node.exe 直接退出。
   * 而壳层只监听了 probeProcess 的 exit，**没有监听 serverProcess**，
   * 结果是：窗口还在、音频停了、SSE 断了、手机端点歌全 404，
   * 用户看到的是「一起听突然不响应」，只能杀进程重开。
   *
   * 现在补上有界退避重启：
   *   - 主动停止（shuttingDown）不重启，避免退出流程打架；
   *   - 连续崩溃最多 3 次（间隔 800/1600/2400ms），成功稳定 30 秒后计数归零；
   *   - 超过次数弹原生错误框并写 startup.log —— 这时候确实需要人工介入。
   */
  child.on("exit", (code, signal) => {
    if (shuttingDown || child.__yiqiExpectedExit) return;
    pushLog("server", `后端异常退出 code=${code} signal=${signal || "-"}\n`);
    if (serverRestartCount >= MAX_SERVER_RESTARTS) {
      pushLog("server", `已连续重启 ${serverRestartCount} 次仍失败，停止自愈\n`);
      try {
        dialog.showErrorBox(
          "一起听 · 服务已停止",
          "后台音乐服务多次异常退出，已停止自动恢复。\n\n"
          + `请重新启动「一起听」。\n\n日志：${path.join(dataDir, "startup.log")}`,
        );
      } catch {}
      return;
    }
    serverRestartCount += 1;
    const delay = 800 * serverRestartCount;
    pushLog("server", `${delay}ms 后第 ${serverRestartCount}/${MAX_SERVER_RESTARTS} 次重启后端\n`);
    setTimeout(() => {
      if (shuttingDown || quitConfirmed) return;
      restartBackend().catch((error) => {
        pushLog("server", `重启失败：${error.message}\n`);
      });
    }, delay);
  });

  // 稳定运行 30 秒后把「连续崩溃」计数清零，避免偶发崩溃累积成误判
  setTimeout(() => {
    if (!child.__yiqiExpectedExit && serverProcess === child) serverRestartCount = 0;
  }, 30_000).unref?.();

  return child;
}

/**
 * 崩溃后原地重启后端，并把新的 host token 推给渲染进程。
 * 端口优先复用原来的（房间二维码/手机上已打开的页面都指着它），
 * 端口真被占了才换新端口。
 */
async function restartBackend() {
  if (shuttingDown || quitConfirmed) return;
  const old = serverProcess;
  if (old) {
    old.__yiqiExpectedExit = true;
    killChildNow(old);
  }
  serverProcess = null;
  const port = await findFreePort(serverPort || DEFAULT_LAN_PORT);
  serverPort = port;
  serverProcess = spawnServer(port);
  await waitForState(port, STARTUP_TIMEOUT_MS);
  const token = await readHostToken();
  if (token !== hostToken) {
    hostToken = token;
    // 渲染进程还拿着旧 token，推新的过去，页面自己会重新 establishHost
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("host:token-changed", { port, token });
    }
  }
  pushLog("server", `后端已恢复：http://127.0.0.1:${port}\n`);
}

function killChildNow(child) {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {}
  if (process.platform === "win32" && child.pid) {
    try {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        windowsHide: true,
        stdio: "ignore",
        timeout: 3000,
      });
    } catch {}
  }
}

async function waitForState(port, timeoutMs) {
  const url = `http://127.0.0.1:${port}/api/state`;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (startupError) throw new Error(startupError);
    if (serverProcess && serverProcess.exitCode !== null) {
      throw new Error(`LAN 服务提前退出（exitCode=${serverProcess.exitCode}）`);
    }
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (response.status === 200) return;
    } catch {
      // 还在启动 / sqlite 初始化中
    }
    await sleep(POLL_INTERVAL_MS);
  }
  throw new Error(`等待 GET /api/state 返回 200 超时（${timeoutMs}ms）`);
}

async function readHostToken() {
  const file = path.join(dataDir, "host-token.txt");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const token = fs.readFileSync(file, "utf8").trim();
      if (token) return token;
    } catch {}
    await sleep(100);
  }
  throw new Error(`未找到 host-token.txt：${file}`);
}

async function startBackend() {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const port = await findFreePort(DEFAULT_LAN_PORT);
    serverPort = port;
    startupError = "";
    if (port !== DEFAULT_LAN_PORT) {
      pushLog("boot", `端口 ${DEFAULT_LAN_PORT} 被占用，已回退到 ${port}；如手机连不上需重新放行防火墙\n`);
    }
    serverProcess = spawnServer(port);
    try {
      await waitForState(port, STARTUP_TIMEOUT_MS);
      hostToken = await readHostToken();
      pushLog("boot", `LAN 服务就绪：http://127.0.0.1:${port} （第 ${attempt} 次尝试）\n`);
      pushLog("boot", `已绑定 0.0.0.0，同网手机可扫码访问；地址以二维码为准\n`);
      return;
    } catch (error) {
      lastError = error;
      pushLog("boot", `第 ${attempt} 次启动失败：${error.message}\n`);
      killChildNow(serverProcess);
      serverProcess = null;
      await sleep(300);
    }
  }
  throw lastError || new Error("LAN 服务启动失败");
}

/** 先走服务端自带的优雅关闭，再兜底 kill。before-quit 与 window-all-closed 共用。 */
async function stopServer() {
  if (shuttingDown) return;
  shuttingDown = true;
  const child = serverProcess;
  serverProcess = null;
  if (!child || child.exitCode !== null) return;

  const url = `http://127.0.0.1:${serverPort}/api/host/shutdown?host=${encodeURIComponent(hostToken)}`;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "x-host-token": hostToken },
      signal: AbortSignal.timeout(2000),
    });
  } catch (error) {
    pushLog("shutdown", `POST /api/host/shutdown 未成功（将直接 kill）：${error.message}\n`);
  }
  await sleep(SHUTDOWN_WAIT_MS);
  killChildNow(child);
}

function cinemaUrl() {
  // wco=1：窗口标题栏由页面自己的顶栏承担（Window Controls Overlay），
  // 页面据此给右上角三个系统按钮留出 138px。浏览器 / WebView2 打开时没有这个参数，
  // 顶栏照旧铺满，不会被让位规则影响。
  return `http://127.0.0.1:${serverPort}/cinema.html?host=${encodeURIComponent(hostToken)}&desktop=1&wco=1`;
}

/* ============================================================
   原生探针（build/yiqi-window-probe.exe）
   ------------------------------------------------------------
   Electron 拿不到 GetForegroundWindow，也没法调
   SetWindowCompositionAttribute —— 「全屏让位」和「亚克力材质」
   两件事都得靠它。做成常驻子进程：stdin 一行命令、stdout 一行结果，
   比每次现拉一个短进程省掉 ~30ms 的进程启动开销（让位轮询 800ms
   一次，现拉进程会把 CPU 曲线拉成锯齿）。

   探针缺失/启动失败时整条链路静默降级：让位不生效、材质退回 CSS
   半透明板。歌词功能本身不依赖它。
   ============================================================ */

const PROBE_TIMEOUT_MS = 1500;
const PROBE_MAX_RESTARTS = 3;

function startProbe() {
  if (probeProcess) return true;
  if (!probeExe || !fs.existsSync(probeExe)) {
    pushLog("probe", `原生探针不存在（${probeExe || "未解析路径"}），全屏让位与亚克力材质将不可用\n`);
    probeAvailable = false;
    return false;
  }
  try {
    probeProcess = spawn(probeExe, [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  } catch (error) {
    pushLog("probe", `原生探针启动失败：${error.message}\n`);
    probeProcess = null;
    probeAvailable = false;
    return false;
  }

  probeAvailable = true;
  probeBuffer = "";

  probeProcess.stdout.setEncoding("utf8");
  probeProcess.stdout.on("data", (chunk) => {
    probeBuffer += chunk;
    let index = probeBuffer.indexOf("\n");
    while (index >= 0) {
      const line = probeBuffer.slice(0, index).trim();
      probeBuffer = probeBuffer.slice(index + 1);
      if (line) {
        // 探针恢复工作即清零：把「累计崩溃 3 次就永久失效」改成「连续崩溃保护」。
        probeRestarts = 0;
        const waiter = probePending.shift();
        if (waiter) {
          clearTimeout(waiter.timer);
          waiter.resolve(line);
        }
      }
      index = probeBuffer.indexOf("\n");
    }
  });

  probeProcess.stderr.setEncoding("utf8");
  probeProcess.stderr.on("data", (chunk) => {
    const text = String(chunk).trim();
    if (text) pushLog("probe", `${text}\n`);
  });

  probeProcess.on("error", (error) => {
    pushLog("probe", `原生探针异常：${error.message}\n`);
    probeAvailable = false;
  });

  probeProcess.on("exit", (code) => {
    probeProcess = null;
    probeAvailable = false;
    // 挂起的调用全部判失败，避免调用方永远等下去。
    for (const waiter of probePending.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve("");
    }
    if (shuttingDown) return;
    if (probeRestarts >= PROBE_MAX_RESTARTS) {
      pushLog("probe", `原生探针反复退出（code=${code}），不再重启\n`);
      return;
    }
    probeRestarts += 1;
    setTimeout(() => {
      if (!shuttingDown) startProbe();
    }, 1500 * probeRestarts);
  });

  return true;
}

/** 发一条命令给探针，等一行结果。超时/探针不可用都返回空串（调用方按「无数据」处理）。 */
function probeCall(command, timeoutMs = PROBE_TIMEOUT_MS) {
  if (!probeProcess || !probeAvailable || !probeProcess.stdin.writable) {
    return Promise.resolve("");
  }
  return new Promise((resolve) => {
    const waiter = { resolve, timer: null };
    waiter.timer = setTimeout(() => {
      const at = probePending.indexOf(waiter);
      if (at >= 0) probePending.splice(at, 1);
      resolve("");
    }, timeoutMs);
    probePending.push(waiter);
    try {
      probeProcess.stdin.write(`${command}\n`);
    } catch {
      clearTimeout(waiter.timer);
      const at = probePending.indexOf(waiter);
      if (at >= 0) probePending.splice(at, 1);
      resolve("");
    }
  });
}

function stopProbe() {
  probeAvailable = false;
  stopLyricsWatchdog();
  if (!probeProcess) return;
  const child = probeProcess;
  probeProcess = null;
  try {
    child.stdin.write("quit\n");
    child.stdin.end();
  } catch {}
  setTimeout(() => {
    try {
      if (child.exitCode === null) child.kill();
    } catch {}
  }, 300);
}

/** probe 的一行结果 → 结构化。字段是「前台窗口」与「它所在显示器」的物理像素矩形。 */
function parseProbeLine(line) {
  if (!line || !line.startsWith("F|")) return null;
  const parts = line.split("|");
  if (parts.length < 14) return null;
  const num = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  };
  return {
    hwnd: num(parts[1]),
    pid: num(parts[2]),
    className: parts[3] || "",
    rect: { left: num(parts[4]), top: num(parts[5]), right: num(parts[6]), bottom: num(parts[7]) },
    monitor: { left: num(parts[8]), top: num(parts[9]), right: num(parts[10]), bottom: num(parts[11]) },
    visible: num(parts[12]) === 1,
    zoomed: num(parts[13]) === 1,
  };
}

/** 窗口的 Win32 HWND（Electron 给的是 Buffer，x64 上是 8 字节小端）。 */
function nativeHandleOf(win) {
  if (!win || win.isDestroyed()) return 0;
  try {
    const buffer = win.getNativeWindowHandle();
    if (!buffer || buffer.length === 0) return 0;
    if (buffer.length >= 8) return Number(buffer.readBigUInt64LE(0));
    return buffer.readUInt32LE(0);
  } catch {
    return 0;
  }
}

/** 宿主 → 网页：window.chrome.webview 的 "message" 事件（JSON 字符串）。 */
function sendHostMessage(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("host:message", JSON.stringify(payload));
  }
}

/** maximize / unmaximize 事件转发：electronAPI.onWindowState 与 webview 桥各一份。 */
function broadcastWindowState() {
  const state = {
    maximized: Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()),
    topmost: isTopmost,
  };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("window-state", state);
  }
  sendHostMessage({ type: "window-state", ...state });
}

function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!shuttingDown && serverPort) createWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

/* ============================================================
   桌面歌词窗口
   ------------------------------------------------------------
   形态：独立 BrowserWindow，transparent + frame:false + alwaysOnTop +
   skipTaskbar，载入 lan/public/desktop-lyrics.html。页面自己画字，
   窗口只剩「一块可以透出桌面」的矩形。

   几个必须讲清楚的点：
   1. transparent:true 在 Windows 上不支持逐像素 alpha 命中测试 ——
      整窗都是可点区域，透明的地方也会吃掉鼠标。所以「锁定」= 调
      setIgnoreMouseEvents(true, {forward:true})，而不是靠 CSS。
   2. 位置存的是「归一化比例」而不是绝对坐标：换分辨率、换 DPI、
      换显示器都不会跑到屏幕外面去。
   3. 拖动/缩放由页面把指针位移发上来，主进程改窗口 bounds。
      Electron 没有「拖动透明窗口」的原生能力，页面里也没有标题栏。
   4. 关掉主窗口时歌词窗**继续留着**（用户要的「边听边看词」）。
      但这只壳的规格是「所有窗口关闭即停服务并退出」，所以歌词窗
      还在时必须挡住 window-all-closed，由托盘「退出」或关掉歌词窗
      来结束。见 shouldKeepRunning()。
   5. 全屏让位：前台窗口铺满整块显示器时把歌词窗降回普通层（而不是
      继续压在游戏/投屏上面）。判定靠原生探针拿物理像素矩形。
   6. 材质背景：Win10 上用 SetWindowCompositionAttribute 开亚克力，
      同时给窗口设圆角 region，否则圆角面板外面会露四个方角。
   ============================================================ */

const LYRIC_MIN_WIDTH = 420;
const LYRIC_MIN_HEIGHT = 150;
const LYRIC_DEFAULT_WIDTH = 980;
const LYRIC_DEFAULT_HEIGHT = 220;

/**
 * 材质档位。'none' 是纯透明（只有字），其余三档走原生合成：
 *  - 'blur'   老式高斯模糊，最轻，对深色桌面最稳
 *  - 'acrylic' 亚克力，带噪点与着色，Win10 1803+ 可用
 *  - 'solid'  不开合成，用 CSS 半透明板（探针不可用时的兜底观感）
 * 'solid' 与 'none' 都不需要探针，所以材质功能在没有探针时也不会全废。
 */
const LYRIC_MATERIALS = ["none", "blur", "acrylic", "solid"];
const LYRIC_MATERIAL_DEFAULT = "none";

let lyricsPrefs = {
  displayId: "",
  x: 0.5,
  y: 1,
  width: LYRIC_DEFAULT_WIDTH,
  height: LYRIC_DEFAULT_HEIGHT,
  locked: false,
  hasBackground: false,
  fontScale: 1,
  material: LYRIC_MATERIAL_DEFAULT,
  materialOpacity: 0.62,
  yieldToFullscreen: true,
};

let lyricsPrefsWritable = true;
let dragRemainder = { x: 0, y: 0 };
let resizeRemainder = { x: 0, y: 0 };
let lyricsMaterialTimer = null;

function lyricsPrefsFile() {
  return path.join(app.getPath("userData"), "desktop-lyrics.json");
}

/**
 * 读偏好。解析失败时把 lyricsPrefsWritable 置 false —— 宁可这次不保存，
 * 也不要用一份「默认值」把用户原来的文件覆盖掉（TaskbarLyrics 的
 * FloatingWindowPositionStore 就是这么保护用户的）。
 */
function loadLyricsPrefs() {
  const file = lyricsPrefsFile();
  try {
    if (!fs.existsSync(file)) return;
    const raw = fs.readFileSync(file, "utf8");
    const doc = JSON.parse(raw);
    if (!doc || typeof doc !== "object") return;
    const next = { ...lyricsPrefs };
    if (typeof doc.displayId === "string") next.displayId = doc.displayId;
    if (Number.isFinite(Number(doc.x))) next.x = Math.min(1, Math.max(0, Number(doc.x)));
    if (Number.isFinite(Number(doc.y))) next.y = Math.min(1, Math.max(0, Number(doc.y)));
    if (Number.isFinite(Number(doc.width))) next.width = Math.max(LYRIC_MIN_WIDTH, Number(doc.width));
    if (Number.isFinite(Number(doc.height))) next.height = Math.max(LYRIC_MIN_HEIGHT, Number(doc.height));
    if (typeof doc.locked === "boolean") next.locked = doc.locked;
    if (typeof doc.hasBackground === "boolean") next.hasBackground = doc.hasBackground;
    if (Number.isFinite(Number(doc.fontScale))) {
      next.fontScale = Math.min(1.9, Math.max(0.5, Number(doc.fontScale)));
    }
    // v2 字段。v1 文件里没有 material，靠 hasBackground 迁移一次：
    // 老用户开着「背景板」就给他 solid（CSS 半透明板），观感与旧版一致，
    // 而不是悄悄换成更花哨的亚克力。
    if (typeof doc.material === "string" && LYRIC_MATERIALS.includes(doc.material)) {
      next.material = doc.material;
    } else if (next.hasBackground) {
      next.material = "solid";
    }
    if (Number.isFinite(Number(doc.materialOpacity))) {
      next.materialOpacity = Math.min(0.92, Math.max(0.15, Number(doc.materialOpacity)));
    }
    if (typeof doc.yieldToFullscreen === "boolean") next.yieldToFullscreen = doc.yieldToFullscreen;
    lyricsPrefs = next;
  } catch (error) {
    lyricsPrefsWritable = false;
    pushLog("lyrics", `桌面歌词偏好读取失败（本次不写回，避免覆盖原文件）：${error.message}\n`);
  }
}

function saveLyricsPrefs() {
  if (!lyricsPrefsWritable) return;
  const file = lyricsPrefsFile();
  const tmp = `${file}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, ...lyricsPrefs }, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (error) {
    pushLog("lyrics", `桌面歌词偏好写入失败：${error.message}\n`);
  }
}

/**
 * 归一化比例 → 目标显示器工作区里的绝对 bounds。
 * 记住的是 displayId + 比例，所以换扩展屏顺序、改分辨率都不会把窗口
 * 丢到屏幕外；找不到原来的显示器（拔掉了）就退回主屏。
 */
function lyricsBoundsFromPrefs() {
  let display = null;
  if (lyricsPrefs.displayId) {
    display = screen.getAllDisplays().find((item) => String(item.id) === lyricsPrefs.displayId) || null;
  }
  if (!display) display = screen.getPrimaryDisplay();
  const { workArea } = display;
  const width = Math.max(LYRIC_MIN_WIDTH, Math.min(lyricsPrefs.width, workArea.width));
  const height = Math.max(LYRIC_MIN_HEIGHT, Math.min(lyricsPrefs.height, workArea.height));
  const spanX = Math.max(1, workArea.width - width);
  const spanY = Math.max(1, workArea.height - height);
  const x = workArea.x + Math.round(spanX * lyricsPrefs.x);
  const y = workArea.y + Math.round(spanY * lyricsPrefs.y);
  return { x, y, width, height };
}

/** 绝对 bounds → 归一化比例（夹在 0..1，窗口拖出屏幕也会被拉回来）。 */
function rememberLyricsBounds(bounds) {
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  const spanX = Math.max(1, area.width - bounds.width);
  const spanY = Math.max(1, area.height - bounds.height);
  lyricsPrefs.displayId = String(display.id);
  lyricsPrefs.x = Math.min(1, Math.max(0, (bounds.x - area.x) / spanX));
  lyricsPrefs.y = Math.min(1, Math.max(0, (bounds.y - area.y) / spanY));
  lyricsPrefs.width = bounds.width;
  lyricsPrefs.height = bounds.height;
  saveLyricsPrefs();
}

function lyricsPageUrl() {
  return `http://127.0.0.1:${serverPort}/desktop-lyrics.html`;
}

/* ---------- 材质背景 ---------- */

/**
 * 把 material / materialOpacity 换算成给探针的参数。
 * 「不透明度」对这个窗口是反的：设置里的 62% 指「背景有多实」，
 * 而 GradientColor 的 alpha 是「保留多少桌面内容」——所以 alpha 要反过来算，
 * 并且留一点下限，纯 0 会让亚克力完全消失（那就不如直接选「无」）。
 */
function materialArgs(material, opacity) {
  const solidity = Math.min(0.92, Math.max(0.15, Number(opacity) || 0.62));
  const alpha = Math.round((1 - solidity) * 255);
  // 着色：偏冷的深蓝黑，和一起听的深色主题（#121212 系）一致。
  return { state: material === "blur" ? 3 : 4, alpha, red: 14, green: 16, blue: 24 };
}

/** 恢复「无材质」：撤掉合成效果，同时撤销圆角 region。 */
async function clearLyricsMaterial(handle) {
  if (!handle) return;
  await probeCall(`clear|${handle}`);
  await probeCall(`region|${handle}|0|0|0`);
}

/**
 * 给歌词窗补 WS_POPUP 样式位。
 *
 * 这个问题只在真机上看得到：Electron 建出来的无边框透明窗，样式位里没有
 * WS_POPUP，Windows 就按「overlapped 顶层窗」对待，在客户区上方画一条
 * 约 25px 的非客户区标题条（浅灰底 + 窗口标题文字）。于是桌面歌词顶上
 * 永远挂着一条「桌面歌词」的灰条，压着歌词还挡视线。
 *
 * 标题设空、thickFrame 关掉都试过，去不掉 —— 因为问题不在 caption 位，
 * 而在缺 popup 位。补上 popup 位并让系统重算非客户区即可。探针里只加位
 * 不清位，避免动到 Electron 自己的命中测试。失败了也不影响别的功能。
 */
async function applyLyricsPopupStyle() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  const handle = nativeHandleOf(lyricsWindow);
  if (!handle) return;
  const result = await probeCall(`popup|${handle}`);
  if (result !== "OK") {
    pushLog("probe", `歌词窗 popup 样式设置失败：${result || "无响应"}\n`);
  }
}

/**
 * 应用材质。圆角 region 用**物理像素**算：Electron 的 bounds 是 DIP，
 * 必须乘 display.scaleFactor 之后交给 Win32，否则 125%/150% 缩放下
 * 圆角半径会明显偏小、面板边缘露出直角。
 */
async function applyLyricsMaterial() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  const handle = nativeHandleOf(lyricsWindow);
  if (!handle) return;

  const material = LYRIC_MATERIALS.includes(lyricsPrefs.material)
    ? lyricsPrefs.material
    : LYRIC_MATERIAL_DEFAULT;

  if (material === "none" || material === "solid") {
    await clearLyricsMaterial(handle);
    return;
  }

  const bounds = lyricsWindow.getBounds();
  const scale = Math.max(1, screen.getDisplayMatching(bounds).scaleFactor || 1);
  const pixelWidth = Math.round(bounds.width * scale);
  const pixelHeight = Math.round(bounds.height * scale);
  // 面板 CSS 圆角是 16px，圆角 region 要给到同样视觉量级。
  const radius = Math.round(16 * scale);

  const args = materialArgs(material, lyricsPrefs.materialOpacity);
  const result = await probeCall(`material|${handle}|${args.state}|${args.alpha}|${args.red}|${args.green}|${args.blue}`);
  if (result !== "OK") {
    pushLog("probe", `材质设置失败（${material}）：${result || "无响应"}\n`);
    return;
  }
  await probeCall(`region|${handle}|${pixelWidth}|${pixelHeight}|${radius}`);
}

/**
 * 切换材质档位：写偏好 → 落盘 → 应用到窗口 → 通知页面换 CSS 底色 → 同步托盘。
 * 页面侧只需要知道「当前是哪一档」，玻不玻璃由主进程管。
 */
function setLyricsMaterial(material) {
  const next = LYRIC_MATERIALS.includes(material) ? material : LYRIC_MATERIAL_DEFAULT;
  if (next === lyricsPrefs.material) return;
  lyricsPrefs.material = next;
  // hasBackground 是老字段（v1），页面用它来画 CSS 半透明板。
  // 只有 solid 档才该让页面自己画板子；blur / acrylic 是系统合成，
  // 页面再叠一层半透明底就变成「雾上加雾」，画面发灰。
  lyricsPrefs.hasBackground = next === "solid";
  saveLyricsPrefs();
  pushLyricsSettings();
  void applyLyricsMaterial();
  // 托盘子菜单是「模板数组」不是 Menu 实例（Menu 要到 buildFromTemplate 之后才有
  // .items），所以勾选状态要记在模板对象自己身上。这里遍历的就是那些模板对象。
  for (const radio of trayMaterialRadios) {
    radio.checked = radio.material === next;
  }
}

/* ---------- 全屏让位 ---------- */

const FULLSCREEN_TOLERANCE_PX = 2;
/** 这些类名是桌面/任务栏/输入法一类，即使铺满屏幕也不该让位。 */
const YIELD_IGNORED_CLASSES = [
  "Progman",
  "WorkerW",
  "Shell_TrayWnd",
  "Shell_SecondaryTrayWnd",
  "Windows.UI.Core.CoreWindow",
  "ApplicationManager_DesktopShellWindow",
];

/**
 * 判定前台窗口是否「真的整屏盖住」——四边都贴到显示器边界才算。
 * 只判断 zoomed 不够：某些播放器/游戏是无边框全屏，IsZoomed 返回 false
 * 但矩形确实铺满；反过来最大化的窗口在有多任务栏/贴靠布局时可能差几像素。
 * 两种都照顾：类名黑名单排除桌面，矩形四边带 2px 容差比较。
 */
function isFullscreenOnMonitor(sample) {
  if (!sample || !sample.visible) return false;
  if (YIELD_IGNORED_CLASSES.includes(sample.className)) return false;
  const { rect, monitor } = sample;
  const tol = FULLSCREEN_TOLERANCE_PX;
  return (
    rect.left <= monitor.left + tol &&
    rect.top <= monitor.top + tol &&
    rect.right >= monitor.right - tol &&
    rect.bottom >= monitor.bottom - tol
  );
}

/**
 * 探针的坐标是物理像素，Electron 的 bounds 是 DIP —— 两者必须换到同一
 * 坐标系再比，否则在缩放屏上「我的窗口在不在那块屏上」会判错。
 * 这里统一用「物理像素」比较：把歌词窗 bounds 乘 scaleFactor。
 */
function lyricsRectInPixels() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return null;
  const bounds = lyricsWindow.getBounds();
  const display = screen.getDisplayMatching(bounds);
  const scale = Math.max(1, display.scaleFactor || 1);
  return {
    left: Math.round(bounds.x * scale),
    top: Math.round(bounds.y * scale),
    right: Math.round((bounds.x + bounds.width) * scale),
    bottom: Math.round((bounds.y + bounds.height) * scale),
    monitorLeft: Math.round(display.bounds.x * scale),
    monitorTop: Math.round(display.bounds.y * scale),
    monitorRight: Math.round((display.bounds.x + display.bounds.width) * scale),
    monitorBottom: Math.round((display.bounds.y + display.bounds.height) * scale),
    display,
  };
}

/**
 * 让位判定 + 执行。
 *  - 不开「全屏让位」→ 恒置顶。
 *  - 前台窗口不是全屏 → 置顶（screen-saver 层）。
 *  - 前台窗口整屏盖住 → 降到普通层，不抢焦点，但仍然可见（不是隐藏）。
 *    这是 TaskbarLyrics 的 SmartTopmostPolicy 语义：全屏游戏/投屏时让开，
 *    不全屏就回来。
 */
async function refreshLyricsTopmost() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;

  let shouldYield = false;
  if (lyricsPrefs.yieldToFullscreen) {
    const line = await probeCall("probe");
    const sample = parseProbeLine(line);
    if (sample && sample.hwnd) {
      // 前台窗口是自己的话永远不让位，否则点一下歌词窗就把自己降下去。
      const mainHandle = nativeHandleOf(mainWindow);
      const selfHandle = nativeHandleOf(lyricsWindow);
      const isSelf = sample.hwnd === selfHandle || (mainHandle && sample.hwnd === mainHandle);
      shouldYield = !isSelf && isFullscreenOnMonitor(sample);
    }
  }

  if (shouldYield === lyricsYielded) return;
  lyricsYielded = shouldYield;
  if (shouldYield) {
    lyricsWindow.setAlwaysOnTop(false);
    // 降层后仍要保证「不抢焦点、不进任务栏」，只是不再盖住别的窗口。
    lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: false });
  } else {
    lyricsWindow.setAlwaysOnTop(true, "screen-saver");
    lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  // 把让位状态告诉页面：让位期间面板会淡一点，回到桌面前再恢复。
  pushLyricsSettings();
}

function startLyricsWatchdog() {
  if (lyricsWatchdogTimer) return;
  // 800ms 一轮：全屏切换是人手操作，超过 1 秒才让位观感就来不及了；
  // 再快就是在空转吃 CPU（探针每轮是一次 stdio 往返，几乎无成本，
  // 但 Electron 侧的 setAlwaysOnTop 是系统调用，没必要更密）。
  lyricsWatchdogTimer = setInterval(() => {
    void refreshLyricsTopmost();
  }, 800);
  void refreshLyricsTopmost();
}

function stopLyricsWatchdog() {
  if (lyricsWatchdogTimer) {
    clearInterval(lyricsWatchdogTimer);
    lyricsWatchdogTimer = null;
  }
  lyricsYielded = false;
}

function pushLyricsSettings() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  const payload = {
    type: "desklyrics-settings",
    settings: {
      locked: lyricsPrefs.locked,
      hasBackground: lyricsPrefs.hasBackground,
      fontScale: lyricsPrefs.fontScale,
      material: lyricsPrefs.material,
      materialOpacity: lyricsPrefs.materialOpacity,
      yieldToFullscreen: lyricsPrefs.yieldToFullscreen,
      yielded: lyricsYielded,
      probeAvailable,
    },
  };
  lyricsWindow.webContents.send("host:message", JSON.stringify(payload));
}

function applyLyricsInputPolicy() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  // 锁定 = 鼠标穿透。forward:true 让 Windows 仍把移动事件转给下层窗口，
  // 悬停效果不会「卡住」；代价是这一窗彻底不吃点击。
  lyricsWindow.setIgnoreMouseEvents(Boolean(lyricsPrefs.locked), { forward: true });
  if (trayLockItem) trayLockItem.checked = Boolean(lyricsPrefs.locked);
}

function createLyricsWindow() {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) return lyricsWindow;

  const bounds = lyricsBoundsFromPrefs();
  lyricsWindow = new BrowserWindow({
    ...bounds,
    minWidth: LYRIC_MIN_WIDTH,
    minHeight: LYRIC_MIN_HEIGHT,
    // 空标题：桌面歌词是纯字窗口，任何时候都不该有一行「桌面歌词」字样。
    // 之前这里写的是 "一起听 · 桌面歌词"，只要有任何一层外壳（DWM 边框、
    // 系统的窗口预览、某些屏幕录制/截图工具的合成）去读窗口标题并画出来，
    // 就会在顶部多出一条带标题的浅色横条 —— 用户看到的就是这个。
    title: "",
    show: false,
    frame: false,
    // thickFrame 默认是 true：无边框窗口仍会用 WS_THICKFRAME 来换取「可拖拽
    // 改大小 + DWM 阴影」。代价是 Windows 会把它当带边框的窗口对待，在
    // 透明窗口顶部画一条非客户区（标题条）。我们的缩放完全由页面右下角的
    // resize-grip 走 IPC 调 setBounds 完成，不需要系统厚边框，关掉更干净。
    thickFrame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: true,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // 不让歌词窗抢焦点，否则打字/游戏时焦点会被夺走。
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false, // 窗口不可见时也照常走 rAF，否则歌词会停更
    },
  });

  // "screen-saver" 层级才能压住正常窗口；默认的 "normal" 会被某些
  // 置顶窗口盖住。这一层也不抢任务栏，符合桌面歌词的预期。
  lyricsWindow.setAlwaysOnTop(true, "screen-saver");
  lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  lyricsWindow.once("ready-to-show", () => {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    lyricsWindow.showInactive(); // 不激活，不抢焦点
    // 补 WS_POPUP： Electron 的无边框透明窗实测只带
    // WS_VISIBLE|WS_CLIPSIBLINGS，没有 WS_POPUP。缺了这个位，Windows 会
    // 把它当 overlapped 顶层窗，在客户区顶上画一条 ~25px 的非客户区标题
    // 条（浅灰、带窗口标题），标题设成空串、thickFrame 关掉都去不掉。
    // 加上位再 SWP_FRAMECHANGED 让系统重算非客户区，那条才消失。
    // 必须等窗口有 HWND 才有效，所以放在 ready-to-show。
    void applyLyricsPopupStyle();
    applyLyricsInputPolicy();
    pushLyricsSettings();
    // 材质要在窗口真正有了 HWND 之后才能设；设一次就够，
    // 但窗口尺寸变了圆角 region 得重算，所以 resize 里也要调。
    void applyLyricsMaterial();
    startLyricsWatchdog();
  });

  // 缩放/拖动结束后圆角 region 的物理像素尺寸变了，必须重设，
  // 否则拉大窗口后右下角会露出直角。防抖 120ms，避免拖动过程中
  // 每个 setBounds 都往探针塞一条命令。
  lyricsWindow.on("resize", () => {
    if (lyricsMaterialTimer) clearTimeout(lyricsMaterialTimer);
    lyricsMaterialTimer = setTimeout(() => {
      lyricsMaterialTimer = null;
      void applyLyricsMaterial();
    }, 120);
  });

  // 歌词窗渲染进程崩溃时重建：不能让「歌词突然消失且托盘看不出异常」。
  let lyricsReloadAttempts = 0;
  lyricsWindow.webContents.on("render-process-gone", (_event, details) => {
    if (shuttingDown || quitConfirmed) return;
    const reason = details && details.reason ? details.reason : "unknown";
    pushLog("crash", `lyrics render-process-gone reason=${reason}\n`);
    if ((reason === "crashed" || reason === "oom") && lyricsReloadAttempts < 1) {
      lyricsReloadAttempts += 1;
      setTimeout(() => {
        if (shuttingDown || !lyricsVisible) return;
        if (lyricsWindow && !lyricsWindow.isDestroyed()) {
          try { lyricsWindow.reload(); } catch {}
        } else {
          createLyricsWindow();
          pushLyricsSettings();
        }
      }, 800);
    } else {
      closeLyricsWindow();
      lyricsVisible = false;
      sendHostMessage({ type: "lyrics-state", visible: false });
      if (trayLyricsItem) trayLyricsItem.checked = false;
      dialog.showErrorBox(APP_TITLE, "桌面歌词窗口已停止响应并关闭，请从托盘重新打开。");
    }
  });
  lyricsWindow.on("closed", () => {
    lyricsWindow = null;
    stopLyricsWatchdog();
    if (lyricsMaterialTimer) {
      clearTimeout(lyricsMaterialTimer);
      lyricsMaterialTimer = null;
    }
    if (lyricsVisible) {
      lyricsVisible = false;
      sendHostMessage({ type: "lyrics-state", visible: false });
      if (trayLyricsItem) trayLyricsItem.checked = false;
    }
  });

  lyricsWindow.loadURL(lyricsPageUrl());
  return lyricsWindow;
}

function closeLyricsWindow() {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) lyricsWindow.destroy();
  lyricsWindow = null;
}

/**
 * 「所有窗口都关了」要不要继续活着。
 * 桌面歌词窗还开着就继续 —— 用户关主窗通常是想让播放器缩起来只听歌，
 * 这时候把服务和进程一起收掉，歌词窗会跟着消失，音乐也断了。
 * 歌词窗一关（或托盘退出）就正常收尾。
 */
function shouldKeepRunning() {
  return Boolean(lyricsWindow && !lyricsWindow.isDestroyed());
}

/** 唯一的开关入口：show / hide / toggle 都走这里，UI 状态只在这里改。 */
function setLyricsVisible(visible) {
  const next = Boolean(visible);
  if (next) {
    createLyricsWindow();
    lyricsVisible = true;
  } else {
    closeLyricsWindow();
    lyricsVisible = false;
  }
  sendHostMessage({ type: "lyrics-state", visible: lyricsVisible });
  if (trayLyricsItem) trayLyricsItem.checked = lyricsVisible;
  return lyricsVisible;
}

/**
 * 把窗口限制在所在显示器的工作区内。
 *
 * 为什么要这条：用户把歌词窗拖到屏幕最下方、或者拖得比屏幕还宽时，
 * 窗口有一部分落在工作区外面 —— 那部分被任务栏/屏幕边缘裁掉，看起来
 * 就是「歌词一半没了」。这里在每次移动/缩放后把 bounds 夹回工作区，
 * 保证整块歌词永远完整可见。
 */
function clampLyricsBounds(bounds) {
  const display = screen.getDisplayMatching(bounds);
  const area = display.workArea;
  const width = Math.min(Math.max(LYRIC_MIN_WIDTH, bounds.width), area.width);
  const height = Math.min(Math.max(LYRIC_MIN_HEIGHT, bounds.height), area.height);
  const maxX = area.x + Math.max(0, area.width - width);
  const maxY = area.y + Math.max(0, area.height - height);
  const x = Math.min(Math.max(area.x, bounds.x), maxX);
  const y = Math.min(Math.max(area.y, bounds.y), maxY);
  return { x, y, width, height };
}

/** 页面拖动：把指针位移换成窗口 bounds，同时保留小数余量避免累积漂移。 */
function moveLyricsBy(dx, dy) {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  dragRemainder.x += Number(dx) || 0;
  dragRemainder.y += Number(dy) || 0;
  const stepX = Math.trunc(dragRemainder.x);
  const stepY = Math.trunc(dragRemainder.y);
  if (!stepX && !stepY) return;
  dragRemainder.x -= stepX;
  dragRemainder.y -= stepY;
  const bounds = lyricsWindow.getBounds();
  lyricsWindow.setBounds(clampLyricsBounds({ ...bounds, x: bounds.x + stepX, y: bounds.y + stepY }));
}

function resizeLyricsBy(dx, dy) {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  resizeRemainder.x += Number(dx) || 0;
  resizeRemainder.y += Number(dy) || 0;
  const stepX = Math.trunc(resizeRemainder.x);
  const stepY = Math.trunc(resizeRemainder.y);
  if (!stepX && !stepY) return;
  resizeRemainder.x -= stepX;
  resizeRemainder.y -= stepY;
  const bounds = lyricsWindow.getBounds();
  lyricsWindow.setBounds(
    clampLyricsBounds({
      ...bounds,
      width: Math.max(LYRIC_MIN_WIDTH, bounds.width + stepX),
      height: Math.max(LYRIC_MIN_HEIGHT, bounds.height + stepY),
    })
  );
}

function resetLyricsRemainders() {
  dragRemainder = { x: 0, y: 0 };
  resizeRemainder = { x: 0, y: 0 };
}

/** 桌面歌词页面发上来的私有协议（与 cinema.js 的 hostPost 共用同一通道）。 */
function handleLyricsHostPost(message) {
  switch (message.action) {
    case "drag-begin":
    case "resize-begin":
      resetLyricsRemainders();
      break;
    case "drag-move":
      moveLyricsBy(message.dx, message.dy);
      break;
    case "resize-move":
      resizeLyricsBy(message.dx, message.dy);
      break;
    case "drag-end":
    case "resize-end":
      resetLyricsRemainders();
      if (lyricsWindow && !lyricsWindow.isDestroyed()) rememberLyricsBounds(lyricsWindow.getBounds());
      break;
    case "lock":
      lyricsPrefs.locked = Boolean(message.value);
      applyLyricsInputPolicy();
      saveLyricsPrefs();
      break;
    case "font-scale":
      if (Number.isFinite(Number(message.value))) {
        lyricsPrefs.fontScale = Math.min(1.9, Math.max(0.5, Number(message.value)));
        saveLyricsPrefs();
      }
      break;
    case "background":
      lyricsPrefs.hasBackground = Boolean(message.value);
      saveLyricsPrefs();
      break;
    // 页面右键菜单/设置里换材质。'solid' 之外的三档要靠原生合成，
    // 探针不可用时会自动退化成「无」，不会留下一个点不动的菜单项。
    case "material":
      setLyricsMaterial(String(message.value || ""));
      break;
    case "material-opacity":
      if (Number.isFinite(Number(message.value))) {
        lyricsPrefs.materialOpacity = Math.min(0.92, Math.max(0.15, Number(message.value)));
        saveLyricsPrefs();
        void applyLyricsMaterial();
        pushLyricsSettings();
      }
      break;
    case "yield-fullscreen":
      lyricsPrefs.yieldToFullscreen = Boolean(message.value);
      saveLyricsPrefs();
      if (trayYieldItem) trayYieldItem.checked = lyricsPrefs.yieldToFullscreen;
      pushLyricsSettings();
      void refreshLyricsTopmost();
      break;
    case "hide":
      setLyricsVisible(false);
      break;
    case "unlock":
      lyricsPrefs.locked = false;
      applyLyricsInputPolicy();
      saveLyricsPrefs();
      pushLyricsSettings();
      break;
    case "open-main":
      showMainWindow();
      break;
    case "ready":
      pushLyricsSettings();
      applyLyricsInputPolicy();
      break;
    default:
      break;
  }
}

function createWindow() {
  const icon = appIcon();
  // 视觉：产品是深色优先（见 .impeccable.md）。Windows 10/11 的系统标题栏会跟随
  // 应用主题，若系统是浅色模式，深色界面顶上会压一条浅色标题栏，一眼就是「网页套壳」。
  // 这里把 Electron 侧的原生配色钉成深色，让系统标题栏和页面同色。
  nativeTheme.themeSource = "dark";
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: APP_TITLE,
    icon,
    autoHideMenuBar: true,
    show: false,
    // 真·原生标题栏：窗口不带系统标题栏（frame:false），顶部 56px 完全交给页面
    // 自己的顶栏 —— 拖拽区、右上角三个窗口键都由页面画（cinema.css 的 html.wco）。
    // 不用 titleBarStyle:"hidden" + titleBarOverlay：Windows 10 上它会在系统自己的
    // 浅色标题带上画按钮，颜色和高度都被系统主题吃掉，深色界面顶上永远压一条白的。
    // frame:false 仍保留 thickFrame 的窗口边框命中区，所以拖动缩放不受影响。
    frame: false,
    // 窗口底色与页面 --bg 一致，避免 ready-to-show 之前闪一帧白屏
    backgroundColor: "#121212",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // preload 只用 contextBridge/ipcRenderer/webFrame，均在 sandbox 允许子集内
      webSecurity: true,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  /**
   * 退出确认：点一下 ✕ 就把整个软件关掉太伤人（服务一起停、房间直接散）。
   * 拦在 close 事件上，把「要不要退」这件事交给页面自绘的毛玻璃浮层
   * （cinema.html #quitOverlay）—— 原生 MessageBox 灰扑扑一块，跟界面完全两张皮。
   * 页面回 quit:approve 才真退；页面崩了 / 还没加载完，则退回系统原生框兜底。
   */
  // 原生确认框：页面回执丢失 / 页面已崩时的唯一兜底。抽成函数供 close 与超时共用。
  function nativeQuitConfirm() {
    let choice = 0;
    try {
      choice = dialog.showMessageBoxSync(mainWindow, {
        type: "question",
        buttons: ["取消", "退出 一起听"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        title: "退出 一起听",
        message: "确定要退出「一起听」吗？",
        detail: "退出后本机的点歌房服务会一起停止，房间里的其他人会断开连接。",
      });
    } catch {
      // 弹不出原生框（窗口已销毁等）就按「取消」处理：宁可不退，也不能误退。
      return;
    }
    if (choice !== 1) {
      traceStartup("quit", "退出确认：取消");
      return;
    }
    traceStartup("quit", "退出确认：退出 一起听");
    quitConfirmed = true;
    app.quit();
  }

  mainWindow.on("close", (event) => {
    if (quitConfirmed || shuttingDown) return;
    event.preventDefault();
    clearTimeout(quitFallbackTimer);
    // 「通用 → 关闭窗口时」选了「收进托盘」：直接藏起来，不弹退出确认。
    // 前提是托盘真的建出来了，否则藏掉窗口就再也找不回来（任务管理器才能救），
    // 所以 tray 为空时一律退回原来的确认流程。
    if (tray && readUiPrefs().closeAction === "tray") {
      quitPrompting = false;
      mainWindow.hide();
      traceStartup("quit", "关闭窗口：收进托盘");
      if (!trayHintShown) {
        trayHintShown = true;
        try {
          tray.displayBalloon({
            title: APP_TITLE,
            content: "还在后台放歌。点托盘图标可以把窗口叫回来，右键菜单里能退出。",
          });
        } catch {}
      }
      return;
    }
    const contents = mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents : null;
    const pageAlive = contents && !contents.isDestroyed() && !contents.isCrashed();
    if (pageAlive) {
      // 连点两下 ✕ 不要叠两轮询问：一次会话只发一次请求。
      if (!quitPrompting) {
        quitPrompting = true;
        contents.send("quit:confirm-request");
        // 单边兜底：页面 JS 卡死 / 浮层没渲染 / 回执在导航时序里丢失时，
        // 不能让 quitPrompting 永久为 true（否则连点 ✕ 全被吞掉，只能强杀）。
        quitFallbackTimer = setTimeout(() => {
          quitFallbackTimer = null;
          if (!quitPrompting || quitConfirmed || shuttingDown) return;
          quitPrompting = false;
          traceStartup("quit", "页面确认超时，改用原生确认框");
          nativeQuitConfirm();
        }, 5000);
      }
      return;
    }
    nativeQuitConfirm();
  });

  mainWindow.on("maximize", broadcastWindowState);
  mainWindow.on("unmaximize", broadcastWindowState);
  mainWindow.on("closed", () => {
    mainWindow = null;
    // 主窗口关掉后歌词窗**继续留着**（用户要的「边听边看词」）。
    // 代价是「所有窗口关闭即停服务并退出」这条规格作废了：只要歌词窗还在，
    // window-all-closed 就不会触发，服务与进程都活着。收尾改由两条路负责 ——
    // 托盘「退出 一起听」，或者关掉歌词窗之后 window-all-closed 自然触发。
    // 见 shouldKeepRunning()。
    if (lyricsVisible && lyricsWindow && !lyricsWindow.isDestroyed()) {
      // 主窗没了，歌词窗是唯一的交互入口了，别让它处在穿透状态，
      // 否则用户既点不到歌词窗、也点不到主窗，只能靠托盘。
      if (lyricsPrefs.locked) {
        lyricsPrefs.locked = false;
        applyLyricsInputPolicy();
        saveLyricsPrefs();
        pushLyricsSettings();
      }
    }
  });
  // 渲染进程崩溃 / OOM 自愈：窗口灰白、音频和 SSE 全断，用户只能强杀，
  // 而强杀又会留下 node.exe 孤儿。最多退避重载 2 次，仍失败再提示重启。
  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    if (quitConfirmed || shuttingDown) return;
    const reason = details && details.reason ? details.reason : "unknown";
    pushLog("crash", `render-process-gone reason=${reason} exitCode=${details && details.exitCode}\n`);
    if ((reason === "crashed" || reason === "oom") && reloadAttempts < 2) {
      reloadAttempts += 1;
      const delay = 800 * reloadAttempts;
      setTimeout(() => {
        if (!mainWindow || mainWindow.isDestroyed() || shuttingDown) return;
        pushLog("crash", `正在重载页面（第 ${reloadAttempts} 次）\n`);
        mainWindow.reload();
      }, delay);
    } else {
      dialog.showErrorBox(APP_TITLE, "页面已停止响应，请重启应用。若反复出现请查看 userData/startup.log。");
    }
  });
  mainWindow.webContents.on("unresponsive", () => pushLog("crash", "页面无响应\n"));

  mainWindow.webContents.on("did-finish-load", () => {
    reloadAttempts = 0;
    sendHostMessage({ type: "hello", desktop: true, classic: false });
    broadcastWindowState();
    sendHostMessage({ type: "lyrics-state", visible: lyricsVisible });
  });

  mainWindow.loadURL(cinemaUrl());
  return mainWindow;
}

/** 复制手机扫码用的访客地址（优先取服务端检测到的网卡地址）。 */
function copyGuestAddress() {
  if (!serverPort) return;
  fetch(`http://127.0.0.1:${serverPort}/api/state`, { headers: { "x-host-token": hostToken } })
    .then((r) => (r.ok ? r.json() : null))
    .then((state) => {
      const address = (state && Array.isArray(state.lanUrls) && state.lanUrls[0])
        || `http://127.0.0.1:${serverPort}/`;
      clipboard.writeText(String(address));
      pushLog("lan", `访客地址已复制：${address}\n`);
    })
    .catch((error) => pushLog("lan", `读取访客地址失败：${error.message}\n`));
}

/** 弹 UAC 放行当前端口的入站规则（Windows 改防火墙必须管理员权限）。 */
function allowLanFirewall() {
  if (!serverPort) return;
  // npm start 时 serverScript 在项目/lan/，打包后在 resources/lan/；上一级都能找到 build/
  const script = path.resolve(path.dirname(serverScript), "..", "build", "allow-lan-firewall.ps1");
  if (!fs.existsSync(script)) {
    dialog.showErrorBox(APP_TITLE, `缺少防火墙放行脚本：${script}`);
    return;
  }
  const shellName = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
  const command = process.platform === "win32"
    ? ["/c", "powershell.exe", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command",
       `Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File','${script}','${serverPort}'`]
    : ["-c", script, String(serverPort)];
  try {
    spawn(shellName, command, { windowsHide: true, stdio: "ignore" });
    pushLog("lan", `已请求管理员权限放行端口 ${serverPort}\n`);
  } catch (error) {
    dialog.showErrorBox(APP_TITLE, `无法请求防火墙放行：${error.message}`);
  }
}

function createTray() {
  try {
    const icon = appIcon();
    if (icon.isEmpty()) {
      pushLog("tray", "图标为空，跳过托盘创建\n");
      return;
    }
    tray = new Tray(icon);
    tray.setToolTip(APP_TITLE);
    // 托盘是桌面歌词的「逃生舱」：锁定（鼠标穿透）之后歌词窗自己不吃点击，
    // 页面上的右键菜单就再也点不到了，只能从这里解锁或关闭。
    trayLyricsItem = {
      label: "桌面歌词",
      type: "checkbox",
      checked: lyricsVisible,
      click: () => setLyricsVisible(!lyricsVisible),
    };
    trayLockItem = {
      label: "锁定歌词（鼠标穿透）",
      type: "checkbox",
      checked: Boolean(lyricsPrefs.locked),
      click: () => {
        lyricsPrefs.locked = !lyricsPrefs.locked;
        applyLyricsInputPolicy();
        saveLyricsPrefs();
        pushLyricsSettings();
      },
    };
    // 材质与全屏让位也放进托盘：主窗口关掉后歌词窗还在，托盘是唯一入口。
    const materialLabels = {
      none: "无（纯文字）",
      blur: "模糊",
      acrylic: "亚克力",
      solid: "半透明板",
    };
    trayMaterialRadios = LYRIC_MATERIALS.map((material) => ({
      label: materialLabels[material] || material,
      type: "radio",
      material,
      checked: lyricsPrefs.material === material,
      click: () => {
        setLyricsMaterial(material);
      },
    }));
    trayMaterialItem = {
      label: "歌词材质",
      submenu: trayMaterialRadios,
    };
    trayYieldItem = {
      label: "全屏时让位",
      type: "checkbox",
      checked: Boolean(lyricsPrefs.yieldToFullscreen),
      click: () => {
        lyricsPrefs.yieldToFullscreen = !lyricsPrefs.yieldToFullscreen;
        saveLyricsPrefs();
        pushLyricsSettings();
        void refreshLyricsTopmost();
      },
    };
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: "显示主窗口", click: showMainWindow },
        { label: "复制访客地址（手机扫码）", click: copyGuestAddress },
        { label: "放行局域网防火墙（需管理员）", click: allowLanFirewall },
        { type: "separator" },
        trayLyricsItem,
        trayLockItem,
        trayMaterialItem,
        trayYieldItem,
        { type: "separator" },
        { label: "退出 一起听", click: () => app.quit() },
      ])
    );
    tray.on("click", showMainWindow);
    tray.on("double-click", showMainWindow);
    tray.on("destroyed", () => {
      tray = null;
    });
  } catch (error) {
    pushLog("tray", `托盘创建失败：${error.message}\n`);
    tray = null;
  }
}

/**
 * 处理 cinema.js 的 hostPost(JSON.stringify(payload))。
 * 协议（windows-app/CINEMA.md:87-107）：
 *   window: min|max|close|drag|topmost
 *   lyrics: toggle|show|hide
 *   shell : copy-address|open-classic|open-admin
 */
function handleHostPost(sender, raw) {
  let message = raw;
  if (typeof raw === "string") {
    try {
      message = JSON.parse(raw);
    } catch {
      return;
    }
  }
  if (!message || typeof message !== "object") return;

  // 桌面歌词窗自己的一套事件（拖拽 / 缩放 / 锁定 / 偏好）。必须先于
  // 「win 是否存活」的判定处理：歌词窗被 destroy() 的那一帧仍可能送来
  // 一条 drag-end，此时 mainWindow 可能已经是 null。
  if (message.type === "desklyrics") {
    handleLyricsHostPost(message);
    return;
  }

  const win = BrowserWindow.fromWebContents(sender) || mainWindow;
  if (!win || win.isDestroyed()) return;

  if (message.type === "window") {
    switch (message.action) {
      case "min":
        win.minimize();
        break;
      case "max":
        if (win.isMaximized()) win.unmaximize();
        else win.maximize();
        break;
      case "close":
        win.close();
        break;
      case "drag":
        // Electron 用系统原生边框，拖拽由 Windows 自己处理，无需实现。
        break;
      case "topmost":
        isTopmost = Boolean(message.value);
        win.setAlwaysOnTop(isTopmost);
        broadcastWindowState();
        break;
      default:
        break;
    }
    return;
  }

  if (message.type === "lyrics") {
    // 一起听的桌面歌词：独立透明窗（lan/public/desktop-lyrics.html）。
    // 页面只负责发意图，这里统一决定「开 / 关 / 切换」，再回 lyrics-state
    // 让顶部工具条按钮与设置里的勾选如实复位 —— 页面永远以回执为准，
    // 不做乐观更新，宿主没开窗时它拿到的就是 visible:false。
    const action = message.action;
    if (action === "hide") setLyricsVisible(false);
    else if (action === "show") setLyricsVisible(true);
    else if (typeof message.value === "boolean") setLyricsVisible(message.value);
    else setLyricsVisible(!lyricsVisible);
    return;
  }

  if (message.type === "shell") {
    if (message.action === "copy-address") {
      clipboard.writeText(String(message.value || ""));
    } else if (message.action === "open-classic") {
      shell.openExternal(`http://127.0.0.1:${serverPort}/index.html?host=${encodeURIComponent(hostToken)}`);
    } else if (message.action === "open-admin") {
      shell.openExternal(`http://127.0.0.1:${serverPort}/admin.html?host=${encodeURIComponent(hostToken)}`);
    }
  }
}

/** IPC 调用方必须是本应用创建的窗口，防止被导航劫持的页面滥用桥接能力。 */
function isOwnSender(event) {
  if (!event || !event.sender) return false;
  const win = BrowserWindow.fromWebContents(event.sender);
  return win === mainWindow || win === lyricsWindow;
}

function registerIpc() {
  ipcMain.on("window:minimize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });
  ipcMain.on("window:maximize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on("window:close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
  });
  // 退出确认浮层（页面自绘毛玻璃）的回执：确认 = 真退，取消 = 复位闸门。
  ipcMain.on("quit:approve", (event) => {
    if (!isOwnSender(event)) return;
    clearTimeout(quitFallbackTimer);
    quitFallbackTimer = null;
    quitConfirmed = true;
    quitPrompting = false;
    traceStartup("quit", "页面浮层确认退出");
    app.quit();
  });
  ipcMain.on("quit:cancel", (event) => {
    if (!isOwnSender(event)) return;
    clearTimeout(quitFallbackTimer);
    quitFallbackTimer = null;
    quitPrompting = false;
    traceStartup("quit", "页面浮层取消退出");
  });
  ipcMain.handle("window:is-maximized", () =>
    Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized())
  );
  // 页面切黑白模式时把原生标题栏一起换掉（否则右上角按钮区会留一块对不上的底色）
  ipcMain.on("ui:titlebar-theme", (event, theme) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return;
    const paper = theme === "paper";
    try {
      win.setTitleBarOverlay({
        color: paper ? "#F3F1ED" : "#171717",
        symbolColor: paper ? "#191917" : "#EFEFEF",
        height: 56,
      });
    } catch {}
  });
  ipcMain.handle("app:get-info", (event) => {
    if (!isOwnSender(event)) return { name: APP_TITLE };
    return {
      name: APP_TITLE,
      version: app.getVersion(),
      electron: process.versions.electron,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      port: serverPort,
      hostToken,
      cinemaUrl: cinemaUrl(),
      isPackaged: app.isPackaged,
    };
  });
  // 下载目录：网页里没法唤起系统「选文件夹」，只能由主进程弹原生对话框。
  // 只返回路径字符串，不让页面拿到任何 fs 能力。
  ipcMain.handle("download:pick-dir", async (event, current) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const startAt = typeof current === "string" && current.trim() ? current.trim() : app.getPath("downloads");
    let result = null;
    try {
      result = await dialog.showOpenDialog(win, {
        title: "选择歌曲下载位置",
        defaultPath: startAt,
        properties: ["openDirectory", "createDirectory"],
        buttonLabel: "用这个文件夹",
      });
    } catch {
      return { canceled: true, dir: "" };
    }
    if (!result || result.canceled || !result.filePaths?.length) return { canceled: true, dir: "" };
    return { canceled: false, dir: result.filePaths[0] };
  });
  ipcMain.handle("download:open-dir", async (event, dir) => {
    if (!isOwnSender(event)) return { ok: false, error: "无权访问" };
    const fallback = app.getPath("downloads");
    const target = typeof dir === "string" && dir.trim() ? dir.trim() : fallback;
    // 参数白名单：只允许下载目录及其子目录，别让被劫持页面弹任意路径的资源管理器。
    const resolved = path.resolve(target);
    const root = path.resolve(fallback);
    if (resolved !== root && !resolved.startsWith(root + path.sep)) {
      return { ok: false, dir: target, error: "只能打开下载文件夹内的目录" };
    }
    try {
      fs.mkdirSync(resolved, { recursive: true });
    } catch {
      return { ok: false, dir: target, error: "这个文件夹打不开" };
    }
    const error = await shell.openPath(resolved);
    return error ? { ok: false, dir: resolved, error } : { ok: true, dir: resolved };
  });
  ipcMain.on("host:post", (event, raw) => handleHostPost(event.sender, raw));

  // 歌词外观偏好：读一次 / 局部改一次（页面每次改动都调 set，主进程负责落盘）
  ipcMain.handle("ui-prefs:get", (event) => (isOwnSender(event) ? readUiPrefs() : {}));
  ipcMain.handle("ui-prefs:set", (event, patch) => {
    if (!isOwnSender(event)) return readUiPrefs();
    const allowed = new Set([
      // cinema.js 实际只写 fluxStyle（逐字流光的颜色/速度等偏好）。
      // 其余字段为历史版本可能存在的偏好，一并保留兼容。
      "fluxStyle", "theme", "fontScale", "lyricsFontScale", "lyricsMaterial",
      "lyricsYield", "lyricsLocked", "customFont", "downloadDir", "lastZone", "lastPlatform",
      // v26：翻译竖轨外观从 fluxStyle 里拆出来了，必须单独放行，
      // 否则写进来被打回，桌面版一重启翻译外观就丢。
      "transStyle",
      // v27「通用」页：界面缩放 / 关窗行为。
      "uiScale", "closeAction",
      // v28「通用」页：播放时阻止系统休眠。
      "keepAwake",
    ]);
    const safe = {};
    if (patch && typeof patch === "object") {
      for (const [key, value] of Object.entries(patch)) {
        if (!allowed.has(key)) continue;
        const json = JSON.stringify(value);
        if (typeof json === "string" && json.length <= 4096) safe[key] = value;
      }
    }
    const current = readUiPrefs();
    const next = { ...current, ...safe };
    writeUiPrefs(next);
    return next;
  });

  // 播放中阻止系统休眠。页面每次播放状态变化都会调一次，重复调用无副作用。
  ipcMain.handle("power:keep-awake", (event, payload) => {
    if (!isOwnSender(event)) return { on: false, mode: "" };
    const on = Boolean(payload && payload.on);
    const mode = payload && payload.mode === "display" ? "display" : "app";
    try {
      return setKeepAwake(on, mode);
    } catch (error) {
      pushLog("power", `keep-awake 失败 ${String(error && error.message)}`);
      return { on: false, mode: "" };
    }
  });

  // 开机自启：Windows 走注册表 Run 项，由 Electron 自己写。
  // 读的时候以系统实际状态为准（用户可能在任务管理器里关掉过启动项），
  // 不拿 prefs 里的旧值糊弄页面。
  ipcMain.handle("app:auto-launch", (event, value) => {
    if (!isOwnSender(event)) return { ok: false, enabled: false };
    try {
      if (typeof value === "boolean") {
        app.setLoginItemSettings({
          openAtLogin: value,
          // 只传路径不传参数：带参数的自启项在某些安全软件里会被判成可疑行为。
          path: process.execPath,
        });
      }
      const current = app.getLoginItemSettings();
      return { ok: true, enabled: Boolean(current.openAtLogin) };
    } catch (error) {
      pushLog("autolaunch", `设置开机自启失败：${error.message}`);
      return { ok: false, enabled: false, error: error.message };
    }
  });

  // 「关于」页的「打开数据目录」：只允许 userData 自身，不接受任意路径。
  ipcMain.handle("app:open-data-dir", async (event) => {
    if (!isOwnSender(event)) return { ok: false };
    try {
      const target = app.getPath("userData");
      fs.mkdirSync(target, { recursive: true });
      const error = await shell.openPath(target);
      return error ? { ok: false, error } : { ok: true, path: target };
    } catch (error) {
      return { ok: false, error: error.message };
    }
  });

  ipcMain.handle("lyrics-font:info", () => fluxFontInfo());
  ipcMain.handle("lyrics-font:pick", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    let picked = null;
    try {
      picked = await dialog.showOpenDialog(win, {
        title: "选择歌词字体文件",
        filters: [{ name: "字体文件", extensions: FLUX_FONT_EXTS }],
        properties: ["openFile"],
        buttonLabel: "用这个字体",
      });
    } catch {
      return { ok: false, canceled: true };
    }
    if (!picked || picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    const source = picked.filePaths[0];
    const ext = path.extname(source).slice(1).toLowerCase();
    if (!FLUX_FONT_EXTS.includes(ext)) {
      return { ok: false, error: `不支持 .${ext} 这种字体格式，请选 ttf / otf / ttc / woff / woff2` };
    }
    try {
      const dir = fluxFontDir();
      fs.mkdirSync(dir, { recursive: true });
      // 只保留一份自定义字体，先清掉旧的（换字体不该在磁盘上越堆越多）
      for (const name of fs.readdirSync(dir)) {
        if (name.startsWith(FLUX_FONT_BASENAME)) fs.rmSync(path.join(dir, name), { force: true });
      }
      const file = `${FLUX_FONT_BASENAME}.${ext}`;
      fs.copyFileSync(source, path.join(dir, file));
      const prefs = readUiPrefs();
      prefs.customFont = { name: path.basename(source), file };
      writeUiPrefs(prefs);
      pushLog("font", `自定义歌词字体：${path.basename(source)}`);
      return fluxFontInfo();
    } catch (error) {
      pushLog("font", `复制字体失败：${error.message}`);
      return { ok: false, error: `字体文件读取失败：${error.message}` };
    }
  });
  ipcMain.handle("lyrics-font:clear", () => clearFluxFont());
}

// 自定义字体协议必须在 ready 之前声明为「标准 + 安全」，否则页面里的
// font-face 会被当成跨站资源拒掉、CORS 也拿不到。
protocol.registerSchemesAsPrivileged([
  {
    scheme: FLUX_FONT_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // 双开时不要静默退出：用户双击图标却毫无反应，是最难自查的失败模式。
  // 已有实例收到 second-instance 会自己前置窗口；这里给一句明确提示再退出。
  try {
    dialog.showMessageBoxSync({
      type: "info",
      title: APP_TITLE,
      message: "一起听已经在运行了",
      detail:
        "桌面上应该已经有一个「一起听」窗口（可能被其他窗口挡住了，或最小化到了任务栏）。\n\n如果找不到那个窗口：先结束残留进程再重新打开 —— 任务管理器里结束「一起听」，或在命令行执行 taskkill /IM 一起听.exe /F。",
      buttons: ["知道了"],
      noLink: true,
    });
  } catch {}
  app.quit();
} else {
  app.on("second-instance", () => showMainWindow());

  /**
   * 安全边界：页面一旦因 XSS 或资源被篡改发生导航，preload 会随新页面重新执行，
   * 恶意站点就能拿到整套 electronAPI（强制退出、探测本地路径、写偏好文件）。
   * webPreferences 三件套只限制 Node 能力，不阻止导航 —— 这里补上四道防线。
   */
  function isOwnAppUrl(url) {
    if (typeof url !== "string") return false;
    if (url.startsWith(`http://127.0.0.1:${serverPort}/`)) return true;
    if (url.startsWith(`${FLUX_FONT_SCHEME}://`)) return true;
    return false;
  }
  app.on("web-contents-created", (_event, contents) => {
    if (contents.getType() !== "window") return;
    const block = (event, url) => {
      if (isOwnAppUrl(url)) return;
      event.preventDefault();
      pushLog("security", `已拦截外部导航：${String(url).slice(0, 200)}\n`);
    };
    contents.on("will-navigate", block);
    contents.on("will-frame-navigate", (event, details) => {
      if (event.isMainFrame) block(event, details && details.url);
    });
    contents.setWindowOpenHandler(({ url }) => {
      pushLog("security", `已拦截新窗口：${String(url).slice(0, 200)}\n`);
      return { action: "deny" };
    });
  });

  /**
 * 确保桌面 / 开始菜单快捷方式存在（2026-11-30，2026-11-30 二次修正）。
 *
 * 为什么放在主进程而不是只靠安装器：
 *   早期用 NSIS，CreateShortCut 依赖 $DESKTOP / $SMPROGRAMS 解析，在
 *   perMachine:false + 自定义目录下会静默失败（用户反馈「装完没有桌面图标」）。
 *   Electron 的 shell.writeShortcutLink 是原生 Shell API，更可靠。
 *
 * ⚠️ 为什么必须做「去重」（用户反馈装完桌面出现两个「一起听」）：
 *   Inno 安装包以管理员权限安装，[Icons] 的 {autodesktop} 解析成
 *   C:\Users\Public\Desktop（全用户桌面）；而这里 app.getPath("desktop")
 *   是 C:\Users\<用户>\Desktop（当前用户桌面）。两个目录在资源管理器里
 *   合并成同一个桌面 —— 于是同一个软件出现两个图标。
 *
 * 策略：
 *   1. 安装器（全用户位置）已经有指向本程序的快捷方式 → 这里什么都不建；
 *      若当前用户位置还有一份我们以前建的、且指向同一个 exe，顺手删掉去重。
 *   2. 全用户位置没有 → 按需在当前用户位置补一份（便携版就是这种情况）。
 *   3. 只认「目标 = 本程序 exe」的 .lnk 才视为重复，绝不碰用户自己改过的
 *      或指向别处的快捷方式。失败不抛错——快捷方式只是便利，不该拦住启动。
 */
const SHORTCUT_FILE = "一起听.lnk";

/**
 * 这一组位置里，安装器是不是已经放好快捷方式了？
 *
 * 只判断「文件在不在」，**不去读 .lnk 的目标**：
 *   Inno 建快捷方式时写的是相对路径（"..\..\..\Program Files\一起听\一起听.exe"），
 *   shell.readShortcutLink 在个别系统/权限组合下未必能把相对路径还原成绝对路径，
 *   一旦比对失败就会误判成「没有快捷方式」→ 又建一个 → 桌面重复两个图标。
 *   这个目录里叫「一起听.lnk」的东西只可能是我们自己放的，存在即视为已有。
 */
function officialShortcutReady(dir) {
  if (!dir) return false;
  try {
    return fs.existsSync(path.join(dir, SHORTCUT_FILE));
  } catch {
    return false;
  }
}

function ensureShortcuts() {
  if (!app.isPackaged) return; // 开发态不污染桌面
  const exePath = app.getPath("exe");
  if (!exePath) return;

  let userDesktop = "";
  try {
    userDesktop = app.getPath("desktop");
  } catch {
    userDesktop = "";
  }

  const groups = [
    {
      label: "desktop",
      // 安装器写的全用户桌面（管理员安装时 Inno 的 {autodesktop}）
      official: process.env.PUBLIC ? path.join(process.env.PUBLIC, "Desktop") : "",
      mine: userDesktop,
    },
    {
      label: "startmenu",
      // 安装器写的全用户开始菜单（Inno 的 {autoprograms}）
      official: process.env.ProgramData
        ? path.join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs")
        : "",
      mine: path.join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs"),
    },
  ];

  for (const group of groups) {
    try {
      const officialLnk = group.official ? path.join(group.official, SHORTCUT_FILE) : "";
      const mineLnk = group.mine ? path.join(group.mine, SHORTCUT_FILE) : "";

      if (officialShortcutReady(group.official)) {
        // 安装器那份是全用户生效的，自己再建就是重复图标。
        // 当前用户位置如果还留着我们以前建的同一份（同名），直接清掉。
        if (mineLnk && mineLnk !== officialLnk && fs.existsSync(mineLnk)) {
          try {
            fs.unlinkSync(mineLnk);
            traceStartup("shortcut", `dedupe ${mineLnk}`);
          } catch (error) {
            traceStartup("shortcut", `dedupe-failed ${mineLnk}: ${error.message}`);
          }
        }
        continue;
      }

      if (!mineLnk || fs.existsSync(mineLnk)) continue;

      // 目录可能不存在（开始菜单被精简过的系统）
      fs.mkdirSync(path.dirname(mineLnk), { recursive: true });

      const baseOptions = {
        target: exePath,
        cwd: path.dirname(exePath),
        icon: exePath,
        iconIndex: 0,
        description: "一起听 · 局域网点歌房",
      };

      // 先带 appUserModelId（任务栏归组、通知归属都对），失败再降级重试：
      // 某些 Electron / Windows 组合下该字段不被接受，会直接抛异常，
      // 导致快捷方式建不出来 —— 快捷方式本身比 AUMID 重要，宁可少这个字段。
      let ok = false;
      try {
        ok = shell.writeShortcutLink(mineLnk, "create", { ...baseOptions, appUserModelId: "com.yiqi.listen.desktop" });
      } catch {
        ok = false;
      }
      if (!ok) {
        try {
          ok = shell.writeShortcutLink(mineLnk, "create", baseOptions);
        } catch {
          ok = false;
        }
      }
      traceStartup("shortcut", `${ok ? "created" : "failed"} ${group.label} ${mineLnk}`);
    } catch (error) {
      traceStartup("shortcut", `error ${group.label}: ${error.message}`);
    }
  }
}

app.whenReady().then(async () => {
    // 必须在 ready 后才能取 screen（见顶部声明）
    screen = require("electron").screen;
    bindDisplayListeners();
    traceStartup("boot", `packaged=${app.isPackaged} electron=${process.versions.electron}`);
    try {
      resolvePaths();
      registerFluxFontProtocol();
      traceStartup("paths", `nodeExe=${nodeExe} server=${serverScript} data=${dataDir}`);
      if (!fs.existsSync(nodeExe)) {
        throw new Error(
          `缺少内置 Node 运行时：${nodeExe}\n构建前请先执行：pwsh ./scripts/copy-node.ps1`
        );
      }
      if (!fs.existsSync(serverScript)) {
        throw new Error(`缺少 LAN 服务脚本：${serverScript}`);
      }
      await startBackend();
      traceStartup("backend", `port=${serverPort} token=${hostToken ? "ok" : "MISSING"}`);
      registerIpc();
      // 必须早于 createTray：托盘里的「锁定歌词」「歌词材质」「全屏时让位」
      // 都要读 lyricsPrefs。按规格「程序每次重新启动时默认关闭桌面歌词」，
      // 这里只恢复位置/字号/锁定/材质偏好，不主动开窗 —— 用户上次开着是
      // 用户的选择，不是这一次的启动条件。
      loadLyricsPrefs();
      // 原生探针要常驻：全屏让位每 800ms 问一次前台窗口，材质在窗口
      // 缩放后要重设圆角。探针是个独立 exe，起不来也只是少两个功能。
      startProbe();
      createWindow();
      traceStartup("window", cinemaUrl().replace(/host=[^&]+/, "host=***"));
      // 兜底：NSIS 的 CreateShortCut 在部分环境会静默失败，这里用原生 Shell API 补
      ensureShortcuts();
      createTray();
      traceStartup("probe", `exe=${probeExe} available=${probeAvailable}`);
    } catch (error) {
      const detail = [
        error && error.message ? error.message : String(error),
        "",
        "--- LAN 服务日志（尾部 20 行）---",
        serverLog.slice(-20).join("\n") || "(无输出)",
      ].join("\n");
      pushLog("fatal", `${detail}\n`);
      traceStartup("fatal", detail.replace(/\n/g, " | "));
      try {
        dialog.showErrorBox("一起听 启动失败", detail);
      } catch {}
      app.quit();
    }
  });

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && !shuttingDown && serverPort) {
      createWindow();
    }
  });

  // 显示器插拔 / 分辨率变化后，歌词窗可能停在已断开显示器的负坐标区域，
  // 肉眼看不见也拖不回来。防抖后按偏好重新夹到当前某块显示器上。
  let displayChangeTimer = null;
  const reclampLyricsWindow = () => {
    clearTimeout(displayChangeTimer);
    displayChangeTimer = setTimeout(() => {
      displayChangeTimer = null;
      if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
      const bounds = lyricsBoundsFromPrefs();
      lyricsWindow.setBounds(bounds);
      rememberLyricsBounds(bounds);
      pushLog("display", "显示器拓扑变化，歌词窗已重新定位\n");
    }, 300);
  };
  // 【1.6.6 修复】screen 是 ready 之后才赋值的（见顶部 let screen 的说明），
  // 这里在模块加载阶段就 screen.on(...) 会拿到 undefined
  // → "Cannot read properties of undefined (reading 'on')"。
  // 改成函数注册，由 whenReady 回调在 screen 赋值后调用（函数声明会提升）。
  function bindDisplayListeners() {
    if (!screen) return;
    screen.on("display-added", reclampLyricsWindow);
    screen.on("display-removed", reclampLyricsWindow);
    screen.on("display-metrics-changed", reclampLyricsWindow);
  }

  // 「所有窗口关闭即停服务并退出」这条规格，因为「主窗关掉后歌词窗继续」
  // 而变成条件式了：只要歌词窗还活着就不停服务、不退出。
  // 收尾只有两条路 —— 托盘「退出 一起听」，或者把歌词窗关掉。
  app.on("window-all-closed", () => {
    if (shouldKeepRunning()) return;
    stopServer().finally(() => app.quit());
  });

  // before-quit 先异步 POST /api/host/shutdown，再 app.quit() 放行。
  app.on("before-quit", (event) => {
    // 走到这里说明是程序化退出（托盘退出 / 启动失败 / 关机），一律放行，不再弹确认框。
    quitConfirmed = true;
    try { setKeepAwake(false); } catch {}
    if (!shuttingDown) {
      event.preventDefault();
      stopProbe();
      stopServer().finally(() => app.quit());
    }
  });

  // 兜底：任何异常退出路径也要带走子进程。
  function killAllChildrenSync() {
    for (const child of [serverProcess, probeProcess]) {
      if (!child || child.exitCode !== null) continue;
      try {
        child.kill();
      } catch {}
      if (process.platform === "win32" && child.pid) {
        try {
          spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore",
            timeout: 2000,
          });
        } catch {}
      }
    }
  }
  // 注销/关机：Windows 只给有限的关闭时间，before-quit 里的异步 POST + sleep
  // 可能来不及跑完。这里只做同步回收，保证内核关闭进程前子进程已被带走。
  app.on("session-end", () => {
    quitConfirmed = true;
    shuttingDown = true;
    // 注销/关机前必须放掉电源策略，否则 Windows 会认为有程序在拒绝关机。
    try { setKeepAwake(false); } catch {}
    killAllChildrenSync();
  });
  process.on("exit", killAllChildrenSync);
}
