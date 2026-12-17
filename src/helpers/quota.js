'use strict';
// Main process only. Raw credentials exist only while constructing/sending a request.
const crypto = require('node:crypto');
const { resolveProvider } = require('./providers');
const { buildBillingRequest } = require('./billing');

const TTL_MS = 60_000;
const MAX_ENTRIES = 100;
const MAX_BODY_BYTES = 1024 * 1024;
const ERRORS = Object.freeze({
  schema: '厂商返回的额度格式无法识别，请到控制台查看',
  auth: '额度查询认证失败，请检查对应的查询密钥',
  timeout: '额度查询超时，请稍后刷新',
  network: '暂时无法查询额度，请稍后刷新',
  rate: '额度查询过于频繁，请稍后刷新',
  size: '额度响应过大，已停止读取',
});
class QuotaError extends Error {
  constructor(code) { super(code); this.code = code; }
}
const fail = (code = 'schema') => { throw new QuotaError(code); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function object(value) { if (!record(value)) fail(); return value; }
function number(value) { if (typeof value !== 'number' || !Number.isFinite(value)) fail(); return value; }
function decimal(value) {
  if (typeof value !== 'string' || !/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) fail();
  const n = Number(value);
  if (!Number.isFinite(n)) fail();
  return n;
}
function percent(value) { const n = number(value); if (n < 0 || n > 100) fail(); return n; }
function currency(value) { if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) fail(); return value; }
function millisToSeconds(value) { const n = number(value); if (n <= 0 || !Number.isFinite(new Date(n).getTime())) fail(); return Math.floor(n / 1000); }
function balance(amount, unit, {label, ...extras} = {}) { return { kind: 'balance', balance: { amount: number(amount), currency: unit, ...(label ? {label} : {}) }, ...extras }; }
function unsupported(notice) { return { kind: 'unsupported', notice }; }

// Official schemas and fixtures are linked here and next to the corresponding tests.
// https://api-docs.deepseek.com/api/get-user-balance/
function parseDeepSeek(data) {
  object(data);
  if (typeof data.is_available !== 'boolean' || !Array.isArray(data.balance_infos) || !data.balance_infos.length) fail();
  const seen = new Set();
  const balances = data.balance_infos.map(item => {
    object(item);
    if (!['CNY', 'USD'].includes(item.currency) || seen.has(item.currency)) fail();
    seen.add(item.currency);
    const amount = decimal(item.total_balance);
    decimal(item.granted_balance); decimal(item.topped_up_balance);
    return { amount, currency: item.currency };
  });
  return { kind: 'balance', balance: balances[0], balances };
}

// https://platform.kimi.com/docs/api/balance (CNY); .ai equivalent (USD).
// Negative cash is allowed; available_balance has provider-defined debt semantics.
function parseMoonshot(data, region) {
  object(data);
  if (data.code !== 0 || data.status !== true) fail();
  const d = object(data.data);
  number(d.voucher_balance); number(d.cash_balance);
  return balance(number(d.available_balance), region === 'cn' ? 'CNY' : 'USD');
}

// Official plugin consumes percentage but does not define unit or reset fields:
// https://github.com/zai-org/zai-coding-plugins/blob/0446d0bb0bc537d97d3ab3664c4b8b9c4a0e1254/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs#L78
function parseGLM(data) {
  object(data);
  if (data.success !== undefined && data.success !== true) fail();
  const d = object(data.data);
  if (!Array.isArray(d.limits)) fail();
  const windows = [];
  let unknownWindow = false, missingReset = false;
  for (const item of d.limits) {
    object(item);
    if (item.type === 'CREDIT_LIMIT') {
      // Root's single authorized 2026-10-27 response established these exact
      // pairs and millisecond resets; Lite's 2000/10000 credit windows agree with
      // https://docs.bigmodel.cn/cn/coding-plan/overview . Other pairs stay unnamed.
      const label = item.unit === 3 && item.number === 5 ? '5 小时额度'
        : item.unit === 6 && item.number === 1 ? '周额度' : '模型额度';
      unknownWindow ||= label === '模型额度';
      let resetsAt = null;
      if (item.nextResetTime !== undefined && item.nextResetTime !== null) {
        if (!Number.isInteger(item.nextResetTime) || item.nextResetTime < 1e12 || item.nextResetTime >= 1e13) fail();
        resetsAt = millisToSeconds(item.nextResetTime);
      } else missingReset = true;
      windows.push({ label, usedPct: percent(item.percentage), resetsAt });
    } else if (item.type === 'TOKENS_LIMIT') {
      // Do not interpret unit!=3 as weekly: no official contract establishes that.
      const known = item.unit === undefined && d.limits.filter(x => x?.type === 'TOKENS_LIMIT').length === 1;
      windows.push({ label: known ? '5 小时额度' : '模型额度', usedPct: percent(item.percentage), resetsAt: null });
      unknownWindow ||= !known;
      missingReset = true;
    } else if (item.type === 'TIME_LIMIT') {
      if (item.currentValue !== undefined) number(item.currentValue);
      if (item.usage !== undefined) number(item.usage);
      windows.push({ label: 'MCP 月度额度', usedPct: percent(item.percentage), resetsAt: null });
      missingReset = true;
    }
  }
  if (!windows.length) fail();
  const notices = [];
  if (unknownWindow) notices.push('部分窗口周期未获官方确认，请以控制台为准');
  if (missingReset) notices.push('部分窗口未提供已确认的重置时间');
  return { kind: 'window', windows, notice: notices.join('；') || null };
}

