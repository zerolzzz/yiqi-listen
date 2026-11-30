/*
 * tv-host.src.js — 一起听 TV 主机界面逻辑（现代源码）
 * 该文件用于维护；构建时由 build-ui.ps1 用 esbuild 转译为 ES2015 兼容版本 tv-host.js。
 * 请勿直接修改 tv-host.js（转译产物）。
 */
(() => {
  "use strict";

  // ---- 兼容旧 WebView 的运行时 polyfill（不依赖这些 API 的新版本） ----
  if (typeof String.prototype.padStart !== "function") {
    String.prototype.padStart = function (targetLength, padString) {
      const source = String(this);
      const pad = padString === undefined ? " " : String(padString);
      let missing = Math.max(0, Number(targetLength) || 0) - source.length;
      let fill = "";
      while (missing > 0) {
        fill += pad;
        missing -= pad.length;
      }
      return fill.slice(0, Math.max(0, (Number(targetLength) || 0) - source.length)) + source;
    };
  }
  if (typeof String.prototype.normalize !== "function") {
    String.prototype.normalize = function () { return String(this); };
  }
  if (typeof globalThis === "undefined") {
    window.globalThis = window;
  }

  console.log("tv-host script loaded", location.href, document.readyState);

  const els = {
    qrImage: document.querySelector("#qrImage"),
    qrAddress: document.querySelector("#qrAddress"),
    roomName: document.querySelector("#roomName"),
    roomPill: document.querySelector(".room-pill"),
    onlineCount: document.querySelector("#onlineCount"),
    onlineDevices: document.querySelector("#onlineDevices"),
    playedToday: document.querySelector("#playedToday"),
    volumeButton: document.querySelector("#volumeButton"),
    volumeValue: document.querySelector("#volumeValue"),
    queuePill: document.querySelector("#queuePill"),
    queueCount: document.querySelector("#queueCount"),
    queueList: document.querySelector("#queueList"),
    currentCover: document.querySelector("#currentCover"),
    currentSource: document.querySelector("#currentSource"),
    currentQuality: document.querySelector("#currentQuality"),
    currentTitle: document.querySelector("#currentTitle"),
    currentArtist: document.querySelector("#currentArtist"),
    elapsed: document.querySelector("#elapsed"),
    duration: document.querySelector("#duration"),
    progress: document.querySelector("#progress"),
    lyrics: document.querySelector("#lyrics"),
    lyricPrev: document.querySelector("#lyricPrev"),
    lyricCurrent: document.querySelector("#lyricCurrent"),
    lyricNext: document.querySelector("#lyricNext"),
    playPause: document.querySelector("#playPause"),
    skipButton: document.querySelector("#skipButton"),
    prevButton: document.querySelector("#prevButton"),
    repeatButton: document.querySelector("#repeatButton"),
    queueButton: document.querySelector("#queueButton"),
    queueMore: document.querySelector("#queueMore"),
    sourceButton: document.querySelector("#sourceButton"),
    refreshButton: document.querySelector("#refreshButton"),
    exitButton: document.querySelector("#exitButton"),
    lyricsModeButton: document.querySelector("#lyricsModeButton"),
    lyricsMode: document.querySelector("#lyricsMode"),
    lmBg: document.querySelector("#lmBg"),
    lmScrim: document.querySelector("#lmScrim"),
    lmCover: document.querySelector("#lmCover"),
    lmTitle: document.querySelector("#lmTitle"),
    lmArtist: document.querySelector("#lmArtist"),
    lmLines: document.querySelector("#lmLines"),
    themeButton: document.querySelector("#themeButton"),
    sourceModal: document.querySelector("#sourceModal"),
    sourceClose: document.querySelector("#sourceClose"),
    sourcePick: document.querySelector("#sourcePick"),
    sourceSave: document.querySelector("#sourceSave"),
    sourceCurrentName: document.querySelector("#sourceCurrentName"),
    sourceCodeInput: document.querySelector("#sourceCodeInput"),
    sourceStatus: document.querySelector("#sourceStatus"),
    sourceQrImage: document.querySelector("#sourceQrImage"),
    sourceFileInput: document.querySelector("#sourceFileInput"),
    queueOverlay: document.querySelector("#queueOverlay"),
    queueOverlayClose: document.querySelector("#queueOverlayClose"),
    queueOverlayList: document.querySelector("#queueOverlayList"),
    toast: document.querySelector("#toast"),
    exitModal: document.querySelector("#exitModal"),
    exitCancel: document.querySelector("#exitCancel"),
    exitConfirm: document.querySelector("#exitConfirm"),
    statusLine: document.querySelector("#statusLine"),
  };

  const ALL_BUTTONS = [
    els.queueButton, els.prevButton, els.playPause, els.skipButton, els.repeatButton,
    els.lyricsModeButton, els.sourceButton, els.refreshButton, els.exitButton,
    els.sourceClose, els.sourcePick, els.sourceSave, els.queueOverlayClose,
    els.exitCancel, els.exitConfirm,
  ].filter(Boolean);

  const audio = document.querySelector("#hostAudio");
  const audioNext = document.querySelector("#hostAudioNext");
  const params = new URLSearchParams(location.search);
  let hostToken = params.get("host") || sessionStorage.getItem("yiqi-tv-host-token") || "";
  if (params.has("host")) {
    const cleanUrl = location.pathname + location.search.replace(/[?&]host=[^&]*/g, "").replace(/^[?&]/, (match) => (match === "?" ? "?" : ""));
    history.replaceState(null, "", cleanUrl);
    if (hostToken) sessionStorage.setItem("yiqi-tv-host-token", hostToken);
  }

  let userToken = "";
  const clientId = randomId();
  let state = null;
  let sourceWorker = null;
  let sourceReady = null;
  let sourceReadyTimer = 0;
  let lxSources = {};
  // worker 加载失败（旧 WebView 不支持新语法）时的兜底平台列表，
  // 保证 TV 端仍会请求服务端沙箱解析音源
  const DEFAULT_SOURCES = {
    kg: { name: "酷狗", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
    tx: { name: "QQ音乐", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
    wy: { name: "网易云", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
    kw: { name: "酷我", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
    mg: { name: "咪咕", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
  };
  const lxPending = new Map();
  let currentKey = "";
  let activeLoadKey = "";
  let playbackRecoveryKey = "";
  let playbackRecoveryCount = 0;
  let playbackRecoveryInFlight = false;
  const previewRejectedSources = new Set();
  let activeResolvedSource = "";
  let activePlayedQuality = "";
  let playbackFailureTimer = 0;
  let lastServerSourceRevision = -1;
  let lyricLines = [];
  let lyricFallbackText = [];
  let lyricItemKey = "";
  let lastLyricsModeTick = 0;
  let lastLyricsTranslationTick = 0;
  let lastPlayPauseTick = 0;
  let lastVolumeTick = 0;
  let lastMusicCrossfadeTick = 0;
  let lastSeekTick = 0;
  let lastQualityTick = 0;
  let lastLyricsOffsetTick = 0;
  // ---------- 音乐自然过渡（预加载 + 交叉淡化） ----------
  let crossfadeEnabled = true;
  let crossfadeSeconds = 4;
  let crossfadeTimer = 0;
  let crossfadePhase = ""; // "" | "preparing" | "crossfading"
  let crossfadeHandoffKey = ""; // 过渡完成后的目标歌曲 key，供 loadHostPlayback 跳过重新加载
  let crossfadeNextKey = "";
  let crossfadeNextUrl = "";
  let crossfadeSeq = 0;
  let lastQrKey = "";
  let lastCoverUrl = "";
  let lastQueueSignature = null;
  let lastQueueSignatureSet = false;
  let toastTimer = 0;
  let focusIndex = 0;
  let currentFocusEl = null;
  let hintOverrideUntil = 0;
  let sourceModalOpen = false;
  let queueOverlayOpen = false;
  let exitConfirmOpen = false;
  let backExitArmedAt = 0;
  let lastRemoteKeyAt = 0;
  // 防抖只用于滤掉遥控器长按产生的"重复 ACTION_DOWN"（间隔几十 ms 的重复事件），
  // 不能太长 —— 300ms 会把用户正常连续按方向键（比如快速连按两次）也吞掉，
  // 表现就是"第一次能按、后面选不上"。120ms 既能滤重复又跟得上手速。
  const REMOTE_KEY_DEBOUNCE_MS = 120;
  let sourceImportName = "";
  let sourceImporting = false;
  let sourceActivationFailures = 0;

  function randomId() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
    return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]
    ));
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
  }

  function itemKey(item) {
    if (!item) return "";
    return `${item.type || "music"}:${item.sourceKey || "unknown"}:${item.id || item.bvid || ""}`;
  }

  function proxiedCover(rawUrl) {
    const value = String(rawUrl || "").trim().replace(/^http:/, "https:");
    if (!value) return "/default-cover.png";
    if (value.indexOf("/api/cover?") === 0) return value;
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:") return "";
      return parsed.toString();
    } catch (error) {
      return "";
    }
  }

  // B站内容使用视频封面原图，不套用平台音乐默认封面
  function biliCover(rawUrl) {
    const value = String(rawUrl || "").trim().replace(/^http:/, "https:");
    if (!value) return "";
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:") return "";
      return `/api/cover?url=${encodeURIComponent(parsed.toString())}`;
    } catch (error) {
      return "";
    }
  }

  function proxyAudioUrl(url, referer) {
    try {
      const parsed = new URL(String(url || ""));
      if (["127.0.0.1", "localhost", "::1", "[::1]"].indexOf(parsed.hostname.toLowerCase()) >= 0) return String(url);
      const params = new URLSearchParams({ url: parsed.toString() });
      if (referer) params.set("referer", String(referer));
      return "/api/audio-proxy?" + params.toString();
    } catch (error) {
      return String(url || "");
    }
  }

  function isThirtySecondPreview(seconds) {
    return Number.isFinite(seconds) && seconds >= 25 && seconds <= 35.5;
  }

  function applyTheme(theme) {
    const dark = theme === "dark";
    document.body.classList.toggle("theme-dark", dark);
    if (els.themeButton) {
      // 图标交给 CSS（body.theme-dark 切换 sun/moon），这里只维护无障碍标签
      els.themeButton.setAttribute("aria-label", dark ? "切换到浅色" : "切换到深色");
    }
  }

  async function toggleTheme() {
    const next = document.body.classList.contains("theme-dark") ? "light" : "dark";
    applyTheme(next);
    try {
      await api("/api/theme", { method: "POST", body: JSON.stringify({ theme: next }) });
    } catch (error) {
      hint(error.message);
    }
  }

  function setConnection(connected) {
    if (els.roomPill) {
      els.roomPill.classList.toggle("off", !connected);
    }
  }

  function toast(message, durationMs) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), durationMs || 2800);
  }

  function hint(message, durationMs) {
    toast(message, durationMs || 2600);
    hintOverrideUntil = Date.now() + (durationMs || 2600);
    if (els.statusLine) els.statusLine.textContent = String(message || "");
  }

  function readFileAsText(file) {
    return new Promise((resolve, reject) => {
      if (file && typeof file.text === "function") {
        file.text().then(resolve, reject);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(reader.error || new Error("读取文件失败"));
      reader.readAsText(file, "utf-8");
    });
  }

  // ---------- 焦点控制（遥控器） ----------
  // 只把"真的看得见"的按钮放进焦点序列。
  // 之前 #queueButton / #prevButton 虽然包在 .hidden-by-design 里（display:none），
  // 但依然被算进列表，按方向键会先停到两个看不见的点上 —— 表现就是"按键没反应"。
  function focusable(el) {
    if (!el || el.disabled) return false;
    try {
      if (el.getClientRects().length === 0) return false;
      if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
    } catch (error) { return false; }
    return true;
  }

  function activeButtons() {
    if (exitConfirmOpen) return [els.exitCancel, els.exitConfirm].filter(focusable);
    if (queueOverlayOpen) return [els.queueOverlayClose].filter(focusable);
    if (sourceModalOpen) return [els.sourceClose, els.sourcePick, els.sourceSave].filter(focusable);
    return [els.playPause, els.skipButton, els.repeatButton, els.lyricsModeButton, els.sourceButton, els.refreshButton, els.exitButton].filter(focusable);
  }

  function focusButton(index) {
    const buttons = activeButtons();
    if (!buttons.length) return;
    focusIndex = ((index % buttons.length) + buttons.length) % buttons.length;
    const focused = document.querySelectorAll(".focused");
    for (let i = 0; i < focused.length; i += 1) focused[i].classList.remove("focused");
    const target = buttons[focusIndex];
    if (target) {
      target.classList.add("focused");
      if (typeof target.focus === "function") target.focus({ preventScroll: true });
      currentFocusEl = target;
    }
  }

  function setFocusEl(el) {
    if (!el || !el.classList) return;
    const focused = document.querySelectorAll(".focused");
    for (let i = 0; i < focused.length; i += 1) focused[i].classList.remove("focused");
    el.classList.add("focused");
    if (typeof el.focus === "function") {
      try { el.focus({ preventScroll: true }); } catch (error) { /* ignore */ }
    }
    currentFocusEl = el;
  }

  function clickFocused() {
    const el = document.querySelector(".focused");
    if (el) { el.click(); return true; }
    return false;
  }

  function focusScopeRoot() {
    if (exitConfirmOpen) return els.exitModal;
    if (sourceModalOpen) return els.sourceModal;
    if (queueOverlayOpen) return els.queueOverlay;
    return document.getElementById("tv-stage") || document.body;
  }

  function collectFocusable(scope) {
    try {
      return Array.prototype.slice.call(scope.querySelectorAll("button, [role='button']"))
        .filter((el) => {
          if (el.classList.contains("visually-hidden")) return false;
          if (el.disabled) return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        });
    } catch (error) {
      return [];
    }
  }

  // 二维空间导航：在指定方向上挑选候选。
  // 评分分两级：先按「垂直偏移」（perp，与移动方向垂直的轴）找最小的一组，再在其中选
  // 「主方向距离」（primary）最近的那个。这样同一行/同一列的按钮优先，不会被
  // 一条 score = primary - perp*2 的线性打分误导 —— 后者在 perp 大一点时会把
  // 正确目标的分压低，导致"左右选不到播放键/下一首"。
  function spatialFocus(direction) {
    const scope = focusScopeRoot();
    const candidates = collectFocusable(scope);
    if (!candidates.length) return;
    if (!currentFocusEl || candidates.indexOf(currentFocusEl) < 0) {
      setFocusEl(candidates[0]);
      return;
    }
    const a = currentFocusEl.getBoundingClientRect();
    const acx = a.left + a.width / 2;
    const acy = a.top + a.height / 2;
    let best = null;
    let bestPerp = Infinity;
    let bestPrimary = Infinity;
    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (c === currentFocusEl) continue;
      const r = c.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const dx = cx - acx;
      const dy = cy - acy;
      let primary;
      let perp;
      if (direction === "left") { primary = -dx; perp = Math.abs(dy); }
      else if (direction === "right") { primary = dx; perp = Math.abs(dy); }
      else if (direction === "up") { primary = -dy; perp = Math.abs(dx); }
      else { primary = dy; perp = Math.abs(dx); }
      // 只允许主方向确实有位移的候选（排除反方向/原地）
      if (primary <= 0) continue;
      // 一级：垂直偏移越小越优先；二级：垂直偏移相同时，主方向距离越近越优先
      if (perp < bestPerp - 0.5 || (Math.abs(perp - bestPerp) <= 0.5 && primary < bestPrimary)) {
        bestPerp = perp;
        bestPrimary = primary;
        best = c;
      }
    }
    if (best) setFocusEl(best);
  }

  function renderSourceName() {
    const name = String((state && state.sourceName) || "").trim() || "未设置，请添加音源";
    els.sourceCurrentName.textContent = `当前音源：${name}`;
  }

  const LM_QUALITY_LABEL = {
    "128k": "128k",
    "320k": "320k",
    flac: "FLAC",
    flac24bit: "Hi-Res 24bit",
    hires: "Hi-Res",
    master: "Master",
    max: "最高",
    local: "原始",
  };
  const LM_QUALITY_RANK = ["128k", "320k", "flac", "flac24bit", "hires", "master"];

  function renderQualityTag() {
    const el = els.currentQuality;
    if (!el) return;
    // 之前只在「正在播放」时赋值、其余时候整栏 hidden，所以「音质」永远是 —。
    // 现在按 实际播到的 → 探测到的最高可用 → 设置值 的顺序给，且永不隐藏。
    let quality = String(activePlayedQuality || "").trim();
    if (!quality) {
      const list = (state && Array.isArray(state.availableQualities)) ? state.availableQualities.filter(Boolean) : [];
      let best = "";
      for (const name of list) {
        if (LM_QUALITY_RANK.indexOf(name) > LM_QUALITY_RANK.indexOf(best)) best = name;
      }
      quality = best;
    }
    if (!quality) {
      const setting = String((state && state.playbackQuality) || "").trim();
      if (setting) quality = setting;
    }
    // 本地曲库没有"音质档位"这个概念，播放中直接标"原始"，比一个 — 有用
    if (!quality) {
      const playing = state && state.playback && state.playback.status === "playing";
      const local = /本地/.test(String((state && state.sourceName) || "")) || !String((state && state.sourceName) || "").trim();
      if (playing && local) quality = "local";
    }
    const label = LM_QUALITY_LABEL[quality] || quality;
    el.hidden = false;
    el.textContent = label || "—";
    el.classList.toggle("is-empty", !label);
  }

  // ---------- 低配置性能模式 ----------
  // 注意阈值：以前写的是 cores <= 4 / memory <= 4，可是电视盒子、投影仪几乎全是
  // 四核（T982 就是 4×A55），2GB 内存也是同价位常态 —— 结果每一台都被判成"弱设备"，
  // 玻璃模糊被关掉、帧率被砍半，用户看到的就是"画面发灰、不好看"。
  // 真正需要降级的只有双核 / 1GB 这一档。
  function detectLowPowerDevice() {
    try {
      const memory = navigator.deviceMemory;
      const cores = navigator.hardwareConcurrency;
      if (typeof cores === "number" && cores > 0 && cores <= 2) return true;
      if (typeof memory === "number" && memory > 0 && memory <= 1) return true;
    } catch (error) { /* ignore */ }
    return false;
  }

  function applyPowerMode() {
    const mode = String((state && state.lowPowerMode) || "auto");
    const low = mode === "on" || (mode === "auto" && detectLowPowerDevice());
    document.body.classList.toggle("low-power", low);
  }

  // ---------- TV 分辨率自适应（720p / 1080p / 4K / 投影仪） ----------
  // 以 1920x1080 为设计基准，等比 fit 到实际屏幕；留边比例由手机端「大屏铺满」设置决定。
  // 以前这里写死 OVERSCAN = 0.96，投影仪本来没有过扫描，等于白丢 4% 画面 —— 用户就是
  // 看着"四周一圈黑边、画面偏小"不舒服。现在默认 100%（铺满），需要留边才留。
  let screenOverscan = 100;
  // 必须声明在函数之前：函数里会写它，若声明在调用点之后就会踩 TDZ
  let lastTvScale = 1;
  function applyTvResolutionScale() {
    try {
      const width = window.innerWidth || document.documentElement.clientWidth || 1920;
      const height = window.innerHeight || document.documentElement.clientHeight || 1080;
      const fit = Math.min(width / 1920, height / 1080);
      const overscan = Math.max(0.88, Math.min(1, (Number(screenOverscan) || 100) / 100));
      // 下限放到 0.15：万一有人用手机竖屏打开这个页面，宁可整体缩小也不要撑爆被裁
      const scale = Math.max(0.15, Math.min(3, fit * overscan));
      const value = scale.toFixed(4);
      const stage = document.getElementById("tv-stage");
      if (stage) stage.style.setProperty("--tv-scale", value);
      document.documentElement.style.setProperty("--tv-scale", value);
      lastTvScale = scale;
    } catch (error) { /* ignore */ }
  }
  // 全屏切换 / 改分辨率时会连发几十个 resize，用 rAF 合并成一次
  let tvScaleRaf = 0;
  function scheduleTvResolutionScale() {
    if (tvScaleRaf) return;
    const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
    tvScaleRaf = raf(() => {
      tvScaleRaf = 0;
      try { applyTvResolutionScale(); } catch (error) { /* ignore */ }
    });
  }
  window.addEventListener("resize", scheduleTvResolutionScale);
  window.addEventListener("orientationchange", scheduleTvResolutionScale);

  // ---------- 大屏环境上报 ----------
  // 投影仪这类设备的真实视口 / 像素比 / 内核对 mask 的支持情况，手机上看不到，
  // 一黑屏或者"画面偏小"就只能靠猜。这里把这些数字回报给主机，手机端直接显示。
  function maskSupported() {
    try {
      const probe = document.createElement("div").style;
      const value = "linear-gradient(90deg,#000,#0000)";
      probe.webkitMaskImage = value;
      if (probe.webkitMaskImage) return true;
      probe.maskImage = value;
      if (probe.maskImage) return true;
    } catch (error) { /* ignore */ }
    return false;
  }
  let tvEnvTimer = 0;
  function reportTvEnv() {
    if (tvEnvTimer) return;
    tvEnvTimer = setTimeout(() => {
      tvEnvTimer = 0;
      try {
        const screenInfo = window.screen || {};
        const payload = {
          w: window.innerWidth || 0,
          h: window.innerHeight || 0,
          dpr: window.devicePixelRatio || 1,
          sw: screenInfo.width || 0,
          sh: screenInfo.height || 0,
          scale: lastTvScale,
          cores: navigator.hardwareConcurrency || 0,
          mem: navigator.deviceMemory || 0,
          mask: maskSupported(),
          ua: navigator.userAgent || "",
        };
        const token = new URLSearchParams(location.search).get("host") || "";
        fetch(`/api/tv-env?host=${encodeURIComponent(token)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        }).catch(() => {});
      } catch (error) { /* ignore */ }
    }, 1200);
  }
  window.addEventListener("resize", reportTvEnv);

  // ---------- 音源导入弹窗 ----------
  // 新样式的遮罩 .mo 由 body.show-source / body.show-exit 驱动，
  // 所以弹窗开关除了切 .hidden，还要同步 body 上的类名，否则弹窗没有背景遮罩。
  function setModalClass(kind) {
    document.body.classList.toggle("show-source", kind === "source");
    document.body.classList.toggle("show-exit", kind === "exit");
  }

  async function openSourceModal() {
    sourceModalOpen = true;
    queueOverlayOpen = false;
    els.queueOverlay.classList.add("hidden");
    setQueueOverlayVisible(false);
    els.sourceModal.classList.remove("hidden");
    setModalClass("source");
    els.sourceCodeInput.value = "";
    sourceImportName = "";
    renderSourceName();
    els.sourceStatus.textContent = "支持 LX 音源 .js 文件、粘贴或手机扫码导入";
    try {
      const qr = await api("/api/host/source-import-qr");
      const separator = qr.qr.indexOf("?") >= 0 ? "&" : "?";
      els.sourceQrImage.src = `${qr.qr}${separator}v=${Date.now()}`;
    } catch (error) {
      els.sourceStatus.textContent = error.message;
    }
    focusButton(1);
  }

  function closeSourceModal() {
    if (!sourceModalOpen) return;
    sourceModalOpen = false;
    els.sourceModal.classList.add("hidden");
    setModalClass(null);
    focusButton(2);
  }

  function pickSourceFile() {
    console.log("pickSourceFile click");
    els.sourceStatus.textContent = "正在打开文件选择器…";
    if (window.yiqiTv && typeof window.yiqiTv.pickSourceFile === "function") {
      window.yiqiTv.pickSourceFile();
      return;
    }
    els.sourceFileInput.value = "";
    els.sourceFileInput.click();
  }

  window.__yiqiTvReceiveSource = (name, text) => {
    const fileName = String(name || "自定义音源");
    const safeText = String(text || "");
    console.log(`source read ok file=${fileName} bytes=${safeText.length}`);
    els.sourceCodeInput.value = safeText;
    sourceImportName = fileName.replace(/\.js$/i, "").trim().slice(0, 80);
    els.sourceStatus.textContent = `已读取 ${fileName}，可保存并启用`;
  };

  window.__yiqiTvSourceError = (message) => {
    console.log("source read failed", message);
    els.sourceStatus.textContent = `读取失败：${String(message || "未知错误")}`;
  };

  async function saveImportedSource() {
    const code = els.sourceCodeInput.value.trim();
    if (code.length < 20) {
      els.sourceStatus.textContent = "请先选择或粘贴完整的 LX 音源脚本";
      return;
    }
    if (sourceImporting) return;
    sourceImporting = true;
    els.sourceSave.disabled = true;
    els.sourceStatus.textContent = "正在保存并启用…";
    try {
      const saved = await api("/api/host/source", {
        method: "PUT",
        body: JSON.stringify({ code, name: sourceImportName }),
      });
      lastServerSourceRevision = Number(saved.revision) || 0;
      const name = String(saved.name || sourceImportName || "自定义音源");
      closeSourceModal();
      toast(`音源已保存并启用：${name}`);
      void loadServerSource(saved.revision);
    } catch (error) {
      els.sourceStatus.textContent = `保存失败：${error.message}`;
    } finally {
      sourceImporting = false;
      els.sourceSave.disabled = false;
    }
  }

  // ---------- 完整队列 ----------
  // 样式里 .mo 的显隐只接了 body.show-source / body.show-exit，队列浮层是工程额外组件，
  // 没有对应规则；这里用内联样式补上，否则「查看完整队列」点了没有任何反应。
  function setQueueOverlayVisible(visible) {
    if (!els.queueOverlay) return;
    els.queueOverlay.style.opacity = visible ? "1" : "";
    els.queueOverlay.style.visibility = visible ? "visible" : "";
    const card = document.getElementById("queueOverlayCard");
    if (card) card.style.display = visible ? "block" : "";
  }

  function openQueueOverlay() {
    queueOverlayOpen = true;
    sourceModalOpen = false;
    exitConfirmOpen = false;
    els.sourceModal.classList.add("hidden");
    if (els.exitModal) els.exitModal.classList.add("hidden");
    setModalClass(null);
    renderQueueOverlay();
    els.queueOverlay.classList.remove("hidden");
    setQueueOverlayVisible(true);
    focusButton(0);
  }

  function closeQueueOverlay() {
    if (!queueOverlayOpen) return;
    queueOverlayOpen = false;
    els.queueOverlay.classList.add("hidden");
    setQueueOverlayVisible(false);
    focusButton(4);
  }

  // ---------- API ----------
  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (userToken) headers.set("authorization", `Bearer ${userToken}`);
    if (hostToken) headers.set("x-host-token", hostToken);
    if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const doFetch = async (signal) => {
      const response = await fetch(path, { ...options, headers, signal });
      let data = {};
      try { data = await response.json(); } catch (error) { /* ignore */ }
      if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
      return data;
    };
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      try {
        const data = await doFetch(controller.signal);
        clearTimeout(timer);
        return data;
      } catch (error) {
        clearTimeout(timer);
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    throw lastError || new Error("请求失败");
  }
  async function establishHostSession() {
    if (!hostToken) throw new Error("播放主机令牌缺失");
    const data = await api("/api/host/session", {
      method: "POST",
      body: JSON.stringify({ hostToken, clientId }),
    });
    userToken = data.token || "";
    return data;
  }

  // ---------- LX 音源 Worker ----------
  function failPendingSourceRequests() {
    for (const pending of lxPending.values()) pending.reject(new Error("音源已重新加载"));
    lxPending.clear();
  }

  function resetSourceReady() {
    sourceWorker = null;
    sourceReady = null;
    clearTimeout(sourceReadyTimer);
    sourceReadyTimer = 0;
  }

  function activateLxSource(code, name) {
    failPendingSourceRequests();
    if (sourceWorker) sourceWorker.terminate();
    sourceWorker = new Worker("/lx-worker.js");
    lxSources = {};
    sourceReady = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("音源加载超时")), 15000);
      sourceReadyTimer = timer;
      sourceWorker.onmessage = ({ data }) => {
        if (data.type === "inited") {
          clearTimeout(timer);
          lxSources = data.data && data.data.sources ? data.data.sources : {};
          sourceActivationFailures = 0;
          const current = state && state.playback ? state.playback.current : null;
          if (current && current.type === "music" && itemKey(current) !== activeLoadKey) {
            currentKey = "";
            void loadHostPlayback(current);
          }
          resolve();
        }
        if (data.type === "music-url-result") {
          const pending = lxPending.get(String(data.id || ""));
          if (!pending) return;
          lxPending.delete(String(data.id));
          if (data.error) pending.reject(new Error(String(data.error)));
          else pending.resolve(String(data.url));
        }
        if (data.type === "source-error") {
          clearTimeout(timer);
          reject(new Error(String(data.error || "音源运行错误")));
        }
      };
      sourceWorker.onerror = () => {
        clearTimeout(timer);
        reject(new Error("音源运行错误"));
      };
    });
    sourceWorker.postMessage({ type: "init", code, scriptInfo: { name, filename: "tv-source.js", rawScript: code } });
    sourceReady.catch((error) => {
      if (sourceWorker) sourceWorker.terminate();
      sourceWorker = null;
      lxSources = {};
      sourceActivationFailures += 1;
      if (sourceActivationFailures <= 2) {
        console.log("[source] worker 加载失败（服务端沙箱仍可用），稍后重试", error && error.message ? error.message : String(error));
        setTimeout(() => activateLxSource(code, name), 3000);
      } else {
        sourceActivationFailures = 0;
        console.log("[source] worker 加载多次失败，继续使用服务端沙箱解析", error && error.message ? error.message : String(error));
      }
    });
  }

  async function loadServerSource(revision) {
    try {
      const data = await api("/api/host/source");
      if (data.code) {
        activateLxSource(data.code, data.name || "内置音源");
      } else {
        lxSources = {};
        hint("未设置音源，请用手机扫码在「音源」中添加音源", 6000);
      }
      lastServerSourceRevision = Number(data.revision) || revision || 0;
    } catch (error) {
      lastServerSourceRevision = Math.max(0, Number(revision || 0) - 1);
      hint(`共享音源读取失败：${error.message}`);
    }
  }

  function requestMusicUrlOnce(item, source) {
    const sourceConfig = lxSources[source] || DEFAULT_SOURCES[source] || null;
    const qualitys = sourceConfig && sourceConfig.qualitys ? sourceConfig.qualitys : [];
    const requested = String((state && state.playbackQuality) || "max");
    let quality;
    if (requested === "max") {
      // 最高音质由服务端根据音源真实支持范围解析（本地引擎可能只有 128k/320k）
      quality = "max";
    } else {
      quality = qualitys.indexOf(requested) >= 0 ? requested : (qualitys.indexOf("320k") >= 0 ? "320k" : (qualitys[0] || "128k"));
    }
    const musicInfo = { ...(item.rawInfo || {}), id: item.id, name: item.title, singer: item.artist, source };
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error, result) => {
        if (settled) return;
        settled = true;
        if (error) reject(error); else resolve(result);
      };
      // 服务端 Node 沙箱解析（主路径）
      fetch("/api/host/music-url", {
        method: "POST",
        headers: { "content-type": "application/json", ...(hostToken ? { "x-host-token": hostToken } : {}) },
        body: JSON.stringify({ source, quality, musicInfo }),
      }).then(async (response) => {
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.url && /^https?:\/\//i.test(data.url)) {
          finish(null, { url: data.url, headers: data.headers || {}, quality: data.quality || "" });
        } else if (response.status === 502) {
          // 服务端已确认音源与备用解析都不可用，不再重复请求浏览器 worker
          finish(new Error(data.error || "音源解析失败"));
        } else {
          fallbackToWorker(new Error(data.error || "音源未返回有效播放地址"));
        }
      }).catch((error) => fallbackToWorker(error));
      setTimeout(() => fallbackToWorker(new Error("服务端解析超时")), 14000);
      function fallbackToWorker(error) {
        if (settled) return;
        if (!sourceWorker) return finish(error);
        const id = randomId();
        lxPending.set(id, {
          resolve: (url) => finish(null, { url, headers: {}, quality }),
          reject: (err) => finish(err),
        });
        sourceWorker.postMessage({ type: "music-url", id, source, quality, musicInfo });
        setTimeout(() => {
          const pending = lxPending.get(id);
          if (!pending) return;
          lxPending.delete(id);
          pending.reject(new Error("音源解析超时"));
        }, 10000);
      }
    });
  }
  function normalizedMusicText(value) {
    return String(value || "").normalize("NFKC").toLowerCase()
      .replace(/[（\[【\{].{0,100}?[）\]】\}]/gu, " ")
      .replace(/[\s_!"#$%&'()*+,\-./:;<=>?@\[\]^`{|}~\u00A0\u00AD\u2000-\u206F\u2190-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]+/gu, "");
  }

  // 拆歌手列表并规范化，用于严格排除翻唱
  function normalizedArtistParts(value) {
    return String(value || "").normalize("NFKC").toLowerCase()
      .split(/\s*(?:\/|、|,|，|&|&amp;|\+|ft\.?|feat\.?|featuring|vs\.?)\s*/iu)
      .map((part) => String(part || "").normalize("NFKC").toLowerCase()
        .replace(/[\s\-_~.·、,，&+/'"“”‘’（）()\[\]【】<>《》]+/gu, ""))
      .filter(Boolean);
  }

  function artistPartsSubset(targetParts, candidateParts) {
    if (!targetParts.length) return true;
    if (!candidateParts.length) return false;
    return candidateParts.every((candidate) => (
      targetParts.some((target) => candidate === target || candidate.includes(target) || target.includes(candidate))
    ));
  }

  async function searchFallbackMusic(item, source) {
    if (["tx", "wy", "kw", "kg", "mg"].indexOf(source) < 0) return null;
    const queries = [`${item.title} ${item.artist || ""}`.trim(), item.title];
    let songs = [];
    for (const query of queries) {
      try {
        const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=${encodeURIComponent(source)}`);
        songs = data.songs || [];
        if (songs.length) break;
      } catch (error) { /* ignore */ }
    }
    const wantedTitle = normalizedMusicText(item.title);
    const wantedArtists = normalizedArtistParts(item.artist);
    const best = songs.map((song) => {
      const title = normalizedMusicText(song.title);
      let score = title === wantedTitle ? 100 : (title.indexOf(wantedTitle) >= 0 || wantedTitle.indexOf(title) >= 0 ? 55 : 0);
      if (wantedArtists.length) {
        const candidateArtists = normalizedArtistParts(song.artist);
        if (artistPartsSubset(wantedArtists, candidateArtists)) score += 30;
        else score -= 100; // 歌手列表含多余歌手（翻唱/合唱）或对不上，排除
      }
      return { song, score };
    }).sort((left, right) => right.score - left.score)[0];
    return best && best.score >= 70 ? best.song : null;
  }

  async function requestMusicUrl(item, excludedSources) {
    if (sourceReady) { try { await sourceReady; } catch (error) { /* server resolve works even if the worker failed */ } }
    const sourceAliases = { qq: "tx", netease: "wy", kuwo: "kw", kugou: "kg", migu: "mg" };
    const originalSource = sourceAliases[item.sourceKey] || item.sourceKey;
    const autoPopular = item.requesterId === "__popular__";
    const sourceMap = Object.keys(lxSources).length ? lxSources : DEFAULT_SOURCES;
    const availableSources = Object.keys(sourceMap).filter((source) => !autoPopular || source !== "mg");
    // 网易云内置兜底最稳定（英文歌也能解析），换源时优先尝试，减少失败等待
    const fallbackPriority = { wy: 0, tx: 1, kw: 2, kg: 3, mg: 4 };
    const prioritizedSources = availableSources.slice().sort((left, right) => (
      (fallbackPriority[left] ?? 5) - (fallbackPriority[right] ?? 5)
    ));
    const sources = [originalSource].concat(prioritizedSources).filter((source, index, values) => (
      source && sourceMap[source] && (!autoPopular || source !== "mg")
      && !excludedSources.has(source) && values.indexOf(source) === index
    )).slice(0, 5);
    if (!sources.length) throw new Error("音源没有可用平台");
    const errors = [];
    for (const source of sources) {
      const candidate = source === originalSource ? item : await searchFallbackMusic(item, source);
      if (!candidate) continue;
      try {
        const resolved = await requestMusicUrlOnce(candidate, source);
        const resolvedUrl = resolved && resolved.url ? String(resolved.url) : "";
        if (!/^https?:\/\//i.test(resolvedUrl)) throw new Error("音源返回的播放地址无效");
        return { url: resolvedUrl, source, candidate, headers: resolved.headers || {} };
      } catch (error) {
        errors.push(`${source}: ${error.message}`);
        if (errors.length === 1 && sources.length > 1) hint("当前平台无法播放，正在自动换源…", 1800);
      }
    }
    throw new Error(errors[errors.length - 1] || "所有可用音源都无法播放这首歌");
  }

  // ---------- 播放 ----------
  function waitForAudioMetadata(timeoutMs) {
    if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(audio.duration)) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error("读取音频时长超时")), timeoutMs || 8000);
      function finish(error) {
        clearTimeout(timer);
        audio.removeEventListener("loadedmetadata", loaded);
        audio.removeEventListener("error", failed);
        if (error) reject(error); else resolve();
      }
      function loaded() { finish(); }
      function failed() { finish(new Error("音频格式或播放地址不可用")); }
      audio.addEventListener("loadedmetadata", loaded, { once: true });
      audio.addEventListener("error", failed, { once: true });
    });
  }

  async function loadVerifiedMusicSource(item, loadingKey, forceResolve) {
    // 复用预缓冲：上一首快结束时已经把这首的地址解析好并开始拉流了，
    // 直接拿来用，省掉一次解析往返（换歌不再卡开头）。
    // 注意 prebufferUrl 本身就是代理地址，不能再套一遍 proxyAudioUrl。
    // 拿不到元数据就当作过期，老老实实回落到正常解析。
    if (!forceResolve && prebufferKey && prebufferKey === loadingKey && prebufferUrl) {
      const warmed = prebufferUrl;
      prebufferKey = "";
      prebufferUrl = "";
      try {
        audio.src = warmed;
        audio.load();
        await waitForAudioMetadata();
        if (audio.duration && !isThirtySecondPreview(audio.duration)) {
          console.log("[playback] reuse prebuffered url");
          renderQualityTag();
          return true;
        }
      } catch (error) {
        console.log("[playback] prebuffered url unusable, resolving again");
      }
      try { audio.removeAttribute("src"); audio.load(); } catch (error) { /* ignore */ }
    }
    const excludedSources = new Set(previewRejectedSources);
    let directUrl = !forceResolve && item.audioUrl ? String(item.audioUrl) : "";
    while (excludedSources.size < 5) {
      let resolved;
      try {
        resolved = directUrl
          ? { url: directUrl, source: String(item.sourceKey || "direct"), headers: {} }
          : await requestMusicUrl(item, excludedSources);
      } catch (error) {
        if (excludedSources.size) throw new Error("其他平台也没有找到可播放的完整版本，已跳过这首歌", { cause: error });
        throw error;
      }
      directUrl = "";
      if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return false;
      console.log("[playback] music url", resolved.source, String(resolved.url).slice(0, 120));
      audio.src = proxyAudioUrl(resolved.url, resolved.headers && resolved.headers.referer);
      audio.load();
      await waitForAudioMetadata();
      console.log("[playback] metadata ok", audio.duration);
      if (!isThirtySecondPreview(audio.duration)) {
        activeResolvedSource = resolved.source;
        activePlayedQuality = String(resolved.quality || "").trim();
        renderQualityTag();
        return true;
      }
      excludedSources.add(resolved.source);
      previewRejectedSources.add(resolved.source);
      hint(`《${item.title}》当前平台只有 30 秒试听，正在查找完整版本…`, 2200);
      audio.removeAttribute("src");
      audio.load();
    }
    throw new Error("各平台均未找到可播放的完整版本，已跳过这首歌");
  }

  async function sendPlaybackStatus(status) {
    if (!hostToken) return;
    try {
      await api("/api/playback/status", {
        method: "POST",
        body: JSON.stringify({
          status,
          startedAt: status === "playing" ? Date.now() - audio.currentTime * 1000 : 0,
          position: audio.currentTime || 0,
          duration: audio.duration || 0,
        }),
      });
    } catch (error) { /* ignore */ }
  }

  function autoplayWasBlocked(error) {
    return error && error.name === "NotAllowedError" || /autoplay|user gesture|用户手势|用户交互/i.test(String(error && error.message || ""));
  }

  async function playWithAutoplayFallback() {
    try {
      await audio.play();
      return true;
    } catch (error) {
      if (error && error.name === "AbortError") {
        // pause() interrupted this play() request (song switched / retry).
        // Resume when this src is still ours; otherwise let the newer load win.
        await new Promise((resolve) => setTimeout(resolve, 150));
        if (!audio.paused) return true;
        if (!audio.currentSrc) return true;
        try {
          await audio.play();
        } catch (ignored) { /* ignore */ }
        return true;
      }
      if (!autoplayWasBlocked(error)) throw error;
      audio.muted = true;
      await audio.play();
      const unmute = () => {
        audio.muted = false;
        audio.removeEventListener("timeupdate", unmute);
      };
      audio.addEventListener("timeupdate", unmute, { once: true });
      return true;
    }
  }

  async function failCurrentPlayback(item, error) {
    console.log("[playback] fail", item && item.title, error && error.message ? error.message : String(error));
    const failedKey = itemKey(item);
    if (!failedKey || !state || !state.playback || itemKey(state.playback.current) !== failedKey || playbackFailureTimer) return;
    if (error && error.name === "AbortError") {
      if (audio.paused && audio.currentSrc) {
        try { await audio.play(); } catch (ignored) { /* ignore */ }
      }
      return;
    }
    await api("/api/playback/status", {
      method: "POST",
      body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
    }).catch(() => {});
    if (autoplayWasBlocked(error)) {
      hint("浏览器阻止了首次自动播放，请按播放按钮", 4000);
      return;
    }
    hint(`《${item.title}》播放失败，正在自动跳过`);
    playbackFailureTimer = setTimeout(() => {
      playbackFailureTimer = 0;
      if (state && state.playback && itemKey(state.playback.current) === failedKey) {
        api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "error" }) }).catch(() => {});
      }
    }, 1200);
  }

  async function retryCurrentPlayback(item, message) {
    if (playbackRecoveryInFlight) return true;
    if (playbackRecoveryCount >= 1) return false;
    playbackRecoveryCount += 1;
    playbackRecoveryInFlight = true;
    hint(message);
    try {
      await loadHostPlayback(item, true);
    } finally {
      playbackRecoveryInFlight = false;
    }
    return true;
  }

  // ---------- 音乐自然过渡（预加载 + 交叉淡化） ----------
  function currentDeviceVolumeRatio() {
    const volume = Number(state && state.volume);
    return Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) / 100 : 1;
  }

  async function resolveNextAudioUrl(item) {
    if (!item) return "";
    if (item.type === "bilibili") {
      const bvid = String(item.bvid || item.id || "");
      if (!bvid) return "";
      const resolved = await api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
      const candidate = (resolved.audioUrls && resolved.audioUrls.length)
        ? resolved.audioUrls[0]
        : resolved.audioUrl;
      return String(candidate || "");
    }
    // 本地音乐 / 已有直链：直接用 audioUrl，无需平台解析
    if (item.audioUrl && /^(https?:\/\/|\/api\/)/i.test(String(item.audioUrl))) {
      return String(item.audioUrl);
    }
    const resolved = await requestMusicUrl(item, new Set());
    return proxyAudioUrl(resolved.url, resolved.headers && resolved.headers.referer);
  }

  // ---------- 提前缓冲下一首 ----------
  // 原来只有"交叉淡化"会预加载，而且只在离结尾 crossfadeSeconds+8 秒时才动手 ——
  // 网络稍慢就来不及，歌一换就卡在开头。更难的问题是：关闭交叉淡化后这段逻辑
  // 直接 early-return，等于完全不预加载。
  // 现在统一提前 25 秒开始缓冲；交叉淡化关闭时也照样缓冲（只是不做淡入淡出）。
  // 提前量从 45 秒砍到 25 秒：45 秒等于提前把整首下一曲拉进来，2GB 内存的投影仪
  // 同时扛两个 <audio> 缓冲，容易内存吃紧、播放卡顿。25 秒对正常网速足够，又不那么重。
  const PREBUFFER_AHEAD_SECONDS = 25;
  let prebufferKey = "";
  let prebufferUrl = "";
  let prebufferBusy = false;

  async function prebufferNextTrack() {
    if (crossfadeEnabled) return; // 交叉淡化那条路自己会预加载，别抢同一个 <audio>
    if (prebufferBusy || !state) return;
    const nextUp = state.nextUp;
    if (!nextUp) return;
    const nextKey = itemKey(nextUp);
    const currentKey2 = itemKey(state.playback ? state.playback.current : null);
    if (!nextKey || nextKey === currentKey2) return;
    if (nextKey === prebufferKey && (prebufferUrl || audioNext.currentSrc)) return;
    prebufferBusy = true;
    const weak = document.body.classList.contains("lowfx");
    try {
      // 提前把下一首的播放地址解析好并缓存 —— 这是"切歌要等加载"的最大耗时来源
      // （音源脚本解析 + 可达性探测要走好几趟网络）。弱设备也做这一步，只是
      // 不再提前 audioNext.load() 拉音频数据（省内存），切歌时直接复用缓存地址即可。
      const url = await resolveNextAudioUrl(nextUp);
      if (!url) return;
      prebufferKey = nextKey;
      prebufferUrl = url;
      if (!weak) {
        audioNext.preload = "auto";
        audioNext.src = url;
        audioNext.load();
      }
      console.log("[prebuffer] resolved next", nextKey, weak ? "(weak: url only)" : "(preloaded)");
    } catch (error) {
      console.log("[prebuffer] failed", error && error.message ? error.message : String(error));
    } finally {
      prebufferBusy = false;
    }
  }

  async function prepareNextTrack() {
    if (crossfadePhase !== "" || !state || state.musicCrossfadeEnabled === false) return;
    // 弱设备直接跳过交叉淡化的预加载：两个 <audio> 同时拉流是内存/带宽大头
    if (document.body.classList.contains("lowfx")) return;
    const nextUp = state && state.nextUp;
    if (!nextUp) return;
    const nextKey = itemKey(nextUp);
    if (!nextKey || nextKey === itemKey(state && state.playback ? state.playback.current : null)) return;
    crossfadePhase = "preparing";
    crossfadeNextKey = nextKey;
    crossfadeNextUrl = "";
    const seq = ++crossfadeSeq;
    try {
      const url = await resolveNextAudioUrl(nextUp);
      if (!url || seq !== crossfadeSeq || crossfadePhase !== "preparing") return;
      crossfadeNextUrl = url;
      audioNext.src = url;
      audioNext.preload = "auto";
      audioNext.load();
      await new Promise((resolve) => {
        let settled = false;
        const done = (ok) => {
          if (settled) return;
          settled = true;
          audioNext.removeEventListener("canplay", done);
          audioNext.removeEventListener("error", failed);
          resolve(ok);
        };
        const failed = () => done(false);
        const timer = setTimeout(() => done(false), 12_000);
        audioNext.addEventListener("canplay", () => { clearTimeout(timer); done(true); }, { once: true });
        audioNext.addEventListener("error", failed, { once: true });
      });
    } catch (error) {
      console.log("[crossfade] prepare failed", error && error.message ? error.message : String(error));
    } finally {
      if (seq === crossfadeSeq && crossfadePhase === "preparing") {
        // 预加载未就绪也不阻塞，歌曲自然结束时按原逻辑硬切换
        if (!audioNext.currentSrc || audioNext.readyState < 2) {
          crossfadePhase = "";
          crossfadeNextKey = "";
          crossfadeNextUrl = "";
        }
      }
    }
  }

  function maybeStartCrossfade() {
    if (crossfadePhase !== "preparing") return;
    if (!state || state.musicCrossfadeEnabled === false) return;
    // 弱设备（≤2GB 内存）不做交叉淡化：两个 <audio> 同时拉流+渐变是卡顿/闪退大头，
    // 直接交给硬切换更流畅。这里只拦"启动"，不拦"取消"，避免半途状态错乱。
    if (document.body.classList.contains("lowfx")) return;
    if (!state.playback || state.playback.status !== "playing") return;
    if (state.playback.current && state.playback.current.type !== "music") return;
    if (audioNext.readyState < 2 || !audioNext.currentSrc) return;
    const duration = audio.duration;
    if (!Number.isFinite(duration) || duration <= 0) return;
    const remaining = duration - (audio.currentTime || 0);
    if (remaining > crossfadeSeconds) return;
    if (remaining < 0.5) return; // 太晚了，交给硬切换
    startCrossfade();
  }

  function startCrossfade() {
    if (crossfadePhase !== "preparing" || crossfadeTimer) return;
    crossfadePhase = "crossfading";
    const ratio = currentDeviceVolumeRatio();
    audioNext.volume = 0;
    const playPromise = audioNext.play();
    if (playPromise && typeof playPromise.catch === "function") playPromise.catch(() => {});
    const startedAt = performance.now();
    const totalMs = Math.max(500, crossfadeSeconds * 1000);
    crossfadeTimer = setInterval(() => {
      const elapsed = performance.now() - startedAt;
      const progress = Math.min(1, elapsed / totalMs);
      const outGain = Math.cos(progress * Math.PI / 2);
      const inGain = Math.sin(progress * Math.PI / 2);
      try { audio.volume = Math.max(0, outGain * ratio); } catch (error) { /* ignore */ }
      try { audioNext.volume = Math.max(0, inGain * ratio); } catch (error) { /* ignore */ }
      if (progress >= 1) {
        clearInterval(crossfadeTimer);
        crossfadeTimer = 0;
        crossfadePhase = "";
        crossfadeHandoffKey = crossfadeNextKey;
        console.log("[crossfade] done, waiting for server handoff", crossfadeHandoffKey);
        // 主 audio 已淡出，保持静音播放到自然 ended，触发服务端推进
        try { audio.volume = 0; } catch (error) { /* ignore */ }
      }
    }, 50);
  }

  function cancelCrossfade() {
    if (crossfadeTimer) {
      clearInterval(crossfadeTimer);
      crossfadeTimer = 0;
    }
    crossfadePhase = "";
    crossfadeNextKey = "";
    crossfadeNextUrl = "";
    crossfadeHandoffKey = "";
    crossfadeSeq += 1;
    try {
      audioNext.pause();
      audioNext.removeAttribute("src");
      audioNext.load();
      audio.volume = currentDeviceVolumeRatio();
    } catch (error) { /* ignore */ }
  }

  async function handoffCrossfadeAudio(loadingKey) {
    if (crossfadeHandoffKey !== loadingKey || !audioNext.currentSrc) return false;
    const nextSrc = audioNext.currentSrc;
    const nextTime = audioNext.currentTime || 0;
    try {
      audioNext.pause();
      audioNext.removeAttribute("src");
      audioNext.load();
    } catch (error) { /* ignore */ }
    crossfadeHandoffKey = "";
    crossfadeNextKey = "";
    crossfadeNextUrl = "";
    audio.src = nextSrc;
    audio.load();
    if (nextTime > 0.5) {
      try { audio.currentTime = nextTime; } catch (error) { /* ignore */ }
    }
    audio.volume = currentDeviceVolumeRatio();
    await playWithAutoplayFallback();
    console.log("[crossfade] handed off to", loadingKey, "at", nextTime);
    return true;
  }

  async function loadHostPlayback(item, forceResolve) {
    const handoffKey = item ? itemKey(item) : "";
    if (handoffKey && crossfadeHandoffKey === handoffKey && audioNext && audioNext.currentSrc) {
      const handed = await handoffCrossfadeAudio(handoffKey);
      if (handed) {
        if (els.statusLine) els.statusLine.textContent = "正在播放";
        sendPlaybackStatus("playing");
        return;
      }
    }
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    if (els.statusLine) els.statusLine.textContent = item ? "正在加载…" : "";
    console.log("[playback] loadHostPlayback", item ? item.type + ":" + item.title : "(none)");
    if (!item) {
      await sendPlaybackStatus("paused");
      activeLoadKey = "";
      return;
    }
    const loadingKey = itemKey(item);
    activeLoadKey = loadingKey;
    try {
      let url;
      if (item.type === "bilibili") {
        const bvid = String(item.bvid || item.id || "");
        const resolved = await api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
        if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
        const candidates = (resolved.audioUrls && resolved.audioUrls.length)
          ? resolved.audioUrls.slice(0, 4)
          : [resolved.audioUrl];
        let played = false;
        for (const candidate of candidates) {
          if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
          audio.src = candidate;
          audio.load();
          try {
            await playWithAutoplayFallback();
        console.log("[playback] play() ok");
            played = true;
            break;
          } catch (error) {
            audio.removeAttribute("src");
            audio.load();
            if (autoplayWasBlocked(error)) throw error;
          }
        }
        if (itemKey(state && state.playback ? state.playback.current : null) !== loadingKey) return;
        console.log("[playback] bilibili candidates tried", candidates.length);
        if (!played) throw new Error("Bilibili 音频播放失败，已跳过");
      } else {
        const verified = await loadVerifiedMusicSource(item, loadingKey, forceResolve);
        if (!verified) return;
        await playWithAutoplayFallback();
      }
    } catch (error) {
      if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
      console.log("[playback] load error", error && error.name, error && error.message ? error.message : String(error));
      if (error && error.name === "AbortError") {
        try {
          if (!audio.paused) return;
          if (audio.currentSrc) await audio.play();
        } catch (ignored) { /* ignore */ }
        return;
      }
      if (item.type === "music" && item.sourceKey !== "local" && item.audioUrl && !forceResolve
        && await retryCurrentPlayback(item, "原播放地址失效，正在自动换源…")) return;
      if (item.type === "music" && item.sourceKey !== "local" && !sourceWorker) {
        await api("/api/playback/status", {
          method: "POST",
          body: JSON.stringify({ status: "error", position: 0, duration: 0 }),
        }).catch(() => {});
        hint(error.message);
        return;
      }
      await failCurrentPlayback(item, error);
    } finally {
      if (activeLoadKey === loadingKey) activeLoadKey = "";
    }
  }

  async function handleAudioElementError() {
    if (!hostToken) return;
    if (activeLoadKey) return; // the active load handles its own errors
    const item = state && state.playback ? state.playback.current : null;
    const failedKey = itemKey(item);
    if (!item || !failedKey || failedKey !== playbackRecoveryKey || playbackFailureTimer) return;
    if (item.type === "music" && item.sourceKey !== "local"
      && await retryCurrentPlayback(item, "音频地址无法播放，正在自动换源…")) return;
    await failCurrentPlayback(item, new Error("音频格式或播放地址不可用"));
  }

  function currentPosition() {
    const playback = state && state.playback ? state.playback : null;
    if (!playback) return 0;
    const current = playback.current;
    if (audio.currentSrc && current && itemKey(current) === playbackRecoveryKey) {
      return audio.currentTime || 0;
    }
    let position = Number(playback.position) || 0;
    if (playback.status === "playing" && playback.startedAt) {
      position = Math.max(position, (Date.now() - playback.startedAt) / 1000);
    }
    return position;
  }

  // ---------- 歌词 ----------
  function lyricTimeFromStamp(stamp) {
    const hourMatch = String(stamp).match(/^(\d{1,2}):(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
    if (hourMatch) return Number(hourMatch[1]) * 3600 + Number(hourMatch[2]) * 60 + Number(hourMatch[3]) + Number(`0.${hourMatch[4] || "0"}`);
    const minuteMatch = String(stamp).match(/^(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?$/);
    if (minuteMatch) return Number(minuteMatch[1]) * 60 + Number(minuteMatch[2]) + Number(`0.${minuteMatch[3] || "0"}`);
    return null;
  }

  function parseLyrics(text) {
    const parsed = [];
    const fallback = [];
    const creditLineRe = /^(?:lyrics|composed|written|produced|arranged|mixed|mastered|recorded|engineered|vocals|backing vocals|background vocals|guitar|bass|drums|piano|keyboards|strings|additional|programming|performed|published|executive producer|co-producer)\s*(?:by|：|:)\s/i;
    const creditLineCnRe = /^(?:作词|作曲|词曲|编曲|制作人|制作|混音(?:工程)?|录音(?:工程|助理)?|母带|监制|出品|合声|和声(?:编写)?|吉他|电吉他|贝斯|鼓|键盘|钢琴|弦乐|词|曲)[：:]/;
    for (const rawLine of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const line = rawLine.replace(/\[[^\]]+\]/g, "").trim();
      if (!line) continue;
      const stampRe = /\[([^\]]+)\]/g;
      const stamps = [];
      let stampMatch;
      while ((stampMatch = stampRe.exec(rawLine)) !== null) {
        const time = lyricTimeFromStamp(stampMatch[1]);
        if (time !== null) stamps.push(time);
      }
      if (stamps.length) {
        for (const time of stamps) parsed.push({ time, text: line });
      } else if (/^\[(ti|ar|al|by|offset|length|re|ve|language)\s*:/i.test(rawLine.trim())) {
        continue;
      } else {
        fallback.push(line);
      }
    }
    const sorted = parsed.sort((a, b) => a.time - b.time);
    const merged = [];
    for (const entry of sorted) {
      const last = merged[merged.length - 1];
      if (last && Math.abs(last.time - entry.time) < 0.01 && !last.trans) {
        last.trans = entry.text;
      } else {
        merged.push({ time: entry.time, text: entry.text, trans: "" });
      }
    }
    // 过滤“Lyrics by / Composed by / 作词 / 作曲”等制作信息行，避免外语歌片头密集闪烁
    const filtered = [];
    for (const entry of merged) {
      if (creditLineRe.test(entry.text) || creditLineCnRe.test(entry.text)) continue;
      filtered.push(entry);
    }
    return { lines: filtered, fallback };
  }

  function renderLyrics(position) {
    try {
      // 无词态：既没有时间轴歌词、也没有纯文本歌词时，歌词模式右栏改显示大字歌名 + 波形
      // （tv-host.css: body.nolyrics .lm-lines{display:none} / .lm-player{display:block}）
      document.body.classList.toggle("nolyrics", !lyricLines.length && !lyricFallbackText.length);
      if (!state || !state.playback || !state.playback.current) {
        const boxEls = ensureLyricsBox();
        if (boxEls) {
          for (let i = 0; i < boxEls.length; i += 1) {
            const text = i === LYRIC_BOX_ACTIVE_INDEX ? "等待歌词" : "";
            if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
          }
        }
        // 占位文案不套"唱到一半"的遮罩，否则 4 个字会被切成前亮后暗
        if (els.lyricCurrent) els.lyricCurrent.classList.add("peek-idle");
        renderLmLines(-1);
        return;
      }
      const offsetSeconds = (Number(state && state.lyricsOffsetMs) || 0) / 1000;
      const safePosition = Number.isFinite(position) ? position + offsetSeconds : 0;
      let active = -1;
      const boxEls = ensureLyricsBox();
      // 有歌了才套"唱到一半"的静态遮罩
      if (els.lyricCurrent && els.lyricCurrent.classList.contains("peek-idle")) {
        els.lyricCurrent.classList.remove("peek-idle");
      }
      if (!lyricLines.length) {
        lyricsActiveIndex = -1;
        pendingLyricsActive = -1;
        if (lyricFallbackText.length) {
          if (boxEls) {
            for (let i = 0; i < boxEls.length; i += 1) {
              const offset = i - LYRIC_BOX_ACTIVE_INDEX;
              const text = offset === 0
                ? (lyricFallbackText[1] || lyricFallbackText[0] || "歌词")
                : (lyricFallbackText[offset + 1] || "");
              if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
            }
          }
          renderLmLines(-1, lyricFallbackText);
        } else {
          if (boxEls) {
            for (let i = 0; i < boxEls.length; i += 1) {
              const text = i === LYRIC_BOX_ACTIVE_INDEX ? "暂无同步歌词" : "";
              if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
            }
          }
          renderLmLines(-1);
        }
        return;
      }
      for (let index = lyricLines.length - 1; index >= 0; index -= 1) {
        const lineTime = Number(lyricLines[index].time);
        if (Number.isFinite(lineTime) && lineTime <= safePosition + 0.15) {
          active = index;
          break;
        }
      }
      if (active < 0) active = 0;
      // 边界防抖：相邻行时间戳过近时先确认一次再切换，避免 250ms 刷新在行边界来回跳动导致闪烁
      if (active !== lyricsActiveIndex) {
        const previousTime = lyricsActiveIndex >= 0 && lyricLines[lyricsActiveIndex]
          ? Number(lyricLines[lyricsActiveIndex].time)
          : Number.NEGATIVE_INFINITY;
        const nextTime = Number(lyricLines[active] && lyricLines[active].time);
        const nearBoundary = Math.abs(nextTime - previousTime) < 0.3;
        if (nearBoundary) {
          if (pendingLyricsActive === active) {
            pendingLyricsActive = -1;
          } else {
            pendingLyricsActive = active;
            if (lyricsActiveIndex >= 0) active = lyricsActiveIndex;
          }
        } else {
          pendingLyricsActive = -1;
        }
      } else {
        pendingLyricsActive = -1;
      }
      lyricsActiveIndex = active;
      if (boxEls) {
        const start = active - LYRIC_BOX_ACTIVE_INDEX;
        for (let i = 0; i < boxEls.length; i += 1) {
          const idx = start + i;
          const line = idx >= 0 && idx < lyricLines.length ? lyricLines[idx] : null;
          if (i === LYRIC_BOX_ACTIVE_INDEX) {
            const html = line
              ? escapeHtml(line.text)
                + (line.trans ? '<br><span class="lyric-trans">' + escapeHtml(line.trans) + "</span>" : "")
              : "";
            if (boxEls[i].innerHTML !== html) boxEls[i].innerHTML = html;
          } else {
            const text = line ? line.text : "";
            if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
          }
        }
      }
      if (active >= 0) renderLmLines(active);
    } catch (error) { /* 单次渲染异常不中断后续刷新 */ }
  }

  async function loadLyrics(item, expectedKey) {
    lyricLines = [];
    lyricFallbackText = [];
    renderLyrics(0);
    if (!item || item.type !== "music") return;
    try {
      const response = await fetch("/api/lyrics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item }),
      });
      const data = await response.json();
      if (lyricItemKey !== expectedKey) return;
      const parsed = parseLyrics(data.lyric);
      lyricLines = parsed.lines;
      lyricFallbackText = parsed.fallback;
      renderLyrics(currentPosition());
    } catch (error) {
      if (lyricItemKey === expectedKey) lyricLines = [];
    }
  }

  // ---------- 渲染 ----------
  function queueSubLine(item) {
    const artist = escapeHtml(item.artist || "未知歌手");
    const requester = escapeHtml(item.requesterName || "用户");
    return `${artist} · ${requester}点播`;
  }

  function buildQueueRows(items) {
    const rows = [];
    const current = state && state.playback ? state.playback.current : null;
    if (current) {
      const row = document.createElement("li");
      row.className = "q-row current";
      row.innerHTML = `<span class="q-num">1</span><span class="q-meta"><strong>${escapeHtml(current.title)}</strong><small>${queueSubLine(current)}</small></span><span class="eq"><i></i><i></i><i></i></span>`;
      rows.push(row);
    }
    items.slice(0, 100).forEach((item, index) => {
      const row = document.createElement("li");
      row.className = "q-row";
      const number = String(index + 2);
      const duration = String(item.duration || "").trim();
      row.innerHTML = `<span class="q-num">${escapeHtml(number)}</span><span class="q-meta"><strong>${escapeHtml(item.title)}</strong><small>${queueSubLine(item)}</small></span><span class="q-status">${escapeHtml(duration || "等待中")}</span>`;
      rows.push(row);
    });
    return rows;
  }

  function renderQueue() {
    const items = Array.isArray(state && state.queue) ? state.queue : [];
    els.queueCount.textContent = `共 ${items.length} 首`;
    els.queuePill.innerHTML = `<b>${items.length}</b>首待播`;
    els.queuePill.classList.toggle("has", items.length > 0);
    const currentKey = itemKey(state && state.playback ? state.playback.current : null);
    const signature = currentKey + "|" + items.map((item) => String(item.songKey || item.id || "") + ":" + (item.pinned ? "1" : "0")).join("|");
    if (lastQueueSignatureSet && signature === lastQueueSignature) return;
    lastQueueSignature = signature;
    lastQueueSignatureSet = true;
    const rows = buildQueueRows(items);
    if (!rows.length) {
      els.queueList.innerHTML = '<li class="q-empty">还没有人点歌</li>';
      return;
    }
    els.queueList.innerHTML = "";
    rows.slice(0, 6).forEach((row) => els.queueList.append(row));
  }

  function renderQueueOverlay() {
    const items = Array.isArray(state && state.queue) ? state.queue : [];
    const rows = buildQueueRows(items);
    if (!rows.length) {
      els.queueOverlayList.innerHTML = '<li class="q-empty">还没有人点歌</li>';
      return;
    }
    els.queueOverlayList.innerHTML = "";
    rows.forEach((row) => els.queueOverlayList.append(row));
  }

  function renderCurrent() {
    const current = state && state.playback ? state.playback.current : null;
    if (current) {
      ensureWaveform(current);
      els.currentSource.textContent = current.type === "bilibili"
        ? "Bilibili 音频"
        : current.requesterId === "__popular__"
          ? `${current.sourceName || "音乐"} · 热门随机播放`
          : `${current.sourceName || "音乐"} · ${current.requesterName || "用户"}点播`;
      els.currentTitle.textContent = current.title;
      els.currentArtist.textContent = [current.artist, current.album].filter(Boolean).join(" · ");
      const isBili = current.type === "bilibili";
      const cover = isBili ? biliCover(current.coverUrl) : proxiedCover(current.coverUrl);
      if (cover) {
        if (cover !== lastCoverUrl) {
          lastCoverUrl = cover;
          const image = document.createElement("img");
          image.alt = "";
          image.decoding = "async";
          image.src = cover;
          image.onerror = () => {
            image.onerror = null;
            if (isBili) {
              image.remove();
              if (lastCoverUrl === cover) lastCoverUrl = "";
            } else {
              image.src = "/default-cover.png";
            }
          };
          els.currentCover.innerHTML = "";
          els.currentCover.append(image);
          els.currentCover.classList.add("has-art");
        }
      } else if (lastCoverUrl !== "") {
        lastCoverUrl = "";
        els.currentCover.classList.remove("has-art");
        els.currentCover.innerHTML = "<span>♪</span>";
      }
    } else {
      ensureWaveform(null);
      els.currentSource.textContent = "正在播放";
      els.currentTitle.textContent = "房间已就绪";
      els.currentArtist.textContent = "用手机扫码点一首歌";
      els.currentCover.innerHTML = '<img src="/default-cover.png" alt="">';
      els.currentCover.classList.add("has-art");
    }
  }

  // ---------- 分段竖条波形进度条（主页 / 歌词模式左栏 / 无词态，共三处） ----------
  // 波形是**纯合成装饰**（数学函数），完全不碰音频数据、不做任何解码/分析。
  // 为什么连 240 桶峰值解码也砍了：投影仪 2GB 内存的 Chrome 66 上，
  // 任何 OfflineAudioContext 整曲 decodeAudioData 都有 OOM 风险 ——
  // 连续放几首，GC 来不及回收，就会"播一会就闪退"。
  // 合成包络零内存压力、零网络请求、切歌时按歌曲 key 换一组 seed，看起来每首不一样。
  const WAVE_GROUPS = [
    { bars: "#wbars", dot: "#wdot", fallbackWidth: 1120 },
    { bars: "#wbars2", dot: "#wdot2", fallbackWidth: 456 },
    { bars: "#wbars3", dot: "#wdot3", fallbackWidth: 760 },
  ];
  const waveGroups = [];
  let waveSeed = 20261027;   // 当前歌曲的合成波形 seed，切歌时换

  // 合成波形包络：叠加多个不同频率的正弦 + 低频随机抖动，模拟"歌曲有起伏"。
  // 只用加法和乘法，几万根柱子也瞬间算完，不存在内存/性能压力。
  function syntheticWave(count, seedBase) {
    let seed = seedBase;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };
    const out = new Float32Array(count);
    let value = 0.5;
    for (let i = 0; i < count; i += 1) {
      // 多段不同频率的正弦叠出"段落感"：主歌/副歌的缓急变化
      const env = 0.50
        + 0.22 * Math.sin(i * 0.031 + 1.2)   // 慢：整首歌大起伏
        + 0.16 * Math.sin(i * 0.17 + 0.4)    // 中：乐句
        + 0.09 * Math.sin(i * 0.53 + 2.8);   // 快：节奏感
      const jitter = 0.5 + rnd() * 0.7;
      value = value * 0.45 + env * jitter * 0.55;
      out[i] = Math.max(0.12, Math.min(1, value));
    }
    return out;
  }

  // ---------- 进度条风格：只有「普通 plain」和「波形 wave」两种 ----------
  // 心电图皮肤（8 套）整套删除：它们是 canvas + 每帧 rAF 重绘 + 实时响度驱动，
  // 投影仪上既耗内存又和闪退强相关。现在 wave 是纯 CSS 竖条，plain 是一根细线，
  // 都不需要 canvas、不需要 rAF、不需要音频分析。
  const ECG_STYLE_SET = { plain: 1, wave: 1 };

  let progressStyle = "wave";       // 固定风格 key：plain 或 wave
  let activeSkin = "wave";          // 当前实际生效的风格
  let lastProgressRatio = 0;        // 最近一次已知进度，音频时钟不可用时兜底

  function normalizeStyleKey(style) {
    const key = String(style || "").trim();
    return ECG_STYLE_SET[key] ? key : "wave";
  }

  function applyProgressStyle(style, random) {
    progressStyle = normalizeStyleKey(style);
    // 只剩两种，没有"随机"概念了：忽略 random 入参，恒为 false
    activeSkin = progressStyle;
    // plain = 一根细线进度条（隐藏竖条波形）；wave = 分段竖条。都由 CSS 类切换。
    document.body.classList.toggle("progress-plain", activeSkin === "plain");
  }

  function applyWaveHeights() {
    // 只更新竖条高度；波形是纯合成的 fallback，不依赖任何解码结果
    for (let g = 0; g < waveGroups.length; g += 1) {
      const group = waveGroups[g];
      if (!group.items.length) continue;
      const values = group.fallback;
      for (let i = 0; i < group.items.length; i += 1) {
        const p = Math.max(0, Math.min(1, values[i] || 0));
        // 最小 12% 留一道细线，静音段不会整段消失
        group.items[i].style.height = `${(12 + 88 * p).toFixed(1)}%`;
      }
    }
  }

  function buildWaveBars() {
    waveGroups.length = 0;
    WAVE_GROUPS.forEach((def, gi) => {
      const bars = document.querySelector(def.bars);
      if (!bars) return;
      const dot = document.querySelector(def.dot);
      const width = bars.clientWidth
        || (bars.parentElement && bars.parentElement.clientWidth)
        || def.fallbackWidth;
      const count = Math.max(60, Math.min(150, Math.round(width / 7)));
      const fallback = syntheticWave(count, waveSeed + gi * 7717);
      const parts = [];
      for (let i = 0; i < count; i += 1) {
        parts.push(`<i style="height:${(12 + 88 * fallback[i]).toFixed(1)}%"></i>`);
      }
      bars.innerHTML = parts.join("");
      waveGroups.push({
        bars, dot,
        items: Array.prototype.slice.call(bars.children),
        fallback,
        lastCut: -1,
      });
    });
    applyWaveHeights();
  }

  // 切歌时重新生成一组合成波形：按歌曲 key 稳定取 seed，同一首永远同一套，换歌才变。
  function ensureWaveform(current) {
    const key = itemKey(current);
    // 用 key 的 hash 当 seed，同一首歌波形一致、不同歌波形不同
    let h = 0;
    const str = String(key || "");
    for (let i = 0; i < str.length; i += 1) h = (h * 31 + str.charCodeAt(i)) | 0;
    waveSeed = 20261027 + (h % 99991);
    buildWaveBars();
  }

  function renderWaveProgress(ratio) {
    const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
    lastProgressRatio = clamped;   // 音频时钟还拿不到时长时，皮肤退回到这里
    const percent = `${(clamped * 100).toFixed(2)}%`;
    // 普通模式的细线进度用这个变量驱动填充宽度（CSS 里 .progress-plain .wbar::before 读它）
    document.body.style.setProperty("--yiqi-progress", percent);
    for (let g = 0; g < waveGroups.length; g += 1) {
      const group = waveGroups[g];
      // 圆点定位：left 设百分比（相对 .wbar 宽度），CSS 的 translate(-50%,-50%) 负责居中，
      // 圆点中心正好落在 percent 位置。去掉上一版每帧 calc(px) 的写法（每帧强制重排）。
      // 圆点直径 13px，left:0% 时中心在 -6.5px、left:100% 时在 100%+6.5px，略有溢出但
      // 被 .wbar 的 overflow 和视觉上可接受；这里不做钳制，避免每帧额外计算。
      if (group.dot) group.dot.style.left = percent;
      if (activeSkin !== "wave") continue;   // 普通模式不用逐条改 class
      if (!group.items.length) continue;
      const cut = Math.round(group.items.length * clamped);
      if (cut === group.lastCut) continue;
      group.lastCut = cut;
      for (let i = 0; i < group.items.length; i += 1) {
        const item = group.items[i];
        if (i < cut) {
          if (!item.classList.contains("on")) item.classList.add("on");
          const isHead = i === cut - 1;
          if (isHead !== item.classList.contains("head")) item.classList.toggle("head", isHead);
        } else if (item.classList.contains("on")) {
          item.classList.remove("on");
          item.classList.remove("head");
        }
      }
    }
  }

  let lastRenderedSecond = -1;
  let lastProgressPercent = -1;

  function renderProgress() {
    if (!state) return;
    const playback = state.playback || {};
    const position = currentPosition();
    const duration = Number(playback.duration) || 0;
    // 秒数文本（0:00 这类）一秒才变一次，没必要每 250ms 都写 DOM。
    // 只有在整秒变化时才更新，减少无意义的 DOM 写和回流。
    const wholeSecond = Math.floor(position);
    if (wholeSecond !== lastRenderedSecond) {
      lastRenderedSecond = wholeSecond;
      const text = formatTime(position);
      const total = formatTime(duration);
      els.elapsed.textContent = text;
      els.duration.textContent = total;
      const lmElapsed = document.getElementById("lmElapsed");
      const lmDuration = document.getElementById("lmDuration");
      const lmPlayerElapsed = document.getElementById("lmPlayerElapsed");
      const lmPlayerDuration = document.getElementById("lmPlayerDuration");
      if (lmElapsed) lmElapsed.textContent = text;
      if (lmDuration) lmDuration.textContent = total;
      if (lmPlayerElapsed) lmPlayerElapsed.textContent = text;
      if (lmPlayerDuration) lmPlayerDuration.textContent = total;
    }
    // 顶部细进度条（若有）也按百分比更新，但用整数百分比避免高频写
    const pct = duration ? Math.min(100, (position / duration) * 100) : 0;
    const pctInt = Math.round(pct);
    if (pctInt !== lastProgressPercent) {
      lastProgressPercent = pctInt;
      els.progress.style.width = `${pctInt}%`;
    }
    renderWaveProgress(duration ? position / duration : 0);
    renderLyrics(position);
  }

  // 音量只有手机端能改（state.volume 0-100），TV 这边只负责如实显示 + 本机静音。
  // 之前那个按钮的 64 是写死在 HTML 里的假数字，所以看起来永远不同步。
  function renderVolume() {
    const el = els.volumeValue;
    if (!el) return;
    const muted = !!(audio && audio.muted);
    const raw = Number(state && state.volume);
    const value = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
    const text = muted ? "静音" : (value === null ? "--" : String(value));
    if (el.textContent !== text) el.textContent = text;
    if (els.volumeButton) {
      els.volumeButton.classList.toggle("is-muted", muted);
      const label = muted ? "取消静音" : "静音";
      if (els.volumeButton.getAttribute("aria-label") !== label) els.volumeButton.setAttribute("aria-label", label);
    }
  }

  function bindVolumeButton() {
    if (!els.volumeButton || els.volumeButton.dataset.bound) return;
    els.volumeButton.dataset.bound = "1";
    els.volumeButton.addEventListener("click", () => {
      if (!audio) return;
      // 用 muted 而不是 volume=0：交叉淡化会不断重写 audio.volume，写 0 会被冲掉
      audio.muted = !audio.muted;
      renderVolume();
    });
  }

  // 遥控器按"确定"也走 click，但投影仪上看不出 :active 的 0.97 缩放 ——
  // 距离远、尺寸小，等于没反馈。这里补一个明显的按压回弹（动画在 tv-host.css 的 .is-press）。
  function bindPressFeedback(el) {
    if (!el || el.dataset.pressBound) return;
    el.dataset.pressBound = "1";
    el.addEventListener("click", () => {
      el.classList.remove("is-press");
      void el.offsetWidth;              // 强制回流，连按两次动画也能重播
      el.classList.add("is-press");
      setTimeout(() => el.classList.remove("is-press"), 520);
    });
  }

  // 更新 stat 卡片（已连设备/今日已播）里的数字，保留 <small> 单位小字不动。
  function setStatNumber(el, value) {
    if (!el) return;
    const small = el.querySelector("small");
    const num = document.createTextNode(String(value));
    // 先移除旧文本节点（strong 的第一个子节点是数字文本），再把新数字插回 small 前面
    while (el.firstChild && el.firstChild !== small) el.removeChild(el.firstChild);
    el.insertBefore(num, small);
  }

  function renderState(nextState) {
    const previousCurrent = state && state.playback ? state.playback.current : null;
    state = nextState;
    const nextOverscan = Math.max(88, Math.min(100, Number(nextState && nextState.screenOverscan) || 100));
    if (nextOverscan !== screenOverscan) {
      screenOverscan = nextOverscan;
      try { applyTvResolutionScale(); } catch (error) { /* ignore */ }
      reportTvEnv();
    }
    applyLyricsLineCount();
    applyLyricsEffects();
    applyProgressStyle(state && state.progressStyle);
    applyLyricsPower();
    applyTheme(state && state.theme);
    const roomName = String((state && state.roomName) || "一起听");
    els.roomName.textContent = roomName;
    document.title = `${roomName} · 一起听 TV`;
    applyPowerMode();
    renderSourceName();
    renderQualityTag();
    const online = Number(state && state.online) || 0;
    els.onlineCount.innerHTML = `<b>${online}</b>人在线`;
    // 右侧「已连设备」「今日已播」两个统计卡片：接真实数据。
    // 之前 HTML 写死 0，看起来像贴图。这里用 state.online 和 state.playedToday 更新数字，
    // 单位小字（台/首）保留在 <small> 里，只替换 strong 的文本节点。
    if (els.onlineDevices) setStatNumber(els.onlineDevices, online);
    if (els.playedToday) setStatNumber(els.playedToday, Number(state && state.playedToday) || 0);
    renderVolume();
    const lanList = state && Array.isArray(state.lanUrls) ? state.lanUrls : [];
    const lanUrl = String(lanList[0] || location.origin).replace(/\/+$/, "") + "/";
    els.qrAddress.textContent = lanUrl;
    els.qrAddress.title = lanUrl;
    if (lanUrl !== lastQrKey) {
      lastQrKey = lanUrl;
      els.qrImage.src = `/api/connect-qr.svg?v=${Date.now()}`;
    }
    renderQueue();
    renderCurrent();
    renderProgress();
    updatePlayPauseIcon();
    updateLyricsMode();
    updateRepeatIcon();
    // 首帧落地：到这里界面已经有真实内容了，撤掉启动看门狗的兜底提示。
    // 注意必须放在 state 渲染之后——以前没有这个信号，脚本静默死掉时
    // 屏幕就是纯黑，在投影仪上完全分不清是没渲染还是没加载。
    try {
      if (window.__yiqiBoot && window.__yiqiBoot.ready) window.__yiqiBoot.ready();
    } catch (error) { /* ignore */ }
    applyLyricsBg(state && state.lyricsBgUrl);
    const current = state && state.playback ? state.playback.current : null;
    const nextKey = itemKey(current);
    const transTick = Number(state && state.lyricsTranslationTick) || 0;
    if (transTick !== lastLyricsTranslationTick) {
      lastLyricsTranslationTick = transTick;
      if (current) void loadLyrics(current, lyricItemKey);
    }
    if (nextKey !== lyricItemKey) {
      lyricItemKey = nextKey;
      void loadLyrics(current, nextKey);
    }
    const modeTick = Number(state && state.lyricsModeTick) || 0;
    if (modeTick !== lastLyricsModeTick) {
      lastLyricsModeTick = modeTick;
      toggleLyricsMode();
    }
    const pauseTick = Number(state && state.playPauseTick) || 0;
    if (pauseTick !== lastPlayPauseTick) {
      lastPlayPauseTick = pauseTick;
      void togglePlayPause();
    }
    const volTick = Number(state && state.volumeTick) || 0;
    if (volTick !== lastVolumeTick) {
      lastVolumeTick = volTick;
      applyDeviceVolume(Number(state && state.volume) || 0);
    }
    const cfTick = Number(state && state.musicCrossfadeTick) || 0;
    if (cfTick !== lastMusicCrossfadeTick) {
      lastMusicCrossfadeTick = cfTick;
      const nextEnabled = state.musicCrossfadeEnabled !== false;
      const nextSeconds = Math.max(2, Math.min(8, Number(state && state.musicCrossfadeSeconds) || 4));
      if (nextEnabled !== crossfadeEnabled || nextSeconds !== crossfadeSeconds) {
        cancelCrossfade();
        crossfadeEnabled = nextEnabled;
        crossfadeSeconds = nextSeconds;
      }
    }
    const seekTickNow = Number(state && state.seekTick) || 0;
    if (seekTickNow !== lastSeekTick) {
      lastSeekTick = seekTickNow;
      const target = Number(state && state.seekTarget) || 0;
      const duration = audio.duration;
      const clamped = Number.isFinite(duration) && duration > 0 ? Math.min(target, duration) : target;
      if (Number.isFinite(clamped) && clamped >= 0) {
        try {
          audio.currentTime = clamped;
          if (audio.paused && state && state.playback && state.playback.status === "playing") {
            void audio.play().catch(() => {});
          }
          sendPlaybackStatus("playing");
        } catch (error) { /* ignore */ }
      }
    }
    const qualityTickNow = Number(state && state.qualityTick) || 0;
    if (qualityTickNow !== lastQualityTick) {
      lastQualityTick = qualityTickNow;
      const current = state && state.playback ? state.playback.current : null;
      if (current && state.playback.status === "playing") {
        hint("音质已切换，正在重新加载当前歌曲…");
        void loadHostPlayback(current, true);
      }
    }
    const lyricsOffsetTickNow = Number(state && state.lyricsOffsetTick) || 0;
    if (lyricsOffsetTickNow !== lastLyricsOffsetTick) {
      lastLyricsOffsetTick = lyricsOffsetTickNow;
      try { renderLyrics(currentPosition()); } catch (error) { /* ignore */ }
    }
    const nextPlaybackKey = current ? `${nextKey}:${state.playback.playbackId || "legacy"}` : "";
    if (hostToken && nextPlaybackKey !== currentKey) {
      if (!crossfadeHandoffKey || crossfadeHandoffKey !== nextKey) cancelCrossfade();
      currentKey = nextPlaybackKey;
      playbackRecoveryKey = nextKey;
      playbackRecoveryCount = 0;
      playbackRecoveryInFlight = false;
      previewRejectedSources.clear();
      activeResolvedSource = "";
      clearTimeout(playbackFailureTimer);
      playbackFailureTimer = 0;
      void loadHostPlayback(current);
    } else if (!current && previousCurrent) {
      currentKey = "";
    }
    if (Date.now() >= hintOverrideUntil && els.statusLine && state && state.netStatus) {
      if (state.netStatus.ok === false) {
        els.statusLine.textContent = "外网异常：无法访问外网，请检查电视网络";
      } else if (state.netStatus.checkedAt && !els.statusLine.textContent) {
        els.statusLine.textContent = "网络正常";
      }
    }
    try { localStorage.setItem("yiqi-tv-theme", (state && state.theme) || "dark"); } catch (error) { /* ignore */ }
    const revision = Number(state && state.sourceRevision) || 0;
    if (hostToken && revision > lastServerSourceRevision) {
      lastServerSourceRevision = revision;
      void loadServerSource(revision);
    }
  }

  // ---------- 控制 ----------
  let lyricsModeOpen = false;
  let lmEnterTimer = 0;

  let lmLineEls = null;
  let lyricsBoxEls = null;
  let lyricsPeekBound = false;
  let lmFallbackText = [];
  let lmVisibleLines = 7;
  let lmActiveIndex = 3;
  let lyricsActiveIndex = -1;
  let pendingLyricsActive = -1;
  let lmEffectsEnabled = true;
  let lmLowPower = false;
  let lmWeakDetected = null;
  let lmSweepRafId = 0;
  let lmSweepFrame = 0;
  const lmReducedMotion = window.matchMedia ? window.matchMedia("(prefers-reduced-motion: reduce)") : null;

  function applyLyricsEffects() {
    const enabled = !state || state.lyricsEffectsEnabled !== false;
    lmEffectsEnabled = enabled;
    if (els.lyricsMode) els.lyricsMode.classList.toggle("effects-off", !enabled);
    if (enabled) scheduleLmSweep();
  }

  function detectWeakDevice() {
    if (lmWeakDetected !== null) return lmWeakDetected;
    try {
      // 旧 WebView 内核（Chrome ≤ 72）一律按弱设备处理：它没有现代合成层优化，
      // backdrop-filter / 大半径 blur / box-shadow 过渡都极慢，投影仪上就是"卡卡的"。
      // 即便 deviceMemory / hardwareConcurrency 探不到，也兜底降级。
      const ua = String(navigator.userAgent || "");
      const m = ua.match(/Chrome\/(\d+)/);
      if (m && Number(m[1]) > 0 && Number(m[1]) <= 72) {
        lmWeakDetected = true;
        return true;
      }
      const cores = navigator.hardwareConcurrency;
      const memory = navigator.deviceMemory;
      // 四核是电视/投影仪的标配（T982 = 4×A55），不能只看核数 —— 否则投影仪上
      // 永远进 lowfx、扫光降帧，看起来就像"特效没了"。
      // 但投影仪内存普遍只有 2GB（deviceMemory 报 2），交叉淡化/预缓冲两个流同时
      // 拉取会让它卡顿甚至闪退。所以内存 ≤2GB 也算弱设备：降级扫光/预缓冲，但不降歌词。
      if (typeof cores === "number" && cores > 0 && cores <= 2) {
        lmWeakDetected = true;
        return true;
      }
      if (typeof memory === "number" && memory > 0 && memory <= 2) {
        lmWeakDetected = true;
        return true;
      }
    } catch (error) { /* ignore */ }
    lmWeakDetected = false;
    return false;
  }

  function applyLyricsPower() {
    const mode = state && state.lyricsLowPower ? String(state.lyricsLowPower) : "auto";
    lmLowPower = mode === "on" || (mode === "auto" && detectWeakDevice());
    // 弱设备连大屏整体一起降级：关掉大面积 backdrop-filter / 高半径 blur（CSS 的 body.lowfx）
    if (lmLowPower) document.body.classList.add("lowfx");
    else document.body.classList.remove("lowfx");
    if (els.lyricsMode) els.lyricsMode.classList.toggle("low-power", lmLowPower);
  }

  function applyLyricsLineCount() {
    const count = Math.max(1, Math.min(8, Number(state && state.lyricsLineCount) || 7));
    if (count === lmVisibleLines) return;
    lmVisibleLines = count;
    lmActiveIndex = Math.floor((count - 1) / 2);
    if (lmLineEls) {
      for (const el of lmLineEls) {
        try { el.remove(); } catch (error) { /* ignore */ }
      }
      lmLineEls = null;
    }
    if (els.lmLines) els.lmLines.innerHTML = "";
    try { renderLyrics(currentPosition()); } catch (error) { /* ignore */ }
  }

  function ensureLmLines() {
    if (lmLineEls) return lmLineEls;
    lmLineEls = [];
    for (let i = 0; i < lmVisibleLines; i += 1) {
      const offset = i - lmActiveIndex;
      const absOffset = Math.abs(offset);
      const depth = offset === 0
        ? "current"
        : (absOffset === 2 ? "dim far" : absOffset === 3 ? "dim far3" : absOffset >= 4 ? "dim far4" : "dim");
      const el = document.createElement(offset === 0 ? "strong" : "span");
      el.className = `lm-line ${depth}`;
      if (offset === 0) {
        // 当前行只有一层白字 + 一次 alpha 遮罩（对齐 am_atv 的 DstIn）。
        // 之前是三层叠字（未唱/已唱/前沿红边），等于把同一句歌词画三遍，
        // 低配 TV 上这是最贵的开销；现在一行只有一层文本，逐字只改 span 的 color。
        el.classList.add("lyr");
        el.innerHTML = '<span class="lyr-line"></span>';
      }
      els.lmLines.append(el);
      lmLineEls.push(el);
    }
    return lmLineEls;
  }

  const LYRIC_BOX_LINES = 3;
  const LYRIC_BOX_ACTIVE_INDEX = 1;

  // 主页歌词预览已经是单层（.peek-line）——JS 只写 #lyricCurrent 的文本，
  // 高亮由 CSS 的静态 alpha 遮罩给出，不再需要把文本复制到另外两层。
  function bindPeekLayers() {
    if (lyricsPeekBound) return;
    lyricsPeekBound = true;
  }

  function ensureLyricsBox() {
    if (!els.lyrics) return null;
    // 由 HTML 提供固定结构，直接复用，不要清空重建
    if (els.lyricPrev && els.lyricCurrent && els.lyricNext) {
      bindPeekLayers();
      lyricsBoxEls = [els.lyricPrev, els.lyricCurrent, els.lyricNext];
      return lyricsBoxEls;
    }
    if (lyricsBoxEls && lyricsBoxEls.length === LYRIC_BOX_LINES) return lyricsBoxEls;
    lyricsBoxEls = [];
    els.lyrics.innerHTML = "";
    els.lyrics.classList.remove("compact");
    for (let i = 0; i < LYRIC_BOX_LINES; i += 1) {
      const offset = i - LYRIC_BOX_ACTIVE_INDEX;
      const el = document.createElement(offset === 0 ? "strong" : "span");
      el.className = offset === 0 ? "lyric current" : (offset < 0 ? "lyric prev" : "lyric next");
      els.lyrics.append(el);
      lyricsBoxEls.push(el);
    }
    return lyricsBoxEls;
  }

  function buildLmLineHtml(line) {
    if (!line) return "…";
    // 整行一次性画出来，进度交给 .lyr-line 上的水平渐变遮罩（--p），
    // 不再按字拆 span —— 拆字会让相邻单元离散跳变，看起来像闪。
    return escapeHtml(line.text)
      + (line.trans ? '<br><span class="lm-trans">' + escapeHtml(line.trans) + "</span>" : "");
  }


  // am_atv 的 KaraokeMaskRamp：整行文字恒为全亮，进度由一层水平渐变遮罩编码 alpha。
  // 每帧只写一个 --p，推进是连续的软边，不会出现"一个字一个字跳"的闪烁。
  function setLmSweep(el, progress) {
    if (!el) return;
    const layer = el.firstElementChild;
    if (!layer) return;
    const clamped = Math.max(0, Math.min(1, Number(progress) || 0));
    const q = Math.round(clamped * 240) / 240;
    if (el.__p === q) return;
    el.__p = q;
    layer.style.setProperty("--p", q.toFixed(4));
  }


  // 设计稿是「单行大字」，但真实歌词常比设计稿示例长很多。
  // 这里在文本变化后量一次宽度，超宽就逐级缩字号，保证永远单行（换行会毁掉遮罩扫光）。
  function lmBaseFontSize(el) {
    if (!el) return 36;
    if (el.classList.contains("current")) return 68;
    if (el.classList.contains("far4")) return 26;
    if (el.classList.contains("far3")) return 28;
    if (el.classList.contains("far")) return 32;
    return 36;
  }

  function fitLmLine(el) {
    if (!el || !el.clientWidth) return;
    const base = lmBaseFontSize(el);
    el.style.fontSize = "";
    let size = base;
    let guard = 0;
    while (size > base * 0.55 && el.scrollWidth > el.clientWidth + 1 && guard < 26) {
      size -= 2;
      el.style.fontSize = `${size}px`;
      guard += 1;
    }
  }

  function setLmSlot(el, isCurrent, content, slotIndex) {
    if (!el) return;
    let changed = false;
    if (isCurrent) {
      const layer = el.firstElementChild;
      if (layer && layer.innerHTML !== content) {
        layer.innerHTML = content;
        // 换行：把遮罩进度归零，但不要做任何入场动画
        // （逐个 slot 做 opacity 入场会整块闪一下，这就是"一闪一闪"的来源）
        el.__p = -1;
        setLmSweep(el, 0);
        changed = true;
      }
    } else if (el.textContent !== content) {
      el.textContent = content;
      changed = true;
    }
    if (changed) {
      fitLmLine(el);
    }
  }

  function renderLmLines(active, fallbackText) {
    lmFallbackText = fallbackText || lmFallbackText;
    const lmEls = ensureLmLines();
    if (active < 0 || !lyricLines.length) {
      const source = lmFallbackText && lmFallbackText.length ? lmFallbackText : ["", "等待歌词", ""];
      const texts = new Array(lmVisibleLines).fill("");
      texts[lmActiveIndex - 1] = source[0] || "";
      texts[lmActiveIndex] = source[1] || source[0] || "歌词";
      texts[lmActiveIndex + 1] = source[2] || "";
      for (let i = 0; i < lmVisibleLines; i += 1) {
        setLmSlot(lmEls[i], i === lmActiveIndex, texts[i], i);
      }
      const activeEl = lmEls[lmActiveIndex];
      // 没有歌词时这一行要么是歌名要么是「等待歌词」，必须整行全亮
      setLmSweep(activeEl, 1);
      return;
    }
    const activeLine = lyricLines[active];
    const playbackDuration = Number(state.playback.duration) || 0;
    const activeTime = Number(activeLine.time);
    const nextLine = lyricLines[active + 1];
    const nextTime = nextLine
      ? Number(nextLine.time)
      : (playbackDuration > activeTime ? playbackDuration : activeTime + 5);
    const start = active - lmActiveIndex;
    for (let i = 0; i < lmVisibleLines; i += 1) {
      const idx = start + i;
      const lineAt = idx >= 0 && idx < lyricLines.length ? lyricLines[idx] : null;
      if (i === lmActiveIndex) {
        setLmSlot(lmEls[i], true, lineAt ? buildLmLineHtml(lineAt) : "…", i);
      } else {
        setLmSlot(lmEls[i], false, lineAt ? lineAt.text : "", i);
      }
    }
  }

  function scheduleLmSweep() {
    if (!lmSweepRafId && lyricsModeOpen && lmEffectsEnabled) {
      lmSweepRafId = requestAnimationFrame(updateLmSweep);
    }
  }

  function stopLmSweep() {
    if (lmSweepRafId) {
      cancelAnimationFrame(lmSweepRafId);
      lmSweepRafId = 0;
    }
  }

  function updateLmSweep() {
    lmSweepRafId = 0;
    if (!lyricsModeOpen || !lmEffectsEnabled) return;
    lmSweepRafId = requestAnimationFrame(updateLmSweep);
    if (document.hidden) return;
    // 弱设备降帧：正常约 30fps，流畅模式约 20fps（扫光本身 2~4 秒，视觉无差别）
    const step = lmLowPower ? 3 : 2;
    lmSweepFrame = (lmSweepFrame + 1) % step;
    if (lmSweepFrame !== 0) return;
    const el = lmLineEls && lmLineEls[lmActiveIndex];
    if (!el || !state?.playback?.current || !lyricLines.length || lyricsActiveIndex < 0) return;
    const offsetSeconds = (Number(state && state.lyricsOffsetMs) || 0) / 1000;
    const position = currentPosition() + offsetSeconds;
    const line = lyricLines[lyricsActiveIndex];
    const lineTime = Number(line.time);
    const duration = Number(state.playback.duration) || 0;
    const nextLine = lyricLines[lyricsActiveIndex + 1];
    const nextTime = nextLine ? Number(nextLine.time) : (duration > lineTime ? duration : lineTime + 5);
    const span = Math.max(0.8, nextTime - lineTime);
    let progress = Math.max(0, Math.min(1, (position - lineTime) / span));
    // 量化进度，数值不变就不写样式，减少重绘
    const quant = lmLowPower ? 100 : 200;
    progress = Math.round(progress * quant) / quant;
    setLmSweep(el, progress);
  }

  let appliedLyricsBg = "";

  function startLyricsVideo(video) {
    if (!video || !video.src) return;
    try {
      const promise = video.play();
      if (promise && typeof promise.catch === "function") promise.catch(() => {});
    } catch (error) { /* ignore */ }
  }

  function applyLyricsBg(url) {
    if (!els.lmBg) return;
    const opacityPercent = Math.max(0, Math.min(100, Number(state && state.lyricsBgOpacity) || 90));
    const ratio = opacityPercent / 100;
    // 透明度语义：0 = 背景全透明（显示深色兜底，不透出主页），100 = 原图显示
    els.lmBg.style.opacity = String(ratio);
    if (els.lmScrim) els.lmScrim.style.opacity = String(1 - ratio);
    const clean = String(url || "").trim();
    els.lyricsMode.classList.toggle("has-bg", Boolean(clean));
    if (clean === appliedLyricsBg) {
      const video = els.lmBg.querySelector("video");
      if (video && video.paused) startLyricsVideo(video);
      return;
    }
    appliedLyricsBg = clean;
    els.lmBg.innerHTML = "";
    if (!clean) return;
    if (/.(mp4|webm|ogg|ogv|mov|m4v)([?#].*)?$/i.test(clean)) {
      const video = document.createElement("video");
      video.setAttribute("muted", "");
      video.muted = true;
      video.loop = true;
      video.autoplay = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("webkit-playsinline", "");
      video.preload = "auto";
      video.disableRemotePlayback = true;
      video.addEventListener("loadedmetadata", () => startLyricsVideo(video));
      video.addEventListener("canplay", () => startLyricsVideo(video));
      video.addEventListener("ended", () => { try { video.currentTime = 0; startLyricsVideo(video); } catch (error) { /* ignore */ } });
      video.src = clean;
      els.lmBg.append(video);
      startLyricsVideo(video);
    } else {
      const img = document.createElement("img");
      img.src = clean;
      img.alt = "";
      els.lmBg.append(img);
    }
  }

  function updateLyricsMode() {
    const current = state && state.playback ? state.playback.current : null;
    els.lmTitle.textContent = current ? current.title : "—";
    els.lmArtist.textContent = current ? String(current.artist || "") : "";
    const lmPlayerTitle = document.getElementById("lmPlayerTitle");
    const lmPlayerArtist = document.getElementById("lmPlayerArtist");
    if (lmPlayerTitle) lmPlayerTitle.textContent = current ? current.title : "—";
    if (lmPlayerArtist) lmPlayerArtist.textContent = current ? String(current.artist || "") : "";
    const isBili = current && current.type === "bilibili";
    const cover = isBili ? biliCover(current && current.coverUrl) : proxiedCover(current && current.coverUrl);
    if (cover) {
      const onError = isBili ? "this.remove()" : "this.onerror=null;this.src='/default-cover.png'";
      els.lmCover.innerHTML = `<img src="${escapeHtml(cover)}" alt="" onerror="${onError}">`;
    } else {
      els.lmCover.innerHTML = "<span>♪</span>";
    }
  }

  // 只改文字节点，不动按钮里的图标。
  // 以前直接给按钮赋 textContent，会把 <svg> 一起删掉，按钮就退化成一行文字。
  function setLyricsButtonLabel(text) {
    const label = els.lyricsModeButton && els.lyricsModeButton.querySelector("#lyricsModeLabel");
    if (label) { label.textContent = text; return; }
    if (els.lyricsModeButton) els.lyricsModeButton.textContent = text;
  }

  function openLyricsMode() {
    lyricsModeOpen = true;
    els.lyricsMode.classList.add("active");
    els.lyricsMode.classList.add("entering");
    els.lyricsModeButton.classList.add("active");
    setLyricsButtonLabel("退出歌词");
    updateLyricsMode();
    applyLyricsBg(state && state.lyricsBgUrl);
    renderLyrics(currentPosition());
    const current = state && state.playback ? state.playback.current : null;
    if (current && lyricItemKey === itemKey(current)) void loadLyrics(current, lyricItemKey);
    scheduleLmSweep();
    clearTimeout(lmEnterTimer);
    lmEnterTimer = setTimeout(() => {
      if (els.lyricsMode) els.lyricsMode.classList.remove("entering");
    }, 850);
  }

  function closeLyricsMode() {
    lyricsModeOpen = false;
    clearTimeout(lmEnterTimer);
    stopLmSweep();
    if (els.lyricsMode) els.lyricsMode.classList.remove("entering");
    els.lyricsMode.classList.remove("active");
    els.lyricsModeButton.classList.remove("active");
    setLyricsButtonLabel("歌词模式");
    const video = els.lmBg && els.lmBg.querySelector("video");
    if (video) { try { video.pause(); } catch (error) { /* ignore */ } }
    // 退出后强制重绘主页歌词，避免个别 WebView 在切换后停止刷新
    try { renderLyrics(currentPosition()); } catch (error) { /* ignore */ }
  }

  function toggleLyricsMode() {
    if (lyricsModeOpen) closeLyricsMode();
    else openLyricsMode();
  }

  function updatePlayPauseIcon() {
    const playing = audio && !audio.paused && Boolean(audio.currentSrc);
    els.playPause.classList.toggle("is-playing", playing);
    els.playPause.setAttribute("aria-label", playing ? "暂停" : "播放");
  }

  function updateRepeatIcon() {
    renderRepeatButton(Boolean(state && state.repeatOne));
  }

  function applyDeviceVolume(percent) {
    const bridge = window.yiqiTv;
    if (!bridge || typeof bridge.setVolume !== "function") return;
    try {
      bridge.setVolume(Math.max(0, Math.min(100, Math.round(percent))));
    } catch (error) { /* ignore */ }
    setTimeout(() => {
      try {
        const actual = bridge.getVolume && bridge.getVolume();
        if (typeof actual === "number" && actual >= 0 && actual <= 100 && hostToken) {
          api("/api/host/volume", { method: "POST", body: JSON.stringify({ volume: actual }) }).catch(() => {});
        }
      } catch (error) { /* ignore */ }
    }, 350);
  }

  function reportDeviceVolume() {
    const bridge = window.yiqiTv;
    if (!bridge || typeof bridge.getVolume !== "function" || !hostToken) return;
    try {
      const actual = bridge.getVolume();
      if (typeof actual === "number" && actual >= 0 && actual <= 100) {
        api("/api/host/volume", { method: "POST", body: JSON.stringify({ volume: actual }) }).catch(() => {});
      }
    } catch (error) { /* ignore */ }
  }

  async function togglePlayPause() {
    try {
      if (audio.paused) {
        if (!audio.currentSrc && state && state.playback && state.playback.current) {
          await loadHostPlayback(state.playback.current);
        } else {
          await audio.play();
        }
      } else {
        audio.pause();
      }
    } catch (error) {
      hint(error.message);
    }
  }

  async function skipSong() {
    try {
      await api("/api/playback/skip", { method: "POST" });
      hint("已切到下一首");
    } catch (error) {
      hint(error.message);
    }
  }

  async function previousSong() {
    try {
      const data = await api("/api/playback/previous", { method: "POST" });
      if (data.ok === false) hint(data.error || "没有上一曲");
    } catch (error) {
      hint(error.message);
    }
  }

  // 循环按钮是「图标 + 1 角标」的形态（见 tv-host.css 的 .repeat.one）。
  // 以前这里用 textContent 写文字，会把 <svg> 和 <i class="badge1"> 整个抹掉，
  // 用户看到的就变成一个纯文字按钮 —— 设计稿不是这样。只切 class，不碰内容。
  function renderRepeatButton(repeatOne) {
    if (!els.repeatButton) return;
    els.repeatButton.classList.toggle("one", repeatOne);
    els.repeatButton.classList.toggle("active", repeatOne);
    els.repeatButton.setAttribute("aria-pressed", String(repeatOne));
    els.repeatButton.setAttribute("aria-label", repeatOne ? "单曲循环" : "列表循环");
  }

  async function toggleRepeat() {
    const enabled = !(state && state.repeatOne);
    try {
      await api("/api/playback/repeat", { method: "POST", body: JSON.stringify({ enabled }) });
      renderRepeatButton(enabled);
    } catch (error) {
      hint(error.message);
    }
  }

  async function refreshState() {
    try {
      const initial = await api("/api/state", { cache: "no-store" });
      console.log("[init] state ok", initial && initial.playback && initial.playback.status);
      renderState(initial);
      setConnection(true);
      toast("已刷新");
    } catch (error) {
      setConnection(false);
      hint(error.message);
    }
  }

  function exitApp() {
    openExitConfirm();
  }

  function openExitConfirm() {
    if (!els.exitModal) return;
    exitConfirmOpen = true;
    queueOverlayOpen = false;
    els.queueOverlay.classList.add("hidden");
    setQueueOverlayVisible(false);
    els.exitModal.classList.remove("hidden");
    setModalClass("exit");
    focusButton(0);
  }

  function closeExitConfirm() {
    exitConfirmOpen = false;
    if (els.exitModal) els.exitModal.classList.add("hidden");
    setModalClass(null);
    if (els.exitCancel) els.exitCancel.classList.remove("focused");
    if (els.exitConfirm) els.exitConfirm.classList.remove("focused");
    focusButton(2);
  }

  function confirmExitApp() {
    closeExitConfirm();
    if (window.yiqiTv && typeof window.yiqiTv.exit === "function") {
      window.yiqiTv.exit();
      return;
    }
    if (typeof window.__yiqiTvExit === "function") window.__yiqiTvExit();
  }

  window.__yiqiTvRequestExit = () => {
    openExitConfirm();
    return "handled";
  };

  // ---------- 原生按键注入入口 ----------
  window.__yiqiTvAction = (action) => {
    // 用户一按遥控器就把诊断条收起来 —— 投影仪没有鼠标，否则那行红字会一直挡着画面
    try {
      if (window.__yiqiBoot && window.__yiqiBoot.dismiss) window.__yiqiBoot.dismiss();
    } catch (error) { /* ignore */ }
    const now = Date.now();
    if (["left", "right", "up", "down", "center", "enter", "back"].indexOf(action) >= 0) {
      if (now - lastRemoteKeyAt < REMOTE_KEY_DEBOUNCE_MS) return "handled";
      lastRemoteKeyAt = now;
    }
    if (exitConfirmOpen) {
      if (action === "back") {
        closeExitConfirm();
        return "close";
      }
      if (action === "left" || action === "up") {
        focusButton(focusIndex - 1);
      } else if (action === "right" || action === "down") {
        focusButton(focusIndex + 1);
      } else if (action === "center" || action === "enter") {
        clickFocused();
      }
      return "handled";
    }
    if (action === "back" && lyricsModeOpen) {
      closeLyricsMode();
      return "close";
    }
    if (lyricsModeOpen && ["left", "right", "up", "down", "center", "enter"].indexOf(action) >= 0) {
      return "";
    }
    console.log("tv action", action, "focus", focusIndex, "modal", sourceModalOpen, "overlay", queueOverlayOpen);
    if (action === "back") {
      if (queueOverlayOpen) {
        closeQueueOverlay();
        return "close";
      }
      if (sourceModalOpen) {
        closeSourceModal();
        return "close";
      }
      // 主页：第一次返回提示，第二次返回弹出退出确认
      const now = Date.now();
      if (now - backExitArmedAt > 3000) {
        backExitArmedAt = now;
        hint("再按一次返回键退出软件", 1500);
        return "handled";
      }
      backExitArmedAt = 0;
      openExitConfirm();
      return "handled";
    }
    if (action === "left") {
      spatialFocus("left");
    } else if (action === "right") {
      spatialFocus("right");
    } else if (action === "up") {
      spatialFocus("up");
    } else if (action === "down") {
      spatialFocus("down");
    } else if (action === "center" || action === "enter") {
      const focused = document.querySelector(".focused");
      if (focused === els.sourcePick) {
        console.log("pickSourceFile via native center");
        els.sourceStatus.textContent = "正在打开文件选择器…";
        return "pick";
      }
      clickFocused();
    } else if (action === "playPause") {
      void togglePlayPause();
    } else if (action === "skip") {
      void skipSong();
    } else if (action === "previous") {
      void previousSong();
    } else if (action === "repeat") {
      void toggleRepeat();
    }
    return "";
  };

  // ---------- SSE ----------
  function connectEvents() {
    const events = new EventSource("/api/events");
    let disconnectAt = 0;
    events.addEventListener("state", (event) => {
      try {
        renderState(JSON.parse(event.data));
        setConnection(true);
      } catch (error) { /* ignore */ }
    });
    events.onopen = () => {
      disconnectAt = 0;
      setConnection(true);
    };
    events.onerror = () => {
      setConnection(false);
      disconnectAt = disconnectAt || Date.now();
      if (Date.now() - disconnectAt > 20000) {
        try { location.reload(); } catch (error) { /* ignore */ }
      }
    };
  }

  async function init() {
    let savedTheme = "dark";
    try { savedTheme = localStorage.getItem("yiqi-tv-theme") || "dark"; } catch (error) { /* ignore */ }
    applyTheme(savedTheme);
    applyTvResolutionScale();
    reportTvEnv();
    applyPowerMode();
    buildWaveBars();
    // 默认就是波形条：不等 /api/state 回来先铺上，避免开机先闪一下
    applyProgressStyle(progressStyle);
    console.log("[init] begin");
    try {
      await establishHostSession();
      console.log("[init] session ok");
    } catch (error) {
      hint(error.message);
    }
    try {
      const initial = await api("/api/state", { cache: "no-store" });
      console.log("[init] state ok", initial && initial.playback && initial.playback.status);
      renderState(initial);
      setConnection(true);
    } catch (error) {
      console.error("[init] state failed", error && error.message ? error.message : String(error));
      setConnection(false);
    }
    connectEvents();
    setTimeout(() => reportDeviceVolume(), 1500);
    focusButton(5);
    let statusTick = 0;
    setInterval(() => {
      try {
        if (state) renderProgress();
        // 音乐自然过渡：进入预加载窗口就开始准备下一首（提前 45 秒，别等到最后 12 秒）
        if (crossfadeEnabled && state && state.playback && state.playback.status === "playing" && !audio.paused) {
          if (crossfadePhase === "") {
            const duration = audio.duration;
            if (Number.isFinite(duration) && duration > 0) {
              const remaining = duration - (audio.currentTime || 0);
              if (remaining > 0 && remaining <= Math.max(crossfadeSeconds + 8, PREBUFFER_AHEAD_SECONDS)) void prepareNextTrack();
            }
          } else if (crossfadePhase === "preparing") {
            maybeStartCrossfade();
          }
        } else if (state && state.playback && state.playback.status === "playing" && !audio.paused) {
          // 关闭交叉淡化时也要提前缓冲，否则下一首永远是从零开始拉流
          const duration = audio.duration;
          if (Number.isFinite(duration) && duration > 0) {
            const remaining = duration - (audio.currentTime || 0);
            if (remaining > 0 && remaining <= PREBUFFER_AHEAD_SECONDS) void prebufferNextTrack();
          }
        }
        statusTick += 1;
        if (statusTick % 4 === 0) statusTick = 0;
        if (statusTick === 0 && hostToken && !audio.paused && state && state.playback && state.playback.current) sendPlaybackStatus("playing");
      } catch (error) { /* ignore */ }
    }, 250);
    // 自愈：没有输入框聚焦时，确保遥控器 ENTER 不被原生层拦截（防止音源弹窗后按键失效）
    setInterval(() => {
      try {
        const active = document.activeElement;
        const editable = active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable);
        if (!editable && window.yiqiTv && typeof window.yiqiTv.setEditable === "function") {
          window.yiqiTv.setEditable(false);
        }
      } catch (error) { /* ignore */ }
    }, 1500);
  }

  // ---------- 事件绑定 ----------
  els.playPause.addEventListener("click", togglePlayPause);
  els.skipButton.addEventListener("click", skipSong);
  if (els.prevButton) els.prevButton.addEventListener("click", previousSong);
  els.repeatButton.addEventListener("click", toggleRepeat);
  if (els.queueButton) els.queueButton.addEventListener("click", openQueueOverlay);
  els.queueMore.addEventListener("click", openQueueOverlay);
  els.queueOverlayClose.addEventListener("click", closeQueueOverlay);
  els.sourceButton.addEventListener("click", openSourceModal);
  els.sourceClose.addEventListener("click", closeSourceModal);
  els.sourcePick.addEventListener("click", pickSourceFile);
  els.sourceSave.addEventListener("click", saveImportedSource);
  els.refreshButton.addEventListener("click", refreshState);
  els.exitButton.addEventListener("click", exitApp);
  els.exitCancel.addEventListener("click", closeExitConfirm);
  els.exitConfirm.addEventListener("click", confirmExitApp);
  els.lyricsModeButton.addEventListener("click", toggleLyricsMode);
  els.themeButton.addEventListener("click", toggleTheme);
  bindVolumeButton();
  bindPressFeedback(els.playPause);
  bindPressFeedback(els.skipButton);
  bindPressFeedback(els.repeatButton);

  els.sourceFileInput.addEventListener("change", () => {
    const file = els.sourceFileInput.files && els.sourceFileInput.files[0];
    if (!file) return;
    readFileAsText(file).then((text) => {
      console.log(`source read ok file=${file.name} bytes=${text.length}`);
      els.sourceCodeInput.value = text;
      sourceImportName = file.name.replace(/\.js$/i, "").trim().slice(0, 80);
      els.sourceStatus.textContent = `已读取 ${file.name}，可保存并启用`;
    }).catch((error) => {
      els.sourceStatus.textContent = `读取文件失败：${error.message}`;
    });
  });

  els.sourceCodeInput.addEventListener("focusin", () => {
    if (window.yiqiTv && typeof window.yiqiTv.setEditable === "function") window.yiqiTv.setEditable(true);
  });
  els.sourceCodeInput.addEventListener("focusout", () => {
    if (window.yiqiTv && typeof window.yiqiTv.setEditable === "function") window.yiqiTv.setEditable(false);
  });

  // ---------- 播放看门狗 ----------
  // /api/audio-proxy 是长连接透传，上游 CDN 主动断开或数据挂起时，<audio> 只会一直停在
  // waiting 状态：src 没变，浏览器不会自己重连，也不会触发 error。表现就是"播一会卡住"。
  // 这里用进度是否前进做判定，分级恢复：先推一把 → 重开连接并 seek 回原位 → 放弃并跳下一首。
  const STALL_LIMIT_MS = 8000;
  let stallLastTime = -1;
  let stallLastAt = Date.now();
  let stallAttempts = 0;
  let handoffWatchAt = 0;
  // 降档重播要跳回断点：服务端改音质后 qualityTick 会让 loadHostPlayback 从头加载，
  // 这里记下卡住的位置，等新音频的 loadedmetadata 到了再 seek 回去。
  let pendingResumeAt = 0;
  let pendingResumeAtSetAt = 0;

  function resetStallWatch() {
    stallLastTime = -1;
    stallLastAt = Date.now();
    stallAttempts = 0;
  }

  async function recoverStalledPlayback() {
    if (!audio || !audio.currentSrc) return;
    const at = Number(audio.currentTime) || 0;
    stallAttempts += 1;
    stallLastAt = Date.now();
    stallLastTime = at;
    console.log("[watchdog] stalled at", at.toFixed(1), "attempt", stallAttempts);
    if (stallAttempts >= 4) {
      hint("音频长时间无响应，正在跳过这首…");
      api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "stalled" }) })
        .catch(() => {});
      stallAttempts = 0;
      return;
    }
    try {
      if (stallAttempts === 1) {
        // 第一级：轻轻推一下，很多时候只是解码器短暂打嗝
        const duration = Number(audio.duration) || 0;
        try { audio.currentTime = duration ? Math.min(at + 0.15, duration - 0.2) : at + 0.15; } catch (error) { /* ignore */ }
        await playWithAutoplayFallback();
        return;
      }
      if (stallAttempts === 3) {
        // 第三级：降一档音质重播这首（用户要的规则）。
        // 卡顿大多是上游 CDN 喂不动高码率流，退到 320k/128k 往往立刻就好，
        // 比直接跳歌强得多。断点先记下来 —— 改音质会触发整首重新加载。
        pendingResumeAt = Math.max(0, at - 0.5);
        pendingResumeAtSetAt = Date.now();
        const res = await api("/api/playback/stall-downgrade", { method: "POST", body: "{}" });
        if (res && res.ok) {
          const label = (LM_QUALITY_LABEL[res.playbackQuality] || res.playbackQuality || "").trim();
          hint(label ? `网络不稳，已切到 ${label} 音质重播` : "网络不稳，已降低音质重播");
        } else {
          // 已经是最低档，降无可降，只能跳过
          pendingResumeAt = 0;
          hint("已是最低音质仍卡顿，正在跳过这首…");
          await api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "stalled" }) }).catch(() => {});
          stallAttempts = 0;
        }
        return;
      }
      // 第二级：重开连接（换 _r 破缓存），元数据到位后跳回断点
      const src = String(audio.currentSrc || audio.src || "");
      if (!src) return;
      const busted = src + (src.indexOf("?") >= 0 ? "&" : "?") + "_r=" + Date.now();
      const target = Math.max(0, at - 1);
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      audio.src = busted;
      audio.load();
      audio.addEventListener("loadedmetadata", () => {
        try { audio.currentTime = target; } catch (error) { /* ignore */ }
      }, { once: true });
      await playWithAutoplayFallback();
    } catch (error) {
      console.log("[watchdog] recover failed", error && error.message ? error.message : String(error));
    }
  }

  // 交叉淡化期间主音轨本来就会被淡到 0，不能拿去和音量做校正
  function ensureAudioAudible() {
    if (!audio || audio.muted) return;
    if (crossfadePhase || crossfadeHandoffKey) return;
    const ratio = currentDeviceVolumeRatio();
    if (Math.abs((audio.volume || 0) - ratio) > 0.06) {
      console.log("[volume] restore", audio.volume, "->", ratio);
      try { audio.volume = ratio; } catch (error) { /* ignore */ }
    }
  }

  function tickStallWatch() {
    if (!audio) return;
    const playing = !audio.paused && state && state.playback && state.playback.status === "playing";
    if (!playing) {
      stallLastTime = -1;
      stallLastAt = Date.now();
      return;
    }
    const now = Date.now();
    // 交叉淡化完成后 audio.volume 会被钉在 0，等 ended 触发服务端切歌。
    // 万一那次切歌没来（网络/服务端异常），音量就永远回不来了 —— 兜底 20 秒。
    if (crossfadeHandoffKey) {
      if (!handoffWatchAt) handoffWatchAt = now;
      if (now - handoffWatchAt > 20000) {
        console.log("[crossfade] handoff timeout, restoring volume");
        crossfadeHandoffKey = "";
        handoffWatchAt = 0;
      }
    } else {
      handoffWatchAt = 0;
    }
    ensureAudioAudible();
    const t = Number(audio.currentTime) || 0;
    if (stallLastTime < 0 || Math.abs(t - stallLastTime) > 0.25) {
      if (stallAttempts > 0) {
        console.log("[watchdog] resumed at", t.toFixed(1));
        stallAttempts = 0;
      }
      stallLastTime = t;
      stallLastAt = now;
      return;
    }
    if (now - stallLastAt < STALL_LIMIT_MS) return;
    void recoverStalledPlayback();
  }

  // 必须放在上面这批 let 之后启动：以前把它写在文件更靠前的位置，
  // resetStallWatch() 会在 let 初始化前访问 stallLastTime → TDZ 报错，
  // 整个脚本第一条语句就抛异常，页面等于全哑。
  resetStallWatch();
  setInterval(tickStallWatch, 2000);

  // 遥控器焦点：启动就把焦点落在第一个可见按钮上。
  // 以前启动时没有任何焦点，用户按方向键前完全看不到环，第一反应就是"按键没反应"。
  setTimeout(() => {
    try { focusButton(0); } catch (error) { /* ignore */ }
  }, 800);

  audio.addEventListener("play", () => {
    if (els.statusLine) els.statusLine.textContent = "正在播放";
    sendPlaybackStatus("playing");
    updatePlayPauseIcon();
  });
  audio.addEventListener("playing", () => updatePlayPauseIcon());
  audio.addEventListener("pause", () => {
    // 解码/网络异常触发的被动 pause 不是用户暂停，别把房间状态带跑
    if (!audio.error) sendPlaybackStatus("paused");
    updatePlayPauseIcon();
  });
  audio.addEventListener("waiting", () => els.playPause.classList.add("is-playing"));
  audio.addEventListener("loadedmetadata", () => {
    // 降档重播：新音频就位后跳回卡住的位置，别让用户从头再听一遍。
    // 20 秒的时效是防呆 —— 万一这条元数据是别的加载流程触发的，不要乱跳。
    if (pendingResumeAt > 0 && Date.now() - pendingResumeAtSetAt < 20000) {
      const target = pendingResumeAt;
      pendingResumeAt = 0;
      try { audio.currentTime = target; } catch (error) { /* ignore */ }
    }
    sendPlaybackStatus(audio.paused ? "paused" : "playing");
  });
  audio.addEventListener("ended", async () => {
    // 自然过渡：交叉淡化完成（或主音频提前结束）时，交给服务端推进到下一首
    if (crossfadePhase === "crossfading" || crossfadeHandoffKey) {
      if (crossfadePhase === "crossfading") {
        if (crossfadeTimer) {
          clearInterval(crossfadeTimer);
          crossfadeTimer = 0;
        }
        const ratio = currentDeviceVolumeRatio();
        try {
          audioNext.volume = ratio;
          audio.volume = 0;
        } catch (error) { /* ignore */ }
        crossfadePhase = "";
        crossfadeHandoffKey = crossfadeNextKey;
        console.log("[crossfade] main audio ended during fade, handoff", crossfadeHandoffKey);
      }
      api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) }).catch((error) => hint(error.message));
      return;
    }
    const item = state && state.playback ? state.playback.current : null;
    const endedLikePreview = item && item.type === "music" && item.sourceKey !== "local"
      && (isThirtySecondPreview(audio.duration) || isThirtySecondPreview(audio.currentTime));
    if (endedLikePreview && activeResolvedSource && previewRejectedSources.size < 5) {
      previewRejectedSources.add(activeResolvedSource);
      hint(`《${item.title}》实际只播放了 30 秒，正在换平台查找完整版本…`);
      await loadHostPlayback(item, true);
      return;
    }
    api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) }).catch((error) => hint(error.message));
  });
  audio.addEventListener("error", () => { void handleAudioElementError(); });

  window.addEventListener("error", (event) => {
    console.error("[page-error]", event && event.message, event && event.error && event.error.stack ? event.error.stack : "");
    toast("页面错误：" + String((event && event.message) || "未知错误"), 5000);
  });
  window.addEventListener("unhandledrejection", (event) => {
    const reason = event && event.reason;
    toast("操作失败：" + String((reason && reason.message) || reason || "未知错误"), 5000);
  });

  document.addEventListener("keydown", (event) => {
    const now = Date.now();
    if (now - lastRemoteKeyAt < REMOTE_KEY_DEBOUNCE_MS) { event.preventDefault(); return; }
    lastRemoteKeyAt = now;
    const key = event.key || String(event.keyCode || "");
    if ((key === "Escape" || key === "Back" || key === "4") && (sourceModalOpen || queueOverlayOpen)) {
      event.preventDefault();
      if (queueOverlayOpen) closeQueueOverlay();
      else closeSourceModal();
      return;
    }
    if (key === "ArrowLeft" || key === "Left" || key === "37" || key === "21") {
      event.preventDefault();
      spatialFocus("left");
      return;
    }
    if (key === "ArrowRight" || key === "Right" || key === "39" || key === "22") {
      event.preventDefault();
      spatialFocus("right");
      return;
    }
    if (key === "ArrowUp" || key === "Up" || key === "38" || key === "19") {
      event.preventDefault();
      spatialFocus("up");
      return;
    }
    if (key === "ArrowDown" || key === "Down" || key === "40" || key === "20") {
      event.preventDefault();
      spatialFocus("down");
      return;
    }
    if (key === "Enter" || key === " " || key === "DPadCenter" || key === "13" || key === "32" || key === "23" || key === "66") {
      event.preventDefault();
      clickFocused();
    }
  });

  init();
})();
