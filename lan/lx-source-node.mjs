/**
 * lx-source-node.mjs — 在 Node 沙箱里执行 LX Music 音源 / CeruMusic 插件。
 * 参考 Mineradio-LX-Music 的 lx-source-host.js 思路：把音源脚本放进 vm，
 * 提供 lx / cerumusic 全局与 fetch 能力，绕开 TV WebView 的旧 JS 引擎限制。
 */
import vm from "node:vm";
import crypto from "node:crypto";
import zlib from "node:zlib";

const EVENT_NAMES = Object.freeze({ request: "request", inited: "inited", updateAlert: "updateAlert" });
const ALLOWED_SOURCES = new Set(["kw", "kg", "tx", "wy", "mg", "xm", "local"]);
const USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36";
const RUNTIME_INIT_TIMEOUT_MS = 10_000;
const ACTION_TIMEOUT_MS = 25_000;

function withTimeout(promise, timeoutMs, code) {
  let timer;
  return Promise.race([
    Promise.resolve(promise),
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(code || "LX_SOURCE_TIMEOUT")), timeoutMs); }),
  ]).finally(() => clearTimeout(timer));
}

function sanitizeHeaders(headers) {
  const out = {};
  for (const [rawKey, rawValue] of Object.entries(headers || {})) {
    if (rawValue == null) continue;
    out[String(rawKey)] = String(rawValue);
  }
  return out;
}

/** 音源脚本里的 key/iv/body 可能是 Buffer、Uint8Array、ArrayBuffer 或字符串，统一转 Buffer。 */
function toBuffer(value) {
  if (value == null) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  if (Array.isArray(value)) return Buffer.from(value);
  return Buffer.from(String(value), "utf8");
}

/**
 * 落雪的 lx.utils.crypto.aesEncrypt / aesDecrypt 直通 Node 的 createCipheriv。
 * ECB 模式不接受 iv，传了会抛 "Invalid IV length"，这里统一归一化掉。
 */
function aesCrypt(encrypt, buffer, mode, key, iv) {
  const algorithm = String(mode || "aes-128-ecb").toLowerCase();
  const keyBuf = toBuffer(key);
  const ivBuf = /ecb/.test(algorithm) ? null : (iv == null ? null : toBuffer(iv));
  const input = toBuffer(buffer);
  const cipher = encrypt
    ? crypto.createCipheriv(algorithm, keyBuf, ivBuf)
    : crypto.createDecipheriv(algorithm, keyBuf, ivBuf);
  return Buffer.concat([cipher.update(input), cipher.final()]);
}

/** 音源脚本内部的 request 实现（Node fetch，带超时/重定向/JSON 解析）。 */
async function sourceRequest(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Math.min(Math.max(Number(options.timeout) || 12_000, 1000), 30_000);
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const headers = sanitizeHeaders(options.headers);
    if (!Object.keys(headers).some((key) => key.toLowerCase() === "user-agent")) {
      headers["User-Agent"] = USER_AGENT;
    }
    headers.Accept = headers.Accept || "*/*";
    let body = options.body;
    if (options.form && typeof options.form === "object") {
      body = new URLSearchParams(options.form).toString();
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/x-www-form-urlencoded";
      }
    }
    // 官方规范支持 formData，multipart 上传类接口会用到
    if (options.formData && typeof options.formData === "object") {
      const formData = new FormData();
      for (const [key, value] of Object.entries(options.formData)) {
        if (value == null) continue;
        formData.append(key, Buffer.isBuffer(value) ? new Blob([value]) : String(value));
      }
      body = formData;
    }
    // 兼容直接传对象的 body：自动 JSON 序列化（lx-music 框架行为）
    if (body != null && typeof body === "object" && !Buffer.isBuffer(body)
      && !(typeof FormData !== "undefined" && body instanceof FormData)
      && !(typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams)
      && typeof body.pipe !== "function") {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
    const response = await fetch(String(url), {
      method: String(options.method || "GET").toUpperCase(),
      headers,
      body,
      signal: controller.signal,
      redirect: "follow",
    });
    const raw = Buffer.from(await response.arrayBuffer());
    const text = raw.toString("utf8");
    let parsed = text;
    try { parsed = JSON.parse(text); } catch (error) { /* keep text */ }
    const responseHeaders = {};
    response.headers.forEach((value, key) => { responseHeaders[key] = value; });
    return {
      statusCode: response.status,
      status: response.status,
      headers: responseHeaders,
      raw,
      body: parsed,
      rawText: text,
    };
  } finally {
    clearTimeout(timer);
  }
}

