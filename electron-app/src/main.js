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
// 后端通常 300–500ms 就绪：轮询间隔从 200ms 收到 80ms，少等一截「白屏但没窗口」的时间
const POLL_INTERVAL_MS = 80;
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
/** r72 · 歌词样式单选项（桌面歌词 / 歌词岛），同样是模板对象。 */
let trayStyleRadios = [];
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

/**
 * 后端/壳层日志落盘到 lan-data/startup.log。
 * 错误弹窗（「后端已停止自愈」「启动失败」）让用户去看这个文件；以前 pushLog 只写
 * stdout 和内存里的 serverLog，弹窗指的路径根本不存在，用户机上出问题无从查起。
 * 超过上限后整文件重写一次，避免长期运行把盘写满。
 */
const STARTUP_LOG_MAX_BYTES = 2 * 1024 * 1024;
function appendStartupLog(tag, line) {
  if (!dataDir) return;
  try {
    const file = path.join(dataDir, "startup.log");
    try {
      // 每次都查一下：超限就清空重来（长期运行也不会把盘写满）
      if (fs.statSync(file).size > STARTUP_LOG_MAX_BYTES) fs.writeFileSync(file, "", "utf8");
    } catch {
      // 文件不存在时 statSync 会抛，忽略即可
    }
    fs.appendFileSync(file, `${new Date().toISOString()} [${tag}] ${line}\n`, "utf8");
  } catch {}
}

