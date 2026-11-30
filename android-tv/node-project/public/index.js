(() => {
  "use strict";

  const els = {
    roomName: document.querySelector("#roomName"),
    connectionStatus: document.querySelector("#connectionStatus"),
    currentCover: document.querySelector("#currentCover"),
    currentSource: document.querySelector("#currentSource"),
    currentTitle: document.querySelector("#currentTitle"),
    currentArtist: document.querySelector("#currentArtist"),
    elapsed: document.querySelector("#elapsed"),
    duration: document.querySelector("#duration"),
    progress: document.querySelector("#progress"),
    skipButton: document.querySelector("#skipButton"),
    repeatButton: document.querySelector("#repeatButton"),
    restartButton: document.querySelector("#restartButton"),
    lyricsModeButton: document.querySelector("#lyricsModeButton"),
    psBlock: document.querySelector(".ps-block"),
    psChips: document.querySelector("#psChips"),
    phonePlayPause: document.querySelector("#phonePlayPause"),
    volumeSlider: document.querySelector("#volumeSlider"),
    volumeToggle: document.querySelector("#volumeToggle"),
    volumePanel: document.querySelector("#volumePanel"),
    volumeValue: document.querySelector("#volumeValue"),
    queueCount: document.querySelector("#queueCount"),
    queueList: document.querySelector("#queueList"),
    queuePagination: document.querySelector("#queuePagination"),
    queuePagePrev: document.querySelector("#queuePagePrev"),
    queuePageInfo: document.querySelector("#queuePageInfo"),
    queuePageNext: document.querySelector("#queuePageNext"),
    searchInput: document.querySelector("#searchInput"),
    searchButton: document.querySelector("#searchButton"),
    kindMusic: document.querySelector("#kindMusic"),
    kindBili: document.querySelector("#kindBili"),
    searchStatus: document.querySelector("#searchStatus"),
    searchResults: document.querySelector("#searchResults"),
    pagination: document.querySelector("#pagination"),
    pagePrev: document.querySelector("#pagePrev"),
    pageNext: document.querySelector("#pageNext"),
    pageInfo: document.querySelector("#pageInfo"),
    playlistButton: document.querySelector("#playlistButton"),
    localButton: document.querySelector("#localButton"),
    sourceFab: document.querySelector("#sourceFab"),
    playlistModal: document.querySelector("#playlistModal"),
    playlistClose: document.querySelector("#playlistClose"),
    playlistInput: document.querySelector("#playlistInput"),
    playlistImport: document.querySelector("#playlistImport"),
    playlistStatus: document.querySelector("#playlistStatus"),
    playlistList: document.querySelector("#playlistList"),
    playlistAddAll: document.querySelector("#playlistAddAll"),
    localModal: document.querySelector("#localModal"),
    localClose: document.querySelector("#localClose"),
    localPick: document.querySelector("#localPick"),
    localFileInput: document.querySelector("#localFileInput"),
    localStatus: document.querySelector("#localStatus"),
    localList: document.querySelector("#localList"),
    phoneSourceModal: document.querySelector("#phoneSourceModal"),
    phoneSourceClose: document.querySelector("#phoneSourceClose"),
    phoneSourceCode: document.querySelector("#phoneSourceCode"),
    phoneSourceName: document.querySelector("#phoneSourceName"),
    phoneSourcePick: document.querySelector("#phoneSourcePick"),
    phoneSourceFileInput: document.querySelector("#phoneSourceFileInput"),
    phoneSourceStatus: document.querySelector("#phoneSourceStatus"),
    phoneSourceSave: document.querySelector("#phoneSourceSave"),
    phoneCurrentSource: document.querySelector("#phoneCurrentSource"),
    phoneSourceReset: document.querySelector("#phoneSourceReset"),
    phoneSourceList: document.querySelector("#phoneSourceList"),
    phoneSourceAddBlock: document.querySelector("#phoneSourceAddBlock"),
    phoneThemeButton: document.querySelector("#phoneThemeButton"),
    myPlaylistList: document.querySelector("#myPlaylistList"),
    openPlaylistTitle: document.querySelector("#openPlaylistTitle"),
    openPlaylistName: document.querySelector("#openPlaylistName"),
    openPlaylistCount: document.querySelector("#openPlaylistCount"),
    playlistPagination: document.querySelector("#playlistPagination"),
    playlistPagePrev: document.querySelector("#playlistPagePrev"),
    playlistPageInfo: document.querySelector("#playlistPageInfo"),
    playlistPageNext: document.querySelector("#playlistPageNext"),
    adminButton: document.querySelector("#adminButton"),
    adminLoginModal: document.querySelector("#adminLoginModal"),
    adminLoginClose: document.querySelector("#adminLoginClose"),
    adminUser: document.querySelector("#adminUser"),
    adminPass: document.querySelector("#adminPass"),
    adminLoginStatus: document.querySelector("#adminLoginStatus"),
    adminLoginSubmit: document.querySelector("#adminLoginSubmit"),
    adminModal: document.querySelector("#adminModal"),
    adminClose: document.querySelector("#adminClose"),
    adminRoomName: document.querySelector("#adminRoomName"),
    adminRoomSave: document.querySelector("#adminRoomSave"),
    adminAutoPlay: document.querySelector("#adminAutoPlay"),
    adminAllowSkip: document.querySelector("#adminAllowSkip"),
    adminRepeat: document.querySelector("#adminRepeat"),
    adminChildren: document.querySelector("#adminChildren"),
    adminPhonePlayPause: document.querySelector("#adminPhonePlayPause"),
    adminPhoneVolume: document.querySelector("#adminPhoneVolume"),
    adminPhoneSource: document.querySelector("#adminPhoneSource"),
    volumeControl: document.querySelector("#volumeControl"),
    adminShutdown: document.querySelector("#adminShutdown"),
    adminShutdownSave: document.querySelector("#adminShutdownSave"),
    adminClearQueue: document.querySelector("#adminClearQueue"),
    adminLyricsBg: document.querySelector("#adminLyricsBg"),
    adminLyricsTrans: document.querySelector("#adminLyricsTrans"),
    adminLyricsLines: document.querySelector("#adminLyricsLines"),
    adminLyricsEffects: document.querySelector("#adminLyricsEffects"),
    adminLyricsBgSave: document.querySelector("#adminLyricsBgSave"),
    adminLyricsBgOpacity: document.querySelector("#adminLyricsBgOpacity"),
    adminLyricsBgOpacityValue: document.querySelector("#adminLyricsBgOpacityValue"),
    adminLyricsBgUpload: document.querySelector("#adminLyricsBgUpload"),
    adminLyricsBgFile: document.querySelector("#adminLyricsBgFile"),
    adminCrossfade: document.querySelector("#adminCrossfade"),
    adminCrossfadeSeconds: document.querySelector("#adminCrossfadeSeconds"),
    adminAllowSeek: document.querySelector("#adminAllowSeek"),
    adminAllowQuality: document.querySelector("#adminAllowQuality"),
    adminLowPower: document.querySelector("#adminLowPower"),
    adminQuality: document.querySelector("#adminQuality"),
    qualityButton: document.querySelector("#qualityButton"),
    qualityModal: document.querySelector("#qualityModal"),
    qualityOptions: document.querySelector("#qualityOptions"),
    qualityModalClose: document.querySelector("#qualityModalClose"),
    lyricOffsetButton: document.querySelector("#lyricOffsetButton"),
    lyricsOffsetModal: document.querySelector("#lyricsOffsetModal"),
    lyricsOffsetClose: document.querySelector("#lyricsOffsetClose"),
    lyricsOffsetValue: document.querySelector("#lyricsOffsetValue"),
    lyricsOffsetMinus: document.querySelector("#lyricsOffsetMinus"),
    lyricsOffsetPlus: document.querySelector("#lyricsOffsetPlus"),
    lyricsOffsetReset: document.querySelector("#lyricsOffsetReset"),
    adminBanCurrent: document.querySelector("#adminBanCurrent"),
    adminBannedSongs: document.querySelector("#adminBannedSongs"),
    adminMembers: document.querySelector("#adminMembers"),
    adminBannedUsers: document.querySelector("#adminBannedUsers"),
    adminLogout: document.querySelector("#adminLogout"),
    adminExcludeDj: document.querySelector("#adminExcludeDj"),
    adminExcludeNoisy: document.querySelector("#adminExcludeNoisy"),
    adminPreferChinese: document.querySelector("#adminPreferChinese"),
    adminForeignWeight: document.querySelector("#adminForeignWeight"),
    adminWeightTx: document.querySelector("#adminWeightTx"),
    adminWeightWy: document.querySelector("#adminWeightWy"),
    adminWeightKw: document.querySelector("#adminWeightKw"),
    adminWeightKg: document.querySelector("#adminWeightKg"),
    adminChartRefresh: document.querySelector("#adminChartRefresh"),
    adminChartTtl: document.querySelector("#adminChartTtl"),
    adminChartLimit: document.querySelector("#adminChartLimit"),
    adminHistorySize: document.querySelector("#adminHistorySize"),
    adminRepeatCooldown: document.querySelector("#adminRepeatCooldown"),
    adminExcludeKeywords: document.querySelector("#adminExcludeKeywords"),
    adminNoisyKeywords: document.querySelector("#adminNoisyKeywords"),
    adminSaveAutoPlay: document.querySelector("#adminSaveAutoPlay"),
    adminAutoPlayStatus: document.querySelector("#adminAutoPlayStatus"),
    toast: document.querySelector("#toast"),
  };

  const CLIENT_ID_KEY = "yiqi-tv-client-id";
  const TOKEN_KEY = "yiqi-tv-user-token";
  const NICKNAME_KEY = "yiqi-tv-user-nickname";

  // 安全读写 localStorage：微信 / 老 WebView 里 localStorage 可能抛异常或不可用，
  // 一旦抛异常直接降级为内存变量，绝不打断页面初始化。
  function safeStorageGet(key) {
    try { return localStorage.getItem(key) || ""; } catch (error) { return ""; }
  }
  function safeStorageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (error) { /* ignore */ }
  }
  function safeSessionGet(key) {
    try { return sessionStorage.getItem(key) || ""; } catch (error) { return ""; }
  }

  let clientId = "";
  // token 用 localStorage 持久化：微信 WebView 里 sessionStorage 关掉页面再开会被清空，
  // 导致每次打开都重新 join。token 持久化是安全的（后端会校验，失效自动重连）。
  let userToken = safeStorageGet(TOKEN_KEY) || safeSessionGet(TOKEN_KEY) || "";
  // 注意：昵称【不】持久化。后端在 join 时会用 IP 兜底 + 后缀去重，天然不冲突。
  // 一旦把昵称持久化，多设备同 IP 时会各自恢复同一个 IP 昵称，第二次 join 撞
  // 「昵称已被使用」409，永远进不去 —— 这就是"一直提示输入昵称、刷新也没用"的根因。
  let nickname = "";
  let joinPromise = null;   // 并发锁：多个操作同时触发 ensureJoined 时复用同一个 join
  let state = null;
  let selectedKind = "music";
  let joinedAt = 0;
  let searchTimer = 0;
  let toastTimer = 0;
  const QUEUE_PAGE_SIZE = 6;
  let queuePage = 0;

  function randomId() {
    if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
    const bytes = new Uint8Array(16);
    if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  clientId = safeStorageGet(CLIENT_ID_KEY) || randomId();
  safeStorageSet(CLIENT_ID_KEY, clientId);

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  }

  function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    return `${Math.floor(seconds / 60)}:${Math.floor(seconds % 60).toString().padStart(2, "0")}`;
  }

  function itemKey(item) {
    return `${item?.type || "music"}:${item?.sourceKey || "unknown"}:${item?.id || item?.bvid || ""}`;
  }

  function proxiedCover(rawUrl) {
    const value = String(rawUrl || "").trim().replace(/^http:/, "https:");
    if (!value) return "/default-cover.png";
    if (value.startsWith("/api/cover?")) return value;
    try {
      const parsed = new URL(value);
      if (parsed.protocol !== "https:") return "";
      return `/api/cover?url=${encodeURIComponent(parsed.toString())}`;
    } catch {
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
    } catch {
      return "";
    }
  }

  function coverHtml(item, lazy) {
    const isBili = item && item.type === "bilibili";
    const cover = isBili ? biliCover(item && item.coverUrl) : proxiedCover(item && item.coverUrl);
    if (!cover) return "<span>♪</span>";
    const loading = lazy ? ' loading="lazy"' : "";
    const onError = isBili ? "this.remove()" : "this.onerror=null;this.src='/default-cover.png'";
    return `<img src="${escapeHtml(cover)}" alt=""${loading} decoding="async" onerror="${onError}">`;
  }

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (userToken) headers.set("authorization", `Bearer ${userToken}`);
    if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(path, { ...options, headers });
    let data = {};
    try {
      data = await response.json();
    } catch {}
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
    return data;
  }

  function applyTheme(theme) {
    const light = theme === "light";
    document.body.classList.toggle("theme-light", light);
    if (els.phoneThemeButton) els.phoneThemeButton.textContent = light ? "🌙" : "☀️";
  }

  async function togglePhoneTheme() {
    const next = document.body.classList.contains("theme-light") ? "dark" : "light";
    applyTheme(next);
    try {
      await api("/api/theme", { method: "POST", body: JSON.stringify({ theme: next }) });
    } catch (error) {
      toast(error.message);
    }
  }

  function toast(message) {
    els.toast.textContent = message;
    els.toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove("show"), 2600);
  }

  async function ensureJoined() {
    if (userToken && joinedAt && Date.now() - joinedAt < 10 * 60 * 1000) return;
    // 并发锁：点歌、点播、改设置等多个操作可能同时触发 ensureJoined，
    // 若并发发出多个 /api/join，同一 clientId 会在后端撞出「昵称已被使用」之类竞态错误。
    // 复用同一个 promise，保证一个页面生命周期里只 join 一次。
    if (joinPromise) return joinPromise;
    joinPromise = (async () => {
      const data = await api("/api/join", {
        method: "POST",
        body: JSON.stringify({ clientId, nickname: nickname || undefined }),
      });
      userToken = data.token || "";
      nickname = data.nickname || nickname;
      joinedAt = Date.now();
      safeStorageSet(TOKEN_KEY, userToken);
      try { sessionStorage.setItem(TOKEN_KEY, userToken); } catch (error) { /* ignore */ }
    })();
    try {
      return await joinPromise;
    } finally {
      joinPromise = null;
    }
  }

  function setConnection(connected) {
    els.connectionStatus.textContent = connected ? "已连接" : "正在重连…";
    els.connectionStatus.classList.toggle("connected", connected);
    els.connectionStatus.classList.toggle("off", !connected);
  }

  function renderCurrent() {
    const current = state?.playback?.current;
    if (current) {
      els.currentSource.textContent = current.type === "bilibili"
        ? "bilibili 音频"
        : `${current.sourceName || "音乐"} · ${current.requesterName || "用户"}点播`;
      els.currentTitle.textContent = current.title;
      els.currentArtist.textContent = [current.artist, current.album].filter(Boolean).join(" · ") || "暂无歌手信息";
      els.currentCover.innerHTML = coverHtml(current, false);
    } else {
      els.currentSource.textContent = "等待点歌";
      els.currentTitle.textContent = "房间已就绪";
      els.currentArtist.textContent = "用搜索框点一首歌";
      els.currentCover.innerHTML = "<span>♪</span>";
    }
  }

  function renderProgress() {
    if (!state) return;
    const playback = state.playback || {};
    let position = Number(playback.position) || 0;
    if (seekDragging && seekPreviewPosition >= 0) {
      position = seekPreviewPosition;
    } else if (playback.status === "playing" && playback.startedAt) {
      position = Math.max(position, (Date.now() - playback.startedAt) / 1000);
    }
    const duration = Number(playback.duration) || 0;
    els.elapsed.textContent = formatTime(position);
    els.duration.textContent = formatTime(duration);
    els.progress.style.width = duration ? `${Math.min(100, (position / duration) * 100)}%` : "0%";
  }

  // ---------- 音质选择器 ----------
  const QUALITY_LABELS = {
    "128k": "128k",
    "320k": "320k",
    flac: "FLAC",
    flac24bit: "Hi-Res 24bit",
    hires: "Hi-Res",
    master: "Master",
    max: "最高",
  };

  function renderQualityPicker() {
    if (!els.qualityButton) return;
    const quality = String((state && state.playbackQuality) || "max");
    els.qualityButton.textContent = QUALITY_LABELS[quality] || quality;
    const available = Array.isArray(state && state.availableQualities) ? state.availableQualities : [];
    const items = els.qualityOptions ? els.qualityOptions.querySelectorAll("button[data-quality]") : [];
    items.forEach((item) => {
      const candidate = String(item.dataset.quality);
      // 检测完成后只显示歌曲支持的音质 + 「自动最高」
      const supported = !available.length || available.includes(candidate) || candidate === "max";
      item.classList.toggle("hidden", !supported);
      item.classList.toggle("current", candidate === quality);
    });
  }

  function openQualityModal() {
    if (!els.qualityModal) return;
    renderQualityPicker();
    els.qualityModal.classList.remove("hidden");
  }

  function closeQualityModal() {
    if (els.qualityModal) els.qualityModal.classList.add("hidden");
  }

  async function selectQuality(quality) {
    if (!["128k", "320k", "flac", "flac24bit", "hires", "master", "max"].includes(quality)) return;
    try {
      await ensureJoined();
      await api("/api/playback/quality", { method: "POST", body: JSON.stringify({ quality }) });
      renderQualityPicker();
      closeQualityModal();
      toast(`音质已切换：${QUALITY_LABELS[quality] || quality}`);
    } catch (error) {
      toast(error.message || "音质切换失败");
    }
  }

  // ---------- 歌词偏移调节 ----------
  function renderLyricsOffset() {
    if (!els.lyricOffsetButton) return;
    const ms = Math.max(-10000, Math.min(10000, Number((state && state.lyricsOffsetMs) || 0)));
    const seconds = (ms / 1000).toFixed(1);
    els.lyricOffsetButton.textContent = ms === 0 ? "歌词 0.0s" : `歌词 ${seconds}s`;
    if (els.lyricsOffsetValue) {
      els.lyricsOffsetValue.textContent = `当前偏移：${seconds} 秒`;
    }
  }

  function openLyricsOffsetModal() {
    if (!els.lyricsOffsetModal) return;
    renderLyricsOffset();
    els.lyricsOffsetModal.classList.remove("hidden");
  }

  function closeLyricsOffsetModal() {
    if (els.lyricsOffsetModal) els.lyricsOffsetModal.classList.add("hidden");
  }

  async function adjustLyricsOffset(deltaMs, reset) {
    try {
      await ensureJoined();
      const body = reset ? { reset: true } : { deltaMs };
      const data = await api("/api/lyrics/offset", { method: "POST", body: JSON.stringify(body) });
      if (state) state.lyricsOffsetMs = Number(data.lyricsOffsetMs) || 0;
      renderLyricsOffset();
      toast(reset ? "歌词偏移已恢复默认" : `歌词偏移已调整为 ${((Number(data.lyricsOffsetMs) || 0) / 1000).toFixed(1)} 秒`);
    } catch (error) {
      toast(error.message || "歌词偏移调整失败");
    }
  }

  // ---------- 低配置性能模式 ----------
  function detectLowPowerDevice() {
    try {
      const memory = navigator.deviceMemory;
      const cores = navigator.hardwareConcurrency;
      if (typeof memory === "number" && memory <= 4) return true;
      if (typeof cores === "number" && cores <= 4) return true;
    } catch (error) { /* ignore */ }
    return false;
  }

  function applyPowerMode() {
    const mode = String((state && state.lowPowerMode) || "auto");
    const low = mode === "on" || (mode === "auto" && detectLowPowerDevice());
    document.body.classList.toggle("low-power", low);
  }

  let seekDragging = false;
  let seekPreviewPosition = -1;

  function setupProgressSeek() {
    const track = els.progress && els.progress.parentElement;
    if (!track || track.__seekBound) return;
    track.__seekBound = true;
    const positionFromEvent = (event) => {
      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)));
      const duration = Number(state && state.playback && state.playback.duration) || 0;
      return Math.round(ratio * duration);
    };
    const applyPreview = () => {
      const duration = Number(state && state.playback && state.playback.duration) || 0;
      const position = seekPreviewPosition;
      els.elapsed.textContent = formatTime(position);
      els.progress.style.width = duration ? `${Math.min(100, (position / duration) * 100)}%` : "0%";
    };
    const finishDrag = (event) => {
      if (!seekDragging) return;
      seekDragging = false;
      seekPreviewPosition = -1;
      void seekTo(positionFromEvent(event));
    };
    track.addEventListener("pointerdown", (event) => {
      if (!state || state.allowSeek !== true) return;
      seekDragging = true;
      seekPreviewPosition = positionFromEvent(event);
      applyPreview();
      try { track.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
      event.preventDefault();
    });
    track.addEventListener("pointermove", (event) => {
      if (!seekDragging) return;
      seekPreviewPosition = positionFromEvent(event);
      applyPreview();
    });
    track.addEventListener("pointerup", finishDrag);
    track.addEventListener("pointercancel", () => {
      seekDragging = false;
      seekPreviewPosition = -1;
    });
    track.addEventListener("click", (event) => {
      if (!state || state.allowSeek !== true || seekDragging) return;
      void seekTo(positionFromEvent(event));
    });
  }

  async function seekTo(position) {
    try {
      const data = await api("/api/playback/seek", { method: "POST", body: JSON.stringify({ position }) });
      if (state && state.playback) {
        state.playback.position = Number(data.position) || 0;
        state.playback.startedAt = state.playback.status === "playing"
          ? Date.now() - (Number(data.position) || 0) * 1000
          : 0;
      }
      renderProgress();
      toast(`已跳转到 ${formatTime(data.position)}`);
    } catch (error) {
      toast(error.message);
    }
  }

  function updatePhonePlayPause() {
    if (!els.phonePlayPause) return;
    const playing = Boolean(state && state.playback && state.playback.status === "playing");
    els.phonePlayPause.classList.toggle("is-playing", playing);
    els.phonePlayPause.setAttribute("aria-label", playing ? "暂停" : "播放");
  }

  function renderQueue() {
    if (!els.queueList || !els.queueCount) return;
    const items = Array.isArray(state?.queue) ? state.queue : [];
    els.queueCount.textContent = `${items.length} 首`;
    els.queueList.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("li");
      empty.className = "empty-card";
      empty.innerHTML = `<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18.5" r="2.5"/><circle cx="16.5" cy="16.5" r="2.5"/></svg>
        <b>队列还是空的</b>
        <p>搜一首歌，它会直接出现在客厅电视上</p>
        <button class="empty-cta" type="button">去搜一首</button>`;
      const cta = empty.querySelector(".empty-cta");
      if (cta && els.searchInput) {
        cta.addEventListener("click", () => {
          window.scrollTo({ top: 0, behavior: "smooth" });
          els.searchInput.focus();
        });
      }
      els.queueList.append(empty);
      return;
    }
    const pageCount = Math.max(1, Math.ceil(items.length / QUEUE_PAGE_SIZE));
    if (queuePage >= pageCount) queuePage = pageCount - 1;
    const slice = items.slice(queuePage * QUEUE_PAGE_SIZE, (queuePage + 1) * QUEUE_PAGE_SIZE);
    if (els.queuePagination) els.queuePagination.classList.toggle("hidden", pageCount <= 1);
    if (els.queuePageInfo) els.queuePageInfo.textContent = `第 ${queuePage + 1}/${pageCount} 页`;
    if (els.queuePagePrev) els.queuePagePrev.disabled = queuePage <= 0;
    if (els.queuePageNext) els.queuePageNext.disabled = queuePage >= pageCount - 1;
    slice.forEach((item, index) => {
      const row = document.createElement("li");
      row.className = `queue-row ${item.pinned ? "pinned" : ""}`;
      const canManage = item.requesterId === clientId || (state && state.allowUserAdmin);
      const actionsHtml = canManage
        ? ` <button class="pin-own" data-queue-id="${Number(item.queueId) || 0}" type="button">${item.pinned ? "取消置顶" : "置顶"}</button>
           <button class="remove-own" data-queue-id="${Number(item.queueId) || 0}" type="button">删除</button>`
        : "";
      row.innerHTML = `
        <span class="queue-number">${index + 1}</span>
        <span class="meta"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist || "未知歌手")} · ${escapeHtml(item.requesterName || "用户")}点播</small></span>
        <span class="queue-actions">${actionsHtml}</span>
      `;
      const pinButton = row.querySelector(".pin-own");
      if (pinButton) pinButton.onclick = () => pinQueue(Number(pinButton.dataset.queueId), !item.pinned);
      const removeButton = row.querySelector(".remove-own");
      if (removeButton) removeButton.onclick = () => removeQueue(Number(removeButton.dataset.queueId));
      els.queueList.append(row);
    });
  }
  function changeQueuePage(step) {
    const items = Array.isArray(state?.queue) ? state.queue : [];
    const pageCount = Math.max(1, Math.ceil(items.length / QUEUE_PAGE_SIZE));
    queuePage = Math.max(0, Math.min(pageCount - 1, queuePage + step));
    renderQueue();
  }

  async function removeQueue(id) {
    try {
      await ensureJoined();
      await api(`/api/queue/${id}`, { method: "DELETE" });
      toast("已从队列删除");
    } catch (error) {
      toast(error.message);
    }
  }

  async function pinQueue(id, pinned) {
    try {
      await ensureJoined();
      await api(`/api/queue/${id}/pin`, { method: "POST", body: JSON.stringify({ pinned }) });
      toast(pinned ? "已置顶" : "已取消置顶");
    } catch (error) {
      toast(error.message);
    }
  }

  // 大屏进度条风格：wave（整曲波形）/ ecg（跟着音乐律动的心律）。存在服务端，所有手机同步。
  // 大屏进度条皮肤：wave（整曲波形条）+ 8 套心电图皮肤，存在服务端，所有手机同步。
  const PROGRESS_SKIN_KEYS = ["wave", "plain"];

  function renderProgressStyle(style) {
    const next = PROGRESS_SKIN_KEYS.indexOf(style) >= 0 ? style : "wave";
    if (els.psChips) {
      Array.prototype.forEach.call(els.psChips.children, (chip) => {
        const active = chip.dataset.skin === next;
        chip.classList.toggle("active", active);
        chip.setAttribute("aria-checked", String(active));
      });
    }
  }

  function renderState(nextState) {
    applyTheme(nextState && nextState.theme);
    state = nextState;
    applyPowerMode();
    els.roomName.textContent = state?.roomName || "一起听";
    document.title = `${state?.roomName || "一起听"} · 点歌`;
    const allowSkip = state?.allowSkip !== false;
    els.skipButton.disabled = !allowSkip;
    const allowRepeat = state?.allowRepeatOne !== false;
    els.repeatButton.disabled = !allowRepeat;
    els.repeatButton.classList.toggle("active", Boolean(state?.repeatOne));
    els.repeatButton.setAttribute("aria-pressed", String(Boolean(state?.repeatOne)));
    const repeatLabel = els.repeatButton.querySelector("#repeatLabel");
    if (repeatLabel) repeatLabel.textContent = state?.repeatOne ? "单曲循环中" : "单曲循环";
    renderCurrent();
    renderProgress();
    renderQualityPicker();
    renderProgressStyle(state?.progressStyle);
    renderLyricsOffset();
    renderQueue();
    updatePhonePlayPause();
    if (els.phonePlayPause) els.phonePlayPause.classList.toggle("hidden", state?.phonePlayPauseEnabled === false);
    if (els.volumeControl) els.volumeControl.classList.toggle("hidden", state?.phoneVolumeEnabled === false);
    if (els.sourceFab) els.sourceFab.classList.toggle("hidden", state?.phoneSourceEnabled === false);
    if (els.volumeSlider && document.activeElement !== els.volumeSlider) {
      const syncedVolume = Math.max(0, Math.min(100, Math.round(Number(state?.volume) || 50)));
      els.volumeSlider.value = String(syncedVolume);
      if (els.volumeValue) els.volumeValue.textContent = String(syncedVolume);
    }
  }

  const PAGE_SIZE = 10;
  let currentResults = [];
  let currentPage = 0;

  function renderResultPage() {
    els.searchResults.innerHTML = "";
    const total = currentResults.length;
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (currentPage >= pageCount) currentPage = pageCount - 1;
    if (currentPage < 0) currentPage = 0;
    if (!total) {
      const empty = document.createElement("li");
      empty.className = "empty";
      empty.textContent = "没有找到结果";
      els.searchResults.append(empty);
      els.pagination.classList.add("hidden");
      return;
    }
    const slice = currentResults.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
    slice.forEach((item) => {
      const row = document.createElement("li");
      row.className = "search-result";
      const isBili = item.type === "bilibili";
      row.innerHTML = `
        <div class="search-cover">${coverHtml(item, true)}</div>
        <div class="meta"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist || (isBili ? "B站UP主" : "未知歌手"))} 路 ${escapeHtml(isBili ? (item.duration || "") : (item.album || ""))} 路 ${escapeHtml(item.sourceName || (isBili ? "哔哩哔哩" : "音乐"))}</small></div>
        <button class="add-button" type="button">点歌</button>
      `;
      const button = row.querySelector(".add-button");
      button.onclick = () => enqueue(item, button);
      els.searchResults.append(row);
    });
    els.pageInfo.textContent = `第 ${currentPage + 1}/${pageCount} 页`;
    els.pagePrev.disabled = currentPage <= 0;
    els.pageNext.disabled = currentPage >= pageCount - 1;
    els.pagination.classList.remove("hidden");
  }

  function setResults(items) {
    currentResults = Array.isArray(items) ? items : [];
    currentPage = 0;
    renderResultPage();
  }

  function renderMusicResults(items) {
    setResults(items);
  }

  function renderBiliResults(items) {
    setResults(items);
  }

  async function enqueue(item, button) {
    try {
      await ensureJoined();
      button.disabled = true;
      button.textContent = "点歌中";
      await api("/api/queue", { method: "POST", body: JSON.stringify({ item }) });
      button.classList.add("added");
      button.textContent = "已点";
      toast(`《${item.title}》已加入队列`);
      setTimeout(() => {
        button.disabled = false;
        button.classList.remove("added");
        button.textContent = "点歌";
      }, 1800);
    } catch (error) {
      button.disabled = false;
      button.textContent = "点歌";
      toast(error.message);
    }
  }

  async function runSearch() {
    const query = els.searchInput.value.trim();
    if (!query) return;
    els.searchStatus.textContent = selectedKind === "music" ? "正在搜索音乐…" : "正在搜索B站…";
    els.searchStatus.classList.remove("error");
    els.searchResults.innerHTML = "";
    try {
      if (selectedKind === "music") {
        const data = await api(`/api/search?q=${encodeURIComponent(query)}&platform=all`);
        setResults(data.songs || []);
        els.searchStatus.textContent = data.songs?.length ? `找到 ${data.songs.length} 首` : "没有找到结果";
      } else {
        const data = await api(`/api/bilibili/search?q=${encodeURIComponent(query)}`);
        setResults(data.items || []);
        els.searchStatus.textContent = data.items?.length ? `找到 ${data.items.length} 个B站内容` : "没有找到结果";
      }
    } catch (error) {
      els.searchStatus.textContent = error.message;
      els.searchStatus.classList.add("error");
    }
  }

  function readPhoneSourceFile(file) {
    const reader = new FileReader();
    reader.onload = () => {
      els.phoneSourceCode.value = String(reader.result || "");
      if (!els.phoneSourceName.value) els.phoneSourceName.value = file.name.replace(/\.js$/i, "").trim().slice(0, 60);
      els.phoneSourceStatus.textContent = `已读取 ${file.name}`;
    };
    reader.onerror = () => { els.phoneSourceStatus.textContent = "读取文件失败"; };
    reader.readAsText(file, "utf-8");
  }

  // ---------- 歌单同步 ----------
  let importedSongs = [];

  function openPlaylistModal() {
    els.playlistModal.classList.remove("hidden");
    els.playlistStatus.textContent = "粘贴歌单链接后点击导入，或从下方我的歌单里点歌";
    void loadMyPlaylists();
  }

  function closePlaylistModal() {
    els.playlistModal.classList.add("hidden");
  }

  let myPlaylists = [];
  let openPlaylistId = null;
  let playlistPage = 0;

  async function loadMyPlaylists() {
    try {
      const data = await api("/api/playlists/mine");
      myPlaylists = data.playlists || [];
      renderMyPlaylists();
      if (openPlaylistId && !myPlaylists.some((p) => p.id === openPlaylistId)) openPlaylistId = null;
      if (openPlaylistId) renderPlaylistSongs();
    } catch (error) {
      els.playlistStatus.textContent = error.message;
    }
  }

  function currentPlaylist() {
    return myPlaylists.find((p) => p.id === openPlaylistId) || null;
  }

  function renderMyPlaylists() {
    els.myPlaylistList.innerHTML = "";
    if (!myPlaylists.length) {
      els.myPlaylistList.innerHTML = '<div class="empty">还没有保存的歌单，先在上方导入一个</div>';
      els.openPlaylistTitle.style.display = "none";
      els.playlistList.innerHTML = "";
      els.playlistPagination.classList.add("hidden");
      return;
    }
    myPlaylists.forEach((playlist) => {
      const row = document.createElement("div");
      row.className = "my-playlist";
      const count = Array.isArray(playlist.songs) ? playlist.songs.length : 0;
      row.innerHTML = `
        <button class="playlist-name" type="button"><strong>${escapeHtml(playlist.name)}</strong><small>${escapeHtml(playlist.platform || "音乐")} · ${count} 首</small></button>
        <button class="mini-btn danger" type="button" data-del="${playlist.id}">删除</button>
      `;
      row.querySelector(".playlist-name").onclick = () => openPlaylist(playlist.id);
      row.querySelector("[data-del]").onclick = () => deletePlaylist(playlist.id);
      els.myPlaylistList.append(row);
    });
  }

  function openPlaylist(id) {
    openPlaylistId = id;
    playlistPage = 0;
    renderPlaylistSongs();
  }

  function renderPlaylistSongs() {
    const playlist = currentPlaylist();
    els.playlistList.innerHTML = "";
    if (!playlist) {
      els.openPlaylistTitle.style.display = "none";
      els.playlistPagination.classList.add("hidden");
      return;
    }
    const songs = Array.isArray(playlist.songs) ? playlist.songs : [];
    els.openPlaylistTitle.style.display = "flex";
    els.openPlaylistName.textContent = playlist.name;
    els.openPlaylistCount.textContent = `共 ${songs.length} 首`;
    const pageCount = Math.max(1, Math.ceil(songs.length / PAGE_SIZE));
    if (playlistPage >= pageCount) playlistPage = pageCount - 1;
    if (playlistPage < 0) playlistPage = 0;
    const slice = songs.slice(playlistPage * PAGE_SIZE, (playlistPage + 1) * PAGE_SIZE);
    slice.forEach((item) => {
      const row = document.createElement("li");
      row.className = "search-result";
      row.innerHTML = `
        <div class="search-cover">${coverHtml(item, true)}</div>
        <div class="meta"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist || "未知歌手")} · ${escapeHtml(item.sourceName || "音乐")}</small></div>
        <button class="add-button" type="button">点歌</button>
      `;
      row.querySelector(".add-button").onclick = () => enqueue(item, row.querySelector(".add-button"));
      els.playlistList.append(row);
    });
    els.playlistPageInfo.textContent = `第 ${playlistPage + 1}/${pageCount} 页`;
    els.playlistPagePrev.disabled = playlistPage <= 0;
    els.playlistPageNext.disabled = playlistPage >= pageCount - 1;
    els.playlistPagination.classList.remove("hidden");
  }

  async function deletePlaylist(id) {
    try {
      await api(`/api/playlists/mine/${id}`, { method: "DELETE" });
      if (openPlaylistId === id) openPlaylistId = null;
      await loadMyPlaylists();
      toast("已删除");
    } catch (error) {
      toast(error.message);
    }
  }

  async function importPlaylist() {
    const url = els.playlistInput.value.trim();
    if (!url) {
      els.playlistStatus.textContent = "请先粘贴歌单分享链接";
      return;
    }
    els.playlistStatus.textContent = "正在识别歌单…";
    try {
      const data = await api("/api/playlists/import", { method: "POST", body: JSON.stringify({ url }) });
      const songs = data.songs || [];
      if (!songs.length) throw new Error("歌单为空或无法识别");
      const saved = await api("/api/playlists/save", {
        method: "POST",
        body: JSON.stringify({ name: String(data.name || data.platform || "我的歌单"), platform: data.platform || "", songs }),
      });
      await loadMyPlaylists();
      openPlaylistId = Number(saved.id);
      renderPlaylistSongs();
      els.playlistStatus.textContent = `已保存到我的歌单：${data.name || data.platform || "歌单"}（${songs.length} 首）`;
    } catch (error) {
      els.playlistStatus.textContent = error.message;
    }
  }

  async function addAllPlaylist() {
    const playlist = currentPlaylist();
    if (!playlist || !playlist.songs || !playlist.songs.length) return;
    try {
      await ensureJoined();
      const data = await api("/api/queue/bulk", { method: "POST", body: JSON.stringify({ items: playlist.songs.slice(0, 500) }) });
      toast(`已加入 ${data.added || 0} 首`);
      if (data.skipped) els.playlistStatus.textContent = `成功 ${data.added || 0} 首，跳过 ${data.skipped} 首`;
    } catch (error) {
      toast(error.message);
    }
  }

 // ---------- 本地音乐 ----------
  async function openLocalModal() {
    els.localModal.classList.remove("hidden");
    els.localStatus.textContent = "正在加载已上传音乐…";
    try {
      await ensureJoined();
    } catch (error) {
      els.localStatus.textContent = error.message;
      return;
    }
    await loadLocalList();
  }

  function closeLocalModal() {
    els.localModal.classList.add("hidden");
  }

  async function loadLocalList() {
    try {
      const data = await api("/api/local-music");
      renderLocalList(data.items || []);
      els.localStatus.textContent = data.items && data.items.length ? `共 ${data.items.length} 首` : "还没有本地音乐，点击上方按钮上传";
    } catch (error) {
      els.localStatus.textContent = error.message;
    }
  }

  function renderLocalList(items) {
    els.localList.innerHTML = "";
    if (!items.length) {
      els.localList.innerHTML = '<li class="empty">还没有本地音乐，点击上方按钮上传</li>';
      return;
    }
    items.forEach((item) => {
      const row = document.createElement("li");
      row.className = "search-result";
      const name = item.rawInfo && item.rawInfo.originalName ? item.rawInfo.originalName : item.title;
      row.innerHTML = `
        <div class="search-cover"><span>♪</span></div>
        <div class="meta"><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.artist || "本地音乐")} · ${escapeHtml(String(name))}</small></div>
        <button class="add-button" type="button">点歌</button>
      `;
      row.querySelector(".add-button").onclick = () => enqueue(item, row.querySelector(".add-button"));
      els.localList.append(row);
    });
  }

  async function uploadLocalFiles(files) {
    if (!files || !files.length) return;
    try {
      await ensureJoined();
    } catch (error) {
      toast(error.message);
      return;
    }
    els.localStatus.textContent = `正在上传 0/${files.length}…`;
    let ok = 0;
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      try {
        const response = await fetch("/api/local-music", {
          method: "POST",
          headers: {
            authorization: `Bearer ${userToken}`,
            "x-file-name": encodeURIComponent(file.name),
            "content-type": file.type || "application/octet-stream",
          },
          body: file,
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || `上传失败 ${response.status}`);
        ok += 1;
      } catch (error) {
        els.localStatus.textContent = `「${file.name}」上传失败：${error.message}`;
      }
      els.localStatus.textContent = `正在上传 ${index + 1}/${files.length}…`;
    }
    els.localStatus.textContent = ok ? `已上传 ${ok} 首` : "上传失败";
    await loadLocalList();
  }

  // ---------- 管理员 ----------
  let adminToken = sessionStorage.getItem("yiqi-admin-token") || "";

  async function adminApi(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (adminToken) headers.set("authorization", `Bearer ${adminToken}`);
    if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(path, { ...options, headers });
    let data = {};
    try { data = await response.json(); } catch (error) { /* ignore */ }
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
    return data;
  }

  function openAdminPanel() {
    if (!adminToken) {
      els.adminLoginModal.classList.remove("hidden");
      els.adminLoginStatus.textContent = "";
      return;
    }
    els.adminModal.classList.remove("hidden");
    void refreshAdminState();
  }

  function closeAdminPanel() {
    els.adminModal.classList.add("hidden");
  }

  function closeAdminLogin() {
    els.adminLoginModal.classList.add("hidden");
  }

  async function submitAdminLogin() {
    const username = els.adminUser.value.trim();
    const password = els.adminPass.value;
    if (!username || !password) {
      els.adminLoginStatus.textContent = "请输入账号和密码";
      return;
    }
    els.adminLoginStatus.textContent = "正在登录…";
    try {
      const data = await api("/api/admin/login", { method: "POST", body: JSON.stringify({ username, password, clientId }) });
      adminToken = data.token || "";
      sessionStorage.setItem("yiqi-admin-token", adminToken);
      els.adminLoginModal.classList.add("hidden");
      toast(`管理员 ${data.nickname || "登录成功"}`);
      openAdminPanel();
    } catch (error) {
      els.adminLoginStatus.textContent = error.message;
    }
  }

  async function refreshAdminState() {
    try {
      const data = await adminApi("/api/admin/state");
      els.adminRoomName.value = String((state && state.roomName) || "");
      els.adminAutoPlay.checked = Boolean(state && state.autoPlayEnabled);
      els.adminAllowSkip.checked = !(state && state.allowSkip === false);
      els.adminRepeat.checked = Boolean(state && state.repeatOne);
      els.adminChildren.checked = Boolean(state && state.childrenMode);
    if (els.adminPhonePlayPause) els.adminPhonePlayPause.checked = Boolean(state && state.phonePlayPauseEnabled !== false);
    if (els.adminPhoneVolume) els.adminPhoneVolume.checked = Boolean(state && state.phoneVolumeEnabled !== false);
    if (els.adminPhoneSource) els.adminPhoneSource.checked = Boolean(state && state.phoneSourceEnabled !== false);
      if (els.adminLyricsTrans) els.adminLyricsTrans.checked = Boolean(state && state.lyricsTranslationEnabled !== false);
      if (els.adminLyricsEffects) els.adminLyricsEffects.checked = Boolean(state && state.lyricsEffectsEnabled !== false);
      if (els.adminLyricsLines) {
        const lines = Math.max(1, Math.min(8, Number(state && state.lyricsLineCount) || 5));
        const buttons = els.adminLyricsLines.querySelectorAll("button[data-lines]");
        for (const button of buttons) {
          button.classList.toggle("active", Number(button.getAttribute("data-lines")) === lines);
        }
      }
      if (els.adminCrossfade) els.adminCrossfade.checked = Boolean(state && state.musicCrossfadeEnabled !== false);
      if (els.adminCrossfadeSeconds) {
        els.adminCrossfadeSeconds.value = String(Math.max(2, Math.min(6, Number(state && state.musicCrossfadeSeconds) || 4)));
      }
      if (els.adminAllowSeek) els.adminAllowSeek.checked = Boolean(state && state.allowSeek === true);
      if (els.adminAllowQuality) els.adminAllowQuality.checked = Boolean(state && state.allowQualityChange !== false);
      if (els.adminLowPower) {
        els.adminLowPower.value = ["auto", "on", "off"].includes(String(state && state.lowPowerMode)) ? String(state && state.lowPowerMode) : "auto";
      }
      if (els.adminQuality) {
        const quality = String((state && state.playbackQuality) || "max");
        if (["128k", "320k", "flac", "flac24bit", "hires", "master", "max"].includes(quality)) {
          els.adminQuality.value = quality;
        }
      }
      els.adminLyricsBg.value = String((state && state.lyricsBgUrl) || "");
      const bgOpacity = Math.max(0, Math.min(100, Number(state && state.lyricsBgOpacity) || 90));
      els.adminLyricsBgOpacity.value = String(bgOpacity);
      els.adminLyricsBgOpacityValue.textContent = `${bgOpacity}%`;
      const ap = (data && data.autoPlay) || {};
      if (els.adminExcludeDj) els.adminExcludeDj.checked = ap.excludeDjInAutoPlay !== false;
      if (els.adminExcludeNoisy) els.adminExcludeNoisy.checked = ap.excludeNoisyInAutoPlay !== false;
      if (els.adminPreferChinese) els.adminPreferChinese.checked = ap.preferChineseInAutoPlay !== false;
      if (els.adminForeignWeight) els.adminForeignWeight.value = String(ap.foreignLanguageWeight ?? 0.15);
      const platformWeights = ap.platformSourceWeights || { tx: 1, wy: 1, kw: 1, kg: 1 };
      if (els.adminWeightTx) els.adminWeightTx.value = String(platformWeights.tx ?? 1);
      if (els.adminWeightWy) els.adminWeightWy.value = String(platformWeights.wy ?? 1);
      if (els.adminWeightKw) els.adminWeightKw.value = String(platformWeights.kw ?? 1);
      if (els.adminWeightKg) els.adminWeightKg.value = String(platformWeights.kg ?? 1);
      if (els.adminChartRefresh) els.adminChartRefresh.value = String(ap.chartRefreshIntervalMinutes ?? 60);
      if (els.adminChartTtl) els.adminChartTtl.value = String(ap.chartCacheTtlMinutes ?? 60);
      if (els.adminChartLimit) els.adminChartLimit.value = String(ap.chartFetchLimit ?? 500);
      if (els.adminHistorySize) els.adminHistorySize.value = String(ap.recentHistorySize ?? 30);
      if (els.adminRepeatCooldown) els.adminRepeatCooldown.value = String(ap.repeatCooldownMinutes ?? 120);
      if (els.adminExcludeKeywords) els.adminExcludeKeywords.value = (ap.autoPlayExcludeKeywords || []).join("\n");
      if (els.adminNoisyKeywords) els.adminNoisyKeywords.value = (ap.autoPlayNoisyKeywords || []).join("\n");
      renderBannedSongs(data.songs || []);
      renderBannedUsers(data.users || []);
      renderAdminMembers();
    } catch (error) {
      toast(error.message);
    }
  }

  async function saveAdminAutoPlay() {
    const splitKeywords = (value) => String(value || "").split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean);
    const payload = {
      excludeDjInAutoPlay: els.adminExcludeDj.checked,
      excludeNoisyInAutoPlay: els.adminExcludeNoisy.checked,
      preferChineseInAutoPlay: els.adminPreferChinese.checked,
      foreignLanguageWeight: Number(els.adminForeignWeight.value) || 0.15,
      platformSourceWeights: {
        tx: Number(els.adminWeightTx.value) || 0,
        wy: Number(els.adminWeightWy.value) || 0,
        kw: Number(els.adminWeightKw.value) || 0,
        kg: Number(els.adminWeightKg.value) || 0,
      },
      chartRefreshIntervalMinutes: Number(els.adminChartRefresh.value) || 60,
      chartCacheTtlMinutes: Number(els.adminChartTtl.value) || 60,
      chartFetchLimit: Number(els.adminChartLimit.value) || 500,
      recentHistorySize: Number(els.adminHistorySize.value) || 30,
      repeatCooldownMinutes: Number(els.adminRepeatCooldown.value) || 120,
      phonePlayPauseEnabled: els.adminPhonePlayPause.checked,
      phoneVolumeEnabled: els.adminPhoneVolume.checked,
      phoneSourceEnabled: els.adminPhoneSource.checked,
      autoPlayExcludeKeywords: splitKeywords(els.adminExcludeKeywords.value),
      autoPlayNoisyKeywords: splitKeywords(els.adminNoisyKeywords.value),
    };
    try {
      const data = await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
      els.adminAutoPlayStatus.textContent = "自动播放设置已保存";
      toast("自动播放设置已保存");
    } catch (error) {
      els.adminAutoPlayStatus.textContent = error.message;
    }
  }

  function renderAdminMembers() {
    els.adminMembers.innerHTML = "";
    const members = Array.isArray(state && state.members) ? state.members : [];
    if (!members.length) {
      els.adminMembers.innerHTML = '<div class="empty">暂无在线用户</div>';
      return;
    }
    members.forEach((member) => {
      const row = document.createElement("div");
      row.className = "member-row";
      row.innerHTML = `<span>${escapeHtml(member.nickname || "用户")}</span><button class="mini-btn danger" type="button">拉黑</button>`;
      row.querySelector("button").onclick = () => banUser(member.clientId);
      els.adminMembers.append(row);
    });
  }

  function renderBannedSongs(songs) {
    els.adminBannedSongs.innerHTML = "";
    if (!songs.length) {
      els.adminBannedSongs.innerHTML = '<li class="empty">暂无拉黑歌曲</li>';
      return;
    }
    songs.forEach((entry) => {
      const item = entry.item || {};
      const row = document.createElement("li");
      row.className = "member-row";
      row.innerHTML = `<span>${escapeHtml(item.title || "歌曲")}</span><button class="mini-btn" type="button">解封</button>`;
      row.querySelector("button").onclick = () => unbanSong(entry.songKey);
      els.adminBannedSongs.append(row);
    });
  }

  function renderBannedUsers(users) {
    els.adminBannedUsers.innerHTML = "";
    if (!users.length) {
      els.adminBannedUsers.innerHTML = '<div class="empty">暂无拉黑用户</div>';
      return;
    }
    users.forEach((user) => {
      const row = document.createElement("div");
      row.className = "member-row";
      row.innerHTML = `<span>${escapeHtml(user.nickname || "用户")}</span><button class="mini-btn" type="button">解封</button>`;
      row.querySelector("button").onclick = () => unbanUser(user.clientId);
      els.adminBannedUsers.append(row);
    });
  }

  async function uploadLyricsBg() {
    const file = els.adminLyricsBgFile.files && els.adminLyricsBgFile.files[0];
    if (!file) return;
    const name = String(file.name || "");
    if (!/\.(jpg|jpeg|png|webp|gif|bmp|mp4|webm|ogg|ogv|mov|m4v)$/i.test(name)) {
      toast("仅支持 JPG/PNG/WebP/GIF/BMP 图片和 MP4/WebM/OGG/MOV 视频");
      els.adminLyricsBgFile.value = "";
      return;
    }
    if (file.size > 500 * 1024 * 1024) {
      toast("视频最大 500MB，图片最大 20MB");
      els.adminLyricsBgFile.value = "";
      return;
    }
    try {
      const headers = new Headers();
      if (adminToken) headers.set("authorization", `Bearer ${adminToken}`);
      headers.set("x-file-name", encodeURIComponent(name));
      headers.set("content-type", file.type || "application/octet-stream");
      const response = await fetch("/api/admin/background", { method: "POST", headers, body: file });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || `上传失败 (${response.status})`);
      els.adminLyricsBg.value = data.url || "";
      toast("背景已上传，正在应用…");
      await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsBgUrl: els.adminLyricsBg.value.trim() }) });
      toast("歌词背景已更新");
    } catch (error) {
      toast(error.message);
    } finally {
      els.adminLyricsBgFile.value = "";
    }
  }

  async function saveLyricsBg() {
    try {
      await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsBgUrl: els.adminLyricsBg.value.trim() }) });
      toast("歌词背景已更新");
    } catch (error) {
      toast(error.message);
    }
  }

  let bgOpacityTimer = 0;
  async function saveLyricsBgOpacity() {
    const value = Number(els.adminLyricsBgOpacity.value);
    els.adminLyricsBgOpacityValue.textContent = `${value}%`;
    clearTimeout(bgOpacityTimer);
    bgOpacityTimer = setTimeout(async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsBgOpacity: value }) });
        toast("背景透明度已更新");
      } catch (error) {
        toast(error.message);
      }
    }, 400);
  }

  async function saveAdminRoom() {
    try {
      await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ roomName: els.adminRoomName.value.trim() }) });
      toast("房名已更新");
    } catch (error) {
      toast(error.message);
    }
  }

  async function saveAdminSettings() {
    try {
      await adminApi("/api/admin/settings", {
        method: "PUT",
        body: JSON.stringify({
          autoPlayEnabled: els.adminAutoPlay.checked,
          allowSkip: els.adminAllowSkip.checked,
          allowRepeatOne: els.adminRepeat.checked,
          childrenMode: els.adminChildren.checked,
        }),
      });
      toast("设置已保存");
    } catch (error) {
      toast(error.message);
    }
  }

  async function saveAdminShutdown() {
    const minutes = Number(els.adminShutdown.value) || 0;
    const shutdownMessage = minutes <= 0 ? "确定取消定时关机吗？" : `确定 ${minutes} 分钟后自动关机吗？`;
    if (!confirm(shutdownMessage)) return;
    try {
      if (minutes <= 0) {
        await adminApi("/api/admin/shutdown-schedule", { method: "DELETE" });
        toast("已取消定时关机");
      } else {
        await adminApi("/api/admin/shutdown-schedule", { method: "PUT", body: JSON.stringify({ minutes }) });
        toast(`已设置 ${minutes} 分钟后关机`);
      }
    } catch (error) {
      toast(error.message);
    }
  }

  async function clearAdminQueue() {
    if (!confirm("确定清空点歌队列吗？此操作不可撤销。")) return;
    try {
      await adminApi("/api/admin/queue", { method: "DELETE" });
      toast("队列已清空");
    } catch (error) {
      toast(error.message);
    }
  }

  async function banCurrentSong() {
    const current = state && state.playback && state.playback.current;
    if (!current) {
      toast("当前没有播放歌曲");
      return;
    }
    if (!confirm(`确定拉黑“${current.title}”并切到下一首吗？`)) return;
    try {
      await adminApi("/api/admin/ban-song", { method: "POST", body: JSON.stringify({ item: current }) });
      toast("已拉黑当前歌曲");
      await refreshAdminState();
    } catch (error) {
      toast(error.message);
    }
  }

  async function unbanSong(key) {
    try {
      await adminApi(`/api/admin/ban-song/${encodeURIComponent(key)}`, { method: "DELETE" });
      toast("已解封");
      await refreshAdminState();
    } catch (error) {
      toast(error.message);
    }
  }

  async function banUser(clientId) {
    try {
      await adminApi("/api/admin/ban-user", { method: "POST", body: JSON.stringify({ clientId }) });
      toast("已拉黑用户");
      await refreshAdminState();
    } catch (error) {
      toast(error.message);
    }
  }

  async function unbanUser(clientId) {
    try {
      await adminApi(`/api/admin/ban-user/${encodeURIComponent(clientId)}`, { method: "DELETE" });
      toast("已解封");
      await refreshAdminState();
    } catch (error) {
      toast(error.message);
    }
  }

  function adminLogout() {
    adminToken = "";
    sessionStorage.removeItem("yiqi-admin-token");
    closeAdminPanel();
    toast("已退出管理员");
  }

  // ---------- 手机多音源管理 ----------
  function sourceImportToken() {
    return api("/api/phone/source-import-token", { method: "POST", body: JSON.stringify({}) });
  }

  function openPhoneSourceModal() {
    els.phoneSourceModal.classList.remove("hidden");
    els.phoneSourceStatus.textContent = "添加多个音源后，某个失效会自动切换到下一个";
    renderPhoneSourceList();
  }

  function closePhoneSourceModal() {
    els.phoneSourceModal.classList.add("hidden");
  }

  // 渲染音源列表：主音源在最前，其余按顺序，支持启用/禁用、上移、删除。
  function renderPhoneSourceList() {
    const listEl = els.phoneSourceList;
    if (!listEl) return;
    const list = (state && state.sourceList) || [];
    if (!list.length) {
      listEl.innerHTML = `<div class="source-list-hint">还没有音源，请在下方粘贴脚本并「添加音源」。</div>`;
      if (els.phoneCurrentSource) els.phoneCurrentSource.textContent = "未设置，请添加音源";
      return;
    }
    if (els.phoneCurrentSource) {
      const primary = list.find((item) => item.primary) || list[0];
      els.phoneCurrentSource.textContent = String(primary && primary.name) || "未命名音源";
    }
    const primaryId = list.find((item) => item.primary) ? String(list.find((item) => item.primary).id) : String(list[0] && list[0].id);
    listEl.innerHTML = `<div class="source-list-hint">共 ${list.length} 个音源，按顺序自动切换（失效时跳到下一个）。</div>`
      + list.map((item, index) => {
        const id = String(item.id);
        const isPrimary = id === primaryId;
        const on = item.enabled !== false;
        const name = String(item.name || "未命名音源");
        return `<div class="source-item${on ? "" : " off"}" data-id="${escapeHtml(id)}">
          <span class="si-name">${escapeHtml(name)}${isPrimary ? `<small>主音源（优先使用）</small>` : `<small>备用音源</small>`}</span>
          ${isPrimary ? `<span class="si-tag">主</span>` : ""}
          <span class="si-actions">
            <button class="si-btn up-down" data-act="up" ${index === 0 ? "disabled" : ""} title="上移">↑</button>
            <button class="si-btn up-down" data-act="down" ${index === list.length - 1 ? "disabled" : ""} title="下移">↓</button>
            <button class="si-btn" data-act="toggle" title="启用/禁用">${on ? "停用" : "启用"}</button>
            <button class="si-btn danger" data-act="remove" title="删除">删除</button>
          </span>
        </div>`;
      }).join("");
    listEl.querySelectorAll(".si-btn").forEach((btn) => {
      btn.addEventListener("click", async (event) => {
        event.stopPropagation();
        const item = btn.closest(".source-item");
        const id = item && item.getAttribute("data-id");
        const act = btn.getAttribute("data-act");
        if (act === "up") await movePhoneSource(id, -1);
        else if (act === "down") await movePhoneSource(id, 1);
        else if (act === "toggle") await togglePhoneSource(id);
        else if (act === "remove") await removePhoneSource(id);
      });
    });
  }

  async function refreshPhoneSources() {
    try {
      await ensureJoined();
      const fresh = await api("/api/state", { cache: "no-store" });
      state = fresh;
      renderPhoneSourceList();
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  async function togglePhoneSource(id) {
    els.phoneSourceStatus.textContent = "正在更新…";
    const list = (state && state.sourceList) || [];
    const item = list.find((entry) => String(entry.id) === String(id));
    const targetEnabled = item ? item.enabled === false : true;
    try {
      await ensureJoined();
      const tokenData = await sourceImportToken();
      await api(`/api/host/sources/${encodeURIComponent(id)}`, {
        method: "PUT",
        headers: { "x-source-import-token": tokenData.token, "content-type": "application/json" },
        body: JSON.stringify({ enabled: targetEnabled }),
      });
      await refreshPhoneSources();
      els.phoneSourceStatus.textContent = "已更新";
      toast("音源已更新");
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  async function removePhoneSource(id) {
    const list = (state && state.sourceList) || [];
    const item = list.find((entry) => String(entry.id) === String(id));
    const name = item ? String(item.name || "未命名音源") : "该音源";
    if (!window.confirm(`确定删除音源「${name}」吗？`)) return;
    els.phoneSourceStatus.textContent = "正在删除…";
    try {
      await ensureJoined();
      const tokenData = await sourceImportToken();
      await api(`/api/host/sources/${encodeURIComponent(id)}`, {
        method: "DELETE",
        headers: { "x-source-import-token": tokenData.token },
      });
      await refreshPhoneSources();
      els.phoneSourceStatus.textContent = "已删除";
      toast("音源已删除");
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  async function movePhoneSource(id, delta) {
    const list = (state && state.sourceList) || [];
    const index = list.findIndex((entry) => String(entry.id) === String(id));
    const target = index + delta;
    if (index < 0 || target < 0 || target >= list.length) return;
    const ids = list.map((entry) => String(entry.id));
    const moved = ids[index];
    ids[index] = ids[target];
    ids[target] = moved;
    els.phoneSourceStatus.textContent = "正在调整顺序…";
    try {
      await ensureJoined();
      const tokenData = await sourceImportToken();
      await api("/api/host/sources/order", {
        method: "PUT",
        headers: { "x-source-import-token": tokenData.token, "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      await refreshPhoneSources();
      els.phoneSourceStatus.textContent = "顺序已调整";
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  async function deletePhoneSource() {
    const list = (state && state.sourceList) || [];
    if (!list.length) {
      els.phoneSourceStatus.textContent = "当前没有音源";
      return;
    }
    if (!window.confirm(`确定清空全部 ${list.length} 个音源吗？清空后需重新添加才能播放。`)) return;
    els.phoneSourceStatus.textContent = "正在清空…";
    try {
      await ensureJoined();
      const tokenData = await sourceImportToken();
      await api("/api/host/source", {
        method: "DELETE",
        headers: { "x-source-import-token": tokenData.token },
      });
      await refreshPhoneSources();
      els.phoneSourceStatus.textContent = "已清空，请重新添加";
      toast("音源已清空");
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  // 添加音源：追加到列表末尾（不替换主音源）。
  async function savePhoneSource() {
    const code = els.phoneSourceCode.value.trim();
    if (code.length < 20) {
      els.phoneSourceStatus.textContent = "请粘贴完整的音源脚本";
      return;
    }
    els.phoneSourceStatus.textContent = "正在添加音源…";
    try {
      await ensureJoined();
      const tokenData = await sourceImportToken();
      const name = els.phoneSourceName.value.trim() || "手机导入音源";
      await api("/api/host/sources", {
        method: "POST",
        headers: { "x-source-import-token": tokenData.token, "content-type": "application/json" },
        body: JSON.stringify({ code, name }),
      });
      els.phoneSourceCode.value = "";
      els.phoneSourceName.value = "";
      els.phoneSourceStatus.textContent = `已添加：${name}`;
      toast(`音源已添加：${name}`);
      await refreshPhoneSources();
    } catch (error) {
      els.phoneSourceStatus.textContent = error.message;
    }
  }

  function connectEvents() {
    const events = new EventSource("/api/events");
    let disconnectAt = 0;
    events.addEventListener("state", (event) => {
      try {
        renderState(JSON.parse(event.data));
        setConnection(true);
      } catch {}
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

  els.searchButton.addEventListener("click", runSearch);
  els.pagePrev.addEventListener("click", () => { if (currentPage > 0) { currentPage -= 1; renderResultPage(); } });
  els.pageNext.addEventListener("click", () => { if ((currentPage + 1) * PAGE_SIZE < currentResults.length) { currentPage += 1; renderResultPage(); } });
  els.playlistButton.addEventListener("click", () => { location.href = "/playlist-sync.html"; });
  els.playlistClose.addEventListener("click", closePlaylistModal);
  els.playlistImport.addEventListener("click", importPlaylist);
  els.playlistAddAll.addEventListener("click", addAllPlaylist);
  els.localButton.addEventListener("click", openLocalModal);
  els.localClose.addEventListener("click", closeLocalModal);
  els.localPick.addEventListener("click", () => els.localFileInput.click());
  els.localFileInput.addEventListener("change", () => {
    uploadLocalFiles(els.localFileInput.files);
    els.localFileInput.value = "";
  });
  els.sourceFab.addEventListener("click", openPhoneSourceModal);
  els.phoneSourceClose.addEventListener("click", closePhoneSourceModal);
  els.phoneSourcePick.addEventListener("click", () => els.phoneSourceFileInput.click());
  els.phoneSourceFileInput.addEventListener("change", () => {
    const file = els.phoneSourceFileInput.files && els.phoneSourceFileInput.files[0];
    if (!file) return;
    readPhoneSourceFile(file);
    els.phoneSourceFileInput.value = "";
  });
  els.phoneSourceSave.addEventListener("click", savePhoneSource);
  els.phoneSourceReset.addEventListener("click", deletePhoneSource);
  if (els.qualityButton) {
    els.qualityButton.addEventListener("click", openQualityModal);
  }
  if (els.qualityOptions) {
    els.qualityOptions.addEventListener("click", (event) => {
      const target = event.target && event.target.closest ? event.target.closest("button[data-quality]") : null;
      if (target) void selectQuality(target.dataset.quality);
    });
  }
  if (els.qualityModal) {
    els.qualityModalClose.addEventListener("click", closeQualityModal);
    els.qualityModal.addEventListener("click", (event) => {
      if (event.target === els.qualityModal) closeQualityModal();
    });
  }
  if (els.lyricOffsetButton) {
    els.lyricOffsetButton.addEventListener("click", openLyricsOffsetModal);
  }
  if (els.lyricsOffsetModal) {
    els.lyricsOffsetClose.addEventListener("click", closeLyricsOffsetModal);
    if (els.lyricsOffsetMinus) {
      els.lyricsOffsetMinus.addEventListener("click", () => void adjustLyricsOffset(-500, false));
    }
    if (els.lyricsOffsetPlus) {
      els.lyricsOffsetPlus.addEventListener("click", () => void adjustLyricsOffset(500, false));
    }
    if (els.lyricsOffsetReset) {
      els.lyricsOffsetReset.addEventListener("click", () => void adjustLyricsOffset(0, true));
    }
    els.lyricsOffsetModal.addEventListener("click", (event) => {
      if (event.target === els.lyricsOffsetModal) closeLyricsOffsetModal();
    });
  }
  els.adminButton.addEventListener("click", () => { location.href = "/admin.html"; });
  els.adminLoginClose.addEventListener("click", closeAdminLogin);
  els.adminLoginSubmit.addEventListener("click", submitAdminLogin);
  els.adminClose.addEventListener("click", closeAdminPanel);
  els.adminRoomSave.addEventListener("click", saveAdminRoom);
  els.adminAutoPlay.addEventListener("change", saveAdminSettings);
  els.adminAllowSkip.addEventListener("change", saveAdminSettings);
  els.adminRepeat.addEventListener("change", saveAdminSettings);
  els.adminChildren.addEventListener("change", saveAdminSettings);
  els.adminShutdownSave.addEventListener("click", saveAdminShutdown);
  els.adminClearQueue.addEventListener("click", clearAdminQueue);
  els.adminLyricsBgUpload.addEventListener("click", () => els.adminLyricsBgFile.click());
  els.adminLyricsBgFile.addEventListener("change", uploadLyricsBg);
  els.adminLyricsBgSave.addEventListener("click", saveLyricsBg);
  if (els.adminLyricsTrans) {
    els.adminLyricsTrans.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsTranslationEnabled: els.adminLyricsTrans.checked }) });
        toast(els.adminLyricsTrans.checked ? "歌词翻译已开启" : "歌词翻译已关闭");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminLyricsEffects) {
    els.adminLyricsEffects.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsEffectsEnabled: els.adminLyricsEffects.checked }) });
        toast(els.adminLyricsEffects.checked ? "歌词效果已开启" : "歌词效果已关闭");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminLyricsLines) {
    els.adminLyricsLines.addEventListener("click", async (event) => {
      const button = event.target && event.target.closest ? event.target.closest("button[data-lines]") : null;
      if (!button) return;
      const lines = Number(button.getAttribute("data-lines"));
      if (!Number.isInteger(lines) || lines < 1 || lines > 8) return;
      const buttons = els.adminLyricsLines.querySelectorAll("button[data-lines]");
      for (const item of buttons) item.classList.toggle("active", item === button);
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lyricsLineCount: lines }) });
        toast(`歌词显示行数已设为 ${lines} 行`);
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminCrossfade) {
    els.adminCrossfade.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ musicCrossfadeEnabled: els.adminCrossfade.checked }) });
        toast(els.adminCrossfade.checked ? "音乐自然过渡已开启" : "音乐自然过渡已关闭");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminCrossfadeSeconds) {
    els.adminCrossfadeSeconds.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ musicCrossfadeSeconds: Number(els.adminCrossfadeSeconds.value) || 4 }) });
        toast(`过渡时长已设为 ${els.adminCrossfadeSeconds.value} 秒`);
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminAllowSeek) {
    els.adminAllowSeek.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ allowSeek: els.adminAllowSeek.checked }) });
        toast(els.adminAllowSeek.checked ? "手机拖动进度条已开启" : "手机拖动进度条已关闭");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminAllowQuality) {
    els.adminAllowQuality.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ allowQualityChange: els.adminAllowQuality.checked }) });
        toast(els.adminAllowQuality.checked ? "手机切换音质已开启" : "手机切换音质已关闭");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminLowPower) {
    els.adminLowPower.addEventListener("change", async () => {
      try {
        await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify({ lowPowerMode: els.adminLowPower.value }) });
        toast("性能模式已更新");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  if (els.adminQuality) {
    els.adminQuality.addEventListener("change", async () => {
      try {
        await ensureJoined();
        await api("/api/playback/quality", { method: "POST", body: JSON.stringify({ quality: els.adminQuality.value }) });
        toast("播放音质已切换");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  els.adminLyricsBgOpacity.addEventListener("input", saveLyricsBgOpacity);
  els.adminSaveAutoPlay.addEventListener("click", saveAdminAutoPlay);
  els.adminBanCurrent.addEventListener("click", banCurrentSong);
  els.adminLogout.addEventListener("click", adminLogout);
  for (const modal of [els.adminLoginModal, els.adminModal]) {
    modal.addEventListener("click", (event) => { if (event.target === modal) modal.classList.add("hidden"); });
  }
  els.phoneThemeButton.addEventListener("click", togglePhoneTheme);
  els.playlistPagePrev.addEventListener("click", () => { if (playlistPage > 0) { playlistPage -= 1; renderPlaylistSongs(); } });
  els.queuePagePrev.addEventListener("click", () => changeQueuePage(-1));
  els.queuePageNext.addEventListener("click", () => changeQueuePage(1));
  els.playlistPageNext.addEventListener("click", () => { const p = currentPlaylist(); if (p && (playlistPage + 1) * PAGE_SIZE < (p.songs || []).length) { playlistPage += 1; renderPlaylistSongs(); } });
  for (const modal of [els.playlistModal, els.localModal, els.phoneSourceModal]) {
    modal.addEventListener("click", (event) => { if (event.target === modal) modal.classList.add("hidden"); });
  }
  els.searchInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      runSearch();
    }
  });
  els.searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      if (els.searchInput.value.trim().length >= 2) runSearch();
    }, 650);
  });

  els.kindMusic.addEventListener("click", () => {
    selectedKind = "music";
    els.kindMusic.classList.add("active");
    els.kindMusic.setAttribute("aria-selected", "true");
    els.kindBili.classList.remove("active");
    els.kindBili.setAttribute("aria-selected", "false");
    els.searchStatus.textContent = "搜索后会显示在这里";
    els.searchStatus.classList.remove("error");
  });

  els.kindBili.addEventListener("click", () => {
    selectedKind = "bili";
    els.kindBili.classList.add("active");
    els.kindBili.setAttribute("aria-selected", "true");
    els.kindMusic.classList.remove("active");
    els.kindMusic.setAttribute("aria-selected", "false");
    els.searchStatus.textContent = "搜索后会显示在这里";
    els.searchStatus.classList.remove("error");
  });

  els.skipButton.addEventListener("click", async () => {
    try {
      await ensureJoined();
      await api("/api/playback/skip", { method: "POST" });
      toast("已切到下一首");
    } catch (error) {
      toast(error.message);
    }
  });

  els.repeatButton.addEventListener("click", async () => {
    const enabled = !state?.repeatOne;
    try {
      await ensureJoined();
      await api("/api/playback/repeat", { method: "POST", body: JSON.stringify({ enabled }) });
      toast(enabled ? "已开启单曲循环" : "已关闭单曲循环");
    } catch (error) {
      toast(error.message);
    }
  });
  if (els.restartButton) {
    els.restartButton.addEventListener("click", async () => {
      try {
        await ensureJoined();
        await api("/api/playback/restart", { method: "POST" });
        if (state && state.playback) state.playback.position = 0;
        renderProgress();
        toast("正在重新播放");
      } catch (error) {
        toast(error.message);
      }
    });
  }
  els.lyricsModeButton.addEventListener("click", async () => {
    try {
      await ensureJoined();
      await api("/api/lyrics-mode", { method: "POST", body: JSON.stringify({}) });
    } catch (error) {
      toast(error.message);
    }
  });

  async function putProgressStyle(payload, okText) {
    const backup = { style: state?.progressStyle };
    renderProgressStyle(payload.style ?? backup.style);
    try {
      await ensureJoined();
      const res = await api("/api/progress-style", { method: "PUT", body: JSON.stringify(payload) });
      if (state) {
        state.progressStyle = res.progressStyle;
      }
      renderProgressStyle(res.progressStyle);
      if (okText) toast(okText);
    } catch (error) {
      renderProgressStyle(backup.style);
      toast(error.message);
    }
  }

  if (els.psChips) {
    els.psChips.addEventListener("click", (event) => {
      const chip = event.target.closest(".ps-chip");
      if (!chip || !chip.dataset.skin) return;
      const skin = chip.dataset.skin;
      void putProgressStyle({ style: skin }, null);
    });
  }
  let volumeSaveTimer = 0;
  let volumeHideTimer = 0;
  function openVolumePanel() {
    if (!els.volumePanel) return;
    els.volumePanel.classList.add("open");
    if (els.volumeValue && els.volumeSlider) {
      els.volumeValue.textContent = String(Number(els.volumeSlider.value) || 0);
    }
    clearTimeout(volumeHideTimer);
    volumeHideTimer = setTimeout(closeVolumePanel, 4000);
  }
  function closeVolumePanel() {
    if (els.volumePanel) els.volumePanel.classList.remove("open");
  }
  if (els.volumeToggle) {
    els.volumeToggle.addEventListener("click", () => {
      const open = els.volumePanel && els.volumePanel.classList.contains("open");
      if (open) closeVolumePanel(); else openVolumePanel();
    });
  }
  if (els.volumeSlider) {
    els.volumeSlider.addEventListener("input", () => {
      const value = Math.max(0, Math.min(100, Math.round(Number(els.volumeSlider.value) || 0)));
      if (els.volumeValue) els.volumeValue.textContent = String(value);
      clearTimeout(volumeSaveTimer);
      volumeSaveTimer = setTimeout(async () => {
        try {
          await ensureJoined();
          await api("/api/volume", { method: "PUT", body: JSON.stringify({ volume: value }) });
        } catch (error) {
          toast(error.message);
        }
      }, 150);
      clearTimeout(volumeHideTimer);
      volumeHideTimer = setTimeout(closeVolumePanel, 4000);
    });
  }
  els.phonePlayPause.addEventListener("click", async () => {
    try {
      await ensureJoined();
      await api("/api/playback/play-pause", { method: "POST", body: JSON.stringify({}) });
    } catch (error) {
      toast(error.message);
    }
  });

  async function init() {
    let savedPhoneTheme = "dark";
    try { savedPhoneTheme = localStorage.getItem("yiqi-tv-theme") || "dark"; } catch (error) { /* ignore */ }
    applyTheme(savedPhoneTheme);
    try {
      await ensureJoined();
      setConnection(true);
    } catch (error) {
      setConnection(false);
      toast(error.message);
    }
    try {
      renderState(await api("/api/state", { cache: "no-store" }));      setConnection(true);
    } catch {
      setConnection(false);
    }
    connectEvents();
    setupProgressSeek();
    setInterval(() => {
      if (state) renderProgress();
    }, 250);
    setInterval(() => {
      api("/api/ping", { method: "POST" }).catch(() => {});
    }, 25_000);
  }

  init();
})();
