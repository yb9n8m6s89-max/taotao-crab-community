'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');

// All requests are intercepted. No account files, keys, network, or temporary files.
function loadQuota({ billing, metadata } = {}) {
  const filename = path.resolve(__dirname, '../src/helpers/quota.js');
  const mod = new Module(filename, module);
  mod.filename = filename;
  mod.paths = Module._nodeModulePaths(path.dirname(filename));
  const original = mod.require.bind(mod);
  mod.require = (name) => name === './providers' ? {
    resolveProvider: metadata || ((p) => ({ vendorId: p.quotaAdapter, region: p.region || 'cn', plan: p.plan || 'metered', quotaAdapter: p.quotaAdapter, title: '测试厂商', consoleUrl: 'https://platform.deepseek.com/usage' })),
  } : name === './billing' && billing ? { buildBillingRequest: billing } : original(name);
  mod._compile(fs.readFileSync(filename, 'utf8'), filename);
  return mod.exports;
}
const p = (quotaAdapter, extra = {}) => ({ id: 'fixture', name: '离线测试', quotaAdapter, apiKey: 'fixture-key-never-real', ...extra });
const reply = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const run = (adapter, data, extra = {}) => loadQuota().createQuotaService({ fetchImpl: async () => reply(data), now: () => 1793059200000 }).get(p(adapter, extra));

// Official response: https://api-docs.deepseek.com/api/get-user-balance/
const deepseek = { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '110.00', granted_balance: '10.00', topped_up_balance: '100.00' }] };
// Official Response Example (not the generated code:123 schema example):
// https://platform.kimi.com/docs/api/balance and https://platform.kimi.ai/docs/api/balance
const moonshot = { code: 0, data: { available_balance: 49.58894, voucher_balance: 46.58893, cash_balance: 3.00001 }, scode: '0x0', status: true };
// Official CLI fixture and count interpretation tests, pinned source:
// https://github.com/MiniMax-AI/cli/blob/38aba5f26173dd1065b115b221d79c9ddd87c6bb/test/fixtures/quota-response.json
// https://github.com/MiniMax-AI/cli/blob/38aba5f26173dd1065b115b221d79c9ddd87c6bb/test/utils/quota.test.ts
const minimax = { base_resp: { status_code: 0, status_msg: 'success' }, model_remains: [{ model_name: 'MiniMax-M*', start_time: 1776355200000, end_time: 1776373200000, remains_time: 7151954, current_interval_total_count: 1500, current_interval_usage_count: 228, current_weekly_total_count: 0, current_weekly_usage_count: 0, weekly_start_time: 1776009600000, weekly_end_time: 1776614400000, weekly_remains_time: 248351954 }] };

test('DeepSeek preserves official balance and additional currencies without summing', async () => {
  const r = await run('deepseek', { ...deepseek, balance_infos: [...deepseek.balance_infos, { currency: 'USD', total_balance: '2.50', granted_balance: '0.00', topped_up_balance: '2.50' }], ignoredMetadata: 'safe to ignore' });
  assert.equal(r.kind, 'balance');
  assert.deepEqual(r.balance, { amount: 110, currency: 'CNY' });
  assert.deepEqual(r.balances, [{ amount: 110, currency: 'CNY' }, { amount: 2.5, currency: 'USD' }]);
  assert.equal(r.updatedAt, 1793059200000);
  assert.equal(r.error, null);
});

test('Moonshot has region-specific currencies and uses available balance, including debt semantics', async () => {
  assert.deepEqual((await run('moonshot-cn', moonshot)).balance, { amount: 49.58894, currency: 'CNY' });
  assert.deepEqual((await run('moonshot-intl', moonshot)).balance, { amount: 49.58894, currency: 'USD' });
  const debt = structuredClone(moonshot); debt.data.cash_balance = -3; debt.data.available_balance = debt.data.voucher_balance;
  assert.equal((await run('moonshot-cn', debt)).balance.amount, 46.58893);
  assert.ok((await run('moonshot-cn', { ...moonshot, code: 123 })).error);
});

test('MiniMax legacy count means remaining; timestamps are milliseconds converted to seconds', async () => {
  const r = await run('minimax-cn', minimax, { plan: 'subscription' });
  assert.equal(r.kind, 'window');
  assert.equal(r.windows.length, 1);
  assert.equal(r.windows[0].usedPct, 84.8);
  assert.equal(r.windows[0].resetsAt, 1776373200);
});

