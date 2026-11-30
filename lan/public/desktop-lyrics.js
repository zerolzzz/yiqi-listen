/* ============================================================
   一起听 · 桌面歌词页面主体
   ------------------------------------------------------------
   这个页面只干三件事：
     1. 从 LAN 服务端拿播放状态与歌词（SSE + /api/lyrics），
        用「服务端 position + 本地单调时钟外推」算出当前位置；
     2. 把当前位置翻译成「上一句 / 当前句 / 下一句」的帧，
        交给 lyrics-presentation.js 的 Planner 决定怎么过渡；
     3. 执行转场（重建三行 / 上下翻滚 / 整层淡入淡出），
        并处理拖拽、缩放、锁定、右键菜单。
   窗口本身由主进程创建（透明、置顶、无边框），页面不管窗口生命周期，
   只通过 window.chrome.webview 桥跟主进程说话。
   ============================================================ */
(() => {
  "use strict";

  const PRESENTATION = window.YiqiLyricsPresentation;
  const LYRICS = window.YiqiLyrics;

  const panel = document.getElementById("panel");
  const viewport = document.getElementById("viewport");
  const track = document.getElementById("track");
  const placeholder = document.getElementById("placeholder");
  const resizeGrip = document.getElementById("resizeGrip");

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

  /* ---------- 偏好（字号 / 材质 / 锁定），主进程是唯一持久化方 ---------- */

  const prefs = {
    locked: false,
    hasBackground: false,
    fontScale: 1,
    // 材质档位：none / blur / acrylic 三档靠主进程的原生合成实现，
    // 页面只负责把 CSS 底色让开（否则系统模糊上再叠半透明板会发灰）；
    // solid 档才由页面自己画半透明板。
    material: "none",
    materialOpacity: 0.62,
    yieldToFullscreen: true,
    yielded: false,
    probeAvailable: false,
  };

  const MATERIALS = ["none", "blur", "acrylic", "solid"];
  const MATERIAL_LABELS = {
    none: "无（纯文字）",
    blur: "模糊",
    acrylic: "亚克力",
    solid: "半透明板",
  };

  let reducedMotion = false;
  try {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    reducedMotion = query.matches;
    query.addEventListener("change", (event) => {
      reducedMotion = event.matches;
    });
  } catch {}

  /* ---------- 排版度量 ---------- */

  let rowHeight = 73;
  let fontBase = 44;

  /**
   * 按窗口实际尺寸算行高与字号。
   *
   * 单行模式：整个视口就是那一行，字号取视口高的 0.52 倍。
   * （之前是三行均分视口、字号取行高 0.6 倍；用户要求「只显示一行」后，
   * 上下两句不再显示，一行吃满窗口高度，字号自然就大了一档。）
   * 窗口拉大拉小时排版比例恒定，不会出现字被裁掉或挤成一团。
   */
  function measure() {
    const height = viewport.clientHeight || 0;
    if (height <= 0) return;
    rowHeight = Math.max(24, height);
    // 字号夹在 16..200px：窗口拉到半屏高时行高会到几百像素，不夹的话
    // 一句话能顶满整个屏幕。下限 16px 是「再小就没人看得清」的底线。
    fontBase = Math.min(200, Math.max(16, rowHeight * 0.52 * prefs.fontScale));
    const root = document.documentElement;
    root.style.setProperty("--lg-row", `${rowHeight.toFixed(2)}px`);
    root.style.setProperty("--lg-font", `${fontBase.toFixed(2)}px`);
  }

  /** 单行自适应：宽或高任一边超出就整体等比缩小，绝不换行、绝不裁字。 */
  function fitRow(row) {
    const line = row.querySelector(".line");
    if (!line) return;
    // 流光结构下所有字都在一个 .lg-chars 里，量它的自然宽度即可。
    // 和影院的 fitFluxLine 同一套思路：单行绝不换行、绝不裁字，超宽就等比缩。
    if (row.__fluxNodes) {
      const chars = line.querySelector(".lg-chars");
      if (!chars) return;
      line.style.setProperty("--fit", "1");
      const avail = viewport.clientWidth - 36;
      const availH = viewport.clientHeight - 16;
      const width = chars.scrollWidth;
      const height = chars.scrollHeight;
      let ratio = 1;
      if (avail > 0 && width > avail) ratio = Math.min(ratio, avail / width);
      if (availH > 0 && height > availH) ratio = Math.min(ratio, availH / height);
      // 词/曲这类署名行是「字幕」不是唱词：收到一半，别和歌词抢同一个视觉量级。
      if (row.classList.contains("is-credit")) ratio = Math.min(ratio, 0.46);
      if (ratio < 0.999) line.style.setProperty("--fit", Math.max(0.05, ratio).toFixed(4));
      return;
    }
    line.style.setProperty("--fit", "1");
    const availableW = viewport.clientWidth - 36;
    // 高度要扣掉描边与行距的余量：line-height 是 1.08，描边占 0.045em×2。
    // 以前这里只按宽度收缩，fontScale 调到 1.9 时字号能到视口高的 99%，
    // 加上行距必然超出，用户把窗口贴到屏幕底部就看到「半句被裁」。
    const availableH = viewport.clientHeight - 16;
    const width = line.scrollWidth;
    const height = line.scrollHeight;
    let ratio = 1;
    if (availableW > 0 && width > availableW) ratio = Math.min(ratio, availableW / width);
    if (availableH > 0 && height > availableH) ratio = Math.min(ratio, availableH / height);
    if (ratio < 1) {
      // 缩过之后 base / stroke / scan 三层用的是同一个 font-size，
      // 不需要单独处理，它们靠绝对定位叠在一起。
      line.style.setProperty("--fit", Math.max(0.05, ratio).toFixed(4));
    }
  }

  function fitAllRows() {
    for (const row of Array.from(track.children)) fitRow(row);
  }

  /* ---------- 逐字流光（移植影院底栏 cinema.js 的 wordGlow 三层结构） ---------- */

  // 每个字一个 [start, end)：words 有逐字时间轴就直接用，没有就按行时长均分。
  // 和影院那段 charTimeline 逐行一致，桌面与影院共用同一份 lyrics.js 解析器。
  function charTimeline(line, text) {
    const out = [];
    if (!text) return out;
    const lineStart = Number(line.time) || 0;
    const lineEnd = Number(line.end) > lineStart ? Number(line.end) : lineStart + 4;
    const words = Array.isArray(line.words) ? line.words : [];
    if (!words.length) {
      const step = Math.max(0.06, (lineEnd - lineStart) / Math.max(1, text.length));
      for (let i = 0; i < text.length; i += 1) {
        out.push({ ch: text[i], start: lineStart + i * step, end: lineStart + (i + 1) * step });
      }
      return out;
    }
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
      while (out.length < at) out.push({ ch: text[out.length] || "", start: ws, end: ws });
      for (let i = 0; i < seg.length; i += 1) {
        out.push({ ch: seg[i], start: ws + i * per, end: ws + (i + 1) * per });
      }
      cursor = at + seg.length;
    }
    while (out.length < text.length) out.push({ ch: text[out.length], start: lineEnd, end: lineEnd });
    return out.slice(0, text.length);
  }

  /** 把 .line 建成逐字三层结构，返回字节点表。 */
  function buildFluxLine(lineEl, sourceLine, text) {
    const timeline = charTimeline(sourceLine, text);
    const wrap = document.createElement("span");
    wrap.className = "lg-chars";
    const nodes = [];
    const frag = document.createDocumentFragment();
    for (const item of timeline) {
      const ch = document.createElement("span");
      ch.className = "lg-ch";
      if (item.ch === " ") ch.dataset.space = "1";
      const body = document.createElement("b");
      const glow = document.createElement("em");
      const haze = document.createElement("s");
      body.textContent = item.ch;
      glow.textContent = item.ch;
      haze.textContent = item.ch;
      ch.append(body, glow, haze);
      frag.appendChild(ch);
      nodes.push({ el: ch, start: item.start, end: item.end, phase: nodes.length * 0.55 });
    }
    wrap.appendChild(frag);
    lineEl.replaceChildren(wrap);
    lineEl.classList.add("is-flux");
    return nodes;
  }

  function easeOutBack(t) {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
  }
  function easeOutCubic(t) {
    return 1 - (1 - t) ** 3;
  }

  /** 一个字在 position 时刻的全部状态，和影院 fluxCharState 完全一致。 */
  function fluxCharState(position, node) {
    const dur = Math.max(0.08, node.end - node.start);
    const since = position - node.start;
    if (since < 0) return { g: "0", o: "0", y: "18", s: "0.70", r: "-7" };
    const enter = Math.min(1, since / 0.42);
    const e = easeOutBack(enter);
    const rise = Math.min(1, since / Math.max(0.05, dur * 0.3));
    const after = Math.max(0, since - dur);
    const trail = Math.max(0.38, dur * 6);
    const decay = after <= 0 ? 1 : Math.max(0, 1 - after / trail);
    const float = enter >= 1 ? Math.sin((position + node.phase) * 1.9) * 1.6 : 0;
    return {
      g: (rise * decay).toFixed(3),
      o: (0.3 + 0.7 * easeOutCubic(enter)).toFixed(3),
      y: ((1 - e) * 15 + float).toFixed(2),
      s: (0.7 + 0.3 * e).toFixed(3),
      r: ((1 - e) * -7).toFixed(2),
    };
  }

  let fluxActive = null;

  function fluxReset() {
    if (!fluxActive) return;
    for (const node of fluxActive.nodes) {
      node.el.style.setProperty("--lg-g", "0");
      node.el.style.setProperty("--lg-o", "0.34");
      node.el.style.setProperty("--lg-y", "0");
      node.el.style.setProperty("--lg-s", "1");
      node.el.style.setProperty("--lg-r", "0");
    }
    fluxActive = null;
  }

  /** 当前句（track.children[0]）拿到逐字节点；返回是否真的走流光。 */
  function fluxAdopt(activeRow, index) {
    fluxReset();
    if (!activeRow || !activeRow.__fluxNodes) return false;
    fluxActive = {
      row: activeRow,
      nodes: activeRow.__fluxNodes,
      // 词/曲这类署名行也建逐字结构（排版一致），但演出要收着：
      // 不跳不缩放，只从 0.55 亮度慢慢读过去，见 creditCharState。
      credit: activeRow.classList.contains("is-credit"),
    };
    return true;
  }

  /**
   * 署名行的逐字状态：只有亮度与极淡的辉光，没有位移/缩放/旋转。
   * 一串人名在桌面歌词里乱蹦比原来的小灰字更吵，所以这里刻意「安静」。
   */
  function creditCharState(position, node) {
    const dur = Math.max(0.08, node.end - node.start);
    const since = position - node.start;
    if (since < 0) return { g: "0", o: "0", y: "0", s: "1", r: "0" };
    const enter = Math.min(1, since / 0.3);
    const after = Math.max(0, since - dur);
    const trail = Math.max(0.5, dur * 4);
    const decay = after <= 0 ? 1 : Math.max(0, 1 - after / trail);
    return {
      g: (enter * decay * 0.4).toFixed(3),
      o: (0.55 + 0.45 * easeOutCubic(enter)).toFixed(3),
      y: "0",
      s: "1",
      r: "0",
    };
  }

  function paintFlux(position) {
    if (!fluxActive) return;
    const state = fluxActive.credit ? creditCharState : fluxCharState;
    for (const node of fluxActive.nodes) {
      const st = state(position, node);
      // 每帧对每字写 5 个变量（60fps × 20 字 ≈ 6000 次/秒）在透明窗口里很贵。
      // 值没变就跳过：唱完的字和未开始的字多数帧都是常量。
      const prev = node.__fluxStyle;
      if (prev && prev.g === st.g && prev.o === st.o && prev.y === st.y &&
          prev.s === st.s && prev.r === st.r) continue;
      node.__fluxStyle = st;
      node.el.style.setProperty("--lg-g", st.g);
      node.el.style.setProperty("--lg-o", st.o);
      node.el.style.setProperty("--lg-y", st.y);
      node.el.style.setProperty("--lg-s", st.s);
      node.el.style.setProperty("--lg-r", st.r);
    }
  }

  /* ---------- 行元素 ---------- */

  /**
   * 一行 = base / stroke / scan 三层同文本叠加。
   *   base   底色（未唱到的那部分）
   *   stroke 外描边（垫在底下，内半边被 base 盖住，剩下的就是一圈干净的边）
   *   scan   渐变高亮（background-clip:text + clip-path 从左露出）
   * 三层文本必须完全一致，否则逐字裁剪会错位。
   */
  function makeRow(text, trans, index, credit, sourceLine) {
    const row = document.createElement("div");
    row.className = "row";
    row.dataset.index = String(index);

    const line = document.createElement("span");
    line.className = "line";
    // 逐字流光：正文歌词和词/曲这类署名行都走同一套三层结构，
    // 排版才一致（署名行的演出由 fluxAdopt 的 credit 分支收着，见 creditCharState）。
    // 只有拿不到 sourceLine 的兜底行（占位/旧版歌词）才回到 base/stroke/scan 三层扫描。
    if (sourceLine) {
      row.__fluxNodes = buildFluxLine(line, sourceLine, text);
    } else {
      for (const layer of ["line-base", "line-stroke", "line-scan"]) {
        const span = document.createElement("span");
        span.className = layer;
        if (layer === "line-scan") span.setAttribute("aria-hidden", "true");
        span.textContent = text;
        line.appendChild(span);
      }
    }
    row.appendChild(line);

    if (trans) {
      const transEl = document.createElement("span");
      transEl.className = "trans";
      transEl.textContent = trans;
      row.appendChild(transEl);
      row.classList.add("has-trans");
    }

    if (credit) row.classList.add("is-credit");
    return row;
  }

  /** 单行模式：页面上永远只有一行，它就是当前句。 */
  function syncRowClasses() {
    const rows = Array.from(track.children);
    rows.forEach((row, index) => {
      const active = index === 0;
      row.classList.toggle("is-active", active);
      row.classList.remove("is-done");
      if (!active) row.style.removeProperty("--lg-scan");
    });
  }

  function lineAt(index) {
    if (index < 0 || index >= lines.length) return null;
    return lines[index] || null;
  }

  function sigOf(frame) {
    return [
      frame.trackId,
      frame.currentLineIndex,
      frame.current,
      frame.currentTrans,
      frame.prev,
      frame.prevTrans,
      frame.next,
      frame.nextTrans,
    ].join("\u0001");
  }

  /** 重建唯一的当前句。单行模式下轨道里永远只有一个 .row。 */
  function renderRows(frame) {
    const signature = sigOf(frame);
    if (track.dataset.sig === signature && track.children.length === 1) return;

    const index = frame.currentLineIndex;
    const line = lineAt(index);
    const row = makeRow(frame.current || "", frame.currentTrans || "", index, Boolean(line && line.credit), line);

    track.replaceChildren(row);
    track.style.transition = "none";
    track.style.transform = "translate3d(0, 0, 0)";
    track.dataset.sig = signature;
    syncRowClasses();
    fitAllRows();
    // 新建的行若是逐字流光，立刻接管并在当前位置画一遍，
    // 免得首帧十个字全停在 --g:0 的暗态，等下一拍才亮。
    if (row.__fluxNodes) {
      fluxAdopt(row, index);
      paintFlux(positionNow());
    } else {
      fluxReset();
    }
  }

  function renderPlaceholder(message) {
    fluxReset();
    track.replaceChildren();
    track.dataset.sig = "";
    track.style.transition = "none";
    track.style.transform = "translate3d(0, 0, 0)";
    placeholder.textContent = message;
    placeholder.classList.add("is-visible");
  }

  function clearPlaceholder() {
    placeholder.classList.remove("is-visible");
  }

  /* ---------- 转场执行器（供 Planner / Coordinator 调用） ---------- */

  function commit(frame) {
    if (!frame) return;
    if (frame.scene === "placeholder") {
      renderPlaceholder(frame.message || "");
      return;
    }
    clearPlaceholder();
    renderRows(frame);
  }

  function executePatch(frame) {
    // 什么都没变，只是播放进度在走：进度由 paintScan 每帧直接写，
    // 这里不需要动 DOM（动了反而会让当前句闪一下）。
    if (frame.scene === "lyrics") track.dataset.sig = sigOf(frame);
  }

  function executeReplace(frame) {
    if (frame.scene === "placeholder") {
      renderPlaceholder(frame.message || "");
      return;
    }
    clearPlaceholder();
    renderRows(frame);
  }

  /**
   * 换句。
   *
   * 之前这里是一整套三行滚动：底部补「下下句」、轨道上移一行、再删掉顶部那行。
   * 用户要求「只显示一行」之后，轨道里永远只有一行，滚动没有物理意义（视觉上
   * 就是整行上下抽动一下），所以整段翻滚逻辑删掉，换句 = 一次快速的淡出淡入。
   *
   * 为什么还留着 executeRoll 这个名字：lyrics-presentation.js 的 Planner 会按
   * 行号差派发 roll 转场，这个入口必须存在。把动画放在这里，Planner 一行不用改。
   */
  function executeRoll(frame, extra) {
    const durationMs = Math.max(0, Number(extra && extra.durationMs) || 0);
    if (durationMs <= 0) {
      executeReplace(frame);
      return null;
    }

    // 淡出 → 换内容 → 淡入。用 executing 类而不是直接写 style：CSS 那边能统一
    // 处理 prefers-reduced-motion（用户关掉动效时只看得到干净的换句）。
    viewport.classList.add("is-rolling");
    window.requestAnimationFrame(() => {
      executeReplace(frame);
      window.requestAnimationFrame(() => viewport.classList.remove("is-rolling"));
    });
    return (finish) => {
      // 比原来的滚动短：换句越快，和歌曲的咬合越准，长动画会让人觉得歌词慢半拍。
      window.setTimeout(finish, Math.min(180, durationMs));
    };
  }

  /** 场景切换（歌词 ↔ 占位、切歌）：整层淡出淡入，不做翻滚。 */
  function executeLayer(frame, extra) {
    const durationMs = Math.max(140, Math.min(300, Number(extra && extra.durationMs) || 300));
    viewport.classList.add("is-layer-switching");
    // 先让淡出跑起来，再换内容：这一帧的可见度最低，换内容看不出跳变。
    window.requestAnimationFrame(() => {
      executeReplace(frame);
      window.requestAnimationFrame(() => viewport.classList.remove("is-layer-switching"));
    });
    return (finish) => {
      window.setTimeout(finish, durationMs);
    };
  }

  function executeReset(frame) {
    viewport.classList.remove("is-rolling", "is-layer-switching");
    executeReplace(frame);
    fitAllRows();
  }

  const coordinator = PRESENTATION
    ? PRESENTATION.createCoordinator({
        reducedMotion: () => reducedMotion,
        commit,
        executePatch,
        executeReplace,
        executeRoll,
        executeLayer,
        executeReset,
      })
    : null;

  /* ---------- 播放状态：锚点 + 本地时钟外推 ---------- */

  const playback = {
    current: null,
    status: "idle",
    position: 0,
    duration: 0,
    local: 0,
    sourceName: "",
    // 服务端时间基准：与 tv.js 一致，外推只依赖本机单调时钟，
    // 不再假设两端 Date.now() 相等（局域网机器时钟偏差很常见）。
    serverTime: 0,
    syncedAt: 0,
  };

  let lines = [];
  let lyricKey = "";
  let lyricAttempts = 0;
  let lyricRetryTimer = 0;
  let lastUpdatedAt = 0;

  function itemKey(item) {
    return `${(item && item.type) || "music"}:${(item && item.sourceKey) || "unknown"}:${(item && (item.id || item.bvid)) || ""}`;
  }

  /**
   * 时间锚点：服务端给 position，本地给单调时钟。
   * 服务端每次播放状态变化都会刷新 updatedAt 并广播，SSE 一到就重设锚点；
   * 两次广播之间用 performance.now() 外推，所以歌词不会卡在整秒上。
   * （windows-app\LyricClient.cs 与 TaskbarLyrics 的 SMTC 外推是同一套做法。）
   */
  function positionNow() {
    if (playback.status !== "playing") return playback.position;
    // 睡眠 / 后台节流期间 performance.now() 继续走，drift 可能到几百秒，
    // 不夹住会把歌词直接钳到片尾。4s 与 lag 的门槛一致。
    const drift = Math.min(4, Math.max(0, (performance.now() - playback.local) / 1000));
    let position = playback.position + drift;
    if (playback.duration > 0) position = Math.min(position, playback.duration);
    return position;
  }

  function applyState(state) {
    if (!state || typeof state !== "object") return;
    const pb = state.playback || {};
    const current = pb.current || null;
    const key = itemKey(current);

    playback.current = current;
    playback.status = String(pb.status || "idle");
    playback.duration = Math.max(0, Number(pb.duration) || 0);
    playback.sourceName = String(state.sourceName || "");
    // serverTime 与 position/startedAt 来自同一台机器，用它做对时锚点。
    const serverNow = Number(state.serverTime) || 0;
    if (serverNow) {
      playback.serverTime = serverNow;
      playback.syncedAt = Date.now();
    }

    // 时间锚点只在 updatedAt 严格变新时才重设。
    // 为什么要这条：/api/state 首次拉取与随手的第一次 SSE 往往带同一份
    // playback（同一个 updatedAt），若无条件重设，第二次会把锚点按旧 position
    // 重新钉一遍，歌词就往后跳一下。同理乱序/重复投递也用它挡掉。
    // 没有 updatedAt 的旧数据（值 0）不做限制，保持兼容。
    const updatedAt = Number(pb.updatedAt) || 0;
    const freshAnchor = updatedAt <= 0 || updatedAt > lastUpdatedAt;
    if (updatedAt > 0) lastUpdatedAt = updatedAt;

    if (freshAnchor) {
      let position = Math.max(0, Number(pb.position) || 0);
      // 服务端广播里的 position 是「主机上次上报时的位置」，本身就滞后了一个
      // 上报周期。用 updatedAt 把这截延迟补回来，否则歌词恒慢半拍。
      // 只补 4 秒以内的：隔了很久才收到的旧广播不能当成「刚播到那儿」。
      if (playback.status === "playing" && updatedAt > 0) {
        // 用服务端自己的时钟算往返滞后，机器时钟不同步时也不会补错。
        const lag = playback.serverTime
          ? (playback.serverTime + (Date.now() - playback.syncedAt) - updatedAt) / 1000
          : (Date.now() - updatedAt) / 1000;
        if (lag > 0 && lag < 4) position += lag;
      }
      // 开播头几秒主机的 position 可能还是 0，用 startedAt 补一下，
      // 否则第一句歌词会晚一两秒才亮起来。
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
      lines = [];
      lyricAttempts = 0;
      if (lyricRetryTimer) {
        window.clearTimeout(lyricRetryTimer);
        lyricRetryTimer = 0;
      }
      void loadLyrics(current, key);
    }
  }

  async function loadLyrics(item, expectedKey) {
    if (!item || item.type !== "music") return;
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

    lines = parsed && Array.isArray(parsed.lines) ? parsed.lines : [];
    track.dataset.sig = "";
    placeholder.dataset.message = "";

    // 平台偶尔要过几秒才有词，网络临时失败也一样，给两次重试机会（3 × 6s ≈ 18s）。
    if ((!lines.length || !data) && lyricAttempts < 3) {
      lyricAttempts += 1;
      lyricRetryTimer = window.setTimeout(() => {
        lyricRetryTimer = 0;
        if (lyricKey === expectedKey) void loadLyrics(item, expectedKey);
      }, 6000);
    }
  }

  /* ---------- 组帧 + 绘制循环 ---------- */

  function buildFrame(position) {
    const current = playback.current;
    if (!current) {
      return { scene: "placeholder", message: "♫ 还没有播放的歌曲，在影院里点一首歌", trackId: "" };
    }
    if (!lines.length) {
      const label = [current.sourceName || "音乐", current.title || ""].filter(Boolean).join(" · ");
      return {
        scene: "placeholder",
        message: label ? `${label} · 暂无同步歌词` : "暂无同步歌词",
        trackId: lyricKey,
      };
    }

    let active = -1;
    try {
      if (LYRICS && typeof LYRICS.activeLineIndex === "function") {
        active = Number(LYRICS.activeLineIndex(lines, position, 0.15));
      }
    } catch {
      active = -1;
    }
    if (!Number.isFinite(active) || active < 0) active = 0;
    if (active >= lines.length) active = lines.length - 1;

    const line = lines[active] || {};
    const prev = lines[active - 1] || {};
    const next = lines[active + 1] || {};

    let scan = null;
    try {
      scan = PRESENTATION ? PRESENTATION.wordScanProgress(line, position) : null;
    } catch {
      scan = null;
    }

    const start = Number(line.time) || 0;
    const end = Number(line.end) || start;
    return {
      scene: "lyrics",
      trackId: lyricKey,
      currentLineIndex: active,
      // 单行模式：上下句仍然照常算出来（调试和后续扩展要用），
      // 但渲染层只看 current，轨道里也只有一行。
      prev: prev.text || "",
      current: line.text || "",
      next: next.text || "",
      prevTrans: prev.trans || "",
      currentTrans: line.trans || "",
      nextTrans: next.trans || "",
      lineProgress: end > start ? (position - start) / (end - start) : 0,
      wordScanProgress: scan,
      singleLine: true,
    };
  }

  let lastSignature = "";
  let rafId = 0;

  /**
   * 逐字填充只写一个 CSS 变量，不动 DOM 结构、不触发重排。
   * 没有逐字时间轴（普通 LRC）时直接给 100%，当前句整体是渐变高亮
   * —— 和 windows-app\LyricsForm.cs 里当前句用 LinearGradientBrush 一致。
   */
  function paintScan(frame) {
    if (frame.scene !== "lyrics") return;
    // 单行模式：当前句就是轨道里唯一那一行。
    const activeRow = track.children[0];
    if (!activeRow || activeRow.dataset.index !== String(frame.currentLineIndex)) return;
    // 逐字流光句：交给 paintFlux，逐帧写每个字的 --lg-g/o/y/s/r。
    // 不是流光句（普通 LRC / 署名行）：沿用原来的 clip-path 扫描。
    if (activeRow.__fluxNodes) {
      if (fluxActive && fluxActive.row !== activeRow) fluxAdopt(activeRow, frame.currentLineIndex);
      paintFlux(positionNow());
      return;
    }
    const scan = frame.wordScanProgress;
    activeRow.style.setProperty("--lg-scan", scan === null ? "100%" : `${(scan * 100).toFixed(2)}%`);
  }

  function tick() {
    rafId = window.requestAnimationFrame(tick);
    if (document.hidden) return;
    if (!coordinator) return;

    const position = positionNow();
    const frame = buildFrame(position);
    const signature = `${frame.scene}\u0001${frame.trackId}\u0001${frame.currentLineIndex}\u0001${frame.message}\u0001${frame.current}\u0001${frame.currentTrans}\u0001${frame.prev}\u0001${frame.next}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      coordinator.push(frame);
    }
    paintScan(frame);
  }

  /* ---------- 拖拽 / 缩放 ---------- */

  let pointer = null;

  function beginPointer(event, mode) {
    if (event.button !== 0) return;
    if (prefs.locked) return;
    pointer = { mode, id: event.pointerId, moved: false };
    try {
      panel.setPointerCapture(event.pointerId);
    } catch {}
    postToHost({ type: "desklyrics", action: mode === "drag" ? "drag-begin" : "resize-begin" });
    event.preventDefault();
  }

  panel.addEventListener("pointerdown", (event) => {
    if (event.target.closest(".resize-grip")) return;
    beginPointer(event, "drag");
  });

  if (resizeGrip) {
    resizeGrip.addEventListener("pointerdown", (event) => {
      event.stopPropagation();
      beginPointer(event, "resize");
    });
  }

  panel.addEventListener("pointermove", (event) => {
    if (!pointer || event.pointerId !== pointer.id) return;
    const dx = Number(event.movementX) || 0;
    const dy = Number(event.movementY) || 0;
    if (!dx && !dy) return;
    pointer.moved = true;
    postToHost({
      type: "desklyrics",
      action: pointer.mode === "drag" ? "drag-move" : "resize-move",
      dx,
      dy,
    });
  });

  function endPointer(event) {
    if (!pointer) return;
    const mode = pointer.mode;
    pointer = null;
    try {
      panel.releasePointerCapture(event.pointerId);
    } catch {}
    postToHost({ type: "desklyrics", action: mode === "drag" ? "drag-end" : "resize-end" });
  }

  panel.addEventListener("pointerup", endPointer);
  panel.addEventListener("pointercancel", endPointer);

  /* ---------- 右键菜单 ---------- */

  const menu = document.createElement("div");
  menu.className = "menu";
  menu.hidden = true;
  document.body.appendChild(menu);

  function closeMenu() {
    menu.hidden = true;
    menu.replaceChildren();
  }

  function setLocked(locked) {
    prefs.locked = Boolean(locked);
    document.body.dataset.locked = prefs.locked ? "true" : "false";
    postToHost({ type: "desklyrics", action: "lock", value: prefs.locked });
  }

  function changeFontScale(delta) {
    const next = Math.max(0.5, Math.min(1.9, Number((prefs.fontScale + delta).toFixed(2))));
    if (next === prefs.fontScale) return;
    prefs.fontScale = next;
    measure();
    fitAllRows();
    postToHost({ type: "desklyrics", action: "font-scale", value: next });
  }

  /**
   * 换材质档位。真正干活的是主进程（Win32 合成 + 圆角 region），
   * 页面只做两件事：把当前档位写到 body[data-material] 上让 CSS 分支，
   * 以及（solid 档）打开自己的半透明板。
   *
   * 为什么要 data-material：blur / acrylic 是系统在窗口底下合成的，
   * 页面再叠一层 rgba 底色就等于「雾上加雾」，画面会整体发灰。
   * 所以这三档必须让 CSS 底色退成完全透明。
   */
  function applyMaterialToDom() {
    const material = MATERIALS.includes(prefs.material) ? prefs.material : "none";
    document.body.dataset.material = material;
    // 只有 solid 档由页面自己画板；none 也不画。
    panel.classList.toggle("has-bg", material === "solid");
    const root = document.documentElement;
    root.style.setProperty("--lg-panel-alpha", String(prefs.materialOpacity));
  }

  function setMaterial(material) {
    const next = MATERIALS.includes(material) ? material : "none";
    if (next === prefs.material) return;
    prefs.material = next;
    prefs.hasBackground = next === "solid";
    applyMaterialToDom();
    postToHost({ type: "desklyrics", action: "material", value: next });
  }

  function cycleMaterial() {
    const index = MATERIALS.indexOf(prefs.material);
    setMaterial(MATERIALS[(index + 1) % MATERIALS.length]);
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

  function buildMenu() {
    const materialLabel = MATERIAL_LABELS[prefs.material] || prefs.material;
    const items = [
      { label: `字号 ${Math.round(prefs.fontScale * 100)}%　＋`, action: () => changeFontScale(0.08) },
      { label: `字号 ${Math.round(prefs.fontScale * 100)}%　－`, action: () => changeFontScale(-0.08) },
      { label: `材质：${materialLabel}　▸`, action: cycleMaterial },
    ];
    // 只有 solid（页面自己在画板）与 blur/acrylic（系统合成）才谈得上浓淡；
    // none 档不显示这两项，免得出现点了没反应的菜单项。
    if (prefs.material !== "none") {
      items.push(
        { label: `不透明度 ${Math.round(prefs.materialOpacity * 100)}%　＋`, action: () => changeMaterialOpacity(0.08) },
        { label: `不透明度 ${Math.round(prefs.materialOpacity * 100)}%　－`, action: () => changeMaterialOpacity(-0.08) }
      );
    }
    items.push(
      { label: `全屏时让位：${prefs.yieldToFullscreen ? "开" : "关"}`, action: toggleYield },
      { label: "锁定（鼠标穿透）", action: () => setLocked(true) },
      { label: "隐藏桌面歌词", action: () => postToHost({ type: "desklyrics", action: "hide" }) },
      { label: "打开主窗口", action: () => postToHost({ type: "desklyrics", action: "open-main" }) }
    );
    menu.replaceChildren(
      ...items.map((item) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "menu-item";
        button.textContent = item.label;
        button.addEventListener("click", () => {
          closeMenu();
          item.action();
        });
        return button;
      })
    );
  }

  panel.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    if (prefs.locked) return;
    buildMenu();
    menu.hidden = false;
    // 菜单跟着光标走，但夹在窗口内，别被裁掉。
    const rect = menu.getBoundingClientRect();
    const x = Math.min(event.clientX, Math.max(0, window.innerWidth - rect.width - 4));
    const y = Math.min(event.clientY, Math.max(0, window.innerHeight - rect.height - 4));
    menu.style.left = `${x}px`;
    menu.style.top = `${y}px`;
  });

  document.addEventListener("pointerdown", (event) => {
    if (!menu.hidden && !menu.contains(event.target)) closeMenu();
  });
  window.addEventListener("blur", closeMenu);
  window.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeMenu();
  });

  /* ---------- 宿主消息 ---------- */

  function applyPrefs(raw) {
    if (!raw || typeof raw !== "object") return;
    if (typeof raw.locked === "boolean") prefs.locked = raw.locked;
    if (typeof raw.hasBackground === "boolean") prefs.hasBackground = raw.hasBackground;
    if (Number.isFinite(Number(raw.fontScale))) {
      prefs.fontScale = Math.max(0.5, Math.min(1.9, Number(raw.fontScale)));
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
    document.body.dataset.locked = prefs.locked ? "true" : "false";
    // 让位状态也挂到 DOM 上：让位时说明有全屏应用压着，面板可以自动淡一点，
    // 不去跟游戏抢视觉（这不是隐藏，只是降低存在感）。
    document.body.dataset.yielded = prefs.yielded ? "true" : "false";
    applyMaterialToDom();
    measure();
    fitAllRows();
  }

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

  async function bootstrap() {
    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (response.ok) applyState(await response.json());
    } catch {}

    try {
      events = new EventSource("/api/events");
      events.addEventListener("state", (event) => {
        try {
          applyState(JSON.parse(event.data));
        } catch {}
      });
      // EventSource 会自动重连，但断线期间歌词会停在旧曲目且没有任何提示。
      // 重连成功时主动补一次 /api/state，保证曲目和进度立刻追上。
      events.addEventListener("open", () => {
        fetch("/api/state", { cache: "no-store" })
          .then((r) => (r.ok ? r.json() : null))
          .then((next) => { if (next) applyState(next); })
          .catch(() => {});
      });
    } catch {
      events = null;
    }
  }

  /* ---------- 尺寸变化 ---------- */

  let resizePending = 0;
  function onResize() {
    if (resizePending) return;
    resizePending = window.requestAnimationFrame(() => {
      resizePending = 0;
      measure();
      // 行高变了必须重算每行的 --fit，否则拉窄窗口后长句仍按旧宽度缩放被裁。
      // 纯进度帧不会重建 DOM，只改 sig 是不够的。
      if (typeof fitAllRows === "function") fitAllRows();
      track.dataset.sig = "";
      lastSignature = "";
    });
  }

  window.addEventListener("resize", onResize);
  // 系统睡眠唤醒后单调时钟与服务端进度脱节：立刻重设锚点，避免歌词停在片尾。
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && playback.status === "playing") {
      playback.position = positionNow();
      playback.local = performance.now();
      fetch("/api/state", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((next) => { if (next) applyState(next); })
        .catch(() => {});
    }
  });
  if (typeof ResizeObserver === "function") {
    try {
      new ResizeObserver(onResize).observe(viewport);
    } catch {}
  }

  /* ---------- 启动 ---------- */

  measure();
  document.body.dataset.locked = "false";
  document.body.dataset.material = prefs.material;
  document.body.dataset.yielded = "false";
  renderPlaceholder("♫ 正在读取播放状态…");
  postToHost({ type: "desklyrics", action: "ready" });
  void bootstrap();
  rafId = window.requestAnimationFrame(tick);

  // 调试钩子：只在 desktop-lyrics.html?debug=1 时暴露。
  // 桌面歌词的滚动/逐字问题很难靠肉眼定位，这里留一个能直接喂假状态、
  // 直接拿当前帧的入口 —— 排查时不必去改服务端数据或真的放一首歌。
  if (/[?&]debug=1\b/.test(location.search)) {
    window.__lgDebug = {
      getLines: () => lines,
      setLines: (next) => {
        lines = Array.isArray(next) ? next : [];
        lyricKey = "debug";
      },
      getPlayback: () => ({ ...playback }),
      setPlayback: (patch) => Object.assign(playback, patch || {}, { local: performance.now() }),
      applyState,
      buildFrame: (position) => buildFrame(typeof position === "number" ? position : positionNow()),
      pushFrame: (frame) => coordinator && coordinator.push(frame),
      paintScan,
      // 流光调试：喂一行带逐字时间轴的假歌词，冻结在 position 画一遍。
      debugFlux: (text, position) => {
        const pos = Number.isFinite(Number(position)) ? Number(position) : 1.2;
        const dur = 6;
        const words = Array.from(String(text)).map((ch, i) => ({
          text: ch,
          start: i * (dur / String(text).length),
          end: (i + 1) * (dur / String(text).length),
        }));
        lines = [{ text, time: 0, end: dur, words }];
        lyricKey = "debug-flux";
        playback.current = { sourceKey: "debug", title: text };
        playback.status = "playing";
        playback.position = pos;
        playback.duration = dur;
        playback.local = performance.now();
        lastSignature = "";
        const frame = buildFrame(pos);
        coordinator && coordinator.reset(frame);
        const row = track.children[0];
        if (row && row.__fluxNodes) { fluxAdopt(row, 0); paintFlux(pos); }
        return row ? { chars: row.__fluxNodes ? row.__fluxNodes.length : 0, isFlux: Boolean(row.__fluxNodes) } : null;
      },
      debugPaintFlux: (position) => paintFlux(position),
      getFrame: () => (coordinator ? coordinator.getFrame() : null),
      getPrefs: () => ({ ...prefs }),
      applyPrefs,
      setMaterial,
      changeMaterialOpacity,
      toggleYield,
    };
  }

  window.addEventListener("beforeunload", () => {
    if (rafId) window.cancelAnimationFrame(rafId);
    if (events) {
      try {
        events.close();
      } catch {}
    }
    if (lyricRetryTimer) window.clearTimeout(lyricRetryTimer);
  });
})();
