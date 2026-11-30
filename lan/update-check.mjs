/**
 * 版本更新检查：把 GitHub Releases 的最新 tag 和本地 APP_VERSION 比对。
 *
 * 这里只做「判断」和「节流」，不关心 HTTP 路由，方便单测。
 * 网络、缓存、失败退避都在这个文件里收口，server.mjs 只调用 get()。
 *
 * 约定：
 *   - 版本号允许 `v0.1` / `0.1` / `0.1.0` / `0.2.0-beta` 混写
 *   - Release 正文里写 `<!-- force-update -->`（或单独一行 `force: true`）
 *     表示这是强制更新版本，客户端不允许「忽略 / 稍后」
 *   - 缓存落盘，重启不重复打 GitHub（未鉴权只有 60 次/小时）
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

/** 正常情况 6 小时查一次（GitHub 未鉴权额度 60 次/小时，够用且不冒犯） */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
/** 失败后第一次 15 分钟重试，每次翻倍，最多退到 6 小时 */
export const FAIL_BACKOFF_BASE_MS = 15 * 60 * 1000;
export const FAIL_BACKOFF_MAX_MS = 6 * 60 * 60 * 1000;
/** 手动「检查更新」的最低间隔，防连点 */
export const MANUAL_MIN_INTERVAL_MS = 30 * 1000;
export const FETCH_TIMEOUT_MS = 8000;
export const NOTES_LIMIT = 4000;

const FORCE_MARKERS = [
  /<!--\s*force(?:[-_ ]?update)?\s*-->/i,
  /^\s*force\s*[:=]\s*true\s*$/im,
];

export function normalizeVersion(value) {
  return String(value ?? "").trim().replace(/^v/i, "");
}

function parseVersion(value) {
  const text = normalizeVersion(value).split("+")[0];
  const dash = text.indexOf("-");
  const coreText = dash === -1 ? text : text.slice(0, dash);
  const preText = dash === -1 ? "" : text.slice(dash + 1);
  const core = coreText
    .split(".")
    .map((part) => {
      const n = Number.parseInt(part, 10);
      return Number.isFinite(n) ? n : 0;
    });
  const pre = preText
    ? preText
        .split(".")
        .map((part) => part.toLowerCase())
        .filter(Boolean)
    : [];
  return { core, pre };
}

/**
 * a > b 返回 1，相等 0，a < b 返回 -1。
 * 按段比较数字，`0.10 > 0.9`；正式版大于同号预发布版（0.2.0 > 0.2.0-beta）。
 */
