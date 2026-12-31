import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import path from "node:path";
import crypto from "node:crypto";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { execFile } from "node:child_process";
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
import { qrSvg } from "./qr-code.mjs";
import { identityFromPlaylistHtml, kgSongsFromHtml, kgSongsFromJson, importKgPlaylistResolver } from "./kg-playlist.mjs";
import { createSourceRuntime, resolveMusicUrl, extractHttpUrl, sourceQualitys } from "./lx-source-node.mjs";
import { raceFirstResolved } from "./source-race.mjs";
import { looksLikePreviewUrl } from "./source-preview.mjs";
import { audioHeaderFormat, isPlayableAudioFormat, resolveQualityChain } from "./audio-probe.mjs";
import { audioCacheKey, formatBytes, createAudioCache } from "./audio-cache.mjs";
import { createLibrary } from "./library.mjs";
import { requestBlessing, extractLyricsSample, resolveStyle, BLESSING_STYLES } from "./ai-blessing.mjs";
import { createUpdateChecker } from "./update-check.mjs";
import { decodeLyricField, qrcTextToYrc, krcDecrypt, krcTextToYrc } from "./word-lyrics.mjs";
import { LYRIC_SOURCE_LABELS, lyricHasContent, lyricMatchKey, scoreLyricCandidate, lyricPreviewText, parseDurationSeconds } from "./lyric-search.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, "public");
// 设置窗「关于」页展示用。改前端资源版本号时顺手改这里，方便对工单。
const LAN_VERSION = "2026.12.30-r79";
/**
 * 对外版本号 —— 跟 GitHub Release 的 tag 对齐（tag `v0.2` → 这里写 "0.2"）。
 * 发新版时三处一起改：这个常量、安装包版本号、Release tag。
 * 更新检查靠它判断「用户手上是不是旧版」，写错会导致永远提示有新版（或永远不提示）。
 */
const APP_VERSION = "0.2";
/** 更新检查的数据源。换成自己的 fork / 镜像时用环境变量覆盖即可。 */
const UPDATE_REPO = process.env.YIQI_UPDATE_REPO || "zerolzzz/yiqi-listen";
const SERVER_STARTED_AT = Date.now();
const dataDir = process.env.YIQI_LAN_DATA_DIR
  ? path.resolve(process.env.YIQI_LAN_DATA_DIR)
  : path.join(here, "data");
fs.mkdirSync(dataDir, { recursive: true });

