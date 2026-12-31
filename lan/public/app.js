import { isThirtySecondPreview, parseDurationSeconds, shuffleItems, pickBestMusicMatch, createStallWatch, advanceStallWatch } from "./playback-utils.js?v=20261106-cover2";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

// 触屏设备（手机/平板）：很多交互要区别对待，避免键盘弹出、平滑滚动造成页面跳动
const isTouchDevice = () => window.matchMedia("(pointer: coarse)").matches;

/** 翻页后回到列表顶部：触屏上不用平滑滚动，避免和浏览器自身的滚动动画打架 */
function scrollBlockIntoView(element) {
  if (!element) return;
  element.scrollIntoView({ behavior: isTouchDevice() ? "auto" : "smooth", block: "start" });
}

function randomId() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") cryptoApi.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-" + hex.slice(12, 16) + "-" + hex.slice(16, 20) + "-" + hex.slice(20);
}

const DEVICE_ID_KEY = "yiqi-lan-client-id";
const MEMBER_ID_KEY = "yiqi-lan-member-id";
let clientId = localStorage.getItem(DEVICE_ID_KEY) || randomId();
localStorage.setItem(DEVICE_ID_KEY, clientId);
// 公开成员 ID：服务端不再把设备标识 clientId 发给普通成员，队列/聊天里的「是不是我」
// 用这个不透明的 memberId 判断。主机/管理员的完整状态里仍是原始标识，见 ownMemberId()。
let memberId = localStorage.getItem(MEMBER_ID_KEY) || "";

function regenerateClientId() {
  clientId = randomId();
  localStorage.setItem(DEVICE_ID_KEY, clientId);
  memberId = "";
  localStorage.removeItem(MEMBER_ID_KEY);
}

function rememberMemberId(value) {
  const next = String(value || "").trim();
  if (!next) return;
  memberId = next;
  localStorage.setItem(MEMBER_ID_KEY, memberId);
}

const pageUrl = new URL(location.href);
let hostToken = pageUrl.searchParams.get("host") || sessionStorage.getItem("yiqi-lan-host-token") || "";
if (pageUrl.searchParams.has("host")) {
  sessionStorage.setItem("yiqi-lan-host-token", hostToken);
  pageUrl.searchParams.delete("host");
  history.replaceState({}, "", pageUrl.pathname + pageUrl.search);
}

let isHost = Boolean(hostToken);
let userToken = localStorage.getItem("yiqi-lan-user-token") || "";
let adminToken = sessionStorage.getItem("yiqi-lan-admin-token") || "";
if (adminToken) isHost = true;
let nickname = localStorage.getItem("yiqi-lan-nickname") || "";
let role = adminToken ? "admin" : "user";
let state = null;
// 服务端时钟相对本机的偏差（serverTime - 本机 Date.now()）：手机时钟不准时，
// 进度/歌词一律按服务端时间推算，别直接用本机时钟减 startedAt。
let serverClockOffset = 0;
function serverNow() {
  return Date.now() + serverClockOffset;
}
function noteServerTime(nextState) {
  const serverTime = Number(nextState?.serverTime) || 0;
  if (serverTime > 0) serverClockOffset = serverTime - Date.now();
}
let adminState = { users: [], songs: [] };
let selectedPlatform = "all";
const SEARCH_PAGE_SIZE = 10;let musicResultItems = [];
let musicResultPage = 1;
let biliResultItems = [];
let biliResultPage = 1;
let currentKey = "";
let lyricItemKey = "";
let lyricLines = [];
let lastServerSourceRevision = 0;
let lxWorker = null;
let lxSources = {};
let lxServerMode = false;
const lxPending = new Map();
let toastTimer;
let adminRefreshAt = 0;
const MAX_PERSONAL_PLAYLISTS = 3;
const MAX_PERSONAL_SONGS = 200;
const MAX_LOCAL_MUSIC_FILE_BYTES = 500 * 1024 * 1024;
const PERSONAL_PLAYLIST_PAGE_SIZE = 10;
let personalPlaylists = [];
let activePlaylistId = "";
let personalPlaylistPage = 1;
const FAVORITES_KEY = "yiqi-lan-favorite-songs-v1";
let favoriteSongs = [];
let lyricFallbackText = [];
let playbackRecoveryKey = "";
let playbackRecoveryCount = 0;
let playbackRecoveryInFlight = false;
let playbackFailureTimer = 0;
let previewRejectedSources = new Set();
let activeResolvedSource = "";
// 播放卡死看门狗：直链失效时 <audio> 不会报错，只能靠「进度是否还在走」判断
let stallWatch = createStallWatch();
// 用户主动按暂停时置 true，避免后台切回前台被自动续播
let manualPause = false;

/**
 * 判断当前拿到的音频是不是「试听片段」。
 * 各平台对 VIP 曲目常只发 30 秒或 60 秒的片段，光看时长区间（25-35s）漏掉了 60 秒那种，
 * 所以再跟曲目本身应有的时长比一次：差一大截就当作试听。
 */
function isPreviewOnly(seconds, item) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return false;
  if (isThirtySecondPreview(value)) return true;
  const expected = parseDurationSeconds(item?.duration);
  if (!expected || expected < 120) return false;
  // 60 秒左右的片段 + 明显短于原曲 -> 试听
  return value <= 100 && value < expected * 0.7;
}

const audio = $("#audio");
const els = {
  roomName: $("#roomName"),
  tsOnline: $("#tsOnline"),
  tsQueue: $("#tsQueue"),
  tsNow: $("#tsNow"),
  tsSource: $("#tsSource"),
  connection: $("#connectionLabel") || { textContent: "" },
  identity: $("#identityButton"),
  adminButton: $("#adminButton"),
  hostBadge: $("#hostBadge"),
  roleBadge: $("#roleBadge"),
  currentCover: $("#currentCover"),
  currentSource: $("#currentSource"),
  currentTitle: $("#currentTitle"),
  currentArtist: $("#currentArtist"),
  lyricPeek: $("#lyricPeek"),
  welcomeTitle: $("#welcomeTitle"),
  welcomeSubtitle: $("#welcomeSubtitle"),
  welcomeBanner: $("#welcomeBanner"),
  lanAddress: $("#lanAddress"),
  sideLanAddress: $("#sideLanAddress"),
  welcomeQrImage: $("#welcomeQrImage"),
  sideQrImage: $("#sideQrImage"),
  lanQrImage: $("#lanQrImage"),
  qrAddress: $("#qrAddress"),
  elapsed: $("#elapsed"),
  duration: $("#duration"),
  progress: $("#progress"),
  seekTrack: $("#seekTrack"),
  seekThumb: $("#seekThumb"),
  hostPlay: $("#hostPlay"),
  favorite: $("#favoriteButton"),
  playMode: $("#playModeButton"),
  volume: $("#volumeButton"),
  volPop: $("#volPop"),
  volRange: $("#volRange"),
  volValue: $("#volValue"),
  skip: $("#skipButton"),
  replay: $("#replayButton"),
  playbackHint: $("#playbackHint"),
  queueCount: $("#queueCount"),
  onlineCount: $("#onlineCount"),
  chatOnline: $("#chatOnline"),
  skipState: $("#skipState"),
  queueList: $("#queueList"),
  chatList: $("#chatList"),
  memberList: $("#memberList"),
  chatInput: $("#chatInput"),
  chatUploadStatus: $("#chatUploadStatus"),
  sourceModal: $("#sourceModal"),
  sourceStatus: $("#sourceStatus"),
};

function authToken() {
  return adminToken || userToken;
}

function canUseAdmin() {
  return role === "admin" || Boolean(state?.allowUserAdmin && authToken());
}

async function api(path, options = {}, autoRejoined = false) {
  const headers = new Headers(options.headers || {});
  if (authToken()) headers.set("authorization", `Bearer ${authToken()}`);
  if (hostToken) headers.set("x-host-token", hostToken);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...options, headers });
  let data = {};
  try { data = await response.json(); } catch {}
  if (response.status === 401 && !autoRejoined && !path.startsWith("/api/join")) {
    // 本地会话已失效（例如换过主机或数据目录）：清除并重新进入房间后重试一次
    userToken = "";
    adminToken = "";
    memberId = "";
    localStorage.removeItem("yiqi-lan-user-token");
    localStorage.removeItem(MEMBER_ID_KEY);
    sessionStorage.removeItem("yiqi-lan-admin-token");
    role = "user";
    isHost = Boolean(hostToken);
    try {
      await joinRoom(nickname || "", true);
      // joinRoom 出错只写弹窗状态、不抛异常：拿不到新令牌时按失败处理，别带着空令牌重发请求
      if (!authToken()) throw new Error("重新进入失败");
      return api(path, options, true);
    } catch {
      try {
        await joinRoom("", true);
        if (!authToken()) throw new Error("重新进入失败");
        return api(path, options, true);
      } catch {
        // 重新进入失败：弹出加入房间窗口，让用户手动处理
        if (!authToken()) $("#joinModal")?.classList.remove("hidden");
      }
    }
  }
  if (!response.ok) {
    const error = new Error(data.error || `请求失败 (${response.status})`);
    error.code = data.code || "";
    error.status = response.status;
    throw error;
  }
  return data;
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add("hidden"), 2600);
}

// 通用确认弹窗：返回 Promise<boolean>，不依赖原生 confirm（弹窗被浏览器拦截时会静默失败）
// 出场：遮罩淡入 + 卡片上浮缩放；收场：反向淡出后再隐藏（保证动画完整）
function uiConfirm({ title = "确认操作", message = "", okText = "确认", danger = true } = {}) {
  return new Promise((resolve) => {
    const mask = $("#uiConfirmMask");
    const card = mask.querySelector(".ui-confirm");
    $("#uiConfirmTitle").textContent = title;
    $("#uiConfirmMsg").textContent = message;
    const ok = $("#uiConfirmOk");
    ok.textContent = okText;
    ok.classList.toggle("danger", danger);
    let settled = false;
    // 初始态：hidden 里带 visibility，移除 hidden 后下一帧再加 open 才能触发过渡
    mask.classList.remove("hidden", "closing");
    requestAnimationFrame(() => requestAnimationFrame(() => mask.classList.add("open")));
    const close = (result) => {
      if (settled) return;
      settled = true;
      ok.onclick = null;
      $("#uiConfirmCancel").onclick = null;
      mask.onclick = null;
      document.removeEventListener("keydown", onKey);
      mask.classList.remove("open");
      mask.classList.add("closing");
      setTimeout(() => {
        mask.classList.add("hidden");
        mask.classList.remove("closing");
        resolve(result);
      }, 210);
    };
    const onKey = (e) => { if (e.key === "Escape") close(false); };
    ok.onclick = () => close(true);
    $("#uiConfirmCancel").onclick = () => close(false);
    mask.onclick = (e) => { if (e.target === mask) close(false); };
    document.addEventListener("keydown", onKey);
    ok.focus();
  });
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
}

async function copyText(value) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {}
  }
  const input = document.createElement("textarea");
  input.value = value;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.append(input);
  input.select();
  const copied = document.execCommand("copy");
  input.remove();
  if (!copied) throw new Error("浏览器禁止自动复制，请长按地址手动复制");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function itemKey(item) {
  return `${item?.type || "music"}:${item?.sourceKey || "unknown"}:${item?.id || item?.bvid || ""}`;
}

function proxiedCover(rawUrl) {
  const value = String(rawUrl || "").trim().replace(/^http:/, "https:");
  if (!value) return "";
  if (value.startsWith("/api/cover?")) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    return `/api/cover?url=${encodeURIComponent(parsed.toString())}`;
  } catch {
    return "";
  }
}

function thumb(item) {
  const cover = coverUrlFor(item);
  return `<div class="thumb">${cover ? `<img src="${escapeHtml(cover)}" alt="" loading="lazy" decoding="async" onerror="this.remove()">` : ""}</div>`;
}

// 曲目自带 coverUrl 为空时（网易云搜索/榜单常见），让服务端按歌曲 id 反查；
// 酷我等拿不到图的平台再带歌名/歌手，走网易云/QQ 兜底。
function coverUrlFor(item) {
  const direct = proxiedCover(item?.coverUrl);
  if (direct) return direct;
  const source = String(item?.sourceKey || "").toLowerCase();
  const id = String(item?.id || "").trim();
  if (item?.type !== "bilibili" && ["wy", "kw", "kg", "tx", "mg"].includes(source) && /^[\w-]{1,64}$/.test(id)) {
    const title = encodeURIComponent(item?.fallbackTitle || item?.title || item?.name || "");
    const artist = encodeURIComponent(item?.fallbackArtist || item?.artist || item?.singer || "");
    return `/api/cover/by-song?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&title=${title}&artist=${artist}`;
  }
  // r79 · 歌曲没有封面 → 控制台设置的自定义默认专辑封面（没设置时为空串，界面回退到 ♪ 图标）
  return String(state?.defaultCoverUrl || "");
}

function cleanPlaylistItem(item) {
  const info = item?.musicInfo || item || {};
  const title = String(info.title || info.name || info.songName || info.songname || "").trim();
  if (!title) return null;
  const rawArtist = info.artist || info.singer || info.author || info.singers || "未知歌手";
  const artist = Array.isArray(rawArtist)
    ? rawArtist.map((entry) => typeof entry === "string" ? entry : entry?.name).filter(Boolean).join(" / ")
    : typeof rawArtist === "object" ? String(rawArtist?.name || "未知歌手") : String(rawArtist);
  const sourceAliases = {
    qq: "tx", tencent: "tx", tx: "tx",
    netease: "wy", "163": "wy", wy: "wy",
    kuwo: "kw", kw: "kw",
    kugou: "kg", kg: "kg",
    migu: "mg", mg: "mg",
    qishui: "qs", douyin: "qs", qs: "qs",
    bilibili: "bili", bili: "bili",
    local: "local", file: "local",
  };
  const rawSource = String(info.sourceKey || info.source || info.platform || "tx").toLowerCase();
  const sourceKey = sourceAliases[rawSource] || rawSource;
  if (sourceKey === "qs") return null;
  const id = String(info.id || info.songmid || info.songId || info.copyrightId || info.contentId || info.hash || info.bvid || `${sourceKey}-${title}-${artist}`);
  const sourceNames = { tx: "QQ音乐", wy: "网易云音乐", kw: "酷我音乐", kg: "酷狗音乐", mg: "咪咕音乐", bili: "哔哩哔哩", local: "本地音乐" };
  return {
    type: info.type === "bilibili" || sourceKey === "bili" ? "bilibili" : "music",
    id,
    bvid: info.bvid,
    title,
    artist,
    album: String(info.album?.name || info.album || info.albumName || ""),
    duration: String(info.durationText || info.duration || ""),
    sourceKey,
    sourceName: String(info.sourceName || info.platformName || sourceNames[sourceKey] || sourceKey.toUpperCase()),
    coverUrl: String(info.coverUrl || info.cover || info.picUrl || info.img || ""),
    audioUrl: info.audioUrl || info.playUrl,
    pageUrl: info.pageUrl,
    rawInfo: info.rawInfo || info,
  };
}

function activePlaylist() {
  if (activePlaylistId === "favorites") return { id: "favorites", name: "红心歌曲", songs: favoriteSongs };
  return personalPlaylists.find((playlist) => playlist.id === activePlaylistId) || personalPlaylists[0];
}

function adminClientId() {
  return `admin:${clientId}`;
}

/** 对照队列 requesterId / 聊天 clientId 判断「是不是我」用的标识。 */
function ownMemberId() {
  // 主机和管理员的状态帧里是原始 clientId（管理员自己的记录是 admin:<clientId>，
  // 但 canUseAdmin() 已直接放行）；普通成员只拿到不透明的公开成员 ID。
  return role === "admin" || isHost ? clientId : memberId;
}

async function ensureMemberId() {
  if (memberId || role === "admin" || isHost || !userToken) return;
  try {
    const data = await api("/api/me");
    rememberMemberId(data.memberId);
  } catch { /* 下次入房响应会带上 */ }
}

function personalSongCount() {
  return personalPlaylists.reduce((total, playlist) => total + playlist.songs.length, 0);
}

function loadPersonalPlaylist() {
  try {
    const storedV2 = JSON.parse(localStorage.getItem("yiqi-lan-personal-playlists-v2") || "null");
    if (storedV2?.playlists && Array.isArray(storedV2.playlists)) {
      personalPlaylists = storedV2.playlists.slice(0, MAX_PERSONAL_PLAYLISTS).map((playlist, index) => ({
        id: String(playlist.id || randomId()),
        name: String(playlist.name || `歌单 ${index + 1}`).slice(0, 20),
        songs: (Array.isArray(playlist.songs) ? playlist.songs : []).flatMap((item) => cleanPlaylistItem(item) || []),
      }));
      let remaining = MAX_PERSONAL_SONGS;
      personalPlaylists.forEach((playlist) => {
        playlist.songs = playlist.songs.slice(0, remaining);
        remaining -= playlist.songs.length;
      });
      activePlaylistId = String(storedV2.activePlaylistId || personalPlaylists[0]?.id || "");
    } else {
      const legacy = JSON.parse(localStorage.getItem("yiqi-lan-personal-playlist") || "[]");
      const songs = Array.isArray(legacy) ? legacy.flatMap((item) => cleanPlaylistItem(item) || []).slice(0, MAX_PERSONAL_SONGS) : [];
      const id = randomId();
      personalPlaylists = [{ id, name: "我的歌单", songs }];
      activePlaylistId = id;
    }
  } catch {
    personalPlaylists = [];
  }
  if (!personalPlaylists.length) {
    const id = randomId();
    personalPlaylists = [{ id, name: "我的歌单", songs: [] }];
    activePlaylistId = id;
  }
  if (!activePlaylist()) activePlaylistId = personalPlaylists[0].id;
}

function persistPersonalPlaylist() {
  try {
    localStorage.setItem("yiqi-lan-personal-playlists-v2", JSON.stringify({ personalVersion: 2, activePlaylistId, playlists: personalPlaylists }));
    localStorage.removeItem("yiqi-lan-personal-playlist");
  } catch {
    toast("歌单过大，浏览器无法继续保存");
  }
}

/**
 * 红心歌曲：跟影院版的「喜欢的音乐」是同一份数据，存在服务端 sqlite 里。
 * 以前只写 localStorage，手机和主机各存各的、换端口还可能丢；现在房间里共用。
 * 个人歌单（personalPlaylists）仍然留在本机 —— 那是「我的」，不是房间的。
 */
let favoriteRevision = 0;
let favoritePushTimer = 0;

function loadFavoriteSongs() {
  // 先拿本地这份垫着，网络回来再换成服务端的真相
  try {
    const stored = JSON.parse(localStorage.getItem(FAVORITES_KEY) || "null");
    favoriteSongs = Array.isArray(stored) ? stored.flatMap((item) => cleanPlaylistItem(item) || []) : [];
  } catch {
    favoriteSongs = [];
  }
  void syncFavoritesFromServer();
}

async function syncFavoritesFromServer() {
  try {
    const snapshot = await api("/api/library");
    applyFavoriteSnapshot(snapshot);
    // 同一份快照里还有房间共享歌单（主机收藏 / 自建 / 导入），顺手给「共享歌单」tab
    applySharedLibrary(snapshot);
  } catch { /* 网络没回来就先用本地那份顶着 */ }
}

function applyFavoriteSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.liked)) return;
  const revision = Number(snapshot.revision) || 0;
  if (revision && revision < favoriteRevision) return;
  favoriteRevision = Math.max(favoriteRevision, revision);
  favoriteSongs = snapshot.liked.flatMap((entry) => cleanPlaylistItem(entry.item) || []);
  try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favoriteSongs)); } catch { /* 存不下不影响播放 */ }
  // 三处画着红心的地方一起重画
  try {
    renderMusicResults(null, musicResultPage);
    renderBiliResults(null, biliResultPage);
    if (activePlaylistId === "favorites") renderPersonalPlaylist(personalPlaylistPage);
    const current = state?.playback?.current;
    const active = current ? favoriteSongs.some((entry) => itemKey(entry) === itemKey(current)) : false;
    if (els.favorite) {
      els.favorite.classList.toggle("active", active);
      els.favorite.setAttribute("aria-pressed", String(active));
    }
  } catch { /* 面板还没挂好时跳过重绘 */ }
}

function persistFavoriteSongs() {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(favoriteSongs));
  } catch {
    toast("红心歌曲保存失败");
  }
  // 全量替换，防抖 350ms：一次连点两下红心只发一次请求
  clearTimeout(favoritePushTimer);
  favoritePushTimer = setTimeout(() => {
    api("/api/library/liked", {
      method: "PUT",
      body: JSON.stringify({ items: favoriteSongs.map((item) => ({ key: itemKey(item), item })) }),
    }).then(applyFavoriteSnapshot)
      .catch((error) => toast(`收藏同步失败：${error.message}`));
  }, 350);
}

function isFavorite(item) {
  return favoriteSongs.some((entry) => itemKey(entry) === itemKey(item));
}

function toggleFavorite(item) {
  const cleaned = cleanPlaylistItem(item);
  if (!cleaned) return;
  const existing = favoriteSongs.findIndex((entry) => itemKey(entry) === itemKey(cleaned));
  if (existing >= 0) {
    favoriteSongs.splice(existing, 1);
    toast(`已取消最爱《${cleaned.title}》`);
  } else {
    favoriteSongs.unshift(cleaned);
    toast(`《${cleaned.title}》已加入红心歌曲`);
  }
  persistFavoriteSongs();
  renderMusicResults(null, musicResultPage);
  renderBiliResults(null, biliResultPage);
  if (activePlaylistId === "favorites") renderPersonalPlaylist(personalPlaylistPage);
}

