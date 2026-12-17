'use strict';
// G8 回归（A1 修订）：假 DeepSeek 严格模拟真实行为——思考模式下**任何**缺
// reasoning_content 的 assistant 消息都返回 400（真实 CLI 的第一条请求就带
// system + user + 不带 tool_calls 的 assistant + user）。代理必须：
//   - 响应方向：reasoning_content → thinking 块（流式含 signature_delta）
//   - 请求方向：CLI 回传 thinking 块时直接还原；缺的按 required 全部回填
//     （带 tool_calls 的按 tool_use id 缓存回填，其余空字符串）
//   - 400 自愈：观察到 400 后记住该要求并立即回填重试一次
//   - agnes 等无思考服务：从未观察到 reasoning_content 时请求/响应字节不变
// 真实 DeepSeek 冒烟由 Claude 验收执行，本文件只用本地假服务与假密钥。
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { startProxy, toOpenAI, fromOpenAI, createReasoningCache } = require('../src/helpers/proxy');

test('CLI environment messages remain system context when they follow the user', () => {
  for (const system of ['initial', '']) {
    const result = toOpenAI({ system, messages: [
      { role: 'user', content: 'question' },
      { role: 'system', content: [{ type: 'text', text: 'environment' }] },
      { role: 'system', content: 'date' },
    ] }, 'local');
    assert.deepEqual(result.messages, [
      { role: 'system', content: [system, 'environment', 'date'].filter(Boolean).join('\n\n') },
      { role: 'user', content: 'question' },
    ]);
  }
});

async function fixture(t, { strictDeepseek = true } = {}) {
  const seen = [];
  let handler = () => {};
  const upstream = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    seen.push(body);
    // 严格假 DeepSeek：任何缺 reasoning_content 的 assistant 消息都 400。
    if (strictDeepseek) {
      const missing = (body.messages || []).some((m) => m.role === 'assistant' && typeof m.reasoning_content !== 'string');
      if (missing) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'The `reasoning_content` in the thinking mode must be passed back to the API.' } }));
        return;
      }
    }
    handler(req, res, seen.length, body);
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const proxy = await startProxy((id) => id === 'deepseek' ? { name: '假DeepSeek', baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'test-key-not-real' } : id === 'agnes' ? { name: '假Agnes', baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'test-key-not-real' } : null);
  t.after(async () => {
    proxy.server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise((r) => proxy.server.close(r)), new Promise((r) => upstream.close(r))]);
  });
  const call = (provider, body) => fetch(`http://127.0.0.1:${proxy.port}/p/${proxy.token}/${provider}/v1/messages`,
    { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(3000) });
  return { seen, call, set handler(fn) { handler = fn; } };
}

const sse = (deltas) => Buffer.from(deltas.map((d) => `data: ${JSON.stringify(d)}\n\n`).join('') + 'data: [DONE]\n\n');
const toolRound = (toolId, { thinking = false } = {}) => ({
  model: 'deepseek-flash', max_tokens: 100,
  messages: [
    { role: 'user', content: '读一下 a.txt' },
    { role: 'assistant', content: [
      ...(thinking ? [{ type: 'thinking', thinking: '需要先读文件。', signature: 'sig-1' }] : []),
      { type: 'text', text: '' },
      { type: 'tool_use', id: toolId, name: 'Read', input: { file_path: 'a.txt' } },
    ] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, content: '文件内容' }] },
  ],
});

test('真实 CLI 第一条请求：缺 reasoning_content 的 400 触发自愈，回填后 200', async (t) => {
  const f = await fixture(t, {});
  f.handler = (_req, res) => res.end(sse([{ choices: [{ delta: { content: '你好' } }] }, { choices: [{ finish_reason: 'stop' }] }]));
  // 真实 CLI 的消息形状：user（环境信息）、assistant（不带 tool_calls）、user
  const res = await f.call('deepseek', { model: 'deepseek-flash', max_tokens: 100, stream: true, messages: [
    { role: 'user', content: '系统环境信息' },
    { role: 'assistant', content: [{ type: 'text', text: '我会遵守这些规则。' }] },
    { role: 'user', content: '你好' },
  ] });
  assert.equal(res.status, 200);
  await res.text();
  // 第一次尝试 400，重试的那次已把 assistant 补上空 reasoning_content
  assert.equal(f.seen.length, 2);
  for (const m of f.seen[1].messages) if (m.role === 'assistant') assert.equal(m.reasoning_content, '');
});

