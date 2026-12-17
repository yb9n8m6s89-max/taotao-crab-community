'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { createFixture, fixtureHost } = require('./guarded-browser-fixture.cjs');
const sourceDir = path.resolve(process.env.CRAB_BROWSER_TEST_SRC || path.join(__dirname, '../src'));
const product = name => require(path.join(sourceDir, name));
const { GATE_PROXY_URL, isClaudeUrl } = product('netguard-browser');

const entrances = ['mcp', 'card', 'panel'];
const echo = 'https://api.ipify.org/?format=json';
const source = name => fs.readFileSync(path.join(sourceDir, name), 'utf8');

function startElectron(mode) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-guarded-browser-'));
  try {
    const env = {...process.env};
    delete env.ELECTRON_RUN_AS_NODE;
    for (const key of Object.keys(env)) {
      if (/^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$)/.test(key)) delete env[key];
    }
    const result = spawnSync(require('electron'), [__filename, '--user-data-dir=' + profile, '--fixture-mode=' + mode],
      {env, encoding: 'utf8', timeout: 80000});
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
    const report = result.stdout.split(/\r?\n/).find(line => line.startsWith('GUARD_REPORT '));
    assert.ok(report, 'Electron did not produce measurements');
    console.log(report);
  } finally { fs.rmSync(profile, {recursive: true, force: true}); }
}

function mainSection(first, next) {
  const main = source('main.js');
  const start = main.indexOf(first);
  const end = main.indexOf(next, start);
  assert.ok(start >= 0 && end > start, 'missing main process registration: ' + first);
  return main.slice(start, end);
}

async function panelPage(target, deps) {
  const {app, BrowserWindow, isolated, context, windows} = deps;
  // Register the same native webview listeners as the application, without
  // booting its tray, CLI, relay, or the installed user's services.
  const attach = mainSection('function panelUrlAllowed(', '// ---------- 窗口 ----------');
  await vm.runInContext(attach + '\npreparePanelBrowser()', context);
  const host = new BrowserWindow({show: false, webPreferences: {webviewTag: true, sandbox: true}});
  windows.add(host);
  host.webContents.on('console-message', details => { if (details.level === 'error') console.error('Panel renderer:', details.message); });
  await host.loadURL('about:blank');
  await host.webContents.executeJavaScript(source('renderer/panel.js'));
  const attached = once(host.webContents, 'did-attach-webview');
  await host.webContents.executeJavaScript(`(() => { try {
    document.body.innerHTML = '<main id="main"><div id="topbar"></div><div class="top-actions"></div><div id="viewport"></div><div id="composer-wrap"></div><div id="drop-overlay"></div></main>';
    function h(tag, attrs, ...children) {
      const node = document.createElement(tag);
      for (const [key, val] of Object.entries(attrs || {})) {
        if (key.startsWith('on')) node.addEventListener(key.slice(2), val);
        else if (key === 'text') node.textContent = typeof val === 'function' ? val() : val;
        else if (key === 'html') node.innerHTML = val || '';
        else node.setAttribute(key, typeof val === 'function' ? val() : val === true ? '' : val);
      }
      node.append(...children.flat());
      return node;
    }
    window.api = {onMenu(){}, onPanelNavigate(){}, onTerminal(){}};
    Panel.init({h, $: s => document.querySelector(s), I:{}, cfg:()=>({}), activeConv:()=>null,
      workspace:()=>'/tmp', closeMenu(){}, setConfig:async()=>{}, toast:console.error});
    Panel.openBrowser(${JSON.stringify(target)});
  } catch (err) { console.error(err.stack); throw err; } })()`);
  const [, guest] = await attached;
  assert.equal(guest.getType(), 'webview');
  assert.equal(guest.session, isolated('persist:panel'));
  return {wc: guest, close: () => host.destroy()};
}

async function openPage(name, target, deps) {
  const {BrowserWindow, isolated, context, handlers} = deps;
  if (name === 'panel') return panelPage(target, deps);
  if (name === 'card') {
    const id = 'custom-fixture-online';
    context.config.webChats = [{id, name: 'Fixture', url: target, region: 'intl'}];
    const manager = vm.runInContext('webChats', context);
    const loaded = handlers.get('web:open-chat')({}, id).catch(error => error);
    return {loaded, get wc() { return manager.getWindow(id).webContents; }, close: () => manager.getWindow(id)?.destroy()};
  }
  const registration = mainSection('const builtinBrowserMcp =', "handle('builtin-browser:open'");
  const mcp = vm.runInContext(registration + '\nbuiltinBrowserMcp', context);
  const ses = isolated('builtin-browser-guarded');
  const loaded = mcp.handleRpc({id: 1, method: 'tools/call',
    params: {name: 'builtin_browser_navigate', arguments: {url: target}}}).then(reply => {
    if (reply.result.isError) return Error(reply.result.content[0].text);
  });
  return {loaded, get wc() { return BrowserWindow.getAllWindows().find(win => win.webContents.session === ses).webContents; },
    close: () => mcp.dispose()};
}

