/**
 * 多音源并行解析的「谁先成功用谁」仲裁。
 *
 * 规则：
 * - 默认音源成功 → 立刻采用；
 * - 备用音源先成功 → 占位，给默认音源留一个优先窗口；
 * - 所有音源都返回后，窗口里已经有成功结果就直接用，没有才判失败。
 *
 * 独立成模块是为了能单测：以前这段写在 server.mjs 里，单音源/全部秒回时
 * 会把已经解析成功的结果丢掉（返回 null），表现为「所有音源都无法解析」。
 */

export function raceFirstResolved(tasks, preferredId, preferWindowMs) {
  return new Promise((resolve) => {
    if (!Array.isArray(tasks) || !tasks.length) { resolve({ winner: null, results: [] }); return; }
    let settled = 0;
    let done = false;
    const results = [];
    // 已经成功、但还在等默认音源优先窗口的结果
    let pendingWinner = null;
    let pendingTimer = null;

    const settle = (winner) => {
      if (done) return;
      done = true;
      if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
      resolve({ winner, results });
    };

    const finishAll = () => {
      if (done || settled < tasks.length) return;
      settle(pendingWinner);
    };

    for (const { id, promise } of tasks) {
      promise.then((result) => {
        results.push(result);
        if (result && result.ok && !done) {
          if (id === preferredId) {
            settle(result);
          } else if (!pendingWinner) {
            pendingWinner = result;
            pendingTimer = setTimeout(() => settle(pendingWinner), preferWindowMs);
          }
        }
        settled += 1;
        finishAll();
      }, () => {
        // promise 正常不会 reject；万一 reject 也要计数，否则永远等不到 finishAll
        settled += 1;
        finishAll();
      });
    }
  });
}