function sourceRequestCompat(url, options, callback) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  const promise = sourceRequest(url, options || {});
  if (typeof callback === "function") {
    promise.then((response) => callback(null, response, response.body), callback);
  }
  return promise;
}

function normalizeSourceConfig(value, sourceKey) {
  // local 源按官方规范：qualitys 为空数组，actions 支持 musicUrl/lyric/pic
  const isLocal = sourceKey === "local";
  return {
    name: String(value?.name || "音乐"),
    type: "music",
    actions: Array.isArray(value?.actions) && value.actions.length
      ? value.actions
      : (isLocal ? ["musicUrl", "lyric", "pic"] : ["musicUrl"]),
    qualitys: isLocal
      ? []
      : (Array.isArray(value?.qualitys) && value.qualitys.length ? value.qualitys : ["128k", "320k"]),
  };
}

/** 解析脚本头部的 @name / @description / @version / @author / @homepage 注释。 */
function parseScriptMeta(script, fallbackName) {
  const read = (key) => {
    const match = String(script).match(new RegExp(`@${key}\\s+([^\\r\\n*]+)`));
    return match ? match[1].trim() : "";
  };
  return {
    name: read("name") || fallbackName,
    description: read("description"),
    version: read("version"),
    author: read("author"),
    homepage: read("homepage"),
    rawScript: String(script),
  };
}

/** 构造音源沙箱，同时提供 lx（LX Music）与 cerumusic（CeruMusic）两种接口。 */
function buildSandbox(script, name, state) {
  let finishInit = null;
  state.initialized = new Promise((resolve) => { finishInit = resolve; });
  const lx = {
    EVENT_NAMES,
    // 部分音源会校验 lx.version 决定走哪套接口，低于 2.x 会被判定为不适配
    version: "2.11.0",
    env: "desktop",
    currentScriptInfo: parseScriptMeta(script, name),
    request: sourceRequestCompat,
    on(eventName, handler) {
      if (eventName === EVENT_NAMES.request && typeof handler === "function") state.handler = handler;
      return Promise.resolve();
    },
    send(eventName, data) {
      if (eventName === EVENT_NAMES.inited) {
        state.info = data || {};
        if (finishInit) finishInit();
      }
      return Promise.resolve();
    },
    utils: {
      request: sourceRequestCompat,
      fetch: sourceRequestCompat,
      httpFetch: sourceRequestCompat,
      crypto: {
        md5: (value) => crypto.createHash("md5").update(String(value ?? "")).digest("hex"),
        sha1: (value) => crypto.createHash("sha1").update(String(value ?? "")).digest("hex"),
        sha256: (value) => crypto.createHash("sha256").update(String(value ?? "")).digest("hex"),
        // 落雪音源常用：AES 加解密（网易云 EAPI / 酷我接口都要用），缺了会直接 TypeError
        aesEncrypt: (buffer, mode, key, iv) => aesCrypt(true, buffer, mode, key, iv),
        aesDecrypt: (buffer, mode, key, iv) => aesCrypt(false, buffer, mode, key, iv),
        rsaEncrypt: (buffer, key) => crypto.publicEncrypt(
          { key: String(key ?? ""), padding: crypto.constants.RSA_PKCS1_PADDING },
          toBuffer(buffer),
        ),
        // 官方文档写的是「随机字符串」，但实际落雪返回 Buffer；返回 Buffer 兼容性最好（既能当字符串比较，也能直接做 key/iv）
        randomBytes: (size) => crypto.randomBytes(Math.max(1, Math.min(1024, Number(size) || 16))),
      },
      buffer: {
        from: (...args) => Buffer.from(...args),
        alloc: (size) => Buffer.alloc(Number(size) || 0),
        concat: (list) => Buffer.concat(Array.isArray(list) ? list.map(toBuffer) : []),
        bufToString: (buf, format) => toBuffer(buf).toString(format || "utf8"),
      },
      zlib: {
        inflate: (data) => new Promise((resolve, reject) => zlib.inflate(toBuffer(data), (err, buf) => err ? reject(err) : resolve(buf))),
        deflate: (data) => new Promise((resolve, reject) => zlib.deflate(toBuffer(data), (err, buf) => err ? reject(err) : resolve(buf))),
        inflateRaw: (data) => new Promise((resolve, reject) => zlib.inflateRaw(toBuffer(data), (err, buf) => err ? reject(err) : resolve(buf))),
      },
    },
  };
  const cerumusic = {
    NoticeCenter: () => {},
    request: sourceRequestCompat,
  };
  const moduleObject = { exports: {} };
  const sandbox = {
    lx,
    cerumusic,
    module: moduleObject,
    exports: moduleObject.exports,
    console,
    Buffer,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    AbortController,
    fetch: typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : undefined,
    crypto: crypto.webcrypto,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    setImmediate,
    queueMicrotask,
    process: { platform: process.platform, versions: process.versions, env: {} },
    navigator: { userAgent: USER_AGENT, language: "zh-CN" },
    atob: (value) => Buffer.from(String(value), "base64").toString("binary"),
    btoa: (value) => Buffer.from(String(value), "binary").toString("base64"),
  };
  sandbox.globalThis = sandbox;
  sandbox.global = sandbox;
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  return { sandbox, lx, cerumusic, moduleObject };
}