async function run(mode, profile) {
  const {app, BrowserWindow, screen, session} = require('electron');
  const {prepareGuardedSession} = product('browser-session-guard');
  const fixture = mode === 'live' ? null : await createFixture(profile);
  const patched = new WeakSet();
  const pages = [];
  function isolated(name) {
    const ses = session.fromPartition(name);
    if (fixture && !patched.has(ses)) {
      patched.add(ses);
      fixture.trustFixture(ses);
      const apply = ses.setProxy.bind(ses);
      ses.setProxy = options => {
        assert.deepEqual(options, {mode: 'fixed_servers', proxyRules: GATE_PROXY_URL, proxyBypassRules: '<-loopback>'});
        return apply({...options, proxyRules: fixture.proxy});
      };
    }
    return ses;
  }
  const handlers = new Map();
  const windows = new Set();
  const context = vm.createContext({
    app, BrowserWindow, screen, URL, console, windows, config: {}, shell: {},
    prepareGuardedSession, isClaudeUrl, bgColor: () => '#ffffff',
    ...product('builtin-browser-mcp'), ...product('web-chats'),
    openSafeExternal: () => { throw Error('unexpected external navigation'); },
    handle: (name, callback) => handlers.set(name, callback),
    require(name) {
      assert.equal(name, 'electron');
      return {session: {fromPartition: isolated}};
    },
  });
  vm.runInContext(mainSection('function prepareBrowserPartition(', 'function effortLevelsFor('), context);
  const deps = {app, BrowserWindow, isolated, context, windows, handlers};
  const samples = {};
  try {
    if (mode === 'cold') await fixture.disconnect();
    for (const name of entrances) {
      const target = fixture ? fixture.url + '/' + name + '/form' : echo;
      // Attach before even creating the window/guest to catch cold navigation failures.
      const outcome = new Promise(resolve => {
        const created = (_event, wc) => {
          wc.on('did-finish-load', () => { if (wc.getURL() === target) resolve({wc}); });
          wc.on('did-fail-load', (_ev, _code, error, url, main) => {
            if (url === target && main) resolve({wc, error});
          });
        };
        app.on('web-contents-created', created);
        pages.push({close: () => app.removeListener('web-contents-created', created)});
      });
      const page = await openPage(name, target, deps);
      pages.push(page);
      const navigation = await outcome;
      await page.loaded;
      const wc = page.wc;
      assert.equal(navigation.wc, wc);
      assert.equal(wc.getLastWebPreferences().sandbox, true);
      assert.equal(wc.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp');
      if (mode === 'cold') {
        assert.match(navigation.error || '', /PROXY_CONNECTION_FAILED/);
        samples[name] = {cold: navigation.error};
        continue;
      }
      assert.equal(navigation.error, undefined, name + ' load failed: ' + navigation.error);
      samples[name] = await wc.executeJavaScript('({timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,languages:[...navigator.languages]})');
      if (!fixture) {
        const ip = await wc.executeJavaScript('JSON.parse(document.body.innerText).ip');
        assert.ok(net.isIP(ip), 'IP echo has no valid IP address');
        samples[name].ip = ip;
        samples[name].proxy = await wc.session.resolveProxy(target);
        assert.equal(samples[name].proxy, 'PROXY 127.0.0.1:17890');
      } else {
        assert.equal(wc.getTitle(), 'Guard fixture');
        const request = fixture.requests.find(r => r.pathname === '/' + name + '/form');
        assert.ok(request?.language, 'fixture did not see Accept-Language');
        samples[name].acceptLanguage = request.language;
        const streaming = once(fixture.events, '/' + name + '/stream');
        page.streamResult = wc.executeJavaScript("fetch('stream').then(r=>r.text()).then(()=>true,()=>false)");
        await streaming;
        page.name = name;
      }
    }
    if (mode === 'online') {
      await fixture.disconnect();
      for (const page of pages.filter(page => page.streamResult)) {
        assert.equal(await page.streamResult, false, 'incomplete body unexpectedly succeeded');
        const failure = once(page.wc, 'did-fail-load');
        await page.wc.executeJavaScript("document.querySelector('form').requestSubmit()");
        const [, , error, url, main] = await failure;
        assert.equal(url, fixture.url + '/' + page.name + '/submit');
        assert.equal(main, true);
        assert.match(error, /PROXY_CONNECTION_FAILED/);
        Object.assign(samples[page.name], {streamInterrupted: true, post: error});
      }
    }
    if (fixture) {
      fixture.noDirectSockets();
      assert.ok(!fixture.requests.some(r => r.method === 'POST'));
      if (mode === 'cold') assert.equal(fixture.requests.length, 0);
    }
    console.log('GUARD_REPORT ' + JSON.stringify({mode, samples, ...(fixture ? {directConnections: 0, receivedPOSTs: 0} : {})}));
  } finally {
    for (const page of pages.reverse()) page.close();
    if (fixture) await fixture.close();
  }
}

if (process.versions.electron) {
  const {app} = require('electron');
  const mode = app.commandLine.getSwitchValue('fixture-mode');
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  assert.ok(['online', 'cold', 'live'].includes(mode) && path.basename(profile).startsWith('crab-guarded-browser-'));
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  if (mode !== 'live') app.commandLine.appendSwitch('host-resolver-rules', 'MAP ' + fixtureHost + ' 127.0.0.1');
  app.on('window-all-closed', () => {});
  const watchdog = setTimeout(() => { console.error('Timed out testing guarded entrances', mode); app.exit(1); }, 70000);
  app.whenReady().then(() => run(mode, profile)).then(() => {
    clearTimeout(watchdog); app.exit(0);
  }).catch(error => { console.error(error); app.exit(1); });
} else if (process.argv.includes('--measure-live')) {
  startElectron('live');
} else {
  const test = require('node:test');
  test('all three guarded entrances reject cold navigation when the fixture proxy is down', () => startElectron('cold'));
  test('all three guarded entrances use the proxy and fail closed during an active load and subsequent POST', () => startElectron('online'));
}
