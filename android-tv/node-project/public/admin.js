const $ = (selector) => document.querySelector(selector);
const els = {
  loginView: $("#loginView"),
  appView: $("#appView"),
  adminUser: $("#adminUser"),
  adminPass: $("#adminPass"),
  loginStatus: $("#loginStatus"),
  loginSubmit: $("#loginSubmit"),
  logoutBtn: $("#logoutBtn"),
  backToPlayer: $("#backToPlayer"),
  roomTitle: $("#roomTitle"),
  onlinePill: $("#onlinePill"),
  queuePill: $("#queuePill"),
  currentPill: $("#currentPill"),
  toast: $("#toast"),
  adminRoomName: $("#adminRoomName"),
  adminRoomSave: $("#adminRoomSave"),
  adminShutdown: $("#adminShutdown"),
  adminShutdownSave: $("#adminShutdownSave"),
  roomStatus: $("#roomStatus"),
  adminAutoPlay: $("#adminAutoPlay"),
  adminAllowSkip: $("#adminAllowSkip"),
  adminRepeat: $("#adminRepeat"),
  adminChildren: $("#adminChildren"),
  adminPhonePlayPause: $("#adminPhonePlayPause"),
  adminPhoneVolume: $("#adminPhoneVolume"),
  adminPhoneSource: $("#adminPhoneSource"),
  adminCrossfade: $("#adminCrossfade"),
  adminCrossfadeSeconds: $("#adminCrossfadeSeconds"),
  adminAllowSeek: $("#adminAllowSeek"),
  adminAllowQuality: $("#adminAllowQuality"),
  adminQuality: $("#adminQuality"),
  adminClearQueue: $("#adminClearQueue"),
  playbackStatus: $("#playbackStatus"),
  adminExcludeDj: $("#adminExcludeDj"),
  adminExcludeNoisy: $("#adminExcludeNoisy"),
  adminPreferChinese: $("#adminPreferChinese"),
  adminForeignWeight: $("#adminForeignWeight"),
  adminWeightTx: $("#adminWeightTx"),
  adminWeightWy: $("#adminWeightWy"),
  adminWeightKw: $("#adminWeightKw"),
  adminWeightKg: $("#adminWeightKg"),
  adminChartRefresh: $("#adminChartRefresh"),
  adminChartTtl: $("#adminChartTtl"),
  adminChartLimit: $("#adminChartLimit"),
  adminHistorySize: $("#adminHistorySize"),
  adminRepeatCooldown: $("#adminRepeatCooldown"),
  adminExcludeKeywords: $("#adminExcludeKeywords"),
  adminNoisyKeywords: $("#adminNoisyKeywords"),
  adminSaveAutoPlay: $("#adminSaveAutoPlay"),
  autoplayStatus: $("#autoplayStatus"),
  adminLyricsTrans: $("#adminLyricsTrans"),
  adminLyricsEffects: $("#adminLyricsEffects"),
  adminLyricsLines: $("#adminLyricsLines"),
  adminLowPower: $("#adminLowPower"),
  adminLyricsBg: $("#adminLyricsBg"),
  adminLyricsBgSave: $("#adminLyricsBgSave"),
  adminLyricsBgUpload: $("#adminLyricsBgUpload"),
  adminLyricsBgFile: $("#adminLyricsBgFile"),
  adminLyricsBgOpacity: $("#adminLyricsBgOpacity"),
  adminLyricsBgOpacityValue: $("#adminLyricsBgOpacityValue"),
  lyricsStatus: $("#lyricsStatus"),
  sourceCurrent: $("#sourceCurrent"),
  adminSourceCode: $("#adminSourceCode"),
  adminSourceName: $("#adminSourceName"),
  adminSourceSave: $("#adminSourceSave"),
  adminSourceDelete: $("#adminSourceDelete"),
  sourceStatus: $("#sourceStatus"),
  acctCurrentPassword: $("#acctCurrentPassword"),
  acctUsername: $("#acctUsername"),
  acctNewPassword: $("#acctNewPassword"),
  acctSave: $("#acctSave"),
  accountStatus: $("#accountStatus"),
  confirmModal: $("#confirmModal"),
  confirmMessage: $("#confirmMessage"),
  confirmCancel: $("#confirmCancel"),
  confirmOk: $("#confirmOk"),
};

let adminToken = sessionStorage.getItem("yiqi-admin-token") || "";
let state = null;
let adminState = null;
let toastTimer = 0;