/**
 * 在 Node vm 中执行音源脚本，返回统一运行时：
 *  { kind: "lx",   sources, request(source, action, info) }
 *  { kind: "ceru", sources, musicUrl(source, musicInfo, quality) }
 */
export async function createSourceRuntime(script, name = "自定义音源") {
  if (!script || typeof script !== "string" || script.length < 20) {
    throw new Error("音源脚本无效");
  }
  const state = { handler: null, info: null };
  const built = buildSandbox(script, name, state);
  try {
    vm.runInNewContext(script, built.sandbox, {
      filename: `lx-source-${Date.now()}.js`,
      timeout: 6_000,
      displayErrors: true,
    });
  } catch (error) {
    throw new Error(`音源脚本执行失败: ${error?.message || String(error)}`);
  }

  // CeruMusic 插件：module.exports.musicUrl
  const exported = built.moduleObject.exports || {};
  if (typeof exported.musicUrl === "function" && exported.sources && typeof exported.sources === "object") {
    const sources = {};
    for (const [key, value] of Object.entries(exported.sources)) {
      if (ALLOWED_SOURCES.has(key)) sources[key] = normalizeSourceConfig(value, key);
    }
    return {
      kind: "ceru",
      name: String(exported.pluginInfo?.name || name),
      sources,
      musicUrl: (source, musicInfo, quality) =>
        withTimeout(Promise.resolve(exported.musicUrl(source, musicInfo, quality)), ACTION_TIMEOUT_MS, "音源解析超时"),
    };
  }

  // LX Music 插件：等待 inited 事件
  await withTimeout(state.initialized, RUNTIME_INIT_TIMEOUT_MS, "音源初始化超时");
  if (typeof state.handler !== "function") {
    throw new Error("音源没有注册 request 处理器");
  }
  const sources = {};
  for (const [key, value] of Object.entries((state.info && state.info.sources) || {})) {
    if (ALLOWED_SOURCES.has(key)) sources[key] = normalizeSourceConfig(value, key);
  }
  if (!Object.keys(sources).length) {
    throw new Error("音源没有声明可用平台");
  }
  return {
    kind: "lx",
    name,
    sources,
    request: (source, action, info) =>
      withTimeout(Promise.resolve(state.handler({ source, action, info })), ACTION_TIMEOUT_MS, "音源解析超时"),
  };
}