function savePersonalItem(item) {
  const cleaned = cleanPlaylistItem(item);
  if (!cleaned) return;
  const playlist = activePlaylist();
  const existing = playlist.songs.findIndex((entry) => itemKey(entry) === itemKey(cleaned));
  if (existing >= 0) playlist.songs.splice(existing, 1);
  else if (personalSongCount() >= MAX_PERSONAL_SONGS) return toast("三个私人歌单合计最多保存 200 首");
  playlist.songs.unshift(cleaned);
  persistPersonalPlaylist();
  personalPlaylistPage = 1;
  renderPersonalPlaylist(1);
  toast(`《${cleaned.title}》已收藏到“${playlist.name}”`);
}

function looksLikeSong(item) {
  if (!item || typeof item !== "object") return false;
  const info = item.musicInfo || item;
  return Boolean(
    info.title || info.songName || info.songname ||
    (info.name && (info.artist || info.singer || info.author || info.songmid || info.songId || info.hash || info.source || info.platform || info.bvid))
  );
}

function findSongArray(value, depth = 0) {
  if (depth > 7 || value == null) return [];
  if (Array.isArray(value)) {
    const songs = value.filter(looksLikeSong);
    if (songs.length) return songs;
    for (const entry of value) {
      const nested = findSongArray(entry, depth + 1);
      if (nested.length) return nested;
    }
    return [];
  }
  if (typeof value !== "object") return [];
  for (const key of ["songs", "tracks", "musicList", "songList", "list", "items", "data", "sourceList", "result"]) {
    if (key in value) {
      const nested = findSongArray(value[key], depth + 1);
      if (nested.length) return nested;
    }
  }
  return [];
}

function extractPlaylistGroups(parsed, fallbackName) {
  const possibleGroups = [];
  for (const candidate of [parsed?.playlists, parsed?.songlists, parsed?.lists, Array.isArray(parsed) ? parsed : null]) {
    if (!Array.isArray(candidate)) continue;
    for (const entry of candidate) {
      if (!entry || typeof entry !== "object") continue;
      const songs = findSongArray(entry);
      const hasNestedCollection = ["songs", "tracks", "musicList", "songList", "list", "items", "data", "sourceList"]
        .some((key) => entry[key] && typeof entry[key] === "object");
      if (songs.length && hasNestedCollection) {
        possibleGroups.push({ name: String(entry.name || entry.title || entry.playlistName || fallbackName), songs });
      }
    }
    if (possibleGroups.length) break;
  }
  if (possibleGroups.length) return possibleGroups;
  const songs = findSongArray(parsed);
  return songs.length ? [{ name: fallbackName, songs }] : [];
}

function importPlaylistGroups(groups) {
  if (!Array.isArray(groups) || !groups.length) throw new Error("没有识别到可导入的歌曲");
  let importedCount = 0;
  let importedPlaylists = 0;

  for (const group of groups) {
    if (personalSongCount() >= MAX_PERSONAL_SONGS) break;
    const sourceSongs = Array.isArray(group?.songs) ? group.songs : findSongArray(group);
    const cleaned = sourceSongs
      .flatMap((item) => cleanPlaylistItem(item) || [])
      .filter((item, index, items) => items.findIndex((entry) => itemKey(entry) === itemKey(item)) === index);
    if (!cleaned.length) continue;

    let target = personalPlaylists.find((playlist) => playlist.id === activePlaylistId) || personalPlaylists[0];
    let createTarget = false;
    if (target.songs.length || importedPlaylists > 0) {
      if (personalPlaylists.length >= MAX_PERSONAL_PLAYLISTS) continue;
      target = {
        id: randomId(),
        name: String(group?.name || `歌单 ${personalPlaylists.length + 1}`).slice(0, 20),
        songs: [],
      };
      createTarget = true;
    }

    const capacity = MAX_PERSONAL_SONGS - personalSongCount();
    const unique = cleaned
      .filter((item) => !target.songs.some((entry) => itemKey(entry) === itemKey(item)))
      .slice(0, capacity);
    if (!unique.length) continue;

    if (createTarget) personalPlaylists.push(target);
    else target.name = String(group?.name || target.name).slice(0, 20);
    target.songs.push(...unique);
    activePlaylistId = target.id;
    importedCount += unique.length;
    importedPlaylists += 1;
  }

  if (!importedCount) {
    throw new Error(personalSongCount() >= MAX_PERSONAL_SONGS
      ? "三个歌单已达到 200 首上限"
      : "最多只能保存三个歌单，或歌曲已存在");
  }
  persistPersonalPlaylist();
  personalPlaylistPage = 1;
  renderPersonalPlaylist(1);
  return { importedCount, importedPlaylists };
}

function setPlaylistImportStatus(message, isError = false) {
  const node = $("#playlistImportStatus");
  if (!node) return;
  node.textContent = message;
  node.classList.toggle("error", isError);
}

function showTab(name) {
  $$(".chipbar > button[data-tab], .tabs button").forEach((button) => button.classList.toggle("active", button.dataset.tab === name));
  $$("[data-panel]").forEach((panel) => panel.classList.toggle("active", panel.dataset.panel === name));
  if (name === "shared") {
    renderSharedPlaylists();
    if (!sharedLibraryLoaded) void refreshSharedLibrary();
  }
  if (name === "admin" && role === "admin") refreshAdminState();
}

function updateIdentity() {
  els.hostBadge.classList.toggle("hidden", !isHost);
  els.roleBadge.classList.toggle("hidden", role !== "admin");
  els.identity.textContent = role === "admin" ? "管理员 · 已登录" : nickname || "IP 地址";
  // 主机/管理员已经有独立的状态胶囊；这个按钮在两种身份下点了也不会动作
  // （onclick 直接 return），不再重复显示一行“播放主机”
  els.identity.classList.toggle("hidden", isHost || role === "admin");
  const renameButton = $("#renameButton");
  if (renameButton) renameButton.classList.toggle("hidden", isHost || role === "admin");
  $$(".host-only").forEach((node) => node.classList.toggle("hidden", !isHost));
  $$(".admin-only").forEach((node) => node.classList.toggle("hidden", !canUseAdmin()));
  $$(".real-admin-only").forEach((node) => node.classList.toggle("hidden", role !== "admin"));
  $("#adminLogin").classList.toggle("hidden", role === "admin");
  $("#adminConsole").classList.toggle("hidden", role !== "admin");
  els.adminButton.textContent = role === "admin" ? "管理控制台" : "管理员登录";
  els.chatInput.placeholder = "进入后可以聊天";
}

function renderTopbarStatus() {
  if (!state) return;
  const current = state.playback?.current || null;
  if (els.tsOnline) els.tsOnline.textContent = String(state.online ?? 0);
  if (els.tsQueue) els.tsQueue.textContent = String((state.queue || []).length);
  if (els.tsNow) {
    const title = current?.title || "等待点歌";
    els.tsNow.textContent = title;
    els.tsNow.title = current ? [title, current.artist].filter(Boolean).join(" · ") : "还没有在放的歌";
  }
  if (els.tsSource) {
    const resolved = state.playback?.resolvedSource || null;
    const source = resolved?.name || current?.sourceName || "—";
    els.tsSource.textContent = source;
    els.tsSource.title = resolved?.name
      ? `播放音源：${resolved.name}`
      : (current?.sourceName ? `来源平台：${current.sourceName}` : "尚未解析播放音源");
  }
}

async function establishHost() {
  if (!isHost || (!hostToken && role === "admin")) return false;
  try {
    const data = await api("/api/host/session", {
      method: "POST",
      body: JSON.stringify({ hostToken, clientId }),
    });
    userToken = data.token;
    nickname = data.nickname;
    localStorage.setItem("yiqi-lan-user-token", userToken);
    localStorage.setItem("yiqi-lan-nickname", nickname);
    rememberMemberId(data.memberId);
    $("#joinModal").classList.add("hidden");
    updateIdentity();
    return true;
  } catch (error) {
    isHost = false;
    hostToken = "";
    sessionStorage.removeItem("yiqi-lan-host-token");
    toast(error.message);
    return false;
  }
}

function renderCover(item) {
  const cover = coverUrlFor(item);
  els.currentCover.innerHTML = cover
    ? `<img src="${escapeHtml(cover)}" alt="${escapeHtml(item.title)}" decoding="async" onerror="this.remove()">`
    : "<span>♪</span>";
}

function renderState(nextState) {
  const previousCurrent = state?.playback?.current;
  const previousEnqueueAllowed = state?.allowEnqueue;
  state = nextState;
  // 管理员切换「禁止点歌」后，搜索结果/歌单里的点播按钮要立刻跟着变
  const enqueueAllowedNow = canEnqueueNow();
  if (previousEnqueueAllowed !== undefined && Boolean(previousEnqueueAllowed) !== enqueueAllowedNow
    && typeof renderMusicResults === "function") {
    if (musicResultItems.length) renderMusicResults(null, musicResultPage);
    if (biliResultItems.length) renderBiliResults(null, biliResultPage);
    renderPersonalPlaylist();
  }
  updateIdentity();
  els.connection.textContent = "已连接主机";
  // 标题已经写着「一起听」，房间胶囊里不再重复前缀
  const roomLabel = String(state.roomName || "").replace(/^一起听\s*[·•]\s*/, "").trim() || "点歌房";
  els.roomName.textContent = roomLabel;
  els.roomName.title = state.roomName || roomLabel;
  renderTopbarStatus();
  document.title = `${state.roomName} · 一起听`;
  // 欢迎横幅文案（管理台可自定义；\n 表示换行）
  if (els.welcomeTitle) {
    const rawTitle = String(state.welcomeTitle || "").trim();
    const DEFAULT_LINES = ["欢迎来到客厅", "拿起手机点首歌"];
    const isDefault = !rawTitle || rawTitle === DEFAULT_LINES.join("\n");
    const lines = rawTitle ? rawTitle.split("\n").filter(Boolean) : DEFAULT_LINES;
    const body = lines.map(escapeHtml);
    // 只有默认文案才把末句尾字染成主题色；自定义文案按用户原样显示
    if (isDefault) {
      const last = lines[lines.length - 1] || "";
      const emLen = Math.min(3, Math.max(0, last.length - 1));
      body[body.length - 1] = `${escapeHtml(last.slice(0, last.length - emLen))}<em>${escapeHtml(last.slice(last.length - emLen))}</em>`;
    }
    els.welcomeTitle.innerHTML = body.join("<br>");
  }
  if (els.welcomeSubtitle && typeof state.welcomeSubtitle === "string" && state.welcomeSubtitle.trim()) {
    els.welcomeSubtitle.textContent = state.welcomeSubtitle;
  }
  const lanUrl = state.lanUrls?.[0] || location.origin;
  els.lanAddress.textContent = lanUrl;
  if (els.sideLanAddress) {
    try {
      els.sideLanAddress.textContent = new URL(lanUrl).host || lanUrl;
    } catch { els.sideLanAddress.textContent = lanUrl; }
  }
  els.qrAddress.textContent = lanUrl;
  const qrSource = `/api/connect-qr.svg?address=${encodeURIComponent(lanUrl)}`;
  if (els.lanQrImage && !els.lanQrImage.src.endsWith(qrSource)) els.lanQrImage.src = qrSource;
  if (els.welcomeQrImage && !els.welcomeQrImage.src.endsWith(qrSource)) els.welcomeQrImage.src = qrSource;
  if (els.sideQrImage && !els.sideQrImage.src.endsWith(qrSource)) els.sideQrImage.src = qrSource;
  els.queueCount.textContent = state.queue.length;
  els.onlineCount.textContent = state.online;
  els.chatOnline.textContent = state.online;
  els.skipState.textContent = state.allowSkip ? "允许切歌" : "已禁止切歌";
  els.skipState.classList.toggle("off", !state.allowSkip);
  els.skip.disabled = !state.allowSkip && !canUseAdmin();
  // 按钮已经是纯图标，文案不能往 textContent 里写（会把 icon 冲掉），改写成提示
  els.skip.title = els.skip.disabled ? "当前已禁止切歌" : "切歌";
  els.skip.setAttribute("aria-label", els.skip.title);
  // 播放模式：一颗按钮循环切换 顺序 → 列表循环 → 单曲 → 随机，图标跟着变
  const mode = APP_PLAY_MODES[state.playMode] ? state.playMode : "order";
  const modeMeta = APP_PLAY_MODES[mode];
  els.playMode.disabled = state.allowPlayMode === false || (!state.allowSkip && !canUseAdmin() && !isHost);
  els.playMode.dataset.mode = mode;
  els.playMode.classList.toggle("active", mode !== "order");
  els.playMode.setAttribute("aria-pressed", String(mode !== "order"));
  els.playMode.title = els.playMode.disabled ? "播放模式已被管理员锁定" : `播放模式：${modeMeta.label}（点击切换）`;
  els.playMode.setAttribute("aria-label", els.playMode.title);
  els.playMode.querySelector("#modeIcon").innerHTML = modeMeta.icon;
  // 音量：手机上只做「遥控」，所以标题里必须写清是主机音量
  const volume = Number.isFinite(Number(state.volume)) ? Math.round(Number(state.volume)) : 80;
  paintAppVolume(volume);
  els.volume.disabled = state.allowRemoteVolume === false && !canUseAdmin();
  els.volume.title = els.volume.disabled ? "管理员已关闭远程调音量" : `主机音量 ${volume}%`;
  els.volume.setAttribute("aria-label", els.volume.title);
  // 红心收藏状态
  const favActive = state.playback?.current ? isFavorite(state.playback.current) : false;
  els.favorite.classList.toggle("active", favActive);
  els.favorite.setAttribute("aria-pressed", String(favActive));
  els.favorite.title = favActive ? "已在红心歌曲中（点击取消）" : "红心收藏这首歌";
  els.favorite.disabled = !state.playback?.current;
  // 没有正在播放的歌时重播没有意义
  if (els.replay) els.replay.disabled = !state.playback?.current;
  renderSkipPermissionControl(state.allowSkip);
  renderRepeatPermissionControl(state.allowRepeatOne !== false);
  renderSeekPermissionControl(state.allowSeek === true);
  renderQueue();
  renderMembers();
  renderChat();
  renderPlaybackProgress();
  // 别人拖了进度条：主机负责真正跳转。放在 renderState 里是因为
  // 指令只随 state 下发，SSE 一到就该处理
  void applyPendingSeek();

  const current = state.playback.current;
  if (current) {
    els.currentSource.textContent = (current.type === "bilibili"
      ? "bilibili 音频"
      : current.requesterId === "__popular__"
        ? `${current.sourceName || "音乐"} · 热门随机播放`
        : `${current.sourceName || "音乐"} · ${current.requesterName || "用户"}点播`) + (current.note ? ` · 💬 ${current.note}` : "");
    els.currentTitle.textContent = current.title;
    els.currentArtist.textContent = playbackMetaLine(current);
    renderCover(current);
  } else {
    els.currentSource.textContent = "等待点歌";
    els.currentTitle.textContent = "房间里还没有歌";
    els.currentArtist.textContent = "在下面搜一首，加入点歌队列";
    renderCover(null);
  }
  $("#banCurrentUser").classList.toggle("hidden", role !== "admin" || !current?.requesterId || current.requesterId === "__popular__" || current.requesterId === adminClientId());

  const nextKey = itemKey(current);
  if (nextKey !== lyricItemKey) {
    lyricItemKey = nextKey;
    void loadLyrics(current, nextKey);
  }
  // 先拿音源信息再放歌：服务端音源是解析入口，晚一步就会把刷新后的第一首判成「没有音源」
  const revision = Number(state.sourceRevision) || 0;
  if (isHost && revision > lastServerSourceRevision) {
    lastServerSourceRevision = revision;
    void loadServerSource(revision);
  }
  const nextPlaybackKey = current ? `${nextKey}:${state.playback.playbackId || "legacy"}` : "";
  if (isHost && nextPlaybackKey !== currentKey) {
    currentKey = nextPlaybackKey;
    playbackRecoveryKey = nextKey;
    playbackRecoveryCount = 0;
    playbackRecoveryInFlight = false;
    previewRejectedSources = new Set();
    activeResolvedSource = "";
    stallWatch = createStallWatch();
    manualPause = false;
    clearTimeout(playbackFailureTimer);
    playbackFailureTimer = 0;
    void loadHostPlayback(current);
  } else if (!current && previousCurrent) {
    currentKey = "";
  }
  if (canUseAdmin() && Date.now() - adminRefreshAt > 2500) void refreshAdminState();
}

/* ---------- 进度条拖动 ----------
   allowSeek 关闭时（默认），这条进度条是完全不可交互的纯展示条，
   和改造前一模一样：不挂监听、不出把手、光标也不变。
   开启后手机端和播放主机都能拖 —— 但真正动手的永远是主机，
   其他人拖完只是让主机把 audio.currentTime 挪过去，声音仍然从主机出。 */
const seek = {
  dragging: false,
  // 拖动期间的本地预览秒数：松手前不跟服务端走，否则手指还在拖、
  // 进度条会被每秒一次的状态刷新拽回旧位置，表现为「拖着抖」
  preview: null,
  // 松手后等回包的短暂保持：避免「跳回旧位置再跳过来」
  holdingPreview: false,
  duration: 0,
  // 拖动起点的指针坐标/值，用来判断是「点一下」还是「拖」
  startX: 0,
  moved: false,
};

function seekEnabled() {
  return Boolean(state?.allowSeek);
}

/** 把手/填充宽度按「拖动中预览值优先」绘制，保证手感连续 */
function paintProgress(position, duration) {
  const ratio = duration > 0 ? Math.min(1, Math.max(0, position / duration)) : 0;
  els.progress.style.width = `${ratio * 100}%`;
  if (els.seekThumb) els.seekThumb.style.left = `${ratio * 100}%`;
}

function seekableDuration() {
  // 直播流 / 还没解析出时长的曲目没有可拖区间
  const duration = Number(state?.playback?.duration) || 0;
  return Number.isFinite(duration) && duration > 0 ? duration : 0;
}

function renderSeekAffordance() {
  const track = els.seekTrack;
  if (!track) return;
  const on = seekEnabled() && Boolean(state?.playback?.current) && seekableDuration() > 0;
  track.classList.toggle("is-seekable", on);
  track.setAttribute("aria-disabled", on ? "false" : "true");
  track.tabIndex = on ? 0 : -1;
  if (els.seekThumb) els.seekThumb.classList.toggle("hidden", !on);
  if (!on) {
    // 权限被收回的瞬间可能正拖着，收干净，避免残留 is-dragging 和预览值
    seek.dragging = false;
    seek.preview = null;
    seek.holdingPreview = false;
    track.classList.remove("is-dragging");
  }
}

async function commitSeek(position) {
  try {
    await api("/api/playback/seek", {
      method: "POST",
      body: JSON.stringify({ position }),
    });
  } catch (error) {
    // 失败就把预览值丢掉，让进度条立刻回到服务端的真实位置
    seek.preview = null;
    toast(error.message);
  }
}

/** 由指针横坐标算出目标秒数 */
function positionFromPointer(clientX) {
  const rect = els.seekTrack.getBoundingClientRect();
  if (!rect.width) return 0;
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  const duration = seekableDuration() || seek.duration;
  return ratio * duration;
}

function bindSeekTrack() {
  const track = els.seekTrack;
  if (!track) return;

  const begin = (event) => {
    if (!seekEnabled() || !seekableDuration()) return;
    // 只认主键/单指，右键、多指手势都不该触发拖动
    if (event.pointerType === "mouse" && event.button !== 0) return;
    seek.dragging = true;
    seek.duration = seekableDuration();
    seek.startX = event.clientX;
    seek.moved = false;
    seek.preview = positionFromPointer(event.clientX);
    track.classList.add("is-dragging");
    track.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  };

  const move = (event) => {
    if (!seek.dragging) return;
    // 手指有自然抖动，位移超过 3px 才算真的在拖，否则当成「点一下跳转」
    if (!seek.moved && Math.abs(event.clientX - seek.startX) > 3) seek.moved = true;
    seek.preview = positionFromPointer(event.clientX);
    paintProgress(seek.preview, seek.duration);
    // 时间文本也跟着手指出数字，否则拖的时候只有条在动、秒数还是旧的，看着像没反应
    els.elapsed.textContent = formatTime(seek.preview);
    if (document.activeElement === track) {
      track.setAttribute("aria-valuenow", String(Math.round((seek.preview / (seek.duration || 1)) * 100)));
    }
  };

  const end = (event) => {
    if (!seek.dragging) return;
    seek.dragging = false;
    track.classList.remove("is-dragging");
    track.releasePointerCapture?.(event.pointerId);
    const target = seek.preview;
    if (target != null) {
      // 松手到服务端回包有几十到几百毫秒，这段时间先拿目标值顶着，
      // 否则进度条会「跳回旧位置再跳过来」，看着像拖动失败。
      // 下一次状态刷新只要和它差得够远（说明别人又切了歌/跳了位置）就自然让位。
      seek.preview = target;
      seek.holdingPreview = true;
      void commitSeek(target).finally(() => {
        // 交给状态刷新接管：preview 继续留一小段，等真实位置追上再放
        setTimeout(() => { if (!seek.dragging) { seek.preview = null; seek.holdingPreview = false; } }, 1200);
      });
    } else {
      seek.preview = null;
    }
  };

  track.addEventListener("pointerdown", begin);
  track.addEventListener("pointermove", move);
  track.addEventListener("pointerup", end);
  // 手指滑出轨道 / 系统打断（来电、切后台）也要收尾，否则会永远卡在拖动态
  track.addEventListener("pointercancel", end);
  track.addEventListener("lostpointercapture", end);

  // 键盘可访问：允许开启后，左右方向键按 5 秒步进
  track.addEventListener("keydown", (event) => {
    if (!seekEnabled() || !seekableDuration()) return;
    const step = event.shiftKey ? 30 : 5;
    const current = Number(state?.playback?.position) || 0;
    let target = null;
    if (event.key === "ArrowRight") target = current + step;
    else if (event.key === "ArrowLeft") target = current - step;
    else if (event.key === "Home") target = 0;
    else if (event.key === "End") target = seekableDuration();
    if (target == null) return;
    event.preventDefault();
    void commitSeek(Math.min(seekableDuration(), Math.max(0, target)));
  });
}

