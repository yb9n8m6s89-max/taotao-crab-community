'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PROVIDER_PRESETS, getProviderPresets, resolveProvider, nativeClaudeEnv } = require('../src/helpers/providers');

test('presets have complete public metadata and verified HTTPS navigation', () => {
  assert.ok(PROVIDER_PRESETS.length >= 30);
  const ids = new Set();
  for (const p of PROVIDER_PRESETS) {
    assert.ok(!ids.has(p.id), p.id); ids.add(p.id);
    // 20.3：本地模型预设（OpenAI 协议、http 只允许本机/局域网、没有控制台链接）。
    if (p.vendorId === 'local') {
      assert.equal(p.protocol, 'openai');
      assert.ok(/^http:\/\/(?:127\.|localhost|::1|10\.|172\.(?:1[6-9]|2\d|3[01])\.|192\.168\.)/.test(p.baseUrl), p.baseUrl);
      assert.ok(!p.navigationLinks);
      // 本地 http 地址不参与 https 端点匹配（添加走「添加这家」表单，不走 resolveProvider）。
      assert.equal(resolveProvider(p).presetId, '');
      continue;
    }
    assert.equal(p.protocol, 'anthropic');
    assert.ok(['cn', 'intl', 'global'].includes(p.region));
    assert.ok(['subscription', 'payg'].includes(p.plan));
    assert.ok(p.vendorId && p.vendorName && p.name && p.baseUrl);
    assert.ok(Array.isArray(p.models) && p.models.every(m => m.kind === 'chat' && m.id));
    assert.ok(p.navigationLinks.length >= 2);
    for (const link of p.navigationLinks) {
      assert.ok(['register','subscribe','recharge','keys','usage','docs'].includes(link.kind));
      assert.equal(new URL(link.url).protocol, 'https:');
      assert.equal(new URL(link.source).protocol, 'https:');
      assert.doesNotMatch(link.url, /invite|referral|utm_|promotion/i);
    }
    assert.equal(resolveProvider(p).presetId, p.id);
  }
});
test('public copies cannot mutate later preset callers', () => {
  const first = getProviderPresets(); first[0].name = 'changed'; first[0].models[0].id = 'changed';
  assert.notEqual(getProviderPresets()[0].name, 'changed');
  assert.notEqual(getProviderPresets()[0].models[0].id, 'changed');
});
test('existing configuration is identified without rewriting protocol, base or secrets', () => {
  const p = {id:'my-kimi',name:'家里的 Kimi',protocol:'openai',baseUrl:'https://api.moonshot.cn/v1/',apiKey:'secret',quotaApiKey:'other',balanceAuth:{secretAccessKey:'secret'}};
  const m = resolveProvider(p);
  assert.equal(m.providerId,'my-kimi'); assert.equal(m.name,p.name);
  assert.equal(m.protocol,'openai'); assert.equal(m.baseUrl,p.baseUrl);
  assert.equal(m.quotaAdapter,'moonshot-cn');
  assert.doesNotMatch(JSON.stringify(m),/secret|quotaApiKey|balanceAuth/);
});
test('unknown, spoofed and malformed endpoints cannot gain an automatic adapter', () => {
  for (const baseUrl of ['https://api.deepseek.com.evil.test/anthropic','https://evil.test/api.deepseek.com','https://api.deepseek.com/unknown','https://user:pass@api.deepseek.com/anthropic','http://api.deepseek.com/anthropic','https://api.deepseek.com:444/anthropic','https://api.deepseek.com/anthropic?key=hidden','invalid']) {
    assert.equal(resolveProvider({baseUrl}).quotaAdapter,'unsupported',baseUrl);
  }
  assert.equal(resolveProvider(null).quotaAdapter,'unsupported');
});
test('manual selection is explicit and console URLs require credential-free HTTPS', () => {
  assert.equal(resolveProvider({baseUrl:'https://custom.test/',quotaAdapter:'deepseek'}).quotaAdapter,'deepseek');
  assert.equal(resolveProvider({quotaAdapter:'not-real'}).quotaAdapter,'unsupported');
  for (const consoleUrl of ['javascript:alert(1)','http://example.test','https://u:p@example.test/']) {
    assert.equal(resolveProvider({consoleUrl}).consoleUrl,'');
  }
});
test('subscription and payg billing are kept distinct', () => {
  assert.equal(resolveProvider({baseUrl:'https://api.minimaxi.com/anthropic',plan:'payg'}).quotaAdapter,'minimax-balance-cn');
  assert.equal(resolveProvider({baseUrl:'https://api.minimaxi.com/anthropic',plan:'subscription'}).quotaAdapter,'minimax-cn');
  assert.equal(resolveProvider({baseUrl:'https://coding.dashscope.aliyuncs.com/apps/anthropic'}).quotaAdapter,'unsupported');
  assert.equal(resolveProvider({baseUrl:'https://ark.cn-beijing.volces.com/api/coding'}).quotaAdapter,'unsupported');
  assert.equal(resolveProvider({baseUrl:'https://api.kimi.com/coding/'}).quotaAdapter,'unsupported');
});
test('legacy endpoints shared by multiple billing plans never invent a plan', () => {
  const mini=resolveProvider({id:'old-minimax',baseUrl:'https://api.minimaxi.com/anthropic'});
  assert.equal(mini.plan,null); assert.equal(mini.quotaAdapter,'unsupported');
  assert.match(mini.title,/计费方式未确认/); assert.match(mini.notice,/选择订阅或按量/);
  const agnes=resolveProvider({id:'old-agnes',baseUrl:'https://apihub.agnes-ai.com/v1',protocol:'openai'});
  assert.equal(agnes.plan,null); assert.equal(agnes.protocol,'openai');
  assert.match(agnes.title,/计费方式未确认/);
  assert.equal(resolveProvider({id:'minimax-cn-payg',baseUrl:'https://api.minimax.cn/anthropic'}).plan,'payg');
});
test('Tencent account sites and deployment regions do not share credentials', () => {
  assert.equal(resolveProvider({baseUrl:'https://tokenhub.tencentmaas.com'}).quotaAdapter,'tencent-cn');
  assert.equal(resolveProvider({baseUrl:'https://tokenhub-intl.tencentcloudmaas.com'}).quotaAdapter,'tencent-intl');
  assert.equal(resolveProvider({baseUrl:'https://tokenhub-intl.tencentmaas.com/plan/anthropic'}).region,'cn');
  assert.equal(resolveProvider({baseUrl:'https://tokenhub.tencentcloudmaas.com/plan/anthropic'}).region,'intl');
});
test('native Claude authentication clears the mutually exclusive variable and maps every tier', () => {
  for (const [baseUrl,auth] of [['https://api.kimi.com/coding/','ANTHROPIC_API_KEY'],['https://apihub.agnes-ai.com','ANTHROPIC_API_KEY'],['https://api.siliconflow.com','ANTHROPIC_API_KEY'],['https://api.deepseek.com/anthropic','ANTHROPIC_AUTH_TOKEN']]) {
    const env=nativeClaudeEnv({baseUrl,apiKey:'fixture-key'},'selected-model');
    assert.equal(env[auth],'fixture-key');
    assert.equal(env[auth==='ANTHROPIC_API_KEY'?'ANTHROPIC_AUTH_TOKEN':'ANTHROPIC_API_KEY'],'');
    assert.equal(env.ANTHROPIC_BASE_URL,baseUrl.replace(/\/+$/, ''));
    for(const key of ['ANTHROPIC_MODEL','ANTHROPIC_DEFAULT_OPUS_MODEL','ANTHROPIC_DEFAULT_SONNET_MODEL','ANTHROPIC_DEFAULT_HAIKU_MODEL','ANTHROPIC_SMALL_FAST_MODEL','CLAUDE_CODE_SUBAGENT_MODEL']) assert.equal(env[key],'selected-model');
  }
});
test('Zhipu native sessions advertise tools directly to avoid unsupported history references', () => {
  assert.equal(nativeClaudeEnv({baseUrl:'https://open.bigmodel.cn/api/anthropic'},'glm-5.3').ENABLE_TOOL_SEARCH,'false');
  assert.equal(nativeClaudeEnv({baseUrl:'https://custom.test/anthropic'},'other').ENABLE_TOOL_SEARCH,undefined);
});
test('native Claude preserves legacy base normalization and disables optional traffic', () => {
  const env = nativeClaudeEnv({baseUrl:'https://custom.test/anthropic/v1/',apiKey:'key'},'model');
  assert.equal(env.ANTHROPIC_BASE_URL,'https://custom.test/anthropic');
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1');
  assert.equal(resolveProvider({baseUrl:'https://custom.test/anthropic/v1/'}).baseUrl,'https://custom.test/anthropic/v1/');
  const kimi=nativeClaudeEnv({baseUrl:'https://api.kimi.com/coding/v1/',apiKey:'fixture'},'k3.1-pro');
  assert.equal(kimi.ANTHROPIC_API_KEY,'fixture');
  assert.equal(kimi.ANTHROPIC_AUTH_TOKEN,'');
});
test('international Aliyun plans and dedicated workspace domains remain distinct', () => {
  for (const baseUrl of ['https://coding-intl.dashscope.aliyuncs.com/apps/anthropic','https://token-plan.ap-southeast-1.maas.aliyuncs.com/apps/anthropic']) {
    const meta=resolveProvider({baseUrl});
    assert.equal(meta.region,'intl'); assert.equal(meta.plan,'subscription'); assert.equal(meta.quotaAdapter,'unsupported');
  }
  for(const [region,adapter] of [['cn-beijing','aliyun-cn'],['ap-southeast-1','aliyun-intl'],['us-east-1','aliyun-intl']]) {
    assert.equal(resolveProvider({baseUrl:`https://workspace-123.${region}.maas.aliyuncs.com/apps/anthropic`}).quotaAdapter,adapter);
  }
  for(const baseUrl of ['https://a.b.cn-beijing.maas.aliyuncs.com/apps/anthropic','https://a.eu-west-1.maas.aliyuncs.com/apps/anthropic','https://a.cn-beijing.maas.aliyuncs.com/unknown','https://a.cn-beijing.maas.aliyuncs.com.evil.test/apps/anthropic']) assert.equal(resolveProvider({baseUrl}).quotaAdapter,'unsupported');
});
