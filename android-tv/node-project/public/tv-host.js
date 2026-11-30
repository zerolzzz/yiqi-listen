"use strict";
(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __async = (__this, __arguments, generator) => {
    return new Promise((resolve, reject) => {
      var fulfilled = (value) => {
        try {
          step(generator.next(value));
        } catch (e) {
          reject(e);
        }
      };
      var rejected = (value) => {
        try {
          step(generator.throw(value));
        } catch (e) {
          reject(e);
        }
      };
      var step = (x) => x.done ? resolve(x.value) : Promise.resolve(x.value).then(fulfilled, rejected);
      step((generator = generator.apply(__this, __arguments)).next());
    });
  };
  var require_tv_host_src = __commonJS({
    "D:/\u4E00\u8D77\u542CDP/GPT/android-tv/node-project/public/tv-host.src.js"(exports) {
      (() => {
        "use strict";
        if (typeof String.prototype.padStart !== "function") {
          String.prototype.padStart = function(targetLength, padString) {
            const source = String(this);
            const pad = padString === void 0 ? " " : String(padString);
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
          String.prototype.normalize = function() {
            return String(this);
          };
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
          statusLine: document.querySelector("#statusLine")
        };
        const ALL_BUTTONS = [
          els.queueButton,
          els.prevButton,
          els.playPause,
          els.skipButton,
          els.repeatButton,
          els.lyricsModeButton,
          els.sourceButton,
          els.refreshButton,
          els.exitButton,
          els.sourceClose,
          els.sourcePick,
          els.sourceSave,
          els.queueOverlayClose,
          els.exitCancel,
          els.exitConfirm
        ].filter(Boolean);
        const audio = document.querySelector("#hostAudio");
        const audioNext = document.querySelector("#hostAudioNext");
        const params = new URLSearchParams(location.search);
        let hostToken = params.get("host") || sessionStorage.getItem("yiqi-tv-host-token") || "";
        if (params.has("host")) {
          const cleanUrl = location.pathname + location.search.replace(/[?&]host=[^&]*/g, "").replace(/^[?&]/, (match) => match === "?" ? "?" : "");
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
        const DEFAULT_SOURCES = {
          kg: { name: "\u9177\u72D7", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
          tx: { name: "QQ\u97F3\u4E50", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
          wy: { name: "\u7F51\u6613\u4E91", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
          kw: { name: "\u9177\u6211", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] },
          mg: { name: "\u54AA\u5495", type: "music", actions: ["musicUrl"], qualitys: ["128k", "320k"] }
        };
        const lxPending = /* @__PURE__ */ new Map();
        let currentKey = "";
        let activeLoadKey = "";
        let playbackRecoveryKey = "";
        let playbackRecoveryCount = 0;
        let playbackRecoveryInFlight = false;
        const previewRejectedSources = /* @__PURE__ */ new Set();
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
        let crossfadeEnabled = true;
        let crossfadeSeconds = 4;
        let crossfadeTimer = 0;
        let crossfadePhase = "";
        let crossfadeHandoffKey = "";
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
        const REMOTE_KEY_DEBOUNCE_MS = 120;
        let sourceImportName = "";
        let sourceImporting = false;
        let sourceActivationFailures = 0;
        function randomId() {
          if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
          return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
        }
        function escapeHtml(value) {
          return String(value == null ? "" : value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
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
            const params2 = new URLSearchParams({ url: parsed.toString() });
            if (referer) params2.set("referer", String(referer));
            return "/api/audio-proxy?" + params2.toString();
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
            els.themeButton.setAttribute("aria-label", dark ? "\u5207\u6362\u5230\u6D45\u8272" : "\u5207\u6362\u5230\u6DF1\u8272");
          }
        }
        function toggleTheme() {
          return __async(this, null, function* () {
            const next = document.body.classList.contains("theme-dark") ? "light" : "dark";
            applyTheme(next);
            try {
              yield api("/api/theme", { method: "POST", body: JSON.stringify({ theme: next }) });
            } catch (error) {
              hint(error.message);
            }
          });
        }
        function setConnection(connected) {
          if (els.roomPill) {
            els.roomPill.classList.toggle("off", !connected);
          }
          // 只要连上过一次就撤掉启动兜底屏，后续断线由顶部状态条负责提示
          if (connected) document.body.classList.add("tv-ready");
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
            reader.onerror = () => reject(reader.error || new Error("\u8BFB\u53D6\u6587\u4EF6\u5931\u8D25"));
            reader.readAsText(file, "utf-8");
          });
        }
        function focusable(el) {
          if (!el || el.disabled) return false;
          try {
            if (el.getClientRects().length === 0) return false;
            if (el.offsetParent === null && getComputedStyle(el).position !== "fixed") return false;
          } catch (error) {
            return false;
          }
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
          focusIndex = (index % buttons.length + buttons.length) % buttons.length;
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
            try {
              el.focus({ preventScroll: true });
            } catch (error) {
            }
          }
          currentFocusEl = el;
        }
        function clickFocused() {
          const el = document.querySelector(".focused");
          if (el) {
            el.click();
            return true;
          }
          return false;
        }
        function focusScopeRoot() {
          if (exitConfirmOpen) return els.exitModal;
          if (sourceModalOpen) return els.sourceModal;
          if (queueOverlayOpen) return els.queueOverlay;
          return document.querySelector(".tv-shell") || document.body;
        }
        function collectFocusable(scope) {
          try {
            return Array.prototype.slice.call(scope.querySelectorAll("button, [role='button']")).filter((el) => {
              if (el.classList.contains("visually-hidden")) return false;
              if (el.disabled) return false;
              const rect = el.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            });
          } catch (error) {
            return [];
          }
        }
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
            if (direction === "left") {
              primary = -dx;
              perp = Math.abs(dy);
            } else if (direction === "right") {
              primary = dx;
              perp = Math.abs(dy);
            } else if (direction === "up") {
              primary = -dy;
              perp = Math.abs(dx);
            } else {
              primary = dy;
              perp = Math.abs(dx);
            }
            if (primary <= 0) continue;
            if (perp < bestPerp - 0.5 || Math.abs(perp - bestPerp) <= 0.5 && primary < bestPrimary) {
              bestPerp = perp;
              bestPrimary = primary;
              best = c;
            }
          }
          if (best) setFocusEl(best);
        }
        function renderSourceName() {
          const name = String(state && state.sourceName || "").trim() || "\u672A\u8BBE\u7F6E\uFF0C\u8BF7\u6DFB\u52A0\u97F3\u6E90";
          els.sourceCurrentName.textContent = `\u5F53\u524D\u97F3\u6E90\uFF1A${name}`;
        }
        const LM_QUALITY_LABEL = {
          "128k": "128k",
          "320k": "320k",
          flac: "FLAC",
          flac24bit: "Hi-Res 24bit",
          hires: "Hi-Res",
          master: "Master",
          max: "\u6700\u9AD8",
          local: "\u539F\u59CB"
        };
        const LM_QUALITY_RANK = ["128k", "320k", "flac", "flac24bit", "hires", "master"];
        function renderQualityTag() {
          const el = els.currentQuality;
          if (!el) return;
          let quality = String(activePlayedQuality || "").trim();
          if (!quality) {
            const list = state && Array.isArray(state.availableQualities) ? state.availableQualities.filter(Boolean) : [];
            let best = "";
            for (const name of list) {
              if (LM_QUALITY_RANK.indexOf(name) > LM_QUALITY_RANK.indexOf(best)) best = name;
            }
            quality = best;
          }
          if (!quality) {
            const setting = String(state && state.playbackQuality || "").trim();
            if (setting) quality = setting;
          }
          if (!quality) {
            const playing = state && state.playback && state.playback.status === "playing";
            const local = /本地/.test(String(state && state.sourceName || "")) || !String(state && state.sourceName || "").trim();
            if (playing && local) quality = "local";
          }
          const label = LM_QUALITY_LABEL[quality] || quality;
          el.hidden = false;
          el.textContent = label || "\u2014";
          el.classList.toggle("is-empty", !label);
        }
        function detectLowPowerDevice() {
          try {
            const memory = navigator.deviceMemory;
            const cores = navigator.hardwareConcurrency;
            if (typeof cores === "number" && cores > 0 && cores <= 2) return true;
            if (typeof memory === "number" && memory > 0 && memory <= 1) return true;
          } catch (error) {
          }
          return false;
        }
        function applyPowerMode() {
          const mode = String(state && state.lowPowerMode || "auto");
          const low = mode === "on" || mode === "auto" && detectLowPowerDevice();
          document.body.classList.toggle("low-power", low);
        }
        let screenOverscan = 100;
        let lastTvScale = 1;
        function applyTvResolutionScale() {
          try {
            const width = window.innerWidth || document.documentElement.clientWidth || 1920;
            const height = window.innerHeight || document.documentElement.clientHeight || 1080;
            const fit = Math.min(width / 1920, height / 1080);
            const overscan = Math.max(0.88, Math.min(1, (Number(screenOverscan) || 100) / 100));
            const scale = Math.max(0.15, Math.min(3, fit * overscan));
            const value = scale.toFixed(4);
            const stage = document.querySelector(".tv-shell");
            if (stage) stage.style.setProperty("--tv-scale", value);
            document.documentElement.style.setProperty("--tv-scale", value);
            lastTvScale = scale;
          } catch (error) {
          }
        }
        let tvScaleRaf = 0;
        function scheduleTvResolutionScale() {
          if (tvScaleRaf) return;
          const raf = window.requestAnimationFrame || ((fn) => setTimeout(fn, 16));
          tvScaleRaf = raf(() => {
            tvScaleRaf = 0;
            try {
              applyTvResolutionScale();
            } catch (error) {
            }
          });
        }
        window.addEventListener("resize", scheduleTvResolutionScale);
        window.addEventListener("orientationchange", scheduleTvResolutionScale);
        function maskSupported() {
          try {
            const probe = document.createElement("div").style;
            const value = "linear-gradient(90deg,#000,#0000)";
            probe.webkitMaskImage = value;
            if (probe.webkitMaskImage) return true;
            probe.maskImage = value;
            if (probe.maskImage) return true;
          } catch (error) {
          }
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
                ua: navigator.userAgent || ""
              };
              const token = new URLSearchParams(location.search).get("host") || "";
              fetch(`/api/tv-env?host=${encodeURIComponent(token)}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
              }).catch(() => {
              });
            } catch (error) {
            }
          }, 1200);
        }
        window.addEventListener("resize", reportTvEnv);
        function setModalClass(kind) {
          document.body.classList.toggle("show-source", kind === "source");
          document.body.classList.toggle("show-exit", kind === "exit");
        }
        function openSourceModal() {
          return __async(this, null, function* () {
            sourceModalOpen = true;
            queueOverlayOpen = false;
            els.queueOverlay.classList.add("hidden");
            setQueueOverlayVisible(false);
            els.sourceModal.classList.remove("hidden");
            setModalClass("source");
            els.sourceCodeInput.value = "";
            sourceImportName = "";
            renderSourceName();
            els.sourceStatus.textContent = "\u652F\u6301 LX \u97F3\u6E90 .js \u6587\u4EF6\u3001\u7C98\u8D34\u6216\u624B\u673A\u626B\u7801\u5BFC\u5165";
            try {
              const qr = yield api("/api/host/source-import-qr");
              const separator = qr.qr.indexOf("?") >= 0 ? "&" : "?";
              els.sourceQrImage.src = `${qr.qr}${separator}v=${Date.now()}`;
            } catch (error) {
              els.sourceStatus.textContent = error.message;
            }
            focusButton(1);
          });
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
          els.sourceStatus.textContent = "\u6B63\u5728\u6253\u5F00\u6587\u4EF6\u9009\u62E9\u5668\u2026";
          if (window.yiqiTv && typeof window.yiqiTv.pickSourceFile === "function") {
            window.yiqiTv.pickSourceFile();
            return;
          }
          els.sourceFileInput.value = "";
          els.sourceFileInput.click();
        }
        window.__yiqiTvReceiveSource = (name, text) => {
          const fileName = String(name || "\u81EA\u5B9A\u4E49\u97F3\u6E90");
          const safeText = String(text || "");
          console.log(`source read ok file=${fileName} bytes=${safeText.length}`);
          els.sourceCodeInput.value = safeText;
          sourceImportName = fileName.replace(/\.js$/i, "").trim().slice(0, 80);
          els.sourceStatus.textContent = `\u5DF2\u8BFB\u53D6 ${fileName}\uFF0C\u53EF\u4FDD\u5B58\u5E76\u542F\u7528`;
        };
        window.__yiqiTvSourceError = (message) => {
          console.log("source read failed", message);
          els.sourceStatus.textContent = `\u8BFB\u53D6\u5931\u8D25\uFF1A${String(message || "\u672A\u77E5\u9519\u8BEF")}`;
        };
        function saveImportedSource() {
          return __async(this, null, function* () {
            const code = els.sourceCodeInput.value.trim();
            if (code.length < 20) {
              els.sourceStatus.textContent = "\u8BF7\u5148\u9009\u62E9\u6216\u7C98\u8D34\u5B8C\u6574\u7684 LX \u97F3\u6E90\u811A\u672C";
              return;
            }
            if (sourceImporting) return;
            sourceImporting = true;
            els.sourceSave.disabled = true;
            els.sourceStatus.textContent = "\u6B63\u5728\u4FDD\u5B58\u5E76\u542F\u7528\u2026";
            try {
              const saved = yield api("/api/host/source", {
                method: "PUT",
                body: JSON.stringify({ code, name: sourceImportName })
              });
              lastServerSourceRevision = Number(saved.revision) || 0;
              const name = String(saved.name || sourceImportName || "\u81EA\u5B9A\u4E49\u97F3\u6E90");
              closeSourceModal();
              toast(`\u97F3\u6E90\u5DF2\u4FDD\u5B58\u5E76\u542F\u7528\uFF1A${name}`);
              void loadServerSource(saved.revision);
            } catch (error) {
              els.sourceStatus.textContent = `\u4FDD\u5B58\u5931\u8D25\uFF1A${error.message}`;
            } finally {
              sourceImporting = false;
              els.sourceSave.disabled = false;
            }
          });
        }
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
        function api(_0) {
          return __async(this, arguments, function* (path, options = {}) {
            const headers = new Headers(options.headers || {});
            if (userToken) headers.set("authorization", `Bearer ${userToken}`);
            if (hostToken) headers.set("x-host-token", hostToken);
            if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
            const doFetch = (signal) => __async(null, null, function* () {
              const response = yield fetch(path, __spreadProps(__spreadValues({}, options), { headers, signal }));
              let data = {};
              try {
                data = yield response.json();
              } catch (error) {
              }
              if (!response.ok) throw new Error(data.error || `\u8BF7\u6C42\u5931\u8D25 (${response.status})`);
              return data;
            });
            let lastError = null;
            for (let attempt = 0; attempt < 2; attempt += 1) {
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 12e3);
              try {
                const data = yield doFetch(controller.signal);
                clearTimeout(timer);
                return data;
              } catch (error) {
                clearTimeout(timer);
                lastError = error;
                yield new Promise((resolve) => setTimeout(resolve, 400));
              }
            }
            throw lastError || new Error("\u8BF7\u6C42\u5931\u8D25");
          });
        }
        function establishHostSession() {
          return __async(this, null, function* () {
            if (!hostToken) throw new Error("\u64AD\u653E\u4E3B\u673A\u4EE4\u724C\u7F3A\u5931");
            const data = yield api("/api/host/session", {
              method: "POST",
              body: JSON.stringify({ hostToken, clientId })
            });
            userToken = data.token || "";
            return data;
          });
        }
        function failPendingSourceRequests() {
          for (const pending of lxPending.values()) pending.reject(new Error("\u97F3\u6E90\u5DF2\u91CD\u65B0\u52A0\u8F7D"));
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
            const timer = setTimeout(() => reject(new Error("\u97F3\u6E90\u52A0\u8F7D\u8D85\u65F6")), 15e3);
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
                reject(new Error(String(data.error || "\u97F3\u6E90\u8FD0\u884C\u9519\u8BEF")));
              }
            };
            sourceWorker.onerror = () => {
              clearTimeout(timer);
              reject(new Error("\u97F3\u6E90\u8FD0\u884C\u9519\u8BEF"));
            };
          });
          sourceWorker.postMessage({ type: "init", code, scriptInfo: { name, filename: "tv-source.js", rawScript: code } });
          sourceReady.catch((error) => {
            if (sourceWorker) sourceWorker.terminate();
            sourceWorker = null;
            lxSources = {};
            sourceActivationFailures += 1;
            if (sourceActivationFailures <= 2) {
              console.log("[source] worker \u52A0\u8F7D\u5931\u8D25\uFF08\u670D\u52A1\u7AEF\u6C99\u7BB1\u4ECD\u53EF\u7528\uFF09\uFF0C\u7A0D\u540E\u91CD\u8BD5", error && error.message ? error.message : String(error));
              setTimeout(() => activateLxSource(code, name), 3e3);
            } else {
              sourceActivationFailures = 0;
              console.log("[source] worker \u52A0\u8F7D\u591A\u6B21\u5931\u8D25\uFF0C\u7EE7\u7EED\u4F7F\u7528\u670D\u52A1\u7AEF\u6C99\u7BB1\u89E3\u6790", error && error.message ? error.message : String(error));
            }
          });
        }
        function loadServerSource(revision) {
          return __async(this, null, function* () {
            try {
              const data = yield api("/api/host/source");
              if (data.code) {
                activateLxSource(data.code, data.name || "\u5185\u7F6E\u97F3\u6E90");
              } else {
                lxSources = {};
                hint("\u672A\u8BBE\u7F6E\u97F3\u6E90\uFF0C\u8BF7\u7528\u624B\u673A\u626B\u7801\u5728\u300C\u97F3\u6E90\u300D\u4E2D\u6DFB\u52A0\u97F3\u6E90", 6e3);
              }
              lastServerSourceRevision = Number(data.revision) || revision || 0;
            } catch (error) {
              lastServerSourceRevision = Math.max(0, Number(revision || 0) - 1);
              hint(`\u5171\u4EAB\u97F3\u6E90\u8BFB\u53D6\u5931\u8D25\uFF1A${error.message}`);
            }
          });
        }
        function requestMusicUrlOnce(item, source) {
          const sourceConfig = lxSources[source] || DEFAULT_SOURCES[source] || null;
          const qualitys = sourceConfig && sourceConfig.qualitys ? sourceConfig.qualitys : [];
          const requested = String(state && state.playbackQuality || "max");
          let quality;
          if (requested === "max") {
            quality = "max";
          } else {
            quality = qualitys.indexOf(requested) >= 0 ? requested : qualitys.indexOf("320k") >= 0 ? "320k" : qualitys[0] || "128k";
          }
          const musicInfo = __spreadProps(__spreadValues({}, item.rawInfo || {}), { id: item.id, name: item.title, singer: item.artist, source });
          return new Promise((resolve, reject) => {
            let settled = false;
            const finish = (error, result) => {
              if (settled) return;
              settled = true;
              if (error) reject(error);
              else resolve(result);
            };
            fetch("/api/host/music-url", {
              method: "POST",
              headers: __spreadValues({ "content-type": "application/json" }, hostToken ? { "x-host-token": hostToken } : {}),
              body: JSON.stringify({ source, quality, musicInfo })
            }).then((response) => __async(null, null, function* () {
              const data = yield response.json().catch(() => ({}));
              if (response.ok && data.url && /^https?:\/\//i.test(data.url)) {
                finish(null, { url: data.url, headers: data.headers || {}, quality: data.quality || "" });
              } else if (response.status === 502) {
                finish(new Error(data.error || "\u97F3\u6E90\u89E3\u6790\u5931\u8D25"));
              } else {
                fallbackToWorker(new Error(data.error || "\u97F3\u6E90\u672A\u8FD4\u56DE\u6709\u6548\u64AD\u653E\u5730\u5740"));
              }
            })).catch((error) => fallbackToWorker(error));
            setTimeout(() => fallbackToWorker(new Error("\u670D\u52A1\u7AEF\u89E3\u6790\u8D85\u65F6")), 14e3);
            function fallbackToWorker(error) {
              if (settled) return;
              if (!sourceWorker) return finish(error);
              const id = randomId();
              lxPending.set(id, {
                resolve: (url) => finish(null, { url, headers: {}, quality }),
                reject: (err) => finish(err)
              });
              sourceWorker.postMessage({ type: "music-url", id, source, quality, musicInfo });
              setTimeout(() => {
                const pending = lxPending.get(id);
                if (!pending) return;
                lxPending.delete(id);
                pending.reject(new Error("\u97F3\u6E90\u89E3\u6790\u8D85\u65F6"));
              }, 1e4);
            }
          });
        }
        function normalizedMusicText(value) {
          return String(value || "").normalize("NFKC").toLowerCase().replace(/[（\[【\{].{0,100}?[）\]】\}]/gu, " ").replace(/[\s_!"#$%&'()*+,\-./:;<=>?@\[\]^`{|}~\u00A0\u00AD\u2000-\u206F\u2190-\u2BFF\u2E00-\u2E7F\u3000-\u303F\uFF01-\uFF60\uFFE0-\uFFE6]+/gu, "");
        }
        function normalizedArtistParts(value) {
          return String(value || "").normalize("NFKC").toLowerCase().split(/\s*(?:\/|、|,|，|&|&amp;|\+|ft\.?|feat\.?|featuring|vs\.?)\s*/iu).map((part) => String(part || "").normalize("NFKC").toLowerCase().replace(/[\s\-_~.·、,，&+/'"“”‘’（）()\[\]【】<>《》]+/gu, "")).filter(Boolean);
        }
        function artistPartsSubset(targetParts, candidateParts) {
          if (!targetParts.length) return true;
          if (!candidateParts.length) return false;
          return candidateParts.every((candidate) => targetParts.some((target) => candidate === target || candidate.includes(target) || target.includes(candidate)));
        }
        function searchFallbackMusic(item, source) {
          return __async(this, null, function* () {
            if (["tx", "wy", "kw", "kg", "mg"].indexOf(source) < 0) return null;
            const queries = [`${item.title} ${item.artist || ""}`.trim(), item.title];
            let songs = [];
            for (const query of queries) {
              try {
                const data = yield api(`/api/search?q=${encodeURIComponent(query)}&platform=${encodeURIComponent(source)}`);
                songs = data.songs || [];
                if (songs.length) break;
              } catch (error) {
              }
            }
            const wantedTitle = normalizedMusicText(item.title);
            const wantedArtists = normalizedArtistParts(item.artist);
            const best = songs.map((song) => {
              const title = normalizedMusicText(song.title);
              let score = title === wantedTitle ? 100 : title.indexOf(wantedTitle) >= 0 || wantedTitle.indexOf(title) >= 0 ? 55 : 0;
              if (wantedArtists.length) {
                const candidateArtists = normalizedArtistParts(song.artist);
                if (artistPartsSubset(wantedArtists, candidateArtists)) score += 30;
                else score -= 100;
              }
              return { song, score };
            }).sort((left, right) => right.score - left.score)[0];
            return best && best.score >= 70 ? best.song : null;
          });
        }
        function requestMusicUrl(item, excludedSources) {
          return __async(this, null, function* () {
            if (sourceReady) {
              try {
                yield sourceReady;
              } catch (error) {
              }
            }
            const sourceAliases = { qq: "tx", netease: "wy", kuwo: "kw", kugou: "kg", migu: "mg" };
            const originalSource = sourceAliases[item.sourceKey] || item.sourceKey;
            const autoPopular = item.requesterId === "__popular__";
            const sourceMap = Object.keys(lxSources).length ? lxSources : DEFAULT_SOURCES;
            const availableSources = Object.keys(sourceMap).filter((source) => !autoPopular || source !== "mg");
            const fallbackPriority = { wy: 0, tx: 1, kw: 2, kg: 3, mg: 4 };
            const prioritizedSources = availableSources.slice().sort((left, right) => {
              var _a, _b;
              return ((_a = fallbackPriority[left]) != null ? _a : 5) - ((_b = fallbackPriority[right]) != null ? _b : 5);
            });
            const sources = [originalSource].concat(prioritizedSources).filter((source, index, values) => source && sourceMap[source] && (!autoPopular || source !== "mg") && !excludedSources.has(source) && values.indexOf(source) === index).slice(0, 5);
            if (!sources.length) throw new Error("\u97F3\u6E90\u6CA1\u6709\u53EF\u7528\u5E73\u53F0");
            const errors = [];
            for (const source of sources) {
              const candidate = source === originalSource ? item : yield searchFallbackMusic(item, source);
              if (!candidate) continue;
              try {
                const resolved = yield requestMusicUrlOnce(candidate, source);
                const resolvedUrl = resolved && resolved.url ? String(resolved.url) : "";
                if (!/^https?:\/\//i.test(resolvedUrl)) throw new Error("\u97F3\u6E90\u8FD4\u56DE\u7684\u64AD\u653E\u5730\u5740\u65E0\u6548");
                return { url: resolvedUrl, source, candidate, headers: resolved.headers || {} };
              } catch (error) {
                errors.push(`${source}: ${error.message}`);
                if (errors.length === 1 && sources.length > 1) hint("\u5F53\u524D\u5E73\u53F0\u65E0\u6CD5\u64AD\u653E\uFF0C\u6B63\u5728\u81EA\u52A8\u6362\u6E90\u2026", 1800);
              }
            }
            throw new Error(errors[errors.length - 1] || "\u6240\u6709\u53EF\u7528\u97F3\u6E90\u90FD\u65E0\u6CD5\u64AD\u653E\u8FD9\u9996\u6B4C");
          });
        }
        function waitForAudioMetadata(timeoutMs) {
          if (audio.readyState >= HTMLMediaElement.HAVE_METADATA && Number.isFinite(audio.duration)) return Promise.resolve();
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => finish(new Error("\u8BFB\u53D6\u97F3\u9891\u65F6\u957F\u8D85\u65F6")), timeoutMs || 8e3);
            function finish(error) {
              clearTimeout(timer);
              audio.removeEventListener("loadedmetadata", loaded);
              audio.removeEventListener("error", failed);
              if (error) reject(error);
              else resolve();
            }
            function loaded() {
              finish();
            }
            function failed() {
              finish(new Error("\u97F3\u9891\u683C\u5F0F\u6216\u64AD\u653E\u5730\u5740\u4E0D\u53EF\u7528"));
            }
            audio.addEventListener("loadedmetadata", loaded, { once: true });
            audio.addEventListener("error", failed, { once: true });
          });
        }
        function loadVerifiedMusicSource(item, loadingKey, forceResolve) {
          return __async(this, null, function* () {
            if (!forceResolve && prebufferKey && prebufferKey === loadingKey && prebufferUrl) {
              const warmed = prebufferUrl;
              prebufferKey = "";
              prebufferUrl = "";
              try {
                audio.src = warmed;
                audio.load();
                yield waitForAudioMetadata();
                if (audio.duration && !isThirtySecondPreview(audio.duration)) {
                  console.log("[playback] reuse prebuffered url");
                  renderQualityTag();
                  return true;
                }
              } catch (error) {
                console.log("[playback] prebuffered url unusable, resolving again");
              }
              try {
                audio.removeAttribute("src");
                audio.load();
              } catch (error) {
              }
            }
            const excludedSources = new Set(previewRejectedSources);
            let directUrl = !forceResolve && item.audioUrl ? String(item.audioUrl) : "";
            while (excludedSources.size < 5) {
              let resolved;
              try {
                resolved = directUrl ? { url: directUrl, source: String(item.sourceKey || "direct"), headers: {} } : yield requestMusicUrl(item, excludedSources);
              } catch (error) {
                if (excludedSources.size) throw new Error("\u5176\u4ED6\u5E73\u53F0\u4E5F\u6CA1\u6709\u627E\u5230\u53EF\u64AD\u653E\u7684\u5B8C\u6574\u7248\u672C\uFF0C\u5DF2\u8DF3\u8FC7\u8FD9\u9996\u6B4C", { cause: error });
                throw error;
              }
              directUrl = "";
              if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return false;
              console.log("[playback] music url", resolved.source, String(resolved.url).slice(0, 120));
              audio.src = proxyAudioUrl(resolved.url, resolved.headers && resolved.headers.referer);
              audio.load();
              yield waitForAudioMetadata();
              console.log("[playback] metadata ok", audio.duration);
              if (!isThirtySecondPreview(audio.duration)) {
                activeResolvedSource = resolved.source;
                activePlayedQuality = String(resolved.quality || "").trim();
                renderQualityTag();
                return true;
              }
              excludedSources.add(resolved.source);
              previewRejectedSources.add(resolved.source);
              hint(`\u300A${item.title}\u300B\u5F53\u524D\u5E73\u53F0\u53EA\u6709 30 \u79D2\u8BD5\u542C\uFF0C\u6B63\u5728\u67E5\u627E\u5B8C\u6574\u7248\u672C\u2026`, 2200);
              audio.removeAttribute("src");
              audio.load();
            }
            throw new Error("\u5404\u5E73\u53F0\u5747\u672A\u627E\u5230\u53EF\u64AD\u653E\u7684\u5B8C\u6574\u7248\u672C\uFF0C\u5DF2\u8DF3\u8FC7\u8FD9\u9996\u6B4C");
          });
        }
        function sendPlaybackStatus(status) {
          return __async(this, null, function* () {
            if (!hostToken) return;
            try {
              yield api("/api/playback/status", {
                method: "POST",
                body: JSON.stringify({
                  status,
                  startedAt: status === "playing" ? Date.now() - audio.currentTime * 1e3 : 0,
                  position: audio.currentTime || 0,
                  duration: audio.duration || 0
                })
              });
            } catch (error) {
            }
          });
        }
        function autoplayWasBlocked(error) {
          return error && error.name === "NotAllowedError" || /autoplay|user gesture|用户手势|用户交互/i.test(String(error && error.message || ""));
        }
        function playWithAutoplayFallback() {
          return __async(this, null, function* () {
            try {
              yield audio.play();
              return true;
            } catch (error) {
              if (error && error.name === "AbortError") {
                yield new Promise((resolve) => setTimeout(resolve, 150));
                if (!audio.paused) return true;
                if (!audio.currentSrc) return true;
                try {
                  yield audio.play();
                } catch (ignored) {
                }
                return true;
              }
              if (!autoplayWasBlocked(error)) throw error;
              audio.muted = true;
              yield audio.play();
              const unmute = () => {
                audio.muted = false;
                audio.removeEventListener("timeupdate", unmute);
              };
              audio.addEventListener("timeupdate", unmute, { once: true });
              return true;
            }
          });
        }
        function failCurrentPlayback(item, error) {
          return __async(this, null, function* () {
            console.log("[playback] fail", item && item.title, error && error.message ? error.message : String(error));
            const failedKey = itemKey(item);
            if (!failedKey || !state || !state.playback || itemKey(state.playback.current) !== failedKey || playbackFailureTimer) return;
            if (error && error.name === "AbortError") {
              if (audio.paused && audio.currentSrc) {
                try {
                  yield audio.play();
                } catch (ignored) {
                }
              }
              return;
            }
            yield api("/api/playback/status", {
              method: "POST",
              body: JSON.stringify({ status: "error", position: 0, duration: 0 })
            }).catch(() => {
            });
            if (autoplayWasBlocked(error)) {
              hint("\u6D4F\u89C8\u5668\u963B\u6B62\u4E86\u9996\u6B21\u81EA\u52A8\u64AD\u653E\uFF0C\u8BF7\u6309\u64AD\u653E\u6309\u94AE", 4e3);
              return;
            }
            hint(`\u300A${item.title}\u300B\u64AD\u653E\u5931\u8D25\uFF0C\u6B63\u5728\u81EA\u52A8\u8DF3\u8FC7`);
            playbackFailureTimer = setTimeout(() => {
              playbackFailureTimer = 0;
              if (state && state.playback && itemKey(state.playback.current) === failedKey) {
                api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "error" }) }).catch(() => {
                });
              }
            }, 1200);
          });
        }
        function retryCurrentPlayback(item, message) {
          return __async(this, null, function* () {
            if (playbackRecoveryInFlight) return true;
            if (playbackRecoveryCount >= 1) return false;
            playbackRecoveryCount += 1;
            playbackRecoveryInFlight = true;
            hint(message);
            try {
              yield loadHostPlayback(item, true);
            } finally {
              playbackRecoveryInFlight = false;
            }
            return true;
          });
        }
        function currentDeviceVolumeRatio() {
          const volume = Number(state && state.volume);
          return Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) / 100 : 1;
        }
        function resolveNextAudioUrl(item) {
          return __async(this, null, function* () {
            if (!item) return "";
            if (item.type === "bilibili") {
              const bvid = String(item.bvid || item.id || "");
              if (!bvid) return "";
              const resolved2 = yield api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
              const candidate = resolved2.audioUrls && resolved2.audioUrls.length ? resolved2.audioUrls[0] : resolved2.audioUrl;
              return String(candidate || "");
            }
            if (item.audioUrl && /^(https?:\/\/|\/api\/)/i.test(String(item.audioUrl))) {
              return String(item.audioUrl);
            }
            const resolved = yield requestMusicUrl(item, /* @__PURE__ */ new Set());
            return proxyAudioUrl(resolved.url, resolved.headers && resolved.headers.referer);
          });
        }
        const PREBUFFER_AHEAD_SECONDS = 25;
        let prebufferKey = "";
        let prebufferUrl = "";
        let prebufferBusy = false;
        function prebufferNextTrack() {
          return __async(this, null, function* () {
            if (crossfadeEnabled) return;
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
              const url = yield resolveNextAudioUrl(nextUp);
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
          });
        }
        function prepareNextTrack() {
          return __async(this, null, function* () {
            if (crossfadePhase !== "" || !state || state.musicCrossfadeEnabled === false) return;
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
              const url = yield resolveNextAudioUrl(nextUp);
              if (!url || seq !== crossfadeSeq || crossfadePhase !== "preparing") return;
              crossfadeNextUrl = url;
              audioNext.src = url;
              audioNext.preload = "auto";
              audioNext.load();
              yield new Promise((resolve) => {
                let settled = false;
                const done = (ok) => {
                  if (settled) return;
                  settled = true;
                  audioNext.removeEventListener("canplay", done);
                  audioNext.removeEventListener("error", failed);
                  resolve(ok);
                };
                const failed = () => done(false);
                const timer = setTimeout(() => done(false), 12e3);
                audioNext.addEventListener("canplay", () => {
                  clearTimeout(timer);
                  done(true);
                }, { once: true });
                audioNext.addEventListener("error", failed, { once: true });
              });
            } catch (error) {
              console.log("[crossfade] prepare failed", error && error.message ? error.message : String(error));
            } finally {
              if (seq === crossfadeSeq && crossfadePhase === "preparing") {
                if (!audioNext.currentSrc || audioNext.readyState < 2) {
                  crossfadePhase = "";
                  crossfadeNextKey = "";
                  crossfadeNextUrl = "";
                }
              }
            }
          });
        }
        function maybeStartCrossfade() {
          if (crossfadePhase !== "preparing") return;
          if (!state || state.musicCrossfadeEnabled === false) return;
          if (document.body.classList.contains("lowfx")) return;
          if (!state.playback || state.playback.status !== "playing") return;
          if (state.playback.current && state.playback.current.type !== "music") return;
          if (audioNext.readyState < 2 || !audioNext.currentSrc) return;
          const duration = audio.duration;
          if (!Number.isFinite(duration) || duration <= 0) return;
          const remaining = duration - (audio.currentTime || 0);
          if (remaining > crossfadeSeconds) return;
          if (remaining < 0.5) return;
          startCrossfade();
        }
        function startCrossfade() {
          if (crossfadePhase !== "preparing" || crossfadeTimer) return;
          crossfadePhase = "crossfading";
          const ratio = currentDeviceVolumeRatio();
          audioNext.volume = 0;
          const playPromise = audioNext.play();
          if (playPromise && typeof playPromise.catch === "function") playPromise.catch(() => {
          });
          const startedAt = performance.now();
          const totalMs = Math.max(500, crossfadeSeconds * 1e3);
          crossfadeTimer = setInterval(() => {
            const elapsed = performance.now() - startedAt;
            const progress = Math.min(1, elapsed / totalMs);
            const outGain = Math.cos(progress * Math.PI / 2);
            const inGain = Math.sin(progress * Math.PI / 2);
            try {
              audio.volume = Math.max(0, outGain * ratio);
            } catch (error) {
            }
            try {
              audioNext.volume = Math.max(0, inGain * ratio);
            } catch (error) {
            }
            if (progress >= 1) {
              clearInterval(crossfadeTimer);
              crossfadeTimer = 0;
              crossfadePhase = "";
              crossfadeHandoffKey = crossfadeNextKey;
              console.log("[crossfade] done, waiting for server handoff", crossfadeHandoffKey);
              try {
                audio.volume = 0;
              } catch (error) {
              }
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
          } catch (error) {
          }
        }
        function handoffCrossfadeAudio(loadingKey) {
          return __async(this, null, function* () {
            if (crossfadeHandoffKey !== loadingKey || !audioNext.currentSrc) return false;
            const nextSrc = audioNext.currentSrc;
            const nextTime = audioNext.currentTime || 0;
            try {
              audioNext.pause();
              audioNext.removeAttribute("src");
              audioNext.load();
            } catch (error) {
            }
            crossfadeHandoffKey = "";
            crossfadeNextKey = "";
            crossfadeNextUrl = "";
            audio.src = nextSrc;
            audio.load();
            if (nextTime > 0.5) {
              try {
                audio.currentTime = nextTime;
              } catch (error) {
              }
            }
            audio.volume = currentDeviceVolumeRatio();
            yield playWithAutoplayFallback();
            console.log("[crossfade] handed off to", loadingKey, "at", nextTime);
            return true;
          });
        }
        function loadHostPlayback(item, forceResolve) {
          return __async(this, null, function* () {
            const handoffKey = item ? itemKey(item) : "";
            if (handoffKey && crossfadeHandoffKey === handoffKey && audioNext && audioNext.currentSrc) {
              const handed = yield handoffCrossfadeAudio(handoffKey);
              if (handed) {
                if (els.statusLine) els.statusLine.textContent = "\u6B63\u5728\u64AD\u653E";
                sendPlaybackStatus("playing");
                return;
              }
            }
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
            if (els.statusLine) els.statusLine.textContent = item ? "\u6B63\u5728\u52A0\u8F7D\u2026" : "";
            console.log("[playback] loadHostPlayback", item ? item.type + ":" + item.title : "(none)");
            if (!item) {
              yield sendPlaybackStatus("paused");
              activeLoadKey = "";
              return;
            }
            const loadingKey = itemKey(item);
            activeLoadKey = loadingKey;
            try {
              let url;
              if (item.type === "bilibili") {
                const bvid = String(item.bvid || item.id || "");
                const resolved = yield api(`/api/bilibili/resolve/${encodeURIComponent(bvid)}`);
                if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
                const candidates = resolved.audioUrls && resolved.audioUrls.length ? resolved.audioUrls.slice(0, 4) : [resolved.audioUrl];
                let played = false;
                for (const candidate of candidates) {
                  if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
                  audio.src = candidate;
                  audio.load();
                  try {
                    yield playWithAutoplayFallback();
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
                if (!played) throw new Error("Bilibili \u97F3\u9891\u64AD\u653E\u5931\u8D25\uFF0C\u5DF2\u8DF3\u8FC7");
              } else {
                const verified = yield loadVerifiedMusicSource(item, loadingKey, forceResolve);
                if (!verified) return;
                yield playWithAutoplayFallback();
              }
            } catch (error) {
              if (!state || !state.playback || itemKey(state.playback.current) !== loadingKey) return;
              console.log("[playback] load error", error && error.name, error && error.message ? error.message : String(error));
              if (error && error.name === "AbortError") {
                try {
                  if (!audio.paused) return;
                  if (audio.currentSrc) yield audio.play();
                } catch (ignored) {
                }
                return;
              }
              if (item.type === "music" && item.sourceKey !== "local" && item.audioUrl && !forceResolve && (yield retryCurrentPlayback(item, "\u539F\u64AD\u653E\u5730\u5740\u5931\u6548\uFF0C\u6B63\u5728\u81EA\u52A8\u6362\u6E90\u2026"))) return;
              if (item.type === "music" && item.sourceKey !== "local" && !sourceWorker) {
                yield api("/api/playback/status", {
                  method: "POST",
                  body: JSON.stringify({ status: "error", position: 0, duration: 0 })
                }).catch(() => {
                });
                hint(error.message);
                return;
              }
              yield failCurrentPlayback(item, error);
            } finally {
              if (activeLoadKey === loadingKey) activeLoadKey = "";
            }
          });
        }
        function handleAudioElementError() {
          return __async(this, null, function* () {
            if (!hostToken) return;
            if (activeLoadKey) return;
            const item = state && state.playback ? state.playback.current : null;
            const failedKey = itemKey(item);
            if (!item || !failedKey || failedKey !== playbackRecoveryKey || playbackFailureTimer) return;
            if (item.type === "music" && item.sourceKey !== "local" && (yield retryCurrentPlayback(item, "\u97F3\u9891\u5730\u5740\u65E0\u6CD5\u64AD\u653E\uFF0C\u6B63\u5728\u81EA\u52A8\u6362\u6E90\u2026"))) return;
            yield failCurrentPlayback(item, new Error("\u97F3\u9891\u683C\u5F0F\u6216\u64AD\u653E\u5730\u5740\u4E0D\u53EF\u7528"));
          });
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
            position = Math.max(position, (Date.now() - playback.startedAt) / 1e3);
          }
          return position;
        }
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
          const filtered = [];
          for (const entry of merged) {
            if (creditLineRe.test(entry.text) || creditLineCnRe.test(entry.text)) continue;
            filtered.push(entry);
          }
          return { lines: filtered, fallback };
        }
        function renderLyrics(position) {
          try {
            document.body.classList.toggle("nolyrics", !lyricLines.length && !lyricFallbackText.length);
            if (!state || !state.playback || !state.playback.current) {
              const boxEls2 = ensureLyricsBox();
              if (boxEls2) {
                for (let i = 0; i < boxEls2.length; i += 1) {
                  const text = i === LYRIC_BOX_ACTIVE_INDEX ? "\u7B49\u5F85\u6B4C\u8BCD" : "";
                  if (boxEls2[i].textContent !== text) boxEls2[i].textContent = text;
                }
              }
              if (els.lyricCurrent) els.lyricCurrent.classList.add("peek-idle");
              renderLmLines(-1);
              return;
            }
            const offsetSeconds = (Number(state && state.lyricsOffsetMs) || 0) / 1e3;
            const safePosition = Number.isFinite(position) ? position + offsetSeconds : 0;
            let active = -1;
            const boxEls = ensureLyricsBox();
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
                    const text = offset === 0 ? lyricFallbackText[1] || lyricFallbackText[0] || "\u6B4C\u8BCD" : lyricFallbackText[offset + 1] || "";
                    if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
                  }
                }
                renderLmLines(-1, lyricFallbackText);
              } else {
                if (boxEls) {
                  for (let i = 0; i < boxEls.length; i += 1) {
                    const text = i === LYRIC_BOX_ACTIVE_INDEX ? "\u6682\u65E0\u540C\u6B65\u6B4C\u8BCD" : "";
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
            if (active !== lyricsActiveIndex) {
              const previousTime = lyricsActiveIndex >= 0 && lyricLines[lyricsActiveIndex] ? Number(lyricLines[lyricsActiveIndex].time) : Number.NEGATIVE_INFINITY;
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
                  const html = line ? escapeHtml(line.text) + (line.trans ? '<br><span class="lyric-trans">' + escapeHtml(line.trans) + "</span>" : "") : "";
                  if (boxEls[i].innerHTML !== html) boxEls[i].innerHTML = html;
                } else {
                  const text = line ? line.text : "";
                  if (boxEls[i].textContent !== text) boxEls[i].textContent = text;
                }
              }
            }
            if (active >= 0) renderLmLines(active);
          } catch (error) {
          }
        }
        function loadLyrics(item, expectedKey) {
          return __async(this, null, function* () {
            lyricLines = [];
            lyricFallbackText = [];
            renderLyrics(0);
            if (!item || item.type !== "music") return;
            try {
              const response = yield fetch("/api/lyrics", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ item })
              });
              const data = yield response.json();
              if (lyricItemKey !== expectedKey) return;
              const parsed = parseLyrics(data.lyric);
              lyricLines = parsed.lines;
              lyricFallbackText = parsed.fallback;
              renderLyrics(currentPosition());
            } catch (error) {
              if (lyricItemKey === expectedKey) lyricLines = [];
            }
          });
        }
        function queueSubLine(item) {
          const artist = escapeHtml(item.artist || "\u672A\u77E5\u6B4C\u624B");
          const requester = escapeHtml(item.requesterName || "\u7528\u6237");
          return `${artist} \xB7 ${requester}\u70B9\u64AD`;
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
            row.innerHTML = `<span class="q-num">${escapeHtml(number)}</span><span class="q-meta"><strong>${escapeHtml(item.title)}</strong><small>${queueSubLine(item)}</small></span><span class="q-status">${escapeHtml(duration || "\u7B49\u5F85\u4E2D")}</span>`;
            rows.push(row);
          });
          return rows;
        }
        function renderQueue() {
          const items = Array.isArray(state && state.queue) ? state.queue : [];
          els.queueCount.textContent = `\u5171 ${items.length} \u9996`;
          els.queuePill.innerHTML = `<b>${items.length}</b>\u9996\u5F85\u64AD`;
          els.queuePill.classList.toggle("has", items.length > 0);
          const currentKey2 = itemKey(state && state.playback ? state.playback.current : null);
          const signature = currentKey2 + "|" + items.map((item) => String(item.songKey || item.id || "") + ":" + (item.pinned ? "1" : "0")).join("|");
          if (lastQueueSignatureSet && signature === lastQueueSignature) return;
          lastQueueSignature = signature;
          lastQueueSignatureSet = true;
          const rows = buildQueueRows(items);
          if (!rows.length) {
            els.queueList.innerHTML = '<li class="q-empty">\u8FD8\u6CA1\u6709\u4EBA\u70B9\u6B4C</li>';
            return;
          }
          els.queueList.innerHTML = "";
          rows.slice(0, 6).forEach((row) => els.queueList.append(row));
        }
        function renderQueueOverlay() {
          const items = Array.isArray(state && state.queue) ? state.queue : [];
          const rows = buildQueueRows(items);
          if (!rows.length) {
            els.queueOverlayList.innerHTML = '<li class="q-empty">\u8FD8\u6CA1\u6709\u4EBA\u70B9\u6B4C</li>';
            return;
          }
          els.queueOverlayList.innerHTML = "";
          rows.forEach((row) => els.queueOverlayList.append(row));
        }
        function renderCurrent() {
          const current = state && state.playback ? state.playback.current : null;
          if (current) {
            ensureWaveform(current);
            els.currentSource.textContent = current.type === "bilibili" ? "Bilibili \u97F3\u9891" : current.requesterId === "__popular__" ? `${current.sourceName || "\u97F3\u4E50"} \xB7 \u70ED\u95E8\u968F\u673A\u64AD\u653E` : `${current.sourceName || "\u97F3\u4E50"} \xB7 ${current.requesterName || "\u7528\u6237"}\u70B9\u64AD`;
            els.currentTitle.textContent = current.title;
            els.currentArtist.textContent = [current.artist, current.album].filter(Boolean).join(" \xB7 ");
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
              els.currentCover.innerHTML = "<span>\u266A</span>";
            }
          } else {
            ensureWaveform(null);
            els.currentSource.textContent = "\u6B63\u5728\u64AD\u653E";
            els.currentTitle.textContent = "\u623F\u95F4\u5DF2\u5C31\u7EEA";
            els.currentArtist.textContent = "\u7528\u624B\u673A\u626B\u7801\u70B9\u4E00\u9996\u6B4C";
            els.currentCover.innerHTML = '<img src="/default-cover.png" alt="">';
            els.currentCover.classList.add("has-art");
          }
        }
        const WAVE_GROUPS = [
          { bars: "#wbars", dot: "#wdot", fallbackWidth: 1120 },
          { bars: "#wbars2", dot: "#wdot2", fallbackWidth: 456 },
          { bars: "#wbars3", dot: "#wdot3", fallbackWidth: 760 }
        ];
        const waveGroups = [];
        let waveSeed = 20261027;
        function syntheticWave(count, seedBase) {
          let seed = seedBase;
          const rnd = () => {
            seed = seed * 1103515245 + 12345 & 2147483647;
            return seed / 2147483647;
          };
          const out = new Float32Array(count);
          let value = 0.5;
          for (let i = 0; i < count; i += 1) {
            const env = 0.5 + 0.22 * Math.sin(i * 0.031 + 1.2) + 0.16 * Math.sin(i * 0.17 + 0.4) + 0.09 * Math.sin(i * 0.53 + 2.8);
            const jitter = 0.5 + rnd() * 0.7;
            value = value * 0.45 + env * jitter * 0.55;
            out[i] = Math.max(0.12, Math.min(1, value));
          }
          return out;
        }
        const ECG_STYLE_SET = { plain: 1, wave: 1 };
        let progressStyle = "wave";
        let activeSkin = "wave";
        let lastProgressRatio = 0;
        function normalizeStyleKey(style) {
          const key = String(style || "").trim();
          return ECG_STYLE_SET[key] ? key : "wave";
        }
        function applyProgressStyle(style, random) {
          progressStyle = normalizeStyleKey(style);
          activeSkin = progressStyle;
          document.body.classList.toggle("progress-plain", activeSkin === "plain");
        }
        function applyWaveHeights() {
          for (let g = 0; g < waveGroups.length; g += 1) {
            const group = waveGroups[g];
            if (!group.items.length) continue;
            const values = group.fallback;
            for (let i = 0; i < group.items.length; i += 1) {
              const p = Math.max(0, Math.min(1, values[i] || 0));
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
            const width = bars.clientWidth || bars.parentElement && bars.parentElement.clientWidth || def.fallbackWidth;
            const count = Math.max(60, Math.min(150, Math.round(width / 7)));
            const fallback = syntheticWave(count, waveSeed + gi * 7717);
            const parts = [];
            for (let i = 0; i < count; i += 1) {
              parts.push(`<i style="height:${(12 + 88 * fallback[i]).toFixed(1)}%"></i>`);
            }
            bars.innerHTML = parts.join("");
            waveGroups.push({
              bars,
              dot,
              items: Array.prototype.slice.call(bars.children),
              fallback,
              lastCut: -1
            });
          });
          applyWaveHeights();
        }
        function ensureWaveform(current) {
          const key = itemKey(current);
          let h = 0;
          const str = String(key || "");
          for (let i = 0; i < str.length; i += 1) h = h * 31 + str.charCodeAt(i) | 0;
          waveSeed = 20261027 + h % 99991;
          buildWaveBars();
        }
        function renderWaveProgress(ratio) {
          const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
          lastProgressRatio = clamped;
          const percent = `${(clamped * 100).toFixed(2)}%`;
          document.body.style.setProperty("--yiqi-progress", percent);
          for (let g = 0; g < waveGroups.length; g += 1) {
            const group = waveGroups[g];
            if (group.dot) group.dot.style.left = percent;
            if (activeSkin !== "wave") continue;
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
          const pct = duration ? Math.min(100, position / duration * 100) : 0;
          const pctInt = Math.round(pct);
          if (pctInt !== lastProgressPercent) {
            lastProgressPercent = pctInt;
            els.progress.style.width = `${pctInt}%`;
          }
          renderWaveProgress(duration ? position / duration : 0);
          renderLyrics(position);
        }
        function renderVolume() {
          const el = els.volumeValue;
          if (!el) return;
          const muted = !!(audio && audio.muted);
          const raw = Number(state && state.volume);
          const value = Number.isFinite(raw) ? Math.max(0, Math.min(100, Math.round(raw))) : null;
          const text = muted ? "\u9759\u97F3" : value === null ? "--" : String(value);
          if (el.textContent !== text) el.textContent = text;
          if (els.volumeButton) {
            els.volumeButton.classList.toggle("is-muted", muted);
            const label = muted ? "\u53D6\u6D88\u9759\u97F3" : "\u9759\u97F3";
            if (els.volumeButton.getAttribute("aria-label") !== label) els.volumeButton.setAttribute("aria-label", label);
          }
        }
        function bindVolumeButton() {
          if (!els.volumeButton || els.volumeButton.dataset.bound) return;
          els.volumeButton.dataset.bound = "1";
          els.volumeButton.addEventListener("click", () => {
            if (!audio) return;
            audio.muted = !audio.muted;
            renderVolume();
          });
        }
        function bindPressFeedback(el) {
          if (!el || el.dataset.pressBound) return;
          el.dataset.pressBound = "1";
          el.addEventListener("click", () => {
            el.classList.remove("is-press");
            void el.offsetWidth;
            el.classList.add("is-press");
            setTimeout(() => el.classList.remove("is-press"), 520);
          });
        }
        function setStatNumber(el, value) {
          if (!el) return;
          const small = el.querySelector("small");
          const num = document.createTextNode(String(value));
          while (el.firstChild && el.firstChild !== small) el.removeChild(el.firstChild);
          el.insertBefore(num, small);
        }
        function renderState(nextState) {
          const previousCurrent = state && state.playback ? state.playback.current : null;
          state = nextState;
          const nextOverscan = Math.max(88, Math.min(100, Number(nextState && nextState.screenOverscan) || 100));
          if (nextOverscan !== screenOverscan) {
            screenOverscan = nextOverscan;
            try {
              applyTvResolutionScale();
            } catch (error) {
            }
            reportTvEnv();
          }
          applyLyricsLineCount();
          applyLyricsEffects();
          applyProgressStyle(state && state.progressStyle);
          applyLyricsPower();
          applyTheme(state && state.theme);
          const roomName = String(state && state.roomName || "\u4E00\u8D77\u542C");
          els.roomName.textContent = roomName;
          document.title = `${roomName} \xB7 \u4E00\u8D77\u542C TV`;
          applyPowerMode();
          renderSourceName();
          renderQualityTag();
          const online = Number(state && state.online) || 0;
          els.onlineCount.innerHTML = `<b>${online}</b>\u4EBA\u5728\u7EBF`;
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
          try {
            if (window.__yiqiBoot && window.__yiqiBoot.ready) window.__yiqiBoot.ready();
          } catch (error) {
          }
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
                  void audio.play().catch(() => {
                  });
                }
                sendPlaybackStatus("playing");
              } catch (error) {
              }
            }
          }
          const qualityTickNow = Number(state && state.qualityTick) || 0;
          if (qualityTickNow !== lastQualityTick) {
            lastQualityTick = qualityTickNow;
            const current2 = state && state.playback ? state.playback.current : null;
            if (current2 && state.playback.status === "playing") {
              hint("\u97F3\u8D28\u5DF2\u5207\u6362\uFF0C\u6B63\u5728\u91CD\u65B0\u52A0\u8F7D\u5F53\u524D\u6B4C\u66F2\u2026");
              void loadHostPlayback(current2, true);
            }
          }
          const lyricsOffsetTickNow = Number(state && state.lyricsOffsetTick) || 0;
          if (lyricsOffsetTickNow !== lastLyricsOffsetTick) {
            lastLyricsOffsetTick = lyricsOffsetTickNow;
            try {
              renderLyrics(currentPosition());
            } catch (error) {
            }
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
              els.statusLine.textContent = "\u5916\u7F51\u5F02\u5E38\uFF1A\u65E0\u6CD5\u8BBF\u95EE\u5916\u7F51\uFF0C\u8BF7\u68C0\u67E5\u7535\u89C6\u7F51\u7EDC";
            } else if (state.netStatus.checkedAt && !els.statusLine.textContent) {
              els.statusLine.textContent = "\u7F51\u7EDC\u6B63\u5E38";
            }
          }
          try {
            localStorage.setItem("yiqi-tv-theme", state && state.theme || "dark");
          } catch (error) {
          }
          const revision = Number(state && state.sourceRevision) || 0;
          if (hostToken && revision > lastServerSourceRevision) {
            lastServerSourceRevision = revision;
            void loadServerSource(revision);
          }
        }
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
            const ua = String(navigator.userAgent || "");
            const m = ua.match(/Chrome\/(\d+)/);
            if (m && Number(m[1]) > 0 && Number(m[1]) <= 72) {
              lmWeakDetected = true;
              return true;
            }
            const cores = navigator.hardwareConcurrency;
            const memory = navigator.deviceMemory;
            if (typeof cores === "number" && cores > 0 && cores <= 2) {
              lmWeakDetected = true;
              return true;
            }
            if (typeof memory === "number" && memory > 0 && memory <= 2) {
              lmWeakDetected = true;
              return true;
            }
          } catch (error) {
          }
          lmWeakDetected = false;
          return false;
        }
        function applyLyricsPower() {
          const mode = state && state.lyricsLowPower ? String(state.lyricsLowPower) : "auto";
          lmLowPower = mode === "on" || mode === "auto" && detectWeakDevice();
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
              try {
                el.remove();
              } catch (error) {
              }
            }
            lmLineEls = null;
          }
          if (els.lmLines) els.lmLines.innerHTML = "";
          try {
            renderLyrics(currentPosition());
          } catch (error) {
          }
        }
        function ensureLmLines() {
          if (lmLineEls) return lmLineEls;
          lmLineEls = [];
          for (let i = 0; i < lmVisibleLines; i += 1) {
            const offset = i - lmActiveIndex;
            const absOffset = Math.abs(offset);
            const depth = offset === 0 ? "current" : absOffset === 2 ? "dim far" : absOffset === 3 ? "dim far3" : absOffset >= 4 ? "dim far4" : "dim";
            const el = document.createElement(offset === 0 ? "strong" : "span");
            el.className = `lm-line ${depth}`;
            if (offset === 0) {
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
        function bindPeekLayers() {
          if (lyricsPeekBound) return;
          lyricsPeekBound = true;
        }
        function ensureLyricsBox() {
          if (!els.lyrics) return null;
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
            el.className = offset === 0 ? "lyric current" : offset < 0 ? "lyric prev" : "lyric next";
            els.lyrics.append(el);
            lyricsBoxEls.push(el);
          }
          return lyricsBoxEls;
        }
        function buildLmLineHtml(line) {
          if (!line) return "\u2026";
          return escapeHtml(line.text) + (line.trans ? '<br><span class="lm-trans">' + escapeHtml(line.trans) + "</span>" : "");
        }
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
            const source = lmFallbackText && lmFallbackText.length ? lmFallbackText : ["", "\u7B49\u5F85\u6B4C\u8BCD", ""];
            const texts = new Array(lmVisibleLines).fill("");
            texts[lmActiveIndex - 1] = source[0] || "";
            texts[lmActiveIndex] = source[1] || source[0] || "\u6B4C\u8BCD";
            texts[lmActiveIndex + 1] = source[2] || "";
            for (let i = 0; i < lmVisibleLines; i += 1) {
              setLmSlot(lmEls[i], i === lmActiveIndex, texts[i], i);
            }
            const activeEl = lmEls[lmActiveIndex];
            setLmSweep(activeEl, 1);
            return;
          }
          const activeLine = lyricLines[active];
          const playbackDuration = Number(state.playback.duration) || 0;
          const activeTime = Number(activeLine.time);
          const nextLine = lyricLines[active + 1];
          const nextTime = nextLine ? Number(nextLine.time) : playbackDuration > activeTime ? playbackDuration : activeTime + 5;
          const start = active - lmActiveIndex;
          for (let i = 0; i < lmVisibleLines; i += 1) {
            const idx = start + i;
            const lineAt = idx >= 0 && idx < lyricLines.length ? lyricLines[idx] : null;
            if (i === lmActiveIndex) {
              setLmSlot(lmEls[i], true, lineAt ? buildLmLineHtml(lineAt) : "\u2026", i);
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
          var _a;
          lmSweepRafId = 0;
          if (!lyricsModeOpen || !lmEffectsEnabled) return;
          lmSweepRafId = requestAnimationFrame(updateLmSweep);
          if (document.hidden) return;
          const step = lmLowPower ? 3 : 2;
          lmSweepFrame = (lmSweepFrame + 1) % step;
          if (lmSweepFrame !== 0) return;
          const el = lmLineEls && lmLineEls[lmActiveIndex];
          if (!el || !((_a = state == null ? void 0 : state.playback) == null ? void 0 : _a.current) || !lyricLines.length || lyricsActiveIndex < 0) return;
          const offsetSeconds = (Number(state && state.lyricsOffsetMs) || 0) / 1e3;
          const position = currentPosition() + offsetSeconds;
          const line = lyricLines[lyricsActiveIndex];
          const lineTime = Number(line.time);
          const duration = Number(state.playback.duration) || 0;
          const nextLine = lyricLines[lyricsActiveIndex + 1];
          const nextTime = nextLine ? Number(nextLine.time) : duration > lineTime ? duration : lineTime + 5;
          const span = Math.max(0.8, nextTime - lineTime);
          let progress = Math.max(0, Math.min(1, (position - lineTime) / span));
          const quant = lmLowPower ? 100 : 200;
          progress = Math.round(progress * quant) / quant;
          setLmSweep(el, progress);
        }
        let appliedLyricsBg = "";
        function startLyricsVideo(video) {
          if (!video || !video.src) return;
          try {
            const promise = video.play();
            if (promise && typeof promise.catch === "function") promise.catch(() => {
            });
          } catch (error) {
          }
        }
        function applyLyricsBg(url) {
          if (!els.lmBg) return;
          const opacityPercent = Math.max(0, Math.min(100, Number(state && state.lyricsBgOpacity) || 90));
          const ratio = opacityPercent / 100;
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
            video.addEventListener("ended", () => {
              try {
                video.currentTime = 0;
                startLyricsVideo(video);
              } catch (error) {
              }
            });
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
          els.lmTitle.textContent = current ? current.title : "\u2014";
          els.lmArtist.textContent = current ? String(current.artist || "") : "";
          const lmPlayerTitle = document.getElementById("lmPlayerTitle");
          const lmPlayerArtist = document.getElementById("lmPlayerArtist");
          if (lmPlayerTitle) lmPlayerTitle.textContent = current ? current.title : "\u2014";
          if (lmPlayerArtist) lmPlayerArtist.textContent = current ? String(current.artist || "") : "";
          const isBili = current && current.type === "bilibili";
          const cover = isBili ? biliCover(current && current.coverUrl) : proxiedCover(current && current.coverUrl);
          if (cover) {
            const onError = isBili ? "this.remove()" : "this.onerror=null;this.src='/default-cover.png'";
            els.lmCover.innerHTML = `<img src="${escapeHtml(cover)}" alt="" onerror="${onError}">`;
          } else {
            els.lmCover.innerHTML = "<span>\u266A</span>";
          }
        }
        function setLyricsButtonLabel(text) {
          const label = els.lyricsModeButton && els.lyricsModeButton.querySelector("#lyricsModeLabel");
          if (label) {
            label.textContent = text;
            return;
          }
          if (els.lyricsModeButton) els.lyricsModeButton.textContent = text;
        }
        function openLyricsMode() {
          lyricsModeOpen = true;
          els.lyricsMode.classList.add("active");
          els.lyricsMode.classList.add("entering");
          els.lyricsModeButton.classList.add("active");
          setLyricsButtonLabel("\u9000\u51FA\u6B4C\u8BCD");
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
          setLyricsButtonLabel("\u6B4C\u8BCD\u6A21\u5F0F");
          const video = els.lmBg && els.lmBg.querySelector("video");
          if (video) {
            try {
              video.pause();
            } catch (error) {
            }
          }
          try {
            renderLyrics(currentPosition());
          } catch (error) {
          }
        }
        function toggleLyricsMode() {
          if (lyricsModeOpen) closeLyricsMode();
          else openLyricsMode();
        }
        function updatePlayPauseIcon() {
          const playing = audio && !audio.paused && Boolean(audio.currentSrc);
          els.playPause.classList.toggle("is-playing", playing);
          els.playPause.setAttribute("aria-label", playing ? "\u6682\u505C" : "\u64AD\u653E");
        }
        function updateRepeatIcon() {
          renderRepeatButton(Boolean(state && state.repeatOne));
        }
        function applyDeviceVolume(percent) {
          const bridge = window.yiqiTv;
          if (!bridge || typeof bridge.setVolume !== "function") return;
          try {
            bridge.setVolume(Math.max(0, Math.min(100, Math.round(percent))));
          } catch (error) {
          }
          setTimeout(() => {
            try {
              const actual = bridge.getVolume && bridge.getVolume();
              if (typeof actual === "number" && actual >= 0 && actual <= 100 && hostToken) {
                api("/api/host/volume", { method: "POST", body: JSON.stringify({ volume: actual }) }).catch(() => {
                });
              }
            } catch (error) {
            }
          }, 350);
        }
        function reportDeviceVolume() {
          const bridge = window.yiqiTv;
          if (!bridge || typeof bridge.getVolume !== "function" || !hostToken) return;
          try {
            const actual = bridge.getVolume();
            if (typeof actual === "number" && actual >= 0 && actual <= 100) {
              api("/api/host/volume", { method: "POST", body: JSON.stringify({ volume: actual }) }).catch(() => {
              });
            }
          } catch (error) {
          }
        }
        function togglePlayPause() {
          return __async(this, null, function* () {
            try {
              if (audio.paused) {
                if (!audio.currentSrc && state && state.playback && state.playback.current) {
                  yield loadHostPlayback(state.playback.current);
                } else {
                  yield audio.play();
                }
              } else {
                audio.pause();
              }
            } catch (error) {
              hint(error.message);
            }
          });
        }
        function skipSong() {
          return __async(this, null, function* () {
            try {
              yield api("/api/playback/skip", { method: "POST" });
              hint("\u5DF2\u5207\u5230\u4E0B\u4E00\u9996");
            } catch (error) {
              hint(error.message);
            }
          });
        }
        function previousSong() {
          return __async(this, null, function* () {
            try {
              const data = yield api("/api/playback/previous", { method: "POST" });
              if (data.ok === false) hint(data.error || "\u6CA1\u6709\u4E0A\u4E00\u66F2");
            } catch (error) {
              hint(error.message);
            }
          });
        }
        function renderRepeatButton(repeatOne) {
          if (!els.repeatButton) return;
          els.repeatButton.classList.toggle("one", repeatOne);
          els.repeatButton.classList.toggle("active", repeatOne);
          els.repeatButton.setAttribute("aria-pressed", String(repeatOne));
          els.repeatButton.setAttribute("aria-label", repeatOne ? "\u5355\u66F2\u5FAA\u73AF" : "\u5217\u8868\u5FAA\u73AF");
        }
        function toggleRepeat() {
          return __async(this, null, function* () {
            const enabled = !(state && state.repeatOne);
            try {
              yield api("/api/playback/repeat", { method: "POST", body: JSON.stringify({ enabled }) });
              renderRepeatButton(enabled);
            } catch (error) {
              hint(error.message);
            }
          });
        }
        function refreshState() {
          return __async(this, null, function* () {
            try {
              const initial = yield api("/api/state", { cache: "no-store" });
              console.log("[init] state ok", initial && initial.playback && initial.playback.status);
              renderState(initial);
              setConnection(true);
              toast("\u5DF2\u5237\u65B0");
            } catch (error) {
              setConnection(false);
              hint(error.message);
            }
          });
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
        window.__yiqiTvAction = (action) => {
          try {
            if (window.__yiqiBoot && window.__yiqiBoot.dismiss) window.__yiqiBoot.dismiss();
          } catch (error) {
          }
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
            const now2 = Date.now();
            if (now2 - backExitArmedAt > 3e3) {
              backExitArmedAt = now2;
              hint("\u518D\u6309\u4E00\u6B21\u8FD4\u56DE\u952E\u9000\u51FA\u8F6F\u4EF6", 1500);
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
              els.sourceStatus.textContent = "\u6B63\u5728\u6253\u5F00\u6587\u4EF6\u9009\u62E9\u5668\u2026";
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
        function connectEvents() {
          const events = new EventSource("/api/events");
          let disconnectAt = 0;
          events.addEventListener("state", (event) => {
            try {
              renderState(JSON.parse(event.data));
              setConnection(true);
            } catch (error) {
            }
          });
          events.onopen = () => {
            disconnectAt = 0;
            setConnection(true);
          };
          events.onerror = () => {
            setConnection(false);
            disconnectAt = disconnectAt || Date.now();
            if (Date.now() - disconnectAt > 2e4) {
              try {
                location.reload();
              } catch (error) {
              }
            }
          };
        }
        function init() {
          return __async(this, null, function* () {
            let savedTheme = "dark";
            try {
              savedTheme = localStorage.getItem("yiqi-tv-theme") || "dark";
            } catch (error) {
            }
            applyTheme(savedTheme);
            applyTvResolutionScale();
            reportTvEnv();
            applyPowerMode();
            buildWaveBars();
            applyProgressStyle(progressStyle);
            console.log("[init] begin");
            // 启动兜底屏：8 秒内没拿到状态就切到「连不上」的说明，别让电视停在黑屏
            setTimeout(() => {
              if (!document.body.classList.contains("tv-ready")) {
                document.body.classList.add("tv-boot-fail");
              }
            }, 8000);
            try {
              yield establishHostSession();
              console.log("[init] session ok");
            } catch (error) {
              hint(error.message);
            }
            try {
              const initial = yield api("/api/state", { cache: "no-store" });
              console.log("[init] state ok", initial && initial.playback && initial.playback.status);
              renderState(initial);
              setConnection(true);
              document.body.classList.add("tv-ready");
              document.body.classList.remove("tv-boot-fail");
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
                  const duration = audio.duration;
                  if (Number.isFinite(duration) && duration > 0) {
                    const remaining = duration - (audio.currentTime || 0);
                    if (remaining > 0 && remaining <= PREBUFFER_AHEAD_SECONDS) void prebufferNextTrack();
                  }
                }
                statusTick += 1;
                if (statusTick % 4 === 0) statusTick = 0;
                if (statusTick === 0 && hostToken && !audio.paused && state && state.playback && state.playback.current) sendPlaybackStatus("playing");
              } catch (error) {
              }
            }, 250);
            setInterval(() => {
              try {
                const active = document.activeElement;
                const editable = active && (active.tagName === "TEXTAREA" || active.tagName === "INPUT" || active.isContentEditable);
                if (!editable && window.yiqiTv && typeof window.yiqiTv.setEditable === "function") {
                  window.yiqiTv.setEditable(false);
                }
              } catch (error) {
              }
            }, 1500);
          });
        }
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
            els.sourceStatus.textContent = `\u5DF2\u8BFB\u53D6 ${file.name}\uFF0C\u53EF\u4FDD\u5B58\u5E76\u542F\u7528`;
          }).catch((error) => {
            els.sourceStatus.textContent = `\u8BFB\u53D6\u6587\u4EF6\u5931\u8D25\uFF1A${error.message}`;
          });
        });
        els.sourceCodeInput.addEventListener("focusin", () => {
          if (window.yiqiTv && typeof window.yiqiTv.setEditable === "function") window.yiqiTv.setEditable(true);
        });
        els.sourceCodeInput.addEventListener("focusout", () => {
          if (window.yiqiTv && typeof window.yiqiTv.setEditable === "function") window.yiqiTv.setEditable(false);
        });
        const STALL_LIMIT_MS = 8e3;
        let stallLastTime = -1;
        let stallLastAt = Date.now();
        let stallAttempts = 0;
        let handoffWatchAt = 0;
        let pendingResumeAt = 0;
        let pendingResumeAtSetAt = 0;
        function resetStallWatch() {
          stallLastTime = -1;
          stallLastAt = Date.now();
          stallAttempts = 0;
        }
        function recoverStalledPlayback() {
          return __async(this, null, function* () {
            if (!audio || !audio.currentSrc) return;
            const at = Number(audio.currentTime) || 0;
            stallAttempts += 1;
            stallLastAt = Date.now();
            stallLastTime = at;
            console.log("[watchdog] stalled at", at.toFixed(1), "attempt", stallAttempts);
            if (stallAttempts >= 4) {
              hint("\u97F3\u9891\u957F\u65F6\u95F4\u65E0\u54CD\u5E94\uFF0C\u6B63\u5728\u8DF3\u8FC7\u8FD9\u9996\u2026");
              api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "stalled" }) }).catch(() => {
              });
              stallAttempts = 0;
              return;
            }
            try {
              if (stallAttempts === 1) {
                const duration = Number(audio.duration) || 0;
                try {
                  audio.currentTime = duration ? Math.min(at + 0.15, duration - 0.2) : at + 0.15;
                } catch (error) {
                }
                yield playWithAutoplayFallback();
                return;
              }
              if (stallAttempts === 3) {
                pendingResumeAt = Math.max(0, at - 0.5);
                pendingResumeAtSetAt = Date.now();
                const res = yield api("/api/playback/stall-downgrade", { method: "POST", body: "{}" });
                if (res && res.ok) {
                  const label = (LM_QUALITY_LABEL[res.playbackQuality] || res.playbackQuality || "").trim();
                  hint(label ? `\u7F51\u7EDC\u4E0D\u7A33\uFF0C\u5DF2\u5207\u5230 ${label} \u97F3\u8D28\u91CD\u64AD` : "\u7F51\u7EDC\u4E0D\u7A33\uFF0C\u5DF2\u964D\u4F4E\u97F3\u8D28\u91CD\u64AD");
                } else {
                  pendingResumeAt = 0;
                  hint("\u5DF2\u662F\u6700\u4F4E\u97F3\u8D28\u4ECD\u5361\u987F\uFF0C\u6B63\u5728\u8DF3\u8FC7\u8FD9\u9996\u2026");
                  yield api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "stalled" }) }).catch(() => {
                  });
                  stallAttempts = 0;
                }
                return;
              }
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
                try {
                  audio.currentTime = target;
                } catch (error) {
                }
              }, { once: true });
              yield playWithAutoplayFallback();
            } catch (error) {
              console.log("[watchdog] recover failed", error && error.message ? error.message : String(error));
            }
          });
        }
        function ensureAudioAudible() {
          if (!audio || audio.muted) return;
          if (crossfadePhase || crossfadeHandoffKey) return;
          const ratio = currentDeviceVolumeRatio();
          if (Math.abs((audio.volume || 0) - ratio) > 0.06) {
            console.log("[volume] restore", audio.volume, "->", ratio);
            try {
              audio.volume = ratio;
            } catch (error) {
            }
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
          if (crossfadeHandoffKey) {
            if (!handoffWatchAt) handoffWatchAt = now;
            if (now - handoffWatchAt > 2e4) {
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
        resetStallWatch();
        setInterval(tickStallWatch, 2e3);
        setTimeout(() => {
          try {
            focusButton(0);
          } catch (error) {
          }
        }, 800);
        audio.addEventListener("play", () => {
          if (els.statusLine) els.statusLine.textContent = "\u6B63\u5728\u64AD\u653E";
          sendPlaybackStatus("playing");
          updatePlayPauseIcon();
        });
        audio.addEventListener("playing", () => updatePlayPauseIcon());
        audio.addEventListener("pause", () => {
          if (!audio.error) sendPlaybackStatus("paused");
          updatePlayPauseIcon();
        });
        audio.addEventListener("waiting", () => els.playPause.classList.add("is-playing"));
        audio.addEventListener("loadedmetadata", () => {
          if (pendingResumeAt > 0 && Date.now() - pendingResumeAtSetAt < 2e4) {
            const target = pendingResumeAt;
            pendingResumeAt = 0;
            try {
              audio.currentTime = target;
            } catch (error) {
            }
          }
          sendPlaybackStatus(audio.paused ? "paused" : "playing");
        });
        audio.addEventListener("ended", () => __async(null, null, function* () {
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
              } catch (error) {
              }
              crossfadePhase = "";
              crossfadeHandoffKey = crossfadeNextKey;
              console.log("[crossfade] main audio ended during fade, handoff", crossfadeHandoffKey);
            }
            api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) }).catch((error) => hint(error.message));
            return;
          }
          const item = state && state.playback ? state.playback.current : null;
          const endedLikePreview = item && item.type === "music" && item.sourceKey !== "local" && (isThirtySecondPreview(audio.duration) || isThirtySecondPreview(audio.currentTime));
          if (endedLikePreview && activeResolvedSource && previewRejectedSources.size < 5) {
            previewRejectedSources.add(activeResolvedSource);
            hint(`\u300A${item.title}\u300B\u5B9E\u9645\u53EA\u64AD\u653E\u4E86 30 \u79D2\uFF0C\u6B63\u5728\u6362\u5E73\u53F0\u67E5\u627E\u5B8C\u6574\u7248\u672C\u2026`);
            yield loadHostPlayback(item, true);
            return;
          }
          api("/api/playback/ended", { method: "POST", body: JSON.stringify({ reason: "ended" }) }).catch((error) => hint(error.message));
        }));
        audio.addEventListener("error", () => {
          void handleAudioElementError();
        });
        window.addEventListener("error", (event) => {
          console.error("[page-error]", event && event.message, event && event.error && event.error.stack ? event.error.stack : "");
          toast("\u9875\u9762\u9519\u8BEF\uFF1A" + String(event && event.message || "\u672A\u77E5\u9519\u8BEF"), 5e3);
        });
        window.addEventListener("unhandledrejection", (event) => {
          const reason = event && event.reason;
          toast("\u64CD\u4F5C\u5931\u8D25\uFF1A" + String(reason && reason.message || reason || "\u672A\u77E5\u9519\u8BEF"), 5e3);
        });
        document.addEventListener("keydown", (event) => {
          const now = Date.now();
          if (now - lastRemoteKeyAt < REMOTE_KEY_DEBOUNCE_MS) {
            event.preventDefault();
            return;
          }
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
    }
  });
  require_tv_host_src();
})();
