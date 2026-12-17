'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const {execFileSync} = require('node:child_process');
const {once} = require('node:events');

const host = 'login-window.crab.test';
const sampleIP = '203.0.113.42';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function createFixture(profile, mode) {
  const key = path.join(profile, 'key.pem');
  const cert = path.join(profile, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=' + host, '-keyout', key, '-out', cert], {stdio: 'ignore'});
  const requests = [];
  const accepted = [];
  const forwarded = new Set();
  const tunnels = new Set();
  const connects = [];
  const origin = https.createServer({key: fs.readFileSync(key), cert: fs.readFileSync(cert)}, async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({
      method: req.method, path: req.url, body, port: req.socket.remotePort,
      host: req.headers.host, credentials: Boolean(req.headers.cookie || req.headers.authorization),
    });
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/ip' && req.method === 'GET') {
      res.end(JSON.stringify({origin: sampleIP}));
    } else if (req.url === '/post' && req.method === 'POST') {
      const form = new URLSearchParams(body);
      res.end(JSON.stringify({origin: mode === 'mismatch' ? '203.0.113.99' : sampleIP, form: {sample: form.getAll('sample')}}));
    } else {
      res.writeHead(404).end('{}');
    }
  });
  origin.on('connection', socket => accepted.push(socket.remotePort));
  const originPort = await listen(origin);
  const proxy = http.createServer((_req, res) => res.writeHead(403).end());
  proxy.on('connect', (req, browser, head) => {
    connects.push(req.url);
    if (req.url !== host + ':443') return browser.destroy();
    const upstream = net.connect(originPort, '127.0.0.1', () => {
      forwarded.add(upstream.localPort);
      browser.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      browser.pipe(upstream).pipe(browser);
    });
    for (const socket of [browser, upstream]) {
      tunnels.add(socket);
      socket.on('error', () => socket.destroy());
      socket.once('close', () => { tunnels.delete(socket); browser.destroy(); upstream.destroy(); });
    }
  });
  const proxyPort = await listen(proxy);
  async function disconnect() {
    for (const socket of tunnels) socket.destroy();
    await close(proxy);
  }
  return {
    originPort, proxyPort, disconnect,
    verify() {
      assert.ok(requests.every(row => row.host === host && !row.credentials), 'unexpected host or credentials');
      const direct = requests.filter(row => !forwarded.has(row.port));
      assert.equal(direct.length, 1, 'only the deliberate direct reachability control may reach the origin directly');
      assert.deepEqual([direct[0].method, direct[0].path, direct[0].body], ['GET', '/ip', '']);
      assert.deepEqual(accepted.filter(port => !forwarded.has(port)), [direct[0].port],
        'origin accepted a direct TCP socket outside the isolated control');
      const requestsThroughGate = requests.filter(row => forwarded.has(row.port)).map(({method,path,body}) => [method,path,body]);
      const expected = mode === 'cold' ? [] : [['GET','/ip','']];
      if (mode === 'online' || mode === 'mismatch') expected.push(['POST','/post','sample=TEST']);
      assert.deepEqual(requestsThroughGate, expected);
      assert.ok(connects.every(value => value === host + ':443'));
    },
    async close() { await disconnect(); await close(origin); },
  };
}

module.exports = {createFixture, host, sampleIP};
