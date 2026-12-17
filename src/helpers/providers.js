'use strict';

// Official endpoints and navigation verified 2026-10-27; see QUOTA-SOURCES.md.
// This module is data-only: it never reads credentials, touches disk, or requests a URL.
const QUOTA_ADAPTER_IDS = Object.freeze([
  'zhipu-cn', 'zai-intl', 'deepseek', 'moonshot-cn', 'moonshot-intl',
  'minimax-cn', 'minimax-intl', 'minimax-balance-cn', 'minimax-balance-intl',
  'siliconflow-intl', 'openrouter', 'aliyun-cn', 'aliyun-intl',
  'volcengine-cn', 'tencent-cn', 'tencent-intl', 'unsupported',
]);
const DOCS = {
  zhipu: 'https://docs.bigmodel.cn/cn/coding-plan/tool/claude',
  zai: 'https://docs.z.ai/devpack/tool/claude',
  deepseek: 'https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code/',
  'kimi-cn': 'https://platform.kimi.com/docs/guide/claude-code-kimi',
  'kimi-intl': 'https://platform.kimi.ai/docs/guide/claude-code-kimi',
  'kimi-code-cn': 'https://www.kimi.com/code/docs/third-party-tools/claude-code.html',
  'kimi-code-intl': 'https://www.kimi.com/code/docs/en/third-party-tools/claude-code.html',
  'minimax-cn': 'https://platform.minimax.cn/docs/m-plan/claude-code',
  'minimax-intl': 'https://platform.minimax.io/docs/coding-plan/claude-code',
  'aliyun-cn': 'https://help.aliyun.com/zh/model-studio/claude-code',
  'aliyun-intl': 'https://www.alibabacloud.com/help/en/model-studio/claude-code',
  volcano: 'https://docs.volcengine.com/docs/ark/integrate-third-party-tools?lang=en',
  byteplus: 'https://docs.byteplus.com/en/docs/modelark/integrate-third-party-tools',
  mimo: 'https://mimo.mi.com/docs/integration/claudecode',
  'step-cn': 'https://platform.stepfun.com/docs/zh/guides/developer/integrations/claude-code',
  'step-intl': 'https://platform.stepfun.ai/docs/en/guides/developer/integrations/claude-code',
  'tencent-cn': 'https://cloud.tencent.com/document/product/1823/131903',
  'tencent-intl': 'https://intl.cloud.tencent.com/zh/document/product/1300/80641',
  'silicon-cn': 'https://api-docs.siliconflow.cn/docs/api/messages-post',
  'silicon-intl': 'https://docs.siliconflow.com/en/usercases/use-siliconcloud-in-ClaudeCode',
  openrouter: 'https://openrouter.ai/docs/guides/coding-agents/claude-code-integration',
  agnes: 'https://wiki.agnes-ai.com/en/docs/agnes-30-flash',
};
const NAV = {};
function navigation(key, consoleUrl, extras = []) {
  const source = DOCS[key];
  NAV[key] = { consoleUrl, navigationLinks: [
    { kind: 'register', label: '注册与登录（官网）', url: consoleUrl, source },
    ...extras.map(([kind, label, url, evidence]) => ({ kind, label, url, source: evidence || source })),
    ...(!extras.some(([kind]) => kind === 'usage') ? [{ kind: 'usage', label: '进入官方控制台', url: consoleUrl, source }] : []),
    { kind: 'docs', label: 'Claude 接入文档', url: source, source },
  ] };
}
navigation('zhipu', 'https://open.bigmodel.cn/', [
  ['keys', '创建编程套餐 Key', 'https://bigmodel.cn/apikey/coding-plan-per'],
  ['subscribe', '套餐开通指南', 'https://docs.bigmodel.cn/cn/coding-plan/overview'],
]);
navigation('zai', 'https://z.ai/manage-apikey/apikey-list', [
  ['keys', '创建编程套餐 Key', 'https://z.ai/manage-apikey/apikey-list'],
  ['subscribe', '套餐使用指南', 'https://docs.z.ai/devpack/usage-policy'],
  ['recharge', '付款方式', 'https://z.ai/manage-apikey/billing'],
]);
navigation('deepseek', 'https://platform.deepseek.com/', [['keys', '创建 API Key', 'https://platform.deepseek.com/api_keys']]);
for (const [key, domain] of [['kimi-cn', 'kimi.com'], ['kimi-intl', 'kimi.ai']]) {
  navigation(key, `https://platform.${domain}/`, [
    ['keys', '创建 API Key', `https://platform.${domain}/console/api-keys`],
    ['recharge', '账户充值指南', `https://platform.${domain}/docs/guide/account-and-payments`],
  ]);
}
navigation('kimi-code-cn', 'https://www.kimi.com/code/', [
  ['subscribe', '开通 Kimi Code', 'https://www.kimi.com/code/'],
  ['keys', '创建 Key 指南', DOCS['kimi-code-cn']],
]);
navigation('kimi-code-intl', 'https://www.kimi.com/code/en/', [
  ['subscribe', '开通 Kimi Code', 'https://www.kimi.com/code/en/'],
  ['keys', '创建 Key 指南', DOCS['kimi-code-intl']],
]);
for (const [key, domain] of [['minimax-cn', 'minimax.cn'], ['minimax-intl', 'minimax.io']]) {
  navigation(key, `https://platform.${domain}/console/plan`, [
    ['keys', '创建订阅 Key', `https://platform.${domain}/console/plan`],
    ['subscribe', 'M Plan 开通指南', DOCS[key]],
    ['usage', '套餐用量说明', `https://platform.${domain}/docs/m-plan/usage-rules`],
  ]);
  DOCS[`${key}-payg`] = `https://platform.${domain}/docs/guides/quickstart-preparation`;
  navigation(`${key}-payg`, `https://platform.${domain}/user-center/payment/balance`, [
    ['keys', '创建按量 API Key', `https://platform.${domain}/user-center/basic-information/interface-key`],
    ['recharge', '账户充值', `https://platform.${domain}/user-center/payment/balance`],
  ]);
}
navigation('aliyun-cn', 'https://bailian.console.aliyun.com/', [
  ['keys', '创建 Key 指南', 'https://help.aliyun.com/zh/model-studio/get-api-key'],
  ['subscribe', 'Coding Plan', 'https://bailian.console.aliyun.com/cn-beijing/subscription/coding-plan'],
  ['subscribe', 'Token Plan', 'https://bailian.console.aliyun.com/cn-beijing/subscription/overview'],
  ['recharge', '账户充值指南', 'https://help.aliyun.com/zh/user-center/support/recharge-faq/'],
]);
navigation('aliyun-intl', 'https://modelstudio.console.alibabacloud.com/', [
  ['keys', '创建 Key 指南', 'https://www.alibabacloud.com/help/en/model-studio/get-api-key'],
  ['subscribe', 'Coding Plan 开通指南', 'https://www.alibabacloud.com/help/zh/model-studio/coding-plan'],
  ['subscribe', 'Token Plan 管理', 'https://modelstudio.console.alibabacloud.com/subscription/overview'],
  ['recharge', '付款方式指南', 'https://www.alibabacloud.com/help/en/user-center/instruction-of-payment-management/'],
]);
navigation('volcano', 'https://console.volcengine.com/ark', [
  ['keys', '创建 Key 指南', DOCS.volcano],
  ['subscribe', 'Coding Plan 指南', 'https://docs.volcengine.com/docs/ark/coding-plan-personal-ai-claude-code?lang=zh'],
  ['recharge', '账户充值指南', 'https://docs.volcengine.com/docs/BillingCenter/Topup?lang=en'],
]);
navigation('byteplus', 'https://console.byteplus.com/ark', [
  ['keys', '创建 Key 指南', DOCS.byteplus],
  ['subscribe', 'Coding Plan 指南', 'https://docs.byteplus.com/en/docs/modelark/coding-plan-enterprise-ai-claude-code'],
]);
navigation('mimo', 'https://platform.xiaomimimo.com/', [
  ['keys', '创建 API Key', 'https://platform.xiaomimimo.com/#/console/api-keys'],
  ['subscribe', 'Token Plan 管理', 'https://platform.xiaomimimo.com/#/console/plan-manage'],
]);
for (const [key, domain] of [['step-cn', 'stepfun.com'], ['step-intl', 'stepfun.ai']]) {
  navigation(key, `https://platform.${domain}/`, [
    ['keys', '创建 API Key', `https://platform.${domain}/interface-key`],
    ['subscribe', 'Step Plan 开通指南', DOCS[key]],
    ...(key === 'step-cn' ? [['recharge', '企业充值指南', 'https://platform.stepfun.com/docs/zh/guides/organization/recharge']] : []),
  ]);
}
navigation('tencent-cn', 'https://console.cloud.tencent.com/', [
  ['keys', '创建按量 API Key', 'https://console.cloud.tencent.com/tokenhub/apikey'],
  ['subscribe', '订阅接入指南', 'https://cloud.tencent.com/document/product/1823/130070'],
  ['recharge', '账户充值指南', 'https://cloud.tencent.com/document/api/555/7425'],
]);
navigation('tencent-intl', 'https://console.tencentcloud.com/', [
  ['keys', '创建按量 API Key', 'https://console.tencentcloud.com/tokenhub/apikey'],
  ['subscribe', '订阅接入指南', 'https://intl.cloud.tencent.com/zh/document/product/1300/81496'],
  ['recharge', '账户充值指南', 'https://intl.cloud.tencent.com/zh/document/product/555/11319'],
]);
navigation('silicon-cn', 'https://cloud.siliconflow.cn/', [
  ['keys', '创建 Key 指南', 'https://api-docs.siliconflow.cn/docs/userguide/quickstart'],
  ['recharge', '账户充值指南', 'https://api-docs.siliconflow.cn/docs/userguide/faqs/misc_finance'],
]);
navigation('silicon-intl', 'https://cloud.siliconflow.com/', [['keys', '创建 API Key', 'https://cloud.siliconflow.com/account/ak']]);
navigation('openrouter', 'https://openrouter.ai/', [
  ['keys', '创建 API Key', 'https://openrouter.ai/settings/keys'],
  ['recharge', '充值额度', 'https://openrouter.ai/settings/credits', 'https://openrouter.ai/support/'],
  ['usage', '用量记录', 'https://openrouter.ai/activity', 'https://openrouter.ai/blog/announcements/smarter-charts-inline-svgs-and-live-usage-accounting/'],
]);
navigation('agnes', 'https://platform.agnes-ai.com/', [['subscribe', '开通 Token Plan', 'https://platform.agnes-ai.com/subscribe/subscription']]);