test('MiniMax explicit percentages override either generation of count fields', async () => {
  for (const count of [0, 5]) {
    const data = structuredClone(minimax);
    Object.assign(data.model_remains[0], { current_interval_total_count: 5, current_interval_usage_count: count, current_interval_remaining_percent: 100, current_weekly_total_count: 10, current_weekly_usage_count: 7, current_weekly_remaining_percent: 70 });
    const r = await run('minimax-intl', data);
    assert.equal(r.windows[0].usedPct, 0);
    assert.equal(r.windows[1].usedPct, 30);
    assert.equal(r.windows[1].resetsAt, 1776614400);
  }
});

test('MiniMax unlimited/unavailable/boosted buckets never fabricate zero-sized usage', async () => {
  const data = structuredClone(minimax);
  Object.assign(data.model_remains[0], { current_interval_total_count: 0, current_interval_usage_count: 0, current_interval_status: 3, current_weekly_status: 3 });
  const r = await run('minimax-cn', data);
  assert.equal(r.kind, 'unsupported');
  assert.equal(r.windows.length, 0);
  assert.ok(r.notice || r.error);
  Object.assign(data.model_remains[0], { current_interval_total_count: 100, current_interval_usage_count: 100, current_interval_status: 1, current_weekly_status: 1, current_weekly_total_count: 100, current_weekly_usage_count: 100, current_weekly_remaining_percent: 100, weekly_boost_permille: 1500 });
  const boosted = await run('minimax-cn', data);
  assert.ok(boosted.windows.every(w => w.usedPct >= 0 && w.usedPct <= 100));
  assert.match(boosted.notice, /加成|额外|150/);
});

test('MiniMax metered official sample has no invented currency', async () => {
  // https://github.com/MiniMax-AI/cli/blob/38aba5f26173dd1065b115b221d79c9ddd87c6bb/test/commands/quota/show.test.ts
  const r = await run('minimax-balance-cn', { available_amount: '98.00', cash_balance: '0.00', voucher_balance: '98.00', credit_balance: '0.00', owed_amount: '0.00', balance_alert_switch: false, balance_alert_threshold: '' });
  assert.deepEqual(r.balance, { amount: 98, currency: null });
  assert.match(r.notice, /币种|单位/);
});

test('GLM plugin contract synthesis has conservative unknown windows and no guessed reset', async () => {
  // CONTRACT SYNTHESIS, not a captured response: official plugin only documents these fields.
  // https://github.com/zai-org/zai-coding-plugins/blob/0446d0bb0bc537d97d3ab3664c4b8b9c4a0e1254/plugins/glm-plan-usage/skills/usage-query-skill/scripts/query-usage.mjs#L78
  const r = await run('zhipu-cn', { data: { limits: [{ type: 'TOKENS_LIMIT', unit: 99, percentage: 27, nextResetTime: 1999999999000 }, { type: 'TIME_LIMIT', percentage: 10, currentValue: 10, usage: 100 }] } });
  assert.equal(r.windows[0].usedPct, 27);
  assert.equal(r.windows[0].resetsAt, null);
  assert.doesNotMatch(r.windows[0].label, /周|5|五/);
  assert.match(r.windows[1].label, /MCP/);
  assert.ok((await run('zai-intl', { success: false, data: { limits: [] } })).error);
});

test('GLM current CREDIT_LIMIT uses the single sanitized real response and documented window pairs', async () => {
  // Root's ONE authorized GET on 2026-10-27, HTTP 200; identity fields removed.
  // https://docs.bigmodel.cn/cn/coding-plan/overview: Lite 2000 credits/5h, 10000/week.
  const data = { success: true, data: { limits: [
    { type: 'CREDIT_LIMIT', unit: 3, number: 5, usage: 2000, currentValue: 109, remaining: 1890, percentage: 5, nextResetTime: 1793067324211 },
    { type: 'CREDIT_LIMIT', unit: 6, number: 1, usage: 10000, currentValue: 867, remaining: 9132, percentage: 8, nextResetTime: 1793613415984 },
  ] } };
  const r = await run('zhipu-cn', data);
  assert.equal(r.error, null);
  assert.deepEqual(r.windows, [
    { label: '5 小时额度', usedPct: 5, resetsAt: 1793067324 },
    { label: '周额度', usedPct: 8, resetsAt: 1793613415 },
  ]);
  // Contract mutation, not another live capture: only the proven pairs are named.
  data.data.limits[1].unit = 99;
  const unknown = await run('zhipu-cn', data);
  assert.doesNotMatch(unknown.windows[1].label, /周|5|五/);
  assert.equal(unknown.windows[1].resetsAt, 1793613415);
  data.data.limits[0].nextResetTime = 'tomorrow';
  assert.ok((await run('zhipu-cn', data)).error);
});

