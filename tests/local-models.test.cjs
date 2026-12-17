'use strict';
// 20.3 回归：本地模型（OpenAI 协议，本机/局域网可无密钥）。
//   - providerUsable：有密钥照旧；无密钥时只放行 localhost/127/8、::1、10/8、
//     172.16/12、192.168/16、*.local；公网地址仍必须有密钥
//   - httpAllowed：http 只允许本机/局域网；公网 http 拒绝（https 不受限）
//   - chat-client：无密钥不发 Authorization/x-api-key；本地模型带 <think> 的
//     回复（流式/非流式）都不会把思考正文给显示或朗读
//   - agnes / 智谱等原有带密钥行为不变（请求头一致）
const test = require('node:test');
const assert = require('node:assert/strict');
const { isLocalAddress, httpAllowed, providerUsable } = require('../src/renderer/provider-usable');
const { stripThink, createThinkFilter } = require('../src/helpers/think-filter');
const { chatCompletion } = require('../src/helpers/chat-client');

test('providerUsable：无密钥仅本机/局域网可用，有密钥照旧', () => {
  assert.equal(providerUsable({ enabled: true, apiKey: 'k', baseUrl: 'https://api.example.com/v1' }), true);
  for (const url of ['http://127.0.0.1:11434/v1', 'http://localhost:1234/v1', 'http://10.1.2.3:8000/v1',
    'http://172.16.0.9:8000/v1', 'http://192.168.1.5:8000/v1', 'http://mybox.local:8000/v1', 'http://[::1]:8000/v1']) {
    assert.equal(providerUsable({ enabled: true, apiKey: '', baseUrl: url }), true, url);
  }
  for (const url of ['http://api.example.com/v1', 'https://api.example.com/v1', 'http://8.8.8.8/v1', 'http://172.32.0.1/v1', 'http://192.169.1.1/v1']) {
    assert.equal(providerUsable({ enabled: true, apiKey: '', baseUrl: url }), false, url);
  }
  assert.equal(providerUsable({ enabled: false, apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' }), false);
});

test('httpAllowed：公网 http 拒绝，本机/局域网 http 与一切 https 放行', () => {
  assert.equal(httpAllowed('http://api.example.com/v1'), false);
  assert.equal(httpAllowed('https://api.example.com/v1'), true);
  assert.equal(httpAllowed('http://127.0.0.1:11434/v1'), true);
  assert.equal(httpAllowed('http://192.168.3.4:8000/v1'), true);
});

test('chat-client：无密钥不发鉴权头，agnes 带密钥行为不变', async () => {
  const bodies = [];
  const fetchImpl = async (url, init) => {
    bodies.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return new Response('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  };
  // 本地无密钥：没有 Authorization 头
  await chatCompletion({ provider: { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '' }, model: 'qwen3:8b', prompt: 'hi', onText: () => {}, fetchImpl });
  assert.equal('Authorization' in bodies[0].headers, false);
  // agnes 带密钥：Bearer 照旧
  await chatCompletion({ provider: { protocol: 'openai', baseUrl: 'https://apihub.agnes-ai.com/v1', apiKey: 'fixture-agnes' }, model: 'agnes-3.0-flash', prompt: 'hi', onText: () => {}, fetchImpl });
  assert.equal(bodies[1].headers.Authorization, 'Bearer fixture-agnes');
  // 公网 http：拒绝并给出明确提示
  await assert.rejects(chatCompletion({ provider: { protocol: 'openai', baseUrl: 'http://api.example.com/v1', apiKey: 'k' }, model: 'm', prompt: 'hi', fetchImpl }),
    /公网地址必须用 https/);
});

test('本地思考模型的 <think> 正文（流式与非流式）都不会外露', async () => {
  // 流式：<think> 跨块到达
  const seen = [];
  const chunks = ['<th', 'ink>思考前半', '后半</th', 'ink>可见答案'];
  const fetchImpl = async () => new Response(chunks.map((c) => `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`).join('') + 'data: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } });
  const result = await chatCompletion({ provider: { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' }, model: 'deepseek-r1', prompt: 'hi', onText: (d) => seen.push(d), fetchImpl });
  assert.equal(result.text, '可见答案');
  assert.doesNotMatch(seen.join(''), /思考/);
  // 非流式
  const fetchImpl2 = async () => new Response(JSON.stringify({ choices: [{ message: { content: '<think>内嵌思考</think>最终回答' } }] }), { headers: { 'content-type': 'application/json' } });
  const result2 = await chatCompletion({ provider: { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' }, model: 'qwen3', prompt: 'hi', fetchImpl: fetchImpl2 });
  assert.equal(result2.text, '最终回答');
});

test('stripThink / createThinkFilter 边界', () => {
  assert.deepEqual(stripThink('<think>思考</think>正文'), { visible: '正文', thinking: '思考' });
  assert.deepEqual(stripThink('纯文本'), { visible: '纯文本', thinking: '' });
  assert.equal(stripThink('<think>未闭合').visible, '');
  const f = createThinkFilter();
  let visible = '', thinking = '';
  for (const chunk of ['前文<think>', 'abc', '</think>后文']) { const p = f.feed(chunk); visible += p.visible; thinking += p.thinking; }
  const end = f.flush(); visible += end.visible;
  assert.equal(visible, '前文后文');
  assert.equal(thinking, 'abc');
  // 「a < b」这类普通文本不受影响
  const g = createThinkFilter();
  let v2 = '';
  for (const chunk of ['1 < 2', ' 且 3 > 2']) v2 += g.feed(chunk).visible;
  v2 += g.flush().visible;
  assert.equal(v2, '1 < 2 且 3 > 2');
});
