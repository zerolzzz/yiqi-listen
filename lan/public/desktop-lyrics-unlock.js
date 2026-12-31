/* ============================================================
   一起听 · 桌面歌词解锁圆钮（YAQMC LyricsUnlockControl 1:1 移植）
   ------------------------------------------------------------
   锁定后的歌词窗整窗穿透（setIgnoreMouseEvents(true)），这个 42×42 的
   独立小窗是页面侧唯一的解锁入口：点一下 → window.yiqiUnlock.unlock()
   → 主进程 lyrics:unlock → 解锁歌词窗（恢复可点/可缩放/置顶层）并隐藏本窗。
   失败时按钮标 data-failed（红色描边 + 图标变红），再点一次重试。
   ============================================================ */
(() => {
  "use strict";

  const button = document.getElementById("unlockButton");
  const api = window.yiqiUnlock;
  if (!button) return;

  let pending = false;

  async function unlock() {
    if (pending) return;
    pending = true;
    button.removeAttribute("data-failed");
    button.disabled = true;
    try {
      if (!api || typeof api.unlock !== "function") {
        throw new Error("unlock bridge unavailable");
      }
      const ok = await api.unlock();
      if (ok === false) throw new Error("unlock rejected");
    } catch {
      button.setAttribute("data-failed", "");
    } finally {
      pending = false;
      button.disabled = false;
    }
  }

  button.addEventListener("click", () => void unlock());
})();
