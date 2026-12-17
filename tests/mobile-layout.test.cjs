'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
// Real Chromium layout; all content, storage and viewport events are synthetic.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const tempRoot = (process.env.CD_TEST_TMP || require('node:os').tmpdir());
const shots = process.argv.includes('--shots');

if (!process.versions.electron) {
  const test = require('node:test');
  fs.mkdirSync(tempRoot, { recursive: true });
  const scratch = fs.mkdtempSync(path.join(tempRoot, 'mobile-layout-'));
  const env = { ...process.env, CD_DATA_DIR: scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'), TMPDIR: scratch, XDG_CACHE_HOME: scratch, NODE_DISABLE_COMPILE_CACHE: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const result = spawnSync(require('electron'), [__filename, ...(shots ? ['--shots'] : [])], { env, encoding: 'utf8', timeout: 90000 });
  const line = result.stdout?.split('\n').find(s => s.startsWith('MOBILE_LAYOUT_RESULTS='));
  test('mobile layout harness completes with isolated data and network blocked', () => {
    assert.equal(result.error, undefined, result.stderr + '\n' + result.stdout);
    assert.equal(result.status, 0, result.stderr + '\n' + result.stdout);
    assert.ok(line, result.stdout);
  });
  for (const item of line ? JSON.parse(line.slice('MOBILE_LAYOUT_RESULTS='.length)) : []) {
    test(item.name, () => { if (item.error) assert.fail(item.error); });
  }
} else {
  const { app, BrowserWindow, session } = require('electron');
  const scratch = process.env.CD_DATA_DIR;
  if (!scratch?.startsWith(tempRoot + path.sep)) throw new Error('Use the isolated repair directory');
  app.setPath('userData', scratch);
  app.setPath('sessionData', scratch);
  app.setPath('crashDumps', path.join(scratch, 'crashes'));
  setTimeout(() => { console.error('Mobile layout harness timed out'); app.exit(1); }, 80000).unref();
  app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest((details, done) => done({ cancel: !/^(file|data|blob):/.test(details.url) }));
    const win = new BrowserWindow({ show: false, width: 390, height: 844, useContentSize: true, enableLargerThanScreen: true,
      webPreferences: { backgroundThrottling: false, nodeIntegration: true, contextIsolation: false, sandbox: false } });
    const results = [];
    const run = async (name, fn) => {
      try {
        const error = await win.webContents.executeJavaScript(`(() => { try { (${fn})(); return null; } catch (error) { return error.message; } })()`);
        results.push({ name, ...(error ? { error } : {}) });
      }
      catch (error) { results.push({ name, error: error.message }); }
    };
    try {
      for (const [width, height] of [[390, 844], [430, 932]]) for (const theme of ['light', 'dark']) for (const keyboard of [false, true]) {
        win.setContentSize(width, height);
        await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
        const setupError=await win.webContents.executeJavaScript(`(()=>{try{(${setup})(${JSON.stringify(root)},${JSON.stringify({width,height,theme,keyboard})});return null;}catch(error){return error.stack||String(error);}})()`);
        if(setupError)throw new Error(setupError);
        await new Promise(resolve => setTimeout(resolve, 100));
        const name = `${width}x${height}-${theme}-${keyboard ? 'keyboard' : 'full'}`;
        await run('mobile composer keeps idle footer compact: ' + name, checkComposer);
        await run('mobile attachment menu is opaque and inside visual viewport: ' + name, checkAttach);
        if (shots) {
          await new Promise(resolve => setTimeout(resolve, 100));
          const directory = '/Volumes/缓存盘/Claude/tmp/shots';
          fs.mkdirSync(directory, { recursive: true });
          const rect = await win.webContents.executeJavaScript('({x:visualViewport.offsetLeft,y:visualViewport.offsetTop,width:visualViewport.width,height:visualViewport.height})');
          fs.writeFileSync(path.join(directory, 'c1-c2-' + name + '.png'), (await win.webContents.capturePage(rect)).toPNG());
        }
      }
      await run('mobile connection, send, interrupt, history and upload errors remain visible', checkStatus);
      await run('mobile attachment menu follows viewport changes and scrolls when space is tight', checkViewport);
      await run('mobile attachment choices, focus and outside dismissal work', checkActions);
      await run('mobile @ menu stays embedded and attachment menu replaces it', checkMentions);
      console.log('MOBILE_LAYOUT_RESULTS=' + JSON.stringify(results));
      app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
}

function setup(root, { width, height, theme, keyboard }) {
  const fs = require('node:fs'), path = require('node:path');
  const web = path.join(root, 'remote/web');
  const html = fs.readFileSync(path.join(web, 'index.html'), 'utf8')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '')
    .replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi, '')
    .replace(/<link\b[^>]*>/g, '');
  document.open(); document.write(html); document.close();
  for(const match of fs.readFileSync(path.join(web,'index.html'),'utf8').matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g)){
    const style=document.createElement('style');style.textContent=fs.readFileSync(path.join(web,match[1].split(/[?#]/)[0]),'utf8');document.head.append(style);
  }
  const values = new Map();
  Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k, String(v)) } });
  window.fetch = async () => { throw new Error('No network in layout fixture'); };
  window.WebSocket = class { constructor() { throw new Error('No sockets in layout fixture'); } };
  const media = window.matchMedia.bind(window);
  window.matchMedia = query => query.includes('pointer: fine') ? Object.assign(new EventTarget(), { matches: false }) : media(query);
  const v = Object.assign(new EventTarget(), { width, height: keyboard ? height - 344 : height, offsetTop: keyboard ? 24 : 0, offsetLeft: 0, scale: 1 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: v });
  for (const file of [...fs.readFileSync(path.join(web,'index.html'),'utf8').matchAll(/<script\b[^>]*src="([^"]+)"[^>]*>/g)].map(m=>m[1].split(/[?#]/)[0].replace(/^\.\//,'')).filter(file=>file!=='app.js')) {
    window.eval('(function(module,exports,require){\n'+fs.readFileSync(path.join(web, file), 'utf8') + (file.includes('highlight') ? '\nwindow.hljs=hljs;' : '')+'\n}).call(window,undefined,undefined,undefined);');
  }
  const source = fs.readFileSync(path.join(web, 'app.js'), 'utf8');
  const end = source.lastIndexOf('  viewport();\n  if (demo)');
  if (end < 0) throw new Error('App initialization marker changed');
  window.eval(source.slice(0, end) + 'window.layout={state,createConv,showShell,renderComposer,renderHeader,applyTheme,viewport,userMessage,handleEvent,updateMentions,hideMentions,work};})();');
  const ui = window.layout;
  Object.assign(ui.state, { connected: true, online: true, synced: true, authenticated: true,
    options: { models: [{id:'sonnet', name:'Sonnet'}], efforts:[{id:'',name:'默认'}], perms:[{id:'default',name:'每次询问'}], current:{model:'sonnet',effort:'',permissionMode:'default'} },
    mentions:[{token:'代码审查',cat:'子代理',desc:'检查代码',icon:'bot'}] });
  const c = ui.createConv({key:'layout-fixture',title:'整理手机里的截图',model:'Claude Sonnet',loaded:true});
  ui.state.active = c; ui.state.convs.set(c.key, c);
  ui.userMessage(c, '帮我看看这张截图里的说明，再整理成容易查看的清单。', 'layout-user');
  ui.handleEvent(c, {type:'assistant',message:{id:'layout-answer',content:[{type:'text',text:'可以。点输入框旁边的附件按钮，选择照片或文件。\n\n收到后，我会保留截图里的关键文字，并帮你整理好。'}]}});
  c.running = false;
  ui.showShell(); ui.applyTheme(theme);
  // 真机上只有输入框获得焦点时才会弹键盘；模拟键盘时同样先让输入框获得焦点。
  if (keyboard) document.querySelector('#message').focus();
  ui.viewport();
}