// https://github.com/MiniMax-AI/cli/blob/38aba5f26173dd1065b115b221d79c9ddd87c6bb/src/utils/quota.ts
// Explicit remaining percentage is authoritative; legacy count means remaining.
function minimaxRemaining(item, prefix) {
  const raw = item[`${prefix}_remaining_percent`];
  if (raw !== undefined && raw !== null) return percent(raw);
  const total = number(item[`${prefix}_total_count`]);
  const remaining = number(item[`${prefix}_usage_count`]);
  if (total <= 0 || remaining < 0 || remaining > total) fail();
  return remaining / total * 100;
}
function parseMiniMax(data) {
  object(data);
  if (data.base_resp !== undefined && object(data.base_resp).status_code !== 0) fail();
  if (!Array.isArray(data.model_remains)) fail();
  const models = data.model_remains.filter(item => record(item) && (item.model_name === 'general' || item.model_name === 'MiniMax-M*' || /^MiniMax-M\d[\w.*-]*$/.test(item.model_name)));
  if (!models.length) fail();
  const windows = [], notices = new Set();
  for (const [index, item] of models.entries()) {
    const intervalTotal = number(item.current_interval_total_count);
    const weeklyTotal = number(item.current_weekly_total_count);
    if (intervalTotal < 0 || weeklyTotal < 0) fail();
    if (intervalTotal === 0 && weeklyTotal === 0 && item.current_interval_status === 3 && item.current_weekly_status === 3) {
      notices.add('当前套餐不含此模型额度'); continue;
    }
    // Do not forward upstream strings: an error/compromised endpoint could echo a key.
    const prefixLabel = models.length > 1 ? `模型额度 ${index + 1} · ` : '';
    for (const [prefix, total, start, end, label] of [
      ['current_interval', intervalTotal, item.start_time, item.end_time, '当前窗口'],
      ['current_weekly', weeklyTotal, item.weekly_start_time, item.weekly_end_time, '周额度'],
    ]) {
      const status = item[`${prefix}_status`];
      if (status !== undefined && ![1, 2, 3].includes(status)) fail();
      if (status === 3) { notices.add(`${label}不限额`); continue; }
      // Older responses have zero weekly totals when no weekly bucket is supplied.
      if (total === 0 && item[`${prefix}_remaining_percent`] == null) {
        if (number(item[`${prefix}_usage_count`]) !== 0) fail();
        continue;
      }
      const remaining = minimaxRemaining(item, prefix);
      const reset = millisToSeconds(end);
      const duration = number(end) - number(start);
      if (duration <= 0) fail();
      const windowLabel = prefix === 'current_interval' && duration === 5 * 3600000 ? '5 小时额度' : label;
      let effectiveRemaining = remaining;
      if (prefix === 'current_weekly' && item.weekly_boost_permille !== undefined && item.weekly_boost_permille !== null) {
        const boost = number(item.weekly_boost_permille);
        if (boost < 0) fail();
        effectiveRemaining *= boost / 1000;
        if (boost !== 1000) notices.add('周额度包含套餐加成，超过基础额度的部分以控制台为准');
      }
      windows.push({ label: prefixLabel + windowLabel, usedPct: Math.round(Math.max(0, Math.min(100, 100 - effectiveRemaining)) * 1e6) / 1e6, resetsAt: reset });
    }
  }
  if (!windows.length) return unsupported([...notices].join('；') || '当前未返回可查询的模型额度，请到控制台查看');
  return { kind: 'window', windows, notice: [...notices].join('；') || null };
}

