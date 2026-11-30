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
const ACTION_TIMEOUT_MS = 16_000;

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

/** 音源脚本内部的 request 实现（Node fetch，带超时/重定向/JSON 解析）。 */
async function sourceRequest(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Math.min(Math.max(Number(options.timeout) || 12_000, 1000), 20_000);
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

function normalizeSourceConfig(value) {
  return {
    name: String(value?.name || "音乐"),
    type: "music",
    actions: Array.isArray(value?.actions) ? value.actions : ["musicUrl"],
    qualitys: Array.isArray(value?.qualitys) && value.qualitys.length ? value.qualitys : ["128k", "320k"],
  };
}

/** 构造音源沙箱，同时提供 lx（LX Music）与 cerumusic（CeruMusic）两种接口。 */
function buildSandbox(script, name, state) {
  let finishInit = null;
  state.initialized = new Promise((resolve) => { finishInit = resolve; });
  const lx = {
    EVENT_NAMES,
    version: "2.0.0",
    env: "desktop",
    currentScriptInfo: { name, rawScript: script },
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
      },
      buffer: {
        from: (...args) => Buffer.from(...args),
        bufToString: (buf, format) => Buffer.from(buf, "binary").toString(format || "utf8"),
      },
      zlib: {
        inflate: (data) => new Promise((resolve, reject) => zlib.inflate(data, (err, buf) => err ? reject(err) : resolve(buf))),
        deflate: (data) => new Promise((resolve, reject) => zlib.deflate(data, (err, buf) => err ? reject(err) : resolve(buf))),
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
      if (ALLOWED_SOURCES.has(key)) sources[key] = normalizeSourceConfig(value);
    }
    return {
      kind: "ceru",
      name: String(exported.pluginInfo?.name || exported.pluginInfo?.name || name),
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
    if (ALLOWED_SOURCES.has(key)) sources[key] = normalizeSourceConfig(value);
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
  const id = info.songmid ?? info.id ?? info.hash ?? info.copyrightId ?? info.rid ?? "";
  info.id ??= id;
  info.songmid ??= id;
  info.mid ??= info.songmid;
  info.songId ??= info.id;
  info.rid ??= info.songmid;
  info.musicId ??= info.songmid;
  info.name ??= info.songName ?? info.title ?? "";
  info.songName ??= info.name;
  info.title ??= info.name;
  info.singer ??= info.artist ?? info.singerName ?? "";
  info.artist ??= info.singer;
  info.albumName ??= info.album ?? "";
  info.album ??= info.albumName;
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
export async function resolveMusicUrl(runtime, source, musicInfo, quality) {
  if (!runtime || !runtime.sources) throw new Error("音源尚未就绪");
  if (!runtime.sources[source]) throw new Error(`音源不支持平台 ${source}`);
  const info = normalizeMusicInfo(source, musicInfo);
  const supported = Array.isArray(runtime.sources[source].qualitys) ? runtime.sources[source].qualitys : ["128k", "320k"];
  const requested = String(quality || "320k");
  const variants = [];
  const pushVariant = (candidate) => {
    if (variants.indexOf(candidate) < 0) variants.push(candidate);
  };
  if (requested === "max") {
    // 自动最高音质：按音源声明从高到低尝试，优先返回能拿到的最高音质
    for (const candidate of [...supported].reverse()) pushVariant(candidate);
    pushVariant("320k");
    pushVariant("128k");
  } else {
    // 手动指定音质：指定优先，随后向下回退到 320k / 128k
    for (const candidate of [requested, "320k", "128k", ...supported]) pushVariant(candidate);
  }
  const cacheKey = `${source}:${info.songmid || info.id || info.hash || "unknown"}:${variants[0]}`;
  const cached = musicUrlCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.value;

  let lastError = null;
  for (const variant of variants.slice(0, 6)) {
    try {
      const raw = runtime.kind === "ceru"
        ? await runtime.musicUrl(source, info, variant)
        : await runtime.request(source, "musicUrl", { type: variant, quality: variant, musicInfo: info });
      const url = extractHttpUrl(raw);
      if (!url) throw new Error("音源未返回有效播放地址");
      const headers = extractPlaybackHeaders(raw);
      const value = { url, headers, source, quality: variant };
      musicUrlCache.set(cacheKey, { value, expiresAt: Date.now() + 10 * 60 * 1000 });
      if (musicUrlCache.size > 120) musicUrlCache.delete(musicUrlCache.keys().next().value);
      return value;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("音源解析失败");
}