function renderPlaybackProgress() {
  if (!state) return;
  const playback = state.playback;
  let position = Number(playback.position) || 0;
  if (playback.status === "playing" && playback.startedAt) {
    position = Math.max(position, (serverNow() - Number(playback.startedAt)) / 1000);
  }
  const duration = Number(playback.duration) || 0;
  // 拖动中（以及松手后等回包的这一小段）不用服务端的位置，
  // 否则每次状态刷新都会把进度条拽回去，看着像拖动失败
  const usePreview = seek.preview != null && (seek.dragging || seek.holdingPreview);
  const shown = usePreview ? seek.preview : position;
  els.elapsed.textContent = formatTime(shown);
  els.duration.textContent = formatTime(duration);
  paintProgress(shown, duration);
  renderSeekAffordance();
  if (els.seekTrack && seekEnabled()) {
    els.seekTrack.setAttribute("aria-valuemax", String(Math.round(duration)));
    els.seekTrack.setAttribute("aria-valuenow", String(Math.round(shown)));
    els.seekTrack.setAttribute("aria-valuetext", `${formatTime(shown)} / ${formatTime(duration)}`);
  }
  renderLyricPeek(position);
  const isBili = state.playback.current?.type === "bilibili";
  els.playbackHint.classList.toggle("warn", playback.status === "error");
  els.playbackHint.textContent = playback.status === "error"
    ? isHost ? "音频自动播放失败，请点击播放按钮重试" : "播放主机尚未成功输出声音"
    : isBili
      ? playback.status === "playing"
        ? "bilibili 音频正在主机自动播放"
        : "正在由主机自动解析 bilibili 音频"
      : "声音只从播放主机的扬声器输出";
  els.hostPlay.classList.remove("bili-ready");
  els.hostPlay.disabled = false;
  els.hostPlay.textContent = audio.paused ? "▶" : "Ⅱ";
  renderQueueWait();
}

/* 歌词解析已抽到共享模块 /lyrics.js（tv.js / app.js / 单测共用），
   本文件只调统一入口 YiqiLyrics.parse */

/* 曲目副标题：歌手去重、专辑和歌名重复时不显示、剥掉音源带出来的内部 ID
   原来会显示成「于梓贝 / KidAnbary / KidAnbary · 一颗糖的勇气 (334424044)」 */
