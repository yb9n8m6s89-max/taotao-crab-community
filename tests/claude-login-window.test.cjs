'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {execFile} = require('node:child_process');
const {once} = require('node:events');
const {createInterface} = require('node:readline');
const {setTimeout: delay} = require('node:timers/promises');
const {createFixture, host, sampleIP} = require('./login-window-fixture.cjs');

const sourceDir = path.resolve(process.env.CRAB_BROWSER_TEST_SRC || path.join(__dirname, '../src'));
const base = 'https://' + host;

async function until(read, description) {
  for (let i = 0; i < 200; i++) {
    const result = await read();
    if (result) return result;
    await delay(50);
  }
  throw Error('Timed out waiting for ' + description);
}

// Keep the production guard, methods, paths, CSP and renderer logic. Substitute
// only the echo hostname in a disposable copy so even the direct control cannot
// address the public echo service if the host's resolver or proxy state changes.
function fixtureModule(profile) {
  const dir = path.join(profile, 'fixture-src');
  fs.mkdirSync(path.join(dir, 'login-window-test'), {recursive:true});
  for (const name of ['login-window-test.js', 'login-window-test/index.html', 'login-window-test/form.js']) {
    const original = fs.readFileSync(path.join(sourceDir, name), 'utf8');
    for (const url of ['https://httpbingo.org/ip', 'https://httpbingo.org/post']) assert.ok(original.includes(url), name);
    assert.ok(!original.includes(host));
    const fixture = original.replaceAll('httpbingo.org', host);
    assert.equal(fixture.replaceAll(host, 'httpbingo.org'), original);
    fs.writeFileSync(path.join(dir, name), fixture);
  }
  for (const name of ['browser-session-guard.js', 'netguard-browser.js', 'login-window-test/style.css']) {
    fs.copyFileSync(path.join(sourceDir, name), path.join(dir, name));
  }
  return require(path.join(dir, 'login-window-test.js'));
}

