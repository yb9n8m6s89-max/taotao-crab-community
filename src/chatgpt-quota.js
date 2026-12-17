'use strict';

const PERIODS = ['primary', 'secondary'];

function windowFor(period, usedPct, minutes, reset) {
  if (!Number.isFinite(usedPct) || usedPct < 0 || usedPct > 100) return null;
  let label = period === 'primary' ? '主要额度' : '次要额度';
  if (minutes === 300) label = '5 小时';
  else if (minutes === 10080) label = '7 天';
  else if (Number.isSafeInteger(minutes) && minutes > 0) label = minutes + ' 分钟';
  const validReset = Number.isSafeInteger(reset) && reset > 0 && reset <= 8640000000000;
  return {label, usedPct, ...(validReset ? {resetsAt:reset} : {})};
}

function quotaWindows(headers) {
  return PERIODS.map(period => {
    const get = suffix => {
      const value = headers.get('x-codex-' + period + '-' + suffix);
      return value && /^\d+(?:\.\d+)?$/.test(value.trim()) ? Number(value) : NaN;
    };
    return windowFor(period, get('used-percent'), get('window-minutes'), get('reset-at'));
  }).filter(Boolean);
}

// Observe only a default account window actually emitted on this grant's Responses stream.
// A separately named model limit cannot be displayed as the overall account window.
function eventWindows(event) {
  const meter = event.metered_limit_name ?? event.limit_name;
  if (event.type !== 'codex.rate_limits' || (meter != null && meter !== 'codex')) return [];
  return PERIODS.map(period => {
    const w = event.rate_limits?.[period];
    return w && windowFor(period, w.used_percent, w.window_minutes, w.reset_at);
  }).filter(Boolean);
}

module.exports = {quotaWindows, eventWindows};