function playbackMetaLine(item) {
  const clean = (value) => String(value || "")
    .replace(/\s*[(（]\d{5,}[)）]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  const seen = new Set();
  const artists = clean(item.artist)
    .split(/\s*[/、,，&;；]\s*/)
    .map(clean)
    .filter((name) => {
      if (!name) return false;
      const key = name.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const artistText = artists.join(" / ");
  const title = clean(item.title).toLowerCase();
  const album = clean(item.album);
  const showAlbum = Boolean(album) && album.toLowerCase() !== title && album.toLowerCase() !== artistText.toLowerCase();
  return [artistText, showAlbum ? album : ""].filter(Boolean).join(" · ") || "未知歌手";
}

async function loadLyrics(item, expectedKey) {
  lyricLines = [];
  lyricFallbackText = [];
  renderLyricPeek(0);
  if (!item || item.type !== "music") return;
  try {
    const data = await api("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) });
    if (lyricItemKey !== expectedKey) return;
    // 解析器自动按 yrc > 增强 LRC > 普通 LRC 选最优；关掉翻译设置时译文轨按空处理
    const parsed = window.YiqiLyrics.parse({
      lyric: data.lyric || "",
      tlyric: data.tlyric || "",
      yrc: data.yrc || "",
      ytlrc: data.ytlrc || "",
      title: item.title || "",
      translationEnabled: data.translationEnabled !== false,
    });
    lyricLines = parsed.lines;
    lyricFallbackText = parsed.fallback;
    renderPlaybackProgress();
  } catch {
    if (lyricItemKey === expectedKey) lyricLines = [];
  }
}

// 主页歌词小窗：对齐 TV 大屏的「滚动轨道」模式——整首歌词铺在一条轨道上，
// 换句时轨道平滑平移让当前句居中，上下边缘靠渐变遮罩淡入淡出。
const lyricPeekState = { key: "", track: null, rowEls: [], active: -1 };
const LYRIC_ROW_H = 32; // 每行高度(px)，容器 96px 正好露出三行

function lyricPeekReset() {
  lyricPeekState.key = "";
  lyricPeekState.track = null;
  lyricPeekState.rowEls = [];
  lyricPeekState.active = -1;
}

function lyricPeekBuildTrack(key) {
  const st = lyricPeekState;
  st.key = key;
  st.active = -1;
  const track = document.createElement("div");
  track.className = "np-lyric-track";
  st.rowEls = lyricLines.map((line) => {
    const row = document.createElement("div");
    row.className = "np-lyric-row";
    // 作词/作曲这类署名行照常显示，只是弱化一档：不是唱出来的词
    row.innerHTML = `<span class="np-lyric-line${line.credit ? " is-credit" : ""}">${escapeHtml(line.text) || "&nbsp;"}</span>`;
    track.appendChild(row);
    return row;
  });
  st.track = track;
  els.lyricPeek?.replaceChildren(track);
}

function renderLyricPeek(position) {
  if (!els.lyricPeek) return;
  const itemKey = `${state?.playback?.current?.source || ""}:${state?.playback?.current?.songId || ""}`;
  const wrap = (html) => { lyricPeekReset(); els.lyricPeek.innerHTML = `<div class="demo-stack">${html}</div>`; };
  if (!state?.playback?.current) {
    wrap(`<span class="np-lyric-empty">等待点歌</span>`);
    return;
  }
  if (!lyricLines.length) {
    if (lyricFallbackText.length) {
      const fallback = lyricFallbackText.slice(0, 3);
      wrap(`<span>${escapeHtml(fallback[0] || "")}</span><strong>${escapeHtml(fallback[1] || fallback[0] || "歌词")}</strong><span>${escapeHtml(fallback[2] || "")}</span>`);
    } else {
      wrap(`<span class="np-lyric-empty">暂无同步歌词</span>`);
    }
    return;
  }
  // 轨道复用：同首歌不重建 DOM，只更新类名和位移
  if (lyricPeekState.key !== itemKey || !lyricPeekState.track) lyricPeekBuildTrack(itemKey);
  let active = window.YiqiLyrics.activeLineIndex(lyricLines, position, 0.15);
  if (active < 0) active = 0;
  if (active === lyricPeekState.active) return;
  lyricPeekState.active = active;
  const { rowEls, track } = lyricPeekState;
  rowEls.forEach((row, index) => {
    row.classList.toggle("is-active", index === active);
    row.classList.toggle("is-done", index < active);
  });
  // 把当前句推到窗口正中：中心 48px - 行高一半 - active 行之前的总高度
  const offset = 48 - LYRIC_ROW_H / 2 - active * LYRIC_ROW_H;
  track.style.transform = `translateY(${offset}px)`;
}

/** 队列里没有时长信息时，按一首歌 3.5 分钟粗估，避免出现「约 0 分钟」。 */
const DEFAULT_TRACK_SECONDS = 210;

/** 「轮到我了吗」要比对的本人标识：管理员用 admin:<设备标识> 点歌，主机用设备标识，普通成员用公开成员 ID。 */
function queueWaitMineIds() {
  if (role === "admin") return [adminClientId(), clientId];
  if (isHost) return [clientId];
  return memberId ? [memberId] : [];
}

/** 估算「我还要等多久」：当前这首剩下的时间 + 排在我第一首歌前面的所有歌曲时长。 */
function queueWaitInfo() {
  if (!state) return null;
  const mineIds = queueWaitMineIds();
  if (!mineIds.length) return null;
  const isMine = (id) => mineIds.includes(String(id || ""));
  const current = state.playback?.current;
  const playback = state.playback || {};
  if (current && isMine(current.requesterId)) {
    return { mine: true, text: `正在播放你点的《${current.title}》` };
  }
  const queue = state.queue || [];
  const index = queue.findIndex((row) => isMine(row.requesterId));
  if (index < 0) return null;
  let seconds = 0;
  if (current) {
    const duration = Number(playback.duration) || parseDurationSeconds(current.duration) || DEFAULT_TRACK_SECONDS;
    let position = Number(playback.position) || 0;
    if (playback.status === "playing" && playback.startedAt) {
      position = Math.max(position, (serverNow() - Number(playback.startedAt)) / 1000);
    }
    seconds += Math.max(0, duration - position);
  }
  for (let i = 0; i < index; i += 1) {
    seconds += parseDurationSeconds(queue[i]?.duration) || DEFAULT_TRACK_SECONDS;
  }
  const title = queue[index].title || "下一首";
  if (!current) return { mine: false, text: `马上轮到你：《${title}》` };
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return { mine: false, text: `约 ${minutes} 分钟后轮到你：《${title}》` };
}

function renderQueueWait() {
  const el = $("#queueWait");
  if (!el) return;
  const info = queueWaitInfo();
  if (!info) {
    el.classList.add("hidden");
    el.textContent = "";
    el.classList.remove("is-now");
    return;
  }
  el.textContent = info.mine ? `🎤 ${info.text}` : `⏳ ${info.text}`;
  el.classList.remove("hidden");
  el.classList.toggle("is-now", Boolean(info.mine));
}

function renderQueue() {
  renderQueueWait();
  const items = state?.queue || [];
  if (!items.length) {
    els.queueList.className = "queue-list empty-state";
    els.queueList.innerHTML = canEnqueueNow() ? "还没有人点歌" : "管理员已关闭点歌";
    return;
  }
  els.queueList.className = "queue-list";
  const fragment = document.createDocumentFragment();
  items.forEach((item, index) => {
    const row = document.createElement("article");
    row.className = `queue-row ${item.pinned ? "pinned" : ""} ${canUseAdmin() ? "admin-visible" : ""}`;
    // 只能删自己的歌（管理员/主机可代删）——与服务端 DELETE /api/queue/:id 的校验一致。
    // 不给自己没权限的按钮，避免点了才弹 403 的挫败感。
    const canRemove = canUseAdmin() || item.requesterId === ownMemberId();
    row.innerHTML = `
      <span class="queue-number">${item.pinned ? "📌" : index + 1}</span>
      <div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.artist)} · ${escapeHtml(item.requesterName)}点播</span>${item.note ? `<span class="queue-note">💬 ${escapeHtml(item.note)}</span>` : ""}</div>
      <div class="queue-actions">
        ${canRemove ? `<button class="remove" title="删除">×</button>` : ""}
        ${canUseAdmin() ? `
          <button class="pin admin-action" title="${item.pinned ? "取消置顶" : "置顶"}">📌</button>
        ` : ""}
        ${role === "admin" ? `
          <button class="ban admin-action" title="拉黑音乐">⊘</button>
          ${item.requesterId === adminClientId() ? "" : `<button class="user-ban admin-action" title="拉黑用户">拉黑用户</button>`}
        ` : ""}
      </div>
    `;
    row.querySelector(".remove")?.addEventListener("click", () => removeQueue(item.queueId));
    if (canUseAdmin()) {
      row.querySelector(".pin").onclick = () => adminAction(`/api/admin/queue/${item.queueId}`, { method: "PATCH", body: JSON.stringify({ pinned: !item.pinned }) });
    }
    if (role === "admin") {
      row.querySelector(".ban").onclick = () => adminAction("/api/admin/ban-song", { method: "POST", body: JSON.stringify({ item }) }, "已拉黑该音乐");
      const userBanButton = row.querySelector(".user-ban");
      if (userBanButton) {
        userBanButton.onclick = () => {
          if (confirm(`拉黑用户“${item.requesterName}”并移除其点歌吗？`)) {
            adminAction("/api/admin/ban-user", { method: "POST", body: JSON.stringify({ clientId: item.requesterId }) }, "用户已拉黑");
          }
        };
      }
    }
    fragment.append(row);
  });
  // 一次性替换：先清空再逐条插入会让页面高度瞬间塌陷，手机上表现为整页抖动
  els.queueList.replaceChildren(fragment);
}

function formatFileSize(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function chatAttachment(message) {
  if (!message.attachmentUrl || !message.attachmentName) return "";
  const url = escapeHtml(message.attachmentUrl);
  const name = escapeHtml(message.attachmentName);
  if (message.attachmentKind === "image") {
    return `<a href="${url}" target="_blank" rel="noopener" title="查看原图"><img class="chat-image" src="${url}" alt="${name}" loading="lazy"></a>`;
  }
  return `<a class="chat-file" href="${url}" download="${name}"><i>↧</i><span><strong>${name}</strong><small>${formatFileSize(message.attachmentSize)} · 点击下载</small></span></a>`;
}

async function removeChatMessage(id, action) {
  const prompt = action === "删除" ? "确定删除这条聊天内容吗？" : "确定撤回这条消息吗？";
  if (!confirm(prompt)) return;
  try {
    await api(`/api/chat/${id}`, { method: "DELETE" });
    toast(action === "删除" ? "消息已删除" : "消息已撤回");
  } catch (error) {
    toast(error.message);
  }
}

function renderChat() {
  const messages = state?.messages || [];
  // 用户往上翻历史消息时不要每次都把他拽回底部（手机上看起来就是「乱跳」）
  const nearBottom = els.chatList.scrollHeight - els.chatList.scrollTop - els.chatList.clientHeight < 80;
  els.chatList.innerHTML = messages.map((message) => {
    const canDelete = canUseAdmin() || (!message.recalled && message.clientId === ownMemberId());
    const action = canUseAdmin() ? "删除" : "撤回";
    const content = message.recalled
      ? `<p class="chat-recalled">${escapeHtml(message.nickname)} 撤回了一条消息</p>`
      : `${message.body ? `<p>${escapeHtml(message.body)}</p>` : ""}${chatAttachment(message)}`;
    return `
    <div class="chat-line" data-message-id="${message.id}">
      <span class="chat-avatar">${escapeHtml(message.role === "admin" ? "管" : message.nickname.slice(0, 1))}</span>
      <div class="chat-bubble">
        <div class="chat-bubble-head"><b>${escapeHtml(message.nickname)}</b><time>${new Date(message.createdAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time>${canDelete ? `<button class="chat-message-action" type="button" data-chat-action="${action}">${action}</button>` : ""}</div>
        ${content}
      </div>
    </div>
  `;
  }).join("") || `<div class="empty-state">还没有消息</div>`;
  els.chatList.querySelectorAll("[data-chat-action]").forEach((button) => {
    const id = Number(button.closest("[data-message-id]")?.dataset.messageId);
    button.onclick = () => removeChatMessage(id, button.dataset.chatAction);
  });
  if (nearBottom) els.chatList.scrollTop = els.chatList.scrollHeight;
}

function renderMembers() {
  const members = state?.members || [];
  els.memberList.innerHTML = members.map((member) => `
    <span title="加入地址 ${escapeHtml(member.ip || "未知")}"><i></i>${escapeHtml(member.nickname)} <small>${escapeHtml(member.ip || "")}</small></span>
  `).join("") || "<em>等待成员加入</em>";
}

/** 现在能不能点歌：管理员没开「禁止点歌」，或者自己就是管理员/播放主机。 */
function canEnqueueNow() {
  return state?.allowEnqueue !== false || canUseAdmin() || isHost;
}

async function enqueue(item, { playNext = false } = {}) {
  if (!canEnqueueNow()) return toast("管理员已关闭点歌，现在只有管理员和播放主机可以点歌");
  if (!(await ensureJoined())) return;
  try {
    // 「点播」= 插到下一首播放（服务端 position:"next"）；「加入队列」= 排到队尾
    const note = currentQueueNote();
    const payload = playNext ? { item, position: "next" } : { item };
    if (note) payload.note = note;
    await api("/api/queue", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    toast(playNext ? `《${item.title}》将在下一首播放` : `《${item.title}》已加入共享队列`);
    if (note) clearQueueNote();
    showTab("music");
  } catch (error) {
    toast(error.message);
  }
}

async function enqueuePlaylist(items) {
  if (!canEnqueueNow()) return toast("管理员已关闭点歌，现在只有管理员和播放主机可以点歌");
  if (!(await ensureJoined())) return;
  if (!items.length) return toast("当前歌单没有歌曲");
  try {
    const note = currentQueueNote();
    const payload = { items: items.slice(0, MAX_PERSONAL_SONGS) };
    if (note) payload.note = note;
    const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify(payload) });
    toast(`已将 ${data.added} 首歌曲加入共享队列${data.skipped ? `，跳过 ${data.skipped} 首` : ""}${data.limitHit ? "（已达每人排队上限）" : ""}`);
    if (note) clearQueueNote();
    showTab("music");
  } catch (error) {
    toast(error.message);
  }
}

async function removeQueue(id) {
  try {
    await api(`/api/queue/${id}`, { method: "DELETE" });
    toast("已从队列删除");
  } catch (error) {
    toast(error.message);
  }
}

async function skip() {
  try {
    await api("/api/playback/skip", { method: "POST", body: "{}" });
    toast("已切到下一首");
  } catch (error) {
    toast(error.message);
  }
}

/** 从头重新播放当前这首，不动队列。手机端点歌时想再听一遍用。 */
async function replayCurrent() {
  if (!(await ensureJoined())) return;
  if (!state?.playback?.current) return toast("当前没有正在播放的歌曲");
  try {
    const data = await api("/api/playback/replay", { method: "POST", body: "{}" });
    toast(data.title ? `正在重播：${data.title}` : "已重新播放");
  } catch (error) {
    toast(error.message);
  }
}



async function adminAction(path, options, success = "设置已更新") {
  try {
    await api(path, options);
    toast(success);
    await refreshAdminState();
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

/** 经典控制台里的「自动播放来源」下拉：热门榜单 / 红心歌曲 / 各张自建歌单 */
function renderAutoPlaySourceSelect(autoPlay) {
  const select = $("#autoPlaySource");
  if (!select) return;
  const current = String(autoPlay?.autoPlaySource || "hot");
  const likedCount = Number(adminState?.autoPlayLikedCount) || 0;
  const playlists = Array.isArray(adminState?.autoPlayPlaylists) ? adminState.autoPlayPlaylists : [];
  const options = [
    ["hot", "热门榜单随机（默认）"],
    ["liked", `红心歌曲（${likedCount} 首）`],
    ...playlists.map((list) => [`list:${list.id}`, `自建歌单：${list.name}（${Number(list.count) || 0} 首）`]),
  ];
  if (!options.some(([value]) => value === current)) options.push([current, "已失效的来源（将回退热门）"]);
  select.innerHTML = options
    .map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`)
    .join("");
  select.value = current;
}

async function refreshAdminState() {
  if (!canUseAdmin()) return;
  try {
    adminState = await api("/api/admin/state");
    adminRefreshAt = Date.now();
    $("#adminSourceName").textContent = adminState.sourceName ? `当前音源：${adminState.sourceName}` : "尚未设置共享音源";
    // 欢迎文案输入框：仅在用户没在编辑时回填
    const editingWelcome = document.activeElement instanceof Element && document.activeElement.closest("section.real-admin-only h3 + label");
    if (!editingWelcome) {
      if ($("#welcomeTitleInput")) $("#welcomeTitleInput").value = state?.welcomeTitle || "欢迎来到客厅\n拿起手机点首歌";
      if ($("#welcomeSubtitleInput")) $("#welcomeSubtitleInput").value = state?.welcomeSubtitle || "";
    }
    const allowUserAdmin = adminState.allowUserAdmin === true;
    $("#allowUserAdmin").checked = allowUserAdmin;
    $("#userAdminStatus").textContent = allowUserAdmin ? "已开启：普通用户可使用多数管理功能" : "当前仅管理员可管理";
    // 进度条拖动权限：publicState 里也有一份（renderState 会刷），
    // 这里刷一次是为了管理员刚点完按钮时面板状态立刻对齐
    if (typeof adminState.allowSeek === "boolean") renderSeekPermissionControl(adminState.allowSeek);
    const autoPlay = adminState.autoPlay || {};
    const editingAutoPlay = document.activeElement instanceof Element && document.activeElement.closest(".autoplay-settings");
    if (!editingAutoPlay) {
      $("#autoPlayEnabled").checked = autoPlay.autoPlayEnabled !== false;
      renderAutoPlaySourceSelect(autoPlay);
      $("#excludeDjInAutoPlay").checked = autoPlay.excludeDjInAutoPlay !== false;
      $("#excludeNoisyInAutoPlay").checked = autoPlay.excludeNoisyInAutoPlay !== false;
      $("#preferChineseInAutoPlay").checked = autoPlay.preferChineseInAutoPlay !== false;
      $("#foreignLanguageWeight").value = autoPlay.foreignLanguageWeight ?? 0.15;
      $("#recentHistorySize").value = autoPlay.recentHistorySize ?? 30;
      $("#repeatCooldownMinutes").value = autoPlay.repeatCooldownMinutes ?? 120;
      $("#historyMaxSize").value = autoPlay.historyMaxSize ?? 200;
      $("#chartRefreshIntervalMinutes").value = autoPlay.chartRefreshIntervalMinutes ?? 60;
      $("#chartCacheTtlMinutes").value = autoPlay.chartCacheTtlMinutes ?? 60;
      $("#chartFetchLimit").value = autoPlay.chartFetchLimit ?? 200;
      $("#enableNewSongChart").checked = autoPlay.enableNewSongChart !== false;
      $("#enableRisingChart").checked = autoPlay.enableRisingChart !== false;
      $("#preferUnplayedInCurrentRound").checked = autoPlay.preferUnplayedInCurrentRound !== false;
      $("#newSongExploreProbability").value = autoPlay.newSongExploreProbability ?? 0.3;
      $("#unplayedSongProbability").value = autoPlay.unplayedSongProbability ?? 0.5;
      $("#otherSongProbability").value = autoPlay.otherSongProbability ?? 0.2;
      $("#hotChartWeight").value = autoPlay.chartSourceWeights?.hot ?? 0.5;
      $("#newChartWeight").value = autoPlay.chartSourceWeights?.new ?? 0.25;
      $("#risingChartWeight").value = autoPlay.chartSourceWeights?.rising ?? 0.25;
      $("#txPlatformWeight").value = autoPlay.platformSourceWeights?.tx ?? 1;
      $("#wyPlatformWeight").value = autoPlay.platformSourceWeights?.wy ?? 1;
      $("#kwPlatformWeight").value = autoPlay.platformSourceWeights?.kw ?? 1;
      $("#kgPlatformWeight").value = autoPlay.platformSourceWeights?.kg ?? 1;
      $("#autoPlayExcludeKeywords").value = (autoPlay.autoPlayExcludeKeywords || []).join("\n");
      $("#autoPlayNoisyKeywords").value = (autoPlay.autoPlayNoisyKeywords || []).join("\n");
    }
    $("#autoPlayHistoryStatus").textContent = `已持久化记录 ${adminState.recentHistoryCount || 0} 首最近播放歌曲`;
    const chart = adminState.chart || {};
    const fetchedText = chart.fetchedAt ? new Date(chart.fetchedAt).toLocaleString("zh-CN", { hour12: false }) : "尚未成功获取";
    const counts = chart.platformCounts || {};
    $("#chartRefreshStatus").textContent = `热门池 v${chart.version || 0} · ${chart.songCount || 0} 首 · QQ ${counts.tx || 0} / 网易云 ${counts.wy || 0} / 酷我 ${counts.kw || 0} / 酷狗 ${counts.kg || 0} · 新增 ${chart.newSongCount || 0} · 本轮已播 ${adminState.currentChartPlayedCount || 0} · ${chart.refreshing ? "正在刷新" : `更新于 ${fetchedText}`}`;
    renderRepeatPermissionControl(adminState.allowRepeatOne !== false);
    renderShutdownSchedule(adminState.scheduledShutdownAt);
    renderBlacklists();
  } catch (error) {
    toast(error.message);
  }
}

function renderBlacklists() {
  const users = $("#userBlacklist");
  users.className = adminState.users.length ? "blacklist" : "blacklist empty-state";
  users.innerHTML = adminState.users.length ? adminState.users.map((user) => `
    <div class="blacklist-row"><span>${escapeHtml(user.nickname)}</span><button data-user="${escapeHtml(user.clientId)}">移出</button></div>
  `).join("") : "没有被拉黑的用户";
  users.querySelectorAll("[data-user]").forEach((button) => {
    button.onclick = () => adminAction(`/api/admin/ban-user/${encodeURIComponent(button.dataset.user)}`, { method: "DELETE" }, "用户已移出黑名单");
  });

  const songs = $("#songBlacklist");
  songs.className = adminState.songs.length ? "blacklist" : "blacklist empty-state";
  songs.innerHTML = adminState.songs.length ? adminState.songs.map((entry) => `
    <div class="blacklist-row"><span>${escapeHtml(entry.item.title)} · ${escapeHtml(entry.item.artist)}</span><button data-song="${escapeHtml(entry.songKey)}">移出</button></div>
  `).join("") : "没有被拉黑的音乐";
  songs.querySelectorAll("[data-song]").forEach((button) => {
    button.onclick = () => adminAction(`/api/admin/ban-song/${encodeURIComponent(button.dataset.song)}`, { method: "DELETE" }, "音乐已移出黑名单");
  });
}

function appendPagination(container, total, page, onPage, pageSize = SEARCH_PAGE_SIZE, ariaLabel = "搜索结果页码") {
  const pageCount = Math.ceil(total / pageSize);
  if (pageCount <= 1) return;
  const pagination = document.createElement("nav");
  pagination.className = "pagination";
  pagination.setAttribute("aria-label", ariaLabel);
  for (let value = 1; value <= pageCount; value += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = String(value);
    button.classList.toggle("active", value === page);
    if (value === page) button.setAttribute("aria-current", "page");
    button.onclick = () => onPage(value);
    pagination.append(button);
  }
  container.append(pagination);
}

function renderMusicResults(songs, requestedPage = 1) {
  if (Array.isArray(songs)) musicResultItems = songs;
  const container = $("#musicResults");
  const total = musicResultItems.length;
  const pageCount = Math.max(1, Math.ceil(total / SEARCH_PAGE_SIZE));
  musicResultPage = Math.min(Math.max(1, requestedPage), pageCount);
  const visibleItems = musicResultItems.slice((musicResultPage - 1) * SEARCH_PAGE_SIZE, musicResultPage * SEARCH_PAGE_SIZE);
  container.className = total ? "results" : "results empty-state";
  container.innerHTML = "";
  if (!total) {
    container.textContent = "没有找到结果";
    return;
  }
  const canQueue = canEnqueueNow();
  const queueHint = canQueue ? "" : "管理员已关闭点歌";
  visibleItems.forEach((item) => {
    const row = document.createElement("article");
    row.className = "result-row";
    const favored = isFavorite(item);
    row.innerHTML = `${thumb(item)}<div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.artist)} · ${escapeHtml(item.album || item.sourceName)}</span></div><div class="row-acts"><button class="favorite ${favored ? "active" : ""}" title="${favored ? "取消我的最爱" : "我的最爱"}" aria-label="${favored ? "取消我的最爱" : "我的最爱"}">${favored ? "♥" : "♡"}</button><button class="add" title="${canQueue ? "加入队列" : queueHint}"${canQueue ? "" : " disabled"}>加入队列</button><button class="play-now" title="${canQueue ? "下一首播放" : queueHint}"${canQueue ? "" : " disabled"}>点播</button></div>`;
    row.querySelector(".favorite").onclick = () => toggleFavorite(item);
    row.querySelector(".play-now").onclick = () => enqueue(item, { playNext: true });
    row.querySelector(".add").onclick = () => enqueue(item);
    container.append(row);
  });
  appendPagination(container, total, musicResultPage, (page) => {
    renderMusicResults(null, page);
    scrollBlockIntoView(container);
  });
}

function renderBiliResults(items, requestedPage = 1) {
  if (Array.isArray(items)) biliResultItems = items;
  const container = $("#biliResults");
  const total = biliResultItems.length;
  const pageCount = Math.max(1, Math.ceil(total / SEARCH_PAGE_SIZE));
  biliResultPage = Math.min(Math.max(1, requestedPage), pageCount);
  const visibleItems = biliResultItems.slice((biliResultPage - 1) * SEARCH_PAGE_SIZE, biliResultPage * SEARCH_PAGE_SIZE);
  container.className = total ? "results video-results" : "results video-results empty-state";
  container.innerHTML = "";
  if (!total) {
    container.textContent = "没有找到B站内容";
    return;
  }
  visibleItems.forEach((item) => {
    const row = document.createElement("article");
    row.className = "result-row title-only";
    const favored = isFavorite(item);
    row.innerHTML = `${thumb(item)}<div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.artist)} · ${escapeHtml(item.duration)}</span></div><div class="row-acts"><button class="favorite ${favored ? "active" : ""}" title="${favored ? "取消我的最爱" : "我的最爱"}" aria-label="${favored ? "取消我的最爱" : "我的最爱"}">${favored ? "♥" : "♡"}</button><button class="add" title="${canEnqueueNow() ? "加入B站播放队列" : "管理员已关闭点歌"}"${canEnqueueNow() ? "" : " disabled"}>加入队列</button></div>`;
    row.querySelector(".favorite").onclick = () => toggleFavorite(item);
    row.querySelector(".add").onclick = () => enqueue(item);
    container.append(row);
  });
  appendPagination(container, total, biliResultPage, (page) => {
    renderBiliResults(null, page);
    scrollBlockIntoView(container);
  });
}

function renderPersonalPlaylist(requestedPage = personalPlaylistPage) {
  const container = $("#personalPlaylist");
  const playlist = activePlaylist();
  const songs = playlist?.songs || [];
  const pageCount = Math.max(1, Math.ceil(songs.length / PERSONAL_PLAYLIST_PAGE_SIZE));
  personalPlaylistPage = Math.min(Math.max(1, requestedPage), pageCount);
  const visibleSongs = songs.slice(
    (personalPlaylistPage - 1) * PERSONAL_PLAYLIST_PAGE_SIZE,
    personalPlaylistPage * PERSONAL_PLAYLIST_PAGE_SIZE,
  );
  $("#playlistTabs").innerHTML = `
    <button class="${activePlaylistId === "favorites" ? "active" : ""}" data-playlist-id="favorites">♥ 红心歌曲 <small>${favoriteSongs.length}</small></button>
  ` + personalPlaylists.map((entry) => `
    <span class="playlist-tab${entry.id === playlist?.id ? " active" : ""}" data-playlist-id="${escapeHtml(entry.id)}">
      <button class="playlist-tab-name" type="button">${escapeHtml(entry.name)} <small>${entry.songs.length}</small></button>
      <button class="playlist-tab-del" type="button" title="删除歌单“${escapeHtml(entry.name)}”" aria-label="删除歌单${escapeHtml(entry.name)}">×</button>
    </span>
  `).join("");
  $("#playlistTabs").querySelectorAll(".playlist-tab").forEach((tab) => {
    const id = tab.dataset.playlistId;
    tab.querySelector(".playlist-tab-name").onclick = () => {
      activePlaylistId = id;
      personalPlaylistPage = 1;
      persistPersonalPlaylist();
      renderPersonalPlaylist(1);
    };
    tab.querySelector(".playlist-tab-del").onclick = async (event) => {
      event.stopPropagation();
      const entry = personalPlaylists.find((item) => item.id === id);
      if (!entry) return;
      const ok = await uiConfirm({
        title: "删除歌单",
        message: `删除歌单“${entry.name}”（${entry.songs.length} 首）？删除后无法恢复。`,
        okText: "删除",
      });
      if (!ok) return;
      personalPlaylists = personalPlaylists.filter((item) => item.id !== id);
      if (activePlaylistId === id) activePlaylistId = personalPlaylists[0]?.id || "";
      // 先持久化删除结果，再在删光时重建默认歌单（否则会从 localStorage 读回刚删的歌单）
      persistPersonalPlaylist();
      if (!personalPlaylists.length) {
        loadPersonalPlaylist();
        persistPersonalPlaylist();
      }
      personalPlaylistPage = 1;
      renderPersonalPlaylist(1);
      toast(`已删除歌单“${entry.name}”`);
    };
  });
  // 红心歌曲 tab（重构时漏绑了点击，导致歌单打不开）
  $("#playlistTabs").querySelector('[data-playlist-id="favorites"]').onclick = () => {
    activePlaylistId = "favorites";
    personalPlaylistPage = 1;
    renderPersonalPlaylist(1);
  };
  $("#playlistLimit").textContent = `${personalSongCount()} / ${MAX_PERSONAL_SONGS}`;
  $("#newPlaylist").disabled = personalPlaylists.length >= MAX_PERSONAL_PLAYLISTS;
  $("#playPlaylist").disabled = !songs.length || !canEnqueueNow();
  $("#shufflePlaylist").disabled = !songs.length || !canEnqueueNow();
  $("#importPlaylist").disabled = personalSongCount() >= MAX_PERSONAL_SONGS;
  $("#importLocalMusic").disabled = personalSongCount() >= MAX_PERSONAL_SONGS;
  $("#importPlaylistLink").disabled = personalSongCount() >= MAX_PERSONAL_SONGS;
  container.className = songs.length ? "results" : "results empty-state";
  container.innerHTML = "";
  if (!songs.length) {
    personalPlaylistPage = 1;
    container.textContent = activePlaylistId === "favorites" ? "还没有红心歌曲，搜索时点击 ♡ 即可收藏" : `“${playlist?.name || "我的歌单"}”还没有收藏歌曲`;
    return;
  }
  visibleSongs.forEach((item) => {
    const row = document.createElement("article");
    row.className = "result-row";
    row.innerHTML = `${thumb(item)}<div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.artist)} · ${escapeHtml(item.sourceName)}</span></div><div class="row-acts"><button class="play-now" title="${canEnqueueNow() ? "加入共享队列" : "管理员已关闭点歌"}"${canEnqueueNow() ? "" : " disabled"}>▶</button><button class="remove-local" title="从本机歌单删除">×</button></div>`;
    row.querySelector(".play-now").onclick = () => enqueue(item);
    row.querySelector(".remove-local").onclick = () => {
      if (activePlaylistId === "favorites") {
        favoriteSongs = favoriteSongs.filter((entry) => itemKey(entry) !== itemKey(item));
        persistFavoriteSongs();
      } else {
        playlist.songs = playlist.songs.filter((entry) => itemKey(entry) !== itemKey(item));
        persistPersonalPlaylist();
      }
      renderPersonalPlaylist(personalPlaylistPage);
    };
    container.append(row);
  });
  appendPagination(container, songs.length, personalPlaylistPage, (page) => {
    renderPersonalPlaylist(page);
    scrollBlockIntoView(container);
  }, PERSONAL_PLAYLIST_PAGE_SIZE, "私人歌单页码");
}

/* ---------- 房间共享歌单（手机点歌页） ----------
   红心歌曲、自建歌单、导入/收藏的歌单都存在主机 sqlite 的曲库里。
   以前手机上只能在「我的歌单」里看本机 localStorage 的私人歌单，
   主机那边收藏的歌单完全看不到；这里直接列出共享曲库并可以点播。 */
const SHARED_TRACK_PREVIEW = 50;
let sharedLibrary = { revision: 0, liked: [], favPlaylists: [], addedPlaylists: [], lists: [] };
let sharedLibraryLoaded = false;
let sharedLibraryRevision = 0;
let sharedExpandedKey = "";
const sharedPlaylistCache = new Map();      // 收藏歌单的曲目缓存：key -> { items, failed? }
const sharedPlaylistRequests = new Map();   // key -> Promise<items[]>，避免重复请求

function sharedTabVisible() {
  return Boolean($('[data-panel="shared"]')?.classList.contains("active"));
}

function applySharedLibrary(snapshot, force = false) {
  if (!snapshot || typeof snapshot !== "object") return;
  const revision = Number(snapshot.revision) || 0;
  // revision 单调递增（空库初值为 0）：比已应用的旧就丢弃，慢响应别把新状态盖回空库
  if (!force && sharedLibraryLoaded && revision < sharedLibraryRevision) return;
  sharedLibraryRevision = Math.max(sharedLibraryRevision, revision);
  sharedLibrary = {
    revision,
    liked: Array.isArray(snapshot.liked) ? snapshot.liked : [],
    favPlaylists: Array.isArray(snapshot.favPlaylists) ? snapshot.favPlaylists : [],
    addedPlaylists: Array.isArray(snapshot.addedPlaylists) ? snapshot.addedPlaylists : [],
    lists: Array.isArray(snapshot.lists) ? snapshot.lists : [],
  };
  sharedLibraryLoaded = true;
  if (sharedTabVisible()) renderSharedPlaylists();
}

async function refreshSharedLibrary() {
  const startedRevision = sharedLibraryRevision;
  try {
    const snapshot = await api("/api/library");
    const revision = Number(snapshot?.revision) || 0;
    // 在途期间 SSE 又推进了 revision：这份响应已经旧了，别覆盖新数据
    // （数据目录重置回 revision 0 时，点刷新时 startedRevision 已等于最新值，会正常应用）
    if (sharedLibraryLoaded && sharedLibraryRevision > startedRevision && revision < sharedLibraryRevision) return true;
    applySharedLibrary(snapshot, true);
    return true;
  } catch (error) {
    if (!sharedLibraryLoaded) {
      const container = $("#sharedPlaylists");
      if (container) {
        container.className = "shared-playlists empty-state";
        container.textContent = `读取房间共享歌单失败：${error.message}`;
      }
    }
    return false;
  }
}

/** 曲库快照整理成共享歌单卡片：红心 / 自建 / 导入的曲目都在快照里，收藏歌单按需拉详情。 */
function sharedPlaylistCards() {
  const lib = sharedLibrary;
  const cards = [];
  const likedItems = lib.liked.flatMap((entry) => cleanPlaylistItem(entry?.item) || []);
  cards.push({ id: "liked", kind: "liked", name: "红心歌曲", badge: "红心", items: likedItems, count: likedItems.length });
  for (const list of lib.lists) {
    const items = (Array.isArray(list.songs) ? list.songs : []).flatMap((entry) => cleanPlaylistItem(entry?.item) || []);
    cards.push({ id: `list:${list.id}`, kind: "list", name: list.name || "自建歌单", badge: "自建", items, count: items.length });
  }
  for (const entry of lib.addedPlaylists) {
    const record = entry?.item && typeof entry.item === "object" ? entry.item : {};
    const items = (Array.isArray(record.songs) ? record.songs : []).flatMap((song) => cleanPlaylistItem(song) || []);
    cards.push({ id: `add:${entry.key}`, kind: "added", name: entry.name || record.name || "导入的歌单", badge: "导入", items, count: items.length });
  }
  for (const entry of lib.favPlaylists) {
    const record = entry?.item && typeof entry.item === "object" ? entry.item : {};
    const cached = sharedPlaylistCache.get(entry.key);
    cards.push({
      id: `fav:${entry.key}`,
      kind: "fav",
      key: entry.key,
      name: entry.name || record.name || "收藏歌单",
      badge: "收藏",
      platform: String(record.platformName || record.platform || entry.platform || ""),
      items: cached?.items || [],
      count: cached ? cached.items.length : (Number(record.trackCount) || 0),
      lazy: true,
    });
  }
  return cards;
}

function loadSharedFavPlaylist(card, { quiet = false } = {}) {
  if (sharedPlaylistRequests.has(card.key)) return sharedPlaylistRequests.get(card.key);
  const request = (async () => {
    try {
      const key = String(card.key || "");
      let songs;
      if (key.startsWith("chart:")) {
        const detail = await api(`/api/chart/playlist/${encodeURIComponent(key.slice(6))}`);
        songs = detail?.songs;
      } else if (key.startsWith("add:")) {
        // 自己导入的歌单整张存在曲库快照里，直接取；它没有对应的社区歌单详情接口
        const entry = sharedLibrary.addedPlaylists.find((item) => item?.key === key);
        const record = entry?.item && typeof entry.item === "object" ? entry.item : {};
        songs = Array.isArray(record.songs) ? record.songs : [];
      } else {
        const detail = await api(`/api/community/playlist/${encodeURIComponent(key)}`);
        songs = detail?.songs;
      }
      const items = (Array.isArray(songs) ? songs : []).flatMap((song) => cleanPlaylistItem(song) || []);
      sharedPlaylistCache.set(card.key, { items });
      return items;
    } catch (error) {
      sharedPlaylistCache.set(card.key, { items: [], failed: true });
      if (!quiet) toast(`读取歌单曲目失败：${error.message}`);
      return [];
    } finally {
      sharedPlaylistRequests.delete(card.key);
      if (sharedTabVisible()) renderSharedPlaylists();
    }
  })();
  sharedPlaylistRequests.set(card.key, request);
  if (sharedTabVisible()) renderSharedPlaylists();
  return request;
}

async function enqueueSharedCard(card, shuffled = false) {
  if (!canEnqueueNow()) return toast("管理员已关闭点歌，现在只有管理员和播放主机可以点歌");
  let items = card.items;
  if (card.lazy) {
    const cached = sharedPlaylistCache.get(card.key);
    if (cached?.failed) sharedPlaylistCache.delete(card.key);
    items = cached && !cached.failed ? cached.items : await loadSharedFavPlaylist(card, { quiet: true });
  }
  if (!items?.length) return toast(card.lazy ? "这张歌单暂时读不到曲目" : "这个歌单还是空的");
  await enqueuePlaylist(shuffled ? shuffleItems(items) : items);
}

function renderSharedPlaylists() {
  const container = $("#sharedPlaylists");
  if (!container) return;
  if (!sharedLibraryLoaded) {
    container.className = "shared-playlists empty-state";
    container.textContent = "正在读取房间共享歌单…";
    return;
  }
  const cards = sharedPlaylistCards();
  const canQueue = canEnqueueNow();
  container.className = cards.length ? "shared-playlists" : "shared-playlists empty-state";
  container.innerHTML = "";
  if (!cards.length) {
    container.innerHTML = "<strong>房间里还没有共享歌单</strong><span>在播放主机上收藏红心歌曲、建自建歌单或导入歌单后，这里就能用手机直接点播</span>";
    return;
  }
  for (const card of cards) {
    const expanded = sharedExpandedKey === card.id;
    const cached = card.lazy ? sharedPlaylistCache.get(card.key) : null;
    const loading = card.lazy && sharedPlaylistRequests.has(card.key);
    const items = card.lazy ? (cached?.items || []) : card.items;
    const hasItems = items.length > 0;
    const displayCount = card.lazy && !cached ? card.count : items.length;
    // 收藏歌单还没拉过曲目：按钮照常可点，点了先拉详情再入队
    const actionsDisabled = !canQueue || (!card.lazy && !hasItems);
    let tracksHtml = "";
    if (expanded) {
      if (card.lazy && !cached) {
        tracksHtml = `<div class="shared-note">${loading ? "正在读取曲目…" : "正在准备曲目…"}</div>`;
      } else if (!hasItems) {
        tracksHtml = `<div class="shared-note">${cached?.failed ? "这张歌单暂时读不到曲目，收起后再展开可重试" : "这个歌单还是空的"}</div>`;
      } else {
        const preview = items.slice(0, SHARED_TRACK_PREVIEW);
        tracksHtml = preview.map((item, index) => `
          <div class="shared-row">
            <div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(item.artist || "未知歌手")}${item.sourceName ? ` · ${escapeHtml(item.sourceName)}` : ""}</span></div>
            <button class="shared-play" type="button" data-index="${index}" title="${canQueue ? "加入共享队列" : "管理员已关闭点歌"}"${canQueue ? "" : " disabled"}>▶</button>
          </div>`).join("")
          + (items.length > preview.length
            ? `<div class="shared-note">这里只显示前 ${SHARED_TRACK_PREVIEW} 首，「全部点播」会点上整张歌单（受每人排队上限约束）</div>`
            : "");
      }
    }
    const element = document.createElement("article");
    element.className = `shared-card${expanded ? " is-open" : ""}`;
    element.innerHTML = `
      <div class="shared-head">
        <div class="shared-title">
          <span class="shared-badge">${escapeHtml(card.badge)}</span>
          <strong>${escapeHtml(card.name)}</strong>
          <small>${displayCount ? `${displayCount} 首` : ""}${card.platform ? ` · ${escapeHtml(card.platform)}` : ""}</small>
        </div>
        <div class="shared-acts">
          <button class="outline primary-soft" type="button" data-act="play"${actionsDisabled ? " disabled" : ""}>全部点播</button>
          <button class="outline primary-soft" type="button" data-act="shuffle"${actionsDisabled ? " disabled" : ""}>随机</button>
          <button class="outline" type="button" data-act="toggle">${expanded ? "收起" : "曲目"}</button>
        </div>
      </div>
      ${expanded ? `<div class="shared-tracks">${tracksHtml}</div>` : ""}`;
    element.querySelector('[data-act="play"]').onclick = () => void enqueueSharedCard(card, false);
    element.querySelector('[data-act="shuffle"]').onclick = () => void enqueueSharedCard(card, true);
    element.querySelector('[data-act="toggle"]').onclick = () => {
      if (expanded) {
        sharedExpandedKey = "";
        renderSharedPlaylists();
        return;
      }
      sharedExpandedKey = card.id;
      if (card.lazy) {
        const current = sharedPlaylistCache.get(card.key);
        if (current?.failed) sharedPlaylistCache.delete(card.key);
        if (!sharedPlaylistCache.has(card.key)) {
          renderSharedPlaylists();
          void loadSharedFavPlaylist(card);
          return;
        }
      }
      renderSharedPlaylists();
    };
    element.querySelectorAll(".shared-play").forEach((button) => {
      button.onclick = () => {
        const item = items[Number(button.dataset.index)];
        if (item) void enqueue(item);
      };
    });
    container.append(element);
  }
}

$("#refreshSharedPlaylists").onclick = async (event) => {
  const button = event.currentTarget;
  button.disabled = true;
  const ok = await refreshSharedLibrary();
  button.disabled = false;
  if (ok) renderSharedPlaylists();
  toast(ok ? "房间共享歌单已刷新" : "刷新房间共享歌单失败");
};

function activateLxSource(code, name, filename, persist = true) {
  lxWorker?.terminate();
  lxPending.forEach(({ reject }) => reject(new Error("音源已重新加载")));
  lxPending.clear();
  lxWorker = new Worker("/lx-worker.js");
  lxSources = {};
  lxWorker.onmessage = ({ data }) => {
    if (data.type === "inited") {
      lxSources = data.data?.sources || {};
      if (persist) localStorage.setItem("yiqi-lan-lx-source", JSON.stringify({ code, name, filename }));
      els.sourceStatus.textContent = `已启用：${name}（${Object.keys(lxSources).length} 个平台）`;
      els.sourceModal.classList.add("hidden");
      toast(`音源“${name}”已保存`);
      if (state?.playback?.current?.type === "music" && isHost) {
        currentKey = "";
        renderState(state);
      }
    }
    if (data.type === "music-url-result") {
      const pending = lxPending.get(String(data.id || ""));
      if (!pending) return;
      lxPending.delete(String(data.id));
      if (data.error) pending.reject(new Error(String(data.error)));
      else pending.resolve(String(data.url));
    }
    if (data.type === "source-error") {
      if (!lxServerMode) {
        lxServerMode = true;
        toast("当前设备浏览器较旧，已切换为服务端解析音源");
      }
      els.sourceStatus.textContent = "音源已由服务端解析";
      lxSources = {};
      if (state?.playback?.current?.type === "music" && isHost) {
        currentKey = "";
        renderState(state);
      }
    }
  };
  lxWorker.onerror = () => {
    if (!lxServerMode) {
      lxServerMode = true;
      toast("当前设备浏览器较旧，已切换为服务端解析音源");
    }
    els.sourceStatus.textContent = "音源已由服务端解析";
    lxSources = {};
    if (state?.playback?.current?.type === "music" && isHost) {
      currentKey = "";
      renderState(state);
    }
  };
  lxWorker.postMessage({ type: "init", code, scriptInfo: { name, filename, rawScript: code } });
  els.sourceStatus.textContent = `正在加载：${name}`;
}

// 房间到底有没有音源：浏览器里的 worker、服务端已接管的音源、或数据库里存着的音源
// 三者有其一就算「已添加」，这种情况下解析失败是这首曲子的问题，不该弹「添加音源」
function roomHasSource() {
  return Boolean(lxWorker || lxServerMode || Number(state?.sourceRevision) > 0 || state?.sourceName);
}

let sourcePromptShown = false;

async function loadServerSource(revision) {
  // 先占位：服务端有音源时，接下来任何一次解析失败都不该弹添加音源的窗口
  if (revision > 0) lxServerMode = true;
  try {
    const data = await api("/api/host/source");
    if (data.code) activateLxSource(data.code, data.name || "管理员音源", "room-source.js", false);
    lastServerSourceRevision = Number(data.revision) || revision || 0;
  } catch (error) {
    if (error?.code === "no-source" || error?.status === 404) {
      // 房间当前没有导入音源（可能刚把最后一个删掉）：不是错误，记住版本号别再反复请求
      lxServerMode = false;
      lastServerSourceRevision = Math.max(Number(revision) || 0, Number(state?.sourceRevision) || 0);
      return;
    }
    lastServerSourceRevision = Math.max(0, revision - 1);
    toast(`共享音源读取失败：${error.message}`);
  }
}

/**
 * 页面刚刷新时，`/api/host/source` 还在路上，`lxServerMode` 可能还是 false。
 * 以前这时第一首歌会直接被判「主机尚未导入 LX 音源」跳过（刷新后第一首必失败），
 * 这里先等音源信息到位（最多 6 秒）再决定，别把歌判死。
 */
let sourceReadyPromise = null;
async function ensureSourceReady() {
  if (lxWorker || lxServerMode) return true;
  if (!sourceReadyPromise) {
    const revision = Number(state?.sourceRevision) || lastServerSourceRevision || 0;
    sourceReadyPromise = loadServerSource(revision)
      .catch(() => {})
      .finally(() => { sourceReadyPromise = null; });
  }
  await Promise.race([sourceReadyPromise, new Promise((resolve) => setTimeout(resolve, 6000))]);
  return Boolean(lxWorker || lxServerMode);
}

function requestMusicUrlOnce(item, source, excludeSourceIds = [], signal) {
  // 服务端解析优先：服务端会跟随 302 把跳转接口换成真实音频直链，
  // 浏览器里的 worker 只能拿到跳转接口，<audio> 播不了（旧版"导入音源无法播放"就是这个）
  if (lxServerMode || lxWorker) {
    return requestMusicUrlServer(item, source, excludeSourceIds, signal).catch((error) => {
      if (!lxWorker || signal?.aborted) throw error;
      return requestMusicUrlInWorker(item, source).then((url) => ({ url, sourceId: "", previewOnly: false }));
    });
  }
  return requestMusicUrlInWorker(item, source).then((url) => ({ url, sourceId: "", previewOnly: false }));
}

function requestMusicUrlInWorker(item, source) {
  return new Promise((resolve, reject) => {
    if (!lxWorker) return reject(new Error("主机尚未导入 LX 音源"));
    const id = randomId();
    const qualitys = lxSources[source]?.qualitys || [];
    const requested = String((state && state.playbackQuality) || "max");
    const quality = requested === "max"
      ? "max"
      : (qualitys.indexOf(requested) >= 0 ? requested : (qualitys.indexOf("320k") >= 0 ? "320k" : (qualitys[0] || "128k")));
    lxPending.set(id, { resolve, reject });
    lxWorker.postMessage({
      type: "music-url",
      id,
      source,
      quality,
      musicInfo: { ...(item.rawInfo || {}), id: item.id, name: item.title, singer: item.artist, source },
    });
    setTimeout(() => {
      const pending = lxPending.get(id);
      if (!pending) return;
      lxPending.delete(id);
      pending.reject(new Error("音源解析超时"));
    }, 10000);
  });
}

async function requestMusicUrlServer(item, source, excludeSourceIds = [], signal) {
  // 服务端支持 max（自动取音源能给的最高音质），不依赖浏览器里加载的平台声明
  const requested = String((state && state.playbackQuality) || "max");
  const qualitys = lxSources[source]?.qualitys || [];
  const quality = requested === "max"
    ? "max"
    : (qualitys.includes(requested) ? requested : "320k");
  const payload = {
    source,
    quality,
    musicInfo: { ...(item.rawInfo || {}), id: item.id, name: item.title, singer: item.artist, source },
  };
  // 点名换源：告诉服务端「这几个音源脚本给的只是试听」，让它在同一个平台里换别的脚本
  if (Array.isArray(excludeSourceIds) && excludeSourceIds.length) {
    payload.excludeSourceIds = excludeSourceIds.slice(0, 12);
  }
  const data = await api("/api/music-url", {
    method: "POST",
    body: JSON.stringify(payload),
    ...(signal ? { signal } : {}),
  });
  if (!data.url) throw new Error(data.error || "音源解析失败");
  if (data.switched) toast(`默认音源不可用，已自动切换到「${data.sourceName || "备用音源"}」`);
  return {
    url: data.url,
    sourceId: String(data.sourceId || ""),
    previewOnly: Boolean(data.previewOnly),
  };
}

/**
 * 换源搜索：用「歌名 + 歌手」在目标平台再搜一遍，只接受能确认为原唱的候选。
 * 以前这里按歌名打分，同名直接给满分，于是「同名不同人」的翻唱被当成原唱播放
 * （周杰伦《落泪情绪零碎》就是典型：有没有翻唱进来全看哪个平台先返回）。
 * 现在判定逻辑收在 playback-utils 的 pickBestMusicMatch 里，有单测覆盖。
 */
async function searchFallbackMusic(item, source, signal) {
  if (!["tx", "wy", "kw", "kg", "mg"].includes(source)) return null;
  const queries = [`${item.title || ""} ${item.artist || ""}`.trim(), item.title];
  const pool = [];
  for (const query of queries) {
    if (!query) continue;
    if (pickBestMusicMatch(item, pool)) break;      // 已经有可信候选，不用再搜第二轮
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=${encodeURIComponent(source)}`, signal ? { signal } : {});
      if (Array.isArray(data.songs)) pool.push(...data.songs);
    } catch { /* 这个平台搜不动就当它没有候选（被取消的也一样） */ }
    if (signal?.aborted) return null;
  }
  return pickBestMusicMatch(item, pool)?.song || null;
}