const presets = [];
const aliases = new Map();
function add(id, vendorId, vendorName, name, region, plan, baseUrl, model, quotaAdapter, navKey, options = {}) {
  const { aliases: legacy = [], anthropicAuth = 'auth-token', note = '', ...rest } = options;
  const p = { id, vendorId, vendorName, name, region, plan, protocol: 'anthropic', baseUrl,
    quotaAdapter, anthropicAuth, models: (Array.isArray(model) ? model : model ? [model] : []).map(id => ({ id, kind: 'chat', enabled: true })),
    note, ...NAV[navKey], ...rest };
  presets.push(p);
  aliases.set(id, [baseUrl, ...legacy]);
}
// Per-vendor CLI configuration sources are DOCS above. Each selected model is mapped
// to every Claude tier, avoiding the CLI silently falling back to an unrelated model.
add('zhipu-cn', 'zhipu', '智谱 / Z.ai', '智谱 Coding Plan', 'cn', 'subscription', 'https://open.bigmodel.cn/api/anthropic', 'glm-5.3-flash[1m]', 'zhipu-cn', 'zhipu');
add('zai-intl', 'zhipu', '智谱 / Z.ai', 'Z.ai Coding Plan', 'intl', 'subscription', 'https://api.z.ai/api/anthropic', 'glm-5.3-flash[1m]', 'zai-intl', 'zai');
add('deepseek', 'deepseek', 'DeepSeek', 'DeepSeek', 'global', 'payg', 'https://api.deepseek.com/anthropic', 'deepseek-flash[1m]', 'deepseek', 'deepseek', { aliases: ['https://api.deepseek.com', 'https://api.deepseek.com/v1'] });
for (const [region, domain] of [['cn', 'cn'], ['intl', 'ai']]) {
  add(`moonshot-${region}`, 'kimi', 'Kimi', 'Kimi 开放平台', region, 'payg', `https://api.moonshot.${domain}/anthropic`, 'kimi-k3[1m]', `moonshot-${region}`, `kimi-${region}`, { aliases: [`https://api.moonshot.${domain}`, `https://api.moonshot.${domain}/v1`] });
  add(`kimi-code-${region}`, 'kimi', 'Kimi', 'Kimi Code', region, 'subscription', `https://api.kimi.${region === 'cn' ? 'com' : 'ai'}/coding/`, 'k3.1-pro', 'unsupported', `kimi-code-${region}`, { anthropicAuth: 'api-key', note: 'Kimi Code 与开放平台、各地区的 Key 不互通；未确认 API Key 查询订阅额度的官方接口。' });
}
for (const [region, domain, old] of [['cn', 'minimax.cn', 'minimaxi.com'], ['intl', 'minimax.io', 'minimax.io']]) {
  for (const plan of ['subscription', 'payg']) {
    add(`minimax-${region}-${plan}`, 'minimax', 'MiniMax', plan === 'subscription' ? 'MiniMax M Plan' : 'MiniMax 开放平台', region, plan,
      `https://api.${domain}/anthropic`, 'MiniMax-M3.1-Flash[1m]', plan === 'subscription' ? `minimax-${region}` : `minimax-balance-${region}`, plan === 'subscription' ? `minimax-${region}` : `minimax-${region}-payg`,
      { aliases: [...new Set([`https://api.${domain}/v1`, `https://api.${domain}`, `https://api.${old}/anthropic`, `https://api.${old}/v1`, `https://api.${old}`])], anthropicAuth: plan === 'subscription' ? 'auth-token' : 'api-key', note: '订阅 Key 与标准按量 API Key 用途不同；请明确选择计费方式。' });
  }
}
// Region/base evidence: https://help.aliyun.com/zh/model-studio/base-url
for (const [id, name, region, host] of [
  ['cn', '中国内地', 'cn', 'dashscope.aliyuncs.com'], ['sg', '新加坡', 'intl', 'dashscope-intl.aliyuncs.com'],
  ['us', '美国', 'intl', 'dashscope-us.aliyuncs.com'], ['hk', '中国香港', 'cn', 'cn-hongkong.dashscope.aliyuncs.com'],
]) add(`aliyun-${id}`, 'aliyun', '阿里云百炼', `百炼按量 · ${name}`, region, 'payg', `https://${host}/apps/anthropic`, 'qwen3.7-max', `aliyun-${region}`, `aliyun-${region}`, { aliases: [`https://${host}/compatible-mode/v1`] });
add('aliyun-coding-cn', 'aliyun', '阿里云百炼', '百炼 Coding Plan', 'cn', 'subscription', 'https://coding.dashscope.aliyuncs.com/apps/anthropic', 'qwen3.7-plus', 'unsupported', 'aliyun-cn', { aliases: ['https://coding.dashscope.aliyuncs.com/v1'] });
add('aliyun-token-cn', 'aliyun', '阿里云百炼', '百炼 Token Plan', 'cn', 'subscription', 'https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic', 'auto', 'unsupported', 'aliyun-cn');
// International source (not the English translation of the China-site docs):
// https://www.alibabacloud.com/help/en/model-studio/claude-code
add('aliyun-coding-intl', 'aliyun', '阿里云百炼', '百炼国际 Coding Plan', 'intl', 'subscription', 'https://coding-intl.dashscope.aliyuncs.com/apps/anthropic', 'qwen3.7-plus', 'unsupported', 'aliyun-intl', { aliases: ['https://coding-intl.dashscope.aliyuncs.com/v1'] });
add('aliyun-token-intl', 'aliyun', '阿里云百炼', '百炼国际 Token Plan', 'intl', 'subscription', 'https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic', 'auto', 'unsupported', 'aliyun-intl');
for (const [id, name, region, host, nav] of [
  ['volcengine', '豆包 · 火山方舟', 'cn', 'ark.cn-beijing.volces.com', 'volcano'],
  ['byteplus', '豆包 · BytePlus', 'intl', 'ark.ap-southeast.bytepluses.com', 'byteplus'],
]) {
  add(`${id}-${region}`, id, name, `${name}按量`, region, 'payg', `https://${host}/api/compatible`, [], id === 'volcengine' ? 'volcengine-cn' : 'unsupported', nav,
    { aliases: [`https://${host}/api/v3`], note: '请添加本账号有权限调用的模型 ID 或推理接入点 ID。' });
  add(`${id}-coding`, id, name, `${name} Coding Plan`, region, 'subscription', `https://${host}/api/coding`, 'ark-code-latest', 'unsupported', nav, { aliases: [`https://${host}/api/coding/v3`] });
}
for (const plan of ['payg', 'subscription']) add(`agnes-${plan}`, 'agnes', 'Agnes AI', plan === 'payg' ? 'Agnes API' : 'Agnes Token Plan', 'intl', plan, 'https://apihub.agnes-ai.com', ['agnes-3.0-flash', 'agnes-2.5-pro'], 'unsupported', 'agnes', { anthropicAuth: 'api-key', aliases: ['https://apihub.agnes-ai.com/v1'], note: '仅列入官方明确支持 Anthropic Messages 的模型。' });
add('mimo-payg', 'mimo', '小米 MiMo', 'MiMo 开放平台', 'global', 'payg', 'https://api.xiaomimimo.com/anthropic', 'mimo-v2.6-pro', 'unsupported', 'mimo', { aliases: ['https://api.xiaomimimo.com/v1'] });
// https://mimo.mi.com/docs/tokenplan/subscription explicitly lists CN / SGP / AMS clusters.
for (const [cluster, region, label] of [['cn', 'cn', '中国'], ['sgp', 'intl', '新加坡'], ['ams', 'intl', '欧洲']]) {
  add(`mimo-plan-${cluster}`, 'mimo', '小米 MiMo', `MiMo Token Plan · ${label}`, region, 'subscription', `https://token-plan-${cluster}.xiaomimimo.com/anthropic`, 'mimo-v2.6-pro', 'unsupported', 'mimo');
}
for (const [region, domain] of [['cn', 'com'], ['intl', 'ai']]) {
  for (const plan of ['payg', 'subscription']) add(`step-${region}-${plan}`, 'step', '阶跃星辰', plan === 'payg' ? 'Step 开放平台' : 'Step Plan', region, plan,
    `https://api.stepfun.${domain}${plan === 'subscription' ? '/step_plan' : ''}`, 'step-5-preview', 'unsupported', `step-${region}`, { aliases: [`https://api.stepfun.${domain}${plan === 'subscription' ? '/step_plan' : ''}/v1`] });
}
// Tencent account sites are distinct from deployment locations. CN accounts may
// select Singapore; never infer billing credentials from the string "intl" alone.
// https://cloud.tencent.com/document/product/1823/130659
// https://intl.cloud.tencent.com/zh/document/product/1300/81496
add('tencent-cn', 'tencent', '腾讯云 TokenHub', 'TokenHub 中国站按量', 'cn', 'payg', 'https://tokenhub.tencentmaas.com', 'hy3', 'tencent-cn', 'tencent-cn', { aliases: ['https://tokenhub.tencentmaas.com/v1'] });
add('tencent-intl', 'tencent', '腾讯云 TokenHub', 'TokenHub 国际站按量', 'intl', 'payg', 'https://tokenhub-intl.tencentcloudmaas.com', 'deepseek-v4-pro', 'tencent-intl', 'tencent-intl', { aliases: ['https://tokenhub-intl.tencentcloudmaas.com/v1'] });
for (const [id, region, host, label] of [
  ['cn-gz', 'cn', 'tokenhub.tencentmaas.com', '中国站 · 广州'], ['cn-sg', 'cn', 'tokenhub-intl.tencentmaas.com', '中国站 · 新加坡（企业）'],
  ['intl-gz', 'intl', 'tokenhub.tencentcloudmaas.com', '国际站 · 广州（企业）'], ['intl-sg', 'intl', 'tokenhub-intl.tencentcloudmaas.com', '国际站 · 新加坡（企业）'],
]) add(`tencent-plan-${id}`, 'tencent', '腾讯云 TokenHub', `TokenHub 订阅 · ${label}`, region, 'subscription', `https://${host}/plan/anthropic`, 'kimi-k2.7-code', 'unsupported', `tencent-${region}`);
add('siliconflow-cn', 'siliconflow', '硅基流动', '硅基流动中国站', 'cn', 'payg', 'https://api.siliconflow.cn', 'deepseek-ai/DeepSeek-V4-Flash', 'unsupported', 'silicon-cn', { aliases: ['https://api.siliconflow.cn/v1'], note: '当前中国站官方文档未提供可用的余额查询接口。' });
add('siliconflow-intl', 'siliconflow', '硅基流动', 'SiliconFlow 国际站', 'intl', 'payg', 'https://api.siliconflow.com', 'deepseek-ai/DeepSeek-V3.2', 'siliconflow-intl', 'silicon-intl', { aliases: ['https://api.siliconflow.com/v1'], anthropicAuth: 'api-key', note: '官方余额接口未返回币种。' });
add('openrouter', 'openrouter', 'OpenRouter', 'OpenRouter', 'intl', 'payg', 'https://openrouter.ai/api', '~anthropic/claude-sonnet-latest', 'openrouter', 'openrouter', { aliases: ['https://openrouter.ai/api/v1'], note: '普通 Key 查询此 Key 预算；可选管理 Key 查询账户余额。' });
// 20.3：本地模型预设（OpenAI 协议）。本机或局域网地址可以不填密钥；
// 公网地址用 http 会被拒绝（密钥明文传输），用 https 仍可添加。
add('ollama-local', 'local', '本地模型', '本地 Ollama', 'global', 'payg', 'http://127.0.0.1:11434/v1', '', 'unsupported', '', { protocol: 'openai', note: '本机 Ollama 服务，无需密钥。测试连接会额外检查是否支持工具调用。' });
add('lmstudio-local', 'local', '本地模型', 'LM Studio', 'global', 'payg', 'http://127.0.0.1:1234/v1', '', 'unsupported', '', { protocol: 'openai', note: '本机 LM Studio 服务，无需密钥。' });
add('openai-compat-local', 'local', '本地模型', '其他 OpenAI 兼容（vLLM、llama.cpp、Jan 等）', 'global', 'payg', 'http://127.0.0.1:8080/v1', '', 'unsupported', '', { protocol: 'openai', note: '本机或局域网服务，无需密钥；自己填地址。' });

