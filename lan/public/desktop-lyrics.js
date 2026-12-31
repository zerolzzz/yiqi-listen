/* ============================================================
   一起听 · 桌面歌词页面主体（YAQMC DesktopSurface 1:1 移植）
   ------------------------------------------------------------
   来源（YAQMC，AGPL-3.0，见 LICENSE-AGPL-3.0.txt / THIRD_PARTY_NOTICES.md）：
     src/surfaces/LyricsSurfaceApp.tsx   DesktopSurface / SurfaceLine / SurfaceWord / SurfaceControls / useSurfaceHover
     src/application/lyrics-surface-visual.ts   surfaceVisualActive / drivePercentageClock / freezePercentageClock
     src/application/lyrics-surface-interaction.ts   pointerInsideSurface / visibleSurfaceInteractionState
     src/application/lyrics-timing.ts   selectLyricCursor / nextLyricBoundaryMs / wordProgress
     src/application/lyrics-surface-runtime.ts   projectSurfaceLyrics
     src/application/lyrics-presentation.ts   shouldShowLyricSecondary

   一起听适配（React → 原生 DOM，其余逻辑逐条对应）：
   1. 数据源仍是 LAN 服务端：/api/state + SSE + /api/lyrics，用「服务端
      position + 本地单调时钟外推」得到当前位置（positionNow）。
   2. lyrics.js 解析出的行（秒）转成 YAQMC 的 LyricDocument（毫秒），
      署名行没有 words → 整行文本；其余行用 words 逐字渲染。
   3. 逐字进度不再每帧写样式：当前字开始时把 --word-progress 交给 CSS
      过渡（drivePercentageClock），并起一次 WAAPI 上浮（jump）；暂停冻结、
      隐藏停表（surfaceVisualActive）。到下一个行/字边界再重算。
   4. 三个独立概念：可见性（窗口由主进程管）、交互（prefs.locked ↔
      passive-locked / interactive）、呈现（数据属性 + 样式变量）。
      锁定时控制条不挂载（与 YAQMC React 条件渲染一致）。
   5. 窗口拖拽/缩放：表面走一起听旧的指针位移协议（drag-begin/move/end 与
      resize-begin/move/end），控制条里的把手是 YAQMC 的 .yaqmc-drag
      （原生 -webkit-app-region: drag）。
   ============================================================ */