test('流式两轮带工具：响应转 thinking 块；下一轮 400 后按缓存回填 reasoning_content', async (t) => {
  const f = await fixture(t, {});
  f.handler = (req, res, n) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (n === 1) { // 第一轮（含重试也只会是 n===1：首轮无 assistant 不会 400）
      res.end(sse([
        { choices: [{ delta: { reasoning_content: '先想' } }] },
        { choices: [{ delta: { reasoning_content: '一下' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Read', arguments: '{"file_path' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '":"a.txt"}' } }] } }] },
        { choices: [{ finish_reason: 'tool_calls' }] },
      ]));
    } else {
      res.end(sse([{ choices: [{ delta: { content: '文件内容是 a' } }] }, { choices: [{ finish_reason: 'stop' }] }]));
    }
  };
  // 第一轮：纯 user 请求（无 assistant）→ 直接 200，响应带 thinking + tool_calls
  const first = await f.call('deepseek', { model: 'deepseek-flash', max_tokens: 100, stream: true, messages: [{ role: 'user', content: '读一下 a.txt' }] });
  const raw = await first.text();
  assert.match(raw, /"type":"thinking"/);
  assert.match(raw, /thinking_delta/);
  assert.match(raw, /signature_delta/);
  // 第二轮：CLI 不回传 thinking 块——第一轮响应带过 reasoning_content，代理已
  // 标记该服务要求回传，请求按 tool_use id 缓存直接回填，无需再吃 400。
  const second = await f.call('deepseek', { ...toolRound('call_1'), stream: true });
  assert.equal(second.status, 200);
  await second.text();
  assert.equal(f.seen.length, 2);
  const backfilled = f.seen[1].messages.find((m) => m.role === 'assistant' && m.tool_calls);
  assert.equal(backfilled.reasoning_content, '先想一下');
});

test('CLI 回传 thinking 块时直接还原成 reasoning_content，优先于缓存', () => {
  const cache = createReasoningCache();
  const out = toOpenAI({ messages: [{ role: 'assistant', content: [
    { type: 'thinking', thinking: 'CLI 回传的思考', signature: 's' },
    { type: 'tool_use', id: 'call_x', name: 'Read', input: {} }] }] }, 'm', { cache, reasoningRequired: true });
  const msg = out.messages.find((m) => m.role === 'assistant');
  assert.equal(msg.reasoning_content, 'CLI 回传的思考');
});

test('required 时所有 assistant 消息都补齐；无 required 时不注入；agnes 行为不变', () => {
  const cache = createReasoningCache();
  // required：无工具的普通 assistant 也补空串（A1：真实 CLI 第一条请求的形状）
  const plain = toOpenAI({ messages: [{ role: 'assistant', content: [{ type: 'text', text: '环境信息' }] }] }, 'm', { cache, reasoningRequired: true });
  assert.equal(plain.messages[0].reasoning_content, '');
  // required + 缓存命中：带 tool_calls 的回填缓存值
  cache.set('call_hit', '缓存里的思考');
  const hit = toOpenAI({ messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'call_hit', name: 'Read', input: {} }] }] }, 'm', { cache, reasoningRequired: true });
  assert.equal(hit.messages[0].reasoning_content, '缓存里的思考');
  // required + 未命中：空字符串
  const miss = toOpenAI({ messages: [{ role: 'assistant', content: [{ type: 'tool_use', id: 'call_missing', name: 'Read', input: {} }] }] }, 'm', { cache, reasoningRequired: true });
  assert.equal(miss.messages[0].reasoning_content, '');
  // 无 required：一律不注入（agnes 字节不变）
  const off = toOpenAI({ messages: [
    { role: 'assistant', content: [{ type: 'text', text: '环境信息' }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'call_a', name: 'Read', input: {} }] },
  ] }, 'm', { cache, reasoningRequired: false });
  assert.equal('reasoning_content' in off.messages[0], false);
  assert.equal('reasoning_content' in off.messages[1], false);
  // agnes 响应没有 reasoning_content → 无 thinking 块
  const plain2 = fromOpenAI({ choices: [{ message: { content: 'ok' } }] }, 'm', { cache });
  assert.deepEqual(plain2.content, [{ type: 'text', text: 'ok' }]);
});

test('非流式：reasoning_content 与 <think> 都转 thinking 块并按 tool_use id 记入缓存', async (t) => {
  const f = await fixture(t, { strictDeepseek: false });
  f.handler = (_req, res) => res.end(JSON.stringify({
    choices: [{ message: { role: 'assistant', reasoning_content: '非流式思考', content: '<think>正文里的思考</think>可见部分', tool_calls: [{ id: 'call_n', type: 'function', function: { name: 'Read', arguments: '{}' } }] }, finish_reason: 'tool_calls' }],
  }));
  const res = await f.call('deepseek', { model: 'deepseek-flash', max_tokens: 100, messages: [{ role: 'user', content: '读文件' }] });
  const data = await res.json();
  assert.deepEqual(data.content.map((b) => b.type), ['thinking', 'text', 'tool_use']);
  assert.equal(data.content[0].thinking, '非流式思考正文里的思考');
  assert.equal(data.content[1].text, '可见部分');
});

test('agnes 服务全程不注入思考字段（工具轮也一次成功）', async (t) => {
  const f = await fixture(t, { strictDeepseek: false });
  f.handler = (_req, res) => res.end(JSON.stringify({ choices: [{ message: { content: 'ok', tool_calls: [{ id: 'call_ag', type: 'function', function: { name: 'Read', arguments: '{}' } }] } }] }));
  const res = await f.call('agnes', toolRound('call_ag'));
  assert.equal(res.status, 200);
  await res.text();
  assert.equal(f.seen.length, 1);
  const msg = f.seen[0].messages.find((m) => m.role === 'assistant');
  assert.equal('reasoning_content' in msg, false);
});

test('缓存有界：超限淘汰最旧条目（LRU，8MiB 上限）', () => {
  const cache = createReasoningCache(1024);
  cache.set('a', 'x'.repeat(600));
  cache.set('b', 'y'.repeat(600)); // 超限：a 被淘汰
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('b'), 'y'.repeat(600));
  cache.get('b');
  cache.set('c', 'z'.repeat(600));
  assert.equal(cache.get('c'), 'z'.repeat(600));
});
