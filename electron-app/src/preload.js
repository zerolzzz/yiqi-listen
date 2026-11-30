"use strict";

/**
 * 一起听 · 渲染进程 preload（contextIsolation:true / nodeIntegration:false）
 *
 * 两套暴露：
 *  1) window.electronAPI —— 规格要求的标准 Electron IPC 接口
 *     （窗口控制 + onWindowState + getHostInfo）。
 *  2) window.chrome.webview —— 模拟 Windows WebView2 宿主桥接，让现有
 *     lan/public/cinema.js 一行不改即可复用。
 *
 * 已核实的网页侧协议（lan/public/cinema.js 与 windows-app/CINEMA.md:87-107）：
 *   - 网页 → 宿主：window.chrome.webview.postMessage(JSON.stringify(payload))
 *     payload = {type:"window",action:"min|max|close|drag|topmost",value}
 *             | {type:"lyrics",action:"toggle|show|hide",value}
 *             | {type:"shell",action:"copy-address|open-classic|open-admin",value}
 *   - 宿主 → 网页：webview 的 "message" 事件，event.data 为 JSON 字符串
 *     {type:"hello"|"window-state"|"lyrics-state", ...}
 *   - cinema.js:1364 `window.chrome?.webview?.addEventListener?.("message", handleHostMessage)`
 *     handler 读 event.data，字符串会 JSON.parse；同时也在 window 上监听 "message"。
 *
 * contextBridge 约束（Electron >=29，官方文档
 * https://www.electronjs.org/docs/latest/api/context-bridge）：
 * ipcRenderer 不能整块跨桥，必须用函数包装；回调只能以函数形式传递。
 */

const { contextBridge, ipcRenderer, webFrame } = require("electron");

const hostMessageListeners = new Set();

contextBridge.exposeInMainWorld("electronAPI", {
  minimize: () => ipcRenderer.send("window:minimize"),
  maximize: () => ipcRenderer.send("window:maximize"),
  close: () => ipcRenderer.send("window:close"),
  isMaximized: () => ipcRenderer.invoke("window:is-maximized"),
  getHostInfo: () => ipcRenderer.invoke("app:get-info"),
  // 原生标题栏（titleBarOverlay）配色跟随界面主题：深色 #171717/#EFEFEF，纸白 #F3F1ED/#191917
  setTitleBarTheme: (theme) => ipcRenderer.send("ui:titlebar-theme", theme === "paper" ? "paper" : "night"),
  onWindowState: (callback) => {
    if (typeof callback !== "function") return () => {};
    const wrapped = (_event, state) => callback(state);
    ipcRenderer.on("window-state", wrapped);
    return () => ipcRenderer.removeListener("window-state", wrapped);
  },
  /**
   * 后端崩溃自愈后主进程可能换了端口/host token，推给页面重新认证。
   * 页面拿到 { port, token } 后自行重连（见 cinema.js 的 onHostTokenChanged）。
   */
  onHostTokenChanged: (callback) => {
    if (typeof callback !== "function") return () => {};
    const wrapped = (_event, payload) => callback(payload);
    ipcRenderer.on("host:token-changed", wrapped);
    return () => ipcRenderer.removeListener("host:token-changed", wrapped);
  },
  // 下载目录：网页没有权限唤起系统文件选择框，交给主进程弹原生对话框
  pickDownloadDir: (current) => ipcRenderer.invoke("download:pick-dir", current),
  openDownloadDir: (dir) => ipcRenderer.invoke("download:open-dir", dir),
  // 退出确认：主进程拦下关窗请求 → 让页面弹自绘的毛玻璃浮层 → 页面回执。
  onQuitConfirmRequest: (callback) => {
    if (typeof callback !== "function") return () => {};
    const wrapped = () => callback();
    ipcRenderer.on("quit:confirm-request", wrapped);
    return () => ipcRenderer.removeListener("quit:confirm-request", wrapped);
  },
  approveQuit: () => ipcRenderer.send("quit:approve"),
  cancelQuit: () => ipcRenderer.send("quit:cancel"),
  // 歌词外观偏好 + 自定义字体。
  // 页面地址是 http://127.0.0.1:<每次启动都变的端口>，localStorage 按端口隔离，
  // 所以桌面版把偏好和字体文件都交给主进程存到 userData 里。
  getUiPrefs: () => ipcRenderer.invoke("ui-prefs:get"),
  setUiPrefs: (patch) => ipcRenderer.invoke("ui-prefs:set", patch),
  getLyricsFont: () => ipcRenderer.invoke("lyrics-font:info"),
  pickLyricsFont: () => ipcRenderer.invoke("lyrics-font:pick"),
  clearLyricsFont: () => ipcRenderer.invoke("lyrics-font:clear"),
  // 播放中阻止系统休眠（一起听是投屏放着不管的场景，睡下去就全断了）。
  setKeepAwake: (payload) => ipcRenderer.invoke("power:keep-awake", payload),
  // 界面缩放：只在本渲染帧生效，不写进 Chromium 的站点缩放偏好。
  // 好处是「恢复默认」一步到位，坏处是页面自己得记住档位（存 ui-prefs）。
  setZoom: (factor) => {
    const value = Number(factor);
    if (!Number.isFinite(value) || value < 0.5 || value > 2) return 1;
    try {
      webFrame.setZoomFactor(value);
    } catch {}
    return value;
  },
  // 开机自启：传 boolean 为设置，不传为查询。以系统实际状态为准确值。
  getAutoLaunch: () => ipcRenderer.invoke("app:auto-launch"),
  setAutoLaunch: (enabled) => ipcRenderer.invoke("app:auto-launch", Boolean(enabled)),
  openDataDir: () => ipcRenderer.invoke("app:open-data-dir"),
});

