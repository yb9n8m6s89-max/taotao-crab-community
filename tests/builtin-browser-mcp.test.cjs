'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const EventEmitter = require('node:events');

const {
  createBuiltinBrowserMcp,
  isAllowedNavigationUrl,
  BUILTIN_BROWSER_TOOLS,
} = require('../src/builtin-browser-mcp');

function makeMockBrowserWindow() {
  const created = [];
  class MockBrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this._destroyed = false;
      this._url = 'about:blank';
      this._title = '';
      this._history = [];
      this._closedCount = 0;
      this.webContents = Object.assign(new EventEmitter(), {
        setWebRTCIPHandlingPolicy: policy => { this.rtcPolicy = policy; },
        getURL: () => this._url,
        getTitle: () => this._title,
        setWindowOpenHandler: (fn) => { this._openHandler = fn; },
        executeJavaScript: async (script) => {
          if (script.includes('window.__crabRefs = refs')) {
            return { title: this._title || 'Mock Page', url: this._url, elements: ['[e1] <button> 提交'], text: '页面正文测试' };
          }
          if (script.includes('opts.ref && window.__crabRefs')) {
            if (script.includes('HTMLTextAreaElement')) return { ok: true };
            return { ok: true, tag: 'button', text: '提交' };
          }
          if (script.includes('document.querySelector(opts.selector)')) return true;
          return 42;
        },
        capturePage: async () => ({ toPNG: () => Buffer.from('FAKEPNG') }),
        reload: () => {},
        navigationHistory: {
          canGoBack: () => this._history.length > 0,
          goBack: () => { this._url = this._history.pop() || 'about:blank'; },
        },
      });
      created.push(this);
    }
    isDestroyed() { return this._destroyed; }
    isMinimized() { return false; }
    restore() {}
    show() {}
    focus() {}
    async loadURL(u) {
      if (this._url && this._url !== 'about:blank') this._history.push(this._url);
      this._url = u;
      this._title = 'Loaded: ' + u;
    }
    close() {
      this._destroyed = true;
      this._closedCount++;
      this.emit('closed');
    }
    destroy() { this._destroyed = true; }
  }
  return { MockBrowserWindow, created };
}

test('isAllowedNavigationUrl allows clean http/https and rejects credentials or dangerous schemes', () => {
  assert.equal(isAllowedNavigationUrl('https://example.com/a?x=1'), true);
  assert.equal(isAllowedNavigationUrl('http://127.0.0.1:3000'), true);
  assert.equal(isAllowedNavigationUrl('https://user:pass@example.com'), false);
  assert.equal(isAllowedNavigationUrl('file:///etc/passwd'), false);
  assert.equal(isAllowedNavigationUrl('javascript:alert(1)'), false);
});

test('builtin-browser-mcp handles MCP JSON-RPC initialize, 12 tools, navigation guard, and tool calls', async () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const mcp = createBuiltinBrowserMcp({
    BrowserWindow: MockBrowserWindow,
    isBlockedUrl: (url) => url.includes('claude.ai') || url.includes('anthropic.com'),
  });

  const init = await mcp.handleRpc({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assert.equal(init.result.serverInfo.name, 'crab-builtin-browser');

  const list = await mcp.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(list.result.tools.length, BUILTIN_BROWSER_TOOLS.length);
  assert.equal(list.result.tools.length, 12);

  // Blocked Claude URL
  const blocked = await mcp.handleRpc({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'builtin_browser_navigate', arguments: { url: 'https://claude.ai/login' } },
  });
  assert.equal(blocked.result.isError, true);
  assert.ok(blocked.result.content[0].text.includes('网络护栏'));

  // Disallowed file scheme
  const badScheme = await mcp.handleRpc({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'builtin_browser_navigate', arguments: { url: 'file:///Users/fixture/.ssh/id_rsa' } },
  });
  assert.equal(badScheme.result.isError, true);

  // Valid navigate + snapshot + click + type + screenshot + tabs + close
  const nav = await mcp.handleRpc({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'builtin_browser_navigate', arguments: { url: 'http://127.0.0.1:8080/demo' } },
  });
  assert.ok(!nav.result.isError);
  assert.equal(created.length, 1);

  const snap = await mcp.handleRpc({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'builtin_browser_snapshot', arguments: {} } });
  assert.ok(snap.result.content[0].text.includes('[e1] <button> 提交'));

  const clk = await mcp.handleRpc({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'builtin_browser_click', arguments: { ref: 'e1' } } });
  assert.ok(clk.result.content[0].text.includes('已点击'));

  const typ = await mcp.handleRpc({ jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'builtin_browser_type', arguments: { ref: 'e1', text: 'hello' } } });
  assert.ok(typ.result.content[0].text.includes('输入完成'));

  const shot = await mcp.handleRpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'builtin_browser_screenshot', arguments: {} } });
  assert.equal(shot.result.content[0].type, 'image');
  assert.equal(shot.result.content[0].mimeType, 'image/png');

  await mcp.handleRpc({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'builtin_browser_tabs', arguments: { action: 'new', url: 'https://example.com' } } });
  assert.equal(created.length, 2);

  // Redirect to Claude OAuth must be blocked
  let prevented = false;
  created[1].webContents.emit('will-redirect', { preventDefault: () => { prevented = true; } }, 'https://claude.ai/oauth/authorize');
  assert.equal(prevented, true);

  await mcp.handleRpc({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'builtin_browser_close', arguments: { all: true } } });
  await mcp.dispose();
});

