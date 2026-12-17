'use strict';

const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BrowserWindow, session } = require('electron');
const { prepareGuardedSession } = require('./browser-session-guard');

const folder = path.join(__dirname, 'login-window-test');
const fileURL = name => pathToFileURL(path.join(folder, name)).href;
const entry = fileURL('index.html');
const requests = new Map([
  ['data:text/html,ready',['GET','mainFrame']],
  [entry, ['GET', 'mainFrame']],
  [fileURL('form.js'), ['GET', 'script']],
  [fileURL('style.css'), ['GET', 'stylesheet']],
  ['https://httpbingo.org/ip', ['GET', 'xhr']],
  ['https://httpbingo.org/post', ['POST', 'xhr']],
]);
const active = new WeakMap();

function openLoginWindowTest(owner) {
  if (!owner || owner.isDestroyed()) return Promise.resolve({ status: 'cancelled' });
  const previous = active.get(owner);
  if (previous) {
    if (!previous.window.isDestroyed()) previous.window.focus();
    return previous.result;
  }

  const isolated = session.fromPartition('login-window-test-' + randomUUID(), { cache: false });
  isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.setDisplayMediaRequestHandler((_request, done) => done({}));
  isolated.on('will-download', event => event.preventDefault());

  const window = new BrowserWindow({
    title: '隔离窗口测试', parent: owner, modal: true, show: false,
    width: 520, height: 570, minWidth: 400, minHeight: 440, autoHideMenuBar: true,
    webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webSecurity: true, webviewTag: false, devTools: false, navigateOnDragDrop: false,
    },
  });
  const contents = window.webContents;
  let outcome = { status: 'cancelled' };
  let failure;
  let finish;
  let fail;
  const result = new Promise((resolve, reject) => { finish = resolve; fail = reject; });
  active.set(owner, { window, result });
  const close = () => { if (!window.isDestroyed()) window.destroy(); };
  owner.once('closed', close);
  window.once('closed', () => {
    active.delete(owner);
    owner.removeListener('closed', close);
    void isolated.closeAllConnections().catch(() => {});
    if (!owner.isDestroyed()) owner.focus();
    if (failure) fail(failure);
    else finish(outcome);
  });
  const abort = error => {
    if (window.isDestroyed()) return;
    failure = error;
    close();
  };

  async function start() {
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const eventName of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
      contents.on(eventName, event => event.preventDefault());
    }
    contents.once('render-process-gone', () => abort(new Error('测试窗口已意外关闭，请重新打开。')));
    contents.on('page-title-updated', async (event, title) => {
      event.preventDefault();
      if (contents.getURL() !== entry) return;
      if (title === 'diagnostic-cancel') return close();
      if (title === 'diagnostic-submit-failed') {
        outcome = { status: 'failed' };
        return close();
      }
      if (title !== 'diagnostic-complete') return;
      try {
        const value = await contents.executeJavaScript('window.diagnosticResult');
        if (window.isDestroyed() || contents.getURL() !== entry) return;
        if (!value || typeof value.ip !== 'string' || !isIP(value.ip) ||
            typeof value.timezone !== 'string' || !value.timezone || value.timezone.length > 128 ||
            !Array.isArray(value.languages) || value.languages.length > 64 ||
            !value.languages.every(language => typeof language === 'string' && language.length <= 128)) {
          throw new Error('测试窗口返回的数据无效，请重新测试。');
        }
        outcome = { status: 'complete', ip: value.ip, timezone: value.timezone, languages: value.languages };
        close();
      } catch (error) { abort(error); }
    });

    await prepareGuardedSession(isolated, url => !requests.has(url));
    if (window.isDestroyed()) return;
    // Retain the guard's fail-closed URL filter. Also restrict request method,
    // resource type and origin window before headers can go on the wire.
    isolated.webRequest.onBeforeSendHeaders((details, respond) => {
      const allowed = requests.get(details.url);
      const sensitive = Object.keys(details.requestHeaders).some(key => /^(authorization|cookie)$/i.test(key));
      const cancel = details.webContentsId !== contents.id || !allowed ||
        details.method !== allowed[0] || details.resourceType !== allowed[1] || sensitive;
      respond({ cancel,requestHeaders:require('./browser-session-guard').english(details.requestHeaders) });
    });
    await require('./browser-session-guard').localize(contents);
    await window.loadURL(entry);
    if (!window.isDestroyed()) window.show();
  }
  void start().catch(abort);
  return result;
}

module.exports = { openLoginWindowTest };