const requestedPort = Number(process.env.YIQI_LAN_PORT) || 3000;
const port = Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535 ? requestedPort : 3000;
const requestedBindHost = String(process.env.YIQI_LAN_BIND || "0.0.0.0").trim();
const bindHost = requestedBindHost === "0.0.0.0" || net.isIP(requestedBindHost) ? requestedBindHost : "0.0.0.0";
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
    last_seen INTEGER NOT NULL,
    public_id TEXT NOT NULL DEFAULT ''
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
    created_at INTEGER NOT NULL,
    note TEXT NOT NULL DEFAULT ''
  );
  -- AI 寄语缓存：同一首歌 + 同一种风格只调一次 DeepSeek。
  -- style 存落实后的具体风格（random 在使用时已经定下来），避免每次都换 key。
  CREATE TABLE IF NOT EXISTS ai_blessings (
    song_key TEXT NOT NULL,
    style TEXT NOT NULL,
    text TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (song_key, style)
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
  -- 房间级搜索历史：谁说搜了什么。
  -- 一个人的搜索历史是隐私，一个房间的搜索历史是线索 ——「张三刚搜过晴天」
  -- 比「热门搜索」更能在聚会里帮下一个人少打几个字。
  CREATE TABLE IF NOT EXISTS search_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    term TEXT NOT NULL,
    term_key TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT '',
    user_id TEXT NOT NULL DEFAULT '',
    user_name TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_search_history_time ON search_history(created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_search_history_unique ON search_history(term_key, user_id);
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
  CREATE TABLE IF NOT EXISTS custom_lyrics (
    song_key TEXT PRIMARY KEY,
    lyric TEXT NOT NULL,
    uploader TEXT,
    updated_at INTEGER NOT NULL
  );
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
try {
  // 队列拖拽排序用的稳定序号。priority 负责「置顶 / 下一首」这类语义，
  // sort_index 只在同一 priority 内决定先后，两个维度互不干扰。
  db.exec("ALTER TABLE queue ADD COLUMN sort_index INTEGER NOT NULL DEFAULT 0");
} catch {
  // The column already exists.
}
try {
  // 点歌附言（选填，≤40 字）：跟着这首在队列里走，进正在播放时也一起带出来。
  db.exec("ALTER TABLE queue ADD COLUMN note TEXT NOT NULL DEFAULT ''");
} catch {
  // The column already exists.
}
// r79 · 自定义歌词扩展：译文 / 逐字轨 / 来源（upload 手动上传、search 搜索结果里挑的）
// / 来源说明（「QQ音乐 · 歌名 - 歌手」）。搜索结果挑的歌词和上传的一样存 custom_lyrics，
// 优先级最高、随时能「删除歌词」；老库没有这几列，逐列 ALTER 补上。
for (const column of [
  "tlyric TEXT NOT NULL DEFAULT ''",
  "yrc TEXT NOT NULL DEFAULT ''",
  "ytlrc TEXT NOT NULL DEFAULT ''",
  "kind TEXT NOT NULL DEFAULT 'upload'",
  "origin TEXT NOT NULL DEFAULT ''",
]) {
  try {
    db.exec(`ALTER TABLE custom_lyrics ADD COLUMN ${column}`);
  } catch {
    // The column already exists.
  }
}
try {
  // 公开成员 ID（2026-12-24）：队列 requesterId、成员与聊天的 clientId 以前直接下发
  // 设备标识 client_id，而 /api/join 凭 client_id 就能拿会话——等于把身份凭证公开了。
  // 现在非管理员看到的都是这一列的不透明随机值，认证仍只认 client_id。
  db.exec("ALTER TABLE users ADD COLUMN public_id TEXT NOT NULL DEFAULT ''");
} catch {
  // The column already exists.
}
{
  const missingPublicIds = db.prepare("SELECT client_id FROM users WHERE public_id = '' OR public_id IS NULL").all();
  const setPublicId = db.prepare("UPDATE users SET public_id = ? WHERE client_id = ?");
  for (const row of missingPublicIds) setPublicId.run(`m_${crypto.randomBytes(16).toString("hex")}`, row.client_id);
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_users_public_id ON users(public_id)");
}

/**
 * 设置项进程内缓存。
 * 声明位置要比 setting()/setSetting() 和 library 都早（后续代码在模块顶层就会调用）。
 * 见 setting() 处的详细说明。
 */
const settingCache = new Map();

/* ---------------- 音频缓存（下一首预取） ----------------
   主机换歌时不再现拉外网：把「下一首」提前下到 data/audio-cache，
   播放时 /api/music-url 直接返回 /api/audio/<key>。容量循环使用，默认 10GB（10240MB）。 */
const AUDIO_CACHE_DEFAULT_MB = 10240;
const AUDIO_CACHE_MAX_MB = 20480;
const audioCache = createAudioCache({ dir: path.join(dataDir, "audio-cache") });
function audioCacheMb() {
  return boundedInteger(setting("audio_cache_mb", String(AUDIO_CACHE_DEFAULT_MB)), AUDIO_CACHE_DEFAULT_MB, 0, AUDIO_CACHE_MAX_MB);
}
function applyAudioCacheCap() {
  const mb = audioCacheMb();
  audioCache.setCap(mb * 1024 * 1024);
  return mb;
}
applyAudioCacheCap();
void audioCache.init();

/* ---------------- 房间曲库（收藏 / 自建歌单） ----------------
   存在 sqlite 里而不是各端 localStorage：桌面版页面端口「优先固定、被占则随机」，
   端口一变 origin 就变，localStorage 直接读不到。落库之后换端口、重装、换设备都不丢。 */
const library = createLibrary(db, {
  // 曲库自己维护 library_revision，直接写 settings 表；
  // 通知一层清缓存，否则 setting() 会一直返回旧值（见 setting() 的缓存注释）
  onSettingChanged: (key) => settingCache.delete(key),
});

// 老库迁移：只有 repeat_one 开关的版本，升级后首次启动补出 play_mode（见 playMode() 段）
if (!db.prepare("SELECT value FROM settings WHERE key = 'play_mode'").get()) {
  setSetting("play_mode", setting("repeat_one", "0") === "1" ? "repeat-one" : "order");
}

/**
 * 设置项缓存（2026-11-28）。
 *
 * 背景：publicState() 一个函数里就调了 16 次 setting()，而广播是 1Hz 的，
 * 等于每秒至少 16 条「SELECT value FROM settings WHERE key=?」。
 * node:sqlite 是同步 API，这些查询全压在主线程上，30 台设备连着时
 * 会积累成肉眼可见的界面卡顿（歌放着放着卡一下）。
 *
 * 设置项读多写极少，进程内缓存 + 写入时失效即可，不需要 TTL：
 * 唯一写入口是 setSetting()，它一定会清掉对应 key。
 */
function setting(key, fallback) {
  if (settingCache.has(key)) return settingCache.get(key);
  const found = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  if (found) {
    settingCache.set(key, found.value);
    return found.value;
  }
  db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(key, String(fallback));
  settingCache.set(key, String(fallback));
  return String(fallback);
}

function setSetting(key, value) {
  settingCache.delete(key);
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

/* ---------------- 播放模式 ----------------
   order     顺序：队列先进先出，播完就停（或按设置接热门随机）
   repeat    列表循环：队列空了，把本轮播过的歌重新排回队列
   repeat-one 单曲循环：播完重播当前这首
   shuffle   随机：从队列里随机取，置顶的仍然优先
   老版本只有 repeat_one 开关，启动时迁移一次（见下方 migrate 段）。 */
const PLAY_MODES = ["order", "repeat", "repeat-one", "shuffle"];
const PLAY_MODE_LABELS = {
  order: "顺序播放",
  repeat: "列表循环",
  "repeat-one": "单曲循环",
  shuffle: "随机播放",
};

function playMode() {
  const stored = setting("play_mode", "order");
  return PLAY_MODES.includes(stored) ? stored : "order";
}

function setPlayMode(mode) {
  if (!PLAY_MODES.includes(mode)) throw new Error("不支持的播放模式");
  setSetting("play_mode", mode);
  // repeat_one 是老字段，保持同步，避免还没更新的客户端显示错
  setSetting("repeat_one", mode === "repeat-one" ? "1" : "0");
}

/* ---------------- 音量 ----------------
   房间级状态 0-100。播放主机把它应用到 <audio> 上，其他端只做「遥控」。
   遥控的语义必须在界面上说清楚：手机上拖的不是手里的音量，是播放主机那台机器的。 */
function volumeLevel() {
  return boundedInteger(setting("volume", "80"), 80, 0, 100);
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

/* ---------------- 自动播放来源 ----------------
   hot（默认）：热门榜单池；liked：房间红心歌曲；list:<id>：房间自建歌单。
   曲库落库在 sqlite，主机和手机看到的是同一份，换设备不丢。 */
const AUTO_PLAY_SOURCE_DEFAULT = "hot";
function normalizeAutoPlaySource(value) {
  const raw = String(value ?? "").trim();
  if (raw === "liked") return "liked";
  if (/^list:[A-Za-z0-9_-]{4,64}$/.test(raw)) return raw;
  return AUTO_PLAY_SOURCE_DEFAULT;
}
function autoPlaySource() {
  const value = normalizeAutoPlaySource(setting("auto_play_source", AUTO_PLAY_SOURCE_DEFAULT));
  if (value.startsWith("list:")) {
    // 歌单被删掉后自动回退到热门，不报错、不停播
    const exists = db.prepare("SELECT id FROM user_lists WHERE id = ?").get(value.slice(5));
    if (!exists) return AUTO_PLAY_SOURCE_DEFAULT;
  }
  return value;
}
function autoPlaySourceLabel(source) {
  if (source === "liked") return "红心歌曲";
  if (String(source || "").startsWith("list:")) {
    const row = db.prepare("SELECT name FROM user_lists WHERE id = ?").get(String(source).slice(5));
    const name = row?.name ? String(row.name).slice(0, 12) : "";
    return name ? `自建歌单·${name}` : "自建歌单";
  }
  return "热门随机";
}
function autoPlayLibraryPool(source) {
  const snapshot = library.snapshot();
  const items = source === "liked"
    ? snapshot.liked.map((entry) => entry.item)
    : (snapshot.lists.find((entry) => entry.id === source.slice(5))?.songs || []).map((entry) => entry.item);
  // 曲库快照来自本机 sqlite，这里仍按曲目身份去重并丢掉明显无用的条目
  const seen = new Set();
  const pool = [];
  for (const item of items) {
    if (!item || typeof item !== "object" || !item.title) continue;
    const identity = songIdentity(item);
    if (seen.has(identity)) continue;
    seen.add(identity);
    pool.push(item);
  }
  return pool;
}

function autoPlayConfig() {
  const recentHistorySize = boundedInteger(setting("recent_history_size", "30"), 30, 1, 200);
  const historyMaxSize = Math.max(recentHistorySize,
    boundedInteger(setting("history_max_size", "200"), 200, 50, 500));
  return {
    // 默认关闭：空闲时不自动播热门，安静等人点歌；要开在管理菜单里打开
    autoPlayEnabled: setting("auto_play_enabled", "0") === "1",
    autoPlaySource: autoPlaySource(),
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
    chartFetchLimit: boundedInteger(setting("chart_fetch_limit", "200"), 200, 50, 200),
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
  // 以管理页的开关为唯一真相：默认关闭，管理员打开后才随机播热门
  return autoPlayConfig().autoPlayEnabled;
}

/**
 * 音质档位：播放主机解析音源时请求的质量，同时也是下载面板的档位表。
 * 顺序即「从最好到最差」，前端网络卡顿时按这个顺序往下退一档。
 * master 表示音源能给的最高（母带 / 24bit 无损都归它），max 是旧客户端的别名，映射到 master。
 */
const PLAYBACK_QUALITY_KEYS = ["master", "atmos_plus", "atmos", "flac", "320k", "128k"];
const PLAYBACK_QUALITY_LABELS = {
  master: "超清母带",
  atmos_plus: "全景增强",
  atmos: "全景环绕",
  flac: "无损",
  "320k": "超高",
  "128k": "标准",
};
// 下载面板右侧那行小字，和 LX Music 的呈现一致
const PLAYBACK_QUALITY_CODES = {
  master: "MASTER",
  atmos_plus: "ATMOS_PLUS",
  atmos: "ATMOS",
  flac: "FLAC",
  "320k": "320K",
  "128k": "128K",
};
// 大小估算兜底（HEAD 拿不到 content-length 时用）：字节/秒
const QUALITY_BYTES_PER_SECOND = {
  master: 250_000,
  atmos_plus: 250_000,
  atmos: 125_000,
  flac: 112_500,
  "320k": 40_000,
  "128k": 16_000,
};
// 解析侧还认得这些更细的代号（老客户端 / app.js 会直接传），照旧放行
const RESOLVE_QUALITY_KEYS = [...PLAYBACK_QUALITY_KEYS, "max", "flac24bit", "hires"];
function normalizePlaybackQuality(value) {
  const key = String(value || "").trim().toLowerCase();
  // 老版本存的是 max（=音源能给的最好），现在归到 master
  if (key === "max" || !key) return "master";
  return PLAYBACK_QUALITY_KEYS.includes(key) ? key : "master";
}
function normalizeResolveQuality(value) {
  const key = String(value || "").trim().toLowerCase();
  if (key === "max" || !key) return "master";
  return RESOLVE_QUALITY_KEYS.includes(key) ? key : "master";
}
function playbackQuality() {
  return normalizePlaybackQuality(setting("playback_quality", "master"));
}
/** 播放档位往下的降级顺序（前端降档时用同一张表）。 */
function qualityChain(key) {
  const index = Math.max(0, PLAYBACK_QUALITY_KEYS.indexOf(normalizePlaybackQuality(key)));
  return PLAYBACK_QUALITY_KEYS.slice(index);
}

/** 下载目录：设置里没填就用系统下载目录。 */
function downloadDir() {
  // 测试 / 便携版可以直接用环境变量指定下载目录，免得非得进管理台改一次设置
  const override = String(process.env.YIQI_LAN_DOWNLOAD_DIR || "").trim();
  if (override) return override;
  const saved = String(setting("download_dir", "") || "").trim();
  if (saved) return saved;
  try {
    return path.join(os.homedir(), "Downloads");
  } catch {
    return dataDir;
  }
}


// r72 · 沉浸模式（影院「沉浸」/ TV 大屏）歌词可选字体，与控制室下拉、tv.js 的 IMMERSIVE_FONTS 对齐
const LYRICS_IMMERSIVE_FONTS = ["system", "yahei", "dengxian", "simhei", "simsun", "kaiti"];

/** 歌词显示设置：行数 1-8，默认 5 行（多行歌词）；r72 起含沉浸歌词外观（字体/字号），
 *  r73 起模糊效果开关（immersiveNextBlur，默认开）取代 r72 误加的不透明度；
 *  r74 起关 = 不模糊、歌词清晰显示（不再是隐藏后续行）；r75 起关 = 只有当前句正常亮白，唱过 / 未唱的清晰但暗一档 */
function lyricsConfig() {
  const immersiveFont = setting("lyrics_immersive_font", "system");
  return {
    lineCount: boundedInteger(setting("lyrics_line_count", "5"), 5, 1, 8),
    translationEnabled: setting("lyrics_translation_enabled", "1") === "1",
    effectsEnabled: setting("lyrics_effects_enabled", "1") === "1",
    bgUrl: setting("lyrics_bg_url", ""),
    bgOpacity: boundedInteger(setting("lyrics_bg_opacity", "90"), 90, 0, 100),
    immersiveNextBlur: setting("lyrics_immersive_next_blur", "1") !== "0",
    immersiveFont: LYRICS_IMMERSIVE_FONTS.includes(immersiveFont) ? immersiveFont : "system",
    immersiveScale: boundedInteger(setting("lyrics_immersive_scale", "100"), 100, 60, 160),
  };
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
// 进度条拖动：默认关闭。关闭时手机端和主机的进度条只显示不可拖，
// TV 大屏的进度条则永远只读（只读端不提供任何控制入口）。
setting("allow_seek", "0");
setting("scheduled_shutdown_at", "0");
setting("source_revision", "0");
setting("source_name", "");
setting("source_script", "");
setting("source_list", "");
setting("source_active", "");
setting("auto_play_enabled", "0");
setting("auto_play_source", AUTO_PLAY_SOURCE_DEFAULT);
// 歌词显示：默认多行（5 行），管理员可在控制室调整 1-8 行
setting("lyrics_line_count", "5");
setting("lyrics_translation_enabled", "1");
setting("lyrics_effects_enabled", "1");
setting("lyrics_bg_url", "");
setting("lyrics_bg_opacity", "90");
// r72 · 沉浸歌词外观：字体（默认跟随界面）、字号 60-160%（默认 100）；
// r73/r74/r75 · 歌词模糊效果开关（"1" 开 = 非当前句模糊显示，默认 / "0" 关 = 不模糊，只有当前句亮白、其余暗一档）
setting("lyrics_immersive_font", "system");
setting("lyrics_immersive_scale", "100");
setting("lyrics_immersive_next_blur", "1");
setting("netease_cookie", "");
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
// 音频缓存上限：旧版默认只有 512MB，新版默认 10GB（10240MB）。
// 老库里还存着当年的默认值 "512"，升级后一次性迁到 10240；之后管理员主动改回 512 不再覆盖。
if (setting("audio_cache_mb_migrated_10g", "") !== "1") {
  if (setting("audio_cache_mb", String(AUDIO_CACHE_DEFAULT_MB)) === "512") setSetting("audio_cache_mb", String(AUDIO_CACHE_DEFAULT_MB));
  setSetting("audio_cache_mb_migrated_10g", "1");
}
applyAudioCacheCap();
// AI 寄语：默认关闭；key 由管理员在设置窗填，只存服务端，绝不进 publicState()
setting("ai_blessing_enabled", "0");
setting("ai_blessing_style", "random");
setting("deepseek_api_key", "");
setting("chart_refresh_interval_minutes", "60");
setting("chart_cache_ttl_minutes", "60");
setting("chart_fetch_limit", "200");
setting("enable_new_song_chart", "1");
setting("enable_rising_chart", "1");
setting("new_song_explore_probability", "0.3");
setting("unplayed_song_probability", "0.5");
setting("other_song_probability", "0.2");
setting("chart_source_weights", JSON.stringify({ hot: 0.5, new: 0.25, rising: 0.25 }));
setting("prefer_unplayed_current_round", "1");
// 音质档位：默认 master（音源能给的最高）。网络不行时播放主机会临时降档，不改这里的设置。
setting("playback_quality", "master");
// 下载目录：留空表示用系统「下载」文件夹，桌面版由主进程传真实路径进来
setting("download_dir", "");
// 歌曲下载：默认允许（每首歌都可以按音源实际有的档位下载）
setting("download_enabled", "1");

const hostTokenFile = path.join(dataDir, "host-token.txt");
const hostToken = fs.existsSync(hostTokenFile)
  ? fs.readFileSync(hostTokenFile, "utf8").trim()
  : crypto.randomBytes(32).toString("hex");
if (!fs.existsSync(hostTokenFile)) fs.writeFileSync(hostTokenFile, hostToken, { encoding: "utf8", mode: 0o600 });
const localMusicDir = path.join(dataDir, "local-music");
fs.mkdirSync(localMusicDir, { recursive: true });
const chatFilesDir = path.join(dataDir, "chat-files");
fs.mkdirSync(chatFilesDir, { recursive: true });
// 自定义寄语字体：持久化存到数据目录，房间级共用，重启不丢
const blessingFontsDir = path.join(dataDir, "fonts");
fs.mkdirSync(blessingFontsDir, { recursive: true });

let playback = {
  current: null,
  playbackId: "",
  status: "idle",
  startedAt: 0,
  position: 0,
  duration: 0,
  updatedAt: Date.now(),
};
// 上次因播放状态变化而全量广播的时间：1Hz 心跳里位置/时间戳的小幅漂移不必每次广播
let lastPlaybackBroadcastAt = 0;
/* ---------------- AI 寄语（封面区竖排短句，只给点播歌） ----------------
   点歌后歌立刻就放，寄语异步生成；好了才通过 SSE 推给各端显示 10 秒。
   任何一步失败都静默降级 —— 它是装饰，不是播放的前置条件。 */
const BLESSING_DISPLAY_MS = 15_000;
let blessing = null;

// 和前端 cinema.js / tv.js 的 itemKey() 完全一致，前端不用再猜是哪首歌
function clientSongKey(item) {
  return `${item?.type || "music"}:${item?.sourceKey || "unknown"}:${item?.id || item?.bvid || ""}`;
}

function clearBlessing() {
  if (!blessing) return;
  blessing = null;
  broadcast();
}

// 寄语到期后主动清掉并广播，前端立刻露出封面，不依赖前端本地 setTimeout 单点淡出
let blessingClearTimer = null;
function scheduleBlessingClear() {
  if (blessingClearTimer) clearTimeout(blessingClearTimer);
  blessingClearTimer = setTimeout(() => {
    blessingClearTimer = null;
    if (blessing && blessing.expiresAt <= Date.now()) clearBlessing();
  }, BLESSING_DISPLAY_MS + 200);
}

function activeBlessing(now = Date.now()) {
  if (!blessing) return null;
  if (blessing.expiresAt <= now
    || !playback.current
    || songKey(playback.current) !== blessing.songKey) {
    blessing = null;
    return null;
  }
  return blessing;
}

// 生成失败的歌：记下 key 让前端解除「加载占位」（不然 DeepSeek 挂了封面会一直被占位藏住）。
// 带 TTL：过几分钟自动失效，下次播到这首歌再给一次重试机会。
const BLESSING_FAILURE_TTL_MS = 5 * 60_000;
const blessingFailedAt = new Map();
function blessingFailureKeys() {
  const now = Date.now();
  for (const [key, at] of blessingFailedAt) {
    if (now - at > BLESSING_FAILURE_TTL_MS) blessingFailedAt.delete(key);
  }
  return [...blessingFailedAt.keys()];
}

async function generateBlessingFor(item, { force = false } = {}) {
  if (setting("ai_blessing_enabled", "0") !== "1") return false;
  const apiKey = String(setting("deepseek_api_key", "")).trim();
  if (!apiKey) return false;
  // 随机热门是自动播放，用户点播的歌才配寄语
  if (!item || item.type !== "music" || item.requesterId === "__popular__") return false;
  const key = songKey(item);
  // 这首歌重新进入播放：清掉上次的失败记录，给一次新的生成机会
  blessingFailedAt.delete(key);
  // 切歌/重播到同一首歌也要重新计时显示一遍寄语，不再因为上一句还在就跳过。
  // （advancePlayback 每次切歌都会调这里，重播=重新播放=重新显示寄语）

  const styleSetting = String(setting("ai_blessing_style", "random"));
  const cacheStyle = resolveStyle(styleSetting);
  const cached = db.prepare("SELECT text FROM ai_blessings WHERE song_key = ? AND style = ?").get(key, cacheStyle);
  if (!force && cached?.text) {
    // 命中缓存也延迟一下再广播：让切歌时「无寄语」的状态先推给前端，
    // 加载占位能先显示出来，而不是和寄语广播挤在同一个 tick 里被合并、占位一闪就没。
    setTimeout(() => {
      // 延迟期间切歌/播完了就丢弃，别把上一首的寄语飘到下一首
      if (!playback.current || songKey(playback.current) !== key) return;
      blessing = { text: cached.text, songKey: key, clientKey: clientSongKey(playback.current), style: cacheStyle, expiresAt: Date.now() + BLESSING_DISPLAY_MS };
      scheduleBlessingClear();
      broadcast();
    }, 500);
    return true;
  }

  // 歌词最多等 2.5 秒；慢就直接不带歌词写，不能拖住寄语出现
  const lyricPromise = lyricsFor(item).then((result) => result?.lyric || "").catch(() => "");
  const lyric = await Promise.race([lyricPromise, new Promise((resolve) => setTimeout(() => resolve(""), 2500))]);

  try {
    const result = await requestBlessing({
      apiKey,
      title: item.title,
      artist: item.artist,
      lyrics: extractLyricsSample(lyric, 8),
      style: styleSetting,
    });
    // 生成期间切歌了就丢弃旧包，绝不让上一首的寄语飘到下一首
    if (!playback.current || songKey(playback.current) !== key) return false;
    db.prepare(`INSERT INTO ai_blessings (song_key, style, text, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(song_key, style) DO UPDATE SET text=excluded.text, created_at=excluded.created_at`)
      .run(key, result.style, result.text, Date.now());
    blessing = { text: result.text, songKey: key, clientKey: clientSongKey(item), style: result.style, expiresAt: Date.now() + BLESSING_DISPLAY_MS };
    scheduleBlessingClear();
    broadcast();
    return true;
  } catch (error) {
    autoPlayLog("blessing-failed", { key, error: error instanceof Error ? error.message : String(error) });
    // 生成失败必须让前端知道：否则各端的「加载占位」永不解除，封面一直被藏住
    blessingFailedAt.set(key, Date.now());
    broadcast();
    return false;
  }
}

/* ---------------- v31.3 · 竖轨寄语（无译文/纯音乐时右缘竖排短句） ----------------
   与封面寄语共用 ai_blessings 缓存、风格设置和 DeepSeek 通道：同一首歌全房只调
   一次 API，之后所有端直接读库。客户端在竖轨空出来时来取，失败静默降级
   （纯音乐退回铭文，其余留白）——它是装饰，不是播放的前置条件。 */
const railBlessingInflight = new Map(); // songKey -> Promise，防并发重复生成
async function railBlessingFor(item) {
  if (!item || item.type !== "music") return { ok: false, reason: "invalid" };
  if (setting("ai_blessing_enabled", "0") !== "1") return { ok: false, reason: "disabled" };
  const apiKey = String(setting("deepseek_api_key", "")).trim();
  if (!apiKey) return { ok: false, reason: "nokey" };
  const key = songKey(item);
  const styleSetting = String(setting("ai_blessing_style", "random"));
  const cacheStyle = resolveStyle(styleSetting);
  const cached = db.prepare("SELECT text FROM ai_blessings WHERE song_key = ? AND style = ?").get(key, cacheStyle);
  if (cached?.text) return { ok: true, text: cached.text, cached: true };
  const inflight = railBlessingInflight.get(key);
  if (inflight) return inflight;
  const job = (async () => {
    try {
      // 歌词最多等 2.5 秒（纯音乐本来就没词，直接空着写，跟封面寄语同一策略）
      const lyricPromise = lyricsFor(item).then((result) => result?.lyric || "").catch(() => "");
      const lyric = await Promise.race([lyricPromise, new Promise((resolve) => setTimeout(() => resolve(""), 2500))]);
      const result = await requestBlessing({
        apiKey,
        title: item.title,
        artist: item.artist,
        lyrics: extractLyricsSample(lyric, 8),
        style: styleSetting,
      });
      db.prepare(`INSERT INTO ai_blessings (song_key, style, text, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(song_key, style) DO UPDATE SET text=excluded.text, created_at=excluded.created_at`)
        .run(key, result.style, result.text, Date.now());
      return { ok: true, text: result.text };
    } catch (error) {
      autoPlayLog("rail-blessing-failed", { key, error: error instanceof Error ? error.message : String(error) });
      return { ok: false, reason: "generate-failed" };
    } finally {
      railBlessingInflight.delete(key);
    }
  })();
  railBlessingInflight.set(key, job);
  return job;
}

let popularLoading = false;
let lastRecordedPlaybackId = "";
let chartRefreshPromise = null;
let lastChartRefreshAttemptAt = 0;
const eventClients = new Set();
/**
 * 管理员登录失败计数：ip → { fails, lockedUntil }。
 * 放内存即可（进程重启就清零，最多被重新试 5 次），比落库省事且够用。
 * 见 /api/admin/login 的限速逻辑。
 */
const loginAttempts = new Map();
const detectedLanAddresses = Object.values(os.networkInterfaces()).flat().filter((item) =>
  item && item.family === "IPv4" && !item.internal && !item.address.startsWith("169.254.")
).map((item) => item.address);
const lanAddresses = bindHost === "0.0.0.0" ? detectedLanAddresses : [bindHost];

// 公网 / 容器部署时网卡 IP 是内网地址（172.18.x.x），手机根本连不上。
// 配了 YIQI_LAN_PUBLIC_URL 就以它为准，二维码和提示地址都用对外域名。
const publicBaseUrl = String(process.env.YIQI_LAN_PUBLIC_URL || "").trim().replace(/\/+$/, "");

function connectUrl() {
  if (publicBaseUrl) return `${publicBaseUrl}/`;
  return lanAddresses.length ? `http://${lanAddresses[0]}:${port}/` : `http://127.0.0.1:${port}/`;
}

let chartSnapshot = loadChartSnapshot();

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function newToken() {
  return crypto.randomBytes(32).toString("hex");
}

function newPublicId() {
  return `m_${crypto.randomBytes(16).toString("hex")}`;
}

/**
 * 把内部 client_id 换成可以公开的成员 ID。管理端（播放主机/管理员）用的是原值，
 * 其它所有人（已入房成员、匿名、TV）都拿不到原始 client_id。
 * 用户行已被删掉的历史记录（换过管理员/主机）用单向散列兜底，保证稳定且不可逆。
 */
function publicIdResolver() {
  const map = new Map();
  for (const row of db.prepare("SELECT client_id, public_id FROM users").all()) map.set(row.client_id, row.public_id);
  return (clientId) => {
    const raw = String(clientId || "");
    if (!raw) return "";
    if (raw.startsWith("__") && raw.endsWith("__")) return raw;
    const known = map.get(raw);
    if (known) return known;
    return `m_${sha256(`yiqi-public-member:${raw}`).slice(0, 32)}`;
  };
}

function clientIp(request) {
  const forwarded = String(request.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (forwarded || request.socket.remoteAddress || "").replace(/^::ffff:/, "");
}

/**
 * 按原始 token 查会话。抽出来是为了让 SSE 也能用（EventSource 传不了 header，
 * 只能把 token 放 query 里，见 /api/events）。
 */
function sessionFromToken(rawToken) {
  const raw = String(rawToken || "").trim();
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

function sessionFrom(request) {
  const raw = request.headers.authorization?.replace(/^Bearer\s+/i, "").trim();
  if (!raw) return null;
  return sessionFromToken(raw);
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

/**
 * 「禁止点歌」是否挡住这次点播。
 * 默认（allow_enqueue=1）谁都能点；管理员打开开关后，只有管理员和播放主机能点。
 */
function enqueueBlocked(request, url, session) {
  if (setting("allow_enqueue", "1") === "1") return false;
  if (!session) return true;
  return !(session.role === "admin" || isHost(request, url));
}

/** 每人最多几首在排队；0 表示不限。默认 5。 */
function queuePerUserLimit() {
  return Math.min(Math.max(Number(setting("queue_per_user_limit", "5")) || 0, 0), 50);
}

/** 这个人在队列里还有几首没播（queue 表里剩的都是待播）。 */
function pendingQueueCount(clientId) {
  if (!clientId) return 0;
  const row = db.prepare("SELECT COUNT(*) AS total FROM queue WHERE requester_id = ?").get(String(clientId));
  return Number(row?.total) || 0;
}

/**
 * 入队前的统一检查 + 插入。点歌、批量点歌、历史重播都走这里，
 * 免得同一套「黑名单 / 每人上限」规则写三遍然后漏掉一处。
 * 返回 { ok:true } 或 { ok:false, status, error, code, pending, limit }。
 */
const QUEUE_NOTE_MAX_CHARS = 40;

/** 点歌附言：折叠空白、去掉控制字符，按「字」（码点）限制 40 个。 */
function sanitizeQueueNote(value) {
  if (typeof value !== "string") return "";
  const compact = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return Array.from(compact).slice(0, QUEUE_NOTE_MAX_CHARS).join("");
}

function pushQueueItem({ session, item, playNext = false, privileged = false, note = "" }) {
  const key = songKey(item);
  const queueNote = sanitizeQueueNote(note);
  if (db.prepare("SELECT song_key FROM song_blacklist WHERE song_key = ?").get(key)) {
    return { ok: false, status: 403, error: "该内容已被管理员拉黑" };
  }
  // 同一首歌不重复排队：正在播的就是这首 → 引导用重播；队列里已有 → 别重复点。
  // 不去重的后果：切歌跳掉一份拷贝，播的还是下一份拷贝，看起来就像「切歌切不掉这首」，
  // 试听歌还会把换源重试从头再来一遍，几份拷贝轮着循环几分钟 —— 用户眼里的「卡死」。
  if (playback.current && songKey(playback.current) === key) {
    return { ok: false, status: 409, error: "这首歌正在播，想重听用「重播」按钮", code: "queue-duplicate" };
  }
  if (db.prepare("SELECT 1 FROM queue WHERE song_key = ? LIMIT 1").get(key)) {
    return { ok: false, status: 409, error: "队列里已经有这首歌了，等它播完再点", code: "queue-duplicate" };
  }
  if (!privileged) {
    const limit = queuePerUserLimit();
    const pending = pendingQueueCount(session.clientId);
    if (limit > 0 && pending >= limit) {
      return {
        ok: false,
        status: 429,
        error: `你已经有 ${pending} 首在排队了，等播完几首再点`,
        code: "queue-limit",
        pending,
        limit,
      };
    }
  }
  // position=next：搜索结果里的「下一首播放」，priority 2 > 普通点歌的 1，
  // 但又排在置顶歌之后。sort_index 只决定同一 priority 内的先后。
  db.prepare("INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, sort_index, created_at, note) VALUES (?, ?, ?, ?, 0, ?, (SELECT COALESCE(MAX(sort_index), 0) + 1 FROM queue), ?, ?)")
    .run(key, JSON.stringify(item), session.clientId, session.nickname || "用户", playNext ? 2 : 1, Date.now(), queueNote);
  return { ok: true };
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

function songKey(song) {
  return songIdentity(song);
}

/**
 * 队列条目允许落库的字段白名单：以前是 { ...item } 原样保留，任何访客都能往队列里塞
 * 任意键名/大段垃圾，既撑大 item_json 又会把奇怪的字段透传给所有人的页面。
 * 这里只挑客户端和播放器真正会读的字段；取值校验（audioUrl 协议等）在下面继续做。
 */
const QUEUE_ITEM_FIELDS = [
  "type", "id", "bvid", "cid", "aid", "title", "name", "songName", "songname",
  "artist", "singer", "singers", "author", "artistname", "album", "albumName", "albumname", "albummid",
  "duration", "durationText", "timelength", "interval", "dt",
  "sourceKey", "source", "sourceName", "platform", "platformName",
  "cover", "coverUrl", "picUrl", "img", "imgUrl", "albumImg", "albumpic", "albumpic_short", "web_albumpic_short", "coverImgUrl",
  "audioUrl", "playUrl", "pageUrl",
  "songmid", "songId", "songid", "song_id", "hash", "FileHash", "copyrightId", "contentId",
  "audio_id", "Audioid", "mid", "rid", "musicrid", "MUSICRID", "accesskey",
  "fallbackTitle", "fallbackArtist",
  "chartSources", "chartRanks", "chartPlatforms", "chartRank", "chartSource",
  "rawInfo", "musicInfo", "localId", "fileName", "filename",
];

function sanitizeQueueItem(item) {
  if (!item || typeof item !== "object" || Array.isArray(item)) return null;
  const title = String(item.title || "").trim();
  if (!title) return null;
  const cleaned = {};
  for (const field of QUEUE_ITEM_FIELDS) {
    if (Object.prototype.hasOwnProperty.call(item, field) && item[field] !== undefined) cleaned[field] = item[field];
  }
  if (cleaned.audioUrl != null && cleaned.audioUrl !== "") {
    const raw = String(cleaned.audioUrl).trim();
    if (!raw.startsWith("/api/")) {
      let parsed;
      try { parsed = new URL(raw); } catch { throw new Error("歌曲播放地址格式不安全"); }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("歌曲播放地址仅支持 http/https");
    }
    cleaned.audioUrl = raw;
  }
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
  // 红心歌曲/自建歌单来源也是 requesterId=__popular__ 自动播放，但不属于热榜轮次
  const autoSource = item.requesterId === "__popular__" ? String(item.autoPlaySource || "hot") : "";
  const sourceType = autoSource ? "auto" : "user";
  db.prepare("INSERT INTO playback_history (song_key, item_json, source_type, played_at) VALUES (?, ?, ?, ?)")
    .run(identity, JSON.stringify(item), sourceType, Date.now());
  db.prepare(`
    DELETE FROM playback_history
    WHERE id NOT IN (SELECT id FROM playback_history ORDER BY played_at DESC, id DESC LIMIT ?)
  `).run(config.historyMaxSize);
  lastRecordedPlaybackId = playback.playbackId;
  if (sourceType === "auto" && autoSource === "hot") {
    db.prepare("INSERT INTO chart_round_played (song_key, played_at) VALUES (?, ?) ON CONFLICT(song_key) DO UPDATE SET played_at=excluded.played_at")
      .run(songMetadataIdentity(item), Date.now());
  }
  autoPlayLog("playback-recorded", { identity, sourceType, autoSource, title: item.title || "", artist: item.artist || "" });
}

function parseQueueRow(row) {
  return {
    ...JSON.parse(row.item_json),
    queueId: row.id,
    songKey: row.song_key,
    requesterId: row.requester_id,
    requesterName: row.requester_name,
    note: row.note || "",
    pinned: Boolean(row.pinned),
    priority: Number(row.priority) || 0,
    createdAt: row.created_at,
  };
}

function queueItems() {
  return db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, sort_index ASC, id ASC").all().flatMap((row) => {
    try { return [parseQueueRow(row)]; } catch { return []; }
  });
}

function onlineCount() {
  const cutoff = Date.now() - 65_000;
  return db.prepare("SELECT COUNT(DISTINCT client_id) AS count FROM sessions WHERE last_seen > ?").get(cutoff).count;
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

const DEFAULT_WELCOME_TITLE = "欢迎来到客厅\n拿起手机点首歌";
const DEFAULT_WELCOME_SUBTITLE = "手机扫右侧二维码，或直接输入下方地址。";

/**
 * 房间公开状态。
 *
 * @param {{ privileged?: boolean }} options
 *   privileged=true 表示调用方是「房间里的人」（主机 / 管理员 / 已入房用户）。
 *   匿名的第一屏请求拿脱敏版。
 *
 * 为什么要分层（2026-11-28）：
 *   /api/state 与 /api/events 都是**匿名可读**的，而这里原来无条件带了
 *   downloadDir（主机绝对路径）、members[].ip（全体成员 IP）、messages（最近 100 条聊天全文）。
 *   同一 WiFi 下任何人打开 http://<host>:3000/api/state 就能拿走这些，不用进房间。
 *   现在：匿名只拿到「房间名/欢迎语/队列/播放状态」这类公开展示信息；
 *   路径、IP、聊天正文都要先入房（或作为主机/管理员）才下发。
 */
function publicState(options = {}) {
  const privileged = Boolean(options && options.privileged);
  // manager（播放主机/管理员）才拿得到原始 client_id；其余人看到的是公开成员 ID。
  const manager = privileged && Boolean(options && options.manager);
  const resolveId = manager ? (clientId) => String(clientId || "") : publicIdResolver();
  const playbackView = playback.current
    ? { ...playback, current: { ...playback.current, requesterId: resolveId(playback.current.requesterId) } }
    : playback;
  return {
    roomName: setting("room_name", "一起听 · 局域网点歌房"),
    welcomeTitle: setting("welcome_title", DEFAULT_WELCOME_TITLE),
    welcomeSubtitle: setting("welcome_subtitle", DEFAULT_WELCOME_SUBTITLE),
    allowSkip: setting("allow_skip", "1") === "1",
    allowRepeatOne: setting("allow_repeat_one", "1") === "1",
    allowSeek: setting("allow_seek", "0") === "1",
    // 「禁止点歌」默认关闭：开着的时候谁都能点，关掉后只有管理员/播放主机能点
    allowEnqueue: setting("allow_enqueue", "1") === "1",
    // 每人排队上限：0 表示不限。前端据此在点歌按钮上给出「还剩 N 首」的提示，
    // 不要等用户点了才弹错误。
    queuePerUserLimit: queuePerUserLimit(),
    repeatOne: setting("repeat_one", "0") === "1",
    // 播放模式：order / repeat / repeat-one / shuffle。repeatOne 只为老客户端保留。
    playMode: playMode(),
    playModeLabels: PLAY_MODE_LABELS,
    allowPlayMode: setting("allow_play_mode", "1") === "1",
    // 音量：0-100，房间级状态。播放主机应用它，其他端可远端调整。
    volume: volumeLevel(),
    allowRemoteVolume: setting("allow_remote_volume", "1") === "1",
    scheduledShutdownAt: scheduledShutdownAt(),
    autoPlayEnabled: autoPlayRuntimeEnabled(),
    queue: queueItems().map((row) => ({ ...row, requesterId: resolveId(row.requesterId) })),
    playback: playbackView,
    online: onlineCount(),
    // 成员列表：昵称照常给（在线头像要用），IP 仅主机/管理员可见
    members: members().map((member) => {
      const mapped = { ...member, clientId: resolveId(member.clientId) };
      return privileged ? mapped : { ...mapped, ip: "" };
    }),
    // 聊天记录：已进房间的人通过 /api/chat/messages 单独拉；匿名的 SSE 帧不再携带
    messages: privileged ? messages().map((message) => ({ ...message, clientId: resolveId(message.clientId) })) : [],
    sourceRevision: Number(setting("source_revision", "0")) || 0,
    sourceName: setting("source_name", ""),
    allowUserAdmin: allowUserAdminEnabled(),
    lyricsLineCount: lyricsConfig().lineCount,
    lyricsTranslationEnabled: lyricsConfig().translationEnabled,
    lyricsEffectsEnabled: lyricsConfig().effectsEnabled,
    lyricsBgUrl: lyricsConfig().bgUrl,
    lyricsBgOpacity: lyricsConfig().bgOpacity,
    lyricsImmersiveNextBlur: lyricsConfig().immersiveNextBlur,
    lyricsImmersiveFont: lyricsConfig().immersiveFont,
    lyricsImmersiveScale: lyricsConfig().immersiveScale,
    // r79 · 控制台上传的自定义默认专辑封面（歌曲没有封面时显示它；空串 = 用内置默认封面）
    defaultCoverUrl: defaultCoverInfo()?.url || "",
    childrenMode: autoPlayConfig().childrenMode,
    // 音质：playbackQuality 是设置里的档位，playbackQualityChain 是卡顿时往下退的顺序
    playbackQuality: playbackQuality(),
    playbackQualityLabels: PLAYBACK_QUALITY_LABELS,
    playbackQualityCodes: PLAYBACK_QUALITY_CODES,
    playbackQualityKeys: PLAYBACK_QUALITY_KEYS,
    playbackQualityChain: qualityChain(playbackQuality()),
    // 下载：开关给所有人（按钮置灰要用），目录只给主机/管理员
    downloadEnabled: setting("download_enabled", "1") === "1",
    downloadDir: privileged ? downloadDir() : "",
    lanUrls: publicBaseUrl ? [connectUrl()] : lanAddresses.map((address) => `http://${address}:${port}/`),
    serverTime: Date.now(),
    // 只把寄语自身和「是否配置过 key」给前端；key 永远不出服务端
    aiBlessing: {
      enabled: setting("ai_blessing_enabled", "0") === "1",
      style: setting("ai_blessing_style", "random"),
      configured: Boolean(String(setting("deepseek_api_key", "")).trim()),
      fontUrl: blessingFontInfo()?.url || "",
      current: activeBlessing(),
      failedKeys: blessingFailureKeys(),
    },
    chart: chartStatus(),
  };
}

function broadcast() {
  // 按身份分三套 payload：
  //   主机/管理员（manager）→ 完整状态，含原始 client_id（拉黑、撤回管理等要用）
  //   已入房成员（privileged）→ 有 IP 和聊天，但成员/点歌人只给公开成员 ID
  //   匿名订阅 → 脱敏版（无 IP / 无聊天）
  // 每套只序列化一次，再复用给同组客户端。
  let publicPayload = null;
  let privilegedPayload = null;
  let managerPayload = null;
  for (const client of eventClients) {
    const response = client.response || client;
    let data;
    if (client.manager) {
      managerPayload ??= `event: state\ndata: ${JSON.stringify(publicState({ privileged: true, manager: true }))}\n\n`;
      data = managerPayload;
    } else if (client.privileged) {
      privilegedPayload ??= `event: state\ndata: ${JSON.stringify(publicState({ privileged: true }))}\n\n`;
      data = privilegedPayload;
    } else {
      publicPayload ??= `event: state\ndata: ${JSON.stringify(publicState())}\n\n`;
      data = publicPayload;
    }
    writeEventClient(client, response, data);
  }
}

function writeEventClient(client, response, data) {
  if (!response || response.writableEnded || response.destroyed) {
    eventClients.delete(client);
    return;
  }
  try { response.write(data); } catch { eventClients.delete(client); }
}

/**
 * 曲库变更单独走一条 SSE 事件：不塞进 publicState()。
 * 理由是按 1Hz 广播的房间状态不该背着几百条收藏来回跑，收藏只在真正改动时推一次。
 */
function broadcastLibrary(snapshot) {
  const payload = snapshot || library.snapshot();
  const data = `event: library\ndata: ${JSON.stringify(payload)}\n\n`;
  for (const client of eventClients) {
    writeEventClient(client, client.response || client, data);
  }
}

/** 按当前播放模式挑下一条队列记录。置顶的歌在任何模式下都优先。 */
function nextQueueRow() {
  if (playMode() === "shuffle") {
    const pinned = db.prepare("SELECT * FROM queue WHERE pinned = 1 ORDER BY priority DESC, sort_index ASC, id ASC LIMIT 1").get();
    if (pinned) return pinned;
    const total = db.prepare("SELECT COUNT(*) AS n FROM queue").get().n;
    if (!total) return null;
    const offset = Math.floor(Math.random() * total);
    return db.prepare("SELECT * FROM queue ORDER BY priority DESC, sort_index ASC, id ASC LIMIT 1 OFFSET ?").get(offset);
  }
  return db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, sort_index ASC, id ASC LIMIT 1").get();
}

/**
 * 列表循环：队列空了就把本轮播过的歌排回队列。
 * 「本轮」用最近播放历史近似（默认 50 首，可配），去重并排除正在播的这首，
 * 最久没听的排前面，避免刚播完的又立刻出现。
 */
function refillQueueFromHistory() {
  const limit = boundedInteger(setting("loop_refill_size", "50"), 50, 10, 200);
  const rows = db.prepare("SELECT song_key, item_json FROM playback_history ORDER BY played_at DESC, id DESC LIMIT ?").all(limit * 4);
  const currentKey = playback.current ? songKey(playback.current) : "";
  const seen = new Set(currentKey ? [currentKey] : []);
  const picked = [];
  for (const row of rows) {
    if (seen.has(row.song_key)) continue;
    seen.add(row.song_key);
    picked.push(row);
    if (picked.length >= limit) break;
  }
  if (!picked.length) return 0;
  const insert = db.prepare(`INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, sort_index, created_at)
    VALUES (?, ?, ?, ?, 0, 0, (SELECT COALESCE(MAX(sort_index), 0) + 1 FROM queue), ?)`);
  const now = Date.now();
  // rows 是「最近 → 更早」，倒过来入队，让最久没听的先播
  for (const row of picked.reverse()) insert.run(row.song_key, row.item_json, "__loop__", "列表循环", now);
  return picked.length;
}

function advancePlayback() {
  let row = nextQueueRow();
  // 列表循环：队列见底时从播放历史补货，并留一条日志便于排查
  if (!row && playMode() === "repeat") {
    const refilled = refillQueueFromHistory();
    if (refilled > 0) {
      autoPlayLog("loop-refill", { count: refilled });
      row = nextQueueRow();
    }
  }
  if (!row) {
    // 随机热门：播放快结束时已经预留并预取好了一首，直接切过去（本地文件已在磁盘上）
    const reserved = takeReservedAutoNext();
    if (reserved) {
      playback = {
        current: {
          ...reserved.item,
          songKey: reserved.identity,
          requesterId: "__popular__",
          requesterName: autoPlaySourceLabel(reserved.source),
          autoPlaySource: reserved.source,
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
        identity: reserved.identity,
        title: reserved.item.title || "",
        artist: reserved.item.artist || "",
        source: reserved.item.sourceKey || "",
        level: "reserved",
        bucket: "reserved-next",
        mode: "normal",
      });
      broadcast();
      schedulePrefetch(0);
      return playback.current;
    }
    playback = { current: null, playbackId: "", status: "idle", startedAt: 0, position: 0, duration: 0, updatedAt: Date.now() };
    clearBlessing();
    broadcast();
    schedulePrefetch(0);
    if (autoPlayRuntimeEnabled()) setTimeout(() => void startPopularIfIdle(), 250);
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
  // 队首已经顶上来了：接着把新的队首（下下首）预取好
  if (reservedAutoNext?.item) reservedAutoNext = null;
  broadcast();
  schedulePrefetch(0);
  // 异步写寄语：歌已经开始播了，绝不在这里 await
  void generateBlessingFor(playback.current);
  return playback.current;
}

// 会话过期时间：超过 7 天没活动的会话会被清理（与 pruneSessionsAndGhostUsers 一致）
const SESSION_TTL_MS = 7 * 86400_000;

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

// B 站的风控：裸请求（无 cookie）会被拦成「出错啦」HTML 页，尤其云服务器 IP。
// 官方指纹接口 /x/frontend/finger/spi 可以合法拿到 buvid3/buvid4，带上就放行。
let biliBuvidCache = { cookie: "", expiresAt: 0 };
async function biliHeaders(extra = {}) {
  let cookie = biliBuvidCache.cookie;
  if (!cookie || biliBuvidCache.expiresAt < Date.now()) {
    try {
      const spi = await fetchJson("https://api.bilibili.com/x/frontend/finger/spi", {});
      const b3 = String(spi?.data?.b_3 || "");
      const b4 = String(spi?.data?.b_4 || "");
      if (b3) {
        cookie = `buvid3=${b3}; buvid4=${b4}`;
        biliBuvidCache = { cookie, expiresAt: Date.now() + 24 * 60 * 60 * 1000 };
      }
    } catch {
      // 拿不到指纹就裸请求，本地网络通常不受影响
    }
  }
  return { ...extra, cookie: cookie || undefined };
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
  const body = await fetchJson(`https://music.163.com/api/search/get/web?csrf_token=&s=${encodeURIComponent(query)}&type=1&offset=0&total=true&limit=${limit}`, { referer: "https://music.163.com/" });
  const songs = body?.result?.songs ?? [];
  // 搜索接口只回专辑 id 不回封面，缺图的一次批量补上
  const missing = songs.filter((item) => !(item.album?.picUrl)).map((item) => item.id).filter(Boolean);
  const covers = new Map();
  if (missing.length) {
    try {
      const detail = await fetchJson(`https://music.163.com/api/song/detail?ids=[${missing.join(",")}]`, { referer: "https://music.163.com/" });
      for (const song of detail?.songs || []) {
        const pic = song?.al?.picUrl || song?.album?.picUrl || "";
        if (pic) covers.set(String(song.id), pic);
      }
    } catch {}
  }
  return songs.map((item) => ({
    type: "music", id: String(item.id), title: item.name, artist: artists(item.artists), album: item.album?.name || "网易云音乐",
    duration: durationText(item.duration, true), sourceKey: "wy", sourceName: "网易云音乐",
    coverUrl: item.album?.picUrl || covers.get(String(item.id)) || "",
    rawInfo: { ...item, songmid: item.id, source: "wy" },
  }));
}

async function searchTx(query, limit) {
  const body = await fetchJson(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=${limit}&w=${encodeURIComponent(query)}&format=json`);
  return (body?.data?.song?.list ?? []).map((item) => ({
    type: "music", id: String(item.songmid), title: item.songname, artist: artists(item.singer), album: item.albumname || "QQ音乐",
    duration: durationText(item.interval), sourceKey: "tx", sourceName: "QQ音乐",
    coverUrl: item.albummid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${item.albummid}.jpg?max_age=2592000` : "",
    rawInfo: { ...item, songmid: item.songmid, source: "tx" },
  }));
}

async function searchKw(query, limit) {
  const body = await fetchJson(`https://search.kuwo.cn/r.s?client=kt&all=${encodeURIComponent(query)}&pn=0&rn=${limit}&uid=794762570&ver=kwplayer_ar_9.2.2.1&vipver=1&show_copyright_off=1&newver=1&ft=music&cluster=0&strategy=2012&encoding=utf8&rformat=json&vermerge=1&mobi=1`);
  return (body?.abslist ?? []).map((item) => {
    const id = String(item.MUSICRID || "").replace("MUSIC_", "");
    const title = item.SONGNAME;
    const artist = item.ARTIST;
    return {
      type: "music", id, title, artist, album: item.ALBUM || "酷我音乐",
      duration: durationText(item.DURATION), sourceKey: "kw", sourceName: "酷我音乐",
      coverUrl: kwCoverUrl(item.web_albumpic_short)
        || kwCoverUrl(item.albumpic || item.pic)
        || kwCoverUrl(item.web_albumpic || ""),
      fallbackTitle: title, fallbackArtist: artist,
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

/**
 * 音源常返回 302 跳转接口（例如 kwplay.php 跳到酷我 CDN 的 mp3 直链）。
 * 浏览器 <audio> 直接播这种接口会被混合内容/跨域拦下，表现就是「明明有音源却放不出声」。
 * 这里在服务端先跟一次跳转，把真实音频直链换回来再交给前端。
 */
async function resolveDirectAudioUrl(url, headers = {}, depth = 0, deadline = Date.now() + 2_500) {
  const raw = String(url || "");
  if (!/^https?:\/\//i.test(raw) || depth > 2) return raw;
  const passHeaders = {};
  for (const key of ["referer", "referrer", "user-agent", "cookie"]) {
    const value = headers?.[key] ?? headers?.[key.toUpperCase()];
    if (value) passHeaders[key === "referrer" ? "referer" : key] = String(value);
  }
  // 先 HEAD 省流量，不支持 HEAD 的接口再退回 GET（只取响应头，不下载音频本体）。
  // 整个探测有 2.5 秒总时限：以前死链要 HEAD 10 秒 + GET 10 秒，一次换歌能卡二十多秒。
  for (const method of ["HEAD", "GET"]) {
    const remaining = deadline - Date.now();
    if (remaining < 200) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(method === "HEAD" ? 1_500 : 2_000, remaining));
    try {
      const probe = await fetch(raw, { method, redirect: "follow", headers: passHeaders, signal: controller.signal });
      const finalUrl = probe.url || raw;
      const contentType = String(probe.headers.get("content-type") || "").toLowerCase();
      const ok = probe.ok || probe.status === 206;
      const looksLikeAudio = probe.status === 206
        || /^audio\/|^video\//.test(contentType)
        || /mpegurl|octet-stream/.test(contentType);
      if (looksLikeAudio) {
        try { await probe.body?.cancel(); } catch (error) { /* ignore */ }
        return /^https?:\/\//i.test(finalUrl) ? finalUrl : raw;
      }
      // 有些音源接口返回 JSON / HTML 包一层真实地址（如 mcp.nianxinxz.com）
      if (ok && /json|html|text\/plain/.test(contentType) && method === "GET") {
        const text = (await probe.text()).slice(0, 20_000);
        let inner = "";
        try {
          inner = extractHttpUrl(JSON.parse(text));
        } catch (error) {
          inner = extractHttpUrl(text);
        }
        if (inner && inner !== raw && inner !== finalUrl) {
          return resolveDirectAudioUrl(inner, headers, depth + 1, deadline);
        }
        return finalUrl;
      }
      if (ok) {
        try { await probe.body?.cancel(); } catch (error) { /* ignore */ }
        return /^https?:\/\//i.test(finalUrl) ? finalUrl : raw;
      }
      try { await probe.body?.cancel(); } catch (error) { /* ignore */ }
    } catch (error) {
      // HEAD 被拒或超时，继续用 GET 重试一次
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  return raw;
}

/** 读响应体开头一小段（最多 limit 字节）：已经是认识的音频格式或明显不是文本就立刻停，不下载整首歌。 */
async function readResponsePrefix(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || !value.length) continue;
      chunks.push(Buffer.from(value));
      size += value.length;
      const head = Buffer.concat(chunks, size);
      const format = audioHeaderFormat(head);
      if (format === "text") continue;
      if (format !== "unknown") break;        // 已认出音频格式（或明确是加密/未知），够判断了
      if (size >= 64) break;
    }
  } finally {
    try { await reader.cancel(); } catch (error) { /* 取消失败不影响判断 */ }
  }
  return Buffer.concat(chunks, size).subarray(0, limit);
}

/**
 * 探测一个音源解析结果是不是浏览器真的能播的音频直链：跟着跳转拿到最终地址，再取文件头判断格式。
 * 以前服务端只看「是不是 http(s) 链接」就返回 200：酷我母带档返回的 .mflac 是加密格式，
 * 有些音源给的是已失效的死链，浏览器 <audio> 一加载就报错，前端只能把整首歌判失败跳过 ——
 * 这正是「很多歌点开播不了」的主要来源。playable=false 时调用方应降档重试。
 * @returns {Promise<{url: string, playable: boolean, reason?: string, format?: string}>}
 */
async function inspectPlayableAudio(rawUrl, headers = {}, depth = 0, deadline = Date.now() + 3_000) {
  const raw = String(rawUrl || "");
  if (!/^https?:\/\//i.test(raw)) return { url: raw, playable: false, reason: "地址无效" };
  const passHeaders = {};
  for (const key of ["referer", "referrer", "user-agent", "cookie"]) {
    const value = headers?.[key] ?? headers?.[key.toUpperCase()];
    if (value) passHeaders[key === "referrer" ? "referer" : key] = String(value);
  }
  let tryWithoutRange = false;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const remaining = deadline - Date.now();
    if (remaining < 300) return { url: raw, playable: false, reason: "探测超时" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(2_600, remaining));
    try {
      const probe = await fetch(raw, {
        method: "GET",
        redirect: "follow",
        headers: tryWithoutRange ? passHeaders : { ...passHeaders, range: "bytes=0-24575" },
        signal: controller.signal,
      });
      const finalUrl = /^https?:\/\//i.test(probe.url || "") ? probe.url : raw;
      if (!probe.ok) {
        try { await probe.body?.cancel(); } catch (error) { /* ignore */ }
        // 个别 CDN 不认 Range：去掉 Range 再试一次
        if (!tryWithoutRange && probe.status >= 400 && probe.status !== 403 && probe.status !== 404) {
          tryWithoutRange = true;
          continue;
        }
        return { url: finalUrl, playable: false, reason: `HTTP ${probe.status}` };
      }
      const prefix = await readResponsePrefix(probe, 24_576);
      if (!prefix.length) return { url: finalUrl, playable: false, reason: "返回内容为空" };
      const format = audioHeaderFormat(prefix);
      if (isPlayableAudioFormat(format)) {
        return { url: finalUrl, playable: true, format };
      }
      // 有的音源接口返回 JSON / 文本包一层真实地址（如 mcp.nianxinxz.com）：拆开后继续探测里面的地址
      if (format === "text" && depth < 2) {
        const text = prefix.toString("utf8");
        let inner = "";
        try { inner = extractHttpUrl(JSON.parse(text)); } catch (error) { inner = extractHttpUrl(text); }
        if (inner && inner !== raw && inner !== finalUrl) {
          return inspectPlayableAudio(inner, headers, depth + 1, deadline);
        }
        return { url: finalUrl, playable: false, reason: "返回的是网页/文本而不是音频" };
      }
      return { url: finalUrl, playable: false, reason: "不是浏览器能播放的音频格式（可能是加密格式）" };
    } catch (error) {
      const aborted = error && (error.name === "AbortError" || /abort/i.test(String(error.message || "")));
      return { url: raw, playable: false, reason: aborted ? "探测超时" : "直链无法访问" };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  return { url: raw, playable: false, reason: "直链无法访问" };
}

/* v15 · 榜单扩到 54 个：四个平台的热歌 / 新歌 / 飙升之外，把各平台自己的
   分类榜（欧美、港台、日韩、电音、说唱、国风、ACG、影视、DJ、儿歌、粤语…）
   也一起铺上去，影院版「排行榜」就不会只有十张卡。
   limit 是每个榜抓多少首：老榜单保持默认 200，新加的分类榜取 60，
   这样一次刷新是几十个并发请求、几千首歌，既够丰富又不会把接口打挂。 */
const NORMAL_CHART_DEFINITIONS = Object.freeze([
  /* ── QQ音乐 ── */
  { key: "tx-hot", category: "hot", platform: "tx", name: "QQ音乐热歌榜", chartId: "26" },
  { key: "tx-new", category: "new", platform: "tx", name: "QQ音乐新歌榜", chartId: "27" },
  { key: "tx-rising", category: "rising", platform: "tx", name: "QQ音乐飙升榜", chartId: "62" },
  { key: "tx-pop-index", category: "hot", platform: "tx", name: "QQ音乐流行指数榜", chartId: "4", limit: 60 },
  { key: "tx-mainland", category: "hot", platform: "tx", name: "QQ音乐内地榜", chartId: "5", limit: 60 },
  { key: "tx-hk-tw", category: "hot", platform: "tx", name: "QQ音乐港台榜", chartId: "6", limit: 60 },
  { key: "tx-west", category: "hot", platform: "tx", name: "QQ音乐欧美榜", chartId: "3", limit: 60 },
  { key: "tx-kr", category: "hot", platform: "tx", name: "QQ音乐韩国榜", chartId: "16", limit: 60 },
  { key: "tx-jp", category: "hot", platform: "tx", name: "QQ音乐日本榜", chartId: "17", limit: 60 },
  { key: "tx-sale", category: "hot", platform: "tx", name: "QQ音乐畅销榜", chartId: "23", limit: 60 },
  { key: "tx-net", category: "hot", platform: "tx", name: "QQ音乐网络歌曲榜", chartId: "28", limit: 60 },
  { key: "tx-movie", category: "hot", platform: "tx", name: "QQ音乐影视金曲榜", chartId: "29", limit: 60 },
  { key: "tx-douyin", category: "hot", platform: "tx", name: "QQ音乐抖音热歌榜", chartId: "60", limit: 60 },
  { key: "tx-guofeng", category: "hot", platform: "tx", name: "QQ音乐国风热歌榜", chartId: "65", limit: 60 },
  { key: "tx-electronic", category: "hot", platform: "tx", name: "QQ音乐电音榜", chartId: "57", limit: 60 },
  { key: "tx-rap", category: "hot", platform: "tx", name: "QQ音乐说唱榜", chartId: "58", limit: 60 },
  /* ── 网易云 ── */
  { key: "wy-hot", category: "hot", platform: "wy", name: "网易云热歌榜", chartId: "3778678" },
  { key: "wy-new", category: "new", platform: "wy", name: "网易云新歌榜", chartId: "3779629" },
  { key: "wy-rising", category: "rising", platform: "wy", name: "网易云飙升榜", chartId: "19723756" },
  { key: "wy-original", category: "hot", platform: "wy", name: "网易云原创榜", chartId: "2884035", limit: 60 },
  { key: "wy-acg", category: "hot", platform: "wy", name: "网易云ACG榜", chartId: "71385702", limit: 60 },
  { key: "wy-classic", category: "hot", platform: "wy", name: "网易云古典榜", chartId: "71384707", limit: 60 },
  { key: "wy-kr", category: "hot", platform: "wy", name: "网易云韩语榜", chartId: "745956260", limit: 60 },
  { key: "wy-billboard", category: "hot", platform: "wy", name: "美国Billboard榜", chartId: "60198", limit: 60 },
  { key: "wy-oricon", category: "hot", platform: "wy", name: "日本Oricon榜", chartId: "60131", limit: 60 },
  { key: "wy-electronic", category: "hot", platform: "wy", name: "网易云电音榜", chartId: "1978921795", limit: 60 },
  { key: "wy-rap", category: "hot", platform: "wy", name: "网易云中文说唱榜", chartId: "991319590", limit: 60 },
  { key: "wy-west-hot", category: "hot", platform: "wy", name: "网易云欧美热歌榜", chartId: "2809513713", limit: 60 },
  { key: "wy-net", category: "hot", platform: "wy", name: "网易云网络热歌榜", chartId: "6723173524", limit: 60 },
  { key: "wy-guofeng", category: "hot", platform: "wy", name: "网易云国风榜", chartId: "5059642708", limit: 60 },
  /* ── 酷我 ── */
  { key: "kw-hot", category: "hot", platform: "kw", name: "酷我热歌榜", chartId: "16" },
  { key: "kw-new", category: "new", platform: "kw", name: "酷我新歌榜", chartId: "17" },
  { key: "kw-rising", category: "rising", platform: "kw", name: "酷我飙升榜", chartId: "93" },
  /* v16：酷我只留这三个基础榜，不再往上加——用户明确说酷我不要。 */
  /* ── 酷狗 ── */
  { key: "kg-hot", category: "hot", platform: "kg", name: "酷狗TOP500", chartId: "8888" },
  { key: "kg-rising", category: "rising", platform: "kg", name: "酷狗飙升榜", chartId: "6666", limit: 60 },
  { key: "kg-new", category: "new", platform: "kg", name: "酷狗新歌榜", chartId: "74534", limit: 60 },
  { key: "kg-mainland", category: "hot", platform: "kg", name: "酷狗内地榜", chartId: "31308", limit: 60 },
  { key: "kg-net", category: "hot", platform: "kg", name: "酷狗网络热歌榜", chartId: "82831", limit: 60 },
  { key: "kg-shortvideo", category: "hot", platform: "kg", name: "酷狗短视频热歌榜", chartId: "52144", limit: 60 },
  { key: "kg-dj", category: "hot", platform: "kg", name: "酷狗DJ热歌榜", chartId: "24971", limit: 60 },
  { key: "kg-million", category: "hot", platform: "kg", name: "酷狗百万收藏榜", chartId: "85432", limit: 60 },
  { key: "kg-cantonese", category: "hot", platform: "kg", name: "酷狗粤语金曲榜", chartId: "33165", limit: 60 },
  { key: "kg-west", category: "hot", platform: "kg", name: "酷狗欧美榜", chartId: "31310", limit: 60 },
  { key: "kg-kr", category: "hot", platform: "kg", name: "酷狗韩国榜", chartId: "31311", limit: 60 },
  { key: "kg-jp", category: "hot", platform: "kg", name: "酷狗日本榜", chartId: "31312", limit: 60 },
  { key: "kg-90s", category: "hot", platform: "kg", name: "酷狗90后热歌榜", chartId: "49223", limit: 60 },
  { key: "kg-movie", category: "hot", platform: "kg", name: "酷狗影视金曲榜", chartId: "33163", limit: 60 },
  { key: "kg-children", category: "hot", platform: "kg", name: "酷狗儿歌榜", chartId: "65234", limit: 60 },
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
      coverUrl: item.albummid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${item.albummid}.jpg?max_age=2592000` : "",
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
    const title = item.name || item.songName || item.SONGNAME;
    const artist = item.artist || item.ARTIST || "未知歌手";
    // 榜单接口（kbangserver）的每一项根本没有封面字段，这里把歌名/歌手挂上，
    // 让前端 /api/cover/by-song 反查失败时能走 crossSourceCover 用网易/QQ 兜底。
    const cover = kwCoverUrl(item.pic || item.web_albumpic_short || item.albumpic || "");
    return chartSong({
      type: "music", id, title, artist, album: item.album || item.ALBUM || "酷我音乐",
      duration: durationText(item.duration || item.DURATION), sourceKey: "kw", sourceName: "酷我音乐",
      coverUrl: cover,
      fallbackTitle: title, fallbackArtist: artist,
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
  // v15：榜单可以自带 limit（分类榜只要 60 首就够铺卡片），但不能超过全局上限
  const perChartLimit = Math.min(Number(definition.limit) || limit, limit);
  if (config.childrenMode) return fetchChildrenChart(definition, perChartLimit, config);
  if (definition.platform === "tx") return fetchTxChart(definition, perChartLimit);
  if (definition.platform === "wy") return fetchWyChart(definition, perChartLimit);
  if (definition.platform === "kw") return fetchKwChart(definition, perChartLimit);
  if (definition.platform === "kg") return fetchKgChart(definition, perChartLimit);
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

const CHART_PLATFORM_LABELS = Object.freeze({ tx: "QQ音乐", wy: "网易云", kw: "酷我", kg: "酷狗", mg: "咪咕", bili: "哔哩哔哩" });
/* 酷我/酷狗的榜单接口不给封面字段，只能拿「歌名 + 歌手」回各平台搜索接口补一张。
   只补前几首（够卡片用），并且缓存结果，避免每次开首页都去打平台。 */
const chartCoverCache = new Map();
async function backfillChartCover(songs, sourceKey) {
  const searcher = musicSearchers[sourceKey];
  if (!searcher) return "";
  for (const song of songs.slice(0, 4)) {
    const key = `${sourceKey}:${song.title}|${song.artist}`;
    const cached = chartCoverCache.get(key);
    if (cached !== undefined) {
      if (cached) return cached;
      continue;
    }
    let found = "";
    try {
      const results = await searcher(`${song.title} ${song.artist}`.trim(), 3);
      const hit = results.find((item) => String(item?.coverUrl || "").startsWith("http"));
      found = String(hit?.coverUrl || "");
    } catch {
      found = "";
    }
    if (chartCoverCache.size >= 600) chartCoverCache.delete(chartCoverCache.keys().next().value);
    // 找不到也缓存，避免坏词条被无限重试
    chartCoverCache.set(key, found);
    if (found) return found;
  }
  return "";
}
/* 给影院版「热门歌单」用的只读接口：把缓存里各榜的原始歌曲按榜分组吐出来。
   榜单刷新由控制室负责，这里不触发任何榜单抓取，也不改播放状态。 */
async function chartPlaylists() {
  const config = autoPlayConfig();
  const definitions = activeChartDefinitions(config);
  // v15：首页「排行榜」是纯只读接口，但升级后新加的榜还是空的，
  // 所以在这里顺带补一次抓取（后台跑，不阻塞本次响应）。
  if (!chartRefreshPromise && chartSnapshotMissingDefinitions(config)) void refreshChartPool("chart-list-expanded");
  const playlists = await Promise.all(definitions.map(async (definition) => {
    const songs = Array.isArray(chartSnapshot.sourceSongs[definition.key])
      ? chartSnapshot.sourceSongs[definition.key]
      : [];
    // 歌单封面：榜单里第一首带封面的歌，直接拿平台原始封面地址
    const withCover = songs.find((song) => String(song?.coverUrl || "").startsWith("http"));
    let cover = normalizeCoverUrl(withCover?.coverUrl);
    if (!cover && songs.length) cover = normalizeCoverUrl(await backfillChartCover(songs, definition.platform));
    const titles = songs.slice(0, 3).map((song) => String(song?.title || "").trim()).filter(Boolean);
    return {
      key: definition.key,
      name: definition.name,
      platform: definition.platform,
      platformName: CHART_PLATFORM_LABELS[definition.platform] || definition.platform,
      category: definition.category,
      count: songs.length,
      cover,
      titles,
      songs: songs.slice(0, 12),
    };
  }));
  return {
    version: chartSnapshot.version,
    fetchedAt: chartSnapshot.fetchedAt || null,
    mode: chartSnapshot.mode,
    refreshing: Boolean(chartRefreshPromise),
    playlists,
  };
}

/* 单个榜单的完整曲目：影院版点开「歌单」卡片时用。
   只读缓存，不触发抓取；缓存里没有就直接回空列表，让前端引导去刷新榜单。 */
async function chartPlaylistDetail(key) {
  const config = autoPlayConfig();
  const definition = activeChartDefinitions(config).find((item) => item.key === key);
  if (!definition) return null;
  const songs = Array.isArray(chartSnapshot.sourceSongs[definition.key])
    ? chartSnapshot.sourceSongs[definition.key]
    : [];
  const withCover = songs.find((song) => String(song?.coverUrl || "").startsWith("http"));
  let cover = normalizeCoverUrl(withCover?.coverUrl);
  if (!cover && songs.length) cover = normalizeCoverUrl(await backfillChartCover(songs, definition.platform));
  return {
    key: definition.key,
    name: definition.name,
    platform: definition.platform,
    platformName: CHART_PLATFORM_LABELS[definition.platform] || definition.platform,
    category: definition.category,
    count: songs.length,
    cover,
    version: chartSnapshot.version,
    fetchedAt: chartSnapshot.fetchedAt || null,
    songs: songs.slice(0, 100),
  };
}

/* ── 非官方歌单广场 ────────────────────────────────────────────────
   影院版首页要「像 CeruMusic 一样展示主页音乐内容」，也就是各平台用户
   自己做的歌单（有封面、作者、播放量），而不是官方热歌榜。官方榜单软件
   自己就能播了，不需要在首页重复展示。
   四个平台的广场接口各不相同，字段也各叫各的，这里统一成一种形状：
   { key, platform, platformName, id, name, cover, creator, playCount,
     trackCount, description }
   首页只要元信息，曲目在点开时再按需拉（见 communityPlaylistDetail）。 */
const COMMUNITY_KEY_SEP = "/";
const communityCache = { at: 0, data: null, pending: null };
const communityDetailCache = new Map();
const COMMUNITY_TTL = 10 * 60_000;

// QQ 歌单广场是 GBK 编码，直接 response.text() 会拿到乱码
async function fetchJsonGbk(url, headers = {}) {
  const response = await fetch(url, {
    headers: { ...commonHeaders, ...headers },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 8_000_000) throw new Error("平台响应内容过大");
  let text;
  try {
    text = new TextDecoder("gbk").decode(buffer);
  } catch {
    text = buffer.toString("utf8");
  }
  return JSON.parse(text.replace(/^\uFEFF/, ""));
}

function communityNumber(value) {
  const n = Number(String(value ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) ? n : 0;
}
/* 平台歌单封面有 http、//协议相对、空串三种写法；统一成 https 绝对地址，
   否则前端 proxiedCover 会把它们丢掉，看起来就是「有的歌单封面获取不到」。 */
function normalizeCoverUrl(value) {
  let text = String(value || "").trim();
  if (!text) return "";
  if (text.startsWith("//")) text = `https:${text}`;
  else if (/^https?:\/\//i.test(text)) text = text.replace(/^http:/i, "https:");
  else if (!text.startsWith("https://")) text = `https://${text.replace(/^\/+/, "")}`;
  return text;
}

/* 网易云：cat=全部 + order=hot 就是「歌单广场 · 最热」 */
async function fetchCommunityWy(limit, offset = 0) {
  const body = await fetchJson(
    `https://music.163.com/api/playlist/list?cat=${encodeURIComponent("全部")}&order=hot&offset=${Math.max(0, offset)}&limit=${limit}`,
    { referer: "https://music.163.com/", "cache-control": "no-cache" },
  );
  const list = Array.isArray(body?.playlists) ? body.playlists : [];
  return list.map((item) => ({
    platform: "wy",
    platformName: "网易云",
    id: String(item?.id || ""),
    name: String(item?.name || "").trim(),
    cover: normalizeCoverUrl(item?.coverImgUrl || item?.picUrl),
    creator: String(item?.creator?.nickname || item?.creator?.userName || "").trim(),
    playCount: communityNumber(item?.playCount ?? item?.subscribedCount),
    trackCount: communityNumber(item?.trackCount),
    description: String(item?.description || "").replace(/\s+/g, " ").trim().slice(0, 120),
  })).filter((item) => item.id && item.name);
}

/* QQ音乐：fcg_get_diss_by_tag 是歌单广场（sortId=5 按播放量），GBK 编码 */
async function fetchCommunityTx(limit, offset = 0) {
  const sin = Math.max(0, offset);
  const body = await fetchJsonGbk(
    `https://c.y.qq.com/splcloud/fcgi-bin/fcg_get_diss_by_tag.fcg?categoryId=10000000&sortId=5&sin=${sin}&ein=${sin + Math.max(1, limit)}&format=json`,
    { referer: "https://y.qq.com/", "cache-control": "no-cache" },
  );
  const list = Array.isArray(body?.data?.list) ? body.data.list : [];
  return list.slice(0, limit).map((item) => ({
    platform: "tx",
    platformName: "QQ音乐",
    id: String(item?.dissid || ""),
    name: String(item?.dissname || "").trim(),
    cover: normalizeCoverUrl(item?.imgurl),
    creator: String(item?.creator?.name || "").trim(),
    playCount: communityNumber(item?.listennum),
    trackCount: 0,
    description: String(item?.introduction || "").replace(/\s+/g, " ").trim().slice(0, 120),
  })).filter((item) => item.id && item.name);
}

/* 酷我：getRcmPlayList 是「推荐歌单」，order=hot 取最热。
   v15：这个接口不认 pn（换页返回同一批），只能靠旋转偏移造出「换一批」。 */
async function fetchCommunityKw(limit, offset = 0) {
  const body = await fetchJson(
    "https://www.kuwo.cn/api/pc/classify/playlist/getRcmPlayList?pn=1&rn=50&order=hot&httpsStatus=1",
    { referer: "https://www.kuwo.cn/", "cache-control": "no-cache" },
  );
  const list = Array.isArray(body?.data?.data) ? body.data.data : [];
  const start = list.length ? Math.max(0, offset) % list.length : 0;
  const rotated = [...list.slice(start), ...list.slice(0, start)];
  return rotated.slice(0, limit).map((item) => ({
    platform: "kw",
    platformName: "酷我",
    id: String(item?.id || ""),
    name: String(item?.name || "").trim(),
    cover: normalizeCoverUrl(item?.img),
    creator: String(item?.uname || "").trim(),
    playCount: communityNumber(item?.listencnt),
    trackCount: communityNumber(item?.total),
    description: String(item?.desc || item?.info || "").replace(/\s+/g, " ").trim().slice(0, 120),
  })).filter((item) => item.id && item.name);
}

/* 酷狗：m.kugou.com/plist 就是「精选集广场」，一页固定给 30 条。
   v22 · 每平台要 50 张：一页不够就连续抓两页拼起来，再按偏移旋转
   保证「换一批」真的换一批（接口可能忽略 page 参数）。 */
async function fetchCommunityKg(limit, offset = 0) {
  const perPage = 30;
  const firstPage = Math.floor(Math.max(0, offset) / perPage) + 1;
  const pages = limit > perPage ? [firstPage, firstPage + 1] : [firstPage];
  const settled = await Promise.allSettled(pages.map((page) =>
    fetchJson(`https://m.kugou.com/plist/index&json=true&page=${page}`, {
      referer: "https://m.kugou.com/", "cache-control": "no-cache",
    })));
  let list = [];
  for (const result of settled) {
    if (result.status !== "fulfilled") continue;
    const info = result.value?.plist?.list?.info;
    if (Array.isArray(info)) list = list.concat(info);
  }
  const start = list.length ? Math.max(0, offset) % perPage : 0;
  const rotated = [...list.slice(start), ...list.slice(0, start)];
  return rotated.slice(0, limit).map((item) => ({
    platform: "kg",
    platformName: "酷狗",
    id: String(item?.specialid || ""),
    name: String(item?.specialname || "").trim(),
    cover: normalizeCoverUrl(String(item?.imgurl || "").replace("{size}", "400")),
    creator: String(item?.username || "").trim(),
    playCount: communityNumber(item?.playcount),
    trackCount: communityNumber(item?.songcount),
    description: String(item?.intro || "").replace(/\s+/g, " ").trim().slice(0, 120),
  })).filter((item) => item.id && item.name);
}

const COMMUNITY_FETCHERS = { wy: fetchCommunityWy, tx: fetchCommunityTx, kw: fetchCommunityKw, kg: fetchCommunityKg };
/* v22：首页「发现音乐」每家平台默认铺 50 张用户自制歌单
   （酷狗单页 30 条，抓两页拼；酷我仍不进首页）。
   「换一批」用递增 batch 乘 perPlatform 当 offset。各家接口的
   offset/sin 超过 100 会开始返回空，所以只翻 0 / 50 两批。 */
const COMMUNITY_ORDER = ["wy", "tx", "kg"];
let communityBatch = 0;

async function communityPlaylists(force = false) {
  if (!force && communityCache.data && Date.now() - communityCache.at < COMMUNITY_TTL) return communityCache.data;
  if (communityCache.pending) return communityCache.pending;
  const perPlatform = 50;
  // 每平台最多翻 2 批（offset 上限 50），各家接口的 offset/sin 超过 100 会开始返回空
  const offset = force ? (communityBatch = (communityBatch + 1) % 2) * perPlatform : 0;
  communityCache.pending = (async () => {
    const settled = await Promise.allSettled(
      COMMUNITY_ORDER.map((platform) => COMMUNITY_FETCHERS[platform](perPlatform, offset)),
    );
    const groups = {};
    const playlists = [];
    settled.forEach((result, index) => {
      const platform = COMMUNITY_ORDER[index];
      const list = result.status === "fulfilled" ? result.value : [];
      groups[platform] = list.length;
      for (const item of list) {
        playlists.push({ ...item, key: `${item.platform}${COMMUNITY_KEY_SEP}${item.id}` });
      }
    });
    const data = {
      fetchedAt: Date.now(),
      batch: communityBatch,
      platforms: COMMUNITY_ORDER.map((platform) => ({
        platform,
        name: CHART_PLATFORM_LABELS[platform] || platform,
        count: groups[platform] || 0,
      })),
      playlists,
    };
    communityCache.data = data;
    communityCache.at = Date.now();
    return data;
  })().finally(() => { communityCache.pending = null; });
  return communityCache.pending;
}

/* 点开某张歌单时按平台各调各的详情接口，统一映射成标准歌曲形状。 */
async function communityPlaylistDetail(platform, id) {
  const cacheKey = `${platform}${COMMUNITY_KEY_SEP}${id}`;
  const cached = communityDetailCache.get(cacheKey);
  if (cached && Date.now() - cached.at < COMMUNITY_TTL) return cached.data;

  let name = "";
  let cover = "";
  let creator = "";
  let songs = [];

  if (platform === "wy") {
    const body = await fetchJson(
      `https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=1000&s=0`,
      { referer: "https://music.163.com/", "cache-control": "no-cache" },
    );
    const playlist = body?.playlist || body?.result;
    name = String(playlist?.name || "");
    cover = String(playlist?.coverImgUrl || "").replace(/^http:/, "https:");
    creator = String(playlist?.creator?.nickname || "");
    // 详情接口只内联前 10 首，其余在 trackIds 里，得按 id 批量补水
    const initialTracks = Array.isArray(playlist?.tracks) ? playlist.tracks : [];
    const trackIds = (Array.isArray(playlist?.trackIds) ? playlist.trackIds : [])
      .map((item) => String(item?.id ?? item ?? "")).filter(Boolean);
    const byId = new Map(initialTracks.map((item) => [String(item?.id || ""), item]).filter(([key]) => key));
    const missing = trackIds.filter((trackId) => !byId.has(trackId)).slice(0, 100);
    const chunks = [];
    for (let index = 0; index < missing.length; index += 100) chunks.push(missing.slice(index, index + 100));
    const hydrated = await Promise.allSettled(chunks.map((ids) => fetchWyPlaylistTrackChunk(ids)));
    for (const result of hydrated) {
      if (result.status !== "fulfilled") continue;
      for (const item of result.value) if (item?.id) byId.set(String(item.id), item);
    }
    const ordered = (trackIds.length ? trackIds : initialTracks.map((item) => String(item?.id || "")))
      .map((trackId) => byId.get(trackId)).filter(Boolean).slice(0, 100);
    songs = ordered.map(wyPlaylistSong).filter(Boolean);
  } else if (platform === "tx") {
    // QQ 的歌单详情要 POST 到 musicu，而且不需要 cookie
    const response = await fetch("https://u.y.qq.com/cgi-bin/musicu.fcg", {
      method: "POST",
      headers: { ...commonHeaders, referer: "https://y.qq.com/", "content-type": "application/json" },
      body: JSON.stringify({
        comm: { ct: 24, cv: 0 },
        req_1: {
          module: "music.srfDissInfo.aiDissInfo",
          method: "uniform_get_Dissinfo",
          param: { disstid: Number(id) || id, enc_host_uin: "", tag: 1, userinfo: 1, song_begin: 0, song_num: 100 },
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const body = await response.json();
    const data = body?.req_1?.data || {};
    name = String(data?.dirinfo?.title || "");
    // v11：QQ 详情返回的 picurl 也可能是 // 协议相对 / http，统一归一化并用列表封面兜底
    cover = normalizeCoverUrl(data?.dirinfo?.picurl || data?.dirinfo?.imgurl || "");
    creator = String(data?.dirinfo?.nick || data?.dirinfo?.hostname || "");
    songs = (Array.isArray(data?.songlist) ? data.songlist : []).map((item) => ({
      type: "music",
      id: String(item?.mid || item?.id || ""),
      title: String(item?.name || item?.title || ""),
      artist: artists(item?.singer),
      album: String(item?.album?.name || "QQ音乐"),
      duration: durationText(item?.interval),
      sourceKey: "tx",
      sourceName: "QQ音乐",
      coverUrl: item?.album?.mid
        ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${item.album.mid}.jpg?max_age=2592000`
        : "",
      rawInfo: { ...item, songmid: item?.mid, source: "tx" },
    })).filter((song) => song.id && song.title);
  } else if (platform === "kw") {
    const body = await fetchJson(
      `http://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(id)}&pn=0&rn=100&encode=utf8&keyset=pl2012&identity=kuwo&pcmp4=1&vipver=MUSIC_9.1.1.2_W2&newver=1`,
      { referer: "http://www.kuwo.cn/", "cache-control": "no-cache" },
    );
    name = String(body?.title || "");
    cover = kwCoverUrl(body?.pic);
    creator = String(body?.uname || "");
    songs = (Array.isArray(body?.musiclist) ? body.musiclist : []).map((item) => ({
      type: "music",
      id: String(item?.id || "").replace(/^MUSIC_/, ""),
      title: String(item?.name || ""),
      artist: String(item?.artist || "未知歌手"),
      album: String(item?.album || "酷我音乐"),
      duration: durationText(item?.duration),
      sourceKey: "kw",
      sourceName: "酷我音乐",
      coverUrl: kwCoverUrl(item?.albumpic || item?.musicPic),
      fallbackTitle: String(item?.name || ""),
      fallbackArtist: String(item?.artist || ""),
      rawInfo: { ...item, songmid: item?.id, source: "kw" },
    })).filter((song) => song.id && song.title);
  } else if (platform === "kg") {
    const [infoSettled, songsSettled] = await Promise.allSettled([
      fetchJson(`http://mobilecdn.kugou.com/api/v3/special/info?specialid=${encodeURIComponent(id)}&version=8000`, {
        referer: "https://m.kugou.com/", "cache-control": "no-cache",
      }),
      fetchJson(`http://mobilecdn.kugou.com/api/v3/special/song?specialid=${encodeURIComponent(id)}&page=1&pagesize=100&version=8000`, {
        referer: "https://m.kugou.com/", "cache-control": "no-cache",
      }),
    ]);
    const info = infoSettled.status === "fulfilled" ? infoSettled.value?.data : null;
    name = String(info?.specialname || "");
    cover = String(info?.imgurl || "").replace("{size}", "400").replace(/^http:/, "https:");
    creator = String(info?.nickname || "");
    const rawList = songsSettled.status === "fulfilled" && Array.isArray(songsSettled.value?.data?.info)
      ? songsSettled.value.data.info
      : [];
    songs = rawList.map((item) => {
      // 酷狗这接口只给「歌手 - 歌名」的 filename，标题要自己切
      const raw = String(item?.filename || "");
      const dash = raw.indexOf(" - ");
      const artistPart = dash > 0 ? raw.slice(0, dash) : "";
      const titlePart = dash > 0 ? raw.slice(dash + 3) : raw;
      return {
        type: "music",
        id: String(item?.audio_id || item?.hash || ""),
        title: String(item?.songname || titlePart || "").trim(),
        artist: String(item?.singername || artistPart || "未知歌手").trim(),
        album: String(item?.album_name || "酷狗音乐"),
        duration: durationText(item?.duration),
        sourceKey: "kg",
        sourceName: "酷狗音乐",
        coverUrl: String(item?.trans_param?.union_cover || item?.imgurl || "").replace("{size}", "400").replace(/^http:/, "https:"),
        rawInfo: { ...item, hash: item?.hash, songmid: item?.audio_id, source: "kg" },
      };
    }).filter((song) => song.id && song.title);
  } else {
    return null;
  }

  if (!songs.length && !name) return null;
  // 详情接口没有封面时，回退到列表里那张（QQ 最常见的破图就是这里空了）
  if (!cover) {
    const listed = (communityCache.data?.playlists || []).find((item) => item.key === cacheKey);
    cover = normalizeCoverUrl(listed?.cover || "");
  }
  const data = {
    key: cacheKey,
    platform,
    platformName: CHART_PLATFORM_LABELS[platform] || platform,
    id: String(id),
    name: name || "未命名歌单",
    cover: normalizeCoverUrl(cover),
    creator,
    count: songs.length,
    songs: songs.slice(0, 100),
  };
  if (communityDetailCache.size >= 120) communityDetailCache.delete(communityDetailCache.keys().next().value);
  communityDetailCache.set(cacheKey, { at: Date.now(), data });
  return data;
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
  // v15：老版本快照里只有十个榜，升级后新加的榜在缓存里是空的，
  // 卡片会整片「暂无」。这里比对一次榜单清单，缺哪个就重抓一次。
  const missing = chartSnapshotMissingDefinitions(autoPlayConfig());
  let usableSnapshot = chartSnapshot.mode === expectedMode ? chartSnapshot : emptyChartSnapshot();
  if (stale || missing) {
    const retryDue = !lastChartRefreshAttemptAt || Date.now() - lastChartRefreshAttemptAt >= config.chartRefreshIntervalMinutes * 60_000;
    if (chartSnapshot.mode === expectedMode && chartSnapshot.songs.length) {
      if (retryDue) void refreshChartPool(missing ? "chart-list-expanded" : "cache-expired");
    } else usableSnapshot = await refreshChartPool("empty-cache");
  }
  return usableSnapshot;
}

/* 当前配置启用的榜单里，有几个在快照里还没有任何一首歌 */
function chartSnapshotMissingDefinitions(config) {
  const definitions = activeChartDefinitions(config);
  if (!definitions.length) return 0;
  return definitions.filter((definition) => {
    const songs = chartSnapshot.sourceSongs?.[definition.key];
    return !Array.isArray(songs) || !songs.length;
  }).length;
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

/**
 * 从热榜里挑下一首候选（随机热门用）。
 * 单独拆出来是为了「下一首预取」：播放快结束时先挑好、提前下好，到点直接用。
 * @returns {Promise<null | {item: object, identity: string, level: string, bucket: string, chartVersion: number, mode: string}>}
 */
async function pickPopularItem() {
  const config = autoPlayConfig();
  const source = config.autoPlaySource;
  let snapshot;
  if (source === "hot") {
    snapshot = await ensureChartPool();
  } else {
    // 曲库来源（红心 / 自建歌单）：不走榜单接口，直接拿 host 库里的曲目
    snapshot = {
      version: 0,
      fetchedAt: Date.now(),
      mode: "library",
      sources: [],
      sourceSongs: {},
      newSongIds: new Set(),
      songs: autoPlayLibraryPool(source),
    };
  }
  const pool = snapshot.songs;
  autoPlayLog("popular-fetched", { fetched: pool.length, mode: snapshot.mode, source, chartVersion: snapshot.version, chartFetchedAt: snapshot.fetchedAt, sources: snapshot.sources });
  const blacklisted = new Set(db.prepare("SELECT song_key FROM song_blacklist").all().map((entry) => entry.song_key));
  const allowed = pool.filter((item) => !blacklisted.has(songKey(item)));
  const blacklistedFiltered = pool.length - allowed.length;
  const history = recentPlaybackHistory(config.historyMaxSize);
  // 只有热门榜单来源才参与「本轮榜单走完重置」；曲库来源不碰榜单轮次记录
  const currentChartPlayedSet = source === "hot" ? resetCompletedChartRound(allowed, config, blacklisted) : new Set();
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
    return null;
  }
  if (selection.degraded) autoPlayLog("fallback", { level: selection.level, attempts: selection.attempts });
  return {
    item: selection.selected,
    identity: selection.identity,
    level: selection.level,
    bucket: selection.bucket,
    chartVersion: snapshot.version,
    mode: snapshot.mode,
    source,
  };
}

async function startPopularIfIdle() {
  if (!autoPlayRuntimeEnabled() || popularLoading || playback.current || db.prepare("SELECT id FROM queue LIMIT 1").get()) return;
  popularLoading = true;
  try {
    const picked = await pickPopularItem();
    if (!picked) return;
    if (playback.current || db.prepare("SELECT id FROM queue LIMIT 1").get()) {
      autoPlayLog("selection-aborted", { reason: "用户点歌队列或当前播放已出现" });
      return;
    }
    // 正常选出来的这首就是「下一首」：队列空、预留的那份已经用掉了
    reservedAutoNext = null;
    const item = picked.item;
    playback = {
      current: {
        ...item,
        songKey: picked.identity,
        requesterId: "__popular__",
        requesterName: autoPlaySourceLabel(picked.source),
        autoPlaySource: picked.source,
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
      identity: picked.identity,
      title: item.title || "",
      artist: item.artist || "",
      source: item.sourceKey || "",
      level: picked.level,
      bucket: picked.bucket,
      chartVersion: picked.chartVersion,
      mode: picked.mode,
    });
    broadcast();
    schedulePrefetch(0);
  } catch (error) {
    autoPlayLog("selection-error", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    popularLoading = false;
  }
}

async function searchBilibili(query) {
  const response = await fetch(`https://search.bilibili.com/all?keyword=${encodeURIComponent(query)}`, {
    headers: { ...commonHeaders, ...(await biliHeaders()), referer: "https://www.bilibili.com/" },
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
  const headers = await biliHeaders({ referer: `https://www.bilibili.com/video/${bvid}`, origin: "https://www.bilibili.com" });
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
  if (!track) throw new Error("该 bilibili 内容没有可直接播放的音频，可能需要登录或受到版权限制");
  const urls = [track.baseUrl || track.base_url, ...(track.backupUrl || track.backup_url || [])]
    .map((value) => String(value || ""))
    .filter((value) => /^https:\/\//i.test(value));
  if (!urls.length) throw new Error("bilibili 没有返回有效音频地址");
  const resolved = {
    bvid,
    cid,
    urls,
    duration: Number(page?.duration || view?.data?.duration || 0),
    mimeType: String(track.mimeType || track.mime_type || "audio/mp4"),
    expiresAt: Date.now() + 4 * 60 * 1000,
  };
  biliAudioCache.set(bvid, resolved);
  return resolved;
}

async function proxyBilibiliAudio(request, response, bvid) {
  let resolved = await resolveBilibiliAudio(bvid);
  for (let refresh = 0; refresh < 2; refresh += 1) {
    for (const streamUrl of resolved.urls) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25_000);
      const headers = {
        ...commonHeaders,
        ...(await biliHeaders()),
        referer: `https://www.bilibili.com/video/${bvid}`,
        origin: "https://www.bilibili.com",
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
        "content-type": "audio/mp4",
        "accept-ranges": upstream.headers.get("accept-ranges") || "bytes",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      };
      for (const name of ["content-length", "content-range"]) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      response.writeHead(upstream.status, responseHeaders);
      const stream = Readable.fromWeb(upstream.body);
      response.on("close", () => stream.destroy());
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
    duration: durationText(item.dt ?? item.duration, true), sourceKey: "wy", sourceName: "网易云音乐", coverUrl: item.al?.picUrl || item.album?.picUrl || "",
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
  const body = await fetchJson(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(id)}&n=200&s=0`, { referer: "https://music.163.com/" });
  const playlist = body?.playlist || body?.result;
  const initialTracks = Array.isArray(playlist?.tracks) ? playlist.tracks : [];
  const trackIds = (Array.isArray(playlist?.trackIds) ? playlist.trackIds : [])
    .map((item) => String(item?.id ?? item ?? "")).filter(Boolean).slice(0, 200);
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
    : initialTracks.slice(0, 200);
  return {
    platform: "wy",
    name: playlist?.name || "网易云歌单",
    songs: tracks.slice(0, 200).map(wyPlaylistSong).filter(Boolean),
  };
}

async function importTxPlaylist(id) {
  const body = await fetchJson(`https://c.y.qq.com/qzone/fcg-bin/fcg_ucc_getcdinfo_byids_cp.fcg?type=1&json=1&utf8=1&onlysong=0&song_begin=0&song_num=200&disstid=${encodeURIComponent(id)}&format=json`, { referer: "https://y.qq.com/" });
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
          param: { disstid: Number(id) || id, enc_host_uin: "", tag: 1, userinfo: 1, song_begin: 0, song_num: 200 },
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
    songs: songList.slice(0, 200).flatMap((entry) => {
      const item = entry?.musicInfo || entry;
      const musicId = String(item?.songmid || item?.mid || item?.id || "");
      const title = item?.songname || item?.title || item?.name;
      if (!musicId || !title) return [];
      const albumMid = item?.albummid || item?.album?.mid || "";
      return [{
        type: "music", id: musicId, title, artist: artists(item.singer), album: item.albumname || item.album?.name || "QQ音乐",
        duration: durationText(item.interval), sourceKey: "tx", sourceName: "QQ音乐",
        coverUrl: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg?max_age=2592000` : "",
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
  const apiUrl = `https://nplserver.kuwo.cn/pl.svc?op=getlistinfo&pid=${encodeURIComponent(id)}&pn=0&rn=200&encode=utf-8&keyset=pl2012&identity=kuwo`;
  const pageUrl = new URL(`https://www.kuwo.cn/newh5/playlist/content?pid=${encodeURIComponent(id)}`);
  const [apiResult, pageResult] = await Promise.allSettled([
    fetchJson(apiUrl, { referer: "https://www.kuwo.cn/" }),
    officialText(pageUrl, "https://www.kuwo.cn/", 8_000_000),
  ]);
  const body = apiResult.status === "fulfilled" ? apiResult.value : {};
  const apiSongs = (body?.musiclist || []).slice(0, 200).flatMap((item) => {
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
  const htmlSongs = [...html.matchAll(/<li\b[^>]*class=["'][^"']*singBox[^"']*["'][^>]*>[\s\S]*?<\/li>/gi)].slice(0, 200).flatMap((match) => {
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
      fallbackTitle: title, fallbackArtist: artist || "未知歌手",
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
  return { platform: "kg", name: best.name || "酷狗音乐歌单", coverUrl: best.coverUrl, songs: best.songs.slice(0, 200) };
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
    songs: songs.slice(0, 200).flatMap((item) => {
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
  const headers = await biliHeaders({ referer, origin: "https://space.bilibili.com" });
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
  const songs = entries.slice(0, 200).map(biliPlaylistItem).filter(Boolean);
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
const coverHostSuffixes = [
  "gtimg.cn",
  "music.126.net",
  "126.net",
  "kuwo.cn",
  "kugou.com",
  "kgimg.com",
  "migu.cn",
  "hdslb.com",
  "biliimg.com",
  "qpic.cn",
  "douyinpic.com",
  "byteimg.com",
  "pstatp.com",
  "y.qq.com",          // QQ 歌单广场 imgurl 常在 qpic.y.qq.com，之前不在白名单导致破图
  "qq.com",
  "music.163.com",
  "biliapi.com",
];
const coverCache = new Map();
const lyricsCache = new Map();
function clearLyricsCache() { lyricsCache.clear(); }
const COVER_MAX_BYTES = 2_500_000;

function allowedCoverHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return coverHostSuffixes.some((suffix) => host === suffix || host.endsWith(`.${suffix}`));
}

// 网易云封面原图动辄 3~6MB（4000px），电视端拉这一张能把整屏卡住；
// 它的 CDN 支持 ?param=WxH 直接出缩略图。原来按 600 出，电视/影院大屏一拉就糊，
// 提到 1000x1000（约 200~400KB，仍在 COVER_MAX_BYTES 内），唱片和虚化底图都更清楚。
function shrinkCoverUrl(target) {
  if (!/(^|\.)music\.126\.net$/i.test(target.hostname)) return target;
  if (target.searchParams.has("param")) return target;
  const next = new URL(target.toString());
  next.searchParams.set("param", "1000y1000");
  return next;
}

function coverReferer(hostname) {
  if (hostname.includes("hdslb") || hostname.includes("biliimg")) return "https://www.bilibili.com/";
  if (hostname.endsWith("music.126.net")) return "https://music.163.com/";
  if (hostname.includes("kuwo")) return "https://www.kuwo.cn/";
  if (hostname.includes("kugou") || hostname.includes("kgimg")) return "https://www.kugou.com/";
  if (hostname.includes("migu")) return "https://music.migu.cn/";
  if (hostname.includes("gtimg") || hostname.includes("qpic")) return "https://y.qq.com/";
  return commonHeaders.referer;
}

async function coverFor(rawUrl) {
  const target = new URL(String(rawUrl || ""));
  if (target.protocol !== "https:" || !allowedCoverHost(target.hostname)) throw new Error("封面地址不在兼容列表中");
  let current = shrinkCoverUrl(target);
  for (let hop = 0; hop < 4; hop += 1) {
    const key = current.toString();
    const cached = coverCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached;
    const upstream = await fetch(current, {
      redirect: "manual",
      headers: { ...commonHeaders, referer: coverReferer(current.hostname) },
      signal: AbortSignal.timeout(8_000),
    });
    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get("location");
      if (!location) throw new Error("封面服务跳转失败");
      current = shrinkCoverUrl(new URL(location, current));
      if (current.protocol !== "https:" || !allowedCoverHost(current.hostname)) throw new Error("封面地址跳转到了不受支持的主机");
      continue;
    }
    if (!upstream.ok) throw new Error(`封面服务返回 ${upstream.status}`);
    const declared = String(upstream.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    if (!declared.startsWith("image/")) throw new Error("封面响应不是图片");
    const contentType = declared === "image/jpg" ? "image/jpeg" : declared;
    const buffer = Buffer.from(await upstream.arrayBuffer());
    if (!buffer.length) throw new Error("封面文件为空");
    if (buffer.length > COVER_MAX_BYTES) throw new Error("封面文件过大");
    const entry = { buffer, contentType, expiresAt: Date.now() + 7 * 24 * 60 * 60 * 1000 };
    if (coverCache.size >= 200) coverCache.delete(coverCache.keys().next().value);
    coverCache.set(key, entry);
    return entry;
  }
  throw new Error("封面服务跳转次数过多");
}

// 酷我封面有三种写法：完整 URL、`star/albumcover/120/xx/xx/id.jpg`、
// 带尺寸前缀的 `120/xx/xx/id.jpg`。已经带尺寸前缀时再拼一层会直接 404。
// 默认尺寸从 300 提到 800：300 在大屏上明显发糊，800 大约 90KB，清晰又不超 COVER_MAX_BYTES。
function kwCoverUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value.replace(/^http:/, "https:");
  if (value.startsWith("//")) return `https:${value}`;
  const path = value
    .replace(/^\/+/, "")
    .replace(/^star\/albumcover\//, "")
    .replace(/^\d{2,4}\//, "");
  if (!path) return "";
  return `https://img1.kuwo.cn/star/albumcover/800/${path}`;
}

// 网易云搜索/榜单接口常常只给专辑 id 不给 picUrl，按歌曲 id 补一次详情
const coverBySongCache = new Map();

async function wyCoverFromDetail(id) {
  const body = await fetchJson(`https://music.163.com/api/song/detail?ids=[${encodeURIComponent(id)}]`, { referer: "https://music.163.com/" });
  const song = body?.songs?.[0];
  const pic = song?.al?.picUrl || song?.album?.picUrl || "";
  return pic ? String(pic).replace(/^http:/, "https:") : "";
}

async function coverUrlForSong(source, id) {
  const key = `${source}:${id}`;
  const cached = coverBySongCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.url;
  let found = "";
  if (source === "wy") {
    try { found = await wyCoverFromDetail(id); } catch {}
  }
  // 查不到也缓存一阵，避免坏 id 被打成无限重试
  const entry = { url: found, expiresAt: Date.now() + (found ? 7 * 24 * 60 * 60 * 1000 : 10 * 60 * 1000) };
  if (coverBySongCache.size >= 400) coverBySongCache.delete(coverBySongCache.keys().next().value);
  coverBySongCache.set(key, entry);
  return found;
}

// 某一平台（尤其酷我榜单/歌单）经常拿不到封面：按「歌名 + 歌手」去网易云、QQ 反查一张。
// 走 /api/cover 时只认白名单 host，这里产出的地址都是网易/QQ 官方 CDN，安全可走。
const crossCoverCache = new Map();
async function crossSourceCover(title, artist) {
  const cleanTitle = String(title || "").trim();
  const cleanArtist = String(artist || "").trim();
  if (!cleanTitle) return "";
  const key = `${cleanTitle}__${cleanArtist}`;
  const cached = crossCoverCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.url;
  let found = "";
  // 1) 网易云：cloudsearch 的歌曲结果专辑封面在 al.picUrl（注意字段名是 al 不是 album）
  if (!found) {
    try {
      const body = await fetchJson(`https://music.163.com/api/cloudsearch/pc?type=1&limit=10&s=${encodeURIComponent(cleanTitle)}`, { referer: "https://music.163.com/" });
      const songs = body?.result?.songs || [];
      const pick = songs.find((song) => {
        const name = String(song?.name || "").toLowerCase();
        const want = cleanTitle.toLowerCase();
        const singers = Array.isArray(song?.artists) ? song.artists.map((a) => String(a?.name || "")).join(" ") : String(song?.artist || "");
        const hitName = name.includes(want) || want.includes(name);
        const hitArtist = !cleanArtist || singers.toLowerCase().includes(cleanArtist.toLowerCase());
        return hitName && hitArtist;
      }) || songs[0];
      const pic = pick?.al?.picUrl || pick?.album?.picUrl || pick?.al?.blurPicUrl || pick?.album?.blurPicUrl || "";
      if (pic) found = String(pic).replace(/^http:/, "https:");
    } catch {}
  }
  // 2) QQ：client_search_cp 的 song.list 带 albummid（拼 T002RxxxM000 出图）；
  // 部分网络环境下该接口只回 0 条，再退一步试 web json 接口。
  if (!found) {
    try {
      const body = await fetchJson(`https://c.y.qq.com/soso/fcgi-bin/client_search_cp?p=1&n=10&w=${encodeURIComponent(cleanTitle)}&format=json`, { referer: "https://y.qq.com/" });
      const list = body?.song?.list || [];
      const pick = list.find((song) => {
        const name = String(song?.songname || song?.title || "").toLowerCase();
        const want = cleanTitle.toLowerCase();
        const hitName = name.includes(want) || want.includes(name);
        const hitArtist = !cleanArtist || String(song?.singer || "").toLowerCase().includes(cleanArtist.toLowerCase());
        return hitName && hitArtist;
      }) || list[0];
      const mid = pick?.albummid || pick?.album?.mid || "";
      if (mid) found = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${mid}.jpg?max_age=2592000`;
    } catch {}
  }
  if (!found) {
    try {
      const body = await fetchJson(`https://u.y.qq.com/cgi-bin/musicu.fcg?format=json&platform=yqq.json&search_type=1&query=${encodeURIComponent(cleanTitle)}&num_per_page=10&page_no=1`, { referer: "https://y.qq.com/" });
      const list = body?.data?.song?.list || [];
      const pick = list.find((song) => {
        const name = String(song?.name || song?.title || "").toLowerCase();
        const want = cleanTitle.toLowerCase();
        const hitName = name.includes(want) || want.includes(name);
        const hitArtist = !cleanArtist || String(song?.singer || song?.singerlist?.map((s) => s?.name).join(" ") || "").toLowerCase().includes(cleanArtist.toLowerCase());
        return hitName && hitArtist;
      }) || list[0];
      const mid = pick?.album?.mid || pick?.albummid || "";
      if (mid) found = `https://y.gtimg.cn/music/photo_new/T002R500x500M000${mid}.jpg?max_age=2592000`;
    } catch {}
  }
  const entry = { url: found, expiresAt: Date.now() + (found ? 7 * 24 * 60 * 60 * 1000 : 30 * 60 * 1000) };
  if (crossCoverCache.size >= 200) crossCoverCache.delete(crossCoverCache.keys().next().value);
  crossCoverCache.set(key, entry);
  return found;
}

function decodeHtml(value) {
  return String(value || "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"');
}

// QQ 的歌词接口偶尔无视 nobase64，仍丢回一坨 base64；解出来带时间戳才认
function decodeLyricPayload(value) {
  const text = decodeHtml(String(value || "").trim());
  if (!text) return "";
  if (!text.includes("[") && /^[A-Za-z0-9+/=\r\n]{40,}$/.test(text)) {
    try {
      const decoded = Buffer.from(text, "base64").toString("utf8");
      if (decoded.includes("[")) return decoded;
    } catch {
      // 解不开就按原文返回
    }
  }
  return text;
}

// 判断一段歌词是不是外语（拉丁字母 / 假名 / 谚文为主，汉字只占少数）
function looksForeign(text) {
  const plain = String(text || "").replace(/\[[^\]]+\]/g, "");
  const cjk = (plain.match(/[\u4e00-\u9fff]/g) || []).length;
  const foreign = (plain.match(/[A-Za-z\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
  return foreign > 20 && foreign > cjk * 1.5;
}

// 网易 eapi：逐字轨（yrc）只对登录态开放，用客户端同款 AES-ECB 参数加密请求。
// 算法来自 NeteaseCloudMusicApi：md5 摘要拼进报文、e82ckenh8dichen8 做 AES-ECB、hex 输出。
const NETEASE_EAPI_KEY = "e82ckenh8dichen8";

// eapi 通用请求：网易客户端同款 AES-ECB 加密。
// 注意加密用的 uri 是 /api/... 前缀，实际 POST 地址是 /eapi/...。
// 返回 { json, setCookies }——扫码登录时 cookie 在响应头 Set-Cookie 里。
async function neteaseEapi(apiPath, data, cookieValue = "") {
  const uri = `/api/${apiPath}`;
  const text = JSON.stringify(data);
  const digest = crypto.createHash("md5").update(`nobody${uri}use${text}md5forencrypt`).digest("hex");
  const payload = `${uri}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  const cipher = crypto.createCipheriv("aes-128-ecb", Buffer.from(NETEASE_EAPI_KEY), Buffer.alloc(0));
  const params = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]).toString("hex").toUpperCase();
  // 用户可能粘整段 Cookie 也可能只粘 MUSIC_U 的值，都兼容
  const musicU = /(?:^|;\s*)MUSIC_U=([^;]+)/.exec(cookieValue)?.[1] || cookieValue.trim();
  const response = await fetch(`https://interfacepc.music.163.com/eapi/${apiPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: "https://music.163.com/",
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      Cookie: `os=pc; appver=8.9.75; versioncode=140; osver=Microsoft-Windows-10; channel=netease; resolution=1920x1080${musicU ? `; MUSIC_U=${encodeURIComponent(musicU)}` : ""}`,
    },
    body: `params=${params}`,
  });
  if (!response.ok) throw new Error(`eapi HTTP ${response.status}`);
  const json = await response.json();
  return { json, setCookies: response.headers.getSetCookie ? response.headers.getSetCookie() : [] };
}

async function neteaseEapiLyric(id, cookieValue) {
  const { json } = await neteaseEapi("song/lyric/v1", {
    id: String(id),
    cp: false,
    tv: 0,
    lv: 0,
    rv: 0,
    kv: 0,
    yv: 1,   // 逐字歌词轨
    ytv: 1,  // 逐字译文轨
    yrv: 0,
    header: {
      osver: "Microsoft-Windows-10%20Professional",
      os: "pc",
      appver: "8.9.75",
      versioncode: "140",
      resolution: "1920x1080",
      channel: "netease",
      requestId: "0",
    },
    e_r: false, // 明文响应，省一次解密
  }, cookieValue);
  if (json?.code !== 200) throw new Error(`eapi code ${json?.code}`);
  return json;
}

// 扫码登录第 1 步：拿 unikey（二维码里的 codekey）
async function neteaseQrKey() {
  const { json } = await neteaseEapi("login/qrcode/unikey", { type: 3 });
  if (json?.code !== 200 || !json.unikey) throw new Error(`unikey code ${json?.code}`);
  return json.unikey;
}

// 扫码登录第 2 步：轮询确认。801=待扫码 802=已扫码待确认 803=成功（Set-Cookie 带 MUSIC_U）800=过期
async function neteaseQrCheck(key) {
  const { json, setCookies } = await neteaseEapi("login/qrcode/client/login", { key: String(key), type: 3 });
  const code = Number(json?.code);
  let musicU = "";
  let cookieString = "";
  for (const raw of setCookies) {
    cookieString += (cookieString ? "; " : "") + raw.split(";")[0];
    const match = /MUSIC_U=([^;\s]+)/.exec(raw);
    if (match && match[1] && match[1] !== "DELETE") musicU = match[1];
  }
  // 网易有时把登录 cookie 放在响应体而不是 Set-Cookie 头
  if (!musicU && typeof json?.cookie === "string") {
    const match = /MUSIC_U=([^;\s]+)/.exec(json.cookie);
    if (match) musicU = match[1];
    if (!cookieString && json.cookie) cookieString = json.cookie;
  }
  return { code, message: json?.message || "", nickname: json?.nickname || "", musicU, cookieString };
}

// 用 MUSIC_U 查当前登录账号信息（登录状态展示用）
async function neteaseAccountInfo(cookieValue) {
  const { json } = await neteaseEapi("w/nuser/account/get", {}, cookieValue);
  if (json?.code !== 200 || !json?.profile) return null;
  return {
    nickname: json.profile.nickname || "",
    userId: json.profile.userId || 0,
    avatarUrl: json.profile.avatarUrl || "",
    vipType: json.profile.vipType || 0,
  };
}

// v1 接口未登录时 lrc 可能是 JSON 行格式（{"t":ms,"c":[{tx}]}}）：
// 没有逐字时间但行级时间是准的、行内已分词，转成标准 LRC 给前端
function jsonLineLyricToLrc(text) {
  const out = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    if (!/^\s*\{\s*"t"\s*:/.test(line)) {
      if (line.trim()) out.push(line);
      continue;
    }
    try {
      const obj = JSON.parse(line);
      const ms = Number(obj.t) || 0;
      const stamp = `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${((ms % 60000) / 1000).toFixed(3).padStart(6, "0")}`;
      out.push(`[${stamp}]${(obj.c || []).map((c) => c.tx || "").join("")}`);
    } catch {
      // 坏行直接丢
    }
  }
  return out.join("\n");
}

// 译文轨常见「只有时间戳没有文本」的坏数据（v1 接口未登录时 tlyric 就是这样），直接当空处理
function looksLikeEmptyLines(text) {
  return !String(text || "").replace(/\[[^\]]+\]|\(\d+,\d+,\d+\)/g, "").trim();
}

// 网易歌词统一走这里：
// 1) 后台配了「网易 Cookie」（MUSIC_U）→ eapi 拉 yrc 逐字轨（真逐字）
// 2) 拿不到逐字 → AMLL TTML DB 补逐字（社区维护的网易 yrc 镜像，覆盖热门歌）
// 3) 还是没有 → 明文 v1 接口拿行级（未登录时 lrc 可能是 JSON 行格式，转回 LRC）
// 4) v1 挂了 → 旧接口兜底
async function neteaseLyricApi(id) {
  const cookieValue = setting("netease_cookie", "");
  let rowLevel = null;

  if (cookieValue.trim()) {
    try {
      const body = await neteaseEapiLyric(id, cookieValue);
      const yrc = body?.yrc?.lyric || "";
      if (yrc) {
        const tlyric = looksLikeEmptyLines(body?.tlyric?.lyric) ? "" : body.tlyric.lyric;
        const ytlrc = looksLikeEmptyLines(body?.ytlrc?.lyric) ? "" : body.ytlrc.lyric;
        return {
          lyric: jsonLineLyricToLrc(body?.lrc?.lyric || ""),
          tlyric,
          yrc,
          ytlrc,
        };
      }
      // 有 cookie 但这首歌没有逐字轨：先记下行级数据，等 AMLL 那一轮再合
      rowLevel = {
        lyric: jsonLineLyricToLrc(body?.lrc?.lyric || ""),
        tlyric: looksLikeEmptyLines(body?.tlyric?.lyric) ? "" : body.tlyric?.lyric || "",
        ytlrc: looksLikeEmptyLines(body?.ytlrc?.lyric) ? "" : body.ytlrc?.lyric || "",
      };
    } catch {
      // eapi 失败退明文接口，别让整条歌词链路挂掉
    }
  }

  // 网易官方接口已不再下发 yrc（2026 起实测所有端点/参数都只回 lrc+klyric+tlyric），
  // 逐字轨改从 AMLL TTML DB 取
  const amllYrc = await amllYrcFor(id);
  if (amllYrc) {
    if (!rowLevel) rowLevel = await plainRowLevelLyric(id);
    if (rowLevel) {
      return {
        lyric: rowLevel.lyric,
        tlyric: rowLevel.tlyric,
        yrc: amllYrc,
        ytlrc: rowLevel.ytlrc,
      };
    }
  }

  if (rowLevel && rowLevel.lyric) {
    return { lyric: rowLevel.lyric, tlyric: rowLevel.tlyric, yrc: "", ytlrc: rowLevel.ytlrc };
  }
  return plainRowLevelLyric(id, true);
}

/* AMLL TTML DB：社区维护的逐字歌词库，按网易歌曲 id 直接取 .yrc。
   网易自己已经不发了，这是目前最稳的逐字来源。多镜像按延迟排序试，
   单次超时压到 4 秒，拿不到就当没有，绝不让它拖慢整首歌词的返回。 */
const AMLL_MIRRORS = [
  "https://fastly.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics",
  "https://cdn.jsdelivr.net/gh/amll-dev/amll-ttml-db@main/ncm-lyrics",
  "https://raw.githubusercontent.com/amll-dev/amll-ttml-db/refs/heads/main/ncm-lyrics",
];
// 命中的镜像排到最前，后面同库的请求少绕一圈
let amllPreferredMirror = 0;
// 404 的歌不必每次都重试（重启即失效，够用了）
const amllMissCache = new Set();

async function amllYrcFor(id) {
  const songId = String(id || "").trim();
  if (!/^\d{1,12}$/.test(songId)) return "";
  if (amllMissCache.has(songId)) return "";
  for (let attempt = 0; attempt < AMLL_MIRRORS.length; attempt += 1) {
    const index = (amllPreferredMirror + attempt) % AMLL_MIRRORS.length;
    try {
      const response = await fetch(`${AMLL_MIRRORS[index]}/${songId}.yrc`, { signal: AbortSignal.timeout(4000) });
      if (response.status === 404) {
        // 这个镜像明确说没有：不必再试别的镜像
        amllMissCache.add(songId);
        return "";
      }
      if (!response.ok) continue;
      const text = (await response.text()).trim();
      // 基本校验：得有条目头 [ms,ms]，否则当脏数据丢掉
      if (!text || !/^\[\d+,\d+\]/m.test(text)) continue;
      amllPreferredMirror = index;
      return text;
    } catch {
      // 超时 / DNS / 网络不通：换下一个镜像
    }
  }
  return "";
}

// 明文接口拿行级歌词（含译文），AMLL 命中逐字轨时用它补文本与译文
async function plainRowLevelLyric(id, withLegacyFallback = false) {
  try {
    const body = await fetchJson(`https://music.163.com/api/song/lyric/v1?id=${encodeURIComponent(id)}&cv=0&lv=1&kv=1&tv=-1`, { referer: "https://music.163.com/" });
    if (body && (body.lrc || body.yrc)) {
      return {
        lyric: jsonLineLyricToLrc(body?.lrc?.lyric || ""),
        tlyric: looksLikeEmptyLines(body?.tlyric?.lyric) ? "" : body?.tlyric?.lyric || "",
        yrc: body?.yrc?.lyric || "",
        ytlrc: looksLikeEmptyLines(body?.ytlrc?.lyric) ? "" : body?.ytlrc?.lyric || "",
      };
    }
  } catch {
    // v1 失败就退旧接口
  }
  if (!withLegacyFallback) return null;
  const body = await fetchJson(`https://music.163.com/api/song/lyric?id=${encodeURIComponent(id)}&lv=1&kv=1&tv=-1`, { referer: "https://music.163.com/" });
  return {
    lyric: body?.lrc?.lyric || "",
    tlyric: body?.tlyric?.lyric || "",
    yrc: "",
    ytlrc: "",
  };
}

// QQ 的歌词接口在未登录时不给译文轨（trans 恒为空）。外语歌改去网易要**整份**歌词——
// 只借译文轨不行：两边断句不同（同一句一边拆两行），时间轴对不上会串行。
async function neteaseLyrics(title, artist, duration) {
  const keyword = `${title || ""} ${artist || ""}`.trim();
  if (!keyword) return null;
  const normalize = (value) => String(value || "").toLowerCase().replace(/[\s\-_()（）[\]【】]/g, "");
  const search = await fetchJson(`https://music.163.com/api/search/get/web?csrf_token=&s=${encodeURIComponent(keyword)}&type=1&limit=8`, { referer: "https://music.163.com/" });
  for (const song of search?.result?.songs || []) {
    if (!song?.id || normalize(song.name) !== normalize(title)) continue;
    // 时长差超过 5 秒多半是另一个版本（Live / Remix），歌词踩不上音频
    const seconds = Number(song.duration) / 1000;
    if (duration > 0 && seconds > 0 && Math.abs(seconds - duration) > 5) continue;
    const body = await neteaseLyricApi(song.id);
    const lyric = body.lyric;
    const tlyric = body.tlyric;
    // 有些歌只给空占位行，去掉时间戳后还得有实际内容才算数
    if (lyric && tlyric.replace(/\[[^\]]+\]/g, "").trim().length > 20) return body;
  }
  return null;
}

/* ---------------- r79 · 歌词搜索：列出各平台候选，由用户挑一份 ----------------
   以前「找一下歌词」直接拿跨源搜到的第一份词顶上去，搜错版本（Live / 伴奏 / 同名不同歌）
   用户只能将错就错。r79 起改成「先展示搜索结果，用户点了才用」：
   拿「歌名 + 歌手」搜其余平台 → 按 歌名相似度 + 歌手是否对得上 + 时长差 + 版本词
   打分排序 → 逐条取歌词，只留真有词的 → 带上首句预览返回。
   选中的那份存 custom_lyrics（kind=search），和上传的歌词一样优先级最高，随时能删。
   打分 / 预览 / 版本词等纯函数在 ./lyric-search.mjs（有独立单测）。 */

async function searchLyricCandidates(item) {
  const title = String(item?.title || "").trim();
  if (!title || item?.type !== "music") return { query: "", results: [] };
  const artist = String(item?.artist || "").trim();
  const keyword = artist ? `${title} ${artist}` : title;
  const ownSource = String(item?.sourceKey || "");
  const sourceKeys = Object.keys(musicSearchers).filter((key) => key !== ownSource);
  const settled = await Promise.allSettled(sourceKeys.map((key) => musicSearchers[key](keyword, 8)));
  const candidates = [];
  settled.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    for (const candidate of result.value || []) {
      const scored = scoreLyricCandidate(item, candidate);
      if (!scored || scored.score < 55) continue;
      candidates.push({ candidate, scored, sourceKey: sourceKeys[index] });
    }
  });
  candidates.sort((a, b) => b.scored.score - a.scored.score);
  // 同一平台里歌名/歌手/时长都一样的重复条目只留分最高的那条
  const seen = new Set();
  const picked = [];
  for (const entry of candidates) {
    const dedupeKey = `${entry.sourceKey}|${lyricMatchKey(entry.candidate.title)}|${lyricMatchKey(entry.candidate.artist)}|${entry.scored.candSeconds}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    picked.push(entry);
    if (picked.length >= 12) break;
  }
  // 逐条取歌词（lyricsFor 会缓存到候选自己的 key 上；crossSearch:false 防递归）
  const results = await Promise.all(picked.map(async (entry) => {
    const { candidate, scored, sourceKey } = entry;
    let lyrics = { lyric: "", tlyric: "", yrc: "", ytlrc: "" };
    try {
      lyrics = await lyricsFor(candidate, { crossSearch: false });
    } catch {
      // 单个候选取词失败就当这条没词
    }
    const lyric = String(lyrics?.lyric || "");
    if (!lyricHasContent(lyric)) return null;
    return {
      sourceKey,
      sourceName: candidate.sourceName || LYRIC_SOURCE_LABELS[sourceKey] || sourceKey,
      id: String(candidate.id || ""),
      title: String(candidate.title || ""),
      artist: String(candidate.artist || ""),
      album: String(candidate.album || ""),
      duration: String(candidate.duration || ""),
      durationSeconds: scored.candSeconds,
      durationDiff: scored.durationDiff,
      score: scored.score,
      sameTitle: scored.sameTitle,
      artistMatched: scored.artistMatched,
      differentVersion: scored.differentVersion,
      preview: lyricPreviewText(lyric),
      lyric: lyric.slice(0, 200_000),
      tlyric: String(lyrics?.tlyric || "").slice(0, 100_000),
      yrc: String(lyrics?.yrc || "").slice(0, 300_000),
      ytlrc: String(lyrics?.ytlrc || "").slice(0, 200_000),
    };
  }));
  return { query: keyword, results: results.filter(Boolean) };
}

/* ---------------- QQ QRC / 酷狗 KRC 逐字歌词 ----------------
   QQ 的 musicu GetPlayLyricInfo（qrc=1）回加密 QRC 逐字轨，解出来转成 YRC 给前端；
   接口失败、没逐字或解不开时回退旧接口。酷狗同理先试 fmt=krc，再退 fmt=lrc。 */
const QRC_HEADERS = { "content-type": "application/json", referer: "https://y.qq.com/", origin: "https://y.qq.com" };
const KG_LYRIC_HEADERS = {
  "KG-RC": "1",
  "KG-THash": "expand_search_manager.cpp:852736169:451",
};

// QRC 文本（<QrcInfos> 包装或裸 `[起点,时长]…`）→ { lines, lrc, yrc }；普通 LRC 返回 null
function qrcFieldToLyrics(decoded) {
  const text = String(decoded || "").trim();
  if (!text) return null;
  if (text.startsWith("<") || /^\[\d+,\d+\]/m.test(text)) {
    const conv = qrcTextToYrc(text);
    if (conv) return conv;
  }
  return null;
}

async function txWordLyrics(songMid) {
  const mid = String(songMid || "").trim();
  if (!mid) return null;
  const param = {
    lrc_t: 0, qrc: 1, qrc_t: 0, roma: 1, roma_t: 0, trans: 1, trans_t: 0,
    needSingingAnnotations: false, type: 0,
  };
  if (/^\d+$/.test(mid)) param.songID = Number(mid);
  else { param.songMID = mid; param.songMid = mid; }
  const payload = {
    comm: { ct: "24", cv: "0", v: "0" },
    req_0: { module: "music.musichallSong.PlayLyricInfo", method: "GetPlayLyricInfo", param },
  };
  let data;
  try {
    const response = await fetch("https://u.y.qq.com/cgi-bin/musicu.fcg", {
      method: "POST",
      headers: { ...commonHeaders, ...QRC_HEADERS },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const text = await response.text();
    if (Buffer.byteLength(text) > 8_000_000) return null;
    data = JSON.parse(text)?.req_0?.data;
  } catch {
    return null;
  }
  if (!data) return null;
  const lyricText = decodeLyricField(data.lyric);
  const main = qrcFieldToLyrics(lyricText);
  const transText = decodeLyricField(data.trans);
  const trans = qrcFieldToLyrics(transText);
  const result = { lrc: "", yrc: "", tlyric: "", ytlrc: "" };
  if (main) {
    result.lrc = main.lrc;
    result.yrc = main.yrc;
  } else if (/\[\d{1,3}:\d{1,2}/.test(lyricText)) {
    // 接口只回了普通 LRC
    result.lrc = lyricText;
  }
  if (trans) {
    result.tlyric = trans.lrc;
    result.ytlrc = trans.yrc;
  } else if (/\[\d{1,3}:\d{1,2}/.test(transText)) {
    result.tlyric = transText;
  }
  if (!result.yrc && !result.lrc) return null;
  return result;
}

async function kgWordLyrics(candidate) {
  if (!candidate?.id || !candidate?.accesskey) return null;
  try {
    const download = await fetchJson(`https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=krc&charset=utf8`, KG_LYRIC_HEADERS);
    if (!download?.content) return null;
    const text = krcDecrypt(download.content);
    return text ? krcTextToYrc(text) : null;
  } catch {
    return null;
  }
}

async function lyricsFor(item, options = {}) {
  if (!item || item.type !== "music") return { lyric: "", tlyric: "" };
  const key = songKey(item);
  // forceSearch（「找一下歌词」按钮）：上次空结果的缓存不作数，重新抓一遍再试跨源
  if (!options.forceSearch && lyricsCache.has(key)) return lyricsCache.get(key);
  // 用户手动上传 / 搜索结果里挑的自定义歌词优先级最高：存过就用它，不再去各音源抓，
  // 「找一下歌词」也不能把它顶掉；删掉（DELETE /api/lyrics/custom）后回到音源自带的词。
  const custom = db.prepare("SELECT lyric, tlyric, yrc, ytlrc, uploader, kind, origin, updated_at FROM custom_lyrics WHERE song_key = ?").get(key);
  if (custom) {
    const result = {
      lyric: custom.lyric || "",
      tlyric: custom.tlyric || "",
      yrc: custom.yrc || "",
      ytlrc: custom.ytlrc || "",
      custom: true,
      customKind: custom.kind || "upload",
      customOrigin: custom.origin || "",
      customUploader: custom.uploader || "",
      customUpdatedAt: Number(custom.updated_at) || 0,
    };
    if (lyricsCache.size >= 300) lyricsCache.delete(lyricsCache.keys().next().value);
    lyricsCache.set(key, result);
    return result;
  }
  const source = String(item.sourceKey || "");
  const id = String(item.id || "");
  const raw = item.rawInfo || {};
  let lyric = "";
  let tlyric = "";
  let yrc = "";
  let ytlrc = "";
  if (source === "wy") {
    const body = await neteaseLyricApi(id);
    lyric = body.lyric;
    // tv=-1 才会带上译文轨，外语歌基本都有
    tlyric = body.tlyric;
    // yrc / ytlrc 是网易的逐字轨（含逐字译文），没有就是空串，前端按行级渲染
    yrc = body.yrc;
    ytlrc = body.ytlrc;
  } else if (source === "tx") {
    const word = await txWordLyrics(id);
    if (word) {
      lyric = word.lrc;
      yrc = word.yrc;
      tlyric = word.tlyric;
      ytlrc = word.ytlrc;
    } else {
      const body = await fetchJson(`https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=${encodeURIComponent(id)}&format=json&nobase64=1`, { referer: "https://y.qq.com/" });
      lyric = decodeLyricPayload(body?.lyric);
      tlyric = decodeLyricPayload(body?.trans);
    }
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
    const search = await fetchJson(`https://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(item.title)}&hash=${encodeURIComponent(hash)}&timelength=${Math.round(duration)}&lrctxt=1`, KG_LYRIC_HEADERS);
    const candidate = search?.candidates?.[0];
    if (candidate) {
      const word = await kgWordLyrics(candidate);
      if (word) {
        lyric = word.lrc;
        yrc = word.yrc;
      } else {
        const download = await fetchJson(`https://lyrics.kugou.com/download?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}&accesskey=${encodeURIComponent(candidate.accesskey)}&fmt=lrc&charset=utf8`, KG_LYRIC_HEADERS);
        if (download?.content) lyric = Buffer.from(download.content, "base64").toString("utf8");
      }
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
  // 没有自带译文轨、原文又是外语：整份换成网易的歌词 + 译文（酷我/酷狗/咪咕同样受益）
  if (!tlyric && lyric && looksForeign(lyric)) {
    try {
      const singer = Array.isArray(raw.singer) ? raw.singer.map((one) => one?.name).filter(Boolean).join(" ") : "";
      const duration = Number(raw.interval) || Number(item.duration) || Number(raw.Duration) || 0;
      const borrowed = await neteaseLyrics(item.title || raw.songname || raw.name, item.artist || singer, duration);
      if (borrowed) {
        lyric = borrowed.lyric;
        tlyric = borrowed.tlyric;
        yrc = borrowed.yrc;
        ytlrc = borrowed.ytlrc;
      }
    } catch {
      // 借不到就只显示原文
    }
  }

  // r79 · 不再在 forceSearch 时自动跨源借词：别的平台搜到的歌词可能是另一个版本
  // （Live / 伴奏 / 同名不同歌），直接套上去用户只能将错就错。需要时前端调
  // POST /api/lyrics/search 把候选列出来让用户自己挑（见 searchLyricCandidates）。

  // 有些平台把译文直接混在原文里（同一时间戳两行），前端解析时会自己拆，
  // 这里只补独立译文轨拿得到的部分
  const result = { lyric, tlyric, yrc, ytlrc };
  if (lyricsCache.size >= 300) lyricsCache.delete(lyricsCache.keys().next().value);
  lyricsCache.set(key, result);
  return result;
}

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
    streamFileToResponse(response, filePath, {
      start, end, status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 },
    });
    return;
  }
  streamFileToResponse(response, filePath, { status: 200, headers: { ...headers, "content-length": size } });
}

/* ---------- 本地歌曲目录（扫主机「音乐下载目录」） ----------
   cinema 界面里的「本地歌曲」就是它：把下载目录里已有的音频文件列出来直接点播，
   不用再去平台搜一遍。只读下载目录，不写、不移动文件。
   安全：rel 参数一律经过 resolveLocalFolderPath 归一化 + 前缀校验，
   任何指向下载目录之外（../、盘符、软链）的请求都当 404。 */
const LOCAL_AUDIO_EXTENSIONS = new Set([".mp3", ".flac", ".m4a", ".aac", ".wav", ".ape", ".ogg", ".opus", ".wma"]);
const LOCAL_AUDIO_MIME = {
  ".mp3": "audio/mpeg",
  ".flac": "audio/flac",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ape": "audio/x-ape",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".wma": "audio/x-ms-wma",
};

function localAudioMime(filePath) {
  return LOCAL_AUDIO_MIME[path.extname(filePath).toLowerCase()] || "audio/mpeg";
}

/** 相对路径 → 绝对路径；越出下载目录（含 ../ 与软链）返回 null。 */
function resolveLocalFolderPath(relative) {
  const root = path.resolve(downloadDir());
  const clean = String(relative || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!clean || clean.includes("\u0000")) return null;
  const absolute = path.resolve(root, clean);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) return null;
  try {
    // 软链也挡住：真实路径仍然必须在下载目录里
    const real = fs.realpathSync(absolute);
    const realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
    return real;
  } catch {
    return null;
  }
}

/** 扫下载目录（最多两层子目录、上限 2000 首），按修改时间倒序。 */
function scanLocalFolder(root, relativeBase = "", depth = 0, out = []) {
  if (depth > 2 || out.length >= 2000) return out;
  let entries = [];
  try {
    entries = fs.readdirSync(relativeBase ? path.join(root, relativeBase) : root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (out.length >= 2000) break;
    if (entry.name.startsWith(".")) continue;
    const relative = relativeBase ? `${relativeBase}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      scanLocalFolder(root, relative, depth + 1, out);
      continue;
    }
    if (!entry.isFile()) continue;
    if (!LOCAL_AUDIO_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) continue;
    let stat = null;
    try { stat = fs.statSync(path.join(root, relative)); } catch { continue; }
    out.push({ rel: relative, name: entry.name, size: stat.size, mtime: stat.mtimeMs });
  }
  return out;
}

/** 文件名 → 歌名 / 歌手。认「歌手 - 歌名」，认不出就把整条当歌名。 */
function localSongMeta(relative) {
  const base = path.basename(relative).replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
  const parts = base.split(/\s+-\s+/);
  if (parts.length >= 2 && parts[0].trim() && parts.slice(1).join(" - ").trim()) {
    return { artist: parts[0].trim(), title: parts.slice(1).join(" - ").trim() };
  }
  return { artist: "本地歌曲", title: base || path.basename(relative) };
}

/** 拼成和平台歌曲同构的条目：前端 cleanItem / 点播 / 入队 / 红心都能直接吃。 */
function localSongItem(record) {
  const meta = localSongMeta(record.rel);
  const folder = path.posix.dirname(record.rel);
  return {
    type: "music",
    id: `localfile:${record.rel}`,
    title: meta.title,
    artist: meta.artist,
    album: folder === "." ? "本地目录" : folder,
    duration: "",
    sourceKey: "local",
    sourceName: "本地歌曲",
    coverUrl: "",
    audioUrl: `/api/local-folder/audio?rel=${encodeURIComponent(record.rel)}`,
    rawInfo: { rel: record.rel, name: record.name },
  };
}

/** 下载目录里的音频：和 /api/local-music 一样支持 Range。 */
function serveLocalFolderAudio(request, response, relative) {
  const filePath = resolveLocalFolderPath(relative);
  if (!filePath) return json(response, 404, { error: "没有找到这个文件" });
  let size = 0;
  try { size = fs.statSync(filePath).size; } catch { size = 0; }
  if (!size) return json(response, 404, { error: "文件是空的或已丢失" });
  const headers = {
    "content-type": localAudioMime(filePath),
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=3600",
    "x-content-type-options": "nosniff",
  };
  const range = String(request.headers.range || "");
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
    streamFileToResponse(response, filePath, {
      start, end, status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 },
    });
    return;
  }
  streamFileToResponse(response, filePath, { status: 200, headers: { ...headers, "content-length": size } });
}

/**
 * 预取缓存的音频（/api/audio/<key>）。
 * 和本地音乐一样支持 Range，`<audio>` 才能拖进度条/边下边播；
 * 读取期间这颗 key 会被 hold 住，预取淘汰时不会把正在放的这份删掉。
 */
async function serveCachedAudio(request, response, key) {
  if (!/^[a-f0-9]{24}$/.test(String(key || ""))) return json(response, 404, { error: "没有这段缓存" });
  await audioCache.init();
  const filePath = audioCache.audioPath(key);
  let size = 0;
  try { size = fs.statSync(filePath).size; } catch { size = 0; }
  if (!size || !audioCache.has(key)) return json(response, 404, { error: "缓存已失效，重新解析这首歌就行" });
  holdServingKey(key);
  void audioCache.touch(key);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    releaseServingKey(key);
  };
  response.on("close", release);
  response.on("finish", release);
  const headers = {
    "content-type": "audio/mpeg",
    "accept-ranges": "bytes",
    "cache-control": "private, max-age=600",
    "x-content-type-options": "nosniff",
  };
  const range = String(request.headers.range || "");
  if (request.method === "HEAD") {
    response.writeHead(200, { ...headers, "content-length": size });
    response.end();
    release();
    return;
  }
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
    streamFileToResponse(response, filePath, {
      start, end, status: 206, headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 },
    });
    return;
  }
  streamFileToResponse(response, filePath, { status: 200, headers: { ...headers, "content-length": size } });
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
  streamFileToResponse(response, filePath, {
    status: 200,
    headers: {
      "content-type": record.mime_type,
      "content-length": record.size,
      "content-disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(record.original_name)}`,
      "cache-control": "private, max-age=3600",
      "x-content-type-options": "nosniff",
    },
  });
}

/* ---------------- 自定义寄语字体（房间级、持久化） ---------------- */
const BLESSING_FONT_MAX_BYTES = 20 * 1024 * 1024;

function blessingFontInfo() {
  // 字体按真实扩展名存储（blessing-custom.ttf/.otf/.woff2...），URL 也带上扩展名：
  // 前端要靠扩展名选 @font-face 的 format，伪装成 .ttf 会让 otf/woff2 加载失败静默回旧字体
  try {
    const entries = fs.readdirSync(blessingFontsDir).filter((name) => /^blessing-custom\.(ttf|otf|woff|woff2)$/i.test(name));
    if (!entries.length) return null;
    const filePath = path.join(blessingFontsDir, entries[0]);
    const stat = fs.statSync(filePath);
    return { url: `/api/blessing-font/${entries[0]}?v=${Math.floor(stat.mtimeMs)}`, size: stat.size };
  } catch { return null; }
}

async function saveBlessingFont(request) {
  const originalName = path.basename(decodedFileName(request.headers["x-file-name"] || "寄语字体")).slice(0, 180);
  const ext = path.extname(originalName).toLowerCase();
  if (ext !== ".ttf" && ext !== ".otf" && ext !== ".woff" && ext !== ".woff2") {
    throw new Error("只支持 .ttf / .otf / .woff / .woff2 字体文件");
  }
  const declaredBytes = Number(request.headers["content-length"]) || 0;
  if (declaredBytes > BLESSING_FONT_MAX_BYTES) throw new Error("字体文件最大 20MB");

  // 按真实扩展名存储（不再全部伪装成 .ttf）：woff2/otf 的内容用 ttf 的 format 声明会被浏览器跳过
  const destination = path.join(blessingFontsDir, `blessing-custom${ext}`);
  const temporary = path.join(blessingFontsDir, `blessing-custom${ext}.uploading`);
  const output = fs.createWriteStream(temporary, { flags: "w" });
  let bytes = 0;
  try {
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > BLESSING_FONT_MAX_BYTES) throw new Error("字体文件最大 20MB");
      if (!output.write(chunk)) await new Promise((resolve) => output.once("drain", resolve));
    }
    await new Promise((resolve, reject) => {
      output.once("error", reject);
      output.end(resolve);
    });
    if (!bytes) throw new Error("字体文件内容为空");
    // 简单校验：常见字体文件魔数（ttf/otf 是 0x00010000，woff 是 wOFF，woff2 是 wOF2）
    const head = fs.readFileSync(temporary).subarray(0, 4);
    const sig = head.toString("latin1");
    if (sig !== "\x00\x01\x00\x00" && sig !== "wOFF" && sig !== "wOF2" && sig !== "OTTO") {
      throw new Error("文件看起来不是有效的字体");
    }
    // 换字体：清掉旧扩展名的字体文件，只留最新这一份
    for (const name of fs.readdirSync(blessingFontsDir)) {
      if (/^blessing-custom\.(ttf|otf|woff|woff2)$/i.test(name) && name !== `blessing-custom${ext}`) {
        try { fs.unlinkSync(path.join(blessingFontsDir, name)); } catch {}
      }
    }
    fs.renameSync(temporary, destination);
  } catch (error) {
    output.destroy();
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  return blessingFontInfo();
}

function serveBlessingFont(response, pathname) {
  // URL 形如 /api/blessing-font/blessing-custom.woff2?v=...：按路径里的文件名取，防目录穿越只取 basename
  const name = path.basename(String(pathname || "").replace("/api/blessing-font/", ""));
  const target = /^blessing-custom\.(ttf|otf|woff|woff2)$/i.test(name) ? name : "";
  const filePath = target ? path.join(blessingFontsDir, target) : "";
  if (!filePath || !fs.existsSync(filePath)) return false;
  const ext = path.extname(filePath).toLowerCase();
  const mime = { ".ttf": "font/ttf", ".otf": "font/otf", ".woff": "font/woff", ".woff2": "font/woff2" }[ext] || "application/octet-stream";
  streamFileToResponse(response, filePath, {
    status: 200,
    headers: {
      "content-type": mime,
      // 字体内容会随上传变化（URL 里的 ?v=mtime 已区分），这里必须允许重新校验，
      // 不然浏览器（尤其 Electron 长驻窗口）缓存一天，换字体永远「没反应」
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
  return true;
}

/* ---------------- 自定义默认专辑封面（r79，房间级、持久化） ----------------
   控制台上传一张图：歌曲没有封面（或封面地址加载失败）时各端拿它显示专辑封面。
   存 dataDir/default-cover/default-cover.<真实扩展名>，一次只留一张；
   GET /api/default-cover/<文件名>?v=mtime 对外提供（URL 带 mtime 防旧缓存）。 */
const DEFAULT_COVER_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_COVER_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".gif"];
const DEFAULT_COVER_MIME = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };
let defaultCoverDir = path.join(dataDir, "default-cover");
fs.mkdirSync(defaultCoverDir, { recursive: true });

function defaultCoverInfo() {
  try {
    const entries = fs.readdirSync(defaultCoverDir).filter((name) => /^default-cover\.(png|jpe?g|webp|gif)$/i.test(name));
    if (!entries.length) return null;
    // 只留一张；极端情况下目录里有多个（手动拷进去的），按 新→旧 取 mtime 最新的那张
    const name = entries.map((entry) => ({ entry, mtime: fs.statSync(path.join(defaultCoverDir, entry)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime)[0].entry;
    const filePath = path.join(defaultCoverDir, name);
    const stat = fs.statSync(filePath);
    const ext = path.extname(name).toLowerCase();
    return {
      name,
      url: `/api/default-cover/${name}?v=${Math.floor(stat.mtimeMs)}`,
      size: stat.size,
      contentType: DEFAULT_COVER_MIME[ext] || "application/octet-stream",
    };
  } catch { return null; }
}

/** 按文件头判断真实图片类型（不信任扩展名 / 浏览器声明）；返回规范扩展名，认不出返回 ""。 */
function sniffImageExtension(head) {
  if (head.length >= 8 && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47 && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a) return ".png";
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return ".jpg";
  if (head.length >= 6 && head.subarray(0, 4).toString("latin1") === "GIF8") return ".gif";
  if (head.length >= 12 && head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return ".webp";
  return "";
}

async function saveDefaultCover(request) {
  const originalName = path.basename(decodedFileName(request.headers["x-file-name"] || "默认封面")).slice(0, 180);
  const ext = path.extname(originalName).toLowerCase();
  if (!DEFAULT_COVER_EXTS.includes(ext)) throw new Error("只支持 PNG / JPG / WebP / GIF 图片");
  const declaredBytes = Number(request.headers["content-length"]) || 0;
  if (declaredBytes > DEFAULT_COVER_MAX_BYTES) throw new Error("图片最大 10MB");
  const temporary = path.join(defaultCoverDir, "default-cover.uploading");
  const output = fs.createWriteStream(temporary, { flags: "w" });
  let bytes = 0;
  try {
    for await (const chunk of request) {
      bytes += chunk.length;
      if (bytes > DEFAULT_COVER_MAX_BYTES) throw new Error("图片最大 10MB");
      if (!output.write(chunk)) await new Promise((resolve) => output.once("drain", resolve));
    }
    await new Promise((resolve, reject) => {
      output.once("error", reject);
      output.end(resolve);
    });
    if (!bytes) throw new Error("图片内容为空");
    // 魔数校验并按真实类型落扩展名（.jpeg 统一存成 .jpg），脏文件 / 改名伪装一律拒收
    const head = Buffer.alloc(16);
    const fd = fs.openSync(temporary, "r");
    let read = 0;
    try { read = fs.readSync(fd, head, 0, 16, 0); } finally { fs.closeSync(fd); }
    const realExt = sniffImageExtension(head.subarray(0, read));
    if (!realExt) throw new Error("文件看起来不是有效的图片（支持 PNG / JPG / WebP / GIF）");
    const destination = path.join(defaultCoverDir, `default-cover${realExt}`);
    for (const name of fs.readdirSync(defaultCoverDir)) {
      if (/^default-cover\.(png|jpe?g|webp|gif)$/i.test(name) && name !== `default-cover${realExt}`) {
        try { fs.unlinkSync(path.join(defaultCoverDir, name)); } catch {}
      }
    }
    fs.renameSync(temporary, destination);
  } catch (error) {
    output.destroy();
    try { fs.unlinkSync(temporary); } catch {}
    throw error;
  }
  return defaultCoverInfo();
}

function serveDefaultCover(response, pathname) {
  // URL 形如 /api/default-cover/default-cover.png?v=...：只认 basename + 固定文件名，防目录穿越
  const name = path.basename(String(pathname || "").replace("/api/default-cover/", ""));
  const target = /^default-cover\.(png|jpe?g|webp|gif)$/i.test(name) ? name : "";
  const filePath = target ? path.join(defaultCoverDir, target) : "";
  if (!filePath || !fs.existsSync(filePath)) return false;
  const mime = DEFAULT_COVER_MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
  streamFileToResponse(response, filePath, {
    status: 200,
    headers: {
      "content-type": mime,
      // 封面会随管理员重传替换（URL 里的 ?v=mtime 已区分），不缓存旧的
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
    },
  });
  return true;
}

/** 没有可用的歌曲封面时直接回管理员设置的自定义默认封面（/api/cover/by-song 兜底）。 */
function sendDefaultCover(response) {
  const info = defaultCoverInfo();
  if (!info) return false;
  try {
    const buffer = fs.readFileSync(path.join(defaultCoverDir, info.name));
    response.writeHead(200, {
      "content-type": info.contentType,
      "content-length": buffer.length,
      "cache-control": "no-cache",
      "x-content-type-options": "nosniff",
      "x-default-cover": "1",
    });
    response.end(buffer);
    return true;
  } catch { return false; }
}

/* ---------------- 多音源库 ----------------
   source_list   存 [{id, name, code}]，数组顺序就是尝试优先级
   source_active 是默认音源的 id
   source_script / source_name 始终镜像默认音源，兼容只认单个音源的旧代码路径 */
let sourceListCache = null;
let sourceListCacheRevision = -1;
const sourceRuntimeCache = new Map(); // id -> { revision, runtime, error, loading }
let lanSourceRuntimeError = "";

function sourceRevision() {
  return Number(setting("source_revision", "0")) || 0;
}

function makeSourceId() {
  return `src_${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
}

/** 读音源库；只有单音源时代的旧数据会自动迁移成一条记录。 */
function readSourceList() {
  let list = [];
  try {
    const raw = setting("source_list", "");
    const parsed = raw ? JSON.parse(raw) : [];
    if (Array.isArray(parsed)) {
      list = parsed
        .filter((item) => item && typeof item === "object" && typeof item.code === "string" && item.code.length >= 20)
        .map((item) => ({
          id: String(item.id || ""),
          name: String(item.name || "自定义音源").slice(0, 80),
          code: item.code,
        }))
        .filter((item) => item.id);
    }
  } catch {
    list = [];
  }
  if (!list.length) {
    // 旧版本只存了一个音源，迁移过来
    const code = setting("source_script", "");
    if (code && code.length >= 20) {
      list = [{ id: "default", name: setting("source_name", "") || "自定义音源", code }];
      setSetting("source_list", JSON.stringify(list));
      setSetting("source_active", "default");
    }
  }
  return list;
}

function getSourceList() {
  const revision = sourceRevision();
  if (sourceListCache && sourceListCacheRevision === revision) return sourceListCache;
  sourceListCache = readSourceList();
  sourceListCacheRevision = revision;
  return sourceListCache;
}

function saveSourceList(list, activeId) {
  setSetting("source_list", JSON.stringify(list));
  const active = activeId && list.some((item) => item.id === activeId) ? activeId : (list[0]?.id || "");
  setSetting("source_active", active);
  // 同步镜像：默认音源写进 source_script/source_name
  const current = list.find((item) => item.id === active);
  setSetting("source_script", current ? current.code : "");
  setSetting("source_name", current ? current.name : "");
  setSetting("source_revision", String(sourceRevision() + 1));
  sourceListCache = null;
  sourceListCacheRevision = -1;
  // 只清理已删除音源的缓存，保留下来的音源检测结果继续有效
  for (const key of [...sourceRuntimeCache.keys()]) {
    if (!list.some((item) => item.id === key)) sourceRuntimeCache.delete(key);
  }
  lanSourceRuntimeError = "";
  sourcePreviewCooldown.clear();
}

function activeSourceId() {
  const list = getSourceList();
  if (!list.length) return "";
  const active = setting("source_active", "");
  if (active && list.some((item) => item.id === active)) return active;
  return list[0].id;
}

/** 运行时缓存按「音源代码指纹」失效：只换默认音源不会把别的音源检测结果清掉。 */
function sourceRuntimeEntry(id) {
  const item = getSourceList().find((source) => source.id === id);
  const code = item ? item.code : "";
  let entry = sourceRuntimeCache.get(id);
  if (!entry || entry.code !== code) {
    entry = { code, runtime: null, error: "", loading: null };
    sourceRuntimeCache.set(id, entry);
  }
  return entry;
}

/** 单次解析加超时：一个慢音源不能把整首歌的播放拖死。 */
function withResolveTimeout(promise, ms, message) {
  let timer = null;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => { if (timer) clearTimeout(timer); });
}

/** 加载指定音源的运行时；失败结果缓存 5 分钟，避免每次播放都为坏音源空等超时。 */
async function loadSourceRuntimeById(id) {
  const item = getSourceList().find((source) => source.id === id);
  if (!item) return null;
  const entry = sourceRuntimeEntry(id);
  if (entry.runtime) return entry.runtime;
  if (entry.error && Date.now() - (entry.failedAt || 0) < 5 * 60_000) return null;
  if (entry.loading) return entry.loading;
  entry.loading = (async () => {
    try {
      const runtime = await createSourceRuntime(item.code, item.name);
      entry.runtime = runtime;
      entry.error = "";
      entry.failedAt = 0;
      return runtime;
    } catch (error) {
      entry.error = error && error.message ? error.message : String(error);
      entry.failedAt = Date.now();
      return null;
    } finally {
      entry.loading = null;
    }
  })();
  return entry.loading;
}

/** 默认音源的运行时。 */
async function getLanSourceRuntime() {
  const id = activeSourceId();
  if (!id) {
    lanSourceRuntimeError = "";
    return null;
  }
  const runtime = await loadSourceRuntimeById(id);
  const entry = sourceRuntimeEntry(id);
  lanSourceRuntimeError = entry.error || "";
  return runtime;
}

/** 解析顺序：默认音源优先，其余按列表顺序依次顶上。 */
function sourceAttemptOrder() {
  const list = getSourceList();
  const active = activeSourceId();
  return [active, ...list.filter((item) => item.id !== active).map((item) => item.id)].filter(Boolean);
}

/**
 * 「这个音源脚本 + 这个平台」的短期熔断。
 * 硬失效（脚本下线/不支持该平台）长期跳过，免得每首歌都白等一次超时；
 * 软失败（超时/暂时取不到链接）只短暂避让，不参与"跳过"判断，避免一次网络抖动就让整间房没歌。
 */
const sourceHardCooldown = new Map();
const sourceSoftCooldown = new Map();
function cooldownKey(id, source) { return `${id}::${source}`; }
function hardCooldownActive(id, source) {
  const key = cooldownKey(id, source);
  const until = sourceHardCooldown.get(key) || 0;
  if (until <= Date.now()) { sourceHardCooldown.delete(key); return false; }
  return true;
}
function markSourceFailure(id, source, error) {
  const text = String((error && error.message) || error || "");
  const key = cooldownKey(id, source);
  if (/停止服务|已下线|升级到最新|不支持/.test(text)) {
    sourceHardCooldown.set(key, Date.now() + 30 * 60_000);
    sourceSoftCooldown.delete(key);
    return;
  }
  if (/超时|timeout|timed out|未找到有效链接|无法播放/i.test(text)) sourceSoftCooldown.set(key, Date.now() + 20_000);
}
function clearSourceFailure(id, source) {
  sourceHardCooldown.delete(cooldownKey(id, source));
  sourceSoftCooldown.delete(cooldownKey(id, source));
}
function softCooldownActive(id, source) {
  const key = cooldownKey(id, source);
  const until = sourceSoftCooldown.get(key) || 0;
  if (until <= Date.now()) { sourceSoftCooldown.delete(key); return false; }
  return true;
}

/**
 * 「只给试听片段」的音源避让。
 *
 * 付费/VIP 曲目在 QQ 音乐那边常被某些音源脚本直接写成 30 秒试听文件返回
 * （URL 形如 .../RS02<歌曲mid>.mp3）。这种结果以前被当成解析成功，而并行赛跑里
 * 它往往最快，于是第一遍点歌必然拿到试听 → 客户端播 3 秒就发现时长不对 → 判失败整首跳过；
 * 第二遍因为别的音源脚本已经缓存了完整版才轮到它赢 —— 就是「第一遍失败、第二遍又能播」。
 *
 * 现在服务端直接把试听判为失败，让赛跑继续等别的音源；同一个音源脚本 10 分钟内
 * 在这个平台上排到最后，避免每首歌都白等它一次。
 */
const sourcePreviewCooldown = new Map();
function markPreviewOnly(id, source) {
  sourcePreviewCooldown.set(cooldownKey(id, source), Date.now() + 10 * 60_000);
}
function previewOnlyActive(id, source) {
  const key = cooldownKey(id, source);
  const until = sourcePreviewCooldown.get(key) || 0;
  if (until <= Date.now()) { sourcePreviewCooldown.delete(key); return false; }
  return true;
}

function sourcePublicView() {
  const list = getSourceList();
  const active = activeSourceId();
  return list.map((item) => {
    const entry = sourceRuntimeCache.get(item.id);
    const fresh = entry && entry.code === item.code;
    let status = "unknown";
    let error = "";
    if (fresh) {
      if (entry.runtime) status = "ok";
      else if (entry.error && Date.now() - (entry.failedAt || 0) < 5 * 60_000) {
        status = "error";
        error = entry.error;
      }
    }
    return { id: item.id, name: item.name, active: item.id === active, status, error };
  });
}

/* ---------------- 播放地址解析（/api/music-url 与「下一首预取」共用） ----------------
   同一套「并行赛跑 + 试听判定 + 点名换源」逻辑，播放时和预取时都走这里，
   免得两份实现慢慢跑偏。 */

function musicInfoId(source, musicInfo) {
  const id = musicInfo?.id ?? musicInfo?.songmid ?? musicInfo?.hash ?? musicInfo?.rid ?? musicInfo?.musicId;
  if (id == null || id === "") return "";
  return String(id);
}

/** 这首歌在本地缓存里已经有整份文件了吗？有就直接给 /api/audio/<key>。 */
function cachedAudioPayload(source, quality, musicInfo) {
  if (!source) return null;
  const id = musicInfoId(source, musicInfo);
  if (!id) return null;
  const key = audioCacheKey(source, id);
  if (!audioCache.has(key)) return null;
  const meta = audioCache.meta(key) || {};
  void audioCache.touch(key);
  const sourceInfo = {
    id: `cache:${key}`,
    name: meta.sourceName || "本地缓存",
    platform: source,
    quality: meta.quality || quality,
    switched: false,
    previewOnly: false,
    cached: true,
    at: Date.now(),
    playbackId: playback.playbackId || "",
  };
  return {
    key,
    sourceInfo,
    payload: {
      url: `/api/audio/${key}`,
      source,
      quality: meta.quality || quality,
      headers: {},
      sourceId: sourceInfo.id,
      sourceName: sourceInfo.name,
      switched: false,
      previewOnly: false,
      cached: true,
      resolvedSource: sourceInfo,
    },
  };
}

/** 把「这首实际是哪个音源脚本解析出来的」记到房间状态里（管理台会显示）。 */
function rememberResolvedSource(sourceInfo, musicInfo) {
  const requestedTitle = String(musicInfo?.name || musicInfo?.title || musicInfo?.songName || "").trim();
  const currentTitle = String(playback.current?.title || "").trim();
  // 主机换歌后旧解析才返回的情况：标题对不上就不要写进当前播放信息
  if (!playback.current || (requestedTitle && currentTitle && requestedTitle !== currentTitle)) return;
  playback = { ...playback, resolvedSource: sourceInfo, updatedAt: Date.now() };
  broadcast();
}

/** 在一个档位上让所有音源并行赛跑：谁先给出可用地址用谁；没完整版就把试听留给客户端兜底。 */
async function resolveQualityAtSources({ list, candidates, preferredId, source, musicInfo, quality, timeoutMs }) {
  // 试听结果先留着：万一所有音源都只有试听，至少还能放最长的那段（老行为）
  const previewHits = [];
  const tasks = candidates.map((id) => ({
    id,
    promise: (async () => {
      const item = list.find((entry) => entry.id === id);
      if (!item) return { ok: false, id, label: id, error: "音源已删除" };
      try {
        const runtime = await loadSourceRuntimeById(id);
        const entry = sourceRuntimeEntry(id);
        if (!runtime) {
          const reason = entry.error || "加载失败";
          markSourceFailure(id, source, reason);
          return { ok: false, id, label: item.name, error: reason };
        }
        if (!runtime.sources || !runtime.sources[source]) {
          const reason = `不支持 ${source} 平台`;
          markSourceFailure(id, source, reason);
          return { ok: false, id, label: item.name, error: reason };
        }
        const result = await withResolveTimeout(
          resolveMusicUrl(runtime, source, musicInfo, quality),
          timeoutMs,
          "解析超时",
        );
        const rawUrl = String(result.url || "");
        if (!/^https?:\/\//i.test(rawUrl)) throw new Error("音源返回的播放地址无效");
        if (looksLikePreviewUrl(rawUrl)) {
          // 30 秒试听当成功返回，客户端播几秒就判失败整首跳过；这里判它失败让赛跑继续
          markPreviewOnly(id, source);
          previewHits.push({ ok: true, id, label: item.name, result, rawUrl });
          return { ok: false, id, label: item.name, error: "只返回了试听片段" };
        }
        clearSourceFailure(id, source);
        return { ok: true, id, label: item.name, result, rawUrl };
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        markSourceFailure(id, source, message);
        return { ok: false, id, label: item.name, error: message };
      }
    })(),
  }));
  const { winner, results } = await raceFirstResolved(tasks, preferredId, 1_800);
  let chosen = winner;
  let previewOnly = false;
  // 没有完整版、但至少有人给了试听：把试听交给客户端（客户端会提示并挑最长的一段）
  if (!chosen && previewHits.length) {
    chosen = previewHits[0];
    previewOnly = true;
  }
  return { chosen, previewOnly, results };
}

async function resolveMusicUrlForHost({ source, quality = "320k", musicInfo = {}, excludeSourceIds = [], record = true }) {
  const list = getSourceList();
  if (!list.length) return { ok: false, status: 502, error: "还没有导入任何音源，请先在管理页添加" };
  const preferredId = activeSourceId();
  // 客户端发现「只有试听」后会点名换掉那一个音源脚本，同一个平台还有别的脚本可用，
  // 不能因为一个脚本给试听就把整个平台拉黑。
  const excludedIds = new Set(
    (Array.isArray(excludeSourceIds) ? excludeSourceIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean)
      .slice(0, 12),
  );
  // 顺序等待是过去「点了歌半分钟没声音」的主因：坏音源一个个白等超时。
  // 改成并行发出去，谁先给出可用地址就用谁；默认音源给 1.8 秒优先窗口。
  const attemptOrder = sourceAttemptOrder();
  const wanted = attemptOrder.filter((id) => !excludedIds.has(id));
  const candidates = wanted.length ? wanted : attemptOrder;
  // 首选档位拿到的地址浏览器放不了（酷我母带的加密 .mflac、失效死链…）时，以前照样回 200
  // 给前端，前端播不出来就整首跳过——表现为「很多歌点开播不了」。现在自动往下降档重试。
  const qualityChain = resolveQualityChain(quality, PLAYBACK_QUALITY_KEYS);
  const startedAt = Date.now();
  const RESOLVE_TOTAL_BUDGET_MS = 14_000;
  const notes = [];          // 各档位「地址放不了」的原因
  let failures = [];         // 最后一个全员失败的档位里，各音源的失败原因
  for (let step = 0; step < qualityChain.length; step += 1) {
    const stepQuality = qualityChain[step];
    const elapsed = Date.now() - startedAt;
    if (step > 0 && elapsed > RESOLVE_TOTAL_BUDGET_MS - 800) break;
    const timeoutMs = step === 0 ? 5_500 : Math.max(1_200, Math.min(5_500, RESOLVE_TOTAL_BUDGET_MS - elapsed));
    // 已知「只给试听」的音源先避让，但全部避让时仍要试，免得整间房没歌
    const usable = candidates.filter((id) => !hardCooldownActive(id, source) && !previewOnlyActive(id, source));
    const order = (usable.length ? usable : candidates)
      .slice()
      .sort((left, right) => Number(softCooldownActive(left, source)) - Number(softCooldownActive(right, source)));
    const { chosen, previewOnly, results } = await resolveQualityAtSources({
      list, candidates: order, preferredId, source, musicInfo, quality: stepQuality, timeoutMs,
    });
    if (!chosen) {
      // 这个档位所有音源都没结果：多半是歌本身没源，不再往下降档白等
      failures = results.filter((entry) => !entry.ok).map((entry) => `${entry.label}：${entry.error}`);
      break;
    }
    try {
      // 音源多数只给跳转接口 / 包装页：探测的同时换出最终直链并看文件头，确认浏览器真能播。
      // 试听片段不拦（客户端会提示并挑最长的一段）；完整版放不了就记下来降档重试。
      const headers = chosen.result.headers || {};
      const inspected = previewOnly
        ? { url: await resolveDirectAudioUrl(chosen.rawUrl, headers), playable: true }
        : await inspectPlayableAudio(chosen.rawUrl, headers);
      if (!inspected.playable) {
        const reason = `${stepQuality} 档返回的音频无法播放（${inspected.reason}）`;
        notes.push(`${chosen.label}：${reason}`);
        markSourceFailure(chosen.id, source, `无法播放：${inspected.reason}`);
        continue;
      }
      // 记下「当前这首实际是哪个音源脚本解析出来的」，管理页用它显示播放音源。
      // 换源重试时后一次成功会覆盖前一次，正好对应最终在放的那份地址。
      const sourceInfo = {
        id: chosen.id,
        name: chosen.label,
        platform: chosen.result.source || source,
        quality: chosen.result.quality || stepQuality,
        switched: chosen.id !== preferredId,
        previewOnly,
        at: Date.now(),
        playbackId: playback.playbackId || "",
      };
      if (record) rememberResolvedSource(sourceInfo, musicInfo);
      return {
        ok: true,
        rawUrl: chosen.rawUrl,
        payload: {
          url: inspected.url,
          source: chosen.result.source || source,
          quality: chosen.result.quality || stepQuality,
          headers,
          sourceId: chosen.id,
          sourceName: chosen.label,
          switched: chosen.id !== preferredId,
          previewOnly,
          resolvedSource: sourceInfo,
        },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      markSourceFailure(chosen.id, source, message);
      notes.push(`${chosen.label}：${message}`);
      continue;
    }
  }
  const details = failures.length ? [...notes, ...failures] : notes;
  return {
    ok: false,
    status: 502,
    error: `所有音源都无法解析这首歌（${details.join("；") || "没有音源能给出可播放的地址"}）`,
  };
}

/* ---------------- 歌曲下载：档位探测 + 落盘 ----------------
   需求：每首歌都能下载，但只显示音源「真的给得出来」的档位，并且显示大小。
   探到一档就把真实直链和 content-length 一起记下来，下载时直接复用，
   不必在用户点下载的那一刻从头再解析一遍（那样要等十几秒）。 */

const songQualityCache = new Map();   // songKey -> { at, entries }
const SONG_QUALITY_TTL = 10 * 60_000;

function songKeyOf(item) {
  const platform = itemPlatform(item);
  const id = String(item?.id || item?.rawInfo?.songmid || item?.rawInfo?.hash || "").trim();
  return platform && id ? `${platform}:${id}` : "";
}

/**
 * 用 HEAD 取大小；取不到就按时长×码率估。
 * 返回 { size, reachable }：reachable=false 说明这个地址根本取不到（404/403/超时），
 * 这种档位要当成「没有」而不是「大小未知」，否则会给用户列出一堆下载下来是空文件的档。
 */
async function probeAudioSize(url, headers, quality, durationSeconds) {
  const passHeaders = {};
  for (const key of ["referer", "referrer", "user-agent", "cookie"]) {
    const value = headers?.[key] ?? headers?.[key.toUpperCase()];
    if (value) passHeaders[key === "referrer" ? "referer" : key] = String(value);
  }
  let reachable = false;
  for (const method of ["HEAD", "GET"]) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6_000);
    try {
      const probe = await fetch(url, {
        method,
        redirect: "follow",
        headers: method === "GET" ? { ...passHeaders, range: "bytes=0-0" } : passHeaders,
        signal: controller.signal,
      });
      try { await probe.body?.cancel(); } catch {}
      if (probe.status >= 200 && probe.status < 400) reachable = true;
      else if (probe.status >= 400) continue;
      const length = Number(probe.headers.get("content-length") || 0);
      const range = String(probe.headers.get("content-range") || "");
      const total = Number(range.split("/")[1] || 0);
      if (total > 0) return { size: total, reachable: true };
      if (method === "HEAD" && length > 0) return { size: length, reachable: true };
    } catch {
      // HEAD 被拒 / 超时，退回 GET + Range
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  }
  if (!reachable) return { size: 0, reachable: false };
  const seconds = Number(durationSeconds) || 0;
  const rate = QUALITY_BYTES_PER_SECOND[quality] || 40_000;
  return { size: seconds > 0 ? Math.round(seconds * rate) : 0, reachable: true };
}

/**
 * 探一首歌在各档位下的可用情况。
 * 只试音源声明支持的档位；`exact` 语义保证「没有就是没有」，不会拿 320k 冒充无损。
 * @returns {Promise<{entries: Array<{quality,label,code,size,url,headers,sourceId,sourceName}>}>}
 */
async function probeSongQualities(item, { useCache = true } = {}) {
  const key = songKeyOf(item);
  if (!key) return { ok: false, error: "这首歌没有可用于下载的标识" };
  const cached = songQualityCache.get(key);
  if (useCache && cached && Date.now() - cached.at < SONG_QUALITY_TTL) {
    return { ok: true, songKey: key, entries: cached.entries, cached: true };
  }
  const platform = itemPlatform(item);
  const list = getSourceList();
  if (!list.length) return { ok: false, error: "还没有导入任何音源，请先在控制室「音源库」里添加" };
  if (platform === "local" || platform === "bili") return { ok: false, error: "这首不是音乐平台歌曲，不能按音质下载" };

  const musicInfo = itemMusicInfo(item, platform);
  const durationSeconds = parseDurationSeconds(item?.duration);
  const order = sourceAttemptOrder();
  const entries = [];

  // 最多问 3 个音源：够覆盖常见配置，又不至于把整屏请求打满
  for (const id of order.slice(0, 3)) {
    const sourceItem = list.find((entry) => entry.id === id);
    if (!sourceItem) continue;
    let runtime = null;
    try {
      runtime = await loadSourceRuntimeById(id);
    } catch {
      continue;
    }
    if (!runtime?.sources?.[platform]) continue;
    const supported = sourceQualitys(runtime, platform);
    const wanted = PLAYBACK_QUALITY_KEYS.filter((quality) => !supported.length || supported.includes(quality));
    for (const quality of wanted) {
      if (entries.some((entry) => entry.quality === quality)) continue;
      let result = null;
      try {
        result = await withResolveTimeout(
          // 精确探测要 8 秒：高清档在有些音源上要现转码，5.5 秒会误判成「没有」
          resolveMusicUrl(runtime, platform, musicInfo, quality, { exact: true }),
          8_000,
          "解析超时",
        );
      } catch {
        continue;
      }
      if (!result?.url) continue;
      let directUrl = "";
      try {
        directUrl = await resolveDirectAudioUrl(result.url, result.headers || {});
      } catch {
        directUrl = result.url;
      }
      if (!directUrl || looksLikePreviewUrl(directUrl)) continue;
      const probed = await probeAudioSize(directUrl, result.headers || {}, quality, durationSeconds);
      // 地址取不到（404/403/超时）就当这一档不存在——下载面板只列真能下的
      if (!probed.reachable) continue;
      const size = probed.size;
      entries.push({
        quality,
        label: PLAYBACK_QUALITY_LABELS[quality] || quality,
        code: PLAYBACK_QUALITY_CODES[quality] || quality.toUpperCase(),
        size,
        sizeText: size > 0 ? formatBytes(size) : "未知大小",
        url: directUrl,
        headers: result.headers || {},
        sourceId: id,
        sourceName: sourceItem.name,
      });
      // 这一档拿到了，接着问同一音源的下一个档位（不能 break，否则整首只剩一档）
    }
    // 拿到 320k 及以上就够用了，不必再问别的音源（避免整屏十几个请求）
    if (entries.some((entry) => entry.quality === "320k") && entries.some((entry) => entry.quality === "128k")) break;
  }

  entries.sort((left, right) => PLAYBACK_QUALITY_KEYS.indexOf(left.quality) - PLAYBACK_QUALITY_KEYS.indexOf(right.quality));
  songQualityCache.set(key, { at: Date.now(), entries });
  if (songQualityCache.size > 200) songQualityCache.delete(songQualityCache.keys().next().value);
  return { ok: true, songKey: key, entries };
}

/** 文件名里的非法字符：Windows 最严，按它来。 */
function safeFileName(text) {
  return String(text || "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120) || "未命名";
}

/** 把音频流写进下载目录，重名自动加序号。 */
async function saveDownloadFile({ url, headers, fileName, onProgress }) {
  const dir = downloadDir();
  await fs.promises.mkdir(dir, { recursive: true });
  const ext = (() => {
    try {
      const pathname = new URL(url).pathname;
      const hit = pathname.match(/\.(flac|mp3|m4a|aac|wav|ape|ogg|opus)$/i);
      if (hit) return `.${hit[1].toLowerCase()}`;
    } catch {}
    return ".mp3";
  })();
  const base = safeFileName(fileName);
  let target = path.join(dir, `${base}${ext}`);
  for (let index = 2; index < 200 && fs.existsSync(target); index += 1) {
    target = path.join(dir, `${base} (${index})${ext}`);
  }
  const response = await fetch(url, {
    headers: {
      ...(headers || {}),
      "user-agent": (headers && (headers["user-agent"] || headers["User-Agent"])) || commonHeaders["user-agent"],
    },
    redirect: "follow",
  });
  if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length") || 0);
  let written = 0;
  const counter = new Transform({
    transform(chunk, _encoding, callback) {
      written += chunk.length;
      if (onProgress) onProgress(written, total);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), counter, fs.createWriteStream(target));
  if (!written) {
    await fs.promises.rm(target, { force: true }).catch(() => {});
    throw new Error("下载到的文件是空的");
  }
  return { file: target, size: written, sizeText: formatBytes(written) };
}

/* ---------------- 下一首预取 ----------------
   换歌那一卡，多半是「现解析地址 + 现去外网拉第一段」。这里把下一首提前下到本机：
   · 队列里有歌 → 预取队首；
   · 队列空、在放随机热门 → 提前把下一首候选选好（reservedAutoNext），一起预取。
   同一时刻只下一个；缓存满了按最久没用过淘汰；下载可被新目标打断。 */
let prefetchTimer = null;
let prefetchController = null;
let prefetchKey = "";
let reservedAutoNext = null;   // { item, identity, at }
let reservingAutoNext = null;
const servingCacheKeys = new Map(); // key -> 正在被 <audio> 读取的次数，读取期间不许被淘汰
/* 预取任务的可观察状态。
   用户问的从来不是「进度条到哪了」，而是「这首歌为什么还没好」——
   所以除了字节数，失败原因也要留着（只解析到试听 / 超容量 / 网络错误）。 */
let activePrefetchJob = null;      // { key,title,artist,bytes,total,startedAt,state,error }
const prefetchHistory = [];        // 最近完成的任务，最多 20 条
const PREFETCH_HISTORY_MAX = 20;

function finishPrefetchJob(job, state, extra = {}) {
  if (!job) return;
  const done = { ...job, ...extra, state, finishedAt: Date.now() };
  prefetchHistory.unshift(done);
  if (prefetchHistory.length > PREFETCH_HISTORY_MAX) prefetchHistory.length = PREFETCH_HISTORY_MAX;
  if (activePrefetchJob === job) activePrefetchJob = null;
  return done;
}
// 预取限速（字节/秒）：后台下载不能把正在播放的那首的带宽抢光。
// 当前曲是外网直链在播时再压到 1.5MB/s；当前曲本身已在本地缓存（或没在播）才用满速。
const PREFETCH_BYTES_PER_SECOND = 3 * 1024 * 1024;
const PREFETCH_BYTES_WHILE_STREAMING = 1.5 * 1024 * 1024;
function currentPlaybackIsLocal() {
  const playing = playback.current;
  if (!playing) return false;
  const platform = itemPlatform(playing);
  if (platform === "local") return true;
  const id = String(playing.id || "");
  if (!platform || !id || playing.type === "bilibili") return false;
  try { return audioCache.has(audioCacheKey(platform, id)); } catch { return false; }
}
function prefetchBytesPerSecond() {
  const playing = playback.current;
  if (playing && playback.status === "playing" && !currentPlaybackIsLocal()) return PREFETCH_BYTES_WHILE_STREAMING;
  return PREFETCH_BYTES_PER_SECOND;
}

const PLATFORM_ALIASES = { qq: "tx", netease: "wy", kuwo: "kw", kugou: "kg", migu: "mg" };

function itemPlatform(item) {
  const raw = String(item?.sourceKey || "").trim().toLowerCase();
  return PLATFORM_ALIASES[raw] || raw;
}

function itemMusicInfo(item, platform) {
  return { ...(item?.rawInfo || {}), id: item?.id, name: item?.title, singer: item?.artist, source: platform };
}

/** 下一首要预取谁：队首优先，其次是给随机热门预留的那一首。 */
function nextPrefetchItem() {
  const row = db.prepare("SELECT * FROM queue ORDER BY pinned DESC, priority DESC, id ASC LIMIT 1").get();
  if (row) {
    try { return parseQueueRow(row); } catch { return null; }
  }
  return reservedAutoNext?.item || null;
}

function abortPrefetch() {
  if (prefetchController) {
    try { prefetchController.abort(); } catch { /* 已经结束了 */ }
  }
  prefetchController = null;
  prefetchKey = "";
}

function schedulePrefetch(delay = 400) {
  clearTimeout(prefetchTimer);
  prefetchTimer = setTimeout(() => { prefetchTimer = null; void runPrefetch(); }, delay);
}

/** 把远程音频整份下到 <key>.part，再交给缓存入库（超限淘汰在 audio-cache 里做）。 */
async function downloadIntoAudioCache({ key, url, headers, meta, signal, onProgress }) {
  const partPath = audioCache.partPath(key);
  await fs.promises.rm(partPath, { force: true }).catch(() => {});
  const capBytes = audioCache.capBytes;
  const response = await fetch(url, {
    headers: { ...(headers || {}), "user-agent": (headers && (headers["user-agent"] || headers["User-Agent"])) || commonHeaders["user-agent"] },
    signal,
    redirect: "follow",
  });
  if (!response.ok || !response.body) throw new Error(`下载失败 HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") || 0);
  if (capBytes > 0 && declared > capBytes) throw new Error("文件超过缓存上限");
  let written = 0;
  const startedAt = Date.now();
  const bytesPerSecond = prefetchBytesPerSecond();
  // 限速：预取是后台任务，不能把正在播放那一首的带宽抢光（实测不限速时 100MB+ 母带
  // 会把同时进行的音源解析拖到超时，表现为「刚换的歌直接失败」）
  const limiter = new Transform({
    transform(chunk, _encoding, callback) {
      written += chunk.length;
      if (capBytes > 0 && written > capBytes) { callback(new Error("文件超过缓存上限")); return; }
      try { onProgress?.(written, declared); } catch { /* 展示用，不该影响下载 */ }
      const targetMs = (written / bytesPerSecond) * 1000;
      const wait = targetMs - (Date.now() - startedAt);
      if (wait > 50) setTimeout(() => callback(null, chunk), wait);
      else callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body), limiter, fs.createWriteStream(partPath));
  if (!written) throw new Error("下载到的文件是空的");
  return audioCache.store(key, meta, written, [...servingCacheKeys.keys()]);
}

async function runPrefetch() {
  // 换歌那一刻先让当前这首抢带宽：解析 + 首段缓冲都还没完成时不预取
  if (playback.current && playback.status === "loading") { schedulePrefetch(4_000); return; }
  // 刚开播的头十几秒是当前曲缓冲最吃带宽的时候：它还是外网直链就先让路，
  // 等播稳了再后台预取下一首（本地缓存曲不受影响）。
  {
    const playing = playback.current;
    const fresh = playing && playback.status === "playing"
      && Number(playback.startedAt) > 0 && Date.now() - Number(playback.startedAt) < 12_000;
    if (fresh && !currentPlaybackIsLocal()) { schedulePrefetch(3_000); return; }
  }
  const item = nextPrefetchItem();
  if (!item) {
    // 队列空了：如果正在下的正好是当前这首，让它下完（重播/回退时能直接用本地文件）
    const playing = playback.current;
    const playingKey = playing ? audioCacheKey(itemPlatform(playing), String(playing.id || "")) : "";
    if (playingKey && prefetchKey === playingKey && prefetchController) return;
    abortPrefetch();
    return;
  }
  const platform = itemPlatform(item);
  if (!platform || platform === "local" || item.type === "bilibili") { abortPrefetch(); return; }
  const id = String(item.id || "");
  if (!id) { abortPrefetch(); return; }
  const key = audioCacheKey(platform, id);
  if (audioCacheMb() <= 0 || audioCache.has(key)) { abortPrefetch(); return; }
  if (prefetchKey === key && prefetchController) return; // 这一首已经在下了
  abortPrefetch();
  const controller = new AbortController();
  prefetchController = controller;
  prefetchKey = key;
  const job = {
    key,
    title: item.title || "",
    artist: item.artist || "",
    bytes: 0,
    total: 0,
    startedAt: Date.now(),
    state: "resolving",
    error: "",
  };
  activePrefetchJob = job;
  try {
    // 预取只认「完整版」：拿不到完整版（只有试听/解析失败）就不占磁盘
    // 预取跟着音质设置走：设成 128k 时不该把整份无损也拖进缓存
    const resolved = await resolveMusicUrlForHost({
      source: platform,
      quality: playbackQuality(),
      musicInfo: itemMusicInfo(item, platform),
      record: false,
    });
    if (controller.signal.aborted) { finishPrefetchJob(job, "cancelled"); return; }
    if (!resolved.ok) {
      finishPrefetchJob(job, "skipped", { error: resolved.error || "解析失败" });
      autoPlayLog("prefetch-skip", { key, title: item.title || "", reason: resolved.error });
      return;
    }
    if (resolved.payload.previewOnly) {
      finishPrefetchJob(job, "skipped", { error: "只解析到试听片段" });
      autoPlayLog("prefetch-skip", { key, title: item.title || "", reason: "只解析到试听片段" });
      return;
    }
    job.state = "downloading";
    job.quality = resolved.payload.quality || "";
    job.sourceName = resolved.payload.sourceName || "";
    const stored = await downloadIntoAudioCache({
      key,
      url: resolved.payload.url,
      headers: resolved.payload.headers,
      meta: {
        title: item.title || "",
        artist: item.artist || "",
        sourceName: resolved.payload.sourceName || "",
        quality: resolved.payload.quality || "",
      },
      signal: controller.signal,
      onProgress: (written, total) => { job.bytes = written; job.total = total; },
    });
    if (controller.signal.aborted) { finishPrefetchJob(job, "cancelled"); return; }
    if (stored.ok) finishPrefetchJob(job, "done", { bytes: stored.size || job.bytes, total: stored.size || job.total });
    else finishPrefetchJob(job, "skipped", { error: stored.reason || "没能存进缓存" });
    autoPlayLog("prefetch-done", {
      key,
      title: item.title || "",
      ok: stored.ok,
      size: stored.size,
      sizeText: formatBytes(stored.size),
      evicted: stored.evicted.length,
      reason: stored.reason || "",
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!controller.signal.aborted) {
      finishPrefetchJob(job, "failed", { error: message });
      autoPlayLog("prefetch-failed", { key, title: item.title || "", error: message });
    } else {
      finishPrefetchJob(job, "cancelled");
    }
  } finally {
    if (prefetchController === controller) { prefetchController = null; prefetchKey = ""; }
  }
}

/** 缓存里的 /api/audio/<key> 正在被读时不要淘汰它。 */
function holdServingKey(key) {
  servingCacheKeys.set(key, (servingCacheKeys.get(key) || 0) + 1);
}
function releaseServingKey(key) {
  const next = (servingCacheKeys.get(key) || 0) - 1;
  if (next > 0) servingCacheKeys.set(key, next);
  else servingCacheKeys.delete(key);
}

/**
 * 随机热门模式下「下一首」本来要等当前播完才随机选。
 * 播放进度快到头时先选好并存起来，才能预取；到点直接用它。
 */
async function reserveAutoNext() {
  if (reservedAutoNext?.item) return reservedAutoNext;
  if (reservingAutoNext) return null;
  if (!autoPlayRuntimeEnabled() || !playback.current) return null;
  if (db.prepare("SELECT id FROM queue LIMIT 1").get()) return null;
  if (popularLoading) return null;
  reservingAutoNext = (async () => {
    try {
      const picked = await pickPopularItem();
      if (!picked) return null;
      // 选的过程中用户点歌 / 换歌了，这一份作废
      if (!playback.current || db.prepare("SELECT id FROM queue LIMIT 1").get()) return null;
      if (songKey(playback.current) === picked.identity) return null;
      reservedAutoNext = { item: picked.item, identity: picked.identity, source: picked.source, at: Date.now() };
      autoPlayLog("next-reserved", {
        identity: picked.identity,
        title: picked.item.title || "",
        artist: picked.item.artist || "",
        source: picked.item.sourceKey || "",
      });
      schedulePrefetch(0);
      return reservedAutoNext;
    } catch (error) {
      autoPlayLog("next-reserve-failed", { error: error instanceof Error ? error.message : String(error) });
      return null;
    } finally {
      reservingAutoNext = null;
    }
  })();
  return reservingAutoNext;
}

/** 取出预留的下一首（校验一下没过期、没被拉黑、不是正在放的这首）。 */
function takeReservedAutoNext() {
  const reserved = reservedAutoNext;
  reservedAutoNext = null;
  if (!reserved?.item) return null;
  if (Date.now() - reserved.at > 30 * 60_000) return null; // 放太久，重新选
  if (db.prepare("SELECT song_key FROM song_blacklist WHERE song_key = ?").get(reserved.identity)) return null;
  if (playback.current && songKey(playback.current) === reserved.identity) return null;
  return reserved;
}


/**
 * 房间曲库接口：收藏歌单 / 喜欢的音乐 / 我加的歌单 / 自建歌单。
 *
 * 读：任何人（包括还没 join 的），首屏要能立刻画出收藏。
 * 写：必须已进房间或持有主机令牌 —— 否则局域网里谁都能一键清空别人的收藏。
 * 每次写成功都 push 一条 `event: library`，各端拿快照整体替换，不做增量合并。
 */
async function handleLibraryApi(request, response, pathname, url) {
  const method = request.method;

  if (method === "GET" && pathname === "/api/library") {
    json(response, 200, library.snapshot());
    return true;
  }

  // 写权限：主机令牌直接放行（桌面版页面端口每次都变，会话可能刚过期）
  const writer = () => isHost(request, url) ? { role: "host" } : requireUser(request, response);

  const replaceMatch = pathname.match(/^\/api\/library\/(liked|fav-playlists|added-playlists)$/);
  if (method === "PUT" && replaceMatch) {
    if (!writer()) return true;
    // 「导入的歌单」每条带着整张歌单的曲目（上限 1MB/条），整份替换的请求体要跟着放宽
    const body = await readJson(request, replaceMatch[1] === "added-playlists" ? 16_000_000 : 2_000_000);
    const items = Array.isArray(body?.items) ? body.items : [];
    let snapshot;
    if (replaceMatch[1] === "liked") snapshot = library.replaceLiked(items);
    else if (replaceMatch[1] === "fav-playlists") snapshot = library.replaceFavPlaylists(items);
    else snapshot = library.replaceAddedPlaylists(items);
    broadcastLibrary(snapshot);
    json(response, 200, snapshot);
    return true;
  }

  if (method === "POST" && pathname === "/api/library/lists") {
    if (!writer()) return true;
    const body = await readJson(request, 10_000);
    try {
      const { id, snapshot } = library.createList(body?.name);
      broadcastLibrary(snapshot);
      json(response, 200, { ok: true, id, library: snapshot });
    } catch (error) {
      json(response, 400, { error: error.message });
    }
    return true;
  }

  const listMatch = pathname.match(/^\/api\/library\/lists\/([A-Za-z0-9_-]{4,64})(\/songs)?(?:\/(.+))?$/);
  if (listMatch) {
    if (!writer()) return true;
    const listId = listMatch[1];
    const isSongs = Boolean(listMatch[2]);
    const rest = listMatch[3] ? decodeURIComponent(listMatch[3]) : "";
    try {
      if (!isSongs && method === "PATCH") {
        const body = await readJson(request, 10_000);
        const snapshot = library.renameList(listId, body?.name);
        broadcastLibrary(snapshot);
        json(response, 200, snapshot);
        return true;
      }
      if (!isSongs && method === "DELETE") {
        const snapshot = library.deleteList(listId);
        broadcastLibrary(snapshot);
        json(response, 200, snapshot);
        return true;
      }
      if (isSongs && !rest && method === "POST") {
        const body = await readJson(request, 2_000_000);
        const result = library.addListSongs(listId, body?.items);
        broadcastLibrary(result.snapshot);
        json(response, 200, result);
        return true;
      }
      // 排序：body.keys 是目标顺序
      if (isSongs && !rest && method === "PUT") {
        const body = await readJson(request, 200_000);
        const snapshot = library.reorderList(listId, body?.keys);
        broadcastLibrary(snapshot);
        json(response, 200, snapshot);
        return true;
      }
      if (isSongs && rest && method === "DELETE") {
        const snapshot = library.removeListSong(listId, rest);
        broadcastLibrary(snapshot);
        json(response, 200, snapshot);
        return true;
      }
    } catch (error) {
      json(response, 400, { error: error.message });
      return true;
    }
    json(response, 405, { error: "不支持的请求方法" });
    return true;
  }

  json(response, 404, { error: "接口不存在" });
  return true;
}

/* ── 搜索历史 ────────────────────────────────────────────────────
   聚会里点歌最大的摩擦是打字：手里拿着手机、切输入法、歌名还记不全。
   记住「谁刚搜过什么」能直接把这个成本摊薄 —— 下一个人点一下就走。
   存房间级而不是本机：一起听的真相本来就在服务端，各端各存一份反而对不上。 */
const SEARCH_HISTORY_LIMIT = 200;
const SEARCH_TERM_MAX = 60;

function normalizeSearchTerm(raw) {
  return String(raw || "").replace(/\s+/g, " ").trim().slice(0, SEARCH_TERM_MAX);
}

function recordSearchHistory(term, platform, session) {
  const clean = normalizeSearchTerm(term);
  if (!clean) return null;
  // session 的字段名是 clientId / nickname（见 sessionFrom 的 SELECT 别名），
  // 写成 id / name 会永远落成「访客」——「谁搜的」这条信息就白存了。
  const userId = session?.clientId ? String(session.clientId) : "guest";
  const userName = session?.nickname ? String(session.nickname) : "访客";
  // 同一个人重复搜同一个词只更新时间戳，不在列表里堆一屏「晴天」。
  db.prepare(`
    INSERT INTO search_history (term, term_key, platform, user_id, user_name, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(term_key, user_id) DO UPDATE SET
      term = excluded.term,
      platform = excluded.platform,
      user_name = excluded.user_name,
      created_at = excluded.created_at
  `).run(clean, clean.toLowerCase(), String(platform || ""), userId, userName, Date.now());
  // 裁剪：只留最近 SEARCH_HISTORY_LIMIT 条
  db.prepare(`
    DELETE FROM search_history WHERE id NOT IN (
      SELECT id FROM search_history ORDER BY created_at DESC LIMIT ?
    )
  `).run(SEARCH_HISTORY_LIMIT);
  return { term: clean, platform: String(platform || ""), userName };
}

function searchSuggestions() {
  // 按词去重，只留每个词最近一次（连同最后搜它的那个人）。
  // 不这么做的后果：三个人先后搜「晴天」，下拉里就排三个「晴天」。
  const items = db.prepare(`
    SELECT id, term, platform, user_name AS userName, created_at AS at
    FROM search_history h
    WHERE id = (
      SELECT x.id FROM search_history x
      WHERE x.term_key = h.term_key
      ORDER BY x.created_at DESC LIMIT 1
    )
    ORDER BY created_at DESC
    LIMIT 12
  `).all();
  // 「房间里大家搜得最多的」：按小写聚合，取次数最多、最近搜过的排前面。
  const hot = db.prepare(`
    SELECT MIN(term) AS term, COUNT(*) AS count
    FROM search_history
    GROUP BY term_key
    ORDER BY count DESC, MAX(created_at) DESC
    LIMIT 8
  `).all();
  return { items, hot };
}

async function handleSearchHistoryApi(request, response, pathname, url) {
  const method = request.method;
  const writer = () => isHost(request, url)
    ? { role: "host", clientId: "", nickname: "" }
    : requireUser(request, response);

  if (method === "GET" && pathname === "/api/search/history") {
    // 历史里带用户名，不给没进房间的人看。
    if (!writer()) return true;
    json(response, 200, searchSuggestions());
    return true;
  }

  if (method === "POST" && pathname === "/api/search/history") {
    const session = writer();
    if (!session) return true;
    const body = await readJson(request, 4_000);
    try {
      const entry = recordSearchHistory(body?.term, body?.platform, session);
      json(response, 200, entry ? { ok: true, entry } : { ok: false, error: "搜索词是空的" });
    } catch (error) {
      json(response, 400, { error: error.message });
    }
    return true;
  }

  if (method === "DELETE" && pathname === "/api/search/history") {
    // 清空整间房的历史：管理员或播放主机。
    if (!writer()) return true;
    if (!isHost(request, url) && sessionFrom(request)?.role !== "admin") {
      json(response, 403, { error: "只有管理员能清空搜索历史" });
      return true;
    }
    db.prepare("DELETE FROM search_history").run();
    json(response, 200, searchSuggestions());
    return true;
  }

  const deleteMatch = pathname.match(/^\/api\/search\/history\/(\d{1,12})$/);
  if (method === "DELETE" && deleteMatch) {
    const session = writer();
    if (!session) return true;
    const id = Number(deleteMatch[1]);
    const row = db.prepare("SELECT user_id FROM search_history WHERE id = ?").get(id);
    if (!row) {
      json(response, 404, { error: "这条记录已经没了" });
      return true;
    }
    const mine = session.clientId && String(row.user_id) === String(session.clientId);
    if (!mine && !isHost(request, url) && session.role !== "admin") {
      json(response, 403, { error: "只能删自己搜过的" });
      return true;
    }
    db.prepare("DELETE FROM search_history WHERE id = ?").run(id);
    json(response, 200, searchSuggestions());
    return true;
  }

  json(response, 404, { error: "接口不存在" });
  return true;
}

/* ── 更新检查 ─────────────────────────────────────────────────────────
   为什么放在服务端而不是 Electron 主进程：
   主进程要改就得重打 app.asar，而前端是随 lan/ 一起替换的，改这里发版最省事；
   顺带浏览器版也能用（浏览器直连 GitHub API 会被 CORS 挡，服务端没有这个问题）。

   数据源是 GitHub Releases 的 latest。没配公网、或公司网络挡住 GitHub 时
   这个接口只会返回 error，不影响播放 —— 检查更新失败不该让软件用不了。
   ────────────────────────────────────────────────────────────────────── */
let updateCheckerInstance = null;

/** 懒加载：dataDir 在文件后半段才算出来，这里等第一次用到时再建 */
function updateChecker() {
  if (updateCheckerInstance) return updateCheckerInstance;
  updateCheckerInstance = createUpdateChecker({
    repo: UPDATE_REPO,
    currentVersion: APP_VERSION,
    cacheFile: path.join(dataDir, "update-cache.json"),
    log: (message) => console.log("[update]", message),
  });
  return updateCheckerInstance;
}

/** 供路由调用。force 仅播放主机可用（见 routeApi 的 /api/update）。 */
function updateInfo({ force = false } = {}) {
  return updateChecker().get({ force });
}

/**
 * 用系统默认浏览器打开链接。
 * 桌面壳把所有 will-navigate 和新窗口都拦掉了（见 main.js 的 setWindowOpenHandler），
 * 所以「去下载」只能由本机服务端代劳。只允许项目主页前缀，且仅限播放主机调用——
 * 否则同一 WiFi 下任何人都能借这台机器打开任意网页。
 */
function openInBrowser(target) {
  if (process.platform === "win32") {
    // start 的第一个空参数是窗口标题占位，少了它带引号的 URL 会被当成标题
    execFile("cmd", ["/c", "start", "", target], { windowsHide: true }, () => {});
    return;
  }
  if (process.platform === "darwin") {
    execFile("open", [target], () => {});
    return;
  }
  execFile("xdg-open", [target], () => {});
}

async function routeApi(request, response, url) {
  const pathname = url.pathname;

  // /api/state 是匿名可读的（手机端未入房前就要拿房间名/欢迎语），
  // 所以这里按身份分层：
  //   主机/管理员 → 完整（IP、下载目录、聊天）
  //   已入房用户 → 同上（房间里本来就看得见彼此，手机端也展示 IP 与聊天）
  //   匿名       → 脱敏（无 IP / 无聊天 / 无下载目录）
  if (request.method === "GET" && pathname === "/api/state") {
    const session = sessionFrom(request);
    const host = isHost(request, url);
    const privileged = host || Boolean(session && !session.banned);
    return json(response, 200, publicState({ privileged, manager: host }));
  }
  // 当前会话自己的公开成员 ID：老客户端本地只存了 token，升级后靠它把「是不是我点的歌」对上号。
  if (request.method === "GET" && pathname === "/api/me") {
    const session = sessionFrom(request);
    if (!session) return json(response, 401, { error: "请先进入房间" });
    const row = db.prepare("SELECT public_id FROM users WHERE client_id = ?").get(session.clientId);
    return json(response, 200, { memberId: row?.public_id || "", nickname: session.nickname || "", role: session.role });
  }
  // 自定义寄语字体（房间级共用）：任何端都能拉，用来注入 @font-face
  // URL 带真实扩展名（/api/blessing-font/blessing-custom.woff2），前端按扩展名选 format
  if (request.method === "GET" && (pathname === "/api/blessing-font" || pathname.startsWith("/api/blessing-font/"))) {
    if (serveBlessingFont(response, pathname)) return;
    return json(response, 404, { error: "没有自定义寄语字体" });
  }
  // r79 · 自定义默认专辑封面（控制台上传）：歌曲没有封面时各端用它显示；URL 带真实扩展名
  if (request.method === "GET" && (pathname === "/api/default-cover" || pathname.startsWith("/api/default-cover/"))) {
    if (serveDefaultCover(response, pathname)) return;
    return json(response, 404, { error: "没有自定义默认专辑封面" });
  }
  // 设置窗「关于」页与排障用：只给播放主机看（路径信息不该随便在局域网里发）。
  if (request.method === "GET" && pathname === "/api/info") {
    if (!isHost(request, url)) return json(response, 403, { error: "只有播放主机能看运行信息" });
    let cache = { count: 0, totalBytes: 0, capBytes: 0 };
    try { cache = audioCache.stats() || cache; } catch {}
    return json(response, 200, {
      version: LAN_VERSION,
      appVersion: APP_VERSION,
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      port,
      dataDir,
      dbFile: path.join(dataDir, "yiqi-lan.sqlite"),
      cacheFiles: cache.count || 0,
      cacheBytes: cache.totalBytes || 0,
      cacheCapBytes: cache.capBytes || 0,
      uptimeSeconds: Math.round((Date.now() - SERVER_STARTED_AT) / 1000),
      lanUrls: publicBaseUrl ? [connectUrl()] : lanAddresses.map((address) => `http://${address}:${port}/`),
    });
  }
  // 检查更新：读 GitHub Releases 的最新 tag 与 APP_VERSION 比对。
  // 桌面版启动后静默调一次（不带 force，走缓存与退避），「关于」页可手动 force 刷新。
  // force 只给播放主机：否则同一 WiFi 下谁都能把 60 次/小时的额度刷光。
  if (request.method === "GET" && pathname === "/api/update") {
    const force = url.searchParams.get("force") === "1" && isHost(request, url);
    return json(response, 200, await updateInfo({ force }));
  }
  // 打开项目主页/下载页：见 openInBrowser 的注释，只有播放主机能调
  if (request.method === "POST" && pathname === "/api/open-external") {
    if (!isHost(request, url)) return json(response, 403, { error: "只有播放主机能打开外部链接" });
    const body = await readJson(request).catch(() => null);
    const target = String(body?.url || "");
    if (!target.startsWith(`https://github.com/${UPDATE_REPO}`)) {
      return json(response, 400, { error: "只允许打开项目主页" });
    }
    openInBrowser(target);
    return json(response, 200, { ok: true, url: target });
  }
  // 设置窗「下载」页：下一首缓存的实时状态。
  // 只给播放主机 —— 这些是这台机器的磁盘占用，跟房间里的其他人无关。
  if (pathname === "/api/cache/jobs") {
    if (!isHost(request, url)) return json(response, 403, { error: "只有播放主机能看缓存任务" });
    if (request.method === "GET") {
      let stats = { capBytes: 0, totalBytes: 0, count: 0, entries: [] };
      try { stats = audioCache.stats() || stats; } catch {}
      return json(response, 200, {
        active: activePrefetchJob ? { ...activePrefetchJob } : null,
        recent: prefetchHistory.slice(0, 12),
        capBytes: stats.capBytes || 0,
        totalBytes: stats.totalBytes || 0,
        count: stats.count || 0,
        entries: stats.entries || [],
      });
    }
    if (request.method === "DELETE") {
      await audioCache.clear().catch(() => {});
      return json(response, 200, { ok: true });
    }
    return json(response, 405, { error: "不支持的请求方法" });
  }
  if (pathname.startsWith("/api/library")) {
    if (await handleLibraryApi(request, response, pathname, url)) return;
  }
  // 最近播放：数据一直在 playback_history 里攒着，但一直没给用户看的界面。
  // 按歌曲去重（同一首听 10 次只出现一次，带次数），取最近一次播放的元信息。
  if (request.method === "GET" && pathname === "/api/history") {
    const session = requireUser(request, response);
    if (!session) return;
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 80) || 80, 1), 200);
    const rows = db.prepare(`
      SELECT h.song_key AS key, h.item_json AS itemJson, h.played_at AS playedAt, t.plays AS plays
      FROM playback_history h
      JOIN (
        SELECT song_key, MAX(played_at) AS lastAt, COUNT(*) AS plays
        FROM playback_history GROUP BY song_key
      ) t ON t.song_key = h.song_key AND t.lastAt = h.played_at
      GROUP BY h.song_key
      ORDER BY h.played_at DESC
      LIMIT ?
    `).all(limit);
    const items = [];
    for (const row of rows) {
      let item = null;
      try { item = JSON.parse(row.itemJson); } catch { item = null; }
      if (!item) continue;
      items.push({
        key: row.key,
        title: String(item.title || ""),
        artist: String(item.artist || ""),
        cover: String(item.cover || item.picUrl || ""),
        duration: Number(item.duration) || 0,
        sourceKey: String(item.sourceKey || item.source || ""),
        plays: Number(row.plays) || 1,
        playedAt: Number(row.playedAt) || 0,
      });
    }
    return json(response, 200, { items });
  }

  // 历史里「再点一次」：直接拿当时存下的完整条目入队，
  // 客户端不用为了重播重新解析一遍音源。
  if (request.method === "POST" && pathname.startsWith("/api/history/") && pathname.endsWith("/requeue")) {
    const session = requireUser(request, response);
    if (!session) return;
    if (enqueueBlocked(request, url, session)) {
      return json(response, 403, { error: "管理员已关闭点歌，现在只有管理员和播放主机可以点歌" });
    }
    const historyKey = decodeURIComponent(pathname.slice("/api/history/".length, -"/requeue".length));
    const row = db.prepare("SELECT item_json FROM playback_history WHERE song_key = ? ORDER BY played_at DESC LIMIT 1").get(historyKey);
    if (!row) return json(response, 404, { error: "这首歌已经不在历史里了" });
    let item = null;
    try { item = sanitizeQueueItem(JSON.parse(row.item_json)); } catch { item = null; }
    if (!item) return json(response, 400, { error: "这首歌的记录不完整，用搜索重新点一次吧" });
    // 历史里存的是当时点歌的人；重播要算成现在按按钮的人
    item.requesterId = session.clientId;
    item.requesterName = session.nickname || "用户";
    const privileged = session.role === "admin" || isHost(request, url);
    const pushed = pushQueueItem({ session, item, privileged });
    if (!pushed.ok) return json(response, pushed.status, pushed);
    if (!playback.current) advancePlayback();
    else { broadcast(); schedulePrefetch(0); }
    return json(response, 201, { ok: true });
  }

  // /api/search/history 必须先于 /api/search 匹配，这里单独一钩子，不会吃掉搜索本身。
  if (pathname.startsWith("/api/search/history")) {
    if (await handleSearchHistoryApi(request, response, pathname, url)) return;
  }
  // 非官方歌单广场：首页用，四个平台各 8 张，10 分钟缓存
  if (request.method === "GET" && pathname === "/api/community/playlists") {
    const force = url.searchParams.get("refresh") === "1";
    return json(response, 200, await communityPlaylists(force));
  }
  // 单张社区歌单的完整曲目：点开卡片时按需拉
  if (request.method === "GET" && pathname.startsWith("/api/community/playlist/")) {
    const rest = decodeURIComponent(pathname.slice("/api/community/playlist/".length));
    const slash = rest.indexOf(COMMUNITY_KEY_SEP);
    const platform = slash > 0 ? rest.slice(0, slash) : "";
    const id = slash > 0 ? rest.slice(slash + 1) : "";
    if (!COMMUNITY_FETCHERS[platform] || !id) return json(response, 400, { error: "歌单地址不对" });
    try {
      const detail = await communityPlaylistDetail(platform, id);
      if (!detail) return json(response, 404, { error: "没有这张歌单" });
      return json(response, 200, detail);
    } catch (error) {
      return json(response, 502, { error: `读歌单失败：${error?.message || "平台没响应"}` });
    }
  }
  if (request.method === "GET" && pathname === "/api/chart/playlists") return json(response, 200, await chartPlaylists());
  // 单榜详情：影院版点开歌单卡片时取这一个榜的完整曲目
  if (request.method === "GET" && pathname.startsWith("/api/chart/playlist/")) {
    const key = decodeURIComponent(pathname.slice("/api/chart/playlist/".length));
    const detail = await chartPlaylistDetail(key);
    if (!detail) return json(response, 404, { error: "没有这个榜单" });
    return json(response, 200, detail);
  }

  if (request.method === "GET" && pathname === "/api/connect-qr.svg") {
    const address = connectUrl();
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

  if (request.method === "POST" && pathname === "/api/playlists/import") {
    try {
      const body = await readJson(request, 10_000);
      const sharedLink = String(body.url || "").trim();
      if (!sharedLink || sharedLink.length > 2_000) return json(response, 400, { error: "请粘贴有效的公开歌单分享链接" });
      const playlist = await importPublicPlaylist(sharedLink);
      const songs = Array.isArray(playlist.songs) ? playlist.songs.slice(0, 200) : [];
      if (!songs.length) return json(response, 404, { error: "歌单中没有可导入的公开歌曲" });
      return json(response, 200, {
        ...playlist,
        songs,
        imported: songs.length,
        warning: playlist.songs.length > 200 ? "歌单超过上限，仅导入前 200 首" : "",
      });
    } catch (error) {
      return json(response, 400, { error: error instanceof Error ? error.message : "公开歌单识别失败" });
    }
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

  if (request.method === "GET" && pathname.startsWith("/api/local-music/")) {
    const id = pathname.slice("/api/local-music/".length);
    serveLocalMusic(request, response, id);
    return;
  }

  // 本地歌曲目录：列主机「音乐下载目录」里的音频。目录清单只给播放主机/管理员，
  // 避免同一局域网里的访客把主机的文件夹结构看个遍。
  if (request.method === "GET" && pathname === "/api/local-folder") {
    if (!isHost(request, url)) return json(response, 403, { error: "只有播放主机能看到本地歌曲目录" });
    const root = downloadDir();
    const exists = (() => { try { return fs.statSync(root).isDirectory(); } catch { return false; } })();
    const files = exists ? scanLocalFolder(root) : [];
    files.sort((a, b) => b.mtime - a.mtime);
    return json(response, 200, {
      dir: root,
      exists,
      count: files.length,
      songs: files.map(localSongItem),
    });
  }

  // 直接播下载目录里的音频文件（带 Range，能拖进度条）
  if (request.method === "GET" && pathname === "/api/local-folder/audio") {
    serveLocalFolderAudio(request, response, url.searchParams.get("rel"));
    return;
  }

  // 预取下来的音频：换歌时主机直接播这里，不再依赖外网
  if (request.method === "GET" && pathname.startsWith("/api/audio/")) {
    serveCachedAudio(request, response, pathname.slice("/api/audio/".length));
    return;
  }

  if (request.method === "GET" && pathname.startsWith("/api/chat/file/")) {
    const id = pathname.slice("/api/chat/file/".length);
    serveChatFile(response, id);
    return;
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
      json(response, 404, { error: error instanceof Error ? error.message : "封面获取失败" });
    }
    return;
  }

  // 曲目自带 coverUrl 为空时的兜底：按 平台+歌曲 id 反查封面
  if (request.method === "GET" && pathname === "/api/cover/by-song") {
    try {
      const source = String(url.searchParams.get("source") || "").trim().toLowerCase();
      const id = String(url.searchParams.get("id") || "").trim();
      const title = String(url.searchParams.get("title") || "").trim();
      const artist = String(url.searchParams.get("artist") || "").trim();
      if (!/^[\w-]{1,64}$/.test(id)) throw new Error("歌曲 ID 不合法");
      let target = await coverUrlForSong(source, id);
      // 原平台（尤其酷我榜单/歌单）拿不到封面时，按歌名+歌手去网易云/QQ 反查兜底，
      // 这样即使酷我没图也能显示一张正常封面，而不是破图。
      if (!target && (title || artist)) {
        target = await crossSourceCover(title, artist);
      }
      if (!target) throw new Error("该歌曲没有可用封面");
      const cover = await coverFor(target);
      response.writeHead(200, {
        "content-type": cover.contentType,
        "content-length": cover.buffer.length,
        "cache-control": "public, max-age=604800, immutable",
      });
      response.end(cover.buffer);
    } catch (error) {
      // r79 · 歌曲实在没有可用封面 → 回控制台设置的自定义默认封面（没设置才 404）
      if (sendDefaultCover(response)) return;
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
    if (!/^[\p{L}\p{N}_\-\s]{1,16}$/u.test(requestedNickname)) {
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
    /**
     * SSE 的身份判定（2026-11-28）。
     *
     * EventSource 不能带自定义 header，所以主机/管理员用 query 传令牌：
     *   ?host=<hostToken>        播放主机
     *   ?token=<sessionToken>    普通会话（管理员登录后也是这条）
     * 判定不出身份的（匿名订阅）一律按访客下发脱敏状态。
     * 这里只用于决定「下发细节的多少」，不做权限控制，所以令牌出现在 query 里风险可控。
     */
    const queryHost = url.searchParams.get("host") || "";
    const queryToken = url.searchParams.get("token") || "";
    let privileged = false;
    let manager = false;
    if (queryHost && queryHost === hostToken) {
      privileged = true;
      manager = true;
    } else if (queryToken) {
      // 已入房的普通用户也拿完整状态（手机端点歌页要显示成员 IP 与聊天记录）；
      // 但只有管理员会话（以及上面的 hostToken）能看到原始 client_id。
      const s = sessionFromToken(queryToken);
      if (s && !s.banned) {
        privileged = true;
        manager = s.role === "admin";
      }
    } else if (isHost(request, url)) {
      // 带 header 的老客户端（admin.js 等）仍能拿到完整状态
      privileged = true;
      manager = true;
    }

    response.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    response.write(`event: state\ndata: ${JSON.stringify(publicState({ privileged, manager }))}\n\n`);
    const client = { response, privileged, manager };
    eventClients.add(client);
    const heartbeat = setInterval(() => {
      try { response.write(": ping\n\n"); } catch { clearInterval(heartbeat); eventClients.delete(client); }
    }, 25_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      eventClients.delete(client);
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
    // 拉黑判定必须在设备冲突之前：否则被拉黑的设备在会话过期后先吃到 device-conflict，
    // 客户端换个新 clientId 重试就能绕过拉黑
    const banned = db.prepare("SELECT client_id FROM user_blacklist WHERE client_id = ?").get(clientId);
    if (banned) return json(response, 403, { error: "该设备已被管理员拉黑" });
    // 设备标识只认「本人」：一个 clientId 已经建过用户行时，必须带着属于它的会话令牌
    // 才能再次入房/改昵称。否则任何人拿到别人的 clientId 就能重签会话顶替对方。
    // 客户端遇到 device-conflict 会换一个新的随机 clientId 重试（旧设备记录原样保留）。
    // 例外：旧会话过期（7 天没来）后 users 行还保留 30 天，原设备再回来要能认领自己的记录，
    // 否则换新 clientId 重试会撞「昵称已被使用」，老用户永远回不了自己的身份。
    // 仅当这个身份当前没有任何未过期会话、且请求昵称与原记录一致（或留空沿用原昵称）时才允许认领。
    const existingUser = db.prepare("SELECT client_id, nickname FROM users WHERE client_id = ?").get(clientId);
    let reclaiming = false;
    if (existingUser) {
      const proof = sessionFrom(request);
      if (!proof || proof.clientId !== clientId) {
        const activeSession = db.prepare("SELECT 1 AS ok FROM sessions WHERE client_id = ? AND last_seen >= ?").get(clientId, Date.now() - SESSION_TTL_MS);
        const sameNickname = !requestedNickname || requestedNickname.toLowerCase() === String(existingUser.nickname || "").toLowerCase();
        if (activeSession || !sameNickname) {
          return json(response, 409, { error: "这台设备已有加入记录，请刷新页面后重试", code: "device-conflict" });
        }
        reclaiming = true;
      }
    }
    if (requestedNickname && !/^[\p{L}\p{N}_\-\s]{1,16}$/u.test(requestedNickname)) {
      return json(response, 400, { error: "昵称需要 1–16 个文字、数字或空格" });
    }
    const ip = clientIp(request) || "未知IP";
    let nickname = requestedNickname || (reclaiming && existingUser.nickname ? String(existingUser.nickname) : ip);
    if (!requestedNickname) {
      let suffix = 2;
      while (db.prepare("SELECT client_id FROM users WHERE lower(nickname) = lower(?) AND client_id <> ?").get(nickname, clientId)) {
        nickname = `${ip} (${suffix})`;
        suffix += 1;
      }
    }
    const sameName = db.prepare("SELECT client_id FROM users WHERE lower(nickname) = lower(?) AND client_id <> ?").get(nickname, clientId);
    if (sameName) return json(response, 409, { error: "昵称已被使用，请换一个" });
    const now = Date.now();
    try {
      db.prepare(`
        INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip, public_id) VALUES (?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT(client_id) DO UPDATE SET nickname=excluded.nickname, last_seen=excluded.last_seen, ip=excluded.ip
      `).run(clientId, nickname, now, now, ip, newPublicId());
    } catch { return json(response, 409, { error: "昵称已被使用，请换一个" }); }
    const token = createSession(clientId, "user");
    const memberId = db.prepare("SELECT public_id FROM users WHERE client_id = ?").get(clientId)?.public_id || "";
    broadcast();
    return json(response, 201, { token, nickname, role: "user", memberId });
  }

  if (request.method === "POST" && pathname === "/api/admin/login") {
    const body = await readJson(request);
    const account = db.prepare("SELECT * FROM admin_account WHERE id = 1").get();

    /**
     * 登录限速（2026-11-28）。
     *
     * 原来只有 timingSafeEqual 比较，没有失败计数 —— 一个 admin/admin 默认口令
     * 在局域网里（甚至本项目曾用过的公网部署）几小时就会被扫到。
     * 策略：同一 IP 连续失败 5 次锁 60 秒，之后每次失败继续翻倍，上限 15 分钟；
     * 登录成功立刻清零。锁定时返回 429 并告诉客户端还要等多久。
     */
    const ip = clientIp(request) || "unknown";
    const nowLogin = Date.now();
    const attempt = loginAttempts.get(ip);
    if (attempt && attempt.lockedUntil > nowLogin) {
      const waitSec = Math.ceil((attempt.lockedUntil - nowLogin) / 1000);
      return json(response, 429, { error: `密码错误次数过多，请 ${waitSec} 秒后再试`, retryAfter: waitSec });
    }

    const candidate = passwordDigest(String(body.password || ""), account.password_salt);
    const validUser = crypto.timingSafeEqual(Buffer.from(sha256(String(body.username || ""))), Buffer.from(sha256(account.username)));
    const validPassword = crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(account.password_hash));
    if (!validUser || !validPassword) {
      const fails = (attempt?.fails || 0) + 1;
      const lockMs = fails >= 5 ? Math.min(15 * 60_000, 60_000 * 2 ** (fails - 5)) : 0;
      loginAttempts.set(ip, { fails, lockedUntil: nowLogin + lockMs });
      autoPlayLog("admin-login-failed", { ip, fails, lockedForMs: lockMs });
      return json(response, 401, { error: "管理员账号或密码错误" });
    }
    loginAttempts.delete(ip);

    const baseClientId = String(body.clientId || crypto.randomUUID());
    const clientId = `admin:${baseClientId}`;
    const now = Date.now();
    db.prepare("DELETE FROM users WHERE nickname = '管理员' AND client_id <> ?").run(clientId);
    db.prepare(`
      INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip, public_id) VALUES (?, '管理员', 0, ?, ?, ?, ?)
      ON CONFLICT(client_id) DO UPDATE SET nickname='管理员', banned=0, last_seen=excluded.last_seen, ip=excluded.ip
    `).run(clientId, now, now, clientIp(request), newPublicId());
    const token = createSession(clientId, "admin");
    const memberId = db.prepare("SELECT public_id FROM users WHERE client_id = ?").get(clientId)?.public_id || "";
    // mustChangePassword：仍是出厂默认口令（admin/admin）。前端据此强制弹「改口令」，
    // 不改就不让进管理功能——默认口令在局域网/公网都是最容易被扫到的入口。
    const mustChangePassword = passwordDigest("admin", account.password_salt) === account.password_hash;
    if (mustChangePassword) autoPlayLog("admin-login-default-password", { ip: clientIp(request) || "unknown" });
    return json(response, 200, { token, nickname: "管理员", role: "admin", host: true, mustChangePassword, memberId });
  }

  if (request.method === "POST" && pathname === "/api/host/session") {
    const body = await readJson(request);
    if (String(body.hostToken || "") !== hostToken) return json(response, 403, { error: "不是播放主机" });
    const clientId = String(body.clientId || crypto.randomUUID());
    const now = Date.now();
    db.prepare("DELETE FROM users WHERE nickname = '播放主机' AND client_id <> ?").run(clientId);
    db.prepare(`
      INSERT INTO users (client_id, nickname, banned, created_at, last_seen, ip, public_id) VALUES (?, '播放主机', 0, ?, ?, ?, ?)
      ON CONFLICT(client_id) DO UPDATE SET nickname='播放主机', banned=0, last_seen=excluded.last_seen, ip=excluded.ip
    `).run(clientId, now, now, clientIp(request), newPublicId());
    const token = createSession(clientId, "user");
    const memberId = db.prepare("SELECT public_id FROM users WHERE client_id = ?").get(clientId)?.public_id || "";
    return json(response, 200, { host: true, token, nickname: "播放主机", role: "user", roomName: setting("room_name", "一起听 · 局域网点歌房"), memberId });
  }


  if (request.method === "GET" && pathname === "/api/host/source") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以读取音源" });
    const code = setting("source_script", "");
    const revision = Number(setting("source_revision", "0")) || 0;
    const name = setting("source_name", "");
    // 一首音源都没导入时返回 404（以前回 200 + 空 code，前端据此误以为「已有音源」）
    if (!code) return json(response, 404, { error: "还没有导入音源", code: "no-source", revision, name });
    return json(response, 200, { revision, name, code });
  }

  if (request.method === "POST" && pathname === "/api/music-url") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以解析音源地址" });
    const body = await readJson(request, 200_000);
    const source = String(body.source || "");
    // 前端会带上当前生效的档位（可能因为网络差临时降过档）；没带就用设置里的默认档
    const quality = body.quality ? normalizeResolveQuality(body.quality) : playbackQuality();
    const musicInfo = body.musicInfo && typeof body.musicInfo === "object" ? body.musicInfo : {};
    // 上一首播放时预取下来的整份文件：直接回本地地址，换歌那一下不再等外网
    const cached = cachedAudioPayload(source, quality, musicInfo);
    if (cached) {
      rememberResolvedSource(cached.sourceInfo, musicInfo);
      return json(response, 200, cached.payload);
    }
    const resolved = await resolveMusicUrlForHost({
      source,
      quality,
      musicInfo,
      excludeSourceIds: body.excludeSourceIds,
      record: true,
    });
    if (!resolved.ok) return json(response, resolved.status || 502, { error: resolved.error });
    return json(response, 200, resolved.payload);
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
    // v11：B站是独立分区，不混进「全部平台」。音乐平台（QQ/网易/酷我/酷狗/咪咕）
    // 仍然按 all 合并；只有显式选「哔哩哔哩」时才单独查 B站。
    if (platform === "bili") {
      const items = await searchBilibili(query).catch(() => []);
      return json(response, 200, { songs: items });
    }
    const songs = await searchMusic(query, platform === "all" ? "all" : platform);
    return json(response, 200, { songs: Array.isArray(songs) ? songs : [] });
  }

  if (request.method === "GET" && pathname === "/api/bilibili/search") {
    const query = String(url.searchParams.get("q") || "").trim();
    if (!query) return json(response, 400, { error: "请输入B站内容关键词" });
    return json(response, 200, { items: await searchBilibili(query) });
  }

  if (request.method === "GET" && pathname.startsWith("/api/bilibili/resolve/")) {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以解析 bilibili 音频" });
    const bvid = pathname.slice("/api/bilibili/resolve/".length);
    try {
      const resolved = await resolveBilibiliAudio(bvid);
      return json(response, 200, {
        audioUrl: `/api/bilibili/audio/${encodeURIComponent(bvid)}`,
        duration: resolved.duration,
      });
    } catch (error) {
      return json(response, 502, { error: error instanceof Error ? error.message : "bilibili 音频解析失败" });
    }
  }

  if (request.method === "GET" && pathname.startsWith("/api/bilibili/audio/")) {
    const bvid = pathname.slice("/api/bilibili/audio/".length);
    try {
      await proxyBilibiliAudio(request, response, bvid);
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
      // forceSearch：绕过空结果缓存再抓一遍本源（r79 起不再自动跨源借词，见 /api/lyrics/search）
      const result = await lyricsFor(body.item, { forceSearch: Boolean(body.forceSearch) });
      return json(response, 200, {
        lyric: result.lyric,
        tlyric: result.tlyric,
        yrc: result.yrc || "",
        ytlrc: result.ytlrc || "",
        translationEnabled: lyricsConfig().translationEnabled,
        source: body.item?.sourceKey || "",
        // r79 · 当前用的是不是自定义歌词（上传的 / 搜索结果里挑的）：前端据此显示「删除歌词」
        custom: Boolean(result.custom),
        customKind: result.customKind || "",
        customOrigin: result.customOrigin || "",
        customUploader: result.customUploader || "",
        customUpdatedAt: result.customUpdatedAt || 0,
      });
    } catch (error) {
      return json(response, 200, { lyric: "", tlyric: "", yrc: "", ytlrc: "", error: error instanceof Error ? error.message : "歌词获取失败" });
    }
  }

  // r79 · 「找一下歌词」：列出各平台的候选歌词（含预览），由用户点选后才用。
  // 返回的 lyric/tlyric/yrc/ytlrc 可以直接回传给 POST /api/lyrics/custom（kind:"search"）保存。
  if (request.method === "POST" && pathname === "/api/lyrics/search") {
    const body = await readJson(request);
    const item = body.item;
    if (!item || item.type !== "music" || !String(item.title || "").trim()) {
      return json(response, 400, { error: "缺少歌曲信息" });
    }
    try {
      const found = await searchLyricCandidates(item);
      return json(response, 200, { ok: true, query: found.query, results: found.results });
    } catch (error) {
      return json(response, 502, { error: error instanceof Error ? error.message : "歌词搜索失败" });
    }
  }

  // v31 · 自定义歌词上传：标准 LRC（[mm:ss.xx] 歌词），按歌存库，所有端都吃到。
  // 校验只认「至少带一条时间轴」——纯文本没法跟播放进度对齐，直接拒掉。
  // r79 · 也接收从搜索结果里挑的那份（kind:"search" + origin 来源说明 + 译文/逐字轨）。
  if (request.method === "POST" && pathname === "/api/lyrics/custom") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request, 2_000_000);
    const item = body.item;
    const text = String(body.lyric || "");
    if (!item || item.type !== "music") return json(response, 400, { error: "缺少歌曲信息" });
    if (!text.trim()) return json(response, 400, { error: "歌词内容是空的" });
    if (text.length > 300_000) return json(response, 413, { error: "歌词文件太大了" });
    if (!/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text)) {
      return json(response, 400, { error: "没识别到时间轴，请上传标准 LRC 格式（[mm:ss.xx] 歌词）" });
    }
    const tlyric = String(body.tlyric || "");
    const yrc = String(body.yrc || "");
    const ytlrc = String(body.ytlrc || "");
    if (tlyric.length > 300_000 || yrc.length > 600_000 || ytlrc.length > 600_000) {
      return json(response, 413, { error: "歌词文件太大了" });
    }
    const kind = body.kind === "search" ? "search" : "upload";
    const origin = String(body.origin || "").trim().replace(/\s+/g, " ").slice(0, 200);
    const uploader = session.nickname || "用户";
    const updatedAt = Date.now();
    const key = songKey(item);
    db.prepare("INSERT INTO custom_lyrics (song_key, lyric, tlyric, yrc, ytlrc, uploader, kind, origin, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(song_key) DO UPDATE SET lyric = excluded.lyric, tlyric = excluded.tlyric, yrc = excluded.yrc, ytlrc = excluded.ytlrc, uploader = excluded.uploader, kind = excluded.kind, origin = excluded.origin, updated_at = excluded.updated_at")
      .run(key, text, tlyric, yrc, ytlrc, uploader, kind, origin, updatedAt);
    lyricsCache.delete(key);
    broadcast();
    return json(response, 200, {
      ok: true,
      custom: true,
      customKind: kind,
      customOrigin: origin,
      customUploader: uploader,
      customUpdatedAt: updatedAt,
    });
  }

  if (request.method === "DELETE" && pathname === "/api/lyrics/custom") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const item = body.item;
    if (!item || item.type !== "music") return json(response, 400, { error: "缺少歌曲信息" });
    db.prepare("DELETE FROM custom_lyrics WHERE song_key = ?").run(songKey(item));
    lyricsCache.delete(songKey(item));
    broadcast();
    return json(response, 200, { ok: true });
  }

  // v31.3 · 竖轨寄语：无译文/纯音乐时右缘显示的 AI 短句（与封面寄语同缓存同开关）
  if (request.method === "POST" && pathname === "/api/blessing/rail") {
    const session = requireUser(request, response);
    if (!session) return;
    const body = await readJson(request);
    const result = await railBlessingFor(body.item);
    return json(response, 200, result);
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
    if (enqueueBlocked(request, url, session)) {
      return json(response, 403, { error: "管理员已关闭点歌，现在只有管理员和播放主机可以点歌" });
    }
    const body = await readJson(request, 5_000_000);
    const items = Array.isArray(body.items) ? body.items.slice(0, 200) : [];
    if (!items.length) return json(response, 400, { error: "歌单中没有可点播的歌曲" });
    // 批量入队以前完全绕过「每人上限」：一次塞 200 首就能把整个队列占满。
    // 管理员/播放主机依旧不限；普通用户从当前已排队数开始算，到上限后剩余条目记 skipped。
    const privileged = session.role === "admin" || isHost(request, url);
    const limit = privileged ? 0 : queuePerUserLimit();
    let pending = privileged ? 0 : pendingQueueCount(session.clientId);
    let added = 0;
    let skipped = 0;
    let limitHit = false;
    const bulkNote = sanitizeQueueNote(body.note);
    const insert = db.prepare("INSERT INTO queue (song_key, item_json, requester_id, requester_name, pinned, priority, sort_index, created_at, note) VALUES (?, ?, ?, ?, 0, 0, (SELECT COALESCE(MAX(sort_index), 0) + 1 FROM queue), ?, ?)");
    // 批量点歌同样去重：已有队列里的、正在播的、本批次内重复的都算 skipped
    const batchKeys = new Set(db.prepare("SELECT song_key FROM queue").all().map((row) => row.song_key));
    if (playback.current) batchKeys.add(songKey(playback.current));
    db.exec("BEGIN IMMEDIATE");
    try {
      for (let index = 0; index < items.length; index += 1) {
        if (limit > 0 && pending >= limit) {
          limitHit = true;
          skipped += items.length - index;
          break;
        }
        const rawItem = items[index];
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
        if (batchKeys.has(key)) {
          skipped += 1;
          continue;
        }
        batchKeys.add(key);
        insert.run(key, JSON.stringify(item), session.clientId, session.nickname || "用户", Date.now() + added, bulkNote);
        added += 1;
        pending += 1;
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    if (!added && limitHit) {
      return json(response, 429, {
        error: `你已经有 ${pending} 首在排队了，等播完几首再点`,
        code: "queue-limit",
        pending,
        limit,
        added,
        skipped,
        limitHit,
      });
    }
    if (!added) return json(response, 400, { error: "歌单歌曲均无效、重复或已被拉黑" });
    if (!playback.current) advancePlayback();
    else { broadcast(); schedulePrefetch(0); }
    return json(response, 201, { ok: true, added, skipped, limitHit });
  }

  if (request.method === "POST" && pathname === "/api/queue") {
    const session = requireUser(request, response);
    if (!session) return;
    if (enqueueBlocked(request, url, session)) {
      return json(response, 403, { error: "管理员已关闭点歌，现在只有管理员和播放主机可以点歌" });
    }
    const body = await readJson(request);
    let item;
    try { item = sanitizeQueueItem(body.item); } catch (error) { return json(response, 400, { error: error.message }); }
    if (!item) return json(response, 400, { error: "内容信息不完整" });
    // 管理员和播放主机不受每人上限限制 —— 他们要能救场
    const privileged = session.role === "admin" || isHost(request, url);
    const pushed = pushQueueItem({ session, item, playNext: body.position === "next", privileged, note: body.note });
    if (!pushed.ok) return json(response, pushed.status, pushed);
    if (!playback.current) advancePlayback();
    else { broadcast(); schedulePrefetch(0); }
    return json(response, 201, { ok: true });
  }

  // 队列拖拽排序：只改 sort_index，不动 priority ——
  // 「下一首播放」和「置顶」是语义，拖拽只是同层内的先后。
  if (request.method === "PUT" && pathname === "/api/queue/order") {
    const session = requireUser(request, response);
    if (!session) return;
    if (!(session.role === "admin" || isHost(request, url))) {
      return json(response, 403, { error: "只有管理员或播放主机可以调整播放顺序" });
    }
    const body = await readJson(request, 400_000);
    const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isInteger) : [];
    if (!ids.length) return json(response, 400, { error: "顺序列表是空的" });
    const known = new Set(db.prepare("SELECT id FROM queue").all().map((row) => row.id));
    const valid = ids.filter((id) => known.has(id));
    if (!valid.length) return json(response, 400, { error: "这些歌都已经不在队列里了" });
    db.exec("BEGIN IMMEDIATE");
    try {
      const update = db.prepare("UPDATE queue SET sort_index = ? WHERE id = ?");
      valid.forEach((id, index) => update.run(index, id));
      // 没出现在 ids 里的（比如别人刚点进来的）统一排到最后，别丢
      let tail = valid.length;
      for (const id of known) {
        if (!valid.includes(id)) { update.run(tail, id); tail += 1; }
      }
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      return json(response, 500, { error: `调整顺序失败：${error instanceof Error ? error.message : String(error)}` });
    }
    broadcast();
    const manager = isHost(request, url) || session.role === "admin";
    return json(response, 200, { ok: true, state: publicState({ privileged: true, manager }) });
  }

  if (request.method === "DELETE" && pathname === "/api/queue") {
    // 一键清空队列：只删等待播放的队列行，正在播放的这首不动。
    // 和「移除单曲」的权限保持一致：只有管理员（或管理员开放了普通用户管理权限）和播放主机能清。
    const session = requireUser(request, response);
    if (!session) return;
    if (!isHost(request, url) && !canUseAdmin(session)) {
      return json(response, 403, { error: "只有管理员或播放主机可以清空队列" });
    }
    const result = db.prepare("DELETE FROM queue").run();
    const cleared = Number(result.changes) || 0;
    broadcast();
    schedulePrefetch(0);
    const manager = isHost(request, url) || session.role === "admin";
    return json(response, 200, { ok: true, cleared, state: publicState({ privileged: true, manager }) });
  }

  if (request.method === "DELETE" && pathname.startsWith("/api/queue/")) {
    const session = requireUser(request, response);
    if (!session) return;
    const id = Number(pathname.split("/").pop());
    // 归属校验（2026-11-28）：这里原来只校验「登录了」，导致任何访客都能删任何人的歌。
    // 配合「每人排队上限 5 首」的限制，一个人可以把别人的歌全清掉、给自己腾位置。
    // 语义定为：自己的歌随便删；管理员/播放主机可代删（KTV 房主管理场景）；
    // 普通客人删别人的歌 → 403。
    const row = Number.isFinite(id)
      ? db.prepare("SELECT id, requester_id FROM queue WHERE id = ?").get(id)
      : null;
    if (!row) return json(response, 404, { error: "这首歌已经不在队列里了" });
    const isMine = row.requester_id === session.clientId;
    if (!isMine && !canUseAdmin(session) && !isHost(request, url)) {
      return json(response, 403, { error: "只能删除自己点的歌" });
    }
    db.prepare("DELETE FROM queue WHERE id = ?").run(id);
    // v11：删完立刻把最新整份状态回给请求方（不依赖 SSE 是否连着），
    // 前端拿这份 state 直接 renderState，歌曲就会从浮层消失，不再「一直在显示」。
    broadcast();
    const manager = isHost(request, url) || session.role === "admin";
    return json(response, 200, { ok: true, state: publicState({ privileged: true, manager }) });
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

  if (request.method === "POST" && pathname === "/api/playback/mode") {
    const session = requireUser(request, response);
    if (!session) return;
    if (!isHost(request, url) && !canUseAdmin(session) && setting("allow_play_mode", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭普通用户切换播放模式" });
    }
    if (!isHost(request, url) && !canUseAdmin(session) && setting("allow_skip", "1") !== "1") {
      return json(response, 403, { error: "管理员已禁止普通用户修改播放模式" });
    }
    const body = await readJson(request);
    const mode = String(body.mode || "");
    if (!PLAY_MODES.includes(mode)) return json(response, 400, { error: "不支持的播放模式" });
    if (mode === "repeat-one" && setting("allow_repeat_one", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭单曲循环" });
    }
    setPlayMode(mode);
    broadcast();
    return json(response, 200, { ok: true, playMode: mode, playModeLabels: PLAY_MODE_LABELS });
  }

  if (request.method === "POST" && pathname === "/api/playback/volume") {
    const session = requireUser(request, response);
    if (!session) return;
    // 音量默认允许任何房内用户遥控（手机上也能调）；管理员可以关掉。
    if (!isHost(request, url) && !canUseAdmin(session) && setting("allow_remote_volume", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭远程调节音量" });
    }
    const body = await readJson(request, 2_000);
    const value = Number(body.volume);
    if (!Number.isFinite(value)) return json(response, 400, { error: "音量数值无效" });
    const level = boundedInteger(value, volumeLevel(), 0, 100);
    setSetting("volume", String(level));
    broadcast();
    return json(response, 200, { ok: true, volume: level });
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
    // 老接口：true 进单曲循环，false 回顺序播放
    setPlayMode(enabled ? "repeat-one" : "order");
    broadcast();
    return json(response, 200, { ok: true, repeatOne: enabled, playMode: playMode() });
  }

  if (request.method === "POST" && pathname === "/api/playback/quality") {
    const session = requireUser(request, response);
    if (!session) return;
    // 音质是「这台机器放什么码率」的事，只有播放主机和管理员能改。
    // 普通访客改了也影响不到别人耳机里的声音，索性不给入口。
    if (!isHost(request, url) && !canUseAdmin(session)) {
      return json(response, 403, { error: "只有播放主机可以调节音质" });
    }
    const body = await readJson(request);
    const quality = normalizePlaybackQuality(body.quality);
    setSetting("playback_quality", quality);
    broadcast();
    return json(response, 200, { ok: true, playbackQuality: quality, labels: PLAYBACK_QUALITY_LABELS });
  }

  if (request.method === "POST" && pathname === "/api/song/qualities") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以探测音质" });
    if (setting("download_enabled", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭歌曲下载" });
    }
    const body = await readJson(request, 200_000);
    const item = body.item && typeof body.item === "object" ? body.item : null;
    if (!item) return json(response, 400, { error: "缺少歌曲信息" });
    const probed = await probeSongQualities(item, { useCache: body.refresh !== true });
    if (!probed.ok) return json(response, 502, { error: probed.error });
    return json(response, 200, {
      ok: true,
      songKey: probed.songKey,
      // 只回展示需要的字段；直链留在服务端，下载时再取
      qualities: probed.entries.map((entry) => ({
        quality: entry.quality,
        label: entry.label,
        code: entry.code,
        size: entry.size,
        sizeText: entry.sizeText,
        sourceName: entry.sourceName,
      })),
      downloadDir: downloadDir(),
    });
  }

  if (request.method === "POST" && pathname === "/api/song/download") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可以下载歌曲" });
    if (setting("download_enabled", "1") !== "1") {
      return json(response, 403, { error: "管理员已关闭歌曲下载" });
    }
    const body = await readJson(request, 200_000);
    const item = body.item && typeof body.item === "object" ? body.item : null;
    const wanted = normalizePlaybackQuality(body.quality);
    if (!item) return json(response, 400, { error: "缺少歌曲信息" });
    const probed = await probeSongQualities(item);
    if (!probed.ok) return json(response, 502, { error: probed.error });
    const hit = probed.entries.find((entry) => entry.quality === wanted);
    if (!hit) {
      const have = probed.entries.map((entry) => entry.label).join(" / ") || "无";
      return json(response, 404, { error: `音源没有「${PLAYBACK_QUALITY_LABELS[wanted] || wanted}」这一档，可用：${have}` });
    }
    try {
      const fileName = `${hit.sourceName ? `[${hit.sourceName}] ` : ""}${item.title || "未命名"}${item.artist ? ` - ${item.artist}` : ""}`;
      const saved = await saveDownloadFile({
        url: hit.url,
        headers: hit.headers,
        fileName,
      });
      console.info(`[download] ${new Date().toISOString()} ${hit.quality} ${saved.sizeText} -> ${saved.file}`);
      return json(response, 200, {
        ok: true,
        quality: hit.quality,
        label: hit.label,
        file: saved.file,
        fileName: path.basename(saved.file),
        size: saved.size,
        sizeText: saved.sizeText,
        downloadDir: downloadDir(),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return json(response, 502, { error: `下载失败：${message}` });
    }
  }

  if (request.method === "POST" && pathname === "/api/download/settings") {
    const session = requireUser(request, response);
    if (!session) return;
    // 下载是「往这台机器硬盘里写东西」，和音质一样归播放主机与管理员管
    if (!isHost(request, url) && !canUseAdmin(session)) {
      return json(response, 403, { error: "只有播放主机可以修改下载设置" });
    }
    const body = await readJson(request);
    if (typeof body.enabled === "boolean") setSetting("download_enabled", body.enabled ? "1" : "0");
    if (typeof body.dir === "string") {
      setSetting("download_dir", body.dir.trim().slice(0, 400));
      songQualityCache.clear();
    }
    broadcast();
    return json(response, 200, {
      ok: true,
      downloadEnabled: setting("download_enabled", "1") === "1",
      downloadDir: downloadDir(),
    });
  }

  if (request.method === "POST" && pathname === "/api/playback/seek") {
    const session = requireUser(request, response);
    if (!session) return;
    // 拖动进度条本质上和切歌一样是「让别人正在听的东西跳走」，所以跟切歌共用权限开关：
    // 管理员关掉切歌后，普通用户也不能靠拖进度条绕过。
    if (setting("allow_seek", "0") !== "1") {
      return json(response, 403, { error: "管理员已关闭进度条拖动" });
    }
    if (!playback.current) return json(response, 400, { error: "当前没有正在播放的歌曲" });
    const body = await readJson(request);
    const target = Math.max(0, Number(body.position) || 0);
    const duration = Number(playback.duration) || 0;
    // 夹在 [0, duration] 内：拖动越界、duration 还没解析出来时都往回收
    const position = duration > 0 ? Math.min(target, Math.max(0, duration - 0.25)) : target;
    // 关键是 startedAt 和 position 必须成对更新：手机端和 TV 都靠
    // 「position + (now - startedAt)」推算当前进度，只改一个会让所有只读端错位。
    playback = {
      ...playback,
      // seed 是给播放主机看的「这次跳转要落到哪」，主机执行完 currentTime 跳转后
      // 会在 status 里把 id 回传（seekEcho），服务端凭这个精确撤销，见下方 status 处理
      seekSeed: { id: crypto.randomUUID(), position, at: Date.now(), by: session.nickname || "" },
      position,
      startedAt: playback.status === "playing" ? Date.now() - position * 1000 : 0,
      updatedAt: Date.now(),
    };
    broadcast();
    return json(response, 200, { ok: true, position, duration });
  }

  if (request.method === "POST" && pathname === "/api/playback/replay") {
    const session = requireUser(request, response);
    if (!session) return;
    if (!playback.current) return json(response, 400, { error: "当前没有可以重播的歌曲" });
    // 重播只重置当前这首的播放进度，不动队列、不换歌
    playback = {
      ...playback,
      playbackId: crypto.randomUUID(),
      status: "loading",
      startedAt: 0,
      position: 0,
      duration: 0,
      // 重播会重新解析地址，旧的播放音源先清掉，等 /api/music-url 回报新的
      resolvedSource: null,
      updatedAt: Date.now(),
    };
    // 重播 = 重新播放：寄语也要重新计时显示一遍（命中缓存 500ms 后广播，不挡播放）
    clearBlessing();
    void generateBlessingFor(playback.current);
    broadcast();
    return json(response, 200, { ok: true, title: playback.current?.title || "" });
  }

  if (request.method === "POST" && pathname === "/api/playback/ended") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可更新播放状态" });
    const body = await readJson(request);
    const repeatCurrent = playMode() === "repeat-one" && playback.current && body.reason !== "error";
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
      // 单曲循环重播同一首：寄语也重新计时显示一遍
      clearBlessing();
      void generateBlessingFor(playback.current);
      broadcast();
    } else advancePlayback();
    return json(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/playback/status") {
    if (!isHost(request, url)) return json(response, 403, { error: "仅播放主机可更新播放状态" });
    const body = await readJson(request);
    const now = Date.now();
    const prevPlayback = playback;
    const prevSeekId = prevPlayback.seekSeed?.id || "";
    playback = {
      ...playback,
      status: ["playing", "paused", "loading", "error"].includes(body.status) ? body.status : playback.status,
      startedAt: Number.isFinite(Number(body.startedAt)) ? Math.max(0, Number(body.startedAt)) : playback.startedAt,
      position: Math.max(0, Number(body.position) || 0),
      duration: Number.isFinite(Number(body.duration)) ? Math.max(0, Number(body.duration)) : playback.duration,
      updatedAt: now,
    };
    // seekSeed 是「请主机跳到这个位置」的一次性指令。主机照做后会在 status 里带上
    // seekEcho（就是 seed 的 id），靠它精确撤销 —— 不能用「位置接近」来判断：
    // 拖 1 秒内的位置时，主机还没跳完，位置本来就接近，会被误判成已执行。
    // 10 秒还没回执（主机离线、卡住）也撤掉，免得到处都是陈年指令。
    let seekCleared = false;
    if (playback.seekSeed) {
      const echoed = body.seekEcho && body.seekEcho === prevSeekId;
      if (echoed || now - playback.seekSeed.at > 10_000) {
        delete playback.seekSeed;
        seekCleared = true;
      }
    }
    if (playback.status === "playing") recordPlaybackHistory(playback.current);
    // 随机热门：快播完了就提前把下一首选好并预取，到点直接切（这段是异步的，不挡回报）
    if (playback.status === "playing" && playback.current && autoPlayRuntimeEnabled()) {
      const duration = Number(playback.duration) || 0;
      const remaining = duration - (Number(playback.position) || 0);
      if (duration > 0 && remaining > 0 && remaining <= 90 && !reservedAutoNext) {
        if (!db.prepare("SELECT id FROM queue LIMIT 1").get()) void reserveAutoNext();
      }
    }
    // 播放主机每 5 秒一次的心跳里，位置和 startedAt 只是跟着走，状态本身没变。
    // 以前每收到一次 status 就 broadcast()：三套身份各序列化一遍 publicState（十几条
    // SQLite 查询 + 队列/成员/聊天全量 JSON），所有 SSE 客户端（含主机自己）每秒
    // 解析并重绘一次 —— 这是播放时界面和歌词发顿的主要来源之一。
    // 现在只在真正可见的变化时广播；纯心跳最多每 3.5 秒兜底广播一次，
    // 让只读端（TV / 手机 / 桌面歌词）仍能拿到新的对时锚点。
    const statusChanged = playback.status !== prevPlayback.status;
    const durationChanged = Math.abs((Number(playback.duration) || 0) - (Number(prevPlayback.duration) || 0)) > 0.25;
    const echoedSeek = Boolean(body.seekEcho && body.seekEcho === prevSeekId);
    // 主机在本地直接拖了进度 / 重播同一首（没走 /api/playback/seek）时，位置会明显偏离原时间线
    const expectedPosition = prevPlayback.status === "playing" && prevPlayback.startedAt
      ? (Number(prevPlayback.position) || 0) + Math.max(0, now - (Number(prevPlayback.updatedAt) || now)) / 1000
      : null;
    const jumped = expectedPosition !== null && playback.status === "playing"
      && Math.abs((Number(playback.position) || 0) - expectedPosition) > 2.5;
    const pausedPositionChanged = playback.status === "paused" && prevPlayback.status === "paused"
      && Math.abs((Number(playback.position) || 0) - (Number(prevPlayback.position) || 0)) > 1;
    const heartbeatDue = now - lastPlaybackBroadcastAt >= 3500;
    if (statusChanged || durationChanged || echoedSeek || seekCleared || jumped || pausedPositionChanged || heartbeatDue) {
      lastPlaybackBroadcastAt = now;
      broadcast();
    }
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
    if (target.protocol !== "https:" || !sourceProxyHosts.has(target.hostname.toLowerCase())) {
      return json(response, 403, { error: "该音源服务不在兼容列表中" });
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
    const sensitiveAdminRoute = pathname.startsWith("/api/admin/source") || pathname === "/api/admin/account"
      || pathname.startsWith("/api/admin/netease/");
    const admin = sensitiveAdminRoute ? requireAdmin(request, response) : requireAdminCapable(request, response);
    if (!admin) return;

    // —— 网易云扫码登录（扫码成功 MUSIC_U 自动存进 netease_cookie，歌词逐字轨即生效）——
    if (request.method === "POST" && pathname === "/api/admin/netease/qr") {
      try {
        const unikey = await neteaseQrKey();
        // 二维码内容：网易云 App 扫码即确认登录
        return json(response, 200, { ok: true, key: unikey, qrUrl: `https://music.163.com/login?codekey=${unikey}` });
      } catch (error) {
        return json(response, 502, { error: error instanceof Error ? error.message : "获取登录二维码失败" });
      }
    }

    if (request.method === "GET" && pathname === "/api/admin/netease/qr/check") {
      const key = new URL(request.url, "http://x").searchParams.get("key") || "";
      if (!key) return json(response, 400, { error: "缺少 key" });
      try {
        const result = await neteaseQrCheck(key);
        if (result.code === 803 && result.musicU) {
          setSetting("netease_cookie", result.musicU.slice(0, 1000));
          clearLyricsCache();
          const account = await neteaseAccountInfo(result.musicU).catch(() => null);
          return json(response, 200, { code: 803, ok: true, account });
        }
        if (result.code === 800) return json(response, 200, { code: 800, message: "二维码已过期" });
        if (result.code === 802) return json(response, 200, { code: 802, message: "已扫码，请在手机上确认" });
        return json(response, 200, { code: result.code || 801, message: "等待扫码" });
      } catch (error) {
        return json(response, 502, { error: error instanceof Error ? error.message : "登录状态查询失败" });
      }
    }

    if (request.method === "GET" && pathname === "/api/admin/netease/account") {
      const cookieValue = setting("netease_cookie", "");
      if (!cookieValue.trim()) return json(response, 200, { loggedIn: false });
      try {
        const account = await neteaseAccountInfo(cookieValue);
        if (!account) return json(response, 200, { loggedIn: false });
        return json(response, 200, { loggedIn: true, account });
      } catch {
        return json(response, 200, { loggedIn: false });
      }
    }

    if (request.method === "DELETE" && pathname === "/api/admin/netease/account") {
      setSetting("netease_cookie", "");
      clearLyricsCache();
      return json(response, 200, { ok: true });
    }

    // 手动重写当前这首歌的寄语：清掉缓存后现调一次，方便用户换一句不满意的
    if (request.method === "POST" && pathname === "/api/admin/ai-blessing/regenerate") {
      if (admin.role !== "admin") return json(response, 403, { error: "需要管理员权限" });
      const item = playback.current;
      if (!item) return json(response, 400, { error: "当前没有播放的歌曲" });
      if (setting("ai_blessing_enabled", "0") !== "1") return json(response, 400, { error: "AI 寄语还没打开" });
      if (!String(setting("deepseek_api_key", "")).trim()) return json(response, 400, { error: "还没填 DeepSeek API Key" });
      db.prepare("DELETE FROM ai_blessings WHERE song_key = ?").run(songKey(item));
      blessing = null;
      const ok = await generateBlessingFor(item, { force: true });
      return json(response, 200, { ok, state: publicState({ privileged: true, manager: true }) });
    }

    // 自定义寄语字体：上传覆盖式（房间级共用，持久化）；删除则恢复默认字体
    if (request.method === "POST" && pathname === "/api/admin/blessing-font") {
      if (admin.role !== "admin") return json(response, 403, { error: "需要管理员权限" });
      try {
        const info = await saveBlessingFont(request);
        broadcast();
        return json(response, 200, { ok: true, fontUrl: info?.url || "" });
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "字体上传失败" });
      }
    }
    if (request.method === "DELETE" && pathname === "/api/admin/blessing-font") {
      if (admin.role !== "admin") return json(response, 403, { error: "需要管理员权限" });
      // 字体按真实扩展名存储，恢复默认时把 blessing-custom.* 全部清掉
      try {
        for (const name of fs.readdirSync(blessingFontsDir)) {
          if (/^blessing-custom\.(ttf|otf|woff|woff2)$/i.test(name)) fs.unlinkSync(path.join(blessingFontsDir, name));
        }
      } catch {}
      broadcast();
      return json(response, 200, { ok: true });
    }

    // r79 · 自定义默认专辑封面：上传覆盖（PNG/JPG/WebP/GIF ≤10MB，魔数校验）；删除恢复内置默认封面
    if (request.method === "POST" && pathname === "/api/admin/default-cover") {
      if (admin.role !== "admin") return json(response, 403, { error: "需要管理员权限" });
      try {
        const info = await saveDefaultCover(request);
        broadcast();
        return json(response, 200, { ok: true, defaultCoverUrl: info?.url || "" });
      } catch (error) {
        return json(response, 400, { error: error instanceof Error ? error.message : "默认封面上传失败" });
      }
    }
    if (request.method === "DELETE" && pathname === "/api/admin/default-cover") {
      if (admin.role !== "admin") return json(response, 403, { error: "需要管理员权限" });
      try {
        for (const name of fs.readdirSync(defaultCoverDir)) {
          if (/^default-cover\.(png|jpe?g|webp|gif)$/i.test(name)) fs.unlinkSync(path.join(defaultCoverDir, name));
        }
      } catch {}
      broadcast();
      return json(response, 200, { ok: true, defaultCoverUrl: "" });
    }

    if (request.method === "GET" && pathname === "/api/admin/state") {
      const users = db.prepare("SELECT client_id AS clientId, nickname, created_at AS createdAt FROM user_blacklist ORDER BY created_at DESC").all();
      const songs = db.prepare("SELECT song_key AS songKey, item_json AS itemJson, created_at AS createdAt FROM song_blacklist ORDER BY created_at DESC").all()
        .map((item) => ({ songKey: item.songKey, item: JSON.parse(item.itemJson), createdAt: item.createdAt }));
      const neteaseCookie = setting("netease_cookie", "");
      return json(response, 200, {
        // 当前登录角色：普通用户管理员（allowUserAdmin）拿不到真·管理员专属的敏感配置
        role: admin.role,
        users,
        songs,
        sourceName: setting("source_name", ""),
        sources: sourcePublicView(),
        sourceRuntimeError: lanSourceRuntimeError || "",
        allowUserAdmin: allowUserAdminEnabled(),
        autoPlay: autoPlayConfig(),
        autoPlayPlaylists: library.snapshot().lists.map((list) => ({ id: list.id, name: list.name, count: list.songs.length })),
        autoPlayLikedCount: Number(db.prepare("SELECT COUNT(*) AS n FROM library_liked").get().n) || 0,
        autoPlayDefaults: {
          excludeKeywords: DEFAULT_AUTO_PLAY_EXCLUDE_KEYWORDS,
          noisyKeywords: DEFAULT_AUTO_PLAY_NOISY_KEYWORDS,
        },
        // 网易 MUSIC_U 是账号凭据：只有真·管理员能看到原文；普通用户管理员只知道「配没配」
        neteaseCookie: admin.role === "admin" ? neteaseCookie : "",
        neteaseConfigured: Boolean(String(neteaseCookie).trim()),
        allowRepeatOne: setting("allow_repeat_one", "1") === "1",
        allowSeek: setting("allow_seek", "0") === "1",
        allowRemoteVolume: setting("allow_remote_volume", "1") === "1",
        allowPlayMode: setting("allow_play_mode", "1") === "1",
        banEnqueue: setting("allow_enqueue", "1") !== "1",
        queuePerUserLimit: queuePerUserLimit(),
        repeatOne: setting("repeat_one", "0") === "1",
        playbackQuality: playbackQuality(),
        playbackQualityLabels: PLAYBACK_QUALITY_LABELS,
        playbackQualityKeys: PLAYBACK_QUALITY_KEYS,
        playbackQualityCodes: PLAYBACK_QUALITY_CODES,
        downloadEnabled: setting("download_enabled", "1") === "1",
        downloadDir: downloadDir(),
        // r79 · 控制台「默认专辑封面」卡片回填预览用（空串 = 未设置，用内置默认封面）
        defaultCoverUrl: defaultCoverInfo()?.url || "",
        defaultCoverSize: defaultCoverInfo()?.size || 0,
        scheduledShutdownAt: scheduledShutdownAt(),
        chart: chartStatus(),
        recentHistoryCount: Number(db.prepare("SELECT COUNT(*) AS count FROM playback_history").get().count) || 0,
        currentChartPlayedCount: Number(db.prepare("SELECT COUNT(*) AS count FROM chart_round_played").get().count) || 0,
        aiBlessing: {
          enabled: setting("ai_blessing_enabled", "0") === "1",
          style: setting("ai_blessing_style", "random"),
          configured: Boolean(String(setting("deepseek_api_key", "")).trim()),
        },
        audioCache: {
          mb: audioCacheMb(),
          capBytes: audioCache.capBytes,
          totalBytes: audioCache.totalBytes,
          totalText: formatBytes(audioCache.totalBytes),
          capText: formatBytes(audioCache.capBytes),
          count: audioCache.entries().length,
          prefetching: Boolean(prefetchKey),
        },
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

    // 添加音源到库：可同时决定是否设为默认
    if (request.method === "POST" && pathname === "/api/admin/sources") {
      const body = await readJson(request, 700_000);
      const code = String(body.code || "");
      const name = String(body.name || "").trim().slice(0, 80) || "自定义音源";
      if (code.length < 20 || code.length > 600_000 || !/globalThis\.lx|EVENT_NAMES|lx\.on/.test(code)) {
        return json(response, 400, { error: "这不是可识别的 LX 音源文件" });
      }
      const list = [...getSourceList()];
      const existing = list.find((item) => item.code === code);
      if (existing) {
        // 同一份脚本重复导入：只改名 + 按需切默认，不产生重复条目
        existing.name = name;
        if (body.activate !== false) saveSourceList(list, existing.id);
        else saveSourceList(list, activeSourceId());
        broadcast();
        return json(response, 200, { ok: true, id: existing.id, name: existing.name, revision: sourceRevision(), duplicated: true });
      }
      const item = { id: makeSourceId(), name, code };
      list.push(item);
      saveSourceList(list, body.activate === false ? activeSourceId() : item.id);
      broadcast();
      return json(response, 200, { ok: true, id: item.id, name: item.name, revision: sourceRevision() });
    }

    // 兼容旧前端：PUT 单个音源 = 添加并设为默认
    if (request.method === "PUT" && pathname === "/api/admin/source") {
      const body = await readJson(request, 700_000);
      const code = String(body.code || "");
      const name = String(body.name || "管理员音源").trim().slice(0, 80);
      if (code.length < 20 || code.length > 600_000 || !/globalThis\.lx|EVENT_NAMES|lx\.on/.test(code)) {
        return json(response, 400, { error: "这不是可识别的 LX 音源文件" });
      }
      const list = [...getSourceList()];
      const existing = list.find((item) => item.code === code);
      if (existing) {
        existing.name = name || existing.name;
        saveSourceList(list, existing.id);
        broadcast();
        return json(response, 200, { ok: true, id: existing.id, name: existing.name, revision: sourceRevision() });
      }
      const item = { id: makeSourceId(), name: name || "自定义音源", code };
      list.push(item);
      saveSourceList(list, item.id);
      broadcast();
      return json(response, 200, { ok: true, id: item.id, name: item.name, revision: sourceRevision() });
    }

    const sourceIdMatch = pathname.match(/^\/api\/admin\/sources\/([^/]+)(?:\/(activate|test))?$/);
    if (sourceIdMatch) {
      const id = decodeURIComponent(sourceIdMatch[1]);
      const action = sourceIdMatch[2] || "";
      const list = getSourceList();
      const item = list.find((source) => source.id === id);
      if (!item) return json(response, 404, { error: "音源不存在，可能已被删除" });

      // 切换到某个音源（设为默认）
      if (request.method === "POST" && action === "activate") {
        saveSourceList([...list], id);
        broadcast();
        return json(response, 200, { ok: true, id, name: item.name });
      }

      // 主动测试：立刻加载一次，把结果写进缓存让界面能看到可用性
      if (request.method === "POST" && action === "test") {
        sourceRuntimeCache.delete(id);
        const runtime = await loadSourceRuntimeById(id);
        const entry = sourceRuntimeEntry(id);
        return json(response, 200, {
          ok: Boolean(runtime),
          name: item.name,
          platforms: runtime && runtime.sources ? Object.keys(runtime.sources) : [],
          error: entry.error || "",
        });
      }

      if (request.method === "DELETE" && !action) {
        const rest = list.filter((source) => source.id !== id);
        saveSourceList(rest, activeSourceId() === id ? (rest[0]?.id || "") : activeSourceId());
        broadcast();
        return json(response, 200, { ok: true, removed: id });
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

    if (request.method === "PUT" && pathname === "/api/admin/settings") {
      const body = await readJson(request);
      const chartSettingsChanged = [
        "autoPlayEnabled", "chartRefreshIntervalMinutes", "chartCacheTtlMinutes", "chartFetchLimit",
        "enableNewSongChart", "enableRisingChart", "chartSourceWeights", "childrenMode",
        "platformSourceWeights",
      ].some((key) => Object.prototype.hasOwnProperty.call(body, key));
      if (typeof body.allowSkip === "boolean") setSetting("allow_skip", body.allowSkip ? "1" : "0");
      if (typeof body.allowUserAdmin === "boolean" && admin.role === "admin") {
        setSetting("allow_user_admin", body.allowUserAdmin ? "1" : "0");
      }
      if (typeof body.allowRepeatOne === "boolean") {
        setSetting("allow_repeat_one", body.allowRepeatOne ? "1" : "0");
        if (!body.allowRepeatOne) setSetting("repeat_one", "0");
      }
      if (typeof body.allowSeek === "boolean") setSetting("allow_seek", body.allowSeek ? "1" : "0");
      // 两个以前只有读取、没有写入的权限开关：不填就一直默认放行，管理员关不掉
      if (typeof body.allowRemoteVolume === "boolean") setSetting("allow_remote_volume", body.allowRemoteVolume ? "1" : "0");
      if (typeof body.allowPlayMode === "boolean") setSetting("allow_play_mode", body.allowPlayMode ? "1" : "0");
      // 「禁止点歌」：true = 只有管理员和播放主机能点（默认 false）
      if (typeof body.banEnqueue === "boolean") setSetting("allow_enqueue", body.banEnqueue ? "0" : "1");
      // 每人排队上限：0 = 不限。只在「允许点歌」时有意义。
      if (body.queuePerUserLimit != null) {
        const limit = Number(body.queuePerUserLimit);
        if (!Number.isFinite(limit) || limit < 0 || limit > 50) {
          return json(response, 400, { error: "每人点歌上限只能是 0（不限）到 50" });
        }
        setSetting("queue_per_user_limit", String(Math.round(limit)));
      }
      // 管理页「单曲循环（当前）」：直接切换当前播放状态；权限关掉时不允许打开
      if (typeof body.repeatOne === "boolean") {
        if (body.repeatOne && setting("allow_repeat_one", "1") !== "1") {
          return json(response, 400, { error: "已关闭单曲循环功能，先打开「允许单曲循环」" });
        }
        setSetting("repeat_one", body.repeatOne ? "1" : "0");
      }
      if (typeof body.autoPlayEnabled === "boolean") setSetting("auto_play_enabled", body.autoPlayEnabled ? "1" : "0");
      // 自动播放来源：热门榜单 / 红心歌曲 / 指定自建歌单（list:<id>，必须存在）
      if (typeof body.autoPlaySource === "string") {
        const source = normalizeAutoPlaySource(body.autoPlaySource);
        if (source.startsWith("list:")) {
          const exists = db.prepare("SELECT id FROM user_lists WHERE id = ?").get(source.slice(5));
          if (!exists) return json(response, 400, { error: "选中的自建歌单不存在，可能已被删除" });
        }
        setSetting("auto_play_source", source);
        reservedAutoNext = null;
      }
      // 音质档位：六档白名单，传别的值一律当「超清母带」
      if (body.playbackQuality != null) setSetting("playback_quality", normalizePlaybackQuality(body.playbackQuality));
      // 歌曲下载：下载目录与总开关
      if (typeof body.downloadDir === "string") {
        const dir = body.downloadDir.trim().slice(0, 400);
        setSetting("download_dir", dir);
        songQualityCache.clear();
      }
      if (typeof body.downloadEnabled === "boolean") setSetting("download_enabled", body.downloadEnabled ? "1" : "0");
      // AI 寄语：开关/风格普通管理员可改；API Key 是真·管理员专属，绝不回显
      if (typeof body.aiBlessingEnabled === "boolean") setSetting("ai_blessing_enabled", body.aiBlessingEnabled ? "1" : "0");
      if (typeof body.aiBlessingStyle === "string" && BLESSING_STYLES.includes(body.aiBlessingStyle)) {
        setSetting("ai_blessing_style", body.aiBlessingStyle);
      }
      if (typeof body.deepseekApiKey === "string" && admin.role === "admin") {
        setSetting("deepseek_api_key", body.deepseekApiKey.trim().slice(0, 300));
      }
      // 歌词显示设置
      if (body.lyricsLineCount != null) setSetting("lyrics_line_count", String(boundedInteger(body.lyricsLineCount, 5, 1, 8)));
      if (typeof body.lyricsTranslationEnabled === "boolean") setSetting("lyrics_translation_enabled", body.lyricsTranslationEnabled ? "1" : "0");
      if (typeof body.lyricsEffectsEnabled === "boolean") setSetting("lyrics_effects_enabled", body.lyricsEffectsEnabled ? "1" : "0");
      if (typeof body.lyricsBgUrl === "string") setSetting("lyrics_bg_url", body.lyricsBgUrl.trim().slice(0, 500));
      if (body.lyricsBgOpacity != null) setSetting("lyrics_bg_opacity", String(boundedInteger(body.lyricsBgOpacity, 90, 0, 100)));
      // r72 · 沉浸歌词外观：字体 / 字号；r73/r74 · 歌词模糊效果开关
      if (typeof body.lyricsImmersiveNextBlur === "boolean") {
        setSetting("lyrics_immersive_next_blur", body.lyricsImmersiveNextBlur ? "1" : "0");
      }
      if (typeof body.lyricsImmersiveFont === "string" && LYRICS_IMMERSIVE_FONTS.includes(body.lyricsImmersiveFont)) {
        setSetting("lyrics_immersive_font", body.lyricsImmersiveFont);
      }
      if (body.lyricsImmersiveScale != null) setSetting("lyrics_immersive_scale", String(boundedInteger(body.lyricsImmersiveScale, 100, 60, 160)));
      // 网易 Cookie（MUSIC_U）：与 API Key 一样属真·管理员专属，普通用户管理员不能写
      if (typeof body.neteaseCookie === "string" && admin.role === "admin") {
        setSetting("netease_cookie", body.neteaseCookie.trim().slice(0, 1000));
        lyricsCache.clear();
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
      if (body.chartFetchLimit != null) setSetting("chart_fetch_limit", boundedInteger(body.chartFetchLimit, 200, 50, 200));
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
      // 欢迎横幅文案：主标题支持两行（\n 分隔），副文案单段；留空则恢复默认
      if (typeof body.welcomeTitle === "string") {
        const title = body.welcomeTitle.replace(/\r/g, "").split("\n").map((line) => line.trim()).filter(Boolean).slice(0, 2).join("\n");
        if (title.length > 40) return json(response, 400, { error: "欢迎标题最多 40 个字符（两行合计）" });
        setSetting("welcome_title", title || DEFAULT_WELCOME_TITLE);
      }
      if (typeof body.welcomeSubtitle === "string") {
        const subtitle = body.welcomeSubtitle.replace(/\s+/g, " ").trim().slice(0, 120);
        setSetting("welcome_subtitle", subtitle || DEFAULT_WELCOME_SUBTITLE);
      }
      // 音频缓存上限（MB，0 = 关闭预取）：改完立刻按新上限生效
      if (body.audioCacheMb != null) {
        setSetting("audio_cache_mb", String(boundedInteger(body.audioCacheMb, AUDIO_CACHE_DEFAULT_MB, 0, AUDIO_CACHE_MAX_MB)));
        applyAudioCacheCap();
        if (audioCache.capBytes <= 0) abortPrefetch();
        else schedulePrefetch(0);
      }
      if (body.clearAudioCache === true) {
        abortPrefetch();
        await audioCache.clear();
        autoPlayLog("audio-cache-cleared", { by: admin.role });
        schedulePrefetch(0);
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

    if (request.method === "GET" && pathname === "/api/admin/account") {
      const account = db.prepare("SELECT username, password_salt, password_hash, updated_at FROM admin_account WHERE id = 1").get();
      return json(response, 200, {
        ok: true,
        username: account ? account.username : "",
        updatedAt: account ? Number(account.updated_at) || 0 : 0,
        // 账号面板的「默认口令」提示要按真实口令判断，不能只看账号名是不是 admin
        defaultPassword: Boolean(account) && passwordDigest("admin", account.password_salt) === account.password_hash,
      });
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

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  // r70：AMLL 引擎以 ES module（.mjs）动态 import，必须带 JS MIME，否则浏览器按规范拒绝加载
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};

/**
 * 把文件流式发给响应，并且吃掉所有「读流出错」。
 *
 * 为什么必须包一层（2026-11-28）：
 *   fs.createReadStream(...).pipe(response) 里，读流的 'error' 事件**没有任何监听**。
 *   一旦 existsSync 通过后文件消失（用户删了下载目录里的歌 / 清理工具删了 audio-cache /
 *   杀软隔离 / U 盘拔出 / 网络盘断开），Node 会把这个 'error' 抛成未捕获异常，
 *   而 server.mjs 没有 process.on("uncaughtException") —— **整个后端进程直接退出**，
 *   房间音频断流、SSE 断开、手机端点歌全 404，用户只能杀进程重开。
 *   这里统一兜住：已经发头了就 destroy 响应，还没发头就 404。
 *
 * @returns {boolean} 是否已接管响应
 */
function streamFileToResponse(response, filePath, options = {}) {
  const source = fs.createReadStream(filePath, options);

  /**
   * 先等 open 成功再决定发什么头。
   *
   * 直接 pipe 的问题是：调用方通常已经 writeHead(200) 了，等 'error' 到来时
   * headersSent 已是 true，只能 destroy —— 客户端看到的是「连接被重置」，
   * 表现成播放器卡住而不是「文件不存在」。
   * 这里把 writeHead 延后到 open 之后：
   *   - open 成功 → 正常发 200/206 并开始流
   *   - open 失败 → 干净地回 404，播放器立刻走换源逻辑
   */
  const status = Number(options.status) || 200;
  const headers = options.headers || null;
  delete options.status;
  delete options.headers;

  let committed = false;
  const commitHeaders = () => {
    if (committed || response.headersSent) return;
    committed = true;
    try { response.writeHead(status, headers || {}); } catch {}
  };

  source.on("open", () => commitHeaders());
  // 兼容对端已断开的极端时序：没 open 就直接关了
  source.on("end", () => commitHeaders());

  source.on("error", (error) => {
    console.error(`[stream] ${path.basename(filePath)} ${error?.code || error?.message || "读取失败"}`);
    if (response.headersSent || committed) response.destroy();
    else {
      try { response.writeHead(404, { "content-type": "text/plain; charset=utf-8" }); } catch {}
      try { response.end("文件读取失败"); } catch {}
    }
  });
  // 客户端提前断开（拖动进度条、切歌、关页面）时立刻停读，别把句柄和带宽耗在已死的响应上
  response.on("close", () => source.destroy());
  source.pipe(response);
  return true;
}

function serveFile(response, filePath) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return false;
  // 前端改动后浏览器必须拿到新脚本，局域网内多传几十 KB 无所谓
  streamFileToResponse(response, filePath, {
    status: 200,
    headers: {
      "content-type": mimeTypes[path.extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "no-store",
    },
  });
  return true;
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      const handled = await routeApi(request, response, url);
      if (handled === false && !response.writableEnded) json(response, 404, { error: "接口不存在" });
      return;
    }
    if (url.pathname === "/lx-worker.js") {
      if (!serveFile(response, path.resolve(here, "..", "public", "lx-worker.js"))) response.end();
      return;
    }
    if (url.pathname === "/tv" || url.pathname === "/tv/") {
      if (!serveFile(response, path.join(publicDir, "tv.html"))) response.end("Not found");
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
    // 启动瞬间先让窗口加载/首屏状态请求跑完，再考虑随机热门
    setTimeout(() => void startPopularIfIdle(), 4500);
  }
  // 首页「热门歌单」是独立于随机播放的功能：即使没开随机播热门，也要把榜单缓存拉起来，
  // 否则影院版首页只剩品牌占位卡，看着空荡荡。缓存还新鲜就不重复抓。
  // 抓 48 个榜会同时开几十条外网连接、吃掉启动时的 CPU/带宽：延后 6 秒再预热，
  // 让首屏和用户第一首点歌先走（榜单页真要等不及也会由 ensureChartPool 自己触发）。
  setTimeout(() => {
    const intervalMs = autoPlayConfig().chartRefreshIntervalMinutes * 60_000;
    const age = chartSnapshot.fetchedAt ? Date.now() - chartSnapshot.fetchedAt : Infinity;
    // v15：缓存可能是升级前那十个榜抓的，新加的榜还没数据 → 缺榜就立刻重抓一次
    const missing = chartSnapshotMissingDefinitions(autoPlayConfig());
    // 测试环境用 YIQI_DISABLE_AUTO_POPULAR=1 断网，避免真去各平台抓榜
    if (process.env.YIQI_DISABLE_AUTO_POPULAR !== "1" && (age >= intervalMs || missing)) {
      void refreshChartPool(missing ? "chart-list-expanded" : "startup");
    }
  }, 6000);
  // 重启后队列里可能还有歌：把队首预取回来（同样让开首屏）
  schedulePrefetch(2500);
});

// 定时器常驻无副作用：startPopularIfIdle 内部会先判断管理页的「随机播放热门」开关
{
  setInterval(() => void startPopularIfIdle(), 15_000);
  // 预取失败（网络抖动/音源超时）时兜底重试；同一首已在下载里就直接返回，不会重复下
  setInterval(() => { if (nextPrefetchItem()) schedulePrefetch(0); }, 180_000);
  setInterval(() => {
    // 榜单缓存同样服务首页「热门歌单」，不再依赖随机播放开关
    if (process.env.YIQI_DISABLE_AUTO_POPULAR === "1") return;
    const intervalMs = autoPlayConfig().chartRefreshIntervalMinutes * 60_000;
    const anchor = lastChartRefreshAttemptAt || chartSnapshot.fetchedAt || 0;
    if (!anchor || Date.now() - anchor >= intervalMs) void refreshChartPool("interval");
  }, 60_000);
}

/* ============================================================
 * 进程级兜底（2026-11-28）
 *
 * 背景：这个进程是「房间里唯一在放歌的那台」，它一死，所有手机端点歌
 * 全部 404、音频断流、SSE 断开。而它跑在一个没人看着的后台窗口里，
 * 用户看到的只是「一起听突然不响应了」。
 *
 * 原则：**可恢复的异常绝不让进程退出**。
 *  - uncaughtException：写 crash.log 后继续跑。进程内部状态可能已经半残，
 *    但「能放歌」远好于「整屋断线」；壳层另有健康检查会重启（见 main.js）。
 *  - unhandledRejection：绝大多数是某个 async 分支忘了 catch（音源超时、
 *    榜单抓取失败），记一行日志就够了，绝不该终止进程。
 * ============================================================ */
const crashLogFile = path.join(dataDir, "crash.log");
function recordCrash(kind, error) {
  const detail = error instanceof Error ? (error.stack || error.message) : String(error);
  const line = `[${new Date().toISOString()}] ${kind}: ${detail}\n`;
  console.error(line.trimEnd());
  try {
    // 与 auto-play.log 同一套「超过 1MB 就轮转一份」策略，避免长期运行把磁盘写满
    if (fs.existsSync(crashLogFile) && fs.statSync(crashLogFile).size > 1_000_000) {
      const previous = `${crashLogFile}.1`;
      try { fs.unlinkSync(previous); } catch {}
      fs.renameSync(crashLogFile, previous);
    }
    fs.appendFileSync(crashLogFile, line, "utf8");
  } catch {}
}

process.on("uncaughtException", (error) => recordCrash("uncaughtException", error));
process.on("unhandledRejection", (reason) => recordCrash("unhandledRejection", reason));

/* ============================================================
 * 会话表清理（2026-11-28）
 *
 * 现状：createSession() 每次进房插一行，**全文没有任何一处删除**。
 * 实测本机 sessions 表 576 行、其中 576 行 last_seen 早于 24 小时 —— 全是死行；
 * users 也积到 90 行。房间长期开着、手机反复刷新页面时，这张表会线性膨胀，
 * 而 sessionFrom() 每次请求都要 JOIN 它（1Hz 广播 × 16 次 setting 的同一批查询里）。
 *
 * 策略：7 天没活动的会话直接删；再顺手清掉「30 天没登录、且已无会话」的幽灵用户。
 * 启动跑一次 + 每天跑一次。删的是纯过期数据，不影响任何在线用户。
 * ============================================================ */
function pruneSessionsAndGhostUsers() {
  try {
    const sessionCutoff = Date.now() - SESSION_TTL_MS;
    const removedSessions = db.prepare("DELETE FROM sessions WHERE last_seen < ?").run(sessionCutoff);
    const userCutoff = Date.now() - 30 * 86400_000;
    const removedUsers = db.prepare(`
      DELETE FROM users
      WHERE last_seen < ?
        AND client_id NOT IN (SELECT client_id FROM sessions)
        AND client_id NOT IN (SELECT requester_id FROM queue)
        AND client_id NOT IN (SELECT client_id FROM user_blacklist)
    `).run(userCutoff);
    if (removedSessions.changes || removedUsers.changes) {
      console.info(`[prune] 清理过期会话 ${removedSessions.changes} 条、幽灵用户 ${removedUsers.changes} 条`);
    }
  } catch (error) {
    recordCrash("pruneSessions", error);
  }
}

pruneSessionsAndGhostUsers();
setInterval(pruneSessionsAndGhostUsers, 24 * 60 * 60_000).unref?.();