// 主进程发来的 host:message 是 JSON 字符串，按 WebView2 语义分发给所有注册的监听器。
ipcRenderer.on("host:message", (_event, payload) => {
  const event = { data: payload, origin: location.origin };
  for (const handler of Array.from(hostMessageListeners)) {
    try {
      handler(event);
    } catch (error) {
      try {
        console.error("[yiqi-host] webview message handler error:", error);
      } catch {}
    }
  }
});

/**
 * 关键约束：Electron 35 的 Chromium 已经占用了 window.chrome（非 configurable），
 * 直接 contextBridge.exposeInMainWorld("chrome", ...) 会抛
 * "Cannot bind an API on top of an existing property on the window object"，
 * 一旦抛出，整个 preload 中断，window.electronAPI 也会一起丢，网页侧全部降级。
 * 所以桥挂在自有名字 yiqiWebview 上，再在页面主世界（document-start）把
 * chrome.webview 指向它，让 cinema.js / desktop-lyrics.js 的 WebView2 写法照旧可用。
 */
contextBridge.exposeInMainWorld("yiqiWebview", {
  postMessage: (message) => ipcRenderer.send("host:post", message),
  addEventListener: (type, handler) => {
    if (type !== "message" || typeof handler !== "function") return;
    hostMessageListeners.add(handler);
  },
  removeEventListener: (type, handler) => {
    if (type !== "message") return;
    hostMessageListeners.delete(handler);
  },
});

const WEBVIEW_SHIM = `(() => {
  try {
    const bridge = window.yiqiWebview;
    if (!bridge) return;
    const chromeObject = window.chrome || {};
    if (!chromeObject.webview) chromeObject.webview = bridge;
    if (!window.chrome) {
      try { window.chrome = chromeObject; } catch (error) {}
    }
  } catch (error) {}
})();`;

// document-start 注入：cinema.js 顶部就判定 desktopMode = Boolean(window.chrome?.webview)，
// 普通 <script> 启动前的这一次执行必须在它之前完成。
try {
  webFrame.executeJavaScript(WEBVIEW_SHIM);
} catch (error) {
  try {
    console.error("[yiqi-host] webview shim failed:", error);
  } catch {}
}
