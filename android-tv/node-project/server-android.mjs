import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "./sqlite-shim.mjs";
import { execFile } from "node:child_process";
import dns from "node:dns";
import {
  DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS,
  DEFAULT_AUTO_PLAY_NOISY_KEYWORDS,
  DEFAULT_CHILDREN_KEYWORDS,
  autoPlayExclusion,
  autoPlayNoisyExclusion,
  isChildrenSong,
  selectAutoPlayCandidate,
  songIdentity,
  songMetadataIdentity,
} from "./auto-play.mjs";
import { sourceName, sourceRevision, sourceScript } from "./tv-source.mjs";
import { qrSvg } from "./qr-code.mjs";
import { identityFromPlaylistHtml, kgSongsFromHtml, kgSongsFromJson, importKgPlaylistResolver } from "./kg-playlist.mjs";
import { createSourceRuntime, resolveMusicUrl } from "./lx-source-node.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
const dataDir = process.env.YIQI_LAN_DATA_DIR
  ? path.resolve(process.env.YIQI_LAN_DATA_DIR)
  : path.join(here, "data");
fs.mkdirSync(dataDir, { recursive: true });

const requestedPort = Number(process.env.YIQI_LAN_PORT) || 3000;
const port = Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535 ? requestedPort : 3000;
const requestedBindHost = String(process.env.YIQI_LAN_BIND || "0.0.0.0").trim();
const bindHost = requestedBindHost === "0.0.0.0" || net.isIP(requestedBindHost) ? requestedBindHost : "0.0.0.0";
const NICKNAME_RE = /^[A-Za-z0-9\u00C0-\u024F\u0370-\u1FFF\u2E80-\u2EFF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF10-\uFF19\uFF21-\uFF3A\uFF41-\uFF5A_\-\s]{1,16}$/u;
const db = new DatabaseSync(path.join(dataDir, "yiqi-lan.sqlite"));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS users (
    client_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL UNIQUE,
    banned INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    client_id TEXT NOT NULL,
    role TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS admin_account (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    username TEXT NOT NULL UNIQUE,
    password_salt TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_key TEXT NOT NULL,
    item_json TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    requester_name TEXT NOT NULL,
    pinned INTEGER NOT NULL DEFAULT 0,
    priority INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_blacklist (
    client_id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS song_blacklist (
    song_key TEXT PRIMARY KEY,
    item_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL,
    nickname TEXT NOT NULL,
    role TEXT NOT NULL,
    body TEXT NOT NULL,
    attachment_id TEXT,
    recalled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_attachments (
    id TEXT PRIMARY KEY,
    stored_name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL,
    owner_client_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS local_music (
    id TEXT PRIMARY KEY,
    stored_name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    owner_client_id TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS playback_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    song_key TEXT NOT NULL,
    item_json TEXT NOT NULL,
    source_type TEXT NOT NULL,
    played_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chart_cache (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    version INTEGER NOT NULL,
    fetched_at INTEGER NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chart_round_played (
    song_key TEXT PRIMARY KEY,
    played_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_playlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    songs_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_playlists_client ON user_playlists(client_id, id DESC);
`);
db.exec("CREATE INDEX IF NOT EXISTS idx_local_music_owner ON local_music(owner_client_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_chat_attachments_owner ON chat_attachments(owner_client_id)");
db.exec("CREATE INDEX IF NOT EXISTS idx_playback_history_recent ON playback_history(played_at DESC, id DESC)");
db.exec("CREATE INDEX IF NOT EXISTS idx_playback_history_song ON playback_history(song_key, played_at DESC)");
db.exec("PRAGMA optimize");
try {
  db.exec("ALTER TABLE users ADD COLUMN ip TEXT NOT NULL DEFAULT ''");
} catch {
  // The column already exists.
}
try {
  db.exec("ALTER TABLE messages ADD COLUMN attachment_id TEXT");
} catch {
  // The column already exists.
}
try {
  db.exec("ALTER TABLE messages ADD COLUMN recalled INTEGER NOT NULL DEFAULT 0");
} catch {
  // The column already exists.
}
try {
  db.exec("ALTER TABLE queue ADD COLUMN priority INTEGER NOT NULL DEFAULT 0");
} catch {
  // The column already exists.
}

function setting(key, fallback) {
  const found = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (found) return found.value;
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(key, String(fallback));
  return String(fallback);
}

function setSetting(key, value) {
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(key, String(value));
}

function boundedInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, Math.round(number))) : fallback;
}

function boundedNumber(value, fallback, minimum, maximum) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
}

function jsonObject(value, fallback) {
  try {
    const parsed = JSON.parse(String(value || ""));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {}
  return fallback;
}

function keywordList(value) {
  try {
    const parsed = JSON.parse(String(value || "[]"));
    if (Array.isArray(parsed)) return parsed.map((item) => String(item).trim()).filter(Boolean).slice(0, 100);
  } catch {}
  return String(value || "").split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean).slice(0, 100);
}

function autoPlayConfig() {
  const recentHistorySize = boundedInteger(setting("recent_history_size", "30"), 30, 1, 200);
  const historyMaxSize = Math.max(recentHistorySize,
    boundedInteger(setting("history_max_size", "200"), 200, 50, 500));
  return {
    autoPlayEnabled: setting("auto_play_enabled", "1") === "1",
    recentHistorySize,
    repeatCooldownMinutes: boundedInteger(setting("repeat_cooldown_minutes", "120"), 120, 0, 10_080),
    autoPlayExcludeKeywords: keywordList(setting("auto_play_exclude_keywords", JSON.stringify(DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS))),
    excludeDjInAutoPlay: setting("exclude_dj_in_auto_play", "1") === "1",
    excludeNoisyInAutoPlay: setting("exclude_noisy_in_auto_play", "1") === "1",
    autoPlayNoisyKeywords: keywordList(setting("auto_play_noisy_keywords", JSON.stringify(DEFAULT_AUTO_PLAY_NOISY_KEYWORDS))),
    childrenMode: setting("children_mode", "0") === "1",
    childrenKeywords: keywordList(setting("children_keywords", JSON.stringify(DEFAULT_CHILDREN_KEYWORDS))),
    preferChineseInAutoPlay: setting("prefer_chinese_in_auto_play", "1") === "1",
    foreignLanguageWeight: boundedNumber(setting("foreign_language_weight", "0.15"), 0.15, 0.01, 1),
    platformSourceWeights: jsonObject(setting("platform_source_weights", JSON.stringify({ tx: 1, wy: 1, kw: 1, kg: 1 })), { tx: 1, wy: 1, kw: 1, kg: 1 }),
    historyMaxSize,
    chartRefreshIntervalMinutes: boundedInteger(setting("chart_refresh_interval_minutes", "60"), 60, 5, 1_440),
    chartCacheTtlMinutes: boundedInteger(setting("chart_cache_ttl_minutes", "60"), 60, 5, 1_440),
    chartFetchLimit: boundedInteger(setting("chart_fetch_limit", "500"), 500, 50, 500),
    enableNewSongChart: setting("enable_new_song_chart", "1") === "1",
    enableRisingChart: setting("enable_rising_chart", "1") === "1",
    newSongExploreProbability: boundedNumber(setting("new_song_explore_probability", "0.3"), 0.3, 0, 1),
    unplayedSongProbability: boundedNumber(setting("unplayed_song_probability", "0.5"), 0.5, 0, 1),
    otherSongProbability: boundedNumber(setting("other_song_probability", "0.2"), 0.2, 0, 1),
    chartSourceWeights: jsonObject(setting("chart_source_weights", JSON.stringify({ hot: 0.5, new: 0.25, rising: 0.25 })), { hot: 0.5, new: 0.25, rising: 0.25 }),
    preferUnplayedInCurrentRound: setting("prefer_unplayed_current_round", "1") === "1",
  };
}

function autoPlayRuntimeEnabled() {
  return process.env.YIQI_DISABLE_AUTO_POPULAR !== "1" && autoPlayConfig().autoPlayEnabled;
}

const autoPlayLogFile = path.join(dataDir, "auto-play.log");
function autoPlayLog(event, details = {}) {
  const entry = { time: new Date().toISOString(), event, ...details };
  const line = `[auto-play] ${JSON.stringify(entry)}`;
  console.info(line);
  try {
    if (fs.existsSync(autoPlayLogFile) && fs.statSync(autoPlayLogFile).size > 1_000_000) {
      const previous = `${autoPlayLogFile}.1`;
      try { fs.unlinkSync(previous); } catch {}
      fs.renameSync(autoPlayLogFile, previous);
    }
    fs.appendFileSync(autoPlayLogFile, `${line}\n`, "utf8");
  } catch {}
}

function passwordDigest(password, salt) {
  return crypto.scryptSync(password, salt, 64).toString("hex");
}

if (!db.prepare("SELECT id FROM admin_account WHERE id = 1").get()) {
  const salt = crypto.randomBytes(16).toString("hex");
  db.prepare("INSERT INTO admin_account (id, username, password_salt, password_hash, updated_at) VALUES (1, ?, ?, ?, ?)")
    .run("admin", salt, passwordDigest("admin", salt), Date.now());
}

setting("room_name", "一起听 · 局域网点歌房");
setting("allow_skip", "1");
setting("repeat_one", "0");
setting("allow_repeat_one", "1");
setting("scheduled_shutdown_at", "0");
const builtinSourceRevision = Number(setting("source_revision", "0")) || 0;
if (builtinSourceRevision < sourceRevision && !String(setting("source_list", ""))) {
  setSetting("source_revision", String(sourceRevision));
  setSetting("source_name", sourceName);
  setSetting("source_script", sourceScript);
}
// 多音源列表：首次启动迁移旧单音源配置，或初始化默认长青音源
ensureSourceList();
setting("auto_play_enabled", "1");
setting("recent_history_size", "30");
setting("repeat_cooldown_minutes", "120");
setting("auto_play_exclude_keywords", JSON.stringify(DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS));
setting("exclude_dj_in_auto_play", "1");
setting("exclude_noisy_in_auto_play", "1");
setting("auto_play_noisy_keywords", JSON.stringify(DEFAULT_AUTO_PLAY_NOISY_KEYWORDS));
setting("children_mode", "0");
setting("children_keywords", JSON.stringify(DEFAULT_CHILDREN_KEYWORDS));
setting("allow_user_admin", "0");
setting("prefer_chinese_in_auto_play", "1");
setting("foreign_language_weight", "0.15");
setting("platform_source_weights", JSON.stringify({ tx: 1, wy: 1, kw: 1, kg: 1 }));
setting("history_max_size", "200");
setting("chart_refresh_interval_minutes", "60");
setting("chart_cache_ttl_minutes", "60");
setting("chart_fetch_limit", "500");
// 旧版本默认每榜 200，自动迁移到 500（用户自定义过的高于 200 的值不受影响）
if (setting("chart_fetch_limit", "500") === "200") setSetting("chart_fetch_limit", "500");
setting("phone_play_pause_enabled", "1");
setting("phone_volume_enabled", "1");
setting("phone_source_enabled", "1");
setting("lyrics_translation_enabled", "1");
setting("music_crossfade_enabled", "1");
setting("music_crossfade_seconds", "4");
setting("allow_seek_progress", "0");
setting("playback_quality", "max");
setting("allow_quality_change", "1");
// 默认播放最高音质：旧设备若还是默认 320k，升级后统一迁移为最高
if (setting("playback_quality", "max") === "320k") setSetting("playback_quality", "max");
setting("lyrics_offset_ms", "0");
setting("low_power_mode", "auto");
setting("lyrics_line_count", "5");
setting("lyrics_effects_enabled", "1");
// v2.16 一次性迁移：早期因为"歌词太暗"把「歌词效果」关掉之后，
// 这个 0 会一直存在数据库里跟着升级走，用户重装后只会觉得"扫光丢了"。
// 这里统一打开一次，之后用户再自己关就会记住，不会被反复覆盖。
if (setting("migrate_lyrics_effects_v216", "0") !== "1") {
  setSetting("lyrics_effects_enabled", "1");
  setSetting("migrate_lyrics_effects_v216", "1");
}
// 大屏等比缩放的留边百分比：100 = 铺满整屏（投影仪无过扫描时用这个），
// 96 / 92 给老电视留 overscan 安全边。以前写死 0.96，投影仪白丢 4% 画面。
setting("screen_overscan", "100");
setting("lyrics_cover_anim_enabled", "1");
setting("enable_new_song_chart", "1");
setting("enable_rising_chart", "1");
setting("new_song_explore_probability", "0.3");
setting("unplayed_song_probability", "0.5");
setting("other_song_probability", "0.2");
setting("chart_source_weights", JSON.stringify({ hot: 0.5, new: 0.25, rising: 0.25 }));
setting("prefer_unplayed_current_round", "1");

const hostTokenFile = path.join(dataDir, "host-token.txt");
const hostToken = fs.existsSync(hostTokenFile)
  ? fs.readFileSync(hostTokenFile, "utf8").trim()
  : crypto.randomBytes(32).toString("hex");
if (!fs.existsSync(hostTokenFile)) fs.writeFileSync(hostTokenFile, hostToken, { encoding: "utf8", mode: 0o600 });
const localMusicDir = path.join(dataDir, "local-music");
fs.mkdirSync(localMusicDir, { recursive: true });
const chatFilesDir = path.join(dataDir, "chat-files");
fs.mkdirSync(chatFilesDir, { recursive: true });

let lastStatusBroadcastAt = 0;
let playback = {
  current: null,
  playbackId: "",
  status: "idle",
  startedAt: 0,
  position: 0,
  duration: 0,
  updatedAt: Date.now(),
};
let popularLoading = false;
let pendingAutoNext = null;
let lyricsModeTick = 0;
let playPauseTick = 0;
let volumeTick = 0;
let lyricsTranslationTick = 0;
let musicCrossfadeTick = 0;
let seekTick = 0;
let seekTarget = 0;
let qualityTick = 0;
// 卡顿自动降档的记录：from = 降档前的原始音质，to = 我们改成的档位。
// 换歌时如果用户没动过音质设置，就还原回 from。
let stallDowngradeFrom = "";
let stallDowngradeTo = "";
let lyricsOffsetTick = 0;
let currentQualitySupport = { songKey: "", qualities: [], checkedAt: 0 };
const qualityDetectBusy = new Map();
let currentVolume = 50;
let lastRecordedPlaybackId = "";
let chartRefreshPromise = null;
let lastChartRefreshAttemptAt = 0;
const eventClients = new Set();
const detectedLanAddresses = Object.values(os.networkInterfaces()).flat().filter((item) =>
  item && item.family === "IPv4" && !item.internal && !item.address.startsWith("169.254.")
).map((item) => item.address);
const lanAddresses = bindHost === "0.0.0.0" ? detectedLanAddresses : [bindHost];
let chartSnapshot = loadChartSnapshot();
const sourceImportTokens = new Map();

let dnsConfigured = false;
function configureDns() {
  if (dnsConfigured) return;
  try {
    for (const key of ["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy", "ALL_PROXY", "all_proxy"]) {
      try { delete process.env[key]; } catch (error) { /* ignore */ }
    }
  } catch (error) { /* ignore */ }
  try {
    dns.setDefaultResultOrder("ipv4first");
  } catch (error) {
    console.error("dns.setDefaultResultOrder failed", error && error.message ? error.message : error);
  }
  try {
    if (typeof net.setDefaultAutoSelectFamily === "function") net.setDefaultAutoSelectFamily(true);
  } catch (error) {
    console.error("net.setDefaultAutoSelectFamily failed", error && error.message ? error.message : error);
  }
  try {
    dns.setServers(["223.5.5.5", "119.29.29.29", "114.114.114.114", "8.8.8.8"]);
    dnsConfigured = true;
  } catch (error) {
    console.error("dns.setServers failed", error && error.message ? error.message : error);
  }
}

function friendlyFetchError(error) {
  const message = error && error.message ? String(error.message) : String(error);
  if (/fetch failed|ENOTFOUND|EAI_AGAIN|getaddrinfo|ECONNRESET|UND_ERR_CONNECT/i.test(message)) {
    return "网络无法访问外网，请检查电视网络连接";
  }
  if (/abort|timeout/i.test(message)) return "网络请求超时";
  return message;
}

let connectivityProbe = { checkedAt: 0, results: {} };
async function probeConnectivity() {
  const now = Date.now();
  if (connectivityProbe.checkedAt && now - connectivityProbe.checkedAt < 60_000) return connectivityProbe.results;
  const results = {};
  const tests = {
    baidu: "https://www.baidu.com/",
    biliSearch: "https://search.bilibili.com/all?keyword=test",
    music163: "https://music.163.com/",
  };
  for (const [key, testUrl] of Object.entries(tests)) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      const response = await fetch(testUrl, { headers: commonHeaders, signal: controller.signal, redirect: "follow" });
      clearTimeout(timer);
      results[key] = response.ok ? "ok" : "http-" + response.status;
    } catch (error) {
      results[key] = friendlyFetchError(error);
    }
  }
  connectivityProbe = { checkedAt: now, results, ok: Object.values(results).every((value) => value === "ok") };
  return results;
}

// ---------- 多音源列表 ----------
const MAX_SOURCE_LIST_SIZE = 10;
const LX_SOURCE_SIGNATURE = /globalThis\.lx|EVENT_NAMES|lx\.on|cerumusic|module\.exports|pluginInfo/;

function makeSourceId() {
  return `s_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function loadSourceList() {
  const raw = String(setting("source_list", "") || "");
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed
          .filter((item) => item && typeof item === "object" && String(item.code || "").length >= 20)
          .slice(0, MAX_SOURCE_LIST_SIZE);
        if (valid.length) return valid;
      }
    } catch (error) { /* 配置损坏时走迁移 */ }
  }
  // 迁移旧单音源配置
  const legacyCode = String(setting("source_script", "") || "");
  const legacyName = String(setting("source_name", "") || "");
  let list;
  if (legacyCode.length >= 20) {
    list = [{
      id: makeSourceId(),
      name: legacyName || "自定义音源",
      code: legacyCode,
      revision: Number(setting("source_revision", "0")) || 0,
      enabled: true,
    }];
  } else if (sourceScript && sourceScript.length >= 20) {
    list = [{
      id: makeSourceId(),
      name: sourceName,
      code: sourceScript,
      revision: sourceRevision,
      enabled: true,
    }];
  } else {
    // 无内置音源版本：不创建任何默认音源，等待用户手动添加
    return [];
  }
  setSetting("source_list", JSON.stringify(list));
  return list;
}

function ensureSourceList() {
  return loadSourceList();
}

function saveSourceList(list) {
  const trimmed = (Array.isArray(list) ? list : []).slice(0, MAX_SOURCE_LIST_SIZE);
  setSetting("source_list", JSON.stringify(trimmed));
  // 同步旧单音源字段（主音源），并递增 revision 通知电视端重载
  const primary = trimmed.find((entry) => entry.enabled !== false) || trimmed[0] || null;
  setSetting("source_name", primary ? primary.name : "");
  setSetting("source_script", primary ? primary.code : "");
  setSetting("source_revision", String((Number(setting("source_revision", "0")) || 0) + 1));
  broadcast();
  return trimmed;
}

// ---------- 多音源运行时 ----------
const sourceRuntimes = new Map();
const sourceRuntimeErrors = new Map();

async function getSourceRuntimeForEntry(entry) {
  const revision = Number(entry.revision || 0);
  const cached = sourceRuntimes.get(entry.id);
  if (cached && cached.revision === revision) return cached.runtime;
  try {
    const runtime = await createSourceRuntime(entry.code, entry.name || "自定义音源");
    sourceRuntimes.set(entry.id, { revision, runtime });
    sourceRuntimeErrors.delete(entry.id);
    return runtime;
  } catch (error) {
    // 加载失败也缓存（5 分钟内不重试），避免每次解析请求都卡在失败的音源初始化上
    sourceRuntimeErrors.set(entry.id, error && error.message ? error.message : String(error));
    sourceRuntimes.set(entry.id, { revision, runtime: null, failedAt: Date.now() });
    return null;
  }
}

async function getEnabledSourceRuntimes(source, limit = 3) {
  const list = loadSourceList();
  const entries = list.filter((entry) => entry.enabled !== false);
  const runtimes = await Promise.all(entries.map((entry) => getSourceRuntimeForEntry(entry)));
  return entries.map((entry, index) => ({ entry, runtime: runtimes[index] }))
    .filter((item) => item.runtime)
    .filter((item) => !source || !item.runtime.sources || item.runtime.sources[source])
    .slice(0, limit);
}

async function getPrimarySourceRuntime() {
  const enabled = await getEnabledSourceRuntimes();
  return enabled.length ? enabled[0].runtime : null;
}

function sourceListMetadata() {
  return loadSourceList().map((entry, index) => ({
    id: entry.id,
    name: entry.name || "未命名音源",
    enabled: entry.enabled !== false,
    primary: index === 0,
    revision: Number(entry.revision || 0),
    codeLength: String(entry.code || "").length,
  }));
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function clientIp(request) {
  const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (forwarded || request.socket.remoteAddress || "").replace(/^::ffff:/, "");
}

function sessionFrom(request) {
  const raw = request.headers.authorization?.replace(/^Bearer\s+/i, "").trim();
  if (!raw) return null;
  const session = db.prepare(`
    SELECT s.client_id AS clientId, s.role, u.nickname, COALESCE(u.banned, 0) AS banned
    FROM sessions s
    LEFT JOIN users u ON u.client_id = s.client_id
    WHERE s.token_hash = ?
  `).get(sha256(raw));
  if (!session) return null;
  db.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").run(Date.now(), sha256(raw));
  return session;
}

function isHost(request, url) {
  if (request.headers["x-host-token"] === hostToken || url.searchParams.get("host") === hostToken) return true;
  return sessionFrom(request)?.role === "admin";
}

function requireUser(request, response) {
  const session = sessionFrom(request);
  if (!session) {
    json(response, 401, { error: "请先进入房间" });
    return null;
  }
  if (session.banned) {
    json(response, 403, { error: "你已被管理员移出房间" });
    return null;
  }
  return session;
}

function requireAdmin(request, response) {
  const session = requireUser(request, response);
  if (!session) return null;
  if (session.role !== "admin") {
    json(response, 403, { error: "需要管理员权限" });
    return null;
  }
  return session;
}

function allowUserAdminEnabled() {
  return setting("allow_user_admin", "0") === "1";
}

function canUseAdmin(session) {
  return Boolean(session) && (session.role === "admin" || allowUserAdminEnabled());
}

function requireAdminCapable(request, response) {
  const session = requireUser(request, response);
  if (!session) return null;
  if (!canUseAdmin(session)) {
    json(response, 403, { error: "管理员尚未开放普通用户管理权限" });
    return null;
  }
  return session;
}

function json(response, status, value, extraHeaders = {}) {
  const body = JSON.stringify(value);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
    ...extraHeaders,
  });
  response.end(body);
}

async function readJson(request, maxBytes = 200_000) {
  let bytes = 0;
  const chunks = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new Error("请求内容过大");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}

function resolveSongCover(item) {
  if (!item || typeof item !== "object") return "";
  const existing = String(item.coverUrl || "").trim();
  if (existing) return existing.replace(/^http:/, "https:");
  const raw = item.rawInfo && typeof item.rawInfo === "object" ? item.rawInfo : {};
  const source = String(item.sourceKey || item.source || raw.source || "");
  let pic = "";
  if (source === "tx") {
    const mid = raw.albummid || (raw.album && raw.album.mid) || raw.albumMid || "";
    if (mid) return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${mid}.jpg?max_age=2592000`;
  } else if (source === "wy") {
    pic = (raw.al && raw.al.picUrl) || (raw.album && raw.album.picUrl) || raw.albumPicUrl || raw.picUrl || "";
  } else if (source === "kw") {
    pic = raw.pic || raw.albumpic || raw.albumPic || raw.web_albumpic_short || raw.pic_300 || "";
  } else if (source === "kg") {
    pic = raw.imgurl || raw.img || raw.Image || raw.album_img || "";
    if (pic) pic = pic.replace("{size}", "400");
  } else if (source === "mg") {
    pic = (raw.imgItems && raw.imgItems[0] && raw.imgItems[0].img) || (raw.albums && raw.albums[0] && raw.albums[0].largePic) || raw.album_pic || raw.pic || "";
  }
  return String(pic || "").replace(/^http:/, "https:");
}

function songKey(song) {
  return songIdentity(song);
}

function sanitizeQueueItem(item) {
  if (!item || typeof item !== "object") return null;
  const title = String(item.title || "").trim();
  if (!title) return null;
  const cleaned = { ...item };
  if (cleaned.audioUrl != null && cleaned.audioUrl !== "") {
    const raw = String(cleaned.audioUrl).trim();
    if (!raw.startsWith("/api/")) {
      let parsed;
      try { parsed = new URL(raw); } catch { throw new Error("歌曲播放地址格式不安全"); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("歌曲播放地址仅支持 http/https");
    }
    cleaned.audioUrl = raw;
  }
  cleaned.coverUrl = resolveSongCover(cleaned) || String(cleaned.coverUrl || "");
  return cleaned;
}

function recentPlaybackHistory(limit = autoPlayConfig().historyMaxSize) {
  return db.prepare(`
    SELECT song_key AS identity, item_json AS itemJson, source_type AS sourceType, played_at AS playedAt
    FROM playback_history
    ORDER BY played_at DESC, id DESC
    LIMIT ?
  `).all(limit).map((entry) => {
    try { return { ...entry, item: JSON.parse(entry.itemJson) }; }
    catch { return { ...entry, item: null }; }
  });
}

function recordPlaybackHistory(item) {
  if (!item || !playback.playbackId || lastRecordedPlaybackId === playback.playbackId) return;
  const config = autoPlayConfig();
  const identity = songKey(item);
  const sourceType = item.requesterId === "__popular__" ? "auto" : "user";
  db.prepare("INSERT INTO playback_history (song_key, item_json, source_type, played_at) VALUES (?, ?, ?, ?)")
    .run(identity, JSON.stringify(item), sourceType, Date.now());
  db.prepare(`
    DELETE FROM playback_history
    WHERE id NOT IN (SELECT id FROM playback_history ORDER BY played_at DESC, id DESC LIMIT ?)
  `).run(config.historyMaxSize);
  lastRecordedPlaybackId = playback.playbackId;
  if (sourceType === "auto") {
    db.prepare("INSERT INTO chart_round_played (song_key, played_at) VALUES (?, ?) ON CONFLICT(song_key) DO UPDATE SET played_at=excluded.played_at")
      .run(songMetadataIdentity(item), Date.now());
  }
  autoPlayLog("playback-recorded", { identity, sourceType, title: item.title || "", artist: item.artist || "" });
}

function parseQueueRow(row) {
  return {
    ...JSON.parse(row.item_json),
    queueId: row.id,
    songKey: row.song_key,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    pinned: Boolean(row.pinned),
    priority: Number(row.priority) || 0,
    createdAt: row.created_at,
  };
}

function queueItems() {
  return db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, id ASC").all().flatMap((row) => {
    try { return [parseQueueRow(row)]; } catch { return []; }
  });
}

function onlineCount() {
  const cutoff = Date.now() - 65_000;
  return db.prepare("SELECT COUNT(DISTINCT client_id) AS count FROM sessions WHERE last_seen > ?").get(cutoff).count;
}

// 今日已播（0 点起算的本地当日播放次数）。用于大屏「今日已播」统计卡片。
function playedToday() {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return db.prepare("SELECT COUNT(*) AS count FROM playback_history WHERE played_at >= ?").get(start.getTime()).count;
}

function messages() {
  return db.prepare(`
    SELECT m.id, m.client_id AS clientId, m.nickname, m.role, m.body,
      m.recalled, m.created_at AS createdAt,
      a.id AS attachmentId, a.original_name AS attachmentName,
      a.mime_type AS attachmentMime, a.size AS attachmentSize, a.kind AS attachmentKind
    FROM messages m
    LEFT JOIN chat_attachments a ON a.id = m.attachment_id
    ORDER BY m.id DESC
    LIMIT 100
  `).all().reverse().map((message) => ({
    ...message,
    recalled: Boolean(message.recalled),
    attachmentUrl: message.attachmentId ? `/api/chat/file/${message.attachmentId}` : "",
  }));
}

function members() {
  const cutoff = Date.now() - 65_000;
  return db.prepare(`
    SELECT u.client_id AS clientId, u.nickname, u.ip, MAX(s.last_seen) AS lastSeen
    FROM sessions s
    JOIN users u ON u.client_id = s.client_id
    WHERE s.last_seen > ? AND u.banned = 0
    GROUP BY u.client_id, u.nickname, u.ip
    ORDER BY lastSeen DESC
  `).all(cutoff);
}

function scheduledShutdownAt() {
  const value = Number(setting("scheduled_shutdown_at", "0"));
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function saveScheduledShutdown(value) {
  const scheduledAt = Number(value);
  if (!Number.isFinite(scheduledAt) || scheduledAt < Date.now() + 5_000 || scheduledAt > Date.now() + 7 * 24 * 60 * 60_000) {
    throw new Error("定时关闭时间需要设置在 5 秒后至 7 天内");
  }
  setSetting("scheduled_shutdown_at", String(Math.round(scheduledAt)));
  broadcast();
  return Math.round(scheduledAt);
}

function cancelScheduledShutdown() {
  setSetting("scheduled_shutdown_at", "0");
  broadcast();
}

function publicState() {
  return {
    roomName: setting("room_name", "一起听 · 局域网点歌房"),
    allowSkip: setting("allow_skip", "1") === "1",
    allowRepeatOne: setting("allow_repeat_one", "1") === "1",
    repeatOne: setting("repeat_one", "0") === "1",
    scheduledShutdownAt: scheduledShutdownAt(),
    autoPlayEnabled: autoPlayRuntimeEnabled(),
    queue: queueItems(),
    playback,
    online: onlineCount(),
    playedToday: playedToday(),
    members: members(),
    messages: messages(),
    sourceRevision: Number(setting("source_revision", "0")) || 0,
    sourceName: setting("source_name", ""),
    sourceList: sourceListMetadata(),
    allowUserAdmin: allowUserAdminEnabled(),
    childrenMode: autoPlayConfig().childrenMode,
    theme: setting("theme", "dark"),
    lyricsBgUrl: setting("lyrics_bg_url", ""),
    lyricsTranslationEnabled: setting("lyrics_translation_enabled", "1") === "1",
    lyricsTranslationTick,
    lyricsBgOpacity: boundedNumber(setting("lyrics_bg_opacity", "90"), 90, 0, 100),
    lyricsLineCount: boundedInteger(setting("lyrics_line_count", "5"), 5, 1, 8),
    lyricsEffectsEnabled: setting("lyrics_effects_enabled", "1") === "1",
    progressStyle: setting("progress_style", "wave"),
    screenOverscan: boundedInteger(setting("screen_overscan", "100"), 100, 88, 100),
    tvEnv: jsonObject(setting("tv_env", "{}"), null),
    lyricsLowPower: setting("lyrics_low_power", "auto"),
    lyricsModeTick,
    playPauseTick,
    volumeTick,
    musicCrossfadeEnabled: setting("music_crossfade_enabled", "1") === "1",
    musicCrossfadeSeconds: boundedInteger(setting("music_crossfade_seconds", "4"), 4, 2, 8),
    musicCrossfadeTick,
    allowSeek: setting("allow_seek_progress", "0") === "1",
    seekTick,
    seekTarget,
    playbackQuality: setting("playback_quality", "max"),
    qualityTick,
    allowQualityChange: setting("allow_quality_change", "1") === "1",
    lyricsOffsetMs: boundedInteger(setting("lyrics_offset_ms", "0"), 0, -10000, 10000),
    lyricsOffsetTick,
    availableQualities: (() => {
      const currentKey = playback && playback.current ? String(playback.current.songKey || "") : "";
      return currentQualitySupport.songKey === currentKey ? currentQualitySupport.qualities : [];
    })(),
    lowPowerMode: setting("low_power_mode", "auto"),
    nextUp: peekNextPlaybackItem(),
    volume: currentVolume,
    phonePlayPauseEnabled: setting("phone_play_pause_enabled", "1") === "1",
    phoneVolumeEnabled: setting("phone_volume_enabled", "1") === "1",
    phoneSourceEnabled: setting("phone_source_enabled", "1") === "1",
    lanUrls: lanAddresses.map((address) => `http://${address}:${port}/`),
    serverTime: Date.now(),
    netStatus: connectivityProbe.checkedAt
      ? { ok: connectivityProbe.ok !== false, checkedAt: connectivityProbe.checkedAt, detail: connectivityProbe.results }
      : { ok: true, checkedAt: 0, detail: {} },
    chart: chartStatus(),
  };
}

function broadcast() {
  const data = `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
  for (const response of eventClients) {
    try { response.write(data); } catch { eventClients.delete(response); }
  }
}

// 换歌时把"卡顿降档"改掉的音质还原回去。
// 只在当前档位仍是我们改的那一档时才还原 —— 期间用户手动改过就尊重用户。
// 这里刻意不动 qualityTick：客户端会因为 tick 变化去重载当前歌曲，
// 而换歌本来就紧跟着发生，多一次重载只会打架。
function restoreStallQuality() {
  if (!stallDowngradeFrom) return;
  const from = stallDowngradeFrom;
  const to = stallDowngradeTo;
  stallDowngradeFrom = "";
  stallDowngradeTo = "";
  if (to && String(setting("playback_quality", "max")) !== String(to)) return;
  setSetting("playback_quality", from);
  console.log("[playback] restore quality after stall downgrade ->", from);
}

function advancePlayback() {
  restoreStallQuality();
  const row = db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, id ASC LIMIT 1").get();
  if (!row) {
    const pending = pendingAutoNext;
    pendingAutoNext = null;
    if (pending && pending.current && autoPlayRuntimeEnabled()) {
      playback = {
        current: pending.current,
        playbackId: crypto.randomUUID(),
        status: "loading",
        startedAt: 0,
        position: 0,
        duration: 0,
        updatedAt: Date.now(),
      };
      broadcast();
      return null;
    }
    playback = { current: null, playbackId: "", status: "idle", startedAt: 0, position: 0, duration: 0, updatedAt: Date.now() };
    broadcast();
    if (autoPlayRuntimeEnabled()) {
      setTimeout(() => void startPopularIfIdle(), 250);
    }
    return null;
  }
  db.prepare("DELETE FROM queue WHERE id = ?").run(row.id);
  playback = {
    current: parseQueueRow(row),
    playbackId: crypto.randomUUID(),
    status: "loading",
    startedAt: 0,
    position: 0,
    duration: 0,
    updatedAt: Date.now(),
  };
  broadcast();
  return playback.current;
}

// 预估下一首（供电视端预加载 + 自然过渡）：单曲循环或队列为空时返回 null
function peekNextPlaybackItem() {
  if (setting("repeat_one", "0") === "1") return null;
  const row = db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, id ASC LIMIT 1").get();
  if (row) return parseQueueRow(row);
  return pendingAutoNext ? pendingAutoNext.current : null;
}

function createSession(clientId, role) {
  const token = newToken();
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, client_id, role, created_at, last_seen) VALUES (?, ?, ?, ?, ?)")
    .run(sha256(token), clientId, role, now, now);
  return token;
}

const commonHeaders = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
  referer: "https://y.qq.com/",
};

async function fetchJson(url, headers = {}) {
  const response = await fetch(url, { headers: { ...commonHeaders, ...headers }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length")) || 0;
  if (length > 8_000_000) throw new Error("平台响应内容过大");
  const text = await response.text();
  if (Buffer.byteLength(text) > 8_000_000) throw new Error("平台响应内容过大");
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

function artists(value) {
  if (!Array.isArray(value)) return "";
  return value.map((item) => typeof item === "string" ? item : String(item?.name ?? item?.SingerName ?? "")).filter(Boolean).join(" / ");
}

function durationText(value, milliseconds = false) {
  let seconds = Number(value) || 0;
  if (milliseconds) seconds /= 1000;
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

async function searchKg(query, limit) {
  const body = await fetchJson(`https://songsearch.kugou.com/song_search_v2?keyword=${encodeURIComponent(query)}&page=1&pagesize=${limit}&userid=0&platform=WebFilter&filter=2&iscorrection=1`);
  return (body?.data?.lists ?? []).slice(0, limit).map((item) => ({
    type: "music", id: String(item.Audioid), title: item.SongName, artist: artists(item.Singers) || item.SingerName,
    album: item.AlbumName || "酷狗音乐", duration: durationText(item.Duration), sourceKey: "kg", sourceName: "酷狗音乐",
    coverUrl: String(item.Image || "").replace("{size}", "800").replace(/^http:/, "https:"),
    rawInfo: { ...item, hash: item.FileHash, songmid: item.Audioid, source: "kg" },
  }));
}

async function searchWy(query, limit) {
  let body = null;
  try {
    body = await fetchJson(`https://music.163.com/api/cloudsearch/pc?csrf_token=&s=${encodeURIComponent(query)}&type=1&offset=0&total=true&limit=${limit}`, { referer: "https://music.163.com/" });
  } catch (error) { /* 接口限流时退回旧接口 */ }
  if (!body || !body.result) {
    try {
      body = await fetchJson(`https://music.163.com/api/search/get/web?csrf_token=&s=${encodeURIComponent(query)}&type=1&offset=0&total=true&limit=${limit}`, { referer: "https://music.163.com/" });
    } catch (error) { /* ignore */ }
  }
  return (body?.result?.songs ?? []).map((item) => ({
    type: "music", id: String(item.id), title: item.name, artist: artists(item.artists) || artists(item.ar), album: (item.album?.name || item.al?.name) || "网易云音乐",
    duration: durationText(item.duration || item.dt, true), sourceKey: "wy", sourceName: "网易云音乐",
    coverUrl: String(item.album?.picUrl || item.al?.picUrl || "").replace(/^http:/, "https:").replace(/(\?.*)?$/, (match) => match ? match + "&param=800y800" : "?param=800y800"),
    rawInfo: { ...item, songmid: item.id, source: "wy" },
  }));
}

async function searchTx(query, limit) {
  const body = await fetchJson(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=${limit}&w=${encodeURIComponent(query)}&format=json`);
  return (body?.data?.song?.list ?? []).map((item) => ({
    type: "music", id: String(item.songmid), title: item.songname, artist: artists(item.singer), album: item.albumname || "QQ音乐",
    duration: durationText(item.interval), sourceKey: "tx", sourceName: "QQ音乐",
    coverUrl: item.albummid ? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${item.albummid}.jpg?max_age=2592000` : "",
    rawInfo: { ...item, songmid: item.songmid, source: "tx" },
  }));
}

async function searchKw(query, limit) {
  const body = await fetchJson(`https://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(query)}&pn=0&rn=${limit}&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1`);
  return (body?.abslist ?? []).map((item) => {
    const id = String(item.MUSICRID || "").replace("MUSIC_", "");
    const cover = String(item.web_albumpic_short || "").replace(/^\/+/, "");
    return {
      type: "music", id, title: item.SONGNAME, artist: item.ARTIST, album: item.ALBUM || "酷我音乐",
      duration: durationText(item.DURATION), sourceKey: "kw", sourceName: "酷我音乐",
      coverUrl: cover ? `https://img1.kuwo.cn/star/albumcover/800/${cover}` : "",
      rawInfo: { ...item, songmid: id, source: "kw" },
    };
  });
}

async function searchMg(query, limit) {
  const searchSwitch = encodeURIComponent(JSON.stringify({ song: 1, album: 0, singer: 0, tagSong: 0, mvSong: 0, songlist: 0, bestShow: 0 }));
  const body = await fetchJson(`https://app.c.nf.migu.cn/MIGUM2.0/v1.0/content/search_all.do?isCopyright=1&isCorrect=1&pageNo=1&pageSize=${limit}&searchSwitch=${searchSwitch}&sort=0&text=${encodeURIComponent(query)}`);
  return (body?.songResultData?.resultList ?? []).flat().map((item) => ({
    type: "music", id: String(item.copyrightId || item.contentId || item.id), title: item.name, artist: artists(item.singers),
    album: item.albums?.[0]?.name || "咪咕音乐", duration: durationText(item.duration), sourceKey: "mg", sourceName: "咪咕音乐",
    coverUrl: item.imgItems?.[0]?.img || item.albums?.[0]?.largePic || "", rawInfo: { ...item, songmid: item.contentId || item.id, source: "mg" },
  }));
}

const musicSearchers = { tx: searchTx, wy: searchWy, kw: searchKw, kg: searchKg, mg: searchMg };

function extractSongList(value, depth = 0) {
  if (depth > 5 || value == null) return [];
  if (Array.isArray(value)) {
    const objects = value.filter((item) => item && typeof item === "object");
    if (objects.some((item) => item.title || item.name || item.songName || item.songname)) return objects;
    for (const item of objects) {
      const nested = extractSongList(item, depth + 1);
      if (nested.length) return nested;
    }
    return [];
  }
  if (typeof value !== "object") return [];
  for (const key of ["songs", "list", "results", "items", "tracks", "data", "result"]) {
    if (key in value) {
      const nested = extractSongList(value[key], depth + 1);
      if (nested.length) return nested;
    }
  }
  return [];
}

function isPrivateHostname(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (/^(127|10|0|169\.254)\./.test(host) || /^192\.168\./.test(host)) return true;
  const match172 = host.match(/^172\.(\d+)\./);
  return Boolean(match172 && Number(match172[1]) >= 16 && Number(match172[1]) <= 31);
}

async function searchQishui(query, limit = 30) {
  const template = setting("qishui_search_url", "").trim();
  if (!template) throw new Error("管理员尚未配置汽水音乐搜索接口");
  const target = new URL(template.replaceAll("{keyword}", encodeURIComponent(query)));
  if (target.protocol !== "https:" || isPrivateHostname(target.hostname)) throw new Error("汽水音乐搜索接口地址不安全");
  const body = await fetchJson(target.toString(), { referer: "https://www.qishui.com/" });
  return extractSongList(body).slice(0, limit).flatMap((item, index) => {
    const title = String(item.title ?? item.name ?? item.songName ?? item.songname ?? "").trim();
    if (!title) return [];
    const artist = item.artist ?? item.singer ?? item.author ?? item.artists ?? "未知歌手";
    const artistName = Array.isArray(artist) ? artists(artist) : typeof artist === "object" ? String(artist?.name ?? "未知歌手") : String(artist);
    const id = String(item.id ?? item.trackId ?? item.track_id ?? item.songId ?? item.song_id ?? `qishui-${index}-${title}`);
    return [{
      type: "music",
      id,
      title,
      artist: artistName,
      album: String(item.album?.name ?? item.album ?? item.albumName ?? "汽水音乐"),
      duration: typeof item.durationText === "string" ? item.durationText : durationText(item.duration ?? 0, Number(item.duration) > 10_000),
      sourceKey: String(item.source ?? item.sourceKey ?? item.platform ?? "git"),
      sourceName: "汽水音乐",
      coverUrl: String(item.coverUrl ?? item.cover ?? item.picUrl ?? item.image ?? ""),
      audioUrl: String(item.audioUrl ?? item.url ?? item.playUrl ?? "") || undefined,
      rawInfo: item,
    }];
  });
}

async function searchMusic(query, platform) {
  if (platform !== "all" && !musicSearchers[platform]) return [];
  const targets = platform === "all" ? Object.keys(musicSearchers) : [platform];
  const settled = await Promise.allSettled(targets.map((key) => musicSearchers[key]?.(query, platform === "all" ? 8 : 30)));
  return settled.flatMap((result) => result.status === "fulfilled" ? result.value : []);
}

const NORMAL_CHART_DEFINITIONS = Object.freeze([
  { key: "tx-hot", category: "hot", platform: "tx", name: "QQ音乐热歌榜", chartId: "26" },
  { key: "wy-hot", category: "hot", platform: "wy", name: "网易云热歌榜", chartId: "3778678" },
  { key: "kw-hot", category: "hot", platform: "kw", name: "酷我热歌榜", chartId: "16" },
  { key: "kg-hot", category: "hot", platform: "kg", name: "酷狗TOP500", chartId: "8888" },
  { key: "tx-new", category: "new", platform: "tx", name: "QQ音乐新歌榜", chartId: "27" },
  { key: "wy-new", category: "new", platform: "wy", name: "网易云新歌榜", chartId: "3779629" },
  { key: "kw-new", category: "new", platform: "kw", name: "酷我新歌榜", chartId: "17" },
  { key: "tx-rising", category: "rising", platform: "tx", name: "QQ音乐飙升榜", chartId: "62" },
  { key: "wy-rising", category: "rising", platform: "wy", name: "网易云飙升榜", chartId: "19723756" },
  { key: "kw-rising", category: "rising", platform: "kw", name: "酷我飙升榜", chartId: "93" },
]);

const CHILDREN_CHART_DEFINITIONS = Object.freeze([
  { key: "tx-children", category: "hot", platform: "tx", name: "QQ音乐热门儿歌" },
  { key: "wy-children", category: "hot", platform: "wy", name: "网易云热门儿歌" },
  { key: "kw-children", category: "hot", platform: "kw", name: "酷我热门儿歌" },
  { key: "kg-children", category: "hot", platform: "kg", name: "酷狗热门儿歌" },
]);

function emptyChartSnapshot() {
  return { version: 0, fetchedAt: 0, mode: "normal", songs: [], sourceSongs: {}, sources: [], newSongIds: [], removedSongIds: [] };
}

function loadChartSnapshot() {
  const row = db.prepare("SELECT version, fetched_at AS fetchedAt, payload_json AS payloadJson FROM chart_cache WHERE id = 1").get();
  if (!row) return emptyChartSnapshot();
  try {
    const payload = JSON.parse(row.payloadJson);
    return {
      ...emptyChartSnapshot(),
      ...payload,
      version: Number(row.version) || 0,
      fetchedAt: Number(row.fetchedAt) || 0,
      songs: Array.isArray(payload.songs) ? payload.songs : [],
      sourceSongs: payload.sourceSongs && typeof payload.sourceSongs === "object" ? payload.sourceSongs : {},
      sources: Array.isArray(payload.sources) ? payload.sources : [],
      newSongIds: Array.isArray(payload.newSongIds) ? payload.newSongIds : [],
      removedSongIds: Array.isArray(payload.removedSongIds) ? payload.removedSongIds : [],
      mode: payload.mode === "children" ? "children" : "normal",
    };
  } catch (error) {
    autoPlayLog("chart-cache-invalid", { error: error instanceof Error ? error.message : String(error) });
    return emptyChartSnapshot();
  }
}

function persistChartSnapshot(snapshot) {
  const payload = JSON.stringify({
    songs: snapshot.songs,
    sourceSongs: snapshot.sourceSongs,
    sources: snapshot.sources,
    newSongIds: snapshot.newSongIds,
    removedSongIds: snapshot.removedSongIds,
    mode: snapshot.mode,
  });
  db.prepare(`
    INSERT INTO chart_cache (id, version, fetched_at, payload_json) VALUES (1, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version, fetched_at=excluded.fetched_at, payload_json=excluded.payload_json
  `).run(snapshot.version, snapshot.fetchedAt, payload);
}

function chartDefinitionEnabled(definition, config) {
  if (definition.category === "new") return config.enableNewSongChart;
  if (definition.category === "rising") return config.enableRisingChart;
  return true;
}

function activeChartDefinitions(config) {
  if (config.childrenMode) return CHILDREN_CHART_DEFINITIONS;
  return NORMAL_CHART_DEFINITIONS.filter((definition) => chartDefinitionEnabled(definition, config));
}

async function fetchWyChart(definition, limit) {
  const requestedAt = Date.now();
  const body = await fetchJson(
    `https://music.163.com/api/v6/playlist/detail?id=${definition.chartId}&n=${limit}&s=0&_=${requestedAt}`,
    { referer: "https://music.163.com/", "cache-control": "no-cache", pragma: "no-cache" },
  );
  const playlist = body?.playlist || body?.result;
  if (!playlist) throw new Error(`${definition.name}没有返回榜单数据`);
  const initialTracks = Array.isArray(playlist.tracks) ? playlist.tracks : [];
  const trackIds = (Array.isArray(playlist.trackIds) ? playlist.trackIds : [])
    .map((item) => String(item?.id ?? item ?? "")).filter(Boolean).slice(0, limit);
  const tracksById = new Map(initialTracks.map((item) => [String(item?.id || ""), item]).filter(([trackId]) => trackId));
  const missingIds = trackIds.filter((trackId) => !tracksById.has(trackId));
  const chunks = [];
  for (let index = 0; index < missingIds.length; index += 100) chunks.push(missingIds.slice(index, index + 100));
  const hydrated = await Promise.allSettled(chunks.map((ids) => fetchWyPlaylistTrackChunk(ids, requestedAt)));
  for (const result of hydrated) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) if (item?.id) tracksById.set(String(item.id), item);
  }
  const tracks = trackIds.length
    ? trackIds.map((trackId) => tracksById.get(trackId)).filter(Boolean)
    : initialTracks.slice(0, limit);
  const songs = tracks.slice(0, limit).map(wyPlaylistSong).filter(Boolean).map((song, index) => ({
    ...song,
    chartSources: [definition.category],
    chartRanks: { [definition.category]: index + 1 },
    chartPlatforms: [definition.platform],
    chartRank: index + 1,
  }));
  if (!songs.length) throw new Error(`${definition.name}没有可用歌曲`);
  return {
    key: definition.key,
    name: definition.name,
    platform: "网易云音乐",
    platformUpdatedAt: Number(playlist.trackUpdateTime || playlist.updateTime || 0),
    requestedAt,
    songs,
  };
}