async function exercise(profile, mode, proxyPort) {
  const {app, BrowserWindow, ipcMain, session} = require('electron');
  const {GATE_PROXY_URL} = require(path.join(sourceDir, 'netguard-browser'));
  const cert = fs.readFileSync(path.join(profile, 'cert.pem'), 'utf8').trim();
  function trustLocalFixture(ses) {
    ses.setCertificateVerifyProc(({hostname, certificate}, done) => {
      done(hostname === host && certificate.data.trim() === cert ? 0 : -2);
    });
  }
  // Prove Chromium can reach the same local TLS origin directly on the canonical URL.
  // This separate, disposable session closes its only socket before opening the guarded UI.
  const control = session.fromPartition('direct-fixture-control', {cache: false});
  trustLocalFixture(control);
  control.webRequest.onBeforeRequest(({url}, done) => done({cancel: url !== base + '/ip'}));
  await control.setProxy({mode: 'direct'});
  await control.closeAllConnections();
  await until(async () => (await control.resolveProxy(base + '/ip')) === 'DIRECT',
    'local control session to apply its direct proxy setting');
  const controlReply = await control.fetch(base + '/ip');
  assert.deepEqual(await controlReply.json(), {origin: sampleIP});
  await control.closeAllConnections();

  const failures = [];
  let guarded;
  let gateSet = 0;
  function configureFixtureSession(ses) {
    trustLocalFixture(ses);
    const setProxy = ses.setProxy.bind(ses);
    ses.setProxy = options => {
      assert.deepEqual(options, {mode:'fixed_servers', proxyRules:GATE_PROXY_URL, proxyBypassRules:'<-loopback>'});
      gateSet++;
      guarded = ses;
      return setProxy({...options, proxyRules:'http://127.0.0.1:' + proxyPort});
    };
    ses.webRequest.onErrorOccurred({urls: [base + '/*']}, details => failures.push(details));
  }

  // Use the shipped preload and login IPC handler; the owner is a fixture so opening
  // the diagnostic window cannot boot a CLI, tray, relay or a real account.
  const owner = new BrowserWindow({show:false, webPreferences:{sandbox:true, contextIsolation:true,
    nodeIntegration:false, preload:path.join(sourceDir, 'preload.js')}});
  const main = fs.readFileSync(path.join(sourceDir, 'main.js'), 'utf8');
  const registration = main.match(/^handle\('setup:login',[\s\S]*?^\}\);/m);
  assert.ok(registration, 'missing setup:login registration');
  assert.equal(app.isPackaged, false, 'diagnostic page requires an unpackaged Electron fixture');
  vm.runInNewContext(registration[0], {app, BrowserWindow, gptWorkbench:true,
    process: {env: {CD_DEV_SCRIPT: __filename}},
    require(name) {
      assert.equal(name, './login-window-test');
      return fixtureModule(profile);
    },
    handle(channel, fn) {
      ipcMain.handle(channel, (event, key) => {
        assert.equal(event.sender, owner.webContents);
        assert.equal(key, 'claude-test');
        return fn(event, key);
      });
    },
  });
  try {
    const ownerPage = path.join(profile, 'owner.html');
    fs.writeFileSync(ownerPage, '<meta charset="utf-8"><textarea id="draft"></textarea>');
    await owner.loadFile(ownerPage);
    await owner.webContents.executeJavaScript("document.querySelector('#draft').value='unsent fixture draft'");
    app.once('session-created', configureFixtureSession);
    const created = once(app, 'browser-window-created');
    const reply = owner.webContents.executeJavaScript("window.api.setupLogin('claude-test')");
    // Attach immediately to avoid unhandled-rejection noise if the handler fails early.
    const [, child] = await Promise.race([created, reply.then(() => {throw Error('login resolved before opening a window');})]);
    assert.equal(child.getParentWindow(), owner);
    const wc = child.webContents;
    assert.equal(wc.session, guarded);
    assert.equal(gateSet, 1);
    assert.equal(wc.getLastWebPreferences().sandbox, true);
    assert.equal(wc.getLastWebPreferences().contextIsolation, true);
    assert.equal(wc.getWebRTCIPHandlingPolicy(), 'disable_non_proxied_udp');
    const js = code => wc.executeJavaScript(code);
    const waitState = wanted => until(async () =>
      wc.getURL().includes('/login-window-test/') && await js("document.querySelector('#status')?.dataset.state") === wanted, wanted);
    // A title change can synchronously destroy the renderer before its click
    // acknowledgement reaches the test. Only the owner can confirm the result.
    const click = async selector => {
      try {
        await js("document.querySelector(" + JSON.stringify(selector) + ").click()");
      } catch (error) {
        if (!child.isDestroyed() || !/Render frame was disposed before the request completed/.test(error.message)) throw error;
      }
    };
    let metrics;
    if (mode !== 'cold') {
      await waitState('ready');
      metrics = await js("({ip:document.querySelector('#ip').textContent.trim(),timezone:Intl.DateTimeFormat().resolvedOptions().timeZone,languages:[...navigator.languages]})");
      assert.equal(metrics.ip, sampleIP);
      assert.equal(metrics.timezone,'Asia/Tokyo');assert.deepEqual(metrics.languages,['en-US','en']);
      assert.equal(await js("document.querySelector('#timezone').textContent.includes(Intl.DateTimeFormat().resolvedOptions().timeZone)"), true);
      assert.equal(await js("[...navigator.languages].every(language=>document.querySelector('#languages').textContent.includes(language))"), true);
      await js("document.querySelector('#sample').focus()");
      await wc.insertText('TEST');
      assert.equal(await js("document.querySelector('#sample').value"), 'TEST');
      if (mode === 'drop') {
        const disconnected = once(process.stdin, 'data');
        process.stdout.write('DISCONNECT_LOGIN_FIXTURE\n');
        assert.equal(String((await disconnected)[0]).trim(), 'disconnected');
        process.stdin.pause();
      }
      await click(mode === 'cancel' ? '#cancel' : '#submit');
    }
    if (mode === 'cold' || mode === 'mismatch') {
      await waitState('error');
      if (mode === 'mismatch') {
        assert.match(await js("document.querySelector('#status').textContent"), /出口 IP.*不同/);
      } else {
        const url = base + '/ip';
        const failure = await until(() => failures.find(entry => entry.url === url), 'failed request ' + url);
        assert.equal(failure.method, 'GET');
        assert.match(failure.error, /PROXY_CONNECTION_FAILED/);
      }
      if (mode === 'cold') assert.equal(await js("document.querySelector('#submit').disabled"), true);
      await click('#cancel');
    }
    await until(() => child.isDestroyed(), 'the form to close and return its result');
    const result = await reply;
    if (mode === 'online') {
      assert.equal(result.status, 'complete');
      assert.equal(result.ip, sampleIP);
      assert.equal(result.timezone, metrics.timezone);
      assert.deepEqual(result.languages, metrics.languages);
    } else if (mode === 'drop') {
      assert.equal(result.status, 'failed');
      const failure = await until(() => failures.find(entry => entry.url === base + '/post'), 'failed submission');
      assert.equal(failure.method, 'POST');
      assert.match(failure.error, /PROXY_CONNECTION_FAILED/);
    } else {
      assert.equal(result.status, 'cancelled');
    }
    assert.ok(child.isDestroyed());
    assert.deepEqual(BrowserWindow.getAllWindows().map(w => w.id), [owner.id]);
    assert.equal(await owner.webContents.executeJavaScript("document.querySelector('#draft').value"), 'unsent fixture draft');
    console.log('LOGIN_REPORT', JSON.stringify({mode, status:result.status, ...(metrics || {}), errors:failures.map(f => f.error)}));
  } finally {
    ipcMain.removeHandler('setup:login');
    for (const win of BrowserWindow.getAllWindows()) win.destroy();
  }
}

