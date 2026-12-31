/* ============================================================
   一起听 · 控制室
   ------------------------------------------------------------
   2026-11-06 改版：
   · 顶栏态势 + 左侧导航 + 右侧现场的三栏结构
   · 平台权重用推子（0–2 行程）+ 精确数字框
   · 标「应用后生效」的项先进入待应用栏，确认后一次写回
   所有读写仍然走现有的 /api/admin/* 接口，没有新增写接口。
   ============================================================ */

(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const PLATFORM_KEYS = { tx: "weightTx", wy: "weightWy", kw: "weightKw", kg: "weightKg" };
  const PLATFORM_NAMES = { tx: "QQ音乐", wy: "网易云音乐", kw: "酷我音乐", kg: "酷狗音乐", mg: "咪咕音乐", local: "本地音乐" };
  const FADER_MAX = 2;                 // 推子行程 0–2，更大值走数字框
  const EMBED = new URLSearchParams(location.search).get("embed") === "1";
  // 被影院版浮层 iframe 嵌进来时，父页面会在右上角压一个「关闭控制室」的 ✕
  // （绝对定位在 iframe 之上，父页面拿不到 iframe 内部的按钮位置）。
  // 这里给 body 一个标记，让顶栏右侧主动让出那块地，别再和「退出登录」叠一起。
  if (EMBED) document.body.classList.add("is-embed");

  let adminToken = sessionStorage.getItem("yiqi-lan-admin-token") || "";
  let state = null;                    // /api/state
  let stateReceivedAt = 0;             // 收到 state 的本地时间（配合 serverTime 推算进度）
  let adminState = null;               // /api/admin/state
  let account = null;                  // /api/admin/account
  let toastTimer = 0;
  let clockTimer = 0;
  let adminRefreshTimer = 0;
  let events = null;

  const pending = new Map();           // key -> {label, from, to, raw, kind, restore}
  const baseline = {};                 // key -> 原始字符串，用于「原值 → 新值」
  const QUALITY_TEXT = {
    master: "超清母带", atmos_plus: "全景增强", atmos: "全景环绕",
    flac: "无损", "320k": "超高", "128k": "标准",
  };

  /* ==================== 基础工具 ==================== */

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (ch) => (
      { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch] || ch
    ));
  }

  function toast(message, isError = false) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = message;
    el.classList.toggle("error", Boolean(isError));
    el.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("on"), 2400);
  }

  function stampSync() {
    const el = $("#syncTime");
    if (!el) return;
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    el.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  }

  function clock(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function timeOfDay(timestamp) {
    if (!timestamp) return "--:--";
    const d = new Date(Number(timestamp));
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }

  function dateTimeText(timestamp) {
    if (!timestamp) return "出厂默认（未修改过）";
    const d = new Date(Number(timestamp));
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function itemKey(item) {
    if (!item) return "";
    return `${item.sourceKey || item.source || ""}:${item.id || item.songId || item.bvid || ""}`;
  }

  /* ==================== 接口 ==================== */

  async function api(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (adminToken) headers.set("authorization", `Bearer ${adminToken}`);
    if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    let response;
    try {
      response = await fetch(path, { ...options, headers });
    } catch (error) {
      throw new Error("网络请求失败，请确认主机还在运行");
    }
    let data = {};
    try { data = await response.json(); } catch { /* 空响应 */ }
    if (response.status === 401 && path.startsWith("/api/admin/")) {
      logout(true);
      throw new Error(data.error || "登录已失效，请重新登录");
    }
    if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
    return data;
  }

  /* ==================== 确认弹窗 ==================== */

  let confirmResolve = null;

  function askConfirm(title, message, okText = "确定") {
    const modal = $("#confirmModal");
    $("#confirmTitle").textContent = title;
    $("#confirmMessage").textContent = message;
    $("#confirmOk").textContent = okText;
    modal.classList.remove("hide");
    $("#confirmOk").focus();
    return new Promise((resolve) => { confirmResolve = resolve; });
  }

  function closeConfirm(result) {
    $("#confirmModal").classList.add("hide");
    const fn = confirmResolve;
    confirmResolve = null;
    if (fn) fn(result);
  }

  $("#confirmCancel").addEventListener("click", () => closeConfirm(false));
  $("#confirmOk").addEventListener("click", () => closeConfirm(true));
  $("#confirmModal").addEventListener("click", (event) => {
    if (event.target === $("#confirmModal")) closeConfirm(false);
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !$("#confirmModal").classList.contains("hide")) closeConfirm(false);
  });

  /* ==================== 主题 ==================== */

  const THEME_KEY = "yiqi-admin-theme";

  function applyTheme(theme) {
    document.body.classList.toggle("theme-light", theme === "light");
    document.body.classList.toggle("theme-dark", theme !== "light");
    try { localStorage.setItem(THEME_KEY, theme); } catch { /* 隐私模式 */ }
  }

  function initTheme() {
    let saved = "";
    try { saved = localStorage.getItem(THEME_KEY) || ""; } catch { /* 忽略 */ }
    applyTheme(saved === "light" ? "light" : "dark");
  }

  $("#themeBtn").addEventListener("click", () => {
    applyTheme(document.body.classList.contains("theme-light") ? "dark" : "light");
  });

  /* ==================== 登录弹窗 ==================== */

  function setLoginStatus(text, isError = false) {
    const el = $("#loginStatus");
    if (!el) return;
    el.textContent = text || "";
    el.classList.toggle("error", Boolean(isError));
  }

  function showLoginModal(message = "") {
    const modal = $("#loginModal");
    if (!modal) return;
    modal.classList.remove("hide");
    setLoginStatus(message, Boolean(message));
    setTimeout(() => { $("#adminUser")?.focus(); }, 40);
  }

  function hideLoginModal() {
    $("#loginModal")?.classList.add("hide");
    setLoginStatus("");
  }

  // 未登录时顶栏按钮是「登录」，登录后变成「退出登录」
  function updateAuthUI() {
    const button = $("#logoutBtn");
    if (button) button.textContent = adminToken ? "退出登录" : "登录";
  }

  // 「先看看房间」：不进管理，但可以看总览和现场
  $("#loginLater").addEventListener("click", () => {
    hideLoginModal();
    toast("已进入只读视图，登录后才能修改设置");
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if ($("#loginModal") && !$("#loginModal").classList.contains("hide")) hideLoginModal();
  });

  function logout(silent = false) {
    adminToken = "";
    sessionStorage.removeItem("yiqi-lan-admin-token");
    pending.clear();
    renderPending();
    adminState = null;
    account = null;
    state = null;
    clearInterval(adminRefreshTimer);
    // 关掉管理态 SSE，回到匿名只读视图：重新拉匿名状态并订阅匿名事件
    if (events) { try { events.close(); } catch { /* 已断开 */ } events = null; }
    void loadPublicState();
    connectEvents();
    if (!silent) toast("已退出登录");
    updateAuthUI();
    showLoginModal(silent ? "" : "已退出登录，重新登录后继续管理");
  }

  async function submitLogin(event) {
    event.preventDefault();
    const username = $("#adminUser").value.trim();
    const password = $("#adminPass").value;
    const status = $("#loginStatus");
    if (!username || !password) {
      status.textContent = "请输入账号和密码";
      status.classList.add("error");
      return;
    }
    status.textContent = "登录中…";
    status.classList.remove("error");
    const clientId = (globalThis.crypto?.randomUUID?.() || `admin-${Date.now()}`);
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ username, password, clientId }),
      });
      adminToken = data.token || "";
      sessionStorage.setItem("yiqi-lan-admin-token", adminToken);
      $("#adminPass").value = "";
      setLoginStatus("");
      hideLoginModal();
      // 登录只加载数据，不重新加载页面：播放主机上的音频不受任何影响
      await loadAll();
      connectEvents();
      startRefreshTimer();
      updateAuthUI();
      toast("已进入控制室");
    } catch (error) {
      setLoginStatus(error.message, true);
    }
  }

  $("#loginForm").addEventListener("submit", submitLogin);
  $("#logoutBtn").addEventListener("click", () => {
    if (!adminToken) { showLoginModal(); return; }
    logout();
  });
  $("#backToPlayer").addEventListener("click", () => {
    if (EMBED || window.parent !== window) {
      window.parent.postMessage({ type: "yiqi-admin-close" }, location.origin);
      return;
    }
    location.href = "/";
  });

  /* ==================== 读数据 ==================== */

  /** 带登录态读房间状态：登录后 /api/state 才会下发聊天记录、成员 IP、下载目录等管理信息 */
  function fetchState() {
    return fetch("/api/state", { headers: adminToken ? { authorization: `Bearer ${adminToken}` } : {} });
  }

  /** 登录前也能看的部分：房间名、在线人数、正在播放、队列、成员、聊天 */
  async function loadPublicState() {
    try {
      const response = await fetchState();
      if (!response.ok) throw new Error(`请求失败 (${response.status})`);
      state = await response.json();
      stateReceivedAt = Date.now();
      renderTopStats();
      renderLive();
      renderNowClock();
      renderOverview();
      renderMembers();
      $("#railHost").textContent = location.host || "本机";
      $("#accessRange").textContent = (state?.lanUrls || [])[0] || location.origin;
      stampSync();
    } catch (error) {
      console.warn("[一起听] 读取房间状态失败", error?.message || error);
    }
  }

  async function loadAll() {
    const [stateResponse, admin, accountInfo] = await Promise.all([
      fetchState(),
      api("/api/admin/state"),
      api("/api/admin/account").catch(() => null),
    ]);
    if (!stateResponse.ok) throw new Error(`读取房间状态失败 (${stateResponse.status})`);
    state = await stateResponse.json();
    stateReceivedAt = Date.now();
    adminState = admin;
    account = accountInfo;
    baselineWeights = readWeightsFromState();
    fillSettings();
    renderAll();
    stampSync();
  }

  function startRefreshTimer() {
    clearInterval(adminRefreshTimer);
    adminRefreshTimer = setInterval(() => {
      if (document.hidden) return;
      refreshAdminState().catch(() => {});
    }, 30_000);
  }

  async function refreshAdminState() {
    adminState = await api("/api/admin/state");
    renderSources();
    renderBlacklists();
    renderChartStatus();
    renderTodo();
    renderPlaybackSource();
    renderAutoPlaySource();
    if (!hasPending()) renderWeightsFromState();
  }

  function connectEvents() {
    if (events) events.close();
    if (!("EventSource" in window)) return;
    // EventSource 不能带 header：登录后把管理员令牌放 query，服务端才按管理员下发完整状态
    const query = adminToken ? `?token=${encodeURIComponent(adminToken)}` : "";
    events = new EventSource(`/api/events${query}`);
    events.addEventListener("state", (event) => {
      try { state = JSON.parse(event.data); } catch { return; }
      stateReceivedAt = Date.now();
      renderLive();
      renderOverview();
      renderMembers();
      renderTopStats();
      // 播放失败 / 音源异常要立刻出现在待办里，不能等 30 秒刷新
      if (adminState) renderTodo();
    });
    events.onerror = () => { /* 断线自动重连，不用打扰用户 */ };
  }

  /* ==================== 顶栏 / 现场 ==================== */

  function renderTopStats() {
    if (!state) return;
    $("#topRoomName").textContent = state.roomName || "一起听";
    $("#topOnline").textContent = state.online ?? (state.members || []).length;
    $("#topQueue").textContent = (state.queue || []).length;
    const current = state.playback?.current;
    const playing = current && state.playback.status === "playing";
    $("#topPlayState").textContent = playing ? "正在放歌" : (current ? "已暂停" : "空闲");
    $(".live")?.classList.toggle("idle", !playing);

    const shutdownAt = Number(state.scheduledShutdownAt) || 0;
    $("#topShutdownBox").classList.toggle("hide", !shutdownAt);
    if (shutdownAt) {
      const left = Math.max(0, Math.round((shutdownAt - Date.now()) / 60000));
      $("#topShutdown").textContent = left;
    }
    const lines = state.lyricsLineCount || 5;
    $$("#lyricsLinesSeg button").forEach((button) => {
      button.classList.toggle("on", Number(button.dataset.v) === lines);
    });
    const quality = state.playbackQuality || "master";
    $$("#qualitySeg button").forEach((button) => {
      button.classList.toggle("on", button.dataset.v === quality);
    });
    if ($("#setDownloadEnabled")) $("#setDownloadEnabled").checked = state.downloadEnabled !== false;
    if ($("#setDownloadDir")) {
      $("#setDownloadDir").value = state.downloadDir || "";
      baseline.downloadDir = state.downloadDir || "";
    }
    $("#peopleOnline").textContent = state.online ?? (state.members || []).length;
  }

  const ADMIN_PLAY_MODES = { order: "顺序播放", repeat: "列表循环", "repeat-one": "单曲循环", shuffle: "随机播放" };
  const ADMIN_PLAY_MODE_CYCLE = ["order", "repeat", "repeat-one", "shuffle"];

  /** 下一种播放模式：单曲循环被管理员关掉时跳过它。 */
  function nextPlayMode() {
    const allowed = state?.allowRepeatOne === false
      ? ADMIN_PLAY_MODE_CYCLE.filter((mode) => mode !== "repeat-one")
      : ADMIN_PLAY_MODE_CYCLE;
    const current = ADMIN_PLAY_MODES[state?.playMode] ? state.playMode : "order";
    return allowed[(allowed.indexOf(current) + 1) % allowed.length];
  }

  function renderLive() {
    if (!state) return;
    const current = state.playback?.current;
    const status = state.playback?.status || "idle";
    $("#onAir").textContent = status === "playing" ? "ON AIR" : (current ? "已暂停" : "待机");

    // 远程播放控制按钮：没在放歌时重播/跳过/拉黑不可点；未登录时都不能点
    const hasCurrent = Boolean(current);
    for (const selector of ["#nowReplayBtn", "#nowSkipBtn", "#nowBanBtn"]) {
      const button = $(selector);
      if (button) button.disabled = !hasCurrent || !adminToken;
    }
    if ($("#nowModeBtn")) {
      $("#nowModeBtn").textContent = `模式：${ADMIN_PLAY_MODES[state.playMode] || "顺序播放"}`;
      $("#nowModeBtn").disabled = !adminToken;
    }

    if (current) {
      $("#nowTitle").textContent = current.title || "未知曲目";
      $("#nowArtist").textContent = [current.artist, current.album].filter(Boolean).join(" · ") || "未知歌手";
      $("#nowFrom").innerHTML = `来源 <b>${escapeHtml(current.sourceName || current.sourceKey || "—")}</b> · 点播 <b>${escapeHtml(current.requesterName || "系统")}</b>${current.note ? ` · 附言 <b>${escapeHtml(current.note)}</b>` : ""}`;
      $("#nowArt").textContent = "♪";
      if (current.coverUrl) {
        $("#nowArt").style.backgroundImage = `url("${current.coverUrl}")`;
        $("#nowArt").textContent = "";
      } else {
        $("#nowArt").style.backgroundImage = "";
      }
      const duration = Number(state.playback.duration) || 0;
      $("#nowDuration").textContent = duration ? clock(duration) : "--:--";
    } else {
      $("#nowTitle").textContent = "还没有在放歌";
      $("#nowArtist").textContent = "点首歌，或等主机的自动播放";
      $("#nowFrom").textContent = "来源 — · 点播 —";
      $("#nowArt").textContent = "♪";
      $("#nowArt").style.backgroundImage = "";
      $("#nowDuration").textContent = "--:--";
      $("#nowElapsed").textContent = "--:--";
      $("#nowProgress").style.width = "0%";
    }

    const queue = state.queue || [];
    $("#lpQueueCount").textContent = `${queue.length} 首`;
    $("#lpQueue").innerHTML = queue.slice(0, 4).map((item, index) => `
      <div class="q-row">
        <span class="q-i">${index + 1}</span>
        <div class="q-m">
          <b>${escapeHtml(item.title || "未知曲目")}</b>
          <small>${escapeHtml([item.artist, item.requesterName].filter(Boolean).join(" · ") || "—")}</small>
        </div>
        ${item.pinned ? '<span class="q-pin">置顶</span>' : ""}
      </div>`).join("") || '<p class="todo-empty">队列是空的</p>';

    const messages = state.messages || [];
    $("#lpChatCount").textContent = `${messages.length} 条`;
    $("#lpChat").innerHTML = messages.slice(-4).reverse().map((msg) => `
      <div class="ev">
        <time>${timeOfDay(msg.createdAt)}</time>
        <div><b>${escapeHtml(msg.nickname || "用户")}</b> <span>${escapeHtml(msg.recalled ? "撤回了一条消息" : (msg.body || msg.attachmentName || ""))}</span></div>
      </div>`).join("") || '<p class="todo-empty">还没有人说话</p>';

    renderPlaybackSource();
  }

  /* ==================== 当前播放音源 ==================== */

  function playbackSourceView() {
    const current = state?.playback?.current;
    const resolved = state?.playback?.resolvedSource;
    if (!current) {
      return {
        song: "空闲",
        name: "—",
        quality: "—",
        time: "—",
        stateText: "待机",
        stateClass: "idle",
        aside: "播放音源 —",
        overview: "空闲",
      };
    }
    const platform = current.sourceName || PLATFORM_NAMES[current.sourceKey] || current.sourceKey || "—";
    const song = `${current.title || "未知曲目"}${current.artist ? " · " + current.artist : ""}（${platform}）`;
    const direct = current.sourceKey === "local"
      ? "本地音乐 · 主机本地文件"
      : (current.type === "bilibili" ? "B 站音频 · 主机直抓" : "");
    if (resolved && resolved.name) {
      const quality = resolved.quality ? String(resolved.quality) : "—";
      const platformLabel = PLATFORM_NAMES[resolved.platform] || (resolved.platform ? String(resolved.platform).toUpperCase() : platform);
      return {
        song,
        name: resolved.name,
        quality: `${platformLabel} · ${quality}`,
        time: `${timeOfDay(resolved.at)}${resolved.switched ? " · 备用顶上" : ""}`,
        stateText: resolved.switched ? "备用音源" : "正在使用",
        stateClass: resolved.switched ? "warn" : "ok",
        aside: `播放音源 ${resolved.name}${resolved.switched ? "（备用顶上）" : ""}`,
        overview: `${resolved.name}${resolved.switched ? "（备用）" : ""}`,
      };
    }
    if (direct) {
      return {
        song,
        name: direct,
        quality: platform,
        time: "—",
        stateText: "直放",
        stateClass: "ok",
        aside: `播放音源 ${direct}`,
        overview: direct,
      };
    }
    return {
      song,
      name: "等待主机解析…",
      quality: platform,
      time: "—",
      stateText: "解析中",
      stateClass: "idle",
      aside: "播放音源 解析中…",
      overview: "解析中…",
    };
  }

  function renderPlaybackSource() {
    const view = playbackSourceView();
    const setText = (selector, text) => {
      const el = $(selector);
      if (el) el.textContent = text;
    };
    setText("#nowSource", view.aside);
    setText("#ovPlaySource", view.overview);
    setText("#nowSrcSong", view.song);
    setText("#nowSrcName", view.name);
    setText("#nowSrcQuality", view.quality);
    setText("#nowSrcTime", view.time);
    for (const selector of ["#ovPlaySource", "#nowSrcName", "#nowSrcSong"]) {
      const el = $(selector);
      if (el) el.title = el.textContent;
    }
    const stateEl = $("#nowSrcState");
    if (stateEl) {
      stateEl.className = `st ${view.stateClass}`;
      stateEl.innerHTML = `<i></i>${escapeHtml(view.stateText)}`;
    }
  }

  function playbackElapsedSeconds(playback) {
    const duration = Number(playback?.duration) || 0;
    const base = Number(playback?.position) || 0;
    const startedAt = Number(playback?.startedAt) || 0;
    // 暂停/加载中：位置就是服务端记的那个点
    if (playback?.status !== "playing" || !startedAt) return Math.min(duration || Infinity, Math.max(0, base));
    // startedAt 是「position=0 那一刻」的服务器时间戳（服务端用 Date.now() - position*1000 算的），
    // 所以真实进度 = 现在的服务器时间 - startedAt。
    // 以前写成 position + (now - startedAt)/1000，等于把进度算了两遍：播到一半进度条就满了。
    const serverTime = Number(state?.serverTime) || 0;
    let now = Date.now();
    if (serverTime) {
      // 用「收到状态时的服务器时间 + 本地流逝」推算，不依赖本机时钟快慢
      const sinceReceived = stateReceivedAt ? Math.max(0, Date.now() - stateReceivedAt) : 0;
      now = serverTime + sinceReceived;
    }
    return Math.min(duration || Infinity, Math.max(0, (now - startedAt) / 1000));
  }

  function renderNowClock() {
    if (!state?.playback?.current) return;
    const duration = Number(state.playback.duration) || 0;
    const elapsed = playbackElapsedSeconds(state.playback);
    $("#nowElapsed").textContent = clock(elapsed);
    const pct = duration > 0 ? Math.max(0, Math.min(100, (elapsed / duration) * 100)) : 0;
    $("#nowProgress").style.width = `${pct}%`;
  }

  /* ==================== 总览 ==================== */

  function renderOverview() {
    if (!state) return;
    $("#ovRoomName").textContent = state.roomName || "—";
    const current = state.playback?.current;
    $("#ovNow").textContent = current
      ? `${current.title || ""}${current.artist ? " · " + current.artist : ""}`.slice(0, 28)
      : "空闲";

    const shutdownAt = Number(state.scheduledShutdownAt) || 0;
    $("#ovShutdown").textContent = shutdownAt
      ? `${dateTimeText(shutdownAt).slice(11)} 关闭`
      : "未设置";
    $("#ovShutdownHint").textContent = shutdownAt
      ? `还有约 ${Math.max(0, Math.round((shutdownAt - Date.now()) / 60000))} 分钟`
      : "没有定时关闭";
    $("#ovShutdownCancel").classList.toggle("hide", !shutdownAt);
    renderShutdownSeg(shutdownAt);

    const sources = adminState?.sources || [];
    const active = sources.find((item) => item.active);
    $("#ovSource").textContent = active ? active.name : (sources.length ? "未设置默认" : "未导入");

    const queue = state.queue || [];
    $("#queueCount").textContent = `${queue.length} 首`;
    $("#overviewQueue").innerHTML = queue.slice(0, 6).map((item, index) => `
      <tr>
        <td class="ip ord">${index + 1}</td>
        <td class="song"><b style="color:var(--text-1);font-weight:var(--fw-medium)">${escapeHtml(item.title || "")}</b>
          <span class="ip"> ${escapeHtml(item.artist || "")}</span></td>
        <td class="ip" data-th="来源">${escapeHtml(item.sourceName || item.sourceKey || "—")}</td>
        <td class="ip" data-th="点播人">${escapeHtml(item.requesterName || "系统")}</td>
        <td class="ip" data-th="时长">${escapeHtml(item.duration || "--:--")}</td>
      </tr>`).join("") || '<tr><td colspan="5" class="tbl-empty">队列是空的，没人点歌时主机会按自动播放规则出歌。</td></tr>';
  }

  function renderShutdownSeg(shutdownAt) {
    const buttons = $$("#shutdownSeg button");
    buttons.forEach((button) => button.classList.remove("on"));
    if (!shutdownAt) {
      buttons.find((b) => b.dataset.v === "0")?.classList.add("on");
      return;
    }
    const left = Math.round((shutdownAt - Date.now()) / 60000);
    const exact = buttons.find((b) => Number(b.dataset.v) === left);
    if (exact) exact.classList.add("on");
  }

  function renderTodo() {
    const items = [];
    const sources = adminState?.sources || [];
    if (!sources.length) {
      items.push({ title: "还没有导入音源", detail: "没有音源就无法解析播放地址", go: "source", action: "去导入" });
    }
    const broken = sources.filter((item) => item.status === "error");
    if (broken.length) {
      items.push({
        title: `${broken.length} 个音源加载失败`,
        detail: broken.map((item) => item.name).join("、").slice(0, 60),
        go: "source",
        action: "去处理",
      });
    }
    if (adminState?.sourceRuntimeError) {
      items.push({ title: "音源运行时报错", detail: String(adminState.sourceRuntimeError).slice(0, 60), go: "source", action: "去查看" });
    }
    // 只保留真正的异常：播放失败、音源加载/运行错误、没有音源。
    // 背景图没配、口令是出厂默认、队列空这类建议不再常驻打扰。
    if (state?.playback?.status === "error") {
      const title = state.playback?.current?.title;
      items.push({
        title: "当前歌曲播放失败",
        detail: title ? `《${title}》没能播放，主机通常会跳过；反复出现请检查音源` : "播放主机报告了播放错误，请检查音源",
        go: "source",
        action: "检查音源",
      });
    }

    $("#todoCount").textContent = `${items.length} 项`;
    const navBadge = $("#navTodo");
    navBadge.textContent = items.length;
    navBadge.classList.toggle("hide", !items.length);
    $("#todoList").innerHTML = items.length
      ? items.map((item) => `
        <div class="todo-item">
          <div class="t"><b>${escapeHtml(item.title)}</b><small>${escapeHtml(item.detail)}</small></div>
          <button class="btn ghost sm" type="button" data-go="${item.go}">${escapeHtml(item.action)}</button>
        </div>`).join("")
      : '<p class="todo-empty">没有需要处理的事，房间状态正常。</p>';
  }

  /* ==================== 成员 / 黑名单 ==================== */

  function renderMembers() {
    const members = state?.members || [];
    $("#memberCount").textContent = `${members.length} 人`;
    $("#memberRows").innerHTML = members.map((member) => {
      const isAdmin = String(member.clientId || "").startsWith("admin:");
      const isHost = member.nickname === "播放主机";
      return `
        <tr>
          <td><div class="who">
            <span class="av">${escapeHtml((member.nickname || "?").slice(0, 1))}</span>
            <b>${escapeHtml(member.nickname || "未命名")}</b>
            ${isAdmin ? '<span class="me">管理员</span>' : (isHost ? '<span class="me">播放主机</span>' : "")}
          </div></td>
          <td class="ip" data-th="IP">${escapeHtml(member.ip || "—")}</td>
          <td class="ip" data-th="最近活动">${timeOfDay(member.lastSeen)}</td>
          <td class="ok" data-th="状态">在线</td>
          <td class="act">${isAdmin || isHost ? "" : `<button class="btn ghost sm" type="button" data-ban-user="${escapeHtml(member.clientId)}" data-name="${escapeHtml(member.nickname || "未命名")}">拉黑</button>`}</td>
        </tr>`;
    }).join("") || '<tr><td colspan="5" class="tbl-empty">当前没有在线成员。</td></tr>';
  }

  function renderBlacklists() {
    const users = adminState?.users || [];
    const songs = adminState?.songs || [];
    $("#banUserCount").textContent = `${users.length} 个`;
    $("#banSongCount").textContent = `${songs.length} 首`;

    $("#banUserList").innerHTML = users.length
      ? users.map((item) => `
        <div class="ban-row">
          <span class="n">${escapeHtml(item.nickname || item.clientId || "未命名")}</span>
          <span class="t">${timeOfDay(item.createdAt)}</span>
          <button class="btn ghost sm" type="button" data-unban-user="${escapeHtml(item.clientId)}">恢复</button>
        </div>`).join("")
      : '<p class="todo-empty">黑名单里没有用户。</p>';

    $("#banSongList").innerHTML = songs.length
      ? songs.map((item) => `
        <div class="ban-row">
          <span class="n">${escapeHtml(item.item?.title || item.songKey)}${item.item?.artist ? " · " + escapeHtml(item.item.artist) : ""}</span>
          <span class="t">${timeOfDay(item.createdAt)}</span>
          <button class="btn ghost sm" type="button" data-unban-song="${escapeHtml(item.songKey)}">恢复</button>
        </div>`).join("")
      : '<p class="todo-empty">黑名单里没有歌曲。</p>';

    const messages = state?.messages || [];
    $("#chatSummary").textContent = `最近 ${messages.length} 条 · 图片与文件计入主机存储`;
  }

  /* ==================== 音源 ==================== */

  function renderSources() {
    const sources = adminState?.sources || [];
    $("#sourceCount").textContent = `${sources.length} 个`;
    const navBadge = $("#navSource");
    const broken = sources.filter((item) => item.status === "error").length;
    navBadge.textContent = broken;
    navBadge.classList.toggle("hide", !broken);
    const active = sources.find((item) => item.active);
    $("#sourceSummary").textContent = sources.length
      ? `已导入 ${sources.length} 个，默认「${active ? active.name : "未设置"}」。默认音源失败会自动换下一个。`
      : "还没有导入音源，在下面添加一个";

    $("#sourceList").innerHTML = sources.map((item) => {
      const statusText = item.status === "ok" ? "正常" : (item.status === "error" ? "异常" : "未测试");
      const statusClass = item.status === "ok" ? "ok" : (item.status === "error" ? "danger" : "idle");
      const detail = item.status === "error"
        ? `<small class="error">${escapeHtml(item.error || "加载失败")}</small>`
        : `<small>${item.active ? "当前默认音源" : "备用音源"}</small>`;
      return `
        <div class="src-item${item.active ? " active" : ""}">
          <span class="st ${statusClass}"><i></i>${statusText}</span>
          <div class="src-main">
            <b>${escapeHtml(item.name || "音源")}${item.active ? ' <span class="src-badge">默认</span>' : ""}</b>
            ${detail}
          </div>
          <div class="src-actions">
            <button class="btn ghost sm" type="button" data-src-test="${escapeHtml(item.id)}">测试</button>
            ${item.active ? "" : `<button class="btn ghost sm" type="button" data-src-activate="${escapeHtml(item.id)}">设为默认</button>`}
            <button class="btn danger sm" type="button" data-src-delete="${escapeHtml(item.id)}" data-name="${escapeHtml(item.name || "")}">删除</button>
          </div>
        </div>`;
    }).join("") || '<p class="todo-empty">还没有导入音源。</p>';
  }

  /* ==================== 设置填充 ==================== */

  let baselineWeights = { tx: 1, wy: 1, kw: 1, kg: 1 };

  function readWeightsFromState() {
    const weights = adminState?.autoPlay?.platformSourceWeights || {};
    return {
      tx: Number(weights.tx ?? 1),
      wy: Number(weights.wy ?? 1),
      kw: Number(weights.kw ?? 1),
      kg: Number(weights.kg ?? 1),
    };
  }

  function fillWeights(weights) {
    for (const [platform, key] of Object.entries(PLATFORM_KEYS)) {
      const ch = $(`.ch[data-ch="${platform}"]`);
      if (!ch) continue;
      const weight = Number(weights[platform] ?? 1);
      ch.querySelector(".fader").dataset.val = String(Math.round(weight * 100));
      ch.querySelector(".ch-num").value = String(weight);
      baseline[key] = String(weight);
      paintCh(ch);
    }
    recalcMix();
  }

  function fillSettings() {
    const ap = adminState?.autoPlay || {};
    $("#roomNameInput").value = state?.roomName || "";
    $("#welcomeTitleInput").value = state?.welcomeTitle || "";
    $("#welcomeSubInput").value = state?.welcomeSubtitle || "";
    baseline.roomName = $("#roomNameInput").value;
    baseline.welcomeTitle = $("#welcomeTitleInput").value;
    baseline.welcomeSubtitle = $("#welcomeSubInput").value;

    $("#setAutoPlay").checked = Boolean(state?.autoPlayEnabled);
    $("#setRepeatOne").checked = Boolean(state?.repeatOne);
    $("#setAllowSeek").checked = Boolean(adminState?.allowSeek);
    $("#setChildren").checked = Boolean(ap.childrenMode);
    const quality = state?.playbackQuality || adminState?.playbackQuality || "master";
    $$("#qualitySeg button").forEach((button) => {
      button.classList.toggle("on", button.dataset.v === quality);
    });
    $("#setDownloadEnabled").checked = state?.downloadEnabled !== false;
    $("#setDownloadDir").value = state?.downloadDir || adminState?.downloadDir || "";
    baseline.downloadDir = $("#setDownloadDir").value;
    $("#setAllowSkip").checked = state?.allowSkip !== false;
    $("#setBanEnqueue").checked = Boolean(state?.allowEnqueue === false);
    $("#setAllowRepeatOne").checked = adminState?.allowRepeatOne !== false;
    $("#setAllowRemoteVolume").checked = state?.allowRemoteVolume !== false;
    $("#setAllowPlayMode").checked = state?.allowPlayMode !== false;
    $("#setAllowUserAdmin").checked = Boolean(adminState?.allowUserAdmin);

    $("#setExcludeDj").checked = ap.excludeDjInAutoPlay !== false;
    $("#setExcludeNoisy").checked = ap.excludeNoisyInAutoPlay !== false;
    $("#setPreferChinese").checked = ap.preferChineseInAutoPlay !== false;
    $("#setNewChart").checked = ap.enableNewSongChart !== false;
    $("#setRisingChart").checked = ap.enableRisingChart !== false;

    const numeric = {
      "#foreignWeight": ["foreignLanguageWeight", ap.foreignLanguageWeight ?? 0.15],
      "#chartRefresh": ["chartRefreshIntervalMinutes", ap.chartRefreshIntervalMinutes ?? 60],
      "#chartTtl": ["chartCacheTtlMinutes", ap.chartCacheTtlMinutes ?? 60],
      "#chartLimit": ["chartFetchLimit", ap.chartFetchLimit ?? 200],
      "#recentHistory": ["recentHistorySize", ap.recentHistorySize ?? 30],
      "#historyMax": ["historyMaxSize", ap.historyMaxSize ?? 200],
      "#repeatCooldown": ["repeatCooldownMinutes", ap.repeatCooldownMinutes ?? 120],
      "#lyricsBgOpacity": ["lyricsBgOpacity", state?.lyricsBgOpacity ?? 90],
      // r72 · 沉浸歌词外观（字号 %）；r73 · 不透明度换成模糊效果开关（见下 data-live-key）；r74 · 关 = 不模糊、清晰显示；r75 · 关 = 只有当前句亮白、其余暗一档
      "#lyricsImmersiveScale": ["lyricsImmersiveScale", state?.lyricsImmersiveScale ?? 100],
      "#setAudioCache": ["audioCacheMb", adminState?.audioCache?.mb ?? 10240],
    };
    for (const [selector, [key, value]] of Object.entries(numeric)) {
      const el = $(selector);
      if (!el) continue;
      el.value = String(value);
      baseline[key] = String(value);
    }

    $("#excludeKeywords").value = (ap.autoPlayExcludeKeywords || []).join("\n");
    $("#noisyKeywords").value = (ap.autoPlayNoisyKeywords || []).join("\n");
    baseline.autoPlayExcludeKeywords = $("#excludeKeywords").value;
    baseline.autoPlayNoisyKeywords = $("#noisyKeywords").value;
    updateKeywordCounts();

    $("#lyricsBgUrl").value = state?.lyricsBgUrl || "";
    baseline.lyricsBgUrl = $("#lyricsBgUrl").value;

    const immFont = $("#lyricsImmersiveFont");
    if (immFont) {
      immFont.value = state?.lyricsImmersiveFont || "system";
      baseline.lyricsImmersiveFont = immFont.value;
    }
    // r73/r74/r75 · 歌词模糊效果：默认开（只有明确 false 才不勾；关 = 不模糊，只有当前句亮白、其余暗一档）
    const immNext = $("#setLyricsImmersiveNextBlur");
    if (immNext) immNext.checked = state?.lyricsImmersiveNextBlur !== false;

    $("#setLyricsTrans").checked = state?.lyricsTranslationEnabled !== false;
    $("#setLyricsEffects").checked = state?.lyricsEffectsEnabled !== false;
    // r79 · 自定义默认专辑封面卡片（预览 + 恢复内置按钮状态）
    renderDefaultCover();

    fillWeights(readWeightsFromState());
    renderAutoPlaySource();
    renderChartStatus();
  }

  /* 自动播放来源下拉：热门榜单 / 红心歌曲 / 各张自建歌单（列表来自 /api/admin/state） */
  function renderAutoPlaySource() {
    const select = $("#autoPlaySourceSelect");
    if (!select || document.activeElement === select) return;
    const ap = adminState?.autoPlay || {};
    const current = String(ap.autoPlaySource || "hot");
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
    const hint = $("#autoPlaySourceHint");
    if (hint) {
      hint.textContent = current === "liked"
        ? "红心歌曲：从房间曲库的红心歌曲里挑，不走榜单接口"
        : current.startsWith("list:")
          ? "自建歌单：从这张歌单里挑；歌单为空时不会自动播放"
          : "热门榜单：从热榜池里按平台权重、口味过滤与防重复规则挑选";
    }
  }

  function renderChartStatus() {
    const chart = adminState?.chart;
    const el = $("#chartStatusText");
    if (!el) return;
    if (!chart) { el.textContent = "榜单状态不可用"; return; }
    const fetched = chart.fetchedAt ? dateTimeText(chart.fetchedAt).slice(5) : "还没抓取过";
    const parts = [
      `${chart.songCount || 0} 首候选`,
      `上次抓取 ${fetched}`,
      chart.refreshing ? "正在刷新…" : "",
    ].filter(Boolean);
    el.textContent = parts.join(" · ");
    $("#historyCount").textContent = String(adminState?.recentHistoryCount ?? 0);
  }

  function updateKeywordCounts() {
    const count = (value) => String(value || "").split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean).length;
    const exclude = count($("#excludeKeywords").value);
    const noisy = count($("#noisyKeywords").value);
    $("#kwExcludeCount").textContent = `${exclude} 个`;
    $("#kwNoisyCount").textContent = `${noisy} 个`;
  }

  function renderAll() {
    renderTopStats();
    renderLive();
    renderNowClock();
    renderOverview();
    renderTodo();
    renderMembers();
    renderSources();
    renderBlacklists();
    renderChartStatus();
    renderNetease();
    renderAccount();
    renderAudioCache();
    renderPending();
    $("#railHost").textContent = location.host || "本机";
    $("#accessRange").textContent = (state?.lanUrls || [])[0] || location.origin;
  }

  /** 下一首预取缓存：占用多少 / 上限多少，以及是否正在预取。 */
  function renderAudioCache() {
    const cache = adminState?.audioCache;
    const el = $("#audioCacheUsage");
    if (!el) return;
    if (!cache) { el.textContent = "缓存状态读取中…"; return; }
    if (Number(cache.mb) <= 0) { el.textContent = "已关闭（不会预取下一首）"; return; }
    const playing = cache.prefetching ? " · 正在预取下一首" : "";
    el.textContent = `已用 ${cache.totalText || "0 B"} / 上限 ${cache.capText || ""}，共 ${cache.count || 0} 首${playing}`;
  }

  /* ==================== 账户 / 网易 ==================== */

  function renderAccount() {
    $("#accountName").textContent = account?.username || "admin";
    $("#accountUpdated").textContent = dateTimeText(account?.updatedAt);
    const isDefault = account ? Boolean(account.defaultPassword) : false;
    const stateEl = $("#defaultPwdState");
    stateEl.className = `st ${isDefault ? "warn" : "ok"}`;
    stateEl.innerHTML = isDefault
      ? `<i></i>${(account?.username || "admin") === "admin" ? "账号密码都是默认" : "密码仍是默认"}`
      : "<i></i>已修改";
    $("#safetyCount").textContent = isDefault ? "1 项待办" : "0 项";
    if (account?.username) $("#acctUsername").value = account.username;
  }

  function renderNetease() {
    const cookie = adminState?.neteaseCookie || "";
    // 普通用户管理员（allowUserAdmin）拿不到 Cookie 原文，只看「配没配」的状态
    const logged = Boolean(String(cookie).trim()) || Boolean(adminState?.neteaseConfigured);
    const canEdit = adminState?.role === "admin";
    $("#neteaseMode").textContent = logged ? "已登录" : "未登录";
    const box = $("#neteaseAccount");
    box.classList.toggle("is-logged-in", logged);
    if (logged) {
      $("#neteaseLogoutBtn").classList.remove("hide");
      box.textContent = "已保存 MUSIC_U，网易来源可提供逐字歌词";
      $("#neteaseQrBtn").textContent = "重新扫码";
    } else {
      $("#neteaseLogoutBtn").classList.add("hide");
      box.textContent = "未登录（扫码后网易来源开放逐字歌词）";
      $("#neteaseQrBtn").textContent = "扫码登录";
    }
    $("#neteaseCookie").value = canEdit ? cookie : "";
    $("#neteaseCookie").disabled = !canEdit;
    $("#neteaseCookieSave").disabled = !canEdit;
    $("#neteaseCookie").placeholder = !canEdit ? "仅管理员可查看或修改" : "MUSIC_U";
  }

  $("#neteaseCookieSave").addEventListener("click", async () => {
    const value = $("#neteaseCookie").value.trim();
    const ok = await saveSettings({ neteaseCookie: value }, value ? "已保存网易 Cookie" : "已清空网易 Cookie");
    if (ok) { adminState.neteaseCookie = value; adminState.neteaseConfigured = Boolean(value); renderNetease(); }
  });

  $("#acctSave").addEventListener("click", async () => {
    const currentPassword = $("#acctCurrentPassword").value;
    const username = $("#acctUsername").value.trim();
    const newPassword = $("#acctNewPassword").value;
    const status = $("#accountStatus");
    status.classList.remove("error");
    if (!currentPassword) { status.textContent = "请输入当前密码"; status.classList.add("error"); return; }
    if (!/^[A-Za-z0-9_.-]{3,24}$/.test(username)) {
      status.textContent = "账号需要 3–24 位字母、数字或 . _ -";
      status.classList.add("error");
      return;
    }
    if (newPassword.length < 6 || newPassword.length > 72) {
      status.textContent = "新密码需要 6–72 个字符";
      status.classList.add("error");
      return;
    }
    try {
      await api("/api/admin/account", {
        method: "PUT",
        body: JSON.stringify({ currentPassword, username, newPassword }),
      });
      account = { username, updatedAt: Date.now(), defaultPassword: false };
      $("#acctCurrentPassword").value = "";
      $("#acctNewPassword").value = "";
      status.textContent = "账户已更新，下次请用新账号密码登录";
      toast("账户已更新");
      renderAccount();
      renderTodo();
    } catch (error) {
      status.textContent = error.message;
      status.classList.add("error");
    }
  });

  /* 网易扫码 */
  let neteaseQrTimer = null;
  let neteaseQrKey = "";

  function stopNeteasePolling() {
    if (neteaseQrTimer) { clearInterval(neteaseQrTimer); neteaseQrTimer = null; }
  }

  $("#neteaseQrBtn").addEventListener("click", async () => {
    stopNeteasePolling();
    const box = $("#neteaseQrBox");
    const tip = $("#neteaseQrTip");
    box.classList.remove("hide");
    tip.textContent = "正在生成二维码…";
    try {
      const data = await api("/api/admin/netease/qr", { method: "POST" });
      neteaseQrKey = data.key || "";
      if (!neteaseQrKey) throw new Error("二维码 key 为空");
      $("#neteaseQrImg").innerHTML = "";
      if (typeof QRCode === "function") {
        new QRCode($("#neteaseQrImg"), { text: data.qrUrl, width: 180, height: 180, correctLevel: QRCode.CorrectLevel.M });
      } else {
        throw new Error("二维码组件未加载");
      }
      tip.textContent = "打开网易云音乐 App 扫一扫";
      neteaseQrTimer = setInterval(async () => {
        try {
          const result = await api(`/api/admin/netease/qr/check?key=${encodeURIComponent(neteaseQrKey)}`);
          if (result.code === 803) {
            stopNeteasePolling();
            box.classList.add("hide");
            // 服务端已经把 MUSIC_U 写进设置，重新拉一次才能显示真实 Cookie
            try {
              adminState = await api("/api/admin/state");
            } catch {
              adminState.neteaseCookie = result.musicU || "MUSIC_U";
            }
            renderNetease();
            toast("网易云登录成功");
          } else if (result.code === 802) {
            tip.textContent = "已扫码，请在手机上确认";
          } else if (result.code === 800) {
            stopNeteasePolling();
            tip.textContent = "二维码已过期，请重新点击「扫码登录」";
          }
        } catch (error) {
          tip.textContent = `查询失败：${error.message}`;
        }
      }, 2000);
    } catch (error) {
      tip.textContent = `生成二维码失败：${error.message}`;
    }
  });

  $("#neteaseLogoutBtn").addEventListener("click", async () => {
    const ok = await askConfirm("退出网易云账号？", "退出后网易来源不再提供逐字歌词，已缓存的歌词会失效。", "退出登录");
    if (!ok) return;
    try {
      await api("/api/admin/netease/account", { method: "DELETE" });
      adminState.neteaseCookie = "";
      adminState.neteaseConfigured = false;
      renderNetease();
      toast("已退出网易云账号");
    } catch (error) {
      toast(error.message, true);
    }
  });

  /* ==================== 即时设置 ==================== */

  async function saveSettings(payload, message) {
    try {
      await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
      stampSync();
      if (message) toast(message);
      return true;
    } catch (error) {
      toast(error.message, true);
      return false;
    }
  }

  // 开关：即时生效，失败回滚勾选状态
  $$("[data-live-key]").forEach((el) => {
    if (el.tagName !== "INPUT") return;
    const key = el.dataset.liveKey;
    el.addEventListener("change", async () => {
      const wanted = el.checked;
      const ok = await saveSettings({ [key]: wanted }, wanted ? "已开启" : "已关闭");
      if (!ok) { el.checked = !wanted; return; }
      if (key === "childrenMode" && adminState?.autoPlay) adminState.autoPlay.childrenMode = wanted;
      if (key === "autoPlayEnabled" && state) state.autoPlayEnabled = wanted;
      if (key === "banEnqueue" && state) state.allowEnqueue = !wanted;
      if (key === "allowSkip" && state) state.allowSkip = wanted;
      if (key === "repeatOne" && state) state.repeatOne = wanted;
      if (key === "allowRepeatOne" && adminState) adminState.allowRepeatOne = wanted;
      if (key === "allowRemoteVolume" && state) state.allowRemoteVolume = wanted;
      if (key === "allowPlayMode" && state) state.allowPlayMode = wanted;
      if (key === "allowSeek" && adminState) adminState.allowSeek = wanted;
      if (key === "lyricsTranslationEnabled" && state) state.lyricsTranslationEnabled = wanted;
      if (key === "lyricsEffectsEnabled" && state) state.lyricsEffectsEnabled = wanted;
      if (key === "lyricsImmersiveNextBlur" && state) state.lyricsImmersiveNextBlur = wanted;
      renderTodo();
      renderTopStats();
    });
  });

  // 自动播放来源：切歌来源后立即保存，失败回滚选项
  const autoPlaySourceSelect = $("#autoPlaySourceSelect");
  if (autoPlaySourceSelect) {
    autoPlaySourceSelect.addEventListener("change", async () => {
      const value = autoPlaySourceSelect.value;
      const previous = adminState?.autoPlay?.autoPlaySource || "hot";
      if (value === previous) return;
      autoPlaySourceSelect.disabled = true;
      const ok = await saveSettings(
        { autoPlaySource: value },
        value === "liked" ? "自动播放来源：红心歌曲" : value.startsWith("list:") ? "自动播放来源：自建歌单" : "自动播放来源：热门榜单",
      );
      autoPlaySourceSelect.disabled = false;
      if (!ok) {
        autoPlaySourceSelect.value = previous;
        return;
      }
      if (adminState?.autoPlay) adminState.autoPlay.autoPlaySource = value;
      renderAutoPlaySource();
    });
  }

  // 歌词行数：分段按钮即时生效
  $("#lyricsLinesSeg").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-v]");
    if (!button) return;
    const lines = Number(button.dataset.v);
    const ok = await saveSettings({ lyricsLineCount: lines }, `TV 歌词改为 ${lines} 行`);
    if (!ok) return;
    $$("#lyricsLinesSeg button").forEach((item) => item.classList.toggle("on", item === button));
    if (state) state.lyricsLineCount = lines;
  });

  // 音质档位：分段按钮即时生效
  $("#qualitySeg").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-v]");
    if (!button) return;
    const quality = button.dataset.v;
    const ok = await saveSettings({ playbackQuality: quality }, `音质已设为 ${QUALITY_TEXT[quality] || quality}`);
    if (!ok) return;
    $$("#qualitySeg button").forEach((item) => item.classList.toggle("on", item === button));
    if (state) state.playbackQuality = quality;
    if (adminState) adminState.playbackQuality = quality;
  });

  /* ==================== 定时关闭 ==================== */

  async function setShutdown(minutes) {
    if (minutes <= 0) {
      const ok = await askConfirm("取消定时关闭？", "取消后不会自动停止播放和退出服务。", "取消定时");
      if (!ok) return;
      try {
        await api("/api/admin/shutdown-schedule", { method: "DELETE" });
        if (state) state.scheduledShutdownAt = 0;
        renderOverview();
        toast("已取消定时关闭");
      } catch (error) { toast(error.message, true); }
      return;
    }
    const ok = await askConfirm(
      `${minutes} 分钟后自动关闭？`,
      `到点后播放主机停止播放并退出服务，${minutes} 分钟内可以随时取消。`,
      "设置",
    );
    if (!ok) return;
    try {
      const data = await api("/api/admin/shutdown-schedule", { method: "PUT", body: JSON.stringify({ minutes }) });
      if (state) state.scheduledShutdownAt = data.scheduledShutdownAt;
      renderOverview();
      renderTopStats();
      toast(`已设置 ${minutes} 分钟后关闭`);
    } catch (error) { toast(error.message, true); }
  }

  $("#shutdownSeg").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-v]");
    if (!button) return;
    setShutdown(Number(button.dataset.v));
  });

  $("#shutdownCustomBtn").addEventListener("click", () => {
    const value = Number($("#shutdownCustom").value);
    if (!Number.isFinite(value) || value < 1 || value > 10080) {
      toast("自定义分钟需要 1–10080", true);
      return;
    }
    setShutdown(value);
  });

  $("#ovShutdownCancel").addEventListener("click", () => setShutdown(0));

  /* ==================== 推子 ==================== */

  function chOf(platform) {
    return $(`.ch[data-ch="${platform}"]`);
  }

  function paintCh(ch) {
    const fader = ch.querySelector(".fader");
    let weight = Number(fader.dataset.val) / 100;
    if (!Number.isFinite(weight)) weight = 0;
    const pct = Math.max(0, Math.min(1, weight / FADER_MAX)) * 100;
    ch.querySelector(".fader-fill").style.height = `${pct}%`;
    ch.querySelector(".fader-thumb").style.bottom = `calc(${pct}% - 7px)`;
    const input = ch.querySelector(".ch-num");
    if (document.activeElement !== input) input.value = weight.toFixed(1);
  }

  // 最近动过的平台：底部提示跟着它显示占比，而不是永远写死网易云
  let lastMixPlatform = "";

  function recalcMix() {
    const channels = $$("#mixRows .ch");
    const values = channels.map((ch) => Number(ch.querySelector(".fader").dataset.val) / 100);
    const total = values.reduce((sum, value) => sum + value, 0);
    channels.forEach((ch, index) => {
      ch.querySelector(".cp").textContent = `${total ? Math.round((values[index] / total) * 100) : 0}%`;
    });
    $("#mixTotal").textContent = total.toFixed(1);
    $("#mixLive").textContent = values.filter((value) => value > 0).length;
    if (!total) {
      $("#mixHint").textContent = "全部为 0 时不会自动出歌";
      return;
    }
    const platforms = channels.map((ch) => ch.dataset.ch);
    // 没动过推子时显示占比最大的平台；动过之后一直跟着最后调整的那个
    let target = platforms.includes(lastMixPlatform) ? lastMixPlatform : "";
    if (!target) {
      let maxIndex = 0;
      values.forEach((value, index) => { if (value > values[maxIndex]) maxIndex = index; });
      target = platforms[maxIndex];
    }
    const percent = Math.round((values[platforms.indexOf(target)] / total) * 100);
    $("#mixHint").textContent = `${PLATFORM_NAMES[target] || String(target).toUpperCase()}约占 ${percent}%`;
  }

  function setPlatformWeight(platform, weight, { markPending = true } = {}) {
    const ch = chOf(platform);
    if (!ch) return;
    const clamped = Math.max(0, Math.min(10, Number(weight) || 0));
    ch.querySelector(".fader").dataset.val = String(Math.round(clamped * 100));
    ch.querySelector(".ch-num").value = String(clamped);
    paintCh(ch);
    if (markPending) lastMixPlatform = platform;
    recalcMix();
    if (markPending) {
      ch.classList.add("pending");
      addPending(ch.querySelector(".ch-num"), { kind: "weights" });
    }
  }

  $$("#mixRows .ch").forEach((ch) => {
    const fader = ch.querySelector(".fader");
    const track = ch.querySelector(".fader-track");
    const platform = ch.dataset.ch;
    let dragging = false;

    const applyPointer = (event) => {
      const rect = track.getBoundingClientRect();
      if (!rect.height) return;                    // 面板未显示时不计算，避免写进 NaN
      const fromBottom = Math.max(0, Math.min(rect.height, rect.bottom - event.clientY));
      const weight = Math.round((fromBottom / rect.height) * FADER_MAX * 10) / 10;
      fader.dataset.val = String(Math.round(weight * 100));
      ch.querySelector(".ch-num").value = String(weight);
      paintCh(ch);
      lastMixPlatform = platform;
      recalcMix();
      ch.classList.add("pending");
      addPending(ch.querySelector(".ch-num"), { kind: "weights" });
    };

    fader.addEventListener("pointerdown", (event) => {
      dragging = true;
      try { fader.setPointerCapture(event.pointerId); } catch { /* 忽略 */ }
      applyPointer(event);
    });
    fader.addEventListener("pointermove", (event) => { if (dragging) applyPointer(event); });
    const stop = (event) => {
      if (!dragging) return;
      dragging = false;
      try { fader.releasePointerCapture(event.pointerId); } catch { /* 忽略 */ }
    };
    fader.addEventListener("pointerup", stop);
    fader.addEventListener("pointercancel", () => { dragging = false; });

    const numberInput = ch.querySelector(".ch-num");
    numberInput.addEventListener("input", () => {
      const value = Math.max(0, Math.min(10, Number(numberInput.value) || 0));
      fader.dataset.val = String(Math.round(value * 100));
      paintCh(ch);
      lastMixPlatform = platform;
      recalcMix();
      ch.classList.add("pending");
      addPending(numberInput, { kind: "weights" });
    });
    numberInput.addEventListener("blur", () => {
      numberInput.value = String(Number(fader.dataset.val) / 100);
    });

    // 键盘也能调：上下箭头
    fader.tabIndex = 0;
    fader.setAttribute("role", "slider");
    fader.setAttribute("aria-label", `${ch.querySelector(".cn").textContent}权重`);
    fader.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const current = Number(fader.dataset.val) / 100;
      const next = current + (event.key === "ArrowUp" ? 0.1 : -0.1);
      setPlatformWeight(platform, next);
    });
  });

  function renderWeightsFromState() {
    fillWeights(readWeightsFromState());
  }

  /* ==================== 待应用 ==================== */

  function hasPending() { return pending.size > 0; }

  function addPending(el, { kind = "value" } = {}) {
    const key = el.dataset.pend;
    if (!key) return;
    const raw = el.type === "checkbox" ? (el.checked ? "on" : "off") : el.value;
    const label = el.dataset.label || key;
    if (!pending.has(key)) {
      pending.set(key, {
        key,
        kind,
        label,
        from: formatValue(baseline[key] ?? "", key),
        to: "",
        raw,
        el,
      });
    }
    const item = pending.get(key);
    item.raw = raw;
    item.to = formatValue(raw, key);
    const row = el.closest(".row");
    if (row) row.classList.add("changed");
    renderPending();
  }

  function formatValue(value, key) {
    if (key === "lyricsImmersiveFont") {
      const names = { system: "跟随界面", yahei: "微软雅黑", dengxian: "等线", simhei: "黑体", simsun: "宋体", kaiti: "楷体" };
      return names[String(value)] || String(value || "空");
    }
    if (key === "autoPlayExcludeKeywords" || key === "autoPlayNoisyKeywords") {
      const count = String(value || "").split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean).length;
      return `${count} 个关键词`;
    }
    const text = String(value == null ? "" : value).replace(/\s+/g, " ").trim();
    if (!text) return "空";
    return text.length > 22 ? `${text.slice(0, 22)}…` : text;
  }

  function removePending(key) {
    const item = pending.get(key);
    if (!item) return;
    pending.delete(key);
    const row = item.el?.closest(".row");
    if (row) row.classList.remove("changed");
    if (item.kind === "weights") item.el?.closest(".ch")?.classList.remove("pending");
    renderPending();
  }

  function undoPending(key) {
    const item = pending.get(key);
    if (!item) return;
    // 回到打开页面时的基线值
    if (item.kind === "weights") {
      const platform = Object.keys(PLATFORM_KEYS).find((p) => PLATFORM_KEYS[p] === key);
      if (platform) setPlatformWeight(platform, Number(baseline[key] ?? 1), { markPending: false });
      item.el?.closest(".ch")?.classList.remove("pending");
    } else if (item.el) {
      item.el.value = baseline[key] ?? "";
      if (key === "autoPlayExcludeKeywords" || key === "autoPlayNoisyKeywords") updateKeywordCounts();
    }
    pending.delete(key);
    const row = item.el?.closest(".row");
    if (row) row.classList.remove("changed");
    renderPending();
    toast(`已撤回：${item.label}`);
  }

  function discardPending() {
    if (!hasPending()) return;
    for (const key of [...pending.keys()]) {
      const item = pending.get(key);
      if (item.kind === "weights") {
        const platform = Object.keys(PLATFORM_KEYS).find((p) => PLATFORM_KEYS[p] === key);
        if (platform) setPlatformWeight(platform, Number(baseline[key] ?? 1), { markPending: false });
        item.el?.closest(".ch")?.classList.remove("pending");
      } else if (item.el) {
        item.el.value = baseline[key] ?? "";
      }
      const row = item.el?.closest(".row");
      if (row) row.classList.remove("changed");
    }
    pending.clear();
    updateKeywordCounts();
    renderPending();
    toast("已放弃全部改动");
  }

  function readCurrentWeights() {
    const weights = {};
    for (const [platform, key] of Object.entries(PLATFORM_KEYS)) {
      weights[platform] = Number(baseline[key] ?? 1);
    }
    for (const [platform, key] of Object.entries(PLATFORM_KEYS)) {
      if (pending.has(key)) weights[platform] = Number($(`.ch[data-ch="${platform}"] .ch-num`).value) || 0;
    }
    return weights;
  }

  async function applyPending() {
    if (!hasPending()) { toast("没有需要应用的改动"); return; }
    const payload = {};
    let weightsChanged = false;
    let keywordsTouched = false;

    for (const item of pending.values()) {
      if (item.kind === "weights") { weightsChanged = true; continue; }
      if (item.key === "autoPlayExcludeKeywords" || item.key === "autoPlayNoisyKeywords") {
        const list = String(item.raw || "").split(/[\n,，]+/).map((s) => s.trim()).filter(Boolean);
        if (!list.length) { toast("关键词不能为空，至少保留一个", true); return; }
        payload[item.key] = list;
        keywordsTouched = true;
        continue;
      }
      if (item.el?.type === "number") {
        const value = Number(item.raw);
        if (!Number.isFinite(value)) { toast(`${item.label} 需要填数字`, true); return; }
        payload[item.key] = value;
      } else {
        payload[item.key] = String(item.raw ?? "").trim();
      }
    }

    if (payload.roomName != null && (payload.roomName.length < 2 || payload.roomName.length > 30)) {
      toast("房间名称需要 2–30 个字符", true);
      return;
    }
    if (weightsChanged) {
      const weights = readCurrentWeights();
      if (Object.values(weights).every((value) => value <= 0)) {
        toast("四个平台权重不能全部为 0", true);
        return;
      }
      payload.platformSourceWeights = weights;
    }

    const count = pending.size;
    try {
      await api("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
      // 用服务端返回值校准（服务端会做区间钳制）
      const fresh = await api("/api/admin/state");
      adminState = fresh;
      // 必须带登录态读：/api/state 对匿名请求只给公开成员 ID 和空聊天，
      // 用它覆盖 state 会让管理员标记消失、成员「拉黑」带上无效 ID 而 404
      const stateResponse = await fetchState();
      if (!stateResponse.ok) throw new Error(`读取房间状态失败 (${stateResponse.status})`);
      state = await stateResponse.json();
      stateReceivedAt = Date.now();
      pending.clear();
      $$(".row.changed").forEach((row) => row.classList.remove("changed"));
      $$(".ch.pending").forEach((ch) => ch.classList.remove("pending"));
      fillSettings();
      renderAll();
      stampSync();
      toast(`已应用 ${count} 处改动`);
    } catch (error) {
      toast(error.message, true);
    }
  }

  function renderPending() {
    const bar = $("#pendingBar");
    const count = pending.size;
    bar.classList.toggle("idle", count === 0);
    if (!count) bar.classList.remove("open");
    $("#pbToggle").classList.toggle("hide", count === 0);
    $("#pbApply").classList.toggle("hide", count === 0);
    $("#pbDiscard").classList.toggle("hide", count === 0);
    $("#pbTitle").innerHTML = count
      ? `${count} 处改动待应用<small id="pbSub">这些项还没写回主机，房间状态暂时不变</small>`
      : '全部改动已应用<small id="pbSub">标着「应用后生效」的项会先攒在这里，确认无误再一次性写回</small>';

    $("#pbList").innerHTML = [...pending.values()].map((item) => `
      <div class="chg">
        <span class="who">${escapeHtml(item.label)}</span>
        <span class="line">
          <span class="diff"><span class="from">${escapeHtml(item.from)}</span><span>→</span><span class="to">${escapeHtml(item.to)}</span></span>
          <button class="undo" type="button" data-undo="${escapeHtml(item.key)}">撤回</button>
        </span>
      </div>`).join("");
  }

  $("#pbToggle").addEventListener("click", () => {
    const bar = $("#pendingBar");
    bar.classList.toggle("open");
    $("#pbToggle").textContent = bar.classList.contains("open") ? "收起" : "查看";
  });
  $("#pbApply").addEventListener("click", () => applyPending());
  $("#pbDiscard").addEventListener("click", () => discardPending());
  $("#pbList").addEventListener("click", (event) => {
    const button = event.target.closest("[data-undo]");
    if (button) undoPending(button.dataset.undo);
  });

  // 待应用控件绑定
  $$("[data-pend]").forEach((el) => {
    if (el.classList.contains("ch-num")) return;   // 推子数字框在推子逻辑里绑定
    const isText = el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && el.type !== "checkbox");
    el.addEventListener(isText ? "input" : "change", () => {
      addPending(el);
      if (el === $("#excludeKeywords") || el === $("#noisyKeywords")) updateKeywordCounts();
    });
  });

  // 面板里的「保存 / 应用」按钮统一走待应用
  $$("[data-apply]").forEach((button) => button.addEventListener("click", () => applyPending()));

  $("#resetKeywords").addEventListener("click", () => {
    const defaults = adminState?.autoPlayDefaults;
    if (!defaults) { toast("默认关键词不可用", true); return; }
    $("#excludeKeywords").value = (defaults.excludeKeywords || []).join("\n");
    $("#noisyKeywords").value = (defaults.noisyKeywords || []).join("\n");
    updateKeywordCounts();
    addPending($("#excludeKeywords"));
    addPending($("#noisyKeywords"));
    toast("已填入默认关键词，点「应用更改」生效");
  });

  /* ==================== 音源操作 ==================== */

  $("#sourceList").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-src-test], button[data-src-activate], button[data-src-delete]");
    if (!button) return;
    const id = button.dataset.srcTest || button.dataset.srcActivate || button.dataset.srcDelete;
    const action = button.dataset.srcTest ? "test" : (button.dataset.srcActivate ? "activate" : "delete");
    const label = button.textContent;
    button.disabled = true;
    try {
      if (action === "test") {
        button.textContent = "测试中…";
        const data = await api(`/api/admin/sources/${encodeURIComponent(id)}/test`, { method: "POST", body: "{}" });
        const platforms = Array.isArray(data.platforms) && data.platforms.length ? `（${data.platforms.join(" / ")}）` : "";
        toast(data.ok ? `「${data.name}」可用${platforms}` : `「${data.name}」不可用：${data.error || "未知错误"}`, !data.ok);
      } else if (action === "activate") {
        await api(`/api/admin/sources/${encodeURIComponent(id)}/activate`, { method: "POST", body: "{}" });
        toast("已设为默认音源");
      } else {
        const ok = await askConfirm(
          `删除「${button.dataset.name || "这个音源"}」？`,
          "删除后当前播放不受影响，但如果它是最后一个音源，之后就解析不了新歌了。",
          "删除",
        );
        if (!ok) return;
        await api(`/api/admin/sources/${encodeURIComponent(id)}`, { method: "DELETE" });
        toast("已删除音源");
      }
      await refreshAdminState();
      renderOverview();
    } catch (error) {
      toast(error.message, true);
    } finally {
      button.disabled = false;
      button.textContent = label;
    }
  });

  $("#sourceUploadBtn").addEventListener("click", () => $("#sourceFile").click());

  $("#sourceFile").addEventListener("change", async (event) => {
    const files = [...(event.target.files || [])];
    event.target.value = "";
    if (!files.length) return;
    let added = 0;
    const failed = [];
    for (const file of files) {
      try {
        const code = await file.text();
        if (code.length < 20 || !/globalThis\.lx|EVENT_NAMES|lx\.on/.test(code)) {
          throw new Error(`${file.name}：不是可识别的 LX 音源`);
        }
        // @name 后面到行尾/注释星号/@ 之前都算名字，避免把同一行的 @version 一起吞进去
        const name = code.match(/@name\s+([^\r\n*@]+)/)?.[1]?.trim() || file.name.replace(/\.js$/i, "");
        $("#sourceStatus").textContent = `正在导入「${name}」…`;
        await api("/api/admin/sources", { method: "POST", body: JSON.stringify({ code, name, activate: true }) });
        added += 1;
      } catch (error) {
        failed.push(error.message);
      }
    }
    $("#sourceStatus").textContent = added
      ? `已导入 ${added} 个音源${failed.length ? `，失败 ${failed.length} 个` : ""}`
      : (failed.join("；") || "导入失败");
    toast(added ? `已导入 ${added} 个音源` : (failed[0] || "导入失败"), !added);
    if (added) { await refreshAdminState(); renderOverview(); }
  });

  $("#sourceSave").addEventListener("click", async () => {
    const code = $("#sourceCode").value.trim();
    const name = $("#sourceName").value.trim() || "自定义音源";
    if (code.length < 20) { $("#sourceStatus").textContent = "请粘贴完整的 LX 音源脚本"; return; }
    try {
      const data = await api("/api/admin/sources", { method: "POST", body: JSON.stringify({ code, name, activate: true }) });
      $("#sourceStatus").textContent = `已加入音源库并设为默认：${data.name || name}`;
      $("#sourceCode").value = "";
      $("#sourceName").value = "";
      toast("已加入音源库");
      await refreshAdminState();
      renderOverview();
    } catch (error) {
      $("#sourceStatus").textContent = error.message;
    }
  });

  /* ==================== 成员 / 黑名单操作 ==================== */

  document.addEventListener("click", async (event) => {
    const banUser = event.target.closest("[data-ban-user]");
    if (banUser) {
      const clientId = banUser.dataset.banUser;
      const name = banUser.dataset.name;
      const ok = await askConfirm(`拉黑「${name}」？`, "该设备会被移出房间并加入黑名单，无法再加入，直到在黑名单里恢复。它在队列里的点播会被移除。", "拉黑并移出");
      if (!ok) return;
      try {
        await api("/api/admin/ban-user", { method: "POST", body: JSON.stringify({ clientId }) });
        toast(`已拉黑「${name}」`);
        await refreshAdminState();
      } catch (error) { toast(error.message, true); }
      return;
    }

    const unbanUser = event.target.closest("[data-unban-user]");
    if (unbanUser) {
      try {
        await api(`/api/admin/ban-user/${encodeURIComponent(unbanUser.dataset.unbanUser)}`, { method: "DELETE" });
        toast("已恢复该用户");
        await refreshAdminState();
      } catch (error) { toast(error.message, true); }
      return;
    }

    const unbanSong = event.target.closest("[data-unban-song]");
    if (unbanSong) {
      try {
        await api(`/api/admin/ban-song/${encodeURIComponent(unbanSong.dataset.unbanSong)}`, { method: "DELETE" });
        toast("已恢复该歌曲");
        await refreshAdminState();
      } catch (error) { toast(error.message, true); }
    }
  });

  /* ==================== 远程播放控制（控制室 → 主机） ==================== */

  $("#nowReplayBtn").addEventListener("click", async () => {
    if (!adminToken) return toast("请先登录控制室", true);
    const current = state?.playback?.current;
    if (!current) return toast("当前没有正在播放的歌曲", true);
    try {
      await api("/api/playback/replay", { method: "POST", body: "{}" });
      toast(`已让主机重播《${current.title || "当前歌曲"}》`);
    } catch (error) { toast(error.message, true); }
  });

  $("#nowSkipBtn").addEventListener("click", async () => {
    if (!adminToken) return toast("请先登录控制室", true);
    if (!state?.playback?.current) return toast("当前没有正在播放的歌曲", true);
    try {
      await api("/api/playback/skip", { method: "POST", body: "{}" });
      toast("已让主机切到下一首");
    } catch (error) { toast(error.message, true); }
  });

  $("#nowModeBtn").addEventListener("click", async () => {
    if (!adminToken) return toast("请先登录控制室", true);
    const next = nextPlayMode();
    try {
      const data = await api("/api/playback/mode", { method: "POST", body: JSON.stringify({ mode: next }) });
      if (state) state.playMode = data.playMode || next;
      renderLive();
      toast(`播放模式：${ADMIN_PLAY_MODES[state?.playMode] || next}`);
    } catch (error) { toast(error.message, true); }
  });

  $("#nowBanBtn").addEventListener("click", async () => {
    if (!adminToken) return toast("请先登录控制室", true);
    const current = state?.playback?.current;
    if (!current) return toast("当前没有正在播放的歌曲", true);
    const ok = await askConfirm(
      `拉黑《${current.title || "当前歌曲"}》？`,
      "拉黑后会立即切到下一首，队列里这首歌也会被移除，之后不能再被点播。",
      "拉黑并切歌",
    );
    if (!ok) return;
    try {
      await api("/api/admin/ban-song", { method: "POST", body: JSON.stringify({ item: current }) });
      toast("已拉黑当前歌曲并切歌");
      refreshAdminState().catch(() => {});
    } catch (error) { toast(error.message, true); }
  });

  /* ==================== 清空队列 / 聊天 ==================== */

  $("#clearQueueBtn").addEventListener("click", async () => {
    const count = (state?.queue || []).length;
    if (!count) { toast("队列已经是空的"); return; }
    const ok = await askConfirm("清空点歌队列？", `待播的 ${count} 首会全部移除，正在播放的不受影响，聊天记录保留。`, `清空 ${count} 首`);
    if (!ok) return;
    try {
      await api("/api/admin/queue", { method: "DELETE" });
      toast(`已清空 ${count} 首待播`);
    } catch (error) { toast(error.message, true); }
  });

  $("#clearAudioCacheBtn").addEventListener("click", async () => {
    const cache = adminState?.audioCache;
    if (!cache || !Number(cache.count)) { toast("缓存已经是空的"); return; }
    const ok = await askConfirm("清空音频缓存？", `已缓存的 ${cache.count} 首（约 ${cache.totalText}）会被删除，下一首会重新预取。正在播放的不受影响。`, "清空缓存");
    if (!ok) return;
    try {
      await api("/api/admin/settings", { method: "PUT", body: JSON.stringify({ clearAudioCache: true }) });
      adminState = await api("/api/admin/state");
      renderAudioCache();
      toast("音频缓存已清空");
    } catch (error) { toast(error.message, true); }
  });

  $("#chatClearBtn").addEventListener("click", async () => {
    const count = (state?.messages || []).length;
    if (!count) { toast("没有聊天记录"); return; }
    const ok = await askConfirm("清空全部聊天？", `最近 ${count} 条聊天与其中的图片、文件会一起删除，无法恢复。`, "清空聊天");
    if (!ok) return;
    try {
      const data = await api("/api/admin/chat", { method: "DELETE" });
      toast(`已清空 ${data.cleared ?? count} 条聊天`);
    } catch (error) { toast(error.message, true); }
  });

  $("#chatExportBtn").addEventListener("click", () => {
    const messages = state?.messages || [];
    if (!messages.length) { toast("没有聊天记录可导出", true); return; }
    const lines = messages.map((msg) => {
      const time = dateTimeText(msg.createdAt);
      const who = msg.nickname || "用户";
      const body = msg.recalled ? "（已撤回）" : (msg.body || "");
      const file = msg.attachmentName ? `［附件：${msg.attachmentName}］` : "";
      return `[${time}] ${who}: ${body}${file}`;
    });
    const blob = new Blob([`一起听 · 聊天记录\n导出时间：${dateTimeText(Date.now())}\n共 ${messages.length} 条\n\n${lines.join("\n")}\n`], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const stamp = new Date();
    link.href = url;
    link.download = `一起听-聊天记录-${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}-${String(stamp.getHours()).padStart(2, "0")}${String(stamp.getMinutes()).padStart(2, "0")}.txt`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    toast(`已导出 ${messages.length} 条聊天`);
  });

  /* ==================== r79 · 自定义默认专辑封面 ====================
     控制台上传一张图，歌曲没有封面（或封面加载失败）时各端显示它。
     POST /api/admin/default-cover（原始二进制 + x-file-name 头，服务端按魔数校验）；
     DELETE 恢复内置默认封面。上传/删除后服务端 broadcast，/api/state.defaultCoverUrl 跟着变。 */

  let defaultCoverBusy = false;

  function defaultCoverUrl() {
    return String(adminState?.defaultCoverUrl || state?.defaultCoverUrl || "");
  }

  function renderDefaultCover() {
    const preview = $("#defaultCoverPreview");
    const remove = $("#btnDefaultCoverRemove");
    if (!preview) return;
    const url = defaultCoverUrl();
    preview.classList.toggle("has-image", Boolean(url));
    preview.innerHTML = url
      ? `<img src="${escapeHtml(url)}" alt="当前默认专辑封面">`
      : "<span>未设置 · 用内置默认封面</span>";
    if (remove) remove.disabled = !url || defaultCoverBusy;
    const pick = $("#btnDefaultCoverPick");
    if (pick) {
      pick.disabled = defaultCoverBusy;
      pick.textContent = defaultCoverBusy ? "上传中…" : "选择图片…";
    }
  }

  async function uploadDefaultCover(file) {
    if (!file || defaultCoverBusy) return;
    const name = String(file.name || "");
    if (!/\.(png|jpe?g|webp|gif)$/i.test(name)) {
      toast("只支持 PNG / JPG / WebP / GIF 图片", true);
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      toast("图片最大 10MB", true);
      return;
    }
    defaultCoverBusy = true;
    renderDefaultCover();
    try {
      const data = await api("/api/admin/default-cover", {
        method: "POST",
        headers: {
          "content-type": file.type || "application/octet-stream",
          "x-file-name": encodeURIComponent(name),
        },
        body: file,
      });
      if (adminState) adminState.defaultCoverUrl = data.defaultCoverUrl || "";
      if (state) state.defaultCoverUrl = data.defaultCoverUrl || "";
      toast("已保存默认专辑封面，没有封面的歌曲会显示这张图");
      try { await refreshAdminState(); } catch {}
    } catch (error) {
      toast(error.message || "上传失败", true);
    } finally {
      defaultCoverBusy = false;
      renderDefaultCover();
    }
  }

  $("#btnDefaultCoverPick")?.addEventListener("click", () => {
    if (defaultCoverBusy) return;
    $("#defaultCoverFile")?.click();
  });

  $("#defaultCoverFile")?.addEventListener("change", async (event) => {
    const file = event.target.files && event.target.files[0];
    event.target.value = "";
    await uploadDefaultCover(file);
  });

  $("#btnDefaultCoverRemove")?.addEventListener("click", async () => {
    if (defaultCoverBusy) return;
    const ok = await askConfirm("恢复内置默认封面？", "已上传的默认专辑封面会被删除，没有封面的歌曲将改回显示内置的默认封面图。", "恢复内置");
    if (!ok) return;
    defaultCoverBusy = true;
    renderDefaultCover();
    try {
      await api("/api/admin/default-cover", { method: "DELETE" });
      if (adminState) adminState.defaultCoverUrl = "";
      if (state) state.defaultCoverUrl = "";
      toast("已恢复内置默认封面");
      try { await refreshAdminState(); } catch {}
    } catch (error) {
      toast(error.message || "操作失败", true);
    } finally {
      defaultCoverBusy = false;
      renderDefaultCover();
    }
  });

  /* ==================== 导航 ==================== */

  const META = {
    overview: ["OVERVIEW", "总览", "房间正在发生什么，一屏看完"],
    room: ["ROOM", "房间设置", "名称、欢迎语与定时关闭"],
    playback: ["PLAYBACK & ACCESS", "播放与权限", "主机怎么播，来客能做什么"],
    autoplay: ["AUTO PLAY", "自动播放", "没人点歌时放什么、按什么比例出歌"],
    lyrics: ["LYRICS & TV", "歌词与 TV", "大屏显示、背景与网易账号"],
    source: ["MUSIC SOURCE", "音源库", "多音源管理与自动换源"],
    people: ["PEOPLE & CHAT", "成员与聊天", "成员、黑名单与聊天清理"],
    account: ["ACCOUNT", "账户与安全", "管理员账号、口令与访问范围"],
  };

  function showPanel(panel) {
    if (!META[panel]) return;
    $$(".nav").forEach((button) => button.classList.toggle("on", button.dataset.p === panel));
    $$(".panel").forEach((section) => section.classList.toggle("on", section.dataset.body === panel));
    $("#kicker").textContent = META[panel][0];
    $("#pageTitle").textContent = META[panel][1];
    $("#pageSub").textContent = META[panel][2];
    if (panel === "autoplay") recalcMix();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  $$(".nav").forEach((button) => button.addEventListener("click", () => showPanel(button.dataset.p)));

  document.addEventListener("click", (event) => {
    const go = event.target.closest("[data-go]");
    if (go) showPanel(go.dataset.go);
  });

  /* ==================== 启动 ==================== */

  async function boot() {
    initTheme();
    clockTimer = setInterval(renderNowClock, 1000);
    updateAuthUI();
    // 没登录就先弹窗，公开的房间数据在弹窗后面加载，避免「先看到界面再弹窗」的闪烁
    if (!adminToken) showLoginModal();
    // 先把房间的公开状态铺上（在线、队列、正在播放），控制室一打开就能看，
    // 只有管理相关的数据要登录后才加载。
    await loadPublicState();
    connectEvents();
    if (!adminToken) return;
    try {
      await api("/api/admin/state");
      await loadAll();
      startRefreshTimer();
    } catch {
      showLoginModal("登录已失效，请重新登录");
    }
  }

  boot();
})();
