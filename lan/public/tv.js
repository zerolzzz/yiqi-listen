/* ============================================================
   一起听 · TV 大屏脚本（星河 + 唱片 + 沉浸歌词）
   ------------------------------------------------------------
   数据来源：/api/state 首屏 + /api/events (SSE) 增量
   歌词来源：/api/lyrics（点击换歌时拉一次，带 itemKey 防串台）
   视觉：封面取主色 → 星河粒子 + 唱片辉光 + 当前句填色
   ============================================================ */
(() => {
  // 影院版把 TV 大屏当同源 iframe 嵌入；Esc 落在 iframe 里不会冒泡到父页，
  // 这里转发一条同源消息，由父页 closeImmersive() 退出，底层 audio 不中断。
  if (window.parent !== window) {
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      try { window.parent.postMessage({ type: "yiqi-immersive-esc" }, location.origin); } catch {}
    }, true);
  }
  const els = {
    stageMedia: document.querySelector("#stageMedia"),
    starCanvas: document.querySelector("#starCanvas"),
    qrBig: document.querySelector("#qrBig"),
    qrAddress: document.querySelector("#qrAddress"),
    qrPause: document.querySelector("#qrPause"),
    pauseAddr: document.querySelector("#pauseAddr"),
    stage: document.querySelector(".tv-stage"),
    nextBox: document.querySelector("#nextBox"),
    nextTitle: document.querySelector("#nextTitle"),
    nextWho: document.querySelector("#nextWho"),
    currentCover: document.querySelector("#currentCover"),
    currentSource: document.querySelector("#currentSource"),
    currentTitle: document.querySelector("#currentTitle"),
    currentArtist: document.querySelector("#currentArtist"),
    elapsed: document.querySelector("#elapsed"),
    duration: document.querySelector("#duration"),
    progress: document.querySelector("#progress"),
    lyrics: document.querySelector("#lyrics"),
    lyricTrack: document.querySelector("#lyricTrack"),
    amllStage: document.querySelector("#amllStage"),
    noLyric: document.querySelector("#noLyric"),
    nlTitle: document.querySelector("#nlTitle"),
    nlSub: document.querySelector("#nlSub"),
    nlBars: document.querySelector("#nlBars"),
    nlDot: document.querySelector("#nlDot"),
    nlElapsed: document.querySelector("#nlElapsed"),
    nlDuration: document.querySelector("#nlDuration"),
    lyricModeToggle: document.querySelector("#lyricModeToggle"),
  };

  const DEFAULT_PALETTE = { accent: "#9cffdf", rgb: [156, 255, 223], primary: "#eafcff" };

  // r72 · 沉浸歌词字体（控制室「沉浸歌词外观」下拉）：值必须与 server.mjs 的 LYRICS_IMMERSIVE_FONTS 一致。
  // 字体栈对齐影院版底栏流光（cinema.js FLUX_FONTS）。
  const IMMERSIVE_FONTS = {
    system: "",
    yahei: '"Microsoft YaHei", "PingFang SC", sans-serif',
    dengxian: '"DengXian", "等线", sans-serif',
    simhei: '"SimHei", "黑体", sans-serif',
    simsun: '"SimSun", "宋体", serif',
    kaiti: '"KaiTi", "楷体", serif',
  };

  const store = {
    data: null,
    lines: [],
    fallback: [],
    itemKey: "",
    lyricKey: "",
    rowH: 0,
    rowEls: [],
    rowTexts: [],
    karaokeFill: null,
    karaokeFrom: 0,
    karaokeTo: 0,
    karaokeWords: null,
    karaokeIndex: 0,
    karaokeLastPos: -Infinity,
    coverUrl: "",
    coverRaw: "",
    syncedAt: 0,
    serverTime: 0,
    activeLine: -1,
    mediaLayer: null,
    nextSig: "",
    appliedPalette: "",
    // 无歌词模式：正在拉歌词的那一小段时间不算「无歌词」，否则会闪一下
    lyricsPending: "",
    nlKey: "",
    // 歌词模式（手机端专属）：只留 封面 / 歌名 / 歌手 / 歌词，收起其余装饰
    lyricMode: false,
  };

  let palette = DEFAULT_PALETTE;
  let lastBlessingPlaybackId = "";   // 检测「重播同一首」：playbackId 变但 clientKey 不变时清 seen

  /* ---------------- 基础工具 ---------------- */

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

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

  // 曲目自带 coverUrl 为空时，让服务端按 平台+id 反查；酷我等带歌名/歌手走兜底。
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
    // r79 · 歌曲没有封面 → 控制台设置的自定义默认专辑封面（没设置时为空串）
    return String(store?.data?.defaultCoverUrl || "");
  }

  function currentPosition() {
    const playback = store.data?.playback;
    if (!playback) return 0;
    const base = Number(playback.position) || 0;
    if (playback.status !== "playing") return base;
    // 用「收到状态时的位置 + 本地流逝时间」推算，而不是拿本机时钟减 startedAt：
    // 电视盒子的系统时间常和主机差几秒，一减就整段歌词错位
    const since = store.syncedAt ? Math.max(0, (Date.now() - store.syncedAt) / 1000) : 0;
    let position = base + since;
    if (playback.startedAt && store.serverTime) {
      // startedAt 与 serverTime 同一台服务器的时钟，换算不受本机时间影响
      position = Math.max(position, (store.serverTime + since * 1000 - playback.startedAt) / 1000);
    }
    return position;
  }

  /* ---------------- 封面取色 ---------------- */

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    if (max === min) return [0, 0, l];
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h;
    if (max === rn) h = ((gn - bn) / d + (gn < bn ? 6 : 0)) / 6;
    else if (max === gn) h = ((bn - rn) / d + 2) / 6;
    else h = ((rn - gn) / d + 4) / 6;
    return [h * 360, s, l];
  }

  function hslToRgb(h, s, l) {
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const hp = ((h % 360) + 360) % 360 / 60;
    const x = c * (1 - Math.abs((hp % 2) - 1));
    let rgb = [0, 0, 0];
    if (hp < 1) rgb = [c, x, 0];
    else if (hp < 2) rgb = [x, c, 0];
    else if (hp < 3) rgb = [0, c, x];
    else if (hp < 4) rgb = [0, x, c];
    else if (hp < 5) rgb = [x, 0, c];
    else rgb = [c, 0, x];
    const m = l - c / 2;
    return rgb.map((v) => Math.round(clamp(v + m, 0, 1) * 255));
  }

  function applyPalette(rgb) {
    let next;
    if (!rgb || rgb.length !== 3 || !rgb.every((v) => Number.isFinite(v))) {
      next = DEFAULT_PALETTE;
    } else {
      const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
      // 封面偏灰时把饱和度托到 55 以上，否则舞台上会一片惨白
      const accent = hslToRgb(h, clamp(Math.max(s * 1.25, 0.6), 0.6, 0.95), clamp(l + 0.14, 0.58, 0.74));
      const primary = hslToRgb(h, clamp(s * 0.45, 0.12, 0.4), 0.92);
      next = { accent: `rgb(${accent.join(",")})`, rgb: accent, primary: `rgb(${primary.join(",")})` };
    }
    const key = next.accent;
    if (key === store.appliedPalette) return;
    store.appliedPalette = key;
    palette = next;
    const root = document.documentElement.style;
    root.setProperty("--stage-accent", next.accent);
    root.setProperty("--stage-accent-rgb", next.rgb.join(", "));
    root.setProperty("--stage-primary", next.primary);
    stars.setPalette(next.rgb);
  }

  function extractPalette(url) {
    return new Promise((resolve) => {
      if (!url) return resolve(null);
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.decoding = "async";
      img.onload = () => {
        try {
          const size = 32;
          const canvas = document.createElement("canvas");
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size).data;
          let r = 0;
          let g = 0;
          let b = 0;
          let weightSum = 0;
          for (let i = 0; i < data.length; i += 4) {
            const R = data[i];
            const G = data[i + 1];
            const B = data[i + 2];
            const max = Math.max(R, G, B);
            const min = Math.min(R, G, B);
            const sat = max === 0 ? 0 : (max - min) / max;
            const lum = (0.2126 * R + 0.7152 * G + 0.0722 * B) / 255;
            // 跳过纯黑纯白，剩下的按饱和度加权，避免大面积灰底把颜色拉平
            if (lum < 0.05 || lum > 0.97) continue;
            const weight = 0.25 + sat * 2.4 + (1 - Math.abs(lum - 0.55)) * 0.4;
            r += R * weight;
            g += G * weight;
            b += B * weight;
            weightSum += weight;
          }
          if (!weightSum) return resolve(null);
          resolve([Math.round(r / weightSum), Math.round(g / weightSum), Math.round(b / weightSum)]);
        } catch {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    });
  }

  /* ---------------- 星河粒子（Canvas 2D，rAF 逐帧绘制） ----------------
     粒子是缓慢飘移 + 各自固定相位闪烁的背景底噪（CSS opacity .5）。
     这里保持真实动画，不做静态烘焙。

     手机上要付的代价是「每帧把一块画布重新上传并合成到全屏」，所以做两处收敛，
     让它在 3 倍屏上也跑得动，而不是把动画整个删掉：
       ① dpr 上限 1.5 —— 3 倍屏上按 1.5 采样，画布 585×1266，上采样由 GPU 做；
          再高就是纯浪费，粒子本身只有一个圆点大小。
       ② 30fps 节流 —— 飘移速度是 5~25px/s，60fps 与 30fps 肉眼几乎无差，
          但合成次数直接减半。
       ③ 只在页面可见时跑 —— 切到后台立刻停，回来再续。 */

  const stars = (() => {
    const canvas = els.starCanvas;
    const ctx = canvas.getContext("2d");
    let width = 0;
    let height = 0;
    let dpr = 1;
    let particles = [];
    let sprite = null;
    let spriteColor = "";
    let raf = 0;
    let lastFrame = 0;

    function buildSprite(rgb) {
      const size = 64;
      const c = document.createElement("canvas");
      c.width = size;
      c.height = size;
      const g = c.getContext("2d");
      const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.22, `rgba(${rgb.join(",")},0.78)`);
      grad.addColorStop(0.55, `rgba(${rgb.join(",")},0.18)`);
      grad.addColorStop(1, `rgba(${rgb.join(",")},0)`);
      g.fillStyle = grad;
      g.beginPath();
      g.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2);
      g.fill();
      sprite = c;
      spriteColor = rgb.join(",");
    }

    function buildParticles() {
      const target = Math.round(clamp(width / 7.5, 60, 190));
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

    // 逐帧绘制：每个粒子按 z 决定亮度与大小，按 phase 做呼吸式闪烁，
    // 再叠一点极慢的横向漂移，整体看起来像静室里的浮尘，不是会动的星空屏保
    function paint(now) {
      ctx.clearRect(0, 0, width, height);
      for (const p of particles) {
        const twinkle = 0.55 + 0.45 * Math.sin(now / 640 + p.phase * 3.1);
        const alpha = (0.08 + 0.6 * p.z) * twinkle;
        const size = p.radius * (0.6 + p.z * 1.5);
        ctx.globalAlpha = clamp(alpha, 0, 0.85);
        ctx.drawImage(sprite, p.x - size * 2, p.y - size * 2, size * 4, size * 4);
      }
      ctx.globalAlpha = 1;
    }

    // 位置推进与边界回绕：往左上飘，出界后从对面补回来，粒子总数恒定
    function advance(dt) {
      const secs = dt / 1000;
      for (const p of particles) {
        p.x -= p.speed * p.drift * secs * 0.5;
        p.y += p.speed * secs * 0.18;
        if (p.x < -12) p.x = width + 12;
        if (p.y > height + 12) p.y = -12;
      }
    }

    function tick(now) {
      raf = requestAnimationFrame(tick);
      // 30fps 节流：飘移速度很慢，30 帧完全够；合成次数直接少一半
      if (now - lastFrame < 33) return;
      const dt = lastFrame ? Math.min(64, now - lastFrame) : 16;
      lastFrame = now;
      advance(dt);
      paint(now);
    }

    function start() {
      if (raf || !width || !height) return;
      lastFrame = 0;
      raf = requestAnimationFrame(tick);
    }

    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      lastFrame = 0;
    }

    // 后台标签页不用画：省电，也避免回来时一堆积压帧
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) stop();
      else start();
    });

    function resize() {
      width = canvas.clientWidth || window.innerWidth;
      height = canvas.clientHeight || window.innerHeight;
      // 3 倍屏按 1.5 采样：粒子只有一个圆点大，再高看不出差别，
      // 但每帧要合成的像素翻倍 —— 这是移动端最划算的一档
      dpr = Math.min(1.5, window.devicePixelRatio || 1);
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (!sprite || spriteColor !== palette.rgb.join(",")) buildSprite(palette.rgb);
      buildParticles();
      lastFrame = 0;
      start();
    }

    window.addEventListener("resize", () => {
      clearTimeout(resize._timer);
      resize._timer = setTimeout(resize, 180);
    });

    resize();

    return {
      setPalette(rgb) {
        if (spriteColor === rgb.join(",")) return;
        buildSprite(rgb);
      },
      // 歌词模式整块收掉星河时调用，避免白跑 rAF
      pause: stop,
      resume: start,
    };
  })();

  /* ---------------- 歌词解析 ----------------
     解析逻辑已抽到共享模块 /lyrics.js（tv.js / app.js / 单测共用），
     这里只调统一入口；yrc / 增强 LRC 命中时行里自带 words（逐字时间轴）。 */

  /* ---------------- 歌词舞台（整块滚动） ---------------- */

  function lyricLineCount() {
    // 歌词模式只露 5 行：行数少了每行更高，字号才放得开；而且 5 是奇数，
    // center = (5-1)/2 = 2 正好有一行落在容器的几何中心，不用容忍半行偏移。
    // 横屏时高度只剩 322px 左右，5 行 × 64px 排下来字反而比竖屏小，
    // 收到 3 行（约 107px/行）才配得上「整块屏幕就这一件事」
    if (store.lyricMode) {
      const landscape = window.matchMedia("(orientation: landscape)").matches;
      return landscape ? 3 : 5;
    }
    return clamp(Number(store.data?.lyricsLineCount) || 8, 1, 8);
  }

  // 量字宽用的离屏画布：某些歌词一整句四五十个字，光靠 CSS 只能截断
  const measureCtx = document.createElement("canvas").getContext("2d");

  // 行高 = 容器高 / 行数。行高固定住，当前句放大才不会把整块顶得跳
  function syncRowHeight() {
    const stage = els.lyrics;
    if (!stage) return 0;
    const height = stage.clientHeight;
    if (!height) return 0;
    // 横屏时右下角「下一首」压在歌词区底部，得给它留一条；
    // 不留的话最后一行（尤其带译文的两行）会跟它叠在一起。
    // 歌词模式里 next 已经被 CSS 收掉了，再留就是白掉 34px 让每行都变矮
    const reserve = (!store.lyricMode && window.matchMedia("(orientation: landscape)").matches) ? 34 : 0;
    const rowH = Math.max(24, (height - reserve) / lyricLineCount());
    stage.style.setProperty("--row-h", `${rowH.toFixed(2)}px`);
    store.rowH = rowH;
    return rowH;
  }

  // 歌名长短差很多（英文歌名尤其长），固定字号会折行把下面的金线顶掉。
  // 按容器宽度缩字号，始终保持单行。
  function fitOneLine(el, min = 0.6) {
    if (!el || !measureCtx) return;
    // 量基准字号前要先摘掉上一次的缩放，否则会越量越小；
    // 但元素此刻是隐藏的（宽度 0）就得把旧值放回去 —— 否则这一趟白跑，
    // 等它重新显示时已经没人再来补这一次测量了
    const prev = el.style.getPropertyValue("--title-fit");
    el.style.removeProperty("--title-fit");
    const width = el.clientWidth;
    const text = String(el.textContent || "").trim();
    if (!width || !text) {
      if (prev) el.style.setProperty("--title-fit", prev);
      return;
    }
    const style = getComputedStyle(el);
    const baseSize = parseFloat(style.fontSize) || 0;
    if (!baseSize) {
      if (prev) el.style.setProperty("--title-fit", prev);
      return;
    }
    measureCtx.font = `${style.fontWeight} ${baseSize}px ${style.fontFamily}`;
    const natural = measureCtx.measureText(text).width * 1.04;
    if (natural > width) el.style.setProperty("--title-fit", clamp(width / natural, min, 1).toFixed(3));
  }

  function fitTitle() {
    fitOneLine(els.currentTitle);
    fitOneLine(els.nlTitle);
  }

  // 单行不折：量出来放不下就缩字号，缩到 0.42 倍为止
  function fitLine(line, avail) {
    if (!line) return;
    line.style.removeProperty("--fit");
    if (!measureCtx || !avail) return;

    // 译文单独量：跟主行一起缩会把小字糊成一片，只在真放不下时收一档
    const transEl = line.parentElement?.querySelector(".lyric-trans");
    if (transEl) {
      transEl.style.removeProperty("--fit");
      const transText = String(transEl.textContent || "").trim();
      const transStyle = getComputedStyle(transEl);
      const transSize = parseFloat(transStyle.fontSize) || 0;
      if (transSize && transText) {
        measureCtx.font = `${transStyle.fontWeight} ${transSize}px ${transStyle.fontFamily}`;
        const transWidth = measureCtx.measureText(transText).width * 1.04;
        if (transWidth > avail) transEl.style.setProperty("--fit", clamp(avail / transWidth, 0.66, 1).toFixed(3));
      }
    }

    if (line.classList.contains("is-hint")) return;
    // 读底层文本，避免把填色层的同一段话算两遍
    const source = line.querySelector(".k-base") || line;
    const text = String(source.textContent || "").trim();
    if (!text) return;
    const style = getComputedStyle(line);
    const baseSize = parseFloat(style.fontSize) || 0;
    if (!baseSize) return;
    measureCtx.font = `${style.fontWeight} ${baseSize}px ${style.fontFamily}`;
    // 画布量不到 letter-spacing，多留 4% 余量
    const natural = measureCtx.measureText(text).width * 1.04;
    if (natural > avail) line.style.setProperty("--fit", clamp(avail / natural, 0.42, 1).toFixed(3));
  }

  function fitLyricLines() {
    const stage = els.lyrics;
    if (!stage) return;
    const avail = stage.clientWidth - 6;
    for (const line of stage.querySelectorAll(".lyric-line")) fitLine(line, avail);
  }

  function rowHtml(index, active) {
    const entry = store.rowTexts[index] || { text: "", trans: "" };
    const safe = escapeHtml(entry.text || "");
    const trans = entry.trans ? escapeHtml(entry.trans) : "";
    const isActive = index === active;
    // 署名行（作词/作曲/编曲…）：照常滚出来，但不走逐字填色那套 —— 它不是唱出来的
    const isCredit = Boolean(entry.credit);
    let cellCls = "lyric-cell";
    let lineCls = "lyric-other";
    if (isCredit) lineCls += " is-credit";
    if (isActive) cellCls += " is-active";
    else if (index < active) { cellCls += " is-done"; lineCls += " is-done"; }
    else if (index === active + 1) { cellCls += " is-next"; lineCls += " is-next"; }

    // 当前句：双层文本，底层暗、上层按进度裁切出亮色，形成逐字填充。
    // 行带 words（真逐字或伪逐字）时两层都按字拆 span：结构完全一致才能逐像素对齐，
    // 每个字独立裁切，换气/停顿时整行填色不再爬行
    const words = entry.words || [];
    // 歌词模式（手机端）：不要逐字扫光。这是「安静看字」的场景，
    // 扫光在 5 行大字上会显得躁，而且双层 DOM + 逐帧 clip-path 在手机上是纯负担。
    // 直接单层静态亮色，只跟着整块滚 —— 歌名/歌手也是静态的，视觉语言才统一。
    const plainActive = store.lyricMode;
    const lineHtml = isActive && !isCredit && !plainActive
      ? (words.length
        ? (() => {
            const spans = words.map((word) =>
              `<span class="kw" data-s="${word.start.toFixed(3)}" data-e="${word.end.toFixed(3)}">${escapeHtml(word.text) || "&nbsp;"}</span>`
            ).join("");
            return `<span class="lyric-line lyric-current"><span class="k-base">${spans}</span><span class="k-fill is-word" aria-hidden="true">${spans}</span></span>`;
          })()
        : `<span class="lyric-line lyric-current"><span class="k-base">${safe || "&nbsp;"}</span><span class="k-fill" aria-hidden="true"><span>${safe || "&nbsp;"}</span></span></span>`)
      : `<span class="lyric-line ${isActive && !isCredit ? "lyric-current is-plain" : lineCls}">${safe || "&nbsp;"}</span>`;
    // 译文：主句下面一行小字，跟着整块一起滚动，不做单独的进出动画
    const transHtml = trans ? `<span class="lyric-trans">${trans}</span>` : "";
    return `<span class="${cellCls}">${lineHtml}${transHtml}</span>`;
  }

  // 只重画变化附近的那几行：整首歌词几十行，没必要每换一句就全刷
  function paintRows(from, to) {
    const end = Math.min(store.rowEls.length - 1, to);
    for (let index = Math.max(0, from); index <= end; index += 1) {
      const el = store.rowEls[index];
      if (el) el.innerHTML = rowHtml(index, store.activeLine);
    }
  }

  function buildTrack(mode, texts) {
    const track = els.lyricTrack;
    if (!track) return;
    // 统一成 { text, trans }，提示文案这种纯字符串也能走同一套渲染
    store.rowTexts = texts.map((entry) => (typeof entry === "string" ? { text: entry, trans: "" } : entry));
    store.rowEls = [];
    store.activeLine = -1;
    const frag = document.createDocumentFragment();
    store.rowTexts.forEach((entry, index) => {
      const row = document.createElement("div");
      row.className = "lyric-row";
      row.innerHTML = mode === "hint"
        ? `<span class="lyric-cell"><span class="lyric-line is-hint">${escapeHtml(entry.text) || "&nbsp;"}</span></span>`
        : rowHtml(index, -1);
      frag.append(row);
      store.rowEls.push(row);
    });
    // 换歌时整块直接归位，不要从上一首的位置滑过来
    track.style.transition = "none";
    track.style.transform = "translateY(0)";
    track.replaceChildren(frag);
    requestAnimationFrame(() => { track.style.transition = ""; });
  }

  // 某个时间点该高亮第几句（署名行限时停留，逻辑在共享模块里）
  function activeLineIndex(position) {
    if (!store.lines.length) return -1;
    const index = window.YiqiLyrics.activeLineIndex(store.lines, position);
    // 还没到第一句时沿用旧行为：先把第一句当当前句（不填色，等它真正开口）
    return index < 0 ? 0 : index;
  }

  /* 滚动：整块往上平移 (active - 中间行) 行。
     唱过的自然被推上去、未唱的从下面补上来，全程不做 DOM 重排。
     到最后一句时再按播放进度继续往上走，唱完整块滚出顶部，
     下一首重新从上面开始 —— 这就是「唱完就走完、然后消失」。 */
  function scrollLyrics(active, position) {
    const track = els.lyricTrack;
    const rowH = store.rowH || syncRowHeight();
    if (!track || !rowH) return;
    const center = Math.floor((lyricLineCount() - 1) / 2);
    let offset = (active - center) * rowH;

    const lines = store.lines;
    const last = lines.length - 1;
    let tailing = false;
    if (active >= last && last > 0) {
      const playback = store.data?.playback || {};
      const duration = Number(playback.duration) || 0;
      const start = lines[last]?.time ?? 0;
      // 跟着剩余时长走；结尾有长间奏时最多 14 秒滚完，不让最后一句赖在屏幕上
      const span = duration > start + 2 ? Math.min(duration - start, 14) : 8;
      const tail = clamp((position - start) / span, 0, 1);
      if (tail > 0) {
        tailing = true;
        // 最后一行在中间那行，走 (中间行 + 2) 行就完全出了顶边，不用整屏高的位移
        offset += tail * (center + 2) * rowH;
      }
    }

    // 收尾是每帧小幅推进的，用短一点的线性过渡接住，别用换句那个 0.72s 的大缓动
    const transition = tailing ? "transform .3s linear" : "";
    if (track.style.transition !== transition) track.style.transition = transition;

    const value = `translateY(${(-offset).toFixed(1)}px)`;
    if (track.style.transform !== value) track.style.transform = value;
  }

  /* ---------------- r71 · 沉浸模式歌词：AMLL 逐字舞台 ----------------
     影院「沉浸」按钮打开的 TV 大屏，歌词换成和影院底栏同款的 AMLL 0.5.2 逐字舞台
     （YAQMC 同款样式）：粗体左对齐大行、当前句逐字扫光 + 弹性抬升、远处行缩小变淡模糊、
     换句弹簧滚动，全部由 AMLL 官方 DomLyricPlayer 自己算。
     引擎（./vendor/amll/amll-core.bundle.mjs）动态加载；只有「时间轴歌词」交给 AMLL：
     引擎加载中 / 加载失败 / 待机提示 / 静态歌词 / 无歌词版式 仍走旧版 #lyricTrack。 */
  const AMLL_APP_BUILD = "20261230-r79";
  const AMLL_BUNDLE_URL = "./vendor/amll/amll-core.bundle.mjs";
  const AMLL_ALIGN_POSITION = 0.4;   // 当前句中心落在舞台高的 40%（上少下多，YAQMC 默认 0.35 同思路）
  const amllState = {
    mod: null,        // null=未加载 · false=加载失败（永久回退旧版）· 模块对象=就绪
    loading: null,    // 加载中的 Promise
    player: null,     // AMLL LyricPlayer 实例
    stage: null,      // 播放器挂在哪个 #amllStage
    key: "",          // 当前 setLyricLines 对应的「歌 + 歌词列表」
    lines: null,      // 当前 store.lines 引用
    built: null,      // 送进 AMLL 的 LyricLine[]（毫秒）
    active: false,    // .lyric-stage 是否已交给 AMLL
    lastTime: -1,     // 上一帧喂给 AMLL 的毫秒时间
    lastTick: 0,      // 上一帧 performance.now()
    playing: null,    // 上一帧告诉 AMLL 的播放状态
    styleSig: "",
  };

  function amllReducedMotion() {
    try { return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches === true; } catch { return false; }
  }

  /** 动态加载引擎（只加载一次；失败返回 null 并永久回退旧版歌词轨道） */
  function amllEnsureLoading() {
    if (amllState.mod) return Promise.resolve(amllState.mod);
    if (amllState.mod === false) return Promise.resolve(null);
    if (amllState.loading) return amllState.loading;
    amllState.loading = import(`${AMLL_BUNDLE_URL}?v=${AMLL_APP_BUILD}`)
      .then((mod) => {
        amllState.mod = mod && typeof mod.LyricPlayer === "function" ? mod : false;
        return amllState.mod || null;
      })
      .catch((error) => {
        amllState.mod = false;
        console.warn("[amll] 逐字歌词引擎加载失败，回退旧版歌词", error);
        return null;
      })
      .then((mod) => {
        amllState.loading = null;
        // 引擎到位时可能已经有同步歌词在等：立刻重走一遍渲染，让 AMLL 接管
        if (mod && store.lines.length && store.data?.playback?.current) {
          try { renderLyrics(true); } catch { /* 下一帧循环还会再试 */ }
        }
        return mod;
      });
    return amllState.loading;
  }

  /** store.lines → AMLL LyricLine[]（毫秒）。译文放进 translatedLyric，AMLL 会作为小字排在主句下方；
   *  没有 words 的署名行 / 整行时间轴按「整行一个词」交给 AMLL 扫光。 */
  function buildAmllLines(lines) {
    const out = [];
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
      if (!words.length) words.push({ startTime: startMs, endTime: endMs, word: text });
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
        translatedLyric: String(line.trans || ""),
        romanLyric: "",
        startTime: startMs,
        endTime: endMs,
        isBG: false,
        isDuet: false,
      });
    }
    return out;
  }

  /* 逐句量宽：AMLL 默认按舞台宽自动折行，偶尔一句二三十字折成两行会把上下行挤开；
     这里用 canvas 按舞台当前字体量出每句的自然宽度，超过「舞台可用宽」就等比缩字号，
     只写到该行 wrapper 的内联 font-size 上（AMLL 的 ResizeObserver 看到行变矮会自己重排）。
     没超宽的行不写内联，继续吃 CSS 变量（换尺寸 / 换字体自动跟着变）。
     r71 修正：可用宽要扣掉 wrapper 的左右 padding（--lyric-line-padding-x，1em）**以及**
     内层 .FmKaba_lyricLine 自己的 .2em 左右 padding —— 之前只扣了前者，英文长句
     「It's been a long day without you, my friend」在 1920 宽下刚好被挤掉最后一个词折行。 */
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
    const stage = amllState.stage || els.amllStage;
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

  /** 把 TV 舞台参数同步到 AMLL 播放器（对齐 YAQMC LyricsViewport 与影院 r70 那套） */
  function amllApplySettings() {
    const reduced = amllReducedMotion();
    const stage = amllState.stage || els.amllStage;
    if (stage) stage.dataset.wordJump = reduced ? "false" : "true";
    const player = amllState.player;
    if (!player) return;
    // r73/r74/r75 · 「歌词模糊效果」开关：开（默认）= AMLL 原生的非当前句模糊（远处行缩小变淡模糊）；
    // 关 = setEnableBlur(false)：AMLL 不再写 blur，所有行 filter: blur(0px)、opacity 1、只缩到 97%，
    // 非当前句由 tv.css 的 .is-next-plain 规则统一压到 0.45（清晰、暗一档，只有当前句亮白）。开关状态算进 styleSig，切换时重设并重排。
    const blurOn = store.data?.lyricsImmersiveNextBlur !== false;
    const sig = `${reduced ? "reduced" : "full"}|${blurOn ? "blur" : "plain"}`;
    if (amllState.styleSig !== sig) {
      amllState.styleSig = sig;
      try {
        player.setAlignAnchor("center");
        player.setAlignPosition(AMLL_ALIGN_POSITION);
        player.setEnableSpring(!reduced);
        player.setEnableScale(true);
        player.setEnableBlur(blurOn);
        player.setHidePassedLines(false);
        player.setWordFadeWidth(0.5);
        player.setMaskObsceneWords("");
      } catch (error) {
        console.warn("[amll] 应用歌词外观失败", error);
      }
    }
    // 舞台尺寸 / 字号（cqh）变了或刚载入歌词：逐句量宽收字号，再重排一次
    try {
      // 字号倍率变了：同步 AMLL 缓存的基准字号（间奏圆点等内部尺寸跟着走）
      const el = typeof player.getElement === "function" ? player.getElement() : null;
      const px = el ? Number.parseFloat(getComputedStyle(el).fontSize) : 0;
      if (Number.isFinite(px) && px > 0) player._baseFontSize = px;
      amllFitLines();
      player.calcLayout(true);
    } catch (error) {
      console.warn("[amll] 重排歌词失败", error);
    }
  }

  /** 建播放器（只建一次）：挂到 #amllStage（大屏无交互，不绑行点击 / 右键） */
  function amllEnsurePlayer() {
    const stage = els.amllStage;
    const mod = amllState.mod;
    if (!stage || !mod || typeof mod.LyricPlayer !== "function") return null;
    if (amllState.player && amllState.stage === stage) return amllState.player;
    try {
      const player = new mod.LyricPlayer();
      const el = player.getElement();
      el.classList.add("amll-stage__player");
      stage.replaceChildren(el);
      // AMLL 在构造函数里读字号时元素还没挂进 DOM（只读到 16px 默认值），
      // 挂进已显示的舞台后同步成真实 cqh 字号（只影响间奏圆点，行高每行自己按 CSS 字号算）
      try {
        const px = Number.parseFloat(getComputedStyle(el).fontSize);
        if (Number.isFinite(px) && px > 0) player._baseFontSize = px;
      } catch { /* 私有字段拿不到就维持原值 */ }
      amllState.player = player;
      amllState.stage = stage;
      amllState.key = "";
      amllState.lines = null;
      amllState.built = null;
      amllState.lastTime = -1;
      amllState.lastTick = 0;
      amllState.playing = null;
      amllState.styleSig = "";
      amllApplySettings();
      return player;
    } catch (error) {
      console.warn("[amll] 播放器初始化失败，回退旧版歌词", error);
      amllState.player = null;
      return null;
    }
  }

  /** 进入 AMLL 模式：挂 .is-amll，按需 setLyricLines */
  function amllActivate(key, position) {
    const stage = els.lyrics;
    if (!stage) return false;
    // 先露出舞台：播放器挂载后读到的计算字号才是真实的 cqh 字号
    stage.classList.add("is-amll");
    const player = amllEnsurePlayer();
    if (!player) {
      stage.classList.remove("is-amll");
      return false;
    }
    amllState.active = true;
    if (amllState.key !== key || amllState.lines !== store.lines) {
      const built = buildAmllLines(store.lines);
      amllState.key = key;
      amllState.lines = store.lines;
      amllState.built = built;
      amllState.lastTime = -1;
      amllState.playing = null;
      amllApplySettings();
      const timeMs = Math.max(0, Math.round(position * 1000));
      try {
        // setLyricLines 内部会 setCurrentTime(t, true) + calcLayout(true) + update(0)
        player.setLyricLines(built, timeMs);
        amllFitLines();
      } catch (error) {
        console.warn("[amll] 载入歌词失败", error);
      }
      amllState.lastTime = timeMs;
    }
    return true;
  }

  /** 退出 AMLL 模式：摘 .is-amll，暂停播放器，作废当前歌词缓存（下次重新 setLyricLines） */
  function amllDeactivate() {
    if (!amllState.active) return;
    amllState.active = false;
    amllState.key = "";
    amllState.lines = null;
    amllState.playing = null;
    amllState.lastTime = -1;
    try { els.lyrics?.classList.remove("is-amll"); } catch { /* 忽略 */ }
    try { amllState.player?.pause?.(); } catch { /* 播放器可能还没建好 */ }
  }

  /** 时间跳变（首次对齐 / 拖进度 / 换歌）：用 seeking 语义让 AMLL 直接落位，不甩弹簧 */
  function amllSnapTo(position) {
    const player = amllState.player;
    if (!player) return;
    const timeMs = Math.max(0, Math.round(position * 1000));
    amllState.lastTime = timeMs;
    try {
      player.setCurrentTime(timeMs, true);
      player.calcLayout(true);
      player.update(0);
    } catch { /* 忽略单次跳转失败，下一帧会重新对时 */ }
  }

  /** 每帧喂时间：同步播放/暂停，再 setCurrentTime + update(deltaMs) 推进弹簧 */
  function amllTick(position) {
    const st = amllState;
    const player = st.player;
    if (!player) return;
    const now = performance.now();
    const delta = st.lastTick ? Math.min(100, Math.max(0, now - st.lastTick)) : 16;
    st.lastTick = now;
    const playing = store.data?.playback?.status === "playing" && !!store.data?.playback?.current;
    if (st.playing !== playing) {
      st.playing = playing;
      try { if (playing) player.resume(); else player.pause(); } catch { /* 忽略 */ }
    }
    const timeMs = Math.max(0, Math.round(position * 1000));
    if (st.lastTime < 0 || Math.abs(timeMs - st.lastTime) > 2000) {
      // 首次对齐 / 拖进度 / 换歌跳变：直接落位，不甩弹簧
      amllSnapTo(position);
      return;
    }
    if (timeMs !== st.lastTime) {
      st.lastTime = timeMs;
      try { player.setCurrentTime(timeMs, false); } catch { /* 忽略 */ }
    }
    try { player.update(delta); } catch { /* 忽略 */ }
  }

  /* ---------------- r72 · 沉浸歌词外观（控制室下发） · r73/r74 改版 ----------------
     控制室「歌词与 TV → 沉浸歌词外观」里的字号 / 字体 / 「歌词模糊效果」开关随 /api/state 一起到：
       · 字体     → --tv-lyric-font（字体栈，默认 var(--font-ui)）
       · 字号     → --lyrics-font-scale（AMLL）与 --lyric-scale（旧版轨道）的乘数
       · 歌词模糊效果（lyricsImmersiveNextBlur）→ 开（默认）：AMLL 默认的非当前句模糊（远处行缩小变淡模糊）；
         关：stage 挂 .is-next-plain，AMLL 逐字舞台由 amllApplySettings() 调 player.setEnableBlur(false)——
         不再模糊，但只有正在唱的当前句正常亮白；唱过 / 未唱的行由 CSS 统一压到 0.45（清晰、暗一档）；
         旧版兜底轨道同样把非当前行压到 0.45（译文 0.32）。
     r73：删掉 r72 误加的「不透明度」——用户要的是模糊效果的开关，不是整块歌词半透明。
     r74：关掉不再是「隐藏后续行」（用户要的是不模糊、和唱的歌词一样显示），而是关掉模糊本身。
     r75：关掉时不再把非当前行提到全亮（太抢眼），改为清晰但暗一档，只有当前句高亮。
     返回 { scale, changed }：changed 时调用方要重排一次（AMLL 重新量宽 / 旧轨道重新 fitLine）。 */
  let immersiveLyricSig = "";
  function applyImmersiveLyricStyle(stage) {
    const data = store.data || {};
    const scaleRaw = Number(data.lyricsImmersiveScale);
    const scale = Number.isFinite(scaleRaw) ? clamp(scaleRaw, 60, 160) / 100 : 1;
    const fontRaw = String(data.lyricsImmersiveFont || "system");
    const fontKey = Object.prototype.hasOwnProperty.call(IMMERSIVE_FONTS, fontRaw) ? fontRaw : "system";
    const plain = data.lyricsImmersiveNextBlur === false;
    const sig = `${scale}|${fontKey}|${plain ? "plain" : "blur"}`;
    const changed = sig !== immersiveLyricSig;
    if (changed && stage) {
      immersiveLyricSig = sig;
      stage.style.setProperty("--tv-lyric-font", fontKey === "system" ? "var(--font-ui)" : IMMERSIVE_FONTS[fontKey]);
      // 默认值（跟随界面）直接撤掉内联覆盖，回到样式表默认。
      if (fontKey === "system") stage.style.removeProperty("--tv-lyric-font");
      stage.classList.toggle("is-next-plain", plain);
    }
    return { scale, changed };
  }

  function renderLyrics(force, positionOverride) {
    const stage = els.lyrics;
    if (!stage || !els.lyricTrack) return;

    // r72/r73/r74/r75 · 控制室下发的沉浸歌词外观（字体 / 字号 / 歌词模糊效果），每趟渲染先同步到舞台
    const imm = applyImmersiveLyricStyle(stage);

    // 没歌词走另一套版式（对齐安卓 TV 的 nolyrics 模式），这里直接让位
    const lyricless = noLyricActive();
    els.stage.classList.toggle("is-nolyric", lyricless);
    if (lyricless) {
      amllDeactivate();
      renderNoLyric();
      return;
    }

    const count = lyricLineCount();
    const current = store.data?.playback?.current;
    const lines = store.lines;
    // 有译文时主句收一档，给下面那行小字腾出行高，否则八行会叠在一起
    const hasTrans = lines.some((line) => line.trans);
    // 行数多了字收一档；8 行仍有 0.87 倍，三米外依然看得清；再乘控制室下发的字号倍率
    const scale = (count > 5 ? Math.max(0.86, 1 - (count - 5) * 0.043) : 1) * (hasTrans ? 0.92 : 1) * imm.scale;
    stage.style.setProperty("--lyric-scale", String(scale));
    stage.style.setProperty("--lyrics-font-scale", String(imm.scale));
    stage.classList.toggle("has-trans", hasTrans);

    let mode = "hint";
    let texts = [];
    if (!current) {
      // 左边二维码卡片已经在说「扫码点歌」，这里别再重复一遍，改成一句招呼
      texts = ["把想听的歌点进来"];
    } else if (!lines.length) {
      if (store.lyricsPending && store.lyricsPending === store.itemKey) {
        // 歌词还在路上：先空着，别先甩一句提示再换掉
        texts = [""];
      } else if (store.fallback.length) {
        // 没有时间轴，只能整段静态铺着
        mode = "static";
        texts = store.fallback;
      } else {
        texts = ["暂无同步歌词"];
      }
    } else {
      mode = "rolling";
      // 直接把 { text, trans } 交给渲染层，翻译跟着主句一起滚
      texts = lines;
    }

    // r71 · 有时间轴的歌词交给 AMLL 逐字舞台（挂 .is-amll 后直接返回，旧轨道不再重建）
    if (mode === "rolling") {
      const position = typeof positionOverride === "number" ? positionOverride : currentPosition();
      if (amllState.mod === null) {
        // 引擎首次加载中：这一趟先走旧版轨道，加载完 amllEnsureLoading 会重走一遍渲染
        void amllEnsureLoading();
      } else if (amllState.mod && amllActivate(`${store.itemKey}|${lines.length}`, position)) {
        stage.classList.remove("is-hint");
        // 字号 / 字体 / 歌词模糊效果开关变了：AMLL 需要重新量宽并重排（含 setEnableBlur）
        if (imm.changed) amllApplySettings();
        return;
      }
    } else {
      // 待机提示 / 静态歌词：旧版版式，摘掉 AMLL
      amllDeactivate();
    }

    // 只有「歌词本身变了」才重建 DOM；换句只改 class 与位移。
    // lyricMode 也算进 key：两种模式显示的行数不同（8 行 / 5 行），
    // 行高和字号都跟着变，不重建的话切过去还是旧行高，字会被拉得很稀。
    const key = `${store.itemKey}|${mode}|${store.lyricMode ? "L" : "N"}|${mode === "rolling" ? lines.length : texts.join("\u0001")}`;
    if (key !== store.lyricKey) {
      store.lyricKey = key;
      buildTrack(mode, texts);
      syncRowHeight();
      fitLyricLines();
      // 轨道重建后旧节点已经销毁，但 store.karaokeFill / karaokeWords 还指着它。
      // 不在这里清掉的话，切回普通模式时要么写到游离节点上、要么整句都不填色，
      // 得等到下一次换句才自愈 —— 表现就是「切回来第一句没有扫光」。
      store.karaokeFill = null;
      store.karaokeWords = null;
      store.activeLine = -1;
    } else if (imm.changed && mode === "rolling") {
      // 字体 / 字号变了但歌词没变：旧版轨道重新量宽收字号
      fitLyricLines();
    }

    stage.classList.toggle("is-hint", mode === "hint");
    if (mode !== "rolling") return;

    const position = typeof positionOverride === "number" ? positionOverride : currentPosition();
    const active = activeLineIndex(position);
    if (active !== store.activeLine) {
      const prev = store.activeLine;
      store.activeLine = active;
      paintRows(Math.min(prev, active) - 2, Math.max(prev, active) + 2);
      // 只有新旧两行字号变了，单独补量一次，不必全量重算
      const avail = stage.clientWidth - 6;
      if (store.rowEls[prev]) fitLine(store.rowEls[prev].querySelector(".lyric-line"), avail);
      if (store.rowEls[active]) fitLine(store.rowEls[active].querySelector(".lyric-line"), avail);
      store.karaokeFill = stage.querySelector(".lyric-current .k-fill");
      const line = lines[active] || {};
      store.karaokeFrom = line.time ?? 0;
      // 行结束优先用解析时算好的 end（逐字行是源数据，行级行 = 下一行开始）
      store.karaokeTo = line.end ?? (lines[active + 1]?.time ?? 0);
      store.karaokeWords = store.karaokeFill && store.karaokeFill.classList.contains("is-word")
        ? Array.from(store.karaokeFill.querySelectorAll(".kw"))
        : null;
      store.karaokeIndex = 0;
      store.karaokeLastPos = -Infinity;
      if (store.karaokeWords && store.karaokeWords.length) {
        // 超短行（<0.18s）：走完整套逐字点亮只会闪一下，直接整行瞬时点亮
        if (store.karaokeTo - store.karaokeFrom < 0.18) {
          for (const el of store.karaokeWords) el.classList.add("k-on");
          store.karaokeWords = [];
        }
      } else {
        store.karaokeWords = [];
      }
    }
    scrollLyrics(active, position);
    updateKaraoke(position);
  }

  /* 卡拉OK填色：
     - 行带逐字时间轴（真逐字 / 伪逐字兜底）：维护字游标，已到点的字加 k-on 不再逐帧动，
       只有正在唱的那 1 个字按 (position-start)/(end-start) 裁切，每帧只碰 1~2 个字
     - 没有 words 的兜底行：沿用整行线性裁切（旧逻辑） */
  function updateKaraoke(positionOverride) {
    const fill = store.karaokeFill;
    // 歌词模式下没有填色层（rowHtml 出的是单层静态文本），
    // 这里直接退出，连 position 都不用算 —— 省掉每帧一次的时间基准读取
    if (store.lyricMode) return;
    if (!fill) return;
    const position = typeof positionOverride === "number" ? positionOverride : currentPosition();
    const words = store.karaokeWords || [];
    if (!words.length) {
      const playback = store.data?.playback;
      let progress = 1;
      if (store.karaokeTo > store.karaokeFrom) {
        progress = clamp((position - store.karaokeFrom) / (store.karaokeTo - store.karaokeFrom), 0, 1);
      } else if (playback?.status !== "playing") {
        progress = 0;
      }
      // 用裁切而不是改宽度：改宽度会让整行逐帧重排，电视盒子上就是一顿一顿的
      fill.style.clipPath = `inset(0 ${(100 - progress * 100).toFixed(2)}% 0 0)`;
      return;
    }

    // seek 后退检测：位置明显倒退就把游标和已完成状态全部重来
    if (position < store.karaokeLastPos - 0.5) {
      store.karaokeIndex = 0;
      for (const el of words) {
        if (el.classList.contains("k-on")) el.classList.remove("k-on");
        if (el.style.clipPath) el.style.clipPath = "";
      }
    }
    store.karaokeLastPos = position;

    let index = store.karaokeIndex || 0;
    while (index < words.length) {
      const el = words[index];
      const start = Number(el.dataset.s);
      const end = Number(el.dataset.e);
      // 还没轮到：保持隐藏（CSS 默认裁掉），游标停在这
      if (position < start) break;
      // 到点了（或时长为 0 的标点/空格）：瞬间点亮，之后不再逐帧碰它
      if (position >= end || end <= start) {
        if (!el.classList.contains("k-on")) {
          el.classList.add("k-on");
          el.style.clipPath = "";
        }
        index += 1;
        continue;
      }
      // 正在唱的字：按字内进度裁切
      const ratio = (position - start) / (end - start);
      el.style.clipPath = `inset(0 ${(100 - ratio * 100).toFixed(2)}% 0 0)`;
      break;
    }
    store.karaokeIndex = index;
  }

  /* ---------------- 无歌词模式 ----------------
     照安卓 TV 的 nolyrics 版式：左栏的曲目信息整块收起（只留封面），
     歌名 / 歌手·点歌人 / 波形进度 挪到右半屏放大居中。

     波形是合成的：没有真实频谱，用「歌名 + 歌手」当种子生成一条稳定的起伏，
     同一首歌每次都是同一条形状，换歌才换样子。 */

  let nlWave = [];
  let nlCut = -1;
  let nlSeed = 20261027;

  function synthWave(count, seedBase) {
    let seed = seedBase;
    const rnd = () => {
      seed = (seed * 1103515245 + 12345) & 2147483647;
      return seed / 2147483647;
    };
    const out = new Float32Array(count);
    let value = 0.5;
    for (let i = 0; i < count; i += 1) {
      const env = 0.5 + 0.22 * Math.sin(i * 0.031 + 1.2) + 0.16 * Math.sin(i * 0.17 + 0.4) + 0.09 * Math.sin(i * 0.53 + 2.8);
      const jitter = 0.5 + rnd() * 0.7;
      value = value * 0.45 + env * jitter * 0.55;
      out[i] = clamp(value, 0.12, 1);
    }
    return out;
  }

  function seedFrom(text) {
    const str = String(text || "");
    let hash = 0;
    for (let i = 0; i < str.length; i += 1) hash = (hash * 31 + str.charCodeAt(i)) | 0;
    return 20261027 + (Math.abs(hash) % 99991);
  }

  function buildNoLyricWave() {
    const box = els.nlBars;
    if (!box) return;
    const width = box.clientWidth;
    if (!width) return;
    const count = clamp(Math.round(width / 7), 60, 150);
    nlWave = synthWave(count, nlSeed);
    const parts = [];
    for (let i = 0; i < count; i += 1) parts.push(`<i style="height:${(12 + 88 * nlWave[i]).toFixed(1)}%"></i>`);
    box.innerHTML = parts.join("");
    nlCut = -1;
  }

  function noLyricActive() {
    const current = store.data?.playback?.current;
    if (!current) return false;
    // 歌词还在路上：先按「有歌词」处理，否则会先闪一下无歌词版再跳回去
    if (store.lyricsPending && store.lyricsPending === store.itemKey) return false;
    return !store.lines.length && !store.fallback.length;
  }

  function renderNoLyric() {
    const current = store.data?.playback?.current;
    if (!current || !els.nlTitle) return;
    const key = itemKey(current);
    if (key !== store.nlKey) {
      store.nlKey = key;
      nlSeed = seedFrom(`${current.title || ""}${current.artist || ""}`);
      els.nlTitle.textContent = current.title || "未知曲目";
      const artist = current.artist || current.album || "未知歌手";
      const who = current.requesterName || "";
      const note = String(current.note || "").trim();
      els.nlSub.innerHTML = [
        escapeHtml(artist),
        who ? `<em>${escapeHtml(who)} 点播</em>` : "",
        note ? `<em>💬 ${escapeHtml(note)}</em>` : "",
      ].filter(Boolean).join("<i>·</i>");
      buildNoLyricWave();
    }
    // 每次都量一次：这块刚显示时宽度才有值，隐藏期间量不到，不能只依赖换歌那一次
    fitOneLine(els.nlTitle, 0.55);
    if (!nlWave.length) buildNoLyricWave();
  }

  function renderNoLyricProgress(position, duration) {
    if (!els.nlBars || !nlWave.length) return;
    if (els.nlElapsed) els.nlElapsed.textContent = formatTime(position);
    if (els.nlDuration) els.nlDuration.textContent = formatTime(duration);
    const ratio = duration ? clamp(position / duration, 0, 1) : 0;
    if (els.nlDot) els.nlDot.style.left = `${(ratio * 100).toFixed(2)}%`;
    const cut = Math.round(nlWave.length * ratio);
    if (cut === nlCut) return;
    nlCut = cut;
    const items = els.nlBars.children;
    for (let i = 0; i < items.length; i += 1) {
      items[i].classList.toggle("on", i < cut);
      items[i].classList.toggle("head", i === cut - 1);
    }
  }

  /* ---------------- 界面渲染 ---------------- */

  function coverPlaceholder() {
    const span = document.createElement("span");
    span.textContent = "♪";
    return span;
  }

  function renderCoverImage(url, raw) {
    const box = els.currentCover;
    if (!box) return;
    if (!url) {
      box.replaceChildren(coverPlaceholder());
      return;
    }
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.addEventListener("error", () => {
      // 代理取不到（域名没在白名单 / 原图过大 / 上游抽风）时，退回直连原图再试一次；
      // https 页面拉 http 图会被当成混合内容拦掉，这种就不试了
      const canDirect = raw && raw !== url && !(location.protocol === "https:" && raw.startsWith("http:"));
      if (canDirect && img.dataset.direct !== "1") {
        img.dataset.direct = "1";
        img.src = raw;
        return;
      }
      box.replaceChildren(coverPlaceholder());
    });
    img.src = url;
    box.replaceChildren(img);
  }

  /* ---------------- 模糊幕布 ----------------
     封面大图直接铺满，由 CSS 的 `filter: blur(80px) saturate(.85) brightness(.42)`
     做实时高斯模糊，跟着封面色一起呼吸，换歌时是连续过渡而不是一张张静态糊图。

     这一层是整屏特效里最贵的一项（实测在 3 倍屏手机上单独就吃掉约 13fps），
     但它是「封面氛围」的主体，去掉之后整块背景会退成死黑，
     所以保留，代价由星河那侧的分频与降采样去摊。 */

  function setCover(url, rawUrl) {
    const raw = String(rawUrl || "").trim();
    if (url === store.coverUrl && raw === store.coverRaw) return;
    store.coverUrl = url;
    store.coverRaw = raw;

    renderCoverImage(url, raw);

    const layer = document.createElement("div");
    layer.className = "media-layer";
    els.stageMedia.append(layer);

    const previous = store.mediaLayer;
    store.mediaLayer = layer;

    const reveal = () => {
      requestAnimationFrame(() => layer.classList.add("on"));
      if (previous) {
        previous.classList.remove("on");
        setTimeout(() => previous.remove(), 1300);
      }
      // 换封面时把太老的图层清掉，避免堆内存
      while (els.stageMedia.children.length > 3) els.stageMedia.firstElementChild.remove();
    };

    if (url) {
      layer.style.backgroundImage = `url("${url}")`;
    }
    reveal();

    if (url) {
      // 代理图取不到颜色时，再用原图试一次
      void extractPalette(url)
        .then((rgb) => (rgb ? rgb : extractPalette(raw)))
        .then((rgb) => applyPalette(rgb));
    } else {
      applyPalette(null);
    }
  }

  function renderCurrent() {
    const current = store.data?.playback?.current;
    if (current) {
      els.currentSource.textContent = (current.type === "bilibili"
        ? "bilibili 音频"
        : current.requesterId === "__popular__"
          ? `${current.sourceName || "音乐"} · ${current.requesterName || "热门随机"}自动播放`
          : `${current.sourceName || "音乐"} · ${current.requesterName || "用户"}点播`) + (current.note ? ` · 💬 ${current.note}` : "");
      els.currentTitle.textContent = current.title || "未知曲目";
      fitTitle();
      // 电视上只留歌手：带上专辑名基本都会被省略号截断，还和歌名重复
      els.currentArtist.textContent = current.artist || current.album || "未知歌手";
      setCover(coverUrlFor(current), current.coverUrl);
    } else {
      els.currentSource.textContent = "等待点歌";
      els.currentTitle.textContent = "房间已就绪";
      fitTitle();
      els.currentArtist.textContent = "扫码即可点歌";
      setCover("", "");
    }

    const playing = store.data?.playback?.status === "playing" && !!current;
    els.stage.classList.toggle("is-idle", !current);
    els.stage.classList.toggle("is-playing", playing);
    // 暂停/继续要立刻反映到封面上的扫码牌，不等下一帧循环
    updateStageMode();
  }

  /* ---------------- 场景状态 ---------------- */
  // 暂停：二维码直接盖到封面上，封面变成一张扫码牌。
  // 没有头部参与显隐，所以暂停/继续都不会引起版面跳动。
  let stageMode = "";

  function updateStageMode() {
    const playback = store.data?.playback;
    const paused = !!playback?.current && playback?.status !== "playing";
    const mode = paused ? "paused" : "live";
    if (mode === stageMode) return;
    stageMode = mode;
    els.stage.classList.toggle("is-paused", paused);
  }

  /* ---------------- 歌词模式（手机端专属） ----------------
     参考 Mineradio 的「虚空」预设（无粒子 · 自定义背景）：
     把星河、进度条、来源标签、金线、下一首全部收起来，
     只留 封面 / 歌名 / 歌手 / 歌词。
     入口按钮只在窄屏出现（.tv-mode-toggle 基础是 display:none），
     电脑端刻意没有这个入口 —— 大屏本来就该是完整版式。 */
  function setLyricMode(on) {
    const next = Boolean(on);
    if (next === store.lyricMode) return;
    store.lyricMode = next;
    els.stage.classList.toggle("is-lyric", next);
    if (els.lyricModeToggle) els.lyricModeToggle.setAttribute("aria-pressed", next ? "true" : "false");
    // 歌词模式里星河被 CSS 收掉了，rAF 还在空转就是白烧电；
    // 退出时再放它回去跑
    if (next) stars.pause();
    else stars.resume();

    // 版式一换，容器高度就从「56vh」变成「整屏剩余」，行高和字号全部失效，必须重量。
    // 位移过渡也要临时摘掉，否则会看到歌词从上一套行高「滑」到新位置
    requestAnimationFrame(() => {
      const track = els.lyricTrack;
      if (track) track.style.transition = "none";
      // renderLyrics 会把 key 里的模式标记比出来，重建轨道（8 行 ↔ 5 行）：
      // 重建完 syncRowHeight / fitLyricLines / scrollLyrics 它内部都会跑一遍，
      // 这里不要再手动调，否则 rowH 会被算两遍
      renderLyrics(true);
      // r71：AMLL 模式下舞台高度变了（cqh 字号跟着变），重算逐句字号并重排
      if (amllState.active) { try { amllApplySettings(); } catch {} }
      // 歌名容器的宽度也变了（桌面是整列、手机是封面右边那一条），必须重新缩字号
      fitTitle();
      if (els.stage.classList.contains("is-nolyric")) fitOneLine(els.nlTitle, 0.55);
      requestAnimationFrame(() => { if (track) track.style.transition = ""; });
    });
  }

  function renderNext() {
    const items = Array.isArray(store.data?.queue) ? store.data.queue : [];
    const next = items[0];
    const sig = next
      ? `${next.queueId || next.id}|${next.title || ""}|${next.artist || ""}|${next.requesterName || ""}|${next.note || ""}`
      : "";
    if (sig === store.nextSig) return;
    store.nextSig = sig;

    if (!next) {
      els.nextBox.hidden = true;
      return;
    }
    els.nextBox.hidden = false;
    els.nextTitle.textContent = next.title || "未知曲目";
    // 歌手 + 点歌人：谁点的歌在点歌房里比专辑名有用
    els.nextWho.textContent = [next.artist, next.requesterName, next.note ? `💬 ${next.note}` : ""].filter(Boolean).join(" · ");
  }

  function renderProgress() {
    const playback = store.data?.playback || {};
    const position = currentPosition();
    const duration = Number(playback.duration) || 0;
    els.elapsed.textContent = formatTime(position);
    els.duration.textContent = formatTime(duration);
    els.progress.style.width = duration ? `${clamp((position / duration) * 100, 0, 100)}%` : "0%";
    // 无歌词版式的波形进度跟着这条 2Hz 的刷新走，圆点用 .5s 线性过渡补成连续的
    if (els.stage.classList.contains("is-nolyric")) renderNoLyricProgress(position, duration);
  }

  function setConnection() {
    // 界面上不再显示「已连接主机」——断线时 EventSource 自己会重连，
    // 这个函数留着只是调用点集中，将来要加断线提示改这里
  }

  async function loadLyrics(item, expectedKey) {
    store.lines = [];
    store.fallback = [];
    // 拉取期间挂个「正在加载」标记：这段时间既不算有歌词、也不算没有，
    // 否则无歌词版式会先闪一下再跳回歌词
    store.lyricsPending = item && item.type === "music" ? expectedKey : "";
    renderLyrics(true);
    if (!item || item.type !== "music") return;
    try {
      const response = await fetch("/api/lyrics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ item }),
      });
      const data = await response.json();
      if (store.itemKey !== expectedKey) return;
      // 共享解析器自动按 yrc > 增强 LRC > 普通 LRC 选最优；
      // 后台设置里关了「显示翻译歌词」就当作没有译文轨
      const translationEnabled = data.translationEnabled !== false;
      const parsed = window.YiqiLyrics.parse({
        lyric: data.lyric || "",
        tlyric: data.tlyric || "",
        yrc: data.yrc || "",
        ytlrc: data.ytlrc || "",
        title: item.title || "",
        translationEnabled: data.translationEnabled !== false,
      });
      store.lines = parsed.lines;
      store.fallback = parsed.fallback;
      renderLyrics(true);
    } catch {
      if (store.itemKey === expectedKey) store.lines = [];
    } finally {
      if (store.lyricsPending === expectedKey) {
        store.lyricsPending = "";
        if (store.itemKey === expectedKey) renderLyrics(true);
      }
    }
  }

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

  function renderState(nextState) {
    store.data = nextState;
    // 自定义寄语字体：服务端下发字体 URL 一变就重新注入 @font-face（房间级共用）
    applyBlessingFont(store.data?.aiBlessing?.fontUrl || "");
    // 记下「这份状态是什么时候拿到的」，后面推算播放进度只依赖服务器时间轴
    store.syncedAt = Date.now();
    store.serverTime = Number(nextState?.serverTime) || 0;
    // 大屏上不再显示房间名，只留给浏览器标签页
    const roomName = String(store.data?.roomName || "局域网点歌房");
    document.title = `${roomName} · TV 大屏`;

    const lanUrl = String(store.data?.lanUrls?.[0] || location.origin).replace(/\/+$/, "") + "/";
    // 大屏上只显示「需要在手机浏览器里敲的那一段」，协议头和结尾斜杠都去掉，字能更大一点
    const lanHost = lanUrl.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
    els.qrAddress.textContent = lanHost;
    els.qrAddress.title = lanUrl;
    if (els.pauseAddr) els.pauseAddr.textContent = lanHost;
    const qrSource = `/api/connect-qr.svg?v=${Math.floor(Date.now() / 60000)}`;
    if (els.qrBig && !els.qrBig.src.endsWith(qrSource)) els.qrBig.src = qrSource;
    if (els.qrPause && !els.qrPause.src.endsWith(qrSource)) els.qrPause.src = qrSource;

    // 换歌判定放在渲染之前：loadLyrics 会同步挂上「正在加载」标记，
    // 后面的 renderLyrics 一上来就知道「歌词还在路上」，不会先把无歌词版式闪出来
    const current = store.data?.playback?.current;
    const nextKey = itemKey(current);
    if (nextKey !== store.itemKey) {
      store.itemKey = nextKey;
      void loadLyrics(current, nextKey);
    }

    renderNext();
    renderCurrent();
    // AI 寄语：服务端绝对到期时间 + 服务器时间算剩余，切歌立即撤销
    if (window.YiqiBlessing) {
      window.YiqiBlessing.update(store.data?.aiBlessing?.current, store.serverTime, current ? itemKey(current) : "");
      // 寄语空窗期：该配寄语但还没生成出来 → 加载占位 + 暂藏封面；没填 key / 系统随机直接封面
      const ab = store.data?.aiBlessing || {};
      const wantBlessing = !!current && current.type === "music"
        && current.requesterId !== "__popular__"
        && ab.enabled && ab.configured;
      const active = ab.current;
      const activeMatches = active && current && active.clientKey === itemKey(current);
      const ck = current ? itemKey(current) : "";
      // 重播同一首：playbackId 变了、clientKey 没变 → 清 seen，让时序重走一遍
      const pid = store.data?.playback?.playbackId || "";
      if (pid && lastBlessingPlaybackId && pid !== lastBlessingPlaybackId && ck) {
        window.YiqiBlessing.unseen(ck);
      }
      if (pid) lastBlessingPlaybackId = pid;
      // 只在该配寄语 + 还没配过 + 寄语还没到 + 没失败过 + 这首歌刚切进来不久时显示加载占位。
      // 播放已进行 20 秒以上的歌（重开沉浸模式 iframe、刷新页面）不再占位：
      // iframe 重开是新文档、没有 seen 记忆，会把老歌误判成新歌，封面被黑块卡住。
      const startedAt = Number(store.data?.playback?.startedAt) || 0;
      const serverNow = Number(store.serverTime) || Date.now();
      const playingLong = store.data?.playback?.status === "playing" && startedAt > 0
        && serverNow - startedAt > 20_000;
      const failed = (ab.failedKeys || []).includes(ck);
      window.YiqiBlessing.setLoading(!!(wantBlessing && !playingLong && !activeMatches && !failed && !window.YiqiBlessing.seen(ck)), ck);
    }
    renderProgress();
    renderLyrics(false);
  }

  /* ---------------- 启动 ---------------- */

  async function init() {
    if (window.YiqiBlessing) window.YiqiBlessing.mount(document.getElementById("blessing"));
    applyPalette(null);
    // r71 · 提前把 AMLL 逐字歌词引擎拉起来；加载完若已有同步歌词会自动接管（见 renderLyrics）
    void amllEnsureLoading();

    // 歌词模式开关。
    // 优先级：URL 的 ?ly=1（手机首页点「歌词模式」进来）> sessionStorage > 默认关闭。
    // sessionStorage 只在「一次观看」里保持（切后台再回来不丢），不跨天留存；
    // 但 URL 参数表示这次就是奔着歌词模式来的，必须压过上次的临时状态。
    if (els.lyricModeToggle) {
      const fromUrl = (() => {
        try {
          return new URLSearchParams(location.search).get("ly") === "1";
        } catch {
          return false;
        }
      })();

      els.lyricModeToggle.addEventListener("click", () => {
        const next = !store.lyricMode;
        setLyricMode(next);
        try {
          sessionStorage.setItem("tvLyricMode", next ? "1" : "0");
        } catch {}
      });

      let initial = false;
      if (fromUrl) {
        initial = true;
      } else {
        try {
          initial = sessionStorage.getItem("tvLyricMode") === "1";
        } catch {}
      }
      if (initial) {
        // 首屏就开着：直接打 class，别走 setLyricMode 的相等判断
        store.lyricMode = true;
        els.stage.classList.add("is-lyric");
        els.lyricModeToggle.setAttribute("aria-pressed", "true");
        // 星河已经被 CSS 收掉，rAF 别开了空跑
        stars.pause();
      }
    }

    try {
      const response = await fetch("/api/state", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      renderState(await response.json());
      setConnection(true);
    } catch {
      setConnection(false);
    }

    const source = new EventSource("/api/events");
    source.addEventListener("state", (event) => {
      try {
        renderState(JSON.parse(event.data));
        setConnection(true);
      } catch {}
    });
    source.onerror = () => setConnection(false);

    // 进度条 2Hz 刷新即可；歌词和填色都跟着这条 30fps 的循环走
    setInterval(() => {
      if (store.data) renderProgress();
    }, 500);
    let lastKaraokeAt = 0;
    const karaokeLoop = (now) => {
      requestAnimationFrame(karaokeLoop);
      if (now - lastKaraokeAt < 30) return;
      lastKaraokeAt = now;
      if (!store.data) return;
      const position = currentPosition();
      // r71 · AMLL 接管歌词时，这条循环只按帧喂时间与播放状态；
      // 换句 / 滚动 / 逐字扫光全部由 AMLL 自己算，旧的填色与位移不再跑
      if (amllState.active && amllState.player) {
        amllTick(position);
        updateStageMode();
        return;
      }
      // 换句也塞进这条循环：原来靠 400ms 定时器，最多要晚 0.4 秒才切句，
      // 长句看着就像「下一句都出来了，这句还没唱完」
      const active = store.lines.length ? activeLineIndex(position) : -1;
      if (active !== store.activeLine) renderLyrics(false, position);
      updateKaraoke(position);
      // 最后一句的收尾是连续推进的，跟着这条 30fps 的循环走才顺
      if (store.activeLine >= 0) scrollLyrics(store.activeLine, position);
      updateStageMode();
    };
    requestAnimationFrame(karaokeLoop);
    // 兜底刷新：歌词加载完、行数设置变化时不必等换句
    setInterval(() => {
      if (store.data) renderLyrics(false);
    }, 2000);

    // 窗口尺寸或字体加载完成后重新量一次，否则首屏可能用的是兜底字体的宽度
    let fitTimer = 0;
    const relayoutLyrics = () => {
      // 先 renderLyrics：行数可能随尺寸变了（歌词模式竖屏 5 行 / 横屏 3 行），
      // 它会因为 key 变化重建轨道并在内部跑一遍 syncRowHeight + fitLyricLines。
      // 顺序反了会拿旧行高去缩字号，字会大小不对
      renderLyrics(true);
      syncRowHeight();
      fitLyricLines();
      if (amllState.active) { try { amllApplySettings(); } catch {} }
      fitTitle();
      if (store.activeLine >= 0 && !els.stage.classList.contains("is-nolyric")) {
        scrollLyrics(store.activeLine, currentPosition());
      }
      // 波形条的根数按容器宽算，尺寸变了要重铺
      if (els.stage.classList.contains("is-nolyric")) {
        buildNoLyricWave();
        fitOneLine(els.nlTitle, 0.55);
      }
    };
    window.addEventListener("resize", () => {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(relayoutLyrics, 160);
    });
    if (document.fonts?.ready) document.fonts.ready.then(() => relayoutLyrics()).catch(() => {});
  }

  init();
})();