(() => {
  "use strict";

  const LYRICS = window.YiqiLyrics;

  const root = document.documentElement;
  const surfaceRoot = document.getElementById("surfaceRoot");
  const surface = document.getElementById("surface");
  const content = document.getElementById("content");
  const resizeGrip = document.getElementById("resizeGrip");
  // r72 · 歌词岛（YAQMC IslandSurface 风格）节点；桌面歌词样式下整块 hidden。
  const island = document.getElementById("island");
  const islandControls = document.getElementById("islandControls");
  const islandLineCollapsed = document.getElementById("islandLineCollapsed");
  const islandLineExpanded = document.getElementById("islandLineExpanded");
  const islandSub = document.getElementById("islandSub");
  const islandNext = document.getElementById("islandNext");
  const islandTitle = document.getElementById("islandTitle");
  const islandArtist = document.getElementById("islandArtist");
  const islandProgress = document.getElementById("islandProgress");

  /* ---------- 与主进程的桥 ---------- */

  const bridge = window.chrome && window.chrome.webview ? window.chrome.webview : null;

  /** 页面 → 主进程。浏览器里打开时没有桥，静默忽略。 */
  function postToHost(payload) {
    if (!bridge || typeof bridge.postMessage !== "function") return false;
    try {
      bridge.postMessage(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  /* ---------- 偏好（字号 / 材质 / 锁定 / 布局），主进程是唯一持久化方 ---------- */

  const prefs = {
    locked: false,
    hasBackground: false,
    fontScale: 1,
    // r74 · 歌词岛自己的字号档位（0.8–1.9，默认 1）。桌面样式的 fontScale 是给「按窗高自适应」的大字
    // 桌面歌词调的（有人会压到 50% 把 ~97px 的大字收小），直接套到固定 520 宽的岛上会把 24px 缩成 12px；
    // 两套样式各管各的档位（r78 起歌词窗不再有右键菜单，档位由主进程偏好下发 / 调试钩子调整）。
    islandFontScale: 1,
    // 材质档位：none / blur / acrylic 靠主进程的原生合成；solid 档由页面
    // 自己画半透明底板（映射 YAQMC 的 data-presentation-background）。
    material: "none",
    materialOpacity: 0.62,
    yieldToFullscreen: true,
    yielded: false,
    probeAvailable: false,
    // YAQMC 桌面歌词默认「当前行 + 下一行」；可切单行。
    lineMode: "double",
    // r72 · 样式：'desktop' 桌面歌词（默认）/ 'island' 歌词岛（520×156 圆角胶囊，悬停展开 140px）。
    surfaceStyle: "desktop",
  };

  function isIslandMode() {
    return prefs.surfaceStyle === "island";
  }

  const MATERIALS = ["none", "blur", "acrylic", "solid"];

  let reducedMotion = false;
  try {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion = query.matches;
    query.addEventListener("change", (event) => {
      reducedMotion = event.matches;
    });
  } catch {}
  function prefersReducedMotion() {
    try {
      return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      return reducedMotion;
    }
  }

  /* ============================================================
     YAQMC lyrics-surface-visual.ts：可见性驱动的视觉时钟
     ============================================================ */

  const MAX_CSS_CLOCK_MS = 2500;

  function surfaceVisualActive() {
    if (document.visibilityState === "hidden") return false;
    if (root.dataset.surfaceVisual === "idle") return false;
    if (root.dataset.compositorProbe === "no-surface-anim") return false;
    return true;
  }

  function syncSurfaceVisualDataset() {
    if (document.visibilityState === "hidden") {
      root.dataset.surfaceVisual = "idle";
    } else if (root.dataset.surfaceVisual === "idle") {
      // YAQMC 宿主在窗口重新可见时会清掉 idle；独立页面自己清，否则隐藏一次后
      // 时钟永远停在冻结态。
      delete root.dataset.surfaceVisual;
    }
  }

  function subscribeSurfaceVisualActive(onChange) {
    const notify = () => {
      syncSurfaceVisualDataset();
      onChange();
    };
    syncSurfaceVisualDataset();
    document.addEventListener("visibilitychange", notify);
    window.addEventListener("yaqmc-surface-visual", notify);
    return () => {
      document.removeEventListener("visibilitychange", notify);
      window.removeEventListener("yaqmc-surface-visual", notify);
    };
  }

  function drivePercentageClock(node, property, from01, remainingMs, maxDurationMs = MAX_CSS_CLOCK_MS) {
    if (!node) return;
    const from = `${Math.max(0, Math.min(1, from01)) * 100}%`;
    node.style.transition = "none";
    node.style.setProperty(property, from);
    void node.offsetWidth;
    if (
      !surfaceVisualActive() ||
      !Number.isFinite(remainingMs) ||
      remainingMs <= 16 ||
      remainingMs > maxDurationMs
    )
      return;
    node.style.transition = `${property} ${Math.round(remainingMs)}ms linear`;
    node.style.setProperty(property, "100%");
  }

  function freezePercentageClock(node, property, value01) {
    if (!node) return;
    node.style.transition = "none";
    node.style.setProperty(property, `${Math.max(0, Math.min(1, value01)) * 100}%`);
  }

  /* ============================================================
     YAQMC lyrics-timing.ts + lyrics-surface-runtime.ts：游标与投影
     ============================================================ */

  function effectiveLineEnd(doc, lineIndex) {
    const line = doc.lines[lineIndex];
    if (!line) return 0;
    if (line.endMs !== null && line.endMs !== undefined) return line.endMs;
    const nextTimedLine = doc.lines
      .slice(lineIndex + 1)
      .find((candidate) => candidate.startMs !== null && candidate.startMs !== undefined);
    return nextTimedLine ? nextTimedLine.startMs : Number.POSITIVE_INFINITY;
  }

  function nextLyricBoundaryMs(doc, rawPositionMs) {
    if (!doc || doc.syncMode === "unsynchronized" || !Number.isFinite(rawPositionMs)) return null;
    const offsetMs = doc.metadata.offsetMs;
    const lyricTimeMs = rawPositionMs - offsetMs;
    let nextBoundary = Number.POSITIVE_INFINITY;
    const consider = (boundary) => {
      if (Number.isFinite(boundary) && boundary > lyricTimeMs && boundary < nextBoundary) {
        nextBoundary = boundary;
      }
    };
    doc.lines.forEach((line, lineIndex) => {
      if (line.startMs !== null && line.startMs !== undefined) consider(line.startMs);
      consider(effectiveLineEnd(doc, lineIndex));
      line.words.forEach((word) => {
        consider(word.startMs);
        consider(word.endMs);
      });
    });
    if (!Number.isFinite(nextBoundary)) return null;
    const rawBoundary = nextBoundary + offsetMs;
    return Number.isFinite(rawBoundary) ? rawBoundary : null;
  }

  function selectLyricCursor(doc, rawPositionMs) {
    if (!doc || doc.syncMode === "unsynchronized") {
      return { lineIndex: -1, wordIndex: -1, line: null, word: null };
    }
    const positionMs = rawPositionMs - doc.metadata.offsetMs;
    const lineIndex = doc.lines.findIndex((line, index) => {
      if (line.startMs === null || line.startMs === undefined) return false;
      return positionMs >= line.startMs && positionMs < effectiveLineEnd(doc, index);
    });
    if (lineIndex < 0) return { lineIndex: -1, wordIndex: -1, line: null, word: null };
    const line = doc.lines[lineIndex] || null;
    if (!line) return { lineIndex: -1, wordIndex: -1, line: null, word: null };
    const wordIndex = line.words.findIndex(
      (word) => positionMs >= word.startMs && positionMs < word.endMs
    );
    return {
      lineIndex,
      wordIndex,
      line,
      word: wordIndex >= 0 ? line.words[wordIndex] || null : null,
    };
  }

  function wordProgress(word, positionMs) {
    const duration = Math.max(1, word.endMs - word.startMs);
    return Math.max(0, Math.min(1, (positionMs - word.startMs) / duration));
  }

  function projectSurfaceLyrics(doc, positionMs, timingOffsetMs) {
    if (!doc) return { current: null, next: null, wordIndex: -1 };
    const cursor = selectLyricCursor(doc, positionMs + timingOffsetMs);
    if (!cursor.line && doc.syncMode !== "unsynchronized") {
      // 行与行之间的空隙（yrc 显式行尾）：保留刚唱完的那一行，逐字全部完成。
      const lyricPositionMs = positionMs + timingOffsetMs - doc.metadata.offsetMs;
      let previousLineIndex = -1;
      for (let index = 0; index < doc.lines.length; index += 1) {
        const startMs = doc.lines[index] && doc.lines[index].startMs;
        if (startMs !== null && startMs !== undefined && startMs <= lyricPositionMs) {
          previousLineIndex = index;
        }
      }
      if (previousLineIndex >= 0) {
        const previous = doc.lines[previousLineIndex] || null;
        return {
          current: previous,
          next: doc.lines[previousLineIndex + 1] || null,
          wordIndex: previous ? previous.words.length : -1,
        };
      }
    }
    return {
      current: cursor.line,
      next: cursor.lineIndex >= 0 ? doc.lines[cursor.lineIndex + 1] || null : null,
      wordIndex: cursor.wordIndex,
    };
  }

  /* ============================================================
     YAQMC lyrics-presentation.ts：shouldShowLyricSecondary
     ============================================================ */

  /** A letter outside the Latin script (Han, kana, Hangul, Cyrillic, Thai…); marks and punctuation never count. */
  const NON_LATIN_LETTER = /(?!\p{Script=Latin})\p{L}/u;

  function comparableLyricText(value) {
    return String(value).normalize("NFC").replace(/\s+/gu, " ").trim().toLocaleLowerCase();
  }

  /**
   * `show` only reveals provider data; it never generates text. `auto` hides a romanization of
   * Latin-script lines (English, Vietnamese with its tone marks, …) because it would be redundant.
   */
  function shouldShowLyricSecondary(mode, value, primary, kind) {
    if (!value || !String(value).trim() || mode === "hide") return false;
    if (comparableLyricText(value) === comparableLyricText(primary)) return false;
    if (mode === "show") return true;
    return kind === "translation" || NON_LATIN_LETTER.test(primary);
  }

  /* ============================================================
     播放状态：锚点 + 本地时钟外推（沿用一起听旧版桌面歌词）
     ============================================================ */

  const playback = {
    current: null,
    status: "idle",
    position: 0,
    duration: 0,
    local: 0,
    sourceName: "",
    // r79 · 控制台上传的自定义默认专辑封面 URL（没设置时为空串）：歌曲没封面时岛封面用它
    defaultCoverUrl: "",
    // 服务端时间基准：外推只依赖本机单调时钟，不假设两端 Date.now() 相等。
    serverTime: 0,
    syncedAt: 0,
  };

  let stateLoaded = false;
  let lastUpdatedAt = 0;

  function itemKey(item) {
    return `${(item && item.type) || "music"}:${(item && item.sourceKey) || "unknown"}:${(item && (item.id || item.bvid)) || ""}`;
  }

  /**
   * 时间锚点：服务端给 position，本地给单调时钟。
   * 服务端每次播放状态变化都会刷新 updatedAt 并广播，SSE 一到就重设锚点；
   * 两次广播之间用 performance.now() 外推，所以歌词不会卡在整秒上。
   */
  function positionNow() {
    if (playback.status !== "playing") return playback.position;
    // 睡眠 / 后台节流期间 performance.now() 继续走，drift 可能到几百秒，
    // 不夹住会把歌词直接钳到片尾。门槛 8s（> 一个心跳周期）。
    const drift = Math.min(8, Math.max(0, (performance.now() - playback.local) / 1000));
    let position = playback.position + drift;
    if (playback.duration > 0) position = Math.min(position, playback.duration);
    return position;
  }

  function isPlaying() {
    return playback.status === "playing";
  }

  function estimatedPositionMs() {
    return Math.max(0, positionNow() * 1000);
  }

  /* ============================================================
     歌词文档：一起听 lyrics.js（秒）→ YAQMC LyricDocument（毫秒）
     ============================================================ */

  let surfaceDocument = null;
  let docRevision = 0;
  let lyricKey = "";
  let lyricAttempts = 0;
  let lyricRetryTimer = 0;

  function assignDocument(doc) {
    surfaceDocument = doc;
    docRevision += 1;
  }

  function buildDocument(parsedLines, key) {
    const lines = [];
    for (let index = 0; index < parsedLines.length; index += 1) {
      const src = parsedLines[index] || {};
      const text = String(src.text || "");
      if (!text.trim()) continue;
      const startMs = Math.max(0, Math.round((Number(src.time) || 0) * 1000));
      const rawEnd = Math.round((Number(src.end) || 0) * 1000);
      const endMs = rawEnd > startMs ? rawEnd : null;
      const words = [];
      // 署名行（作词/作曲/编曲…）没有逐字时间轴：整行文本渲染，和 YAQMC 的行级行一致。
      if (!src.credit && Array.isArray(src.words)) {
        for (const raw of src.words) {
          const seg = String((raw && raw.text) || "");
          if (!seg) continue;
          let ws = Math.round(Number(raw.start) * 1000);
          let we = Math.round(Number(raw.end) * 1000);
          if (!Number.isFinite(ws) || ws < 0) ws = startMs;
          if (!Number.isFinite(we) || we < ws) we = ws;
          words.push({ text: seg, startMs: ws, endMs: we });
        }
      }
      lines.push({
        id: `${key}#${lines.length}`,
        text,
        startMs,
        endMs,
        words,
        translation: src.trans ? String(src.trans) : undefined,
        romanization: undefined,
        credit: Boolean(src.credit),
      });
    }
    return {
      songId: key,
      // lyrics.js 给非署名行补了伪逐字（estimateWords），有 words 就按逐字路径渲染。
      syncMode: lines.some((line) => line.words.length) ? "word" : "line",
      metadata: { offsetMs: 0 },
      lines,
    };
  }

  function applyState(state) {
    if (!state || typeof state !== "object") return;
    const firstState = !stateLoaded;
    stateLoaded = true;
    const pb = state.playback || {};
    const current = pb.current || null;
    const key = itemKey(current);
    const prevStatus = playback.status;

    playback.current = current;
    playback.status = String(pb.status || "idle");
    playback.duration = Math.max(0, Number(pb.duration) || 0);
    playback.sourceName = String(state.sourceName || "");
    const nextDefaultCover = String(state.defaultCoverUrl || "");
    const defaultCoverChanged = nextDefaultCover !== playback.defaultCoverUrl;
    playback.defaultCoverUrl = nextDefaultCover;
    const serverNow = Number(state.serverTime) || 0;
    if (serverNow) {
      playback.serverTime = serverNow;
      playback.syncedAt = Date.now();
    }

    // 时间锚点只在 updatedAt 严格变新时才重设：/api/state 首次拉取与第一次 SSE
    // 往往带同一份 playback，无条件重设会把歌词往后跳一下。
    const updatedAt = Number(pb.updatedAt) || 0;
    const freshAnchor = updatedAt <= 0 || updatedAt > lastUpdatedAt;
    if (updatedAt > 0) lastUpdatedAt = updatedAt;

    if (freshAnchor) {
      let position = Math.max(0, Number(pb.position) || 0);
      // 服务端广播里的 position 是主机上次上报时的位置，用 updatedAt 补回报延迟。
      if (playback.status === "playing" && updatedAt > 0) {
        const lag = playback.serverTime
          ? (playback.serverTime + (Date.now() - playback.syncedAt) - updatedAt) / 1000
          : (Date.now() - updatedAt) / 1000;
        if (lag > 0 && lag < 8) position += lag;
      }
      // 开播头几秒主机的 position 可能还是 0，用 startedAt 补一下。
      if (playback.status === "playing" && position <= 0 && Number(pb.startedAt) > 0) {
        const nowOnServer = playback.serverTime
          ? playback.serverTime + (Date.now() - playback.syncedAt)
          : Date.now();
        const elapsed = (nowOnServer - Number(pb.startedAt)) / 1000;
        if (elapsed > 0 && elapsed < 8) position = elapsed;
      }
      if (playback.duration > 0) position = Math.min(position, playback.duration);
      playback.position = position;
      playback.local = performance.now();
    }

    if (key !== lyricKey) {
      lyricKey = key;
      assignDocument(null);
      lyricAttempts = 0;
      if (lyricRetryTimer) {
        window.clearTimeout(lyricRetryTimer);
        lyricRetryTimer = 0;
      }
      void loadLyrics(current, key);
    }

    if (freshAnchor || playback.status !== prevStatus || firstState || defaultCoverChanged) {
      refreshProjection(true);
      scheduleBoundary();
    }
  }

  async function loadLyrics(item, expectedKey) {
    if (!item || item.type !== "music") {
      refreshProjection(true);
      return;
    }
    let data = null;
    try {
      const response = await fetch("/api/lyrics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item }),
      });
      if (response.ok) data = await response.json();
    } catch {
      data = null;
    }
    // 请求往返期间可能已经切歌了，这份结果直接丢掉，避免串台。
    if (lyricKey !== expectedKey) return;

    let parsed = null;
    try {
      parsed =
        LYRICS && typeof LYRICS.parse === "function"
          ? LYRICS.parse({
              lyric: (data && data.lyric) || "",
              tlyric: (data && data.tlyric) || "",
              yrc: (data && data.yrc) || "",
              ytlrc: (data && data.ytlrc) || "",
              title: (item && item.title) || "",
              translationEnabled: !data || data.translationEnabled !== false,
            })
          : null;
    } catch {
      parsed = null;
    }

    const rawLines = parsed && Array.isArray(parsed.lines) ? parsed.lines : [];
    assignDocument(rawLines.length ? buildDocument(rawLines, expectedKey) : null);

    // 平台偶尔要过几秒才有词，网络临时失败也一样，给两次重试机会（3 × 6s ≈ 18s）。
    if ((!rawLines.length || !data) && lyricAttempts < 3) {
      lyricAttempts += 1;
      lyricRetryTimer = window.setTimeout(() => {
        lyricRetryTimer = 0;
        if (lyricKey === expectedKey) void loadLyrics(item, expectedKey);
      }, 6000);
    }

    refreshProjection(true);
    scheduleBoundary();
  }

  /* ============================================================
     表面渲染（对应 DesktopSurface / SurfaceLine / SurfaceWord）
     ============================================================ */

  let surfaceProjection = { current: null, next: null, wordIndex: -1 };
  let wordNodes = [];
  let wordAnimations = [];
  let renderedSig = "";
  let lastPlaying = null;

  const PRESENTATION_OFFSET_MS = 0; // YAQMC lyrics.timingOffsetMs（一起听不设全局偏移）
  const WORD_EFFECT_JUMP = true; // YAQMC 默认 wordEffect: 'jump'（逐字跳动）

  function lineIndexOf(line) {
    if (!surfaceDocument || !line) return -1;
    return surfaceDocument.lines.indexOf(line);
  }

  function contentSig() {
    const cur = surfaceProjection.current;
    const nxt = surfaceProjection.next;
    return [
      docRevision,
      prefs.lineMode,
      prefs.locked ? "1" : "0",
      lineIndexOf(cur),
      prefs.lineMode === "double" ? lineIndexOf(nxt) : -1,
      cur ? cur.translation || "" : "",
      nxt && prefs.lineMode === "double" ? nxt.translation || "" : "",
    ].join("\u0001");
  }

  function cancelWordAnimations() {
    for (const animation of wordAnimations) {
      try {
        animation.cancel();
      } catch {}
    }
    wordAnimations = [];
  }

  function buildLineElement(line, active) {
    const el = document.createElement("span");
    el.className = "lyrics-surface__line";
    if (active) el.dataset.active = "true";
    el.dataset.lineId = line.id;

    const primary = document.createElement("span");
    primary.className = "lyrics-surface__primary";
    const useWords =
      active && surfaceDocument && surfaceDocument.syncMode === "word" && line.words.length > 0;
    if (useWords) {
      for (const word of line.words) {
        const node = document.createElement("span");
        node.className = "surface-word";
        node.style.setProperty("--word-progress", "0%");
        const base = document.createElement("span");
        base.textContent = word.text;
        const overlay = document.createElement("span");
        overlay.setAttribute("aria-hidden", "true");
        overlay.textContent = word.text;
        node.append(base, overlay);
        primary.appendChild(node);
        wordNodes.push({ node, word });
      }
    } else {
      primary.textContent = line.text;
    }
    el.appendChild(primary);

    if (shouldShowLyricSecondary("auto", line.translation, line.text, "translation")) {
      const small = document.createElement("small");
      small.textContent = line.translation;
      el.appendChild(small);
    }
    return el;
  }

  function renderContent() {
    cancelWordAnimations();
    wordNodes = [];
    const cur = surfaceProjection.current;
    const nxt = surfaceProjection.next;
    if (!cur) {
      // r78 · 没歌 / 暂无同步歌词时留空：不再画占位文案（用户要求删掉默认没歌时显示的文字）
      content.replaceChildren();
      scheduleSurfaceFit();
      return;
    }
    const frag = document.createDocumentFragment();
    frag.appendChild(buildLineElement(cur, true));
    if (prefs.lineMode === "double" && nxt && nxt !== cur) {
      frag.appendChild(buildLineElement(nxt, false));
    }
    content.replaceChildren(frag);
    applyWords();
    // 内容换了就重新量一遍字号（换句 / 换行数 / 切单双行都走这里）
    scheduleSurfaceFit();
  }

  /** 对应 SurfaceWord 的 useEffect(apply)：按当前位置给每个字定态、驱动 CSS 时钟与上浮。 */
  function applyWords() {
    cancelWordAnimations();
    if (!wordNodes.length) return;
    const docOffsetMs =
      surfaceDocument && surfaceDocument.metadata ? surfaceDocument.metadata.offsetMs : 0;
    const position = estimatedPositionMs() + PRESENTATION_OFFSET_MS - docOffsetMs;
    const playing = isPlaying();
    const visualActive = surfaceVisualActive();
    const jump = WORD_EFFECT_JUMP && !prefersReducedMotion();
    for (const { node, word } of wordNodes) {
      const progress = position >= word.endMs ? 1 : wordProgress(word, position);
      node.dataset.state =
        progress >= 1 ? "complete" : position >= word.startMs ? "current" : "future";
      const remaining = Math.max(0, word.endMs - position);
      if (node.dataset.state !== "current" || !playing || !visualActive) {
        freezePercentageClock(node, "--word-progress", progress);
      } else {
        drivePercentageClock(
          node,
          "--word-progress",
          progress,
          remaining,
          word.endMs - word.startMs
        );
      }
      if (
        jump &&
        visualActive &&
        node.dataset.state === "current" &&
        typeof node.animate === "function"
      ) {
        const animation = node.animate(
          [
            { transform: "translateY(0)" },
            { transform: "translateY(-0.1em)", offset: 0.35 },
            { transform: "translateY(0)" },
          ],
          { duration: Math.max(1, word.endMs - word.startMs), easing: "ease-in-out" }
        );
        animation.currentTime = Math.max(0, position - word.startMs);
        if (!playing) animation.pause();
        wordAnimations.push(animation);
      }
    }
  }

  function refreshProjection(force) {
    const positionMs = estimatedPositionMs();
    const projected = projectSurfaceLyrics(surfaceDocument, positionMs, PRESENTATION_OFFSET_MS);
    const wordChanged = projected.wordIndex !== surfaceProjection.wordIndex;
    surfaceProjection = projected;
    const playing = isPlaying();
    updateToggleIcon(playing);
    // r72 · 歌词岛（桌面样式下 isIslandMode() 为 false，直接返回，不碰 DOM）
    updateIsland();
    const sig = contentSig();
    if (sig !== renderedSig) {
      renderedSig = sig;
      renderContent();
      lastPlaying = playing;
      return;
    }
    if (force || wordChanged || playing !== lastPlaying) {
      applyWords();
    }
    lastPlaying = playing;
  }

  /* ---------- 边界定时器：到下一个行/字边界再重算（YAQMC useProjectedLyrics） ---------- */

  let boundaryTimer = 0;

  function scheduleBoundary() {
    if (boundaryTimer) {
      window.clearTimeout(boundaryTimer);
      boundaryTimer = 0;
    }
    if (!surfaceDocument || !isPlaying() || !surfaceVisualActive()) return;
    const rawPositionMs = estimatedPositionMs() + PRESENTATION_OFFSET_MS;
    const rawBoundary = nextLyricBoundaryMs(surfaceDocument, rawPositionMs);
    if (rawBoundary === null) return;
    const delayMs = Math.min(500, Math.max(16, rawBoundary - rawPositionMs + 8));
    boundaryTimer = window.setTimeout(() => {
      boundaryTimer = 0;
      refreshProjection(false);
      scheduleBoundary();
    }, delayMs);
  }

  /* ============================================================
     YAQMC useSurfaceHover + visibleSurfaceInteractionState
     ============================================================ */

  let hovered = false;
  let leaveTimer = 0;

  function cancelLeave() {
    if (leaveTimer !== 0) {
      window.clearTimeout(leaveTimer);
      leaveTimer = 0;
    }
  }

  function interactive() {
    return !prefs.locked;
  }

  function pointerInsideSurface(clientX, clientY) {
    let hit = null;
    try {
      hit = document.elementFromPoint(clientX, clientY);
    } catch {
      hit = null;
    }
    if (hit && (surface === hit || surface.contains(hit))) return true;
    const rect = surface.getBoundingClientRect();
    return (
      clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom
    );
  }

  function interactionStateName() {
    if (prefs.locked) return "visible-passive-locked";
    return hovered ? "visible-interactive-hover" : "visible-interactive-idle";
  }

  function setHovered(next) {
    const value = Boolean(next) && interactive();
    if (value === hovered) return;
    hovered = value;
    applyInteractionState();
  }

  function confirmPointer(clientX, clientY) {
    if (!interactive()) return false;
    if (!pointerInsideSurface(clientX, clientY)) return false;
    cancelLeave();
    setHovered(true);
    return true;
  }

  surface.addEventListener("pointerenter", (event) => {
    confirmPointer(event.clientX, event.clientY);
    cancelLeave();
    if (interactive()) setHovered(true);
  });
  surface.addEventListener("pointermove", (event) => {
    confirmPointer(event.clientX, event.clientY);
  });
  surface.addEventListener("pointerleave", (event) => {
    const x = event.clientX;
    const y = event.clientY;
    cancelLeave();
    leaveTimer = window.setTimeout(() => {
      leaveTimer = 0;
      if (pointerInsideSurface(x, y)) {
        setHovered(true);
        return;
      }
      setHovered(false);
    }, 90);
  });
  window.addEventListener("pointermove", (event) => {
    if (!interactive() || !hovered) return;
    if (pointerInsideSurface(event.clientX, event.clientY)) {
      cancelLeave();
      setHovered(true);
    }
  });

  /* ============================================================
     控制条（YAQMC SurfaceControls）：只在 interactive 时挂载
     ============================================================ */

  let controls = null;

  function svgIcon(name, size, fill, dataIcon) {
    const attr =
      `width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill ? "currentColor" : "none"}" ` +
      `stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"` +
      (dataIcon ? ` data-icon="${dataIcon}"` : "");
    switch (name) {
      case "grip":
        return `<svg ${attr}><circle cx="12" cy="9" r="1"/><circle cx="19" cy="9" r="1"/><circle cx="5" cy="9" r="1"/><circle cx="12" cy="15" r="1"/><circle cx="19" cy="15" r="1"/><circle cx="5" cy="15" r="1"/></svg>`;
      case "skip-back":
        return `<svg ${attr}><polygon points="19 20 9 12 19 4 19 20"/><line x1="5" x2="5" y1="19" y2="5"/></svg>`;
      case "play":
        return `<svg ${attr}><polygon points="6 3 20 12 6 21 6 3"/></svg>`;
      case "pause":
        return `<svg ${attr}><rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/></svg>`;
      case "skip-forward":
        return `<svg ${attr}><polygon points="5 4 15 12 5 20 5 4"/><line x1="19" x2="19" y1="5" y2="19"/></svg>`;
      case "lock":
        return `<svg ${attr}><rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
      case "settings":
        return `<svg ${attr}><path d="M20 7h-9"/><path d="M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/></svg>`;
      case "close":
        return `<svg ${attr}><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`;
      default:
        return "";
    }
  }

  function controlButton(action, label, inner) {
    return `<button type="button" class="icon-button icon-button--small yaqmc-no-drag" data-action="${action}" aria-label="${label}" title="${label}">${inner}</button>`;
  }

  function mountControls() {
    if (controls) return;
    controls = document.createElement("div");
    controls.className = "lyrics-surface__controls yaqmc-no-drag";
    controls.id = "controls";
    controls.innerHTML = [
      `<span class="lyrics-surface__drag yaqmc-drag" aria-hidden="true">${svgIcon("grip", 15, false)}</span>`,
      controlButton("prev", "上一首", svgIcon("skip-back", 14, true)),
      controlButton("toggle", "播放", svgIcon("pause", 14, false, "pause") + svgIcon("play", 14, true, "play")),
      controlButton("next", "下一首", svgIcon("skip-forward", 14, true)),
      controlButton("lock", "锁定为被动浮层", svgIcon("lock", 14, false)),
      controlButton("settings", "设置", svgIcon("settings", 14, false)),
      controlButton("close", "关闭", svgIcon("close", 14, false)),
    ].join("");
    surface.insertBefore(controls, surface.firstChild);
    controls.addEventListener("click", onControlClick);
    updateToggleIcon(isPlaying());
  }

  function unmountControls() {
    if (!controls) return;
    controls.removeEventListener("click", onControlClick);
    controls.remove();
    controls = null;
  }

  function updateToggleIcon(playing) {
    // 桌面控制条与歌词岛控制条各有一枚播放/暂停键，一起更新。
    for (const box of [controls, islandControls]) {
      if (!box) continue;
      const button = box.querySelector('[data-action="toggle"]');
      if (!button) continue;
      const pause = button.querySelector('[data-icon="pause"]');
      const play = button.querySelector('[data-icon="play"]');
      // SVGElement 没有 hidden IDL 属性（赋 .hidden 只会挂个 JS 属性，DOM 上没有
      // hidden 特性，CSS 的 [hidden] 不生效）→ 直接增删 hidden 特性。
      if (pause) pause.toggleAttribute("hidden", !playing);
      if (play) play.toggleAttribute("hidden", playing);
      const label = playing ? "暂停" : "播放";
      button.setAttribute("aria-label", label);
      button.title = label;
    }
  }

  /** r72 · 歌词岛控制条（上一首 / 播放暂停 / 下一首 / 锁定）：静态挂在卡片展开层里，一次挂好。 */
  function mountIslandControls() {
    if (!islandControls || islandControls.childElementCount) return;
    islandControls.innerHTML = [
      controlButton("prev", "上一首", svgIcon("skip-back", 14, true)),
      controlButton("toggle", "播放", svgIcon("pause", 14, false, "pause") + svgIcon("play", 14, true, "play")),
      controlButton("next", "下一首", svgIcon("skip-forward", 14, true)),
      controlButton("lock", "锁定为被动浮层", svgIcon("lock", 14, false)),
    ].join("");
    islandControls.addEventListener("click", onControlClick);
    updateToggleIcon(isPlaying());
  }

  function onControlClick(event) {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const action = button.dataset.action;
    if (action === "prev" || action === "toggle" || action === "next") {
      postToHost({ type: "desklyrics", action });
    } else if (action === "lock") {
      setLocked(true);
    } else if (action === "settings") {
      postToHost({ type: "desklyrics", action: "settings" });
    } else if (action === "close") {
      postToHost({ type: "desklyrics", action: "close" });
    }
  }

  function applyInteractionState() {
    surface.dataset.interactionState = interactionStateName();
    const inter = interactive();
    surface.classList.toggle("lyrics-surface--interactive", inter);
    // 桌面样式：解锁时挂 YAQMC SurfaceControls 悬浮控制条；歌词岛用自己的展开层控制条，
    // 不挂桌面那套（否则 520 宽的小窗右上角会多出一排浮层按钮）。
    if (inter && !isIslandMode()) {
      mountControls();
    } else {
      unmountControls();
    }
    if (!inter) {
      hovered = false;
      cancelLeave();
    }
  }

  /** r72 · 样式切换：给 #surface 换 desktop / island 类，显示或隐藏歌词岛。 */
  function applySurfaceKind() {
    const islandOn = isIslandMode();
    surface.classList.toggle("lyrics-surface--island", islandOn);
    surface.classList.toggle("lyrics-surface--desktop", !islandOn);
    if (island) island.hidden = !islandOn;
  }

  /* ============================================================
     偏好落地：样式变量 / 材质 / 交互状态
     ============================================================ */

  /** 对应 LyricsSurfaceApp 的内联 style：桌面歌词默认值（preferences.ts defaultSurface）。
   *  r71：字号不再固定 30px —— 按窗口实际高度定基准：窗高 × 0.52 × 字号档位（旧版
   *  measure() 同一公式，940×190 的默认窗下约 97px），上下留白随档位略收，给「大 / 特大」
   *  留出长个子的空间。渲染完再由 fitSurfaceLines() 按整块高度 / 单句宽度逐级收字号。 */
  const SURFACE_STAGE_PAD = 12; // .lyrics-surface--desktop 的 padding（CSS 同步）

  function applySurfaceStyle() {
    const scale = Math.max(0.5, Math.min(1.9, Number(prefs.fontScale) || 1));
    const style = surfaceRoot.style;
    style.setProperty("--surface-lyric-primary", "#FFFFFF");
    style.setProperty("--surface-lyric-secondary", "#C7CBC2");
    style.setProperty("--surface-font-family", "system-ui, -apple-system, BlinkMacSystemFont, sans-serif");
    style.setProperty("--surface-text-align", "center");
    if (isIslandMode()) {
      // r72 · 歌词岛字号按 YAQMC 默认（r74 起主 24 / 译文 15 / 下一句 14px，见 desktop-lyrics.css）× 岛自己的
      // 字号档位 islandFontScale，不跟窗口高度走（岛窗固定 520×156，不参与桌面样式的整块/单句自适应），
      // 也不再乘桌面样式的 fontScale（r74：50% 的桌面档位会把岛词缩成 11px，用户反馈还是太小）。
      const islandScale = Math.max(0.8, Math.min(1.9, Number(prefs.islandFontScale) || 1));
      style.setProperty("--island-font-scale", String(islandScale));
      // r79 · 档位变了要按新基准字号重新量长句（--island-line-fit / sub-fit / next-fit）
      scheduleIslandFit(true);
      return;
    }
    const height = surfaceRoot.clientHeight || window.innerHeight || 190;
    const grow = Math.max(0, Math.min(0.4, scale - 1));
    style.setProperty("--surface-pad-top", `${Math.round(16 - grow * 25)}px`);
    style.setProperty("--surface-pad-bottom", `${Math.round(8 - grow * 12)}px`);
    const base = Math.max(16, Math.min(220, height * 0.52 * scale));
    style.setProperty("--surface-font-size", `${base.toFixed(2)}px`);
    style.setProperty("--surface-secondary-font-size", `${(base * 0.52).toFixed(2)}px`);
    scheduleSurfaceFit();
  }

  /* ---------- r71 · 字号自适应（fitSurfaceLines） ----------
     旧版桌面歌词的观感是「一句大字横铺满整条窗」；YAQMC 默认 30px 在 940×190 的窗里
     只有小小一条。这里保留 YAQMC 的排版与逐字效果，只把大小改成跟窗口走：
       1. applySurfaceStyle() 给基准字号（窗高 × 0.52 × 档位）；
       2. 整块内容（双行 / 带译文 / 档位开太大）高过可用高度 → 在内容上写 --stage-fit 等比缩；
       3. 某一句比行宽还宽 → 给这一行写 --line-fit（译文单独一条 --small-fit）。
     全程只写 CSS 变量，不换行、不裁字（fit 兜住后省略号就不会触发）。 */
  let surfaceFitRaf = 0;

  function scheduleSurfaceFit() {
    if (surfaceFitRaf) return;
    surfaceFitRaf = requestAnimationFrame(() => {
      surfaceFitRaf = 0;
      try {
        fitSurfaceLines();
      } catch {}
    });
  }

  function fitSurfaceLines() {
    if (!content) return;
    if (isIslandMode()) return;
    const lines = Array.from(content.querySelectorAll(".lyrics-surface__line"));
    content.style.removeProperty("--stage-fit");
    for (const line of lines) {
      line.style.removeProperty("--line-fit");
      const small = line.querySelector("small");
      if (small) small.style.removeProperty("--small-fit");
    }
    // 1) 整块高度：.lyrics-surface--desktop 有 12px 内边距，内容区可用高 = 窗高 − 24。
    //    padding 与行间距是定值不随字号缩，先从可用高里扣掉，剩下的按比例压字；
    //    一次算准（旧版先量一次再乘一次，双行时第二次量还是略高一点点）。
    const availH = surface.clientHeight - SURFACE_STAGE_PAD * 2;
    const naturalH = content.offsetHeight;
    if (availH > 0 && naturalH > availH + 0.5) {
      const ccs = getComputedStyle(content);
      const fixed =
        (parseFloat(ccs.paddingTop) || 0) +
        (parseFloat(ccs.paddingBottom) || 0) +
        (parseFloat(ccs.rowGap) || 0) * Math.max(0, lines.length - 1);
      const flexible = naturalH - fixed;
      if (flexible > 0) {
        const fit = Math.max(0.2, Math.min(1, ((availH - fixed) / flexible) * 0.997));
        content.style.setProperty("--stage-fit", fit.toFixed(4));
      }
    }
    // 2) 单行宽度：自然宽超过行宽（scrollWidth > clientWidth）就按比例收这一行；
    //    --line-fit 挂在整行上（正句和译文一起缩），译文还放不下再单独写 --small-fit
    const ratio = (el) => {
      const avail = el.clientWidth;
      const need = el.scrollWidth;
      if (!(avail > 0) || !(need > avail + 0.5)) return 1;
      return Math.max(0.22, (avail / need) * 0.992);
    };
    for (const line of lines) {
      const primary = line.querySelector(".lyrics-surface__primary");
      if (primary) {
        const fit = ratio(primary);
        if (fit < 1) line.style.setProperty("--line-fit", fit.toFixed(4));
      }
      const small = line.querySelector("small");
      if (small) {
        const fit = ratio(small);
        if (fit < 1) small.style.setProperty("--small-fit", fit.toFixed(4));
      }
    }
  }

  /**
   * 材质：只有 solid 档由页面自己画板（YAQMC data-presentation-background +
   * --surface-window-opacity）；blur / acrylic 是主进程原生合成，页面保持透明。
   */
  function applyMaterialToDom() {
    const material = MATERIALS.includes(prefs.material) ? prefs.material : "none";
    document.body.dataset.material = material;
    const opacity = Math.max(0, Math.min(1, Number(prefs.materialOpacity) || 0));
    const backgroundOpacity = material === "solid" ? opacity : 0;
    surfaceRoot.style.setProperty("--surface-window-opacity", String(backgroundOpacity));
    if (backgroundOpacity > 0) surface.setAttribute("data-presentation-background", "");
    else surface.removeAttribute("data-presentation-background");
  }

  function applyPrefs(raw) {
    if (!raw || typeof raw !== "object") return;
    const wasLocked = prefs.locked;
    const wasLineMode = prefs.lineMode;
    const wasStyle = prefs.surfaceStyle;
    if (typeof raw.locked === "boolean") prefs.locked = raw.locked;
    if (typeof raw.hasBackground === "boolean") prefs.hasBackground = raw.hasBackground;
    if (Number.isFinite(Number(raw.fontScale))) {
      prefs.fontScale = Math.max(0.5, Math.min(1.9, Number(raw.fontScale)));
    }
    // r74 · 歌词岛字号档位（0.8–1.9）
    if (Number.isFinite(Number(raw.islandFontScale))) {
      prefs.islandFontScale = Math.max(0.8, Math.min(1.9, Number(raw.islandFontScale)));
    }
    if (typeof raw.material === "string" && MATERIALS.includes(raw.material)) {
      prefs.material = raw.material;
    }
    if (Number.isFinite(Number(raw.materialOpacity))) {
      prefs.materialOpacity = Math.max(0.15, Math.min(0.92, Number(raw.materialOpacity)));
    }
    if (typeof raw.yieldToFullscreen === "boolean") prefs.yieldToFullscreen = raw.yieldToFullscreen;
    if (typeof raw.yielded === "boolean") prefs.yielded = raw.yielded;
    if (typeof raw.probeAvailable === "boolean") prefs.probeAvailable = raw.probeAvailable;
    if (raw.lineMode === "single" || raw.lineMode === "double") prefs.lineMode = raw.lineMode;
    if (raw.surfaceStyle === "desktop" || raw.surfaceStyle === "island") {
      prefs.surfaceStyle = raw.surfaceStyle;
    }
    const styleChanged = wasStyle !== prefs.surfaceStyle;
    document.body.dataset.yielded = prefs.yielded ? "true" : "false";
    if (styleChanged) {
      hovered = false;
      cancelLeave();
    }
    applySurfaceKind();
    applyMaterialToDom();
    applySurfaceStyle();
    if (wasLocked !== prefs.locked) {
      hovered = false;
      cancelLeave();
    }
    applyInteractionState();
    if (wasLocked !== prefs.locked || wasLineMode !== prefs.lineMode || styleChanged) refreshProjection(true);
  }

  function setLocked(locked) {
    const next = Boolean(locked);
    if (next === prefs.locked) return;
    prefs.locked = next;
    hovered = false;
    cancelLeave();
    applyInteractionState();
    // 交互变化时 YAQMC 用 key={settings.interaction} 重挂载整块表面：这里让
    // contentSig 失配后重建内容，当前句的入场动画也跟着重放。
    refreshProjection(true);
    postToHost({ type: "desklyrics", action: "lock", value: prefs.locked });
  }

  function setMaterial(material) {
    const next = MATERIALS.includes(material) ? material : "none";
    if (next === prefs.material) return;
    prefs.material = next;
    prefs.hasBackground = next === "solid";
    applyMaterialToDom();
    postToHost({ type: "desklyrics", action: "material", value: next });
  }

  function changeMaterialOpacity(delta) {
    const next = Math.max(0.15, Math.min(0.92, Number((prefs.materialOpacity + delta).toFixed(2))));
    if (next === prefs.materialOpacity) return;
    prefs.materialOpacity = next;
    applyMaterialToDom();
    postToHost({ type: "desklyrics", action: "material-opacity", value: next });
  }

  function toggleYield() {
    prefs.yieldToFullscreen = !prefs.yieldToFullscreen;
    postToHost({ type: "desklyrics", action: "yield-fullscreen", value: prefs.yieldToFullscreen });
  }

  function setLineMode(mode) {
    const next = mode === "single" ? "single" : "double";
    if (next === prefs.lineMode) return;
    prefs.lineMode = next;
    postToHost({ type: "desklyrics", action: "line-mode", value: next });
    // 单行 / 双行的字号预算不同：先按新模式重算基准字号再重建内容
    applySurfaceStyle();
    refreshProjection(true);
  }

  /* ============================================================
     r72 · 歌词岛渲染（YAQMC IslandSurface 风格）
     ------------------------------------------------------------
     数据与桌面样式同源：当前句 / 下一句 / 译文来自 surfaceProjection，
     歌名 / 艺人 / 封面来自 playback.current；进度条用「锚点 + 本地时钟」
     每 250ms 写一次 --island-progress（YAQMC 岛默认 250ms 刷新）。
     ============================================================ */

  function setIslandText(node, text) {
    if (node && node.textContent !== text) node.textContent = text;
  }

  function setIslandOptionalText(node, text) {
    if (!node) return;
    setIslandText(node, text);
    node.hidden = !text;
  }

  /** 与 cinema.js 的 coverUrlFor 同一套规则：https 封面走 /api/cover 代理，
   *  没自带封面时按 平台+id（+歌名/歌手）走 /api/cover/by-song 反查；
   *  r79 · 都没有（或 bilibili 没封面）→ 用控制台设置的自定义默认专辑封面。 */
  function islandCoverUrl(item) {
    if (!item) return "";
    let url = "";
    if (item.type !== "bilibili") {
      let value = String(item.coverUrl || item.cover || item.picUrl || item.img || "").trim();
      if (value.startsWith("//")) value = `https:${value}`;
      value = value.replace(/^http:/, "https:");
      if (value.startsWith("/api/cover?")) {
        url = value;
      } else if (value) {
        try {
          const parsed = new URL(value);
          if (parsed.protocol === "https:") url = `/api/cover?url=${encodeURIComponent(parsed.toString())}`;
        } catch {}
      }
      if (!url) {
        const source = String(item.sourceKey || "").toLowerCase();
        const id = String(item.id || "").trim();
        if (["wy", "kw", "kg", "tx", "mg"].includes(source) && /^[\w-]{1,64}$/.test(id)) {
          const title = encodeURIComponent(item.fallbackTitle || item.title || item.name || "");
          const artist = encodeURIComponent(item.fallbackArtist || item.artist || item.singer || "");
          url = `/api/cover/by-song?source=${encodeURIComponent(source)}&id=${encodeURIComponent(id)}&title=${title}&artist=${artist}`;
        }
      }
    }
    // r79 · 没有封面 → 控制台设置的自定义默认专辑封面（没设置时为空串 → 保持隐藏）
    return url || String(playback.defaultCoverUrl || "");
  }

  let islandTickTimer = 0;
  let islandCoverKey = "\u0000";

  function updateIslandCover(item) {
    if (!island) return;
    const url = islandCoverUrl(item);
    if (url === islandCoverKey) return;
    islandCoverKey = url;
    for (const img of island.querySelectorAll("img[data-island-cover]")) {
      if (!url) {
        img.hidden = true;
        img.removeAttribute("src");
        delete img.dataset.srcKey;
        continue;
      }
      img.dataset.srcKey = url;
      img.hidden = true; // r78 · 加载成功再露出来；失败保持隐藏（不再有封面兜底图标）
      img.onload = () => {
        if (img.dataset.srcKey === url) img.hidden = false;
      };
      img.onerror = () => {
        if (img.dataset.srcKey === url) img.hidden = true;
      };
      img.src = url;
    }
  }

  function islandProgressRatio() {
    if (!playback.current) return 0;
    const duration = Number(playback.duration) || 0;
    if (!(duration > 0)) return 0;
    return Math.max(0, Math.min(1, positionNow() / duration));
  }

  function tickIslandProgress() {
    if (!island || !isIslandMode()) return;
    island.style.setProperty("--island-progress", `${(islandProgressRatio() * 100).toFixed(2)}%`);
  }

  function updateIsland() {
    if (!island || !isIslandMode()) return;
    const pb = playback.current || null;
    const cur = surfaceProjection.current;
    const nxt = surfaceProjection.next;
    // r78 · 没歌 / 暂无歌词时折叠句与歌手行留空，不再显示占位文案
    const lineText = cur ? cur.text : "";
    const subText =
      cur && shouldShowLyricSecondary("auto", cur.translation, cur.text, "translation")
        ? cur.translation
        : "";
    const nextText = cur && nxt && nxt !== cur ? nxt.text : "";
    setIslandText(islandLineCollapsed, lineText);
    setIslandText(islandLineExpanded, cur ? cur.text : "");
    setIslandOptionalText(islandSub, subText);
    setIslandOptionalText(islandNext, nextText);
    setIslandText(islandTitle, pb ? String(pb.title || "未知歌曲") : "一起听");
    setIslandText(islandArtist, pb ? String(pb.artist || "未知歌手") : "");
    updateIslandCover(pb);
    tickIslandProgress();
    // r79 · 换句后按新文字量一遍行宽，长句自动缩字号 / 折两行（短句 fit=1 不变）
    scheduleIslandFit(false);
  }

  /* ---------- r79 · 歌词岛长句自适应（fitIslandLines） ----------
     问题：歌词岛主句 24px、单行 nowrap + ellipsis，稍长一点（如长英文句）就被截成
     「Oh, shake it, shake it, baby (…」，用户看不到完整歌词。
     做法与桌面样式的 fitSurfaceLines 同思路，只写 CSS 变量、不换行不裁字（极端长句除外）：
       1. 清掉上一轮的 fit 变量与折行标记，量「自然宽」：scrollWidth > clientWidth 才需要缩；
       2. 文本宽度与字号近似线性 → 直接写比例 avail/need × 0.992：
          主句 --island-line-fit（最低 0.5，即 12px 档位 100% 时）、
          译文 --island-sub-fit / 下一句 --island-next-fit（最低 0.62）；
       3. 主句缩到 0.5 仍放不下（超长句）→ 挂 .is-island-wrap 折成两行，并按「每行
          ceil(字数/2) 个字」重新给出两行能放下的更大字号（下限 0.42）；两行还放不下
          的极端长句才由 CSS line-clamp 出省略号兜底。
     触发时机：updateIsland 换句、applySurfaceStyle（档位/样式切换）、窗口 resize；
     短句 fit 恒为 1 → r74 的 24/15/14px 与 133%→31.92px 观感不变。 */
  const ISLAND_LINE_FIT_MIN = 0.5;
  const ISLAND_LINE_WRAP_MIN = 0.42;
  const ISLAND_SECONDARY_FIT_MIN = 0.62;
  let islandFitSig = "";
  let islandFitRaf = 0;

  function islandFitSignature() {
    const textOf = (node) => (node ? `${node.hidden ? "0" : "1"}:${node.textContent}` : "");
    return [
      textOf(islandLineCollapsed),
      textOf(islandLineExpanded),
      textOf(islandSub),
      textOf(islandNext),
    ].join("\u0000");
  }

  function scheduleIslandFit(force) {
    if (!island || !isIslandMode()) return;
    const sig = islandFitSignature();
    if (!force && sig === islandFitSig) return;
    islandFitSig = sig;
    if (islandFitRaf) return;
    islandFitRaf = requestAnimationFrame(() => {
      islandFitRaf = 0;
      try {
        fitIslandLines();
      } catch {}
    });
  }

  function fitIslandLines() {
    if (!island || !isIslandMode()) return;
    const entries = [
      { node: islandLineCollapsed, prop: "--island-line-fit", primary: true },
      { node: islandLineExpanded, prop: "--island-line-fit", primary: true },
      { node: islandSub, prop: "--island-sub-fit", primary: false },
      { node: islandNext, prop: "--island-next-fit", primary: false },
    ];
    // 先清掉上一轮写的 fit / 折行标记，再量「自然宽度」
    for (const entry of entries) {
      const node = entry.node;
      if (!node) continue;
      node.style.removeProperty(entry.prop);
      if (entry.primary) node.classList.remove("is-island-wrap");
    }
    for (const entry of entries) {
      const node = entry.node;
      if (!node || node.hidden || !node.textContent) continue;
      // display:none（桌面样式下 island 隐藏）时 clientWidth=0，直接跳过
      const avail = node.clientWidth;
      const need = node.scrollWidth;
      if (!(avail > 0) || !(need > avail + 0.5)) continue;
      const raw = (avail / need) * 0.992;
      if (raw >= 1) continue;
      if (!entry.primary) {
        node.style.setProperty(entry.prop, Math.max(ISLAND_SECONDARY_FIT_MIN, raw).toFixed(4));
        continue;
      }
      if (raw >= ISLAND_LINE_FIT_MIN) {
        node.style.setProperty(entry.prop, raw.toFixed(4));
        continue;
      }
      // 单行缩到下限还放不下：折两行，按「每行 ceil(字数/2) 个字」反推两行能放下的更大字号
      const len = Math.max(1, Array.from(node.textContent).length);
      const perLine = Math.ceil(len / 2);
      const twoLine = Math.min(1, (avail * 0.985 * perLine) / (need * len));
      node.style.setProperty(entry.prop, Math.max(ISLAND_LINE_WRAP_MIN, twoLine).toFixed(4));
      node.classList.add("is-island-wrap");
    }
  }

  /* ---------- 拖拽 / 缩放（一起听协议；控制条把手走原生 app-region） ---------- */

  let pointer = null;

  function beginPointer(event, mode) {
    if (event.button !== 0) return;
    if (!interactive()) return;
    pointer = { mode, id: event.pointerId };
    try {
      surface.setPointerCapture(event.pointerId);
    } catch {}
    postToHost({ type: "desklyrics", action: mode === "drag" ? "drag-begin" : "resize-begin" });
    event.preventDefault();
  }

  surface.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !interactive()) return;
    if (event.target.closest("button")) return;
    // 把手是 .yaqmc-drag（原生拖拽），不在这里重复处理。
    if (event.target.closest(".lyrics-surface__drag")) return;
    if (event.target.closest("#resizeGrip")) return;
    beginPointer(event, "drag");
  });

  if (resizeGrip) {
    resizeGrip.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      beginPointer(event, "resize");
    });
  }

  surface.addEventListener("pointermove", (event) => {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = Number(event.movementX) || 0;
    const dy = Number(event.movementY) || 0;
    if (!dx && !dy) return;
    postToHost({
      type: "desklyrics",
      action: pointer.mode === "drag" ? "drag-move" : "resize-move",
      dx,
      dy,
    });
  });

  function endPointer(event) {
    if (!pointer) return;
    if (event.pointerId !== undefined && event.pointerId !== pointer.id) return;
    const mode = pointer.mode;
    pointer = null;
    try {
      surface.releasePointerCapture(event.pointerId);
    } catch {}
    postToHost({ type: "desklyrics", action: mode === "drag" ? "drag-end" : "resize-end" });
  }

  surface.addEventListener("pointerup", endPointer);
  surface.addEventListener("pointercancel", endPointer);

  // r78 · 右键菜单已取消（歌词岛 / 桌面歌词共用这一页，两套样式都不再弹菜单、也不再监听右键）。

  /* ---------- 宿主消息 ---------- */

  function handleHostMessage(event) {
    let message = event && event.data;
    if (typeof message === "string") {
      try {
        message = JSON.parse(message);
      } catch {
        return;
      }
    }
    if (!message || typeof message !== "object") return;

    if (message.type === "desklyrics-settings") {
      applyPrefs(message.settings);
      return;
    }
    if (message.type === "desklyrics-state") {
      applyPrefs(message);
      return;
    }
    if (message.type === "desklyrics-close") {
      postToHost({ type: "desklyrics", action: "closed" });
    }
  }

  if (bridge && typeof bridge.addEventListener === "function") {
    bridge.addEventListener("message", handleHostMessage);
  }

  /* ---------- 服务端数据 ---------- */

  let events = null;

  async function fetchState() {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (response.ok) applyState(await response.json());
    } catch {}
  }

  async function bootstrap() {
    await fetchState();
    try {
      events = new EventSource("/api/events");
      events.addEventListener("state", (event) => {
        try {
          applyState(JSON.parse(event.data));
        } catch {}
      });
      // EventSource 会自动重连；重连成功时主动补一次 /api/state，保证曲目和进度立刻追上。
      events.addEventListener("open", () => {
        fetch("/api/state", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((next) => {
            if (next) applyState(next);
          })
          .catch(() => {});
      });
    } catch {
      events = null;
    }
  }

  // 系统睡眠唤醒后单调时钟与服务端进度脱节：立刻重设锚点，避免歌词停在片尾。
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && playback.status === "playing") {
      playback.position = positionNow();
      playback.local = performance.now();
      void fetchState();
    }
  });

  /* ---------- 启动 ---------- */

  // 窗口拖大拖小（右下角手柄或主进程改尺寸）→ 重算字号并按新宽度重新收句子
  window.addEventListener("resize", () => {
    applySurfaceStyle();
    if (isIslandMode()) tickIslandProgress();
  });
  mountIslandControls();
  applySurfaceKind();
  applySurfaceStyle();
  applyMaterialToDom();
  document.body.dataset.yielded = "false";
  applyInteractionState();
  refreshProjection(true);
  // r72 · 歌词岛进度条 250ms 刷新（YAQMC 岛默认；桌面样式下 tick 直接返回）
  islandTickTimer = window.setInterval(tickIslandProgress, 250);
  subscribeSurfaceVisualActive(() => {
    refreshProjection(true);
    scheduleBoundary();
  });
  postToHost({ type: "desklyrics", action: "ready" });
  void bootstrap();

  /* ---------- 调试钩子（仅 desktop-lyrics.html?debug=1） ---------- */

  function debugState() {
    const activeLine = content.querySelector('.lyrics-surface__line[data-active]');
    const islandBox = island ? island.getBoundingClientRect() : null;
    const islandImage = island ? island.querySelector("img[data-island-cover]") : null;
    return {
      interactionState: surface.dataset.interactionState,
      locked: prefs.locked,
      hovered,
      lineMode: prefs.lineMode,
      material: prefs.material,
      background: surface.hasAttribute("data-presentation-background"),
      fontScale: prefs.fontScale,
      islandFontScale: prefs.islandFontScale,
      surfaceStyle: prefs.surfaceStyle,
      island: island
        ? {
            hidden: island.hidden,
            height: islandBox ? Math.round(islandBox.height) : 0,
            top: islandBox ? Math.round(islandBox.top) : 0,
            left: islandBox ? Math.round(islandBox.left) : 0,
            width: islandBox ? Math.round(islandBox.width) : 0,
            line: islandLineCollapsed ? islandLineCollapsed.textContent : "",
            lineExpanded: islandLineExpanded ? islandLineExpanded.textContent : "",
            lineFit: islandLineCollapsed ? islandLineCollapsed.style.getPropertyValue("--island-line-fit") : "",
            lineExpFit: islandLineExpanded ? islandLineExpanded.style.getPropertyValue("--island-line-fit") : "",
            lineWrap: islandLineCollapsed ? islandLineCollapsed.classList.contains("is-island-wrap") : false,
            lineExpWrap: islandLineExpanded ? islandLineExpanded.classList.contains("is-island-wrap") : false,
            subFit: islandSub ? islandSub.style.getPropertyValue("--island-sub-fit") : "",
            nextFit: islandNext ? islandNext.style.getPropertyValue("--island-next-fit") : "",
            sub: islandSub && !islandSub.hidden ? islandSub.textContent : "",
            next: islandNext && !islandNext.hidden ? islandNext.textContent : "",
            title: islandTitle ? islandTitle.textContent : "",
            artist: islandArtist ? islandArtist.textContent : "",
            progress: island ? island.style.getPropertyValue("--island-progress") : "",
            controls: islandControls ? islandControls.querySelectorAll("button").length : 0,
            toggleLabel: islandControls ? islandControls.querySelector('[data-action="toggle"]')?.getAttribute("aria-label") || "" : "",
            coverSrc: islandImage ? islandImage.getAttribute("src") || "" : "",
            coverVisible: islandImage ? !islandImage.hidden : false,
          }
        : null,
      current: surfaceProjection.current ? surfaceProjection.current.text : null,
      next: surfaceProjection.next ? surfaceProjection.next.text : null,
      wordIndex: surfaceProjection.wordIndex,
      lines: content.querySelectorAll(".lyrics-surface__line").length,
      activeText: activeLine ? activeLine.textContent : "",
      controls: document.querySelectorAll(".lyrics-surface__controls").length,
      words: wordNodes.map((item) => ({
        text: item.word.text,
        state: item.node.dataset.state,
        progress: item.node.style.getPropertyValue("--word-progress"),
        transition: item.node.style.transition,
      })),
    };
  }

  if (/[?&]debug=1\b/.test(location.search)) {
    window.__lgDebug = {
      getLines: () => (surfaceDocument ? surfaceDocument.lines : []),
      setLines: (next) => {
        assignDocument(buildDocument(Array.isArray(next) ? next : [], "debug"));
        lyricKey = "debug";
        refreshProjection(true);
        scheduleBoundary();
        return debugState();
      },
      getDocument: () => surfaceDocument,
      getProjection: () => ({
        current: surfaceProjection.current,
        next: surfaceProjection.next,
        wordIndex: surfaceProjection.wordIndex,
        positionMs: estimatedPositionMs(),
      }),
      getPlayback: () => ({ ...playback }),
      setPlayback: (patch) => {
        Object.assign(playback, patch || {}, { local: performance.now() });
        refreshProjection(true);
        scheduleBoundary();
        return debugState();
      },
      applyState,
      applyPrefs,
      getPrefs: () => ({ ...prefs }),
      getState: debugState,
      setLocked,
      setLineMode,
      setSurfaceStyle: (style) => {
        applyPrefs({ surfaceStyle: style === "island" ? "island" : "desktop" });
        return debugState();
      },
      setMaterial,
      changeMaterialOpacity,
      toggleYield,
      // 喂一行带逐字时间轴的假歌词，停在 position 秒（调试用，不经过服务端）。
      debugWords: (text, position, opts) => {
        const str = String(text || "");
        const pos = Number.isFinite(Number(position)) ? Number(position) : 1.2;
        const dur = (opts && Number(opts.duration)) || 6;
        const step = dur / Math.max(1, str.length);
        const raw = [
          {
            text: str,
            time: 0,
            end: dur,
            words: Array.from(str).map((ch, i) => ({ text: ch, start: i * step, end: (i + 1) * step })),
            trans: (opts && opts.trans) || "",
            credit: false,
          },
        ];
        const nextText = (opts && opts.next) || "";
        if (nextText) {
          const nextStep = 4 / Math.max(1, nextText.length);
          raw.push({
            text: nextText,
            time: dur,
            end: dur + 4,
            words: Array.from(nextText).map((ch, i) => ({ text: ch, start: dur + i * nextStep, end: dur + (i + 1) * nextStep })),
            trans: (opts && opts.nextTrans) || "",
            credit: false,
          });
        }
        assignDocument(buildDocument(raw, "debug"));
        lyricKey = "debug";
        stateLoaded = true;
        playback.current = { type: "music", sourceKey: "debug", title: str };
        playback.status = "playing";
        playback.position = pos;
        playback.duration = dur + 4;
        playback.local = performance.now();
        refreshProjection(true);
        scheduleBoundary();
        return debugState();
      },
    };
  }

  window.addEventListener("beforeunload", () => {
    if (boundaryTimer) window.clearTimeout(boundaryTimer);
    if (islandTickTimer) window.clearInterval(islandTickTimer);
    cancelLeave();
    cancelWordAnimations();
    if (events) {
      try {
        events.close();
      } catch {}
    }
    if (lyricRetryTimer) window.clearTimeout(lyricRetryTimer);
  });
})();
