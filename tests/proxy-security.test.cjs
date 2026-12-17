'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');
const { startProxy } = require('../src/helpers/proxy');

async function fixture(t) {
  let calls = 0;
  const upstream = http.createServer(async (req, res) => {
    for await (const c of req) { void c; }
    calls++;
    res.end(JSON.stringify({ choices: [{ message: { content: 'fixture response' }, finish_reason: 'stop' }] }));
  });
  upstream.listen(0, '127.0.0.1'); await once(upstream, 'listening');
  const proxy = await startProxy((id) => id === 'test' ? { name: 'Fixture', baseUrl: `http://127.0.0.1:${upstream.address().port}`, apiKey: 'fixture-only' } : null);
  t.after(async () => { await new Promise((r) => proxy.server.close(r)); await new Promise((r) => upstream.close(r)); });
  return { ...proxy, calls: () => calls, post: (url, body = { model: 'fixture', messages: [{ role: 'user', content: 'hi' }] }) => fetch(`http://127.0.0.1:${proxy.port}${url}`, { method: 'POST', body: JSON.stringify(body) }) };
}

test('A10 proxy rejects absent/wrong tokens before using provider credentials', async (t) => {
  const f = await fixture(t);
  for (const url of ['/p/test/v1/messages', '/p/wrong/test/v1/messages', '/p/wrong/test/v1/messages/count_tokens']) {
    const r = await f.post(url); await r.text();
    assert.equal(r.status, 401, url);
  }
  assert.equal(f.calls(), 0);
});

test('A10 valid token allows requests and tokens differ between instances', async (t) => {
  const a = await fixture(t), b = await fixture(t);
  assert.match(a.token || '', /^[a-f0-9]{64}$/);
  assert.notEqual(a.token, b.token);
  const r = await a.post(`/p/${a.token}/test/v1/messages`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).content[0].text, 'fixture response');
  assert.equal(a.calls(), 1);
});

test('A10 authenticated malformed input is rejected and the proxy remains usable', async (t) => {
  const f = await fixture(t);
  for (const [url, body] of [[`/p/${f.token}/%/v1/messages`, {}], [`/p/${f.token}/test/v1/messages`, null]]) {
    const response = await f.post(url, body); await response.text();
    assert.equal(response.status, 400);
  }
  assert.equal(f.calls(), 0);
  const valid = await f.post(`/p/${f.token}/test/v1/messages`); await valid.text();
  assert.equal(valid.status, 200);
});