/**
 * 解析播放地址：先试原平台；原平台不行就同时去其他平台搜同曲并解析，谁先成功用谁。
 * 以前一个平台一个平台顺序试，每个失败都白等一次解析超时，一首没源的歌能卡二十多秒才跳过。
 * `triedSources` 会原地记下试过的平台，换源重试时不把同样的平台再等一遍。
 */
async function requestMusicUrl(item, triedSources = new Set(), rejectedSourceIds = new Set()) {
  // 刷新页面后的第一首歌：等音源信息到位再解析，否则会被误判成「没有音源」
  if (!lxWorker && !lxServerMode) await ensureSourceReady();
  if (!lxWorker && !lxServerMode) throw new Error("主机尚未导入 LX 音源");
  const sourceAliases = { qq: "tx", netease: "wy", kuwo: "kw", kugou: "kg", migu: "mg" };
  const originalSource = sourceAliases[item.sourceKey] || item.sourceKey;
  const autoPopular = item.requesterId === "__popular__";
  const declaredSources = Object.keys(lxSources);
  // 浏览器里没拿到平台声明时也放行：服务端音源库会按自己的声明逐个尝试
  const availableSources = declaredSources.length ? declaredSources : ["tx", "wy", "kw", "kg", "mg"];
  const sources = [originalSource, ...availableSources].filter((source, index, values) => source
    && (!autoPopular || source !== "mg") && !triedSources.has(source) && values.indexOf(source) === index).slice(0, 5);
  if (!sources.length) throw new Error("音源没有可用平台");
  const rejected = [...rejectedSourceIds];
  const errors = [];
  const attemptSource = async (source, signal) => {
    triedSources.add(source);
    const isFallback = source !== originalSource;
    const candidate = isFallback ? await searchFallbackMusic(item, source, signal) : item;
    if (signal?.aborted) { triedSources.delete(source); return null; }
    if (!candidate) {
      // 以前这里直接 continue，歌被换成翻唱也不留痕迹；现在把原因记下来
      if (isFallback) errors.push(`${source}: 没找到原唱版本（同名翻唱不采用）`);
      return null;
    }
    try {
      const resolved = await requestMusicUrlOnce(candidate, source, rejected, signal);
      const url = String(resolved.url || "");
      // 预取命中时服务端回的是 /api/audio/<key>（本地文件），不是外网直链
      if (!/^(?:https?:\/\/|\/api\/audio\/)/i.test(url)) throw new Error("音源返回的播放地址无效");
      return { url, source, candidate, sourceId: resolved.sourceId || "", previewOnly: Boolean(resolved.previewOnly), isFallback };
    } catch (error) {
      if (signal?.aborted) { triedSources.delete(source); return null; }
      errors.push(`${source}: ${error.message}`);
      return null;
    }
  };
  const finish = (hit) => {
    if (hit.isFallback) {
      const label = `${hit.candidate.title || item.title}${hit.candidate.artist ? " · " + hit.candidate.artist : ""}`;
      toast(`已换到其他平台：${label}`);
    }
    return { url: hit.url, source: hit.source, candidate: hit.candidate, sourceId: hit.sourceId || "", previewOnly: Boolean(hit.previewOnly) };
  };
  // 全线失败时把「只有翻唱」和「真的放不出来」区分开，否则用户只会看到一句莫名的报错
  const failAll = () => {
    const onlyCoverFound = errors.length > 0 && errors.every((entry) => entry.includes("没找到原唱版本"));
    throw new Error(onlyCoverFound
      ? "其他平台只搜到翻唱版本，已跳过这首歌（避免放成翻唱）"
      : (errors.at(-1) || "所有可用音源都无法播放这首歌"));
  };
  // 原平台先单独试：能直接解析就不用惊动别的平台
  const fallbackSources = sources.filter((source) => source !== originalSource);
  if (sources.includes(originalSource)) {
    const first = await attemptSource(originalSource);
    if (first) return finish(first);
    if (fallbackSources.length) toast("当前平台无法播放，正在自动换源…");
  }
  if (!fallbackSources.length) failAll();
  // 其余平台同时搜+解析，第一个成功的直接用，其余请求立刻取消
  const winner = await new Promise((resolve) => {
    let pending = fallbackSources.length;
    let settled = false;
    const controllers = new Map();
    const done = (hit) => {
      if (settled) return;
      if (hit) {
        settled = true;
        for (const [source, controller] of controllers) {
          if (source === hit.source) continue;
          try { controller.abort(); } catch { /* 已经结束的请求不用管 */ }
        }
        resolve(hit);
        return;
      }
      pending -= 1;
      if (pending <= 0) { settled = true; resolve(null); }
    };
    for (const source of fallbackSources) {
      const controller = typeof AbortController === "function" ? new AbortController() : null;
      if (controller) controllers.set(source, controller);
      attemptSource(source, controller?.signal).then(done, () => done(null));
    }
  });
  if (winner) return finish(winner);
  failAll();
}

function waitForAudioMetadata(timeoutMs = 8000) {
  if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(audio.duration)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error("读取音频时长超时")), timeoutMs);
    const finish = (error) => {
      clearTimeout(timer);
      audio.removeEventListener("loadedmetadata", loaded);
      audio.removeEventListener("error", failed);
      if (error) reject(error); else resolve();
    };
    const loaded = () => finish();
    const failed = () => finish(new Error("音频格式或播放地址不可用"));
    audio.addEventListener("loadedmetadata", loaded, { once: true });
    audio.addEventListener("error", failed, { once: true });
  });
}

async function loadVerifiedMusicSource(item, loadingKey, forceResolve) {
  // triedSources：本次已经试过（失败或播不了）的平台，以及历史上只给试听的平台
  const triedSources = new Set(previewRejectedSources);
  // 试听换源先换「音源脚本」，不是换平台：VIP 曲目常常是某一个脚本只给 30 秒试听，
  // 以前直接把整个平台拉黑 → 第一遍点歌整首跳过，第二遍（别的脚本已缓存）才播得出来。
  const rejectedSourceIds = new Set();
  let previewRetries = 0;
  let tries = 0;
  let directUrl = !forceResolve && item.audioUrl ? String(item.audioUrl) : "";
  // 万一所有平台都只给试听，至少别把这首整个跳过，挑最长的那段播
  let bestPreview = null;
  // 每一轮要么返回、要么把某个平台/音源记进 triedSources 或 rejectedSourceIds，轮数有限
  for (;;) {
    let resolved;
    try {
      resolved = directUrl
        ? { url: directUrl, source: String(item.sourceKey || "direct"), sourceId: "", previewOnly: false }
        : await requestMusicUrl(item, triedSources, rejectedSourceIds);
    } catch (error) {
      if (tries && bestPreview) break;
      if (tries) throw new Error("其他平台也没有找到可播放的完整版本，已跳过这首歌", { cause: error });
      throw error;
    }
    directUrl = "";
    if (itemKey(state?.playback?.current) !== loadingKey) return false;
    tries += 1;
    audio.src = resolved.url;
    audio.load();
    try {
      await waitForAudioMetadata();
    } catch (metadataError) {
      if (itemKey(state?.playback?.current) !== loadingKey) return false;
      // 服务端已校验过一次，走到这里说明直链中途失效或格式浏览器不认：
      // 不要直接判整首失败——排除这个音源脚本/平台，继续换下一个再试
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      if (resolved.sourceId) rejectedSourceIds.add(resolved.sourceId);
      triedSources.add(resolved.source);
      if (tries >= 4) {
        if (bestPreview) break;
        throw metadataError;
      }
      toast(`《${item.title}》这个音源给的地址放不了，正在换一个音源…`);
      continue;
    }
    if (itemKey(state?.playback?.current) !== loadingKey) return false;
    if (!isPreviewOnly(audio.duration, item)) {
      activeResolvedSource = resolved.source;
      return true;
    }
    const previewSeconds = Math.round(Number(audio.duration) || 0);
    if (!bestPreview || audio.duration > bestPreview.duration) {
      bestPreview = { url: resolved.url, source: resolved.source, duration: audio.duration };
    }
    audio.removeAttribute("src");
    audio.load();
    // 同一个平台还有别的音源脚本：先点名换脚本再试一次，别急着判这个平台死刑
    if (!resolved.previewOnly && resolved.sourceId
      && !rejectedSourceIds.has(resolved.sourceId)
      && rejectedSourceIds.size < 5 && previewRetries < 3) {
      rejectedSourceIds.add(resolved.sourceId);
      previewRetries += 1;
      toast(`《${item.title}》这个音源只给了 ${previewSeconds} 秒试听，正在换一个音源找完整版…`);
      continue;
    }
    triedSources.add(resolved.source);
    previewRejectedSources.add(resolved.source);
    toast(`《${item.title}》这个平台只给了 ${previewSeconds} 秒试听，正在换源找完整版…`);
  }
  if (bestPreview) {
    audio.src = bestPreview.url;
    audio.load();
    await waitForAudioMetadata().catch(() => {});
    activeResolvedSource = bestPreview.source;
    toast(`《${item.title}》各平台都只有约 ${Math.round(bestPreview.duration)} 秒试听，先放这一段`);
    return true;
  }
  throw new Error("各平台均未找到可播放的完整版本，已跳过这首歌");
}

let lastStatusSentAt = 0;
async function sendPlaybackStatus(status, seekEcho) {
  if (!isHost) return;
  try {
    await api("/api/playback/status", {
      method: "POST",
      body: JSON.stringify({
        status,
        startedAt: status === "playing" ? Date.now() - audio.currentTime * 1000 : 0,
        position: audio.currentTime || 0,
        duration: audio.duration || 0,
        // 拖完进度条后回执，服务端据此撤销这条一次性指令
        ...(seekEcho ? { seekEcho } : {}),
      }),
    });
    lastStatusSentAt = Date.now();
  } catch {}
}

function autoplayWasBlocked(error) {
  return error?.name === "NotAllowedError" || /autoplay|user gesture|用户手势|用户互动/i.test(String(error?.message || ""));
}

/** 自动播放被浏览器策略拦下时，等用户在页面上任意点一下/按一下键就立刻接着播，
 *  否则主机端会卡在「有歌但没声音」，而手机端看状态还是 paused，很像坏了。 */