if (process.versions.electron) {
  const {app} = require('electron');
  const profile = app.commandLine.getSwitchValue('user-data-dir');
  assert.ok(path.basename(profile).startsWith('crab-login-ui-'));
  process.env.HOME=profile;
  fs.mkdirSync(path.join(profile,'.config/claude-netguard'),{recursive:true});
  fs.writeFileSync(path.join(profile,'.config/claude-netguard/netguard.env'),'NODE_TZ="Asia/Tokyo"');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('disable-component-update');
  app.on('window-all-closed', () => {});
  app.whenReady().then(() => exercise(profile, app.commandLine.getSwitchValue('fixture-mode'),
    app.commandLine.getSwitchValue('fixture-proxy-port'))).then(() => app.exit(0)).catch(error => {console.error(error); app.exit(1);});
} else {
  const test = require('node:test');
  for (const [mode, expected] of [
    ['online', 'reports browser measurements and returns the submitted TEST echo to the original owner'],
    ['cancel', 'returns cancellation after typing without sending the form'],
    ['cold', 'blocks the initial IP request when the proxy is unavailable'],
    ['mismatch', 'rejects a successful POST whose reported exit IP changed'],
    ['drop', 'blocks the form POST when the proxy disconnects after typing'],
  ]) {
    test('Claude login test window ' + expected, async t => {
      const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'crab-login-ui-'));
      const fixture = await createFixture(profile, mode);
      t.after(async () => {await fixture.close(); fs.rmSync(profile, {recursive:true, force:true});});
      if (mode === 'cold') await fixture.disconnect();
      const env = {...process.env};
      delete env.ELECTRON_RUN_AS_NODE;
      for (const key of Object.keys(env)) if (/^(ANTHROPIC_|CLAUDE_CODE_OAUTH_TOKEN$)/.test(key)) delete env[key];
      const args = [__filename, '--user-data-dir=' + profile, '--fixture-mode=' + mode,
        '--proxy-server=http://127.0.0.1:' + fixture.proxyPort, '--proxy-bypass-list=<-loopback>',
        '--fixture-proxy-port=' + fixture.proxyPort, '--host-resolver-rules=MAP ' + host + ' 127.0.0.1:' + fixture.originPort + ', MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
      const output = await new Promise((resolve, reject) => {
        const child = execFile(require('electron'), args, {env, timeout:45000}, (error, stdout, stderr) => {
          if (error) return reject(Error([error.message, stdout, stderr].join('\n')));
          resolve(stdout);
        });
        const lines = createInterface({input:child.stdout});
        lines.on('line', line => {
          if (line === 'DISCONNECT_LOGIN_FIXTURE') {
            fixture.disconnect().then(() => child.stdin.write('disconnected\n')).catch(reject);
          }
        });
      });
      assert.match(output, /LOGIN_REPORT /);
      fixture.verify();
      t.diagnostic(output.trim().split('\n').find(line => line.startsWith('LOGIN_REPORT ')) + ' (guarded direct TCP = 0)');
    });
  }
}