test('Kimi Code API Key and unknown adapters are unsupported without any HTTP request', async () => {
  let calls = 0;
  const s = loadQuota().createQuotaService({ fetchImpl: async () => { calls++; throw Error('must not request'); } });
  for (const adapter of ['kimi-code-cn', 'kimi-code-intl', 'unsupported', 'https://evil.invalid/quota']) {
    const r = await s.get(p(adapter));
    assert.equal(r.kind, 'unsupported');
    assert.equal(r.error, null);
  }
  assert.equal(calls, 0);
});

test('SiliconFlow international uses official totalBalance with undeclared currency', async () => {
  // https://docs.siliconflow.com/en/api-reference/userinfo/get-user-info
  const r = await run('siliconflow-intl', { code: 20000, status: true, data: { balance: '0.88', chargeBalance: '88.00', totalBalance: '88.88' } });
  assert.deepEqual(r.balance, { amount: 88.88, currency: null });
  assert.ok((await run('siliconflow-intl', { code: 20000, status: true, data: { totalBalance: '' } })).error);
});

test('OpenRouter separates ordinary key budget, unlimited budget, and management-key credits', async () => {
  // https://openrouter.ai/docs/api/api-reference/api-keys/get-current-api-key
  // https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits
  const r = await run('openrouter', { data: { limit: 100, limit_remaining: 74.5, limit_reset: 'monthly', usage: 25.5 } });
  assert.equal(r.balance.label, '此 Key 预算余额');
  assert.deepEqual(r.balance, { amount: 74.5, currency: 'USD', label: '此 Key 预算余额' });
  assert.match(r.title, /Key.*预算/);
  const unlimited = await run('openrouter', { data: { limit: null, limit_remaining: null, usage: 25.5 } });
  assert.equal(unlimited.kind, 'unsupported'); assert.equal(unlimited.balance, null);
  assert.match(unlimited.notice, /未设预算/);
  const credit = await run('openrouter', { data: { total_credits: 100.5, total_usage: 25.75 } }, { quotaApiKey: 'fixture-management-key' });
  assert.deepEqual(credit.balance, { amount: 74.75, currency: 'USD' });
  assert.doesNotMatch(credit.title, /Key.*预算/);
});

test('cloud balances use documented amount semantics and Tencent cents conversion', async () => {
  // https://help.aliyun.com/zh/user-center/developer-reference/api-bssopenapi-2017-12-14-queryaccountbalance
  // https://docs.volcengine.com/docs/BillingCenter/QueryBalanceAcct-Queryuseraccountbalanceinformation?lang=zh
  // https://cloud.tencent.com/document/api/555/20253
  const auth = { balanceAuth: { accessKeyId: 'fixture-ak', secretAccessKey: 'fixture-sk' } };
  for (const [adapter, data, amount, currency] of [
    ['aliyun-cn', { Code: '200', Success: true, Data: { AvailableAmount: '10000.00', Currency: 'CNY', AvailableCashAmount: '10000.00', CreditAmount: '0.00', MybankCreditAmount: '0.00', QuotaLimit: '10000.00' } }, 10000, 'CNY'],
    // Contract currency variant, not a live account response.
    ['aliyun-intl', { Code: '200', Success: true, Data: { AvailableAmount: '10000.00', Currency: 'USD' } }, 10000, 'USD'],
    ['volcengine-cn', { ResponseMetadata: { Action: 'QueryBalanceAcct', Version: '2022-01-01', Service: 'billing' }, Result: { ArrearsBalance: '1.01', AvailableBalance: '77.01', CashBalance: '83.01', CreditLimit: '0.01', FreezeAmount: '5.01' } }, 77.01, 'CNY'],
    ['tencent-cn', { Response: { Balance: 0, RealBalance: 0, CashAccountBalance: 0, CreditAmount: 10000000000, CreditBalance: 10000000000, FreezeAmount: 0, OweAmount: 0, PresentAccountBalance: 0, RealCreditBalance: 10000000000, TempCredit: 0 } }, 0, 'CNY'],
    // Contract boundary case (not official sample): verify the documented cents conversion.
    // USD for international accounts: https://cloud.tencent.com/document/product/378/124852
    ['tencent-intl', { Response: { RealBalance: 123.5 } }, 1.235, 'USD'],
  ]) {
    const r = await run(adapter, data, auth);
    assert.equal(r.error, null, adapter);
    const label = adapter.startsWith('aliyun-') ? '云账户可用额度（含信控）' : adapter === 'volcengine-cn' ? '云账户可用余额（含信控）' : null;
    assert.deepEqual(r.balance, { amount, currency, ...(label ? {label} : {}) }, adapter);
  }
});