let autoplayRecoveryArmed = false;
function armAutoplayRecovery() {
  if (autoplayRecoveryArmed) return;
  autoplayRecoveryArmed = true;
  const resume = () => {
    document.removeEventListener("pointerdown", resume, true);
    document.removeEventListener("keydown", resume, true);
    document.removeEventListener("touchstart", resume, true);
    autoplayRecoveryArmed = false;
    if (!isHost || !state?.playback?.current) return;
    if (!audio.paused) return;
    if (!audio.currentSrc) void loadHostPlayback(state.playback.current);
    else audio.play().catch(() => {});
  };
  document.addEventListener("pointerdown", resume, true);
  document.addEventListener("keydown", resume, true);
  document.addEventListener("touchstart", resume, { capture: true, passive: true });
}

async function failCurrentPlayback(item, error) {
  const failedKey = itemKey(item);
  if (!failedKey || itemKey(state?.playback?.current) !== failedKey || playbackFailureTimer) return;
  // 自动播放被拦不是「这首坏了」：保留当前曲目并上报暂停，等一次用户交互再续播
  if (autoplayWasBlocked(error)) {
    await sendPlaybackStatus("paused");
    armAutoplayRecovery();
    toast("浏览器拦截了自动播放：在页面任意位置点一下即可开始播放");
    return;
  }
  await api("/api/playback/status", {
    method: "POST",
    body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
  }).catch(() => {});
  toast(`《${item.title}》播放失败，正在自动跳过`);
  playbackFailureTimer = setTimeout(() => {
    playbackFailureTimer = 0;
    if (itemKey(state?.playback?.current) === failedKey) {
      api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "error" }) }).catch(() => {});
    }
  }, 1200);
}

async function retryCurrentPlayback(item, message) {
  if (playbackRecoveryInFlight) return true;
  if (playbackRecoveryCount >= 1) return false;
  playbackRecoveryCount += 1;
  playbackRecoveryInFlight = true;
  // 中途失效时记住播到哪儿，重新取到地址后接着放，别让整首歌从头再来
  const resumeAt = Number(audio.currentTime) || 0;
  toast(message);
  try {
    await loadHostPlayback(item, true);
    if (resumeAt > 5 && audio.currentSrc) {
      const duration = Number(audio.duration) || 0;
      if (!duration || resumeAt < duration - 5) {
        try { audio.currentTime = resumeAt; } catch { /* 区间不可跳就从头播 */ }
      }
    }
  } finally {
    playbackRecoveryInFlight = false;
  }
  return true;
}

async function loadHostPlayback(item, forceResolve = false) {
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  if (!item) {
    await sendPlaybackStatus("paused");
    return;
  }
  const loadingKey = itemKey(item);
  try {
    let url;
    if (item.type === "bilibili") {
      const bvid = String(item.bvid || item.id || "");
      const resolved = await api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
      if (itemKey(state?.playback?.current) !== loadingKey) return;
      url = resolved.audioUrl;
      audio.src = url;
    } else {
      const verified = await loadVerifiedMusicSource(item, loadingKey, forceResolve);
      if (!verified) return;
    }
    if (itemKey(state?.playback?.current) !== loadingKey) return;
    await audio.play();
    if (item.type === "bilibili") toast("bilibili 音频已自动播放");
  } catch (error) {
    if (itemKey(state?.playback?.current) !== loadingKey) return;
    console.warn("[一起听] 播放失败", item?.title || "", error?.message || error);
    if (autoplayWasBlocked(error)) { await failCurrentPlayback(item, error); return; }
    if (item.type === "music" && item.sourceKey !== "local" && item.audioUrl && !forceResolve
      && await retryCurrentPlayback(item, "原播放地址失效，正在自动换源…")) return;
    if (item.type === "music" && item.sourceKey !== "local" && !roomHasSource()) {
      // 真的一首音源都没有：提示一次就够了，不要每首歌失败都弹
      if (!sourcePromptShown) {
        sourcePromptShown = true;
        els.sourceModal.classList.remove("hidden");
      }
      await api("/api/playback/status", {
        method: "POST",
        body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
      }).catch(() => {});
      toast(error.message);
      return;
    }
    await failCurrentPlayback(item, error);
  }
}

// 指令 id 记账，防止同一条 seed 被执行两次（SSE 重连会重发整个 state）
const appliedSeekIds = new Set();

/* ---------- 主机端执行拖动指令 ----------
   拖动永远只改服务端的 position/startedAt，真正让声音跳走的是主机。
   主机把 currentTime 挪过去之后，再用新的 startedAt 回报一次状态，
   并在 seekEcho 里带上指令 id —— 服务端凭它精确撤销这条一次性指令。 */
let seekApplyInFlight = false;

async function applyPendingSeek() {
  if (!isHost) return;
  const seed = state?.playback?.seekSeed;
  if (!seed || !seed.id || seekApplyInFlight) return;
  if (appliedSeekIds.has(seed.id)) return;
  // 还没解析出可播放音源时跳不了，等 metadata 到位后由 loadedmetadata 再触发
  if (!audio.currentSrc || !audio.readyState) return;
  const duration = Number(audio.duration);
  if (!Number.isFinite(duration) || duration <= 0) return;
  seekApplyInFlight = true;
  appliedSeekIds.add(seed.id);
  try {
    const target = Math.min(Math.max(0, Number(seed.position) || 0), Math.max(0, duration - 0.25));
    audio.currentTime = target;
    // 跳完立刻回报：position 用实际落点（浏览器可能微调），startedAt 跟着重算
    await sendPlaybackStatus(audio.paused ? "paused" : "playing", seed.id);
  } catch {
    // 跳转失败（格式不支持、seekable 区间外）：静默放弃，别弹提示打断听歌
  } finally {
    seekApplyInFlight = false;
  }
}

async function handleAudioElementError() {
  if (!isHost) return;
  const item = state?.playback?.current;
  const failedKey = itemKey(item);
  if (!item || !failedKey || failedKey !== playbackRecoveryKey || playbackFailureTimer) return;
  if (item.type === "music" && item.sourceKey !== "local"
    && await retryCurrentPlayback(item, "音频地址无法播放，正在自动换源…")) return;
  await failCurrentPlayback(item, new Error("音频格式或播放地址不可用"));
}

/** 当前 SSE 连接（重连前先关掉旧的，避免订阅者叠加） */
let eventSource = null;

function connectEvents() {
  if (eventSource) { try { eventSource.close(); } catch {} }
  // 带上会话令牌，服务端才知道该下发「完整状态」还是「脱敏状态」。
  // 手机端点歌页需要 members（含 IP 展示）与聊天记录，所以必须带 token；
  // 播放主机页面（带 hostToken）优先用 host，这样拿到的是含原始标识的管理态。
  const params = new URLSearchParams();
  if (hostToken) params.set("host", hostToken);
  else if (authToken()) params.set("token", authToken());
  const query = params.toString();
  const events = new EventSource(`/api/events${query ? `?${query}` : ""}`);
  eventSource = events;
  events.addEventListener("state", (event) => {
    try {
      const nextState = JSON.parse(event.data);
      noteServerTime(nextState);
      renderState(nextState);
    } catch {}
  });
  // 红心收藏与共享歌单是房间里共用的：主机或别的端改了，这边立刻跟上
  events.addEventListener("library", (event) => {
    try {
      const snapshot = JSON.parse(event.data);
      applyFavoriteSnapshot(snapshot);
      applySharedLibrary(snapshot);
    } catch {}
  });
  events.onopen = () => { els.connection.textContent = "已连接主机"; };
  events.onerror = () => { els.connection.textContent = "正在重新连接…"; };
}

function keepAlive() {
  if (authToken()) api("/api/ping", { method: "POST", body: "{}" }).catch(() => {});
}

// 新结构用 .chipbar（旧 .tabs 兼容保留）
$$(".chipbar > button[data-tab], .tabs button").forEach((button) => button.addEventListener("click", () => showTab(button.dataset.tab)));
$$("[data-platform]").forEach((button) => button.addEventListener("click", () => {
  selectedPlatform = button.dataset.platform;
  $$("[data-platform]").forEach((item) => item.classList.toggle("active", item === button));
}));

let joinBusy = false;

/** 入房要用的昵称：优先取加入弹窗输入框里刚填的，其次用本机上次记住的昵称。
 *  服务器自动分配的 IP 昵称（带点号/括号）不是用户填的，按留空处理，交给服务器沿用原记录。 */
function requestedJoinNickname() {
  const input = $("#joinNickname");
  const typed = input ? String(input.value || "").trim().replace(/\s+/g, " ") : "";
  const candidate = typed || (localStorage.getItem("yiqi-lan-nickname") || "").trim();
  if (!candidate || /[^\p{L}\p{N}_\-\s]/u.test(candidate) || [...candidate].length > 16) return "";
  return candidate;
}

async function ensureJoined() {
  if (authToken()) return true;
  try {
    await joinRoom(requestedJoinNickname(), true);
    return Boolean(authToken());
  } catch (error) {
    toast(error.message);
    return false;
  }
}

async function joinRoom(requestedNickname = "", quiet = false) {
  if (joinBusy) return;
  const status = $("#joinStatus");
  const submit = $("#joinSubmit");
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  joinBusy = true;
  submit.disabled = true;
  status.classList.remove("error");
  status.textContent = "正在进入房间…";
  try {
    const joinOnce = () => api("/api/join", {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({ clientId, nickname: requestedNickname }),
    });
    let data;
    try {
      data = await joinOnce();
    } catch (error) {
      // 设备标识已被占用：换一个全新的随机标识再试一次（对方那条记录不受影响）
      if (error?.code !== "device-conflict") throw error;
      regenerateClientId();
      data = await joinOnce();
    }
    userToken = data.token;
    nickname = data.nickname;
    localStorage.setItem("yiqi-lan-user-token", userToken);
    localStorage.setItem("yiqi-lan-nickname", nickname);
    rememberMemberId(data.memberId);
    $("#joinModal").classList.add("hidden");
    updateIdentity();
    // 首次来访是从匿名 SSE 弹的加入窗：拿到会话后必须重连，否则一直收脱敏状态（没有聊天记录、看不到成员 IP）
    connectEvents();
    if (!quiet) toast(`欢迎 ${nickname}`);
  } catch (error) {
    const raw = error?.name === "AbortError" ? "" : String(error?.message || "");
    // 把内部状态码折叠成用户能行动的说明；技术细节只在控制台保留
    const message = error?.name === "AbortError"
      ? "连接主机超时，请确认和主机在同一个 Wi-Fi 后重试"
      : /请求失败|Failed to fetch|NetworkError|Network request/i.test(raw)
        ? "连不上主机，请确认主机已开机、且和你在同一个 Wi-Fi，然后重试"
        : raw || "加入失败，请重试";
    if (window.console && raw) console.warn("[join] failed:", raw);
    status.textContent = message;
    status.classList.add("error");
    // 弹窗内的错误只在这里显示一次；不弹 toast，避免同一条错误出现两遍
  } finally {
    clearTimeout(timeout);
    joinBusy = false;
    submit.disabled = false;
  }
}

$("#joinForm").addEventListener("submit", (event) => {
  event.preventDefault();
  joinRoom(requestedJoinNickname());
});
$("#renameButton").onclick = async () => {
  if (!(await ensureJoined())) return;
  const next = prompt("新昵称（1–16 个文字、数字或空格）", nickname || "")?.trim().replace(/\s+/g, " ");
  if (!next || next === nickname) return;
  try {
    const data = await api("/api/nickname", { method: "POST", body: JSON.stringify({ nickname: next }) });
    nickname = data.nickname || next;
    localStorage.setItem("yiqi-lan-nickname", nickname);
    updateIdentity();
    toast(`昵称已改为 ${nickname}`);
  } catch (error) {
    toast(error.message);
  }
};
$("#closeJoin").onclick = () => $("#joinModal").classList.add("hidden");
// 顶栏「歌词模式」入口：新开一个标签页进大屏，并直接落在歌词模式
// （只留 封面 / 歌名 / 歌手 / 歌词，收起进度、星河、下一首、二维码）。
// 带 ly=1 参数，tv.js 启动时读它决定初始模式；电脑端直接开 /tv.html 仍是完整版式。
const tvModeButton = $("#tvModeButton");
if (tvModeButton) {
  tvModeButton.onclick = () => window.open("/tv.html?ly=1", "_blank", "noopener");
}
// 顶栏「TV 大屏」入口：同一张大屏，但开完整版式（封面 + 歌词 + 进度 + 下一首 + 二维码）。
// 不带 ly=1，tv.js 启动时读不到参数就回落到完整模式；想切回歌词模式点屏内那颗开关即可。
const tvScreenButton = $("#tvScreenButton");
if (tvScreenButton) {
  tvScreenButton.onclick = () => window.open("/tv.html", "_blank", "noopener");
}
// 明暗主题切换：记住选择；没选过时跟随系统
const themeToggle = $("#themeToggle");
function applyTheme(light) {
  document.body.classList.toggle("theme-light", light);
  // 图标在 SVG 里（深色显示太阳=可切到浅色；亮色显示月亮），JS 只负责 class
  if (themeToggle) {
    themeToggle.title = light ? "切换到深色模式" : "切换到浅色模式";
  }
  try { localStorage.setItem("yiqi-theme", light ? "light" : "dark"); } catch {}
}
if (themeToggle) {
  let saved = null;
  try { saved = localStorage.getItem("yiqi-theme"); } catch {}
  if (!saved) saved = matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  applyTheme(saved === "light");
  themeToggle.onclick = () => applyTheme(!document.body.classList.contains("theme-light"));
}
function setChatOpen(open) {
  $("#chatFloat").classList.toggle("open", open);
  $("#chatToggle").setAttribute("aria-expanded", String(open));
  if (!open) $("#emojiPicker").classList.add("hidden");
  if (open) {
    requestAnimationFrame(() => {
      $("#chatList").scrollTop = $("#chatList").scrollHeight;
      // 手机上打开聊天就聚焦输入框会立刻弹键盘，把整个页面顶上去再弹回来，
      // 看起来就是「页面跳来跳去」，所以触屏设备不自动聚焦
      if (!isTouchDevice()) $("#chatInput").focus();
    });
  }
}
$("#chatToggle").onclick = () => setChatOpen(true);
$("#chatClose").onclick = () => setChatOpen(false);
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#joinModal").classList.contains("hidden")) $("#joinModal").classList.add("hidden");
  if (event.key === "Escape" && $("#chatFloat").classList.contains("open")) setChatOpen(false);
});

/* ── 手机端搜索历史 ────────────────────────────────────────────
   手机屏幕小，做下拉会盖住结果、还容易误触。
   做法：搜索框聚焦且还没输入时，把「最近搜过」铺在结果区里，点一下直接搜。
   聚会点歌的场景里，这一步能省掉一多半打字。 */
async function renderMobileSearchHistory() {
  const input = $("#musicQuery");
  const box = $("#musicResults");
  if (!input || !box) return;
  if (input.value.trim()) return;
  // 只接管「还没有结果」的状态。不能拿 empty-search 这个 class 判断：
  // renderMusicResults([]) 会把 className 重写成 "results empty-state"，
  // 那个标记会被抹掉，历史就永远显示不出来。
  if (box.querySelector(".result-row")) return;
  let data = null;
  try { data = await api("/api/search/history"); } catch { return; }
  const items = Array.isArray(data?.items) ? data.items.slice(0, 8) : [];
  if (!items.length) return;
  // 请求期间用户可能已经开始打字了
  if (input.value.trim()) return;

  const wrap = document.createElement("div");
  wrap.className = "sh-m";
  const head = document.createElement("div");
  head.className = "sh-m-head";
  const label = document.createElement("span");
  label.textContent = "最近搜过";
  const clear = document.createElement("button");
  clear.type = "button";
  clear.className = "sh-m-clear";
  clear.textContent = "清空";
  head.append(label, clear);

  const tags = document.createElement("div");
  tags.className = "sh-m-tags";
  for (const item of items) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sh-m-tag";
    // 用 textContent 而不是拼 HTML：歌名里带引号/尖括号也不会破版
    button.textContent = item.term;
    button.dataset.term = item.term;
    tags.append(button);
  }
  wrap.append(head, tags);

  box.className = "results sh-m-wrap";
  box.replaceChildren(wrap);
}

$("#musicQuery")?.addEventListener("focus", () => { void renderMobileSearchHistory(); });
$("#musicResults")?.addEventListener("click", (event) => {
  const clearButton = event.target.closest(".sh-m-clear");
  if (clearButton) {
    void (async () => {
      try {
        await api("/api/search/history", { method: "DELETE" });
        const box = $("#musicResults");
        if (box && box.classList.contains("sh-m-wrap")) {
          box.className = "results empty-state";
          box.textContent = "还没有搜过什么，搜一首试试";
        }
      } catch (error) { toast(error.message); }
    })();
    return;
  }
  const tag = event.target.closest(".sh-m-tag");
  if (tag) {
    $("#musicQuery").value = tag.dataset.term || "";
    $("#musicSearchForm").requestSubmit?.();
  }
});

const QUEUE_NOTE_KEY = "yiqi-lan-queue-note";
/** 当前输入的点歌附言（空字符串 = 不附带言，走原来的一键点歌路径）。 */
function currentQueueNote() {
  const input = $("#queueNoteInput");
  return String(input ? input.value : localStorage.getItem(QUEUE_NOTE_KEY) || "").replace(/\s+/g, " ").trim().slice(0, 40);
}
function clearQueueNote() {
  const input = $("#queueNoteInput");
  if (input) input.value = "";
  try { localStorage.removeItem(QUEUE_NOTE_KEY); } catch {}
}
{
  const noteInput = $("#queueNoteInput");
  if (noteInput) {
    noteInput.value = localStorage.getItem(QUEUE_NOTE_KEY) || "";
    noteInput.addEventListener("input", () => {
      try { localStorage.setItem(QUEUE_NOTE_KEY, noteInput.value.slice(0, 40)); } catch {}
    });
  }
}

$("#musicSearchForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("#musicQuery").value.trim();
  if (!query) return;
  $("#musicResults").className = "results empty-state";
  $("#musicResults").textContent = "正在搜索音乐平台…";
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=${selectedPlatform}`);
    // 搜索成功才记历史，打错字的半截词不占位置
    void api("/api/search/history", {
      method: "POST",
      body: JSON.stringify({ term: query, platform: selectedPlatform }),
    }).catch(() => {});
    renderMusicResults(data.songs || []);
  } catch (error) {
    $("#musicResults").textContent = error.message;
  }
});

$("#biliSearchForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("#biliQuery").value.trim();
  if (!query) return;
  $("#biliResults").className = "results video-results empty-state";
  $("#biliResults").textContent = "正在搜索B站…";
  try {
    const data = await api(`/api/bilibili/search?q=${encodeURIComponent(query)}`);
    renderBiliResults(data.items || []);
  } catch (error) {
    $("#biliResults").textContent = error.message;
  }
});

$("#importPlaylist").onclick = () => $("#playlistFile").click();
$("#playlistFile").addEventListener("change", async (event) => {
  const files = [...(event.target.files || [])].slice(0, MAX_PERSONAL_PLAYLISTS);
  if (!files.length) return;
  try {
    const groups = [];
    for (const file of files) {
      const parsed = JSON.parse(await file.text());
      groups.push(...extractPlaylistGroups(parsed, file.name.replace(/\.json$/i, "")));
    }
    if (!groups.length) throw new Error("JSON 中没有识别到歌曲");
    const { importedCount, importedPlaylists } = importPlaylistGroups(groups);
    setPlaylistImportStatus(`已从文件导入 ${importedPlaylists} 个歌单、${importedCount} 首歌曲`);
    toast(`已导入 ${importedPlaylists} 个歌单、${importedCount} 首歌曲`);
  } catch (error) {
    setPlaylistImportStatus(`文件导入失败：${error.message}`, true);
    toast(`歌单导入失败：${error.message}`);
  }
  event.target.value = "";
});

$("#playlistLinkForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#playlistLink");
  const playlistUrl = input.value.trim();
  if (!playlistUrl) return;
  if (personalSongCount() >= MAX_PERSONAL_SONGS) return toast("三个歌单已达到 200 首上限");
  setPlaylistImportStatus("正在识别公开歌单链接…");
  $("#importPlaylistLink").disabled = true;
  try {
    const data = await api("/api/playlists/import", {
      method: "POST",
      body: JSON.stringify({ url: playlistUrl }),
    });
    let groups = [];
    if (Array.isArray(data.playlists)) {
      groups = data.playlists.flatMap((playlist, index) => extractPlaylistGroups(
        playlist,
        playlist?.name || `${data.platform || "平台"}歌单 ${index + 1}`,
      ));
    } else {
      const payload = data.playlist || data;
      groups = extractPlaylistGroups(payload, payload?.name || data.name || `${data.platform || "平台"}歌单`);
    }
    const { importedCount, importedPlaylists } = importPlaylistGroups(groups);
    input.value = "";
    setPlaylistImportStatus(`已识别并导入 ${importedPlaylists} 个歌单、${importedCount} 首歌曲`);
    toast(`公开歌单导入成功，共 ${importedCount} 首`);
  } catch (error) {
    setPlaylistImportStatus(`链接导入失败：${error.message}`, true);
    toast(`歌单链接导入失败：${error.message}`);
  } finally {
    $("#importPlaylistLink").disabled = personalSongCount() >= MAX_PERSONAL_SONGS;
  }
});

$("#importLocalMusic").onclick = async () => {
  if (!(await ensureJoined())) return toast("无法进入房间，请刷新后重试");
  $("#localMusicFiles").click();
};
$("#localMusicFiles").addEventListener("change", async (event) => {
  const remaining = MAX_PERSONAL_SONGS - personalSongCount();
  const selectedFiles = [...(event.target.files || [])].slice(0, remaining);
  const files = selectedFiles.filter((file) => file.size <= MAX_LOCAL_MUSIC_FILE_BYTES);
  if (!selectedFiles.length) {
    event.target.value = "";
    if (remaining <= 0) toast("三个歌单已达到 200 首上限");
    return;
  }

  const uploaded = [];
  const failed = selectedFiles
    .filter((file) => file.size > MAX_LOCAL_MUSIC_FILE_BYTES)
    .map((file) => file.name + "：单个文件不能超过 500MB");
  $("#importLocalMusic").disabled = true;
  try {
    for (const [index, file] of files.entries()) {
      setPlaylistImportStatus(`正在上传本地音乐 ${index + 1} / ${files.length}：${file.name}`);
      try {
        const data = await api(`/api/local-music?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: {
            "content-type": file.type || "application/octet-stream",
            "x-file-name": encodeURIComponent(file.name),
          },
          body: file,
        });
        const item = cleanPlaylistItem(data.item || data.song || data);
        if (!item) throw new Error("主机没有返回有效的歌曲信息");
        uploaded.push(item);
      } catch (error) {
        failed.push(`${file.name}：${error.message}`);
      }
    }

    const playlist = personalPlaylists.find((entry) => entry.id === activePlaylistId) || personalPlaylists[0];
    const capacity = MAX_PERSONAL_SONGS - personalSongCount();
    const unique = uploaded
      .filter((item, index, items) => items.findIndex((entry) => itemKey(entry) === itemKey(item)) === index)
      .filter((item) => !playlist.songs.some((entry) => itemKey(entry) === itemKey(item)))
      .slice(0, capacity);
    playlist.songs.push(...unique);
    if (unique.length) {
      persistPersonalPlaylist();
      personalPlaylistPage = 1;
      renderPersonalPlaylist(1);
    }

    const summary = `已加入当前歌单 ${unique.length} 首本地音乐${failed.length ? `，${failed.length} 首失败` : ""}`;
    setPlaylistImportStatus(summary, Boolean(failed.length && !unique.length));
    toast(summary);
    if (failed.length) console.warn("本地音乐上传失败", failed);
  } finally {
    event.target.value = "";
    $("#importLocalMusic").disabled = personalSongCount() >= MAX_PERSONAL_SONGS;
  }
});