test('blocked browser navigation logs the event without the authorization URL', async () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  const events = [];
  const mcp = createBuiltinBrowserMcp({
    BrowserWindow: MockBrowserWindow,
    isBlockedUrl: url => url.startsWith('https://accounts.example.invalid/'),
    log: (...args) => events.push(args),
  });
  await mcp.openWindow('http://localhost/');
  const blocked = 'https://accounts.example.invalid/session/example-only?code=example-only#example-only';
  const wc = created[0].webContents;
  for (const kind of ['will-navigate', 'will-redirect', 'did-navigate']) wc.emit(kind, {preventDefault() {}}, blocked);
  assert.deepEqual(events, [['BUILTIN_BROWSER_BLOCKED_NAV'], ['BUILTIN_BROWSER_BLOCKED_REDIRECT'], ['BUILTIN_BROWSER_BLOCKED_POSTNAV']]);
  await mcp.dispose();
});

test('guarded partition finishes proxy setup before the first window and blocks protected subresources', async () => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  let release, filter, proxy;
  const session = {
    webRequest: { onBeforeRequest(fn) { filter = fn; } },
    setProxy(config) { proxy = config; return new Promise(resolve => { release = resolve; }); },
    async closeAllConnections() {},
  };
  const mcp = createBuiltinBrowserMcp({ BrowserWindow: MockBrowserWindow,
    guardedSession: () => session, isBlockedUrl: require('../src/netguard-browser').isClaudeUrl });
  const first = mcp.openWindow('https://example.org');
  assert.equal(created.length, 0);
  assert.equal(proxy.mode, 'fixed_servers');
  assert.equal(proxy.proxyRules, require('../src/netguard-browser').GATE_PROXY_URL);
  assert.equal(proxy.proxyBypassRules, '<-loopback>');
  release();
  await first;
  assert.equal(created[0].opts.webPreferences.session, session);
  assert.equal(created[0].rtcPolicy, 'disable_non_proxied_udp');
  for (const url of ['https://api.anthropic.com/a', 'wss://claude.ai/socket', 'https://claude.com./']) {
    filter({ url }, result => assert.equal(result.cancel, true));
  }
  const bad = createBuiltinBrowserMcp({ BrowserWindow: MockBrowserWindow, guardedSession: () => ({
    webRequest: {onBeforeRequest() {}}, setProxy: async () => {throw Error('proxy unavailable');},
  }) });
  await assert.rejects(bad.openWindow('https://example.org'), /proxy unavailable/);
  assert.equal(created.length, 1);
});
test('浏览器单次拒绝过大或超时请求，不重复写响应',()=>{
 const mcp=createBuiltinBrowserMcp();
 for(const mode of ['size','time']){
  let timeout;
  const req=Object.assign(new EventEmitter(),{method:'POST',setEncoding(){},setTimeout(ms,fn){timeout=fn;},destroy(){}});
  const status=[];
  mcp.proxy(req,{writeHead(code){status.push(code);},end(){}});
  if(mode==='time')timeout();
  req.emit('data','x'.repeat(2*1024*1024+1));req.emit('data','x');req.emit('end');
  assert.deepEqual(status,[mode==='size'?413:408]);
 }
});
test('浏览器拒绝网页权限与下载，标签页总数不超过 12 个',async t=>{
 const {MockBrowserWindow,created}=makeMockBrowserWindow();
 let check,ask,blocked=false;
 const session=Object.assign(new EventEmitter(),{
  webRequest:{onBeforeRequest(){}},async setProxy(){},async closeAllConnections(){},
  setPermissionRequestHandler(fn){ask=fn;},setPermissionCheckHandler(fn){check=fn;}
 });
 const mcp=createBuiltinBrowserMcp({BrowserWindow:MockBrowserWindow,guardedSession:()=>session});
 t.after(()=>mcp.dispose());
 await mcp.openWindow('https://example.org');
 assert.equal(check(),false);ask(null,'camera',value=>assert.equal(value,false));
 session.emit('will-download',{preventDefault:()=>{blocked=true;}});assert(blocked);
 for(let i=0;i<13;i++)await mcp.handleRpc({jsonrpc:'2.0',id:i+1,method:'tools/call',params:{name:'builtin_browser_tabs',arguments:{action:'new',url:'https://example.org'}}});
 assert.equal(created.length,12);
});

test('openWindow replaces the locale bootstrap document once and preserves a real tab', async t => {
  const { MockBrowserWindow, created } = makeMockBrowserWindow();
  class ReadyWindow extends MockBrowserWindow {
    constructor(options) {
      super(options);
      this._url = 'data:text/html,ready';
    }
  }
  const browser = createBuiltinBrowserMcp({ BrowserWindow: ReadyWindow, isBlockedUrl: () => false });
  t.after(() => browser.dispose());
  assert.equal((await browser.openWindow()).url, 'https://www.baidu.com');
  await browser.openWindow('https://example.invalid/active');
  assert.equal((await browser.openWindow()).url, 'https://example.invalid/active');
  assert.equal(created.length, 1);
  assert.deepEqual(created[0]._history, ['data:text/html,ready', 'https://www.baidu.com']);
});