function checkComposer() {
  const assert = require('node:assert/strict'), $ = s => document.querySelector(s);
  assert.equal($('.bottom-note'), null, 'Promotional footer must be removed');
  const hint = $('#composer-hint'), css = getComputedStyle(hint);
  assert.equal($('#message').getAttribute('aria-describedby'), hint.id);
  assert.ok(hint.textContent, 'Accessible input instructions remain available');
  assert.equal(css.position, 'absolute', 'Idle instructions must not reserve a row');
  assert.ok(hint.getBoundingClientRect().height <= 1);
  const composer = $('#composer').getBoundingClientRect(), v = visualViewport;
  assert.ok(v.offsetTop + v.height - composer.bottom <= 8, 'Composer should end at the safe viewport edge without empty rows');
  assert.ok(composer.bottom <= v.offsetTop + v.height);
}

function checkAttach() {
  const assert = require('node:assert/strict'), $ = s => document.querySelector(s);
  if ($('#attach-menu').hidden) $('#attach').click();
  const menu = $('#attach-menu'), css = getComputedStyle(menu), r = menu.getBoundingClientRect(), v = visualViewport;
  assert.equal(css.position, 'fixed');
  assert.notEqual(css.backgroundColor, 'rgba(0, 0, 0, 0)');
  assert.ok(parseFloat(css.borderTopWidth) >= 1);
  assert.notEqual(css.boxShadow, 'none');
  assert.equal(parseFloat(css.marginLeft), 0);
  assert.ok(r.left >= v.offsetLeft + 7 && r.right <= v.offsetLeft + v.width - 7, JSON.stringify(r));
  assert.ok(r.top >= v.offsetTop + 7 && r.bottom <= v.offsetTop + v.height - 7, JSON.stringify(r));
  assert.ok(r.bottom <= $('#attach').getBoundingClientRect().top - 7, 'Menu anchors above the attachment button');
  for (const button of menu.querySelectorAll('button')) assert.ok(button.getBoundingClientRect().height >= 44);
  assert.equal(document.activeElement.id, 'choose-photos');
}