$("#newPlaylist").onclick = () => {
  if (personalPlaylists.length >= MAX_PERSONAL_PLAYLISTS) return toast("最多只能创建三个私人歌单");
  const name = prompt("新歌单名称", `歌单 ${personalPlaylists.length + 1}`)?.trim();
  if (!name) return;
  const playlist = { id: randomId(), name: name.slice(0, 20), songs: [] };
  personalPlaylists.push(playlist);
  activePlaylistId = playlist.id;
  persistPersonalPlaylist();
  personalPlaylistPage = 1;
  renderPersonalPlaylist(1);
};

$("#playPlaylist").onclick = () => enqueuePlaylist(activePlaylist()?.songs || []);
$("#shufflePlaylist").onclick = () => enqueuePlaylist(shuffleItems(activePlaylist()?.songs || []));

$("#clearPlaylist").onclick = async () => {
  const playlist = activePlaylist();
  if (!playlist?.songs.length) return toast("当前歌单没有歌曲");
  const ok = await uiConfirm({
    title: "清空歌单",
    message: `清空“${playlist.name}”中的全部 ${playlist.songs.length} 首歌曲吗？`,
    okText: "清空",
  });
  if (!ok) return;
  if (activePlaylistId === "favorites") {
    favoriteSongs = [];
    persistFavoriteSongs();
  } else {
    playlist.songs = [];
    persistPersonalPlaylist();
  }
  personalPlaylistPage = 1;
  renderPersonalPlaylist(1);
};

// 删除当前选中的歌单（红心歌曲不可删）；清空歌曲后歌单名还挂在 tab 上，用这个入口整单删掉
$("#deletePlaylist").onclick = async () => {
  if (activePlaylistId === "favorites") return toast("红心歌曲是默认歌单，不能删除");
  const playlist = activePlaylist();
  if (!playlist) return toast("请先选择要删除的歌单");
  const ok = await uiConfirm({
    title: "删除歌单",
    message: `删除歌单“${playlist.name}”（${playlist.songs.length} 首）？歌单里的歌曲一并删除，无法恢复。`,
    okText: "删除",
  });
  if (!ok) return;
  personalPlaylists = personalPlaylists.filter((item) => item.id !== activePlaylistId);
  // 先持久化删除结果，再在删光时重建默认歌单（否则会从 localStorage 读回刚删的歌单）
  persistPersonalPlaylist();
  if (!personalPlaylists.length) {
    loadPersonalPlaylist();
    persistPersonalPlaylist();
  }
  else activePlaylistId = personalPlaylists[0]?.id || "favorites";
  personalPlaylistPage = 1;
  renderPersonalPlaylist(1);
  toast(`已删除歌单“${playlist.name}”`);
};

async function requireChatIdentity() {
  if (await ensureJoined()) return true;
  $("#joinModal").classList.remove("hidden");
  return false;
}

async function uploadChatFile(file) {
  if (!file || !(await requireChatIdentity())) return;
  if (file.size > 20 * 1024 * 1024) {
    toast("单个图片或文件最大 20MB");
    return;
  }
  const buttons = [$("#chatImageButton"), $("#chatFileButton")];
  buttons.forEach((button) => { button.disabled = true; });
  els.chatUploadStatus.textContent = `正在发送 ${file.name}`;
  try {
    await api("/api/chat/upload", {
      method: "POST",
      headers: {
        "content-type": file.type || "application/octet-stream",
        "x-file-name": encodeURIComponent(file.name || "聊天文件"),
      },
      body: file,
    });
    els.chatUploadStatus.textContent = "发送成功";
    setTimeout(() => {
      if (els.chatUploadStatus.textContent === "发送成功") els.chatUploadStatus.textContent = "";
    }, 1600);
  } catch (error) {
    els.chatUploadStatus.textContent = "";
    toast(error.message);
  } finally {
    buttons.forEach((button) => { button.disabled = false; });
  }
}

$("#emojiButton").onclick = async () => {
  if (!(await requireChatIdentity())) return;
  $("#emojiPicker").classList.toggle("hidden");
};
$("#emojiPicker").querySelectorAll("[data-emoji]").forEach((button) => {
  button.onclick = () => {
    const start = els.chatInput.selectionStart ?? els.chatInput.value.length;
    const end = els.chatInput.selectionEnd ?? start;
    els.chatInput.setRangeText(button.dataset.emoji, start, end, "end");
    els.chatInput.focus();
  };
});
$("#chatImageButton").onclick = async () => { if (await requireChatIdentity()) $("#chatImageInput").click(); };
$("#chatFileButton").onclick = async () => { if (await requireChatIdentity()) $("#chatFileInput").click(); };
$("#chatImageInput").onchange = async (event) => {
  await uploadChatFile(event.target.files?.[0]);
  event.target.value = "";
};
$("#chatFileInput").onchange = async (event) => {
  await uploadChatFile(event.target.files?.[0]);
  event.target.value = "";
};

$("#chatForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!(await ensureJoined())) return;
  const body = els.chatInput.value.trim();
  if (!body) return;
  try {
    await api("/api/chat", { method: "POST", body: JSON.stringify({ body }) });
    els.chatInput.value = "";
  } catch (error) {
    toast(error.message);
  }
});

$("#adminLoginForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const data = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ clientId, username: $("#adminUsername").value, password: $("#adminPassword").value }),
    });
    adminToken = data.token;
    sessionStorage.setItem("yiqi-lan-admin-token", adminToken);
    role = "admin";
    nickname = "管理员";
    isHost = Boolean(data.host || hostToken);
    currentKey = "";
    updateIdentity();
    connectEvents();
    $("#roomNameInput").value = state?.roomName || "";
    renderSkipPermissionControl(state?.allowSkip !== false);
    toast("管理员已登录，当前浏览器已接管播放");
    await refreshAdminState();
    if (state?.playback?.current?.type === "music" && state.sourceRevision) await loadServerSource(state.sourceRevision);
    else if (state) renderState(state);
  } catch (error) {
    toast(error.message);
  }
});

$("#adminLogout").onclick = () => {
  adminToken = "";
  sessionStorage.removeItem("yiqi-lan-admin-token");
  role = "user";
  nickname = localStorage.getItem("yiqi-lan-nickname") || "";
  isHost = Boolean(hostToken);
  if (!isHost) {
    audio.pause();
  }
  updateIdentity();
  // 重连 SSE：退掉管理员后按普通成员/匿名重新订阅，不再继续收管理态状态帧
  connectEvents();
  void ensureMemberId();
  showTab("music");
  toast("已退出管理员");
};

  function renderSkipPermissionControl(allowed) {
    const panel = $("#skipPermissionTitle").closest(".skip-permission-panel");
    const onButton = $("#allowSkipOn");
  const offButton = $("#allowSkipOff");
  panel.classList.toggle("is-locked", !allowed);
  onButton.classList.toggle("active", allowed);
  offButton.classList.toggle("active", !allowed);
  onButton.setAttribute("aria-pressed", String(allowed));
  offButton.setAttribute("aria-pressed", String(!allowed));
  $("#skipPermissionStatus").textContent = allowed
    ? "当前：允许普通用户切歌"
    : "当前：已关闭，只有管理员可以切歌";
}

async function setSkipPermission(allowed) {
  const buttons = [$("#allowSkipOn"), $("#allowSkipOff")];
  buttons.forEach((button) => { button.disabled = true; });
  const saved = await adminAction("/api/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ allowSkip: allowed }),
  }, allowed ? "已允许普通用户切歌" : "已关闭普通用户切歌");
  if (saved) renderSkipPermissionControl(allowed);
  buttons.forEach((button) => { button.disabled = false; });
}

function renderRepeatPermissionControl(allowed) {
  const panel = $(".repeat-permission-panel");
  if (!panel) return;
  const onButton = $("#allowRepeatOn");
  const offButton = $("#allowRepeatOff");
  panel.classList.toggle("is-locked", !allowed);
  onButton.classList.toggle("active", allowed);
  offButton.classList.toggle("active", !allowed);
  onButton.setAttribute("aria-pressed", String(allowed));
  offButton.setAttribute("aria-pressed", String(!allowed));
  $("#repeatPermissionStatus").textContent = allowed
    ? "当前：允许房间使用单曲循环"
    : "当前：单曲循环已关闭，正在播放的循环也会停止";
}

async function setRepeatPermission(allowed) {
  const buttons = [$("#allowRepeatOn"), $("#allowRepeatOff")];
  buttons.forEach((button) => { button.disabled = true; });
  const saved = await adminAction("/api/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ allowRepeatOne: allowed }),
  }, allowed ? "已开启单曲循环功能" : "已关闭单曲循环功能");
  if (saved) renderRepeatPermissionControl(allowed);
  buttons.forEach((button) => { button.disabled = false; });
}

function renderSeekPermissionControl(allowed) {
  const panel = $(".seek-permission-panel");
  if (!panel) return;
  const onButton = $("#allowSeekOn");
  const offButton = $("#allowSeekOff");
  panel.classList.toggle("is-locked", !allowed);
  onButton.classList.toggle("active", allowed);
  offButton.classList.toggle("active", !allowed);
  onButton.setAttribute("aria-pressed", String(allowed));
  offButton.setAttribute("aria-pressed", String(!allowed));
  $("#seekPermissionStatus").textContent = allowed
    ? "当前：手机和主机都可以拖动进度条"
    : "当前进度条只显示，不能拖动";
}

async function setSeekPermission(allowed) {
  const buttons = [$("#allowSeekOn"), $("#allowSeekOff")];
  buttons.forEach((button) => { button.disabled = true; });
  const saved = await adminAction("/api/admin/settings", {
    method: "PUT",
    body: JSON.stringify({ allowSeek: allowed }),
  }, allowed ? "已开启进度条拖动" : "已关闭进度条拖动");
  if (saved) renderSeekPermissionControl(allowed);
  buttons.forEach((button) => { button.disabled = false; });
}

function renderShutdownSchedule(value) {  const scheduledAt = Number(value) || 0;
  const status = $("#shutdownScheduleStatus");
  const cancel = $("#cancelAdminShutdown");
  if (scheduledAt > serverNow()) {
    status.textContent = `主机将在 ${new Date(scheduledAt).toLocaleString("zh-CN", { hour12: false })} 自动关闭`;
    cancel.disabled = false;
  } else {
    status.textContent = "当前没有定时关闭任务";
    cancel.disabled = true;
  }
}

async function setAdminShutdown(minutes) {
  if (!Number.isFinite(minutes) || minutes < 1 || minutes > 10080) return toast("自定义分钟需要设置为 1-10080");
  if (!confirm(`确定 ${minutes} 分钟后关闭主机软件吗？`)) return;
  await adminAction("/api/admin/shutdown-schedule", {
    method: "PUT",
    body: JSON.stringify({ minutes }),
  }, `已设置 ${minutes} 分钟后关闭主机软件`);
}

$("#allowSkipOn").onclick = () => setSkipPermission(true);
$("#allowSkipOff").onclick = () => setSkipPermission(false);
$("#allowRepeatOn").onclick = () => setRepeatPermission(true);
$("#allowRepeatOff").onclick = () => setRepeatPermission(false);
if ($("#allowSeekOn")) $("#allowSeekOn").onclick = () => setSeekPermission(true);
if ($("#allowSeekOff")) $("#allowSeekOff").onclick = () => setSeekPermission(false);
$("#allowUserAdmin").addEventListener("change", async (event) => {
  const enabled = event.target.checked;
  try {
    await api("/api/admin/settings", { method: "PUT", body: JSON.stringify({ allowUserAdmin: enabled }) });
    toast(enabled ? "已开放普通用户管理功能" : "已关闭普通用户管理功能");
    await refreshAdminState();
  } catch (error) {
    event.target.checked = !enabled;
    toast(error.message);
  }
});
$$('[data-shutdown-minutes]').forEach((button) => {
  button.onclick = () => setAdminShutdown(Number(button.dataset.shutdownMinutes));
});
$("#setCustomShutdown").onclick = () => setAdminShutdown(Number($("#shutdownCustomMinutes").value));
$("#cancelAdminShutdown").onclick = () => {
  if (!confirm("确定取消定时关闭吗？")) return;
  adminAction("/api/admin/shutdown-schedule", { method: "DELETE" }, "已取消定时关闭");
};
$("#saveRoomSettings").onclick = () => adminAction("/api/admin/settings", {
  method: "PUT",
  body: JSON.stringify({
    roomName: $("#roomNameInput").value,
    welcomeTitle: $("#welcomeTitleInput").value,
    welcomeSubtitle: $("#welcomeSubtitleInput").value,
  }),
}, "房间与欢迎文案已保存");

$("#saveAutoPlaySettings").onclick = async () => {
  const recentHistorySize = Number($("#recentHistorySize").value);
  const repeatCooldownMinutes = Number($("#repeatCooldownMinutes").value);
  const historyMaxSize = Number($("#historyMaxSize").value);
  const chartRefreshIntervalMinutes = Number($("#chartRefreshIntervalMinutes").value);
  const chartCacheTtlMinutes = Number($("#chartCacheTtlMinutes").value);
  const chartFetchLimit = Number($("#chartFetchLimit").value);
  const newSongExploreProbability = Number($("#newSongExploreProbability").value);
  const unplayedSongProbability = Number($("#unplayedSongProbability").value);
  const otherSongProbability = Number($("#otherSongProbability").value);
  const chartSourceWeights = {
    hot: Number($("#hotChartWeight").value),
    new: Number($("#newChartWeight").value),
    rising: Number($("#risingChartWeight").value),
  };
  const platformSourceWeights = {
    tx: Number($("#txPlatformWeight").value),
    wy: Number($("#wyPlatformWeight").value),
    kw: Number($("#kwPlatformWeight").value),
    kg: Number($("#kgPlatformWeight").value),
  };
  const foreignLanguageWeight = Number($("#foreignLanguageWeight").value);
  const autoPlayExcludeKeywords = $("#autoPlayExcludeKeywords").value
    .split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean);
  const autoPlayNoisyKeywords = $("#autoPlayNoisyKeywords").value
    .split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean);
  if (!Number.isFinite(recentHistorySize) || recentHistorySize < 1 || recentHistorySize > 200) return toast("防重复数量需要设置为 1–200");
  if (!Number.isFinite(repeatCooldownMinutes) || repeatCooldownMinutes < 0 || repeatCooldownMinutes > 10080) return toast("冷却时间需要设置为 0–10080 分钟");
  if (!Number.isFinite(historyMaxSize) || historyMaxSize < 50 || historyMaxSize > 500) return toast("历史记录上限需要设置为 50–500");
  if (!Number.isFinite(chartRefreshIntervalMinutes) || chartRefreshIntervalMinutes < 5 || chartRefreshIntervalMinutes > 1440) return toast("榜单刷新间隔需要设置为 5–1440 分钟");
  if (!Number.isFinite(chartCacheTtlMinutes) || chartCacheTtlMinutes < 5 || chartCacheTtlMinutes > 1440) return toast("榜单缓存有效期需要设置为 5–1440 分钟");
  if (!Number.isFinite(chartFetchLimit) || chartFetchLimit < 50 || chartFetchLimit > 200) return toast("每个榜单获取数量需要设置为 50–200");
  if ([newSongExploreProbability, unplayedSongProbability, otherSongProbability].some((value) => !Number.isFinite(value) || value < 0 || value > 1)) return toast("推荐概率需要设置为 0–1");
  if (newSongExploreProbability + unplayedSongProbability + otherSongProbability <= 0) return toast("推荐概率不能全部为 0");
  if (Object.values(chartSourceWeights).some((value) => !Number.isFinite(value) || value < 0 || value > 10)) return toast("榜单来源权重需要设置为 0–10");
  if (Object.values(chartSourceWeights).every((value) => value === 0)) return toast("榜单来源权重不能全部为 0");
  if (Object.values(platformSourceWeights).some((value) => !Number.isFinite(value) || value < 0 || value > 10)) return toast("音乐平台权重需要设置为 0–10");
  if (Object.values(platformSourceWeights).every((value) => value === 0)) return toast("四个平台权重不能全部为 0");
  if (!Number.isFinite(foreignLanguageWeight) || foreignLanguageWeight < 0.01 || foreignLanguageWeight > 1) return toast("外语歌曲权重需要设置为 0.01–1");
  if (!autoPlayExcludeKeywords.length) return toast("请至少保留一个自动播放排除关键词");
  if (!autoPlayNoisyKeywords.length) return toast("请至少保留一个吵闹歌曲排除关键词");
  await adminAction("/api/admin/settings", {
    method: "PUT",
    body: JSON.stringify({
      autoPlayEnabled: $("#autoPlayEnabled").checked,
      autoPlaySource: $("#autoPlaySource")?.value || "hot",
      recentHistorySize,
      repeatCooldownMinutes,
      autoPlayExcludeKeywords,
      excludeDjInAutoPlay: $("#excludeDjInAutoPlay").checked,
      excludeNoisyInAutoPlay: $("#excludeNoisyInAutoPlay").checked,
      preferChineseInAutoPlay: $("#preferChineseInAutoPlay").checked,
      foreignLanguageWeight,
      autoPlayNoisyKeywords,
      historyMaxSize,
      chartRefreshIntervalMinutes,
      chartCacheTtlMinutes,
      chartFetchLimit,
      enableNewSongChart: $("#enableNewSongChart").checked,
      enableRisingChart: $("#enableRisingChart").checked,
      newSongExploreProbability,
      unplayedSongProbability,
      otherSongProbability,
      chartSourceWeights,
      platformSourceWeights,
      preferUnplayedInCurrentRound: $("#preferUnplayedInCurrentRound").checked,
    }),
  }, "自动播放设置已保存");
};

$("#clearQueue").onclick = () => {
  if (confirm("确定清空全部待播歌曲吗？")) adminAction("/api/admin/queue", { method: "DELETE" }, "队列已清空");
};

async function clearChatRoom() {
  if (!confirm("确定清空全部聊天消息、图片和文件吗？清空后无法恢复。")) return;
  try {
    await api("/api/admin/chat", { method: "DELETE" });
    toast("聊天室已清空");
    try {
      const nextState = await api("/api/state");
      noteServerTime(nextState);
      renderState(nextState);
    } catch {}
  } catch (error) {
    toast(error.message);
  }
}
$("#clearChat").onclick = clearChatRoom;
$("#clearChatPanel").onclick = clearChatRoom;

// 拉黑当前歌曲：弹窗确认（不依赖原生 confirm，弹窗被拦截时会静默失败）
$("#banCurrentSong").onclick = async () => {
  const item = state?.playback?.current;
  if (!item) return toast("当前没有播放内容");
  const ok = await uiConfirm({
    title: "拉黑歌曲",
    message: `不喜欢“${item.title}”？拉黑后这首歌不再被点播，并立即切到下一首。`,
    okText: "拉黑并切歌",
  });
  if (ok) adminAction("/api/admin/ban-song", { method: "POST", body: JSON.stringify({ item }) }, "当前内容已拉黑");
};

$("#banCurrentUser").onclick = async () => {
  const item = state?.playback?.current;
  if (!item?.requesterId) return toast("没有找到点播用户");
  if (item.requesterId === adminClientId()) return toast("不能拉黑管理员自己");
  const ok = await uiConfirm({
    title: "拉黑用户",
    message: `拉黑用户“${item.requesterName}”吗？该用户将不能再点歌。`,
    okText: "拉黑",
  });
  if (ok) adminAction("/api/admin/ban-user", { method: "POST", body: JSON.stringify({ clientId: item.requesterId }) }, "点播用户已拉黑");
};

$("#saveAdminAccount").onclick = async () => {
  try {
    await api("/api/admin/account", {
      method: "PUT",
      body: JSON.stringify({
        username: $("#newAdminUsername").value,
        currentPassword: $("#currentAdminPassword").value,
        newPassword: $("#newAdminPassword").value,
      }),
    });
    $("#currentAdminPassword").value = "";
    $("#newAdminPassword").value = "";
    toast("管理员账号和密码已修改");
  } catch (error) {
    toast(error.message);
  }
};