function pushLog(tag, buf) {
  const text = Buffer.isBuffer(buf) ? buf.toString("utf8") : String(buf);
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    serverLog.push(`[${tag}] ${line}`);
    appendStartupLog(tag, line);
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
    // child !== serverProcess：启动重试/重启过程中主动换下来的旧进程，退出事件不能触发自愈，
    // 否则会在新后端刚拉起（尚在启动中）时又去 restartBackend，两个后端抢同一端口/数据库。
    if (shuttingDown || quitConfirmed || child.__yiqiExpectedExit || child !== serverProcess) return;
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
  const child = spawnServer(port);
  serverProcess = child;
  try {
    await waitForState(port, STARTUP_TIMEOUT_MS);
  } catch (error) {
    // 重启失败的新进程是「预期外」的遗留：标记后收掉，别让它变成孤儿或被 exit 处理器再次计数
    child.__yiqiExpectedExit = true;
    killChildNow(child);
    if (serverProcess === child) serverProcess = null;
    throw error;
  }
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
    await sleep(40);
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
      // 标记为预期退出再 kill：否则 exit 事件会在下一轮（新后端启动中）安排 800ms 自愈重启，
      // 和 startBackend 自己的重试赛跑，出现两个后端进程。
      if (serverProcess) serverProcess.__yiqiExpectedExit = true;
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

/**
 * 定时关闭（2026-12）：控制室/主机页设的「定时关闭」只是服务端里的一个时间戳，
 * 网页自己不能关掉桌面程序，真正退出得由桌面壳执行。
 * 每 5 秒看一眼 /api/state 的 scheduledShutdownAt，到点走正常退出流程
 * （before-quit → stopServer → 进程退出，托盘/歌词窗一并收掉）。
 */
const SHUTDOWN_WATCH_INTERVAL_MS = 5000;
let shutdownWatchTimer = null;
// 本进程启动时刻：用来分辨「开机前就过期的旧定时任务」和「本次运行中到点的定时任务」
const APP_LAUNCHED_AT = Date.now();

/** 清掉服务端的定时关闭设置（到点退出前/发现是上一轮遗留的过期时间时调用）。 */
async function clearScheduledShutdown() {
  if (!serverPort) return;
  try {
    await fetch(`http://127.0.0.1:${serverPort}/api/host/shutdown-schedule`, {
      method: "DELETE",
      headers: { "x-host-token": hostToken },
      signal: AbortSignal.timeout(1500),
    });
  } catch {
    // 清不掉也不要紧：下次启动时 scheduledAt <= APP_LAUNCHED_AT 还会再清一次
  }
}

async function checkScheduledShutdown() {
  if (shuttingDown || quitConfirmed || !serverPort) return;
  try {
    const response = await fetch(`http://127.0.0.1:${serverPort}/api/state`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return;
    const data = await response.json();
    const scheduledAt = Number(data && data.scheduledShutdownAt) || 0;
    if (!scheduledAt) return;
    // 定时关闭到点后时间戳还留在库里：如果是本次启动之前就过期的旧任务（上一轮到点退出、
    // 或关机前没来得及清），只清掉它，绝不能一启动就退出，否则软件以后永远打不开。
    if (scheduledAt <= APP_LAUNCHED_AT) {
      await clearScheduledShutdown();
      return;
    }
    const serverTime = Number(data && data.serverTime) || 0;
    if (!serverTime || serverTime < scheduledAt) return;
    if (shuttingDown || quitConfirmed) return;
    pushLog("shutdown", `到达定时关闭时间（${new Date(scheduledAt).toISOString()}），退出应用\n`);
    traceStartup("shutdown", `scheduled ${new Date(scheduledAt).toISOString()}`);
    quitConfirmed = true;
    // 退出前把定时任务清掉，下次启动不会拿到这个已过去的时间
    await clearScheduledShutdown();
    app.quit();
  } catch {
    // 后端正在重启/退出时请求失败属正常，下一轮再看
  }
}

function startShutdownWatch() {
  if (shutdownWatchTimer) return;
  shutdownWatchTimer = setInterval(() => {
    void checkScheduledShutdown();
  }, SHUTDOWN_WATCH_INTERVAL_MS);
  shutdownWatchTimer.unref?.();
  void checkScheduledShutdown();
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

   几个必须讲清楚的点（r70 起窗口策略对齐 YAQMC lyrics-surfaces.ts /
   lyrics-unlock.ts / windows-overlay-input.ts）：
   1. transparent:true 在 Windows 上不支持逐像素 alpha 命中测试 ——
      整窗都是可点区域。锁定时按 YAQMC Option A：整窗
      setIgnoreMouseEvents(true)（**不带** {forward:true}，forward 会把窗口
      留在命中测试路径里、继续吃掉点击）+ setAlwaysOnTop(true,"floating")
      （压在任务栏下）+ 探针给窗口加 WS_EX_NOACTIVATE（r77 起；不用 Electron
      的 setFocusable(false)，它会在用户机上画出系统标题横条，见
      applyLyricsNoActivate）；解锁时恢复 screen-saver 层 + 去掉
      WS_EX_NOACTIVATE + 可缩放。解锁入口是右上角 42×42 的独立
      小窗（desktop-lyrics-unlock.html，只在锁定时显示）和托盘。
   2. 位置存绝对坐标（DIP）{x,y,width,height}，v3 格式；恢复时只认与某块
      工作区重叠 ≥80×40 的位置，否则回默认位置（主屏水平居中、距底 72px）。
      移动/缩放停下 350ms 写盘，关窗前立即写。
   3. 拖动/缩放由页面把指针位移发上来，主进程改窗口 bounds；控制条上的
      把手走 -webkit-app-region: drag 原生拖拽。只有解锁状态可缩放。
   4. 关掉主窗口时歌词窗**继续留着**（用户要的「边听边看词」）。
      但这只壳的规格是「所有窗口关闭即停服务并退出」，所以歌词窗
      还在时必须挡住 window-all-closed，由托盘「退出」或关掉歌词窗
      来结束。见 shouldKeepRunning()。
   5. 全屏让位：前台窗口铺满整块显示器时把歌词窗降回普通层（而不是
      继续压在游戏/投屏上面；YAQMC 是全屏时隐藏，一起听保留「让位」
      开关的既有语义）。判定靠原生探针拿物理像素矩形。让位期间解锁
      小窗也一起隐藏。
   6. 材质背景：Win10 上用 SetWindowCompositionAttribute 开亚克力，
      同时给窗口设圆角 region，否则圆角面板外面会露四个方角。
   ============================================================ */

// YAQMC LYRICS_SURFACE_GEOMETRY.desktop：940×190，最小 460×190（r70 起对齐）。
const LYRIC_MIN_WIDTH = 460;
const LYRIC_MIN_HEIGHT = 190;
const LYRIC_DEFAULT_WIDTH = 940;
const LYRIC_DEFAULT_HEIGHT = 190;
// r72 · 歌词岛（YAQMC IslandSurface 风格，对应 LYRICS_SURFACE_GEOMETRY.island）：
// 520×156、不可缩放；默认贴主屏工作区顶部居中（离顶 12px），像一条灵动岛。
const LYRIC_ISLAND_WIDTH = 520;
const LYRIC_ISLAND_HEIGHT = 156;
const LYRIC_ISLAND_TOP_GAP = 12;
const LYRIC_SURFACE_STYLES = ["desktop", "island"];
/** YAQMC LYRICS_SURFACE_GEOMETRY_DEBOUNCE_MS：移动/缩放停下 350ms 再写盘。 */
const LYRIC_GEOMETRY_DEBOUNCE_MS = 350;
/** YAQMC lyrics-unlock.ts：解锁小窗 42×42，贴在歌词窗右上角内缩 14px。 */
const LYRIC_UNLOCK_SIZE = 42;
const LYRIC_UNLOCK_INSET = 14;
/** YAQMC geometryOverlapsWorkArea：与工作区重叠至少 80×40 才认作「还看得见」。 */
const LYRIC_OVERLAP_MIN_WIDTH = 80;
const LYRIC_OVERLAP_MIN_HEIGHT = 40;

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
  /**
   * 绝对坐标（DIP）{ x, y, width, height }；null = 还没摆过位置，用 YAQMC 默认位置
   * （主屏工作区水平居中、底边距工作区底 72px）。v1/v2 的「显示器 id + 归一化比例」
   * 在 loadLyricsPrefs 里换算成绝对坐标迁过来。
   */
  geometry: null,
  locked: false,
  hasBackground: false,
  fontScale: 1,
  /** r74 · 歌词岛自己的字号档位（0.8–1.9，默认 1）。桌面样式用 fontScale（0.5–1.9，按窗高自适应的大字），
   *  两套互不影响：岛窗固定 520×156，套用桌面样式的 50% 会把 24px 的主句缩成 12px。 */
  islandFontScale: 1,
  material: LYRIC_MATERIAL_DEFAULT,
  materialOpacity: 0.62,
  yieldToFullscreen: true,
  /** YAQMC lineMode：'double' 当前行 + 下一行（默认），'single' 只显示当前行。 */
  lineMode: "double",
  /** r72 · 桌面歌词样式：'desktop' 桌面歌词（默认，940×190 可缩放）/ 'island' 歌词岛（520×156 固定胶囊）。 */
  surfaceStyle: "desktop",
  /** 歌词岛位置：{x,y}（尺寸固定 520×156）；null = 还没摆过 → 默认主屏顶部居中。 */
  islandGeometry: null,
};

let lyricsPrefsWritable = true;
let dragRemainder = { x: 0, y: 0 };
let resizeRemainder = { x: 0, y: 0 };
let lyricsMaterialTimer = null;
let lyricsPopupReassertTimer = null;
let lyricsGeometryTimer = null;
/** 独立解锁小窗（锁定后歌词窗整窗穿透，只能靠它 / 托盘解锁）。 */
let lyricsUnlockWindow = null;
/** 主窗还没加载完就点了「设置」时先记下要打开的页，did-finish-load 再补发。 */
let pendingOpenSettingsPane = "";

function lyricsPrefsFile() {
  return path.join(app.getPath("userData"), "desktop-lyrics.json");
}

/** v1/v2 旧格式：显示器 id + 归一化比例 → 绝对 bounds（只在迁移时用一次）。 */
function legacyGeometryFromPrefs(doc) {
  let display = null;
  if (typeof doc.displayId === "string" && doc.displayId) {
    display = screen.getAllDisplays().find((item) => String(item.id) === doc.displayId) || null;
  }
  if (!display) display = screen.getPrimaryDisplay();
  const { workArea } = display;
  const width = Math.max(LYRIC_MIN_WIDTH, Math.min(Number(doc.width) || LYRIC_DEFAULT_WIDTH, workArea.width));
  const height = Math.max(LYRIC_MIN_HEIGHT, Math.min(Number(doc.height) || LYRIC_DEFAULT_HEIGHT, workArea.height));
  const nx = Math.min(1, Math.max(0, Number(doc.x)));
  const ny = Math.min(1, Math.max(0, Number(doc.y)));
  const spanX = Math.max(1, workArea.width - width);
  const spanY = Math.max(1, workArea.height - height);
  return {
    x: workArea.x + Math.round(spanX * nx),
    y: workArea.y + Math.round(spanY * ny),
    width,
    height,
  };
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
    const g = doc.geometry;
    const geometryValid =
      g && typeof g === "object" &&
      [g.x, g.y, g.width, g.height].every((value) => Number.isFinite(Number(value))) &&
      Number(g.width) >= 1 && Number(g.height) >= 1;
    if (geometryValid) {
      next.geometry = {
        x: Math.round(Number(g.x)),
        y: Math.round(Number(g.y)),
        width: Math.round(Number(g.width)),
        height: Math.round(Number(g.height)),
      };
    } else if (
      Number.isFinite(Number(doc.x)) && Number.isFinite(Number(doc.y)) &&
      Number.isFinite(Number(doc.width)) && Number.isFinite(Number(doc.height))
    ) {
      next.geometry = legacyGeometryFromPrefs(doc);
    }
    if (typeof doc.locked === "boolean") next.locked = doc.locked;
    if (typeof doc.hasBackground === "boolean") next.hasBackground = doc.hasBackground;
    if (Number.isFinite(Number(doc.fontScale))) {
      next.fontScale = Math.min(1.9, Math.max(0.5, Number(doc.fontScale)));
    }
    // r74 · 歌词岛字号档位（0.8–1.9）。老文件没有这个字段 → 保持默认 1，不再受被压小的 fontScale 牵连。
    if (Number.isFinite(Number(doc.islandFontScale))) {
      next.islandFontScale = Math.min(1.9, Math.max(0.8, Number(doc.islandFontScale)));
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
    if (doc.lineMode === "single" || doc.lineMode === "double") next.lineMode = doc.lineMode;
    // r72：老文件没有 surfaceStyle → 保持默认 'desktop'，老用户观感不变。
    if (LYRIC_SURFACE_STYLES.includes(doc.surfaceStyle)) next.surfaceStyle = doc.surfaceStyle;
    const ig = doc.islandGeometry;
    if (ig && typeof ig === "object" && Number.isFinite(Number(ig.x)) && Number.isFinite(Number(ig.y))) {
      next.islandGeometry = { x: Math.round(Number(ig.x)), y: Math.round(Number(ig.y)) };
    }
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
    fs.writeFileSync(tmp, JSON.stringify({ version: 3, ...lyricsPrefs }, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (error) {
    pushLog("lyrics", `桌面歌词偏好写入失败：${error.message}\n`);
  }
}

/* ---------- 几何（YAQMC lyrics-surfaces.ts 桌面窗规则） ---------- */

function lyricsGeometryOverlaps(geometry, area) {
  const overlapWidth = Math.min(geometry.x + geometry.width, area.x + area.width) - Math.max(geometry.x, area.x);
  const overlapHeight = Math.min(geometry.y + geometry.height, area.y + area.height) - Math.max(geometry.y, area.y);
  return overlapWidth >= LYRIC_OVERLAP_MIN_WIDTH && overlapHeight >= LYRIC_OVERLAP_MIN_HEIGHT;
}

/** YAQMC clampToWorkArea：尺寸夹进工作区，位置夹进工作区原点与右/下边。 */
function clampLyricsToWorkArea(geometry, area) {
  const width = Math.min(Math.max(1, Math.round(geometry.width)), Math.max(1, Math.round(area.width)));
  const height = Math.min(Math.max(1, Math.round(geometry.height)), Math.max(1, Math.round(area.height)));
  const maxX = area.x + area.width - width;
  const maxY = area.y + area.height - height;
  return {
    x: Math.min(Math.max(Math.round(geometry.x), area.x), Math.max(area.x, maxX)),
    y: Math.min(Math.max(Math.round(geometry.y), area.y), Math.max(area.y, maxY)),
    width,
    height,
  };
}

/** r72：当前歌词样式（老偏好 / 坏值一律回落桌面歌词）。 */
function lyricsStyle() {
  return LYRIC_SURFACE_STYLES.includes(lyricsPrefs.surfaceStyle) ? lyricsPrefs.surfaceStyle : "desktop";
}

/** 当前样式对应的已保存几何：desktop 用 geometry（带宽高）；island 用 islandGeometry（只存 x/y）。 */
function savedLyricsGeometry(style = lyricsStyle()) {
  if (style === "island") {
    const ig = lyricsPrefs.islandGeometry;
    return ig
      ? { x: ig.x, y: ig.y, width: LYRIC_ISLAND_WIDTH, height: LYRIC_ISLAND_HEIGHT }
      : null;
  }
  return lyricsPrefs.geometry;
}

/** 把窗口当前 bounds 记进对应样式的偏好字段（不写盘，调用方决定何时 saveLyricsPrefs）。 */
function rememberLyricsBounds(bounds, style = lyricsStyle()) {
  if (!bounds) return;
  if (style === "island") {
    lyricsPrefs.islandGeometry = { x: Math.round(bounds.x), y: Math.round(bounds.y) };
    return;
  }
  lyricsPrefs.geometry = withLyricsMinimums({ ...bounds, width: bounds.width, height: bounds.height }, "desktop");
}

function withLyricsMinimums(geometry, style = "desktop") {
  if (style === "island") {
    // 歌词岛尺寸固定 520×156，只保留用户拖到的位置。
    return {
      x: Math.round(geometry.x),
      y: Math.round(geometry.y),
      width: LYRIC_ISLAND_WIDTH,
      height: LYRIC_ISLAND_HEIGHT,
    };
  }
  return {
    x: Math.round(geometry.x),
    y: Math.round(geometry.y),
    width: Math.max(LYRIC_MIN_WIDTH, Math.round(geometry.width)),
    height: Math.max(LYRIC_MIN_HEIGHT, Math.round(geometry.height)),
  };
}

/**
 * YAQMC defaultLyricsSurfaceGeometry：
 *  - desktop：主屏工作区水平居中，底边距工作区底 72px（给任务栏 / Dock 留余量），
 *    窗口 940×190 在 1080p 上落在屏幕下方正中。
 *  - island：主屏工作区顶部居中，离顶 12px，窗口 520×156。
 */
function defaultLyricsGeometry(area, style = "desktop") {
  if (style === "island") {
    const width = Math.min(LYRIC_ISLAND_WIDTH, Math.max(1, Math.round(area.width)));
    const height = Math.min(LYRIC_ISLAND_HEIGHT, Math.max(1, Math.round(area.height)));
    const x = area.x + Math.round(Math.max(0, area.width - width) * 0.5);
    const y = area.y + Math.min(LYRIC_ISLAND_TOP_GAP, Math.max(0, area.height - height));
    return clampLyricsToWorkArea({ x, y, width, height }, area);
  }
  const width = Math.min(LYRIC_DEFAULT_WIDTH, Math.max(LYRIC_MIN_WIDTH, area.width));
  const height = Math.min(LYRIC_DEFAULT_HEIGHT, Math.max(LYRIC_MIN_HEIGHT, area.height));
  const x = area.x + Math.round(Math.max(0, area.width - width) * 0.5);
  const y = area.y + Math.max(0, area.height - height) - 72;
  return clampLyricsToWorkArea({ x, y, width, height }, area);
}

/**
 * 保存过且仍与某块显示器工作区重叠 ≥80×40 → 夹进那块工作区；
 * 否则（第一次启动 / 显示器被拔掉 / 存的位置完全在屏外）回默认位置。
 */
function resolveLyricsGeometry(saved, style = "desktop") {
  const areas = screen.getAllDisplays().map((display) => display.workArea);
  const candidate = saved ? withLyricsMinimums(saved, style) : null;
  if (candidate) {
    const area = areas.find((item) => lyricsGeometryOverlaps(candidate, item));
    if (area) return clampLyricsToWorkArea(candidate, area);
  }
  return defaultLyricsGeometry(screen.getPrimaryDisplay().workArea, style);
}

function cancelLyricsGeometryPersist() {
  if (lyricsGeometryTimer) {
    clearTimeout(lyricsGeometryTimer);
    lyricsGeometryTimer = null;
  }
}

/** 当前 bounds 立即记进偏好并写盘（拖动/缩放结束、关窗前用）。 */
function persistLyricsGeometryNow() {
  cancelLyricsGeometryPersist();
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  rememberLyricsBounds(lyricsWindow.getBounds());
  saveLyricsPrefs();
}

/** 移动/缩放过程中每次只重置 350ms 防抖计时器，停下后写一次。 */
function scheduleLyricsGeometryPersist() {
  cancelLyricsGeometryPersist();
  lyricsGeometryTimer = setTimeout(() => {
    lyricsGeometryTimer = null;
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    rememberLyricsBounds(lyricsWindow.getBounds());
    saveLyricsPrefs();
  }, LYRIC_GEOMETRY_DEBOUNCE_MS);
}

function lyricsPageUrl() {
  return `http://127.0.0.1:${serverPort}/desktop-lyrics.html`;
}

function lyricsUnlockPageUrl() {
  return `http://127.0.0.1:${serverPort}/desktop-lyrics-unlock.html`;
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
 * 把歌词窗钉成「纯弹出窗」（r70 起；r73 改幂等自愈；r76 起连 frame 位一起清，但不碰 DWM）。
 *
 * 背景：桌面歌词窗是 Electron 的无边框透明窗。r70 发现它建出来样式位只有
 * 0x04000000（WS_CLIPSIBLINGS，连 WS_POPUP 都没有），于是让探针补 WS_POPUP
 * 并 SWP_FRAMECHANGED；r73 起看门狗每 800ms 再补一次（幂等），防止 Electron
 * 的 setResizable 把缓存样式写回时把位刷掉（r77 起不再调 setFocusable）。
 *
 * r76 · 探针 popup 每次只做两件事（见 window-probe.cs Popup）：
 *   ① 清掉 WS_CAPTION|WS_THICKFRAME|WS_SYSMENU|WS_MINIMIZEBOX|WS_MAXIMIZEBOX；
 *   ② 置 WS_POPUP；有变化才 SetWindowPos(SWP_FRAMECHANGED)。
 * r75 曾额外让探针设置「DWM 非客户区渲染策略 = 禁用」（DWM 的 NCRENDERING_POLICY
 * 属性），想压住用户机上的 520×23 浅色横条，结果把透明窗的逐像素透明弄坏了：整窗
 * 变成不透明深灰 #2B2B2B、有时是纯黑，用户截图里的「黑边 / 灰底」就是它 —— r76
 * 撤掉，样式位清理保留。
 *
 * r77 · 横条真凶找到了：不是样式位脏，也不是 DWM —— 是 Electron 的
 * setFocusable(false) 这条调用路径（外置探针写同一个 WS_EX_NOACTIVATE 位不出横条，
 * 调一次 setFocusable(false) 半秒内就出，且锁存；见 applyLyricsNoActivate）。
 * r77 起锁定不再调它，改用探针加 / 去位；这里的 popup 清理保留当兜底（干净时回 OK）。
 *
 * 返回约定：探针回 "OK" = 本来干净；回 "FIXED|<旧style>|<新style>" = 这次真的
 * 清过（写一行启动日志，限频 60s，方便下次从 startup.log 看出样式是被什么时机
 * 刷脏的）；其余 = 失败 / 探针无响应（静默轮也限频记一行，便于看出探针是否掉线）。
 */
let lyricsPopupWarned = false;
let lyricsPopupFixedLogAt = 0;
let lyricsPopupErrorLogAt = 0;

async function applyLyricsPopupStyle({ quiet = false } = {}) {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return false;
  if (!probeProcess || !probeAvailable) return false;
  const handle = nativeHandleOf(lyricsWindow);
  if (!handle) return false;
  const result = await probeCall(`popup|${handle}`);
  if (result === "OK") {
    lyricsPopupWarned = false;
    return true;
  }
  if (result.startsWith("FIXED|")) {
    lyricsPopupWarned = false;
    const now = Date.now();
    if (now - lyricsPopupFixedLogAt > 60000) {
      lyricsPopupFixedLogAt = now;
      pushLog("probe", `歌词窗样式已清理（${result}）\n`);
    }
    return true;
  }
  if (!quiet && !lyricsPopupWarned) {
    lyricsPopupWarned = true;
    pushLog("probe", `歌词窗 popup 样式设置失败：${result || "无响应"}\n`);
    return false;
  }
  const now = Date.now();
  if (now - lyricsPopupErrorLogAt > 60000) {
    lyricsPopupErrorLogAt = now;
    pushLog("probe", `歌词窗 popup 样式设置失败：${result || "无响应"}\n`);
  }
  return false;
}

/**
 * r77 · 「锁定后不抢焦点」：让探针给歌词窗加 / 去 WS_EX_NOACTIVATE（0x08000000）。
 *
 * 为什么不直接用 Electron 的 setFocusable(false/true)：
 *   用户机（2560×1440、Win10，系统标题条是浅银蓝渐变）上，歌词窗一旦调过
 *   setFocusable(false)，0.1~0.5 秒内窗口顶部就会多出一条 520×23 的浅色横条
 *   （r72 之前它上面还带着旧标题「桌面歌词」，r73 起标题清空了，只剩空条），
 *   而且锁存到窗口销毁 / 换样式重建才消失；解锁再调 setFocusable(true) 也抹不掉。
 *   沙盒隔离实验（r76 真包 + hook，5 次复现）：
 *     - 只 setIgnoreMouseEvents(true)，或只让外部进程 SetWindowLongPtr 加
 *       WS_EX_NOACTIVATE（ex 样式变成一模一样的 08080028），等 8 秒 → 都没有横条；
 *     - 同一窗口随后调一次 Electron setFocusable(false) → 横条 0.5 秒内出现。
 *   窗口样式位全程干净（style=94000000 无 caption 位、DWM nc=0），所以问题在
 *   Electron 那条调用路径本身，不在 NOACTIVATE 这个位上。
 * 做法（对齐 YAQMC 由原生侧管输入 / 焦点的路子）：窗口按普通可聚焦窗创建
 * （focusable:true），锁定时由探针异步 SetWindowLongPtr 加位、解锁时去位。
 * 探针是常驻子进程 + 异步 stdio，不会像 spawnSync 那样卡死主线程（跨进程
 * SetWindowLongPtr 要等窗口属主线程应答）。
 * 返回值：OK = 已是目标状态；FIXED|<旧ex>|<新ex> = 这次改过；其余 = 失败。
 */
let lyricsNoActivateWarned = false;

async function applyLyricsNoActivate(on) {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return false;
  if (!probeProcess || !probeAvailable) return false;
  const handle = nativeHandleOf(lyricsWindow);
  if (!handle) return false;
  const result = await probeCall(`noactivate|${handle}|${on ? 1 : 0}`);
  if (result === "OK" || result.startsWith("FIXED|")) {
    lyricsNoActivateWarned = false;
    return true;
  }
  if (!lyricsNoActivateWarned) {
    lyricsNoActivateWarned = true;
    pushLog("probe", `歌词窗焦点样式设置失败：${result || "无响应"}\n`);
  }
  return false;
}

/**
 * r79 · 横条自愈：歌词窗可见时只要「前台窗口」一变（点桌面 / 点别的窗口 / 切任务栏），
 * 0.4 秒内窗口顶部就会被系统画上一条 520×23 的经典「非活动标题栏」渐变横条
 * （InactiveTitle → GradientInactiveTitle，高 22 + 边框 1）并锁存 —— 样式位
 * （94000000）、扩展样式、DWM 属性全程不变，所以 popup / noactivate 都看不见它。
 * r79 沙盒实测（真包 + hook + 真实鼠标点击，逐帧抓屏）：
 *   - 只 hover / 只把鼠标移出窗口 / 只点歌词窗自己 → 不出横条；
 *   - 歌词窗可见时点一下桌面（前景从一起听主窗切到桌面）→ 0.4 秒内出现，锁存；
 *   - 出现后唯一能抹掉的是让窗口重算一次非客户区：SetWindowPos(SWP_FRAMECHANGED)
 *     （探针 heal）；调完横条立刻消失，卡片内容、几何、z 序都不变。
 * 做法：看门狗里每 250ms 问一次探针当前前台窗口（probe），hwnd 一变就 heal，
 * 350ms 后再补一次（覆盖系统慢半拍）；另有 5 秒兜底，万一还有没走到「前台切换」
 * 的触发源，横条最多留 5 秒。锁定态（WS_EX_NOACTIVATE）同样适用。
 */
let lyricsForegroundHwnd = 0;
let lyricsForegroundTimer = null;
let lyricsForegroundBusy = false;
let lyricsHealRetryTimer = null;
let lyricsHealBackstopAt = 0;
let lyricsHealFailLogAt = 0;

async function healLyricsFrame() {
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return false;
  if (!lyricsVisible || !lyricsWindow.isVisible()) return false;
  if (!probeProcess || !probeAvailable) return false;
  const handle = nativeHandleOf(lyricsWindow);
  if (!handle) return false;
  const result = await probeCall(`heal|${handle}`);
  if (result === "OK") return true;
  const now = Date.now();
  if (now - lyricsHealFailLogAt > 60000) {
    lyricsHealFailLogAt = now;
    pushLog("probe", `歌词窗非客户区重算失败：${result || "无响应"}\n`);
  }
  return false;
}

function healLyricsFrameSoon() {
  void healLyricsFrame();
  if (lyricsHealRetryTimer) clearTimeout(lyricsHealRetryTimer);
  lyricsHealRetryTimer = setTimeout(() => {
    lyricsHealRetryTimer = null;
    void healLyricsFrame();
  }, 350);
}

async function pollLyricsForeground() {
  if (lyricsForegroundBusy) return;
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  if (!lyricsVisible || !lyricsWindow.isVisible()) return;
  if (!probeProcess || !probeAvailable) return;
  lyricsForegroundBusy = true;
  try {
    const sample = parseProbeLine(await probeCall("probe", 600));
    if (!sample || !sample.hwnd) return;
    if (!lyricsForegroundHwnd) {
      lyricsForegroundHwnd = sample.hwnd;
      return;
    }
    if (sample.hwnd === lyricsForegroundHwnd) return;
    lyricsForegroundHwnd = sample.hwnd;
    healLyricsFrameSoon();
  } finally {
    lyricsForegroundBusy = false;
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

  // r72 · 歌词岛自带 CSS 玻璃卡片（圆角 24 + 背景模糊由页面自己画），
  // 不走原生材质 / 圆角 region：否则卡片外圈会透出合成底色，圆角也对不上。
  if (lyricsStyle() === "island") {
    await clearLyricsMaterial(handle);
    return;
  }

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
    // 恢复层位走统一的锁定策略：解锁回 screen-saver，锁定回 floating（YAQMC）。
    applyLyricsInputPolicy();
    lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  // 让位期间解锁小窗跟着藏起来，回到桌面前再恢复。
  syncLyricsUnlockOverlay();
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
    // r73/r76 · 自愈：样式位若被 Electron 刷回去（setResizable 等）或被
    // 外部加上 frame 位，下一轮就清掉并补回 WS_POPUP。干净时探针直接回 OK。
    void applyLyricsPopupStyle({ quiet: true });
    // r77 · 锁定时每轮确认一次 WS_EX_NOACTIVATE 还在（同样幂等，在就回 OK）。
    if (lyricsPrefs.locked) void applyLyricsNoActivate(true);
    // r79 · 5 秒兜底：非客户区重算一次（见 healLyricsFrame）。
    const now = Date.now();
    if (now - lyricsHealBackstopAt >= 5000) {
      lyricsHealBackstopAt = now;
      void healLyricsFrame();
    }
  }, 800);
  // r79 · 前台窗口一变就 heal（250ms 轮询，探针一次 stdio 往返几乎无成本）。
  if (!lyricsForegroundTimer) {
    lyricsForegroundTimer = setInterval(() => void pollLyricsForeground(), 250);
  }
  void refreshLyricsTopmost();
  void applyLyricsPopupStyle({ quiet: true });
}

function stopLyricsWatchdog() {
  if (lyricsWatchdogTimer) {
    clearInterval(lyricsWatchdogTimer);
    lyricsWatchdogTimer = null;
  }
  if (lyricsForegroundTimer) {
    clearInterval(lyricsForegroundTimer);
    lyricsForegroundTimer = null;
  }
  if (lyricsHealRetryTimer) {
    clearTimeout(lyricsHealRetryTimer);
    lyricsHealRetryTimer = null;
  }
  lyricsForegroundHwnd = 0;
  lyricsForegroundBusy = false;
  lyricsHealBackstopAt = 0;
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
      islandFontScale: lyricsPrefs.islandFontScale,
      material: lyricsPrefs.material,
      materialOpacity: lyricsPrefs.materialOpacity,
      yieldToFullscreen: lyricsPrefs.yieldToFullscreen,
      yielded: lyricsYielded,
      probeAvailable,
      lineMode: lyricsPrefs.lineMode,
      surfaceStyle: lyricsStyle(),
    },
  };
  lyricsWindow.webContents.send("host:message", JSON.stringify(payload));
}

/* ---------- 锁定 / 解锁（YAQMC Option A：整窗穿透 + 独立解锁小窗） ---------- */

/**
 * 锁定策略（YAQMC lockLyricsSurface / applyLockedSurfaceInput；r77 起焦点位走探针）：
 *   锁：setResizable(false) → setAlwaysOnTop(true,"floating")（压在任务栏下）→
 *       setIgnoreMouseEvents(true)（**不传** forward）→ 探针加 WS_EX_NOACTIVATE
 *   解：setIgnoreMouseEvents(false) → setSkipTaskbar(true)（Windows 上切可聚焦会
 *       把 skipTaskbar 清掉，所以每次解锁都补一次）→ setResizable(非歌词岛)
 *       → setAlwaysOnTop(true,"screen-saver") → 探针去 WS_EX_NOACTIVATE
 * r77 · 这里不再调 Electron 的 setFocusable(false/true)：它是用户机上那条 520×23
 * 浅色系统横条的唯一触发源（见 applyLyricsNoActivate）。WS_EX_NOACTIVATE 改由探针
 * 异步加 / 去，最终 ex 样式位与原来完全一致（08080028），「不抢焦点」语义不变。
 * 让位（全屏）期间不抬层，由 refreshLyricsTopmost 回到桌面时再调本函数恢复。
 */
function applyLyricsInputPolicy() {
  if (trayLockItem) trayLockItem.checked = Boolean(lyricsPrefs.locked);
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  if (lyricsPrefs.locked) {
    lyricsWindow.setResizable(false);
    lyricsWindow.setAlwaysOnTop(true, "floating");
    // forward:true 会把窗口留在 Windows 的命中测试路径里、继续吃掉点击，
    // 所以锁定必须是「真穿透」：不传 options（YAQMC SURF-02）。
    lyricsWindow.setIgnoreMouseEvents(true);
  } else {
    lyricsWindow.setIgnoreMouseEvents(false);
    lyricsWindow.setSkipTaskbar(true);
    // r72：歌词岛尺寸固定 520×156，任何时候都不允许拖拽缩放。
    lyricsWindow.setResizable(lyricsStyle() !== "island");
    if (!lyricsYielded) lyricsWindow.setAlwaysOnTop(true, "screen-saver");
  }
  // r77 · 不抢焦点（WS_EX_NOACTIVATE）交给探针：锁上加、解锁去（幂等）。
  void applyLyricsNoActivate(Boolean(lyricsPrefs.locked));
  // r73 · setResizable 会用 Electron 缓存的样式整块覆盖 GWL_STYLE，
  // 探针补的 WS_POPUP 可能被一起刷掉（r76 起探针顺手把 frame 位清掉，不碰 DWM；
  // 清过会写进启动日志）。策略落完立刻补一次。
  void applyLyricsPopupStyle({ quiet: true });
}

/** YAQMC unlockOverlayBounds：解锁圆钮贴在歌词窗右上角，内缩 14px。 */
function lyricsUnlockBounds(surfaceBounds) {
  return {
    x: surfaceBounds.x + surfaceBounds.width - LYRIC_UNLOCK_SIZE - LYRIC_UNLOCK_INSET,
    y: surfaceBounds.y + LYRIC_UNLOCK_INSET,
    width: LYRIC_UNLOCK_SIZE,
    height: LYRIC_UNLOCK_SIZE,
  };
}

function createLyricsUnlockWindow() {
  if (lyricsUnlockWindow && !lyricsUnlockWindow.isDestroyed()) return lyricsUnlockWindow;
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return null;
  const bounds = lyricsUnlockBounds(lyricsWindow.getBounds());
  // YAQMC lyricsUnlockCreateOptions：42×42、透明、无边框、不可缩放、不抢焦点、
  // 不进任务栏；preload 只暴露一个「解锁」能力。
  // r77 · 这里直接按可聚焦窗创建，不再「先 focusable:false 再 setFocusable(true)」：
  // 和歌词窗一样，Electron 的 focusable:false / setFocusable 路径会让窗口顶部多出
  // 一条系统标题条（图标旁带页面标题「解锁桌面歌词」，沙盒 r77 实测），而且
  // 连歌词窗也会被一起画上横条。创建即 focusable:true 后点击照常派发；
  // 显示走 showInactive，不抢焦点。
  lyricsUnlockWindow = new BrowserWindow({
    ...bounds,
    minWidth: LYRIC_UNLOCK_SIZE,
    maxWidth: LYRIC_UNLOCK_SIZE,
    minHeight: LYRIC_UNLOCK_SIZE,
    maxHeight: LYRIC_UNLOCK_SIZE,
    title: "",
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    focusable: true,
    webPreferences: {
      preload: path.join(__dirname, "unlock-preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });
  lyricsUnlockWindow.setAlwaysOnTop(true, "screen-saver");
  lyricsUnlockWindow.once("ready-to-show", () => {
    // 首次显示时页面可能还没画完：就绪后再确认一次位置并抬到最上层。
    if (shouldShowLyricsUnlock()) showLyricsUnlockOverlay();
  });
  lyricsUnlockWindow.on("closed", () => {
    lyricsUnlockWindow = null;
  });
  void lyricsUnlockWindow.loadURL(lyricsUnlockPageUrl());
  return lyricsUnlockWindow;
}

/** YAQMC applyUnlockOverlayInput + showOverlayInactive + moveTop。 */
function showLyricsUnlockOverlay() {
  const win = createLyricsUnlockWindow();
  if (!win || win.isDestroyed() || !lyricsWindow || lyricsWindow.isDestroyed()) return;
  win.setBounds(lyricsUnlockBounds(lyricsWindow.getBounds()));
  win.setIgnoreMouseEvents(false);
  // r77 · 圆钮窗创建时就是 focusable:true（见 createLyricsUnlockWindow），这里
  // 不再调 Electron 的 setFocusable(true)：对 focusable:false 创建的窗口调它，
  // 0.5 秒左右就会给窗口画出系统标题条（「解锁桌面歌词」），歌词窗也会跟着出横条。
  // 随后补 skipTaskbar，最后抬到 screen-saver 层并 moveTop，showInactive 不抢焦点。
  win.setSkipTaskbar(true);
  win.setAlwaysOnTop(true, "screen-saver");
  win.moveTop();
  win.showInactive();
}

function hideLyricsUnlockOverlay() {
  if (lyricsUnlockWindow && !lyricsUnlockWindow.isDestroyed() && lyricsUnlockWindow.isVisible()) {
    lyricsUnlockWindow.hide();
  }
}

function destroyLyricsUnlockWindow() {
  if (lyricsUnlockWindow && !lyricsUnlockWindow.isDestroyed()) lyricsUnlockWindow.destroy();
  lyricsUnlockWindow = null;
}

/** 只有「歌词窗可见 + 已锁定 + 没在全屏让位」时才显示解锁圆钮。 */
function shouldShowLyricsUnlock() {
  return Boolean(
    lyricsVisible &&
    lyricsWindow &&
    !lyricsWindow.isDestroyed() &&
    lyricsPrefs.locked &&
    !lyricsYielded
  );
}

function syncLyricsUnlockOverlay() {
  if (shouldShowLyricsUnlock()) showLyricsUnlockOverlay();
  else hideLyricsUnlockOverlay();
}

/** 歌词窗移动/缩放时让圆钮跟着走（只在可见时动，避免把隐藏的窗抬出来）。 */
function positionLyricsUnlockOverlay() {
  if (!lyricsUnlockWindow || lyricsUnlockWindow.isDestroyed() || !lyricsUnlockWindow.isVisible()) return;
  if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
  lyricsUnlockWindow.setBounds(lyricsUnlockBounds(lyricsWindow.getBounds()));
}

/**
 * 唯一的锁定状态入口：页面锁定按钮 / 右键菜单 / 托盘 / 解锁小窗都走这里。
 * 页面不自己发解锁，只通过宿主推送的 desklyrics-settings.locked 回读状态。
 */
function setLyricsLocked(locked) {
  const next = Boolean(locked);
  const changed = next !== lyricsPrefs.locked;
  lyricsPrefs.locked = next;
  applyLyricsInputPolicy();
  if (changed) saveLyricsPrefs();
  pushLyricsSettings();
  syncLyricsUnlockOverlay();
}

/**
 * r72 · 切换歌词样式：桌面歌词（940×190 可缩放）↔ 歌词岛（520×156 固定胶囊）。
 * 两种样式各记各的位置（desktop → geometry，island → islandGeometry），来回切不会丢位置。
 */
function setLyricsSurfaceStyle(style) {
  const next = style === "island" ? "island" : "desktop";
  const current = lyricsStyle();
  if (next === current) return;
  cancelLyricsGeometryPersist();
  const alive = Boolean(lyricsWindow && !lyricsWindow.isDestroyed());
  if (alive) rememberLyricsBounds(lyricsWindow.getBounds(), current);
  lyricsPrefs.surfaceStyle = next;
  if (alive) {
    const target = resolveLyricsGeometry(savedLyricsGeometry(next), next);
    rememberLyricsBounds(target, next);
    resetLyricsRemainders();
    lyricsWindow.setBounds(target);
    applyLyricsInputPolicy();
    void applyLyricsMaterial();
    positionLyricsUnlockOverlay();
  }
  saveLyricsPrefs();
  for (const radio of trayStyleRadios) {
    radio.checked = radio.style === next;
  }
  pushLyricsSettings();
}

function createLyricsWindow() {
  if (lyricsWindow && !lyricsWindow.isDestroyed()) return lyricsWindow;

  const style = lyricsStyle();
  const island = style === "island";
  const geometry = resolveLyricsGeometry(savedLyricsGeometry(style), style);
  lyricsWindow = new BrowserWindow({
    ...geometry,
    minWidth: island ? LYRIC_ISLAND_WIDTH : LYRIC_MIN_WIDTH,
    minHeight: island ? LYRIC_ISLAND_HEIGHT : LYRIC_MIN_HEIGHT,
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
    // YAQMC：只有解锁状态可缩放 / 可聚焦；锁定时由 applyLyricsInputPolicy 关掉。
    // r72：歌词岛尺寸固定，解锁也不可缩放。
    resizable: !lyricsPrefs.locked && !island,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // 不让歌词窗抢焦点，否则打字/游戏时焦点会被夺走。
    // r77 · 这里永远按可聚焦窗创建：Electron 的 focusable:false / setFocusable(false)
    // 会触发系统标题横条（见 applyLyricsNoActivate）。锁定态的 WS_EX_NOACTIVATE
    // 由 ready-to-show → applyLyricsInputPolicy → 探针补上；显示走 showInactive 不抢焦点。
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

  // r73 · 页面 <title>桌面歌词</title> 加载完会被 Electron 同步成原生窗口标题：
  // 只要样式位里没 WS_POPUP（被 setResizable 等刷掉时），系统就把这条文字连
  // 非客户区标题条一起画出来。禁止页面改写原生标题，窗口标题永远是空串。
  lyricsWindow.on("page-title-updated", (event) => {
    event.preventDefault();
  });

  // "screen-saver" 层级才能压住正常窗口；默认的 "normal" 会被某些
  // 置顶窗口盖住。这一层也不抢任务栏，符合桌面歌词的预期。
  lyricsWindow.setAlwaysOnTop(true, "screen-saver");
  lyricsWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  lyricsWindow.once("ready-to-show", () => {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    // 先把锁定策略落到窗口上再显示（YAQMC syncVisibility：锁定态先 lock 再 show）。
    applyLyricsInputPolicy();
    // 透明窗首帧偶发沿用默认原点：显示前把解析好的几何再钉一次。
    lyricsWindow.setBounds(geometry);
    lyricsWindow.showInactive(); // 不激活，不抢焦点
    // 钉成纯弹出窗（r70 补 WS_POPUP；r76 起连 caption/frame 位一起清，
    // 见 applyLyricsPopupStyle）。必须等窗口有 HWND 才有效，所以放在 ready-to-show。
    void applyLyricsPopupStyle();
    pushLyricsSettings();
    // 材质要在窗口真正有了 HWND 之后才能设；设一次就够，
    // 但窗口尺寸变了圆角 region 得重算，所以 resize 里也要调。
    void applyLyricsMaterial();
    startLyricsWatchdog();
    syncLyricsUnlockOverlay();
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

  // YAQMC attachPersistence：移动/缩放一停就重置 350ms 防抖计时器，停下后写盘；
  // 解锁圆钮跟着歌词窗走（只在它可见时更新）。
  // r76 · 移动/缩放闲下来 60ms 再补一次 popup 样式清理：Electron 的 setBounds /
  // setResizable 等调用走完可能把缓存样式写回，不用等看门狗那 800ms 的窗口期。
  const onLyricsBoundsChanged = () => {
    if (!lyricsWindow || lyricsWindow.isDestroyed()) return;
    positionLyricsUnlockOverlay();
    scheduleLyricsGeometryPersist();
    if (lyricsPopupReassertTimer) clearTimeout(lyricsPopupReassertTimer);
    lyricsPopupReassertTimer = setTimeout(() => {
      lyricsPopupReassertTimer = null;
      void applyLyricsPopupStyle({ quiet: true });
    }, 60);
  };
  lyricsWindow.on("move", onLyricsBoundsChanged);
  lyricsWindow.on("resize", onLyricsBoundsChanged);
  // 关窗前立即写一次（app.quit / 外部关闭走 close；destroy 走 closeLyricsWindow）。
  lyricsWindow.on("close", () => {
    persistLyricsGeometryNow();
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
    destroyLyricsUnlockWindow();
    cancelLyricsGeometryPersist();
    if (lyricsMaterialTimer) {
      clearTimeout(lyricsMaterialTimer);
      lyricsMaterialTimer = null;
    }
    if (lyricsPopupReassertTimer) {
      clearTimeout(lyricsPopupReassertTimer);
      lyricsPopupReassertTimer = null;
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
  // destroy() 不触发 close 事件：先按当前 bounds 写盘，再收掉解锁圆钮。
  persistLyricsGeometryNow();
  destroyLyricsUnlockWindow();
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
  const island = lyricsStyle() === "island";
  const width = island
    ? Math.min(LYRIC_ISLAND_WIDTH, area.width)
    : Math.min(Math.max(LYRIC_MIN_WIDTH, bounds.width), area.width);
  const height = island
    ? Math.min(LYRIC_ISLAND_HEIGHT, area.height)
    : Math.min(Math.max(LYRIC_MIN_HEIGHT, bounds.height), area.height);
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
  // 歌词岛尺寸固定 520×156，拖右下角也不改大小。
  if (lyricsStyle() === "island") return;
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
      persistLyricsGeometryNow();
      break;
    case "lock":
      setLyricsLocked(Boolean(message.value));
      break;
    case "font-scale":
      if (Number.isFinite(Number(message.value))) {
        lyricsPrefs.fontScale = Math.min(1.9, Math.max(0.5, Number(message.value)));
        saveLyricsPrefs();
      }
      break;
    // r74 · 歌词岛字号档位（右键菜单在歌词岛样式下改的是它，0.8–1.9；不影响桌面样式的 fontScale）。
    case "island-font-scale":
      if (Number.isFinite(Number(message.value))) {
        lyricsPrefs.islandFontScale = Math.min(1.9, Math.max(0.8, Number(message.value)));
        saveLyricsPrefs();
      }
      break;
    case "line-mode":
      // YAQMC lineMode：'double' 当前行 + 下一行 / 'single' 单行。
      if (message.value === "single" || message.value === "double") {
        lyricsPrefs.lineMode = message.value;
        saveLyricsPrefs();
        pushLyricsSettings();
      }
      break;
    // r72 · 右键菜单 / 设置里切换 桌面歌词 ↔ 歌词岛。
    case "surface-style":
      if (message.value === "island" || message.value === "desktop") {
        setLyricsSurfaceStyle(message.value);
      }
      break;
    // YAQMC SurfaceControls 的三个播放键：真正的播放控制在主窗 cinema.js
    // （<audio>、manualPause 都在那边），这里只转发，由主窗去点自己的按钮。
    case "prev":
    case "toggle":
    case "next":
      sendHostMessage({ type: "player-command", action: message.action });
      break;
    // YAQMC SurfaceControls 的设置键：唤起主窗并打开「桌面歌词」所在的设置页。
    case "settings":
      openMainSettings("window");
      break;
    // YAQMC SurfaceControls 的关闭键 = 一起听原来的「隐藏桌面歌词」。
    case "close":
    case "hide":
      setLyricsVisible(false);
      break;
    case "reset-position": {
      cancelLyricsGeometryPersist();
      const style = lyricsStyle();
      if (style === "island") lyricsPrefs.islandGeometry = null;
      else lyricsPrefs.geometry = null;
      saveLyricsPrefs();
      if (lyricsWindow && !lyricsWindow.isDestroyed()) {
        lyricsWindow.setBounds(resolveLyricsGeometry(null, style));
        positionLyricsUnlockOverlay();
      }
      break;
    }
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
    case "unlock":
      setLyricsLocked(false);
      break;
    case "open-main":
      showMainWindow();
      break;
    case "ready":
      pushLyricsSettings();
      applyLyricsInputPolicy();
      syncLyricsUnlockOverlay();
      break;
    default:
      break;
  }
}

/**
 * 从桌面歌词的设置键唤起主窗并打开设置面板的某一页。
 * 主窗还在加载（刚被重新创建）时消息会丢：先记下来，did-finish-load 补发。
 */
function openMainSettings(pane) {
  const target = pane || "window";
  const loaded = mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isLoading();
  showMainWindow();
  if (loaded) {
    sendHostMessage({ type: "open-settings", pane: target });
    return;
  }
  pendingOpenSettingsPane = target;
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
      // 主窗口最小化 / 被别的窗口挡住时，Chromium 默认会把定时器和 rAF 降到 1Hz：
      // 播放进度、看门狗、逐字歌词都会卡一下再补跳。主窗口是播放主机，必须一直跑。
      backgroundThrottling: false,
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
    // 锁定状态保持用户的选择（YAQMC 语义）：锁定时右上角的解锁圆钮和托盘
    // 都能解锁，不再需要强行把歌词窗恢复成可点状态。
    if (lyricsVisible && lyricsWindow && !lyricsWindow.isDestroyed()) {
      syncLyricsUnlockOverlay();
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
    if (pendingOpenSettingsPane) {
      sendHostMessage({ type: "open-settings", pane: pendingOpenSettingsPane });
      pendingOpenSettingsPane = "";
    }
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
        setLyricsLocked(!lyricsPrefs.locked);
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
    // r72 · 歌词样式：桌面歌词（横向长条，可缩放）/ 歌词岛（顶部 520×156 固定胶囊）。
    trayStyleRadios = [
      {
        label: "桌面歌词（长条）",
        type: "radio",
        style: "desktop",
        checked: lyricsStyle() === "desktop",
        click: () => setLyricsSurfaceStyle("desktop"),
      },
      {
        label: "歌词岛（胶囊）",
        type: "radio",
        style: "island",
        checked: lyricsStyle() === "island",
        click: () => setLyricsSurfaceStyle("island"),
      },
    ];
    const trayStyleItem = { label: "歌词样式", submenu: trayStyleRadios };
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
        trayStyleItem,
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
  // 解锁小窗（42×42 圆钮）的唯一能力：解锁桌面歌词。只认解锁小窗自己发来的调用；
  // 不把它并进 isOwnSender（那个集合能拿到 hostToken / 字体 / 偏好等主窗口能力）。
  ipcMain.handle("lyrics:unlock", (event) => {
    if (!lyricsUnlockWindow || lyricsUnlockWindow.isDestroyed()) return false;
    if (BrowserWindow.fromWebContents(event.sender) !== lyricsUnlockWindow) return false;
    setLyricsLocked(false);
    return true;
  });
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
      startShutdownWatch();
      traceStartup("backend", `port=${serverPort} token=${hostToken ? "ok" : "MISSING"}`);
      registerIpc();
      // 必须早于 createTray：托盘里的「锁定歌词」「歌词材质」「全屏时让位」
      // 都要读 lyricsPrefs。按规格「程序每次重新启动时默认关闭桌面歌词」，
      // 这里只恢复位置/字号/锁定/材质偏好，不主动开窗 —— 用户上次开着是
      // 用户的选择，不是这一次的启动条件。
      loadLyricsPrefs();
      // 先把主窗口建出来开始加载页面，再起原生探针 / 补快捷方式 / 建托盘：
      // 探针 spawn 和快捷方式写盘都与首屏加载并行，不再挡在窗口创建前面。
      createWindow();
      traceStartup("window", cinemaUrl().replace(/host=[^&]+/, "host=***"));
      // 原生探针要常驻：全屏让位每 800ms 问一次前台窗口，材质在窗口
      // 缩放后要重设圆角。探针是个独立 exe，起不来也只是少两个功能。
      startProbe();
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
      const style = lyricsStyle();
      const bounds = resolveLyricsGeometry(savedLyricsGeometry(style), style);
      lyricsWindow.setBounds(bounds);
      rememberLyricsBounds(bounds, style);
      saveLyricsPrefs();
      positionLyricsUnlockOverlay();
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
