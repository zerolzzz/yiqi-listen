/* ============================================================
   一起听 · 桌面歌词呈现调度（Planner + Coordinator）
   ------------------------------------------------------------
   移植自 TaskbarLyrics 的 Web/Lyrics/presentation.js，只保留桌面歌词
   用得上的部分：去掉 spectrum / message / translationPair 这些场景，
   留下「计划 → 执行 → 代际失效」这套核心模型。

   为什么值得照搬：
   1. 上层只声明「目标帧」，绝不直接调动画函数。想改视觉只改执行器。
   2. 同一行内的进度更新（progressPatch）和跨行翻滚（singleRoll）
     是两种转场：前者不能动轨道，后者才动。混在一起就会出现
      «每帧都在重新定位» 导致文字抖动。
   3. generation 递增 + latest-frame-wins：动画中途来的新帧排队，
     只保留最后一帧，且旧动画的回调一律作废，不会出现两个转场打架。

   帧结构（page 侧组装，纯数据）：
     {
       scene: "lyrics" | "placeholder",
       message: string,            // placeholder 场景的说明文字
       trackId: string,            // 稳定曲目身份（itemKey），用于区分「同行更新」与「切歌」
       currentLineIndex: number,
       prev, current, next: string,
       prevTrans, currentTrans, nextTrans: string,
       lineProgress: number,       // 0..1，当前句内部进度
       wordScanProgress: number|null,
       singleLine: boolean,
     }
   ============================================================ */
