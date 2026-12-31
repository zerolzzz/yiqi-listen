"use strict";

/**
 * 一起听 · 桌面歌词解锁小窗 preload（对应 YAQMC preload/unlock-overlay.ts 的最小版）。
 *
 * 锁定后的歌词窗整窗穿透，这个 42×42 的独立小窗是页面侧唯一的解锁入口。
 * 只暴露一个能力：请求主进程解锁桌面歌词。不暴露 ipcRenderer、不暴露
 * host 桥 / 偏好 / 字体等主窗口能力（主进程只认本窗口发来的 lyrics:unlock）。
 */
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("yiqiUnlock", {
  /** @returns {Promise<boolean>} 主进程已解锁返回 true；被拒 / 失败返回 false。 */
  unlock: () => ipcRenderer.invoke("lyrics:unlock"),
});
