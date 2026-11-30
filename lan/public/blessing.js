/* 封面区 AI 寄语：影院版与 TV 大屏共用这一份显示逻辑。
   服务端只推 { text, clientKey, expiresAt }，各端拿服务器时间算剩余秒数，
   不各起各的本地计时器 —— 切歌、暂停、网络抖动时才不会各显示各的。

   时序（前端驱动）：
   1. 切歌 → 前端判断这首歌该配寄语（enabled && configured && 非系统随机）→ setLoading(true)
      显示「颜文字 + 一句歌词梗」加载占位，封面暂藏。
   2. 服务端生成好 → state.aiBlessing.current 有值 → update() 显示寄语。
   3. 寄语到期 → hide() 淡出，封面露出。
   4. 没填 Key / 系统随机 → 不 setLoading，直接显示封面。 */
(function (root) {
  "use strict";
  var timer = 0;
  var mounted = null;
  var lastId = "";
  var loading = false;
  // 已经「配过寄语」的歌（含正在显示的）：寄语到期淡出后不再回到加载占位，
  // 避免封面被重新藏起来。切到一首全新点播歌时，这个 key 不在集合里才会显示加载占位。
  var seenKeys = {};
  // 加载占位的最短停留时长：即使寄语（缓存命中）秒到，也至少让占位停这一下，
  // 不会「一闪就没」。首次点播要真实调 DeepSeek，天然更久，不受影响。
  var MIN_LOADING_MS = 700;
  var loadingSince = 0;
  var pendingShowTimer = 0;
  // 加载占位的保底超时：寄语生成失败（DeepSeek 挂了/网络断）时服务端可能没广播失败，
  // 封面不能被占位永久藏住 —— 超时自动解除，这首歌这次不再占位。
  var LOADING_TIMEOUT_MS = 12_000;
  var loadingTimeoutTimer = 0;

  var LOADING_HTML = '<div class="blessing-loading">'
    + '<span class="blessing-loading-face">(๑•̀ㅂ•́)و</span>'
    + '<span class="blessing-loading-text">能不能给我一首歌的时间…</span>'
    + "</div>";

  function escapeHtml(text) {
    return String(text == null ? "" : text).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function stageContainer() {
    // 向上找封面容器：影院是 .coverwrap，TV 是 .cover（寄语层就叠在封面上）
    var el = mounted;
    while (el && el !== document.body) {
      if (el.classList && (el.classList.contains("coverwrap") || el.classList.contains("cover"))) {
        return el;
      }
      el = el.parentElement;
    }
    return null;
  }

  function setBlessingStage(on) {
    var stage = stageContainer();
    if (stage) stage.classList.toggle("is-blessing", on);
  }

  function hide() {
    clearTimeout(timer);
    clearTimeout(pendingShowTimer);
    clearTimeout(loadingTimeoutTimer);
    loadingTimeoutTimer = 0;
    timer = 0;
    pendingShowTimer = 0;
    loading = false;
    if (mounted) mounted.classList.remove("show", "is-loading");
    setBlessingStage(false);
  }

  function mount(element) {
    mounted = element || null;
    lastId = "";
    hide();
  }

  /** 这首歌的寄语是不是已经看过（或正在看）。用来挡掉「到期后又误判加载」的情况。 */
  function seen(clientKey) {
    return Boolean(clientKey && seenKeys[clientKey]);
  }

  function markSeen(clientKey) {
    if (clientKey) seenKeys[clientKey] = true;
  }

  /** 重播同一首歌（playbackId 变了、clientKey 没变）：清掉 seen 标记，
      让加载占位 → 寄语 → 封面这套时序重新走一遍，而不是直接露封面。 */
  function unseen(clientKey) {
    if (clientKey) delete seenKeys[clientKey];
  }

  /** 切歌后、寄语还没生成出来的这段空窗：显示加载占位并暂藏封面。
      clientKey 用于超时兜底时 markSeen —— 不然下一帧 renderState 又把占位拉回来。 */
  function setLoading(on, clientKey) {
    if (!mounted) return;
    if (!on) {
      clearTimeout(loadingTimeoutTimer);
      loadingTimeoutTimer = 0;
      if (loading) hide();
      return;
    }
    loading = true;
    loadingSince = Date.now();
    if (mounted.innerHTML.indexOf("blessing-loading") === -1) {
      mounted.innerHTML = LOADING_HTML;
    }
    mounted.classList.remove("show");
    mounted.classList.add("is-loading");
    setBlessingStage(true);
    clearTimeout(loadingTimeoutTimer);
    // 保底：占位别卡死。超时后露出封面，并把这首歌记成「已处理」，不再反复占位
    loadingTimeoutTimer = setTimeout(function () {
      loadingTimeoutTimer = 0;
      if (!loading) return;
      loading = false;
      markSeen(clientKey);
      mounted.classList.remove("is-loading");
      setBlessingStage(false);
      mounted.innerHTML = "";
      lastId = "";
    }, LOADING_TIMEOUT_MS);
  }

  /** 真正把寄语渲染出来（loading 态已满足最小时长后调用）。 */
  function showBlessing(text, expiresAt, clientKey, remaining) {
    var id = text + "|" + expiresAt;
    if (id !== lastId) {
      lastId = id;
      mounted.innerHTML = '<div class="blessing-line">' + escapeHtml(text) + "</div>"
        + '<div class="blessing-sign">—— DeepSeek</div>';
    }
    markSeen(clientKey);
    loading = false;
    mounted.classList.remove("is-loading");
    mounted.classList.add("show");
    setBlessingStage(true);
    clearTimeout(timer);
    // +120ms 是给淡出过渡留的余量，避免最后一帧突然空白
    timer = setTimeout(hide, remaining + 120);
  }

  /** 收到一份 SSE state 就调一次；同一句不重建 DOM，只把到期时间往前挪。 */
  function update(blessing, serverTime, clientKey) {
    if (!mounted) return;
    var text = blessing && blessing.text;
    var expiresAt = Number(blessing && blessing.expiresAt) || 0;
    var remaining = expiresAt - (Number(serverTime) || Date.now());
    if (!text || !clientKey || blessing.clientKey !== clientKey || remaining <= 0) {
      hide();
      return;
    }
    // 加载占位还没停够最小时长就来了寄语（缓存命中秒回）：再等一下，别让占位一闪就没
    if (loading && loadingSince) {
      var waited = Date.now() - loadingSince;
      var left = MIN_LOADING_MS - waited;
      if (left > 0) {
        clearTimeout(pendingShowTimer);
        pendingShowTimer = setTimeout(function () {
          pendingShowTimer = 0;
          if (loading) showBlessing(text, expiresAt, clientKey, remaining);
        }, left);
        return;
      }
    }
    showBlessing(text, expiresAt, clientKey, remaining);
  }

  root.YiqiBlessing = {
    mount: mount,
    update: update,
    hide: hide,
    setLoading: setLoading,
    seen: seen,
    markSeen: markSeen,
    unseen: unseen,
    escapeHtml: escapeHtml,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = root.YiqiBlessing;
})(typeof window !== "undefined" ? window : globalThis);
