/* Sandboxed compatibility host for LX Music custom source scripts.
 * 该文件是维护源码；构建时由 build-ui.ps1 用 esbuild 转译为 lx-worker.js。 */
"use strict";

// ---- Old WebView compat: workers have no globalThis (Chrome <71) ----
if (typeof globalThis === "undefined") {
  self.globalThis = self;
}

// ---- 兼容旧 WebView 的 polyfill ----
if (typeof Promise !== "undefined" && Promise.prototype && typeof Promise.prototype.finally !== "function") {
  Promise.prototype.finally = function (callback) {
    const promise = this;
    const constructor = promise.constructor;
    return promise.then(
      (value) => constructor.resolve(callback && callback()).then(() => value),
      (reason) => constructor.resolve(callback && callback()).then(() => { throw reason; })
    );
  };
}
if (typeof Object.fromEntries !== "function") {
  Object.fromEntries = function (entries) {
    const result = {};
    for (const entry of entries) {
      result[entry[0]] = entry[1];
    }
    return result;
  };
}
if (typeof AbortController === "undefined") {
  globalThis.AbortController = function AbortController() {
    this.signal = { aborted: false };
    this.abort = function () { this.signal.aborted = true; };
  };
}

const handlers = new Map();
let initialized = false;

const EVENT_NAMES = {
  inited: "inited",
  request: "request",
};

function toHeaders(headers) {
  if (!headers) return {};
  if (headers instanceof Headers) return Object.fromEntries(headers.entries());
  return headers;
}

function parseResponseBody(text, contentType = "") {
  if (/json/i.test(contentType) || /^[\s\uFEFF]*[\[{]/.test(text)) {
    try {
      return JSON.parse(text.replace(/^\uFEFF/, ""));
    } catch (error) {
      return text;
    }
  }
  return text;
}

async function requestThroughSite(url, options, method, headers, body) {
  const response = await fetch("/api/source-proxy", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url, method, headers, body }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `兼容请求返回 ${response.status}`);
  return {
    statusCode: result.statusCode,
    status: result.status,
    headers: result.headers || {},
    body: result.body,
    rawText: result.rawText || "",
  };
}

function request(url, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  options = options || {};
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(options.timeout) || 15000);
  const method = String(options.method || "GET").toUpperCase();
  const headers = toHeaders(options.headers);
  let body = options.body;
  if (options.form && typeof options.form === "object") {
    body = new URLSearchParams(options.form).toString();
    if (!headers["content-type"]) headers["content-type"] = "application/x-www-form-urlencoded";
  }
  fetch(url, { method, headers, body, signal: controller.signal, redirect: "follow" })
    .then(async (response) => {
      const responseType = options.responseType || options.type;
      const value = responseType === "arraybuffer" ? await response.arrayBuffer() : await response.text();
      const parsedBody = typeof value === "string"
        ? parseResponseBody(value, response.headers.get("content-type") || "")
        : value;
      const responseInfo = {
        statusCode: response.status,
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body: parsedBody,
        raw: value instanceof ArrayBuffer ? new Uint8Array(value) : new TextEncoder().encode(value),
      };
      if (callback) callback(null, responseInfo, value);
    })
    .catch(async (error) => {
      try {
        const responseInfo = await requestThroughSite(url, options, method, headers, body);
        const rawText = responseInfo.rawText || (typeof responseInfo.body === "string" ? responseInfo.body : JSON.stringify(responseInfo.body));
        responseInfo.raw = new TextEncoder().encode(rawText);
        if (callback) callback(null, responseInfo, rawText);
      } catch (proxyError) {
        if (callback) callback(proxyError || error, null, null);
      }
    })
    .finally(() => clearTimeout(timeout));
  return () => controller.abort();
}

function bufferFrom(value, encoding = "utf8") {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (encoding === "base64") {
    const binary = atob(String(value));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  }
  if (encoding === "hex") {
    const text = String(value).replace(/\s/g, "");
    return Uint8Array.from(text.match(/.{1,2}/g) || [], (byte) => parseInt(byte, 16));
  }
  return new TextEncoder().encode(String(value));
}

function bufToString(value, encoding = "utf8") {
  const bytes = bufferFrom(value);
  if (encoding === "base64") return btoa(String.fromCharCode(...bytes));
  if (encoding === "hex") return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return new TextDecoder().decode(bytes);
}

globalThis.lx = {
  version: "2.0.0",
  env: "desktop",
  EVENT_NAMES,
  currentScriptInfo: {},
  request,
  on(name, handler) {
    handlers.set(name, handler);
  },
  send(name, data) {
    if (name === EVENT_NAMES.inited) initialized = true;
    postMessage({ type: name, data });
  },
  utils: {
    buffer: { from: bufferFrom, bufToString },
  },
};

self.onmessage = async ({ data }) => {
  if (data.type === "init") {
    try {
      globalThis.lx.currentScriptInfo = data.scriptInfo || {};
      // The worker has no DOM, cookies, localStorage, or access to the parent page.
      (0, eval)(data.code);
      setTimeout(() => {
        if (!initialized) postMessage({ type: "source-error", error: "脚本未发送 inited 事件" });
      }, 5000);
    } catch (error) {
      postMessage({ type: "source-error", error: error && error.message ? error.message : String(error) });
    }
    return;
  }

  if (data.type === "music-url") {
    const handler = handlers.get(EVENT_NAMES.request);
    if (!handler) {
      postMessage({ type: "music-url-result", id: data.id, error: "音源没有注册 request 处理器" });
      return;
    }
    try {
      const result = await Promise.race([
        Promise.resolve(handler({
          source: data.source,
          action: "musicUrl",
          info: { type: data.quality, musicInfo: data.musicInfo },
        })),
        new Promise((_, reject) => setTimeout(() => reject(new Error("获取播放地址超时")), 20000)),
      ]);
      const url = typeof result === "string"
        ? result
        : result && (result.url || result.audioUrl || result.playUrl);
      if (!url) throw new Error("音源没有返回播放地址");
      postMessage({ type: "music-url-result", id: data.id, url });
    } catch (error) {
      postMessage({ type: "music-url-result", id: data.id, error: error && error.message ? error.message : String(error) });
    }
  }
};