test('missing cloud credentials return unsupported before invoking the signing helper', async () => {
  const s = loadQuota({ billing: () => { throw Error('unexpected signing'); } }).createQuotaService({ fetchImpl: async () => { throw Error('unexpected HTTP'); } });
  assert.equal((await s.get(p('aliyun-cn'))).kind, 'unsupported');
});

test('strict required-field validation never turns empty/null/NaN/hex/infinite amounts into balance', async () => {
  for (const value of ['', ' ', null, true, '0x10', 'Infinity', '1,000.00', '100USD', {}, []]) {
    const data = structuredClone(deepseek); data.balance_infos[0].total_balance = value;
    const r = await run('deepseek', data);
    assert.ok(r.error, JSON.stringify(value)); assert.equal(r.balance, null);
  }
  for (const data of [null, [], {}, { balance_infos: [] }, { is_available: true, balance_infos: [{ currency: 'EUR', total_balance: '1.00' }] }]) assert.ok((await run('deepseek', data)).error);
});

test('fixed official endpoint and authentication are independent of manual baseUrl', async () => {
  const seen = [];
  const s = loadQuota().createQuotaService({ fetchImpl: async (url, init) => { seen.push({ url, init }); return reply(deepseek); } });
  await s.get(p('deepseek', { baseUrl: 'https://evil.invalid/anthropic' }));
  assert.equal(seen[0].url, 'https://api.deepseek.com/user/balance');
  assert.equal(seen[0].init.redirect, 'error');
  assert.equal(new Headers(seen[0].init.headers).get('authorization'), 'Bearer fixture-key-never-real');
  const z = loadQuota().createQuotaService({ fetchImpl: async (url, init) => { assert.equal(new Headers(init.headers).get('authorization'), 'fixture-key-never-real'); return reply({ data: { limits: [{ type: 'TOKENS_LIMIT', percentage: 1 }] } }); } });
  await z.get(p('zhipu-cn'));
});

test('OpenRouter uses only the dedicated management key for credits', async () => {
  const s = loadQuota().createQuotaService({ fetchImpl: async (url, init) => { assert.equal(url, 'https://openrouter.ai/api/v1/credits'); assert.equal(new Headers(init.headers).get('authorization'), 'Bearer fixture-management-key'); return reply({ data: { total_credits: 100.5, total_usage: 25.75 } }); } });
  await s.get(p('openrouter', { quotaApiKey: 'fixture-management-key' }));
});

test('errors are fixed, throttled, and never disclose credential, URL, body, or stack', async () => {
  let calls = 0;
  const provider = p('deepseek');
  const s = loadQuota().createQuotaService({ fetchImpl: async () => { calls++; return reply({ error: provider.apiKey, url: 'https://private.invalid?token=hidden' }, 401); } });
  const r = await s.get(provider); await s.get(provider);
  assert.equal(calls, 1); assert.match(r.error, /密钥|认证|授权/);
  assert.doesNotMatch(JSON.stringify(r), /fixture-key|private.invalid|hidden|stack|Authorization/);
  const t = loadQuota().createQuotaService({ fetchImpl: async () => { throw Error('fixture-key-never-real https://private.invalid'); } });
  assert.doesNotMatch(JSON.stringify(await t.get(provider)), /fixture-key|private.invalid|stack/);
});