(() => {
  "use strict";

  /* 时长表来自 TaskbarLyrics：单行翻滚 560ms，层切换 300ms。
     缓动曲线一致，跨行滚动的「落点感」才对得上。 */
  const ROLL_DURATION_MS = 560;
  const LAYER_DURATION_MS = 300;
  const ROLL_EASING = "cubic-bezier(.22,.72,.24,1)";

  const TRANSITIONS = {
    immediate: Object.freeze({ name: "immediate", primitive: "replace", durationMs: 0, direction: 1 }),
    progressPatch: Object.freeze({ name: "progressPatch", primitive: "patch", durationMs: 0, direction: 1 }),
    replaceInPlace: Object.freeze({ name: "replaceInPlace", primitive: "replace", durationMs: 0, direction: 1 }),
    singleRoll: Object.freeze({ name: "singleRoll", primitive: "roll", durationMs: ROLL_DURATION_MS, direction: 1 }),
    singleRollBack: Object.freeze({
      name: "singleRollBack",
      primitive: "roll",
      durationMs: ROLL_DURATION_MS,
      direction: -1,
    }),
    layerSwitch: Object.freeze({ name: "layerSwitch", primitive: "layer", durationMs: LAYER_DURATION_MS, direction: 1 }),
  };

  function clamp01(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return num < 0 ? 0 : num > 1 ? 1 : num;
  }

  function textOf(value) {
    return typeof value === "string" ? value : "";
  }

  /** 帧规范化：外部传进来的东西一律钳到合法域，缺字段补默认值。 */
  function normalizeFrame(raw) {
    const source = raw && typeof raw === "object" ? raw : {};
    const scene = source.scene === "lyrics" ? "lyrics" : "placeholder";
    const singleLine = Boolean(source.singleLine);
    const wordScan = source.wordScanProgress;
    return {
      scene,
      message: textOf(source.message),
      trackId: textOf(source.trackId),
      currentLineIndex: Number.isFinite(Number(source.currentLineIndex)) ? Number(source.currentLineIndex) : -1,
      prev: textOf(source.prev),
      current: textOf(source.current),
      next: textOf(source.next),
      prevTrans: textOf(source.prevTrans),
      currentTrans: textOf(source.currentTrans),
      nextTrans: textOf(source.nextTrans),
      lineProgress: clamp01(source.lineProgress),
      wordScanProgress: wordScan === null || wordScan === undefined ? null : clamp01(wordScan),
      singleLine,
    };
  }

  /**
   * 决定「从 current 到 target 该怎么过渡」。这是整套模型的唯一决策点：
   * 执行器不认识业务，只认识五种转场名。
   */
  function plan(current, target, options) {
    const opts = options || {};
    const next = normalizeFrame(target);

    // 首帧、强制立即、开了「减少动态效果」：一律不做动画
    if (!current || opts.forceImmediate || opts.reducedMotion) return TRANSITIONS.immediate;

    const prev = normalizeFrame(current);

    // 场景切换（歌词 ↔ 占位说明）：整层淡入淡出，不能翻滚
    if (prev.scene !== next.scene) return TRANSITIONS.layerSwitch;

    // 占位场景内部只是文案变化（等待点歌 → 暂无同步歌词）
    if (next.scene === "placeholder") {
      return prev.message === next.message ? TRANSITIONS.progressPatch : TRANSITIONS.replaceInPlace;
    }

    // 换歌：整块换掉，用层切换而不是翻滚，避免上一首的歌词被「滚」出去
    if (prev.trackId !== next.trackId) return TRANSITIONS.layerSwitch;

    // 单/双行模式切换会改变行数与 pitch，就地替换
    if (prev.singleLine !== next.singleLine) return TRANSITIONS.replaceInPlace;

    // 跨行：这是唯一需要动轨道的转场。前进一行向下滚，退一行向上滚，
    // 其余大幅跳转（拖进度条、跳段落）一律原位替换 —— 否则中间几十行
    // 会被快速划过，视觉上就是闪屏。
    const delta = next.currentLineIndex - prev.currentLineIndex;
    if (delta !== 0) {
      if (delta === 1) return TRANSITIONS.singleRoll;
      if (delta === -1) return TRANSITIONS.singleRollBack;
      return TRANSITIONS.replaceInPlace;
    }

    // 同一行：译文晚到、文本被修正 → 就地替换（不动轨道、不做动画）
    const textChanged =
      prev.current !== next.current ||
      prev.currentTrans !== next.currentTrans ||
      prev.prev !== next.prev ||
      prev.next !== next.next ||
      prev.prevTrans !== next.prevTrans ||
      prev.nextTrans !== next.nextTrans;
    if (textChanged) return TRANSITIONS.replaceInPlace;

    // 什么都没变，只是播放进度在走
    return TRANSITIONS.progressPatch;
  }

  /**
   * 转场执行器。四条原语由调用方提供：
   *   patch(frame)   —— 只更新进度条 / 逐字扫描，不动轨道
   *   replace(frame) —— 换文本但保持轨道位置
   *   roll(frame, { durationMs, easing }) —— 滑块上移一行
   *   layer(frame, { durationMs })        —— 整层淡入淡出
   * 每个原语必须返回一个 done 回调，或返回 null 表示瞬时完成。
   */
  function createCoordinator(handlers) {
    const ops = handlers || {};
    let currentFrame = null;
    let pendingFrame = null;
    let active = null;          // { generation, transition, dispose }
    let generation = 0;
    let rafId = 0;
    let fallbackTimer = 0;

    function clearScheduled() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (fallbackTimer) {
        clearTimeout(fallbackTimer);
        fallbackTimer = 0;
      }
    }

    function releaseActive() {
      const entry = active;
      active = null;
      clearScheduled();
      if (entry && typeof entry.dispose === "function") {
        try {
          entry.dispose();
        } catch {}
      }
    }

    function call(name, frame, extra) {
      const fn = ops[name];
      if (typeof fn !== "function") return null;
      try {
        return fn(frame, extra || {}) || null;
      } catch {
        return null;
      }
    }

    function commit(frame) {
      currentFrame = frame;
      call("commit", frame);
    }

    function finalize(token, frame) {
      // 代际校验：旧动画的回调到了这里一律作废
      if (!active || active.generation !== token) return;
      releaseActive();
      commit(frame);
      const queued = pendingFrame;
      pendingFrame = null;
      if (queued) schedule(queued);
    }

    function schedule(frame) {
      // 新转场前先取消旧的，并递增代际
      releaseActive();
      generation += 1;
      const token = generation;
      const transition = plan(currentFrame, frame, {
        reducedMotion: ops.reducedMotion ? ops.reducedMotion() : false,
      });
      const target = normalizeFrame(frame);
      const extra = { durationMs: transition.durationMs, easing: ROLL_EASING, direction: transition.direction };

      if (transition.durationMs <= 0 || transition.primitive === "patch") {
        // 零时长：下一帧直接提交，不起动画。
        // 「只更新进度」和「换文本」在这一支里都要走，但执行器不同 ——
        // patch 不能碰文字，replace 才写文字，混用会让行进中的当前句闪烁。
        const run = transition.primitive === "patch" ? "executePatch" : "executeReplace";
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          if (token !== generation) return;
          commit(target);
          call(run, target, extra);
          const queued = pendingFrame;
          pendingFrame = null;
          if (queued) schedule(queued);
          else active = null;
        });
        active = { generation: token, transition, dispose: null };
        return;
      }

      let done = null;
      try {
        if (transition.primitive === "roll") done = call("executeRoll", target, extra);
        else if (transition.primitive === "layer") done = call("executeLayer", target, extra);
        else done = call("executeReplace", target, extra);
      } catch {
        done = null;
      }

      active = { generation: token, transition, dispose: ops.dispose ? () => ops.dispose(token) : null };

      if (typeof done === "function") {
        // 执行器自己负责在过渡结束时调 finish；这里再挂一个兜底定时器，
        // 防止 transitionend 因为元素不可见 / 被遮挡而没有触发。
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          finalize(token, target);
        };
        active.finish = finish;
        try {
          done(finish);
        } catch {
          finish();
        }
        fallbackTimer = setTimeout(finish, transition.durationMs + 160);
      } else {
        finalize(token, target);
      }
    }

    return {
      /** 推入一个新目标帧；动画进行中只保留最后一帧（latest-frame-wins）。 */
      push(frame) {
        if (!frame) return;
        if (active || pendingFrame) {
          pendingFrame = frame;
          return;
        }
        schedule(frame);
      },
      /** 立即跳到目标状态，不排队、不动画。 */
      reset(frame) {
        pendingFrame = null;
        releaseActive();
        currentFrame = normalizeFrame(frame);
        call("commit", currentFrame);
        call("executeReset", currentFrame, {});
      },
      getFrame() {
        return currentFrame;
      },
      dispose() {
        pendingFrame = null;
        releaseActive();
        currentFrame = null;
      },
    };
  }

  /**
   * 逐字扫描进度：按 words 的时间轴换算「已扫过整句的百分之几」。
   *
   * 和 TaskbarLyrics 的 LyricSyncService.CalculateWordScanProgress 同一个思路：
   * 找到当前正在唱的那个 word，用它在整句文本里的字符位置算出比例。
   * 返回 null 表示这句没有可靠时间轴，渲染层就退化成整句静态（不做扫描）。
   *
   * 注意 lyrics.js 的 line.text 是 trim 过的，而 words[].text 是原始拼接，
   * 所以不能直接累加字符数，必须用 indexOf 逐段对齐。
   */
  function wordScanProgress(line, position) {
    if (!line || line.credit) return null;
    const words = line.words;
    if (!Array.isArray(words) || !words.length) return null;

    const text = String(line.text || "");
    const total = text.length;
    if (!total) return null;

    const start = Number(line.time) || 0;
    const end = Number(line.end) || start;
    const pos = Number(position) || 0;
    if (pos <= start) return 0;
    if (end > start && pos >= end) return 1;

    let cursor = 0;
    let scanned = 0;
    for (let index = 0; index < words.length; index += 1) {
      const word = words[index] || {};
      const seg = String(word.text || "");
      if (!seg) continue;
      const at = text.indexOf(seg, cursor);
      if (at < 0) continue;
      const wordStart = Number(word.start);
      const wordEnd = Number(word.end);
      const wStart = Number.isFinite(wordStart) ? wordStart : start;
      const wEnd = Number.isFinite(wordEnd) && wordEnd > wStart ? wordEnd : wStart;
      const charEnd = at + seg.length;

      if (pos >= wEnd) {
        scanned = charEnd;
        cursor = charEnd;
        continue;
      }
      if (pos <= wStart) {
        scanned = at;
        break;
      }
      const ratio = (pos - wStart) / Math.max(0.001, wEnd - wStart);
      scanned = at + seg.length * ratio;
      break;
    }

    return clamp01(scanned / total);
  }

  const api = {
    ROLL_DURATION_MS,
    LAYER_DURATION_MS,
    ROLL_EASING,
    TRANSITIONS,
    clamp01,
    normalizeFrame,
    plan,
    createCoordinator,
    wordScanProgress,
  };

  if (typeof globalThis !== "undefined") globalThis.YiqiLyricsPresentation = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})();