function renderHostPlayButton() {
  if (!els.hostPlay) return;
  const playing = !audio.paused && !audio.ended && audio.readyState > 0;
  els.hostPlay.textContent = playing ? "❚❚" : "▶";
  els.hostPlay.setAttribute("aria-label", playing ? "暂停" : "播放");
  els.hostPlay.title = playing ? "暂停" : "播放";
}

els.skip.onclick = skip;
els.replay.onclick = replayCurrent;

/* ── 播放模式 ──
   跟影院版同一套四档，房间级状态。手机上点一下循环切换，图标同步换。 */
const APP_PLAY_MODES = {
  order: {
    label: "顺序播放",
    icon: '<path d="M4 7h13M4 12h13M4 17h9"/>',
  },
  repeat: {
    label: "列表循环",
    icon: '<path d="M4 9.5A5 5 0 0 1 9 4.5h9"/><path d="M15.6 2.2 18.4 4.5l-2.8 2.3"/><path d="M20 14.5a5 5 0 0 1-5 5H6"/><path d="M8.4 21.8 5.6 19.5l2.8-2.3"/>',
  },
  "repeat-one": {
    label: "单曲循环",
    icon: '<path d="M4 9.5A5 5 0 0 1 9 4.5h9"/><path d="M15.6 2.2 18.4 4.5l-2.8 2.3"/><path d="M20 14.5a5 5 0 0 1-5 5H6"/><path d="M8.4 21.8 5.6 19.5l2.8-2.3"/><path d="M12 10.6v4.8M10.6 11.5 12 10.5l1.4 1"/>',
  },
  shuffle: {
    label: "随机播放",
    icon: '<path d="M4 6.5h3.2l9.2 11h3.2"/><path d="M4 17.5h3.2l2.7-3.2"/><path d="M17 3.9l3 2.6-3 2.6M17 14l3 2.6-3 2.6"/>',
  },
};
const APP_PLAY_MODE_CYCLE = ["order", "repeat", "repeat-one", "shuffle"];

async function cycleAppPlayMode() {
  if (!(await ensureJoined())) return;
  const current = APP_PLAY_MODES[state?.playMode] ? state.playMode : "order";
  const next = APP_PLAY_MODE_CYCLE[(APP_PLAY_MODE_CYCLE.indexOf(current) + 1) % APP_PLAY_MODE_CYCLE.length];
  try {
    await api("/api/playback/mode", { method: "POST", body: JSON.stringify({ mode: next }) });
    toast(`播放模式：${APP_PLAY_MODES[next].label}`);
  } catch (error) {
    toast(error.message);
  }
}
els.playMode.onclick = cycleAppPlayMode;

/* ── 音量（遥控主机） ──
   手机本身不放音，这里调的永远是主机的音量，所以 UI 上要写明。
   拖动时防抖 120ms 上报，避免每 1px 就广播一次房间状态。 */
let appVolumeHoldUntil = 0;
let appVolumeTimer = 0;

function paintAppVolume(level) {
  const value = Math.min(100, Math.max(0, Math.round(Number(level) || 0)));
  if (!els.volRange) return;
  if (document.activeElement !== els.volRange) els.volRange.value = String(value);
  els.volRange.style.setProperty("--fill", `${value}%`);
  if (els.volValue) els.volValue.textContent = `${value}%`;
  els.volume.classList.toggle("is-muted", value === 0);
}

function queueAppVolume(rawValue) {
  const value = Math.min(100, Math.max(0, Math.round(Number(rawValue) || 0)));
  appVolumeHoldUntil = Date.now() + 1_200;
  paintAppVolume(value);
  clearTimeout(appVolumeTimer);
  appVolumeTimer = setTimeout(async () => {
    if (!(await ensureJoined())) return;
    try {
      await api("/api/playback/volume", { method: "POST", body: JSON.stringify({ volume: value }) });
    } catch (error) {
      toast(error.message);
    }
  }, 120);
}

function toggleAppVolPop(force) {
  if (!els.volPop) return;
  const open = typeof force === "boolean" ? force : els.volPop.classList.contains("hidden");
  els.volPop.classList.toggle("hidden", !open);
  els.volume.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) paintAppVolume(state?.volume ?? 80);
}
els.volume.onclick = (event) => {
  event.stopPropagation();
  if (els.volume.disabled) return toast("管理员已关闭远程调音量");
  toggleAppVolPop();
};
if (els.volRange) els.volRange.addEventListener("input", (event) => queueAppVolume(event.target.value));
document.addEventListener("click", (event) => {
  if (!els.volPop || els.volPop.classList.contains("hidden")) return;
  if (event.target.closest("#volPop") || event.target.closest("#volumeButton")) return;
  toggleAppVolPop(false);
});
// 红心收藏当前播放的歌（该位置原是单曲循环，循环改在管理面板里开关）
els.favorite.onclick = () => {
  const item = state?.playback?.current;
  if (!item) return;
  if (item.type !== "music") return toast("只有音乐可以收藏");
  toggleFavorite(item);
  const nowFav = isFavorite(item);
  els.favorite.classList.toggle("active", nowFav);
  els.favorite.setAttribute("aria-pressed", String(nowFav));
  els.favorite.title = nowFav ? "已在红心歌曲中（点击取消）" : "红心收藏这首歌";
};
els.hostPlay.onclick = async () => {
  if (!isHost) return;
  if (audio.paused) {
    manualPause = false;
    try {
      if (!audio.currentSrc && state?.playback?.current) await loadHostPlayback(state.playback.current);
      else await audio.play();
    } catch (error) { toast(error.message); }
  } else {
    manualPause = true;     // 用户主动暂停，切回前台也不要自动续播
    audio.pause();
  }
};
/* ---------------- 播放卡死恢复 ----------------
   平台直链会中途失效：<audio> 既不报 error 也不触发 ended，paused 仍是 false，
   于是主机「看着在放、实际没声」，队列也永远不前进（就是「播着播着没声音了」）。
   这里每秒看一次进度，卡住就先重新取地址，再不行就跳过这首。
   ------------------------------------------------- */
async function recoverStalledPlayback(item) {
  if (!item || !isHost) return;
  if (playbackRecoveryInFlight || playbackFailureTimer) return;
  if (itemKey(state?.playback?.current) !== itemKey(item)) return;
  const played = Math.round(audio.currentTime || 0);
  console.warn("[一起听] 播放卡住", {
    played,
    readyState: audio.readyState,
    networkState: audio.networkState,
    error: audio.error?.code || 0,
    src: String(audio.currentSrc || "").slice(0, 120),
  });
  if (item.type === "music" && item.sourceKey !== "local"
    && await retryCurrentPlayback(item, `播放卡住了（已播 ${played} 秒），正在重新获取音频地址…`)) {
    stallWatch = createStallWatch();
    return;
  }
  toast(`《${item.title}》播放中断，已跳到下一首`);
  await failCurrentPlayback(item, new Error("播放卡住且重新取地址失败"));
}

function watchPlaybackStall() {
  if (!isHost || !state?.playback?.current) {
    stallWatch = createStallWatch();
    return;
  }
  const next = advanceStallWatch(stallWatch, Date.now(), audio);
  const becameStalled = next.stalled;
  stallWatch = becameStalled ? createStallWatch() : next;
  if (becameStalled) void recoverStalledPlayback(state.playback.current);
}

// 后台标签页的定时器会被浏览器降频，切回前台时补一次检查并纠正「该播却没播」
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !isHost || !state?.playback?.current) return;
  watchPlaybackStall();
  // 只有房间状态确实是「播放中」才续播：别人在手机上暂停过的话，这里不该抢回来
  if (state.playback.status !== "playing") return;
  if (!audio.paused || manualPause) return;
  if (audio.currentSrc) audio.play().catch(() => {});
  else void loadHostPlayback(state.playback.current);
});

audio.addEventListener("play", () => { manualPause = false; sendPlaybackStatus("playing"); renderHostPlayButton(); });
audio.addEventListener("pause", () => { sendPlaybackStatus("paused"); renderHostPlayButton(); });
audio.addEventListener("loadedmetadata", async () => {
  // 顺序很重要：换歌时 metadata 一到就上报会让服务端看到「position 0」，
  // 如果此时还有待执行的拖动指令，先跳转再上报，否则这次拖动会被这次上报吃掉。
  await applyPendingSeek();
  sendPlaybackStatus(audio.paused ? "paused" : "playing");
});
audio.addEventListener("ended", async () => {
  const item = state?.playback?.current;
  // 有些平台地址只给了前一分钟，但报出来的时长还是整首；所以再跟曲目应有长度比一次
  const expectedSeconds = parseDurationSeconds(item?.duration);
  const endedShort = expectedSeconds >= 120
    && audio.currentTime > 5
    && audio.currentTime < expectedSeconds - 30;
  const endedLikePreview = item?.type === "music" && item.sourceKey !== "local"
    && (endedShort || isPreviewOnly(audio.duration, item) || isPreviewOnly(audio.currentTime, item));
  if (endedLikePreview && activeResolvedSource && previewRejectedSources.size < 5) {
    previewRejectedSources.add(activeResolvedSource);
    toast(`《${item.title}》实际只播放了 ${Math.round(audio.currentTime || 0)} 秒，正在换平台找完整版…`);
    await loadHostPlayback(item, true);
    return;
  }
  api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) }).catch((error) => toast(error.message));
});
audio.addEventListener("error", () => { void handleAudioElementError(); });
bindSeekTrack();
setInterval(() => {
  renderPlaybackProgress();
  renderHostPlayButton();
  // 有待执行的拖动指令时先跳转再上报：这条 1Hz 的上报会带当前 currentTime，
  // 抢在跳转前面就会把服务端的 seekSeed 当成「已执行」撤掉
  if (isHost && state?.playback?.seekSeed) void applyPendingSeek();
  // 播放心跳 5 秒一次即可（位置由 startedAt 外推）；状态切换仍然即时上报
  if (isHost && !audio.paused && state?.playback?.current && Date.now() - lastStatusSentAt >= 5000) {
    void sendPlaybackStatus("playing");
  }
  watchPlaybackStall();
}, 1000);
renderHostPlayButton();
// 歌词小窗单独 4Hz 跟拍：1Hz 巡检会让换句最多晚将近 1 秒才亮起来。
// 只在有同步歌词且正在播放时跑，renderLyricPeek 内部按句号缓存，不变就不动 DOM。
setInterval(() => {
  if (document.hidden || !state || state.playback?.status !== "playing" || !lyricLines.length) return;
  const playback = state.playback;
  let position = Number(playback.position) || 0;
  if (playback.startedAt) position = Math.max(position, (serverNow() - Number(playback.startedAt)) / 1000);
  renderLyricPeek(position);
}, 250);

$("#copyAddress").onclick = async () => {
  const address = state?.lanUrls?.[0] || location.origin;
  try {
    await copyText(address);
    toast("局域网地址已复制");
  } catch (error) {
    toast(error.message);
  }
};
$("#showQr").onclick = () => {
  const address = state?.lanUrls?.[0] || location.origin;
  els.qrAddress.textContent = address;
  els.lanQrImage.src = `/api/connect-qr.svg?address=${encodeURIComponent(address)}&v=${Date.now()}`;
  $("#qrModal").classList.remove("hidden");
};
$("#showQrSide")?.addEventListener("click", (event) => {
  event.stopPropagation();
  $("#showQr").click();
});
// 欢迎横幅里的「放大二维码」：复用同一个大码弹窗
$("#welcomeQrEnlarge")?.addEventListener("click", (event) => {
  event.stopPropagation();
  $("#showQr").click();
});
// 欢迎横幅收起/展开：状态记住，下次打开不再自动弹出
try {
  if (localStorage.getItem("yiqi-welcome-folded") === "1") document.body.classList.add("welcome-hidden");
} catch {}
const welcomeBanner = $("#welcomeBanner");
const welcomeFold = $("#welcomeFold");
if (welcomeBanner && welcomeFold) {
  const applyFold = (folded) => {
    welcomeBanner.classList.toggle("folded", folded);
    document.body.classList.toggle("welcome-hidden", folded);
    welcomeFold.textContent = folded ? "展开欢迎横幅 ∨" : "收起欢迎横幅 ∧";
    welcomeFold.title = folded ? "重新显示欢迎横幅和二维码" : "收起欢迎横幅";
    try { localStorage.setItem("yiqi-welcome-folded", folded ? "1" : "0"); } catch {}
  };
  applyFold(localStorage.getItem("yiqi-welcome-folded") === "1");
  welcomeFold.onclick = () => applyFold(!welcomeBanner.classList.contains("folded"));
}
// 顶栏放一个备用入口：横幅收起后右面板码条之上永远能找到「展开」按钮
const welcomeExpand = $("#welcomeExpand");
if (welcomeExpand) {
  const syncExpand = () => welcomeExpand.classList.toggle("hidden", !document.body.classList.contains("welcome-hidden"));
  new MutationObserver(syncExpand).observe(document.body, { attributes: true, attributeFilter: ["class"] });
  syncExpand();
  welcomeExpand.onclick = () => $("#welcomeFold")?.click();
}
// 顶栏原来的全局搜索框已移除：音乐页自带搜索表单，两套输入框只会让人犹豫用哪个。
// 顶栏腾出来的横向空间留给品牌名和右侧入口按钮，窄屏不再被 620px 的搜索列挤扁。
$("#closeQr").onclick = () => $("#qrModal").classList.add("hidden");
$("#copyQrAddress").onclick = async () => {
  try {
    await copyText(els.qrAddress.textContent || location.origin);
    toast("局域网地址已复制");
  } catch (error) { toast(error.message); }
};
els.identity.onclick = async () => {
  if (isHost || role === "admin") return;
  if (!(await ensureJoined())) return;
  setChatOpen(true);
};
/* ---------------- 控制室浮层 ----------------
   以前这里是 location.href = "/admin.html"。整页跳转会把播放主机上的 <audio>
   连同这个文档一起销毁，正在放的歌立刻停掉；桌面版是 WebView2 单窗口，
   也没有新标签页能用。改成同文档里的 iframe 浮层：控制室照常工作，音乐不断。
   ------------------------------------------- */
const adminOverlay = $("#adminOverlay");
const adminFrame = $("#adminFrame");
let adminOverlayOpen = false;

function openAdminOverlay({ force = false } = {}) {
  if (!adminOverlay || !adminFrame) { location.href = "/admin.html"; return; }
  if (force || !adminOverlayOpen) {
    // 每次打开都重新加载：控制室的登录态放在 sessionStorage，重载不会丢
    adminFrame.src = `/admin.html?embed=1&t=${Date.now()}`;
    adminOverlayOpen = true;
  }
  adminOverlay.classList.remove("hidden");
  document.body.classList.add("admin-overlay-open");
}

/* ---------------- 管理员登录弹窗 ----------------
   点「管理员登录」不再直接进控制室：先弹这个确认框输账号密码，
   错了留在弹窗里报错，对了才打开控制室。整个过程不刷新页面，
   播放主机上的 <audio> 不受影响。
   ---------------------------------------------- */
const adminLoginMask = $("#adminLoginMask");
let adminLoginBusy = false;

function adminLoginEls() {
  return {
    user: $("#adminLoginUser"),
    pass: $("#adminLoginPass"),
    status: $("#adminLoginStatus"),
    submit: $("#adminLoginSubmit"),
  };
}

function setAdminLoginStatus(text, isError = false) {
  const { status } = adminLoginEls();
  if (!status) return;
  status.textContent = text || "";
  status.classList.toggle("error", Boolean(isError));
}

function openAdminLoginDialog() {
  if (!adminLoginMask) return;
  const { user, pass } = adminLoginEls();
  if (user) user.value = sessionStorage.getItem("yiqi-lan-admin-user") || "admin";
  if (pass) pass.value = "";
  setAdminLoginStatus("");
  adminLoginMask.classList.remove("hidden");
  requestAnimationFrame(() => adminLoginMask.classList.add("open"));
  setTimeout(() => { adminLoginEls().pass?.focus(); }, 80);
}

function closeAdminLoginDialog() {
  if (!adminLoginMask) return;
  adminLoginMask.classList.remove("open");
  adminLoginMask.classList.add("closing");
  setTimeout(() => {
    adminLoginMask.classList.add("hidden");
    adminLoginMask.classList.remove("closing");
  }, 220);
}

async function submitAdminLogin(event) {
  event?.preventDefault?.();
  if (adminLoginBusy) return;
  const { user, pass, submit } = adminLoginEls();
  const username = String(user?.value || "").trim();
  const password = String(pass?.value || "");
  if (!username || !password) {
    setAdminLoginStatus("请输入账号和密码", true);
    return;
  }
  adminLoginBusy = true;
  if (submit) submit.disabled = true;
  setAdminLoginStatus("登录中…");
  try {
    const data = await api("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ clientId, username, password }),
    });
    adminToken = data.token || "";
    sessionStorage.setItem("yiqi-lan-admin-token", adminToken);
    sessionStorage.setItem("yiqi-lan-admin-user", username);
    role = "admin";
    nickname = "管理员";
    if (typeof updateIdentity === "function") updateIdentity();
    connectEvents();
    closeAdminLoginDialog();
    toast("管理员已登录，正在打开控制室");
    // 登录成功后再打开控制室，并强制重载一次，让它带着新的登录态进来
    openAdminOverlay({ force: true });
    if (typeof refreshAdminState === "function") void refreshAdminState();
  } catch (error) {
    setAdminLoginStatus(error?.message || "账号或密码错误", true);
    adminLoginEls().pass?.select?.();
  } finally {
    adminLoginBusy = false;
    if (submit) submit.disabled = false;
  }
}

function requestAdminLogin() {
  const stored = sessionStorage.getItem("yiqi-lan-admin-token") || "";
  if (stored) {
    // 已经登录过（同一会话内）：直接进控制室
    adminToken = stored;
    role = "admin";
    if (typeof updateIdentity === "function") updateIdentity();
    openAdminOverlay();
    return;
  }
  openAdminLoginDialog();
}

if (adminLoginMask) {
  $("#adminLoginModalForm")?.addEventListener("submit", submitAdminLogin);
  $("#adminLoginCancel")?.addEventListener("click", () => closeAdminLoginDialog());
  adminLoginMask.addEventListener("click", (event) => {
    if (event.target === adminLoginMask) closeAdminLoginDialog();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && adminLoginMask.classList.contains("open")) closeAdminLoginDialog();
  });
}

function closeAdminOverlay() {
  if (!adminOverlayOpen) return;
  adminOverlay.classList.add("hidden");
  document.body.classList.remove("admin-overlay-open");
  adminOverlayOpen = false;
  // 关掉浮层后对齐登录态：用户可能在控制室里登录或退出过
  const storedAdmin = sessionStorage.getItem("yiqi-lan-admin-token") || "";
  adminToken = storedAdmin;
  role = storedAdmin ? "admin" : "user";
  if (typeof refreshAdminState === "function") void refreshAdminState();
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (event.data && event.data.type === "yiqi-admin-close") closeAdminOverlay();
});

// 焦点还在主页面时才由主页面收，避免和控制室里的 Esc 关弹窗重复触发
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && adminOverlayOpen && document.activeElement !== adminFrame) {
    closeAdminOverlay();
  }
});

els.adminButton.onclick = () => requestAdminLogin();
$("#joinAdminLogin").onclick = () => {
  $("#joinModal").classList.add("hidden");
  requestAdminLogin();
};
$("#sourceButton").onclick = () => {
  if (role !== "admin") return toast("请先登录管理员");
  els.sourceModal.classList.remove("hidden");
};
$("#closeSource").onclick = () => els.sourceModal.classList.add("hidden");
$("#pickSource").onclick = () => $("#sourceFile").click();
$("#sourceFile").addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    if (role !== "admin") throw new Error("请先登录管理员");
    const code = await file.text();
    const name = code.match(/@name\s+([^\r\n*]+)/)?.[1]?.trim() || file.name.replace(/\.js$/i, "");
    const data = await api("/api/admin/source", { method: "PUT", body: JSON.stringify({ code, name }) });
    els.sourceStatus.textContent = `已上传：${data.name}`;
    els.sourceModal.classList.add("hidden");
    toast(`共享音源“${data.name}”已保存`);
    await refreshAdminState();
  } catch (error) {
    els.sourceStatus.textContent = `上传失败：${error.message}`;
    toast(error.message);
  }
  event.target.value = "";
});

const savedSource = localStorage.getItem("yiqi-lan-lx-source");
if (savedSource) {
  try {
    const saved = JSON.parse(savedSource);
    activateLxSource(saved.code, saved.name, saved.filename, false);
  } catch {
    localStorage.removeItem("yiqi-lan-lx-source");
  }
}

if (adminToken) {
  role = "admin";
  nickname = "管理员";
}
const joinNicknameInput = $("#joinNickname");
if (joinNicknameInput) joinNicknameInput.value = localStorage.getItem("yiqi-lan-nickname") || "";
if (userToken || adminToken) $("#joinModal").classList.add("hidden");
loadPersonalPlaylist();
loadFavoriteSongs();
renderPersonalPlaylist();
updateIdentity();
await establishHost();
if (!authToken()) {
  if (requestedJoinNickname()) {
    // 本机记过昵称：像以前一样静默自动入房，不用每次手点
    await ensureJoined();
  } else {
    // 第一次来的访客：停在加入弹窗里填昵称（不填直接点「进入房间」就用 IP）
    const joinStatus = $("#joinStatus");
    if (joinStatus) {
      joinStatus.classList.remove("error");
      joinStatus.textContent = "填个昵称（选填），点「进入房间」开始点歌";
    }
  }
}
await ensureMemberId();
keepAlive();
setInterval(keepAlive, 25_000);
connectEvents();