function chartSong(song, definition, rank) {
  return {
    ...song,
    coverUrl: resolveSongCover(song) || "",
    chartSources: [definition.category],
    chartRanks: { [definition.category]: rank },
    chartPlatforms: [definition.platform],
    chartRank: rank,
  };
}

async function fetchTxChart(definition, limit) {
  const requestedAt = Date.now();
  const body = await fetchJson(`https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?topid=${definition.chartId}&format=json&song_begin=0&song_num=${limit}&_=${requestedAt}`, {
    referer: "https://y.qq.com/", "cache-control": "no-cache", pragma: "no-cache",
  });
  const songs = (body?.songlist || []).slice(0, limit).map((row, index) => {
    const item = row?.data || row;
    return chartSong({
      type: "music", id: String(item.songmid || item.songid || ""), title: item.songname || item.name,
      artist: artists(item.singer), album: item.albumname || "QQ音乐", duration: durationText(item.interval),
      sourceKey: "tx", sourceName: "QQ音乐",
      coverUrl: item.albummid ? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${item.albummid}.jpg?max_age=2592000` : "",
      rawInfo: { ...item, songmid: item.songmid, source: "tx" },
    }, definition, index + 1);
  }).filter((song) => song.id && song.title);
  if (!songs.length) throw new Error(`${definition.name}没有可用歌曲`);
  return { key: definition.key, name: definition.name, platform: "QQ音乐", platformUpdatedAt: requestedAt, requestedAt, songs };
}

async function fetchKwChart(definition, limit) {
  const requestedAt = Date.now();
  const body = await fetchJson(`https://kbangserver.kuwo.cn/ksong.s?from=pc&fmt=json&pn=0&rn=${limit}&type=bang&data=content&id=${definition.chartId}&show_copyright_off=0&pcmp4=1&isbang=1&_=${requestedAt}`, {
    referer: "https://www.kuwo.cn/", "cache-control": "no-cache", pragma: "no-cache",
  });
  const list = body?.musiclist || body?.musicList || body?.data?.musicList || body?.data || [];
  const songs = (Array.isArray(list) ? list : []).slice(0, limit).map((item, index) => {
    const id = String(item.musicrid || item.MUSICRID || item.id || "").replace(/^MUSIC_/, "");
    return chartSong({
      type: "music", id, title: item.name || item.songName || item.SONGNAME,
      artist: item.artist || item.ARTIST || "未知歌手", album: item.album || item.ALBUM || "酷我音乐",
      duration: durationText(item.duration || item.DURATION), sourceKey: "kw", sourceName: "酷我音乐",
      coverUrl: String(item.pic || item.web_albumpic_short || "").replace(/^http:/, "https:"),
      rawInfo: { ...item, songmid: id, source: "kw" },
    }, definition, index + 1);
  }).filter((song) => song.id && song.title);
  if (!songs.length) throw new Error(`${definition.name}没有可用歌曲`);
  return { key: definition.key, name: definition.name, platform: "酷我音乐", platformUpdatedAt: requestedAt, requestedAt, songs };
}

async function fetchKgChart(definition, limit) {
  const requestedAt = Date.now();
  const pageCount = Math.max(1, Math.ceil(limit / 30));
  const pages = await Promise.allSettled(Array.from({ length: pageCount }, async (_, index) => {
    const response = await fetch(`https://m.kugou.com/rank/info/${definition.chartId}?page=${index + 1}&_=${requestedAt}`, {
      headers: { ...commonHeaders, referer: "https://m.kugou.com/", "cache-control": "no-cache", pragma: "no-cache" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const html = await response.text();
    if (Buffer.byteLength(html) > 2_000_000) throw new Error("酷狗榜单页面过大");
    return [...html.matchAll(/<em[^>]*style=["']display:\s*none;?["'][^>]*>(\{[\s\S]*?\})<\/em>/giu)]
      .flatMap((match) => { try { return [JSON.parse(match[1])]; } catch { return []; } });
  }));
  const list = pages.flatMap((result) => result.status === "fulfilled" ? result.value : []);
  const songs = list.slice(0, limit).map((item, index) => chartSong({
    type: "music", id: String(item.audio_id || item.audioid || item.hash || ""),
    title: item.songname || item.filename || item.audio_name,
    artist: item.singername || item.author_name || "未知歌手", album: item.album_name || "酷狗音乐",
    duration: durationText(item.duration || (Number(item.timelength) || 0) / 1000), sourceKey: "kg", sourceName: "酷狗音乐",
    coverUrl: String(item.imgurl || "").replace("{size}", "800").replace(/^http:/, "https:"),
    rawInfo: { ...item, hash: item.hash, songmid: item.audio_id, source: "kg" },
  }, definition, index + 1)).filter((song) => song.id && song.title);
  if (!songs.length) throw new Error(`${definition.name}没有可用歌曲`);
  return { key: definition.key, name: definition.name, platform: "酷狗音乐", platformUpdatedAt: requestedAt, requestedAt, songs };
}

async function fetchChildrenChart(definition, limit, config) {
  const requestedAt = Date.now();
  const searcher = musicSearchers[definition.platform];
  if (!searcher) throw new Error(`${definition.name}暂不支持`);
  const perQuery = Math.max(25, Math.ceil(limit / 3));
  const settled = await Promise.allSettled(["儿歌", "儿童歌曲", "经典童谣"].map((query) => searcher(query, perQuery)));
  const seen = new Set();
  const songs = settled.flatMap((result) => result.status === "fulfilled" ? result.value : [])
    .filter((song) => isChildrenSong(song, config.childrenKeywords))
    .filter((song) => {
      const key = songMetadataIdentity(song);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit)
    .map((song, index) => chartSong(song, definition, index + 1));
  if (!songs.length) throw new Error(`${definition.name}没有返回可确认的儿歌`);
  const platformNames = { tx: "QQ音乐", wy: "网易云音乐", kw: "酷我音乐", kg: "酷狗音乐" };
  return { key: definition.key, name: definition.name, platform: platformNames[definition.platform], platformUpdatedAt: requestedAt, requestedAt, songs };
}

async function fetchChart(definition, limit, config) {
  if (config.childrenMode) return fetchChildrenChart(definition, limit, config);
  if (definition.platform === "tx") return fetchTxChart(definition, limit);
  if (definition.platform === "wy") return fetchWyChart(definition, limit);
  if (definition.platform === "kw") return fetchKwChart(definition, limit);
  if (definition.platform === "kg") return fetchKgChart(definition, limit);
  throw new Error(`不支持的榜单平台：${definition.platform}`);
}

function mergeChartSourceSongs(sourceSongs, enabledDefinitions) {
  const merged = new Map();
  for (const definition of enabledDefinitions) {
    const songs = Array.isArray(sourceSongs[definition.key]) ? sourceSongs[definition.key] : [];
    for (const song of songs) {
      const identity = songMetadataIdentity(song);
      const existing = merged.get(identity);
      if (!existing) {
        merged.set(identity, { ...song, chartSources: [...(song.chartSources || [definition.category])], chartRanks: { ...(song.chartRanks || { [definition.category]: song.chartRank || 999 }) }, chartPlatforms: [...(song.chartPlatforms || [definition.platform])] });
        continue;
      }
      const sources = new Set([...(existing.chartSources || []), ...(song.chartSources || [definition.category])]);
      existing.chartSources = [...sources];
      existing.chartPlatforms = [...new Set([...(existing.chartPlatforms || []), ...(song.chartPlatforms || [definition.platform])])];
      existing.chartRanks = { ...(existing.chartRanks || {}), ...(song.chartRanks || {}) };
      existing.chartRank = Math.min(Number(existing.chartRank) || 999, Number(song.chartRank) || 999);
    }
  }
  return [...merged.values()];
}

function chartStatus() {
  const config = autoPlayConfig();
  const base = lastChartRefreshAttemptAt || chartSnapshot.fetchedAt || Date.now();
  return {
    version: chartSnapshot.version,
    fetchedAt: chartSnapshot.fetchedAt || null,
    songCount: chartSnapshot.songs.length,
    newSongCount: chartSnapshot.newSongIds.length,
    removedSongCount: chartSnapshot.removedSongIds.length,
    mode: chartSnapshot.mode,
    platformCounts: Object.fromEntries(["tx", "wy", "kw", "kg"].map((platform) => [platform,
      chartSnapshot.songs.filter((song) => (song.chartPlatforms || [song.sourceKey]).includes(platform)).length])),
    sources: chartSnapshot.sources,
    refreshing: Boolean(chartRefreshPromise),
    nextRefreshAt: base + config.chartRefreshIntervalMinutes * 60_000,
  };
}

function pruneChartRoundPlayed(validIdentities) {
  const remove = db.prepare("DELETE FROM chart_round_played WHERE song_key = ?");
  for (const row of db.prepare("SELECT song_key AS songKey FROM chart_round_played").all()) {
    if (!validIdentities.has(row.songKey)) remove.run(row.songKey);
  }
}

async function refreshChartPool(reason = "interval") {
  if (chartRefreshPromise) return chartRefreshPromise;
  chartRefreshPromise = (async () => {
    const startedAt = Date.now();
    lastChartRefreshAttemptAt = startedAt;
    const config = autoPlayConfig();
    const mode = config.childrenMode ? "children" : "normal";
    const enabled = activeChartDefinitions(config);
    autoPlayLog("chart-refresh-start", {
      reason,
      startedAt: new Date(startedAt).toISOString(),
      sources: enabled.map((item) => item.key),
      mode,
      fetchLimit: config.chartFetchLimit,
    });
    const settled = await Promise.allSettled(enabled.map((definition) => fetchChart(definition, config.chartFetchLimit, config)));
    const nextSourceSongs = {};
    const sourceResults = [];
    let successCount = 0;
    for (let index = 0; index < enabled.length; index += 1) {
      const definition = enabled[index];
      const result = settled[index];
      if (result.status === "fulfilled") {
        successCount += 1;
        nextSourceSongs[definition.key] = result.value.songs;
        sourceResults.push({
          key: definition.key,
          name: definition.name,
          platform: result.value.platform,
          success: true,
          count: result.value.songs.length,
          platformUpdatedAt: result.value.platformUpdatedAt || null,
        });
        autoPlayLog("chart-source-result", { source: definition.key, success: true, count: result.value.songs.length, platformUpdatedAt: result.value.platformUpdatedAt || null });
      } else {
        const cached = chartSnapshot.mode === mode && Array.isArray(chartSnapshot.sourceSongs?.[definition.key]) ? chartSnapshot.sourceSongs[definition.key] : [];
        if (cached.length) nextSourceSongs[definition.key] = cached;
        const error = result.reason instanceof Error ? result.reason.message : String(result.reason);
        sourceResults.push({ key: definition.key, name: definition.name, platform: definition.platform, success: false, count: cached.length, cached: Boolean(cached.length), error });
        autoPlayLog("chart-source-result", { source: definition.key, success: false, cached: cached.length, error });
      }
    }
    if (!successCount) {
      const nextRefreshAt = startedAt + config.chartRefreshIntervalMinutes * 60_000;
      const usableCache = chartSnapshot.mode === mode ? chartSnapshot : emptyChartSnapshot();
      autoPlayLog("chart-refresh-failed", { reason: "所有榜单请求失败", mode, cachedSongs: usableCache.songs.length, nextRefreshAt: new Date(nextRefreshAt).toISOString() });
      return usableCache;
    }

    const songs = mergeChartSourceSongs(nextSourceSongs, enabled);
    const previousIds = new Set(chartSnapshot.mode === mode ? chartSnapshot.songs.map(songMetadataIdentity) : []);
    const nextIds = new Set(songs.map(songMetadataIdentity));
    const added = [...nextIds].filter((identity) => !previousIds.has(identity));
    const removed = [...previousIds].filter((identity) => !nextIds.has(identity));
    const nextSnapshot = {
      version: chartSnapshot.version + 1,
      fetchedAt: Date.now(),
      mode,
      songs,
      sourceSongs: nextSourceSongs,
      sources: sourceResults,
      newSongIds: added,
      removedSongIds: removed,
    };
    persistChartSnapshot(nextSnapshot);
    pruneChartRoundPlayed(nextIds);
    chartSnapshot = nextSnapshot; // 完整快照准备好后一次替换，播放线程不会读到半成品。
    const exclusionCount = config.excludeDjInAutoPlay
      ? songs.filter((song) => autoPlayExclusion(song, config.autoPlayExcludeKeywords).excluded).length
      : 0;
    const noisyExclusionCount = config.excludeNoisyInAutoPlay
      ? songs.filter((song) => autoPlayNoisyExclusion(song, config.autoPlayNoisyKeywords).excluded).length
      : 0;
    const nextRefreshAt = nextSnapshot.fetchedAt + config.chartRefreshIntervalMinutes * 60_000;
    autoPlayLog("chart-refresh-complete", {
      version: nextSnapshot.version,
      merged: songs.length,
      added: added.length,
      removed: removed.length,
      changedSongs: { added: added.slice(0, 50), removed: removed.slice(0, 50) },
      djFiltered: exclusionCount,
      noisyFiltered: noisyExclusionCount,
      mode,
      platforms: Object.fromEntries(["tx", "wy", "kw", "kg"].map((platform) => [platform,
        songs.filter((song) => (song.chartPlatforms || [song.sourceKey]).includes(platform)).length])),
      finalCandidatePool: songs.length - exclusionCount - noisyExclusionCount,
      nextRefreshAt: new Date(nextRefreshAt).toISOString(),
    });
    broadcast();
    return nextSnapshot;
  })().catch((error) => {
    autoPlayLog("chart-refresh-error", { reason, error: error instanceof Error ? error.message : String(error), cachedSongs: chartSnapshot.songs.length });
    return chartSnapshot;
  }).finally(() => { chartRefreshPromise = null; });
  return chartRefreshPromise;
}

async function ensureChartPool() {
  const config = autoPlayConfig();
  const expectedMode = config.childrenMode ? "children" : "normal";
  const stale = chartSnapshot.mode !== expectedMode || !chartSnapshot.fetchedAt || Date.now() - chartSnapshot.fetchedAt >= config.chartCacheTtlMinutes * 60_000;
  let usableSnapshot = chartSnapshot.mode === expectedMode ? chartSnapshot : emptyChartSnapshot();
  if (stale) {
    const retryDue = !lastChartRefreshAttemptAt || Date.now() - lastChartRefreshAttemptAt >= config.chartRefreshIntervalMinutes * 60_000;
    if (chartSnapshot.mode === expectedMode && chartSnapshot.songs.length) {
      if (retryDue) void refreshChartPool("cache-expired");
    } else usableSnapshot = await refreshChartPool("empty-cache");
  }
  return usableSnapshot;
}

function chartPlayedSet() {
  return new Set(db.prepare("SELECT song_key AS songKey FROM chart_round_played").all().map((entry) => entry.songKey));
}

function resetCompletedChartRound(songs, config, blacklisted) {
  const eligible = new Set(songs.filter((song) => !blacklisted.has(songKey(song)))
    .filter((song) => !config.excludeDjInAutoPlay || !autoPlayExclusion(song, config.autoPlayExcludeKeywords).excluded)
    .filter((song) => !config.excludeNoisyInAutoPlay || !autoPlayNoisyExclusion(song, config.autoPlayNoisyKeywords).excluded)
    .filter((song) => !config.childrenMode || isChildrenSong(song, config.childrenKeywords))
    .map(songMetadataIdentity));
  const played = chartPlayedSet();
  if (eligible.size && [...eligible].every((identity) => played.has(identity))) {
    db.prepare("DELETE FROM chart_round_played").run();
    autoPlayLog("chart-round-complete", { chartVersion: chartSnapshot.version, songs: eligible.size, action: "start-new-round" });
    return new Set();
  }
  return played;
}

async function startPopularIfIdle() {
  if (!autoPlayRuntimeEnabled() || popularLoading || playback.current || db.prepare("SELECT id FROM queue LIMIT 1").get()) return;
  popularLoading = true;
  try {
    const snapshot = await ensureChartPool();
    const pool = snapshot.songs;
    autoPlayLog("popular-fetched", { fetched: pool.length, mode: snapshot.mode, chartVersion: snapshot.version, chartFetchedAt: snapshot.fetchedAt, sources: snapshot.sources });
    if (playback.current || db.prepare("SELECT id FROM queue LIMIT 1").get()) {
      autoPlayLog("selection-aborted", { reason: "用户点歌队列或当前播放已出现" });
      return;
    }

    const blacklisted = new Set(db.prepare("SELECT song_key FROM song_blacklist").all().map((entry) => entry.song_key));
    const allowed = pool.filter((item) => !blacklisted.has(songKey(item)));
    const blacklistedFiltered = pool.length - allowed.length;
    const config = autoPlayConfig();
    const history = recentPlaybackHistory(config.historyMaxSize);
    const currentChartPlayedSet = resetCompletedChartRound(allowed, config, blacklisted);
    const selection = selectAutoPlayCandidate(allowed, history, config, {
      currentChartPlayedSet,
      newChartSongs: new Set(snapshot.newSongIds),
    });
    const strictAttempt = selection.attempts?.[0] || selection.stats;
    autoPlayLog("selection-filtered", {
      fetched: pool.length,
      chartVersion: snapshot.version,
      platformFiltered: 0,
      blacklistedFiltered,
      duplicateFiltered: selection.stats.duplicateFiltered,
      recentFiltered: strictAttempt.recentFiltered,
      cooldownFiltered: strictAttempt.cooldownFiltered,
      djFiltered: selection.stats.djFiltered,
      noisyFiltered: selection.stats.noisyFiltered,
      childrenFiltered: selection.stats.childrenFiltered,
      foreignLanguageCandidates: selection.stats.foreignLanguageCandidates,
      remaining: selection.stats.remaining,
      currentRoundUnplayed: selection.stats.currentRoundUnplayed,
      currentRoundPlayed: selection.stats.currentRoundPlayed,
      newChartCandidates: selection.stats.newChartCandidates,
      bucket: selection.bucket,
      level: selection.level,
    });
    if (!selection.selected) {
      const reason = !pool.length
        ? "热门歌曲接口没有返回可用歌曲"
        : !allowed.length
          ? "热门歌曲均已被管理员拉黑"
          : selection.stats.djFiltered >= allowed.length
            ? "歌曲均被 DJ/Remix 自动过滤规则排除"
            : "防重复和冷却过滤后没有候选歌曲";
      autoPlayLog("no-candidate", { reason, fetched: pool.length, allowed: allowed.length, chartVersion: snapshot.version });
      return;
    }
    if (selection.degraded) autoPlayLog("fallback", { level: selection.level, attempts: selection.attempts });
    const item = selection.selected;
    playback = {
      current: {
        ...item,
        songKey: selection.identity,
        requesterId: "__popular__",
        requesterName: "热门随机",
        pinned: false,
        createdAt: Date.now(),
      },
      playbackId: crypto.randomUUID(),
      status: "loading",
      startedAt: 0,
      position: 0,
      duration: 0,
      updatedAt: Date.now(),
    };
    autoPlayLog("selected", {
      identity: selection.identity,
      title: item.title || "",
      artist: item.artist || "",
      source: item.sourceKey || "",
      level: selection.level,
      bucket: selection.bucket,
      chartVersion: snapshot.version,
      mode: snapshot.mode,
    });
    broadcast();
  } catch (error) {
    autoPlayLog("selection-error", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    popularLoading = false;
  }
}

// 预选自动播放的下一首候选并固定下来（供电视端预加载 + 自然过渡）
// 与实际推进共用同一候选，保证预加载的歌就是接下来要播的歌
async function selectPopularCandidateForNext() {
  if (!autoPlayRuntimeEnabled()) return null;
  if (db.prepare("SELECT id FROM queue LIMIT 1").get()) return null;
  if (pendingAutoNext && Date.now() - pendingAutoNext.selectedAt < 10 * 60 * 1000) return pendingAutoNext;
  if (pendingAutoNext) pendingAutoNext = null;
  try {
    const snapshot = await ensureChartPool();
    const pool = snapshot.songs;
    if (!pool.length) return null;
    const blacklisted = new Set(db.prepare("SELECT song_key FROM song_blacklist").all().map((entry) => entry.song_key));
    const allowed = pool.filter((item) => !blacklisted.has(songKey(item)));
    const config = autoPlayConfig();
    const history = recentPlaybackHistory(config.historyMaxSize);
    const currentChartPlayedSet = resetCompletedChartRound(allowed, config, blacklisted);
    const selection = selectAutoPlayCandidate(allowed, history, config, {
      currentChartPlayedSet,
      newChartSongs: new Set(snapshot.newSongIds),
    });
    if (!selection.selected) return null;
    const item = selection.selected;
    pendingAutoNext = {
      selectedAt: Date.now(),
      current: {
        ...item,
        songKey: selection.identity,
        requesterId: "__popular__",
        requesterName: "热门随机",
        pinned: false,
        createdAt: Date.now(),
      },
    };
    autoPlayLog("next-candidate-picked", { identity: selection.identity, title: item.title || "" });
    broadcast();
    return pendingAutoNext;
  } catch (error) {
    autoPlayLog("next-candidate-error", { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
}

async function searchBilibili(query) {
  const response = await fetch(`https://search.bilibili.com/all?keyword=${encodeURIComponent(query)}`, {
    headers: { ...commonHeaders, referer: "https://www.bilibili.com/" },
  });
  if (!response.ok) throw new Error(`B站搜索返回 ${response.status}`);
  const html = await response.text();
  const decode = (value) => String(value || "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
  return html.split('<div class="bili-video-card__wrap"').slice(1, 21).flatMap((card) => {
    const bvid = card.match(/www\.bilibili\.com\/video\/(BV[0-9A-Za-z]{10})\//)?.[1];
    const title = card.match(/bili-video-card__info--tit" title="([^"]+)"/)?.[1];
    if (!bvid || !title) return [];
    const rawCover = card.match(/<img src="([^"]+)"/)?.[1] || card.match(/<source srcset="([^"]+)"/)?.[1] || "";
    const cover = decode(rawCover).split(/[\s,]/)[0];
    const author = card.match(/bili-video-card__info--author"[^>]*>([^<]+)</)?.[1] || "B站UP主";
    const duration = card.match(/bili-video-card__stats__duration"[^>]*>([^<]+)</)?.[1] || "";
    return [{
      type: "bilibili",
      id: bvid,
      bvid,
      title: decode(title),
      artist: decode(author),
      album: "哔哩哔哩",
      duration: decode(duration),
      sourceKey: "bili",
      sourceName: "哔哩哔哩",
      coverUrl: cover.startsWith("//") ? `https:${cover}` : cover.replace(/^http:/, "https:"),
      pageUrl: `https://www.bilibili.com/video/${bvid}`,
    }];
  });
}

const biliAudioCache = new Map();

async function resolveBilibiliAudio(bvid, force = false) {
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid)) throw new Error("bilibili 视频编号无效");
  const cached = biliAudioCache.get(bvid);
  if (!force && cached && cached.expiresAt > Date.now()) return cached;
  const headers = { referer: `https://www.bilibili.com/video/${bvid}`, origin: "https://www.bilibili.com" };
  const view = await fetchJson(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, headers);
  if (Number(view?.code) !== 0) throw new Error(view?.message || "bilibili 视频不可访问");
  const page = view?.data?.pages?.[0];
  const cid = String(page?.cid || "");
  if (!cid) throw new Error("bilibili 视频缺少音频页面信息");
  const play = await fetchJson(`https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&fnval=16&qn=80&fourk=1`, headers);
  if (Number(play?.code) !== 0) throw new Error(play?.message || "bilibili 音频地址获取失败");
  const audioTracks = Array.isArray(play?.data?.dash?.audio)
    ? [...play.data.dash.audio].sort((left, right) => Number(right.bandwidth || 0) - Number(left.bandwidth || 0))
    : [];
  const track = audioTracks[0];
  let urls = [];
  let mimeType = "audio/mp4";
  if (track) {
    urls = [track.baseUrl || track.base_url, ...(track.backupUrl || track.backup_url || [])]
      .map((value) => String(value || ""))
      .filter((value) => /^https:\/\//i.test(value));
    mimeType = String(track.mimeType || track.mime_type || "audio/mp4");
    // Extra tracks as fallback candidates (different bitrate/CDN).
    for (const extra of audioTracks.slice(1, 4)) {
      const extraUrl = String((extra && (extra.baseUrl || extra.base_url)) || "");
      if (extraUrl && /^https:\/\//i.test(extraUrl) && urls.indexOf(extraUrl) < 0) urls.push(extraUrl);
    }
    urls = urls.slice(0, 6);
  }
  if (!urls.length) {
    // Fallback: non-DASH playurl returns a muxed MP4 that still plays as audio.
    const legacy = await fetchJson(
      `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=64`,
      headers,
    );
    const durls = Array.isArray(legacy?.data?.durl) ? legacy.data.durl : [];
    urls = durls
      .map((entry) => String(entry?.url || ""))
      .filter((value) => /^https:\/\//i.test(value));
  }
  if (!urls.length) throw new Error("该 bilibili 内容没有可播放的音频，可能需要登录或受到版权限制");
  const resolved = {
    bvid,
    cid,
    urls,
    duration: Number(page?.duration || view?.data?.duration || 0),
    mimeType,
    expiresAt: Date.now() + 4 * 60 * 1000,
  };
  biliAudioCache.delete(bvid);
  if (biliAudioCache.size >= BILI_AUDIO_CACHE_MAX) biliAudioCache.delete(biliAudioCache.keys().next().value);
  biliAudioCache.set(bvid, resolved);
  return resolved;
}

async function proxyBilibiliAudio(request, response, bvid, preferredIndex = 0) {
  let resolved = await resolveBilibiliAudio(bvid);
  for (let refresh = 0; refresh < 2; refresh += 1) {
    const order = [];
    if (Number.isInteger(preferredIndex) && preferredIndex >= 0 && preferredIndex < resolved.urls.length) order.push(preferredIndex);
    for (let i = 0; i < resolved.urls.length; i += 1) if (order.indexOf(i) < 0) order.push(i);
    for (const streamIndex of order) {
      const streamUrl = resolved.urls[streamIndex];
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);
      const headers = {
        ...commonHeaders,
        referer: `https://www.bilibili.com/video/${bvid}`,
        origin: "https://www.bilibili.com",
        // 显式要 identity（undici 带 Range 时本来也会这么发，这里只是防回归）。
        "accept-encoding": "identity",
      };
      if (request.headers.range) headers.range = String(request.headers.range);
      let upstream;
      try {
        upstream = await fetch(streamUrl, { headers, signal: controller.signal });
      } catch {
        clearTimeout(timeout);
        continue;
      }
      clearTimeout(timeout);
      if (!upstream.ok || !upstream.body) continue;
      const responseHeaders = {
        "content-type": resolved.mimeType || "audio/mp4",
        "accept-ranges": upstream.headers.get("accept-ranges") || "bytes",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      };
      for (const name of ["content-length", "content-range"]) {
        // 上游忽略 Range 直接回 200 时不能再带 content-range：那是 206 才合法的头，
        // 带上会让部分内核判定响应不一致而中断流（"播到一半停住"）。
        if (name === "content-range" && upstream.status !== 206) continue;
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      response.writeHead(upstream.status, responseHeaders);
      const stream = Readable.fromWeb(upstream.body);
      // 上游挂在半路不吐数据时，浏览器会永远停在 waiting（不报错也不重连）。
      // 这里做一个空闲超时：20 秒没有任何字节就主动断开，让客户端看门狗接管恢复。
      let lastChunkAt = Date.now();
      let idleTimer = setInterval(() => {
        if (Date.now() - lastChunkAt > 20_000) {
          clearInterval(idleTimer);
          console.log("[bilibili-stream] idle timeout, aborting");
          try { controller.abort(); } catch (error) { /* ignore */ }
          try { response.end(); } catch (error) { /* ignore */ }
        }
      }, 5000);
      const clearIdle = () => { if (idleTimer) { clearInterval(idleTimer); idleTimer = 0; } };
      stream.on("data", () => { lastChunkAt = Date.now(); });
      response.on("finish", clearIdle);
      response.on("close", () => {
        clearIdle();
        try {
          if (upstream.body && typeof upstream.body.cancel === "function") {
            upstream.body.cancel().catch(() => {});
          }
        } catch (error) { /* ignore */ }
        try { stream.destroy(); } catch (error) { /* ignore */ }
        try { controller.abort(); } catch (error) { /* ignore */ }
      });
      stream.on("error", () => response.end());
      stream.pipe(response);
      return;
    }
    biliAudioCache.delete(bvid);
    resolved = await resolveBilibiliAudio(bvid, true);
  }
  throw new Error("bilibili 音频连接失败，请稍后重试");
}

const playlistHostSuffixes = ["music.163.com", "163cn.tv", "qq.com", "kuwo.cn", "kugou.com", "migu.cn", "b23.tv", "bilibili.com"];
const playlistExactHosts = new Set();

function allowedPlaylistHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return playlistExactHosts.has(host) || playlistHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

function sharedUrlFromText(value) {
  const match = String(value || "").trim().match(/https?:\/\/[^\s<>"']+/i);
  const raw = (match?.[0] || String(value || "").trim()).replace(/[，。；;！!）)\]】]+$/u, "");
  let target;
  try { target = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { throw new Error("歌单分享链接格式不正确"); }
  if (!allowedPlaylistHost(target.hostname)) throw new Error("暂不支持该歌单链接，请使用音乐平台的公开分享链接");
  target.protocol = "https:";
  return target;
}

async function officialText(target, referer = target.origin, maxBytes = 6_000_000) {
  if (!allowedPlaylistHost(target.hostname)) throw new Error("歌单链接跳转到了不受支持的地址");
  const response = await fetch(target, {
    redirect: "manual",
    signal: AbortSignal.timeout(10_000),
    headers: { ...commonHeaders, referer },
  });
  if (response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (!location) throw new Error("歌单分享链接跳转失败");
    return { redirect: new URL(location, target), text: "", response };
  }
  if (!response.ok) throw new Error(`歌单平台返回 ${response.status}`);
  const length = Number(response.headers.get("content-length")) || 0;
  if (length > maxBytes) throw new Error("歌单页面内容过大");
  const text = await response.text();
  if (Buffer.byteLength(text) > maxBytes) throw new Error("歌单页面内容过大");
  return { redirect: null, text, response };
}

function playlistIdentity(target) {
  const host = target.hostname.toLowerCase();
  const hashParams = new URLSearchParams(target.hash.includes("?") ? target.hash.slice(target.hash.indexOf("?") + 1) : "");
  const parameter = (...names) => names.map((name) => target.searchParams.get(name) || hashParams.get(name)).find(Boolean) || "";
  const queryId = parameter("id", "disstid", "pid", "specialid", "playListId", "playlistId");
  if (host.endsWith("music.163.com")) {
    const id = queryId || target.pathname.match(/\/playlist\/(\d+)/)?.[1];
    if (id && /^\d+$/.test(id)) return { platform: "wy", id };
  }
  if (host.endsWith("qq.com")) {
    const id = queryId || target.pathname.match(/\/playlist\/(\d+)/)?.[1];
    if (id && /^\d+$/.test(id)) return { platform: "tx", id };
  }
  if (host.endsWith("kuwo.cn")) {
    const id = queryId || target.pathname.match(/\/(?:playlist_detail|playlist)\/(\d+)/)?.[1];
    if (id && /^\d+$/.test(id)) return { platform: "kw", id };
  }
  if (host.endsWith("kugou.com")) {
    if (/\/songlist\/gcid_/i.test(target.pathname) || parameter("global_collection_id")) {
      return { platform: "kg-modern", id: target.pathname.match(/\/songlist\/gcid_([A-Za-z0-9_-]+)/i)?.[1] || parameter("global_collection_id") };
    }
    const numericId = queryId || target.pathname.match(/\/(?:special\/single|plist\/list|mixsonglist|songlist)\/(\d+)(?:\.html)?/i)?.[1];
    if (numericId && /^\d+$/.test(numericId)) return { platform: "kg", id: numericId };
  }
  if (host.endsWith("migu.cn")) {
    const id = queryId || target.pathname.match(/\/playlist\/(\d+)/)?.[1];
    if (id && /^\d+$/.test(id)) return { platform: "mg", id };
  }
  if (host.endsWith("bilibili.com")) {
    const favoriteId = parameter("fid", "media_id") || target.pathname.match(/\/(?:play|detail)\/ml(\d+)/)?.[1];
    if (favoriteId && /^\d+$/.test(favoriteId)) return { platform: "bili", kind: "favorite", id: favoriteId };
    const listMatch = target.pathname.match(/\/space\/(\d+)\/lists\/(\d+)/) || target.pathname.match(/^\/(\d+)\/lists\/(\d+)/);
    const legacySid = parameter("sid");
    if (listMatch) return { platform: "bili", kind: parameter("type") === "series" ? "series" : "season", mid: listMatch[1], id: listMatch[2] };
    if (legacySid && /^\d+$/.test(legacySid)) {
      return { platform: "bili", kind: target.pathname.includes("seriesdetail") ? "series" : "season", mid: parameter("mid"), id: legacySid };
    }
  }
  return null;
}

async function resolvePlaylistShare(value) {
  let target = sharedUrlFromText(value);
  let lastText = "";
  for (let hop = 0; hop < 4; hop += 1) {
    const identity = playlistIdentity(target);
    if (identity) return { target, identity, html: lastText };
    const result = await officialText(target);
    lastText = result.text;
    if (result.redirect) {
      if (!allowedPlaylistHost(result.redirect.hostname)) throw new Error("歌单分享链接跳转到了不受支持的平台");
      result.redirect.protocol = "https:";
      target = result.redirect;
      continue;
    }
    const htmlIdentity = identityFromPlaylistHtml(target.hostname, result.text);
    if (htmlIdentity) return { target, identity: htmlIdentity, html: result.text };
    const embedded = result.text.match(/https?:\\?\/\\?\/[A-Za-z0-9._-]+[^\s"'<>]*(?:playlist|special|songlist|gcid|plist|mixsonglist)[^\s"'<>]*/i)?.[0]?.replaceAll("\\/", "/");
    if (embedded) {
      const next = new URL(embedded, target);
      if (allowedPlaylistHost(next.hostname)) { target = next; continue; }
    }
    break;
  }
  const identity = playlistIdentity(target);
  if (!identity) throw new Error("没有从分享链接中识别到公开歌单编号");
  return { target, identity, html: lastText };
}

function embeddedJsonAfter(html, marker) {
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.slice(markerIndex + marker.length).search(/[\[{]/);
  if (start < 0) return null;
  const absoluteStart = markerIndex + marker.length + start;
  const opener = html[absoluteStart];
  const closer = opener === "[" ? "]" : "}";
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = absoluteStart; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; continue; }
    if (char === opener) depth += 1;
    else if (char === closer) {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(html.slice(absoluteStart, index + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

function wyPlaylistSong(item) {
  const musicId = String(item?.id || "");
  if (!musicId || !item?.name) return null;
  return {
    type: "music", id: musicId, title: item.name, artist: artists(item.ar || item.artists), album: item.al?.name || item.album?.name || "网易云音乐",
    duration: durationText(item.dt ?? item.duration, true), sourceKey: "wy", sourceName: "网易云音乐",
    coverUrl: String(item.al?.picUrl || item.album?.picUrl || "").replace(/^http:/, "https:").replace(/(\?.*)?$/, (match) => match ? match + "&param=800y800" : "?param=800y800"),
    rawInfo: { ...item, songmid: item.id, source: "wy" },
  };
}

async function fetchWyPlaylistTrackChunk(ids, cacheBust = 0) {
  if (!ids.length) return [];
  const suffix = cacheBust ? `&_=${encodeURIComponent(cacheBust)}` : "";
  try {
    const body = await fetchJson(`https://music.163.com/api/song/detail?ids=${encodeURIComponent(JSON.stringify(ids))}${suffix}`, { referer: "https://music.163.com/", "cache-control": cacheBust ? "no-cache" : "max-age=60" });
    if (Array.isArray(body?.songs) && body.songs.length) return body.songs;
  } catch {}
  const descriptors = ids.map((trackId) => ({ id: Number(trackId) || trackId }));
  const body = await fetchJson(`https://music.163.com/api/v3/song/detail?c=${encodeURIComponent(JSON.stringify(descriptors))}${suffix}`, { referer: "https://music.163.com/", "cache-control": cacheBust ? "no-cache" : "max-age=60" });
  return Array.isArray(body?.songs) ? body.songs : [];
}

async function importWyPlaylist(id) {
  const body = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=500&s=0`, { referer: "https://music.163.com/" });
  const playlist = body?.playlist || body?.result;
  const initialTracks = Array.isArray(playlist?.tracks) ? playlist.tracks : [];
  const trackIds = (Array.isArray(playlist?.trackIds) ? playlist.trackIds : [])
    .map((item) => String(item?.id ?? item ?? "")).filter(Boolean).slice(0, 500);
  const tracksById = new Map(initialTracks.map((item) => [String(item?.id || ""), item]).filter(([trackId]) => trackId));
  const missingIds = trackIds.filter((trackId) => !tracksById.has(trackId));
  const chunks = [];
  for (let index = 0; index < missingIds.length; index += 100) chunks.push(missingIds.slice(index, index + 100));
  const hydrated = await Promise.allSettled(chunks.map(fetchWyPlaylistTrackChunk));
  for (const result of hydrated) {
    if (result.status !== "fulfilled") continue;
    for (const item of result.value) if (item?.id) tracksById.set(String(item.id), item);
  }
  const tracks = trackIds.length
    ? trackIds.map((trackId) => tracksById.get(trackId)).filter(Boolean)
    : initialTracks.slice(0, 500);
  return {
    platform: "wy",
    name: playlist?.name || "网易云歌单",
    songs: tracks.slice(0, 500).map(wyPlaylistSong).filter(Boolean),
  };
}

async function importTxPlaylist(id) {
  const body = await fetchJson(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&song_begin=0&song_num=500&disstid=${encodeURIComponent(id)}&format=json`, { referer: "https://y.qq.com/" });
  const playlist = body?.cdlist?.[0];
  if (!playlist) throw new Error("QQ音乐歌单不可公开访问或链接已失效");
  let songList = Array.isArray(playlist.songlist) ? playlist.songlist : [];
  let playlistName = playlist.dissname || "QQ音乐歌单";
  const expectedCount = Number(playlist.songnum || playlist.total_song_num || playlist.totalSongNum || 0);
  if (songList.length <= 10 || expectedCount > songList.length) {
    try {
      const requestData = {
        comm: { ct: 24, cv: 0 },
        req_1: {
          module: "music.srfDissInfo.aiDissInfo",
          method: "uniform_get_Dissinfo",
          param: { disstid: Number(id) || id, enc_host_uin: "", tag: 1, userinfo: 1, song_begin: 0, song_num: 500 },
        },
      };
      const expanded = await fetchJson(`https://u.y.qq.com/cgi-bin/musicu.fcg?data=${encodeURIComponent(JSON.stringify(requestData))}`, { referer: "https://y.qq.com/" });
      const expandedData = expanded?.req_1?.data || {};
      const expandedSongs = expandedData.songlist || expandedData.songList || [];
      if (Array.isArray(expandedSongs) && expandedSongs.length > songList.length) songList = expandedSongs;
      playlistName = expandedData.dirinfo?.title || expandedData.dirInfo?.title || playlistName;
    } catch {}
  }
  return {
    platform: "tx",
    name: playlistName,
    songs: songList.slice(0, 500).flatMap((entry) => {
      const item = entry?.musicInfo || entry;
      const musicId = String(item?.songmid || item?.mid || item?.id || "");
      const title = item?.songname || item?.title || item?.name;
      if (!musicId || !title) return [];
      const albumMid = item?.albummid || item?.album?.mid || "";
      return [{
        type: "music", id: musicId, title, artist: artists(item.singer), album: item.albumname || item.album?.name || "QQ音乐",
        duration: durationText(item.interval), sourceKey: "tx", sourceName: "QQ音乐",
        coverUrl: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R800x800M000${albumMid}.jpg?max_age=2592000` : "",
        rawInfo: { ...item, songmid: musicId, source: "tx" },
      }];
    }),
  };
}

function decodeHtmlFragment(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .trim();
}

async function importKwPlaylist(id) {
  const apiUrl = `https://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(id)}&pn=0&rn=500&encode=utf-8&keyset=pl2012&identity=kuwo`;
  const pageUrl = new URL(`https://www.kuwo.cn/newh5/playlist/content?pid=${encodeURIComponent(id)}`);
  const [apiResult, pageResult] = await Promise.allSettled([
    fetchJson(apiUrl, { referer: "https://www.kuwo.cn/" }),
    officialText(pageUrl, "https://www.kuwo.cn/", 8_000_000),
  ]);
  const body = apiResult.status === "fulfilled" ? apiResult.value : {};
  const apiSongs = (body?.musiclist || []).slice(0, 500).flatMap((item) => {
    const musicId = String(item.musicrid || item.id || item.rid || "").replace("MUSIC_", "");
    if (!musicId) return [];
    return [{
      type: "music", id: musicId, title: item.name || item.songname, artist: item.artist || item.artistname || "未知歌手", album: item.album || item.albumname || "酷我音乐",
      duration: durationText(item.songtime || item.duration), sourceKey: "kw", sourceName: "酷我音乐", coverUrl: String(item.pic || body.pic || "").replace(/^http:/, "https:"),
      rawInfo: { ...item, songmid: musicId, source: "kw" },
    }];
  });
  const html = pageResult.status === "fulfilled" ? pageResult.value.text : "";
  const playlistName = decodeHtmlFragment(html.match(/data-ptitle=["']([^"']+)["']/i)?.[1]) || body?.title || "酷我音乐歌单";
  const playlistCover = secureImageUrl(html.match(/(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i)?.[1] || body?.pic || "");
  const htmlSongs = [...html.matchAll(/<li\b[^>]*class=["'][^"']*singBox[^"']*["'][^>]*>[\s\S]*?<\/li>/gi)].slice(0, 500).flatMap((match) => {
    const block = match[0];
    const musicId = block.match(/\bmid=["']?(\d+)/i)?.[1] || block.match(/commPlaySong\(\s*(\d+)/i)?.[1];
    const paragraphs = [...block.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map((entry) => decodeHtmlFragment(entry[1])).filter(Boolean);
    const title = paragraphs[0] || "";
    const singerLine = decodeHtmlFragment(block.match(/<p\b[^>]*class=["'][^"']*singName[^"']*["'][^>]*>([\s\S]*?)<\/p>/i)?.[1]);
    if (!musicId || !title) return [];
    const suffix = `-${title}`;
    const artist = singerLine.endsWith(suffix) ? singerLine.slice(0, -suffix.length).trim() : singerLine;
    return [{
      type: "music", id: musicId, title, artist: artist || "未知歌手", album: playlistName,
      duration: "", sourceKey: "kw", sourceName: "酷我音乐", coverUrl: playlistCover,
      rawInfo: { songmid: musicId, rid: musicId, source: "kw" },
    }];
  });
  const songs = htmlSongs.length > apiSongs.length ? htmlSongs : apiSongs;
  if (!songs.length) throw new Error("酷我歌单不可公开访问、没有歌曲或链接已失效");
  return { platform: "kw", name: playlistName, coverUrl: playlistCover, songs };
}

async function importKgPlaylist(id, platform = "kg", fetchFn = fetch) {
  if (!String(id || "").trim()) throw new Error("没有识别到酷狗歌单编号");
  const cleanId = String(id).trim();
  const candidates = [];
  if (platform === "kg-modern") {
    candidates.push({ url: `https://m.kugou.com/plist/list/${encodeURIComponent(cleanId)}?json=true`, expectJson: true });
    candidates.push({ url: `https://www.kugou.com/songlist/gcid_${encodeURIComponent(cleanId)}`, expectJson: false });
  } else {
    candidates.push({ url: `https://mobilecdnbj.kugou.com/api/v3/special/song?specialid=${encodeURIComponent(cleanId)}&plat=0&page=1&pagesize=200&version=9108&area_code=1`, expectJson: true });
    candidates.push({ url: `https://m.kugou.com/plist/list/${encodeURIComponent(cleanId)}?json=true`, expectJson: true });
    candidates.push({ url: `https://www.kugou.com/yy/special/single/${encodeURIComponent(cleanId)}.html`, expectJson: false });
    candidates.push({ url: `https://www.kugou.com/mixsonglist/${encodeURIComponent(cleanId)}.html`, expectJson: false });
  }
  const attempts = await Promise.allSettled(candidates.map(async ({ url, expectJson }) => {
    const response = await fetchFn(url, { headers: { ...commonHeaders, referer: "https://www.kugou.com/" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`酷狗返回 ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text) > 8_000_000) throw new Error("酷狗歌单页面内容过大");
    return { text, expectJson };
  }));
  let best = { name: "", coverUrl: "", songs: [] };
  let bestHtml = "";
  for (const attempt of attempts) {
    if (attempt.status !== "fulfilled") continue;
    const { text, expectJson } = attempt.value;
    const trimmed = text.replace(/^\uFEFF/, "").trim();
    let songs = [];
    let name = "";
    let coverUrl = "";
    if (expectJson && trimmed.startsWith("{")) {
      try {
        const body = JSON.parse(trimmed);
        songs = kgSongsFromJson(body);
        name = String(body?.data?.specialname || body?.specialname || body?.list?.specialname || body?.data?.name || body?.name || "").trim();
        coverUrl = String(body?.data?.imgurl || body?.data?.special_image || body?.imgurl || body?.list?.imgurl || "").replace(/^http:/, "https:");
      } catch {}
    }
    if (!songs.length) songs = kgSongsFromHtml(text);
    if (!name) {
      const title = decodeHtmlFragment(text.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || text.match(/data-specialname=["']([^"']+)["']/i)?.[1]);
      name = String(title).split(" - ")[0].trim() || "酷狗音乐歌单";
    }
    if (!coverUrl) coverUrl = secureImageUrl(text.match(/(?:data-src|src)=["'](https?:\/\/[^"']+)["']/i)?.[1] || "");
    if (songs.length > best.songs.length) { best = { name, coverUrl, songs }; bestHtml = text; }
  }
  if (!best.songs.length) {
    const sourceUrl = `https://www.kugou.com/songlist/gcid_${encodeURIComponent(cleanId)}`;
    try {
      const advanced = await importKgPlaylistResolver(cleanId, { sourceUrl, html: bestHtml }, fetchFn);
      if (advanced?.songs?.length) {
        best = { name: advanced.name || "", coverUrl: advanced.coverUrl || "", songs: advanced.songs };
      }
    } catch {}
  }
  if (!best.songs.length) throw new Error("酷狗歌单不可公开访问、没有歌曲或链接已失效");
  return { platform: "kg", name: best.name || "酷狗音乐歌单", coverUrl: best.coverUrl, songs: best.songs.slice(0, 500) };
}

function secureImageUrl(value, base = "") {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  if (raw.startsWith("/")) return `${base}${raw}`;
  return raw.replace(/^http:/, "https:");
}

async function importMgPlaylist(id) {
  const [details, listing] = await Promise.all([
    fetchJson(`https://c.musicapp.migu.cn/resource/playlist/v2.0?playlistId=${encodeURIComponent(id)}`, { referer: "https://music.migu.cn/", origin: "https://music.migu.cn" }),
    fetchJson(`https://c.musicapp.migu.cn/MIGUM3.0/resource/playlist/song/v2.0?playlistId=${encodeURIComponent(id)}&pageNo=1&pageSize=200`, { referer: "https://music.migu.cn/", origin: "https://music.migu.cn" }),
  ]);
  const playlist = details?.data || details?.resource || {};
  const songs = listing?.data?.songList || listing?.data?.items || listing?.songList || [];
  if (!Array.isArray(songs) || !songs.length) throw new Error("咪咕歌单不可公开访问、没有歌曲或链接已失效");
  return {
    platform: "mg",
    name: playlist.title || playlist.name || "咪咕音乐歌单",
    coverUrl: secureImageUrl(playlist.imgItem?.img || playlist.image || "", "https://d.musicapp.migu.cn"),
    songs: songs.slice(0, 500).flatMap((item) => {
      const musicId = String(item.copyrightId || item.contentId || item.songId || "");
      if (!musicId || !item.songName) return [];
      const rawDuration = Number(item.duration) || 0;
      return [{
        type: "music",
        id: musicId,
        title: item.songName,
        artist: artists(item.singerList) || item.singer || "未知歌手",
        album: item.album || item.albumName || "咪咕音乐",
        duration: durationText(rawDuration, rawDuration > 10_000),
        sourceKey: "mg",
        sourceName: "咪咕音乐",
        coverUrl: secureImageUrl(item.img1 || item.albumImgs?.[0]?.img || "", "https://d.musicapp.migu.cn"),
        rawInfo: { ...item, songmid: item.contentId || musicId, source: "mg" },
      }];
    }),
  };
}

function biliPlaylistItem(item) {
  const archive = item?.archive || item || {};
  const bvid = String(archive.bvid || archive.bv_id || "");
  const title = String(archive.title || "").trim();
  if (!/^BV[0-9A-Za-z]{10}$/.test(bvid) || !title) return null;
  return {
    type: "bilibili",
    id: bvid,
    bvid,
    title,
    artist: archive.upper?.name || archive.owner?.name || archive.author || "B站UP主",
    album: "哔哩哔哩",
    duration: durationText(archive.duration),
    sourceKey: "bili",
    sourceName: "哔哩哔哩",
    coverUrl: secureImageUrl(archive.cover || archive.pic || ""),
    pageUrl: `https://www.bilibili.com/video/${bvid}`,
  };
}

async function importBiliPlaylist(identity, referer) {
  const headers = { referer, origin: "https://space.bilibili.com" };
  let name = "B站公开列表";
  let entries = [];
  if (identity.kind === "favorite") {
    for (let page = 1; page <= 5 && entries.length < 200; page += 1) {
      const body = await fetchJson(`https://api.bilibili.com/x/v3/fav/resource/list?media_id=${encodeURIComponent(identity.id)}&pn=${page}&ps=40&keyword=&order=mtime&type=0&tid=0&platform=web`, headers);
      if (Number(body?.code) !== 0) throw new Error(body?.message || "B站收藏夹不可公开访问");
      name = body?.data?.info?.title || name;
      entries.push(...(body?.data?.medias || []));
      if (!body?.data?.has_more) break;
    }
  } else if (identity.kind === "season") {
    const body = await fetchJson(`https://api.bilibili.com/x/space/fav/season/list?season_id=${encodeURIComponent(identity.id)}&pn=1&ps=200`, headers);
    if (Number(body?.code) !== 0) throw new Error(body?.message || "B站合集不可公开访问");
    name = body?.data?.meta?.name || body?.data?.info?.title || "B站公开合集";
    entries = body?.data?.archives || body?.data?.medias || [];
  } else if (identity.kind === "series") {
    if (!identity.mid) throw new Error("B站视频列表链接缺少 UP 主编号，请使用完整分享链接");
    const info = await fetchJson(`https://api.bilibili.com/x/series/series?series_id=${encodeURIComponent(identity.id)}`, headers);
    name = info?.data?.meta?.name || info?.data?.name || "B站公开视频列表";
    for (let page = 1; page <= 2 && entries.length < 200; page += 1) {
      const listing = await fetchJson(`https://api.bilibili.com/x/series/archives?mid=${encodeURIComponent(identity.mid)}&series_id=${encodeURIComponent(identity.id)}&only_normal=true&sort=asc&pn=${page}&ps=100`, headers);
      if (Number(listing?.code) !== 0) throw new Error(listing?.message || "B站视频列表不可公开访问");
      const pageEntries = listing?.data?.archives || [];
      entries.push(...pageEntries);
      if (pageEntries.length < 100) break;
    }
  }
  const songs = entries.slice(0, 500).map(biliPlaylistItem).filter(Boolean);
  if (!songs.length) throw new Error("B站公开列表中没有可导入的视频");
  return { platform: "bili", name, songs };
}

async function importPublicPlaylist(value) {
  const resolved = await resolvePlaylistShare(value);
  const { platform, id } = resolved.identity;
  if (platform === "wy") return importWyPlaylist(id);
  if (platform === "tx") return importTxPlaylist(id);
  if (platform === "kw") return importKwPlaylist(id);
  if (platform === "kg") return importKgPlaylist(id, "kg");
  if (platform === "kg-modern") return importKgPlaylist(id, "kg-modern");
  if (platform === "mg") return importMgPlaylist(id);
  if (platform === "bili") return importBiliPlaylist(resolved.identity, resolved.target.toString());
  throw new Error("暂不支持该公开歌单链接");
}

const sourceProxyHosts = new Set(["source.shiqianjiang.cn"]);

function allowedSourceProxyTarget(target) {
  if (target.protocol !== "https:") return false;
  const hostname = String(target.hostname || "").toLowerCase();
  if (!hostname || hostname === "localhost" || hostname.endsWith(".local") || hostname.endsWith(".lan")) return false;
  if (sourceProxyHosts.has(hostname)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
    const parts = hostname.split(".").map(Number);
    if (parts.some((part) => part > 255)) return false;
    const first = parts[0];
    if (first === 0 || first === 10 || first === 127 || (first === 169 && parts[1] === 254)
      || (first === 172 && parts[1] >= 16 && parts[1] <= 31) || (first === 192 && parts[1] === 168)) return false;
  }
  return true;
}
const coverHostSuffixes = [
  "gtimg.cn",
  "music.126.net",
  "kuwo.cn",
  "kugou.com",
  "migu.cn",
  "hdslb.com",
  "biliimg.com",
  "douyinpic.com",
  "byteimg.com",
  "pstatp.com",
];
const coverCache = new Map();
const lyricsCache = new Map();
const LYRICS_CACHE_MAX = 300;
const LYRICS_CACHE_TTL_MS = 48 * 60 * 60 * 1000;

// ================= 音频磁盘缓存：512MB 上限 · LRU 循环清理 =================
// 预缓冲下来的字节真的落盘，播放时直接读本地，不再每次都回 CDN 拉。
// 上游直链带时效签名，但"预缓冲 → 正式播放"用的是同一个 URL，所以能命中，
// 换歌就不用从零拉流 —— 这是防卡顿最实在的一环。
// 铁律：缓存必须 fail-open。读失败当没命中、写失败当没写，绝不能让缓存把播放搞挂。
const AUDIO_CACHE_LIMIT_BYTES = 512 * 1024 * 1024;
const AUDIO_CACHE_DIR = path.join(dataDir, "audio-cache");
let audioCacheBytes = 0;
let audioCacheReady = false;

function audioCacheKey(target) {
  return crypto.createHash("sha1").update(String(target)).digest("hex").slice(0, 32);
}
function audioCachePath(key) {
  return path.join(AUDIO_CACHE_DIR, key + ".bin");
}
function audioCacheTypePath(key) {
  return path.join(AUDIO_CACHE_DIR, key + ".ct");
}

function initAudioCache() {
  if (audioCacheReady) return;
  audioCacheReady = true;
  try {
    fs.mkdirSync(AUDIO_CACHE_DIR, { recursive: true });
    let total = 0;
    for (const name of fs.readdirSync(AUDIO_CACHE_DIR)) {
      const full = path.join(AUDIO_CACHE_DIR, name);
      try {
        // 上次没写完的残留直接删，别让它占额度也算不清
        if (name.endsWith(".part")) { fs.unlinkSync(full); continue; }
        total += fs.statSync(full).size;
      } catch (error) { /* ignore */ }
    }
    audioCacheBytes = total;
    console.log("[cache] audio cache", Math.round(total / 1048576) + "MB");
    pruneAudioCache(0);
  } catch (error) {
    console.log("[cache] init failed", error && error.message ? error.message : String(error));
  }
}

// 超过上限就按"最久没被读过"循环清理，清到 90% 为止，避免贴着上限反复触发
function pruneAudioCache(pendingBytes) {
  if (audioCacheBytes + (pendingBytes || 0) <= AUDIO_CACHE_LIMIT_BYTES) return;
  let names = [];
  try { names = fs.readdirSync(AUDIO_CACHE_DIR); } catch (error) { return; }
  const entries = [];
  for (const name of names) {
    if (!name.endsWith(".bin")) continue;
    const full = path.join(AUDIO_CACHE_DIR, name);
    try {
      const st = fs.statSync(full);
      entries.push({ full, size: st.size, at: st.atimeMs || st.mtimeMs });
    } catch (error) { /* ignore */ }
  }
  entries.sort((left, right) => left.at - right.at);
  const target = AUDIO_CACHE_LIMIT_BYTES * 0.9;
  let freed = 0;
  for (const entry of entries) {
    if (audioCacheBytes + (pendingBytes || 0) - freed <= target) break;
    try {
      fs.unlinkSync(entry.full);
      try { fs.unlinkSync(entry.full.replace(/\.bin$/, ".ct")); } catch (error) { /* ignore */ }
      audioCacheBytes -= entry.size;
      freed += entry.size;
    } catch (error) { /* ignore */ }
  }
  if (freed > 0) console.log("[cache] pruned", Math.round(freed / 1048576) + "MB", "now", Math.round(audioCacheBytes / 1048576) + "MB");
}

function audioCacheLookup(target) {
  initAudioCache();
  const key = audioCacheKey(target);
  const full = audioCachePath(key);
  try {
    const st = fs.statSync(full);
    if (!st.isFile() || st.size <= 0) return null;
    // 刷新 atime，供 LRU 排序（有的文件系统挂载参数下 atime 不更新，手动摸一下）
    try { fs.utimesSync(full, new Date(), st.mtime); } catch (error) { /* ignore */ }
    let contentType = "audio/mpeg";
    try { contentType = fs.readFileSync(audioCacheTypePath(key), "utf8").trim() || contentType; } catch (error) { /* ignore */ }
    return { path: full, size: st.size, contentType };
  } catch (error) {
    return null;
  }
}

// 从缓存读，支持 Range —— <audio> 基本都带 range 请求，不支持就等于用不上
function serveAudioFromCache(request, response, entry) {
  const total = entry.size;
  const rangeHeader = String(request.headers.range || "").trim();
  const headers = {
    "content-type": entry.contentType || "audio/mpeg",
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "x-yiqi-cache": "hit",
  };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
  if (!match) {
    response.writeHead(200, { ...headers, "content-length": total });
    fs.createReadStream(entry.path).pipe(response);
    return;
  }
  let start = match[1] === "" ? total - Number(match[2] || 0) : Number(match[1]);
  let end = match[2] === "" || match[1] === "" ? total - 1 : Math.min(Number(match[2]), total - 1);
  if (!Number.isFinite(start) || start < 0) start = 0;
  if (!Number.isFinite(end) || end >= total) end = total - 1;
  if (start > end) {
    response.writeHead(416, { "content-range": `bytes */${total}` });
    response.end();
    return;
  }
  response.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${total}`, "content-length": end - start + 1 });
  fs.createReadStream(entry.path, { start, end }).pipe(response);
}
const BILI_AUDIO_CACHE_MAX = 200;
const LYRICS_BG_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const LYRICS_BG_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

function cacheLyricsEntry(key, lyric) {
  lyricsCache.delete(key);
  if (lyricsCache.size >= LYRICS_CACHE_MAX) lyricsCache.delete(lyricsCache.keys().next().value);
  lyricsCache.set(key, { lyric, at: Date.now() });
}

function sweepMemoryCaches() {
  const now = Date.now();
  for (const [key, entry] of lyricsCache) {
    if (now - entry.at >= LYRICS_CACHE_TTL_MS) lyricsCache.delete(key);
  }
  for (const [key, entry] of coverCache) {
    if (entry.expiresAt <= now) coverCache.delete(key);
  }
  for (const [key, entry] of biliAudioCache) {
    if (entry.expiresAt <= now) biliAudioCache.delete(key);
  }
}
setInterval(sweepMemoryCaches, 30 * 60 * 1000).unref?.();

function allowedCoverHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return coverHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

async function coverFor(rawUrl) {
  let target;
  try { target = new URL(String(rawUrl || "")); } catch (error) { throw new Error("封面地址无效"); }
  if (target.protocol === "http:") target.protocol = "https:";
  if (target.protocol !== "https:" || !allowedCoverHost(target.hostname)) throw new Error("封面地址不在兼容列表中");
  let current = target;
  for (let hop = 0; hop < 4; hop += 1) {
    const key = current.toString();
    const cached = coverCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached;
    const upstream = await fetch(current, {
      redirect: "manual",
      headers: { ...commonHeaders, referer: current.hostname.includes("hdslb") || current.hostname.includes("biliimg") ? "https://www.bilibili.com/" : commonHeaders.referer },
      signal: AbortSignal.timeout(8_000),
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      if (!location) throw new Error("封面服务跳转失败");
      current = new URL(location, current);
      if (current.protocol === "http:") current.protocol = "https:";
      if (current.protocol !== "https:" || !allowedCoverHost(current.hostname)) throw new Error("封面地址跳转到了不受支持的主机");
      continue;
    }
    if (!upstream.ok) throw new Error(`封面服务返回 ${upstream.status}`);
    const contentType = String(upstream.headers.get("content-type") || "").split(";")[0];
    if (!contentType.startsWith("image/")) throw new Error("封面响应不是图片");
    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (!buffer.length || buffer.length > 1_500_000) throw new Error("封面文件过大");
    const entry = { buffer, contentType, expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 };
    if (coverCache.size >= 120) coverCache.delete(coverCache.keys().next().value);
    coverCache.set(key, entry);
    return entry;
  }
  throw new Error("封面服务跳转次数过多");
}

function decodeHtml(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
}

function normalizeLyricMatch(value) {
  return String(value || "").normalize("NFKC").toLowerCase().replace(/[\s\u00A0\u2000-\u206F\u3000\uFF00-\uFF60]+/gu, "");
}

// 把歌手字符串拆成规范化歌手列表（用于严格排除翻唱）
// 例："Justin Bieber / Nicki Minaj" -> ["justinbieber", "nickiminaj"]
//     "周杰伦- / A-LNK" -> ["周杰伦", "alnk"]
function normalizeArtistList(value) {
  return String(value || "")
    .split(/\s*(?:\/|、|,|，|&|&amp;|\+|ft\.?|feat\.?|featuring|vs\.?)\s*/iu)
    .map((part) => String(part || "")
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s\-_~.·、,，&+/'"“”‘’（）()\[\]【】<>《》]+/gu, ""))
    .filter(Boolean);
}

// 候选歌手列表必须是目标歌手列表的子集（候选不能比目标多出歌手），
// 且至少匹配到目标中的一个歌手。这能排除 "林俊杰 / 夏蔓蔓" 这类翻唱。
function artistListMatched(targetArtists, candidateArtists) {
  if (!targetArtists.length) return true;
  if (!candidateArtists.length) return false;
  return candidateArtists.every((candidate) => (
    targetArtists.some((target) => candidate === target || candidate.includes(target) || target.includes(candidate))
  ));
}

const LYRIC_MATCH_VERSION_MARKER = /(instrumental|inst|off\s*vocal|karaoke|remix|mix|version|ver\.?|cover|live|edit|arrange|remaster(?:ed)?|伴奏|カラオケ|インスト|リミックス|翻唱|现场版?|dj版?|k歌版?|ktv)/iu;
const LYRIC_MATCH_MIN_SCORE = 8;

function normalizeLyricTitle(value) {
  return String(value || "")
    .replace(/[\(\[（【]\s*(feat|featuring|ft)\.?\s+[^\)\]）】]+[\)\]）】]/giu, "")
    .replace(/\b(feat|featuring|ft)\.?\s+.+$/iu, "")
    .trim();
}

function lyricVersionMarkers(value) {
  const markers = [];
  const pattern = /[\(\[（【]([^\)\]）】]+)[\)\]）】]/g;
  const raw = String(value || "");
  let match;
  while ((match = pattern.exec(raw)) !== null) {
    if (LYRIC_MATCH_VERSION_MARKER.test(match[1])) markers.push(normalizeLyricMatch(match[1]));
  }
  return markers;
}

function lyricDurationSeconds(song) {
  const raw = (song && song.rawInfo) || {};
  const formatted = String((song && song.duration) || "");
  const m = formatted.match(/^(\d+):(\d{1,2})$/);
  if (m) return Number(m[1]) * 60 + Number(m[2]);
  const seconds = Number((song && song.durationSeconds) ?? raw.interval ?? raw.Duration ?? raw.duration ?? raw.dt ?? 0);
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return seconds > 10_000 ? seconds / 1000 : seconds;
}

function lyricMatchScore(target, candidate) {
  const targetTitle = normalizeLyricMatch(normalizeLyricTitle(target.title));
  const candidateTitle = normalizeLyricMatch(normalizeLyricTitle(candidate.title));
  const targetArtist = normalizeLyricMatch(target.artist || "");
  const candidateArtist = normalizeLyricMatch(candidate.artist || "");

  const titleSame = targetTitle === candidateTitle;
  const titleContains = titleSame || targetTitle.includes(candidateTitle) || candidateTitle.includes(targetTitle);
  const markersMatch = lyricVersionMarkers(target.title).join("|") === lyricVersionMarkers(candidate.title).join("|");
  if (!titleContains || !markersMatch) return 0;

  const artistSame = Boolean(targetArtist && candidateArtist && targetArtist === candidateArtist);
  const artistContains = artistSame || Boolean(targetArtist && candidateArtist && (targetArtist.includes(candidateArtist) || candidateArtist.includes(targetArtist)));
  // 放宽歌手匹配：歌手不同只降分，不直接判死（外语歌的歌手写法差异常见）
  if (targetArtist && !artistContains && !titleSame) return 0;

  let score = 0;
  score += titleSame ? 10 : 5;
  if (artistSame) score += 6;
  else if (artistContains) score += 3;
  else if (titleSame) score += 2;

  const targetDuration = lyricDurationSeconds(target);
  const candidateDuration = lyricDurationSeconds(candidate);
  if (targetDuration > 0 && candidateDuration > 0) {
    const diff = Math.abs(targetDuration - candidateDuration);
    if (diff <= 3) score += 6;
    else if (diff <= 10) score += 3;
    else return 0;
  }
  return score;
}

function bestLyricMatch(target, candidates) {
  let best = null;
  let bestScore = 0;
  for (const candidate of candidates || []) {
    const score = lyricMatchScore(target, candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return bestScore >= LYRIC_MATCH_MIN_SCORE ? best : null;
}

function mergeLyricsWithTranslation(original, translated) {
  if (!original || !translated) return original || "";
  const parseLines = (text) => {
    const out = [];
    for (const rawLine of String(text || "").split(/\r?\n/)) {
      const match = rawLine.match(/^\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\](.*)$/);
      if (!match) continue;
      const secs = Number(match[1]) * 60 + Number(match[2]) + Number("0." + String(match[3] || "0").padEnd(3, "0"));
      const text = String(match[4] || "").trim();
      if (text) out.push({ time: secs, text });
    }
    return out;
  };
  const orig = parseLines(original);
  const trans = parseLines(translated);
  if (!orig.length || !trans.length) return original;
  const merged = [];
  let transIndex = 0;
  for (const line of orig) {
    merged.push(line);
    let matched = null;
    let bestDistance = 3;
    for (let index = transIndex; index < trans.length; index += 1) {
      const t = trans[index];
      const distance = Math.abs(t.time - line.time);
      if (distance <= bestDistance) { bestDistance = distance; matched = t; transIndex = index; }
      if (t.time > line.time + 3) break;
    }
    if (matched) merged.push({ time: line.time, text: matched.text });
  }
  return merged.map((l) => {
    const m = Math.floor(l.time / 60);
    const sec = l.time - m * 60;
    return "[" + String(m).padStart(2, "0") + ":" + sec.toFixed(2).padStart(5, "0") + "]" + l.text;
  }).join("\n");
}

async function lyricsFor(item) {
  if (!item || item.type !== "music") return "";
  const key = songKey(item);
  const cachedLyric = lyricsCache.get(key);
  if (cachedLyric && Date.now() - cachedLyric.at < LYRICS_CACHE_TTL_MS) return cachedLyric.lyric;
  if (cachedLyric) lyricsCache.delete(key);
  const source = String(item.sourceKey || "");
  const id = String(item.id || "");
  const raw = item.rawInfo || {};
  let lyric = "";
  // QQ 音乐优先获取歌词：非 QQ 歌曲先按歌名/歌手搜索匹配
  let qqMid = source === "tx" ? id : "";
  if (!qqMid) {
    try {
      const qqResults = await searchTx(`${item.title} ${item.artist || ""}`.trim(), 5);
      const match = bestLyricMatch(item, qqResults);
      if (match && match.id) qqMid = String(match.id);
    } catch (error) { /* ignore */ }
  }
  if (qqMid) {
    try {
      const qqBody = await fetchJson(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(qqMid)}&format=json&nobase64=1`, { referer: "https://y.qq.com/" });
      lyric = decodeHtml(qqBody && qqBody.lyric ? qqBody.lyric : "");
    } catch (error) { /* ignore */ }
  }
  if (!lyric && source === "wy") {
    const body = await fetchJson(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`, { referer: "https://music.163.com/" });
    lyric = body?.lrc?.lyric || "";
  } else if (!lyric && source === "tx") {
    const body = await fetchJson(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(id)}&format=json&nobase64=1`, { referer: "https://y.qq.com/" });
    lyric = decodeHtml(body?.lyric || "");
  } else if (source === "kw") {
    const body = await fetchJson(`https://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=${encodeURIComponent(id)}&httpsStatus=1`, { referer: "https://www.kuwo.cn/" });
    lyric = (body?.data?.lrclist || []).map((line) => {
      const seconds = Number(line.time) || 0;
      const stamp = `${Math.floor(seconds / 60).toString().padStart(2, "0")}:${(seconds % 60).toFixed(2).padStart(5, "0")}`;
      return `[${stamp}]${line.lineLyric || ""}`;
    }).join("\n");
  } else if (source === "kg") {
    const duration = Number(raw.Duration ?? raw.duration ?? 0);
    const hash = String(raw.hash ?? raw.FileHash ?? "");
    const search = await fetchJson(`https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(item.title)}&hash=${encodeURIComponent(hash)}&timelength=${Math.round(duration)}&lrctxt=1`, {
      "KG-RC": "1",
      "KG-THash": "expand_search_manager.cpp:852736169:451",
    });
    const candidate = search?.candidates?.[0];
    if (candidate) {
      const download = await fetchJson(`https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=lrc&charset=utf8`, {
        "KG-RC": "1",
        "KG-THash": "expand_search_manager.cpp:852736169:451",
      });
      if (download?.content) lyric = Buffer.from(download.content, "base64").toString("utf8");
    }
  } else if (source === "mg") {
    const rawUrl = String(raw.lyricUrl ?? raw.lrcUrl ?? raw.mrcurl ?? raw.trcUrl ?? "");
    if (rawUrl) {
      const target = new URL(rawUrl);
      if (target.protocol === "https:" && target.hostname === "d.musicapp.migu.cn") {
        const response = await fetch(target);
        if (response.ok) lyric = await response.text();
      }
    }
  }
  // 外语歌词翻译：管理员可关闭（lyrics_translation_enabled），开启时优先按歌名/歌手在网易云搜索匹配（命中率高于用原平台 id），合并 tlyric 译文
  if (setting("lyrics_translation_enabled", "1") === "1") {
  try {
    let wySearchId = "";
    const wyResults = await searchWy(`${item.title} ${item.artist || ""}`.trim(), 8);
    const match = bestLyricMatch(item, wyResults);
    if (match && match.id) wySearchId = String(match.id);
    if (!wySearchId && source === "wy") wySearchId = id;
    if (wySearchId) {
      const wyBody = await fetchJson(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(wySearchId)}&lv=1&kv=1&tv=1`, { referer: "https://music.163.com/" });
      if (!lyric && wyBody && wyBody.lrc && wyBody.lrc.lyric) lyric = wyBody.lrc.lyric;
      if (lyric && wyBody && wyBody.tlyric && wyBody.tlyric.lyric) {
        lyric = mergeLyricsWithTranslation(lyric, wyBody.tlyric.lyric);
      }
    }
  } catch (error) { /* ignore */ }
  }

  cacheLyricsEntry(key, lyric);
  return lyric;
}

const lyricsBgDir = path.join(dataDir, "lyrics-bg");
fs.mkdirSync(lyricsBgDir, { recursive: true });
const lyricsBgTypes = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".bmp", "image/bmp"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".ogg", "video/ogg"],
  [".ogv", "video/ogg"],
  [".mov", "video/quicktime"],
  [".m4v", "video/mp4"],
]);

function cleanupLyricsBackgrounds() {
  const currentMatch = String(setting("lyrics_bg_url", "")).match(/\/api\/background\/([^/?#]+)/);
  const currentName = currentMatch ? path.basename(decodeURIComponent(currentMatch[1])) : "";
  let names = [];
  try { names = fs.readdirSync(lyricsBgDir); } catch (error) { return; }
  const now = Date.now();
  const entries = [];
  let totalBytes = 0;
  for (const name of names) {
    const filePath = path.join(lyricsBgDir, name);
    let stat;
    try { stat = fs.statSync(filePath); } catch (error) { continue; }
    if (!stat.isFile()) continue;
    entries.push({ name, filePath, size: stat.size, mtimeMs: stat.mtimeMs });
    totalBytes += stat.size;
  }
  const unused = [];
  for (const entry of entries) {
    if (entry.name === currentName) continue;
    const isUploading = entry.name.endsWith(".uploading");
    const stale = now - entry.mtimeMs > LYRICS_BG_MAX_AGE_MS;
    if (isUploading || stale) {
      try { fs.unlinkSync(entry.filePath); totalBytes -= entry.size; } catch (error) { /* ignore */ }
    } else {
      unused.push(entry);
    }
  }
  unused.sort((left, right) => left.mtimeMs - right.mtimeMs);
  for (const entry of unused) {
    if (totalBytes <= LYRICS_BG_MAX_TOTAL_BYTES) break;
    try { fs.unlinkSync(entry.filePath); totalBytes -= entry.size; } catch (error) { /* ignore */ }
  }
}
cleanupLyricsBackgrounds();
setInterval(cleanupLyricsBackgrounds, 6 * 60 * 60 * 1000).unref?.();

const localAudioTypes = new Map([
  [".mp3", "audio/mpeg"],
  [".flac", "audio/flac"],
  [".wav", "audio/wav"],
  [".m4a", "audio/mp4"],
  [".aac", "audio/aac"],
  [".ogg", "audio/ogg"],
  [".opus", "audio/ogg"],
  [".webm", "audio/webm"],
]);

function decodedFileName(value) {
  try { return decodeURIComponent(String(value || "")); } catch { return String(value || ""); }
}

async function saveLocalMusic(request, session) {
  const originalName = path.basename(decodedFileName(request.headers["x-file-name"] || "本地音乐")).slice(0, 180);
  const extension = path.extname(originalName).toLowerCase();
  const canonicalMime = localAudioTypes.get(extension);
  if (!canonicalMime) throw new Error("支持 MP3、FLAC、WAV、M4A、AAC、OGG、OPUS 和 WebM 音频");
  const occupied = Number(db.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM local_music").get().total) || 0;
  const maxFileBytes = 500 * 1024 * 1024;
  const maxTotalBytes = 10 * 1024 * 1024 * 1024;
  if (occupied >= maxTotalBytes) throw new Error("主机本地音乐存储已达到 10GB 上限");
  const declaredBytes = Number(request.headers["content-length"]) || 0;
  if (declaredBytes > maxFileBytes) throw new Error("单个文件最大 500MB，主机总容量最大 10GB");
  if (declaredBytes && occupied + declaredBytes > maxTotalBytes) throw new Error("主机本地音乐总容量将超过 10GB 上限");
  const id = crypto.randomUUID();
  const storedName = `${id}${extension}`;
  const destination = path.join(localMusicDir, storedName);
  const temporary = path.join(localMusicDir, `${id}.uploading`);
  const output = fs.createWriteStream(temporary, { flags: "wx" });
  let bytes = 0;
  try {
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > maxFileBytes || occupied + bytes > maxTotalBytes) throw new Error("单个文件最大 500MB，主机总容量最大 10GB");
      if (!output.write(chunk)) await new Promise((resolve) => output.once("drain", resolve));
    }
    await new Promise((resolve, reject) => {
      output.once("error", reject);
      output.end(resolve);
    });
    if (!bytes) throw new Error("音频文件为空");
    fs.renameSync(temporary, destination);
    db.prepare("INSERT INTO local_music (id, stored_name, original_name, mime_type, size, owner_client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, storedName, originalName, canonicalMime, bytes, session.clientId, Date.now());
  } catch (error) {
    output.destroy();
    try { fs.unlinkSync(temporary); } catch {}
    try { fs.unlinkSync(destination); } catch {}
    throw error;
  }
  const title = path.basename(originalName, extension).replace(/[_]+/g, " ").trim() || "本地音乐";
  return {
    type: "music",
    id,
    title,
    artist: "本地音乐",
    album: "本机导入",
    duration: "",
    sourceKey: "local",
    sourceName: "本地音乐",
    coverUrl: "",
    audioUrl: `/api/local-music/${id}`,
    rawInfo: { originalName },
  };
}

function serveLocalMusic(request, response, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return json(response, 404, { error: "没有找到本地音乐" });
  const record = db.prepare("SELECT * FROM local_music WHERE id = ?").get(id);
  if (!record) return json(response, 404, { error: "没有找到本地音乐" });
  const filePath = path.join(localMusicDir, record.stored_name);
  if (!fs.existsSync(filePath)) return json(response, 404, { error: "本地音乐文件已丢失" });
  const size = fs.statSync(filePath).size;
  const range = String(request.headers.range || "");
  const headers = {
    "content-type": record.mime_type,
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  if (range) {
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (!match) return json(response, 416, { error: "无效的音频范围" }, { "content-range": `bytes */${size}` });
    let start;
    let end;
    if (!match[1] && match[2]) {
      const suffixLength = Number(match[2]);
      if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
        return json(response, 416, { error: "无效的音频范围" }, { "content-range": `bytes */${size}` });
      }
      start = Math.max(0, size - suffixLength);
      end = size - 1;
    } else {
      start = match[1] ? Number(match[1]) : 0;
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) {
      return json(response, 416, { error: "音频范围超出文件大小" }, { "content-range": `bytes */${size}` });
    }
    response.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    fs.createReadStream(filePath, { start, end }).pipe(response);
    return;
  }
  response.writeHead(200, { ...headers, "content-length": size });
  fs.createReadStream(filePath).pipe(response);
}

const chatImageTypes = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

function removeChatAttachment(id) {
  if (!id) return;
  const record = db.prepare("SELECT stored_name FROM chat_attachments WHERE id = ?").get(id);
  if (record) {
    try { fs.unlinkSync(path.join(chatFilesDir, record.stored_name)); } catch {}
    db.prepare("DELETE FROM chat_attachments WHERE id = ?").run(id);
  }
}

async function saveChatFile(request, session) {
  const originalName = path.basename(decodedFileName(request.headers["x-file-name"] || "聊天文件")).slice(0, 180) || "聊天文件";
  const rawExtension = path.extname(originalName).toLowerCase();
  const extension = /^\.[a-z0-9]{1,10}$/.test(rawExtension) ? rawExtension : ".bin";
  const imageMime = chatImageTypes.get(extension);
  const requestedMime = String(request.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  const kind = imageMime && requestedMime === imageMime ? "image" : "file";
  const mimeType = kind === "image" ? imageMime : "application/octet-stream";
  const occupied = Number(db.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM chat_attachments").get().total) || 0;
  const maxFileBytes = 20 * 1024 * 1024;
  const maxTotalBytes = 1024 * 1024 * 1024;
  if (occupied >= maxTotalBytes) throw new Error("聊天室文件存储已达到 1GB 上限");

  const id = crypto.randomUUID();
  const storedName = `${id}${extension}`;
  const destination = path.join(chatFilesDir, storedName);
  const temporary = path.join(chatFilesDir, `${id}.uploading`);
  const output = fs.createWriteStream(temporary, { flags: "wx" });
  let bytes = 0;
  try {
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > maxFileBytes || occupied + bytes > maxTotalBytes) throw new Error("单个聊天文件最大 20MB，主机总容量最大 1GB");
      if (!output.write(chunk)) await new Promise((resolve) => output.once("drain", resolve));
    }
    await new Promise((resolve, reject) => {
      output.once("error", reject);
      output.end(resolve);
    });
    if (!bytes) throw new Error("文件内容为空");
    fs.renameSync(temporary, destination);
    db.prepare("INSERT INTO chat_attachments (id, stored_name, original_name, mime_type, size, kind, owner_client_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, storedName, originalName, mimeType, bytes, kind, session.clientId, Date.now());
    try {
      db.prepare("INSERT INTO messages (client_id, nickname, role, body, attachment_id, recalled, created_at) VALUES (?, ?, ?, '', ?, 0, ?)")
        .run(session.clientId, session.nickname || "用户", session.role, id, Date.now());
    } catch (error) {
      removeChatAttachment(id);
      throw error;
    }
  } catch (error) {
    output.destroy();
    try { fs.unlinkSync(temporary); } catch {}
    try { fs.unlinkSync(destination); } catch {}
    throw error;
  }
  return { id, originalName, size: bytes, kind };
}

function serveChatFile(response, id) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) return json(response, 404, { error: "没有找到聊天文件" });
  const record = db.prepare("SELECT * FROM chat_attachments WHERE id = ?").get(id);
  if (!record) return json(response, 404, { error: "没有找到聊天文件" });
  const filePath = path.join(chatFilesDir, record.stored_name);
  if (!fs.existsSync(filePath)) return json(response, 404, { error: "聊天文件已丢失" });
  const disposition = record.kind === "image" ? "inline" : "attachment";
  response.writeHead(200, {
    "content-type": record.mime_type,
    "content-length": record.size,
    "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(record.original_name)}`,
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  });
  fs.createReadStream(filePath).pipe(response);
}

async function routeApi(request, response, url) {
  const pathname = url.pathname;

function sourceImportBaseUrl() {
  return lanAddresses.length ? `http://${lanAddresses[0]}:${port}` : `http://127.0.0.1:${port}`;
}

function validSourceImportToken(token) {
  if (typeof token !== "string" || !/^[a-f0-9]{16,48}$/i.test(token)) return false;
  const record = sourceImportTokens.get(token);
  if (!record || record.expiresAt < Date.now()) {
    sourceImportTokens.delete(token);
    return false;
  }
  return true;
}

function issueSourceImportToken() {
  for (const [token, record] of sourceImportTokens) {
    if (record.expiresAt < Date.now()) sourceImportTokens.delete(token);
  }
  const token = crypto.randomBytes(12).toString("hex");
  sourceImportTokens.set(token, { expiresAt: Date.now() + 10 * 60_000 });
  return token;
}

function saveSourceSetting(body) {
  const code = String(body.code || "");
  const name = String(body.name || "自定义音源").trim().slice(0, 80);
  if (code.length < 20 || code.length > 600_000 || !LX_SOURCE_SIGNATURE.test(code)) {
    throw new Error("这不是可识别的 LX 音源文件");
  }
  const list = loadSourceList();
  if (!list.length) {
    list.push({ id: makeSourceId(), name, code, revision: sourceRevision, enabled: true });
  } else {
    list[0].name = name;
    list[0].code = code;
    list[0].revision = (Number(list[0].revision || 0) || 0) + 1;
    list[0].enabled = list[0].enabled !== false;
  }
  const saved = saveSourceList(list);
  const primary = saved.find((entry) => entry.enabled !== false) || saved[0] || null;
  return { ok: true, revision: Number(setting("source_revision", "0")) || 0, name: primary ? primary.name : name };
}

  if (request.method === "GET" && pathname === "/api/state") return json(response, 200, publicState());

  if (request.method === "GET" && pathname === "/api/connect-qr.svg") {
    const address = lanAddresses.length ? `http://${lanAddresses[0]}:${port}/` : `http://127.0.0.1:${port}/`;
    const svg = qrSvg(address);
    response.writeHead(200, {
      "content-type": "image/svg+xml; charset=utf-8",
      "content-length": Buffer.byteLength(svg),
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    });
    response.end(svg);
    return;
  }

  if (request.method === "GET" && pathname === "/api/host/source-import-qr") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以生成导入二维码" });
    const token = issueSourceImportToken();
    const importUrl = `${sourceImportBaseUrl()}/api/source-import-page?token=${token}`;
    return json(response, 200, { url: importUrl, qr: `/api/source-import-qr.svg?token=${token}` });
  }

  if (request.method === "GET" && pathname === "/api/source-import-qr.svg") {
    const token = String(url.searchParams.get("token") || "");
    if (!validSourceImportToken(token)) return json(response, 403, { error: "导入链接已过期，请在电视上重新打开" });
    const svg = qrSvg(`${sourceImportBaseUrl()}/api/source-import-page?token=${token}`);
    response.writeHead(200, {
      "content-type": "image/svg+xml; charset=utf-8",
      "content-length": Buffer.byteLength(svg),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(svg);
    return;
  }

  if (request.method === "GET" && pathname === "/api/source-import-page") {
    const token = String(url.searchParams.get("token") || "");
    if (!validSourceImportToken(token)) return json(response, 403, { error: "导入链接已过期，请在电视上重新打开" });
    if (!serveFile(response, path.join(publicDir, "source-import.html"))) response.end("Not found");
    return;
  }

  if (request.method === "POST" && pathname === "/api/playlists/import") {
    try {
      const body = await readJson(request, 10_000);
      const sharedLink = String(body.url || "").trim();
      if (!sharedLink || sharedLink.length > 2_000) return json(response, 400, { error: "请粘贴有效的公开歌单分享链接" });
      const playlist = await importPublicPlaylist(sharedLink);
      const songs = Array.isArray(playlist.songs) ? playlist.songs.slice(0, 500) : [];
      if (!songs.length) return json(response, 404, { error: "歌单中没有可导入的公开歌曲" });
      return json(response, 200, {
        ...playlist,
        songs,
        imported: songs.length,
        warning: playlist.songs.length > 500 ? "歌单超过上限，仅导入前 500 首" : "",
      });
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : "公开歌单识别失败" });
    }
  }

  if (request.method === "POST" && pathname === "/api/playlists/save") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request, 10_000_000);
    const songs = Array.isArray(body.songs) ? body.songs.slice(0, 500) : [];
    if (!songs.length) return json(response, 400, { error: "歌单为空" });
    const name = String(body.name || "我的歌单").trim().slice(0, 80);
    const platform = String(body.platform || "").trim().slice(0, 40);
    const result = db.prepare("INSERT INTO user_playlists (client_id, platform, name, songs_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(session.clientId, platform, name, JSON.stringify(songs), Date.now());
    const savedRow = db.prepare("SELECT id FROM user_playlists WHERE client_id = ? ORDER BY id DESC LIMIT 1").get(session.clientId);
    return json(response, 201, { id: Number(savedRow && savedRow.id) || 0 });
  }

  if (request.method === "GET" && pathname === "/api/playlists/mine") {
    const session = requireUser(request, response);
    if (!session) return;
    const rows = db.prepare("SELECT id, platform, name, songs_json AS songsJson, created_at AS createdAt FROM user_playlists WHERE client_id = ? ORDER BY id DESC LIMIT 20").all(session.clientId);
    return json(response, 200, {
      playlists: rows.map((row) => {
        let songs = [];
        try { songs = JSON.parse(row.songsJson); } catch (error) { /* ignore */ }
        return { id: Number(row.id), platform: row.platform, name: row.name, createdAt: Number(row.createdAt), songs };
      }),
    });
  }

  if (request.method === "DELETE" && pathname.startsWith("/api/playlists/mine/")) {
    const session = requireUser(request, response);
    if (!session) return;
    const id = Number(pathname.split("/").pop());
    db.prepare("DELETE FROM user_playlists WHERE id = ? AND client_id = ?").run(id, session.clientId);
    return json(response, 200, { ok: true });
  }
  if (request.method === "POST" && pathname === "/api/local-music") {
    const session = requireUser(request, response);
    if (!session) return;
    try {
      const item = await saveLocalMusic(request, session);
      return json(response, 201, { item });
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : "本地音乐导入失败" });
    }
  }

  if (request.method === "GET" && pathname === "/api/local-music") {
    const session = requireUser(request, response);
    if (!session) return;
    const rows = db.prepare("SELECT id, original_name AS name, mime_type AS mimeType, size, created_at AS createdAt FROM local_music ORDER BY created_at DESC LIMIT 200").all();
    return json(response, 200, {
      items: rows.map((row) => ({
        type: "music",
        id: String(row.id),
        title: String(row.name || "本地音乐").replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim() || "本地音乐",
        artist: "本地音乐",
        album: "本机导入",
        duration: "",
        sourceKey: "local",
        sourceName: "本地音乐",
        coverUrl: "",
        audioUrl: `/api/local-music/${row.id}`,
        rawInfo: { originalName: row.name },
      })),
    });
  }

  if (request.method === "GET" && pathname.startsWith("/api/local-music/")) {
    const id = pathname.slice("/api/local-music/".length);
    serveLocalMusic(request, response, id);
    return;
  }

  if (request.method === "GET" && pathname.startsWith("/api/chat/file/")) {
    const id = pathname.slice("/api/chat/file/".length);
    serveChatFile(response, id);
    return;
  }

  if (request.method === "GET" && pathname.startsWith("/api/background/")) {
    const rawName = decodeURIComponent(pathname.slice("/api/background/".length));
    const name = path.basename(rawName);
    const extension = path.extname(name).toLowerCase();
    const mime = lyricsBgTypes.get(extension);
    if (!mime || name !== rawName || name.includes("..")) {
      return json(response, 404, { error: "没有找到背景文件" });
    }
    const filePath = path.join(lyricsBgDir, name);
    if (!fs.existsSync(filePath)) return json(response, 404, { error: "背景文件已丢失" });
    const size = fs.statSync(filePath).size;
    const range = String(request.headers.range || "");
    const headers = {
      "content-type": mime,
      "accept-ranges": "bytes",
      "cache-control": "private, max-age=86400",
      "x-content-type-options": "nosniff",
    };
    if (range) {
      const match = range.match(/^bytes=(\d*)-(\d*)$/);
      if (!match) return json(response, 416, { error: "无效的播放范围" }, { "content-range": `bytes */${size}` });
      let start;
      let end;
      if (!match[1] && match[2]) {
        const suffixLength = Number(match[2]);
        if (!Number.isInteger(suffixLength) || suffixLength <= 0) {
          return json(response, 416, { error: "无效的播放范围" }, { "content-range": `bytes */${size}` });
        }
        start = Math.max(0, size - suffixLength);
        end = size - 1;
      } else {
        start = match[1] ? Number(match[1]) : 0;
        end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
      }
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= size) {
        return json(response, 416, { error: "范围超出文件大小" }, { "content-range": `bytes */${size}` });
      }
      response.writeHead(206, { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
      fs.createReadStream(filePath, { start, end }).pipe(response);
      return;
    }
    response.writeHead(200, { ...headers, "content-length": size });
    fs.createReadStream(filePath).pipe(response);
    return;
  }

  if (request.method === "GET" && pathname === "/api/audio-proxy") {
    const target = String(url.searchParams.get("url") || "");
    const referer = String(url.searchParams.get("referer") || "");
    if (!/^https?:\/\//i.test(target) || target.length > 1200) {
      return json(response, 400, { error: "播放地址无效" });
    }
    let targetHost = "";
    try { targetHost = new URL(target).hostname.toLowerCase(); } catch (error) { return json(response, 400, { error: "播放地址无效" }); }
    if (targetHost === "127.0.0.1" || targetHost === "localhost" || targetHost === "::1" || targetHost === "[::1]") {
      return json(response, 400, { error: "不支持代理本地地址" });
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      const headers = {
        ...commonHeaders,
        "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
        accept: "audio/*,*/*;q=0.8",
        // 显式要 identity。实测 undici 只要请求带 Range 就已经自动发 identity
        // （不带 Range 时才默认 gzip, deflate），所以这行是防回归的兜底，
        // 不是当前卡顿的病因 —— 别把它当成修复点。
        "accept-encoding": "identity",
        "range": request.headers.range ? String(request.headers.range) : "bytes=0-",
      };
      if (referer) headers.referer = referer;
      // 先看本地缓存：命中就直接读盘，连上游都不用访问
      try {
        const cached = audioCacheLookup(target);
        if (cached) {
          console.log("[cache] hit", Math.round(cached.size / 1024) + "KB", targetHost);
          serveAudioFromCache(request, response, cached);
          return;
        }
      } catch (error) { /* 缓存异常一律当没命中 */ }
      const upstream = await fetch(target, { headers, signal: controller.signal, redirect: "follow" });
      clearTimeout(timeout);
      if (!upstream.ok || !upstream.body) throw new Error("音频源返回异常: " + upstream.status);
      const responseHeaders = {
        "content-type": upstream.headers.get("content-type") || "audio/mpeg",
        "accept-ranges": upstream.headers.get("accept-ranges") || "bytes",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      };
      for (const name of ["content-length", "content-range"]) {
        // 上游忽略 Range 直接回 200 时不能再带 content-range：那是 206 才合法的头，
        // 带上会让部分内核判定响应不一致而中断流（"播到一半停住"）。
        if (name === "content-range" && upstream.status !== 206) continue;
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      response.writeHead(upstream.status, responseHeaders);
      const stream = Readable.fromWeb(upstream.body);
      // 边转发边落盘。只缓存"从 0 开始的完整响应"：拖进度条拿到的局部 Range 是半截文件，
      // 缓存了之后播到那儿就断，比不缓存更糟。字节数对不上（中途断流）也直接丢。
      let cachePart = "";
      let cacheWriter = null;
      try {
        const rangeHeader = String(request.headers.range || "").trim();
        const fromStart = !rangeHeader || /^bytes=0-$/i.test(rangeHeader) || /^bytes=0-\d*$/i.test(rangeHeader);
        const declared = Number(upstream.headers.get("content-length") || 0);
        if (upstream.status === 200 && fromStart && declared > 64 * 1024) {
          initAudioCache();
          const cacheKey = audioCacheKey(target);
          cachePart = audioCachePath(cacheKey) + "." + Date.now() + ".part";
          const writer = fs.createWriteStream(cachePart);
          cacheWriter = writer;
          let written = 0;
          let broken = false;
          stream.on("data", (chunk) => { written += chunk.length; });
          writer.on("error", () => {
            broken = true;
            try { fs.unlinkSync(cachePart); } catch (error) { /* ignore */ }
          });
          writer.on("finish", () => {
            if (broken) return;
            if (written !== declared) {
              try { fs.unlinkSync(cachePart); } catch (error) { /* ignore */ }
              return;
            }
            try {
              pruneAudioCache(written);
              fs.renameSync(cachePart, audioCachePath(cacheKey));
              audioCacheBytes += written;
              try {
                fs.writeFileSync(audioCacheTypePath(cacheKey), String(upstream.headers.get("content-type") || "audio/mpeg"));
              } catch (error) { /* ignore */ }
              console.log("[cache] stored", Math.round(written / 1024) + "KB", "total", Math.round(audioCacheBytes / 1048576) + "MB");
            } catch (error) {
              try { fs.unlinkSync(cachePart); } catch (inner) { /* ignore */ }
            }
          });
          stream.pipe(writer);
        }
      } catch (error) { /* 缓存写失败不影响播放 */ }
      // 上游挂在半路不吐数据时，浏览器会永远停在 waiting（不报错也不重连）。
      // 20 秒没有任何字节就主动断开，剩下的交给客户端看门狗续播。
      // （原来是 45 秒：上游挂住时用户要干等 45 秒才恢复，体感就是"卡死了"）
      let lastChunkAt = Date.now();
      let idleTimer = setInterval(() => {
        if (Date.now() - lastChunkAt > 20_000) {
          clearInterval(idleTimer);
          idleTimer = 0;
          console.log("[audio-proxy] idle timeout, aborting", targetHost);
          try { controller.abort(); } catch (error) { /* ignore */ }
          try { response.end(); } catch (error) { /* ignore */ }
        }
      }, 5000);
      const clearIdle = () => { if (idleTimer) { clearInterval(idleTimer); idleTimer = 0; } };
      stream.on("data", () => { lastChunkAt = Date.now(); });
      response.on("finish", clearIdle);
      response.on("close", () => {
        clearIdle();
        try {
          if (upstream.body && typeof upstream.body.cancel === "function") {
            upstream.body.cancel().catch(() => {});
          }
        } catch (error) { /* ignore */ }
        try { stream.destroy(); } catch (error) { /* ignore */ }
        try { controller.abort(); } catch (error) { /* ignore */ }
        // 播放被中断（切歌/暂停）时缓存只写了一半，必须删掉，
        // 否则下次会命中半截文件 —— 那比没有缓存更糟。
        if (cacheWriter && cachePart) {
          try { cacheWriter.destroy(); } catch (error) { /* ignore */ }
          try { fs.unlinkSync(cachePart); } catch (error) { /* ignore */ }
        }
      });
      stream.on("error", () => response.end());
      stream.pipe(response);
      return;
    } catch (error) {
      if (!response.headersSent) return json(response, 502, { error: friendlyFetchError(error) });
      response.end();
      return;
    }
  }

  if (request.method === "GET" && pathname === "/api/cover") {
    try {
      const cover = await coverFor(url.searchParams.get("url"));
      response.writeHead(200, {
        "content-type": cover.contentType,
        "content-length": cover.buffer.length,
        "cache-control": "public, max-age=604800, immutable",
      });
      response.end(cover.buffer);
    } catch (error) {
      // B站封面走独立逻辑：获取失败时返回 404，不套用平台音乐默认封面
      const rawCoverUrl = String(url.searchParams.get("url") || "");
      const isBiliCover = /hdslb\.com|biliimg\.com/i.test(rawCoverUrl);
      if (!isBiliCover) {
        const defaultPath = path.join(publicDir, "default-cover.png");
        if (fs.existsSync(defaultPath)) {
          response.writeHead(200, { "content-type": "image/png", "cache-control": "public, max-age=604800, immutable" });
          fs.createReadStream(defaultPath).pipe(response);
          return;
        }
      }
      json(response, 404, { error: error instanceof Error ? error.message : "封面获取失败" });
    }
    return;
  }

  if (request.method === "POST" && pathname === "/api/ping") {
    const session = requireUser(request, response);
    if (!session) return;
    db.prepare("UPDATE users SET last_seen = ?, ip = ? WHERE client_id = ?").run(Date.now(), clientIp(request), session.clientId);
    broadcast();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/nickname") {
    const session = requireUser(request, response);
    if (!session) return;
    if (session.role === "admin") return json(response, 400, { error: "管理员昵称不可修改" });
    const body = await readJson(request);
    const requestedNickname = String(body.nickname || "").trim().replace(/\s+/g, " ");
    if (!NICKNAME_RE.test(requestedNickname)) {
      return json(response, 400, { error: "昵称需要 1–16 个文字、数字或空格" });
    }
    const sameName = db.prepare("SELECT client_id FROM users WHERE lower(nickname) = lower(?) AND client_id <> ?").get(requestedNickname, session.clientId);
    if (sameName) return json(response, 409, { error: "昵称已被使用，请换一个" });
    try {
      db.exec("BEGIN");
      db.prepare("UPDATE users SET nickname = ?, last_seen = ? WHERE client_id = ?").run(requestedNickname, Date.now(), session.clientId);
      db.prepare("UPDATE messages SET nickname = ? WHERE client_id = ?").run(requestedNickname, session.clientId);
      db.prepare("UPDATE queue SET requester_name = ? WHERE requester_id = ?").run(requestedNickname, session.clientId);
      db.prepare("UPDATE user_blacklist SET nickname = ? WHERE client_id = ?").run(requestedNickname, session.clientId);
      if (playback.current?.requesterId === session.clientId) playback.current.requesterName = requestedNickname;
      db.exec("COMMIT");
    } catch {
      try { db.exec("ROLLBACK"); } catch {}
      return json(response, 409, { error: "昵称已被使用，请换一个" });
    }
    broadcast();
    return json(response, 200, { ok: true, nickname: requestedNickname });
  }

  if (request.method === "GET" && pathname === "/api/events") {
    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    response.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    eventClients.add(response);
    const heartbeat = setInterval(() => {
      try { response.write(": ping\n\n"); } catch { clearInterval(heartbeat); eventClients.delete(response); }
    }, 25_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      eventClients.delete(response);
    });
    return;
  }

  if (request.method === "POST" && pathname === "/api/join") {
    const body = await readJson(request);
    const clientId = String(body.clientId || "").trim();
    const requestedNickname = String(body.nickname || "").trim().replace(/\s+/g, " ");
    if (!/^[a-f0-9-]{20,80}$/i.test(clientId)) {
      return json(response, 400, { error: "设备标识无效，请刷新页面后重试" });
    }
    if (requestedNickname && !NICKNAME_RE.test(requestedNickname)) {
      return json(response, 400, { error: "昵称需要 1–16 个文字、数字或空格" });
    }
    const ip = clientIp(request) || "未知IP";
    let nickname = requestedNickname || ip;
    if (!requestedNickname) {
      let suffix = 2;
      while (db.prepare("SELECT client_id FROM users WHERE lower(nickname) = lower(?) AND client_id <> ?").get(nickname, clientId)) {
        nickname = `${ip} (${suffix})`;
        suffix += 1;
      }
    }
    const banned = db.prepare("SELECT client_id FROM user_blacklist WHERE client_id = ?").get(clientId);
    if (banned) return json(response, 403, { error: "该设备已被管理员拉黑" });
    const sameName = db.prepare("SELECT client_id FROM users WHERE lower(nickname) = lower(?) AND client_id <> ?").get(nickname, clientId);
    if (sameName) return json(response, 409, { error: "昵称已被使用，请换一个" });
    const now = Date.now();
    try {
      db.prepare(`
        INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip) VALUES (?, ?, 0, ?, ?, ?)
        ON CONFLICT(client_id) DO UPDATE SET nickname=excluded.nickname, last_seen=excluded.last_seen, ip=excluded.ip
      `).run(clientId, nickname, now, now, ip);
    } catch { return json(response, 409, { error: "昵称已被使用，请换一个" }); }
    const token = createSession(clientId, "user");
    broadcast();
    return json(response, 201, { token, nickname, role: "user" });
  }

  if (request.method === "POST" && pathname === "/api/admin/login") {
    const body = await readJson(request);
    const account = db.prepare("SELECT * FROM admin_account WHERE id = 1").get();
    const candidate = passwordDigest(String(body.password || ""), account.password_salt);
    const validUser = crypto.timingSafeEqual(Buffer.from(sha256(String(body.username || ""))), Buffer.from(sha256(account.username)));
    const validPassword = crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(account.password_hash));
    if (!validUser || !validPassword) return json(response, 401, { error: "管理员账号或密码错误" });
    const baseClientId = String(body.clientId || crypto.randomUUID());
    const clientId = `admin:${baseClientId}`;
    const now = Date.now();
    db.prepare("DELETE FROM users WHERE nickname = '管理员' AND client_id <> ?").run(clientId);
    db.prepare(`
      INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip) VALUES (?, '管理员', 0, ?, ?, ?)
      ON CONFLICT(client_id) DO UPDATE SET nickname='管理员', banned=0, last_seen=excluded.last_seen, ip=excluded.ip
    `).run(clientId, now, now, clientIp(request));
    const token = createSession(clientId, "admin");
    return json(response, 200, { token, nickname: "管理员", role: "admin", host: true });
  }

  if (request.method === "POST" && pathname === "/api/host/session") {
    const body = await readJson(request);
    if (String(body.hostToken || "") !== hostToken) return json(response, 403, { error: "不是播放主机" });
    const clientId = String(body.clientId || crypto.randomUUID());
    const now = Date.now();
    db.prepare("DELETE FROM users WHERE nickname = '播放主机' AND client_id <> ?").run(clientId);
    db.prepare(`
      INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip) VALUES (?, '播放主机', 0, ?, ?, ?)
      ON CONFLICT(client_id) DO UPDATE SET nickname='播放主机', banned=0, last_seen=excluded.last_seen, ip=excluded.ip
    `).run(clientId, now, now, clientIp(request));
    const token = createSession(clientId, "user");
    return json(response, 200, { host: true, token, nickname: "播放主机", role: "user", roomName: setting("room_name", "一起听 · 局域网点歌房") });
  }

  if (request.method === "GET" && pathname === "/api/host/source") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以读取音源" });
    const list = loadSourceList();
    const primary = list.find((entry) => entry.enabled !== false) || list[0] || null;
    const code = primary ? primary.code : sourceScript;
    return json(response, 200, {
      revision: Number(setting("source_revision", "0")) || 0,
      name: primary ? primary.name : sourceName,
      code,
    });
  }

  if (request.method === "PUT" && pathname === "/api/host/source") {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以导入音源" });
    const body = await readJson(request, 700_000);
    try {
      const saved = saveSourceSetting(body);
      if (importValid) sourceImportTokens.delete(importToken);
      return json(response, 200, saved);
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : "音源保存失败" });
    }
  }

  if (request.method === "DELETE" && pathname === "/api/host/source") {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以删除音源" });
    // 无内置音源版本：删除后音源清空，等待用户重新添加
    saveSourceList([]);
    return json(response, 200, { ok: true, name: "", revision: Number(setting("source_revision", "0")) || 0 });
  }

  // ---------- 多音源列表管理 ----------
  if (request.method === "GET" && pathname === "/api/host/sources") {
    const session = requireUser(request, response);
    if (!session) return;
    return json(response, 200, { sources: sourceListMetadata() });
  }

  if (request.method === "POST" && pathname === "/api/host/sources") {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以添加音源" });
    const body = await readJson(request, 700_000);
    const code = String(body.code || "");
    const name = String(body.name || "自定义音源").trim().slice(0, 80);
    if (code.length < 20 || code.length > 600_000 || !LX_SOURCE_SIGNATURE.test(code)) {
      return json(response, 400, { error: "这不是可识别的 LX 音源文件" });
    }
    const list = loadSourceList();
    if (list.length >= MAX_SOURCE_LIST_SIZE) {
      return json(response, 400, { error: `最多保存 ${MAX_SOURCE_LIST_SIZE} 个音源，请先删除不需要的` });
    }
    list.push({
      id: makeSourceId(),
      name: name || "自定义音源",
      code,
      revision: Number(setting("source_revision", "0")) || 0,
      enabled: true,
    });
    saveSourceList(list);
    if (importValid) sourceImportTokens.delete(importToken);
    return json(response, 201, { ok: true, sources: sourceListMetadata() });
  }

  if (request.method === "PUT" && pathname === "/api/host/sources/order") {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以调整音源顺序" });
    const body = await readJson(request);
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [];
    const list = loadSourceList();
    const byId = new Map(list.map((entry) => [String(entry.id), entry]));
    const reordered = ids.map((id) => byId.get(id)).filter(Boolean);
    for (const entry of list) if (!reordered.some((item) => String(item.id) === String(entry.id))) reordered.push(entry);
    if (!reordered.length) return json(response, 400, { error: "音源列表为空" });
    saveSourceList(reordered);
    return json(response, 200, { ok: true, sources: sourceListMetadata() });
  }

  if (request.method === "PUT" && pathname.startsWith("/api/host/sources/")) {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以修改音源" });
    const sourceId = decodeURIComponent(pathname.slice("/api/host/sources/".length));
    if (!sourceId) return json(response, 400, { error: "缺少音源 ID" });
    const body = await readJson(request);
    const list = loadSourceList();
    const entry = list.find((item) => String(item.id) === sourceId);
    if (!entry) return json(response, 404, { error: "音源不存在" });
    if (body.name != null) entry.name = String(body.name).trim().slice(0, 80) || entry.name;
    if (body.enabled != null) entry.enabled = body.enabled !== false;
    saveSourceList(list);
    return json(response, 200, { ok: true, sources: sourceListMetadata() });
  }

  if (request.method === "DELETE" && pathname === "/api/host/sources") {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以清空音源" });
    const list = [{
      id: makeSourceId(),
      name: sourceName,
      code: sourceScript,
      revision: sourceRevision,
      enabled: true,
    }];
    saveSourceList(list);
    return json(response, 200, { ok: true, sources: sourceListMetadata() });
  }

  if (request.method === "DELETE" && pathname.startsWith("/api/host/sources/")) {
    const host = isHost(request, url);
    const importToken = String(request.headers["x-source-import-token"] || url.searchParams.get("token") || "");
    const importValid = validSourceImportToken(importToken);
    if (!host && !importValid) return json(response, 403, { error: "仅播放主机可以删除音源" });
    const sourceId = decodeURIComponent(pathname.slice("/api/host/sources/".length));
    if (!sourceId) return json(response, 400, { error: "缺少音源 ID" });
    let list = loadSourceList();
    const next = list.filter((item) => String(item.id) !== sourceId);
    if (next.length === list.length) return json(response, 404, { error: "音源不存在" });
    if (!next.length) {
      next.push({ id: makeSourceId(), name: sourceName, code: sourceScript, revision: sourceRevision, enabled: true });
    }
    saveSourceList(next);
    return json(response, 200, { ok: true, sources: sourceListMetadata() });
  }


  if (request.method === "POST" && pathname === "/api/theme") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const theme = body.theme === "dark" ? "dark" : "light";
    setSetting("theme", theme);
    broadcast();
    return json(response, 200, { ok: true, theme });
  }

  if (request.method === "POST" && pathname === "/api/phone/source-import-token") {
    const session = requireUser(request, response);
    if (!session) return;
    if (setting("allow_phone_source_import", "1") !== "1") {
      return json(response, 403, { error: "手机端导入音源功能未开启" });
    }
    const token = issueSourceImportToken();
    return json(response, 200, { token, expiresIn: 600 });
  }

  if (request.method === "POST" && pathname === "/api/host/music-url") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以解析音源地址" });
    const body = await readJson(request, 200_000);
    const source = String(body.source || "");
    const quality = String(body.quality || "320k");
    const musicInfo = body.musicInfo && typeof body.musicInfo === "object" ? body.musicInfo : {};
    let sourceError = null;
    // 多音源失效自动切换：按顺序依次尝试所有启用的音源，任一解析成功（且地址可达）即返回。
    // 前一个音源失效/返回不可用地址时自动切到下一个，避免单个音源失效导致整首卡死。
    const enabledList = await getEnabledSourceRuntimes(source, MAX_SOURCE_LIST_SIZE);
    for (const { runtime } of enabledList) {
      try {
        const result = await resolveMusicUrl(runtime, source, musicInfo, quality);
        const effectiveQuality = String(result.quality || quality || "320k");
        const url = String(result.url || "");
        if (/^https?:\/\//i.test(url) && await isAudioUrlReachable(url, result.headers || {})) {
          const currentKey = playback && playback.current ? String(playback.current.songKey || "") : "";
          void detectSongQualities(currentKey, source, musicInfo, effectiveQuality);
          return json(response, 200, { url, source: result.source, quality: effectiveQuality, headers: result.headers || {} });
        }
        sourceError = new Error("音源返回的播放地址不可用");
      } catch (error) {
        sourceError = error;
      }
    }
    if (!enabledList.length && !sourceError) {
      sourceError = new Error([...sourceRuntimeErrors.values()][0] || "未设置音源，请在手机端「音源」中添加音源");
    }
    try {
      const builtIn = await resolveBuiltInMusicUrl(source, musicInfo);
      if (builtIn) {
        return json(response, 200, { url: builtIn.url, source: builtIn.source, quality, headers: builtIn.headers || {} });
      }
    } catch (error) { sourceError = error; }
    return json(response, 502, { error: friendlyFetchError(sourceError || new Error("没有可用播放地址")) });
  }

  if (request.method === "GET" && pathname === "/api/host/presets") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以读取音源预设" });
    const presets = sourceScript && sourceScript.length >= 20 ? [{ name: sourceName, script: sourceScript }] : [];
    return json(response, 200, { presets });
  }

  if (request.method === "GET" && pathname === "/api/diag") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以读取诊断信息" });
    return json(response, 200, {
      lanUrls: lanAddresses.map((address) => `http://${address}:${port}/`),
      port,
      sourceName: setting("source_name", ""),
      sourceRevision: Number(setting("source_revision", "0")) || 0,
      sourceCount: loadSourceList().length,
      sourceRuntimeOk: sourceRuntimes.size > 0,
      sourceRuntimeError: [...sourceRuntimeErrors.values()][0] || "",
      autoPlayEnabled: autoPlayRuntimeEnabled(),
      queueCount: queueItems().length,
      online: onlineCount(),
      dnsConfigured,
      dnsServers: (() => { try { return dns.getServers(); } catch (error) { return []; } })(),
      connectivity: await probeConnectivity(),
    });
  }

  if (pathname === "/api/host/shutdown-schedule") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以管理定时关闭" });
    if (request.method === "GET") return json(response, 200, { scheduledShutdownAt: scheduledShutdownAt() });
    if (request.method === "PUT") {
      try {
        const body = await readJson(request);
        const scheduledAt = saveScheduledShutdown(body.scheduledAt);
        return json(response, 200, { ok: true, scheduledShutdownAt: scheduledAt });
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "定时关闭设置失败" });
      }
    }
    if (request.method === "DELETE") {
      cancelScheduledShutdown();
      return json(response, 200, { ok: true, scheduledShutdownAt: null });
    }
  }

  if (request.method === "POST" && pathname === "/api/host/shutdown") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以停止服务" });
    json(response, 200, { ok: true });
    setTimeout(() => {
      server.close(() => {
        try { db.close(); } catch {}
        process.exit(0);
      });
    }, 80);
    return;
  }

  if (request.method === "GET" && pathname === "/api/search") {
    const query = String(url.searchParams.get("q") || "").trim();
    const platform = String(url.searchParams.get("platform") || "all");
    if (!query) return json(response, 400, { error: "请输入歌曲或歌手" });
    try {
      const songs = await searchMusic(query, platform);
      return json(response, 200, { songs });
    } catch (error) {
      return json(response, 502, { error: friendlyFetchError(error) });
    }
  }

  if (request.method === "GET" && pathname === "/api/bilibili/search") {
    const query = String(url.searchParams.get("q") || "").trim();
    if (!query) return json(response, 400, { error: "请输入B站内容关键词" });
    try {
      return json(response, 200, { items: await searchBilibili(query) });
    } catch (error) {
      return json(response, 502, { error: friendlyFetchError(error) });
    }
  }

  if (request.method === "GET" && pathname.startsWith("/api/bilibili/resolve/")) {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以解析 bilibili 音频" });
    const bvid = pathname.slice("/api/bilibili/resolve/".length);
    try {
      const resolved = await resolveBilibiliAudio(bvid);
      return json(response, 200, {
        audioUrl: `/api/bilibili/audio/${encodeURIComponent(bvid)}`,
        audioUrls: resolved.urls.map((unused, index) => `/api/bilibili/audio/${encodeURIComponent(bvid)}?i=${index}`),
        duration: resolved.duration,
      });
    } catch (error) {
      return json(response, 502, { error: friendlyFetchError(error) });
    }
  }

  if (request.method === "GET" && pathname.startsWith("/api/bilibili/audio/")) {
    const bvid = pathname.slice("/api/bilibili/audio/".length);
    const candidateParam = Number(url.searchParams.get("i"));
    const preferredIndex = Number.isInteger(candidateParam) && candidateParam >= 0 ? candidateParam : 0;
    try {
      await proxyBilibiliAudio(request, response, bvid, preferredIndex);
      return;
    } catch (error) {
      if (!response.headersSent) return json(response, 502, { error: error instanceof Error ? error.message : "bilibili 音频播放失败" });
      response.end();
      return;
    }
  }

  if (request.method === "POST" && pathname === "/api/lyrics") {
    const body = await readJson(request);
    try {
      return json(response, 200, { lyric: await lyricsFor(body.item), source: body.item?.sourceKey || "" });
    } catch (error) {
      return json(response, 200, { lyric: "", error: error instanceof Error ? error.message : "歌词获取失败" });
    }
  }

  if (request.method === "POST" && pathname === "/api/room/children") {
    const session = requireUser(request, response);
    if (!session) return;
    if (!canUseAdmin(session) && !isHost(request, url)) {
      return json(response, 403, { error: "管理员尚未开放普通用户管理权限" });
    }
    const body = await readJson(request);
    const enabled = Boolean(body.enabled);
    setSetting("children_mode", enabled ? "1" : "0");
    broadcast();
    return json(response, 200, { ok: true, childrenMode: enabled });
  }

  if (request.method === "POST" && pathname === "/api/queue/bulk") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request, 10_000_000);
    const items = Array.isArray(body.items) ? body.items.slice(0, 500) : [];
    if (!items.length) return json(response, 400, { error: "歌单中没有可点播的歌曲" });
    let added = 0;
    let skipped = 0;
    const batchKeys = new Set();
    const insert = db.prepare("INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const rawItem of items) {
        let item;
        try { item = sanitizeQueueItem(rawItem); } catch {
          skipped += 1;
          continue;
        }
        if (!item) {
          skipped += 1;
          continue;
        }
        const key = songKey(item);
        if (db.prepare("SELECT song_key FROM song_blacklist WHERE song_key = ?").get(key)) {
          skipped += 1;
          continue;
        }
        if (batchKeys.has(key) || db.prepare("SELECT id FROM queue WHERE song_key = ?").get(key)) {
          skipped += 1;
          continue;
        }
        if (playback.current && songKey(playback.current) === key) {
          skipped += 1;
          continue;
        }
        batchKeys.add(key);
        insert.run(key, JSON.stringify(item), session.clientId, session.nickname || "用户", Date.now() + added);
        added += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!added) return json(response, 400, { error: "歌单歌曲均无效或已被拉黑" });
    if (!playback.current) advancePlayback();
    else broadcast();
    return json(response, 201, { ok: true, added, skipped });
  }

  if (request.method === "POST" && pathname === "/api/queue") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    let item;
    try { item = sanitizeQueueItem(body.item); } catch (error) { return json(response, 400, { error: error.message }); }
    if (!item) return json(response, 400, { error: "内容信息不完整" });
    const key = songKey(item);
    if (db.prepare("SELECT song_key FROM song_blacklist WHERE song_key = ?").get(key)) {
      return json(response, 403, { error: "该内容已被管理员拉黑" });
    }
    const queued = db.prepare("SELECT id FROM queue WHERE song_key = ?").get(key);
    if (queued) {
      return json(response, 409, { error: "这首歌已经在点歌队列里了，不用重复点" });
    }
    if (playback.current && songKey(playback.current) === key) {
      return json(response, 409, { error: "这首歌正在播放，不用重复点" });
    }
    db.prepare("INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, created_at) VALUES (?, ?, ?, ?, 0, 1, ?)")
      .run(key, JSON.stringify(item), session.clientId, session.nickname || "用户", Date.now());
    if (!playback.current) advancePlayback();
    else broadcast();
    return json(response, 201, { ok: true });
  }

  if (request.method === "DELETE" && pathname.startsWith("/api/queue/")) {
    const session = requireUser(request, response);
    if (!session) return;
    const id = Number(pathname.split("/").pop());
    const row = db.prepare("SELECT requester_id FROM queue WHERE id = ?").get(id);
    if (!row) return json(response, 404, { error: "队列中没有这首歌" });
    if (row.requester_id !== session.clientId && session.role !== "admin") {
      return json(response, 403, { error: "只能删除自己点的歌" });
    }
    db.prepare("DELETE FROM queue WHERE id = ?").run(id);
    broadcast();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname.startsWith("/api/queue/") && pathname.endsWith("/pin")) {
    const session = requireUser(request, response);
    if (!session) return;
    const id = Number(pathname.split("/").slice(-2)[0]);
    const body = await readJson(request);
    const row = db.prepare("SELECT requester_id FROM queue WHERE id = ?").get(id);
    if (!row) return json(response, 404, { error: "队列中没有这首歌" });
    if (row.requester_id !== session.clientId && session.role !== "admin") {
      return json(response, 403, { error: "只能置顶自己点的歌" });
    }
    db.prepare("UPDATE queue SET pinned = ? WHERE id = ?").run(body.pinned ? 1 : 0, id);
    broadcast();
    return json(response, 200, { ok: true, pinned: Boolean(body.pinned) });
  }

  if (request.method === "POST" && pathname === "/api/playback/skip") {
    const session = requireUser(request, response);
    if (!session) return;
    if (setting("allow_skip", "1") !== "1" && !canUseAdmin(session)) {
      return json(response, 403, { error: "管理员已禁止普通用户切歌" });
    }
    advancePlayback();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/playback/previous") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以切到上一曲" });
    const history = recentPlaybackHistory(30);
    const currentKey = playback && playback.current ? songKey(playback.current) : "";
    const previous = history.find((entry) => entry.item && entry.songKey !== currentKey);
    if (!previous) return json(response, 200, { ok: false, error: "没有上一曲" });
    const item = previous.item;
    db.prepare("INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, created_at) VALUES (?, ?, ?, ?, 1, 99, ?)")
      .run(previous.songKey, JSON.stringify(item), String(item.requesterId || "__history__"), String(item.requesterName || "历史播放"), Date.now());
    advancePlayback();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/playback/repeat") {
    const session = requireUser(request, response);
    if (!session) return;
    if (setting("allow_repeat_one", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭单曲循环功能" });
    }
    if (setting("allow_skip", "1") !== "1" && !canUseAdmin(session) && !isHost(request, url)) {
      return json(response, 403, { error: "管理员已禁止普通用户修改播放模式" });
    }
    const body = await readJson(request);
    const enabled = Boolean(body.enabled);
    setSetting("repeat_one", enabled ? "1" : "0");
    broadcast();
    return json(response, 200, { ok: true, repeatOne: enabled });
  }

  if (request.method === "POST" && pathname === "/api/lyrics-mode") {
    const session = requireUser(request, response);
    if (!session) return;
    lyricsModeTick += 1;
    broadcast();
    return json(response, 200, { ok: true, lyricsModeTick });
  }

  if (request.method === "POST" && pathname === "/api/playback/play-pause") {
    const session = requireUser(request, response);
    if (!session) return;
    playPauseTick += 1;
    broadcast();
    return json(response, 200, { ok: true, playPauseTick });
  }

  if (request.method === "PUT" && pathname === "/api/volume") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const value = Math.max(0, Math.min(100, Math.round(Number(body.volume)) || 0));
    currentVolume = value;
    volumeTick += 1;
    broadcast();
    return json(response, 200, { ok: true, volume: value, volumeTick });
  }

  if (request.method === "POST" && pathname === "/api/host/volume") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以上报音量" });
    const body = await readJson(request);
    const value = Math.max(0, Math.min(100, Math.round(Number(body.volume)) || 0));
    currentVolume = value;
    broadcast();
    return json(response, 200, { ok: true, volume: value });
  }
  if (request.method === "POST" && pathname === "/api/playback/ended") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可更新播放状态" });
    const body = await readJson(request);
    const repeatCurrent = setting("repeat_one", "0") === "1" && playback.current && body.reason !== "error";
    if (repeatCurrent) {
      playback = {
        ...playback,
        playbackId: crypto.randomUUID(),
        status: "loading",
        startedAt: 0,
        position: 0,
        duration: 0,
        updatedAt: Date.now(),
      };
      broadcast();
    } else advancePlayback();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/playback/seek") {
    const session = requireUser(request, response);
    if (!session) return;
    if (setting("allow_seek_progress", "0") !== "1") {
      return json(response, 403, { error: "管理员未开启拖动进度条" });
    }
    if (!playback || !playback.current) return json(response, 400, { error: "当前没有播放内容" });
    const body = await readJson(request);
    const position = Number(body.position);
    if (!Number.isFinite(position) || position < 0) return json(response, 400, { error: "进度无效" });
    const duration = Number(playback.duration) || 0;
    seekTarget = duration > 0 ? Math.min(position, duration) : position;
    seekTick += 1;
    broadcast();
    return json(response, 200, { ok: true, position: seekTarget, seekTick });
  }

  // 重播当前歌曲：从头开始。不依赖"允许拖动进度条"开关 —— 重播是常见需求，
  // 不该受进度条权限约束。语义上就是 seek 到 0，复用 seekTick/seekTarget 的广播机制。
  if (request.method === "POST" && pathname === "/api/playback/restart") {
    const session = requireUser(request, response);
    if (!session) return;
    if (!playback || !playback.current) return json(response, 400, { error: "当前没有播放内容" });
    seekTarget = 0;
    seekTick += 1;
    broadcast();
    return json(response, 200, { ok: true, position: 0, seekTick });
  }

  // 卡顿自动降档：只给播放主机（电视）调用。
  // 卡住时上游多半是喂不动高码率流，退一档通常立刻恢复，比直接跳歌体验好。
  // 注意要记住降档前的原始音质：一次网络抖动不该把整晚的音质永久钉在 128k，
  // 换歌时由 advancePlayback() 还原。
  if (request.method === "POST" && pathname === "/api/playback/stall-downgrade") {
    if (!isHost(request, url)) return json(response, 403, { error: "无权操作" });
    const chain = ["max", "master", "hires", "flac24bit", "flac", "320k", "128k"];
    const current = String(setting("playback_quality", "max"));
    let index = chain.indexOf(current);
    if (index < 0) index = chain.length - 1; // 认不出的档位按最低算，别再降
    const next = chain[index + 1] || "";
    if (!next) {
      return json(response, 200, { ok: false, unchanged: true, playbackQuality: current });
    }
    if (!stallDowngradeFrom) stallDowngradeFrom = current;
    stallDowngradeTo = next;
    setSetting("playback_quality", next);
    qualityTick += 1;
    broadcast();
    console.log("[playback] stall downgrade", current, "->", next);
    return json(response, 200, { ok: true, playbackQuality: next, from: current });
  }

  if (request.method === "POST" && pathname === "/api/playback/quality") {
    const session = requireUser(request, response);
    if (!session) return;
    if (setting("allow_quality_change", "1") !== "1" && session.role !== "admin") {
      return json(response, 403, { error: "管理员已关闭音质切换" });
    }
    const body = await readJson(request);
    const allowed = ["128k", "320k", "flac", "flac24bit", "hires", "atmos", "master", "max"];
    const quality = allowed.includes(String(body.quality || "")) ? String(body.quality) : "320k";
    if (quality === setting("playback_quality", "max")) {
      return json(response, 200, { ok: true, playbackQuality: quality, unchanged: true });
    }
    setSetting("playback_quality", quality);
    qualityTick += 1;
    broadcast();
    return json(response, 200, { ok: true, playbackQuality: quality });
  }

  if (request.method === "POST" && pathname === "/api/lyrics/offset") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const current = boundedInteger(setting("lyrics_offset_ms", "0"), 0, -10000, 10000);
    let next = current;
    if (body.reset === true) {
      next = 0;
    } else {
      const delta = Number(body.deltaMs) || 0;
      next = Math.max(-10000, Math.min(10000, current + Math.round(delta)));
    }
    if (next !== current) {
      setSetting("lyrics_offset_ms", String(next));
      lyricsOffsetTick += 1;
      broadcast();
    }
    return json(response, 200, { ok: true, lyricsOffsetMs: next });
  }

  if (request.method === "POST" && pathname === "/api/playback/status") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可更新播放状态" });
    const body = await readJson(request);
    const previousStatus = playback.status;
    playback = {
      ...playback,
      status: ["playing", "paused", "loading", "error"].includes(body.status) ? body.status : playback.status,
      startedAt: Number.isFinite(Number(body.startedAt)) ? Math.max(0, Number(body.startedAt)) : playback.startedAt,
      position: Math.max(0, Number(body.position) || 0),
      duration: Number.isFinite(Number(body.duration)) ? Math.max(0, Number(body.duration)) : playback.duration,
      updatedAt: Date.now(),
    };
    if (playback.status === "playing") recordPlaybackHistory(playback.current);
    if (playback.status === "playing") setTimeout(() => void selectPopularCandidateForNext(), 2000);
    const statusNow = Date.now();
    if (statusNow - lastStatusBroadcastAt >= 5000 || playback.status !== previousStatus) {
      lastStatusBroadcastAt = statusNow;
      broadcast();
    }
    return json(response, 200, { ok: true });
  }

  if (request.method === "PUT" && pathname === "/api/progress-style") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const nextStyle = body && typeof body.style === "string" ? body.style.trim() : null;
    if (!nextStyle) return json(response, 400, { error: "没有要改的内容" });
    if (!PROGRESS_STYLES.includes(nextStyle)) return json(response, 400, { error: "未知的进度条风格" });
    setSetting("progress_style", nextStyle);
    broadcast();
    return json(response, 200, {
      ok: true,
      progressStyle: setting("progress_style", "wave"),
    });
  }

  if (request.method === "PUT" && pathname === "/api/screen-fit") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const raw = body && body.overscan;
    if (raw === undefined || raw === null) return json(response, 400, { error: "没有要改的内容" });
    const next = boundedInteger(raw, 100, 88, 100);
    setSetting("screen_overscan", String(next));
    broadcast();
    return json(response, 200, { ok: true, screenOverscan: next });
  }

  // 大屏把自己的真实环境报回来（视口 / 像素比 / 分辨率 / 实际缩放 / 遮罩支持），
  // 手机端能看到"大屏到底按多大在渲染"，就不用再靠猜。
  if (request.method === "POST" && pathname === "/api/tv-env") {
    if (!isHost(request, url)) return json(response, 403, { error: "无权上报" });
    const body = await readJson(request);
    const pick = (v) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0;
    };
    const env = {
      w: pick(body && body.w),
      h: pick(body && body.h),
      dpr: pick(body && body.dpr),
      sw: pick(body && body.sw),
      sh: pick(body && body.sh),
      scale: pick(body && body.scale),
      cores: pick(body && body.cores),
      mem: pick(body && body.mem),
      mask: Boolean(body && body.mask),
      ua: String((body && body.ua) || "").slice(0, 160),
      at: Date.now(),
    };
    setSetting("tv_env", JSON.stringify(env));
    broadcast();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/chat/upload") {
    const session = requireUser(request, response);
    if (!session) return;
    try {
      const attachment = await saveChatFile(request, session);
      broadcast();
      return json(response, 201, { ok: true, attachment });
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : "聊天文件发送失败" });
    }
  }

  if (request.method === "DELETE" && /^\/api\/chat\/\d+$/.test(pathname)) {
    const session = requireUser(request, response);
    if (!session) return;
    const id = Number(pathname.split("/").pop());
    const message = db.prepare("SELECT id, client_id, attachment_id, recalled FROM messages WHERE id = ?").get(id);
    if (!message) return json(response, 404, { error: "消息不存在或已被删除" });
    if (session.role !== "admin" && message.client_id !== session.clientId) {
      return json(response, 403, { error: "只能撤回自己发送的消息" });
    }
    if (session.role === "admin") {
      db.prepare("DELETE FROM messages WHERE id = ?").run(id);
    } else if (!message.recalled) {
      db.prepare("UPDATE messages SET body = '', attachment_id = NULL, recalled = 1 WHERE id = ?").run(id);
    }
    removeChatAttachment(message.attachment_id);
    broadcast();
    return json(response, 200, { ok: true, action: session.role === "admin" ? "deleted" : "recalled" });
  }

  if (request.method === "POST" && pathname === "/api/chat") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const text = String(body.body || "").trim();
    if (!text || text.length > 500) return json(response, 400, { error: "消息需要 1–500 个字符" });
    db.prepare("INSERT INTO messages (client_id, nickname, role, body, attachment_id, recalled, created_at) VALUES (?, ?, ?, ?, NULL, 0, ?)")
      .run(session.clientId, session.nickname || "用户", session.role, text, Date.now());
    broadcast();
    return json(response, 201, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/source-proxy") {
    const body = await readJson(request, 2_200_000);
    let target;
    try { target = new URL(String(body.url || "")); } catch { return json(response, 400, { error: "音源地址格式错误" }); }
    if (!allowedSourceProxyTarget(target)) {
      return json(response, 403, { error: "音源地址仅支持公开 HTTPS 服务" });
    }
    const headers = {};
    for (const [key, value] of Object.entries(body.headers || {})) {
      if (["accept", "content-type", "x-api-key"].includes(key.toLowerCase()) && typeof value === "string") headers[key] = value;
    }
    headers["user-agent"] = "lx-music-desktop/2.0.0";
    const upstream = await fetch(target, { method: String(body.method || "GET").toUpperCase(), headers, body: body.method === "POST" ? body.body : undefined });
    const text = (await upstream.text()).slice(0, 2_000_000);
    let parsed = text;
    try { parsed = JSON.parse(text.replace(/^\uFEFF/, "")); } catch {}
    return json(response, upstream.ok ? 200 : 502, {
      statusCode: upstream.status,
      status: upstream.status,
      headers: Object.fromEntries(upstream.headers.entries()),
      body: parsed,
      rawText: text,
    });
  }

  if (pathname.startsWith("/api/admin/")) {
    const sensitiveAdminRoute = pathname === "/api/admin/source" || pathname === "/api/admin/account";
    const admin = sensitiveAdminRoute ? requireAdmin(request, response) : requireAdminCapable(request, response);
    if (!admin) return;

    if (request.method === "GET" && pathname === "/api/admin/state") {
      const users = db.prepare("SELECT client_id AS clientId, nickname, created_at AS createdAt FROM user_blacklist ORDER BY created_at DESC").all();
      const songs = db.prepare("SELECT song_key AS songKey, item_json AS itemJson, created_at AS createdAt FROM song_blacklist ORDER BY created_at DESC").all()
        .map((item) => ({ songKey: item.songKey, item: JSON.parse(item.itemJson), createdAt: item.createdAt }));
      return json(response, 200, {
        users,
        songs,
        sourceName: setting("source_name", ""),
        allowUserAdmin: allowUserAdminEnabled(),
        autoPlay: autoPlayConfig(),
        allowRepeatOne: setting("allow_repeat_one", "1") === "1",
        repeatOne: setting("repeat_one", "0") === "1",
        phonePlayPauseEnabled: setting("phone_play_pause_enabled", "1") === "1",
        phoneVolumeEnabled: setting("phone_volume_enabled", "1") === "1",
        phoneSourceEnabled: setting("phone_source_enabled", "1") === "1",
        scheduledShutdownAt: scheduledShutdownAt(),
        chart: chartStatus(),
        recentHistoryCount: Number(db.prepare("SELECT COUNT(*) AS count FROM playback_history").get().count) || 0,
        currentChartPlayedCount: Number(db.prepare("SELECT COUNT(*) AS count FROM chart_round_played").get().count) || 0,
      });
    }

    if (pathname === "/api/admin/shutdown-schedule" && request.method === "PUT") {
      try {
        const body = await readJson(request);
        const minutes = boundedNumber(body.minutes, 0, 0, 10_080);
        const scheduledAt = body.scheduledAt != null ? Number(body.scheduledAt) : Date.now() + minutes * 60_000;
        if (body.scheduledAt == null && (minutes < 1 || minutes > 10_080)) return json(response, 400, { error: "自定义分钟需要设置为 1–10080" });
        return json(response, 200, { ok: true, scheduledShutdownAt: saveScheduledShutdown(scheduledAt) });
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "定时关闭设置失败" });
      }
    }

    if (pathname === "/api/admin/shutdown-schedule" && request.method === "DELETE") {
      cancelScheduledShutdown();
      return json(response, 200, { ok: true, scheduledShutdownAt: null });
    }

    if (request.method === "PUT" && pathname === "/api/admin/source") {
      const body = await readJson(request, 700_000);
      try {
        return json(response, 200, saveSourceSetting(body));
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "音源保存失败" });
      }
    }

    if (request.method === "PATCH" && pathname.startsWith("/api/admin/queue/")) {
      const id = Number(pathname.split("/").pop());
      const body = await readJson(request);
      db.prepare("UPDATE queue SET pinned = ? WHERE id = ?").run(body.pinned ? 1 : 0, id);
      broadcast();
      return json(response, 200, { ok: true });
    }

    if (request.method === "DELETE" && pathname === "/api/admin/queue") {
      db.prepare("DELETE FROM queue").run();
      broadcast();
      return json(response, 200, { ok: true });
    }

    if (request.method === "DELETE" && pathname === "/api/admin/chat") {
      const files = db.prepare("SELECT stored_name FROM chat_attachments").all();
      const messageCount = Number(db.prepare("SELECT COUNT(*) AS count FROM messages").get().count) || 0;
      db.exec("BEGIN IMMEDIATE");
      try {
        db.prepare("DELETE FROM messages").run();
        db.prepare("DELETE FROM chat_attachments").run();
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
      for (const file of files) {
        const filePath = path.join(chatFilesDir, path.basename(file.stored_name));
        try { fs.unlinkSync(filePath); } catch {
          setTimeout(() => {
            try { fs.unlinkSync(filePath); } catch (error) { console.error("清理聊天文件失败", filePath, error.message); }
          }, 1200);
        }
      }
      broadcast();
      return json(response, 200, { ok: true, cleared: messageCount });
    }

    if (request.method === "POST" && pathname === "/api/admin/ban-user") {
      const body = await readJson(request);
      const clientId = String(body.clientId || "");
      const adminSession = db.prepare("SELECT client_id FROM sessions WHERE client_id = ? AND role = 'admin' LIMIT 1").get(clientId);
      if (adminSession || clientId === admin.clientId) return json(response, 403, { error: "不能拉黑管理员自己" });
      const user = db.prepare("SELECT nickname FROM users WHERE client_id = ?").get(clientId);
      if (!user) return json(response, 404, { error: "没有找到该用户" });
      db.prepare("INSERT INTO user_blacklist (client_id, nickname, created_at) VALUES (?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET nickname=excluded.nickname, created_at=excluded.created_at")
        .run(clientId, user.nickname, Date.now());
      db.prepare("UPDATE users SET banned = 1 WHERE client_id = ?").run(clientId);
      db.prepare("DELETE FROM queue WHERE requester_id = ?").run(clientId);
      broadcast();
      return json(response, 200, { ok: true });
    }

    if (request.method === "DELETE" && pathname.startsWith("/api/admin/ban-user/")) {
      const clientId = decodeURIComponent(pathname.slice("/api/admin/ban-user/".length));
      db.prepare("DELETE FROM user_blacklist WHERE client_id = ?").run(clientId);
      db.prepare("UPDATE users SET banned = 0 WHERE client_id = ?").run(clientId);
      broadcast();
      return json(response, 200, { ok: true });
    }

    if (request.method === "POST" && pathname === "/api/admin/ban-song") {
      const body = await readJson(request);
      const item = body.item && typeof body.item === "object" ? body.item : null;
      if (!item) return json(response, 400, { error: "内容信息不完整" });
      const key = songKey(item);
      db.prepare("INSERT INTO song_blacklist (song_key, item_json, created_at) VALUES (?, ?, ?) ON CONFLICT(song_key) DO UPDATE SET item_json=excluded.item_json, created_at=excluded.created_at")
        .run(key, JSON.stringify(item), Date.now());
      db.prepare("DELETE FROM queue WHERE song_key = ?").run(key);
      if (playback.current?.songKey === key || songKey(playback.current || {}) === key) advancePlayback();
      else broadcast();
      return json(response, 200, { ok: true });
    }

    if (request.method === "DELETE" && pathname.startsWith("/api/admin/ban-song/")) {
      const key = decodeURIComponent(pathname.slice("/api/admin/ban-song/".length));
      db.prepare("DELETE FROM song_blacklist WHERE song_key = ?").run(key);
      return json(response, 200, { ok: true });
    }

    if (request.method === "POST" && pathname === "/api/admin/background") {
      try {
        const originalName = String(request.headers["x-file-name"] || "").trim();
        const extension = path.extname(decodeURIComponent(originalName)).toLowerCase();
        const canonicalMime = lyricsBgTypes.get(extension);
        if (!canonicalMime) {
          return json(response, 400, { error: "仅支持 JPG/PNG/WebP/GIF/BMP 图片和 MP4/WebM/OGG/MOV 视频" });
        }
        const maxFileBytes = canonicalMime.startsWith("video/") ? 500 * 1024 * 1024 : 20 * 1024 * 1024;
        const declared = Number(request.headers["content-length"]) || 0;
        if (declared > maxFileBytes) return json(response, 400, { error: "文件过大" });
        const id = crypto.randomUUID();
        const storedName = `${id}${extension}`;
        const destination = path.join(lyricsBgDir, storedName);
        const temporary = path.join(lyricsBgDir, `${id}.uploading`);
        const output = fs.createWriteStream(temporary, { flags: "wx" });
        let bytes = 0;
        try {
          for await (const chunk of request) {
            bytes += chunk.length;
            if (bytes > maxFileBytes) throw new Error("文件过大");
            if (!output.write(chunk)) await new Promise((resolve) => output.once("drain", resolve));
          }
          await new Promise((resolve, reject) => {
            output.once("error", reject);
            output.end(resolve);
          });
          if (!bytes) throw new Error("文件为空");
          fs.renameSync(temporary, destination);
        } catch (error) {
          output.destroy();
          try { fs.unlinkSync(temporary); } catch (error) { /* ignore */ }
          throw error;
        }
        return json(response, 201, { url: `/api/background/${encodeURIComponent(storedName)}`, name: originalName });
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "上传失败" });
      }
    }

    if (request.method === "PUT" && pathname === "/api/admin/settings") {
      const body = await readJson(request);
      const chartSettingsChanged = [
        "autoPlayEnabled", "chartRefreshIntervalMinutes", "chartCacheTtlMinutes", "chartFetchLimit",
        "enableNewSongChart", "enableRisingChart", "chartSourceWeights", "childrenMode",
        "platformSourceWeights",
      ].some((key) => Object.prototype.hasOwnProperty.call(body, key));
      if (body.lyricsBgOpacity != null) {
        setSetting("lyrics_bg_opacity", String(boundedNumber(body.lyricsBgOpacity, 90, 0, 100)));
      }
      const lyricsLineCountValue = Number(body.lyricsLineCount);
      if (Number.isInteger(lyricsLineCountValue) && lyricsLineCountValue >= 1 && lyricsLineCountValue <= 8) {
        setSetting("lyrics_line_count", String(lyricsLineCountValue));
      }
      if (typeof body.lyricsEffectsEnabled === "boolean") {
        setSetting("lyrics_effects_enabled", body.lyricsEffectsEnabled ? "1" : "0");
      }
      if (typeof body.lyricsLowPower === "string" && ["auto", "on", "off"].indexOf(body.lyricsLowPower) >= 0) {
        setSetting("lyrics_low_power", body.lyricsLowPower);
      }
      if (typeof body.lyricsBgUrl === "string") {
        const next = body.lyricsBgUrl.trim().slice(0, 500);
        const previous = setting("lyrics_bg_url", "");
        setSetting("lyrics_bg_url", next);
        const oldMatch = previous.match(/\/api\/background\/([^/?#]+)/);
        if (oldMatch && previous !== next) {
          const newMatch = next.match(/\/api\/background\/([^/?#]+)/);
          const oldName = path.basename(decodeURIComponent(oldMatch[1]));
          const newName = newMatch ? path.basename(decodeURIComponent(newMatch[1])) : "";
          if (oldName !== newName) {
            const oldPath = path.join(lyricsBgDir, oldName);
            if (oldPath.startsWith(lyricsBgDir + path.sep)) {
              setTimeout(() => { try { fs.unlinkSync(oldPath); } catch (error) { /* ignore */ } }, 10_000);
            }
          }
        }
      }
      if (typeof body.allowSkip === "boolean") setSetting("allow_skip", body.allowSkip ? "1" : "0");
      if (typeof body.allowUserAdmin === "boolean" && admin.role === "admin") {
        setSetting("allow_user_admin", body.allowUserAdmin ? "1" : "0");
      }
      if (typeof body.phonePlayPauseEnabled === "boolean") {
        setSetting("phone_play_pause_enabled", body.phonePlayPauseEnabled ? "1" : "0");
      }
      if (typeof body.phoneVolumeEnabled === "boolean") {
        setSetting("phone_volume_enabled", body.phoneVolumeEnabled ? "1" : "0");
      }
      if (typeof body.phoneSourceEnabled === "boolean") {
        setSetting("phone_source_enabled", body.phoneSourceEnabled ? "1" : "0");
      }
      if (typeof body.lyricsTranslationEnabled === "boolean") {
        setSetting("lyrics_translation_enabled", body.lyricsTranslationEnabled ? "1" : "0");
        lyricsTranslationTick += 1;
        lyricsCache.clear();
      }
      if (typeof body.musicCrossfadeEnabled === "boolean") {
        setSetting("music_crossfade_enabled", body.musicCrossfadeEnabled ? "1" : "0");
        musicCrossfadeTick += 1;
      }
      if (body.musicCrossfadeSeconds != null) {
        setSetting("music_crossfade_seconds", String(boundedInteger(body.musicCrossfadeSeconds, 4, 2, 8)));
        musicCrossfadeTick += 1;
      }
      if (typeof body.allowSeek === "boolean") {
        setSetting("allow_seek_progress", body.allowSeek ? "1" : "0");
      }
      if (typeof body.allowQualityChange === "boolean") {
        setSetting("allow_quality_change", body.allowQualityChange ? "1" : "0");
      }
      if (typeof body.lowPowerMode === "string") {
        const mode = ["auto", "on", "off"].includes(body.lowPowerMode) ? body.lowPowerMode : "auto";
        setSetting("low_power_mode", mode);
      }
      if (typeof body.playbackQuality === "string") {
        const allowed = ["128k", "320k", "flac", "flac24bit", "hires", "atmos", "master", "max"];
        const quality = allowed.includes(body.playbackQuality) ? body.playbackQuality : "320k";
        if (quality !== setting("playback_quality", "max")) {
          setSetting("playback_quality", quality);
          qualityTick += 1;
        }
      }
      if (typeof body.allowRepeatOne === "boolean") {
        setSetting("allow_repeat_one", body.allowRepeatOne ? "1" : "0");
        if (!body.allowRepeatOne) setSetting("repeat_one", "0");
      }
      if (typeof body.autoPlayEnabled === "boolean") {
        setSetting("auto_play_enabled", body.autoPlayEnabled ? "1" : "0");
        if (!body.autoPlayEnabled && playback.current && playback.current.requesterId === "__popular__") {
          advancePlayback();
        }
      }
      if (body.recentHistorySize != null) {
        setSetting("recent_history_size", boundedInteger(body.recentHistorySize, 30, 1, 200));
      }
      if (body.repeatCooldownMinutes != null) {
        setSetting("repeat_cooldown_minutes", boundedInteger(body.repeatCooldownMinutes, 120, 0, 10_080));
      }
      if (typeof body.excludeDjInAutoPlay === "boolean") {
        setSetting("exclude_dj_in_auto_play", body.excludeDjInAutoPlay ? "1" : "0");
      }
      if (typeof body.excludeNoisyInAutoPlay === "boolean") setSetting("exclude_noisy_in_auto_play", body.excludeNoisyInAutoPlay ? "1" : "0");
      if (typeof body.childrenMode === "boolean") setSetting("children_mode", body.childrenMode ? "1" : "0");
      if (typeof body.preferChineseInAutoPlay === "boolean") setSetting("prefer_chinese_in_auto_play", body.preferChineseInAutoPlay ? "1" : "0");
      if (body.foreignLanguageWeight != null) setSetting("foreign_language_weight", boundedNumber(body.foreignLanguageWeight, 0.15, 0.01, 1));
      if (body.historyMaxSize != null) {
        setSetting("history_max_size", boundedInteger(body.historyMaxSize, 200, 50, 500));
      }
      if (body.chartRefreshIntervalMinutes != null) setSetting("chart_refresh_interval_minutes", boundedInteger(body.chartRefreshIntervalMinutes, 60, 5, 1_440));
      if (body.chartCacheTtlMinutes != null) setSetting("chart_cache_ttl_minutes", boundedInteger(body.chartCacheTtlMinutes, 60, 5, 1_440));
      if (body.chartFetchLimit != null) setSetting("chart_fetch_limit", boundedInteger(body.chartFetchLimit, 500, 50, 500));
      if (typeof body.enableNewSongChart === "boolean") setSetting("enable_new_song_chart", body.enableNewSongChart ? "1" : "0");
      if (typeof body.enableRisingChart === "boolean") setSetting("enable_rising_chart", body.enableRisingChart ? "1" : "0");
      if (body.newSongExploreProbability != null) setSetting("new_song_explore_probability", boundedNumber(body.newSongExploreProbability, 0.3, 0, 1));
      if (body.unplayedSongProbability != null) setSetting("unplayed_song_probability", boundedNumber(body.unplayedSongProbability, 0.5, 0, 1));
      if (body.otherSongProbability != null) setSetting("other_song_probability", boundedNumber(body.otherSongProbability, 0.2, 0, 1));
      if (typeof body.preferUnplayedInCurrentRound === "boolean") setSetting("prefer_unplayed_current_round", body.preferUnplayedInCurrentRound ? "1" : "0");
      if (body.chartSourceWeights && typeof body.chartSourceWeights === "object" && !Array.isArray(body.chartSourceWeights)) {
        const weights = {
          hot: boundedNumber(body.chartSourceWeights.hot, 0.5, 0, 10),
          new: boundedNumber(body.chartSourceWeights.new, 0.25, 0, 10),
          rising: boundedNumber(body.chartSourceWeights.rising, 0.25, 0, 10),
        };
        if (weights.hot + weights.new + weights.rising <= 0) return json(response, 400, { error: "榜单来源权重不能全部为 0" });
        setSetting("chart_source_weights", JSON.stringify(weights));
      }
      if (body.platformSourceWeights && typeof body.platformSourceWeights === "object" && !Array.isArray(body.platformSourceWeights)) {
        const weights = Object.fromEntries(["tx", "wy", "kw", "kg"].map((platform) => [platform,
          boundedNumber(body.platformSourceWeights[platform], 1, 0, 10)]));
        if (Object.values(weights).every((value) => value <= 0)) return json(response, 400, { error: "四个平台权重不能全部为 0" });
        setSetting("platform_source_weights", JSON.stringify(weights));
      }
      if (body.autoPlayExcludeKeywords != null) {
        const keywords = Array.isArray(body.autoPlayExcludeKeywords)
          ? body.autoPlayExcludeKeywords.map((item) => String(item).trim()).filter(Boolean).slice(0, 100)
          : String(body.autoPlayExcludeKeywords).split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean).slice(0, 100);
        if (!keywords.length) return json(response, 400, { error: "自动播放排除关键词不能为空" });
        if (keywords.some((item) => item.length > 40)) return json(response, 400, { error: "单个排除关键词不能超过 40 个字符" });
        setSetting("auto_play_exclude_keywords", JSON.stringify([...new Set(keywords)]));
      }
      if (body.autoPlayNoisyKeywords != null) {
        const keywords = Array.isArray(body.autoPlayNoisyKeywords)
          ? body.autoPlayNoisyKeywords.map((item) => String(item).trim()).filter(Boolean).slice(0, 100)
          : String(body.autoPlayNoisyKeywords).split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean).slice(0, 100);
        if (!keywords.length) return json(response, 400, { error: "吵闹歌曲排除关键词不能为空" });
        setSetting("auto_play_noisy_keywords", JSON.stringify([...new Set(keywords)]));
      }
      if (typeof body.roomName === "string") {
        const name = body.roomName.trim().replace(/\s+/g, " ");
        if (name.length < 2 || name.length > 30) return json(response, 400, { error: "房间名称需要 2–30 个字符" });
        setSetting("room_name", name);
      }
      const config = autoPlayConfig();
      db.prepare(`
        DELETE FROM playback_history
        WHERE id NOT IN (SELECT id FROM playback_history ORDER BY played_at DESC, id DESC LIMIT ?)
      `).run(config.historyMaxSize);
      broadcast();
      if (config.autoPlayEnabled && !playback.current && !db.prepare("SELECT id FROM queue LIMIT 1").get()) {
        setTimeout(() => void startPopularIfIdle(), 100);
      }
      if (chartSettingsChanged && autoPlayRuntimeEnabled()) void refreshChartPool("settings-updated");
      return json(response, 200, { ok: true, autoPlay: config });
    }

    if (request.method === "PUT" && pathname === "/api/admin/account") {
      const body = await readJson(request);
      const account = db.prepare("SELECT * FROM admin_account WHERE id = 1").get();
      const current = passwordDigest(String(body.currentPassword || ""), account.password_salt);
      if (!crypto.timingSafeEqual(Buffer.from(current), Buffer.from(account.password_hash))) {
        return json(response, 401, { error: "当前密码错误" });
      }
      const username = String(body.username || "").trim();
      const password = String(body.newPassword || "");
      if (!/^[A-Za-z0-9_.-]{3,24}$/.test(username)) return json(response, 400, { error: "账号需要 3–24 个字母、数字或 . _ -" });
      if (password.length < 6 || password.length > 72) return json(response, 400, { error: "新密码需要 6–72 个字符" });
      const salt = crypto.randomBytes(16).toString("hex");
      db.prepare("UPDATE admin_account SET username = ?, password_salt = ?, password_hash = ?, updated_at = ? WHERE id = 1")
        .run(username, salt, passwordDigest(password, salt), Date.now());
      return json(response, 200, { ok: true });
    }
  }

  return false;
}

// 大屏进度条风格白名单：wave = 整曲波形条，其余是 ecg-kit.js 里的皮肤 key
const PROGRESS_STYLES = ["wave", "plain"];

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
};

function serveFile(response, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  response.writeHead(200, {
    "content-type": mimeTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
    "cache-control": "no-cache",
  });
  fs.createReadStream(filePath).pipe(response);
  return true;
}

const badAudioUrlCache = new Map();

async function isAudioUrlReachable(url, headers = {}) {
  if (badAudioUrlCache.has(url) && badAudioUrlCache.get(url) > Date.now()) return false;
  const ok = await probeAudioUrl(url, headers);
  if (!ok) {
    if (badAudioUrlCache.size >= 300) badAudioUrlCache.delete(badAudioUrlCache.keys().next().value);
    badAudioUrlCache.set(url, Date.now() + 10 * 60 * 1000);
  }
  return ok;
}

function probeAudioUrl(url, headers = {}) {
  return probeAudioUrlOnce(url, headers, 0);
}

function probeAudioUrlOnce(url, headers, hop) {
  return new Promise((resolve) => {
    let target;
    try { target = new URL(url); } catch (error) { resolve(false); return; }
    const transport = target.protocol === "https:" ? https : http;
    let finished = false;
    let request = null;
    const finish = (ok) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { request && request.destroy(); } catch (error) { /* ignore */ }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 6000);
    const requestHeaders = {
      ...commonHeaders,
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36",
      "range": "bytes=0-2047",
      ...(headers.referer ? { referer: String(headers.referer) } : {}),
    };
    request = transport.get(target, { headers: requestHeaders }, (response) => {
      const status = response.statusCode || 0;
      if (status >= 300 && status < 400 && response.headers.location && hop < 4) {
        response.resume();
        let nextUrl;
        try { nextUrl = new URL(response.headers.location, target).toString(); } catch (error) { finish(false); return; }
        clearTimeout(timer);
        finished = true;
        try { request.destroy(); } catch (error) { /* ignore */ }
        probeAudioUrlOnce(nextUrl, headers, hop + 1).then(resolve);
        return;
      }
      if (status !== 200 && status !== 206) { response.resume(); finish(false); return; }
      const contentType = String(response.headers["content-type"] || "");
      if (contentType && !/audio|mpeg|mp4|octet-stream/i.test(contentType)) { response.resume(); finish(false); return; }
      let received = 0;
      response.on("data", (chunk) => {
        received += chunk.length;
        if (received >= 4096) finish(true);
      });
      response.on("end", () => finish(received > 0));
      response.on("error", () => finish(false));
    });
    request.on("error", () => finish(false));
  });
}

async function resolveBuiltInMusicUrl(source, musicInfo) {
  const title = String(musicInfo.name || musicInfo.title || "");
  const artist = String(musicInfo.singer || musicInfo.artist || "");
  const id = String(musicInfo.id || musicInfo.songmid || musicInfo.musicId || musicInfo.hash || "");
  const attempts = [];
  if (!normalizeLyricMatch(`${title} ${artist}`)) return null;
  try {
    const results = await searchWy(`${title} ${artist}`.trim(), 10);
    // 部分歌曲（尤其英文歌/版权受限歌曲）最佳匹配的 ID 无法返回播放地址，
    // 但同歌名同歌手的其他候选（不同专辑/现场等）可以正常播放，因此按匹配度依次尝试多个候选。
    // 注意：歌手不匹配的同名翻唱一律排除，避免把其他歌手版本顶替成原曲。
    const targetArtists = normalizeArtistList(artist);
    const artistMatched = (candidate) => {
      const candidateArtists = normalizeArtistList((candidate && candidate.artist) || "");
      return artistListMatched(targetArtists, candidateArtists);
    };
    // 匹配时带上目标歌曲时长，避免翻唱/现场版因时长差异过大被误选
    const targetInfo = { title, artist, rawInfo: musicInfo && typeof musicInfo === "object" ? musicInfo : {} };
    const candidates = (results || [])
      .map((candidate) => ({ candidate, score: lyricMatchScore(targetInfo, candidate) }))
      .filter((entry) => entry.score >= LYRIC_MATCH_MIN_SCORE)
      .filter((entry) => artistMatched(entry.candidate))
      .sort((left, right) => right.score - left.score)
      .slice(0, 6)
      .map((entry) => entry.candidate);
    const filteredCandidates = candidates;
    // 用户明确选择的 wy ID（且歌手匹配）优先尝试，保持版本选择不被替换
    const idFirst = filteredCandidates.find((entry) => String(entry.id) === String(id));
    if (idFirst) attempts.push({ platform: "wy", id: String(idFirst.id) });
    for (const match of filteredCandidates) {
      if (match && match.id && !attempts.some((entry) => entry.id === String(match.id))) {
        attempts.push({ platform: "wy", id: String(match.id) });
      }
    }
  } catch (error) { /* ignore */ }
  for (const attempt of attempts) {
    try {
      const body = await fetchJson(`https://music.163.com/api/song/enhance/player/url?ids=[${encodeURIComponent(attempt.id)}]&br=320000`, { referer: "https://music.163.com/" });
      const url = body?.data?.[0]?.url;
      if (url && /^https?:\/\//i.test(String(url))) {
        return { url: String(url), source: "wy", headers: { referer: "https://music.163.com/" } };
      }
    } catch (error) { /* ignore */ }
  }
  return null;
}

// 检测当前歌曲实际支持的音质（后台执行，不阻塞播放）
async function detectSongQualities(songKey, source, musicInfo, currentQuality) {
  if (!songKey || qualityDetectBusy.has(songKey)) return;
  if (currentQualitySupport.songKey === songKey && Date.now() - currentQualitySupport.checkedAt < 5 * 60 * 1000) return;
  qualityDetectBusy.set(songKey, true);
  try {
    const primary = await getPrimarySourceRuntime();
    if (!primary || !primary.sources || !primary.sources[source]) return;
    const supported = (primary.sources[source].qualitys || ["128k", "320k"]).slice(0, 8);
    const results = await Promise.allSettled(supported.map(async (candidate) => {
      try {
        const result = await resolveMusicUrl(primary, source, musicInfo, candidate);
        const url = String(result.url || "");
        if (/^https?:\/\//i.test(url) && await isAudioUrlReachable(url, result.headers || {})) {
          return String(result.quality || candidate);
        }
      } catch (error) { /* ignore */ }
      return null;
    }));
    const qualities = results
      .map((entry, index) => entry.status === "fulfilled" && entry.value ? entry.value : null)
      .filter(Boolean);
    // 当前正在播放的音质一定支持（能播出来），确保它出现在列表里
    if (currentQuality && currentQuality !== "max" && !qualities.includes(currentQuality)) {
      qualities.push(currentQuality);
    }
    currentQualitySupport = { songKey, qualities, checkedAt: Date.now() };
    broadcast();
  } catch (error) { /* ignore */ } finally {
    qualityDetectBusy.delete(songKey);
  }
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url || "/", "http://localhost");
  if (requestUrl.pathname === "/api/state" || requestUrl.pathname === "/api/host/session") {
    console.log("[http]", request.method, requestUrl.pathname, "arrived", Date.now());
  }
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      const handled = await routeApi(request, response, url);
      if (handled === false && !response.writableEnded) json(response, 404, { error: "接口不存在" });
      return;
    }
    if (url.pathname === "/lx-worker.js") {
      if (!serveFile(response, path.join(publicDir, "lx-worker.js"))) response.end();
      return;
    }
    if (url.pathname === "/tv" || url.pathname === "/tv/" || url.pathname === "/tv-host" || url.pathname === "/tv-host/") {
      if (!serveFile(response, path.join(publicDir, "tv-host.html"))) response.end("Not found");
      return;
    }
    if (url.pathname === "/tv-host.js" || url.pathname === "/tv-host.css") {
      if (!serveFile(response, path.join(publicDir, path.basename(url.pathname)))) response.end("Not found");
      return;
    }
    const relative = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1));
    const resolved = path.resolve(publicDir, relative);
    const insidePublic = resolved === publicDir || resolved.startsWith(publicDir + path.sep);
    if (!insidePublic || !serveFile(response, resolved)) {
      if (!serveFile(response, path.join(publicDir, "index.html"))) response.end("Not found");
    }
  } catch (error) {
    if (!response.headersSent) json(response, 500, { error: error instanceof Error ? error.message : "服务器错误" });
    else response.end();
  }
});

server.on("error", (error) => {
  console.error(`启动失败：${error.message}`);
  process.exitCode = 1;
});

server.listen(port, bindHost, () => {
  const hostAddress = bindHost === "0.0.0.0" ? "127.0.0.1" : bindHost;
  const localUrl = `http://${hostAddress}:${port}/?host=${hostToken}`;
  console.log("");
  console.log("  一起听 · 局域网点歌房 已启动");
  console.log(`  主机播放端：${localUrl}`);
  if (lanAddresses.length) {
    console.log("  其他电脑/手机访问：");
    for (const address of lanAddresses) console.log(`  http://${address}:${port}/`);
  } else {
    console.log("  未找到局域网地址，请确认电脑已连接路由器或公司网络。");
  }
  console.log("  关闭本窗口即可停止服务。");
  console.log("");
  if (!process.argv.includes("--no-open") && process.platform === "win32") {
    execFile("cmd.exe", ["/c", "start", "", localUrl], { windowsHide: true });
  }
  if (autoPlayRuntimeEnabled()) {
    void refreshChartPool("startup");
    setTimeout(() => void startPopularIfIdle(), 2500);
  }
  configureDns();
  void probeConnectivity().catch(() => {});
  setInterval(() => { void probeConnectivity().catch(() => {}); }, 60_000);
  setTimeout(() => { void getEnabledSourceRuntimes().catch(() => {}); }, 8000);
});

if (process.env.YIQI_DISABLE_AUTO_POPULAR !== "1") {
  setInterval(() => void startPopularIfIdle(), 15_000);
  setInterval(() => { if (autoPlayRuntimeEnabled()) void selectPopularCandidateForNext(); }, 30_000);
  setInterval(() => {
    if (!autoPlayRuntimeEnabled()) return;
    const intervalMs = autoPlayConfig().chartRefreshIntervalMinutes * 60_000;
    const anchor = lastChartRefreshAttemptAt || chartSnapshot.fetchedAt || 0;
    if (!anchor || Date.now() - anchor >= intervalMs) void refreshChartPool("interval");
  }, 60_000);
}
