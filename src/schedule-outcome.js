'use strict';

// Keep terminal classification separate from main-process wiring so the
// quit/interrupt race can be tested without launching Electron.
const INTERRUPTED_TYPES = new Set(['app_exit', 'app_interrupted']);

function classifyScheduleTerminal(msg, { manual = false, quitting = false } = {}) {
  const interrupted = !!quitting && INTERRUPTED_TYPES.has(msg && msg.type);
  if (interrupted) {
    const code = msg.type === 'app_exit' && Number.isInteger(msg.code) ? `（进程退出码 ${msg.code}）` : '';
    return {
      interrupted: true,
      failed: false,
      status: 'interrupted',
      summary: `上次运行被应用退出打断${code}，可能没有完成；可以稍后手动再运行，不会自动重跑。`.slice(0, 400),
      disableOnce: false,
      notify: false,
    };
  }
  const failed = !msg || msg.type !== 'result' || !!msg.is_error;
  const text = msg && (msg.result || msg.message || msg.stderr || (msg.type === 'app_exit' ? '进程提前退出：' + msg.code : '任务已停止'));
  return {
    interrupted: false,
    failed,
    status: failed ? 'error' : 'ok',
    summary: String(text == null ? '' : text).slice(0, 400),
    disableOnce: !manual,
    notify: true,
  };
}

function applyScheduleOutcome(task, outcome, { sessionId = null } = {}) {
  if (!task || typeof task !== 'object' || !outcome) return task;
  task.lastStatus = outcome.status;
  task.lastSummary = outcome.summary;
  task.lastSessionId = sessionId || null;
  if (outcome.disableOnce && task.repeat === 'once') task.enabled = false;
  return task;
}

module.exports = { classifyScheduleTerminal, applyScheduleOutcome };