/** 补齐常见字段别名，避免音源因为缺字段而解析失败。 */
export function normalizeMusicInfo(source, input) {
  const info = { ...(input || {}) };
  // 官方规范里 musicInfo 自带来源平台，绝大多数音源靠它分流，缺了会直接解析失败
  info.source ??= source;
  // 各平台音源取字段的习惯不同（id / songmid / hash / rid / copyrightId），
  // 先挑出第一个非空值，再统一补齐所有别名 —— 否则音源读到 undefined 就直接解析失败
  const pick = (...values) => values.find((value) => value != null && value !== "") ?? "";
  const id = pick(info.id, info.songmid, info.hash, info.copyrightId, info.rid, info.mid, info.songId, info.musicId);
  info.id = pick(info.id, id);
  info.songmid = pick(info.songmid, id);
  info.hash = pick(info.hash, id);
  info.mid = pick(info.mid, info.songmid);
  info.songId = pick(info.songId, info.id);
  info.rid = pick(info.rid, info.songmid);
  info.musicId = pick(info.musicId, info.songmid);
  info.copyrightId = pick(info.copyrightId, info.id);
  info.name = pick(info.name, info.songName, info.title);
  info.songName = pick(info.songName, info.name);
  info.title = pick(info.title, info.name);
  info.singer = pick(info.singer, info.artist, info.singerName);
  info.artist = pick(info.artist, info.singer);
  info.albumName = pick(info.albumName, info.album);
  info.album = pick(info.album, info.albumName);
  info.meta = { ...(info.meta || {}) };
  info.meta.mid ??= info.songmid;
  info.meta.songmid ??= info.songmid;
  info.meta.songid ??= info.id;
  info.meta.id ??= info.id;
  info.meta.hash ??= info.hash;
  if (source === "tx") {
    info.meta.qq = { ...(info.meta.qq || {}), mid: info.songmid, songmid: info.songmid, songid: info.id };
    info.strMediaMid ??= info.songmid;
  } else if (source === "wy") {
    info.meta.wy = { ...(info.meta.wy || {}), id: info.id };
  } else if (source === "kw") {
    info.meta.kw = { ...(info.meta.kw || {}), id: info.songmid, rid: info.songmid };
  } else if (source === "kg") {
    info.meta.kg = { ...(info.meta.kg || {}), id: info.id, hash: info.hash };
  } else if (source === "mg") {
    info.meta.mg = { ...(info.meta.mg || {}), id: info.id, copyrightId: info.copyrightId };
  }
  return info;
}