// Official standard-key endpoint/fields; currency is NOT returned or assumed.
// https://github.com/MiniMax-AI/cli/blob/38aba5f26173dd1065b115b221d79c9ddd87c6bb/src/types/api.ts#L341
function parseMiniMaxBalance(data) {
  object(data);
  if (data.base_resp !== undefined && object(data.base_resp).status_code !== 0) fail();
  return balance(decimal(data.available_amount), null, { notice: '接口未返回币种，金额单位请以控制台为准' });
}

// https://docs.siliconflow.com/en/api-reference/userinfo/get-user-info
function parseSiliconFlow(data) {
  object(data);
  if (data.code !== 20000 || data.status !== true) fail();
  return balance(decimal(object(data.data).totalBalance), null, { notice: '接口未返回币种，金额单位请以控制台为准' });
}

// https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits
// https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
function parseOpenRouter(data, management) {
  const d = object(object(data).data);
  if (management) return balance(number(d.total_credits) - number(d.total_usage), 'USD');
  if (d.limit === null && d.limit_remaining === null) return unsupported('此 Key 未设预算，账户余额需填写管理 Key 后查询');
  if (number(d.limit) < 0) fail();
  const amount = number(d.limit_remaining);
  return balance(amount, 'USD', { label: '此 Key 预算余额', notice: '这是此 Key 的预算余额，不是账户余额', titleSuffix: ' · 此 Key 预算余额' });
}

// https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-queryaccountbalance
// https://docs.volcengine.com/docs/BillingCenter/QueryBalanceAcct-Queryuseraccountbalanceinformation?lang=zh
// https://cloud.tencent.com/document/api/555/20253 ; https://intl.cloud.tencent.com/zh/document/api/555/50284
function parseBilling(data, adapter) {
  object(data);
  if (adapter.startsWith('aliyun-')) {
    if (data.Success !== true || data.Code !== '200') fail();
    const d = object(data.Data);
    return balance(decimal(d.AvailableAmount), currency(d.Currency), { label: '云账户可用额度（含信控）', titleSuffix: ' · 云账户可用额度（含信控）' });
  }
  if (adapter === 'volcengine-cn') {
    if (data.ResponseMetadata !== undefined && object(data.ResponseMetadata).Error !== undefined) fail();
    return balance(decimal(object(data.Result).AvailableBalance), 'CNY', { label: '云账户可用余额（含信控）', titleSuffix: ' · 云账户可用余额（含信控）' });
  }
  const d = object(data.Response);
  if (d.Error !== undefined) fail();
  // Account trading currency: China CNY, international USD.
  // https://cloud.tencent.com/document/product/378/124852
  return balance(number(d.RealBalance) / 100, adapter === 'tencent-cn' ? 'CNY' : 'USD');
}

const ENDPOINTS = Object.freeze({
  'zhipu-cn': 'https://open.bigmodel.cn/api/monitor/usage/quota/limit',
  'zai-intl': 'https://api.z.ai/api/monitor/usage/quota/limit',
  deepseek: 'https://api.deepseek.com/user/balance',
  'moonshot-cn': 'https://api.moonshot.cn/v1/users/me/balance',
  'moonshot-intl': 'https://api.moonshot.ai/v1/users/me/balance',
  'minimax-cn': 'https://api.minimax.cn/v1/token_plan/remains',
  'minimax-intl': 'https://api.minimax.io/v1/token_plan/remains',
  'minimax-balance-cn': 'https://api.minimax.cn/account/query_balance',
  'minimax-balance-intl': 'https://api.minimax.io/account/query_balance',
  'siliconflow-intl': 'https://api.siliconflow.com/v1/user/info',
  openrouter: 'https://openrouter.ai/api/v1/key',
});
const BILLING_HOSTS = Object.freeze({
  'aliyun-cn': 'business.aliyuncs.com',
  'aliyun-intl': 'business.ap-southeast-1.aliyuncs.com',
  'volcengine-cn': 'billing.volcengineapi.com',
  'tencent-cn': 'billing.tencentcloudapi.com',
  'tencent-intl': 'billing.intl.tencentcloudapi.com',
});
const own = (o, key) => Object.prototype.hasOwnProperty.call(o, key);
function supported(adapter) { return own(ENDPOINTS, adapter) || own(BILLING_HOSTS, adapter); }
function kindFor(adapter) { return ['zhipu-cn', 'zai-intl', 'minimax-cn', 'minimax-intl'].includes(adapter) ? 'window' : supported(adapter) ? 'balance' : 'unsupported'; }
function credential(value) { return typeof value === 'string' && value.length > 0 && value.length <= 8192 && !/[\s\x00-\x1f\x7f]/.test(value); }
function parse(adapter, data, management) {
  if (adapter === 'deepseek') return parseDeepSeek(data);
  if (adapter.startsWith('moonshot-')) return parseMoonshot(data, adapter.endsWith('-cn') ? 'cn' : 'intl');
  if (['zhipu-cn', 'zai-intl'].includes(adapter)) return parseGLM(data);
  if (adapter.startsWith('minimax-balance-')) return parseMiniMaxBalance(data);
  if (['minimax-cn', 'minimax-intl'].includes(adapter)) return parseMiniMax(data);
  if (adapter === 'siliconflow-intl') return parseSiliconFlow(data);
  if (adapter === 'openrouter') return parseOpenRouter(data, management);
  return parseBilling(data, adapter);
}

