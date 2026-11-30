const path = require("node:path");

// 全局异常兜底：内嵌 Node 的异步流/网络错误不应导致整个播放主机退出
process.on("uncaughtException", (error) => {
  try {
    console.error("[yiqi] uncaughtException:", error && error.stack ? error.stack : error);
  } catch (ignored) {
    /* ignore */
  }
});
process.on("unhandledRejection", (reason) => {
  try {
    console.error("[yiqi] unhandledRejection:", reason instanceof Error && reason.stack ? reason.stack : reason);
  } catch (ignored) {
    /* ignore */
  }
});

const initSqlJs = require("./sql-wasm.js");

initSqlJs({
  locateFile: (file) => path.join(__dirname, file),
})
  .then((SQL) => {
    globalThis.__YIQI_SQLJS__ = SQL;
    return import("./server-android.mjs");
  })
  .catch((error) => {
    console.error("Failed to start Yiqi server:", error && error.stack ? error.stack : error);
    process.exit(1);
  });