function normalizeExtractedHttpUrl(text) {
  text = String(text || "").trim();
  if (!text) return "";
  text = text.replace(/\\\//g, "/").replace(/^['"]|['"]$/g, "").trim();
  if (/^\/\//.test(text)) text = "https:" + text;
  if (/^https?:\/\//i.test(text)) return text;
  const embedded = text.match(/https?:\\?\/\\?\/[^\s"'<>]+/i);
  if (embedded) return normalizeExtractedHttpUrl(embedded[0]);
  try {
    const decoded = decodeURIComponent(text);
    if (decoded !== text) return normalizeExtractedHttpUrl(decoded);
  } catch (error) { /* ignore */ }
  return "";
}

export function extractHttpUrl(value, depth = 0) {
  if (depth > 6 || value == null) return "";
  if (typeof value === "string") {
    const direct = normalizeExtractedHttpUrl(value);
    if (direct) return direct;
    try { return extractHttpUrl(JSON.parse(value), depth + 1); } catch (error) { return ""; }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractHttpUrl(item, depth + 1);
      if (found) return found;
    }
    return "";
  }
  if (typeof value === "object") {
    for (const key of ["url", "musicUrl", "music_url", "playUrl", "play_url", "audio", "src", "link", "location", "href", "file", "purl"]) {
      const found = extractHttpUrl(value[key], depth + 1);
      if (found) return found;
    }
    for (const key of ["data", "body", "result", "music", "song", "info", "response"]) {
      const found = extractHttpUrl(value[key], depth + 1);
      if (found) return found;
    }
  }
  return "";
}

function sanitizePlaybackHeaders(headers) {
  const out = {};
  const allowed = new Set(["accept", "cookie", "origin", "referer", "referrer", "user-agent"]);
  for (const [rawKey, rawValue] of Object.entries(headers || {})) {
    const key = String(rawKey || "").trim().toLowerCase();
    if (!allowed.has(key) || rawValue == null) continue;
    out[key === "referrer" ? "referer" : key] = String(rawValue);
  }
  return out;
}

export function extractPlaybackHeaders(value, depth = 0) {
  if (depth > 6 || value == null) return {};
  if (typeof value === "string") {
    try { return extractPlaybackHeaders(JSON.parse(value), depth + 1); } catch (error) { return {}; }
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = extractPlaybackHeaders(item, depth + 1);
      if (Object.keys(found).length) return found;
    }
    return {};
  }
  if (typeof value !== "object") return {};
  for (const key of ["headers", "header", "requestHeaders", "playHeaders", "audioHeaders", "proxyHeaders"]) {
    const headers = sanitizePlaybackHeaders(value[key]);
    if (Object.keys(headers).length) return headers;
  }
  for (const key of ["data", "body", "result", "music", "song", "info", "response"]) {
    const found = extractPlaybackHeaders(value[key], depth + 1);
    if (Object.keys(found).length) return found;
  }
  return {};
}

const musicUrlCache = new Map();

/** 用运行时解析一首歌的播放地址，带质量降级与缓存。 */
/** 音质降级链，顺序与 LX Music / Mineradio 一致：高档拿不到就往下退。 */
const QUALITY_FALLBACK = {
  master: ["master", "flac24bit", "hires", "flac", "320k", "128k"],
  atmos_plus: ["atmos_plus", "atmos", "master", "flac24bit", "hires", "flac", "320k", "128k"],
  atmos: ["atmos", "atmos_plus", "flac", "320k", "128k"],
  flac24bit: ["flac24bit", "hires", "flac", "320k", "128k"],
  hires: ["hires", "flac", "320k", "128k"],
  flac: ["flac", "320k", "128k"],
  "320k": ["320k", "128k"],
  "128k": ["128k"],
};

/**
 * 解析一首歌的播放地址。
 * @param {object} options exact=true 时只试请求的那一档，拿不到就返回 null——
 *   下载面板要靠这个判断「这个音源到底有没有这一档」，不能让它悄悄降到 320k
 *   再当成无损给用户看。
 */
export async function resolveMusicUrl(runtime, source, musicInfo, quality, options = {}) {
  if (!runtime || !runtime.sources) throw new Error("音源尚未就绪");
  if (!runtime.sources[source]) throw new Error(`音源不支持平台 ${source}`);
  const info = normalizeMusicInfo(source, musicInfo);
  const supported = Array.isArray(runtime.sources[source].qualitys) ? runtime.sources[source].qualitys : [];
  const requested = String(quality || "max");
  const exact = Boolean(options.exact);
  const runtimeName = String(runtime.name || "");

  const keepSupported = (list) => list.filter((item, index, all) =>
    item && (supported.length === 0 || supported.includes(item)) && all.indexOf(item) === index);

  let order;
  if (!supported.length) {
    // local 源（本地文件）没有音质概念，官方要求 info.type 为 null，只解析一次
    order = exact ? (requested === "local" ? [null] : []) : [null];
  } else if (exact) {
    // 精确探测：音源没这一档就直接说没有，不做降级
    order = supported.includes(requested) ? [requested] : [];
  } else if (/^念心音源/i.test(runtimeName)) {
    // 念心音源的 flac / master 接口经常给出不可播的文件，实测 320k / 128k 最稳
    order = keepSupported(["320k", "128k", requested, "flac"]).slice(0, 2);
  } else if (requested === "max") {
    order = keepSupported(QUALITY_FALLBACK.master).slice(0, 2);
  } else {
    order = keepSupported(QUALITY_FALLBACK[requested] || [requested, "flac", "320k", "128k"]).slice(0, 2);
  }
  if (!order.length) {
    if (exact) return null;
    order = keepSupported([...supported].reverse()).slice(0, 1);
  }

  const cacheKey = `${source}:${info.songmid || info.id || info.hash || "unknown"}:${order[0] ?? "none"}`;
  const cached = musicUrlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  const attempt = async (variants) => {
    let lastError = null;
    for (const variant of variants) {
      try {
        const raw = runtime.kind === "ceru"
          ? await runtime.musicUrl(source, info, variant)
          : await runtime.request(source, "musicUrl", { type: variant, quality: variant, musicInfo: info });
        let url = extractHttpUrl(raw);
        if (!url) throw new Error("音源未返回有效播放地址");
        // 念心音源的 mcp 域名只认 https，http 地址放进 https 页面会被当混合内容拦掉
        if (/^http:\/\/mcp\.nianxinxz\.com\//i.test(url)) url = url.replace(/^http:/i, "https:");
        const headers = extractPlaybackHeaders(raw);
        const value = { url, headers, source, quality: variant };
        // 直链有时效，缓存太久会拿到过期地址导致"点歌播不了"
        musicUrlCache.set(cacheKey, { value, expiresAt: Date.now() + 90 * 1000 });
        if (musicUrlCache.size > 120) musicUrlCache.delete(musicUrlCache.keys().next().value);
        return value;
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError || new Error("音源解析失败");
  };

  try {
    return await attempt(order);
  } catch (error) {
    if (exact) return null;
    // 高档音质全失败时退到 320k / 128k，避免"拿不到无损就整首播不了"
    const fallbackOrder = keepSupported(["320k", "128k"]).filter((item) => !order.includes(item));
    if (fallbackOrder.length) return attempt(fallbackOrder);
    throw error;
  }
}

/** 供下载面板用：音源声明支持哪些档位（local 源没有音质概念）。 */
export function sourceQualitys(runtime, source) {
  const entry = runtime?.sources?.[source];
  if (!entry) return [];
  return Array.isArray(entry.qualitys) ? [...entry.qualitys] : [];
}