function randomId() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  return `admin-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function toast(message) {
  els.toast.textContent = message;
  els.toast.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add("hidden"), 2600);
}

let confirmResolve = null;
function askConfirm(message) {
  return new Promise((resolve) => {
    confirmResolve = resolve;
    els.confirmMessage.textContent = message;
    els.confirmModal.classList.remove("hidden");
  });
}
els.confirmCancel.addEventListener("click", () => {
  els.confirmModal.classList.add("hidden");
  if (confirmResolve) { confirmResolve(false); confirmResolve = null; }
});
els.confirmOk.addEventListener("click", () => {
  els.confirmModal.classList.add("hidden");
  if (confirmResolve) { confirmResolve(true); confirmResolve = null; }
});

async function adminApi(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (adminToken) headers.set("authorization", `Bearer ${adminToken}`);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const response = await fetch(path, { ...options, headers });
  let data = {};
  try { data = await response.json(); } catch { /* ignore */ }
  if (!response.ok) throw new Error(data.error || `请求失败 (${response.status})`);
  return data;
}

function setStatus(el, text) {
  if (el) el.textContent = text || "";
}

function setChecked(id, value) {
  const el = $(id);
  if (el) el.checked = Boolean(value);
}
function setValue(id, value) {
  const el = $(id);
  if (el) el.value = value == null ? "" : String(value);
}

async function loadData() {
  state = await adminApi("/api/state");
  adminState = await adminApi("/api/admin/state");
  els.roomTitle.textContent = (state && state.roomName) || "房间";
  els.onlinePill.textContent = `${(state && state.online) || 0} 人在线`;
  els.queuePill.textContent = `${(state && state.queue ? state.queue.length : 0)} 首待播`;
  const current = state && state.playback ? state.playback.current : null;
  els.currentPill.textContent = current ? `${current.title} · ${current.artist || ""}`.slice(0, 26) : "未在播放";
  setValue("#adminRoomName", state && state.roomName);
  setChecked("#adminAutoPlay", state && state.autoPlayEnabled);
  setChecked("#adminAllowSkip", state && state.allowSkip !== false);
  setChecked("#adminRepeat", Boolean(state && state.repeatOne));
  setChecked("#adminChildren", Boolean(state && state.childrenMode));
  setChecked("#adminPhonePlayPause", state && state.phonePlayPauseEnabled !== false);
  setChecked("#adminPhoneVolume", state && state.phoneVolumeEnabled !== false);
  setChecked("#adminPhoneSource", state && state.phoneSourceEnabled !== false);
  setChecked("#adminCrossfade", state && state.musicCrossfadeEnabled !== false);
  setChecked("#adminAllowSeek", state && state.allowSeek === true);
  setChecked("#adminAllowQuality", state && state.allowQualityChange !== false);
  setChecked("#adminLyricsTrans", state && state.lyricsTranslationEnabled !== false);
  setChecked("#adminLyricsEffects", state && state.lyricsEffectsEnabled !== false);
  const lines = Math.max(1, Math.min(8, Number((state && state.lyricsLineCount) || 5)));
  const lineButtons = els.adminLyricsLines ? els.adminLyricsLines.querySelectorAll("button[data-lines]") : [];
  lineButtons.forEach((button) => button.classList.toggle("active", Number(button.getAttribute("data-lines")) === lines));
  const lowPower = (state && state.lyricsLowPower) || "auto";
  const lowPowerButtons = els.adminLowPower ? els.adminLowPower.querySelectorAll("button[data-lowpower]") : [];
  lowPowerButtons.forEach((button) => button.classList.toggle("active", String(button.getAttribute("data-lowpower")) === lowPower));
  setValue("#adminLyricsBg", (state && state.lyricsBgUrl) || "");
  const bgOpacity = Math.max(0, Math.min(100, Number((state && state.lyricsBgOpacity) || 90)));
  setValue("#adminLyricsBgOpacity", bgOpacity);
  if (els.adminLyricsBgOpacityValue) els.adminLyricsBgOpacityValue.textContent = `${bgOpacity}%`;
  setValue("#adminCrossfadeSeconds", Math.max(2, Math.min(6, Number((state && state.musicCrossfadeSeconds) || 4))));
  setValue("#adminQuality", (state && state.playbackQuality) || "max");
  const ap = (adminState && adminState.autoPlay) || {};
  setChecked("#adminExcludeDj", ap.excludeDjInAutoPlay !== false);
  setChecked("#adminExcludeNoisy", ap.excludeNoisyInAutoPlay !== false);
  setChecked("#adminPreferChinese", ap.preferChineseInAutoPlay !== false);
  setValue("#adminForeignWeight", ap.foreignLanguageWeight ?? 0.15);
  const weights = ap.platformSourceWeights || { tx: 1, wy: 1, kw: 1, kg: 1 };
  setValue("#adminWeightTx", weights.tx ?? 1);
  setValue("#adminWeightWy", weights.wy ?? 1);
  setValue("#adminWeightKw", weights.kw ?? 1);
  setValue("#adminWeightKg", weights.kg ?? 1);
  setValue("#adminChartRefresh", ap.chartRefreshIntervalMinutes ?? 60);
  setValue("#adminChartTtl", ap.chartCacheTtlMinutes ?? 60);
  setValue("#adminChartLimit", ap.chartFetchLimit ?? 500);
  setValue("#adminHistorySize", ap.historyMaxSize ?? 30);
  setValue("#adminRepeatCooldown", ap.repeatCooldownMinutes ?? 120);
  setValue("#adminExcludeKeywords", Array.isArray(ap.autoPlayExcludeKeywords) ? ap.autoPlayExcludeKeywords.join("\n") : "");
  setValue("#adminNoisyKeywords", Array.isArray(ap.autoPlayNoisyKeywords) ? ap.autoPlayNoisyKeywords.join("\n") : "");
  const shutdownAt = adminState && adminState.scheduledShutdownAt;
  setValue("#adminShutdown", shutdownAt ? Math.max(1, Math.round((Number(shutdownAt) - Date.now()) / 60000)) : "");
  const sourceName = adminState && adminState.sourceName;
  if (els.sourceCurrent) els.sourceCurrent.textContent = sourceName ? `当前音源：${sourceName}` : "未设置音源，请在下方粘贴 LX 音源脚本";
}

async function ensureAuthed() {
  if (!adminToken) {
    els.loginView.classList.remove("hidden");
    els.appView.classList.add("hidden");
    return false;
  }
  try {
    await adminApi("/api/admin/state");
    els.loginView.classList.add("hidden");
    els.appView.classList.remove("hidden");
    void loadData();
    return true;
  } catch (error) {
    adminToken = "";
    sessionStorage.removeItem("yiqi-admin-token");
    els.loginView.classList.remove("hidden");
    els.appView.classList.add("hidden");
    return false;
  }
}

els.loginSubmit.addEventListener("click", async () => {
  const username = els.adminUser.value.trim();
  const password = els.adminPass.value;
  if (!username || !password) {
    setStatus(els.loginStatus, "请输入账号和密码");
    return;
  }
  setStatus(els.loginStatus, "登录中…");
  try {
    const data = await adminApi("/api/admin/login", {
      method: "POST",
      body: JSON.stringify({ username, password, clientId: randomId() }),
    });
    adminToken = data.token || "";
    sessionStorage.setItem("yiqi-admin-token", adminToken);
    setStatus(els.loginStatus, "");
    els.loginView.classList.add("hidden");
    els.appView.classList.remove("hidden");
    void loadData();
  } catch (error) {
    setStatus(els.loginStatus, error.message);
  }
});

els.logoutBtn.addEventListener("click", () => {
  adminToken = "";
  sessionStorage.removeItem("yiqi-admin-token");
  els.appView.classList.add("hidden");
  els.loginView.classList.remove("hidden");
});

els.backToPlayer.addEventListener("click", () => {
  location.href = "/";
});

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => {
    document.querySelectorAll(".nav-item").forEach((item) => item.classList.toggle("active", item === button));
    document.querySelectorAll(".panel").forEach((panel) => panel.classList.toggle("active", panel.dataset.panelBody === button.dataset.panel));
  });
});

async function saveSettings(payload, message) {
  try {
    await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
    if (message) toast(message);
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

els.adminRoomSave.addEventListener("click", async () => {
  const name = els.adminRoomName.value.trim();
  if (name.length < 2 || name.length > 30) {
    setStatus(els.roomStatus, "房间名称需要 2-30 个字符");
    return;
  }
  if (await saveSettings({ roomName: name }, "房间名称已保存")) setStatus(els.roomStatus, "");
});

els.adminShutdownSave.addEventListener("click", async () => {
  const minutes = Number(els.adminShutdown.value) || 0;
  const message = minutes <= 0
    ? "确定取消定时关机吗？"
    : `确定 ${minutes} 分钟后自动关机吗？`;
  if (!(await askConfirm(message))) return;
  try {
    if (minutes <= 0) {
      await adminApi("/api/admin/shutdown-schedule", { method: "DELETE" });
      toast("已取消定时关机");
    } else {
      await adminApi("/api/admin/shutdown-schedule", { method: "PUT", body: JSON.stringify({ minutes }) });
      toast(`已设置 ${minutes} 分钟后关机`);
    }
    setStatus(els.roomStatus, "");
  } catch (error) {
    setStatus(els.roomStatus, error.message);
  }
});

els.adminAutoPlay.addEventListener("change", () => saveSettings({ autoPlayEnabled: els.adminAutoPlay.checked }, "设置已保存"));
els.adminAllowSkip.addEventListener("change", () => saveSettings({ allowSkip: els.adminAllowSkip.checked }, "设置已保存"));
els.adminRepeat.addEventListener("change", () => saveSettings({ allowRepeatOne: els.adminRepeat.checked }, "设置已保存"));
els.adminChildren.addEventListener("change", () => saveSettings({ childrenMode: els.adminChildren.checked }, "设置已保存"));
els.adminPhonePlayPause.addEventListener("change", () => saveSettings({ phonePlayPauseEnabled: els.adminPhonePlayPause.checked }, "设置已保存"));
els.adminPhoneVolume.addEventListener("change", () => saveSettings({ phoneVolumeEnabled: els.adminPhoneVolume.checked }, "设置已保存"));
els.adminPhoneSource.addEventListener("change", () => saveSettings({ phoneSourceEnabled: els.adminPhoneSource.checked }, "设置已保存"));
els.adminCrossfade.addEventListener("change", () => saveSettings({ musicCrossfadeEnabled: els.adminCrossfade.checked }, "设置已保存"));
els.adminCrossfadeSeconds.addEventListener("change", () => saveSettings({ musicCrossfadeSeconds: Number(els.adminCrossfadeSeconds.value) || 4 }, "过渡时长已保存"));
els.adminAllowSeek.addEventListener("change", () => saveSettings({ allowSeek: els.adminAllowSeek.checked }, "设置已保存"));
els.adminAllowQuality.addEventListener("change", () => saveSettings({ allowQualityChange: els.adminAllowQuality.checked }, "设置已保存"));
els.adminQuality.addEventListener("change", async () => {
  try {
    await adminApi("/api/playback/quality", { method: "POST", body: JSON.stringify({ quality: els.adminQuality.value }) });
    toast("播放音质已切换");
  } catch (error) {
    toast(error.message);
  }
});
els.adminClearQueue.addEventListener("click", async () => {
  if (!(await askConfirm("确定清空点歌队列吗？此操作不可撤销。"))) return;
  try {
    await adminApi("/api/admin/queue", { method: "DELETE" });
    toast("队列已清空");
  } catch (error) {
    toast(error.message);
  }
});

els.adminLyricsTrans.addEventListener("change", () => saveSettings({ lyricsTranslationEnabled: els.adminLyricsTrans.checked }, "歌词翻译设置已保存"));
els.adminLyricsEffects.addEventListener("change", () => saveSettings({ lyricsEffectsEnabled: els.adminLyricsEffects.checked }, "歌词效果设置已保存"));
els.adminLyricsLines.addEventListener("click", async (event) => {
  const button = event.target && event.target.closest ? event.target.closest("button[data-lines]") : null;
  if (!button) return;
  const lines = Number(button.getAttribute("data-lines"));
  if (!Number.isInteger(lines) || lines < 1 || lines > 8) return;
  els.adminLyricsLines.querySelectorAll("button[data-lines]").forEach((item) => item.classList.toggle("active", item === button));
  await saveSettings({ lyricsLineCount: lines }, `歌词显示行数已设为 ${lines} 行`);
});
els.adminLowPower.addEventListener("click", async (event) => {
  const button = event.target && event.target.closest ? event.target.closest("button[data-lowpower]") : null;
  if (!button) return;
  const value = String(button.getAttribute("data-lowpower") || "");
  if (value !== "auto" && value !== "on" && value !== "off") return;
  els.adminLowPower.querySelectorAll("button[data-lowpower]").forEach((item) => item.classList.toggle("active", item === button));
  const label = value === "auto" ? "自动" : value === "on" ? "开启" : "关闭";
  await saveSettings({ lyricsLowPower: value }, `流畅模式已设为${label}`);
});
els.adminLyricsBgSave.addEventListener("click", async () => {
  if (await saveSettings({ lyricsBgUrl: els.adminLyricsBg.value.trim() }, "歌词背景已更新")) setStatus(els.lyricsStatus, "");
});
els.adminLyricsBgUpload.addEventListener("click", () => els.adminLyricsBgFile.click());
els.adminLyricsBgFile.addEventListener("change", async () => {
  const file = els.adminLyricsBgFile.files && els.adminLyricsBgFile.files[0];
  if (!file) return;
  const form = new FormData();
  form.append("file", file);
  try {
    const data = await adminApi("/api/admin/lyrics-bg", { method: "POST", body: form });
    setValue("#adminLyricsBg", data.url || "");
    toast("背景已上传");
  } catch (error) {
    toast(error.message);
  }
});
let bgOpacityTimer = 0;
els.adminLyricsBgOpacity.addEventListener("input", () => {
  const value = Number(els.adminLyricsBgOpacity.value);
  if (els.adminLyricsBgOpacityValue) els.adminLyricsBgOpacityValue.textContent = `${value}%`;
  clearTimeout(bgOpacityTimer);
  bgOpacityTimer = setTimeout(() => saveSettings({ lyricsBgOpacity: value }, "背景透明度已更新"), 500);
});

const splitKeywords = (value) => String(value || "").split(/[\n,，]+/).map((item) => item.trim()).filter(Boolean);
els.adminSaveAutoPlay.addEventListener("click", async () => {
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
    autoPlayExcludeKeywords: splitKeywords(els.adminExcludeKeywords.value),
    autoPlayNoisyKeywords: splitKeywords(els.adminNoisyKeywords.value),
  };
  try {
    await adminApi("/api/admin/settings", { method: "PUT", body: JSON.stringify(payload) });
    setStatus(els.autoplayStatus, "自动播放设置已保存");
    toast("自动播放设置已保存");
  } catch (error) {
    setStatus(els.autoplayStatus, error.message);
  }
});

async function loadSourceCode() {
  try {
    const data = await adminApi("/api/host/source");
    if (data.code) setValue("#adminSourceCode", data.code);
    setValue("#adminSourceName", data.name || "");
    if (els.sourceCurrent) els.sourceCurrent.textContent = data.name ? `当前音源：${data.name}` : "未设置音源";
  } catch (error) {
    setStatus(els.sourceStatus, error.message);
  }
}
els.adminSourceSave.addEventListener("click", async () => {
  const code = els.adminSourceCode.value.trim();
  if (code.length < 20) {
    setStatus(els.sourceStatus, "请粘贴完整的 LX 音源脚本");
    return;
  }
  const name = els.adminSourceName.value.trim() || "自定义音源";
  try {
    const data = await adminApi("/api/admin/source", { method: "PUT", body: JSON.stringify({ code, name }) });
    setStatus(els.sourceStatus, `已保存并启用：${data.name || name}`);
    toast("音源已保存并启用");
  } catch (error) {
    setStatus(els.sourceStatus, error.message);
  }
});
els.adminSourceDelete.addEventListener("click", async () => {
  try {
    await adminApi("/api/host/source", { method: "DELETE" });
    setValue("#adminSourceCode", "");
    setValue("#adminSourceName", "");
    if (els.sourceCurrent) els.sourceCurrent.textContent = "未设置音源";
    setStatus(els.sourceStatus, "音源已删除");
    toast("音源已删除");
  } catch (error) {
    setStatus(els.sourceStatus, error.message);
  }
});

els.acctSave.addEventListener("click", async () => {
  const currentPassword = els.acctCurrentPassword.value;
  const username = els.acctUsername.value.trim();
  const newPassword = els.acctNewPassword.value;
  if (!currentPassword) {
    setStatus(els.accountStatus, "请输入当前密码");
    return;
  }
  try {
    await adminApi("/api/admin/account", {
      method: "PUT",
      body: JSON.stringify({ currentPassword, username, newPassword }),
    });
    setStatus(els.accountStatus, "账户已保存");
    toast("账户已保存");
    els.acctCurrentPassword.value = "";
    els.acctNewPassword.value = "";
  } catch (error) {
    setStatus(els.accountStatus, error.message);
  }
});

void ensureAuthed();