function freezeDeep(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object' && !Object.isFrozen(child)) freezeDeep(child);
  return Object.freeze(value);
}
const PROVIDER_PRESETS = freezeDeep(presets);
function getProviderPresets() { return structuredClone(PROVIDER_PRESETS); }
function safeHttps(value) {
  if (typeof value !== 'string') return '';
  try { const u = new URL(value); return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''; } catch { return ''; }
}
function endpoint(value) {
  const safe = safeHttps(value);
  if (!safe) return '';
  const u = new URL(safe);
  if (u.port || u.search || u.hash) return '';
  return u.origin + u.pathname.replace(/\/+$/, '');
}
function resolveProvider(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const base = endpoint(p.baseUrl);
  let matches = base ? PROVIDER_PRESETS.filter(pr => aliases.get(pr.id).some(url => endpoint(url) === base)
    || endpoint(pr.baseUrl) + '/v1' === base) : [];
  if (!matches.length && base) {
    // Dedicated workspace domains, explicitly documented by Alibaba Cloud.
    // Only a single workspace label and the three documented regions qualify.
    const u = new URL(base);
    const workspace = u.hostname.match(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.(cn-beijing|ap-southeast-1|us-east-1)\.maas\.aliyuncs\.com$/);
    if (workspace && workspace[1] !== 'token-plan' && ['/apps/anthropic', '/compatible-mode/v1'].includes(u.pathname)) {
      const id = { 'cn-beijing': 'aliyun-cn', 'ap-southeast-1': 'aliyun-sg', 'us-east-1': 'aliyun-us' }[workspace[2]];
      matches = [PROVIDER_PRESETS.find(pr => pr.id === id)];
    }
  }
  if (p.plan === 'payg' || p.plan === 'subscription') matches = matches.filter(pr => pr.plan === p.plan);
  const explicit = matches.find(pr => pr.id === p.presetId || pr.id === p.id);
  const ambiguous = !explicit && new Set(matches.map(pr => pr.plan)).size > 1;
  const found = explicit || matches[0];
  const ambiguousAdapter = ambiguous && new Set(matches.map(pr => pr.quotaAdapter)).size > 1;
  const automatic = ambiguousAdapter ? 'unsupported' : found?.quotaAdapter || 'unsupported';
  const quotaAdapter = p.quotaAdapter && p.quotaAdapter !== 'auto'
    ? (QUOTA_ADAPTER_IDS.includes(p.quotaAdapter) ? p.quotaAdapter : 'unsupported') : automatic;
  const region = ['cn', 'intl', 'global'].includes(p.region) ? p.region : found?.region || 'global';
  const plan = ['subscription', 'payg'].includes(p.plan) ? p.plan : ambiguous ? null : found?.plan || null;
  const name = typeof p.name === 'string' && p.name ? p.name : found?.name || '自定义服务商';
  const id = typeof p.id === 'string' ? p.id : '';
  return {
    id, providerId: id, presetId: ambiguous ? '' : found?.id || '', vendorId: found?.vendorId || 'custom', vendorName: found?.vendorName || name,
    name, title: `${name} · ${{cn:'国内',intl:'国际',global:'通用'}[region]} · ${plan === 'subscription' ? '订阅' : plan === 'payg' ? '按量' : '计费方式未确认'}`,
    region, plan, protocol: typeof p.protocol === 'string' ? p.protocol : found?.protocol || 'openai',
    protocolLabel: require('../renderer/provider-usable').protocolLabel(p.protocol || found?.protocol),
    baseUrl: typeof p.baseUrl === 'string' ? p.baseUrl : '', quotaAdapter,
    consoleUrl: Object.hasOwn(p, 'consoleUrl') ? safeHttps(p.consoleUrl) : found?.consoleUrl || '',
    anthropicAuth: ['auth-token', 'api-key'].includes(p.anthropicAuth) ? p.anthropicAuth : found?.anthropicAuth || 'auth-token',
    note: found?.note || '', notice: ambiguousAdapter ? '请在服务商设置中选择订阅或按量付费' : (quotaAdapter === 'unsupported' ? '这家暂不支持查询' : found?.note || ''),
    navigationLinks: found ? structuredClone(found.navigationLinks) : [],
  };
}
function nativeClaudeEnv(provider, modelId) {
  const p = provider && typeof provider === 'object' ? provider : {};
  // B3：anthropic 直连同样不允许公网 http（密钥会明文传给 CLI 子进程环境）。
  const u = (() => { try { return new URL(p.baseUrl || ''); } catch { return null; } })();
  if (u && u.protocol === 'http:' && !isLocalBaseUrl(p.baseUrl)) throw new Error('公网地址必须用 https，否则密钥会明文传输');
  const meta = resolveProvider(p);
  const model = typeof modelId === 'string' ? modelId : '';
  const env = {
    ANTHROPIC_BASE_URL: meta.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, ''), ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_API_KEY: '',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    ANTHROPIC_MODEL: model, ANTHROPIC_DEFAULT_OPUS_MODEL: model,
    ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
    ANTHROPIC_SMALL_FAST_MODEL: model, CLAUDE_CODE_SUBAGENT_MODEL: model,
  };
  // This endpoint rejects tool_reference blocks when the CLI resumes a tool-using conversation.
  if (u?.hostname === 'open.bigmodel.cn' && /^\/api\/anthropic(?:\/|$)/.test(u.pathname)) env.ENABLE_TOOL_SEARCH = 'false';
  env[meta.anthropicAuth === 'api-key' ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN'] = typeof p.apiKey === 'string' ? p.apiKey : '';
  return env;
}

function isLocalBaseUrl(url) {
  try {
    const { isLocalAddress } = require('../renderer/provider-usable');
    return isLocalAddress(url);
  } catch { return false; }
}
module.exports = { PROVIDER_PRESETS, QUOTA_ADAPTER_IDS, getProviderPresets, resolveProvider, nativeClaudeEnv, testNativeProvider: (...args)=>require('./model-protocol').testConnection(...args) };