function checkStatus() {
  const assert = require('node:assert/strict'), ui = layout, c = ui.state.active, hint = document.querySelector('#composer-hint');
  document.querySelector('#attach').click();
  const visible = (text) => {
    ui.renderHeader(); ui.renderComposer();
    assert.match(hint.textContent, text);
    assert.notEqual(getComputedStyle(hint).position, 'absolute');
    assert.ok(hint.getBoundingClientRect().height >= 14);
  };
  ui.state.online = false; visible(/离线/); assert.equal(document.querySelector('#connection-banner').hidden, false); ui.state.online = true;
  ui.state.connected = false; visible(/连接电脑/); ui.state.connected = true;
  for (const [key, text] of [['sendPending',/送达/],['stopPending',/中断/],['loading',/同步历史/],['loadError',/重试/],['imageJobs',/处理图片/]]) {
    c[key] = true; visible(text); c[key] = false;
  }
  c.files = [{status:'uploading'}]; visible(/上传/);
  c.files = [{status:'failed'}]; visible(/失败.*重试/); c.files = [];
  ui.renderComposer(); assert.equal(getComputedStyle(hint).position, 'absolute');
}

function checkViewport() {
  const assert = require('node:assert/strict'), menu = document.querySelector('#attach-menu'), v = visualViewport;
  if (menu.hidden) document.querySelector('#attach').click();
  Object.assign(v, { width: 210, height: 130, offsetLeft: 100, offsetTop: 80 });
  v.dispatchEvent(new Event('resize'));
  let r = menu.getBoundingClientRect();
  assert.ok(r.left >= 107 && r.right <= 303 && r.top >= 87 && r.bottom <= 203, JSON.stringify(r));
  assert.equal(getComputedStyle(menu).overflowY, 'auto');
  assert.ok(menu.scrollHeight > menu.clientHeight, 'Short viewport must scroll menu content');
  Object.assign(v, { height: 180, offsetTop: 120 }); v.dispatchEvent(new Event('scroll'));
  r = menu.getBoundingClientRect(); assert.ok(r.top >= 127 && r.bottom <= 293, JSON.stringify(r));
  Object.assign(v, { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0 }); v.dispatchEvent(new Event('resize'));
}

function checkActions() {
  const assert = require('node:assert/strict'), $ = s => document.querySelector(s), menu = $('#attach-menu');
  if (!menu.hidden) $('#attach').click();
  const selected = [];
  $('#image-input').click = () => selected.push('image'); $('#file-input').click = () => selected.push('file');
  for (const id of ['choose-photos','choose-files']) { $('#attach').click(); $('#'+id).click(); assert.equal(menu.hidden, true); }
  assert.deepEqual(selected, ['image','file']);
  $('#attach').click();
  menu.dispatchEvent(new KeyboardEvent('keydown', {key:'ArrowDown', bubbles:true})); assert.equal(document.activeElement.id, 'choose-files');
  menu.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true})); assert.equal(menu.hidden, true); assert.equal(document.activeElement.id, 'attach');
  $('#attach').click(); document.querySelector('#chat-scroll').dispatchEvent(new PointerEvent('pointerdown', {bubbles:true})); assert.equal(menu.hidden, true);
}

function checkMentions() {
  const assert = require('node:assert/strict'), $ = s => document.querySelector(s);
  $('#message').value = '@'; $('#message').setSelectionRange(1,1); layout.updateMentions();
  assert.equal($('#mention-popup').hidden, false);
  assert.equal(getComputedStyle($('#mention-popup')).position, 'static');
  assert.equal($('#mention-popup').parentElement.id, 'composer');
  $('#attach').click(); assert.equal($('#mention-popup').hidden, true); assert.equal($('#attach-menu').hidden, false);
}