export function compareVersions(a, b) {
  const left = parseVersion(a);
  const right = parseVersion(b);
  const length = Math.max(left.core.length, right.core.length);
  for (let index = 0; index < length; index += 1) {
    const x = left.core[index] ?? 0;
    const y = right.core[index] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  if (!left.pre.length && !right.pre.length) return 0;
  if (!left.pre.length) return 1;
  if (!right.pre.length) return -1;
  const preLength = Math.max(left.pre.length, right.pre.length);
  for (let index = 0; index < preLength; index += 1) {
    const x = left.pre[index];
    const y = right.pre[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const dx = Number(x);
      const dy = Number(y);
      if (dx !== dy) return dx > dy ? 1 : -1;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1; // semver：数字标识符优先级低于字母标识符
    } else if (x !== y) {
      return x > y ? 1 : -1;
    }
  }
  return 0;
}

/** Release 正文是否标记为强制更新 */
export function isForcedRelease(body) {
  const text = String(body ?? "");
  return FORCE_MARKERS.some((pattern) => pattern.test(text));
}

function repoReleasesUrl(repo) {
  return `https://github.com/${repo}/releases`;
}

/** 空结果：仓库还没发过 Release，或版本号读不出来 */
export function emptyPayload(repo, currentVersion) {
  return {
    current: normalizeVersion(currentVersion),
    repo,
    latest: "",
    hasUpdate: false,
    forced: false,
    url: repoReleasesUrl(repo),
    name: "",
    notes: "",
    publishedAt: "",
    assets: [],
  };
}

/** 把 GitHub 的 release 对象翻译成前端要的形状 */
export function buildPayload(release, currentVersion, repo) {
  const base = emptyPayload(repo, currentVersion);
  if (!release) return base;

  const latest = normalizeVersion(release.tag_name || release.name || "");
  const hasUpdate = Boolean(latest) && compareVersions(latest, base.current) > 0;

  return {
    ...base,
    latest,
    hasUpdate,
    // 只有真的「有新版本」才谈强制；旧版本不发 force 就不会被追着弹
    forced: hasUpdate && isForcedRelease(release.body),
    url: String(release.html_url || base.url),
    name: String(release.name || ""),
    publishedAt: String(release.published_at || ""),
    notes: String(release.body || "").slice(0, NOTES_LIMIT),
    assets: Array.isArray(release.assets)
      ? release.assets
          .filter((asset) => asset && typeof asset === "object")
          .map((asset) => ({
            name: String(asset.name || ""),
            size: Number(asset.size) || 0,
            url: String(asset.browser_download_url || ""),
          }))
      : [],
  };
}

/**
 * 创建一个带缓存 / 节流 / 失败退避的检查器。
 *
 * 所有副作用都可注入，单测里传假的 fetcher 和 now 即可：
 *   const checker = createUpdateChecker({ repo, currentVersion, cacheFile, fetcher, now });
 */
export function createUpdateChecker(options = {}) {
  const {
    repo = "",
    currentVersion = "0.0.0",
    cacheFile = "",
    fetcher = globalThis.fetch,
    now = () => Date.now(),
    log = () => {},
    timeoutMs = FETCH_TIMEOUT_MS,
  } = options;

  let state = { checkedAt: 0, lastAttemptAt: 0, failures: 0, payload: null };
  let loaded = false;
  let inflight = null;

  function load() {
    if (loaded) return;
    loaded = true;
    if (!cacheFile) return;
    try {
      const raw = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (raw && typeof raw === "object") {
        state = {
          checkedAt: Number(raw.checkedAt) || 0,
          lastAttemptAt: Number(raw.lastAttemptAt) || 0,
          failures: Number(raw.failures) || 0,
          payload: raw.payload && typeof raw.payload === "object" ? raw.payload : null,
        };
      }
    } catch {
      // 缓存文件不存在 / 损坏都当没有缓存，不打断启动
    }
  }

  function save() {
    if (!cacheFile) return;
    try {
      mkdirSync(path.dirname(cacheFile), { recursive: true });
      const temp = `${cacheFile}.tmp`;
      writeFileSync(temp, JSON.stringify(state), "utf8");
      renameSync(temp, cacheFile); // 先写临时文件再改名，避免读到半截 JSON
    } catch (error) {
      log(`缓存写入失败：${error.message}`);
    }
  }

  /** 当前允许的最小查询间隔：成功 6 小时，失败按次数指数退避 */
  function currentInterval() {
    if (state.failures <= 0) return CHECK_INTERVAL_MS;
    return Math.min(FAIL_BACKOFF_BASE_MS * 2 ** (state.failures - 1), FAIL_BACKOFF_MAX_MS);
  }

  /**
   * 上一次「真正发过请求」的时间。
   * 失败时 checkedAt 不动（保留上次成功的时间给前端展示），如果拿 checkedAt 当节流锚点，
   * 失败后每次请求都会立刻重试，把额度打光 —— 所以退避必须挂在这个时间上。
   */
  function lastCheckAt() {
    return Math.max(state.checkedAt, state.lastAttemptAt);
  }

  function decorate(payload, source, extra = {}) {
    const anchor = lastCheckAt();
    return {
      ...payload,
      source,
      checkedAt: state.checkedAt ? new Date(state.checkedAt).toISOString() : "",
      nextCheckAt: anchor ? new Date(anchor + currentInterval()).toISOString() : "",
      ...extra,
    };
  }

  async function request() {
    if (typeof fetcher !== "function") throw new Error("当前环境没有 fetch");
    const init = {
      headers: {
        "User-Agent": `yiqi-listen/${normalizeVersion(currentVersion) || "0"}`,
        Accept: "application/vnd.github+json",
      },
    };
    // 超时保护：GitHub 偶尔会挂住，不能让检查把路由拖死
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      init.signal = AbortSignal.timeout(timeoutMs);
    }
    const response = await fetcher(`https://api.github.com/repos/${repo}/releases/latest`, init);
    // 仓库一次 Release 都没发过时是 404，这不算错误，当作「没有新版」
    if (response.status === 404) return null;
    if (!response.ok) {
      const code = response.status;
      if (code === 403 || code === 429) throw new Error("GitHub 接口限流，稍后再试");
      throw new Error(`GitHub 返回 ${code}`);
    }
    return response.json();
  }

  async function refresh(force) {
    const startedAt = now();
    state.lastAttemptAt = startedAt;
    try {
      const release = await request();
      const payload = buildPayload(release, currentVersion, repo);
      state.payload = payload;
      state.checkedAt = startedAt;
      state.failures = 0;
      save();
      return decorate(payload, "network");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      state.failures = Math.min(state.failures + 1, 8);
      save();
      log(`检查失败（连续 ${state.failures} 次）：${message}`);
      if (state.payload) {
        // 有旧结果就继续用旧的，只标记为「过期」，不把用户已知的新版本信息清掉
        return decorate(state.payload, "stale", { error: message, stale: true });
      }
      return decorate(emptyPayload(repo, currentVersion), force ? "error" : "stale", {
        error: message,
        stale: true,
      });
    } finally {
      inflight = null;
    }
  }

  return {
    /**
     * @param {{force?: boolean}} options force 仅供「关于页手动检查」使用，
     *   仍受 MANUAL_MIN_INTERVAL_MS 限制，防止用户连点把额度打光。
     */
    async get({ force = false } = {}) {
      load();
      const stamp = now();

      if (force && stamp - state.lastAttemptAt < MANUAL_MIN_INTERVAL_MS) {
        if (state.payload) return decorate(state.payload, "cache", { throttled: true });
      } else if (!force && state.payload && stamp - lastCheckAt() < currentInterval()) {
        return decorate(state.payload, "cache");
      }

      if (inflight) return inflight;
      inflight = refresh(force);
      return inflight;
    },

    /** 仅供测试/排障：直接读内存里的状态，不发请求 */
    peek() {
      load();
      return { ...state };
    },
  };
}