test('one deadline covers stalled fetch and stalled body, including fetch mocks ignoring abort', async () => {
  for (const fetchImpl of [async () => new Promise(() => {}), async () => new Response(new ReadableStream({ start() {} }))]) {
    const s = loadQuota().createQuotaService({ fetchImpl, timeoutMs: 15 });
    const r = await s.get(p('deepseek'));
    assert.match(r.error, /超时/);
  }
});

test('response-size limit and invalid JSON return a safe error', async () => {
  for (const data of ['x'.repeat(1024 * 1024 + 1), '{broken']) {
    const s = loadQuota().createQuotaService({ fetchImpl: async () => new Response(data) });
    const r = await s.get(p('deepseek')); assert.ok(r.error); assert.equal(r.balance, null);
  }
});

test('cache deduplicates pending requests, expires in 60s, and isolates changed secrets', async () => {
  let calls = 0, now = 1000, finish;
  const s = loadQuota().createQuotaService({ now: () => now, fetchImpl: async () => { calls++; if (calls === 1) await new Promise(r => { finish = r; }); return reply(deepseek); } });
  const provider = p('deepseek'), a = s.get(provider), b = s.get(provider);
  await new Promise(setImmediate); assert.equal(calls, 1); finish(); await Promise.all([a, b]);
  assert.equal(s.peek(provider).balance.amount, 110);
  await s.get(provider); assert.equal(calls, 1);
  now += 60000; await s.get(provider); assert.equal(calls, 2);
  await s.get({ ...provider, apiKey: 'rotated-fixture-key' }); assert.equal(calls, 3);
  s.invalidate(provider.id); assert.equal(s.peek(provider), null);
  await s.get(provider); assert.equal(calls, 4);
});

test('invalidating pending requests prevents stale responses from re-populating cache', async () => {
  let finish;
  const s = loadQuota().createQuotaService({ fetchImpl: async () => { await new Promise(r => { finish = r; }); return reply(deepseek); } });
  const provider = p('deepseek'), result = s.get(provider);
  await new Promise(setImmediate); s.invalidate(provider.id); finish(); await result;
  assert.equal(s.peek(provider), null);
});

test('bounded cache evicts old providers and does not expose mutable cached objects', async () => {
  let calls = 0;
  const s = loadQuota().createQuotaService({ fetchImpl: async () => { calls++; return reply(deepseek); } });
  for (let i = 0; i < 101; i++) await s.get(p('deepseek', { id: String(i) }));
  assert.equal(s.peek(p('deepseek', { id: '0' })), null);
  const latest = s.peek(p('deepseek', { id: '100' })); latest.balance.amount = 999;
  assert.equal(s.peek(p('deepseek', { id: '100' })).balance.amount, 110);
  s.invalidate(); assert.equal(s.peek(p('deepseek', { id: '100' })), null);
  assert.equal(calls, 101);
});

test('provider mutation after get cannot alter the queued request or its cache identity', async () => {
  const observed = [];
  const s = loadQuota().createQuotaService({ fetchImpl: async (_, init) => { observed.push(new Headers(init.headers).get('authorization')); return reply(deepseek); } });
  const provider = p('deepseek');
  const first = s.get(provider);
  provider.apiKey = 'mutated-fixture-key';
  await first;
  assert.equal(observed[0], 'Bearer fixture-key-never-real');
  await s.get(provider);
  assert.equal(observed[1], 'Bearer mutated-fixture-key');
});

test('100 pending requests apply backpressure, including invalidated but unfinished work', async () => {
  let calls = 0;
  const finishes = [];
  const s = loadQuota().createQuotaService({ fetchImpl: async () => { calls++; await new Promise(r => finishes.push(r)); return reply(deepseek); } });
  const work = Array.from({ length: 100 }, (_, i) => s.get(p('deepseek', { id: String(i) })));
  await new Promise(setImmediate);
  const overflow = s.get(p('deepseek', { id: 'overflow' }));
  await new Promise(setImmediate);
  const countBeforeCleanup = calls;
  s.invalidate();
  const afterInvalidate = s.get(p('deepseek', { id: 'after-invalidate' }));
  await new Promise(setImmediate);
  const countAfterInvalidate = calls;
  for (const finish of finishes) finish();
  await Promise.all(work);
  assert.equal(countBeforeCleanup, 100);
  assert.equal(countAfterInvalidate, 100);
  assert.match((await overflow).error, /频繁|稍后/);
  assert.match((await afterInvalidate).error, /频繁|稍后/);
});