function requestFor(adapter, provider, nowMs) {
  if (own(BILLING_HOSTS, adapter)) {
    const auth = provider.balanceAuth;
    if (!record(auth) || !credential(auth.accessKeyId) || !credential(auth.secretAccessKey)) return null;
    const req = buildBillingRequest(adapter, provider, nowMs);
    const url = new URL(req.url);
    if (url.protocol !== 'https:' || url.hostname !== BILLING_HOSTS[adapter] || url.port || url.username || url.password || url.hash || url.pathname !== '/') fail('network');
    return req;
  }
  const key = adapter === 'openrouter' && provider.quotaApiKey ? provider.quotaApiKey : provider.apiKey;
  if (!credential(key)) return null;
  const url = adapter === 'openrouter' && provider.quotaApiKey ? 'https://openrouter.ai/api/v1/credits' : ENDPOINTS[adapter];
  return { url, init: { method: 'GET', headers: { Accept: 'application/json', Authorization: ['zhipu-cn', 'zai-intl'].includes(adapter) ? key : `Bearer ${key}` } } };
}

async function fetchJSON(fetchImpl, request, timeoutMs) {
  const controller = new AbortController();
  let reader, timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { reject(new QuotaError('timeout')); controller.abort(); }, timeoutMs);
  });
  const work = (async () => {
    const response = await fetchImpl(request.url, { ...request.init, redirect: 'error', signal: controller.signal });
    if (controller.signal.aborted) fail('timeout');
    if (response.redirected) fail('network');
    if (response.status === 401 || response.status === 403) fail('auth');
    if (response.status === 429) fail('rate');
    if (response.status < 200 || response.status >= 300) fail('network');
    const length = response.headers?.get('content-length');
    if (length && Number(length) > MAX_BODY_BYTES) fail('size');
    if (!response.body || typeof response.body.getReader !== 'function') fail();
    reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (controller.signal.aborted) fail('timeout');
      if (done) break;
      total += value.byteLength;
      if (total > MAX_BODY_BYTES) fail('size');
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks, total).toString('utf8')); } catch { fail(); }
  })();
  try { return await Promise.race([work, deadline]); }
  finally {
    clearTimeout(timer);
    controller.abort();
    if (reader) { try { Promise.resolve(reader.cancel()).catch(() => {}); } catch {} }
  }
}

