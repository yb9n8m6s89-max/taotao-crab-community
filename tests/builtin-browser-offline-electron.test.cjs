'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

async function closeServer(server) {
  if (!server.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function exerciseNetwork() {
  const { BrowserWindow, session } = require('electron');
  const { createBuiltinBrowserMcp } = require('../src/builtin-browser-mcp');
  const { GATE_PROXY_URL } = require('../src/netguard-browser');
  const requests = [];
  const origin = http.createServer((req, res) => {
    requests.push({ path: req.url, forwarded: req.headers['x-fixture-forwarded'] === '1' });
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    res.end('<title>Local test page</title><form method="post" action="/submit"><button>Continue</button></form>');
  });
  const originUrl = await listen(origin);
  const forwarder = http.createServer((req, res) => {
    const target = new URL(req.url, originUrl);
    if (target.origin !== originUrl) { res.writeHead(403).end(); return; }
    const upstream = http.request(target, {
      method: req.method, agent: false, headers: { 'x-fixture-forwarded': '1' },
    }, reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });
  const forwarderUrl = await listen(forwarder);
  function createBrowser(partition) {
    const isolated = session.fromPartition(partition, { cache: false });
    const setProxy = isolated.setProxy.bind(isolated);
    // Swap the fixture's endpoint only. The product chooses proxy mode, bypass
    // rules, window sandbox preferences and when navigation can begin.
    isolated.setProxy = options => {
      assert.equal(options.proxyRules, GATE_PROXY_URL);
      return setProxy({ ...options, proxyRules: forwarderUrl });
    };
    return createBuiltinBrowserMcp({
      BrowserWindow, guardedSession: () => isolated,
      isBlockedUrl: value => new URL(value).origin !== originUrl,
    });
  }

  const online = createBrowser('fixture-forwarder-available');
  const cold = createBrowser('fixture-forwarder-unavailable');
  try {
    const info = await online.openWindow(originUrl + '/form');
    assert.equal(info.title, 'Local test page');
    assert.deepEqual(requests.filter(r => r.path === '/form'), [{ path: '/form', forwarded: true }]);
    const win = BrowserWindow.getAllWindows()[0];
    assert.deepEqual(await win.webContents.executeJavaScript('[Intl.DateTimeFormat().resolvedOptions().timeZone,navigator.language,...navigator.languages]'),['Asia/Tokyo','en-US','en-US','en']);
    assert.equal(win.webContents.getLastWebPreferences().sandbox, true);

    await closeServer(forwarder);
    const failed = once(win.webContents, 'did-fail-load');
    await win.webContents.executeJavaScript("document.querySelector('form').requestSubmit()");
    const [, , failure, url, mainFrame] = await failed;
    assert.equal(mainFrame, true);
    assert.equal(url, originUrl + '/submit');
    assert.match(failure, /PROXY_CONNECTION_FAILED/);
    assert.ok(!requests.some(r => r.path === '/submit'), 'form reached the origin after disconnection');

    await assert.rejects(cold.openWindow(originUrl + '/cold'), /PROXY_CONNECTION_FAILED/);
    assert.ok(!requests.some(r => r.path === '/cold'), 'first navigation reached the origin');
    assert.ok(requests.every(r => r.forwarded), 'the origin received a direct browser request');
  } finally {
    online.dispose();
    cold.dispose();
    await closeServer(forwarder);
    await closeServer(origin);
  }
}

if (process.versions.electron) {
  const { app } = require('electron');
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  assert.ok(profile && path.basename(profile).startsWith('crab-offline-browser-'));
  process.env.HOME=profile;
  fs.mkdirSync(path.join(profile,'.config/claude-netguard'),{recursive:true});
  fs.writeFileSync(path.join(profile,'.config/claude-netguard/netguard.env'),'NODE_TZ="Asia/Tokyo"');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.whenReady().then(exerciseNetwork).then(() => {
    console.log('OFFLINE_BROWSER_CHECK_PASSED');
    app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  require('node:test')('built-in browser with an unavailable or interrupted forwarder never reaches the local test page directly', t => {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-offline-browser-'));
    t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawnSync(require('electron'), [__filename, '--user-data-dir=' + profile], {
      env, encoding: 'utf8', timeout: 90000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    assert.match(child.stdout, /OFFLINE_BROWSER_CHECK_PASSED/);
  });
}
