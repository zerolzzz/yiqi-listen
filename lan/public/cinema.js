/* ============================================================
   一起听 · 影院版 (W2 软件版) —— 真·播放主机客户端
   ------------------------------------------------------------
   不是静态 mockup：这个页面自己持有 <audio>，自己建立 host 会话、
   收 SSE 全量状态、解析音源、上报播放进度、卡死自愈、点歌切歌。
   复用 playback-utils.js（翻唱过滤 / 卡死看门狗 / 时长解析）与
   lyrics.js（逐字歌词解析），逻辑与经典版 app.js 保持一致。
   ============================================================ */
import {
  isThirtySecondPreview,
  parseDurationSeconds,
  pickBestMusicMatch,
  createStallWatch,
  advanceStallWatch,
} from "./playback-utils.js?v=20261114-c1";

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const audio = $("#audio");

/* ---------- 会话与运行状态 ---------- */
function randomId() {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === "function") return cryptoApi.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof cryptoApi?.getRandomValues === "function") cryptoApi.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((v) => v.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

let clientId = localStorage.getItem("yiqi-lan-client-id") || randomId();
localStorage.setItem("yiqi-lan-client-id", clientId);

function regenerateClientId() {
  clientId = randomId();
  localStorage.setItem("yiqi-lan-client-id", clientId);
}

const pageUrl = new URL(location.href);
let hostToken = pageUrl.searchParams.get("host") || sessionStorage.getItem("yiqi-lan-host-token") || "";
if (pageUrl.searchParams.has("host")) {
  sessionStorage.setItem("yiqi-lan-host-token", hostToken);
  pageUrl.searchParams.delete("host");
  history.replaceState({}, "", pageUrl.pathname + pageUrl.search);
}
const isHost = Boolean(hostToken);
let userToken = localStorage.getItem("yiqi-lan-user-token") || "";
let adminToken = sessionStorage.getItem("yiqi-lan-admin-token") || "";
let nickname = localStorage.getItem("yiqi-lan-nickname") || "";
let role = adminToken ? "admin" : "user";

let state = null;
let currentKey = "";          // itemKey + playbackId，用来判定「换歌」
let lyricItemKey = "";
let lyricLines = [];
let lyricPendingKey = "";     // 歌词还在拉取中的那首歌：底栏先给呼吸微光，别先甩「无歌词」
// r79 · 当前歌词是不是自定义的（手动上传 / 搜索结果里挑的）：{ kind, origin, uploader }；
// 有值且正在显示时，歌词区右上角出现来源标签 +「删除歌词」（用错了/不是原曲的歌词就删掉）。
let lyricCustom = null;
let deleteLyricBusy = false;
let lastCoverKey = "";
let lastCardsKey = "";
let lastQueueListKey = "";
let lastBlessingPlaybackId = "";   // 检测「重播同一首」：playbackId 变但 clientKey 不变时清 seen
let sourceReady = false;
let toastTimer = 0;
let playbackFailureTimer = 0;
let playbackRecoveryKey = "";
let playbackRecoveryCount = 0;
let playbackRecoveryInFlight = false;
let previewRejectedSources = new Set();
let activeResolvedSource = "";
let stallWatch = createStallWatch();
let manualPause = false;
let autoplayRecoveryArmed = false;
let seekApplyInFlight = false;
const appliedSeekIds = new Set();
let discoverTab = "plaza";           // v10 · 发现音乐：歌单 / 排行榜 分段
let chartCards = [];
let chartLoaded = false;
let communityBatch = 0;              // v11 · 换一批：递增批次，服务端按 batch 翻页
let searchResults = [];
let desktopMode = Boolean(window.chrome?.webview);
let immersiveOpen = false;

/* ---------- v8 · 配色与歌单广场状态 ---------- */
let themePaper = localStorage.getItem("yiqi-cinema-theme") === "paper";
const PLAYLIST_ARTS = ["/cinema-assets/playlist-a.svg", "/cinema-assets/playlist-b.svg", "/cinema-assets/playlist-c.svg", "/cinema-assets/playlist-d.svg"];

/* ---------- v18 · 音质档位 ----------
   六档，从高到低：超清母带 / 全景增强 / 全景环绕 / 无损 / 超高 / 标准。
   设置面板里可调，默认超清母带。网络卡的时候不必用户动手：看门狗判定卡顿就自动
   往下退一档重解析，本首内有效，换歌自动回到用户选的档位。
   注意：音源不一定有高档，真正能拿到哪一档由服务端探测，播放时按降级链往下找。 */
const QUALITY_STEPS = ["master", "atmos_plus", "atmos", "flac", "320k", "128k"];
const QUALITY_LABELS = {
  master: "超清母带", atmos_plus: "全景增强", atmos: "全景环绕",
  flac: "无损", "320k": "超高", "128k": "标准",
};
const QUALITY_CODES = {
  master: "MASTER", atmos_plus: "ATMOS_PLUS", atmos: "ATMOS",
  flac: "FLAC", "320k": "320K", "128k": "128K",
};
/** 老版本存过 max / hires / flac24bit，统一折算到六档里 */
function migrateQualityKey(value) {
  const key = String(value || "").trim().toLowerCase();
  if (key === "max" || key === "master" || key === "hires" || key === "flac24bit") return "master";
  return QUALITY_STEPS.includes(key) ? key : "";
}
let localQuality = migrateQualityKey(localStorage.getItem("yiqi-cinema-quality"));
let qualityStepBack = 0;            // 本首因卡顿临时退了几档
let qualityReloadInFlight = false;
let lastServerQuality = "";         // 上一次看到的服务端档位，用来发现「别的设备改了」

/* ---------- v21 · 歌词外观（本机偏好，只影响底栏流光的显示） ----------
   字号 / 字距 / 辉光 / 字体四档，存在本机 localStorage 里：
   这几项纯属「这台机器上看着舒服不舒服」，没必要跟着房间同步，
   换台机器上大屏也不该被别人的口味带着走。
   真正的像素值仍由 fitFluxLine() 算（它要保证不溢出），这里只是乘上去的系数。 */
const FLUX_SIZE_STEPS = { small: 0.82, normal: 1, large: 1.18, huge: 1.38 };
const FLUX_TRACK_STEPS = { tight: 0.55, normal: 1, loose: 1.5 };
const FLUX_GLOW_STEPS = { weak: 0.3, mid: 0.5, strong: 0.78 };
// 「未唱部分」的亮度：整句先摆出来，还没轮到唱的字用这个亮度显示。
// 它跟歌词颜色是同一个颜色，只是把不透明度压低 —— 所以换字色时
// 后半句会跟着变色（不是固定的灰）。
const FLUX_DIM_STEPS = { faint: 0.34, normal: 0.46, bold: 0.6 };
/* r70 · AMLL 逐字歌词（流光歌词）新增档位：行距 / 当前句位置。
   取值对齐 YAQMC 的默认与范围：lineHeight 1.05~1.60（默认 1.16），
   followAnchor 0.1~0.9（默认 0.35，表示当前句中心落在歌词区高度的 35% 处）。 */
const FLUX_LINE_HEIGHT_STEPS = { tight: 1.05, normal: 1.16, loose: 1.4 };
const FLUX_ANCHOR_POS = { upper: 0.25, mid: 0.35, lower: 0.5 };
/* AMLL 控制器状态：声明在这里是因为 applyFluxStyle 在模块顶部（applyTheme 之后）
   就会跑一次，那时它要读 amllState.stage 把字号/行距写到舞台上。播放器本身要等
   boot 之后动态 import 引擎才建，早期 player 恒为 null，同步函数直接跳过。 */
const amllState = {
  mod: null,        // null=未加载 · false=加载失败（回退旧版流光）· 模块对象=就绪
  loading: null,    // 加载中的 Promise
  player: null,     // AMLL LyricPlayer 实例
  stage: null,      // 挂载舞台 #amllStage
  key: "",          // 当前 setLyricLines 对应的歌曲 key
  lines: null,      // 当前 lyricLines 数组引用（换歌/换词后引用不同 → 重建）
  built: null,      // 送进 AMLL 的行（调试/测试用）
  sources: null,    // AMLL 行下标 → lyricLines 原始下标
  active: false,    // #lyricsView 当前是否处于 AMLL 模式
  lineIndex: -1,    // 当前句在 lyricLines 里的下标（同步右缘翻译竖轨）
  lastTime: -1,     // 上一帧喂给 AMLL 的毫秒时间
  lastTick: 0,      // 上一帧 performance.now()
  playing: null,    // 上一帧告诉 AMLL 的播放状态
  seeking: false,   // 下一帧用 isSeeking=true 喂一次（偏移/跳转后让弹簧直接落位）
  styleSig: "",     // 上一次同步给播放器的外观签名（避免重复 calcLayout）
};
const FLUX_FONTS = {
  system: "",                                          // 跟随界面（正文那套无衬线）
  yahei: '"Microsoft YaHei", "PingFang SC", sans-serif',
  dengxian: '"DengXian", "等线", sans-serif',
  simhei: '"SimHei", "黑体", sans-serif',
  simsun: '"SimSun", "宋体", serif',
  kaiti: '"KaiTi", "楷体", serif',
  // 自定义：具体字族由 applyFluxStyle 按已加载的字体文件填入，
  // 这里留空只是让人认得出这个档位（normalizeFluxStyle 靠它做白名单校验）
  custom: "",
};
const FLUX_STYLE_KEY = "yiqi-cinema-flux-style";

/** #rrggbb → {r,g,b}；认不出的颜色回落到主题默认色 */
function parseHexColor(input, fallback) {
  const hex = String(input || "").trim();
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 };
}
function rgbToHex({ r, g, b }) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
}

/** 读本机偏好；值不认识的（手改坏了 / 老版本留下的）一律回落到默认档 */
function normalizeFluxStyle(saved) {
  const src = saved && typeof saved === "object" ? saved : {};
  const pick = (table, value, fallback) => (Object.prototype.hasOwnProperty.call(table, value) ? value : fallback);
  const bool = (value, fallback) => (typeof value === "boolean" ? value : fallback);
  return {
    size: pick(FLUX_SIZE_STEPS, src.size, "normal"),
    track: pick(FLUX_TRACK_STEPS, src.track, "normal"),
    glow: pick(FLUX_GLOW_STEPS, src.glow, "mid"),
    dim: pick(FLUX_DIM_STEPS, src.dim, "normal"),
    // r70 · AMLL 逐字歌词：行距 / 当前句位置 / 四个官方开关（默认值对齐 YAQMC）
    lineHeight: pick(FLUX_LINE_HEIGHT_STEPS, src.lineHeight, "normal"),
    anchor: pick(FLUX_ANCHOR_POS, src.anchor, "mid"),
    spring: bool(src.spring, true),
    scale: bool(src.scale, true),
    blur: bool(src.blur, true),
    hidePassed: bool(src.hidePassed, false),
    font: pick(FLUX_FONTS, src.font, "system"),
    // 歌词颜色留空表示「跟随主题」：深色主题纯白、纸白主题近黑
    color: /^#[0-9a-f]{6}$/i.test(String(src.color || "")) ? String(src.color).toLowerCase() : "",
  };
}

function readFluxStyle() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(FLUX_STYLE_KEY) || "{}") || {}; } catch { saved = {}; }
  return normalizeFluxStyle(saved);
}
const fluxStyle = readFluxStyle();

/* ---------- v25 · 右缘翻译竖轨的外观（独立存档） ----------
   字段形状和 fluxStyle 完全一样（字号/字距/辉光/字体/字色），所以归一化直接
   复用 normalizeFluxStyle()；但存档 key、CSS 变量（--trans-*）和设置页都另起一套，
   改翻译不会再连带把底栏流光一起改掉。 */
const TRANS_STYLE_KEY = "yiqi-cinema-trans-style";
// 竖排的文字间距按 em 给：正文字号 26px 时 0.14em ≈ 3.6px，视觉上和横排的「标准」一致
const TRANS_TRACK_EM = { tight: 0.06, normal: 0.14, loose: 0.26 };

function readTransStyle() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(TRANS_STYLE_KEY) || "{}") || {}; } catch { saved = {}; }
  return normalizeFluxStyle(saved);
}
const transStyle = readTransStyle();

function transStyleValues() {
  return {
    size: FLUX_SIZE_STEPS[transStyle.size] || 1,
    track: TRANS_TRACK_EM[transStyle.track] || TRANS_TRACK_EM.normal,
    glow: FLUX_GLOW_STEPS[transStyle.glow] || 0.5,
    font: FLUX_FONTS[transStyle.font] || "",
    color: transStyle.color || "",
  };
}

/** 存档位 + 立刻重画（改完当前句马上变，不用等下一句） */
function setTransStyle(patch) {
  Object.assign(transStyle, patch || {});
  try { localStorage.setItem(TRANS_STYLE_KEY, JSON.stringify(transStyle)); } catch {}
  try { void window.electronAPI?.setUiPrefs?.({ transStyle: { ...transStyle } }); } catch {}
  applyFluxStyle();
  renderTransStyleSettings();
}

/**
 * 自定义字体的当前状态（由主进程落盘，页面只拿 family/url）。
 * 装载流程：选文件 → 主进程复制到 userData/flux-fonts → 通过 yiqi-font:// 读出
 * → new FontFace(...).load() → document.fonts.add()。字体文件不进 CSS 文件、
 * 也不进 localStorage（中文字体动辄十几 MB，塞 base64 会把存档撑爆）。
 */
let fluxCustomFont = null;
// 翻译竖轨的自定义字体是另一份文件（存 IndexedDB，见文件末尾），
// 必须在这里就声明：applyFluxStyle 在模块顶部只跑一次，晚了会撞 TDZ。
let transCustomFont = null;

async function loadCustomFontFace(info) {
  if (!info || !info.url) return false;
  try {
    const face = new FontFace(info.family || "YiqiFluxCustom", `url("${info.url}")`);
    await face.load();
    document.fonts.add(face);
    fluxCustomFont = { ...info, ok: true, face };
    // 装好就立刻把变量写进去。启动时 bootstrap 先 apply 一次（那时字体还没装、
    // 只能先回落成 inherit），如果这里不补一刀，首屏会一直挂着「跟随界面」，
    // 直到用户下次动设置才恢复。
    try { applyFluxStyle(); } catch { /* 模块早期还没就绪，第一句自己会算 */ }
    return true;
  } catch (error) {
    console.warn("[flux] 自定义字体加载失败", error);
    return false;
  }
}

/** 网页版（没有桌面壳）退化路径：直接读用户选的文件，本次会话内可用 */
async function loadCustomFontFromFile(file) {
  if (!file) return false;
  try {
    const buffer = await file.arrayBuffer();
    const face = new FontFace("YiqiFluxCustom", buffer);
    await face.load();
    document.fonts.add(face);
    fluxCustomFont = { ok: true, name: file.name, family: "YiqiFluxCustom", face };
    return true;
  } catch (error) {
    console.warn("[flux] 字体文件解析失败", error);
    return false;
  }
}

/** 把档位换算成真正参与计算的系数（fitFluxLine 每句都要读一次） */
function fluxStyleValues() {
  return {
    size: FLUX_SIZE_STEPS[fluxStyle.size] || 1,
    track: FLUX_TRACK_STEPS[fluxStyle.track] || 1,
    glow: FLUX_GLOW_STEPS[fluxStyle.glow] || 0.5,
    dim: FLUX_DIM_STEPS[fluxStyle.dim] || FLUX_DIM_STEPS.normal,
    font: FLUX_FONTS[fluxStyle.font] || "",
    color: fluxStyle.color || "",
  };
}

/** 未唱部分的亮度（逐字逐帧都要读，单独抽出来省一层对象） */
function fluxDimValue() {
  return FLUX_DIM_STEPS[fluxStyle.dim] || FLUX_DIM_STEPS.normal;
}

/** 存档位 + 立刻重画当前句（改完不用等下一首） */
function setFluxStyle(patch) {
  Object.assign(fluxStyle, patch || {});
  lastSettingsSignature = "";
  try { localStorage.setItem(FLUX_STYLE_KEY, JSON.stringify(fluxStyle)); } catch {}
  // 桌面版另外落一份到 userData —— 页面端口每次启动都变，localStorage 靠不住
  try { void window.electronAPI?.setUiPrefs?.({ fluxStyle: { ...fluxStyle } }); } catch {}
  applyFluxStyle();
  renderSettings();
}

/** 拖取色器时用的轻量版：只改颜色变量，不重排、不落盘、不重绘设置面板。
 *  取色器 input 事件一秒能来几十次，每次都走 applyFluxStyle 的 refitFlux（几十行
 *  measureText + 读计算样式）就会一顿一顿的 —— 用户反馈「改颜色会很卡」。 */
function previewFluxColor(hex) {
  const body = document.body;
  if (!body) return;
  const fallbackRgb = themePaper ? { r: 38, g: 38, b: 34 } : { r: 211, g: 217, b: 226 };
  const rgb = parseHexColor(hex, fallbackRgb);
  body.style.setProperty("--flux-text", hex ? rgbToHex(rgb) : "var(--ink)");
  const values = fluxStyleValues();
  const alpha = (themePaper ? values.glow * 0.68 : values.glow).toFixed(3);
  body.style.setProperty("--flux-glow", `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`);
}

/** 翻译取色器的轻量预览：只写 --trans-*，不重排、不落盘 */
function previewTransColor(hex) {
  const body = document.body;
  if (!body) return;
  const fallbackRgb = themePaper ? { r: 38, g: 38, b: 34 } : { r: 211, g: 217, b: 226 };
  const rgb = parseHexColor(hex, fallbackRgb);
  body.style.setProperty("--trans-text", hex ? rgbToHex(rgb) : "var(--ink)");
  const values = transStyleValues();
  const alpha = (themePaper ? values.glow * 0.68 : values.glow).toFixed(3);
  body.style.setProperty("--trans-glow", `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`);
}

/** 把档位落到 CSS 变量上：字体、字色、辉光颜色，字号系数交给 fitFluxLine 自己乘 */
function applyFluxStyle() {
  const body = document.body;
  if (!body) return;
  const values = fluxStyleValues();
  // 自定义字体优先：选中「自定义」且字体真加载过才用它，否则回落到跟随界面
  let fontFamily = values.font || "";
  if (fluxStyle.font === "custom") {
    fontFamily = fluxCustomFont
      ? `"${fluxCustomFont.family || "YiqiFluxCustom"}", "Microsoft YaHei", sans-serif`
      : "";
  }
  body.style.setProperty("--flux-font", fontFamily || "inherit");

  // 字色：没设过就跟随主题（深色柔白 --ink / 纸白近黑，r69 起不再用纯白）。
  // 辉光颜色跟着字色走 —— 白字配白辉光、彩字配彩辉光，才不会「字是暖的、光是冷的」。
  const fallbackRgb = themePaper ? { r: 38, g: 38, b: 34 } : { r: 211, g: 217, b: 226 };
  const rgb = parseHexColor(values.color, fallbackRgb);
  body.style.setProperty("--flux-text", values.color ? rgbToHex(rgb) : "var(--ink)");
  // 辉光的透明度由「弱/中/强」决定；纸白主题上同样的透明度会更刺眼，压到 0.68 倍
  const alpha = (themePaper ? values.glow * 0.68 : values.glow).toFixed(3);
  body.style.setProperty("--flux-glow", `rgba(${rgb.r},${rgb.g},${rgb.b},${alpha})`);

  // v25 · 右缘翻译竖轨：自己一套变量，基准 26px（竖排要隔着房间看清），
  // 字号档位、字距、辉光、字体、字色全部读 transStyle，跟底栏互不影响。
  const t = transStyleValues();
  let transFont = t.font || "";
  if (transStyle.font === "custom") {
    // v26：翻译有自己的字体文件（「歌词翻译」页单独选），不再借流光的
    transFont = transCustomFont
      ? `"${transCustomFont.family || "YiqiTransCustom"}", "Microsoft YaHei", sans-serif`
      : "";
  }
  body.style.setProperty("--trans-font", transFont || "inherit");
  body.style.setProperty("--trans-size", `${(26 * t.size).toFixed(1)}px`);
  body.style.setProperty("--trans-track", `${t.track.toFixed(2)}em`);
  const tRgb = parseHexColor(t.color, fallbackRgb);
  body.style.setProperty("--trans-text", t.color ? rgbToHex(tRgb) : "var(--ink)");
  const tAlpha = (themePaper ? t.glow * 0.68 : t.glow).toFixed(3);
  body.style.setProperty("--trans-glow", `rgba(${tRgb.r},${tRgb.g},${tRgb.b},${tAlpha})`);
  // 字号/字体一变，竖排的列数就变了：重新量一次，长句仍然要保证整句可见
  try { fitTransRail(); } catch { /* 还没有译文，等第一句自己算 */ }

  // 启动早期（applyTheme 在模块顶部就跑）逐字流光的模块级状态还没初始化，
  // 这里触发的重算会撞上 TDZ；那种情况下什么都不用做，第一句歌词会自己算。
  try { refitFlux(); } catch { /* 还没有活动句，等第一句自己算 */ }

  // r70 · AMLL 逐字歌词：字号系数 / 行距 / 位置 / 开关同步到舞台与播放器
  try { amllApplySettings(); } catch { /* 播放器还没建好，等第一次激活时再同步 */ }
}

/** 用户/服务端选定的基准档位（不含临时降档） */
function baseQuality() {
  const wanted = migrateQualityKey(localQuality) || migrateQualityKey(state?.playbackQuality) || "master";
  return wanted;
}
/** 这一首此刻真正要用的档位（基准 + 临时降档） */
function activeQuality() {
  const base = Math.max(0, QUALITY_STEPS.indexOf(baseQuality()));
  return QUALITY_STEPS[Math.min(QUALITY_STEPS.length - 1, base + qualityStepBack)];
}
function canDowngradeQuality() {
  return QUALITY_STEPS.indexOf(activeQuality()) < QUALITY_STEPS.length - 1;
}
function qualityLabel(key) {
  return QUALITY_LABELS[migrateQualityKey(key)] || QUALITY_LABELS.master;
}
function qualityCode(key) {
  return QUALITY_CODES[migrateQualityKey(key)] || QUALITY_CODES.master;
}

/* ---------- 通用工具 ---------- */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}
function fmtTime(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const mm = String(Math.floor(value / 60)).padStart(2, "0");
  const ss = String(value % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.add("hidden"), 2800);
}

/* 轻量点按反馈：只给行加短促高亮，按压缩放与回弹交给 CSS :active。
   不做强制同步重排，也不生成扩散波纹——SSE 快照重绘整张曲目表时，
   高亮由各行独立计时收尾，不会出现波纹残留或反馈忽长忽短。 */
function tapFeedback(row) {
  if (!row?.classList) return;
  row.classList.add("is-tapped");
  if (row._tapTimer) clearTimeout(row._tapTimer);
  row._tapTimer = setTimeout(() => {
    row.classList.remove("is-tapped");
    row._tapTimer = null;
  }, 220);
}
/* 搜索点歌按钮的短暂确认态：松开后仍压暗一下，避免接口未回时像没点到 */
function confirmPress(button) {
  if (!button?.classList) return;
  button.classList.add("is-confirmed");
  if (button._confirmTimer) clearTimeout(button._confirmTimer);
  button._confirmTimer = setTimeout(() => button.classList.remove("is-confirmed"), 220);
}
/** 曲目在歌单详情里的原始 song（按渲染序号） */
function detailSongAt(rank) {
  const songs = Array.isArray(playlistDetail?.songs) ? playlistDetail.songs : [];
  return cleanItem(songs[Number(rank)]);
}
/** 把一首曲目加进队列：用 item 直接 POST，不依赖搜索结果的 index。
 *  row / rank 只用于定位高亮行，二选一即可。 */
async function enqueueDetailItem(item, { playNext = false, row = null, rank = -1, event = null } = {}) {
  const clean = cleanItem(item);
  if (!clean) { toast("这首歌的信息不完整"); return false; }
  if (!row && Number.isInteger(rank) && rank >= 0) {
    row = document.querySelector(`#plBody .pd-row[data-detail-rank="${rank}"]`);
  }
  tapFeedback(row);
  try {
    await api("/api/queue", {
      method: "POST",
      body: JSON.stringify({ item: clean, ...(playNext ? { position: "next" } : {}) }),
    });
    toast(playNext ? `下一首放：《${clean.title}》` : `已加入队列：《${clean.title}》`);
    return true;
  } catch (error) { toast(error.message); return false; }
}
function bootError(message) {
  const node = $("#bootError");
  // 只用 textContent：调用方传什么都不会变成 HTML，杜绝后续传入未转义内容时的 XSS。
  node.textContent = String(message).replace(/<br\s*\/?>/gi, "\n");
  node.style.whiteSpace = "pre-line";
  node.classList.remove("hidden");
}
function authToken() { return adminToken || userToken; }

/* 配色：夜黑（默认）/ 纸白 两套纯黑白。选择写 localStorage，刷新后保留。 */
const ASSET_DARK = {
  // 顶栏品牌位用裁边版（图形填满画布，小尺寸不缩水）；favicon 也用它。
  logo: "/cinema-assets/logo-mark.svg?v=20261130-r45",
  cover: "/cinema-assets/cover-default.svg?v=20261130-r45",
};
const ASSET_PAPER = {
  logo: "/cinema-assets/logo-mark-paper.svg?v=20261130-r45",
  cover: "/cinema-assets/cover-default-paper.svg?v=20261130-r45",
};
function themeAssets() { return themePaper ? ASSET_PAPER : ASSET_DARK; }
/* r79 · 歌曲没有封面时的兜底图：控制台上传过「默认专辑封面」就用它（/api/default-cover/...），
   没设置才回到当前主题的内置默认封面（夜黑 / 纸白各一张）。 */
function defaultCover() { return String(state?.defaultCoverUrl || "") || themeAssets().cover; }

/* 黑白模式图标：顶栏右上角那枚按钮显示「当前是什么模式」而不是「将变成什么」——
   月亮=现在是深色墨炭，太阳=现在是浅色纸白，点一下互换。语义照 Windows / macOS /
   微信 / 网易云同一套，不用再解释。 */
const THEME_ICON_MOON = '<path d="M12 3.2a6.2 6.2 0 0 0 8.8 8.8A8.8 8.8 0 1 1 12 3.2Z"/>';
const THEME_ICON_SUN = '<circle cx="12" cy="12" r="4"/>'
  + '<path d="M12 2.6v2.2M12 19.2v2.2M2.6 12h2.2M19.2 12h2.2M5.35 5.35l1.56 1.56M17.09 17.09l1.56 1.56M18.65 5.35l-1.56 1.56M6.91 17.09l-1.56 1.56"/>';

function renderThemeIcon() {
  const icon = $("#themeIcon");
  if (!icon) return;
  icon.innerHTML = themePaper ? THEME_ICON_SUN : THEME_ICON_MOON;
  const btn = $("#btnTheme");
  if (btn) btn.title = themePaper ? "当前：纸白模式 · 点击切回深色" : "当前：深色模式 · 点击切到纸白";
}

function applyTheme(paper) {
  themePaper = Boolean(paper);
  document.body.classList.toggle("theme-paper", themePaper);
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.setAttribute("content", themePaper ? "light" : "dark");
  const logo = themeAssets().logo;
  $$(".tb-note, .brand .note").forEach((img) => { img.src = logo; });
  const favicon = document.querySelector('link[rel="icon"]');
  if (favicon) favicon.href = logo;
  $("#tbTheme")?.classList.toggle("on", themePaper);
  renderThemeIcon();
  const toggle = $("#setTheme");
  if (toggle) toggle.checked = themePaper;
  // 默认封面跟着主题换（有真实封面的歌曲不受影响）
  lastCoverKey = "";
  renderCover(state?.playback?.current || null);
  // 辉光颜色跟着字色走，切主题要重新算一遍
  applyFluxStyle();
  const saved = themePaper ? "paper" : "ink";
  localStorage.setItem("yiqi-cinema-theme", saved);
  // Electron 的原生标题栏（titleBarOverlay）要跟着换色，
  // 否则切到纸白后右上角仍是一块深色按钮区。
  try { window.electronAPI?.setTitleBarTheme?.(saved); } catch {}
}
applyTheme(themePaper);
applyFluxStyle();   // 把本机存过的歌词外观（字体/字色/辉光）落到 CSS 变量上
// 桌面版的偏好存在 userData（页面端口每次启动都会变，localStorage 存不住），
// 这里异步取一次覆盖掉 localStorage 里的旧值，并把上次选的自定义字体装回来。
(async function bootstrapUiPrefs() {
  const api = window.electronAPI;
  if (!api?.getUiPrefs) return;
  try {
    const prefs = await api.getUiPrefs();
    if (prefs && typeof prefs === "object" && prefs.fluxStyle) {
      Object.assign(fluxStyle, normalizeFluxStyle(prefs.fluxStyle));
      applyFluxStyle();
    }
    if (prefs && typeof prefs === "object" && prefs.transStyle) {
      Object.assign(transStyle, normalizeFluxStyle(prefs.transStyle));
      applyFluxStyle();
      renderTransStyleSettings();
    }
    if (api.getLyricsFont) {
      const info = await api.getLyricsFont();
      if (info && info.ok) {
        const loaded = await loadCustomFontFace(info);
        if (!loaded && fluxStyle.font === "custom") setFluxStyle({ font: "system" });
      } else if (fluxStyle.font === "custom") {
        // 字体文件被清了/换机器了：档位落回跟随界面并落盘，别每次启动都回落一次
        setFluxStyle({ font: "system" });
      }
      applyFluxStyle();
      renderFluxStyleSettings();
    }
  } catch (error) {
    console.warn("[flux] 读取本机歌词外观失败", error);
  }
})();

/* WebView2 宿主消息通道；浏览器里降级为无操作 / 全屏 / 关标签 */
function hostPost(payload) {
  try {
    const wv = window.chrome?.webview;
    if (wv && typeof wv.postMessage === "function") {
      wv.postMessage(JSON.stringify(payload));
      return true;
    }
  } catch { /* 宿主没接住就算了 */ }
  return false;
}

/* ---------- 动态背景（照搬 TV 大屏：光斑 + 粒子星河） ----------
   布局不再用 1600×934 固定画布缩放（窗口拉宽会两边留白），改由 CSS 铺满，
   所以这里只负责在 canvas 上画缓慢漂移的星点。
   r69：封面幕布（#stageLayer）与歌名/时间水印已移除，背景回到默认星光幕。 */
function createStarField() {
  const canvas = $("#starCanvas");
  if (!canvas || !canvas.getContext) return;
  const ctx = canvas.getContext("2d");
  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles = [];
  let sprite = null;
  let raf = 0;
  let last = 0;
  let lastPaint = 0;
  let paused = false;

  function buildSprite() {
    const size = 64;
    const off = document.createElement("canvas");
    off.width = size;
    off.height = size;
    const octx = off.getContext("2d");
    if (!octx) return null;
    const grad = octx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(255,255,255,.55)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    octx.fillStyle = grad;
    octx.fillRect(0, 0, size, size);
    return off;
  }

  function buildParticles() {
    const target = Math.max(60, Math.min(190, Math.round(width / 7.5)));
    particles = Array.from({ length: target }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      z: 0.18 + Math.random() * 0.82,
      radius: 1 + Math.random() * 2.4,
      speed: 5 + Math.random() * 20,
      phase: Math.random() * Math.PI * 2,
      drift: 0.4 + Math.random() * 1.6,
    }));
  }

  function resize() {
    dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const rect = canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width));
    const nextH = Math.max(1, Math.round(rect.height));
    const sx = width > 0 ? nextW / width : 1;
    const sy = height > 0 ? nextH / height : 1;
    width = nextW;
    height = nextH;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    // 拖动窗口时按比例搬运已有粒子，避免每次 resize 都重新随机导致画面跳变。
    if (particles.length && Number.isFinite(sx) && Number.isFinite(sy)) {
      for (const p of particles) {
        p.x = Math.max(-8, Math.min(width + 8, p.x * sx));
        p.y = Math.max(-8, Math.min(height + 8, p.y * sy));
      }
      const target = Math.max(60, Math.min(190, Math.round(width / 7.5)));
      if (target > particles.length) {
        for (let i = particles.length; i < target; i += 1) {
          particles.push({
            x: Math.random() * width, y: Math.random() * height,
            z: 0.18 + Math.random() * 0.82,
            radius: 1 + Math.random() * 2.4,
            speed: 5 + Math.random() * 20,
            phase: Math.random() * Math.PI * 2,
            drift: 0.4 + Math.random() * 1.6,
          });
        }
      } else if (target < particles.length) {
        particles.length = target;
      }
    } else {
      buildParticles();
    }
  }

  function paint(now) {
    ctx.clearRect(0, 0, width, height);
    const paper = document.body.classList.contains("theme-paper");
    for (const p of particles) {
      const twinkle = 0.55 + 0.45 * Math.sin(now / 640 + p.phase * 3.1);
      const alpha = (0.08 + 0.6 * p.z) * twinkle;
      if (alpha <= 0.01) continue;
      const size = p.radius * (0.6 + p.z * 1.5);
      ctx.globalAlpha = Math.min(1, alpha) * (paper ? 0.5 : 1);
      if (sprite) ctx.drawImage(sprite, p.x - size, p.y - size, size * 2, size * 2);
      else {
        ctx.beginPath();
        ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
        ctx.fillStyle = paper ? "#111" : "#fff";
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  function advance(dt) {
    for (const p of particles) {
      p.x -= p.speed * p.z * dt * (1 + p.drift * 0.3);
      p.y += p.speed * 0.22 * p.z * dt;
      if (p.x < -8) p.x = width + 8;
      if (p.y > height + 8) p.y = -8;
    }
  }

  function tick(now) {
    raf = requestAnimationFrame(tick);
    // 浮层（搜索/队列/设置/管理/退出确认等）打开时底层仍在满速重绘，
    // 叠加 backdrop-filter 是低配机掉帧主因；统一由 body 上的 has-overlay 控制。
    const suspended = paused || document.body.classList.contains("has-overlay");
    if (suspended) {
      last = 0;
      lastPaint = now;
      return;
    }
    // 与 TV 大屏一致的 30fps 门控：dt 积分保证粒子速度不受帧率影响。
    if (now - lastPaint < 1000 / 30) return;
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0.033;
    last = now;
    lastPaint = now;
    advance(dt);
    paint(now);
  }

  sprite = buildSprite();
  resize();
  let resizeTimer = 0;
  window.addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resize();
      paint(performance.now());
    }, 150);
  });
  document.addEventListener("visibilitychange", () => {
    paused = document.hidden;
    last = 0;
  });
  raf = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(raf);
    clearTimeout(resizeTimer);
    window.removeEventListener("resize", resize);
  };
}

/* ---------- 网络层 ---------- */
async function api(path, options = {}, autoRejoined = false) {
  const headers = new Headers(options.headers || {});
  if (authToken()) headers.set("authorization", `Bearer ${authToken()}`);
  if (hostToken) headers.set("x-host-token", hostToken);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...options, headers });
  let data = {};
  try { data = await response.json(); } catch { /* 空响应 */ }
  // 管理员密码输错也是 401，不能当成「会话过期」去重建房间会话：
  // 否则会多出一个幽灵房间会话，并把显示名覆盖成默认昵称。
  if (response.status === 401 && !autoRejoined
      && !path.startsWith("/api/join") && !path.startsWith("/api/admin/login")) {
    userToken = "";
    adminToken = "";
    localStorage.removeItem("yiqi-lan-user-token");
    sessionStorage.removeItem("yiqi-lan-admin-token");
    role = "user";
    try {
      await joinRoom("", true);
      return api(path, options, true);
    } catch { /* 交给下面的报错 */ }
  }
  if (!response.ok) {
    const error = new Error(data.error || `请求失败 (${response.status})`);
    error.code = data.code || "";
    error.status = response.status;
    throw error;
  }
  return data;
}

async function joinRoom(requestedNickname = "", quiet = false) {
  const joinOnce = () => api("/api/join", {
    method: "POST",
    body: JSON.stringify({ clientId, nickname: requestedNickname }),
  });
  let data;
  try {
    data = await joinOnce();
  } catch (error) {
    // 设备标识已被占用（旧数据/复制的浏览器配置）：换一个新的随机标识重试一次
    if (error?.code !== "device-conflict") throw error;
    regenerateClientId();
    data = await joinOnce();
  }
  userToken = data.token || "";
  nickname = data.nickname || "";
  localStorage.setItem("yiqi-lan-user-token", userToken);
  localStorage.setItem("yiqi-lan-nickname", nickname);
  if (!quiet) toast(`已进入房间：${nickname}`);
  return true;
}

async function ensureJoined() {
  if (authToken()) return true;
  try { await joinRoom("", true); return Boolean(authToken()); }
  catch (error) { toast(error.message); return false; }
}

async function establishHost() {
  if (!hostToken) return false;
  const data = await api("/api/host/session", {
    method: "POST",
    body: JSON.stringify({ hostToken, clientId }),
  });
  userToken = data.token || "";
  nickname = data.nickname || "播放主机";
  localStorage.setItem("yiqi-lan-user-token", userToken);
  localStorage.setItem("yiqi-lan-nickname", nickname);
  return true;
}

/**
 * 后端崩溃自愈后主进程换了 token / 端口（见 electron-app/src/main.js 的 restartBackend）。
 *
 * 为什么要这段：host-token.txt 只在「第一次启动且文件不存在」时生成，
 * 正常情况下重启后端 token 不变；但用户手动删过 data 目录、或换了端口时
 * 旧 token 就失效了 —— 那时页面所有 /api 都是 403，界面看着还在、操作全失败。
 * 主进程把新 token 推过来，这里换掉重连，用户无感。
 */
async function adoptHostToken(payload) {
  const nextToken = String(payload?.token || "").trim();
  if (!nextToken || nextToken === hostToken) return;
  hostToken = nextToken;
  sessionStorage.setItem("yiqi-lan-host-token", hostToken);
  try {
    await establishHost();
    connectEvents();
    const fresh = await api("/api/state");
    renderState(fresh);
    toast("后台服务已恢复");
  } catch {
    // 重连失败就交给 SSE 的重连机制，别在这里递归重试
  }
}

/** 挂上主进程的 token 变更通知（只在 Electron 壳内存在） */
function watchHostTokenChange() {
  try {
    window.electronAPI?.onHostTokenChanged?.((payload) => { void adoptHostToken(payload); });
  } catch {}
}

function keepAlive() {
  if (authToken()) api("/api/ping", { method: "POST", body: "{}" }).catch(() => {});
}

/** 当前 SSE 连接：重连前必须先关掉上一条，否则每重连一次就多一个订阅者。 */
let eventSource = null;

function connectEvents() {
  // 主机身份要带 token：EventSource 传不了 header，只能走 query。
  // 服务端据此决定下发「完整状态」还是「脱敏状态」（见 /api/events）。
  if (eventSource) { try { eventSource.close(); } catch {} }
  const params = new URLSearchParams();
  if (hostToken) params.set("host", hostToken);
  else if (authToken()) params.set("token", authToken());
  const query = params.toString();
  const events = new EventSource(`/api/events${query ? `?${query}` : ""}`);
  eventSource = events;
  events.addEventListener("state", (event) => {
    try { renderState(JSON.parse(event.data)); } catch { /* 坏帧跳过 */ }
  });
  // 曲库改动单独一条事件：别人在这台机器（或手机上）改了收藏/歌单，这边立刻跟上
  events.addEventListener("library", (event) => {
    try { applyLibrarySnapshot(JSON.parse(event.data)); } catch { /* 坏帧跳过 */ }
  });
  // 标题栏 v6 只留品牌：房间名不再显示（用户批注「后面的星空音乐房那些没必要显示」）
  events.onopen = () => { setRoomLabel(); };
  events.onerror = () => { setRoomLabel("正在重新连接…"); };
}

/* 房间名不再占用标题栏；只在文档标题里体现，便于任务栏/窗口切换器识别 */
function setRoomLabel(fallback) {
  const room = fallback || state?.roomName || "一起听";
  // 原生软件的窗口标题是一条干净的主标题，不是 SEO 拼接串：
  // 原来的 `${room} · 一起听 影院版` 在房间名已含「一起听」时会重复成
  // 「一起听 · 局域网点歌房 · 一起听 影院版」，标题栏又长又重。
  document.title = room.includes("影院版") ? room : `${room} · 影院版`;
}

/* 服务端音源就绪检查：只有真的拿到音源代码才算就绪；没有音源（404 no-source）时
   停在当前这首并提示，等控制室上传音源后（sourceRevision 变化）再自动重试。 */
let sourceCheckedRevision = -1;
let sourceCheckInFlight = null;

async function markSourceReady() {
  const revision = Number(state?.sourceRevision) || 0;
  if (revision === sourceCheckedRevision || sourceCheckInFlight === revision) return;
  sourceCheckInFlight = revision;
  let ready = false;
  let definitive = true;
  try {
    const data = await api("/api/host/source");
    ready = Boolean(data && data.code);
  } catch (error) {
    ready = false;
    definitive = error?.code === "no-source" || error?.status === 404;
  }
  if (sourceCheckInFlight === revision) sourceCheckInFlight = null;
  // 检查期间版本又变了：交给后面的 renderState 按新版本重查
  if ((Number(state?.sourceRevision) || 0) !== revision) return;
  const wasReady = sourceReady;
  sourceReady = ready;
  if (definitive) sourceCheckedRevision = revision;
  // 之前因为没音源停在 error 上：音源补上了就重试当前这首
  if (ready && !wasReady && isHost && state?.playback?.current && state.playback.status === "error") {
    void loadHostPlayback(state.playback.current, true);
  }
}

/* ---------- 曲目与封面 ---------- */
function itemKey(item) {
  return `${item?.type || "music"}:${item?.sourceKey || "unknown"}:${item?.id || item?.bvid || ""}`;
}
function proxiedCover(rawUrl) {
  let value = String(rawUrl || "").trim();
  if (!value) return "";
  if (value.startsWith("//")) value = `https:${value}`;            // 协议相对地址：补 https，别再丢封面
  value = value.replace(/^http:/, "https:");
  if (value.startsWith("/api/cover?")) return value;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return "";
    return `/api/cover?url=${encodeURIComponent(parsed.toString())}`;
  } catch { return ""; }
}
function coverUrlFor(item) {
  const direct = proxiedCover(item?.coverUrl);
  if (direct) return direct;
  const source = String(item?.sourceKey || "").toLowerCase();
  const id = String(item?.id || "").trim();
  // 找不到自带封面时按 平台+id 反查；酷我等拿不到图的平台再带上歌名/歌手，
  // 让服务端走网易云/QQ 兜底，避免榜单、歌单出现破图。
  if (item?.type !== "bilibili" && ["wy", "kw", "kg", "tx", "mg"].includes(source) && /^[\w-]{1,64}$/.test(id)) {
    const title = encodeURIComponent(item?.fallbackTitle || item?.title || item?.name || "");
    const artist = encodeURIComponent(item?.fallbackArtist || item?.artist || item?.singer || "");
    return `/api/cover/by-song?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&title=${title}&artist=${artist}`;
  }
  return "";
}
function cleanItem(info) {
  if (!info || typeof info !== "object") return null;
  const item = info.musicInfo || info;
  const title = String(item.title || item.name || item.songName || item.songname || "").trim();
  if (!title) return null;
  const rawArtist = item.artist || item.singer || item.author || item.singers || "未知歌手";
  const artist = Array.isArray(rawArtist)
    ? rawArtist.map((entry) => typeof entry === "string" ? entry : entry?.name).filter(Boolean).join(" / ")
    : typeof rawArtist === "object" ? String(rawArtist?.name || "未知歌手") : String(rawArtist);
  const aliases = {
    qq: "tx", tencent: "tx", tx: "tx", netease: "wy", "163": "wy", wy: "wy",
    kuwo: "kw", kw: "kw", kugou: "kg", kg: "kg", migu: "mg", mg: "mg",
    bilibili: "bili", bili: "bili", local: "local", file: "local",
  };
  const rawSource = String(item.sourceKey || item.source || item.platform || "tx").toLowerCase();
  const sourceKey = aliases[rawSource] || rawSource;
  const names = { tx: "QQ音乐", wy: "网易云音乐", kw: "酷我音乐", kg: "酷狗音乐", mg: "咪咕音乐", bili: "哔哩哔哩", local: "本地音乐" };
  return {
    type: item.type === "bilibili" || sourceKey === "bili" ? "bilibili" : "music",
    id: String(item.id || item.songmid || item.songId || item.copyrightId || item.hash || item.bvid || `${sourceKey}-${title}-${artist}`),
    bvid: item.bvid,
    title,
    artist,
    album: String(item.album?.name || item.album || item.albumName || ""),
    duration: String(item.durationText || item.duration || ""),
    sourceKey,
    sourceName: String(item.sourceName || item.platformName || names[sourceKey] || sourceKey.toUpperCase()),
    coverUrl: String(item.coverUrl || item.cover || item.picUrl || item.img || ""),
    audioUrl: item.audioUrl || item.playUrl || "",
    rawInfo: item.rawInfo || item,
  };
}
function isPreviewOnly(seconds, item) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return false;
  if (isThirtySecondPreview(value)) return true;
  const expected = parseDurationSeconds(item?.duration);
  if (!expected || expected < 120) return false;
  return value <= 100 && value < expected * 0.7;
}

/* ---------- 音源解析（含翻唱过滤，与 app.js 同策略） ---------- */
async function searchFallbackMusic(item, source, signal) {
  if (!["tx", "wy", "kw", "kg", "mg"].includes(source)) return null;
  const queries = [`${item.title || ""} ${item.artist || ""}`.trim(), item.title];
  const pool = [];
  for (const query of queries) {
    if (!query) continue;
    if (pickBestMusicMatch(item, pool)) break;
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=${encodeURIComponent(source)}`, signal ? { signal } : {});
      if (Array.isArray(data.songs)) pool.push(...data.songs);
    } catch { /* 这个平台搜不动就当没有候选（被取消的也一样） */ }
    if (signal?.aborted) return null;
  }
  return pickBestMusicMatch(item, pool)?.song || null;
}

async function requestMusicUrlOnce(candidate, source, rejectedSourceIds, signal) {
  const payload = {
    source,
    // 带上此刻生效的档位：网络卡过一次之后本首会用降下来的档，换歌自动回原档
    quality: activeQuality(),
    musicInfo: {
      ...(candidate.rawInfo || {}),
      id: candidate.id, name: candidate.title, singer: candidate.artist, source,
    },
  };
  if (rejectedSourceIds.length) payload.excludeSourceIds = rejectedSourceIds.slice(0, 12);
  const data = await api("/api/music-url", { method: "POST", body: JSON.stringify(payload), ...(signal ? { signal } : {}) });
  if (!data.url) throw new Error(data.error || "音源解析失败");
  return { url: String(data.url), sourceId: String(data.sourceId || ""), previewOnly: Boolean(data.previewOnly) };
}

/**
 * 解析播放地址：先试原平台；原平台不行就同时去其他平台搜同曲并解析，谁先成功用谁。
 * 以前一个平台一个平台顺序试，每个失败都白等一次解析超时，一首没源的歌能卡二十多秒才跳过。
 * `triedSources` 会原地记下试过的平台，换源重试时不把同样的平台再等一遍。
 */
async function requestMusicUrl(item, triedSources, rejectedSourceIds) {
  const aliases = { qq: "tx", netease: "wy", kuwo: "kw", kugou: "kg", migu: "mg" };
  const originalSource = aliases[item.sourceKey] || item.sourceKey;
  const autoPopular = item.requesterId === "__popular__";
  const available = ["tx", "wy", "kw", "kg", "mg"];
  const sources = [originalSource, ...available].filter((source, index, values) => source
    && (!autoPopular || source !== "mg")
    && !triedSources.has(source)
    && values.indexOf(source) === index).slice(0, 5);
  if (!sources.length) throw new Error("音源没有可用平台");
  const errors = [];
  const attemptSource = async (source, signal) => {
    triedSources.add(source);
    const isFallback = source !== originalSource;
    const candidate = isFallback ? await searchFallbackMusic(item, source, signal) : item;
    if (signal?.aborted) { triedSources.delete(source); return null; }
    if (!candidate) {
      if (isFallback) errors.push(`${source}: 没找到原唱版本（同名翻唱不采用）`);
      return null;
    }
    try {
      const resolved = await requestMusicUrlOnce(candidate, source, [...rejectedSourceIds], signal);
      if (!/^(?:https?:\/\/|\/api\/audio\/)/i.test(resolved.url)) throw new Error("音源返回的播放地址无效");
      return { url: resolved.url, source, sourceId: resolved.sourceId, previewOnly: resolved.previewOnly, candidate, isFallback };
    } catch (error) {
      if (signal?.aborted) { triedSources.delete(source); return null; }
      errors.push(`${source}: ${error.message}`);
      return null;
    }
  };
  const finish = (hit) => {
    if (hit.isFallback) toast(`已换到其他平台：${hit.candidate.title}${hit.candidate.artist ? " · " + hit.candidate.artist : ""}`);
    return { url: hit.url, source: hit.source, sourceId: hit.sourceId, previewOnly: hit.previewOnly };
  };
  // 原平台先单独试：能直接解析就不用惊动别的平台
  const fallbackSources = sources.filter((source) => source !== originalSource);
  if (sources.includes(originalSource)) {
    const first = await attemptSource(originalSource);
    if (first) return finish(first);
    if (fallbackSources.length) toast("当前平台无法播放，正在自动换源…");
  }
  if (!fallbackSources.length) {
    const onlyCover = errors.length > 0 && errors.every((entry) => entry.includes("没找到原唱版本"));
    throw new Error(onlyCover
      ? "其他平台只搜到翻唱版本，已跳过这首歌（避免放成翻唱）"
      : (errors.at(-1) || "所有可用音源都无法播放这首歌"));
  }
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
  const onlyCover = errors.length > 0 && errors.every((entry) => entry.includes("没找到原唱版本"));
  throw new Error(onlyCover
    ? "其他平台只搜到翻唱版本，已跳过这首歌（避免放成翻唱）"
    : (errors.at(-1) || "所有可用音源都无法播放这首歌"));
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
  const rejectedSourceIds = new Set();
  let previewRetries = 0;
  let tries = 0;
  let directUrl = !forceResolve && item.audioUrl ? String(item.audioUrl) : "";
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

/* ---------- 播放状态上报 / 失败恢复 ---------- */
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
        ...(seekEcho ? { seekEcho } : {}),
      }),
    });
    lastStatusSentAt = Date.now();
  } catch { /* 网络抖动不应打断听歌 */ }
}
function autoplayWasBlocked(error) {
  return error?.name === "NotAllowedError"
    || /autoplay|user gesture|用户手势|用户互动/i.test(String(error?.message || ""));
}
function armAutoplayRecovery() {
  if (autoplayRecoveryArmed) return;
  autoplayRecoveryArmed = true;
  const resume = () => {
    document.removeEventListener("pointerdown", resume, true);
    document.removeEventListener("keydown", resume, true);
    document.removeEventListener("touchstart", resume, true);
    autoplayRecoveryArmed = false;
    if (!isHost || !state?.playback?.current || !audio.paused) return;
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
  if (autoplayWasBlocked(error)) {
    await sendPlaybackStatus("paused");
    armAutoplayRecovery();
    toast("浏览器拦截了自动播放：在页面任意位置点一下即可开始播放");
    return;
  }
  await api("/api/playback/status", {
    method: "POST", body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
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
  const resumeAt = Number(audio.currentTime) || 0;   // 中途失效时接着原位置续播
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
  if (!item) { await sendPlaybackStatus("paused"); return; }
  const loadingKey = itemKey(item);
  try {
    if (item.type === "bilibili") {
      const bvid = String(item.bvid || item.id || "");
      const resolved = await api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
      if (itemKey(state?.playback?.current) !== loadingKey) return;
      audio.src = resolved.audioUrl;
      audio.load();
    } else {
      const verified = await loadVerifiedMusicSource(item, loadingKey, forceResolve);
      if (!verified) return;
    }
    if (itemKey(state?.playback?.current) !== loadingKey) return;
    await audio.play();
  } catch (error) {
    if (itemKey(state?.playback?.current) !== loadingKey) return;
    // 用户在缓冲/起播过程中点了暂停或切了歌，play() 会以 AbortError 拒绝 —— 不是播放失败
    if (error?.name === "AbortError") return;
    console.warn("[一起听·影院版] 播放失败", item?.title || "", error?.message || error);
    if (autoplayWasBlocked(error)) { await failCurrentPlayback(item, error); return; }
    if (item.type === "music" && item.sourceKey !== "local" && item.audioUrl && !forceResolve
      && await retryCurrentPlayback(item, "原播放地址失效，正在自动换源…")) return;
    // 只有「音源检查已完成且明确没有音源」才算没导入；检查还在路上时按普通失败处理，走自动跳过
    const sourceRevision = Number(state?.sourceRevision) || 0;
    const sourceConfirmedMissing = sourceCheckedRevision === sourceRevision && !sourceReady;
    if (item.type === "music" && item.sourceKey !== "local" && !item.audioUrl && sourceConfirmedMissing) {
      // 确认一首音源都没导入：停在当前这首并提示，别把队列里的歌一路全跳完。
      // 音源上传后 sourceRevision 变化 → markSourceReady 会重试当前这首。
      toast("还没有导入音源：请在控制室「音源库」里上传 LX 音源脚本");
      await api("/api/playback/status", {
        method: "POST", body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
      }).catch(() => {});
      return;
    }
    await failCurrentPlayback(item, error);
  }
}

async function applyPendingSeek() {
  if (!isHost) return;
  const seed = state?.playback?.seekSeed;
  if (!seed?.id || seekApplyInFlight || appliedSeekIds.has(seed.id)) return;
  if (!audio.currentSrc || !audio.readyState) return;
  const duration = Number(audio.duration);
  if (!Number.isFinite(duration) || duration <= 0) return;
  seekApplyInFlight = true;
  appliedSeekIds.add(seed.id);
  // 只增不减会随长时间运行单调增长（尤其自动 seek 频繁时），留最近 50 个即可。
  if (appliedSeekIds.size > 50) {
    const oldest = appliedSeekIds.values().next().value;
    if (oldest) appliedSeekIds.delete(oldest);
  }
  try {
    const target = Math.min(Math.max(0, Number(seed.position) || 0), Math.max(0, duration - 0.25));
    audio.currentTime = target;
    await sendPlaybackStatus(audio.paused ? "paused" : "playing", seed.id);
  } catch { /* 跳转失败静默放弃 */ }
  finally { seekApplyInFlight = false; }
}

async function handleAudioElementError() {
  if (!isHost) return;
  const item = state?.playback?.current;
  const failedKey = itemKey(item);
  if (!item || !failedKey || failedKey !== playbackRecoveryKey || playbackFailureTimer) return;
  if (item.type === "music" && item.sourceKey !== "local"
    && await retryCurrentPlayback(item, "音频地址失效，正在重新解析…")) return;
  await failCurrentPlayback(item, new Error("音频格式或播放地址不可用"));
}

/* 卡死看门狗：直链失效时 <audio> 不报 error、不触发 ended、paused 仍是 false */
/** 当前放的是不是本地缓存文件：缓存是整份下好的，卡了不是网络问题，别降档 */
function isLocalCacheSource() {
  try { return new URL(audio.currentSrc, location.href).pathname.startsWith("/api/audio/"); }
  catch { return false; }
}

/**
 * 按当前档位重取一次正在放的这首，并接着原位置播。
 * 和 loadHostPlayback 的区别：失败不触发「跳到下一首」，把决定权留给调用方。
 */
async function reloadForQuality(item, reason) {
  const loadingKey = itemKey(item);
  const resumeAt = Number(audio.currentTime) || 0;
  toast(reason);
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  try {
    const verified = await loadVerifiedMusicSource(item, loadingKey, true);
    if (!verified) return false;
    if (itemKey(state?.playback?.current) !== loadingKey) return false;
    if (resumeAt > 5 && audio.currentSrc) {
      const duration = Number(audio.duration) || 0;
      if (!duration || resumeAt < duration - 5) {
        try { audio.currentTime = resumeAt; } catch { /* 跳不过去就从头播 */ }
      }
    }
    await audio.play();
    return true;
  } catch (error) {
    console.warn("[一起听·影院版] 换档位重播失败", item?.title || "", error?.message || error);
    return false;
  }
}

async function recoverStalledPlayback(item) {
  if (!item || !isHost || playbackRecoveryInFlight || playbackFailureTimer || qualityReloadInFlight) return;
  if (itemKey(state?.playback?.current) !== itemKey(item)) return;
  const played = Math.round(audio.currentTime || 0);
  console.warn("[一起听·影院版] 播放卡住", {
    played,
    readyState: audio.readyState,
    networkState: audio.networkState,
    error: audio.error?.code || 0,
    quality: activeQuality(),
    src: String(audio.currentSrc || "").slice(0, 120),
  });
  // 网络跟不上时先降一档音质：换码率比重连/换平台代价小，也不用重新试听
  if (item.type === "music" && item.sourceKey !== "local"
    && canDowngradeQuality() && !isLocalCacheSource()) {
    qualityStepBack += 1;
    const lowered = activeQuality();
    renderQuality();
    qualityReloadInFlight = true;
    let recovered = false;
    try {
      recovered = await reloadForQuality(item, `网络不太好，先把音质降到 ${qualityLabel(lowered)}`);
    } finally {
      qualityReloadInFlight = false;
    }
    if (recovered) {
      stallWatch = createStallWatch();
      return;
    }
    console.warn("[一起听·影院版] 降档后仍然卡住", { quality: lowered, played });
  }
  if (item.type === "music" && item.sourceKey !== "local"
    && await retryCurrentPlayback(item, `播放卡住了（已播 ${played} 秒），正在重新获取音频地址…`)) {
    stallWatch = createStallWatch();
    return;
  }
  toast(`《${item.title}》播放中断，已跳到下一首`);
  await failCurrentPlayback(item, new Error("播放卡住且重新取地址失败"));
}
function watchPlaybackStall() {
  if (!isHost || !state?.playback?.current) { stallWatch = createStallWatch(); return; }
  const next = advanceStallWatch(stallWatch, Date.now(), audio);
  const becameStalled = next.stalled;
  stallWatch = becameStalled ? createStallWatch() : next;
  if (becameStalled) void recoverStalledPlayback(state.playback.current);
}

/* ---------- 渲染 ---------- */
function renderCover(item) {
  const fallback = defaultCover();
  const key = itemKey(item) + "|" + (coverUrlFor(item) || "") + "|" + fallback;
  if (key === lastCoverKey) return;
  lastCoverKey = key;
  // 平台没给封面时回退当前主题的品牌默认封面（夜黑 / 纸白各一张）
  const cover = coverUrlFor(item) || fallback;
  const html = `<img src="${escapeHtml(cover)}" alt="${escapeHtml(item?.title || "")}" decoding="async" onerror="this.src='${fallback}';this.onerror=null">`;
  $("#cover").innerHTML = html;
}

/* ============================================================
   v12 · 我的收藏（收藏歌单 / 喜欢的音乐） + 平台分类 + CeruMusic 式排行榜
   收藏只落本机 localStorage：换电脑不跟着走，但不用登录、断网也在。
   ============================================================ */
const FAV_PLAYLISTS_KEY = "yiqi-cinema-fav-playlists";
const LIKED_SONGS_KEY = "yiqi-cinema-liked-songs";
const ADDED_PLAYLISTS_KEY = "yiqi-cinema-added-playlists";
const FAV_TAB_KEY = "yiqi-cinema-fav-tab";
const PLATFORM_TABS = [
  { key: "all", label: "全部" },
  { key: "tx", label: "QQ音乐" },
  { key: "wy", label: "网易云" },
  { key: "kg", label: "酷狗" },
  { key: "kw", label: "酷我" },
  { key: "mg", label: "咪咕" },
];
/* r68：换成标准心形（Feather / Lucide 同款轮廓），左右对称、底部收尖居中；
   旧路径右侧弧线略歪，小尺寸实心时看着像缺了一角。 */
const HEART_PATH = "M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z";
/* 榜单分类的中文名，只用于「共 N 个官方榜单 · 热歌 22 / 新歌 5 / 飙升 4」这行说明 */
const CHART_CATEGORY_LABELS = { hot: "热歌", new: "新歌", rising: "飙升" };
let platformFilter = "all";
let favTab = (() => {
  try {
    const saved = localStorage.getItem(FAV_TAB_KEY);
    return ["songs", "added", "lists"].includes(saved) ? saved : "playlists";
  } catch { return "playlists"; }
})();
/* 渲染过的歌曲都记在这里，爱心按钮只带 key，回头按 key 取完整 item */
const songCache = new Map();

/* ── 房间曲库：真相在服务端 ──────────────────────────────────────────
   这三份数据以前只写 localStorage。桌面版页面端口「优先固定、被占则随机」，
   端口一变 origin 就变，localStorage 直接读不到 —— 等于每次换端口收藏归零；
   手机和主机之间也是各存各的。
   现在 sqlite 是唯一真相，localStorage 只负责「网络还没回来时别白屏」。 */
const LIBRARY_SLOTS = {
  [FAV_PLAYLISTS_KEY]: "fav-playlists",
  [LIKED_SONGS_KEY]: "liked",
  [ADDED_PLAYLISTS_KEY]: "added-playlists",
};
let libraryRevision = 0;
let libraryLoaded = false;
/** 自建歌单（服务端 user_lists）。每项 { id, name, createdAt, updatedAt, songs: [{key,item,addedAt}] } */
let userLists = [];
/** 自建歌单浮层当前打开的那张 */
let activeUserListId = "";
/** 上报防抖定时器：slot -> timer */
const libraryTimers = new Map();

function readStore(key) {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
/** 只写本地，不上报（服务端镜像回落时用，避免回声） */
function persistLocal(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存不下就算了，不打断播放 */ }
}
function writeStore(key, value) {
  persistLocal(key, value);
  const slot = LIBRARY_SLOTS[key];
  if (!slot) return;
  // 服务端每条统一存成 { key, name?, platform?, savedAt, item } 信封，而本地是扁平记录：
  // 收藏歌单 / 导入的歌单在写入前把整条记录放进 item，否则服务端 normalizeEntry 会把整条丢掉。
  const items = slot === "liked" ? value : value.map((record) => ({
    key: record.key,
    name: record.name,
    platform: record.platform,
    savedAt: record.savedAt || record.addedAt || Date.now(),
    item: record,
  }));
  // 一次操作里可能连着写两遍（收藏后又刷新列表），合并成一次 PUT
  clearTimeout(libraryTimers.get(slot));
  libraryTimers.set(slot, setTimeout(() => {
    libraryTimers.delete(slot);
    api(`/api/library/${slot}`, { method: "PUT", body: JSON.stringify({ items }) })
      .then((snapshot) => applyLibrarySnapshot(snapshot, true))
      .catch((error) => toast(`收藏同步失败：${error.message}`));
  }, 350));
}

/** 把服务端快照里的收藏歌单 / 导入的歌单信封拆回本地扁平记录（歌单曲目、封面等字段都在 item 里）。 */
function unwrapPlaylistRecords(list) {
  return (Array.isArray(list) ? list : []).flatMap((entry) => {
    if (!entry || !entry.key) return [];
    const record = entry.item && typeof entry.item === "object" && !Array.isArray(entry.item) ? entry.item : {};
    const name = entry.name || record.name;
    if (!name) return [];
    return [{
      ...record,
      key: entry.key,
      name,
      platform: entry.platform || record.platform || "",
      savedAt: entry.savedAt || record.savedAt || record.addedAt || Date.now(),
    }];
  });
}

/**
 * 用服务端快照整体替换本地三份收藏 + 自建歌单。
 * revision 单调递增，旧帧直接丢；自己那次写入的回声（同 revision）也走这条路。
 */
function applyLibrarySnapshot(snapshot, fromSelf = false) {
  if (!snapshot || typeof snapshot !== "object") return;
  const revision = Number(snapshot.revision) || 0;
  if (!fromSelf && revision && revision <= libraryRevision) return;
  libraryRevision = Math.max(libraryRevision, revision);
  favPlaylists = unwrapPlaylistRecords(snapshot.favPlaylists);
  likedSongs = (Array.isArray(snapshot.liked) ? snapshot.liked : []).filter((entry) => entry && entry.key && entry.item);
  addedPlaylists = unwrapPlaylistRecords(snapshot.addedPlaylists);
  userLists = Array.isArray(snapshot.lists) ? snapshot.lists : [];
  // 镜像回本地：下次启动网络慢时首帧也有内容可画
  persistLocal(FAV_PLAYLISTS_KEY, favPlaylists);
  persistLocal(LIKED_SONGS_KEY, likedSongs);
  persistLocal(ADDED_PLAYLISTS_KEY, addedPlaylists);
  libraryLoaded = true;
  // 收藏面板 / 歌单详情 / 搜索结果里的爱心，一次全刷（refreshFavMarks 内部已按需重画）
  refreshFavMarks();
}

async function loadLibrary() {
  try {
    applyLibrarySnapshot(await api("/api/library"), true);
  } catch { /* 网络没回来就先用 localStorage 那份顶着 */ }
}

let favPlaylists = readStore(FAV_PLAYLISTS_KEY).filter((entry) => entry && entry.key && entry.name);
let likedSongs = readStore(LIKED_SONGS_KEY).filter((entry) => entry && entry.key && entry.item);
/* v13 · 「我加的歌单」：从各平台分享链接加进来的歌单，整张曲目都存在服务端 */
let addedPlaylists = readStore(ADDED_PLAYLISTS_KEY).filter((entry) => entry && entry.key && entry.name);
let favAddBusy = false;

/* v58：行内 SVG 图标集（24 网格、1.6 线宽、圆头圆角，和顶栏 / 浮层同一套线条语言）。
   替代 ✕ ♪ ♫ 💬 ↓ ▶ ❐ ⤒ ⊞ ✎ ! ? 这些字形：字形在不同系统字体里大小、基线不一致，
   💬 还会随系统变成彩色 emoji。尺寸由 CSS 的 .ico（1em）决定。 */
function icoSvg(body) {
  return `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
}
const ICONS = {
  x: icoSvg('<path d="M6 6l12 12M18 6 6 18"/>'),
  play: icoSvg('<path d="M8 5.4v13.2L19 12z" fill="currentColor" stroke="none"/>'),
  plus: icoSvg('<path d="M12 5v14M5 12h14"/>'),
  next: icoSvg('<path d="M5 5.5v13l9.5-6.5z" fill="currentColor" stroke="none"/><path d="M18 5.5v13"/>'),
  top: icoSvg('<path d="M12 19.5V7M6.5 12.5 12 7l5.5 5.5M5 4.5h14"/>'),
  save: icoSvg('<rect x="4" y="4" width="16" height="16" rx="3.2"/><path d="M12 8.5v7M8.5 12h7"/>'),
  download: icoSvg('<path d="M12 4.5V15m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/>'),
  copy: icoSvg('<rect x="9" y="9" width="11" height="11" rx="2.2"/><path d="M15 9V6.2A2.2 2.2 0 0 0 12.8 4H6.2A2.2 2.2 0 0 0 4 6.2v6.6A2.2 2.2 0 0 0 6.2 15H9"/>'),
  note: icoSvg('<path d="M20 11.3a7.4 7.4 0 0 1-10.8 6.6L4.5 19.5l1.4-4.5A7.4 7.4 0 1 1 20 11.3z"/>'),
  music: icoSvg('<path d="M9 18V6.2l10-2v11.6"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="15.8" r="2.5"/>'),
  edit: icoSvg('<path d="M4.5 19.5h4L19 9l-4-4L4.5 15.5v4z"/><path d="M13.5 6.5l4 4"/>'),
  alert: icoSvg('<circle cx="12" cy="12" r="8.5"/><path d="M12 7.6v5.6M12 16.4v.2"/>'),
  help: icoSvg('<circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 1 1 3.6 2.2c-.8.4-1.2 1-1.2 1.9M12 16.5v.2"/>'),
};

function heartSvg(on) {
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${HEART_PATH}" ${
    on ? 'fill="currentColor" stroke="currentColor" stroke-width="1.2"' : 'fill="none" stroke="currentColor" stroke-width="1.8"'
  } stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
function platformKeyOf(item) { return String(item?.platform || item?.sourceKey || "").toLowerCase(); }
function platformNameOf(key) {
  const hit = PLATFORM_TABS.find((tab) => tab.key === key);
  return hit ? hit.label : String(key || "").toUpperCase();
}
function rememberSong(item) {
  if (item?.title) songCache.set(itemKey(item), item);
  return item;
}

/* ── 收藏歌单 ── */
function isFavPlaylist(key) { return Boolean(key) && favPlaylists.some((entry) => entry.key === key); }
function favRecordOf(item) {
  const key = String(item?.key || "");
  return {
    key,
    chartKey: item?.chartKey || (key.startsWith("chart:") ? key.slice(6) : ""),
    platform: String(item?.platform || ""),
    platformName: String(item?.platformName || platformNameOf(item?.platform) || ""),
    name: String(item?.name || "未命名歌单"),
    cover: String(item?.cover || ""),
    creator: String(item?.creator || ""),
    trackCount: Number(item?.trackCount) || 0,
    description: String(item?.description || ""),
    savedAt: Date.now(),
  };
}
function toggleFavPlaylist(item) {
  if (!item?.key) return false;
  if (isFavPlaylist(item.key)) {
    favPlaylists = favPlaylists.filter((entry) => entry.key !== item.key);
    writeStore(FAV_PLAYLISTS_KEY, favPlaylists);
    return false;
  }
  favPlaylists = [favRecordOf(item), ...favPlaylists].filter((entry) => entry.key && entry.name).slice(0, 300);
  writeStore(FAV_PLAYLISTS_KEY, favPlaylists);
  return true;
}
function findPlaylistByKey(key) {
  return discoverCards().find((item) => item.key === key)
    || favPlaylists.find((item) => item.key === key)
    || addedPlaylists.find((item) => item.key === key)
    || null;
}
function toggleFavPlaylistByKey(key) {
  const item = findPlaylistByKey(key);
  if (!item) return toast("这张歌单的信息丢了，重新打开一次再收藏");
  const on = toggleFavPlaylist(item);
  refreshFavMarks();
  toast(on ? `已收藏《${item.name}》` : `已取消收藏《${item.name}》`);
}

/* ── 我加的歌单：粘贴各平台歌单分享链接，整张存到本机 ── */
const MAX_ADDED_PLAYLISTS = 20;
function isAddedPlaylistKey(key) { return String(key || "").startsWith("add:"); }
function findAddedPlaylist(key) { return addedPlaylists.find((entry) => entry.key === key) || null; }
function addedRecordOf(playlist, sharedUrl) {
  const songs = (Array.isArray(playlist?.songs) ? playlist.songs : [])
    .map((song) => slimItemForStore(cleanItem(song) || {}))
    .filter((song) => song && song.title)
    .slice(0, 200);
  const platform = String(playlist?.platform || "").toLowerCase();
  const fallbackName = `${platformNameOf(platform) || "平台"}歌单`;
  // 后端各平台导入器只保证返回 {platform, name, songs}，封面从首曲借用
  const cover = String(
    playlist?.coverUrl || playlist?.cover || playlist?.picUrl || playlist?.imgurl
    || songs[0]?.coverUrl || songs[0]?.cover || ""
  );
  return {
    key: `add:${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    platform,
    platformName: platformNameOf(platform) || String(playlist?.platform || "自建"),
    name: String(playlist?.name || playlist?.title || fallbackName).trim().slice(0, 80) || fallbackName,
    cover,
    creator: String(playlist?.creator || playlist?.uname || playlist?.nickname || "").trim().slice(0, 40),
    trackCount: songs.length,
    description: String(playlist?.description || playlist?.intro || "").replace(/\s+/g, " ").trim().slice(0, 120),
    sharedUrl: String(sharedUrl || "").slice(0, 2000),
    songs,
    addedAt: Date.now(),
  };
}
function setFavAddTip(text, isError = false) {
  const tip = $("#favAddTip");
  if (!tip) return;
  tip.textContent = text;
  tip.classList.toggle("err", Boolean(isError));
}
async function addPlaylistFromLink(sharedUrl) {
  const url = String(sharedUrl || "").trim();
  if (!url) { setFavAddTip("先粘贴一条歌单分享链接", true); return null; }
  if (favAddBusy) return null;
  favAddBusy = true;
  const button = $("#favAddBtn");
  if (button) button.disabled = true;
  setFavAddTip("正在识别歌单链接…");
  try {
    const data = await api("/api/playlists/import", { method: "POST", body: JSON.stringify({ url }) });
    const source = Array.isArray(data?.playlists) && data.playlists.length ? data.playlists[0] : (data?.playlist || data);
    const record = addedRecordOf(source, url);
    if (!record.songs.length) throw new Error("这个歌单里没读到可播放的歌曲");
    addedPlaylists = [record, ...addedPlaylists.filter((entry) => entry.name !== record.name || entry.platform !== record.platform)]
      .slice(0, MAX_ADDED_PLAYLISTS);
    writeStore(ADDED_PLAYLISTS_KEY, addedPlaylists);
    favTab = "added";
    try { localStorage.setItem(FAV_TAB_KEY, favTab); } catch { /* 忽略 */ }
    setFavAddTip(`已加入《${record.name}》共 ${record.songs.length} 首${data?.warning ? `（${data.warning}）` : ""}`);
    const input = $("#favAddUrl");
    if (input) input.value = "";
    toast(`已添加《${record.name}》${record.songs.length} 首`);
    renderFavorites();
    return record;
  } catch (error) {
    setFavAddTip(`添加失败：${error?.message || "链接识别不了"}`, true);
    toast(`添加歌单失败：${error?.message || "链接识别不了"}`);
    return null;
  } finally {
    favAddBusy = false;
    if (button) button.disabled = false;
  }
}
function removeAddedPlaylist(key) {
  const entry = findAddedPlaylist(key);
  if (!entry) return;
  addedPlaylists = addedPlaylists.filter((item) => item.key !== key);
  writeStore(ADDED_PLAYLISTS_KEY, addedPlaylists);
  if (playlistDetailKey === key) { playlistDetail = null; playlistDetailKey = ""; }
  const sheet = $("#panelPlaylist");
  if (sheet) sheet.classList.add("hidden");
  // 移除后留在「我加的歌单」列表里，不要把人踢回首页
  const plaza = $("#panelPlaza");
  if (plaza) {
    plaza.classList.remove("hidden");
    activePanel = "plaza";
    renderFavorites();
  }
  refreshFavMarks();
  toast(`已移除《${entry.name}》`);
}
function renderAddedPlaylists(body) {
  if (!addedPlaylists.length) {
    body.innerHTML = `<div class="fav-empty"><span class="fav-empty-ico">${ICONS.plus}</span>
      <b>还没有自己加的歌单</b>
      <span>把网易云 / QQ音乐 / 酷狗 / 酷我 / 咪咕 的歌单分享链接粘到上面，点「添加歌单」就会存到这里</span></div>`;
    return;
  }
  body.innerHTML = `<div class="fav-grid">${
    addedPlaylists.map((entry, index) => playlistCardMarkup(entry, index, false)).join("")
  }</div>`;
}

/* ── 喜欢的音乐 ── */
function isLikedSong(key) { return Boolean(key) && likedSongs.some((entry) => entry.key === key); }
/* 存本地时把 rawInfo 里太大的一坨裁掉，但保留平台解析需要的 songmid/hash 等小字段 */
function slimItemForStore(item) {
  const raw = item?.rawInfo && typeof item.rawInfo === "object" ? item.rawInfo : null;
  let rawInfo = raw;
  if (raw) {
    try {
      if (JSON.stringify(raw).length > 2000) {
        rawInfo = {};
        ["songmid", "hash", "source", "rid", "contentId", "mid", "audio_id", "FileHash", "Audioid"].forEach((name) => {
          if (raw[name] != null) rawInfo[name] = raw[name];
        });
      }
    } catch { rawInfo = null; }
  }
  return {
    type: item.type,
    id: item.id,
    bvid: item.bvid,
    title: item.title,
    artist: item.artist,
    album: item.album,
    duration: item.duration,
    sourceKey: item.sourceKey,
    sourceName: item.sourceName,
    coverUrl: item.coverUrl,
    audioUrl: item.audioUrl,
    rawInfo,
  };
}
function toggleLikedSong(item) {
  const key = itemKey(item);
  if (!item?.title || !key) return false;
  if (isLikedSong(key)) {
    likedSongs = likedSongs.filter((entry) => entry.key !== key);
    writeStore(LIKED_SONGS_KEY, likedSongs);
    return false;
  }
  likedSongs = [{ key, item: slimItemForStore(item), savedAt: Date.now() }, ...likedSongs].slice(0, 300);
  writeStore(LIKED_SONGS_KEY, likedSongs);
  return true;
}
function toggleLikedByKey(key) {
  const item = songCache.get(key) || likedSongs.find((entry) => entry.key === key)?.item || null;
  if (!item) return toast("这首歌的信息丢了，重新打开歌单再点一次");
  const on = toggleLikedSong(item);
  refreshFavMarks();
  toast(on ? `已喜欢《${item.title}》` : `已取消喜欢《${item.title}》`);
}
async function queueLikedSong(key) {
  const entry = likedSongs.find((item) => item.key === key);
  if (!entry?.item) return toast("这首歌的信息丢了，重新收藏一次吧");
  try {
    await api("/api/queue", { method: "POST", body: JSON.stringify({ item: entry.item }) });
    toast(`已加入队列：《${entry.item.title}》`);
  } catch (error) { toast(error.message); }
}
async function queueAllLiked() {
  const items = likedSongs.map((entry) => entry.item).filter(Boolean).slice(0, 20);
  if (!items.length) return toast("喜欢的音乐还是空的");
  try {
    const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify({ items }) });
    toast(`已把 ${data?.added ?? items.length} 首喜欢的音乐加进队列`);
  } catch (error) { toast(error.message); }
}
function clearLikedSongs() {
  if (!likedSongs.length) return;
  likedSongs = [];
  writeStore(LIKED_SONGS_KEY, likedSongs);
  refreshFavMarks();
  toast("已清空喜欢的音乐");
}

/* ── 平台分类 ── */
function availablePlatforms() {
  const set = new Set();
  discoverCards().forEach((item) => {
    const key = platformKeyOf(item);
    if (key) set.add(key);
  });
  return set;
}
/* 当前这栏（歌单 / 榜单）里没有的平台，chip 自动藏起来；选中的平台没了就退回「全部」 */
function normalizePlatformFilter() {
  if (platformFilter === "all") return;
  if (!availablePlatforms().has(platformFilter)) platformFilter = "all";
}
function visibleDiscoverCards() {
  const all = discoverCards();
  if (platformFilter === "all") return all;
  return all.filter((item) => platformKeyOf(item) === platformFilter);
}
function syncPlatformChips() {
  const all = discoverCards();
  const avail = availablePlatforms();
  $$("#plFilters .pf").forEach((button) => {
    const key = button.dataset.platform;
    const count = key === "all" ? all.length : all.filter((item) => platformKeyOf(item) === key).length;
    button.hidden = key !== "all" && !avail.has(key);
    button.classList.toggle("on", key === platformFilter);
    button.setAttribute("aria-selected", key === platformFilter ? "true" : "false");
    const label = PLATFORM_TABS.find((tab) => tab.key === key)?.label || key;
    button.textContent = key === "all" ? `${label} ${count}` : `${label} ${count}`;
    button.title = key === "all" ? `看全部 ${count} 张` : `只看${label}的 ${count} 张`;
  });
}
function setPlatformFilter(key) {
  platformFilter = PLATFORM_TABS.some((tab) => tab.key === key) ? key : "all";
  renderPlaylists(true);
}

/* ── 我的收藏面板 ── */
function setFavTab(tab) {
  favTab = tab === "songs" ? "songs"
    : (tab === "added" ? "added" : (tab === "lists" ? "lists" : "playlists"));
  try { localStorage.setItem(FAV_TAB_KEY, favTab); } catch { /* 存不了就只用当前这次 */ }
  renderFavorites();
}
function renderPlazaPanel() { renderFavorites(); }
function setFavTabButton(button, active, text) {
  if (!button) return;
  button.textContent = text;
  button.classList.toggle("on", active);
  button.classList.toggle("ghost", !active);
  button.setAttribute("aria-selected", active ? "true" : "false");
}
function renderFavorites() {
  const body = $("#plazaBody");
  if (!body) return;
  setFavTabButton($("#plazaTabPls"), favTab === "playlists", `收藏歌单 ${favPlaylists.length}`);
  setFavTabButton($("#plazaTabSongs"), favTab === "songs", `喜欢的音乐 ${likedSongs.length}`);
  setFavTabButton($("#plazaTabLists"), favTab === "lists", `自建歌单 ${userLists.length}`);
  setFavTabButton($("#plazaTabAdded"), favTab === "added", `导入的歌单 ${addedPlaylists.length}`);
  const addWrap = $("#favAddWrap");
  if (addWrap) addWrap.classList.toggle("hidden", favTab !== "added");
  const sub = $("#plazaSub");
  if (sub) {
    sub.textContent = favTab === "songs"
      ? `共 ${likedSongs.length} 首 · 点 ♥ 取消喜欢`
      : (favTab === "added"
        ? `共 ${addedPlaylists.length} 张 · 从各平台分享链接加进来的`
        : (favTab === "lists"
          ? `共 ${userLists.length} 个 · 房间里所有人共用`
          : `共 ${favPlaylists.length} 张 · 点封面上的 ♥ 取消收藏`));
  }
  if (favTab === "songs") renderLikedSongs(body);
  else if (favTab === "added") renderAddedPlaylists(body);
  else if (favTab === "lists") renderUserListGrid(body);
  else renderFavPlaylists(body);
}
function renderFavPlaylists(body) {
  if (!favPlaylists.length) {
    body.innerHTML = `<div class="fav-empty"><span class="fav-empty-ico">${heartSvg(false)}</span>
      <b>还没有收藏的歌单</b>
      <span>在首页「歌单 / 排行榜」里点歌单卡右上角的 ♥，就会收进这里</span></div>`;
    return;
  }
  body.innerHTML = `<div class="fav-grid">${
    favPlaylists.map((entry, index) => playlistCardMarkup(entry, index, false)).join("")
  }</div>`;
}

/* ── 自建歌单（服务端 user_lists） ────────────────────────────────────
   房间里真正缺的是「把下次还想放的歌存起来」：队列是临时的，喜欢的音乐是
   单曲池，自建歌单才是能反复整张播的那一层。歌单 key 统一用 `user:<id>`，
   跟平台歌单（tx:pl:xxx）区分开，避免和「收藏歌单」的 key 撞车。 */
function userListKey(listId) { return `user:${listId}`; }
function isUserListKey(key) { return String(key || "").startsWith("user:"); }
function findUserList(key) {
  if (!isUserListKey(key)) return null;
  const id = String(key).slice(5);
  return userLists.find((list) => list.id === id) || null;
}

/**
 * 通用二次确认。原生 confirm() 在深色主题里是一块刺眼的白框，
 * 这里复用退出确认那套毛玻璃，风格一致；返回 Promise<boolean>。
 */
function askConfirm({ title, detail = "", okText = "确定", danger = false }) {
  return new Promise((resolve) => {
    const layer = document.createElement("div");
    layer.className = "quit-layer";
    layer.innerHTML = `
      <div class="quit-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="quit-head">
          <span class="quit-badge" aria-hidden="true">${danger ? ICONS.alert : ICONS.help}</span>
          <h3 class="quit-title">${escapeHtml(title)}</h3>
        </div>
        ${detail ? `<p class="confirm-detail">${escapeHtml(detail)}</p>` : ""}
        <div class="quit-foot">
          <button type="button" class="ghost quit-btn" data-cancel>取消</button>
          <button type="button" class="primary quit-btn quit-btn-main" data-ok>${escapeHtml(okText)}</button>
        </div>
      </div>`;
    const done = (value) => { layer.remove(); resolve(value); };
    layer.addEventListener("click", (event) => {
      if (event.target.closest("[data-cancel]")) { done(false); return; }
      if (event.target.closest("[data-ok]")) { done(true); return; }
      if (event.target === layer) done(false);   // 点遮罩也算取消
    });
    layer.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.stopPropagation(); done(false); }
    });
    document.body.appendChild(layer);
    const ok = layer.querySelector("[data-ok]");
    if (ok) ok.focus();
  });
}

/** 通用单行输入浮层（改歌单名等）。返回 Promise<string|null>，取消为 null。 */
function askInput({ title, value = "", placeholder = "", okText = "确定" }) {
  return new Promise((resolve) => {
    const layer = document.createElement("div");
    layer.className = "quit-layer";
    layer.innerHTML = `
      <div class="quit-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
        <div class="quit-head">
          <span class="quit-badge" aria-hidden="true">${ICONS.edit}</span>
          <h3 class="quit-title">${escapeHtml(title)}</h3>
        </div>
        <form class="quit-form" data-form>
          <input class="quit-input" data-input type="text" maxlength="40"
                 value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="off" spellcheck="false">
          <div class="quit-foot">
            <button type="button" class="ghost quit-btn" data-cancel>取消</button>
            <button type="submit" class="primary quit-btn quit-btn-main">${escapeHtml(okText)}</button>
          </div>
        </form>
      </div>`;
    const done = (result) => { layer.remove(); resolve(result); };
    layer.addEventListener("click", (event) => {
      if (event.target.closest("[data-cancel]") || event.target === layer) done(null);
    });
    layer.addEventListener("keydown", (event) => {
      if (event.key === "Escape") { event.stopPropagation(); done(null); }
    });
    layer.querySelector("[data-form]").addEventListener("submit", (event) => {
      event.preventDefault();
      done(layer.querySelector("[data-input]").value);
    });
    document.body.appendChild(layer);
    const input = layer.querySelector("[data-input]");
    input.focus();
    input.select();
  });
}

function renderUserListGrid(body) {
  const head = `<div class="fav-head"><span>共 ${userLists.length} 个歌单 · 房间里所有人共用，换设备也在</span></div>`;
  const createForm = `<form class="fav-add-form" id="newListForm">
      <input id="newListName" type="text" maxlength="40" autocomplete="off" spellcheck="false"
             placeholder="给新歌单起个名字，例如：地铁上听，回车创建">
      <button class="primary" type="submit">＋ 新建歌单</button>
    </form>`;
  if (!userLists.length) {
    body.innerHTML = `${head}${createForm}
      <div class="fav-empty"><span class="fav-empty-ico">${ICONS.music}</span>
        <b>还没有自建歌单</b>
        <span>起个名字回车就能建一个，之后在歌单详情里右键歌曲点「存入当前歌单」往里放</span></div>`;
    return;
  }
  const cards = userLists.map((list) => {
    const first = list.songs[0]?.item || null;
    const art = first ? coverUrlFor(first) : "";
    const count = list.songs.length;
    const caption = count
      ? (first.artist ? `${first.artist} 等 ${count} 首` : `${count} 首`)
      : "还没有歌";
    return `<article class="card pl ul-card" data-user-list="${escapeHtml(list.id)}" role="button" tabindex="0"
        title="打开《${escapeHtml(list.name)}》">
      <div class="pl-art">
        ${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy" onerror="this.remove()">` : `<span class="ul-note" aria-hidden="true">${ICONS.music}</span>`}
        <span class="pl-badge">${count} 首</span>
      </div>
      <div class="card-cap"><b>${escapeHtml(list.name)}</b><span>${escapeHtml(caption)}</span></div>
    </article>`;
  }).join("");
  body.innerHTML = `${head}${createForm}<div class="fav-grid">${cards}</div>`;
}

async function createUserList(rawName) {
  const name = String(rawName || "").trim();
  if (!name) { toast("先给歌单起个名字"); return ""; }
  try {
    const result = await api("/api/library/lists", { method: "POST", body: JSON.stringify({ name }) });
    if (result?.library) applyLibrarySnapshot(result.library, true);
    toast(`已建好《${name}》，点开就能往里加歌`);
    return result?.id || "";
  } catch (error) {
    toast(error.message);
    return "";
  }
}

/** 把歌曲加进某个自建歌单（搜索结果、歌单详情、喜欢的音乐都走这里）。
 *  silent=true 时不自己弹 toast（双击点播要合并成一条提示），返回实际新增数。 */
async function addSongsToUserList(listId, items, silent = false) {
  // 服务端按 key 去重，key 必须由客户端给（格式要和队列/喜欢里的一致，直接复用 itemKey）
  const cleaned = (Array.isArray(items) ? items : [items]).flatMap((item) => {
    const cleanedItem = cleanItem(item);
    return cleanedItem ? [{ key: itemKey(cleanedItem), item: cleanedItem }] : [];
  });
  if (!cleaned.length) { if (!silent) toast("这首歌的信息不完整，换一首试试"); return 0; }
  try {
    const result = await api(`/api/library/lists/${encodeURIComponent(listId)}/songs`, {
      method: "POST",
      body: JSON.stringify({ items: cleaned }),
    });
    if (result?.snapshot) applyLibrarySnapshot(result.snapshot, true);
    const name = (userLists.find((list) => list.id === listId) || {}).name || "歌单";
    if (result?.added) { if (!silent) toast(`已加入《${name}》${result.added > 1 ? `（${result.added} 首）` : ""}`); }
    else if (!silent) toast(`《${name}》里已经有这些歌了`);
    return result?.added || 0;
  } catch (error) {
    if (!silent) toast(error.message);
    return 0;
  }
}

async function renameUserList(listId, rawName) {
  const name = String(rawName || "").trim();
  if (!name) { toast("名字不能是空的"); return false; }
  try {
    const snapshot = await api(`/api/library/lists/${encodeURIComponent(listId)}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    applyLibrarySnapshot(snapshot, true);
    toast(`已改名《${name}》`);
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

async function deleteUserList(listId) {
  const list = userLists.find((entry) => entry.id === listId);
  const ok = await askConfirm({
    title: `删除歌单《${list?.name || ""}》？`,
    detail: list?.songs.length ? `里面的 ${list.songs.length} 首歌会一起移出，音频文件不受影响。` : "这个操作不能撤销。",
    okText: "删除歌单",
    danger: true,
  });
  if (!ok) return false;
  try {
    const snapshot = await api(`/api/library/lists/${encodeURIComponent(listId)}`, { method: "DELETE" });
    applyLibrarySnapshot(snapshot, true);
    if (playlistDetailKey === userListKey(listId)) closePanels();
    toast("歌单已删除");
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

async function removeSongFromUserList(listId, songKey) {
  try {
    const snapshot = await api(`/api/library/lists/${encodeURIComponent(listId)}/songs/${encodeURIComponent(songKey)}`, {
      method: "DELETE",
    });
    applyLibrarySnapshot(snapshot, true);
    const list = userLists.find((entry) => entry.id === listId);
    if (list) toast(`已从《${list.name}》移出`);
  } catch (error) {
    toast(error.message);
  }
}

function renderLikedSongs(body) {
  if (!likedSongs.length) {
    body.innerHTML = `<div class="fav-empty"><span class="fav-empty-ico">${heartSvg(false)}</span>
      <b>还没有喜欢的音乐</b>
      <span>在歌单详情、排行榜或搜索结果里点一下 ♥，就会收进这里</span></div>`;
    return;
  }
  const rows = likedSongs.map((entry, rank) => {
    const item = rememberSong(entry.item) || {};
    const art = coverUrlFor(item);
    const meta = [item.artist, item.sourceName].filter(Boolean).join(" · ");
    return `<div class="pd-row">
      <em class="pd-rank">${rank + 1}</em>
      <div class="pd-thumb">${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy" onerror="this.remove()">` : ICONS.music}</div>
      <div class="pd-meta"><b>${escapeHtml(item.title || "未知曲目")}</b><span>${escapeHtml(meta)}</span></div>
      <button class="pd-fav on" type="button" data-fav-song="${escapeHtml(entry.key)}" title="取消喜欢" aria-label="取消喜欢">${heartSvg(true)}</button>
      <button class="pd-add" type="button" data-add-liked="${escapeHtml(entry.key)}">＋ 点这首</button>
    </div>`;
  }).join("");
  body.innerHTML = `<div class="fav-head"><span>共 ${likedSongs.length} 首 · 只保存在这台电脑</span>
    <div class="fav-acts">
      <button class="pd-add" type="button" data-liked-all="1">全部加入队列</button>
      <button class="pd-add ghost" type="button" data-liked-clear="1">清空</button>
    </div></div>
    <div class="pl-detail">${rows}</div>`;
}
/* 收藏变了之后，把所有画着爱心的地方重画一遍 */
function refreshFavMarks() {
  renderPlaylists(true);
  if (playlistDetail) renderPlaylistDetail();
  if (activePanel === "plaza") renderFavorites();
  if (searchResults.length) renderSearchResults(searchResults, "");
}

/* ---------- v10 · 发现音乐（整块右栏全给歌单；歌单广场 + 官方排行榜两个分段） ---------- */
let lastPlaylistKey = "";
let communityData = null;
let communityCards = [];
let communityImportBusy = false;
// 首屏歌单是否已经拉过一轮（成功或最终失败）：「还没拉」和「拉过但为空」要显示不同占位
let playlistsLoaded = false;

let playlistLoadRetries = 0;
let playlistLoadRetryTimer = 0;
async function loadPlaylists(force = false) {
  clearTimeout(playlistLoadRetryTimer);
  try {
    communityData = await api(`/api/community/playlists${force ? "?refresh=1" : ""}`);
    if (Number.isFinite(communityData?.batch)) communityBatch = communityData.batch;
    playlistLoadRetries = 0;
  } catch {
    // 首屏偶发网络抖动（刚开机、代理还没起好）静默重试两次，别让主页停在
    // 「歌单暂时没读到」等用户手动点重试。手动「换一批」失败则直接展示空态。
    if (!force && playlistLoadRetries < 2) {
      playlistLoadRetries += 1;
      playlistLoadRetryTimer = setTimeout(() => { void loadPlaylists(false); }, 900 * playlistLoadRetries);
      return;
    }
    playlistLoadRetries = 0;
    communityData = null;
  }
  playlistsLoaded = true;
  communityCards = Array.isArray(communityData?.playlists) ? communityData.playlists : [];
  lastPlaylistKey = "";              // 换一批后即使 key 相同也要重绘
  renderPlaylists(true);
}

async function loadChartPlaylists(force = false) {
  if (chartLoaded && !force) { renderPlaylists(true); return; }
  try {
    const data = await api("/api/chart/playlists");
    const rows = (Array.isArray(data?.playlists) ? data.playlists : []).map((item) => ({
      key: `chart:${item.key}`,
      chartKey: item.key,
      platform: item.platform,
      platformName: item.platformName || item.platform,
      category: item.category || "hot",
      name: item.name,
      cover: item.cover || item.songs?.[0]?.coverUrl || "",
      creator: "官方榜单",
      trackCount: item.count || item.songs?.length || 0,
      playCount: 0,
      description: (Array.isArray(item.titles) ? item.titles : []).slice(0, 3).join(" · "),
    }));
    // v15：榜单一下子多了五十多个，某一两个抓挂了不该在首页占一张空卡
    const filled = rows.filter((item) => item.trackCount > 0);
    chartCards = filled.length ? filled : rows;
    chartLoaded = true;
  } catch { chartCards = []; }
  renderPlaylists(true);
}

function formatCount(value) {
  const n = Number(value) || 0;
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(1).replace(/\.0$/, "")} 亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1).replace(/\.0$/, "")} 万`;
  return String(n);
}

/* v10：全部歌单都铺进右栏网格，多到一屏放不下就滚轮往下滚 */
function discoverCards() {
  // local 分段不是歌单卡，交给 renderLocalGrid 排版
  if (discoverTab === "local") return [];
  return discoverTab === "chart" ? chartCards : communityCards;
}
function setDiscoverTab(tab) {
  discoverTab = tab === "chart" ? "chart" : tab === "local" ? "local" : "plaza";
  $$("#discoverTabs button").forEach((button) => {
    const on = button.dataset.discover === discoverTab;
    button.classList.toggle("on", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
  });
  // 本地歌曲没有「平台」概念，「换一批」也没有意义：这两个控件在本地分段藏起来
  const isLocal = discoverTab === "local";
  $("#plFilters")?.classList.toggle("hidden", isLocal);
  $("#btnRefreshPlaza")?.classList.toggle("hidden", isLocal);
  if (isLocal) { void loadLocalSongs(); renderLocalGrid(true); return; }
  if (discoverTab === "chart" && !chartLoaded) void loadChartPlaylists();
  else renderPlaylists(true);
}

function playlistCardMarkup(item, index, chartStyle = false) {
  const fallback = PLAYLIST_ARTS[index % PLAYLIST_ARTS.length];
  const art = proxiedCover(item.cover) || fallback;
  const fav = isFavPlaylist(item.key);
  const platformLabel = item.platformName || platformNameOf(item.platform) || "";
  // v15 · 按用户要求彻底去掉封面左上角的平台角标（.pl-badge）：卡片上只留
  // 歌单名 + 作者/数量/播放量，平台信息靠上方筛选 chips 与排行榜分组标题体现。
  // 右下角的「导入队列」圆键改成悬停才浮现，避免盖住封面。
  const sub = [item.creator, item.trackCount ? `${item.trackCount} 首` : "", item.playCount ? formatCount(item.playCount) : ""]
    .filter(Boolean).join(" · ") || (chartStyle ? "官方榜单" : "用户自制歌单");
  const badge = "";
  const desc = String(item.description || "").trim();
  const heartBtn = `<button class="pl-fav${fav ? " on" : ""}" type="button" data-fav-playlist="${escapeHtml(item.key)}" title="${fav ? "取消收藏" : "收藏这张歌单"}" aria-label="${fav ? "取消收藏" : "收藏这张歌单"}">${heartSvg(fav)}</button>`;
  // r68：播放三角换成圆角三角形（描边圆角 + 居中），比旧尖角三角更像标准播放键
  const importBtn = `<button class="pl-import" type="button" data-import-community="${escapeHtml(item.key)}" title="导入队列" aria-label="导入队列"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8.6 5.6 19 12 8.6 18.4z" fill="currentColor" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/></svg></button>`;
  const img = `<img src="${escapeHtml(art)}" alt="" loading="lazy" decoding="async" onerror="this.src='${fallback}';this.onerror=null">`;
  if (chartStyle) {
    // CeruMusic 式：封面铺满、文字压在封面左下角
    return `<div class="card pl chart-ov" data-community="${escapeHtml(item.key)}" role="button" tabindex="0">
      <div class="pl-art">${img}${heartBtn}${importBtn}
        <div class="ov-cap"><b>${escapeHtml(item.name)}</b><span>${escapeHtml(sub)}</span></div>
      </div>
    </div>`;
  }
  return `<div class="card pl" data-community="${escapeHtml(item.key)}" role="button" tabindex="0">
    <div class="pl-art">${img}${badge}${heartBtn}${importBtn}</div>
    <div class="card-cap"><b>${escapeHtml(item.name)}</b><span>${escapeHtml(sub)}</span>${desc ? `<div class="pl-desc">${escapeHtml(desc)}</div>` : ""}</div>
  </div>`;
}

/* 排行榜按平台分组的「热门榜单」网格（CeruMusic 首页那种做法） */
function chartGridMarkup(list) {
  const groups = [];
  list.forEach((item) => {
    const key = platformKeyOf(item) || "other";
    let group = groups.find((entry) => entry.key === key);
    if (!group) {
      group = { key, name: item.platformName || platformNameOf(key), items: [] };
      groups.push(group);
    }
    group.items.push(item);
  });
  return groups.map((group) => `<div class="chart-sec"><b>${escapeHtml(group.name)}</b><em>${group.items.length} 个榜单</em></div>${
    group.items.map((item, index) => playlistCardMarkup(item, index, true)).join("")
  }`).join("");
}

function renderPlaylists(force = false) {
  if (discoverTab === "local") { renderLocalGrid(); return; }
  normalizePlatformFilter();
  const shown = visibleDiscoverCards();
  const key = `${discoverTab}|${platformFilter}|${shown.map((item) => item.key).join(",")}`;
  if (!force && key === lastPlaylistKey) return;
  lastPlaylistKey = key;
  const cards = $("#cards");
  const chartStyle = discoverTab === "chart";
  cards.classList.toggle("is-chart", chartStyle);
  cards.classList.remove("is-local");
  localGridKey = "";   // 离开本地分段后 #cards 换了内容，下次回来必须整块重绘
  syncPlatformChips();
  if (!shown.length) {
    const allEmpty = !discoverCards().length;
    // 首帧 renderState 会先画一次歌单区，这时 /api/community/playlists 还没回来：
    // 显示「正在读取…」而不是「歌单暂时没读到」，避免开首页时闪一下错误态。
    if (allEmpty && (chartStyle ? !chartLoaded : !playlistsLoaded)) {
      cards.innerHTML = `<div class="card pl empty-card" aria-busy="true">
        <div class="card-cap"><b>${chartStyle ? "正在读取排行榜…" : "正在读取歌单…"}</b><span>马上就好</span></div></div>`;
      $("#queueMeta").textContent = chartStyle ? "官方榜单正在加载" : "歌单正在加载";
      return;
    }
    cards.innerHTML = `<div class="card pl empty-card" data-empty="1" role="button" tabindex="0">
      <div class="card-cap"><b>${allEmpty
        ? (chartStyle ? "排行榜还没抓到" : "歌单暂时没读到")
        : `${platformNameOf(platformFilter)} 这个平台没有${chartStyle ? "榜单" : "歌单"}`}</b>
        <span>${allEmpty ? "点这里重试，或直接搜索点歌" : "点这里看全部平台"}</span></div></div>`;
    $("#queueMeta").textContent = allEmpty
      ? (chartStyle ? "各平台官方榜单 · 一键导入队列" : "各平台用户自制歌单 · 一键导入队列")
      : "换个平台，或点「全部」";
    return;
  }
  cards.innerHTML = chartStyle
    ? chartGridMarkup(shown)
    : shown.map((item, index) => playlistCardMarkup(item, index, false)).join("");
  const filterName = platformFilter === "all" ? "" : `${platformNameOf(platformFilter)} · `;
  if (chartStyle) {
    // v15：榜单从 10 个扩到五十多个（热歌 / 新歌 / 飙升 / 欧美 / 日韩 / 电音 / 说唱 / 国风…），
    // 文案不再写死「热歌 / 新歌 / 排行榜」，改成按实际分类统计。
    const cats = new Map();
    shown.forEach((item) => {
      const name = CHART_CATEGORY_LABELS[item.category] || "榜单";
      cats.set(name, (cats.get(name) || 0) + 1);
    });
    const catText = [...cats.entries()].map(([name, count]) => `${name} ${count}`).join(" / ");
    const platformCount = new Set(shown.map((item) => platformKeyOf(item)).filter(Boolean)).size;
    $("#queueMeta").textContent = `${filterName}${shown.length} 个官方榜单 · ${platformCount} 个平台 · ${catText} · 点封面 ♥ 收藏`;
  } else {
    const platforms = (communityData?.platforms || []).filter((item) => item.count > 0);
    $("#queueMeta").textContent = platforms.length && platformFilter === "all"
      ? `${platforms.map((item) => `${item.name} ${item.count}`).join(" · ")} · 共 ${shown.length} 张用户自制歌单 · 滚轮向下浏览`
      : `${filterName}共 ${shown.length} 张用户自制歌单 · 点封面 ♥ 收藏`;
  }
}

/* 导入一张平台歌单：按需拉详情拿完整曲目，然后批量进队列 */
async function importCommunityPlaylist(key, silent = false) {
  if (communityImportBusy) return 0;
  communityImportBusy = true;
  try {
    // 我加的歌单：曲目就在本机，不用请求
    const local = isAddedPlaylistKey(key) ? findAddedPlaylist(key) : null;
    if (local) {
      const items = (local.songs || []).map((song) => cleanItem(song)).filter(Boolean).slice(0, 20);
      if (!items.length) { if (!silent) toast("这张歌单里还没读到歌"); return 0; }
      const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify({ items }) });
      const count = data.added ?? items.length;
      if (!silent) toast(`已把《${local.name}》导入 ${count} 首到队列`);
      return count;
    }
    // 自建歌单：曲目在内存快照里，同样不需要请求
    const userList = findUserList(key);
    if (userList) {
      const items = userList.songs.map((entry) => cleanItem(entry.item)).filter(Boolean).slice(0, 20);
      if (!items.length) { if (!silent) toast("这个歌单还是空的，先去搜索里加几首"); return 0; }
      const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify({ items }) });
      const count = data.added ?? items.length;
      if (!silent) toast(`已把《${userList.name}》导入 ${count} 首到队列`);
      return count;
    }
    const isChart = String(key).startsWith("chart:");
    const listed = discoverCards().find((item) => item.key === key || `chart:${item.key}` === key) || null;
    const detail = isChart
      ? await api(`/api/chart/playlist/${encodeURIComponent(String(key).slice(6))}`)
      : await api(`/api/community/playlist/${encodeURIComponent(key)}`);
    if (!detail) throw new Error("找不到这张歌单");
    const songs = Array.isArray(detail?.songs) ? detail.songs : [];
    if (!songs.length) {
      if (!silent) toast("这张歌单暂时读不到曲目，换一张试试");
      return 0;
    }
    const items = songs.map((song) => cleanItem(song)).filter(Boolean).slice(0, 20);
    if (!items.length) {
      if (!silent) toast("歌单里的曲目信息不完整");
      return 0;
    }
    const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify({ items }) });
    const count = data.added ?? items.length;
    if (!silent) toast(`已把《${detail?.name || listed?.name || "歌单"}》导入 ${count} 首到队列`);
    return count;
  } catch (error) {
    if (!silent) toast(error.message);
    return 0;
  } finally { communityImportBusy = false; }
}

/* ---------- v8 · 歌单广场浮层 → v12 起改成「我的收藏」（见上方 renderFavorites） ---------- */

/* ---------- v8 · 歌单详情浮层（点开某张社区歌单看曲目） ---------- */
let playlistDetail = null;
let playlistDetailKey = "";
async function openPlaylistDetail(key) {
  playlistDetailKey = key;
  playlistDetail = null;
  // 自建歌单：曲目就在内存里（服务端快照同步下来的），点开即时显示不用请求
  const userList = findUserList(key);
  if (userList) {
    openPanel("playlist");
    playlistDetail = {
      key,
      name: userList.name,
      songs: userList.songs.map((entry) => entry.item),
    };
    renderPlaylistDetail();
    return;
  }
  // 自己加的歌单：曲目已经在服务端，直接渲染，不用再请求
  const added = isAddedPlaylistKey(key) ? findAddedPlaylist(key) : null;
  if (added) {
    openPanel("playlist");
    $("#plTitle").textContent = added.name || "歌单详情";
    playlistDetail = { ...added };
    renderPlaylistDetail();
    return;
  }
  const isChart = String(key).startsWith("chart:");
  const listed = discoverCards().find((item) => item.key === key)
    || favPlaylists.find((item) => item.key === key)
    || null;
  openPanel("playlist");
  $("#plTitle").textContent = listed?.name || "歌单详情";
  $("#plSub").textContent = "正在读取曲目…";
  $("#plBody").innerHTML = '<div class="empty">正在读取曲目…</div>';
  syncPlaylistFavButton();
  try {
    const detail = isChart
      ? await api(`/api/chart/playlist/${encodeURIComponent(String(key).slice(6))}`)
      : await api(`/api/community/playlist/${encodeURIComponent(key)}`);
    if (playlistDetailKey !== key) return;
    playlistDetail = detail ? { key, ...listed, ...detail } : null;
  } catch (error) {
    if (playlistDetailKey !== key) return;
    playlistDetail = listed ? { key, ...listed } : null;
    $("#plSub").textContent = error?.message || "读不到这张歌单";
    $("#plBody").innerHTML = '<div class="empty">这张歌单暂时读不到曲目，换一张试试。</div>';
    $("#plImportAll").disabled = true;
    syncPlaylistFavButton();
    return;
  }
  renderPlaylistDetail();
}

/* 歌单详情标题栏那颗「收藏歌单」键的状态 */
function syncPlaylistFavButton() {
  const button = $("#plFav");
  if (!button) return;
  const key = playlistDetail?.key || playlistDetailKey || "";
  const isUserList = isUserListKey(key);
  const on = isFavPlaylist(key);
  // 自建歌单不给自己「收藏自己」的按钮，换成重命名 / 删除
  button.classList.toggle("hidden", isUserList);
  button.disabled = !key;
  button.classList.toggle("on", on);
  button.textContent = on ? "♥ 已收藏" : "♡ 收藏歌单";
  button.title = on ? "取消收藏这张歌单" : "收藏这张歌单";
  const removeBtn = $("#plRemoveAdded");
  if (removeBtn) removeBtn.classList.toggle("hidden", !isAddedPlaylistKey(key));
  const renameBtn = $("#plRename");
  if (renameBtn) renameBtn.classList.toggle("hidden", !isUserList);
  const deleteBtn = $("#plDelete");
  if (deleteBtn) deleteBtn.classList.toggle("hidden", !isUserList);
}

function renderPlaylistDetail() {
  const detail = playlistDetail;
  const name = detail?.name || "歌单详情";
  $("#plTitle").textContent = name;
  const songs = Array.isArray(detail?.songs) ? detail.songs : [];
  const isUserList = isUserListKey(detail?.key || playlistDetailKey || "");
  const meta = isUserList
    ? `${songs.length} 首 · 房间里所有人共用`
    : [detail?.platformName, detail?.creator, songs.length ? `${songs.length} 首` : ""].filter(Boolean).join(" · ");
  $("#plSub").textContent = meta || "用户自制歌单";
  $("#plImportAll").disabled = !songs.length;
  syncPlaylistFavButton();
  if (!songs.length) {
    $("#plBody").innerHTML = isUserList
      ? '<div class="empty">这个歌单还是空的。<br>双击歌单里的歌曲即可点播；要往自建歌单放歌，在歌单详情里右键歌曲点「存入当前歌单」。</div>'
      : '<div class="empty">这张歌单暂时读不到曲目，换一张试试。</div>';
    return;
  }
  $("#plBody").innerHTML = `<div class="pl-detail">${songs.map((song, rank) => {
    const item = rememberSong(cleanItem(song));
    const title = item?.title || song?.title || song?.name || "未知曲目";
    const artist = item?.artist || song?.artist || song?.singer || "";
    const art = coverUrlFor(item || song);
    const key = item ? itemKey(item) : "";
    const liked = isLikedSong(key);
    return `<div class="pd-row${isUserList ? " is-userlist" : ""}" data-detail-rank="${rank}" data-song-key="${escapeHtml(key)}">
      <em class="pd-rank">${rank + 1}</em>
      <div class="pd-thumb">${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy" onerror="this.remove()">` : ICONS.music}</div>
      <div class="pd-meta"><b>${escapeHtml(title)}</b><span>${escapeHtml(artist)}</span></div>
      ${isUserList && key ? `<button class="pd-fav pd-remove" type="button" data-remove-song="${escapeHtml(key)}" title="从这个歌单移出" aria-label="从这个歌单移出">${ICONS.x}</button>` : ""}
      ${key ? `<button class="pd-fav${liked ? " on" : ""}" type="button" data-fav-song="${escapeHtml(key)}" title="${liked ? "取消喜欢" : "喜欢这首歌"}" aria-label="${liked ? "取消喜欢" : "喜欢这首歌"}">${heartSvg(liked)}</button>` : "<span></span>"}
      <button class="pd-add" type="button" data-add-detail="${rank}">＋ 点这首</button>
    </div>`;
  }).join("")}</div>`;
}

let lastSettingsSignature = "";
function renderSettings() {
  // SSE 每次推送都会调 renderState → renderSettings，但设置项大多没变。
  // 先把要写的值拼成签名，完全一致时整块跳过，避免高频重复写 20+ 个 DOM。
  const sig = JSON.stringify([
    state?.roomName, state?.sourceName, state?.sourceRevision, state?.lanUrls?.[0],
    state?.playMode, state?.volume, state?.allowRepeatOne, state?.downloadEnabled,
    state?.downloadDir, isHost, role, themePaper, desktopLyricsVisible, windowTopmost,
    state?.aiBlessing?.enabled, state?.aiBlessing?.style, state?.aiBlessing?.configured,
  ]);
  if (sig === lastSettingsSignature) return;
  lastSettingsSignature = sig;
  $("#setRoom").textContent = state?.roomName || "—";
  $("#setSource").textContent = state?.sourceName || (state?.sourceRevision ? "共享音源已就绪" : "尚未导入");
  $("#setLan").textContent = state?.lanUrls?.[0] || location.origin;
  renderPlayMode();
  renderVolume();
  $("#setLyrics").checked = desktopLyricsVisible;
  $("#setTopmost").checked = windowTopmost;
  $("#setTheme").checked = themePaper;
  $("#setDownload").checked = state?.downloadEnabled !== false;
  $("#setDownload").disabled = !(isHost || role === "admin");
  $("#setDownloadDir").textContent = state?.downloadDir || "—";
  $("#setDownloadDir").title = state?.downloadDir || "";
  renderFluxStyleSettings();
  renderTransStyleSettings();
  renderLyricOffset();
  renderQuality();
  renderBlessingSettings();
}

/* ---------- AI 寄语设置（v32） ---------- */
function renderBlessingSettings() {
  const info = state?.aiBlessing || {};
  const canEdit = Boolean(isHost || role === "admin");
  const toggle = $("#setBlessingEnabled");
  if (toggle) { toggle.checked = Boolean(info.enabled); toggle.disabled = !canEdit; }
  const status = $("#blessingStatus");
  if (status) {
    status.textContent = !info.configured ? "需先填 Key" : (info.enabled ? "已开启" : "未开启");
    status.classList.toggle("on", Boolean(info.enabled && info.configured));
  }
  const style = String(info.style || "random");
  $$("#setBlessingStyle button").forEach((button) => {
    button.classList.toggle("on", button.dataset.style === style);
    button.disabled = !canEdit;
  });
  const keyInput = $("#setDeepseekKey");
  if (keyInput && canEdit) keyInput.placeholder = info.configured ? "已保存（留空不改）" : "sk-…";
  // 自定义字体状态
  const fontStatus = $("#blessingFontStatus");
  if (fontStatus) {
    fontStatus.textContent = info.fontUrl ? "已用自定义字体" : "默认「鸿雷小纸条青春体」";
    fontStatus.classList.toggle("on", Boolean(info.fontUrl));
  }
  const pick = $("#btnBlessingFontPick");
  const reset = $("#btnBlessingFontReset");
  if (pick) pick.disabled = !canEdit;
  if (reset) reset.disabled = !canEdit || !info.fontUrl;
}

/** 动态注入自定义寄语字体：房间所有端共用，fontUrl 由服务端下发 */
let blessingFontLoaded = "";
function applyBlessingFont(fontUrl) {
  const url = String(fontUrl || "");
  if (url === blessingFontLoaded) return;
  blessingFontLoaded = url;
  let styleEl = document.getElementById("blessing-font-face");
  if (!url) {
    if (styleEl) styleEl.remove();
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "blessing-font-face";
    document.head.appendChild(styleEl);
  }
  // format 必须和实际格式对上：写死 truetype 会让 otf/woff 被 Chromium 跳过，换了字体没反应
  const ext = (url.split("?")[0].split(".").pop() || "ttf").toLowerCase();
  const format = { ttf: "truetype", otf: "opentype", woff: "woff", woff2: "woff2" }[ext] || "truetype";
  styleEl.textContent = '@font-face{font-family:"YiqiHandCustom";src:url("' + url + '") format("' + format + '");font-display:swap}'
    + '.blessing{font-family:"YiqiHandCustom","YiqiHand","KaiTi","STKaiti",serif}';
}

async function saveBlessingSettings(patch) {
  try {
    const data = await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(patch) });
    if (data?.state) renderState(data.state);
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

$("#setBlessingEnabled")?.addEventListener("change", (event) => {
  void saveBlessingSettings({ aiBlessingEnabled: event.target.checked });
});
$$("#setBlessingStyle button").forEach((button) => {
  button.onclick = () => { void saveBlessingSettings({ aiBlessingStyle: button.dataset.style }); };
});
$("#btnBlessingKeySave")?.addEventListener("click", async () => {
  const key = String($("#setDeepseekKey")?.value || "").trim();
  if (!key) { toast("先填 DeepSeek API Key"); return; }
  const ok = await saveBlessingSettings({ deepseekApiKey: key, aiBlessingEnabled: true });
  if (ok) {
    $("#setDeepseekKey").value = "";
    toast("Key 已保存到本机服务端");
  }
});
$("#btnBlessingRegen")?.addEventListener("click", async () => {
  const button = $("#btnBlessingRegen");
  if (!button || button.disabled) return;
  button.disabled = true;
  const label = button.textContent;
  button.textContent = "生成中…";
  try {
    const data = await api("/api/admin/ai-blessing/regenerate", { method: "POST", body: "{}" });
    if (data?.state) renderState(data.state);
    toast(data?.ok ? "已重新生成" : "没生成出来，检查一下 Key 和网络");
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
    button.textContent = label;
  }
});

/* 自定义寄语字体：选本机 ttf/otf/woff → 二进制上传到服务端，房间所有端共用 */
$("#btnBlessingFontPick")?.addEventListener("click", () => {
  $("#setBlessingFontFile")?.click();
});
$("#setBlessingFontFile")?.addEventListener("change", async (event) => {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  const ext = (file.name.split(".").pop() || "").toLowerCase();
  if (!["ttf", "otf", "woff", "woff2"].includes(ext)) { toast("只支持 .ttf / .otf / .woff / .woff2 字体"); return; }
  if (file.size > 20 * 1024 * 1024) { toast("字体文件最大 20MB"); return; }
  const button = $("#btnBlessingFontPick");
  if (button) { button.disabled = true; button.textContent = "上传中…"; }
  try {
    const data = await api("/api/admin/blessing-font", {
      method: "POST",
      headers: { "x-file-name": encodeURIComponent(file.name), "content-type": "application/octet-stream" },
      body: file,
    });
    if (data?.state) renderState(data.state);
    toast("寄语字体已更新，房间所有端共用");
  } catch (error) {
    toast(error.message || "字体上传失败");
  } finally {
    if (button) { button.disabled = false; button.textContent = "上传自定义字体"; }
  }
});
$("#btnBlessingFontReset")?.addEventListener("click", async () => {
  const button = $("#btnBlessingFontReset");
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    const data = await api("/api/admin/blessing-font", { method: "DELETE" });
    if (data?.state) renderState(data.state);
    toast("已恢复默认字体");
  } catch (error) {
    toast(error.message || "恢复默认失败");
  } finally {
    button.disabled = false;
  }
});

/* ── 播放模式 ────────────────────────────────────────────────────────
   四种模式是房间级状态（服务端 play_mode），主机和手机看到的是同一份。
   图标全部用同一条 24×24 网格画，切换时只换 path，不做尺寸动画，避免抖动。 */
const PLAY_MODE_META = {
  order: {
    label: "顺序播放",
    hint: "按点歌先后往下放，队列空了就停下（开了随机热门则接着播热门）",
    icon: '<path d="M4 7h13M4 12h13M4 17h9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  },
  repeat: {
    label: "列表循环",
    hint: "播完一轮把本轮播过的歌重新排回队列，从头再来",
    icon: '<path d="M4 9.5A5 5 0 0 1 9 4.5h9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.6 2.2 18.4 4.5l-2.8 2.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 14.5a5 5 0 0 1-5 5H6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M8.4 21.8 5.6 19.5l2.8-2.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  },
  "repeat-one": {
    label: "单曲循环",
    hint: "一直重播当前这首，直到手动切歌",
    icon: '<path d="M4 9.5A5 5 0 0 1 9 4.5h9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M15.6 2.2 18.4 4.5l-2.8 2.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><path d="M20 14.5a5 5 0 0 1-5 5H6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M8.4 21.8 5.6 19.5l2.8-2.3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="12" y="14.4" text-anchor="middle" font-size="7.4" font-weight="700" fill="currentColor" stroke="none">1</text>',
  },
  shuffle: {
    label: "随机播放",
    hint: "从队列里随机挑一首，置顶的歌仍然优先",
    icon: '<path d="M4 6.5h3.2l9.2 11h3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 17.5h3.2l2.7-3.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M17 3.9l3 2.6-3 2.6M17 14l3 2.6-3 2.6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  },
};
const PLAY_MODE_CYCLE = ["order", "repeat", "repeat-one", "shuffle"];

function currentPlayMode() {
  const mode = String(state?.playMode || "order");
  return PLAY_MODE_META[mode] ? mode : "order";
}

function renderPlayMode() {
  if (!$("#btnMode")) return;
  const mode = currentPlayMode();
  const meta = PLAY_MODE_META[mode];
  const button = $("#btnMode");
  button.title = `播放模式：${meta.label}（点一下换一种）`;
  button.dataset.mode = mode;
  button.classList.toggle("on", mode !== "order");
  const icon = $("#modeIcon");
  if (icon) icon.innerHTML = meta.icon;
  $$("#setPlayMode button").forEach((item) => {
    item.classList.toggle("on", item.dataset.mode === mode);
  });
  const note = $("#setPlayModeNote");
  if (note) note.textContent = `${meta.label}：${meta.hint}。`;
}

async function setPlayModeRemote(mode) {
  if (!PLAY_MODE_META[mode]) return;
  try {
    const result = await api("/api/playback/mode", { method: "POST", body: JSON.stringify({ mode }) });
    if (state) state.playMode = result?.playMode || mode;
    renderPlayMode();
    toast(`播放模式：${PLAY_MODE_META[mode].label}`);
  } catch (error) {
    toast(error.message);
  }
}

function cyclePlayMode() {
  const index = PLAY_MODE_CYCLE.indexOf(currentPlayMode());
  void setPlayModeRemote(PLAY_MODE_CYCLE[(index + 1) % PLAY_MODE_CYCLE.length]);
}

/* ── 音量 ────────────────────────────────────────────────────────────
   房间级状态 0-100，作用于「正在出声的那台机器」。
   主机自己拖的时候先改 audio.volume 再上报（不等回包），
   并用 volumeHold 挡住 SSE 把滑块顶回旧值 —— 跟进度条拖动同一套思路。 */
let volumeHoldUntil = 0;
let volumePushTimer = 0;

function currentVolume() {
  const value = Number(state?.volume);
  return Number.isFinite(value) ? Math.min(100, Math.max(0, Math.round(value))) : 80;
}

function paintVolume(value) {
  const level = Math.min(100, Math.max(0, Math.round(Number(value) || 0)));
  const range = $("#volRange");
  if (range) {
    if (document.activeElement !== range) range.value = String(level);
    range.style.setProperty("--fill", `${level}%`);
  }
  const label = $("#volValue");
  if (label) label.textContent = String(level);
  const slider = $("#setVolume");
  if (slider) {
    if (document.activeElement !== slider) slider.value = String(level);
    slider.style.setProperty("--fill", `${level}%`);
  }
  const text = $("#setVolumeText");
  if (text) text.textContent = `${level}%`;
  const button = $("#btnVolume");
  if (button) {
    button.title = `音量 ${level}%（滚轮可直接调）`;
    button.classList.toggle("muted", level === 0);
  }
  const wave = $("#volWave");
  if (wave) wave.style.opacity = level === 0 ? "0" : "1";
}

function renderVolume() {
  if (Date.now() < volumeHoldUntil) return;
  paintVolume(currentVolume());
}

/** 主机本地先落地，再防抖上报；拖动过程中最多每 120ms 发一次。 */
function queueVolumePush(rawValue) {
  const level = Math.min(100, Math.max(0, Math.round(Number(rawValue) || 0)));
  volumeHoldUntil = Date.now() + 1_200;
  if (state) state.volume = level;
  paintVolume(level);
  if (isHost) {
    audio.volume = level / 100;
    audio.muted = level === 0;
  }
  clearTimeout(volumePushTimer);
  volumePushTimer = setTimeout(() => {
    api("/api/playback/volume", { method: "POST", body: JSON.stringify({ volume: level }) })
      .catch((error) => toast(error.message));
  }, 120);
}

function toggleVolumePop(force) {
  const pop = $("#volPop");
  const button = $("#btnVolume");
  if (!pop) return;
  const open = typeof force === "boolean" ? force : pop.classList.contains("hidden");
  pop.classList.toggle("hidden", !open);
  if (button) button.setAttribute("aria-expanded", open ? "true" : "false");
  if (open) {
    paintVolume(currentVolume());
    const range = $("#volRange");
    if (range) range.focus({ preventScroll: true });
  }
}

/** 歌词外观：把当前档位画到分段控件、开关、下拉与取色器上 */
function renderFluxStyleSettings() {
  $$("#setLyricSize button").forEach((button) => {
    button.classList.toggle("on", button.dataset.size === fluxStyle.size);
  });
  // r71：底栏回到单行，只留「弹性滚动」一个开关（行距/位置/放大/模糊/隐藏已唱在单行底栏里
  // 没有意义，已从设置面板撤掉；存档里的旧字段由 normalizeFluxStyle 继续兜着）
  const springInput = $("#setLyricSpring");
  if (springInput) springInput.checked = Boolean(fluxStyle.spring);
  const fontSelect = $("#setLyricFont");
  if (fontSelect) fontSelect.value = fluxStyle.font;
  const colorInput = $("#setLyricColor");
  if (colorInput) {
    const fallback = themePaper ? { r: 38, g: 38, b: 34 } : { r: 255, g: 255, b: 255 };
    const next = fluxStyle.color || rgbToHex(fallback);
    // 只在真的变了才改：拖取色器时每帧都会触发 input 事件，
    // 无条件回写会把正在拖的那个手柄拽回去。
    if (colorInput.value !== next) colorInput.value = next;
  }
  const colorText = $("#setLyricColorText");
  if (colorText) colorText.textContent = fluxStyle.color ? fluxStyle.color : "跟随主题";
  // 自定义字体那一行：名字 + 清除按钮的可用状态
  const nameNode = $("#setLyricFontName");
  const clearBtn = $("#btnLyricFontClear");
  if (nameNode) {
    const hasCustom = Boolean(fluxCustomFont && fluxCustomFont.ok !== false);
    nameNode.textContent = hasCustom
      ? (fluxStyle.font === "custom" ? `正在使用：${fluxCustomFont.name}` : `已加载：${fluxCustomFont.name}`)
      : "未加载";
    nameNode.classList.toggle("on", hasCustom && fluxStyle.font === "custom");
  }
  if (clearBtn) clearBtn.disabled = !(fluxCustomFont && fluxCustomFont.ok !== false);
}

/** 翻译外观（v25）：画到「歌词翻译」页的控件上，跟流光那套完全独立 */
function renderTransStyleSettings() {
  $$("#setTransSize button").forEach((button) => {
    button.classList.toggle("on", button.dataset.tsize === transStyle.size);
  });
  $$("#setTransTrack button").forEach((button) => {
    button.classList.toggle("on", button.dataset.ttrack === transStyle.track);
  });
  $$("#setTransGlow button").forEach((button) => {
    button.classList.toggle("on", button.dataset.tglow === transStyle.glow);
  });
  const fontSelect = $("#setTransFont");
  if (fontSelect) fontSelect.value = transStyle.font;
  const colorInput = $("#setTransColor");
  if (colorInput) {
    const fallback = themePaper ? { r: 38, g: 38, b: 34 } : { r: 255, g: 255, b: 255 };
    const next = transStyle.color || rgbToHex(fallback);
    if (colorInput.value !== next) colorInput.value = next;
  }
  const colorText = $("#setTransColorText");
  if (colorText) colorText.textContent = transStyle.color ? transStyle.color : "跟随主题";
  // 翻译自己的自定义字体：文件名 + 清除按钮可用状态
  const nameNode = $("#setTransFontName");
  const clearBtn = $("#btnTransFontClear");
  const hasCustom = Boolean(transCustomFont && transCustomFont.ok !== false);
  if (nameNode) {
    nameNode.textContent = hasCustom
      ? (transStyle.font === "custom" ? `正在使用：${transCustomFont.name}` : `已加载：${transCustomFont.name}`)
      : "未加载";
    nameNode.classList.toggle("on", hasCustom && transStyle.font === "custom");
  }
  if (clearBtn) clearBtn.disabled = !hasCustom;
}

/** 拖动取色器时只更新那行文字，不碰其它控件（重绘整块面板同样会卡） */
function renderFluxColorLabel(hex) {
  const colorText = $("#setLyricColorText");
  if (colorText) colorText.textContent = hex ? hex : "跟随主题";
}

/** 音质分段控件的选中态与说明文字 */
function renderQuality() {
  const base = baseQuality();
  const now = activeQuality();
  // 访客改音质影响不到播放主机那台机器的声音，索性只读
  const editable = isHost || role === "admin";
  $$("#setQuality button").forEach((button) => {
    const on = migrateQualityKey(button.dataset.quality) === base;
    button.classList.toggle("on", on);
    button.setAttribute("aria-pressed", on ? "true" : "false");
    button.disabled = !editable;
  });
  const note = $("#setQualityNote");
  if (!note) return;
  if (!editable) {
    note.textContent = "音质由播放主机决定，这里只显示当前档位";
  } else if (qualityStepBack > 0 && now !== base) {
    note.textContent = `网络卡顿，这一首临时用 ${qualityLabel(now)}，播放下一首自动回到 ${qualityLabel(base)}`;
  } else if (base === "master") {
    note.textContent = "默认超清母带，网络卡顿时自动往下退一档；音源没有的档位会自动跳过";
  } else if (canDowngradeQuality()) {
    note.textContent = `已固定在 ${qualityLabel(base)}，卡顿时会继续往下退一档；音源没有的档位会自动跳过`;
  } else {
    note.textContent = `已固定在 ${qualityLabel(base)}，这是最低档，卡顿时只会重新获取一次播放地址`;
  }
}

/** 切换档位：本地立刻生效（播放主机要马上用它解析下一首），同时存进房间设置 */
async function setQuality(next) {
  if (!QUALITY_STEPS.includes(next)) return;
  localQuality = next;
  localStorage.setItem("yiqi-cinema-quality", next);
  qualityStepBack = 0;
  renderQuality();
  // 播放主机（role 是 user）走 host 专用接口；管理员身份则直接改房间设置
  try {
    if (isHost) await api("/api/playback/quality", { method: "POST", body: JSON.stringify({ quality: next }) });
    else if (role === "admin") await api("/api/admin/settings", { method: "PUT", body: JSON.stringify({ playbackQuality: next }) });
    else throw new Error("只有播放主机可以调节音质");
    toast(`音质已设为 ${qualityLabel(next)}，下一首开始生效`);
  } catch (error) {
    toast(error.message || "音质切换失败");
  }
}

/* ---------- v18 · 歌曲下载 ----------
   音源实际能拿到哪几档，只有问了服务端才知道（各家版权不一样）。
   面板只显示「真的有」的档位，没有的档位不出现；每档右侧给文件大小。 */
let downloadItem = null;
let downloadToken = 0;
let downloadBusy = false;

function canDownload() {
  return Boolean(isHost || role === "admin");
}

function downloadEnabledNow() {
  return state?.downloadEnabled !== false;
}

function closeDownloadPanel() {
  $("#panelDownload").classList.add("hidden");
  downloadToken += 1;      // 让还在路上的探测结果作废
  downloadItem = null;
}

function renderDownloadHead(item, subText) {
  $("#dlTitle").textContent = "下载";
  const cover = coverUrlFor(item);
  $("#dlCover").innerHTML = cover
    ? `<img src="${escapeHtml(cover)}" alt="" onerror="this.remove()">`
    : ICONS.music;
  $("#dlSongTitle").textContent = item?.title || "—";
  $("#dlSongMeta").textContent = subText || [item?.artist, item?.sourceName].filter(Boolean).join(" · ") || "—";
  $("#dlDir").textContent = `下载到 ${state?.downloadDir || "系统下载文件夹"}`;
  $("#dlDir").title = state?.downloadDir || "";
}

/** 档位卡：中文名 + 英文代号 + 右侧文件大小（仿 LX Music 的竖排卡） */
function qualityCardMarkup(entry) {
  return `<button class="q-card" type="button" data-dl-quality="${escapeHtml(entry.quality)}">
    <div class="q-main"><b>${escapeHtml(entry.label)}</b><i>${escapeHtml(entry.code)}</i></div>
    <span class="q-size">${escapeHtml(entry.sizeText || "")}</span>
    <span class="q-bar"></span>
  </button>`;
}

async function openDownloadPanel(item) {
  if (!item) return;
  if (!canDownload()) return toast("只有播放主机可以下载歌曲");
  if (!downloadEnabledNow()) return toast("管理员已关闭歌曲下载");
  closePanels();
  $("#panelSettings").classList.add("hidden");
  downloadToken += 1;
  const token = downloadToken;
  downloadItem = item;
  renderDownloadHead(item, "正在问音源哪些档位能下…");
  $("#dlQualities").innerHTML = '<div class="empty">正在读取可用音质…</div>';
  $("#panelDownload").classList.remove("hidden");
  const list = $("#dlQualities");
  try {
    const data = await api("/api/song/qualities", { method: "POST", body: JSON.stringify({ item }) });
    if (token !== downloadToken) return;
    if (data?.downloadDir && state) state.downloadDir = data.downloadDir;
    const list2 = Array.isArray(data?.qualities) ? data.qualities : [];
    renderDownloadHead(item, list2.length
      ? `${item.artist || "未知歌手"} · ${list2.length} 档可下`
      : `${item.artist || "未知歌手"} · 音源没有可下载的档位`);
    if (!list2.length) {
      list.innerHTML = '<div class="q-empty">这个音源暂时没有可下载的档位。<br>可能是版权限制，或者音源脚本不支持这首歌。</div>';
      return;
    }
    list.innerHTML = list2.map(qualityCardMarkup).join("");
    // 把「当前播放档位」那张卡先点亮（音源没有这一档就点亮能拿到的最好那档），
    // 让用户一眼看到自己现在听的是什么质量
    const want = activeQuality();
    const marked = list.querySelector(`.q-card[data-dl-quality="${want}"]`) || list.querySelector(".q-card");
    marked?.classList.add("on");
  } catch (error) {
    if (token !== downloadToken) return;
    list.innerHTML = `<div class="q-empty">读取失败：${escapeHtml(error.message || "未知错误")}</div>`;
  }
}

async function downloadSong(quality, card) {
  if (downloadBusy || !downloadItem) return;
  const entry = { quality };
  downloadBusy = true;
  const buttons = $$("#dlQualities .q-card");
  buttons.forEach((button) => button.classList.add("busy"));
  const bar = card?.querySelector(".q-bar");
  if (bar) bar.style.transform = "scaleX(.55)";
  // 只保留一张高亮卡：点谁就是谁
  buttons.forEach((button) => button.classList.remove("on"));
  card?.classList.add("on");
  try {
    const data = await api("/api/song/download", {
      method: "POST",
      body: JSON.stringify({ item: downloadItem, quality }),
    });
    if (bar) bar.style.transform = "scaleX(1)";
    toast(`已下载《${downloadItem.title}》 · ${data.sizeText} → ${data.fileName}`);
    toast(`已存到 ${data.downloadDir}`);
  } catch (error) {
    if (bar) bar.style.transform = "scaleX(0)";
    card?.classList.remove("on");
    toast(error.message || "下载失败");
  } finally {
    downloadBusy = false;
    buttons.forEach((button) => button.classList.remove("busy"));
  }
  return entry;
}

/** 改下载目录：桌面版弹原生选文件夹，浏览器版只能手填 */
async function pickDownloadDir() {
  const current = state?.downloadDir || "";
  const api2 = window.electronAPI;
  if (api2?.pickDownloadDir) {
    const picked = await api2.pickDownloadDir(current);
    if (!picked || picked.canceled || !picked.dir) return;
    return saveDownloadSettings({ dir: picked.dir });
  }
  const typed = window.prompt("下载位置（留空 = 系统下载文件夹）", current);
  if (typed === null) return;
  return saveDownloadSettings({ dir: typed.trim() });
}

async function saveDownloadSettings(payload) {
  try {
    const data = await api("/api/download/settings", { method: "POST", body: JSON.stringify(payload) });
    if (state) {
      state.downloadDir = data.downloadDir;
      state.downloadEnabled = data.downloadEnabled;
    }
    renderSettings();
    if (downloadItem) renderDownloadHead(downloadItem);
    toast("下载设置已更新");
  } catch (error) {
    toast(error.message || "下载设置更新失败");
  }
}

async function openDownloadDir() {
  const dir = state?.downloadDir || "";
  const api2 = window.electronAPI;
  if (api2?.openDownloadDir) {
    const result = await api2.openDownloadDir(dir);
    if (result && result.ok === false) toast(result.error || "打不开这个文件夹");
    return;
  }
  toast(dir ? `下载目录：${dir}` : "下载目录：系统下载文件夹");
}

function renderQueueList() {
  const queue = state?.queue || [];
  // 拖动过程中别重建 DOM：SSE 每来一帧就把正在拖的行抽走，手会「掉」。
  // v32：按下就冻结（不再等超过阈值才 active），避免按下瞬间被 SSE 抽走。
  if (queueDragState) return;
  const key = queue.map((item) => `${item.queueId}:${itemKey(item)}:${item.pinned}:${item.note || ""}`).join("|");
  if (key === lastQueueListKey) return;
  lastQueueListKey = key;
  $("#queueTitle").textContent = `房间队列 · ${queue.length} 首`;
  $("#queueSub").textContent = state?.allowEnqueue ? "所有人都可以点歌" : "仅管理员可以点歌";
  const clearButton = $("#btnClearQueue");
  if (clearButton) {
    clearButton.classList.toggle("hidden", !(isHost || role === "admin"));
    clearButton.disabled = !queue.length;
  }
  if (!queue.length) {
    $("#queueList").innerHTML = '<div class="empty">队列还是空的，去「搜索」点一首歌吧</div>';
    return;
  }
  const canReorder = isHost || role === "admin";
  // 超长队列一次渲染上百行 DOM + 封面会拖慢低配机，先出首屏 80 行。
  const visibleQueue = queue.length > 80 ? queue.slice(0, 80) : queue;
  const sigs = visibleQueue.map((item) => `${item.queueId}:${itemKey(item)}:${item.pinned}:${item.note || ""}`);
  const list = $("#queueList");
  // v54：只有顺序变化、行内容一致时才原位重排；内容或集合变化仍整表渲染。
  if (reorderQueueRowsInPlace(list, sigs)) return;
  list.innerHTML = visibleQueue.map((item, index) => {
    const art = coverUrlFor(item);
    // v58：主机/管理员的行可聚焦，Enter / 空格 等同双击「移到队首」（键盘可达，不只能拖）
    const rowA11y = canReorder
      ? ` role="button" tabindex="0" aria-label="移到队首：${escapeHtml(item.title || "")}"`
      : "";
    return `<div class="queue-row${canReorder ? " is-draggable" : ""}" data-queue-row="${escapeHtml(String(item.queueId))}" data-row-key="${escapeHtml(sigs[index])}"${rowA11y}>
      <div class="r-thumb">${art ? `<img src="${escapeHtml(art)}" alt="" onerror="this.remove()">` : ICONS.music}</div>
      <div class="r-main"><b>${escapeHtml(item.title)}</b><span>${escapeHtml(item.artist || "未知歌手")} · ${escapeHtml(item.requesterName || "点播")}</span>${item.note ? `<span class="r-note">${ICONS.note} ${escapeHtml(item.note)}</span>` : ""}</div>
      <span class="r-src">${escapeHtml(item.sourceName || item.sourceKey || "音乐")}</span>
      <button class="list-btn ghost" data-download-queue="${escapeHtml(String(item.queueId))}">下载</button>
      <button class="list-btn ghost" data-remove-queue="${escapeHtml(String(item.queueId))}">移除</button>
    </div>`;
  }).join("") + (queue.length > visibleQueue.length
    ? `<div class="queue-more">还有 ${queue.length - visibleQueue.length} 首未显示（队列已完整保存）</div>`
    : "");
}

/* ── 队列拖拽排序（仅管理员 / 播放主机） ───────────────────────────
   没用 HTML5 的 draggable：在 Electron 里拖拽会同时触发文件拖放，
   行会被当成「往窗口里拖文件」。改成 pointer 事件自己算，
   拖动时直接重排 DOM，松手再把新顺序整体提交。 */
let queueDragState = null;
let queueDragTicks = 0; // v32：调试用——拖行位置的实际重算次数，验证 rAF 节流

/** v32：提交「完整」队列顺序。
 *  旧实现只提交 DOM 里可见的 80 行，服务端会把没提交的尾部全挪到最后——
 *  队列一超过 80 首，拖一次末尾顺序就乱了。这里把未显示的尾行按原顺序接回去。 */
function commitQueueOrder() {
  const list = $("#queueList");
  if (!list) return;
  const visible = $$("#queueList .queue-row")
    .map((row) => Number(row.dataset.queueRow))
    .filter((id) => Number.isInteger(id));
  if (visible.length < 2) return;
  const seen = new Set(visible);
  const tail = (state?.queue || [])
    .map((row) => Number(row.queueId))
    .filter((id) => Number.isInteger(id) && !seen.has(id));
  const ids = visible.concat(tail);
  void (async () => {
    try {
      const data = await api("/api/queue/order", { method: "PUT", body: JSON.stringify({ ids }) });
      if (data?.state) renderState(data.state);
    } catch (error) {
      toast(error.message || "调整顺序失败");
      // 失败就把服务端顺序拿回来，别让界面和实际队列不一致
      lastQueueListKey = "";
      renderQueueList();
    }
  })();
}

/* ── FLIP：让被占位符挤开的行从旧位置滑到新位置 ─────────────────────
   先把所有行的「当前视觉位置」读齐 → 清掉上一轮过渡 → 改 DOM →
   读齐新位置 → 统一写反向上移量 → 下一帧加过渡类归零。
   连续快速跨槽位移动时，起点取上一轮动画的当前实际位置，不会跳变。 */
let queueShiftTimer = 0;
const QUEUE_SHIFT_MS = 200;
function flipQueueRows(rows, mutate) {
  if (!rows.length) { mutate(); return; }
  const before = rows.map((row) => row.getBoundingClientRect().top);
  rows.forEach((row) => {
    row.classList.remove("is-shifting");
    row.style.transform = "";
  });
  mutate();
  const after = rows.map((row) => row.getBoundingClientRect().top);
  const moved = [];
  rows.forEach((row, index) => {
    const delta = before[index] - after[index];
    if (Math.abs(delta) < 0.5) return;
    row.style.transform = `translate3d(0, ${delta}px, 0)`;
    moved.push(row);
  });
  if (!moved.length) return;
  void $("#queueList").offsetHeight; // 批量读齐后一次 reflow，让起始位移生效
  moved.forEach((row) => {
    row.classList.add("is-shifting");
    row.style.transform = "";
  });
  clearTimeout(queueShiftTimer);
  queueShiftTimer = setTimeout(() => rows.forEach((row) => row.classList.remove("is-shifting")), QUEUE_SHIFT_MS + 40);
}

/** v54：同一批行且内容签名一致时，只用 FLIP 调整顺序，避免整表 innerHTML
 *  重建冲掉按压高亮与正在进行的过渡；内容或集合变化返回 false 交给调用方重建。 */
function reorderQueueRowsInPlace(list, wantSigs) {
  if (!list) return false;
  const rows = $$("#queueList .queue-row");
  if (rows.length !== wantSigs.length) return false;
  if (rows.some((row) => row.dataset.rowKey == null)) return false;
  const byKey = new Map(rows.map((row) => [row.dataset.rowKey, row]));
  if (wantSigs.some((sig) => !byKey.has(sig))) return false;
  let changed = false;
  for (let i = 0; i < wantSigs.length; i += 1) {
    if (rows[i].dataset.rowKey !== wantSigs[i]) { changed = true; break; }
  }
  if (!changed) return true;
  flipQueueRows(rows, () => {
    wantSigs.forEach((sig) => list.appendChild(byKey.get(sig)));
    const more = list.querySelector(".queue-more");
    if (more) list.appendChild(more);
  });
  return true;
}

/** 占位符当前处在第几个槽位（只看非拖动行，0-based） */
function queuePhSlot(list, placeholder) {
  let slot = 0;
  for (const child of list.children) {
    if (child === placeholder) return slot;
    if (child.classList?.contains("queue-row") && !child.classList.contains("is-dragging")) slot += 1;
  }
  return slot;
}

function queueDragTick() {
  const drag = queueDragState;
  drag.raf = 0;
  if (!drag?.active) return;
  queueDragTicks += 1;
  const dy = drag.lastY - drag.startY;
  // 拖行用 transform 跟随指针（fixed 基准已在激活时锁定），比改 top 少一次 layout
  drag.row.style.transform = `translate3d(0, ${dy}px, 0)`;

  const list = $("#queueList");
  const rows = $$("#queueList .queue-row:not(.is-dragging)");
  if (!rows.length) return;
  // 用等高行直接推算目标槽位——不做 elementsFromPoint / 逐行命中测试，
  // 这是老实现每帧卡顿的主因。真实顺序在松手时以 DOM 为准，推算偏一格也能自愈。
  const height = drag.rowHeight || 58;
  const target = Math.max(0, Math.min(rows.length, drag.fromSlot + Math.round(dy / height)));
  if (target === queuePhSlot(list, drag.placeholder)) return;
  flipQueueRows(rows, () => {
    if (target >= rows.length) rows[rows.length - 1].after(drag.placeholder);
    else rows[target].before(drag.placeholder);
  });
}

function bindQueueDrag() {
  const list = $("#queueList");
  if (!list || list.dataset.dragBound === "1") return;
  list.dataset.dragBound = "1";

  list.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const row = event.target.closest(".queue-row.is-draggable");
    if (!row) return;
    if (event.target.closest("button")) return; // 下载/移除按钮不触发拖动
    const rect = row.getBoundingClientRect();
    queueDragState = {
      row, pointerId: event.pointerId, active: false,
      startX: event.clientX, startY: event.clientY,
      lastY: event.clientY, raf: 0,
      rowHeight: rect.height,
      fromSlot: queuePhSlot(list, row),
      placeholder: null, grabOffset: event.clientY - rect.top,
    };
    // 不在按下就 capture：否则会吞掉单击/双击（点歌、右键菜单）。超过阈值再抓。
  });

  list.addEventListener("pointermove", (event) => {
    const drag = queueDragState;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastY = event.clientY;
    if (!drag.active) {
      if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) return;
      // 激活：把拖行脱离文档流（fixed 锁在抓取位置），原位放等高占位符
      const rect = drag.row.getBoundingClientRect();
      const ph = document.createElement("div");
      ph.className = "queue-drop-ph";
      ph.style.height = `${rect.height}px`;
      drag.row.before(ph);
      drag.placeholder = ph;
      drag.row.style.width = `${rect.width}px`;
      drag.row.style.left = `${rect.left}px`;
      drag.row.style.top = `${rect.top}px`;
      drag.row.classList.remove("is-shifting");
      drag.row.style.transform = "";
      drag.row.classList.add("is-dragging");
      document.body.classList.add("is-queue-dragging");
      drag.active = true;
      try { list.setPointerCapture(event.pointerId); } catch {}
    }
    // rAF 节流：一帧最多算一次位置，pointermove 高频触发也不卡
    if (!drag.raf) drag.raf = requestAnimationFrame(queueDragTick);
  });

  const finish = (event) => {
    const drag = queueDragState;
    if (!drag || (event?.pointerId != null && drag.pointerId !== event.pointerId)) return;
    if (drag.raf) cancelAnimationFrame(drag.raf);
    queueDragState = null;
    try { list.releasePointerCapture(drag.pointerId); } catch {}
    if (!drag.active) return; // 只是单击/双击，交给 click / dblclick 处理
    document.body.classList.remove("is-queue-dragging");
    const { row, placeholder } = drag;
    // 松手前记下拖行的视觉位置，替换回文档流后从该位置滑入目标槽位
    const visuallyAt = row.getBoundingClientRect().top;
    row.classList.remove("is-dragging", "is-shifting");
    row.style.width = row.style.left = row.style.top = row.style.transform = "";
    if (placeholder?.parentNode) placeholder.replaceWith(row);
    const landedAt = row.getBoundingClientRect().top;
    const dropDelta = visuallyAt - landedAt;
    if (Math.abs(dropDelta) >= 0.5) {
      row.style.transform = `translate3d(0, ${dropDelta}px, 0)`;
      void list.offsetHeight;
      row.classList.add("is-shifting");
      row.style.transform = "";
      setTimeout(() => row.classList.remove("is-shifting"), QUEUE_SHIFT_MS + 40);
    }
    commitQueueOrder();
  };
  list.addEventListener("pointerup", finish);
  list.addEventListener("pointercancel", finish);
  list.addEventListener("lostpointercapture", finish);
}

/* ---------- 本地歌曲（主机「音乐下载目录」） ----------
   这里原来是「排行榜与音源」：面板里只有榜单缓存统计，一行都点不了。
   现在整块换成下载目录里的音频清单 —— 已经下到本机的歌，点一下就能点播/入队，
   不用再去平台搜一遍。数据来自 /api/local-folder（服务端只给播放主机/管理员）。 */
let localSongs = [];
let localLoaded = false;
let localLoading = false;
let localDir = "";
let localNotice = "";
let localPanelKey = "";
let localGridKey = "";

async function loadLocalSongs(force = false) {
  if (localLoading) return;
  if (localLoaded && !force) { refreshLocalViews(); return; }
  localLoading = true;
  try {
    const data = await api("/api/local-folder");
    localDir = String(data?.dir || "");
    localNotice = data?.exists === false ? `下载目录还不存在：${localDir}` : "";
    localSongs = (Array.isArray(data?.songs) ? data.songs : [])
      .map((song) => rememberSong(cleanItem(song)))
      .filter(Boolean);
  } catch (error) {
    localSongs = [];
    localNotice = error.message;
  } finally {
    localLoading = false;
    localLoaded = true;
    refreshLocalViews(true);
  }
}

function localRowMarkup(item, index) {
  const key = itemKey(item);
  const liked = isLikedSong(key);
  const folder = item.album && item.album !== "本地目录" ? item.album : "";
  return `<div class="local-row" data-local-index="${index}">
    <span class="loc-idx">${index + 1}</span>
    <div class="loc-meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml([item.artist, folder].filter(Boolean).join(" · "))}</span></div>
    <div class="loc-acts">
      <button class="rs-fav${liked ? " on" : ""}" type="button" data-fav-song="${escapeHtml(key)}" title="${liked ? "取消喜欢" : "喜欢这首歌"}" aria-label="${liked ? "取消喜欢" : "喜欢这首歌"}">${heartSvg(liked)}</button>
      <button class="loc-add" type="button" data-local-add="${index}">＋ 点歌</button>
    </div>
  </div>`;
}

function localListMarkup() {
  if (localLoading && !localLoaded) return '<div class="empty-state">正在读下载目录…</div>';
  if (!localSongs.length) {
    return `<div class="empty-state">${escapeHtml(localNotice || "下载目录里还没有音频文件")}
      <br><span>在搜索里点「↓」下载，或在设置里改「下载目录」</span></div>`;
  }
  return localSongs.map(localRowMarkup).join("");
}

function renderLocalPanel(force = false) {
  // renderState 每次状态推送都会调到这里。列表可能上百行，无脑重写 innerHTML
  // 会把滚动位置也一起打回顶部、还会让正在点的按钮被换掉 —— 内容没变就不重绘。
  const key = `${localSongs.length}|${localSongs[0]?.id || ""}|${likedSongs.length}|${likedSongs[0]?.key || ""}|${localDir}`;
  if (!force && key === localPanelKey) return;
  localPanelKey = key;
  const head = `<div class="set-group">
      <div class="set-label">下载目录</div>
      <div class="set-row"><span>位置</span><b class="mono">${escapeHtml(localDir || "—")}</b></div>
      <div class="set-row"><span>歌曲数</span><b>${localSongs.length} 首</b></div>
      <div class="set-row"><span>操作</span><b><button class="loc-refresh" type="button" data-refresh-local="1">重新扫描</button></b></div>
    </div>`;
  $("#chartBody").innerHTML = `${head}<div class="local-list">${localListMarkup()}</div>`;
}

function renderLocalGrid(force = false) {
  const cards = $("#cards");
  const key = `${localSongs.length}|${localSongs[0]?.id || ""}|${likedSongs.length}|${likedSongs[0]?.key || ""}|${localDir}`;
  const fresh = force || key !== localGridKey;
  localGridKey = key;
  cards.classList.remove("is-chart");
  // 平时是「歌单卡片网格」，本地歌曲要的是整行列表，靠这个类切成块级布局
  cards.classList.add("is-local");
  if (fresh) cards.innerHTML = `<div class="local-list wide">${localListMarkup()}</div>`;
  $("#queueMeta").textContent = localSongs.length
    ? `${localSongs.length} 首本地歌曲 · ${localDir}`
    : "本地歌曲：把歌下载到主机，或从「我的收藏」里导入本地音乐";
}

function refreshLocalViews(force = false) {
  if (!$("#panelChart").classList.contains("hidden")) renderLocalPanel(force);
  if (discoverTab === "local") renderLocalGrid(force);
}

async function queueLocalSong(button) {
  const item = localSongs[Number(button?.dataset?.localAdd)];
  if (!item) return toast("这首歌的信息丢了");
  button.disabled = true;
  try {
    await api("/api/queue", { method: "POST", body: JSON.stringify({ item }) });
    toast(`已加入队列：《${item.title}》`);
  } catch (error) {
    toast(error.message);
  } finally {
    button.disabled = false;
  }
}

function renderChart() {
  // 面板已改成「本地歌曲」：没读过目录就先出骨架，读完 refreshLocalViews 会回填
  if (!localLoaded) {
    $("#chartBody").innerHTML = '<div class="empty-state">正在读下载目录…</div>';
    void loadLocalSongs();
    return;
  }
  renderLocalPanel();
}

/* ---------- 底部滚动歌词（照搬网页端 np-lyric 轨道实现） ---------- */
// 行高/可视高度以 CSS 实测为准（--dock-h 88px、.lyric-row 30px），
// 写死常量会和样式表脱节：偏移每行差几像素，唱到后面当前句就整条滚出可视区，
// 只剩两行暗色旧词挂在那儿（v14 修的就是这个）。
const LYRIC_ROW_H = 30;      // 兜底值，正常用实测
const LYRICS_VIEW_H = 88;    // 兜底值，正常用实测
const lyricTrack = { key: "", track: null, rowEls: [], lines: null, active: -1, fallback: "" };
/* 换句容差：本机播放时 audio.currentTime 就是权威时间轴，容差只用来吃掉
   源时间戳的几十毫秒抖动。以前是 0.15 秒，快歌里等于「词提前跳到下一句」，
   看起来就是歌词跑在光前面。rAF 循环和 1Hz 巡检必须用同一个值，
   否则两边算出的当前句不一致，会来回重绘。 */
const LYRIC_LINE_TOLERANCE = 0.06;

function lyricMetrics() {
  const view = $("#lyricsView");
  const row = lyricTrack.rowEls[0];
  const rowH = row ? Math.round(row.getBoundingClientRect().height) : 0;
  const viewH = view ? Math.round(view.clientHeight) : 0;
  return {
    rowH: rowH > 0 ? rowH : LYRIC_ROW_H,
    viewH: viewH > 0 ? viewH : LYRICS_VIEW_H,
  };
}

/** r70 · 旧版轨道（回退歌词 / 无歌词版式 / 占位微光）的挂载点。
 *  #lyricsView 里现在是「#amllStage + #lyricsFallback」两层：AMLL 接管时只隐藏
 *  fallback，绝不能再往 #lyricsView 上 replaceChildren / innerHTML —— 那会把舞台
 *  一起删掉。旧 HTML 缓存里没有 #lyricsFallback 时退回 #lyricsView。 */
function lyricFallbackHost() {
  return $("#lyricsFallback") || $("#lyricsView");
}

function lyricTrackReset() {
  lyricTrack.key = "";
  lyricTrack.track = null;
  lyricTrack.rowEls = [];
  lyricTrack.lines = null;
  lyricTrack.active = -1;
  lyricTrack.fallback = "";
  // 旧轨道的行马上要被 replaceChildren 掉，字节点引用必须一起作废，
  // 否则 rAF 会继续给已经脱离文档的节点写 --g（白烧 CPU）。
  fluxActive = null;
}

function lyricTrackBuild(key) {
  lyricTrack.key = key;
  lyricTrack.active = -1;
  const view = $("#lyricsView");
  if (!view) return;
  amllDeactivate();       // 回退轨道出场：摘掉 AMLL 舞台（调试预览 / 引擎失败兜底走这里）
  setNoSongView(false);   // 回到歌词轨道，恢复底栏上下渐隐
  // 显示用的行表就是原始歌词行（署名行按它们自己的节奏走，见 lyrics.js 的 CREDIT_DWELL）
  lyricTrack.lines = lyricLines;
  const track = document.createElement("div");
  track.className = "lyrics-track";
  track.id = "lyricsTrack";
  lyricTrack.rowEls = lyricTrack.lines.map((line, index) => {
    const row = document.createElement("div");
    row.className = "lyric-row";
    row.dataset.index = String(index);
    // 先铺纯文本。逐字流光的三层字节点只在「这一句成为当前句」时才建，
    // 否则整首歌几十行 × 每字 3 个节点，DOM 会白胖一倍还不一定用得上。
    row.innerHTML = `<span class="lyric-line${line.credit ? " is-credit" : ""}">${escapeHtml(line.text) || "&nbsp;"}</span>`;
    track.appendChild(row);
    return row;
  });
  lyricTrack.track = track;
  lyricFallbackHost().replaceChildren(track);
}

/* ---------- 逐字流光 ---------- */

// 每个字一个 [start, end)：words 有逐字时间轴就直接用，
// 没有就按行时长均分（lyrics.js 的 estimateWords 已经补过伪 words，这里只是兜底）。
function charTimeline(line) {
  const text = String((line && line.text) || "");
  if (!text) return [];
  const lineStart = Number(line.time) || 0;
  const lineEnd = Number(line.end) > lineStart ? Number(line.end) : lineStart + 4;
  const words = Array.isArray(line.words) ? line.words : [];

  // 先按 words 把能对上的字填进时间表，剩下的再统一补。
  // 旧版对「words 覆盖不到的字」一律给 start=end=lineEnd —— 这些字要等到整句唱完
  // 才亮、亮一帧就没了，用户看到的就是「吞字」（尤其标点、空格、和词表没对齐的尾巴）。
  const spans = new Array(text.length).fill(null);

  if (words.length) {
    let cursor = 0;
    for (const word of words) {
      const seg = String((word && word.text) || "");
      if (!seg) continue;
      const at = text.indexOf(seg, cursor);
      if (at < 0) continue;
      const ws = Number.isFinite(Number(word.start)) ? Number(word.start) : lineStart;
      const rawEnd = Number(word.end);
      const we = Number.isFinite(rawEnd) && rawEnd > ws ? rawEnd : ws + 0.2;
      const per = (we - ws) / Math.max(1, seg.length);
      for (let i = 0; i < seg.length; i += 1) {
        spans[at + i] = { start: ws + i * per, end: ws + (i + 1) * per };
      }
      cursor = at + seg.length;
    }
  }

  // 未覆盖的连续片段：夹在「前一个已知字的结束」和「后一个已知字的开始」之间均分，
  // 保证每个字都有正的时长，唱到哪亮到哪，不会跳字也不会等到句尾才闪。
  for (let i = 0; i < text.length; i += 1) {
    if (spans[i]) continue;
    let j = i;
    while (j < text.length && !spans[j]) j += 1;
    const prevEnd = i > 0 ? spans[i - 1].end : lineStart;
    const nextStart = j < text.length ? spans[j].start : lineEnd;
    const span = nextStart > prevEnd ? nextStart - prevEnd : (lineEnd - lineStart) / Math.max(1, text.length);
    const per = Math.max(0.05, span / (j - i));
    for (let k = i; k < j; k += 1) {
      spans[k] = { start: prevEnd + (k - i) * per, end: prevEnd + (k - i + 1) * per };
    }
    i = j - 1;
  }

  return spans.map((s, idx) => ({ ch: text[idx], start: s.start, end: s.end }));
}

/** 把一个 <span class="lyric-line"> 换成逐字三层结构，返回字节点表。 */
function buildFluxLine(el, line) {
  const timeline = charTimeline(line);
  const wrap = document.createElement("span");
  wrap.className = "lyric-chars";
  const nodes = [];
  const frag = document.createDocumentFragment();
  for (const item of timeline) {
    const ch = document.createElement("span");
    ch.className = "lyric-ch";
    if (item.ch === " ") ch.dataset.space = "1";
    const body = document.createElement("b");
    const glow = document.createElement("em");
    const haze = document.createElement("s");
    body.textContent = item.ch;
    glow.textContent = item.ch;
    haze.textContent = item.ch;
    ch.append(body, glow, haze);
    frag.appendChild(ch);
    // phase 给每个字一个固定的相位差；index 给署名行做整行点亮的错峰
    nodes.push({ el: ch, start: item.start, end: item.end, phase: nodes.length * 0.55, index: nodes.length });
  }
  wrap.appendChild(frag);   // 之前漏了这一句：字节点全在游离的 fragment 里，一个都没进 DOM
  el.replaceChildren(wrap);
  // v23：底栏不再自带译文（.lyric-tr 已撤）——译文统一走右缘翻译竖轨，
  // 整个窗口只暴露这一处翻译，避免同一句译文出现两遍。
  el.classList.add("is-flux");
  // 只在 b 里的那份是原始文本，把纯文本存到 dataset 上给 fitFluxLine 用。
  // 不能读 wrap.textContent：每个字有 b/em/s 三份，textContent 会是三倍长，
  // 量出来的自然宽度也跟着翻三倍，长句会被缩得过小。
  el.dataset.fluxText = timeline.map((item) => item.ch).join("");
  // 底栏切到「单行占满」版式：类挂在 .lyrics-view 上，而不是用 CSS :has()。
  // 逐帧写几十个变量时，:has() 会让浏览器每帧重算祖先链选择器匹配，
  // 那是播放掉帧的主因之一；一个类名只在切句时改一次，成本为零。
  el.closest(".lyrics-view")?.classList.add("is-fluxing");
  fitFluxLine(el);
  return nodes;
}

/**
 * 逐字结构不能沿用 .lyric-line 的 ellipsis —— 那个 overflow:hidden 会连辉光一起
 * 裁成方块（见 cinema.css 里 .lyric-ch 那段注释）。所以「一行占满歌词栏」改由算字号
 * 承担：算出这句的自然宽高，再按「宽、高都不超出」等比换算出真正要写的 px 值，
 * 落到 --flux-size。窗口尺寸一变就重算（resize 里调本函数）。
 *
 * 关键：自然宽高**不能**靠把元素撑到 100px 再去量。
 * 那句 setProperty + 读 scrollWidth 会强制一次全量布局——90 个 span × 100px 大字的
 * 布局，实测单次 8~42ms。换句时来这么一下，正好落在歌词跳行的瞬间，
 * 用户看到的就是「卡一下、字整句蹦出来」。
 * 改成用 canvas 的 measureText 量同一套 font（含 letter-spacing），纯算数、不碰 DOM。
 */
const FLUX_PROBE = 100;   // 探针字号：所有比例都按这个基准换算
const fluxMetrics = { ctx: null, font: "", spacing: null };

function fluxTextWidth(text, css, spacingEm) {
  if (!fluxMetrics.ctx) {
    const canvas = document.createElement("canvas");
    fluxMetrics.ctx = canvas.getContext("2d");
    if (!fluxMetrics.ctx) return 0;
  }
  const ctx = fluxMetrics.ctx;
  const font = `${css.fontStyle} ${css.fontWeight} ${FLUX_PROBE}px ${css.fontFamily}`;
  if (fluxMetrics.font !== font) { ctx.font = font; fluxMetrics.font = font; }
  // letter-spacing 从计算样式读到的是「当前字号下的 px」，而这里按 100px 探针量，
  // 必须按字号比例折算，否则小字号屏上算出的字距会被严重低估。
  // 传了 spacingEm 就用传进来的（试算「零字距能放多大」时要用）。
  let spacingPx = 0;
  if (typeof spacingEm === "number" && Number.isFinite(spacingEm)) {
    spacingPx = spacingEm * FLUX_PROBE;
  } else {
    const rawSpacing = css.letterSpacing && css.letterSpacing !== "normal" ? parseFloat(css.letterSpacing) : 0;
    const curFont = parseFloat(css.fontSize) || FLUX_PROBE;
    spacingPx = Number.isFinite(rawSpacing) && curFont > 0 ? (rawSpacing / curFont) * FLUX_PROBE : 0;
  }
  const spacing = `${spacingPx.toFixed(2)}px`;
  if (fluxMetrics.spacing !== spacing && "letterSpacing" in ctx) {
    ctx.letterSpacing = spacing;
    fluxMetrics.spacing = spacing;
  }
  return ctx.measureText(text).width;
}

function fitFluxLine(el) {
  el.style.removeProperty("--fit");
  el.style.removeProperty("--flux-size");
  el.style.removeProperty("--flux-spacing");
  const wrap = el.querySelector(".lyric-chars");
  if (!wrap) return;
  const view = el.closest(".lyrics-view");
  // 宽度只认「可视区 - 轨道左右内边距（各 24px）」，不读 el.clientWidth：
  // 非当前句是 display:none，clientWidth 恒为 0，回落到 view 宽度又会多出 48px，
  // 同一首歌里几行算出不同字号 —— 这就是「换字体后歌词乱掉」的另一半原因。
  const viewW = view ? view.clientWidth : 0;
  const availW = Math.max(0, viewW - 48) || el.clientWidth;
  const dockH = (view ? view.clientHeight : 0) || el.clientHeight;
  if (!availW || !dockH) return;

  const css = getComputedStyle(el);
  // 用 dataset 里的纯文本：wrap.textContent 是三份（b/em/s）拼起来的，会翻三倍。
  const text = el.dataset.fluxText || wrap.textContent || "";
  if (!text) return;
  const chars = text.length;

  // 行高就是 wrap 的高度：.lyric-line.is-flux 的 line-height 是 1.05，
  // 从计算样式里读比例比量 DOM 便宜，也不受 em/s 绝对定位盒子干扰。
  const fs = parseFloat(css.fontSize) || FLUX_PROBE;
  const lh = parseFloat(css.lineHeight);
  const lineRatio = Number.isFinite(lh) && fs > 0 ? lh / fs : 1.05;
  const naturalH = FLUX_PROBE * lineRatio;

  // 基准字号只看高度——一路调下来的手感：
  //   0.94 → 88px 带子里算出 ~80px 字号，字顶到上下边缘，用户「太大、不好看」；
  //   0.68 → 约 60px，还是偏大；0.52 → 约 44px，用户仍觉「偏大一点点」。
  //   0.46 时 88px 带子里约 40px，配 1.05 行高上下留得住气口。
  // 署名行（词/曲/编曲/制作人）以前按 0.62 倍缩，用户反馈「和歌词不一样」，
  // 现在跟正文同一套尺寸，只靠宽度自适应，看着才是一首歌的排版。
  const style = fluxStyleValues();
  // 有译文时正文要往上收，给底下那行小字腾地方。
  // 0.46 是 CSS 里 .lyric-tr 的字号比例、1.35 是它的行高，0.18 是它为了避免
  // 自定义字体 descent 溢出而垫的上边距；CSS 那边还有 12px 下限，
  // 这里按比例估就够（差几百毫秒的排版误差看不出来）。
  const trEl = el.querySelector(".lyric-tr");
  const trRatio = trEl ? 0.46 * 1.35 + 0.22 : 0;
  const blockH = naturalH + FLUX_PROBE * trRatio;
  // 双语行（原文 + 译文两行）比单行占地方，但整块可以比单行更「顶满」：
  // 单行留白多了显得空，两行凑在一起反而该撑起来一点，0.46 → 0.60。
  const heightFactor = trEl ? 0.6 : 0.46;
  const byHeight = ((dockH * heightFactor) / blockH) * FLUX_PROBE * style.size;
  const cap = 64 * style.size;
  let size = Math.max(14, Math.min(byHeight, cap));

  // 宽度：先按「零字距」量一遍，再决定把字距放多少。
  //   放得下 → 字距最多放到 0.12em（署名 0.16em），剩下留白，不硬撑；
  //   放不下 → 先把字距压到 0，压到 0 还不够才缩字号。
  // 旧方案是「先按 0.12em 量宽再等比缩字号」，长句的字距白占掉一成宽度，
  // 整句硬生生被缩一号——用户反馈的「长歌词会变小、短歌词正常」就是它。
  const target = availW * 0.985;
  const naturalW0 = fluxTextWidth(text, css, 0) || 1;
  const maxEm = 0.12 * style.track;
  const widthAtSize = naturalW0 * (size / FLUX_PROBE);
  let spacingEm = maxEm;
  if (widthAtSize >= target) {
    spacingEm = 0;
    size = Math.max(14, Math.min((target / naturalW0) * FLUX_PROBE, size));
  } else if (chars > 1) {
    const roomPerGap = (target - widthAtSize) / (chars - 1);
    spacingEm = Math.max(0, Math.min(maxEm, roomPerGap / size));
  }

  el.style.setProperty("--flux-size", `${size.toFixed(2)}px`);
  el.style.setProperty("--flux-spacing", `${spacingEm.toFixed(4)}em`);
}

/** 尺寸/字体/字距变了，要把**所有**已经建好的句子重算一遍。
 *  只重算当前句会出事：整首词的行是一次性建好的，换字体后旧行还挂着旧字号，
 *  等它轮到自己当当前句时，就按错误字号显示 —— 这就是「选完字体、下一首
 *  歌词就乱掉」的根因。表里看不见的行（display:none）也一起算，
 *  反正 fitFluxLine 用 canvas 量宽度，不依赖布局。 */
function refitFlux() {
  const lines = document.querySelectorAll(".lyric-line.is-flux");
  for (const el of lines) {
    try { fitFluxLine(el); } catch { /* 单行算不出来就先跳过，别拖累其它行 */ }
  }
}

// 当前句的字节点：{ row, nodes }。切句时整体换掉，旧句的 --g 全部归零。
let fluxActive = null;

function fluxReset() {
  if (!fluxActive) return;
  const dim = fluxDimValue().toFixed(3);
  for (const node of fluxActive.nodes) {
    node.el.style.setProperty("--g", "0");
    node.el.style.setProperty("--o", dim);
    node.el.style.setProperty("--y", "0");
    node.el.style.setProperty("--s", "1");
    node.el.style.setProperty("--r", "0");
    node.last = null;
  }
  fluxActive = null;
}

/** 底栏版式开关：只有在真的存在逐字流光行时才用「单行占满」。 */
function setFluxing(on) {
  const view = $("#lyricsView");
  if (!view) return;
  view.classList.toggle("is-fluxing", Boolean(on));
}

/* ---------- v22 · 右缘歌词翻译竖轨 ----------
   原外置功能条让出来的整条右缘放「当前句的中文翻译」：
   - 只有外语歌（该句带 trans 译文）才显示，中文歌整条留空；
   - 竖排（writing-mode: vertical-lr，放不下时按「从左到右」续列），
     换句时先淡出、再换字淡入（类似网页端歌词的渐入渐出），只跟当前句走；
   - 字体 / 字色 / 辉光直接复用流光的 --flux-* 变量：设置面板「歌词外观」
     改字体、颜色、辉光，这里和底栏流光一起生效；字号按同一档位乘
     26px 基准（applyFluxStyle 写 --trans-size）。 */
/* 竖排译文自适应（v26）：
   一列写不下会续到下一列，列数一旦超出轨道宽度就会被 overflow 裁掉 ——
   翻译长句「只显示前半截」就是这个原因。这里按真实溢出量二分字号，
   保证整句落在轨道里；短句仍然用设置里选的原始字号，不会无端变小。 */
const TRANS_MIN_PX = 11;

function fitTransRail() {
  const rail = $("#transRail");
  const el = rail?.querySelector(".trans-line");
  if (!rail || !el) return;
  el.style.removeProperty("font-size");
  rail.classList.remove("is-clipped");
  const text = String(el.textContent || "").trim();
  if (!text) return;
  const railRect = rail.getBoundingClientRect();
  if (railRect.width < 24 || railRect.height < 40) return; // 还没布局完，等下一帧
  const base = parseFloat(getComputedStyle(el).fontSize);
  if (!Number.isFinite(base) || base <= TRANS_MIN_PX) return;

  // 竖排的溢出不一定计入 scrollWidth（只算右/下方向，向左溢出会被忽略），
  // 所以这里直接量文字实际占的矩形，四边都跟轨道内容框比一遍。
  const textRect = () => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getBoundingClientRect();
  };
  const fits = (size) => {
    el.style.fontSize = `${size}px`;
    const rect = textRect();
    if (!rect.width && !rect.height) return false;
    // 四边都留 4px 余量：字形贴边视觉上就像被切了一刀
    const pad = 4;
    return rect.left >= railRect.left + pad - 0.5
      && rect.right <= railRect.right - pad + 0.5
      && rect.top >= railRect.top + pad - 0.5
      && rect.bottom <= railRect.bottom - pad + 0.5;
  };

  if (fits(base)) { el.style.removeProperty("font-size"); return; }
  // 目标是「能放下的最大字号」：字号越小越容易放下，所以 lo 拿来存放得下的档位
  let lo = TRANS_MIN_PX;
  let hi = base; // 已知 base 放不下
  for (let step = 0; step < 14 && hi - lo > 0.4; step += 1) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  el.style.fontSize = `${Math.floor(lo * 10) / 10}px`;
  // 极长的整段翻译连最小字号都塞不下：左侧留一道渐隐，至少看得出还有字
  if (!fits(lo)) {
    el.style.fontSize = `${TRANS_MIN_PX}px`;
    rail.classList.add("is-clipped");
  }
}

const transRailState = { text: "", mode: "", sig: "", active: -1, timer: 0 };
const RAIL_MOTTO = "纯音乐 · 请欣赏";
function updateTransRail(line, index = -1, opts = {}) {
  const rail = $("#transRail");
  if (!rail) return;
  const textEl = rail.querySelector(".trans-line");
  if (!textEl) return;
  const next = String(line?.trans || "").trim();
  if (next) {
    // 译文轨：该句真的带中文译文时走原来的路径（译文永远优先于寄语/铭文）
    if (transRailState.mode !== "trans") {
      transRailState.mode = "trans";
      rail.classList.remove("is-scroll", "is-motto", "is-blessing");
    }
    if (next === transRailState.text) return;
    transRailState.text = next;
    clearTimeout(transRailState.timer);
    // 先淡出当前这句；260ms 后换字淡入，节奏跟底栏换句的过渡对齐
    rail.classList.remove("show");
    transRailState.timer = setTimeout(() => {
      textEl.textContent = next;
      // 先挂 show 再量：show 会把 translateX(9px) 归零，量出来的矩形才不会被
      // 那 9px 的入场偏移推出轨道（窄窗/大字号下会误判成放不下而白缩一级）
      rail.classList.add("show");
      // 换字之后先量一遍：长句在这个轨道里放不下就自动缩字号，别让它被裁掉
      try { fitTransRail(); } catch { /* 极端情况下量不到，保持原字号 */ }
    }, 260);
    return;
  }
  // v31.2 · 该句没有译文：竖轨直接留白（原来的「歌词卷轴」降级用户否了——
  // 底栏已经有大字歌词，右边再来一份竖版纯属重复）。纯音乐铭文走 opts.motto。
  // 没歌 / 没词 / 没东西可显示：淡出清空。
  // v31.3 · 竖轨空出来时优先上寄语（DeepSeek 按歌生成，异步到达），纯音乐
  // 没配寄语时退回铭文。nosong 分支每帧都会走到这里，铭文/寄文态必须幂等
  // （mode 锁住不做 DOM 操作，否则 rAF 每帧 remove+add show 会闪）。
  clearTimeout(transRailState.timer);
  if (opts.blessing) {
    if (transRailState.mode !== "blessing" || transRailState.text !== opts.blessing) {
      transRailState.mode = "blessing";
      transRailState.text = opts.blessing;
      transRailState.sig = "";
      transRailState.active = -1;
      rail.classList.remove("is-scroll", "is-clipped", "is-motto");
      textEl.textContent = opts.blessing;
      textEl.style.removeProperty("font-size");
      rail.classList.add("is-blessing", "show");
      // r71：寄语长短不定，同样走单列自适应（太长就缩字号，最小字号仍放不下再底部渐隐）
      try { fitTransRail(); } catch { /* 量不到就保持 22px 默认字号 */ }
    }
    return;
  }
  if (opts.motto) {
    if (transRailState.mode !== "motto") {
      transRailState.mode = "motto";
      transRailState.text = RAIL_MOTTO;
      transRailState.sig = "";
      transRailState.active = -1;
      rail.classList.remove("is-scroll", "is-clipped", "is-blessing");
      textEl.textContent = RAIL_MOTTO;
      textEl.style.removeProperty("font-size");
      rail.classList.add("is-motto", "show");
      try { fitTransRail(); } catch { /* 量不到就保持 20px 默认字号 */ }
    }
    return;
  }
  transRailState.text = "";
  transRailState.mode = "";
  transRailState.sig = "";
  transRailState.active = -1;
  rail.classList.remove("show", "is-scroll", "is-motto", "is-blessing");
}

/* v31.3 · 竖轨寄语：这首歌的竖轨空出来（纯音乐/整首没词/整首没译文）时，
   用 DeepSeek 按歌生成一句竖排短句放上去。每首歌整个会话只取一次，
   失败不再重试——纯音乐退回「纯音乐 · 请欣赏」铭文，其余留白。 */
const railBlessing = { key: "", status: "", text: "" };

function railBlessingKick(current) {
  if (!current || current.type !== "music") return railBlessing;
  const key = currentSongKey();
  if (railBlessing.key === key) return railBlessing;
  railBlessing.key = key;
  railBlessing.status = "loading";
  railBlessing.text = "";
  // 服务端没开寄语/没配 key：不白发请求，客户端直接走降级
  if (!state?.aiBlessing?.enabled) {
    railBlessing.status = "disabled";
    return railBlessing;
  }
  api("/api/blessing/rail", { method: "POST", body: JSON.stringify({ item: current }) })
    .then((data) => {
      if (railBlessing.key !== key) return;
      if (data?.ok && data.text) {
        railBlessing.status = "ok";
        railBlessing.text = String(data.text);
      } else {
        railBlessing.status = "failed";
      }
      // 寄语是异步到达的：正在播的这句不会自己再走 fluxAdopt，手动喂一次竖轨
      railBlessingRefresh();
    })
    .catch(() => {
      if (railBlessing.key === key) railBlessing.status = "failed";
    });
  return railBlessing;
}

/** 竖轨该不该上寄语：纯音乐、整首没词、整首没译文都算。
 *  有译文的歌（哪怕只有几句）不上——没译文行留白等译文，别寄语译文混着跳。 */
function railWantsBlessing(current) {
  if (!current || current.type !== "music") return false;
  if (looksInstrumental(current.title)) return true;
  // r70：AMLL 模式下 lyricTrack.lines 可能是上一首旧版轨道留下的，统一以当前 lyricLines 为准
  const lines = lyricLines.length ? lyricLines : (lyricTrack.lines || []);
  if (!lines.length) return true;
  return !lines.some((l) => String(l?.trans || "").trim());
}

/** 算出 updateTransRail 该用的 opts，fluxAdopt 和 nosong 分支共用。 */
function railOpts() {
  const current = state?.playback?.current;
  if (!current || !railWantsBlessing(current)) return {};
  const b = railBlessingKick(current);
  if (b.status === "ok" && b.text) return { blessing: b.text };
  if (looksInstrumental(current.title)) return { motto: true };
  return {};
}

/** 寄语异步到达后把当前句重新喂给竖轨（fluxAdopt 只在换句时触发，等不到它）。 */
function railBlessingRefresh() {
  const current = state?.playback?.current;
  if (!current || current.type !== "music") return;
  const lines = amllState.active ? lyricLines : (lyricTrack.lines || lyricLines);
  const at = Math.max(0, amllState.active ? amllState.lineIndex : lyricTrack.active);
  updateTransRail(lines[at] || null, at, railOpts());
}

function fluxAdopt(row, line, index = -1) {
  fluxReset();
  // v22：换句同步右缘翻译竖轨（该句有中文译文才显示）；
  // v31.3：没译文且整首无译文/纯音乐时，竖轨上寄语或铭文（railOpts 里定）
  updateTransRail(line, index, railOpts());
  const el = row.querySelector(".lyric-line");
  if (!el) return;
  const nodes = row.__fluxNodes || buildFluxLine(el, line);
  row.__fluxNodes = nodes;
  // 双语句子：量一次「字形实际画到哪儿」再补底部内边距。
  // 装饰体（字魂那类）的 descent 能比 line-height 大一大截，字形会往下溢出
  // 十几像素，纯 CSS 的 padding/gap 按字号算根本压不住，只能量完再补。
  // 这一行此刻已经是当前句、可见，rect 才有值，所以放在 rAF 里做。
  if (el.classList.contains("has-tr")) {
    requestAnimationFrame(() => {
      try {
        syncTrPadding(el);
      } catch {}
    });
  }
  // 未开口的字先统一铺成「暗 + 正位」，只写这一次。
  // 之后逐帧只改彗尾窗口里那几个字，其余字的样式一个字节都不再动。
  const dim = fluxDimValue().toFixed(3);
  for (const node of nodes) {
    node.el.style.setProperty("--g", "0");
    node.el.style.setProperty("--o", dim);
    node.el.style.setProperty("--y", "0");
    node.el.style.setProperty("--s", "1");
    node.el.style.setProperty("--r", "0");
    node.last = { g: "0", o: dim, y: "0", s: "1", r: "0" };
  }
  // 署名行和正文用同一套结构、同一套演出，排版才一致
  fluxActive = {
    row,
    nodes,
    credit: Boolean(line && line.credit),
    // 署名行按「整行」算点亮进度，需要知道这一行是从什么时候开始的
    lineStart: Number(line && line.time) || 0,
    // 窗口游标：settled 之前的字已结算，started 之后的字还没开口
    settled: 0,
    started: 0,
    lastPos: -1,
  };
}

/**
 * 把译文那行的底部内边距对齐到「字形真实的下边界」。
 * 逐字结构里每个字是 .lyric-ch > b，b 的 rect 就是这个字画出来的范围，
 * 取最靠下的一个跟 .lyric-chars 的框底一比，差值就是溢出量。
 */
function syncTrPadding(el) {
  const wrap = el.querySelector(".lyric-chars");
  const tr = el.querySelector(".lyric-tr");
  if (!wrap || !tr) return;
  let inkBottom = 0;
  for (const glyph of wrap.querySelectorAll(".lyric-ch > b")) {
    const rect = glyph.getBoundingClientRect();
    if (rect.bottom > inkBottom) inkBottom = rect.bottom;
  }
  const boxBottom = wrap.getBoundingClientRect().bottom;
  const overflow = Math.max(0, inkBottom - boxBottom);
  // 再留 0.22em 的气口，别让译文贴到字的下缘
  const gap = parseFloat(getComputedStyle(el).fontSize) * 0.22;
  el.style.setProperty("--flux-tr-pad", `${(overflow + gap).toFixed(1)}px`);
}

/** 回弹缓动：字被「托」上来时会略微过冲，比线性柔和得多。 */
function easeOutBack(t) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}
function easeOutCubic(t) {
  return 1 - (1 - t) ** 3;
}

/**
 * 一个字在 position 时刻的全部状态。
 *
 * 现在的演出是「整句先亮个底，唱到哪亮到哪」的卡拉 OK 式扫光：
 *   1) 未唱：整句从头就摆在底栏上，用「未唱亮度」（默认 0.34）显示 —— 提前能看到
 *      后面要唱什么，不再是逐字蹦出来（那样后半句不可见，串起来像丢字）。
 *   2) 起唱：从底色提到全亮，同时点起辉光，这就是「光在往前走」。
 *   3) 拖尾：起唱后 30% 时长冲到峰值，之后拖约 6 个字长的彗尾（wordGlow 的
 *      `duration: charDuration * 6`），同时有 5～7 个字在发光才像一道光流。
 *   4) 不位移、不缩放、不旋转：字一旦排好就钉住，只有亮度和辉光在变 —— 既符合
 *      「唱的时候往前移」的观感，也省掉每帧几十次 transform 合成（掉帧的老账）。
 *
 * 【v22 · 快歌跟不上】入场时长以前写死 0.42 秒。快歌一个字只有 0.12 秒，
 * 这个字还没亮完下一个字就该唱了，光整体落后半拍 —— 用户说的「快歌跟不上」
 * 就是这个。现在入场/起亮按这个字自己的时长收放（0.1～0.42 秒），快歌也咬得住拍。
 */
function fluxCharState(position, node) {
  const dur = Math.max(0.08, node.end - node.start);
  const since = position - node.start;
  const dim = fluxDimValue();

  // 还没到这个字：静止的暗字。
  // 以前这里按 sin(position) 给每个字算浮动，于是「整句里所有没唱的字每帧都要写
  // 一次 transform」—— 30 个字 × 60 帧 = 每秒 1800 次样式写入。快歌时窗口里
  // 真正在变的只有几个字，剩下的全在做无用功，这才是「看着卡卡的」的主因。
  // 现在未唱的字状态恒定、只写一次，整句的呼吸感交给 CSS（见 .lyric-chars）。
  if (since < 0) {
    return { g: "0", o: dim.toFixed(3), y: "0", s: "1", r: "0" };
  }

  // 唱到这个字：从下方 15px、0.7 倍、-7° 蹦上来，
  // 落位后带一点正弦悬浮，辉光跟着推进的彗尾亮起又褪掉。
  const enterDur = Math.min(0.42, Math.max(0.1, dur * 0.9));
  const enter = Math.min(1, since / enterDur);
  const rise = Math.min(1, since / Math.max(0.05, dur * 0.3));
  const after = Math.max(0, since - dur);
  const trail = Math.max(0.38, dur * 6);
  const decay = after <= 0 ? 1 : Math.max(0, 1 - after / trail);
  const glow = rise * decay;
  const e = easeOutCubic(enter);
  const back = easeOutBack(enter);
  const float = enter >= 1 && glow > 0.02 ? Math.sin((position + node.phase) * 1.9) * 1.4 : 0;

  return {
    g: glow.toFixed(3),
    o: (dim + (1 - dim) * e).toFixed(3),
    y: ((1 - back) * 15 + float).toFixed(2),
    s: (0.7 + 0.3 * back).toFixed(3),
    r: ((1 - back) * -7).toFixed(2),
  };
}

/**
 * 逐帧只画「光所在的那一窗口」。
 *
 * 性能要点（用户反馈「快歌卡顿掉帧」，这里是主因）：
 * 一句 30 个字就有 30×5=150 次 style 写入，而**任何一个时刻真正在变的只有
 * 彗尾扫过的那 5～8 个字**：没开口的字状态恒定（暗 + 正位），早就唱完的字
 * 状态也恒定（全亮、无辉光）。所以这里维护两个单调游标：
 *   settled —— 连彗尾都冷掉的字，写一次终态后永久跳过；
 *   started —— 还没开口的字的第一个，它以及它后面的都不用碰。
 * 每帧只遍历 [settled, started)，成本与「整句多长」彻底解耦。
 * 位置倒退（拖进度条 / 重播）时游标由 fluxTick 一起回退。
 */
function writeFluxState(node, st) {
  const last = node.last;
  if (last &&
      last.g === st.g && last.o === st.o && last.y === st.y &&
      last.s === st.s && last.r === st.r) return;
  node.last = st;
  const css = node.el.style;
  if (!last || last.g !== st.g) css.setProperty("--g", st.g);
  if (!last || last.o !== st.o) css.setProperty("--o", st.o);
  if (!last || last.y !== st.y) css.setProperty("--y", st.y);
  if (!last || last.s !== st.s) css.setProperty("--s", st.s);
  if (!last || last.r !== st.r) css.setProperty("--r", st.r);
}

/** 把一个字钉在「唱完」的终态：只写一次。 */
function settleFluxNode(node) {
  writeFluxState(node, { g: "0", o: "1", y: "0", s: "1", r: "0" });
}

function paintFlux(position) {
  const active = fluxActive;
  if (!active) return;
  const nodes = active.nodes;
  const count = nodes.length;

  // 位置倒退（拖进度条 / 重播 / 调试脚本手动推光）：游标是单调的，
  // 不一起回退就会出现「往回拖之后整句再也不点亮」。
  // 注意还要把整句刷回「未唱」底色 —— 刚才已经结算成亮的字如果不擦掉，
  // 倒退之后那几颗字会一直亮着（看起来像卡住的残影）。
  if (position < active.lastPos - 0.02) {
    active.settled = 0;
    active.started = 0;
    const dim = fluxDimValue().toFixed(3);
    for (const node of nodes) {
      node.el.style.setProperty("--g", "0");
      node.el.style.setProperty("--o", dim);
      node.el.style.setProperty("--y", "0");
      node.el.style.setProperty("--s", "1");
      node.el.style.setProperty("--r", "0");
      node.last = { g: "0", o: dim, y: "0", s: "1", r: "0" };
    }
  }
  active.lastPos = position;

  // ① 结算：彗尾也冷掉了的字
  while (active.settled < count) {
    const node = nodes[active.settled];
    const trail = Math.max(0.38, (node.end - node.start) * 6);
    if (position <= node.end + trail) break;
    settleFluxNode(node);
    active.settled += 1;
  }

  // ② 推进「还没开口」的游标
  while (active.started < count && nodes[active.started].start <= position) active.started += 1;

  // ③ 只画窗口内的字
  for (let index = active.settled; index < active.started; index += 1) {
    writeFluxState(nodes[index], fluxCharState(position, nodes[index]));
  }
}

/** 播放位置：本机有音源就用 audio，否则按 startedAt 外推。
 *
 *  Chromium 的 audio.currentTime 播放时大约 4Hz 才刷新一次（每次跳 ~0.25 秒）。
 *  逐字流光和歌词换句如果每帧直接读它，画面就会按 4 帧/秒一格一格往前蹦 ——
 *  用户感觉「歌词不流畅」很大一部分来自这里。现在以真实的 currentTime 为锚，
 *  两次刷新之间用 performance.now() 平滑外推；真实值更新时只做小幅校正，
 *  只有拖动/重播这种 >0.45 秒的跳变才直接重新对锚。
 *  暂停、拖动中、还没缓冲好时一律回落到真实 currentTime，不凭空往前跑。 */
const smoothClock = { audioTime: -1, at: 0, base: 0, playing: false };
function playbackPosition() {
  if (audio.currentSrc) {
    const t = Number(audio.currentTime) || 0;
    const now = performance.now();
    if (audio.paused || audio.seeking || audio.readyState < 2) {
      smoothClock.audioTime = t;
      smoothClock.at = now;
      smoothClock.base = t;
      smoothClock.playing = false;
      return t;
    }
    if (!smoothClock.playing || smoothClock.audioTime < 0 || Math.abs(t - smoothClock.audioTime) > 0.0005) {
      const elapsed = smoothClock.playing ? Math.min(0.6, Math.max(0, (now - smoothClock.at) / 1000)) : 0;
      const expected = smoothClock.base + elapsed;
      if (!smoothClock.playing || smoothClock.audioTime < 0 || Math.abs(t - expected) > 0.45) {
        smoothClock.base = t;
      } else {
        smoothClock.base = expected + (t - expected) * 0.25;
      }
      smoothClock.audioTime = t;
      smoothClock.at = now;
      smoothClock.playing = true;
    }
    let position = smoothClock.base + Math.min(0.6, Math.max(0, (now - smoothClock.at) / 1000));
    const duration = Number(audio.duration);
    if (Number.isFinite(duration) && duration > 0) position = Math.min(position, duration);
    return Math.max(0, position);
  }
  let position = 0;
  if (state?.playback?.status === "playing" && state?.playback?.startedAt) {
    position = Math.max(0, (Date.now() - state.playback.startedAt) / 1000);
  }
  return position;
}

/* ── 歌词时间偏移 ─────────────────────────────────────────────────
   换源之后同一首歌的歌词常差几百毫秒：社区歌词按 A 版录，平台给的是 B 版。
   词改不了，就让人自己拧。按 songKey 记，只影响这一个版本。
   正数 = 歌词往后推（词出现得更晚），负数 = 往前赶。 */
const LYRIC_OFFSET_KEY = "yiqi-cinema-lyric-offset";
const LYRIC_OFFSET_MAX = 3;
let lyricOffsets = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(LYRIC_OFFSET_KEY) || "{}");
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch { return {}; }
})();

function currentSongKey() {
  return state?.playback?.current ? itemKey(state.playback.current) : "";
}

function lyricOffset() {
  const key = currentSongKey();
  if (!key) return 0;
  const value = Number(lyricOffsets[key]);
  return Number.isFinite(value) ? value : 0;
}

function setLyricOffset(seconds) {
  const key = currentSongKey();
  if (!key) return false;
  const raw = Math.round((Number(seconds) || 0) * 10) / 10;
  const value = Math.max(-LYRIC_OFFSET_MAX, Math.min(LYRIC_OFFSET_MAX, raw));
  if (Math.abs(value) < 0.05) delete lyricOffsets[key];
  else lyricOffsets[key] = value;
  try { localStorage.setItem(LYRIC_OFFSET_KEY, JSON.stringify(lyricOffsets)); } catch {}
  // 立刻按新偏移重排一次，不用等下一帧。
  // 必须先作废 active 缓存，否则 renderLyricTrack 认为「句号没变」直接 return。
  const current = state?.playback?.current;
  if (current) {
    lyricTrack.active = -1;
    renderLyricTrack(lyricPosition(), current);
    // r70：AMLL 模式下偏移变化是一次时间跳变，用 seeking 语义让弹簧直接落位
    if (amllState.active) amllSnapTo(lyricPosition());
  }
  return true;
}

/** 给歌词用的位置：真实位置减偏移。 */
function lyricPosition() {
  const offset = lyricOffset();
  const position = playbackPosition();
  if (!offset) return position;
  return Math.max(0, position - offset);
}

/* ============================================================
   r70 · AMLL 逐字歌词控制器（流光歌词 1:1 移植自 YAQMC / AMLL 0.5.2）
   ------------------------------------------------------------
   引擎：lan/public/vendor/amll/amll-core.bundle.mjs（DomLyricPlayer，随仓库 vendor）。
   时间轴：fluxTick 每帧把「播放位置 - 歌词偏移」换算成毫秒喂给 setCurrentTime，
   再调 update(deltaMs) 推进弹簧；换句 / 滚动 / 逐字跳动 / 缩放 / 模糊全部由
   AMLL 官方 DomLyricPlayer 自己算，这里不重复实现任何动画。
   回退：引擎加载失败 → amllState.mod=false，renderLyricTrack 自动走旧版流光；
        无歌词 / 待机 / 歌词加载中 → 摘掉 .is-amll，走 #lyricsFallback 版式。
   ============================================================ */
const AMLL_BUNDLE_URL = "./vendor/amll/amll-core.bundle.mjs";

function amllReducedMotion() {
  try { return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true; } catch { return false; }
}

/** 动态加载引擎（只加载一次；失败返回 null 并永久回退旧版） */
function amllEnsureLoading() {
  if (amllState.mod) return Promise.resolve(amllState.mod);
  if (amllState.mod === false) return Promise.resolve(null);
  if (amllState.loading) return amllState.loading;
  amllState.loading = import(`${AMLL_BUNDLE_URL}?v=${APP_BUILD}`)
    .then((mod) => {
      amllState.mod = mod && typeof mod.LyricPlayer === "function" ? mod : false;
      return amllState.mod || null;
    })
    .catch((error) => {
      amllState.mod = false;
      console.warn("[amll] 逐字歌词引擎加载失败，回退旧版流光", error);
      return null;
    })
    .then((mod) => {
      amllState.loading = null;
      // 引擎到位时可能已经有同步歌词在等了：立刻重走一遍底栏渲染，让 AMLL 接管
      if (mod && lyricLines.length && state?.playback?.current && !fluxPreview) {
        try { renderPlaybackProgress(); } catch { /* 下一帧 rAF / 1Hz 巡检还会再试 */ }
      }
      return mod;
    });
  return amllState.loading;
}

/** 把当前 lyricLines 转成 AMLL 的 LyricLine[]（毫秒；同时返回 AMLL 下标 → 原始下标）。
 *  译文不在这里显示：一起听的约定是译文只走右缘翻译竖轨（避免同一句译文出现两遍），
 *  translatedLyric 留空，竖轨由 amllSyncRail() 跟随当前句。 */
function buildAmllLines(lines) {
  const out = [];
  const sources = [];
  const list = Array.isArray(lines) ? lines : [];
  for (let index = 0; index < list.length; index += 1) {
    const line = list[index];
    if (!line) continue;
    const text = String(line.text || "");
    if (!text.trim()) continue;
    const startMs = Math.max(0, Math.round((Number(line.time) || 0) * 1000));
    let endMs = Math.round((Number(line.end) || 0) * 1000);
    if (!(endMs > startMs)) endMs = startMs + 4000;
    const words = [];
    if (Array.isArray(line.words) && line.words.length) {
      for (const word of line.words) {
        const seg = String((word && word.text) || "");
        if (!seg) continue;
        let ws = Math.round((Number(word.start) || 0) * 1000);
        let we = Math.round((Number(word.end) || 0) * 1000);
        if (!Number.isFinite(ws) || ws < 0) ws = startMs;
        if (!Number.isFinite(we) || we < ws) we = ws;
        words.push({ startTime: ws, endTime: we, word: seg });
      }
    }
    if (!words.length) {
      // 署名行 / 没有逐字时间轴的行：整行当一个词，扫光按行时长走完
      words.push({ startTime: startMs, endTime: endMs, word: text });
    }
    // 行内字时间必须单调不减，否则 AMLL 的逐字遮罩会算反
    let cursor = 0;
    for (const word of words) {
      if (word.startTime < cursor) word.startTime = cursor;
      if (word.endTime < word.startTime) word.endTime = word.startTime;
      cursor = word.endTime;
    }
    const lastWordEnd = words[words.length - 1].endTime;
    if (lastWordEnd > endMs) endMs = lastWordEnd;
    out.push({
      words,
      translatedLyric: "",
      romanLyric: "",
      startTime: startMs,
      endTime: endMs,
      isBG: false,
      isDuet: false,
    });
    sources.push(index);
  }
  return { lines: out, sources };
}

/* r71 · 单行底栏的逐句字号自适应
   底栏回到 r69 的单行高度（88px / 矮屏 74、64px），只露当前一句、横向排开：
   AMLL 默认按舞台宽度自动折行 —— 长句一折成两行就把底栏撑爆（第二行被裁掉）。
   这里和旧版 fitFluxLine 同一套思路：用 canvas 按舞台当前字体量出每句的自然宽度，
   超过「舞台宽 − 左右内边距」就等比缩字号，只写到该行 wrapper 的内联 font-size 上
   （行高跟着字号走；AMLL 的 ResizeObserver 看到行变矮会自己重算布局）。
   没超宽的行不写内联，继续吃 CSS 变量（换字号档位、换字体自动跟着变）。
   r71 修正：左右内边距除了 wrapper 的 --lyric-line-padding-x（1em），还要算上内层
   .FmKaba_lyricLine 自己的 .2em padding，否则贴边的长句会被挤得折行。 */
const AMLL_FIT_PROBE = 100;
const amllMetrics = { ctx: null, font: "", spacing: null };

function amllTextWidth(text, font, spacingPx) {
  if (!amllMetrics.ctx) {
    const canvas = document.createElement("canvas");
    amllMetrics.ctx = canvas.getContext("2d");
    if (!amllMetrics.ctx) return 0;
  }
  const ctx = amllMetrics.ctx;
  if (amllMetrics.font !== font) { ctx.font = font; amllMetrics.font = font; }
  const spacing = `${spacingPx.toFixed(2)}px`;
  if (amllMetrics.spacing !== spacing && "letterSpacing" in ctx) {
    ctx.letterSpacing = spacing;
    amllMetrics.spacing = spacing;
  }
  return ctx.measureText(text).width;
}

/* 每行左右两侧一共占掉多少 em：从已挂载的 wrapper 现量（wrapper padding + 行内层 padding），
   量不到按 AMLL 宽屏默认值兜底：wrapper 1em + lyricLine .2em = 1.2em */
function amllSidePaddingEm(groups) {
  const mounted = groups.find((g) => g && g.element && g.element.parentElement);
  if (!mounted) return 1.2;
  const el = mounted.element;
  const wcss = getComputedStyle(el);
  const wfont = Number.parseFloat(wcss.fontSize) || 0;
  if (!(wfont > 0)) return 1.2;
  let pad = Number.parseFloat(wcss.paddingLeft) || 0;
  const lineEl = el.querySelector(".FmKaba_lyricLine") || el.firstElementChild;
  if (lineEl) pad += Number.parseFloat(getComputedStyle(lineEl).paddingLeft) || 0;
  const em = pad / wfont;
  return Number.isFinite(em) && em >= 0 ? em : 1.2;
}

function amllFitLines() {
  const player = amllState.player;
  const stage = amllState.stage || $("#amllStage");
  if (!player || !stage) return;
  const lines = amllState.built;
  const groups = player.currentLyricGroups;
  if (!Array.isArray(lines) || !Array.isArray(groups) || !groups.length) return;
  const stageW = stage.clientWidth;
  if (stageW < 40) return;
  const playerEl = typeof player.getElement === "function" ? player.getElement() : null;
  if (!playerEl) return;
  const css = getComputedStyle(playerEl);
  const base = Number.parseFloat(css.fontSize) || 0;
  if (!(base > 0)) return;
  const font = `${css.fontStyle} ${css.fontWeight} ${AMLL_FIT_PROBE}px ${css.fontFamily}`;
  const rawSpacing = css.letterSpacing && css.letterSpacing !== "normal" ? Number.parseFloat(css.letterSpacing) : 0;
  const spacingEm = Number.isFinite(rawSpacing) ? rawSpacing / base : 0;
  const padEm = amllSidePaddingEm(groups);
  // 留 1.5% 余量：每个词是独立的 inline-block（亚像素取整 / 空格字宽与 canvas 略有出入），
  // 贴着边算会把最后一个词挤到下一行
  const avail = stageW * 0.985;
  for (let i = 0; i < groups.length; i += 1) {
    const group = groups[i];
    const el = group && group.element;
    const line = lines[i];
    if (!el || !line) continue;
    const text = (line.words || []).map((w) => (w && w.word) || "").join("");
    if (!text.trim()) { el.style.removeProperty("font-size"); continue; }
    const natural = amllTextWidth(text, font, spacingEm * AMLL_FIT_PROBE);
    if (!(natural > 0)) { el.style.removeProperty("font-size"); continue; }
    // 100px 探针下的自然宽度按字号等比换算；左右 padding 也是 em，一起占宽度
    const maxSize = avail / (natural / AMLL_FIT_PROBE + padEm * 2);
    if (maxSize < base - 0.25) {
      el.style.fontSize = `${Math.max(12, Math.floor(maxSize * 10) / 10).toFixed(1)}px`;
    } else {
      el.style.removeProperty("font-size");
    }
  }
}

/** 把外观设置同步到舞台 CSS 变量与 AMLL 播放器（参数对齐 YAQMC LyricsViewport）
 *  r71：底栏回到单行（88/74/64px）后，「行距 / 当前句位置 / 当前句放大 / 远处模糊 /
 *  隐藏已唱行」在单行底栏里不是看不出效果、就是把唯一一行顶出可视区（靠上直接裁掉半句），
 *  所以统一锁成单行最稳的一档：行高 1.16、当前句居中（alignPosition 0.5）、居中锚点；
 *  设置面板里只留真正有意义的「弹性滚动」「字号」「字体」「颜色」。 */
function amllApplySettings() {
  const stage = amllState.stage || $("#amllStage");
  const reduced = amllReducedMotion();
  const values = fluxStyleValues();
  if (stage) {
    stage.style.setProperty("--lyrics-font-scale", values.size.toFixed(3));
    stage.style.setProperty("--lyrics-line-height", "1.16");
    stage.dataset.wordJump = reduced ? "false" : "true";
  }
  const player = amllState.player;
  if (!player) return;
  const sig = [values.size, Boolean(fluxStyle.spring), reduced].join("|");
  if (amllState.styleSig !== sig) {
    amllState.styleSig = sig;
    try {
      player.setAlignAnchor("center");
      player.setAlignPosition(0.5);
      player.setEnableSpring(fluxStyle.spring !== false && !reduced);
      player.setEnableScale(true);
      player.setEnableBlur(true);
      player.setHidePassedLines(false);
      player.setWordFadeWidth(0.5);
      player.setMaskObsceneWords("");
    } catch (error) {
      console.warn("[amll] 应用歌词外观失败", error);
    }
  }
  // 字号档位 / 字体 / 舞台宽度任何一个变了，都要重算每行的单行自适应字号再重排
  try {
    amllFitLines();
    player.calcLayout(true);
  } catch (error) {
    console.warn("[amll] 重排歌词失败", error);
  }
}

function amllIsPlaying() {
  if (audio.currentSrc) return !audio.paused && !audio.ended;
  return state?.playback?.status === "playing";
}

/** 点歌词行：跳到该句（主机 / 允许拖动进度时），否则复制歌词（与旧版双击行为一致） */
function amllSeekLine(sourceIndex) {
  const line = Number.isInteger(sourceIndex) ? lyricLines[sourceIndex] : null;
  if (!line) return;
  const text = String(line.text || "").trim();
  const time = Number(line.time);
  if (isHost || state?.allowSeek) {
    if (Number.isFinite(time)) {
      void api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position: time }) })
        .then(() => toast("已跳到这句")).catch(() => ctxCopyText(text, "已复制歌词"));
      return;
    }
  }
  ctxCopyText(text, "已复制歌词");
}

function onAmllLineClick(event) {
  amllSeekLine(amllState.sources?.[event.lineIndex]);
}

function onAmllLineContextMenu(event) {
  const source = amllState.sources?.[event.lineIndex];
  const line = Number.isInteger(source) ? lyricLines[source] : null;
  if (!line) return;
  event.preventDefault();
  openSongCtx(event.clientX, event.clientY, {
    origin: "lyric",
    lineText: String(line.text || "").trim(),
    lineTime: Number(line.time),
    item: { title: String(line.text || "").trim() },
  });
}

/** 建播放器（只建一次）：挂到 #amllStage，绑行点击 / 右键 */
function amllEnsurePlayer() {
  const stage = $("#amllStage");
  const mod = amllState.mod;
  if (!stage || !mod || typeof mod.LyricPlayer !== "function") return null;
  if (amllState.player && amllState.stage === stage) return amllState.player;
  try {
    const player = new mod.LyricPlayer();
    const el = player.getElement();
    el.classList.add("amll-stage__player");
    stage.replaceChildren(el);
    // AMLL 在构造函数里就读 element 的计算字号（那时还没挂进 DOM，只能读到 16px 默认值），
    // 挂上后同步成舞台真实字号（只影响间奏圆点尺寸，布局每行自己按 CSS 字号算）
    try {
      const px = Number.parseFloat(getComputedStyle(el).fontSize);
      if (Number.isFinite(px) && px > 0) player._baseFontSize = px;
    } catch { /* 私有字段拿不到就维持原值 */ }
    player.addEventListener("line-click", onAmllLineClick);
    player.addEventListener("line-contextmenu", onAmllLineContextMenu);
    amllState.player = player;
    amllState.stage = stage;
    amllState.key = "";
    amllState.lines = null;
    amllState.built = null;
    amllState.sources = null;
    amllState.lineIndex = -1;
    amllState.lastTime = -1;
    amllState.lastTick = 0;
    amllState.playing = null;
    amllState.seeking = false;
    amllState.styleSig = "";
    amllApplySettings();
    return player;
  } catch (error) {
    console.warn("[amll] 播放器初始化失败，回退旧版流光", error);
    amllState.player = null;
    return null;
  }
}

/** 右缘翻译竖轨：AMLL 模式下译文仍只走竖轨，跟随当前句切换（有译文句显示译文，否则寄语/铭文） */
function amllSyncRail(position) {
  const lines = lyricLines;
  if (!lines.length) { updateTransRail(null, -1, railOpts()); return; }
  let active = window.YiqiLyrics?.activeLineIndex?.(lines, position, LYRIC_LINE_TOLERANCE) ?? -1;
  if (active < 0) active = 0;
  if (active === amllState.lineIndex) return;
  amllState.lineIndex = active;
  updateTransRail(lines[active] || null, active, railOpts());
}

/** 进入 AMLL 模式：挂 .is-amll、按需 setLyricLines、同步右缘翻译竖轨 */
function amllActivate(key, position, current) {
  const player = amllEnsurePlayer();
  const view = $("#lyricsView");
  if (!player || !view) return false;
  view.classList.add("is-amll");
  setNoSongView(false);
  setFluxing(false);
  amllState.active = true;
  if (amllState.key !== key || amllState.lines !== lyricLines) {
    const built = buildAmllLines(lyricLines);
    amllState.key = key;
    amllState.lines = lyricLines;
    amllState.built = built.lines;
    amllState.sources = built.sources;
    amllState.lineIndex = -1;
    amllState.lastTime = -1;
    amllState.playing = null;
    amllState.seeking = false;
    amllApplySettings();
    const timeMs = Math.max(0, Math.round(position * 1000));
    try {
      // setLyricLines 内部会 setCurrentTime(t, true) + calcLayout(true) + update(0)
      player.setLyricLines(built.lines, timeMs);
      // r71：逐句量宽、超宽句收字号（单行不折行），写在内联样式上等 ResizeObserver 重排
      amllFitLines();
    } catch (error) {
      console.warn("[amll] 载入歌词失败", error);
    }
    amllState.lastTime = timeMs;
  }
  amllSyncRail(position);
  return true;
}

/** 退出 AMLL 模式：摘 .is-amll，暂停播放器，作废当前歌词缓存（下次重新 setLyricLines） */
function amllDeactivate() {
  if (!amllState.active) return;
  amllState.active = false;
  amllState.key = "";
  amllState.lines = null;
  amllState.lineIndex = -1;
  amllState.playing = null;
  amllState.lastTime = -1;
  $("#lyricsView")?.classList.remove("is-amll");
  try { amllState.player?.pause?.(); } catch { /* 播放器可能还没建好 */ }
}

/** 时间跳变（歌词偏移 / 拖进度）：用 seeking 语义让 AMLL 直接落位，不甩弹簧 */
function amllSnapTo(position) {
  const player = amllState.player;
  if (!amllState.active || !player) return;
  const timeMs = Math.max(0, Math.round(position * 1000));
  amllState.lastTime = timeMs;
  amllState.seeking = false;
  try {
    player.setCurrentTime(timeMs, true);
    player.calcLayout(true);
    player.update(0);
  } catch { /* 忽略单次跳转失败，下一帧会重新对时 */ }
}

/** 每帧喂时间：先同步播放/暂停，再 setCurrentTime + update(deltaMs) 推进弹簧 */
function amllTick(position) {
  const st = amllState;
  const player = st.player;
  if (!player) return;
  const now = performance.now();
  const delta = st.lastTick ? Math.min(100, Math.max(0, now - st.lastTick)) : 16;
  st.lastTick = now;
  const playing = amllIsPlaying();
  if (st.playing !== playing) {
    st.playing = playing;
    try { if (playing) player.resume(); else player.pause(); } catch { /* 忽略 */ }
  }
  const timeMs = Math.max(0, Math.round(position * 1000));
  if (st.seeking || timeMs !== st.lastTime) {
    const seeking = Boolean(st.seeking);
    st.seeking = false;
    st.lastTime = timeMs;
    try { player.setCurrentTime(timeMs, seeking); } catch { /* 忽略 */ }
  }
  try { player.update(delta); } catch { /* 忽略 */ }
  amllSyncRail(position);
}

// 流光要跟帧走：1Hz 的巡检只能把整句切成 1 秒一跳，光是一段一段亮的，
// 看不出「流」。这里单独一条 rAF，只在有歌词时画。
let fluxRaf = 0;
// 调试预览：CDP 截图时要把光停在某个 position 上，否则 rAF 每帧都会拿真实
// 播放位置重画一遍 --g（没在放歌时真实位置恒为 0，整句会瞬间全暗）。
let fluxPreview = false;
function fluxTick() {
  fluxRaf = requestAnimationFrame(fluxTick);
  if (document.hidden || fluxPreview) return;
  // 逐字流光和整句换行必须共用同一条时间轴，
  // 所以偏移在这里统一吃掉，下游 paintFlux / renderLyricTrack 拿到的就是对齐后的位置。
  const pos = Math.max(0, playbackPosition() - lyricOffset());

  // r70 · AMLL 接管底栏：每帧只喂时间和帧间隔，换句 / 滚动 / 逐字跳动由 AMLL 自己算
  if (amllState.active && amllState.player) {
    amllTick(pos);
    return;
  }

  // 换句必须跟帧走。以前只有 1Hz 的 renderPlaybackProgress 会发现「该翻到下一句了」，
  // 于是新句最多晚 1 秒才出现，补上来的那一瞬字是整句蹦出来的——看着就是卡了一下。
  // 这里每帧花一次二分查找（activeLineIndex）判断句号，变了才走完整换句路径。
  if (lyricLines.length && state?.playback?.current) {
    // 用「显示行表」（署名行合并过）；lyricLines 是原始行，索引对不上会导致换错句。
    // 容差 0.15 → 0.06：本机 audio.currentTime 是准的，0.15 秒提前换句在快歌里
    // 会变成「词已经跳到下一句、光还没跟上来」。
    const shown = lyricTrack.lines || lyricLines;
    let active = window.YiqiLyrics?.activeLineIndex?.(shown, pos, LYRIC_LINE_TOLERANCE) ?? -1;
    if (active < 0) active = 0;
    if (active !== lyricTrack.active) renderLyricTrack(pos, state.playback.current);
  }

  if (!fluxActive) return;
  // 暂停/未播放时位置不动，再画也是同一批值。
  if (pos === fluxTick.lastPos) return;
  fluxTick.lastPos = pos;
  paintFlux(pos);
}
fluxTick.lastPos = -1;

function renderLyricTrack(position, current) {
  const view = $("#lyricsView");
  if (!view) return;
  // 预览态（CDP 调试注入的假歌词）下，1Hz 巡检不许把轨道重建掉，
  // 否则预览刚画好就被真实播放位置（通常是 0）覆盖成一片暗。
  if (fluxPreview) return;

  // 没有歌曲：占位
  if (!current) {
    amllDeactivate();
    if (lyricTrack.fallback !== "empty") {
      lyricTrackReset();
      lyricTrack.fallback = "empty";
      setNoSongView(false);
      // 待机（没歌）时底栏留空：以前那句「♫ 还没有播放的歌曲…」用户明确不要了
      lyricFallbackHost().innerHTML = '<div class="lyrics-track is-single" id="lyricsTrack"></div>';
      updateTransRail(null);
    }
    return;
  }

  const key = `${itemKey(current)}`;

  // 有歌词：r70 起优先交给 AMLL 逐字引擎（YAQMC 同款逐字跳动 + 弹簧滚动）
  if (lyricLines.length) {
    if (amllState.mod) {
      if (amllActivate(key, position, current)) return;
    } else if (amllState.mod !== false) {
      void amllEnsureLoading();   // 首次加载引擎；加载完会自己重走一遍这里
    }
    // 引擎加载中 / 加载失败：旧版滚动轨道 + 流光兜底（保证任何情况下都有歌词看）
    if (lyricTrack.key !== key || !lyricTrack.track) lyricTrackBuild(key);
    const shown = lyricTrack.lines || lyricLines;
    let active = window.YiqiLyrics?.activeLineIndex?.(shown, position, LYRIC_LINE_TOLERANCE) ?? -1;
    if (active < 0) active = 0;
    if (active === lyricTrack.active) return;
    lyricTrack.active = active;
    const { rowEls, track } = lyricTrack;
    rowEls.forEach((row, index) => {
      row.classList.toggle("is-active", index === active);
      row.classList.toggle("is-done", index < active);
    });
    // 把当前句推到可视区正中：中心 - 行高一半 - 之前所有行的高度
    const { rowH, viewH } = lyricMetrics();
    const center = viewH / 2;
    track.style.transform = `translateY(${center - rowH / 2 - active * rowH}px)`;
    // 换句才重建逐字节点：当前句拿到三层结构，上一句的辉光整体归零。
    // 词/曲这些署名行也走同一套逐字结构（见 fluxAdopt 里的 credit 分支），
    // 排版才和正文歌词一致；演出轻得多，不会一串人名在底栏里乱蹦。
    const activeRow = rowEls[active];
    const activeLine = shown[active];
    setFluxing(Boolean(activeRow && activeLine));
    if (activeRow && activeLine) fluxAdopt(activeRow, activeLine, active);
    else fluxReset();
    paintFlux(position);
    return;
  }

  // 暂无同步歌词：v31 歌名流光版式（不要每帧重建）
  amllDeactivate();   // 歌词还没到 / 确实没词：先退出 AMLL 舞台，让回退轨道可见
  setFluxing(false);
  // 歌词还在路上：给一条呼吸的占位微光，别先甩「无歌词」再跳回去
  const pending = lyricPendingKey && lyricPendingKey === itemKey(current);
  // v31.3 · 竖轨空出来时上寄语（纯音乐/没词都算）；歌词还在路上先不动，加载完再决定
  updateTransRail(null, -1, pending ? {} : railOpts());

  const noSongKey = `${itemKey(current)}|${pending ? "wait" : "show"}`;
  if (lyricTrack.fallback !== noSongKey) {
    lyricTrackReset();
    lyricTrack.fallback = noSongKey;
    if (pending) buildLyricPendingLayout();
    else buildNoSongLayout(current);
  }
  if (!pending) tickNoSongWave();
}

/* ── v31 · 无歌词底栏版式 ─────────────────────────────
   以前只是一行灰色「源 · 标题」，右缘竖轨也空着，整个底栏呆得很。
   现在把歌名当「一句歌词」排版：流光字体 + 呼吸动画，下面一行
   「歌手 · 专辑 · 点播人」，右侧假波形随进度点亮（TV 大屏同思路，
   seed 自歌名+歌手，同首歌形状固定；不能用 WebAudio——跨源音频静音），
   没词可找时再给一个「找一下歌词」按钮跨源搜词。 */

/** 纯音乐启发判定：标题里带这些词就别再让用户等歌词了。 */
function looksInstrumental(title) {
  return /(^|[^a-z])(inst|instrumental|off.?vocal|karaoke|inst\.)([^a-z]|$)|伴奏|纯音乐|无人声|inst版本/i.test(String(title || ""));
}

function buildLyricPendingLayout() {
  const view = $("#lyricsView");
  if (!view) return;
  amllDeactivate();   // 回退版式要露出来：调试预览 / 真实无词路径都先退出 AMLL 舞台
  setNoSongView(false);
  const track = document.createElement("div");
  track.className = "lyrics-track is-single is-pending";
  track.id = "lyricsTrack";
  track.innerHTML = '<div class="lyric-row is-active"><span class="lyric-line lyric-wait"><i class="wait-bar"></i><i class="wait-bar"></i><i class="wait-bar"></i></span></div>';
  lyricFallbackHost().replaceChildren(track);
}

/** nosong 版式时摘掉底栏上下渐隐（否则按钮/时间被淡掉一半）。 */
function setNoSongView(on) {
  $("#lyricsView")?.classList.toggle("is-nosong", Boolean(on));
}

let noSongWave = { heights: [], cut: -1 };

function buildNoSongLayout(current) {
  const view = $("#lyricsView");
  if (!view) return;
  amllDeactivate();   // 回退版式要露出来：调试预览 / 真实无词路径都先退出 AMLL 舞台
  setNoSongView(true);
  const title = String(current?.title || "未知曲目");
  const artist = String(current?.artist || "");
  const album = String(current?.album || "").trim();
  const who = String(current?.requesterName || "").trim();
  const noteText = String(current?.note || "").trim();
  const subLead = [artist, album ? `《${album}》` : "", who ? `${who} 点播` : ""].filter(Boolean).map(escapeHtml).join(" · ");
  const subHtml = [subLead, noteText ? `${ICONS.note} ${escapeHtml(noteText)}` : ""].filter(Boolean).join(" · ");
  const instrumental = looksInstrumental(title);
  const track = document.createElement("div");
  track.className = "lyrics-track is-nosong";
  track.id = "lyricsTrack";
  track.innerHTML = `
    <div class="nosong-main">
      <div class="nosong-title">${escapeHtml(title)}</div>
      <div class="nosong-sub">${subHtml || (instrumental ? "" : "暂无同步歌词")}</div>
      ${instrumental ? `<div class="nosong-hint">${ICONS.music} 纯音乐 · 请欣赏</div>` : ""}
    </div>
    <div class="nosong-wave" aria-hidden="true"></div>
    <div class="nosong-time" id="nosongTime">00:00</div>
    <button type="button" class="nosong-find" id="btnFindLyrics">找一下歌词</button>
    <button type="button" class="nosong-find" id="btnUploadLyrics">上传歌词</button>`;
  lyricFallbackHost().replaceChildren(track);

  // 假波形：几组正弦叠加出固定包络，seed 自歌名+歌手——同首歌每次形状一致
  const waveEl = track.querySelector(".nosong-wave");
  const seedText = `${title}${artist}`;
  let seed = 0;
  for (let i = 0; i < seedText.length; i += 1) seed = (seed * 31 + seedText.charCodeAt(i)) | 0;
  const seedAbs = Math.abs(seed) || 7;
  const count = 72;
  const heights = [];
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    const t = i / (count - 1);
    const base = 0.44
      + 0.26 * Math.sin(t * Math.PI * 3.1 + seedAbs % 7)
      + 0.18 * Math.sin(t * Math.PI * 11.3 + seedAbs % 13)
      + 0.14 * Math.sin(t * Math.PI * 27.7 + seedAbs % 5);
    const h = Math.max(0.14, Math.min(1, base));
    heights.push(h);
    bars.push(`<i style="height:${Math.round(8 + h * 22)}px"></i>`);
  }
  noSongWave = { heights, cut: -1 };
  if (waveEl) waveEl.innerHTML = bars.join("");

  const findButton = track.querySelector("#btnFindLyrics");
  if (findButton) findButton.addEventListener("click", () => void findLyricsFor(current));
  const uploadButton = track.querySelector("#btnUploadLyrics");
  if (uploadButton) uploadButton.addEventListener("click", () => pickLyricFile(current));
}

/** 无歌词版式的 1Hz 心跳：点亮波形 + 刷新时间。波形只在跨过一根时才碰 DOM。 */
function tickNoSongWave() {
  const waveEl = document.querySelector("#lyricsTrack .nosong-wave");
  if (!waveEl || !noSongWave.heights.length) return;
  const current = state?.playback?.current;
  const duration = Number(audio.duration) || Number(state?.playback?.duration) || parseDurationSeconds(current?.duration) || 0;
  const position = Math.min(Math.max(0, playbackPosition()), duration || Infinity);
  const cut = duration > 0 ? Math.round(noSongWave.heights.length * (position / duration)) : 0;
  if (cut !== noSongWave.cut) {
    noSongWave.cut = cut;
    const items = waveEl.children;
    for (let i = 0; i < items.length; i += 1) {
      items[i].classList.toggle("on", i < cut);
      items[i].classList.toggle("head", i === cut - 1);
    }
  }
  const timeEl = $("#nosongTime");
  if (timeEl) timeEl.textContent = `${fmtTime(position)} / ${duration ? fmtTime(duration) : "--:--"}`;
}

/* ── r79 · 自定义歌词来源标签 + 「删除歌词」──────────────────────────
   上传的 / 搜索结果里挑的歌词都存在服务端 custom_lyrics，优先级高于音源自带。
   以前只有「上传」没有回头路：搜到错的歌词（Live / 伴奏 / 同名不同歌）只能将错就错。
   现在生效时歌词区右上角显示来源 +「删除歌词」，删掉后回到音源自带的词（没有就回到无歌词版式）。 */

let lyricCustomBarSig = "";

function renderLyricCustomBar() {
  const bar = $("#lyricCustomBar");
  if (!bar) return;
  const active = Boolean(lyricCustom) && lyricLines.length > 0;
  const origin = active ? String(lyricCustom.origin || "").trim() : "";
  const kindLabel = active && lyricCustom.kind === "search" ? "搜索选用" : "自定义歌词";
  const noteText = active ? (origin ? `${kindLabel} · ${origin}` : kindLabel) : "";
  const sig = `${active ? 1 : 0}|${noteText}|${deleteLyricBusy ? 1 : 0}`;
  if (sig === lyricCustomBarSig) return;
  lyricCustomBarSig = sig;
  bar.classList.toggle("hidden", !active);
  if (!active) return;
  const note = $("#lyricCustomNote");
  if (note) {
    note.textContent = noteText;
    note.title = origin ? `当前歌词来自：${origin}` : "当前使用的是自定义歌词";
  }
  const del = $("#btnDeleteLyrics");
  if (del) {
    del.disabled = Boolean(deleteLyricBusy);
    del.textContent = deleteLyricBusy ? "正在删除…" : "删除歌词";
  }
}

/** 删除当前这首歌的自定义歌词 → 重新拉一遍歌词（音源自带的 / 没有就是无歌词版式）。 */
async function deleteCustomLyrics() {
  const item = state?.playback?.current;
  if (!item || item.type !== "music" || deleteLyricBusy) return;
  deleteLyricBusy = true;
  renderLyricCustomBar();
  const key = itemKey(item);
  try {
    await api("/api/lyrics/custom", { method: "DELETE", body: JSON.stringify({ item }) });
    if (lyricItemKey === key) {
      lyricCustom = null;
      lyricLines = [];
      lyricTrackReset();
      renderLyricCustomBar();
      renderPlaybackProgress();
      await loadLyrics(item, key);
    }
    toast("歌词已删除，已恢复音源自带的歌词");
  } catch (error) {
    toast(error.message || "删除歌词失败，稍后再试试");
  } finally {
    deleteLyricBusy = false;
    renderLyricCustomBar();
  }
}

/* ── r79 · 「找一下歌词」：先列出各平台的候选，用户点了才用 ─────────────
   以前：POST /api/lyrics forceSearch → 服务端跨源借第一份词直接套上，版本错了只能将错就错。
   现在：打开 lyricSearchLayer，POST /api/lyrics/search 拿回候选（平台 / 歌名 / 歌手 /
   专辑 / 时长 / 首句预览 + 与原曲的匹配标签），点「用这份」才 POST /api/lyrics/custom
   （kind:"search"，带 origin 来源说明）存下来并立即生效；用错了点「删除歌词」。 */
const lyricSearch = { open: false, busy: false, seq: 0, item: null, results: [], lastFocus: null };

function lyricSearchOpen(item) {
  const layer = $("#lyricSearchLayer");
  if (!layer || !item) return;
  lyricSearch.open = true;
  lyricSearch.item = item;
  lyricSearch.results = [];
  lyricSearch.lastFocus = document.activeElement;
  const sub = $("#lyricSearchSub");
  if (sub) {
    sub.textContent = `《${item.title || "未知曲目"}》${item.artist ? ` · ${item.artist}` : ""} —— 各平台同名歌词，挑一份和原曲对得上的`;
  }
  layer.classList.remove("hidden");
  syncOverlayState();
  void lyricSearchRun();
  requestAnimationFrame(() => $("#lyricSearchClose")?.focus?.({ preventScroll: true }));
}

function lyricSearchClose() {
  const layer = $("#lyricSearchLayer");
  if (!layer || !lyricSearch.open) return;
  lyricSearch.open = false;
  lyricSearch.seq += 1;   // 作废在途请求
  lyricSearch.busy = false;
  layer.classList.add("hidden");
  syncOverlayState();
  try { lyricSearch.lastFocus?.focus?.({ preventScroll: true }); } catch {}
}

function renderLyricSearchResults() {
  const list = $("#lyricSearchList");
  if (!list) return;
  if (lyricSearch.busy) {
    list.innerHTML = `<div class="ls-empty">正在各个平台搜歌词…</div>`;
    return;
  }
  const results = lyricSearch.results || [];
  if (!results.length) {
    list.innerHTML = `<div class="ls-empty">各平台都没搜到带时间轴的歌词，这首可能是纯音乐。<br>可以点「重新搜索」再试一次，或者手动「上传歌词」。</div>`;
    return;
  }
  list.innerHTML = results.map((entry, index) => {
    const tags = [];
    tags.push(entry.sameTitle ? `<span class="ls-tag ok">同名</span>` : `<span class="ls-tag">歌名相近</span>`);
    if (entry.artistMatched) tags.push(`<span class="ls-tag ok">歌手对得上</span>`);
    else if (entry.artist) tags.push(`<span class="ls-tag">歌手不同</span>`);
    if (Number.isFinite(entry.durationDiff)) {
      const diff = Math.round(Number(entry.durationDiff));
      if (Math.abs(diff) <= 2) tags.push(`<span class="ls-tag ok">时长一致</span>`);
      else tags.push(`<span class="ls-tag">${diff > 0 ? "比原曲长" : "比原曲短"} ${Math.abs(diff)} 秒</span>`);
    }
    if (entry.differentVersion) tags.push(`<span class="ls-tag warn">疑似不同版本</span>`);
    const duration = entry.durationSeconds ? fmtTime(entry.durationSeconds) : (entry.duration || "");
    const meta = [entry.artist || "未知歌手", entry.album ? `《${entry.album}》` : "", duration]
      .filter(Boolean).map(escapeHtml).join(" · ");
    return `<div class="ls-row">
      <div class="ls-main">
        <div class="ls-title-line"><span class="ls-title">${escapeHtml(entry.title || "未知歌曲")}</span><span class="ls-src">${escapeHtml(entry.sourceName || entry.sourceKey || "")}</span></div>
        <div class="ls-meta">${meta}</div>
        <div class="ls-tags">${tags.join("")}</div>
        ${entry.preview ? `<div class="ls-preview">${escapeHtml(entry.preview)}</div>` : ""}
      </div>
      <button type="button" class="primary ls-use" data-ls-use="${index}">用这份</button>
    </div>`;
  }).join("");
}

async function lyricSearchRun() {
  const item = lyricSearch.item;
  if (!item) return;
  if (lyricSearch.busy) return;
  const seq = ++lyricSearch.seq;
  lyricSearch.busy = true;
  lyricSearch.results = [];
  renderLyricSearchResults();
  try {
    const data = await api("/api/lyrics/search", { method: "POST", body: JSON.stringify({ item }) });
    if (seq !== lyricSearch.seq || !lyricSearch.open) return;
    lyricSearch.results = Array.isArray(data.results) ? data.results : [];
  } catch (error) {
    if (seq !== lyricSearch.seq || !lyricSearch.open) return;
    lyricSearch.results = [];
    toast(error.message || "歌词搜索失败，稍后再试试");
  } finally {
    if (seq === lyricSearch.seq) {
      lyricSearch.busy = false;
      renderLyricSearchResults();
    }
  }
}

let lyricUseBusy = false;

/** 点了「用这份」：把选中的歌词存成自定义歌词（kind:"search"）并立刻切到它。 */
async function lyricSearchUse(index) {
  const entry = lyricSearch.results?.[index];
  const item = lyricSearch.item;
  if (!entry || !item || lyricUseBusy) return;
  lyricUseBusy = true;
  const buttons = $$("#lyricSearchList [data-ls-use]");
  buttons.forEach((btn) => {
    if (Number(btn.dataset.lsUse) === index) btn.textContent = "正在保存…";
    btn.disabled = true;
  });
  const origin = [entry.sourceName || "", `${entry.title || item.title || ""}${entry.artist ? ` - ${entry.artist}` : ""}`]
    .filter(Boolean).join(" · ");
  try {
    const saved = await api("/api/lyrics/custom", {
      method: "POST",
      body: JSON.stringify({
        item,
        lyric: entry.lyric || "",
        tlyric: entry.tlyric || "",
        yrc: entry.yrc || "",
        ytlrc: entry.ytlrc || "",
        kind: "search",
        origin,
      }),
    });
    if (lyricItemKey !== itemKey(item)) {
      toast("已经切歌了，这份歌词没应用");
      return;
    }
    lyricCustom = { kind: "search", origin: saved.customOrigin || origin, uploader: saved.customUploader || "" };
    const parsed = window.YiqiLyrics.parse({
      lyric: entry.lyric || "", tlyric: entry.tlyric || "",
      yrc: entry.yrc || "", ytlrc: entry.ytlrc || "",
      title: item.title || "", translationEnabled: true,
    });
    lyricLines = parsed.lines || [];
    lyricTrackReset();
    renderLyricCustomBar();
    renderPlaybackProgress();
    toast(`已使用「${entry.sourceName || "搜索结果"}」的歌词，用错了可点「删除歌词」`);
    lyricSearchClose();
  } catch (error) {
    toast(error.message || "保存歌词失败，稍后再试试");
    buttons.forEach((btn) => {
      if (Number(btn.dataset.lsUse) === index) btn.textContent = "用这份";
      btn.disabled = false;
    });
  } finally {
    lyricUseBusy = false;
  }
}

/** 「找一下歌词」：打开搜索结果浮层（不再搜到就用，由用户挑一份）。 */
function findLyricsFor(item) {
  if (!item || item.type !== "music") return;
  lyricSearchOpen(item);
}

(function bindLyricSearchUi() {
  const layer = $("#lyricSearchLayer");
  if (layer) {
    $("#lyricSearchClose")?.addEventListener("click", () => lyricSearchClose());
    $("#lyricSearchCloseBtn")?.addEventListener("click", () => lyricSearchClose());
    $("#lyricSearchRetry")?.addEventListener("click", () => { if (!lyricSearch.busy) void lyricSearchRun(); });
    layer.addEventListener("mousedown", (event) => { if (event.target === layer) lyricSearchClose(); });
    layer.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        lyricSearchClose();
      }
    });
    $("#lyricSearchList")?.addEventListener("click", (event) => {
      const btn = event.target.closest?.("[data-ls-use]");
      if (!btn) return;
      void lyricSearchUse(Number(btn.dataset.lsUse));
    });
  }
  $("#btnDeleteLyrics")?.addEventListener("click", async () => {
    const item = state?.playback?.current;
    if (!item || item.type !== "music") return;
    const origin = String(lyricCustom?.origin || "").trim();
    const ok = await askConfirm({
      title: "删除这份歌词？",
      detail: origin
        ? `当前用的是「${origin}」的歌词。删掉后会恢复音源自带的歌词；如果音源没有歌词，会回到「找一下歌词」。`
        : "删掉后会恢复音源自带的歌词；如果音源没有歌词，会回到「找一下歌词」。",
      okText: "删除歌词",
      danger: true,
    });
    if (ok) void deleteCustomLyrics();
  });
})();

/** 「上传歌词」：选一个标准 LRC 文件（网上默认歌词格式），按歌存到服务端。
 *  存库后所有端（TV / 手机）下次放这首歌都直接用它，优先级高于各音源。 */
function pickLyricFile(item) {
  if (!item) return;
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".lrc,.txt,text/plain";
  input.style.display = "none";
  document.body.appendChild(input);
  input.addEventListener("change", async () => {
    const file = input.files?.[0];
    input.remove();
    if (!file) return;
    let buffer;
    try { buffer = await file.arrayBuffer(); } catch { toast("这个文件读不出来"); return; }
    // 网上下的 LRC 一半是 GBK 编码：先按 UTF-8 解，乱码比例高就换 GBK 再来一遍
    let text = new TextDecoder("utf-8").decode(buffer);
    if ((text.match(/\uFFFD/g) || []).length > text.length * 0.02) {
      try { text = new TextDecoder("gbk").decode(buffer); } catch { /* 没有 GBK 解码器就保持原样 */ }
    }
    if (text.length > 300_000) { toast("歌词文件太大了"); return; }
    if (!/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/.test(text)) {
      toast("没识别到时间轴，请上传标准 LRC（[mm:ss.xx] 歌词）");
      return;
    }
    try {
      const saved = await api("/api/lyrics/custom", { method: "POST", body: JSON.stringify({ item, lyric: text, kind: "upload" }) });
      lyricCustom = { kind: "upload", origin: saved?.customOrigin || "", uploader: saved?.customUploader || "" };
      const parsed = window.YiqiLyrics.parse({
        lyric: text, tlyric: "", yrc: "", ytlrc: "",
        title: item.title || "", translationEnabled: true,
      });
      lyricLines = parsed.lines || [];
      lyricTrackReset();
      renderLyricCustomBar();
      renderPlaybackProgress();
      toast(`《${item.title}》歌词已上传，一共 ${lyricLines.length} 句`);
    } catch (error) {
      toast(error.message || "歌词上传失败");
    }
  });
  input.click();
}

// 窗口尺寸一变，行高/歌词带高度都可能变：把缓存的活动行号废掉，下一帧重算偏移；
// 流光那句的字号是按窗口算出来的（--flux-size），也必须跟着重算，否则改完窗口
// 歌词要么顶出带子、要么只占一小截——就是「改变大小以后根本不适配」。
window.addEventListener("resize", () => {
  // 轨道高度跟着窗口变，竖排译文的列数也跟着变（先量，别被下面的 early return 跳过）
  try { fitTransRail(); } catch {}
  // r71：底栏高度随媒体查询换档（88 / 74 / 64px），AMLL 单行自适应字号要跟着重算
  if (amllState.active) { try { amllApplySettings(); } catch {} }
  if (!lyricTrack.track) return;
  lyricTrack.active = -999;
  refitFlux();
  renderPlaybackProgress();
});

// 进度条 / 时间的 4Hz 轻量刷新：1Hz 巡检配 0.25s 的宽度过渡会「走一下停一下」，
// 这里只改进度条宽度和秒数文字，不碰歌词轨道和锁屏状态。
let lastProgressLabel = "";
/* v65：填充用 scaleX（不重排），圆钮位置写 --knob-x（px）走 translate3d。
   宽度只读不写；窗口 resize 时 renderPlaybackProgress 会重新算一次。 */
function paintProgressPercent(percent) {
  const pct = Math.min(100, Math.max(0, Number(percent) || 0));
  const fill = $("#progressFill");
  if (fill) fill.style.transform = `scaleX(${(pct / 100).toFixed(4)})`;
  const bar = $("#progress");
  if (!bar) return;
  const width = bar.clientWidth || 0;
  // 圆钮半径 6px：中心夹在 [6, width-6]，0% / 100% 时也不出轨道两端
  const x = width ? Math.max(6, Math.min(width - 6, (width * pct) / 100)) : 0;
  bar.style.setProperty("--knob-x", `${x.toFixed(1)}px`);
}
function paintProgressBar() {
  // v58：待机（没有 current）或窗口被遮住/最小化时直接返回，少写 4 次/秒的样式；
  // 进度条只写 transform（scaleX），不再改 width——播放时每帧重排 752 次/5s 的根源。
  if (document.hidden) return;
  const current = state?.playback?.current;
  if (!current) return;
  const duration = Number(audio.duration) || Number(state?.playback?.duration) || 0;
  const safeDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const position = playbackPosition();
  const percent = safeDuration > 0 ? Math.min(100, Math.max(0, (position / safeDuration) * 100)) : 0;
  paintProgressPercent(percent);
  const label = fmtTime(position);
  if (label !== lastProgressLabel) {
    lastProgressLabel = label;
    const nowEl = $("#timeNow");
    if (nowEl) nowEl.textContent = label;
  }
  const totalLabel = safeDuration ? fmtTime(safeDuration) : (current ? fmtTime(parseDurationSeconds(current.duration)) : "00:00");
  const totalEl = $("#timeTotal");
  if (totalEl && totalEl.textContent !== totalLabel) totalEl.textContent = totalLabel;
}
let lastPlayIconPlaying = null;
function renderPlaybackProgress() {
  const current = state?.playback?.current;
  const duration = Number(audio.duration) || Number(state?.playback?.duration) || 0;
  const position = playbackPosition();
  const safeDuration = Number.isFinite(duration) ? duration : 0;
  const percent = safeDuration > 0 ? Math.max(0, Math.min(100, (position / safeDuration) * 100)) : 0;
  paintProgressPercent(percent);
  const progressBar = $("#progress");
  if (progressBar) progressBar.classList.toggle("has-track", Boolean(current));
  $("#timeNow").textContent = fmtTime(position);
  const totalText = safeDuration ? fmtTime(safeDuration) : (current ? fmtTime(parseDurationSeconds(current.duration)) : "00:00");
  $("#timeTotal").textContent = totalText;
  // 系统锁屏 / 音量 OSD 上的进度
  syncMediaPosition(position, safeDuration);
  // 波形条已视觉隐藏（cinema.html:105 带 hidden），每秒遍历 100 个节点纯属浪费。
  // 保留节点只为兼容旧逻辑，不再逐帧切 class。
  // 底部歌词：和网页端一致——整首词铺在一条轨道上，换句时轨道平滑上移让当前句居中。
  // 这里传的是带歌词偏移的位置；上面的进度条和锁屏进度仍然用真实时间。
  renderLyricTrack(lyricPosition(), current);
  // r79 · 自定义歌词来源标签 +「删除歌词」跟着歌词状态走（内部有签名去重，不会反复写 DOM）
  renderLyricCustomBar();
  // 播放按钮图标：只有播放/暂停状态真的变了才重写 innerHTML
  const playing = !audio.paused && !manualPause;
  if (playing !== lastPlayIconPlaying) {
    lastPlayIconPlaying = playing;
    const icon = $("#playIcon");
    icon.innerHTML = playing
      ? '<rect x="6.5" y="5" width="3.8" height="14" rx="1.2"/><rect x="13.7" y="5" width="3.8" height="14" rx="1.2"/>'
      : '<path d="M7 4.5 19 12 7 19.5z"/>';
    $("#btnPlay").setAttribute("aria-label", playing ? "暂停" : "播放");
  }
}

/* ── 系统媒体控制（MediaSession）──────────────────────────────────
   播放主机本质是个浏览器页面：笔记本上的 ⏯ / ⏭ 键、蓝牙耳机按钮、
   系统音量 OSD、锁屏卡片全都不认它。接上 MediaSession 之后这些系统级
   入口都能直接控制房间里的播放 —— 合盖前顺手按一下就行。
   只给播放主机注册：只读端没有音频，注册了会让系统显示一个「在播放」
   的假状态，反而误导人。 */
let mediaSessionReady = false;
let mediaMetaKey = "";

function mediaArtwork(coverUrl) {
  const src = proxiedCover(coverUrl);
  if (!src) return [];
  const absolute = src.startsWith("http") ? src : `${location.origin}${src}`;
  return [{ src: absolute, sizes: "512x512", type: "image/jpeg" }];
}

function setupMediaSession() {
  if (!("mediaSession" in navigator) || !isHost) return;
  if (mediaSessionReady) return;
  mediaSessionReady = true;
  const session = navigator.mediaSession;
  // 任何回调都不许把异常抛回给系统：一次 throw 会让整个 session 失效。
  const guard = (fn) => (...args) => {
    if (!isHost) return;
    try { fn(...args); } catch (error) { console.warn("[mediaSession]", error); }
  };

  session.setActionHandler("play", guard(() => {
    if (!audio.paused) return;
    manualPause = false;
    void audio.play().catch(() => {});
  }));
  session.setActionHandler("pause", guard(() => {
    manualPause = true;
    audio.pause();
  }));
  session.setActionHandler("nexttrack", guard(() => {
    void api("/api/playback/skip", { method: "POST", body: "{}" }).catch(() => {});
  }));
  // 一起听的「上一首」语义就是从头重播（队列里没有反向游标），
  // 所以映射到 replay —— 系统控制条上按下去的行为跟页面上的「重播」一致。
  session.setActionHandler("previoustrack", guard(() => {
    void api("/api/playback/replay", { method: "POST", body: "{}" }).catch(() => {});
  }));
  session.setActionHandler("seekto", guard((details) => {
    if (!state?.allowSeek || typeof details?.seekTime !== "number") return;
    void api("/api/playback/seek", {
      method: "POST",
      body: JSON.stringify({ position: details.seekTime }),
    }).catch(() => {});
  }));
  session.setActionHandler("seekbackward", guard((details) => nudgeSeek(-(details?.seekOffset || 10))));
  session.setActionHandler("seekforward", guard((details) => nudgeSeek(details?.seekOffset || 10)));
}

function syncMediaSession(current, playing) {
  if (!mediaSessionReady) return;
  const session = navigator.mediaSession;
  // 只在「换歌」时重建 metadata：每秒都 new 一个 MediaMetadata 会在
  // 部分系统上让锁屏画面反复闪一下。
  const key = current ? `${current.id || ""}|${current.title || ""}|${current.cover || ""}` : "";
  if (key !== mediaMetaKey) {
    mediaMetaKey = key;
    try {
      session.metadata = current ? new MediaMetadata({
        title: current.title || "未知曲目",
        artist: current.artist || "",
        album: current.album || "一起听",
        artwork: mediaArtwork(current.cover),
      }) : null;
    } catch (error) { console.warn("[mediaSession] metadata", error); }
  }
  try { session.playbackState = playing ? "playing" : "paused"; } catch {}
}

function syncMediaPosition(position, duration) {
  if (!mediaSessionReady) return;
  if (!("setPositionState" in navigator.mediaSession)) return;
  if (!(duration > 0)) return;
  try {
    navigator.mediaSession.setPositionState({
      duration,
      // position 超过 duration 时这个 API 会直接抛错，必须夹住。
      position: Math.max(0, Math.min(position, duration)),
      playbackRate: 1,
    });
  } catch {}
}

/* ── 播放时阻止系统休眠 ──────────────────────────────────────────
   一起听是「投屏放着不管」的场景：Windows 默认 15 分钟息屏、30 分钟睡眠，
   一睡音频断、SSE 也断，手机端和 TV 端同时黑屏，用户会以为程序崩了。
   桌面壳走 powerSaveBlocker（真能阻止系统睡眠）；浏览器里没有这个能力，
   只能退到 Wake Lock API —— 它只防息屏，切到后台还会被系统回收。
   两者都只在播放中持有：暂停就放掉，否则笔记本用户会骂耗电。 */
const KEEP_AWAKE_KEY = "yiqi-cinema-keep-awake";
let keepAwakeActive = false;
let wakeLockSentinel = null;

function keepAwakeEnabled() {
  try {
    const raw = localStorage.getItem(KEEP_AWAKE_KEY);
    // 默认开：这是「不出事」的那一侧，忘了开才会真的被息屏坑一次。
    return raw === null ? true : raw === "1";
  } catch { return true; }
}

async function acquireWakeLock() {
  if (!("wakeLock" in navigator)) return;
  if (wakeLockSentinel && !wakeLockSentinel.released) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request("screen");
    wakeLockSentinel.addEventListener("release", () => { wakeLockSentinel = null; });
  } catch {
    // 页面在后台 / 没有用户手势：静默失败，下次 state 广播会再试。
    wakeLockSentinel = null;
  }
}

function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  try { wakeLockSentinel.release(); } catch {}
  wakeLockSentinel = null;
}

function syncKeepAwake(on) {
  const wanted = Boolean(on);
  if (wanted === keepAwakeActive) return;
  keepAwakeActive = wanted;
  if (window.electronAPI?.setKeepAwake) {
    try { void window.electronAPI.setKeepAwake({ on: wanted }); } catch {}
    return;
  }
  if (wanted) void acquireWakeLock();
  else releaseWakeLock();
}

// 浏览器会在页面隐藏时自动回收 Wake Lock，切回来必须重新申请。
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && keepAwakeActive) void acquireWakeLock();
});

/* 播放主机顶栏头像图标：显示器 + 播放三角，和齿轮同一套 stroke 风格 */
/* 播放主机头像图标（r69.1）：改用「单人头像」细线轮廓（圆头 + 肩线），
   和月亮 / 齿轮同一套圆头描边、放进 26px 圆环里居中；不再用默认的显示器+播放三角。 */
const HOST_AVATAR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8.2" r="3.6"/><path d="M5 20c1.1-3.6 3.8-5.4 7-5.4s5.9 1.8 7 5.4"/></svg>';

function renderState(nextState) {
  if (!nextState) return;
  state = nextState;
  // 音源增删后 sourceRevision 会变：重新检查是否就绪（没就绪→就绪会重试当前曲目）
  if ((Number(state.sourceRevision) || 0) !== sourceCheckedRevision) void markSourceReady();
  // 自定义寄语字体：服务端下发的字体 URL 一变就重新注入 @font-face
  applyBlessingFont(state?.aiBlessing?.fontUrl || "");
  // 音量是房间级状态，最终落在主机的 <audio> 上。
  // 本地正在拖的 1.2 秒内不覆盖，否则滑块会被回包顶回旧值、手感像「拖不动」。
  if (isHost && Date.now() > volumeHoldUntil) {
    const target = currentVolume() / 100;
    if (Math.abs(audio.volume - target) > 0.01) audio.volume = target;
    const muted = target === 0;
    if (audio.muted !== muted) audio.muted = muted;
  }
  // 播放中阻止系统休眠：只有播放主机需要（只读端本来就没在解码音频）。
  // 用服务端的 status 而不是 audio.paused —— 页面刚打开时 audio 还没加载，
  // 但房间里其实在放，这时候同样不该让电脑睡下去。
  syncKeepAwake(
    isHost
    && keepAwakeEnabled()
    && state?.playback?.status === "playing"
    && Boolean(state?.playback?.current),
  );
  syncMediaSession(state?.playback?.current || null, state?.playback?.status === "playing");
  // 服务端档位被别的设备改过：本机没主动选过就跟着走（选过的话以本机为准）
  const serverQuality = String(state.playbackQuality || "");
  if (serverQuality && serverQuality !== lastServerQuality) {
    lastServerQuality = serverQuality;
    if (!localQuality) renderQuality();
  }
  const current = state.playback?.current || null;
  setRoomLabel();
  $("#userName").textContent = nickname || "播放主机";
  // 头像：播放主机显示「显示器+播放三角」图标，不再用「播」字；其他昵称仍显示首字
  const avatarNode = $("#userAvatar");
  const displayName = nickname || "播放主机";
  if (displayName === "播放主机") {
    avatarNode.innerHTML = HOST_AVATAR_ICON;
  } else {
    avatarNode.textContent = displayName.slice(0, 1);
  }
  // v25 · 账户按钮副标题：说清楚这台机器现在是什么身份（名字那行已经写了「播放主机」，这里不重复）
  const roleNode = $("#userRole");
  if (roleNode) {
    roleNode.textContent = isHost ? "本机 · 在线" : (role === "admin" ? "管理员 · 在线" : "访客 · 在线");
  }
  // v32 · 顶栏账户区只留图标：身份文字收进悬停提示，鼠标停上去能看到「播放主机 · 本机 · 在线」
  const userBtn = $("#btnUser");
  if (userBtn) userBtn.title = `${displayName} · ${roleNode ? roleNode.textContent : "在线"}`;

  if (current) {
    $("#trackTitle").textContent = current.title;
    $("#trackArtist").textContent = current.artist || "未知歌手";
  } else {
    $("#trackTitle").textContent = "等待播放";
    $("#trackArtist").textContent = "点「搜索」点一首歌";
  }
  // 点歌附言：显示在歌手下方，没填就完全隐藏（不占高度）
  const trackNoteEl = $("#trackNote");
  if (trackNoteEl) {
    const note = current ? String(current.note || "").trim() : "";
    trackNoteEl.innerHTML = note ? `${ICONS.note} ${escapeHtml(note)}` : "";
    trackNoteEl.classList.toggle("hidden", !note);
  }
  renderCover(current);
  // AI 寄语：服务端给的是绝对到期时间，这里用 state.serverTime 算剩余，切歌立即撤销
  if (window.YiqiBlessing) {
    window.YiqiBlessing.update(state.aiBlessing?.current, state.serverTime, current ? itemKey(current) : "");
    // 寄语空窗期：这首歌该配寄语（已开 + 已填 key + 非系统随机）但还没生成出来
    // → 显示「颜文字 + 歌词梗」加载占位、暂藏封面；没填 key / 系统随机则直接显示封面
    const ab = state.aiBlessing || {};
    const wantBlessing = !!current && current.type === "music"
      && current.requesterId !== "__popular__"
      && ab.enabled && ab.configured;
    const active = ab.current;
    const activeMatches = active && current && active.clientKey === itemKey(current);
    const ck = current ? itemKey(current) : "";
    // 重播同一首：playbackId 变了、clientKey 没变 → 清掉 seen，让这套时序重新走一遍
    const pid = state.playback?.playbackId || "";
    if (pid && lastBlessingPlaybackId && pid !== lastBlessingPlaybackId && ck) {
      window.YiqiBlessing.unseen(ck);
    }
    if (pid) lastBlessingPlaybackId = pid;
    // 只在「该配寄语 + 还没配过 + 寄语还没到 + 没失败过 + 这首歌刚切进来不久」时显示加载占位。
    // 播放已进行 20 秒以上的歌（重开沉浸模式 iframe、刷新页面、寄语早已播完）不再占位 ——
    // 页面新文档没有 seen 记忆，会把老歌误判成新歌，而服务端此时不会再生成寄语，封面会被黑块卡住。
    const startedAt = Number(state.playback?.startedAt) || 0;
    const serverNow = Number(state.serverTime) || Date.now();
    const playingLong = state.playback?.status === "playing" && startedAt > 0
      && serverNow - startedAt > 20_000;
    const failed = (ab.failedKeys || []).includes(ck);
    window.YiqiBlessing.setLoading(!!(wantBlessing && !playingLong && !activeMatches && !failed && !window.YiqiBlessing.seen(ck)), ck);
  }
  renderPlaylists();
  renderSettings();
  if (!$("#panelQueue").classList.contains("hidden")) renderQueueList();
  if (!$("#panelChart").classList.contains("hidden")) renderChart();
  renderPlaybackProgress();
  void applyPendingSeek();

  // current 可能为 null（服务刚启动时房间是待机状态）：不能直接读 current.type，
  // 否则首帧 renderState 抛异常会把整条 boot 链打断（SSE、流光 rAF、歌单加载全不启动）。
  const nextLyricKey = current ? itemKey(current) : "";
  if (nextLyricKey !== lyricItemKey) {
    lyricItemKey = nextLyricKey;
    lyricLines = [];
    lyricCustom = null;
    // v31：标记「歌词在路上」，底栏先显示呼吸微光而不是「无歌词」版式
    lyricPendingKey = current?.type === "music" ? nextLyricKey : "";
    // v11：换歌（含失败自动跳过）时立刻把歌词轨道清掉重建，
    // 否则 loadLyrics 异步返回前底部还挂着上一首的歌词，看起来就是「切歌才正常」。
    lyricTrackReset();
    renderPlaybackProgress();
    if (current?.type === "music") void loadLyrics(current, nextLyricKey);
  }

  // 换歌判定必须带 playbackId：单曲循环 / replay 只换 playbackId 也要重新播
  const nextPlaybackKey = current ? `${nextLyricKey}:${state.playback.playbackId || "legacy"}` : "";
  if (isHost && nextPlaybackKey !== currentKey) {
    currentKey = nextPlaybackKey;
    playbackRecoveryKey = nextLyricKey;
    playbackRecoveryCount = 0;
    playbackRecoveryInFlight = false;
    previewRejectedSources = new Set();
    activeResolvedSource = "";
    // 换歌回到用户选的档位：上一首因为卡顿降过档，不该带着降级状态进下一首
    if (qualityStepBack) { qualityStepBack = 0; renderQuality(); }
    stallWatch = createStallWatch();
    manualPause = false;
    clearTimeout(playbackFailureTimer);
    playbackFailureTimer = 0;
    void loadHostPlayback(current);
  } else if (!current && currentKey) {
    currentKey = "";
  }
}

async function loadLyrics(item, expectedKey) {
  lyricLines = [];
  if (!item || item.type !== "music") return;
  try {
    const data = await api("/api/lyrics", { method: "POST", body: JSON.stringify({ item }) });
    if (lyricItemKey !== expectedKey) return;
    // r79 · 服务端标明这份词是不是自定义的（上传 / 搜索选用）：记下来给「删除歌词」标签用
    lyricCustom = data.custom
      ? { kind: data.customKind || "upload", origin: data.customOrigin || "", uploader: data.customUploader || "" }
      : null;
    const parsed = window.YiqiLyrics.parse({
      lyric: data.lyric || "", tlyric: data.tlyric || "",
      yrc: data.yrc || "", ytlrc: data.ytlrc || "",
      title: item.title || "", translationEnabled: data.translationEnabled !== false,
    });
    lyricLines = parsed.lines || [];
    renderLyricCustomBar();
    renderPlaybackProgress();
  } catch { if (lyricItemKey === expectedKey) { lyricLines = []; lyricCustom = null; renderLyricCustomBar(); } }
  finally {
    // 无论成功失败，占位微光都可以让位了；失败路径没人主动触发渲染，这里补一次
    if (lyricPendingKey === expectedKey) {
      lyricPendingKey = "";
      if (lyricItemKey === expectedKey) renderPlaybackProgress();
    }
  }
}

/* ---------- 波形（W2 同款包络） ---------- */
(function buildWave() {
  const wave = $("#wave");
  const bars = [];
  for (let i = 0; i < 100; i += 1) {
    const t = i / 99;
    const envelope = Math.exp(-Math.pow((t - 0.30) / 0.17, 2)) * 0.95
      + Math.exp(-Math.pow((t - 0.63) / 0.13, 2)) * 0.65;
    const detail = 0.55 + 0.45 * Math.abs(Math.sin(i * 1.9) * Math.cos(i * 0.73));
    const height = Math.max(3, Math.round((4 + envelope * detail * 24)));
    bars.push(`<i style="height:${height}px"${height > 19 ? ' class="hot"' : ""}></i>`);
  }
  wave.innerHTML = bars.join("");
})();

/* ---------- 浮层 ---------- */
/**
 * 星河粒子在浮层打开时暂停：用 MutationObserver 统一监听几个大面积浮层的
 * hidden class，而不是去改 openPanel/closePanels/settings/admin/quit 每个开关
 * （入口太多，改一处漏一处）。只观察这些元素的 class，开销可忽略。
 */
const OVERLAY_SELECTORS = [
  "#panelSearch", "#panelChart", "#panelQueue", "#panelPlaza", "#panelPlaylist",
  "#panelSettings", "#panelDownload", "#adminOverlay", "#adminLoginMask", "#quitOverlay",
  "#lyricSearchLayer",
];
function syncOverlayState() {
  const any = OVERLAY_SELECTORS.some((sel) => {
    const el = $(sel);
    return el && !el.classList.contains("hidden");
  });
  document.body.classList.toggle("has-overlay", any);
}
function watchOverlays() {
  if (typeof MutationObserver !== "function") return;
  const nodes = OVERLAY_SELECTORS.map(($)).filter(Boolean);
  if (!nodes.length) return;
  const observer = new MutationObserver(() => syncOverlayState());
  for (const node of nodes) observer.observe(node, { attributes: true, attributeFilter: ["class"] });
  syncOverlayState();
}

const PANELS = { search: "panelSearch", chart: "panelChart", queue: "panelQueue", plaza: "panelPlaza", playlist: "panelPlaylist", history: "panelHistory" };
let activePanel = "";
function openPanel(name) {
  const id = PANELS[name];
  if (!id) return;
  // 一次只开一层
  Object.values(PANELS).forEach((panelId) => $(`#${panelId}`).classList.add("hidden"));
  $("#panelSettings").classList.add("hidden");
  $("#panelDownload").classList.add("hidden");
  activePanel = name;
  $(`#${id}`).classList.remove("hidden");
  // 搜索面板一打开就先拉历史，别等用户点进输入框才开始请求。
  if (name === "search") void loadSearchHistory();
  $$("#nav .pill").forEach((pill) => {
    const on = pill.dataset.panel === name;
    pill.classList.toggle("on", on);
    pill.classList.toggle("focus", on);
  });
  if (name === "queue") { lastQueueListKey = ""; renderQueueList(); }
  if (name === "chart") renderChart();
  if (name === "plaza") renderPlazaPanel();
  if (name === "history") void loadHistory();
  if (name === "search") setTimeout(() => $("#searchInput").focus(), 60);
}

/* ── 最近播放 ─────────────────────────────────────────────────────
   playback_history 从 v11 起就在攒数据（自动点歌靠它挑候选、列表循环靠它回填），
   但一直没给用户看的界面。这里把它显出来：同一首只算一条、带次数和相对时间。
   重播直接交给服务端 —— 它存着当时完整的条目，不用客户端重新解析音源。 */
let recentPlays = [];
let recentPlaysFetchedAt = 0;

function relativeTime(ts) {
  const value = Number(ts) || 0;
  if (!value) return "";
  const diff = Date.now() - value;
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  try {
    return new Date(value).toLocaleDateString("zh-CN", { month: "numeric", day: "numeric" });
  } catch { return ""; }
}

async function loadHistory(force = false) {
  const body = $("#historyBody");
  if (!body) return;
  // 刚拉过就复用，来回切浮层不该每次都打一次接口
  if (!force && recentPlays.length && Date.now() - recentPlaysFetchedAt < 5000) {
    renderHistory();
    return;
  }
  if (!recentPlays.length) body.innerHTML = `<div class="empty-state">正在读取播放记录…</div>`;
  try {
    const data = await api("/api/history?limit=100");
    recentPlays = Array.isArray(data.items) ? data.items : [];
    recentPlaysFetchedAt = Date.now();
  } catch (error) {
    body.innerHTML = `<div class="empty-state">${escapeHtml(error.message || "读取播放记录失败")}</div>`;
    return;
  }
  renderHistory();
}

function renderHistory() {
  const body = $("#historyBody");
  if (!body) return;
  const sub = $("#historySub");
  if (sub) sub.textContent = `共 ${recentPlays.length} 首 · 同一首只算一条`;
  if (!recentPlays.length) {
    body.innerHTML = `<div class="fav-empty"><span class="fav-empty-ico">${ICONS.music}</span>
      <b>还没有播放记录</b>
      <span>房间里放过一首歌之后，这里就会记下来，下次想重放直接点</span></div>`;
    return;
  }
  body.innerHTML = `<div class="rp-list">${recentPlays.map((entry, index) => {
    const title = escapeHtml(entry.title || "未知歌曲");
    const artist = escapeHtml(entry.artist || "未知歌手");
    const cover = entry.cover ? coverUrlFor({ cover: entry.cover, sourceKey: entry.sourceKey }) : "";
    const art = cover
      ? `<img src="${escapeHtml(cover)}" loading="lazy" alt="" referrerpolicy="no-referrer">`
      : `<i aria-hidden="true">${ICONS.music}</i>`;
    const plays = entry.plays > 1 ? ` · 听过 ${entry.plays} 次` : "";
    const when = relativeTime(entry.playedAt);
    return `<div class="rp-row" data-history-key="${escapeHtml(entry.key)}">
      <span class="rp-index">${index + 1}</span>
      <span class="rp-cover">${art}</span>
      <div class="rp-meta">
        <b class="rp-title">${title}</b>
        <span class="rp-sub">${artist}${plays}${when ? ` · ${when}` : ""}</span>
      </div>
      <button class="rp-act" type="button" data-requeue="${escapeHtml(entry.key)}">再点一次</button>
    </div>`;
  }).join("")}</div>`;
}
function closePanels() {
  Object.values(PANELS).forEach((panelId) => $(`#${panelId}`).classList.add("hidden"));
  $("#panelSettings").classList.add("hidden");
  $("#panelDownload").classList.add("hidden");
  hideSearchHistory();
  activePanel = "";
  $$("#nav .pill").forEach((pill) => {
    pill.classList.toggle("on", pill.dataset.panel === "home");
    pill.classList.toggle("focus", pill.dataset.panel === "home");
  });
}
/* TV 大屏沉浸模式：同源 iframe 载入 /tv， cinema.html 仍持有 audio，不重建播放会话。 */
function openImmersive() {
  if (immersiveOpen) return;
  immersiveOpen = true;
  closePanels();
  const overlay = $("#immersiveOverlay");
  const frame = $("#immersiveFrame");
  frame.src = `/tv?t=${Date.now()}`;
  overlay.classList.remove("hidden");
  $("#tbImmersive").classList.add("on");
  document.body.classList.add("immersive-open");
}
function closeImmersive() {
  if (!immersiveOpen) return;
  immersiveOpen = false;
  $("#immersiveOverlay").classList.add("hidden");
  $("#immersiveFrame").removeAttribute("src");
  $("#tbImmersive").classList.remove("on");
  document.body.classList.remove("immersive-open");
}
/* ---------- 搜索点歌 ---------- */
function renderSearchResults(songs, emptyText) {
  const box = $("#searchResults");
  if (!songs.length) {
    box.innerHTML = `<div class="empty-state">${escapeHtml(emptyText || "没有找到歌曲")}</div>`;
    return;
  }
  const limitState = queueLimitState();
  const atLimit = limitState.limited && limitState.left <= 0 && !(isHost || role === "admin");
  box.innerHTML = songs.map((song, index) => {
    const item = rememberSong(cleanItem(song));
    if (!item) return "";
    const art = coverUrlFor(item);
    const dur = item.duration ? fmtTime(parseDurationSeconds(item.duration)) : "";
    const meta = [item.artist, dur ? `· ${dur}` : ""].filter(Boolean).join(" ");
    const key = itemKey(item);
    const liked = isLikedSong(key);
    return `<article class="result-row" data-song-index="${index}">
      <div class="thumb">${art ? `<img src="${escapeHtml(art)}" alt="" loading="lazy" onerror="this.remove()">` : ICONS.music}</div>
      <div class="meta"><strong>${escapeHtml(item.title)}</strong><span>${escapeHtml(meta)}</span></div>
      <div class="row-acts">
        <span class="r-src">${escapeHtml(item.sourceName)}</span>
        <button class="rs-dl" type="button" data-dl-index="${index}" title="下载这首歌" aria-label="下载这首歌">${ICONS.download}</button>
        <button class="rs-fav${liked ? " on" : ""}" type="button" data-fav-song="${escapeHtml(key)}" title="${liked ? "取消喜欢" : "喜欢这首歌"}" aria-label="${liked ? "取消喜欢" : "喜欢这首歌"}">${heartSvg(liked)}</button>
        <button class="rs-next" type="button" data-add-next="${index}" title="插到下一首播放" aria-label="下一首播放"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V8.5m0 0-4 4m4-4 4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 4.6h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg></button>
        <button class="add" data-add="${index}"${atLimit ? " disabled" : ""}>${atLimit ? `已排 ${limitState.pending} 首` : "＋ 点歌"}</button>
      </div>
    </article>`;
  }).join("");
}
/* v11：搜索分两个区。音乐平台分区里 all 合并 QQ/网易/酷我/酷狗/咪咕；
   哔哩哔哩是独立分区，只查 B站，不混进「全部平台」。 */
let searchZone = "music";
function setSearchZone(zone) {
  searchZone = zone === "bili" ? "bili" : "music";
  const box = $("#searchZones");
  box.dataset.zone = searchZone;
  $$("#searchZones .sz").forEach((button) => {
    const on = button.dataset.zone === searchZone;
    button.classList.toggle("on", on);
    button.setAttribute("aria-selected", on ? "true" : "false");
  });
  $("#searchZoneHint").textContent = searchZone === "bili"
    ? "只搜 B站：视频 / 音频投稿，点歌后由播放主机解析"
    : "QQ / 网易云 / 酷我 / 酷狗 / 咪咕 合并搜索";
  $("#searchInput").placeholder = searchZone === "bili"
    ? "B站视频标题 / UP主，例如：周杰伦 现场"
    : "歌名 / 歌手，例如：我落泪情绪零碎 周杰伦";
  searchSeq += 1;
  if (searchResults.length) { searchResults = []; renderSearchResults([], "切换分区后按回车重新搜索"); }
}
let searchSeq = 0;

/* ── 搜索历史 ────────────────────────────────────────────────────
   房间级而不是本机：一起听的真相本来就在服务端，各端各存一份只会对不上。
   列表里带「谁搜的」——聚会场景下这比「热门搜索」有用得多。 */
let searchHistoryData = { items: [], hot: [] };
let searchHistorySeq = 0;
let searchHistoryCursor = -1;

async function loadSearchHistory() {
  const my = ++searchHistorySeq;
  try {
    const data = await api("/api/search/history");
    // 连点焦点时旧请求可能后回来，丢弃过期响应
    if (my !== searchHistorySeq) return;
    searchHistoryData = {
      items: Array.isArray(data?.items) ? data.items : [],
      hot: Array.isArray(data?.hot) ? data.hot : [],
    };
    renderSearchHistory();
    // 统一交给 showSearchHistory 判定：面板开着且输入框为空才展开，
    // 避免搜索执行后迟到的历史响应又把结果区第一行挤下去。
    showSearchHistory();
  } catch {
    // 没进房间 / 网络抖动：静默失败。为了个下拉去弹 toast 会打断搜索。
    hideSearchHistory();
  }
}

function renderSearchHistory() {
  const box = $("#searchHistory");
  if (!box) return;
  const { items, hot } = searchHistoryData;
  const clock = '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M8 4.6V8l2.3 1.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>';
  const fire = '<svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 1.8c2.2 2.1 3.6 3.6 3.6 5.9a3.6 3.6 0 0 1-7.2 0c0-1.1.5-2 1.2-2.9.2 1 .8 1.6 1.4 1.6.9 0 1.3-.9 1-4.6z" fill="currentColor"/></svg>';

  const rows = items.map((item, index) => `
    <div class="sh-row" role="option" data-term="${escapeHtml(item.term)}" data-index="${index}" aria-selected="false">
      <span class="sh-ico">${clock}</span>
      <span class="sh-term">${escapeHtml(item.term)}</span>
      ${item.userName ? `<span class="sh-who">${escapeHtml(item.userName)}</span>` : ""}
      <button class="sh-del" type="button" data-del="${item.id}" title="删掉这条" aria-label="删掉这条">
        <svg viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      </button>
    </div>`).join("");

  // 热词只在真的「热」的时候出现：只被搜过一次的词堆一排胶囊纯属噪声。
  const hotWords = hot.filter((entry) => Number(entry.count) >= 2).slice(0, 8);
  const hotBlock = hotWords.length >= 2
    ? `<div class="sh-head">${fire}<span>房间里搜得最多的</span></div>
       <div class="sh-tags">${hotWords.map((entry) => `<button type="button" class="sh-tag" data-tag="${escapeHtml(entry.term)}">${escapeHtml(entry.term)}</button>`).join("")}</div>`
    : "";

  if (!items.length && !hotBlock) {
    box.innerHTML = '<div class="sh-empty">还没有搜索记录。搜过的歌会留在这里，下次一点就出来。</div>';
  } else {
    box.innerHTML = `
      <div class="sh-head"><span>最近搜过</span><button type="button" class="sh-clear" data-clear-all>清空</button></div>
      ${rows || '<div class="sh-empty">还没有搜索记录</div>'}
      ${hotBlock ? `<div class="sh-sep"></div>${hotBlock}` : ""}`;
  }
  searchHistoryCursor = -1;
}

function showSearchHistory() {
  const box = $("#searchHistory");
  const panel = $("#panelSearch");
  const input = $("#searchInput");
  // 仅在空输入框时展开历史：一旦输入或搜索完成，历史就收起，
  // 让搜索结果第一行始终完整可见；异步拉取迟到也不会重新弹出。
  if (!box || !panel || panel.classList.contains("hidden") || (input && input.value.trim())) {
    hideSearchHistory();
    return;
  }
  box.classList.remove("hidden");
}

function hideSearchHistory() {
  const box = $("#searchHistory");
  if (!box) return;
  box.classList.add("hidden");
  searchHistoryCursor = -1;
}

function moveSearchCursor(delta) {
  const rows = [...$$("#searchHistory .sh-row")];
  if (!rows.length) return;
  searchHistoryCursor = (searchHistoryCursor + delta + rows.length) % rows.length;
  rows.forEach((row, index) => {
    const on = index === searchHistoryCursor;
    row.classList.toggle("is-cursor", on);
    row.setAttribute("aria-selected", on ? "true" : "false");
    if (on) row.scrollIntoView({ block: "nearest" });
  });
}

function pickSearchTerm(term) {
  const value = String(term || "").trim();
  if (!value) return;
  const input = $("#searchInput");
  input.value = value;
  hideSearchHistory();
  input.blur();
  void runSearch();
}

async function deleteSearchEntry(id) {
  try {
    const data = await api(`/api/search/history/${encodeURIComponent(id)}`, { method: "DELETE" });
    searchHistoryData = {
      items: Array.isArray(data?.items) ? data.items : [],
      hot: Array.isArray(data?.hot) ? data.hot : [],
    };
    renderSearchHistory();
  } catch (error) { toast(error.message); }
}

async function clearSearchHistory() {
  if (!await askConfirm({
    title: "清空搜索历史",
    detail: "房间里所有人搜过的词都会消失。不影响收藏和歌单。",
    okText: "清空",
  })) return;
  try {
    const data = await api("/api/search/history", { method: "DELETE" });
    searchHistoryData = {
      items: Array.isArray(data?.items) ? data.items : [],
      hot: Array.isArray(data?.hot) ? data.hot : [],
    };
    renderSearchHistory();
    toast("搜索历史已清空");
  } catch (error) { toast(error.message); }
}

async function runSearch(event) {
  if (searchComposing || event?.isComposing || event?.keyCode === 229) return;
  event?.preventDefault?.();
  hideSearchHistory();
  const query = $("#searchInput").value.trim();
  const platform = searchZone === "bili" ? "bili" : $("#searchPlatform").value;
  if (!query) { searchSeq += 1; renderSearchResults([], "输入歌名，回车开始搜索"); return; }
  const my = ++searchSeq;
  $("#searchResults").innerHTML = '<div class="empty-state">正在搜索…</div>';
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=${encodeURIComponent(platform)}`);
    // 快速连搜时旧请求可能后返回：丢弃过期响应，避免界面显示与输入框不符的结果。
    if (my !== searchSeq) return;
    // 请求成功才记历史：打错字的半截词不该占着列表；
    // 也不等结果条数 —— 搜不到的歌名往往正是下一轮要再试的。
    void api("/api/search/history", {
      method: "POST",
      body: JSON.stringify({ term: query, platform }),
    }).catch(() => {});
    searchResults = Array.isArray(data.songs) ? data.songs : [];
    renderSearchResults(searchResults, `没有找到「${query}」，换个关键词试试`);
  } catch (error) {
    if (my !== searchSeq) return;
    renderSearchResults([], error.message);
  }
}
async function addToQueue(index, { playNext = false } = {}) {
  const item = cleanItem(searchResults[index]);
  if (!item) return toast("这首歌的信息不完整");
  try {
    await api("/api/queue", {
      method: "POST",
      body: JSON.stringify({ item, ...(playNext ? { position: "next" } : {}) }),
    });
    toast(playNext ? `下一首放：《${item.title}》` : `已加入队列：《${item.title}》`);
  } catch (error) { toast(error.message); }
}

/* 每人排队上限：按钮上先写好「还剩 N 首」，别等点下去才被拒。
   管理员和播放主机不受限（服务端同样放行）。 */
function queueLimitState() {
  const limit = Number(state?.queuePerUserLimit) || 0;
  if (!limit) return { limited: false, limit: 0, pending: 0, left: Infinity };
  const pending = (state?.queue || []).filter((row) => row.requesterId === clientId).length;
  return { limited: true, limit, pending, left: Math.max(0, limit - pending) };
}

/* ---------- 管理员登录 + 控制室 iframe ---------- */
let adminOverlayOpen = false;
let adminLoginBusy = false;
function setAdminLoginStatus(text, isError = false) {
  lastSettingsSignature = "";
  const node = $("#adminLoginStatus");
  node.textContent = text || "";
  node.classList.toggle("error", Boolean(isError));
}
function openAdminLoginDialog() {
  $("#adminLoginUser").value = sessionStorage.getItem("yiqi-lan-admin-user") || "admin";
  $("#adminLoginPass").value = "";
  setAdminLoginStatus("");
  $("#adminLoginMask").classList.remove("hidden");
  setTimeout(() => $("#adminLoginPass").focus(), 80);
}
function closeAdminLoginDialog() { $("#adminLoginMask").classList.add("hidden"); }
function openAdminOverlay({ force = false } = {}) {
  if (force || !adminOverlayOpen) {
    $("#adminFrame").src = `/admin.html?embed=1&t=${Date.now()}`;
    adminOverlayOpen = true;
  }
  $("#adminOverlay").classList.remove("hidden");
}
function closeAdminOverlay() {
  $("#adminOverlay").classList.add("hidden");
  adminOverlayOpen = false;
  adminToken = sessionStorage.getItem("yiqi-lan-admin-token") || "";
  role = adminToken ? "admin" : "user";
}
function requestAdminLogin() {
  const stored = sessionStorage.getItem("yiqi-lan-admin-token") || "";
  if (stored) { adminToken = stored; role = "admin"; openAdminOverlay(); return; }
  openAdminLoginDialog();
}
async function submitAdminLogin(event) {
  event?.preventDefault?.();
  if (adminLoginBusy) return;
  const username = $("#adminLoginUser").value.trim();
  const password = $("#adminLoginPass").value;
  if (!username || !password) { setAdminLoginStatus("请输入账号和密码", true); return; }
  adminLoginBusy = true;
  $("#adminLoginSubmit").disabled = true;
  setAdminLoginStatus("登录中…");
  try {
    const data = await api("/api/admin/login", {
      method: "POST", body: JSON.stringify({ clientId, username, password }),
    });
    adminToken = data.token || "";
    sessionStorage.setItem("yiqi-lan-admin-token", adminToken);
    sessionStorage.setItem("yiqi-lan-admin-user", username);
    role = "admin";
    closeAdminLoginDialog();
    toast("管理员已登录，正在打开控制室");
    openAdminOverlay({ force: true });
  } catch (error) {
    setAdminLoginStatus(error?.message || "账号或密码错误", true);
    $("#adminLoginPass").select?.();
  } finally {
    adminLoginBusy = false;
    $("#adminLoginSubmit").disabled = false;
  }
}

/* ---------- 窗口状态（宿主回传） ---------- */
let windowTopmost = false;
let desktopLyricsVisible = false;
function handleHostMessage(event) {
  // 所有宿主消息都只来自同源页面（控制室 iframe / TV iframe / Electron 宿主）。
  // 之前只给 yiqi-immersive-esc 加了校验，其余消息任意 iframe 都能伪造来关控制室。
  if (event && event.origin && event.origin !== location.origin) return;
  let message = event?.data;
  if (!message) return;
  if (typeof message === "string") {
    // 控制室 iframe 的关闭消息走 window.postMessage
    if (message === "yiqi-admin-close") { closeAdminOverlay(); return; }
    try { message = JSON.parse(message); } catch { return; }
  }
  if (message?.type === "yiqi-admin-close") { closeAdminOverlay(); return; }
  // TV 大屏 iframe 里按 Esc：键盘事件不会冒泡到父页，用同源消息桥接回来。
  if (message?.type === "yiqi-immersive-esc" && event?.origin === location.origin) { closeImmersive(); return; }
  if (message?.type === "window-state") {
    windowTopmost = Boolean(message.topmost);
    $("#tbTopmost")?.classList.toggle("on", windowTopmost);
    $("#setTopmost").checked = windowTopmost;
    // frameless 窗口：右上角最大化/还原图标跟着窗口状态切换
    document.documentElement.classList.toggle("is-max", Boolean(message.maximized));
  }
  if (message?.type === "lyrics-state") {
    desktopLyricsVisible = Boolean(message.visible);
    $("#tbLyrics").classList.toggle("on", desktopLyricsVisible);
    $("#setLyrics").checked = desktopLyricsVisible;
  }
  // r70 · 桌面歌词控制条（YAQMC SurfaceControls）的上一首 / 播放暂停 / 下一首：
  // 主进程只转发 player-command，这里转去点主窗自己的按钮，保证走同一套
  // <audio>、manualPause 与「是不是播放主机」的校验逻辑。
  if (message?.type === "player-command") {
    const button =
      message.action === "prev" ? $("#btnPrev")
      : message.action === "next" ? $("#btnNext")
      : message.action === "toggle" ? $("#btnPlay")
      : null;
    if (button) button.click();
    return;
  }
  // r70 · 桌面歌词控制条的设置键：主进程唤起主窗后发 open-settings，打开设置并切页。
  if (message?.type === "open-settings") {
    const settings = $("#panelSettings");
    if (settings && settings.classList.contains("hidden")) $("#btnSettings").click();
    if (message.pane) showSetupPane(String(message.pane));
    return;
  }
}
window.addEventListener("message", handleHostMessage);
try { window.chrome?.webview?.addEventListener?.("message", handleHostMessage); } catch {}

/* ---------- 交互绑定 ---------- */
/* v14 · 窗口按钮（frameless 桌面宿主）：右上角三个键由页面画，点击走 preload 的
   electronAPI。浏览器 / WebView2 宿主不带 wco，整组是 display:none，碰不到这里。 */
(function bindWindowControls() {
  const minBtn = $("#winMin"), maxBtn = $("#winMax"), closeBtn = $("#winClose");
  if (!minBtn || !maxBtn || !closeBtn) return;
  const api = window.electronAPI;
  const syncMax = (value) => document.documentElement.classList.toggle("is-max", Boolean(value));
  if (api && typeof api.minimize === "function") {
    minBtn.onclick = () => api.minimize();
    maxBtn.onclick = () => api.maximize();
    closeBtn.onclick = () => (typeof window.__quitConfirm === "function" ? window.__quitConfirm() : api.close());
    try { api.isMaximized?.().then?.(syncMax); } catch {}
    try { api.onWindowState?.((state) => syncMax(state && state.maximized)); } catch {}
    // 双击标题栏空白处 = 最大化 / 还原（Windows 的老习惯）
    $(".topbar")?.addEventListener("dblclick", (event) => {
      if (event.target.closest("button, a, input, select, .nav, .topright, .win-ctl")) return;
      api.maximize();
    });
  } else {
    // 浏览器里带 ?wco=1 预览时按钮是死的，别让人以为点坏了
    [minBtn, maxBtn, closeBtn].forEach((btn) => btn.addEventListener("click", (event) => event.preventDefault()));
  }
})();

/* v-m31 · 退出确认浮层：✕ / Alt+F4 / 任务栏关闭都不再弹系统原生 MessageBox（灰扑扑一块，
   跟界面完全两张皮），改由页面画一块毛玻璃卡片。默认焦点在「取消」，Esc 直接取消，
   避免手滑把房间连带服务一起关掉。真退必须走 electronAPI.approveQuit()，主进程收到才 quit。 */
(function bindQuitConfirm() {
  const layer = $("#quitOverlay"), card = $("#quitCard");
  const minBtn = $("#quitMinimize"), cancelBtn = $("#quitCancel"), confirmBtn = $("#quitConfirm");
  if (!layer || !card || !minBtn || !cancelBtn || !confirmBtn) return;
  const btns = [minBtn, cancelBtn, confirmBtn];
  const api = window.electronAPI;
  let open = false;
  let lastFocus = null;

  const show = () => {
    if (open) return;
    open = true;
    lastFocus = document.activeElement;
    layer.classList.remove("hidden");
    requestAnimationFrame(() => cancelBtn.focus({ preventScroll: true }));
  };
  const hide = (notifyHost = true) => {
    if (!open) return;
    open = false;
    layer.classList.add("hidden");
    if (notifyHost) {
      try { api?.cancelQuit?.(); } catch {}
    }
    try { lastFocus?.focus?.({ preventScroll: true }); } catch {}
  };

  // 最小化：先收卡片、把宿主那边等待询问的闸门复位，再让窗口下去
  minBtn.onclick = () => {
    hide(true);
    try { api?.minimize?.(); } catch {}
  };
  cancelBtn.onclick = () => hide(true);
  confirmBtn.onclick = () => {
    // 浏览器里预览没有宿主可退，直接收卡片，别把人卡在浮层上
    if (!api || typeof api.approveQuit !== "function") { hide(false); return; }
    open = false;
    layer.classList.add("hidden");
    try { api.approveQuit(); } catch {}
  };
  // 点卡片外面 = 取消，跟系统对话框点边上一样
  layer.addEventListener("mousedown", (event) => {
    if (event.target === layer) hide(true);
  });
  layer.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide(true);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      // 焦点默认压在「取消」上，只有明确挪到某个按钮上，回车才等于点那个按钮
      const focusBtn = btns.find((btn) => btn === document.activeElement);
      if (focusBtn) focusBtn.click();
      else hide(true);
      return;
    }
    if (event.key === "Tab") {
      // 三个按钮之间循环，焦点别漏到背后的页面上
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      const at = btns.indexOf(document.activeElement);
      const base = at < 0 ? (event.shiftKey ? btns.length : -1) : at;
      btns[(base + step + btns.length) % btns.length].focus({ preventScroll: true });
    }
  });
  // 主进程拦下关窗后发来的询问：✕ / Alt+F4 / 任务栏右键关闭都会落到这里
  try { api?.onQuitConfirmRequest?.(() => show()); } catch {}
  window.__quitConfirm = show;
})();

// v23：置顶按钮从功能行撤掉（回到设置菜单的开关），这里留一个公用入口
// 给快捷菜单的「置顶」动作继续用。顶栏按钮不存在时静默跳过。
function toggleTopmost() {
  windowTopmost = !windowTopmost;
  $("#tbTopmost")?.classList.toggle("on", windowTopmost);
  $("#setTopmost").checked = windowTopmost;
  hostPost({ type: "window", action: "topmost", value: windowTopmost });
}
$("#tbLyrics").onclick = () => {
  desktopLyricsVisible = !desktopLyricsVisible;
  $("#tbLyrics").classList.toggle("on", desktopLyricsVisible);
  $("#setLyrics").checked = desktopLyricsVisible;
  if (!hostPost({ type: "lyrics", action: "toggle", value: desktopLyricsVisible })) {
    toast("桌面歌词需要 Windows 桌面版支持");
    desktopLyricsVisible = false;
    $("#tbLyrics").classList.remove("on");
    $("#setLyrics").checked = false;
  }
};
// v35 · 黑白模式的主入口：顶栏右上角那枚月亮/太阳按钮（齿轮左边），一键互换。
// 设置 → 窗口的「黑白模式」开关、功能菜单的「黑白模式互换」项也仍然可用。
$("#btnTheme").onclick = () => applyTheme(!themePaper);
// 兼容：旧模板若还留着底部的 #tbTheme 图标按钮，也照旧能点
const legacyThemeBtn = $("#tbTheme");
if (legacyThemeBtn) legacyThemeBtn.onclick = () => applyTheme(!themePaper);
// v63 · 快捷菜单已删（功能并入设置）；顶栏只留 TV 大屏沉浸入口
$("#tbImmersive").onclick = () => immersiveOpen ? closeImmersive() : openImmersive();

// 顶部导航
$("#nav").addEventListener("click", (event) => {
  const pill = event.target.closest(".pill");
  if (!pill) return;
  const name = pill.dataset.panel;
  if (name === "home") closePanels();
  else if (activePanel === name) closePanels();
  else openPanel(name);
});
$("#btnSettings").onclick = () => {
  const settings = $("#panelSettings");
  const willOpen = settings.classList.contains("hidden");
  closePanels();
  if (willOpen) {
    renderSettings();
    settings.classList.remove("hidden");
    // 上次停在「下载」页的话，打开时要自己拉一次数据（切页钩子不会触发）
    const activePane = $("#setupPanes .set-pane.on")?.dataset.pane;
    if (activePane === "download") void refreshCacheJobs();
    if (activePane === "about") void refreshAbout();
  } else {
    stopCachePoll();
  }
};
$("#btnUser").onclick = () => requestAdminLogin();
$$("[data-close]").forEach((button) => button.onclick = () => {
  $(`#${button.dataset.close}`).classList.add("hidden");
  if (button.dataset.close === "panelSettings") closePanels();
});
// v10 · 发现音乐分段：歌单（用户自制） / 排行榜（官方榜单）
$("#discoverTabs").addEventListener("click", (event) => {
  const button = event.target.closest("[data-discover]");
  if (button) setDiscoverTab(button.dataset.discover);
});

// 播放控制
$("#btnPrev").onclick = async () => {
  if (!state?.playback?.current) return toast("还没有在放的歌");
  try { await api("/api/playback/replay", { method: "POST", body: "{}" }); toast("已从头重播"); }
  catch (error) { toast(error.message); }
};
$("#btnPlay").onclick = async () => {
  if (!isHost) return toast("这个窗口不是播放主机");
  // 待机态（服务刚启动、没有正在放的歌）：直接对空 <audio> 调 play() 只会把状态错报成
  // playing 却没有任何声音。队列里有歌就从头开始放第一首，没歌才提示。
  if (!state?.playback?.current && !audio.currentSrc) {
    if (!(state?.queue || []).length) return toast("队列里还没有歌，先去点一首吧");
    try { await api("/api/playback/skip", { method: "POST", body: "{}" }); }
    catch (error) { toast(error.message); }
    return;
  }
  if (audio.paused) {
    manualPause = false;
    try {
      if (!audio.currentSrc && state?.playback?.current) await loadHostPlayback(state.playback.current);
      else await audio.play();
    } catch (error) {
      // 切歌 / 暂停打断上一次 play() 是正常现象，不弹英文报错
      if (error?.name !== "AbortError") toast(error.message);
    }
  } else {
    manualPause = true;
    audio.pause();
  }
};
$("#btnNext").onclick = async () => {
  if (!state?.playback?.current && !(state?.queue || []).length) return toast("队列里还没有歌");
  try { await api("/api/playback/skip", { method: "POST", body: "{}" }); }
  catch (error) { toast(error.message); }
};

/* ── 播放模式按钮 / 音量按钮 ──
   模式：点一下循环切换；音量：点开滑块 + 图标上滚轮直接调。
   音量滑块拖动用 120ms 防抖上报，避免每移动 1px 就广播一次房间状态。 */
$("#btnMode").addEventListener("click", cyclePlayMode);
$("#btnVolume").addEventListener("click", (event) => {
  event.stopPropagation();
  toggleVolumePop();
});
$("#btnVolume").addEventListener("wheel", (event) => {
  event.preventDefault();
  queueVolumePush(currentVolume() + (event.deltaY < 0 ? 5 : -5));
}, { passive: false });
$("#volRange").addEventListener("input", (event) => queueVolumePush(event.target.value));
$("#setVolume").addEventListener("input", (event) => queueVolumePush(event.target.value));
$("#setPlayMode").addEventListener("click", (event) => {
  const button = event.target.closest("[data-mode]");
  if (button) void setPlayModeRemote(button.dataset.mode);
});

/* ── 睡眠定时 ─────────────────────────────────────────────────────
   和管理页那个「定时关闭」不是一回事：那个到点退出程序（还会动电源），
   这个是「我睡着了，别一直放着」——只暂停，电脑该干嘛干嘛。
   纯本机定时器，只对播放主机有意义（只读端没有音频可停）。 */
const SLEEP_KEY = "yiqi-cinema-sleep-at";
let sleepTimerAt = Number(localStorage.getItem(SLEEP_KEY) || 0) || 0;
let sleepTickerId = 0;

function renderSleepTimer() {
  const note = $("#setSleepNote");
  const seg = $("#setSleep");
  const left = sleepTimerAt ? Math.max(0, sleepTimerAt - Date.now()) : 0;
  if (seg) {
    // 倒计时进行中时没有任何档位是「当前选中」的（还剩 23 分钟不属于任何一档），
    // 只有没定时的时候「关闭」才亮
    $$("#setSleep button").forEach((button) => {
      button.classList.toggle("on", !left && Number(button.dataset.sleep) === 0);
    });
  }
  if (!note) return;
  if (!left) {
    note.textContent = isHost
      ? "到点只暂停播放，不退出程序、不关电脑。放在客厅当背景声时用得上。"
      : "只有播放主机设这个才有用——别的那几台本来就不出声。";
    return;
  }
  const minutes = Math.ceil(left / 60_000);
  note.textContent = `还有 ${minutes} 分钟就暂停播放。想取消点「关闭」。`;
}

function tickSleepTimer() {
  if (!sleepTimerAt) return;
  if (Date.now() < sleepTimerAt) { renderSleepTimer(); return; }
  sleepTimerAt = 0;
  sleepTickerId && clearInterval(sleepTickerId);
  sleepTickerId = 0;
  try { localStorage.removeItem(SLEEP_KEY); } catch {}
  renderSleepTimer();
  if (isHost && state?.playback?.status === "playing") {
    $("#btnPlay").click();
    toast("睡眠定时到了，已经暂停");
  } else {
    toast("睡眠定时到了");
  }
}

function setSleepTimer(minutes) {
  const value = Math.max(0, Math.min(600, Number(minutes) || 0));
  if (!value) {
    sleepTimerAt = 0;
    try { localStorage.removeItem(SLEEP_KEY); } catch {}
    if (sleepTickerId) { clearInterval(sleepTickerId); sleepTickerId = 0; }
    renderSleepTimer();
    toast("睡眠定时已关闭");
    return;
  }
  sleepTimerAt = Date.now() + value * 60_000;
  try { localStorage.setItem(SLEEP_KEY, String(sleepTimerAt)); } catch {}
  if (sleepTickerId) clearInterval(sleepTickerId);
  sleepTickerId = setInterval(tickSleepTimer, 1000);
  renderSleepTimer();
  toast(`${value} 分钟后暂停播放`);
}

$("#setSleep")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-sleep]");
  if (!button) return;
  if (!isHost) return toast("只有播放主机设睡眠定时才有用");
  setSleepTimer(Number(button.dataset.sleep));
});
// 页面刷新/重新打开后接着倒计时
if (sleepTimerAt > Date.now()) {
  sleepTickerId = setInterval(tickSleepTimer, 1000);
} else if (sleepTimerAt) {
  sleepTimerAt = 0;
  try { localStorage.removeItem(SLEEP_KEY); } catch {}
}
// 点滑块以外的地方收起音量气泡（含 Esc）
document.addEventListener("click", (event) => {
  const pop = $("#volPop");
  if (!pop || pop.classList.contains("hidden")) return;
  if (event.target.closest("#volPop") || event.target.closest("#btnVolume")) return;
  toggleVolumePop(false);
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#volPop").classList.contains("hidden")) toggleVolumePop(false);
}, true);
$("#progress").onclick = (event) => {
  if (!isHost || !state?.playback?.current) return;
  if (!state.allowSeek) return toast("管理员尚未开启进度拖动");
  const rect = event.currentTarget.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
  const duration = Number(audio.duration) || Number(state.playback.duration) || 0;
  if (duration <= 0) return;
  api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position: ratio * duration }) })
    .catch((error) => toast(error.message));
};

// v12 · 平台分类：只看某个平台的歌单 / 榜单
$("#plFilters").addEventListener("click", (event) => {
  const button = event.target.closest("[data-platform]");
  if (button) setPlatformFilter(button.dataset.platform);
});
// v12 · 我的收藏：收藏歌单 / 喜欢的音乐 / 自建歌单 / 导入的歌单 四个分区
$("#plazaTabPls").onclick = () => setFavTab("playlists");
$("#plazaTabSongs").onclick = () => setFavTab("songs");
$("#plazaTabLists").onclick = () => setFavTab("lists");
// v13 · 我加的歌单：粘链接添加 / 整张移除
$("#plazaTabAdded").onclick = () => setFavTab("added");

// 最近播放（v63：菜单删除后，入口挪到设置 → 房间 → 快捷入口）
$("#btnOpenHistory").onclick = () => openPanel("history");
$("#historyReload").onclick = () => { void loadHistory(true); };
$("#historyBody").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-requeue]");
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    await api(`/api/history/${encodeURIComponent(button.dataset.requeue)}/requeue`, { method: "POST" });
    toast("已加进队列");
  } catch (error) {
    toast(error.message || "这首歌暂时点不了");
  } finally {
    button.disabled = false;
  }
});
$("#favAddForm").addEventListener("submit", (event) => {
  event.preventDefault();
  void addPlaylistFromLink($("#favAddUrl").value);
});
$("#plRemoveAdded").onclick = () => {
  const key = playlistDetail?.key || playlistDetailKey;
  if (isAddedPlaylistKey(key)) removeAddedPlaylist(key);
};
// v12 · 歌单详情标题栏：收藏 / 取消收藏这张歌单
$("#plFav").onclick = () => {
  const key = playlistDetail?.key || playlistDetailKey;
  if (!key) return;
  toggleFavPlaylistByKey(key);
};

// v8 · 歌单广场：首页歌单卡 + 广场浮层 + 一键导入
function bindCommunityImport(root) {
  root.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-import-community]");
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    void importCommunityPlaylist(button.dataset.importCommunity);
  });
}
bindCommunityImport($("#cards"));
bindCommunityImport($("#plazaBody"));
$("#cards").addEventListener("click", (event) => {
  // 本地歌曲分段（不是歌单卡）：点歌 / 红心都不该走到下面的歌单逻辑
  const localAdd = event.target.closest("[data-local-add]");
  if (localAdd) { event.stopPropagation(); void queueLocalSong(localAdd); return; }
  const localFav = event.target.closest("[data-fav-song]");
  if (localFav) {
    event.preventDefault();
    event.stopPropagation();
    toggleLikedByKey(localFav.dataset.favSong);
    return;
  }
  // 先处理封面右上角的爱心，别让它把歌单详情也一起打开
  const favButton = event.target.closest("[data-fav-playlist]");
  if (favButton) {
    event.preventDefault();
    event.stopPropagation();
    toggleFavPlaylistByKey(favButton.dataset.favPlaylist);
    return;
  }
  const card = event.target.closest(".card");
  if (!card) return;
  if (card.dataset.empty === "1") {
    // 平台筛选筛空了就退回全部，真的没数据才重新拉
    if (discoverCards().length) setPlatformFilter("all");
    else if (discoverTab === "chart") void loadChartPlaylists(true);
    else void loadPlaylists(true);
    return;
  }
  // 点歌单卡：打开这张歌单的曲目详情
  if (card.dataset.community) void openPlaylistDetail(card.dataset.community);
});
$("#plazaBody").addEventListener("click", (event) => {
  const favButton = event.target.closest("[data-fav-playlist]");
  if (favButton) {
    event.preventDefault();
    event.stopPropagation();
    toggleFavPlaylistByKey(favButton.dataset.favPlaylist);
    return;
  }
  const likeButton = event.target.closest("[data-fav-song]");
  if (likeButton) {
    event.preventDefault();
    event.stopPropagation();
    toggleLikedByKey(likeButton.dataset.favSong);
    return;
  }
  const queueButton = event.target.closest("[data-add-liked]");
  if (queueButton) { event.stopPropagation(); void queueLikedSong(queueButton.dataset.addLiked); return; }
  if (event.target.closest("[data-liked-all]")) { void queueAllLiked(); return; }
  if (event.target.closest("[data-liked-clear]")) { clearLikedSongs(); return; }
  const row = event.target.closest("[data-open-community]");
  if (row) { void openPlaylistDetail(row.dataset.openCommunity); return; }
  const card = event.target.closest(".card[data-community]");
  if (card) { void openPlaylistDetail(card.dataset.community); return; }
  // 自建歌单卡片 → 打开详情
  const userCard = event.target.closest("[data-user-list]");
  if (userCard) { void openPlaylistDetail(userListKey(userCard.dataset.userList)); return; }
});
// 新建歌单：表单是动态生成的，用委托接 submit（回车也能提交）
$("#plazaBody").addEventListener("submit", (event) => {
  if (event.target.id !== "newListForm") return;
  event.preventDefault();
  const input = $("#newListName");
  const name = input ? input.value : "";
  void createUserList(name).then((id) => {
    if (id && input) input.value = "";
  });
});
$("#btnRefreshPlaza").onclick = async () => {
  if (discoverTab === "chart") { await loadChartPlaylists(true); toast("已刷新排行榜"); }
  else { await loadPlaylists(true); toast("已换一批歌单"); }
};
// 歌单详情：整张导入 / 单曲入队
$("#plImportAll").addEventListener("click", () => {
  if (playlistDetailKey) void importCommunityPlaylist(playlistDetailKey);
});
// 自建歌单：重命名 / 删除（这两个按钮只在自建歌单的详情页出现）
$("#plRename").addEventListener("click", async () => {
  const list = findUserList(playlistDetailKey);
  if (!list) { toast("这个歌单已经不在了"); return; }
  const name = await askInput({ title: "给歌单改个名字", value: list.name, okText: "改名" });
  if (name === null) return;
  await renameUserList(list.id, name);
});
$("#plDelete").addEventListener("click", async () => {
  const list = findUserList(playlistDetailKey);
  if (!list) { toast("这个歌单已经不在了"); return; }
  await deleteUserList(list.id);
});
$("#plBody").addEventListener("click", async (event) => {
  // 自建歌单：把这首歌从当前歌单移出
  const removeButton = event.target.closest("[data-remove-song]");
  if (removeButton) {
    event.preventDefault();
    const list = findUserList(playlistDetailKey);
    if (list) void removeSongFromUserList(list.id, removeButton.dataset.removeSong);
    return;
  }
  const likeButton = event.target.closest("[data-fav-song]");
  if (likeButton) {
    event.preventDefault();
    toggleLikedByKey(likeButton.dataset.favSong);
    return;
  }
  const button = event.target.closest("[data-add-detail]");
  if (!button) return;
  const rank = Number(button.dataset.addDetail);
  const song = (Array.isArray(playlistDetail?.songs) ? playlistDetail.songs : [])[rank];
  const item = cleanItem(song);
  if (!item) return toast("这首歌的信息不完整");
  try {
    await api("/api/queue", { method: "POST", body: JSON.stringify({ item }) });
    toast(`已加入队列：《${item.title}》`);
  } catch (error) { toast(error.message); }
});
// 歌单详情曲目：双击点播 + 右键菜单
$("#plBody").addEventListener("dblclick", (event) => {
  if (event.target.closest("button")) return;
  const row = event.target.closest(".pd-row[data-detail-rank]");
  if (!row) return;
  const rank = Number(row.dataset.detailRank);
  const item = detailSongAt(rank);
  void enqueueDetailItem(item, { rank, row, event });
});
$("#plBody").addEventListener("contextmenu", (event) => {
  const row = event.target.closest(".pd-row[data-detail-rank]");
  if (!row) return;
  event.preventDefault();
  const rank = Number(row.dataset.detailRank);
  const item = detailSongAt(rank);
  if (!item) return;
  openSongCtx(event.clientX, event.clientY, {
    item, origin: "detail", rank,
    songKey: row.dataset.songKey || "",
  });
});
$("#cards").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const card = event.target.closest(".card");
  if (card) { event.preventDefault(); card.click(); }
});
$("#plazaBody").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  const row = event.target.closest("[data-open-community]");
  if (row) { event.preventDefault(); row.click(); }
});

// 搜索
// v58：中文输入法选词时按回车只是上屏，不能当成提交去搜——composition 期间记一下，runSearch 开头拦掉
let searchComposing = false;
$("#searchInput").addEventListener("compositionstart", () => { searchComposing = true; });
$("#searchInput").addEventListener("compositionend", () => { searchComposing = false; });
$("#searchForm").addEventListener("submit", runSearch);

/* 搜索历史下拉：focus 拉最新，输入时按前缀过滤，Esc / 点外面收起。
   用 mousedown 而不是 click —— blur 先于 click 触发，click 会点空。 */
$("#searchInput").addEventListener("focus", () => {
  showSearchHistory();
  void loadSearchHistory();
});
$("#searchInput").addEventListener("input", () => {
  const typed = $("#searchInput").value.trim();
  if (!typed) { showSearchHistory(); return; }
  // 有输入就收起：这时候用户要的是搜索结果，不是历史列表。
  hideSearchHistory();
});
$("#searchInput").addEventListener("keydown", (event) => {
  const box = $("#searchHistory");
  const open = box && !box.classList.contains("hidden");
  if (event.key === "Escape" && open) {
    event.preventDefault();
    hideSearchHistory();
    return;
  }
  if (!open) return;
  if (event.key === "Enter" && searchHistoryCursor >= 0) {
    const row = [...$$("#searchHistory .sh-row")][searchHistoryCursor];
    if (row) { event.preventDefault(); pickSearchTerm(row.dataset.term); return; }
  }
  if (event.key === "ArrowDown") {
    event.preventDefault();
    moveSearchCursor(1);
    return;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    moveSearchCursor(-1);
  }
});
$("#searchHistory").addEventListener("mousedown", (event) => {
  const del = event.target.closest("[data-del]");
  if (del) { event.preventDefault(); void deleteSearchEntry(del.dataset.del); return; }
  if (event.target.closest("[data-clear-all]")) { event.preventDefault(); void clearSearchHistory(); return; }
  const tag = event.target.closest("[data-tag]");
  if (tag) { event.preventDefault(); pickSearchTerm(tag.dataset.tag); return; }
  const row = event.target.closest("[data-term]");
  if (row) { event.preventDefault(); pickSearchTerm(row.dataset.term); }
});
document.addEventListener("mousedown", (event) => {
  // v31.4 · 历史框改成内联区块后也要豁免：点框内的删除/清空不该把框收掉
  if (!event.target.closest("#searchForm") && !event.target.closest("#searchHistory")) hideSearchHistory();
});
/* 「发现音乐」标题行上的常驻搜索：填词回车 → 打开搜索点歌浮层并直接搜，
   空着点「搜索」就只把浮层打开、光标落进输入框。 */
$("#discoverSearch").addEventListener("submit", (event) => {
  event.preventDefault();
  const quick = $("#discoverSearchInput");
  const query = quick.value.trim();
  openPanel("search");
  if (!query) {
    setTimeout(() => { const input = $("#searchInput"); input.focus(); }, 60);
    return;
  }
  $("#searchInput").value = query;
  void runSearch();
});
$("#searchZones").addEventListener("click", (event) => {
  const button = event.target.closest("[data-zone]");
  if (button) setSearchZone(button.dataset.zone);
});
$("#searchResults").addEventListener("click", (event) => {
  // 搜索结果里的 ♥ 以前没人接：`data-fav-song` 的委托只挂在 #plazaBody / #plBody 上，
  // 所以搜索页点红心「毫无反应」（收藏不进「喜欢的音乐」，图标也不变）。
  const fav = event.target.closest("[data-fav-song]");
  if (fav) {
    event.preventDefault();
    event.stopPropagation();
    toggleLikedByKey(fav.dataset.favSong);
    return;
  }
  const dl = event.target.closest("[data-dl-index]");
  if (dl) {
    void openDownloadPanel(cleanItem(searchResults[Number(dl.dataset.dlIndex)]));
    return;
  }
  const next = event.target.closest("[data-add-next]");
  if (next) {
    confirmPress(next);
    void addToQueue(Number(next.dataset.addNext), { playNext: true });
    return;
  }
  const button = event.target.closest("[data-add]");
  if (button) {
    confirmPress(button);
    void addToQueue(Number(button.dataset.add));
  }
});
// 本地歌曲浮层（原「排行榜与音源」）：点歌 / 红心 / 重新扫描
$("#chartBody").addEventListener("click", (event) => {
  const add = event.target.closest("[data-local-add]");
  if (add) { void queueLocalSong(add); return; }
  const fav = event.target.closest("[data-fav-song]");
  if (fav) {
    event.preventDefault();
    toggleLikedByKey(fav.dataset.favSong);
    return;
  }
  if (event.target.closest("[data-refresh-local]")) void loadLocalSongs(true);
});
/** 从队列移除一首（按钮与右键菜单共用）：DELETE 响应带回整份 state，立即重绘不等 SSE */
async function removeQueueItem(id, row) {
  if (row) { row.style.opacity = ".4"; row.style.pointerEvents = "none"; }
  try {
    const data = await api(`/api/queue/${encodeURIComponent(id)}`, { method: "DELETE" });
    lastQueueListKey = "";
    if (data?.state) renderState(data.state);
    else renderQueueList();
    toast("已从队列移除");
  } catch (error) {
    if (row) { row.style.opacity = ""; row.style.pointerEvents = ""; }
    toast(error.message);
  }
}
$("#queueList").addEventListener("click", async (event) => {
  const dl = event.target.closest("[data-download-queue]");
  if (dl) {
    const id = dl.dataset.downloadQueue;
    const item = (state?.queue || []).find((row) => String(row.queueId) === id) || state?.playback?.current;
    void openDownloadPanel(item);
    return;
  }
  const button = event.target.closest("[data-remove-queue]");
  if (button) await removeQueueItem(button.dataset.removeQueue, button.closest(".queue-row"));
});
/** 一键清空队列（播放主机 / 管理员）：只清等待播放的队列，不动正在播放的这首 */
async function clearQueue() {
  const count = (state?.queue || []).length;
  if (!count) { toast("队列本来就是空的"); return; }
  if (!await askConfirm({
    title: "清空队列",
    detail: `队列里等待播放的 ${count} 首歌都会删掉，正在播放的这首不受影响。`,
    okText: "清空队列",
    danger: true,
  })) return;
  const button = $("#btnClearQueue");
  if (button) button.disabled = true;
  try {
    const data = await api("/api/queue", { method: "DELETE" });
    lastQueueListKey = "";
    if (data?.state) renderState(data.state);
    else renderQueueList();
    toast(data?.cleared ? `已清空队列（${data.cleared} 首）` : "队列已清空");
  } catch (error) {
    if (button) button.disabled = false;
    toast(error.message || "清空队列失败");
  }
}
$("#btnClearQueue")?.addEventListener("click", () => { void clearQueue(); });

/* ════════════════════════════════════════════════════════════════
   v32 · 歌曲行交互：双击 + 右键菜单
   ────────────────────────────────────────────────────────────────
   双击搜索结果 = 点歌；双击歌词 = 从该句播放（没权限就复制该句）；
   右键歌曲 / 歌词行弹出上下文菜单。全部复用现有函数，不新增播放接口。
   ════════════════════════════════════════════════════════════════ */
let songCtxTarget = null; // { item, origin, index, queueId, lineText, lineTime }

function ctxCopyText(text, label) {
  if (!text) return;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => toast(label || "已复制")).catch(() => toast("复制失败"));
  } else toast("当前环境不支持复制");
}

/** 把某队列 id 提到队首（仅管理员/主机）：复用 order 接口，不碰播放主链路 */
async function queueMoveToTop(id) {
  const full = (state?.queue || []).map((row) => Number(row.queueId)).filter(Number.isInteger);
  const at = full.indexOf(Number(id));
  if (at <= 0) return;
  full.splice(at, 1);
  full.unshift(Number(id));
  try {
    const data = await api("/api/queue/order", { method: "PUT", body: JSON.stringify({ ids: full }) });
    if (data?.state) renderState(data.state);
    toast("已移到队首");
  } catch (error) { toast(error.message || "调整失败"); }
}

function buildSongCtxItems(target) {
  const items = [];
  const canManage = isHost || role === "admin";
  if (target.origin === "lyric") {
    items.push({ act: "seek", label: "从这句播放", icon: ICONS.play, needSeek: true });
    items.push({ act: "copyLine", label: "复制这句歌词", icon: ICONS.copy });
    return items;
  }
  const item = target.item;
  if (target.origin === "search") {
    items.push({ act: "add", label: "点歌", icon: ICONS.plus });
    items.push({ act: "addNext", label: "下一首播放", icon: ICONS.next });
  } else if (target.origin === "detail") {
    // 歌单详情曲目：点播 + 直接存当前歌单（自建歌单时）
    items.push({ act: "add", label: "点播这首歌", icon: ICONS.play });
    items.push({ act: "addNext", label: "下一首播放", icon: ICONS.next });
    if (findUserList(playlistDetailKey)) {
      items.push({ act: "toCurrent", label: "存入当前歌单", icon: ICONS.save });
    }
    if (target.songKey && findUserList(playlistDetailKey)) {
      items.push({ act: "removeFromList", label: "从这个歌单移出", icon: ICONS.x, danger: true });
    }
  } else {
    items.push({ act: "toTop", label: "移到队首", icon: ICONS.top, needManage: true });
  }
  if (canDownload() && downloadEnabledNow()) items.push({ act: "download", label: "下载这首歌", icon: ICONS.download });
  items.push({ act: "fav", label: isLikedSong(itemKey(item)) ? "取消喜欢" : "喜欢这首歌", icon: heartSvg(isLikedSong(itemKey(item))) });
  items.push({ act: "copyName", label: "复制歌名", icon: ICONS.copy });
  if (target.origin === "queue" && canManage) items.push({ act: "remove", label: "从队列移除", icon: ICONS.x, danger: true });
  return items;
}

function closeSongCtx() {
  $("#songCtx")?.classList.add("hidden");
  songCtxTarget = null;
}

function openSongCtx(x, y, target) {
  const menu = $("#songCtx");
  if (!menu) return;
  songCtxTarget = target;
  const canManage = isHost || role === "admin";
  const items = buildSongCtxItems(target).filter((entry) => {
    if (entry.needManage && !canManage) return false;
    if (entry.needSeek && !(canManage || state?.allowSeek)) return false;
    return true;
  });
  if (!items.length) { closeSongCtx(); return; }
  menu.innerHTML = `<div class="ctx-title">${escapeHtml((target.item?.title || target.lineText || "").slice(0, 22))}</div>`
    + items.map((entry) => `<button type="button" role="menuitem" data-ctx-act="${entry.act}"${entry.danger ? ' class="danger"' : ""}><i>${entry.icon}</i><span>${escapeHtml(entry.label)}</span></button>`).join("");
  menu.classList.remove("hidden");
  // 贴边收起：先显示测量再定位，避免出屏
  const rect = menu.getBoundingClientRect();
  const px = Math.max(6, Math.min(x, window.innerWidth - rect.width - 6));
  const py = Math.max(6, Math.min(y, window.innerHeight - rect.height - 6));
  menu.style.left = `${px}px`;
  menu.style.top = `${py}px`;
}

function songCtxAction(act) {
  const target = songCtxTarget;
  closeSongCtx();
  if (!target) return;
  const item = target.item;
  switch (act) {
    case "add":
      if (target.origin === "detail") void enqueueDetailItem(item, { rank: target.rank });
      else void addToQueue(target.index);
      break;
    case "addNext":
      if (target.origin === "detail") void enqueueDetailItem(item, { playNext: true, rank: target.rank });
      else void addToQueue(target.index, { playNext: true });
      break;
    case "toTop": void queueMoveToTop(target.queueId); break;
    case "toCurrent": {
      const list = findUserList(playlistDetailKey);
      if (list && item) void addSongsToUserList(list.id, [item]);
      break;
    }
    case "removeFromList": {
      const list = findUserList(playlistDetailKey);
      if (list && target.songKey) void removeSongFromUserList(list.id, target.songKey);
      break;
    }
    case "download": void openDownloadPanel(item); break;
    case "fav": if (item) toggleLikedByKey(itemKey(item)); break;
    case "copyName": ctxCopyText(item?.title || "", "已复制歌名"); break;
    case "remove": void removeQueueItem(target.queueId, null); break;
    case "copyLine": ctxCopyText(target.lineText || "", "已复制歌词"); break;
    case "seek":
      if (Number.isFinite(target.lineTime)) {
        void api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position: target.lineTime }) })
          .then(() => toast("已跳到这句")).catch((error) => toast(error.message));
      }
      break;
    default: break;
  }
}

// 搜索结果行：双击点歌 + 右键菜单（按钮上不触发，保留各自的单击行为）
$("#searchResults").addEventListener("dblclick", (event) => {
  if (event.target.closest("button")) return;
  const row = event.target.closest("[data-song-index]");
  if (!row) return;
  tapFeedback(row);
  void addToQueue(Number(row.dataset.songIndex));
});
$("#searchResults").addEventListener("contextmenu", (event) => {
  const row = event.target.closest("[data-song-index]");
  if (!row) return;
  event.preventDefault();
  const index = Number(row.dataset.songIndex);
  const item = cleanItem(searchResults[index]);
  if (item) openSongCtx(event.clientX, event.clientY, { item, origin: "search", index });
});

// 队列行：双击提到队首（主机/管理员）+ 右键菜单
$("#queueList").addEventListener("dblclick", (event) => {
  if (event.target.closest("button")) return;
  if (!(isHost || role === "admin")) return;
  const row = event.target.closest("[data-queue-row]");
  if (!row) return;
  tapFeedback(row);
  void queueMoveToTop(row.dataset.queueRow);
});
// v58：键盘可达——行本身聚焦后 Enter / 空格 等同双击「移到队首」；行内按钮自己的键不抢
$("#queueList").addEventListener("keydown", (event) => {
  if (event.key !== "Enter" && event.key !== " ") return;
  if (event.target.closest("button")) return;
  if (!(isHost || role === "admin")) return;
  const row = event.target.closest("[data-queue-row]");
  if (!row || event.target !== row) return;
  event.preventDefault();
  tapFeedback(row);
  void queueMoveToTop(row.dataset.queueRow);
});
$("#queueList").addEventListener("contextmenu", (event) => {
  const row = event.target.closest("[data-queue-row]");
  if (!row) return;
  event.preventDefault();
  const queueId = row.dataset.queueRow;
  const item = (state?.queue || []).find((entry) => String(entry.queueId) === queueId);
  if (item) openSongCtx(event.clientX, event.clientY, { item, origin: "queue", queueId });
});

// 歌词行：双击从该句播放 + 右键菜单
$("#lyricsView").addEventListener("dblclick", (event) => {
  const row = event.target.closest(".lyric-row[data-index]");
  if (!row) return;
  const line = lyricTrack.lines?.[Number(row.dataset.index)];
  if (!line) return;
  const text = String(line.text || "").trim();
  const time = Number(line.time);
  if (isHost || state?.allowSeek) {
    if (Number.isFinite(time)) {
      void api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position: time }) })
        .then(() => toast("已跳到这句")).catch(() => ctxCopyText(text, "已复制歌词"));
      return;
    }
  }
  ctxCopyText(text, "已复制歌词");
});
$("#lyricsView").addEventListener("contextmenu", (event) => {
  const row = event.target.closest(".lyric-row[data-index]");
  if (!row) return;
  event.preventDefault();
  const line = lyricTrack.lines?.[Number(row.dataset.index)];
  if (!line) return;
  openSongCtx(event.clientX, event.clientY, {
    origin: "lyric",
    lineText: String(line.text || "").trim(),
    lineTime: Number(line.time),
    item: { title: String(line.text || "").trim() },
  });
});

// 菜单自身点击 + 全局关闭（点外面 / 滚动 / Esc）
$("#songCtx")?.addEventListener("click", (event) => {
  const button = event.target.closest("[data-ctx-act]");
  if (button) songCtxAction(button.dataset.ctxAct);
});
document.addEventListener("pointerdown", (event) => {
  if (!event.target.closest("#songCtx")) closeSongCtx();
}, true);
window.addEventListener("scroll", closeSongCtx, true);
window.addEventListener("blur", closeSongCtx);

// 设置
// 单曲循环已并入「播放模式」四档（见 #setPlayMode），旧的 #setRepeat 开关随 HTML 一起删掉
$("#setLyrics").onchange = (event) => {
  desktopLyricsVisible = event.target.checked;
  $("#tbLyrics").classList.toggle("on", desktopLyricsVisible);
  hostPost({ type: "lyrics", action: desktopLyricsVisible ? "show" : "hide" });
};
$("#setTopmost").onchange = (event) => {
  windowTopmost = event.target.checked;
  $("#tbTopmost")?.classList.toggle("on", windowTopmost);
  hostPost({ type: "window", action: "topmost", value: windowTopmost });
};
$("#setTheme").onchange = (event) => applyTheme(event.target.checked);

/* v25 · 设置窗：左栏分类切换右栏分页。记住上次看的那页（关掉再开停在原地）。 */
const SETUP_PANE_KEY = "yiqi-cinema-setup-pane";
const SETUP_PANE_SUBS = {
  room: "房间信息与访客入口",
  play: "音质、播放模式与定时",
  lyric: "底栏逐字歌词的外观与对齐",
  trans: "竖排翻译轨道的样式",
  blessing: "AI 寄语开关、风格与字体",
  window: "桌面歌词、置顶与黑白模式",
  general: "启动行为、界面缩放与重置",
  keys: "键盘快捷键与按键对照",
  download: "缓存目录与离线下载",
  about: "版本、更新与数据位置",
};
// v59 · PanelUI 皮肤：设置面板头部的大标题与序号胶囊跟着当前分类走
const SETUP_PANE_TITLES = {
  room: "房间", play: "播放", lyric: "流光歌词", trans: "歌词翻译", blessing: "AI 寄语",
  window: "窗口", general: "通用", keys: "快捷键", download: "下载", about: "关于",
};
function showSetupPane(name) {
  const panes = $$("#setupPanes .set-pane");
  if (!panes.length) return;
  const valid = panes.some((pane) => pane.dataset.pane === name);
  const target = valid ? name : "room";
  panes.forEach((pane) => pane.classList.toggle("on", pane.dataset.pane === target));
  let activeButton = null;
  const navButtons = $$("#setupNav button");
  navButtons.forEach((button) => {
    const active = button.dataset.pane === target;
    button.classList.toggle("on", active);
    if (active) {
      button.setAttribute("aria-current", "page");
      activeButton = button;
    } else {
      button.removeAttribute("aria-current");
    }
  });
  const sub = $("#setupSub");
  if (sub) sub.textContent = SETUP_PANE_SUBS[target] || "";
  const title = $("#setupTitle");
  if (title) title.textContent = SETUP_PANE_TITLES[target] || "设置";
  const idx = $("#setupIdx");
  if (idx) {
    const at = navButtons.findIndex((button) => button.dataset.pane === target);
    const pad = (n) => String(n).padStart(2, "0");
    idx.textContent = `${pad((at < 0 ? 0 : at) + 1)} / ${pad(navButtons.length)}`;
  }
  try { sessionStorage.setItem(SETUP_PANE_KEY, target); } catch {}
  const box = $("#setupPanes");
  if (box) box.scrollTop = 0;
  // 设置窗打开时，键盘切换/窄窗横向导航都要保证当前项露在可视区里。
  if (activeButton && !$("#panelSettings").classList.contains("hidden")) {
    try { activeButton.scrollIntoView({ block: "nearest", inline: "nearest" }); } catch {}
  }
}
$$("#setupNav button").forEach((button) => {
  button.onclick = () => showSetupPane(button.dataset.pane);
});
// 方向键在分类之间移动（和浏览器标签页一样的习惯）：焦点跟着走，同时切页。
$("#setupNav")?.addEventListener("keydown", (event) => {
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const buttons = $$("#setupNav button");
  const current = buttons.indexOf(document.activeElement);
  if (current < 0) return;
  event.preventDefault();
  let next = current;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = buttons.length - 1;
  else {
    const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
    next = (current + (forward ? 1 : -1) + buttons.length) % buttons.length;
  }
  buttons[next].focus();
  buttons[next].click();
});
try { showSetupPane(sessionStorage.getItem(SETUP_PANE_KEY) || "room"); } catch { showSetupPane("room"); }

/* v59 · 设置面板：图标栏按钮补 title（文字标签在皮肤里隐藏了），头部时钟每秒走字 */
$$("#setupNav button").forEach((button) => {
  const label = button.querySelector("span")?.textContent?.trim();
  if (label && !button.title) button.title = label;
});
(function setupClockTick() {
  const clock = $("#setupClock");
  if (!clock) return;
  const tick = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    clock.textContent = `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  };
  tick();
  setInterval(tick, 1000);
})();

/* ════════════════════════════════════════════════════════════════
   v27 · 设置窗补页：通用 / 快捷键 / 关于
   ────────────────────────────────────────────────────────────────
   三页共用一条原则：**页面只负责表达意图，能不能做由宿主说了算**。
   浏览器里打开（没有 window.electronAPI）时，开机自启 / 收进托盘
   这类能力整行隐藏，而不是留个点了没反应的开关。
   ════════════════════════════════════════════════════════════════ */

const UI_SCALE_KEY = "yiqi-cinema-ui-scale";
const CLOSE_ACTION_KEY = "yiqi-cinema-close-action";
const HOTKEYS_KEY = "yiqi-cinema-hotkeys";
const UI_SCALES = [0.8, 0.9, 1, 1.1, 1.25];
/** 「关于」页展示的界面版本号，跟 cinema.html 里的 ?v= 一起改。 */
const APP_BUILD = "20261230-r79";

let uiScale = 1;
let hotkeysEnabled = true;

/**
 * 界面缩放。桌面壳走 webFrame（只缩放渲染帧，不动系统缩放），
 * 浏览器里退回 CSS zoom —— 没有壳的时候也得能放大字。
 */
function applyUiScale(value, options = {}) {
  const wanted = Number(value);
  const scale = UI_SCALES.includes(wanted) ? wanted : 1;
  uiScale = scale;
  const api = window.electronAPI;
  if (api?.setZoom) api.setZoom(scale);
  else document.documentElement.style.zoom = scale === 1 ? "" : String(scale);
  if (options.persist !== false) {
    try { localStorage.setItem(UI_SCALE_KEY, String(scale)); } catch {}
    try { void api?.setUiPrefs?.({ uiScale: scale }); } catch {}
  }
  $$("#setUiScale button").forEach((button) => {
    button.classList.toggle("on", Number(button.dataset.scale) === scale);
  });
}

/** 关窗行为：ask = 弹确认框（旧行为），tray = 收进托盘继续放歌。 */
function closeActionPref() {
  try { return localStorage.getItem(CLOSE_ACTION_KEY) === "tray" ? "tray" : "ask"; } catch { return "ask"; }
}
function setCloseActionPref(action, options = {}) {
  const value = action === "tray" ? "tray" : "ask";
  try { localStorage.setItem(CLOSE_ACTION_KEY, value); } catch {}
  // 真正执行拦截的是主进程，所以必须落到 ui-prefs（userData），
  // 只写 localStorage 会因为页面端口每次启动都变而失效。
  // 初始化时用 persist:false 只同步控件，别把「还没读到」当成「用户选了 ask」写回去。
  if (options.persist !== false) {
    try { void window.electronAPI?.setUiPrefs?.({ closeAction: value }); } catch {}
  }
  const box = $("#setCloseTray");
  if (box) box.checked = value === "tray";
}

async function refreshAutoLaunch() {
  const api = window.electronAPI;
  const row = $("#rowAutoLaunch");
  if (!row) return;
  if (!api?.getAutoLaunch) {
    // 浏览器里既没有开机自启也没有托盘，整组收起来 —— 只留一个点了没反应的
    // 开关、或者一个空卡片配一段说明，都比不显示更让人困惑。
    $("#groupLaunch")?.classList.add("hidden");
    return;
  }
  $("#groupLaunch")?.classList.remove("hidden");
  row.classList.remove("hidden");
  $("#rowCloseTray")?.classList.remove("hidden");
  const note = $("#setLaunchNote");
  if (note) note.textContent = "关掉窗口只是把窗口收进托盘，歌照放、房间照在，手机端不受影响；真要退出用托盘右键里的「退出 一起听」。托盘建不出来的时候会自动退回原来的退出确认框，不会把窗口藏丢。";
  try {
    const info = await api.getAutoLaunch();
    const box = $("#setAutoLaunch");
    if (box) box.checked = Boolean(info?.enabled);
  } catch {}
}

// ── 通用页 ────────────────────────────────────────────────────
$("#setUiScale").addEventListener("click", (event) => {
  const button = event.target.closest("[data-scale]");
  if (button) applyUiScale(button.dataset.scale);
});
$("#setAutoLaunch").onchange = async (event) => {
  const api = window.electronAPI;
  if (!api?.setAutoLaunch) return;
  const wanted = event.target.checked;
  try {
    const result = await api.setAutoLaunch(wanted);
    if (!result?.ok) {
      event.target.checked = !wanted;
      toast("开机自启没设置成功，可能是安全软件拦了");
      return;
    }
    // 以系统回执为准：用户可能在任务管理器里关过启动项，勾选要跟实际一致。
    event.target.checked = Boolean(result.enabled);
    toast(result.enabled ? "已加入开机启动" : "已取消开机启动");
  } catch {
    event.target.checked = !wanted;
    toast("开机自启没设置成功");
  }
};
$("#setCloseTray").onchange = (event) => {
  setCloseActionPref(event.target.checked ? "tray" : "ask");
};
$("#btnResetLook").onclick = async () => {
  const ok = await askConfirm({
    title: "恢复默认外观",
    detail: "流光歌词、歌词翻译、界面缩放都会回到出厂值。房间里的歌、队列、收藏都不受影响。",
    okText: "恢复默认",
  });
  if (!ok) return;
  // 直接复用两页各自的重置按钮，省得把「默认值」抄第二遍再走样。
  $("#btnLyricReset").click();
  $("#btnTransReset").click();
  applyUiScale(1);
  toast("外观已恢复默认");
};
$("#btnResetAllPrefs").onclick = async () => {
  const ok = await askConfirm({
    title: "清空本机偏好",
    detail: "这台机器上记住的界面偏好都会忘掉（含窗口位置、下载目录），下次打开跟第一次一样。房间数据在服务器上，不会丢。",
    okText: "清空",
    danger: true,
  });
  if (!ok) return;
  const api = window.electronAPI;
  try {
    if (api?.setUiPrefs) {
      await api.setUiPrefs({
        fluxStyle: {}, transStyle: {}, uiScale: 1, closeAction: "ask",
        theme: null, customFont: null, downloadDir: "", lastZone: "", lastPlatform: "",
      });
    }
  } catch {}
  try {
    for (const key of [UI_SCALE_KEY, CLOSE_ACTION_KEY, HOTKEYS_KEY, FLUX_STYLE_KEY, TRANS_STYLE_KEY]) {
      localStorage.removeItem(key);
    }
  } catch {}
  toast("已清空本机偏好，重启后完全生效");
};

// ── 快捷键 ────────────────────────────────────────────────────
/**
 * 只列真正实现的键，不列「未来会有」的键 —— 设置页写得再漂亮，
 * 按下去没反应比没有更糟。
 * caps 是给人看的键帽，match 是自己判定的（避免键码写法各平台差异）。
 */
function nudgeSeek(delta) {
  if (!isHost) return toast("这个窗口不是播放主机");
  if (!state?.playback?.current) return;
  if (!state.allowSeek) return toast("管理员尚未开启进度拖动");
  const duration = Number(audio.duration) || Number(state.playback.duration) || 0;
  if (duration <= 0) return;
  const target = Math.max(0, Math.min(duration - 0.4, (audio.currentTime || 0) + delta));
  api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position: target }) })
    .catch((error) => toast(error.message));
}

const HOTKEYS = [
  {
    caps: ["Space"], name: "播放 / 暂停", tag: "主机",
    match: (e) => e.code === "Space",
    run: () => { if (!isHost) return toast("这个窗口不是播放主机"); $("#btnPlay").click(); },
  },
  {
    caps: ["←"], name: "后退 5 秒", tag: "需开进度拖动",
    match: (e) => e.key === "ArrowLeft" && !e.ctrlKey,
    run: () => nudgeSeek(-5),
  },
  {
    caps: ["→"], name: "前进 5 秒", tag: "需开进度拖动",
    match: (e) => e.key === "ArrowRight" && !e.ctrlKey,
    run: () => nudgeSeek(5),
  },
  {
    caps: ["↑"], name: "音量 +5",
    match: (e) => e.key === "ArrowUp",
    run: () => queueVolumePush(currentVolume() + 5),
  },
  {
    caps: ["↓"], name: "音量 −5",
    match: (e) => e.key === "ArrowDown",
    run: () => queueVolumePush(currentVolume() - 5),
  },
  {
    caps: ["Ctrl", "→"], name: "下一首", tag: "主机",
    match: (e) => e.key === "ArrowRight" && e.ctrlKey,
    run: () => { if (isHost) $("#btnNext").click(); },
  },
  {
    caps: ["Ctrl", "←"], name: "重播当前歌曲", tag: "主机",
    match: (e) => e.key === "ArrowLeft" && e.ctrlKey,
    run: () => { if (isHost) $("#btnPrev").click(); },
  },
  {
    caps: ["M"], name: "切换播放模式",
    match: (e) => e.code === "KeyM",
    run: () => cyclePlayMode(),
  },
  {
    caps: ["L"], name: "桌面歌词开 / 关", tag: "桌面版",
    match: (e) => e.code === "KeyL",
    run: () => { hostPost({ type: "lyrics", action: "toggle" }); },
  },
  {
    caps: ["F"], name: "沉浸模式开 / 关", tag: "Esc 退出",
    match: (e) => e.code === "KeyF",
    run: () => { if (immersiveOpen) closeImmersive(); else openImmersive(); },
  },
  {
    caps: ["/"], name: "跳到搜索",
    match: (e) => e.key === "/",
    run: () => { openPanel("search"); },
  },
  {
    caps: ["Ctrl", ","], name: "打开设置",
    match: (e) => e.key === "," && e.ctrlKey,
    run: () => $("#btnSettings").click(),
  },
];

function renderKeysTable() {
  const box = $("#keysTable");
  if (!box) return;
  const plus = '<span class="k-plus">+</span>';
  box.innerHTML = HOTKEYS.map((item) => {
    const caps = item.caps.map((cap) => `<span class="keycap${cap.length > 2 ? " wide" : ""}">${escapeHtml(cap)}</span>`).join(plus);
    const tag = item.tag ? `<i>${escapeHtml(item.tag)}</i>` : "";
    return `<div class="k-row"><div class="k-name"><span>${escapeHtml(item.name)}</span>${tag}</div><div class="k-caps">${caps}</div></div>`;
  }).join("");
  box.classList.toggle("is-off", !hotkeysEnabled);
}

/** 输入框里打字、浮层开着、沉浸模式里都不抢键 —— 抢了就是 bug。 */
function hotkeyBlocked() {
  if (!hotkeysEnabled) return true;
  if (document.body.classList.contains("has-overlay")) return true;
  if (immersiveOpen) return true;
  const el = document.activeElement;
  if (el && el !== document.body) {
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable) return true;
  }
  return false;
}

document.addEventListener("keydown", (event) => {
  if (event.defaultPrevented) return;
  if (event.altKey || event.metaKey || event.shiftKey) return;
  if (hotkeyBlocked()) return;
  for (const item of HOTKEYS) {
    if (!item.match(event)) continue;
    // `/` 不拦的话会往文档里打斜杠，其余键本来也没默认行为，拦了更保险。
    event.preventDefault();
    try { item.run(); } catch (error) { console.warn("[hotkey]", item.name, error); }
    return;
  }
});

$("#setHotkeys").onchange = (event) => {
  hotkeysEnabled = Boolean(event.target.checked);
  try { localStorage.setItem(HOTKEYS_KEY, hotkeysEnabled ? "1" : "0"); } catch {}
  renderKeysTable();
};

// ── 通用页：阻止休眠 ──────────────────────────────────────────
function renderKeepAwake() {
  const box = $("#setKeepAwake");
  if (box) box.checked = keepAwakeEnabled();
  const note = $("#setKeepAwakeNote");
  // 浏览器里 Wake Lock 只防息屏，切后台还会被回收。不写清楚，用户会以为开了却照样睡。
  if (note && !window.electronAPI?.setKeepAwake) {
    note.textContent = "浏览器里只能挡住息屏，切到后台或最小化之后系统仍可能关屏。桌面版才能真正阻止电脑睡眠。";
  }
}
if ($("#setKeepAwake")) {
  $("#setKeepAwake").onchange = (event) => {
    const on = Boolean(event.target.checked);
    try { localStorage.setItem(KEEP_AWAKE_KEY, on ? "1" : "0"); } catch {}
    // 立刻生效，不等下一次 state 广播（用户点完就想看到结果）
    syncKeepAwake(on && isHost && state?.playback?.status === "playing" && Boolean(state?.playback?.current));
    toast(on ? "放歌时不会睡了" : "已关掉防休眠");
  };
}

// ── 下载页：下一首缓存任务 ────────────────────────────────────
let cachePollTimer = null;

function formatCacheBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return "0 MB";
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(0)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function renderCacheJobs(data) {
  const summary = $("#cacheSummary");
  if (summary && data) {
    summary.textContent = `${data.count || 0} 首 · ${formatCacheBytes(data.totalBytes)} / ${formatCacheBytes(data.capBytes)}`;
  }
  const row = $("#cacheActiveRow");
  const active = data?.active || null;
  if (row) row.classList.toggle("hidden", !active);
  if (active) {
    const name = $("#cacheActiveName");
    if (name) name.textContent = active.title + (active.artist ? ` · ${active.artist}` : "");
    const total = Number(active.total) || 0;
    const bytes = Number(active.bytes) || 0;
    const percent = total > 0 ? Math.min(100, (bytes / total) * 100) : 0;
    const fill = $("#cacheBarFill");
    if (fill) fill.style.transform = `scaleX(${(Math.max(0, Math.min(100, percent)) / 100).toFixed(4)})`;
    const meta = $("#cacheActiveMeta");
    if (meta) {
      meta.textContent = active.state === "resolving"
        ? "正在解析音源…"
        : `${formatCacheBytes(bytes)}${total ? ` / ${formatCacheBytes(total)}` : ""}`;
    }
  }
  const list = $("#cacheRecent");
  if (!list) return;
  const recent = Array.isArray(data?.recent) ? data.recent.slice(0, 8) : [];
  list.innerHTML = recent.map((job) => {
    // 失败和跳过要写清原因：用户真正想知道的是「这首为什么没缓存上」。
    const label = job.state === "done" ? "已缓存"
      : job.state === "failed" ? "失败"
      : job.state === "skipped" ? "跳过"
      : "取消";
    const size = job.state === "done" ? formatCacheBytes(job.bytes) : "";
    const title = escapeHtml(job.title || "未知曲目");
    return `<div class="cache-item is-${job.state}">
      <span class="ci-name" title="${title}">${title}</span>
      ${size ? `<span class="ci-size">${size}</span>` : ""}
      <span class="ci-tag" title="${escapeHtml(job.error || "")}">${label}</span>
    </div>`;
  }).join("");
}

async function refreshCacheJobs() {
  try {
    const data = await api("/api/cache/jobs");
    renderCacheJobs(data);
    // 有任务在跑才轮询，跑完立刻停 —— 设置窗开着不管也可能挂一整天。
    const busy = Boolean(data?.active);
    if (busy && !cachePollTimer) {
      cachePollTimer = setInterval(() => { void refreshCacheJobs(); }, 1500);
    } else if (!busy && cachePollTimer) {
      clearInterval(cachePollTimer);
      cachePollTimer = null;
    }
  } catch {
    // 不是播放主机 / 网络抖动：静默。这里弹 toast 只会在每次切页时吵一次。
  }
}

function stopCachePoll() {
  if (!cachePollTimer) return;
  clearInterval(cachePollTimer);
  cachePollTimer = null;
}

if ($("#btnRefreshCache")) {
  $("#btnRefreshCache").onclick = () => { void refreshCacheJobs(); };
}
if ($("#btnClearCache")) {
  $("#btnClearCache").onclick = async () => {
    if (!await askConfirm({
      title: "清空缓存",
      detail: "已经预先下好的歌会全部删掉，之后换歌要重新走网络。正在放的那首也会重新缓冲，会顿一下。",
      okText: "清空",
      danger: true,
    })) return;
    try {
      await api("/api/cache/jobs", { method: "DELETE" });
      toast("缓存已清空");
      void refreshCacheJobs();
    } catch (error) { toast(error.message); }
  };
}

// ── 关于页 ────────────────────────────────────────────────────
let aboutInfo = null;

function formatUptime(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  const day = Math.floor(total / 86400);
  const hour = Math.floor((total % 86400) / 3600);
  const minute = Math.floor((total % 3600) / 60);
  if (day) return `${day} 天 ${hour} 小时`;
  if (hour) return `${hour} 小时 ${minute} 分`;
  if (minute) return `${minute} 分`;
  return `${total} 秒`;
}

/* ── 检查更新 ─────────────────────────────────────────────────────────
   版本号来自服务端 /api/update（APP_VERSION 对 GitHub Release 的 tag）。
   桌面壳把所有 will-navigate 和新窗口都拦掉了，所以「前往下载」走本机
   /api/open-external 让服务端唤起系统浏览器；浏览器版失败时再退回 window.open。
   ──────────────────────────────────────────────────────────────────── */
let updateInfoCache = null;

/* 更新提示的本地状态，全部按「版本号」记 —— 换版本自动失效，不会把老决定沿用到新版：
     ignore = 点了「忽略此版本」，同版本不再自动弹
     seen   = 已经自动弹过一次，同版本只留顶栏胶囊
     snooze = 点了「稍后提醒」，24 小时内不再自动弹
   强制更新（info.forced）不受这三个约束，每次都弹。 */
const UPDATE_STORE = {
  ignore: "yiqi.update.ignore.v1",
  seen: "yiqi.update.seen.v1",
  snooze: "yiqi.update.snooze.v1",
};
const UPDATE_SNOOZE_MS = 24 * 60 * 60 * 1000;
let updateModalState = { version: "", forced: false };

function updateStore(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key) || "";
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(value));
    return "";
  } catch {
    return ""; // 隐私模式 / 存储被禁用时降级为「不记忆」，不影响检查与提示
  }
}

function readUpdateSnooze() {
  try {
    const raw = JSON.parse(updateStore(UPDATE_STORE.snooze) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function renderUpdatePill(info) {
  const pill = $("#updatePill");
  if (!pill) return;
  if (!info?.hasUpdate) {
    pill.hidden = true;
    pill.classList.remove("is-forced");
    return;
  }
  const forced = Boolean(info.forced);
  const text = $("#updatePillText");
  if (text) text.textContent = forced ? (info.latest ? `必须更新 v${info.latest}` : "必须更新") : (info.latest ? `新版 v${info.latest}` : "有新版本");
  pill.title = forced
    ? `必须更新到 ${info.latest ? `v${info.latest}` : "新版本"}，点击查看`
    : `有新版本${info.latest ? ` v${info.latest}` : ""}可用，点击查看`;
  pill.classList.toggle("is-forced", forced);
  pill.hidden = false;
}

function renderUpdatePane(info, errorMessage = "") {
  const current = $("#aboutAppVersion");
  if (current) current.textContent = info?.current ? `v${info.current}` : "—";

  const latest = $("#aboutLatest");
  if (latest) {
    if (errorMessage) latest.textContent = "检查失败";
    else if (!info?.latest) latest.textContent = "—";
    else latest.textContent = `v${info.latest}${info.hasUpdate ? "（有新版本）" : "（已是最新）"}`;
  }

  const row = $("#aboutUpdateRow");
  const hint = $("#aboutUpdateHint");
  if (row && hint) {
    row.hidden = !info?.hasUpdate;
    hint.textContent = info?.hasUpdate ? String(info.publishedAt || "").slice(0, 10) || "—" : "—";
  }

  const download = $("#btnDownloadUpdate");
  if (download) download.hidden = !info?.hasUpdate;

  const note = $("#aboutUpdateNote");
  if (note) {
    if (errorMessage) note.textContent = `检查更新失败：${errorMessage}。播放不受影响，稍后再试即可。`;
    else if (info?.hasUpdate) note.textContent = "点「前往下载」用默认浏览器打开下载页；下载后直接双击安装包覆盖安装，房间数据和歌单都不会丢。";
    else if (info?.source === "cache" && info.checkedAt) {
      const when = new Date(info.checkedAt);
      note.textContent = `已是最新版本（上次检查 ${when.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}）。`;
    } else note.textContent = "软件会自动检查新版本。有新版本时顶栏会出现提示，点开用默认浏览器打开下载页。";
  }
}

function showUpdateModal(info, { forced = Boolean(info?.forced), fromPill = false } = {}) {
  const layer = $("#updLayer");
  const card = $("#updCard");
  if (!layer || !card) return; // 老版本 HTML 里没有这个弹窗时不报错，只留胶囊

  const version = info?.latest || "";
  updateModalState = { version, forced };
  card.classList.toggle("is-forced", forced);

  const title = $("#updTitle");
  if (title) title.textContent = forced
    ? (version ? `必须更新到 v${version}` : "必须更新")
    : (version ? `发现新版本 v${version}` : "发现新版本");

  // 副标题只说用户关心的两句：现在是什么版本、这个版本能不能跳过。
  // Release 正文（更新日志）一律不展示 —— 那是给开发看的，用户只需要点下载。
  const sub = $("#updSub");
  if (sub) {
    const current = info?.current ? `当前 v${info.current}` : "";
    if (forced) sub.textContent = [current, "必须更新，无法跳过"].filter(Boolean).join(" · ");
    else sub.textContent = current || "更新不会丢失房间数据和歌单";
  }

  // 不再渲染 Release 正文 —— 用户只需要知道「有新版本」和怎么装，
  // 更新日志对普通用户是噪音（也免得长正文把弹窗撑成一屏滚动）。
  const ignore = $("#updIgnore");
  const later = $("#updLater");
  if (ignore) ignore.hidden = forced;
  if (later) later.hidden = forced;

  const go = $("#updGo");
  if (go) {
    go.textContent = forced ? "前往下载" : "前往下载";
    go.focus({ preventScroll: true });
  }

  layer.classList.remove("hidden");
}

function hideUpdateModal() {
  const layer = $("#updLayer");
  if (layer) layer.classList.add("hidden");
  updateModalState = { version: "", forced: false };
}

/**
 * 决定「这次要不要弹」。
 * 顺序：强制 → 必弹；忽略 / 稍后（24h）/ 已自动弹过 → 只留胶囊，不再打扰。
 * manual=true（用户自己点顶栏胶囊或「检查更新」）时无视忽略与已读，仍然弹。
 */
function maybePromptUpdate(info, { manual = false } = {}) {
  if (!info?.hasUpdate) {
    if (!updateModalState.forced) hideUpdateModal();
    return;
  }
  const version = info.latest || "";
  const forced = Boolean(info.forced);

  if (!forced && !manual) {
    if (updateStore(UPDATE_STORE.ignore) === version) return;
    const snooze = readUpdateSnooze();
    if (snooze.version === version && Number(snooze.until) > Date.now()) return;
    if (updateStore(UPDATE_STORE.seen) === version) return;
  }

  showUpdateModal(info, { forced, fromPill: manual });
  if (!forced) updateStore(UPDATE_STORE.seen, version);
}

async function checkUpdate({ force = false, silent = false } = {}) {
  try {
    updateInfoCache = await api(`/api/update${force ? "?force=1" : ""}`);
    renderUpdatePill(updateInfoCache);
    renderUpdatePane(updateInfoCache);
    maybePromptUpdate(updateInfoCache, { manual: force });
    if (force && !silent) {
      if (updateInfoCache.hasUpdate) toast(`发现新版本 v${updateInfoCache.latest}`);
      else if (updateInfoCache.error) toast(`检查更新失败：${updateInfoCache.error}`);
      else toast("已经是最新版本了");
    }
  } catch (error) {
    renderUpdatePane(null, error.message);
    if (force && !silent) toast(`检查更新失败：${error.message}`);
  }
}

function updatePageUrl() {
  return updateInfoCache?.url || "https://github.com/zerolzzz/yiqi-listen/releases";
}

async function openUpdatePage() {
  const url = updatePageUrl();
  try {
    await api("/api/open-external", { method: "POST", body: JSON.stringify({ url }) });
    toast("已用默认浏览器打开下载页");
    return;
  } catch {
    // 访客手机点开了：没有主机权限，退回浏览器自己开
  }
  const opened = window.open(url, "_blank", "noopener");
  if (!opened) toast(`请手动打开：${url}`);
}

async function refreshAbout() {
  $("#aboutBuild").textContent = APP_BUILD;
  const host = window.electronAPI;
  // 桌面版：Electron / Node / 是否打包版本一并带上，排障时最常问的就是这几个
  if (host?.getHostInfo) {
    try {
      const info = await host.getHostInfo();
      if (info) {
        $("#aboutSub").textContent = `局域网点歌房 · 桌面版 ${info.version || ""}`.trim();
        $("#aboutRuntime").textContent = `Electron ${info.electron || "?"} · Node ${String(info.node || "").replace(/^v/, "")}`;
        $("#aboutPort").textContent = info.port ? `${info.port}` : (location.port || "—");
      }
    } catch {}
  } else {
    $("#aboutSub").textContent = "局域网点歌房 · 浏览器版";
    $("#aboutRuntime").textContent = navigator.userAgent.includes("Edg/") ? "浏览器 · Edge"
      : navigator.userAgent.includes("Chrome/") ? "浏览器 · Chromium" : "浏览器";
    $("#aboutPort").textContent = location.port || (location.protocol === "https:" ? "443" : "80");
  }
  try {
    aboutInfo = await api("/api/info");
  } catch (error) {
    aboutInfo = null;
    $("#aboutServer").textContent = "读不到（不是播放主机？）";
  }
  if (aboutInfo) {
    $("#aboutServer").textContent = aboutInfo.version || "—";
    $("#aboutDataDir").textContent = aboutInfo.dataDir || "—";
    $("#aboutDb").textContent = aboutInfo.dbFile || "—";
    $("#aboutUptime").textContent = formatUptime(aboutInfo.uptimeSeconds);
    $("#aboutCache").textContent = aboutInfo.cacheBytes
      ? `${formatSize(aboutInfo.cacheBytes)} / 上限 ${formatSize(aboutInfo.cacheCapBytes || 0)}`
      : "空";
    if (!$("#aboutPort").textContent || $("#aboutPort").textContent === "—") {
      $("#aboutPort").textContent = String(aboutInfo.port || "—");
    }
  } else {
    $("#aboutDataDir").textContent = "—";
    $("#aboutDb").textContent = "—";
    $("#aboutUptime").textContent = "—";
    $("#aboutCache").textContent = "—";
  }
  $("#aboutDataDir").title = $("#aboutDataDir").textContent;
  $("#aboutDb").title = $("#aboutDb").textContent;
  // 打开设置页时顺带把版本区画上（首次或上次失败就顺手查一次）
  if (updateInfoCache) renderUpdatePane(updateInfoCache);
  else void checkUpdate({ silent: true });
}

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${n} B`;
}

$("#btnAboutRefresh").onclick = () => { void refreshAbout(); };
$("#btnCheckUpdate").onclick = () => { void checkUpdate({ force: true }); };
$("#btnDownloadUpdate").onclick = () => { void openUpdatePage(); };
// 顶栏胶囊：打开更新说明弹窗（用户主动点，无视「已读/忽略」）
$("#updatePill").onclick = () => {
  if (updateInfoCache?.hasUpdate) showUpdateModal(updateInfoCache, { fromPill: true });
  else void checkUpdate({ force: true });
};
$("#updGo").onclick = () => {
  hideUpdateModal();
  void openUpdatePage();
};
$("#updLater").onclick = () => {
  const version = updateModalState.version;
  if (version) updateStore(UPDATE_STORE.snooze, JSON.stringify({ version, until: Date.now() + UPDATE_SNOOZE_MS }));
  hideUpdateModal();
  toast("好的，24 小时内不再提醒");
};
$("#updIgnore").onclick = () => {
  const version = updateModalState.version;
  if (version) updateStore(UPDATE_STORE.ignore, version);
  hideUpdateModal();
  toast("已忽略这个版本，出新版本时还会提示");
};
// 点遮罩关闭：强制更新时不允许（没有「跳过」这条路）
$("#updLayer").addEventListener("click", (event) => {
  if (event.target !== event.currentTarget) return;
  if (updateModalState.forced) return;
  hideUpdateModal();
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (updateModalState.forced) return;
  if ($("#updLayer")?.classList.contains("hidden")) return;
  hideUpdateModal();
});
$("#btnAboutDataDir").onclick = async () => {
  const host = window.electronAPI;
  if (!host?.openDataDir) return toast("浏览器里打不开，路径在下面，复制到资源管理器就行");
  const result = await host.openDataDir();
  if (!result?.ok) toast(`打不开目录：${result?.error || "系统没响应"}`);
};
$("#btnAboutCopy").onclick = async () => {
  const lines = [
    `一起听 ${APP_BUILD}`,
    `界面：${$("#aboutSub").textContent}`,
    `运行：${$("#aboutRuntime").textContent}`,
    `端口：${$("#aboutPort").textContent}`,
    `服务：${$("#aboutServer").textContent} · 已运行 ${$("#aboutUptime").textContent}`,
    `数据目录：${$("#aboutDataDir").textContent}`,
    `数据库：${$("#aboutDb").textContent}`,
    `缓存：${$("#aboutCache").textContent}`,
    `时间：${new Date().toLocaleString("zh-CN")}`,
  ];
  try {
    await navigator.clipboard.writeText(lines.join("\n"));
    toast("排障信息已复制");
  } catch {
    toast("复制失败，浏览器不允许写剪贴板");
  }
};

// 切到「关于」「通用」「下载」时才去问宿主/服务端，别在打开设置窗的一瞬间连发三次请求。
$$("#setupNav button").forEach((button) => {
  const original = button.onclick;
  button.onclick = (event) => {
    if (typeof original === "function") original.call(button, event);
    const pane = button.dataset.pane;
    if (pane === "about") void refreshAbout();
    if (pane === "general") { void refreshAutoLaunch(); }
    if (pane === "download") void refreshCacheJobs();
    // 离开下载页就别继续轮询了：设置窗开着挂一整天也不该一直发请求。
    else stopCachePoll();
  };
});

// 记住的分页可能就是「关于」/「通用」，打开设置窗时按当前页补一次数据。
const originalSettingsClick = $("#btnSettings").onclick;
$("#btnSettings").onclick = (event) => {
  if (typeof originalSettingsClick === "function") originalSettingsClick.call($("#btnSettings"), event);
  if ($("#panelSettings").classList.contains("hidden")) return;
  const pane = document.querySelector("#setupNav button.on")?.dataset.pane;
  if (pane === "about") void refreshAbout();
  if (pane === "general") void refreshAutoLaunch();
};

/* 初值：缩放要在首屏就落地（等设置窗打开才缩会明显「跳一下」），
   关窗行为与快捷键开关只同步控件状态。 */
let savedUiScale = 1;
try {
  const rawScale = Number(localStorage.getItem(UI_SCALE_KEY));
  if (UI_SCALES.includes(rawScale)) savedUiScale = rawScale;
  hotkeysEnabled = localStorage.getItem(HOTKEYS_KEY) !== "0";
} catch {}
$("#setHotkeys").checked = hotkeysEnabled;
applyUiScale(savedUiScale, { persist: false });
setCloseActionPref(closeActionPref(), { persist: false });
renderKeysTable();
renderKeepAwake();
void refreshAutoLaunch();

// 桌面版偏好在 userData 里（页面端口每次启动都变），异步取一次覆盖 localStorage。
(async function restoreGeneralPrefs() {
  const api = window.electronAPI;
  if (!api?.getUiPrefs) return;
  try {
    const prefs = await api.getUiPrefs();
    if (prefs && UI_SCALES.includes(Number(prefs.uiScale))) applyUiScale(prefs.uiScale, { persist: false });
    if (prefs && prefs.closeAction === "tray") setCloseActionPref("tray");
  } catch {}
})();



// 歌词外观：字号 / 弹性滚动 / 字体 / 字色，改完立刻重排当前句
$$("#setLyricSize button").forEach((button) => {
  button.onclick = () => setFluxStyle({ size: button.dataset.size });
});
// r71：底栏单行后只保留「弹性滚动」（换句是否带弹簧过渡），其余 AMLL 开关不再暴露
$("#setLyricSpring")?.addEventListener("change", (event) => setFluxStyle({ spring: event.target.checked }));
$("#setLyricFont")?.addEventListener("change", (event) => {
  const picked = event.target.value;
  // 选「自定义」但还没装字体文件时，别把它当成一次空设置：直接把文件选择框弹出来
  if (picked === "custom" && !(fluxCustomFont && fluxCustomFont.ok !== false)) {
    event.target.value = fluxStyle.font;
    void pickLyricFont();
    return;
  }
  setFluxStyle({ font: picked });
});
$("#btnLyricFontPick")?.addEventListener("click", () => void pickLyricFont());
$("#btnLyricFontClear")?.addEventListener("click", () => void clearLyricFont());
// 取色器：拖动时只改 CSS 变量（previewFluxColor，一帧一次），松手才落盘 + 重排字号。
// 旧版 input 上直接 setFluxStyle，一次拖动几十次全量 refit，面板跟着卡。
let fluxColorRaf = 0;
$("#setLyricColor")?.addEventListener("input", (event) => {
  const value = String(event.target.value || "").toLowerCase();
  renderFluxColorLabel(value);
  if (fluxColorRaf) cancelAnimationFrame(fluxColorRaf);
  fluxColorRaf = requestAnimationFrame(() => {
    fluxColorRaf = 0;
    previewFluxColor(value);
  });
});
$("#setLyricColor")?.addEventListener("change", (event) => {
  setFluxStyle({ color: String(event.target.value || "").toLowerCase() });
});
$("#btnLyricThemeColor")?.addEventListener("click", () => setFluxStyle({ color: "" }));
$("#btnLyricReset")?.addEventListener("click", () => {
  setFluxStyle({
    size: "normal", track: "normal", glow: "mid", dim: "normal",
    lineHeight: "normal", anchor: "mid", spring: true, scale: true, blur: true, hidePassed: false,
    font: "system", color: "",
  });
  toast("歌词外观已恢复默认");
});

/* 歌词时间偏移：按当前这首歌记，改完立刻重排，不用等下一帧 */
function renderLyricOffset() {
  const input = $("#setLyricOffset");
  const text = $("#setLyricOffsetText");
  const note = $("#setLyricOffsetNote");
  const value = lyricOffset();
  const hasSong = Boolean(state?.playback?.current);
  if (input) {
    input.value = String(value);
    input.disabled = !hasSong;
    // v65：range 的填充轨道按 --fill 着色，偏移滑杆（-3..3）也要按当前位置算
    const min = Number(input.min || -3);
    const max = Number(input.max || 3);
    const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 50;
    input.style.setProperty("--fill", `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
  }
  if (text) text.textContent = value === 0 ? "0.0 秒（对齐）" : `${value > 0 ? "+" : ""}${value.toFixed(1)} 秒`;
  if (note) {
    note.textContent = hasSong
      ? "只针对正在播放的这一首，按歌记住。听到「词比人声早」就点「往后推」，一次 0.5 秒。"
      : "先放一首歌再来调——偏移是按歌记的。";
  }
}
$("#setLyricOffset")?.addEventListener("input", (event) => {
  setLyricOffset(Number(event.target.value));
  renderLyricOffset();
});
$("#btnLyricOffsetEarly")?.addEventListener("click", () => {
  if (!setLyricOffset(lyricOffset() + 0.5)) return toast("先放一首歌再来调");
  renderLyricOffset();
});
$("#btnLyricOffsetLate")?.addEventListener("click", () => {
  if (!setLyricOffset(lyricOffset() - 0.5)) return toast("先放一首歌再来调");
  renderLyricOffset();
});
$("#btnLyricOffsetReset")?.addEventListener("click", () => {
  if (!setLyricOffset(0)) return toast("先放一首歌再来调");
  renderLyricOffset();
});

/* 翻译外观（v25）：跟上面流光那套一一对应，但存的是 transStyle，改完只影响右缘竖轨 */
$$("#setTransSize button").forEach((button) => {
  button.onclick = () => setTransStyle({ size: button.dataset.tsize });
});
$$("#setTransTrack button").forEach((button) => {
  button.onclick = () => setTransStyle({ track: button.dataset.ttrack });
});
$$("#setTransGlow button").forEach((button) => {
  button.onclick = () => setTransStyle({ glow: button.dataset.tglow });
});
$("#setTransFont")?.addEventListener("change", (event) => {
  const picked = event.target.value;
  // 选「自定义」但翻译还没装自己的字体文件：先把文件选择框弹出来，别存一个空设置
  if (picked === "custom" && !(transCustomFont && transCustomFont.ok !== false)) {
    event.target.value = transStyle.font;
    void pickTransFont();
    return;
  }
  setTransStyle({ font: picked });
});
$("#btnTransFontPick")?.addEventListener("click", () => void pickTransFont());
$("#btnTransFontClear")?.addEventListener("click", () => void clearTransFont());
let transColorRaf = 0;
$("#setTransColor")?.addEventListener("input", (event) => {
  const value = String(event.target.value || "").toLowerCase();
  const label = $("#setTransColorText");
  if (label) label.textContent = value ? value : "跟随主题";
  if (transColorRaf) cancelAnimationFrame(transColorRaf);
  transColorRaf = requestAnimationFrame(() => {
    transColorRaf = 0;
    previewTransColor(value);
  });
});
$("#setTransColor")?.addEventListener("change", (event) => {
  setTransStyle({ color: String(event.target.value || "").toLowerCase() });
});
$("#btnTransThemeColor")?.addEventListener("click", () => setTransStyle({ color: "" }));
$("#btnTransReset")?.addEventListener("click", () => {
  setTransStyle({ size: "normal", track: "normal", glow: "mid", font: "system", color: "" });
  toast("翻译外观已恢复默认");
});
/** 网页版没有桌面壳时，用隐藏的 <input type=file> 顶上 */
function pickLyricFontInBrowser() {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".ttf,.otf,.ttc,.woff,.woff2";
    input.style.display = "none";
    document.body.appendChild(input);
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      input.remove();
      resolve(file || null);
    }, { once: true });
    input.click();
  });
}

/** 选一个字体文件装到「底栏流光」上：桌面版交给主进程落盘，网页版只在本会话生效。
 *  翻译竖轨有自己独立的字体文件（见 pickTransFont），两边互不影响。 */
async function pickLyricFont(target = "flux") {
  const applyCustom = () => (target === "trans" ? setTransStyle({ font: "custom" }) : setFluxStyle({ font: "custom" }));
  const api = window.electronAPI;
  if (api?.pickLyricsFont) {
    const info = await api.pickLyricsFont();
    if (!info || info.canceled) return;
    if (!info.ok) { toast(info.error || "这个字体文件没读进来"); return; }
    const loaded = await loadCustomFontFace(info);
    if (!loaded) { toast("字体文件解析失败，换一个 ttf / otf 试试"); return; }
    applyCustom();
    renderFluxStyleSettings();
    toast(`${target === "trans" ? "翻译" : "歌词"}字体已换成 ${info.name}`);
    return;
  }
  const file = await pickLyricFontInBrowser();
  if (!file) return;
  const loaded = await loadCustomFontFromFile(file);
  if (!loaded) { toast("字体文件解析失败，换一个 ttf / otf 试试"); return; }
  applyCustom();
  renderFluxStyleSettings();
  toast(`${target === "trans" ? "翻译" : "歌词"}字体已换成 ${file.name}（网页版刷新后需要重选）`);
}

async function clearLyricFont() {
  const api = window.electronAPI;
  if (api?.clearLyricsFont) {
    try { await api.clearLyricsFont(); } catch {}
  }
  if (fluxCustomFont?.face) {
    try { document.fonts.delete(fluxCustomFont.face); } catch {}
  }
  fluxCustomFont = null;
  if (fluxStyle.font === "custom") setFluxStyle({ font: "system" });
  renderFluxStyleSettings();
  toast("已清除自定义字体");
}

/* ---------- 翻译自定义字体（v26） ----------
   桌面壳的 lyrics-font:* 只有一份字体文件（流光用），翻译要能单独装一个：
   字体文件动辄十几 MB，不能塞 localStorage，这里落到 IndexedDB。
   好处是网页版和桌面版都能存住，也不用改 Electron 主进程。 */
const TRANS_FONT_DB = "yiqi-cinema-fonts";
const TRANS_FONT_KEY = "trans-font";

function transFontRun(mode, run) {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error("no indexedDB")); return; }
    const open = indexedDB.open(TRANS_FONT_DB, 1);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains("files")) db.createObjectStore("files");
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      try {
        // 事务必须在同一个任务里把请求发出去，跨 await 再发会 TransactionInactiveError
        const tx = db.transaction("files", mode);
        const request = run(tx.objectStore("files"));
        tx.oncomplete = () => { db.close(); resolve(request ? request.result : undefined); };
        tx.onerror = () => { db.close(); reject(tx.error); };
        tx.onabort = () => { db.close(); reject(tx.error); };
      } catch (error) {
        db.close();
        reject(error);
      }
    };
  });
}

async function saveTransFontFile(record) {
  try { await transFontRun("readwrite", (store) => store.put(record, TRANS_FONT_KEY)); }
  catch (error) { console.warn("[trans] 字体存档失败", error); }
}

async function loadTransFontFile() {
  try { return (await transFontRun("readonly", (store) => store.get(TRANS_FONT_KEY))) || null; }
  catch { return null; }
}

async function dropTransFontFile() {
  try { await transFontRun("readwrite", (store) => store.delete(TRANS_FONT_KEY)); }
  catch { /* 没有存档也无所谓 */ }
}

/** 装字族：source 可以是 ArrayBuffer 或 url("...") */
async function installTransFont(source, name) {
  try {
    if (transCustomFont?.face) {
      try { document.fonts.delete(transCustomFont.face); } catch {}
    }
    const face = new FontFace("YiqiTransCustom", source);
    await face.load();
    document.fonts.add(face);
    transCustomFont = { ok: true, name: name || "自定义字体", family: "YiqiTransCustom", face };
    return true;
  } catch (error) {
    console.warn("[trans] 翻译字体解析失败", error);
    return false;
  }
}

async function pickTransFont() {
  const file = await pickLyricFontInBrowser();
  if (!file) return;
  const buffer = await file.arrayBuffer();
  if (!(await installTransFont(buffer, file.name))) {
    toast("字体文件解析失败，换一个 ttf / otf 试试");
    return;
  }
  await saveTransFontFile({ name: file.name, blob: new Blob([buffer], { type: file.type || "font/ttf" }) });
  setTransStyle({ font: "custom" });
  renderTransStyleSettings();
  document.fonts?.ready.then(() => fitTransRail());
  toast(`翻译字体已换成 ${file.name}`);
}

async function clearTransFont() {
  if (transCustomFont?.face) {
    try { document.fonts.delete(transCustomFont.face); } catch {}
  }
  transCustomFont = null;
  await dropTransFontFile();
  if (transStyle.font === "custom") setTransStyle({ font: "system" });
  renderTransStyleSettings();
  toast("已清除翻译自定义字体");
}

/** 启动时把上次存的翻译字体装回来；存档没了就回落到「跟随界面」 */
(async function restoreTransFont() {
  const saved = await loadTransFontFile();
  if (!saved || !saved.blob) {
    if (transStyle.font === "custom") setTransStyle({ font: "system" });
    return;
  }
  const buffer = await saved.blob.arrayBuffer().catch(() => null);
  if (!buffer || !(await installTransFont(buffer, saved.name))) {
    if (transStyle.font === "custom") setTransStyle({ font: "system" });
    return;
  }
  applyFluxStyle();
  renderTransStyleSettings();
  document.fonts?.ready.then(() => fitTransRail());
})();

$("#setDownload").onchange = (event) => {
  void saveDownloadSettings({ enabled: event.target.checked });
};
$("#btnPickDownloadDir").onclick = () => void pickDownloadDir();
$("#btnOpenDownloadDir").onclick = () => void openDownloadDir();
$("#dlChangeDir").onclick = () => void pickDownloadDir();
$("#dlQualities").addEventListener("click", (event) => {
  const card = event.target.closest("[data-dl-quality]");
  if (!card) return;
  void downloadSong(card.dataset.dlQuality, card);
});
$("#setQuality").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-quality]");
  if (!button) return;
  void setQuality(button.dataset.quality);
});
$("#btnCopyAddress").onclick = async () => {
  const address = state?.lanUrls?.[0] || location.origin;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(address);
    else {
      const input = document.createElement("textarea");
      input.value = address; document.body.appendChild(input); input.select();
      document.execCommand("copy"); input.remove();
    }
    toast(`已复制：${address}`);
  } catch { hostPost({ type: "shell", action: "copy-address", value: address }); toast("访客地址已交给桌面版复制"); }
};
$("#btnOpenAdmin").onclick = () => requestAdminLogin();
$("#btnOpenClassic").onclick = () => {
  if (!hostPost({ type: "shell", action: "open-classic" })) {
    toast("经典界面请用桌面版的「--classic」启动参数打开");
  }
};

// 管理员登录框
$("#adminLoginForm").addEventListener("submit", submitAdminLogin);
$("#adminLoginCancel").onclick = () => closeAdminLoginDialog();
$("#adminLoginMask").addEventListener("click", (event) => {
  if (event.target === $("#adminLoginMask")) closeAdminLoginDialog();
});
$("#adminClose").onclick = () => closeAdminOverlay();
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!$("#songCtx")?.classList.contains("hidden")) { closeSongCtx(); return; }
  if (immersiveOpen) { closeImmersive(); return; }
  if (!$("#adminLoginMask").classList.contains("hidden")) { closeAdminLoginDialog(); return; }
  if (adminOverlayOpen && document.activeElement !== $("#adminFrame")) { closeAdminOverlay(); return; }
  if (activePanel || !$("#panelSettings").classList.contains("hidden")) closePanels();
}, true);

/* ---------- 音频事件 / 1Hz 巡检 ---------- */
audio.addEventListener("play", () => { manualPause = false; sendPlaybackStatus("playing"); renderPlaybackProgress(); });
audio.addEventListener("pause", () => { sendPlaybackStatus("paused"); renderPlaybackProgress(); });
audio.addEventListener("loadedmetadata", async () => {
  await applyPendingSeek();
  sendPlaybackStatus(audio.paused ? "paused" : "playing");
  renderPlaybackProgress();
});
audio.addEventListener("ended", async () => {
  const item = state?.playback?.current;
  const expectedSeconds = parseDurationSeconds(item?.duration);
  const endedShort = expectedSeconds >= 120 && audio.currentTime > 5 && audio.currentTime < expectedSeconds - 30;
  const endedLikePreview = item?.type === "music" && item.sourceKey !== "local"
    && (endedShort || isPreviewOnly(audio.duration, item) || isPreviewOnly(audio.currentTime, item));
  if (endedLikePreview && activeResolvedSource && previewRejectedSources.size < 5) {
    previewRejectedSources.add(activeResolvedSource);
    toast(`《${item.title}》实际只播放了 ${Math.round(audio.currentTime || 0)} 秒，正在换平台找完整版…`);
    await loadHostPlayback(item, true);
    return;
  }
  api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) })
    .catch((error) => toast(error.message));
});
audio.addEventListener("error", () => { void handleAudioElementError(); });
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !isHost || !state?.playback?.current) return;
  watchPlaybackStall();
  if (state.playback.status !== "playing" || !audio.paused || manualPause) return;
  if (audio.currentSrc) audio.play().catch(() => {});
  else void loadHostPlayback(state.playback.current);
});
setInterval(() => {
  renderPlaybackProgress();
  if (isHost && state?.playback?.seekSeed) void applyPendingSeek();
  // 播放心跳从每秒一次降到每 5 秒一次：位置由 startedAt 外推，不需要每秒 POST
  // 一次再触发全量广播；播放/暂停/换歌/拖动仍然即时上报。
  if (isHost && !audio.paused && state?.playback?.current && Date.now() - lastStatusSentAt >= 5000) {
    void sendPlaybackStatus("playing");
  }
  watchPlaybackStall();
}, 1000);
setInterval(paintProgressBar, 250);

/* v58 · 按需性能自测：URL 带 ?perf=1 时每 5 秒往控制台打一行 [perf]（帧率、>25ms / >50ms 的卡顿帧数、
   最差一帧耗时）。页面拿不到浏览器的 Layout 次数，所以只看 rAF 帧间隔——在自己的电脑上开一下
   cinema.html?perf=1 就能对比改动前后的流畅度。不带参数时直接返回，零开销。 */
function setupPerfMeter() {
  if (!new URLSearchParams(location.search).has("perf")) return;
  let winStart = performance.now();
  let last = winStart;
  let frames = 0;
  let long25 = 0;
  let long50 = 0;
  let worst = 0;
  const tick = (now) => {
    const dt = now - last;
    last = now;
    if (dt > 0 && dt < 1000) {
      frames += 1;
      if (dt > worst) worst = dt;
      if (dt > 25) long25 += 1;
      if (dt > 50) long50 += 1;
    }
    const elapsed = now - winStart;
    if (elapsed >= 5000) {
      console.info("[perf]", JSON.stringify({
        fps: Math.round((frames * 1000 / elapsed) * 10) / 10,
        frames,
        long25,
        long50,
        worstMs: Math.round(worst * 10) / 10,
      }));
      winStart = now; frames = 0; long25 = 0; long50 = 0; worst = 0;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}
setupPerfMeter();

/* ---------- 启动 ---------- */
async function boot() {
  // 竖排寄语：影院版与 TV 共用 blessing.js 的显示/计时逻辑，这里只负责挂容器
  if (window.YiqiBlessing) window.YiqiBlessing.mount($("#blessing"));
  if (!isHost) {
    bootError(`这个页面需要以「播放主机」身份打开。<br><br>请用桌面快捷方式 / 启动器启动，或访问 <code>/cinema.html?host=主机令牌&amp;desktop=1</code>。<br><br>直接开 <code>/cinema.html</code> 只能看界面，不能放歌。`);
    return;
  }
  // 首屏并行：主机会话和房间状态同时发出，不再先等会话回来才拉状态。
  // /api/state 对主机只认 x-host-token（api() 每次都会带），所以可以先发。
  const initialStatePromise = api("/api/state").catch((error) => ({ __error: error }));
  try {
    await establishHost();
  } catch (error) {
    bootError(`播放主机身份验证失败：${escapeHtml(error.message)}<br><br>请确认主机令牌没有过期，然后从启动器重新打开。`);
    return;
  }
  // 后端崩溃自愈后主进程可能换 token：挂上监听，换了就地重连
  watchHostTokenChange();
  if (!authToken()) await ensureJoined();
  // 动态背景的粒子星河：只起一次，窗口尺寸变化自己重采样
  createStarField();
  watchOverlays();
  // 系统媒体键只对播放主机注册（只读端没音频，注册了会给系统一个假状态）
  setupMediaSession();
  // 队列拖拽：只有管理员/主机的行带 is-draggable，其余行按下不响应
  bindQueueDrag();
  // r70 · 流光歌词引擎（AMLL）预加载：不等第一首歌词到了才开始下载 bundle
  void amllEnsureLoading();
  // 系统「减少动态效果」切换时，AMLL 的弹簧/放大/模糊/逐字跳动要跟着关/开
  try {
    const motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    motionQuery?.addEventListener?.("change", () => { try { amllApplySettings(); } catch {} });
  } catch {}
  const initial = await initialStatePromise;
  if (initial?.__error) toast(`读取房间状态失败：${initial.__error.message}`);
  else {
    // 首帧渲染出错绝不能中断启动：以前这里裸调 renderState，一抛异常后面的
    // connectEvents / 流光 rAF / 歌单加载全被跳过，整页停在“主页要重试、播放不动”的状态。
    try {
      renderState(initial);
    } catch (error) {
      console.error("[cinema] 首帧房间状态渲染失败", error);
    }
  }
  connectEvents();
  // 逐字流光单独走一条 rAF：1Hz 巡检负责切句，这条负责每一帧的光。
  // 只在有当前句时真正写样式（fluxTick 内部自己判 fluxActive），空转成本可忽略。
  if (!fluxRaf) fluxRaf = requestAnimationFrame(fluxTick);
  // 首屏状态先落地；歌单 / 曲库 / 音源检查晚一拍再发，别跟首屏抢请求。
  keepAlive();
  setInterval(keepAlive, 25_000);
  setTimeout(() => {
    void markSourceReady();
    void loadPlaylists();
    // 曲库（收藏 + 自建歌单）拉一次：端口变了 localStorage 可能是空的，得靠服务端
    void loadLibrary();
  }, 80);
  // 启动后静默查一次版本（延迟 5 秒，别跟首屏抢带宽）。失败只是不显示提示，不影响播放。
  setTimeout(() => { void checkUpdate({ silent: true }); }, 5000);
  // 挂着不动的主机也要能收到更新：每小时问一次服务端。
  // 真正的网络请求由服务端按 6 小时 / 失败退避拦住，这里只是「问」的频率。
  setInterval(() => { void checkUpdate({ silent: true }); }, 60 * 60 * 1000);
}

// 暴露一点调试入口，方便 CDP 端到端验证
window.YiqiCinema = {
  get state() { return state; },
  get audio() { return audio; },
  get isHost() { return isHost; },
  get desktopMode() { return desktopMode; },
  get themePaper() { return themePaper; },
  get communityData() { return communityData; },
  get communityCards() { return communityCards; },
  get communityBatch() { return communityBatch; },
  get chartCards() { return chartCards; },
  get discoverTab() { return discoverTab; },
  openPanel, closePanels, renderState, loadHostPlayback,
  loadPlaylists, loadChartPlaylists, setDiscoverTab, renderPlaylists, importCommunityPlaylist, applyTheme,
  openPlaylistDetail, renderPlazaPanel,
  // v12 · 收藏：CDP 验证入口
  get favPlaylists() { return favPlaylists; },
  get likedSongs() { return likedSongs; },
  get platformFilter() { return platformFilter; },
  get favTab() { return favTab; },
  get songCacheSize() { return songCache.size; },
  get addedPlaylists() { return addedPlaylists; },
  toggleFavPlaylist, toggleFavPlaylistByKey, toggleLikedSong, toggleLikedByKey,
  addPlaylistFromLink, removeAddedPlaylist, renderAddedPlaylists,
  renderFavorites, setFavTab, setPlatformFilter, visibleDiscoverCards, queueAllLiked, clearLikedSongs,
  openImmersive, closeImmersive, get immersiveOpen() { return immersiveOpen; },
  // v11：CDP 验证用——模拟「上一首有歌词、换歌瞬间」的现场，然后走 renderState 里新增的
  // lyricTrackReset() + renderPlaybackProgress() 两步，确认旧歌词不会挂到新歌身上。
  // v14：CDP 验证歌词轨道居中——造 count 行、指定第 index 行当活动行，
  // 返回实测行高/可视高与「活动行中心」相对歌词带中心的偏差（应≈0）
  debugLyricLayout(count = 40, index = 25) {
    const view = $("#lyricsView");
    if (!view) return null;
    lyricLines = Array.from({ length: count }, (_, i) => ({ text: `第 ${i + 1} 行歌词测试`, time: i * 3, end: i * 3 + 3, words: [], credit: false }));
    lyricTrackReset();
    lyricTrackBuild("v14-layout");
    const rowEls = lyricTrack.rowEls;
    rowEls.forEach((row, i) => {
      row.classList.toggle("is-active", i === index);
      row.classList.toggle("is-done", i < index);
    });
    const { rowH, viewH } = lyricMetrics();
    lyricTrack.track.style.transition = "none";   // 测量时关掉过渡，否则读到的是动画中间值
    lyricTrack.track.style.transform = `translateY(${viewH / 2 - rowH / 2 - index * rowH}px)`;
    const rect = rowEls[index].getBoundingClientRect();
    const viewRect = view.getBoundingClientRect();
    lyricTrack.track.style.transition = "";
    // 让 rAF 里的「没有歌曲」分支别把演示轨道换成占位文案，方便截图核对
    lyricTrack.fallback = "empty";
    return {
      rowH, viewH,
      rowCenter: Math.round(rect.top + rect.height / 2 - viewRect.top),
      viewCenter: Math.round(viewRect.height / 2),
      drift: Math.round(rect.top + rect.height / 2 - viewRect.top - viewRect.height / 2),
    };
  },
  // v15：CDP 验证流光——造几行带逐字时间轴的假歌词，把第 index 行设为当前句，
  // 并直接以 position 画一遍光。没有歌在播时也能截图核对辉光/扫光是否正常。
  // 返回每个字当前的 --g / --b，肉眼看不到的数值问题一眼就能看出来。
  debugFlux(text = "别在意那些曾经 当你努力就会更加幸运", index = 0, position = 1.2, credit = false, trans = "") {
    const view = $("#lyricsView");
    if (!view) return null;
    const lineText = String(text);
    lyricLines = [
      { text: lineText, time: 0, end: 4.2, words: [], credit: Boolean(credit), trans: String(trans || "") },
      { text: "下一句用来占位", time: 4.2, end: 8, words: [], credit: false },
    ];
    lyricTrackReset();
    lyricTrackBuild("v15-flux");
    lyricTrack.active = index;
    lyricTrack.rowEls.forEach((row, i) => {
      row.classList.toggle("is-active", i === index);
      row.classList.toggle("is-done", i < index);
    });
    const { rowH, viewH } = lyricMetrics();
    lyricTrack.track.style.transition = "none";
    lyricTrack.track.style.transform = `translateY(${viewH / 2 - rowH / 2 - index * rowH}px)`;
    lyricTrack.fallback = "empty";   // 别让 rAF 的「没有歌曲」分支把演示轨道换掉
    const row = lyricTrack.rowEls[index];
    if (row) fluxAdopt(row, lyricLines[index], index);
    fluxPreview = true;   // 冻结光位，rAF 不再用真实播放位置覆盖
    paintFlux(Number(position) || 0);
    const nodes = row ? row.querySelectorAll(".lyric-ch") : [];
    return {
      chars: nodes.length,
      isFlux: Boolean(row && row.querySelector(".lyric-line.is-flux")),
      g: [...nodes].map((n) => n.style.getPropertyValue("--g")),
      o: [...nodes].map((n) => n.style.getPropertyValue("--o")),
      y: [...nodes].map((n) => n.style.getPropertyValue("--y")),
      s: [...nodes].map((n) => n.style.getPropertyValue("--s")),
    };
  },
  // 手动推一次光（不依赖 rAF），方便在暂停态截图不同 position 的效果。
  debugPaintFlux(position = 0) {
    fluxPreview = true;
    paintFlux(Number(position) || 0);
    const nodes = fluxActive ? fluxActive.nodes : [];
    return { chars: nodes.length, g: nodes.map((n) => n.el.style.getPropertyValue("--g")) };
  },
  // v31 · CDP 验证无歌词底栏：直接铺「歌名流光」版式（不依赖真歌在播）
  debugNoSong(title = "深海之城", artist = "陈绮贞", requester = "阿雅", album = "沙发海") {
    const view = $("#lyricsView");
    if (!view) return null;
    fluxPreview = true;   // 冻结：别让 1Hz 巡检按真实播放状态把演示版式换掉
    updateTransRail(null);   // 清掉上一次调试可能留下的译文/卷轴
    lyricTrackReset();
    lyricTrack.fallback = "debug-nosong";
    // r79：「找一下歌词」现在要求是完整的 music 条目（type/sourceKey/id），
    // 调试版式也得给一份，否则点了按钮会被 findLyricsFor 的入口校验挡掉。
    buildNoSongLayout({ type: "music", id: "debug-nosong", title, artist, album, requesterName: requester, duration: 276, sourceKey: "debug", sourceName: "调试" });
    // v31.1 · 纯音乐演示时竖轨同步放铭文，跟真实播放路径一致
    updateTransRail(null, -1, { motto: looksInstrumental(title) });
    return {
      hasTrack: Boolean(document.querySelector("#lyricsTrack.is-nosong")),
      title: document.querySelector(".nosong-title")?.textContent || "",
      sub: document.querySelector(".nosong-sub")?.textContent || "",
      bars: document.querySelectorAll(".nosong-wave i").length,
      hasFind: Boolean(document.querySelector("#btnFindLyrics")),
    };
  },
  // v31.3 · CDP 验证竖轨寄语：种一条假寄语直接上轨（不依赖服务端配置和真实播放）
  debugRailBlessing(text = "月色落在琴键上，像一场没说完的话") {
    const rail = $("#transRail");
    if (!rail) return null;
    railBlessing.key = currentSongKey() || "debug-blessing";
    railBlessing.status = "ok";
    railBlessing.text = String(text);
    updateTransRail(null, -1, { blessing: railBlessing.text });
    return {
      mode: transRailState.mode,
      shown: rail.classList.contains("show"),
      isBlessing: rail.classList.contains("is-blessing"),
      text: rail.querySelector(".trans-line")?.textContent || "",
    };
  },
  // v31 · CDP 验证歌词加载占位微光
  debugPending() {
    const view = $("#lyricsView");
    if (!view) return null;
    fluxPreview = true;
    updateTransRail(null);
    lyricTrackReset();
    lyricTrack.fallback = "debug-pending";
    buildLyricPendingLayout();
    return { bars: document.querySelectorAll("#lyricsTrack .wait-bar").length };
  },
  // v32 · CDP 验证右键菜单：不依赖真歌，直接按目标类型弹出，返回菜单项文字
  debugSongCtx(origin = "search", x = 400, y = 300) {
    const item = { type: "music", title: "调试歌曲", artist: "调试歌手", sourceKey: "wy", id: "dbg-1" };
    let target;
    if (origin === "lyric") {
      target = { origin: "lyric", lineText: "调试歌词这一句", lineTime: 12.5, item: { title: "调试歌词这一句" } };
    } else if (origin === "detail") {
      // detail 场景要真有自建歌单在浏览，才会出「存入当前歌单」
      target = { origin: "detail", item, rank: 0, songKey: "dbg|调试歌曲|调试歌手", index: 0, queueId: 999 };
    } else {
      target = { origin, item, index: 0, queueId: 999 };
    }
    openSongCtx(x, y, target);
    const menu = $("#songCtx");
    return {
      shown: !menu?.classList.contains("hidden"),
      title: menu?.querySelector(".ctx-title")?.textContent || "",
      acts: [...(menu?.querySelectorAll("[data-ctx-act]") || [])].map((b) => b.dataset.ctxAct),
      labels: [...(menu?.querySelectorAll("[data-ctx-act] span") || [])].map((b) => b.textContent),
    };
  },
  closeSongCtx,
  // v51 · CDP 验证点按反馈：给指定行加短促高亮（波纹已移除）
  debugTapFeedback(rank = 0) {
    const row = document.querySelector(`#plBody .pd-row[data-detail-rank="${rank}"]`);
    tapFeedback(row);
    return {
      tapped: Boolean(row?.classList.contains("is-tapped")),
      ripples: 0,
    };
  },
  // v32：读/清拖拽 tick 计数，验证高频 pointermove 被 rAF 合并成一帧一次
  debugDragTicks(reset = false) {
    const n = queueDragTicks;
    if (reset) queueDragTicks = 0;
    return n;
  },
  // v34 · CDP 验证歌单详情交互：注入假曲目 + 假自建歌单上下文，
  // 让双击「点播+存歌单」与右键 toCurrent 能走到完整路径（不依赖真歌/真歌单）。
  debugSetDetail(songs, withUserList = true) {
    const key = withUserList ? "user:dbg-list-1" : "dbg:community";
    playlistDetailKey = key;
    playlistDetail = { key, name: "调试自建歌单", songs: Array.isArray(songs) ? songs : [] };
    if (withUserList && !findUserList(key)) {
      // 只在调试里塞一个内存态歌单，不写服务端
      userLists.push({ id: "dbg-list-1", name: "调试自建歌单", songs: [], revision: 0 });
    }
    openPanel("playlist");
    renderPlaylistDetail();
    return {
      key,
      rows: document.querySelectorAll("#plBody .pd-row[data-detail-rank]").length,
      hasUserList: Boolean(findUserList(key)),
    };
  },
  // 逐字时间轴直接暴露出来，方便验证「words 只覆盖一部分时，剩下的字有没有被补上时间」
  // ——这正是之前「吞字」的根源，光看画面很难定位到具体哪几个字没时间。
  debugTimeline(line) {
    return charTimeline(line || {});
  },
  // 退出预览态，把控制权还给真实播放（debugFlux 之后必须调一次，否则
  // renderLyricTrack 会因为 fluxPreview 一直提前 return，真实歌词再也不更新）。
  debugFluxExit() {
    fluxPreview = false;
    lyricLines = [];
    lyricTrackReset();
    lyricTrack.key = "";
    // 清掉 lyricItemKey：下一次 renderState 才会重新走「换歌 → 拉歌词」分支，
    // 否则 lyricLines 一直是空的，AMLL 舞台回不来（只有调试预览会走这里）。
    lyricItemKey = "";
    void loadHostPlayback(state?.playback?.current || null);
    return { preview: fluxPreview };
  },
  debugLyricSkip(oldText) {
    const host = lyricFallbackHost();
    if (!host) return null;
    // 先把上一首的整条歌词轨道挂上去，模拟「失败跳过前一刻」的画面
    lyricLines = [{ text: oldText, time: 0 }, { text: "第二行旧词", time: 5 }];
    lyricTrack.fallback = "";
    lyricTrackBuild("v11-old-song");
    // 然后执行 renderState 换歌分支里的两步（:1133-1137）
    lyricLines = [];
    lyricTrackReset();
    renderPlaybackProgress();
    return {
      text: host.textContent || "",
      single: Boolean(host.querySelector(".lyrics-track.is-single")),
      rows: host.querySelectorAll(".lyric-row").length,
      oldText,
    };
  },
  // r70 · CDP 验证 AMLL 逐字歌词：注入假歌词（或沿用真实歌词）并停在指定秒数，
  // 返回 AMLL 状态与舞台尺寸，方便截图核对换句 / 逐字 / 缩放 / 模糊。
  async debugAmll(lines = null, position = 1.2) {
    fluxPreview = false;
    if (Array.isArray(lines) && lines.length) {
      lyricLines = lines.map((line) => ({
        text: String(line.text || ""),
        time: Number(line.time) || 0,
        end: Number(line.end) || (Number(line.time) || 0) + 4,
        trans: String(line.trans || ""),
        credit: Boolean(line.credit),
        words: Array.isArray(line.words) ? line.words : [],
      }));
      lyricTrackReset();
      lyricTrack.key = "";
    }
    const mod = await amllEnsureLoading();
    if (!mod) return { ok: false, reason: "engine-unavailable" };
    const current = state?.playback?.current || { type: "music", title: "AMLL 调试", sourceKey: "dbg", id: "amll-debug" };
    const pos = Math.max(0, Number(position) || 0);
    const ok = amllActivate(`${itemKey(current)}`, pos, current);
    // 和 debugFlux 一样冻结在指定位置：rAF 不再用真实播放位置覆盖（debugFluxExit 解除）
    fluxPreview = true;
    // 预览态下 rAF 的 amllTick 不再跑：手动恢复播放态，并把弹簧滚动推够帧数，
    // 否则行组还停在初始的 y=2×innerHeight，AMLL 的 isInSight 判定不通过就不会挂进 DOM
    try { amllState.player?.resume?.(); } catch { /* 忽略 */ }
    amllState.playing = true;
    amllSnapTo(pos);
    // 先推一轮让行组进入视野挂进 DOM；等 ResizeObserver 量到真实行高并重算布局后再推几轮让弹簧落位
    const pump = () => {
      for (let i = 0; i < 48; i += 1) {
        try { amllState.player?.update(16); } catch { break; }
      }
    };
    pump();
    for (let round = 0; round < 3; round += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      pump();
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const stage = $("#amllStage");
    const el = amllState.player?.getElement?.();
    return {
      ok,
      active: amllState.active,
      lines: amllState.built?.length || 0,
      lineIndex: amllState.lineIndex,
      stageW: stage?.clientWidth || 0,
      stageH: stage?.clientHeight || 0,
      playerClass: el?.className || "",
      groups: el ? el.querySelectorAll("[class*='FmKaba_lyricLineWrapper']").length : 0,
      font: el ? getComputedStyle(el).fontSize : "",
      preview: fluxPreview,
    };
  },
};

void boot();