// Restrict returned strings to metadata and fixed notices, never upstream error bodies.
function safeText(value, secrets, max = 200) {
  if (typeof value !== 'string') return '';
  let out = value;
  for (const secret of secrets) if (typeof secret === 'string' && secret.length) out = out.split(secret).join('[已隐藏]');
  return out.replace(/[\x00-\x1f\x7f]/g, '').slice(0, max);
}
function safeConsole(value, secrets) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  try {
    let decoded = value;
    for (let i = 0; i < 4; i++) {
      if (secrets.some(s => typeof s === 'string' && s.length && decoded.includes(s))) return null;
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    }
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
function prepare(raw) {
  // Freeze the request's inputs before it enters the async queue. UI edits must
  // not change the credential used by an existing fingerprint.
  const p = record(raw) ? { ...raw, balanceAuth: record(raw.balanceAuth) ? { ...raw.balanceAuth } : undefined } : {};
  const meta = resolveProvider(p) || {};
  const secrets = [p.apiKey, p.quotaApiKey, p.balanceAuth?.accessKeyId, p.balanceAuth?.secretAccessKey];
  const adapter = typeof meta.quotaAdapter === 'string' ? meta.quotaAdapter : 'unsupported';
  const base = {
    providerId: safeText(p.id, secrets), providerName: safeText(p.name || meta.name || meta.vendorName, secrets),
    region: ['cn', 'intl', 'global'].includes(meta.region) ? meta.region : null,
    title: safeText(meta.title || meta.vendorName || '服务商额度', secrets),
    kind: kindFor(adapter), windows: [], balance: null,
    consoleUrl: safeConsole(meta.consoleUrl, secrets), updatedAt: null, error: null,
    notice: safeText(meta.notice, secrets, 500) || null,
  };
  // Only hashes enter the cache. Key rotation, region/plan/manual adapter changes,
  // and metadata changes each produce a different fingerprint.
  const key = crypto.createHash('sha256').update(JSON.stringify([
    p.id, p.name, p.baseUrl, p.protocol, p.azureDeployment, p.apiVersion, p.region, p.plan, p.quotaAdapter,
    adapter, base, ...secrets,
  ])).digest('hex');
  return { p, adapter, base, key };
}
const clone = value => value === null ? null : structuredClone(value);

function createQuotaService({ fetchImpl = globalThis.fetch, now = Date.now, timeoutMs = 10_000 } = {}) {
  const cache = new Map();
  const active = new Set();
  const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10_000;
  function touch(key, entry) { cache.delete(key); cache.set(key, entry); }
  function retain(key, entry) {
    cache.delete(key);
    while (cache.size >= MAX_ENTRIES) {
      // Preserve pending entries for deduplication. The active limit ensures
      // at least one settled entry exists whenever a new request is admitted.
      const oldest = [...cache].find(([, value]) => !value.pending);
      if (!oldest) return false;
      cache.delete(oldest[0]);
    }
    cache.set(key, entry);
    return true;
  }
  async function query(context) {
    const { p, adapter, base } = context;
    const result = { ...base, updatedAt: now() };
    if (!supported(adapter)) return { ...result, ...unsupported(base.notice || '这家暂不支持查询，请到控制台查看') };
    try {
      const request = requestFor(adapter, p, now());
      if (!request) return { ...result, ...unsupported(own(BILLING_HOSTS, adapter) ? '未填写余额查询密钥，请到控制台查看' : '未填写有效的查询密钥，请检查服务商设置') };
      const data = await fetchJSON(fetchImpl, request, timeout);
      const parsed = parse(adapter, data, adapter === 'openrouter' && Boolean(p.quotaApiKey));
      const { titleSuffix, ...fields } = parsed;
      return { ...result, ...fields, title: result.title + (titleSuffix || ''), updatedAt: now() };
    } catch (error) {
      return { ...result, updatedAt: now(), error: ERRORS[error instanceof QuotaError ? error.code : 'network'] || ERRORS.network };
    }
  }
  function get(provider) {
    let context;
    try { context = prepare(provider); } catch {
      return Promise.resolve({ providerId: '', providerName: '', region: null, title: '服务商额度', kind: 'unsupported', windows: [], balance: null, consoleUrl: null, updatedAt: now(), error: ERRORS.schema, notice: null });
    }
    const existing = cache.get(context.key);
    if (existing && (existing.pending || existing.expiresAt > now())) {
      touch(context.key, existing);
      return existing.pending ? existing.pending.then(clone) : Promise.resolve(clone(existing.result));
    }
    if (active.size >= MAX_ENTRIES) return Promise.resolve({ ...context.base, updatedAt: now(), error: ERRORS.rate });
    const entry = { providerId: context.p.id, pending: null, result: null, expiresAt: 0 };
    // Publish the entry before starting work, including synchronous mock-fetch code.
    retain(context.key, entry);
    active.add(entry);
    entry.pending = Promise.resolve().then(() => query(context)).then(result => {
      if (cache.get(context.key) === entry) {
        entry.result = result; entry.expiresAt = now() + TTL_MS; entry.pending = null;
      }
      return result;
    }).finally(() => active.delete(entry));
    return entry.pending.then(clone);
  }
  function peek(provider) {
    try {
      const context = prepare(provider), entry = cache.get(context.key);
      return entry && entry.result && entry.expiresAt > now() ? clone(entry.result) : null;
    } catch { return null; }
  }
  function invalidate(providerId) {
    if (providerId === undefined) { cache.clear(); return; }
    for (const [key, entry] of cache) if (entry.providerId === providerId) cache.delete(key);
  }
  return { get, peek, invalidate };
}

module.exports = { createQuotaService };