test('upstream model labels never echo arbitrary secret-bearing strings', async () => {
  const data = structuredClone(minimax);
  data.model_remains.push({ ...data.model_remains[0], model_name: 'MiniMax-M3-fixture-key-never-real' });
  const r = await run('minimax-cn', data);
  assert.doesNotMatch(JSON.stringify(r), /fixture-key-never-real/);
});

test('derived monetary values cannot overflow to infinity', async () => {
  const r = await run('openrouter', { data: { total_credits: 1e308, total_usage: -1e308 } }, { quotaApiKey: 'fixture-management-key' });
  assert.ok(r.error);
  assert.equal(r.balance, null);
});

test('MiniMax all unlimited windows return a normal unsupported notice, not an empty error-prone window', async () => {
  const data = structuredClone(minimax);
  Object.assign(data.model_remains[0], { current_interval_status: 3, current_weekly_status: 3 });
  const r = await run('minimax-cn', data);
  assert.equal(r.kind, 'unsupported'); assert.equal(r.error, null);
  assert.match(r.notice, /不限额/);
});

test('malformed or rejected bodies from every parser fail without forwarding upstream errors', async () => {
  const auth = { balanceAuth: { accessKeyId: 'fixture-ak', secretAccessKey: 'fixture-sk' } };
  for (const [adapter, data] of [
    ['zhipu-cn', { success: false, data: { limits: [] } }],
    ['minimax-cn', { ...minimax, base_resp: { status_code: 1004, status_msg: 'fixture-key-never-real' } }],
    ['minimax-balance-cn', { available_amount: null }],
    ['moonshot-intl', { ...moonshot, status: false }],
    ['siliconflow-intl', { code: 20000, status: false, data: { totalBalance: '8' } }],
    ['openrouter', { data: { limit: 100, limit_remaining: '' } }],
    ['aliyun-cn', { Code: 'Error', Success: false, Message: 'fixture-sk', Data: {} }],
    ['volcengine-cn', { ResponseMetadata: { Error: { Message: 'fixture-sk' } }, Result: { AvailableBalance: '77.01' } }],
    ['tencent-cn', { Response: { Error: { Message: 'fixture-sk' }, RealBalance: 100 } }],
  ]) {
    const r = await run(adapter, data, auth);
    assert.ok(r.error, adapter); assert.equal(r.balance, null, adapter);
    assert.doesNotMatch(JSON.stringify(r), /fixture-sk|fixture-key-never-real/);
  }
});

test('real provider resolver selects the fixed adapter while keeping user provider identity', async () => {
  const { createQuotaService } = require('../src/helpers/quota');
  const s = createQuotaService({ fetchImpl: async (url) => { assert.equal(url, 'https://api.deepseek.com/user/balance'); return reply(deepseek); } });
  const result = await s.get({ id: 'my-deepseek', name: '我的 DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', protocol: 'anthropic', apiKey: 'fixture-key-never-real' });
  assert.equal(result.providerId, 'my-deepseek'); assert.equal(result.providerName, '我的 DeepSeek');
  assert.equal(result.region, 'global'); assert.equal(result.error, null); assert.equal(result.balance.amount, 110);
});

test('metadata cannot expose credentials in labels or percent-encoded console URLs', async () => {
  const provider = p('deepseek', { name: 'fixture-key-never-real' });
  const s = loadQuota({ metadata: () => ({ quotaAdapter: 'deepseek', title: provider.apiKey, consoleUrl: 'https://platform.deepseek.com/?secret=%66ixture-key-never-real' }) }).createQuotaService({ fetchImpl: async () => reply(deepseek) });
  const r = await s.get(provider);
  assert.equal(r.consoleUrl, null);
  assert.doesNotMatch(JSON.stringify(r), /fixture-key-never-real|66ixture-key/);
});
