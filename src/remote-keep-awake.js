'use strict';
// 19.3：远程控制的休眠决策。
// 开着远程且「远程时不休眠」未关时阻止电脑休眠；但连续连不上（connecting/error）
// 超过 downMs（默认 10 分钟）就不再阻止，并让首页提示「远程连不上」。
// 恢复 online、关闭远程都会清除计时。

function createRemoteKeepAwake({ now = Date.now, downMs = 10 * 60 * 1000 } = {}) {
  if (!Number.isFinite(downMs) || downMs <= 0) throw new Error('远程休眠参数无效');
  let downSince = -1; // -1 = 未在连不上状态（时间戳可能为 0，不能用 falsy 判断）
  return {
    onStatus(enabled, state) {
      if (enabled === true && (state === 'connecting' || state === 'error')) {
        if (downSince < 0) downSince = now();
      } else downSince = -1;
    },
    unreachable() { return downSince >= 0 && now() - downSince >= downMs; },
    // A2：远程没有真正启动（CD_DISABLE_REMOTE 或启动失败）时绝不阻止休眠——
    // 否则测试模式下打开开关就会一直保持唤醒，而且永远不会进入「连不上」计时。
    shouldKeepAwake({ started = true, enabled, keepAwake } = {}) {
      return !!(started === true && enabled === true && keepAwake !== false && !this.unreachable());
    },
    reset() { downSince = -1; },
  };
}
module.exports = { createRemoteKeepAwake };
