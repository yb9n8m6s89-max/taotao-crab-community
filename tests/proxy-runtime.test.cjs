'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { startProxy } = require('../src/helpers/proxy');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fixture(t, handler, options = {}) {
  let requests = 0;
  const upstream = http.createServer(async (req, res) => { for await (const c of req) { void c; } requests++; handler(req, res); });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const proxy = await startProxy((id) => id === 'fixture' ? { baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'fixture-only' } : null, options);
  t.after(async () => {
    proxy.server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise((r) => proxy.server.close(r)), new Promise((r) => upstream.close(r))]);
  });
  const url = `http://127.0.0.1:${proxy.port}/p/${proxy.token}/fixture/v1/messages`;
  return { url, requests: () => requests, post: (body, extra = {}) => fetch(url, { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(1500), ...extra }) };
}

const body = { model: 'fixture', messages: [{ role: 'user', content: 'hi' }] };
const success = (_req, res) => res.end(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));

test('llama.cpp context overflow reaches CLI recovery without echoing upstream text', async (t) => {
  const f = await fixture(t, (_req, res) => {
    res.writeHead(400);
    res.end(JSON.stringify({ error: { type: 'exceed_context_size_error', n_prompt_tokens: 278654, n_ctx: 262144, message: 'private upstream detail' } }));
  });
  const response = await f.post(body);
  assert.equal(response.status, 400);
  assert.deepEqual((await response.json()).error, {
    type: 'invalid_request_error', message: 'prompt is too long: 278654 tokens > 262144 maximum',
  });
  assert.equal(f.requests(), 1);
});

test('B14 oversized request bodies are rejected before an upstream request', async (t) => {
  const f = await fixture(t, success, { maxBodyBytes: 128 });
  const response = await f.post({ ...body, padding: 'x'.repeat(256) }); await response.text();
  assert.equal(response.status, 413);
  assert.equal(f.requests(), 0);
  const valid = await f.post(body); await valid.text(); assert.equal(valid.status, 200);
});

function partialPost(t, url, chunks) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: 'POST' }, (res) => {
      let data = ''; res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, data }));
    });
    req.on('error', reject);
    t.after(() => req.destroy());
    for (const chunk of chunks) req.write(chunk);
  });
}

test('B14 chunked uploads are bounded without relying on Content-Length', async (t) => {
  const f = await fixture(t, success, { maxBodyBytes: 128 });
  const response = await partialPost(t, f.url, ['{"padding":"', 'x'.repeat(256)]);
  assert.equal(response.status, 413);
  assert.equal(f.requests(), 0);
});

test('B14 an unfinished request body is timed out without forwarding', async (t) => {
  const f = await fixture(t, success, { requestTimeoutMs: 80 });
  const response = await partialPost(t, f.url, ['{"padding":"']);
  assert.equal(response.status, 408);
  assert.equal(f.requests(), 0);
});

test('B14 cancellation during an upload leaves the proxy usable', async (t) => {
  const f = await fixture(t, success);
  const req = http.request(f.url, { method: 'POST' });
  req.on('error', () => {});
  req.write('{"padding":"');
  await sleep(25);
  req.destroy();
  await sleep(25);
  const response = await f.post(body); await response.text();
  assert.equal(response.status, 200);
  assert.equal(f.requests(), 1);
});

test('B14 upstream timeout returns an error and closes the upstream connection', async (t) => {
  let closed = false;
  const f = await fixture(t, (_req, res) => { res.on('close', () => { closed = true; }); }, { upstreamTimeoutMs: 80 });
  const response = await f.post(body); await response.text();
  assert.equal(response.status, 504);
  for (let i = 0; i < 30 && !closed; i++) await sleep(10);
  assert.equal(closed, true);
});

test('B14 client cancellation aborts an ongoing upstream response', async (t) => {
  let closed = false;
  const f = await fixture(t, (_req, res) => { res.on('close', () => { closed = true; }); res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n'); }, { upstreamTimeoutMs: 5000 });
  const abort = new AbortController();
  const response = await f.post({ ...body, stream: true }, { signal: abort.signal });
  const reader = response.body.getReader(); await reader.read(); abort.abort();
  try { await reader.read(); } catch {}
  for (let i = 0; i < 40 && !closed; i++) await sleep(10);
  assert.equal(closed, true);
});

test('B14 timeout after streamed headers ends with a stream error, not success', async (t) => {
  const f = await fixture(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: {"choices":[{"delta":{"content":"hi"}}]}\n\n');
  }, { upstreamTimeoutMs: 80 });
  const response = await f.post({ ...body, stream: true });
  const text = await response.text();
  assert.match(text, /event: error/);
  assert.match(text, /upstream timeout/);
  assert.doesNotMatch(text, /event: message_stop/);
});

test('B15 interleaved parallel tool deltas never target a stopped block', async (t) => {
  const events = [
    { choices: [{ delta: { content: 'working' } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_0', function: { name: 'read', arguments: '{"path":' } }, { index: 1, id: 'call_1', function: { name: 'list', arguments: '{"dir":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a"}' } }, { index: 1, function: { arguments: '"b"}' } }] }, finish_reason: 'tool_calls' }] },
  ];
  const f = await fixture(t, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const text = events.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n';
    res.write(text.slice(0, 63)); res.end(text.slice(63));
  });
  const response = await f.post({ ...body, stream: true });
  assert.equal(response.status, 200);
  const stream = (await response.text()).split('\n').filter((line) => line.startsWith('data: ')).map((line) => JSON.parse(line.slice(6)));
  const open = new Set(), stopped = new Set(), tools = new Map();
  for (const event of stream) {
    if (event.type === 'content_block_start') { open.add(event.index); if (event.content_block.type === 'tool_use') tools.set(event.index, { name: event.content_block.name, args: '' }); }
    if (event.type === 'content_block_stop') { assert.ok(open.delete(event.index)); stopped.add(event.index); }
    if (event.type === 'content_block_delta') {
      assert.ok(open.has(event.index) && !stopped.has(event.index), 'delta after block stopped');
      if (event.delta.type === 'input_json_delta') tools.get(event.index).args += event.delta.partial_json;
    }
  }
  assert.equal(open.size, 0);
  assert.deepEqual([...tools.values()], [{ name: 'read', args: '{"path":"a"}' }, { name: 'list', args: '{"dir":"b"}' }]);
  assert.equal(stream.at(-2).delta.stop_reason, 'tool_use');
});

test('forwarding remains open while an upstream stream makes progress past the idle deadline',async t=>{
  const f=await fixture(t,(_req,res)=>{
    res.writeHead(200,{'content-type':'text/event-stream'});
    let chunks=0;
    const beat=setInterval(()=>{
      res.write('data: {"choices":[{"delta":{"content":"x"}}]}\n\n');
      if(++chunks===9){clearInterval(beat);res.end('data: [DONE]\n\n');}
    },35);
    res.on('close',()=>clearInterval(beat));
  },{upstreamTimeoutMs:200});
  const response=await f.post({...body,stream:true});
  const stream=await response.text();
  assert.match(stream,/event: message_stop/);
  assert.doesNotMatch(stream,/event: error/);
});
