"use strict";
(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __async = (__this, __arguments, generator) => {
    return new Promise((resolve, reject) => {
      var fulfilled = (value) => {
        try {
          step(generator.next(value));
        } catch (e) {
          reject(e);
        }
      };
      var rejected = (value) => {
        try {
          step(generator.throw(value));
        } catch (e) {
          reject(e);
        }
      };
      var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
      step((generator = generator.apply(__this, __arguments)).next());
    });
  };
  var require_lx_worker_src = __commonJS({
    "D:/\u4E00\u8D77\u542CDP/GPT/android-tv/node-project/public/lx-worker.src.js"(exports) {
      if (typeof globalThis === "undefined") {
        self.globalThis = self;
      }
      if (typeof Promise !== "undefined" && Promise.prototype && typeof Promise.prototype.finally !== "function") {
        Promise.prototype.finally = function(callback) {
          const promise = this;
          const constructor = promise.constructor;
          return promise.then(
            (value) => constructor.resolve(callback && callback()).then(() => value),
            (reason) => constructor.resolve(callback && callback()).then(() => {
              throw reason;
            })
          );
        };
      }
      if (typeof Object.fromEntries !== "function") {
        Object.fromEntries = function(entries) {
          const result = {};
          for (const entry of entries) {
            result[entry[0]] = entry[1];
          }
          return result;
        };
      }
      if (typeof AbortController === "undefined") {
        globalThis.AbortController = function AbortController2() {
          this.signal = { aborted: false };
          this.abort = function() {
            this.signal.aborted = true;
          };
        };
      }
      const handlers = /* @__PURE__ */ new Map();
      let initialized = false;
      const EVENT_NAMES = {
        inited: "inited",
        request: "request"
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
      function requestThroughSite(url, options, method, headers, body) {
        return __async(this, null, function* () {
          const response = yield fetch("/api/source-proxy", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ url, method, headers, body })
          });
          const result = yield response.json();
          if (!response.ok) throw new Error(result.error || `\u517C\u5BB9\u8BF7\u6C42\u8FD4\u56DE ${response.status}`);
          return {
            statusCode: result.statusCode,
            status: result.status,
            headers: result.headers || {},
            body: result.body,
            rawText: result.rawText || ""
          };
        });
      }
      function request(url, options, callback) {
        if (typeof options === "function") {
          callback = options;
          options = {};
        }
        options = options || {};
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), Number(options.timeout) || 15e3);
        const method = String(options.method || "GET").toUpperCase();
        const headers = toHeaders(options.headers);
        let body = options.body;
        if (options.form && typeof options.form === "object") {
          body = new URLSearchParams(options.form).toString();
          if (!headers["content-type"]) headers["content-type"] = "application/x-www-form-urlencoded";
        }
        fetch(url, { method, headers, body, signal: controller.signal, redirect: "follow" }).then((response) => __async(null, null, function* () {
          const responseType = options.responseType || options.type;
          const value = responseType === "arraybuffer" ? yield response.arrayBuffer() : yield response.text();
          const parsedBody = typeof value === "string" ? parseResponseBody(value, response.headers.get("content-type") || "") : value;
          const responseInfo = {
            statusCode: response.status,
            status: response.status,
            headers: Object.fromEntries(response.headers.entries()),
            body: parsedBody,
            raw: value instanceof ArrayBuffer ? new Uint8Array(value) : new TextEncoder().encode(value)
          };
          if (callback) callback(null, responseInfo, value);
        })).catch((error) => __async(null, null, function* () {
          try {
            const responseInfo = yield requestThroughSite(url, options, method, headers, body);
            const rawText = responseInfo.rawText || (typeof responseInfo.body === "string" ? responseInfo.body : JSON.stringify(responseInfo.body));
            responseInfo.raw = new TextEncoder().encode(rawText);
            if (callback) callback(null, responseInfo, rawText);
          } catch (proxyError) {
            if (callback) callback(proxyError || error, null, null);
          }
        })).finally(() => clearTimeout(timeout));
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
          buffer: { from: bufferFrom, bufToString }
        }
      };
      self.onmessage = (_0) => __async(null, [_0], function* ({ data }) {
        if (data.type === "init") {
          try {
            globalThis.lx.currentScriptInfo = data.scriptInfo || {};
            (0, eval)(data.code);
            setTimeout(() => {
              if (!initialized) postMessage({ type: "source-error", error: "\u811A\u672C\u672A\u53D1\u9001 inited \u4E8B\u4EF6" });
            }, 5e3);
          } catch (error) {
            postMessage({ type: "source-error", error: error && error.message ? error.message : String(error) });
          }
          return;
        }
        if (data.type === "music-url") {
          const handler = handlers.get(EVENT_NAMES.request);
          if (!handler) {
            postMessage({ type: "music-url-result", id: data.id, error: "\u97F3\u6E90\u6CA1\u6709\u6CE8\u518C request \u5904\u7406\u5668" });
            return;
          }
          try {
            const result = yield Promise.race([
              Promise.resolve(handler({
                source: data.source,
                action: "musicUrl",
                info: { type: data.quality, musicInfo: data.musicInfo }
              })),
              new Promise((_, reject) => setTimeout(() => reject(new Error("\u83B7\u53D6\u64AD\u653E\u5730\u5740\u8D85\u65F6")), 2e4))
            ]);
            const url = typeof result === "string" ? result : result && (result.url || result.audioUrl || result.playUrl);
            if (!url) throw new Error("\u97F3\u6E90\u6CA1\u6709\u8FD4\u56DE\u64AD\u653E\u5730\u5740");
            postMessage({ type: "music-url-result", id: data.id, url });
          } catch (error) {
            postMessage({ type: "music-url-result", id: data.id, error: error && error.message ? error.message : String(error) });
          }
        }
      });
    }
  });
  require_lx_worker_src();
})();
