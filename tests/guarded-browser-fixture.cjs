'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { once, EventEmitter } = require('node:events');

const fixtureHost = 'crab-network.test';

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function createFixture(profile) {
  const keyFile = path.join(profile, 'fixture-key.pem');
  const certFile = path.join(profile, 'fixture-cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=' + fixtureHost, '-keyout', keyFile, '-out', certFile], {stdio: 'ignore'});
  const cert = fs.readFileSync(certFile, 'utf8');
  const requests = [];
  const incomingPorts = [];
  const tunnelPorts = new Set();
  const tunnels = new Set();
  const events = new EventEmitter();
  const origin = https.createServer({key: fs.readFileSync(keyFile), cert}, (req, res) => {
    const pathname = new URL(req.url, 'https://' + fixtureHost).pathname;
    requests.push({pathname, method: req.method, language: req.headers['accept-language']});
    res.setHeader('Cache-Control', 'no-store');
    if (pathname.endsWith('/stream')) {
      res.writeHead(200, {'Content-Type': 'text/plain', 'Content-Length': '4096'});
      res.write('partial');
      events.emit(pathname);
      return; // Intentionally incomplete until the test disconnects the proxy.
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<title>Guard fixture</title><form method="POST" action="submit"><button>Submit</button></form>');
  });
  origin.on('connection', socket => incomingPorts.push(socket.remotePort));
  const port = await listen(origin);
  const authority = fixtureHost + ':' + port;
  const forwarder = http.createServer((_req, res) => res.writeHead(403).end());
  forwarder.on('connect', (req, browser, head) => {
    if (req.url !== authority) { browser.destroy(); return; }
    const upstream = net.connect(port, '127.0.0.1', () => {
      tunnelPorts.add(upstream.localPort);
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
  const proxy = 'http://127.0.0.1:' + await listen(forwarder);
  async function disconnect() {
    if (!forwarder.listening) return;
    const closed = once(forwarder, 'close');
    forwarder.close();
    for (const socket of tunnels) socket.destroy();
    forwarder.closeAllConnections();
    await closed;
  }
  return {
    url: 'https://' + authority, requests, events, proxy, disconnect,
    noDirectSockets() {
      assert.deepEqual(incomingPorts.filter(port => !tunnelPorts.has(port)), [],
        'origin accepted a TCP connection outside the fixture proxy');
    },
    trustFixture(session) {
      session.setCertificateVerifyProc(({hostname, certificate}, done) => {
        done(hostname === fixtureHost && certificate.data.trim() === cert.trim() ? 0 : -3);
      });
    },
    async close() {
      await disconnect();
      const closed = once(origin, 'close');
      origin.close();
      origin.closeAllConnections();
      await closed;
    },
  };
}

module.exports = { createFixture, fixtureHost };
