/* 离线回归：node remote/web/check.cjs。仅使用项目已有 Electron 和 Node 内置模块。
 * 不访问真实 relay/电脑/账号；逻辑在真实 Chromium 中运行，截图另行验收。 */
'use strict';
require('../../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
require('../../scripts/check-web-versions.cjs').check();
if (!process.versions.electron) {
  const {spawnSync} = require('node:child_process');
  const env = {...process.env}; delete env.ELECTRON_RUN_AS_NODE;
  if(env.CD_DATA_DIR)env.CD_HELPERS_FILE=require('node:path').join(env.CD_DATA_DIR,'helpers.json');
  const result = spawnSync(require('electron'), [__filename, ...process.argv.slice(2)], {stdio: 'inherit', env});
  process.exit(result.status ?? 1);
} else {
  const {app, BrowserWindow, session, nativeTheme} = require('electron');
  const scratch = process.env.CD_DATA_DIR;
  if (!scratch) throw new Error('请使用独立 CD_DATA_DIR 运行界面测试');
  require('node:fs').mkdirSync(scratch, {recursive:true});
  app.setPath('userData', scratch);
  app.setPath('sessionData', scratch);
  app.setPath('crashDumps', require('node:path').join(scratch, 'crashes'));
  // 输出管道被关掉（比如接了 | head）就直接退出，不弹 EPIPE 错误框。
  for (const s of [process.stdout, process.stderr]) s.on('error', e => { if (e.code === 'EPIPE') app.exit(0); });
  const web4shots = process.argv.includes('--web4-shots');
  const screenshot = process.argv.includes('--shot') || web4shots;
  console.log(screenshot ? '启动 Electron 截图…' : '启动 Electron 离线回归…');
  setTimeout(() => { console.error('离线检查超过 90 秒，退出'); app.exit(1); }, 90000).unref();
  app.whenReady().then(async () => {
    // 检查期间所有外部请求都被阻断。
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => callback({cancel: !/^(file|data|blob):/.test(details.url)}));
    const width = screenshot ? Number(process.env.W || 390) : 1440, height = screenshot ? Number(process.env.H || 844) : 1000;
    const win = new BrowserWindow({show:false, width, height, useContentSize:true, enableLargerThanScreen:true, webPreferences:{backgroundThrottling:false, nodeIntegration:!screenshot, contextIsolation:screenshot, sandbox:screenshot}});
    win.webContents.on('console-message', event => { if (!event.message.includes('Electron Security Warning')) console.log(event.message); });
    try {
      if (web4shots) {
        await require('./workspace.shots.cjs')({win,nativeTheme,root:__dirname,out:process.argv[process.argv.indexOf('--web4-shots')+1]}); app.exit(0); return;
      }
      if (screenshot) {
        const [url, out, theme, js, wait] = process.argv.slice(-5);
        nativeTheme.themeSource = theme;
        await win.loadURL(url);
        if (js !== '-') await win.webContents.executeJavaScript(js);
        await new Promise(resolve => setTimeout(resolve, Number(wait)));
        const size = await win.webContents.executeJavaScript('({width:innerWidth,height:innerHeight})');
        require('node:assert/strict').deepEqual(size, {width,height});
        require('node:fs').writeFileSync(out, (await win.webContents.capturePage()).toPNG());
        console.log('截图完成，可视区 ' + width + '×' + height + '：' + out); app.exit(0); return;
      }
      if(process.env.CRAB_WEB_DOCK_SHOTS)require('electron').ipcMain.handle('dock-test-shot',async(event,rect)=>{
        if(event.sender!==win.webContents||![1366,390].includes(rect.width))throw Error('unexpected capture');
        const image=await win.webContents.capturePage(rect);
        require('node:fs').writeFileSync(require('node:path').join(process.env.CRAB_WEB_DOCK_SHOTS,'dock-'+rect.width+'.png'),image.toPNG());
      });
      await win.loadURL('data:text/html;charset=utf-8,<html><body></body></html>');
      const count = await win.webContents.executeJavaScript('(' + runChecks.toString() + ')(' + JSON.stringify(__dirname) + ')');
      console.log('完成：' + count + ' 组离线回归，退出码 0'); app.exit(0);
    } catch (error) { console.error(error); app.exit(1); }
  });
}
async function runChecks(root) {
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// 使用真实 Chromium 的隔离 iframe；网络、存储和 relay 均为本地假实现。
class ErrorLog {
  constructor() { this.handlers = {}; }
  on(name, fn) { this.handlers[name] = fn; }
}
class BrowserDOM {
  constructor(html, options = {}) {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const w = this.window = frame.contentWindow;
    w.document.open(); w.document.write(html); w.document.close();
    const values = new Map();
    Object.defineProperty(w, 'localStorage', {value: {getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,String(v)), removeItem: k => values.delete(k)}});
    for (const [key, value] of [['innerWidth',390],['innerHeight',844]]) Object.defineProperty(w, key, {value, writable:true});
    Object.defineProperty(w, 'visualViewport', {value:null});
    const evaluate = w.eval;
    w.eval = code => evaluate.call(w, '(function(location){' + code + '\n})(new URL(' + JSON.stringify(options.url || 'https://crab.test/tt/') + '))');
    w.close = () => frame.remove();
    w.addEventListener('error', event => options.virtualConsole?.handlers.browserError?.(event.error));
    w.addEventListener('unhandledrejection', event => options.virtualConsole?.handlers.browserError?.(event.reason));
  }
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(predicate,label,timeout=2000) {
  const deadline=Date.now()+timeout;
  while(!predicate()) {
    assert.ok(Date.now()<deadline,'等待超时：'+label);
    await sleep(10);
  }
}
const checks = [];
const pass = label => { checks.push(label); console.log('PASS ' + label); };
const scripts = [...fs.readFileSync(path.join(root,'index.html'),'utf8').matchAll(/<script\b[^>]*src="([^"]+)"[^>]*>/g)].map(m=>m[1].split(/[?#]/)[0].replace(/^\.\//,'')).map(p => fs.readFileSync(path.join(root, p), 'utf8') + (p.endsWith('vendor/highlight.min.js') ? '\nwindow.hljs = hljs;' : ''));
// This harness evaluates fixture-instrumented scripts; the actual page CSP is
// checked separately by loading the real page in a sandboxed BrowserWindow.
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi, '');
const fixtureOptions = {
  models: [{id:'haiku',name:'Haiku',desc:'轻快',group:'Claude'}, {id:'opus',name:'Opus',desc:'深入思考',group:'Claude'}, {id:'ext:test/chat',name:'外部模型',desc:'测试用',group:'其他模型'}],
  efforts:[{id:'',name:'默认',desc:'跟随电脑'},{id:'high',name:'高',desc:'多想一会'}],
  perms:[{id:'default',name:'每次询问',desc:'先确认',icon:'shield'},{id:'bypassPermissions',name:'完全放行',desc:'直接执行',icon:'zap'}],
  current:{model:'haiku',effort:'',permissionMode:'bypassPermissions'}
};
const fixtureMentions = [{token:'代码审查',cat:'子代理',desc:'检查代码',icon:'bot'}, {token:'Cursor',cat:'助手',desc:'写代码',icon:'users'}, {token:'浏览器',cat:'扩展',desc:'打开网页',icon:'globe'}, {token:'页面',cat:'技能',desc:'设计界面',icon:'sparkle'}];
const history = [
  {type: 'user', uuid: 'old-user', message: {content: '历史消息'}, history: true},
  {type: 'assistant', history: true, message: {id: 'old-ai', model: 'claude-opus', content: [{type: 'text', text: '**历史回复**'}]}}
];
async function boot(options = {}) {
  const errors = [], f = {requests: [], sent: [], sockets: [], timers: [], reconnectDelays: [], authed: options.authed !== false, deferOpen: !!options.deferOpen, deferSend: false, deferPermission: false, initialStatus: options.initialStatus, failConnect: options.failConnect || 0, history, convs: options.convs || [{key:'a',title:'测试对话',sessionId:'session-a',running:false,model:'Claude Opus'}], sessions: options.sessions || [{id:'session-b',title:'另一段历史',cwd:'/history-workspace',mtime:Date.now()}]};
  if (options.empty) f.convs=[];
  const vc = new ErrorLog();
  vc.on('browserError', err => errors.push(err));
  vc.on('error', (...args) => console.error(...args));
  const dom = new BrowserDOM(html, {url: (options.file ? 'file://' + path.join(root,'index.html') : (options.http ? 'http:' : 'https:') + '//crab.test/tt/index.html') + (options.demo ? '?demo=1' : ''), virtualConsole: vc});
  const w = dom.window;
  let width = options.width || 390, fine = !!options.fine;
  w.innerWidth = width; w.innerHeight = options.height || 844;
  const media = new Map();
  const matches = query => query.includes('min-width') ? width >= Number(query.match(/(\d+)px/)[1]) : query.includes('pointer: fine') ? fine : query.includes('dark') && !!options.dark;
  w.matchMedia = query => {
    if (!media.has(query)) { const m = new w.EventTarget(); m.matches = matches(query); media.set(query,m); }
    return media.get(query);
  };
  f.resize = (nextWidth, nextHeight = w.innerHeight, nextFine = fine) => {
    width = w.innerWidth = nextWidth; w.innerHeight = nextHeight; fine = nextFine;
    for (const [query,m] of media) { const next = matches(query); if (m.matches !== next) { m.matches = next; m.dispatchEvent(new w.Event('change')); } }
    w.dispatchEvent(new w.Event('resize'));
  };
  if (options.savedActive) w.localStorage.setItem('tt.active',options.savedActive);
  if (options.savedSession) w.localStorage.setItem('tt.activeSession',options.savedSession);
  w.HTMLDialogElement.prototype.showModal = function() { this.open = true; this.dataset.mode = 'modal'; };
  w.HTMLDialogElement.prototype.show = function() { this.open = true; this.dataset.mode = 'nonmodal'; };
  w.HTMLDialogElement.prototype.close = function() { if (this.open) { this.open = false; this.dispatchEvent(new w.Event('close')); } };
  const setTimeout = w.setTimeout.bind(w);
  w.setTimeout = (fn, ms, ...args) => { f.timers.push(ms); if (fn.constructor.name === 'AsyncFunction') f.reconnectDelays.push(ms); return setTimeout(fn, options.selectionDelay && fn.name==='selectionChanged' && ms===80 ? options.selectionDelay : options.fastUploadTimeout && ms===45000 ? 40 : options.fastBackoff && [500,1000,2000,4000,8000,10000].includes(ms) ? 2 : ms, ...args); };
  w.fetch = async (url, request = {}) => {
    f.requests.push({url, ...request});
    assert.ok(url.startsWith('/tt/api/'));
    let status = 200;
    if (url.endsWith('/me')) status = f.initialStatus || (f.authed ? 200 : 401);
    if (url.endsWith('/login')) { const pw = JSON.parse(request.body).password; status = pw === 'test-only-password' ? 200 : pw === 'rate-limit' ? 429 : 401; if (status === 200) f.authed = true; }
    if (url.endsWith('/logout')) f.authed = false;
    return {status, ok: status === 200, json: async () => ({ok: status === 200})};
  };
  f.receive = (packet, socket = f.sockets.at(-1)) => socket.dispatchEvent(new w.MessageEvent('message', {data: JSON.stringify(packet)}));
  f.state = (extra = {}) => f.receive({...(options.voice?{workspace:'/fixture',capabilities:{voice:1,operations:2,uploads:2,binaryUpload:1},operations:{agentEpoch:'fixture-voice-epoch',opWindow:'fixture-window'}}:{}),t:'state',options:fixtureOptions,mentions:fixtureMentions,active:options.active || 'a',convs:f.convs,sessions:f.sessions,usage:{five_hour:{pct:28},seven_day:{pct:16}},...extra});
  f.ack = (p, extra = {}) => f.receive({t:'ack',reqId:p.reqId,ok:true,convKey:p.convKey || 'a',...extra});
  f.openReply = (p, events = f.history) => f.receive({t:'history', reqId:p.reqId, convKey:p.convKey || p.sessionId, sessionId:p.sessionId || 'session-' + p.convKey, events});
  class FakeSocket extends w.EventTarget {
    static CONNECTING = 0; static OPEN = 1; static CLOSED = 3;
    constructor(url,protocol) {
      super(); this.protocol=protocol; this.url = url; this.readyState = 0; f.sockets.push(this);
      if (!options.holdConnect) setTimeout(() => this.connect(),0);
    }
    connect() {
      if (this.readyState === 3) return;
      if (f.failConnect-- > 0) { this.close(); return; }
      this.readyState = 1; this.dispatchEvent(new w.Event('open'));
      if(options.voice)f.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload','voice-text']},this);
      if (options.stateFirst && !options.holdState) f.state();
      if (!options.holdAgent) f.receive({t:'agent',online:true},this);
      if (!options.stateFirst && !options.holdState) f.state();
    }
    send(value) {
      if (options.uploadWire && typeof value !== 'string') {
        const {header,payload} = w.TTTransport.decodeFrame(value);
        options.uploadWire(header,payload,m=>f.receive(m,this));
        return;
      }
      const p = JSON.parse(value); f.sent.push(p);
      if (options.uploadWire && p.t.startsWith('upload')) {
        options.uploadWire(p,undefined,m=>f.receive(m,this));
        return;
      }
      if(options.voice&&p.t==='client_hello')setTimeout(()=>f.receive({t:'client_ready',protocol:2,clientId:p.clientId,authContext:'a'.repeat(64)},this),0);
      setTimeout(() => {
        if (this.readyState !== 1) return;
        if (p.t === 'desktop_panel' && p.action.startsWith('group.') && options.groupRpc) {
          Promise.resolve(options.groupRpc(p.action,p.payload)).then(
            data=>f.receive({t:'desktop_panel',reqId:p.reqId,ok:true,data},this),
            error=>f.receive({t:'desktop_panel',reqId:p.reqId,ok:false,error:error.message},this));

        }
        if (p.t === 'open' && !f.deferOpen) f.openReply(p);
        if (p.t === 'send' && !f.deferSend) {
          f.receive({t:'user',convKey:p.convKey || 'a',text:p.text || (p.images || []).map(x=>'['+x.name+']').join(' '),uuid:'own-' + p.reqId}); f.ack(p);
        }
        if (p.t === 'permission' && !f.deferPermission) f.ack(p);
        if (p.t === 'interrupt') f.ack(p);
        if (p.t === 'new') f.ack(p,{convKey:'new-' + p.reqId});
      },p.t === 'open' ? (options.historyDelay || 0) : 0);
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; this.dispatchEvent(new w.Event('close')); }
  }
  w.WebSocket = FakeSocket;
  if(options.voice){
    // The real site is HTTPS. Its UUID API is absent from this data: iframe.
    w.crypto.randomUUID=()=>require('node:crypto').randomUUID();
    Object.defineProperty(w,'speechSynthesis',{configurable:true,value:{getVoices:()=>[],speak(){},cancel(){},addEventListener(){},removeEventListener(){}}});
    w.SpeechRecognition=w.webkitSpeechRecognition=undefined;
  }
  if (options.uploadWire) Object.defineProperty(w.crypto,'subtle',{value:{
    digest:async(algorithm,bytes)=>new w.Uint8Array(require('node:crypto').createHash('sha256').update(Buffer.from(bytes)).digest()).buffer
  }});
  for (const script of scripts) w.eval(script.replace("console.error('收到无法处理的消息', error.name)", "console.error('收到无法处理的消息', error.stack)"));
  f.w = w; f.dom = dom; f.errors = errors; f.$ = s => w.document.querySelector(s);
  f.event = (msg,key='a') => f.receive({t:'event',convKey:key,msg});
  f.input = text => { f.$('#message').value = text; f.$('#message').dispatchEvent(new w.Event('input')); };
  f.submit = () => f.$('#composer').dispatchEvent(new w.Event('submit',{cancelable:true}));
  f.key = (key, init = {}, target = f.$('#message')) => { const e = new w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true,...init}); target.dispatchEvent(e); return e; };
  f.close = () => { dom.window.close(); assert.equal(errors.length,0,errors.map(e=>e.message).join('\n')); };
  await sleep(90);
  return f;
}
await (async () => {
  await require(path.join(root,'group-media.check.cjs'))({boot,waitFor,pass,assert});
  {
    const members=[{id:'m1',name:'产品经理',roleId:'pm',engineLabel:'Codex',engineType:'agent',engineId:'codex'},
                   {id:'m2',name:'开发',roleId:'engineer',engineLabel:'DeepSeek',engineType:'model',engineId:'deepseek'}];
    const groups=[{id:'dock',name:'电商工作室',members,cwd:'/fixture/shop'}];
    const messages=[
      {id:'m0',role:'user',text:'整理一下商品页的改动，给我一个简短结论。'},
      {id:'m1',role:'member',senderName:'产品经理',memberId:'m1',engineLabel:'Codex',text:'已把价格、库存和发货时间放在一起。手机上也能直接看到。'},
      {id:'m2',role:'member',senderName:'开发',memberId:'m2',engineLabel:'DeepSeek',text:'已检查商品详情页，长标题会自动换行，购买按钮可正常点击。'}
    ];
    const f=await boot({width:1366,height:810,voice:true,groupRpc(action){
      if(action==='group.list')return groups;
      if(action==='group.roles.list'||action==='group.engines')return [];
      if(action==='group.messages')return {running:false,messages};
      throw Error('unexpected '+action);
    }});
    const {w,$}=f,doc=w.document,frame=w.frameElement;
    for (const name of ['show','showModal','close']) w.HTMLDialogElement.prototype[name]=HTMLDialogElement.prototype[name];
    for (const link of doc.querySelectorAll('link[rel=stylesheet]')) {
      const css=doc.createElement('style');
      css.textContent=fs.readFileSync(path.join(root,link.getAttribute('href').split('?')[0]),'utf8');link.replaceWith(css);
    }
    frame.style.cssText='display:block;width:1366px;height:810px;border:0;';
    await waitFor(()=>f.sent.some(p=>p.t==='client_hello'),'wide connection');
    f.state({capabilities:{groupChat:1,groupWork:1,groupDesk:1,operations:2,uploads:2,binaryUpload:1},workspace:'/fixture'});
    await waitFor(()=>!$('#desk-group-chat').hidden,'wide group control');
    $('#message').value='原来单聊里的草稿';
    $('#message').dispatchEvent(new w.Event('input'));
    $('#desk-group-chat').click();
    const view=$('#group-chat-view');
    await waitFor(()=>$('.gc-dock-title select') && $('.gc-input-box textarea'),'desktop dock');
    const draft=$('.gc-input-box textarea');
    draft.value='请再检查一次手机上的显示效果。';
    draft.dispatchEvent(new w.Event('input'));
    const accessible=selector=>{
      const e=$(selector),r=e.getBoundingClientRect();
      assert.ok(r.width>0&&r.height>0&&e.contains(doc.elementFromPoint(r.x+r.width/2,r.y+r.height/2)),selector+' blocked '+JSON.stringify(r.toJSON()));
    };
    for(const width of [1366,1051,900,768,390,1366]){
      frame.style.width=width+'px';f.resize(width,810);await sleep(330);
      assert.equal(view.matches(':modal'),width<768);
      assert.equal(view.querySelector('.gc-side'),null);
      assert.equal($('#message').value,'原来单聊里的草稿');assert.equal(draft.value,'请再检查一次手机上的显示效果。');
      if(width>=768){
        accessible('#message');accessible('#send');
        assert.ok($('#shell').getBoundingClientRect().right<=view.getBoundingClientRect().left+1);
      }
      for(const selector of ['.gc-dock-title select','.gc-dock-close','.gc-dock-head .chip-btn','.gc-input-box textarea','.gc-input-box button'])accessible(selector);
      for (const selector of ['.gc-compose-mode','.gc-pick-files','.gc-compose-tools > button:not(.gc-dictate)','.gc-dictate']) accessible(selector);
      assert.ok(view.scrollWidth<=view.clientWidth+1,'group overflow '+width);
      if (process.env.CRAB_WEB_DOCK_SHOTS && [1366,390].includes(width)) {
        const {x,y}=frame.getBoundingClientRect();
        await require('electron').ipcRenderer.invoke('dock-test-shot',{x,y,width,height:810});
      }
    }
    $('#desk-group-chat').click();
    assert.ok(view.hidden && !view.open && !doc.body.classList.contains('group-split'));
    $('#desk-group-chat').click();
    await waitFor(()=>$('.gc-input-box textarea')?.value===draft.value && view.open,'draft remains');
    f.key('Escape',{},$('.gc-input-box textarea'));
    assert.ok(view.hidden && !view.open && !doc.body.classList.contains('group-split'));
    assert.equal($('#message').value,'原来单聊里的草稿');
    f.close();pass('宽屏群聊并排、手机全屏、跨尺寸切换、独立草稿及关闭恢复');
  }
  {
    const group={id:'desk',name:'协作',cwd:'/fixture',members:[{id:'m',name:'执行',engineType:'agent',engineId:'codex'}]};
    let current='',closed=false;
    const f=await boot({width:320,voice:true,groupRpc(action,p){
      assert.notEqual(action,'group.profile');
      if(action==='group.list')return [group];
      if(action==='group.messages')return {running:false,messages:[]};
      if(['group.roles.list','group.engines'].includes(action))return [];
      assert.equal(p.groupId,'desk');
      if(action==='group.efforts')return [{id:'m',name:'执行',ref:'codex:test',allowed:['low','high'],label:'Codex',current}];
      if(action==='group.effort'){assert.equal(p.ref,'codex:test');current=p.value;return current;}
      if(action==='group.tools'){
        if(p.op==='list')return ['demo'];
        if(p.op==='start')return {id:'sample',tools:[{name:'demo',fields:[]}]};
        assert.equal(p.id,'sample');
        if(p.op==='call')return {text:'本次工具核对成功'};
        if(p.op==='end'){closed=true;return true;}
      }
      throw Error(action);
    }});
    const {$,w}=f,button=t=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===t);
    await waitFor(()=>f.sent.some(p=>p.t==='client_hello'),'group workbench paired');
    f.state({capabilities:{groupChat:1,groupWork:1,groupDesk:1,operations:2,uploads:2,binaryUpload:1},workspace:'/fixture'});
    await waitFor(()=>!$('#phone-group-chat').hidden,'connected');
    $('#phone-group-chat').click();
    await waitFor(()=>button('工具与思考'),'open remote workbench');
    button('工具与思考').click();
    await waitFor(()=>$('.wb .wb-track input'),'member slider');
    assert.ok(!button('个人偏好')&&!button('应用更新'));
    const slider=$('.wb .wb-track input');assert.equal(slider.max,'1');
    slider.value=1;slider.dispatchEvent(new w.Event('change'));
    await waitFor(()=>current==='high','remote effort');
    button('工具与插件').click();await waitFor(()=>button('demo'),'list plugin');
    button('demo').click();await waitFor(()=>button('执行一次'),'start');
    button('执行一次').click();await waitFor(()=>button('插入群聊草稿'),'read result');
    button('插入群聊草稿').click();
    await waitFor(()=>closed&&$('.gc-input-box textarea').value==='本次工具核对成功','tool cleanup');
    assert.equal($('#message').value,'');assert(!f.sent.some(x=>x.action==='group.send'));
    f.close();pass('配对群聊工作台按成员调整思考、工具预览和插入草稿，关闭释放工具且不开放个人和更新设置');
  }
  for (const width of [320,375]) {
    const groups = [];
    const messages = Array.from({length:120},(_,i)=>({id:'line-'+i,role:'member',senderName:'编辑',text:'第 '+i+' 条消息，查看此前的讨论记录。'}));
    const role = {id:'expert-editor',name:'编辑专家',badge:'编辑',prompt:'校对文稿',color:'#654321'};
    const f = await boot({width,height:700,voice:true,groupRpc(action,payload) {
      if (action==='group.list') return groups;
      if (action==='group.messages') return {running:false,messages:payload.id==='new-team'?messages:[]};
      if (action==='group.roles.list') return [role];
      if (action==='group.engines') return [{engineType:'model',engineId:'editor',name:'编辑'}];
      if (action==='group.create') {const group={...payload,id:'new-team',members:payload.members.map((m,i)=>({...m,id:'editor-'+i}))};
        group.members.push({...group.members[0],id:'editor-extra',name:'复核',isLeader:false});groups.push(group);return group;}
      if (action==='group.update') {Object.assign(groups[0],payload.patch,{saved:true});return groups[0];}
      throw Error('Unexpected narrow viewport action '+action);
    }});
    const w=f.w, doc=w.document, frame=w.frameElement;
    frame.style.cssText='width:'+width+'px;height:700px;border:0;';
    // The general harness mocks dialogs and does not load CSS from the network.
    // Restore real modal hit testing and load the same stylesheets as the phone page.
    w.HTMLDialogElement.prototype.showModal=HTMLDialogElement.prototype.showModal;
    w.HTMLDialogElement.prototype.close=HTMLDialogElement.prototype.close;
    for (const link of doc.querySelectorAll('link[rel=stylesheet]')) {
      const file=link.getAttribute('href').split('?')[0], style=doc.createElement('style');
      style.textContent=fs.readFileSync(path.join(root,file),'utf8'); link.replaceWith(style);
    }
    const hit = node => {
      const r=node.getBoundingClientRect(), x=r.x+r.width/2,y=r.y+r.height/2;
      assert.ok(r.width>0 && r.height>0 && x>=0 && x<=width && y>=0 && y<=700 && node.contains(doc.elementFromPoint(x,y)),
        'Control outside phone viewport '+width+' '+node.className+' '+node.tagName+' '+JSON.stringify(r.toJSON()));
    };
    await waitFor(()=>f.sent.some(p=>p.t==='client_hello'),'phone ready');
    f.state({capabilities:{groupChat:1,groupWork:1,operations:2,uploads:2,binaryUpload:1},workspace:'/fixture'});
    await waitFor(()=>!f.$('#phone-group-chat').hidden,'paired group feature');
    f.$('#phone-group-chat').click();
    await waitFor(()=>f.$('.gc-empty .btn'),'first group entry');
    hit(f.$('.gc-empty .btn'));f.$('.gc-empty .btn').click();
    await waitFor(()=>f.$('dialog.desktop-modal[open] .gc-role-select'),'expert role');
    const select=f.$('.gc-role-select'), form=select.closest('dialog');
    select.scrollIntoView({block:'center'});hit(select);assert.equal(select.value,role.id);
    const save=form.querySelector('button.primary');save.scrollIntoView({block:'center'});hit(save);save.click();
    await waitFor(()=>f.$('#group-chat-view').dataset.groupId==='new-team','created group');
    assert.equal(groups[0].executionMode,'confirm');assert.equal(groups[0].saveClaudeQuota,true);assert.equal(groups[0].members[0].roleId,role.id);
    const edit=[...doc.querySelectorAll('.gc-settings button')].find(b=>b.textContent==='管理成员与分工');
    edit.click();
    await waitFor(()=>doc.querySelectorAll('dialog.desktop-modal[open] .gc-role-select').length===2,'two members sharing one model');
    f.$('dialog.desktop-modal[open] button.primary').click();
    await waitFor(()=>groups[0].saved&&!f.$('dialog.desktop-modal[open]'),'member edit saved');
    assert.deepEqual(groups[0].members.map(m=>m.id),['editor-0','editor-extra']);
    await sleep(180);
    hit(f.$('.gc-input-box textarea'));hit(f.$('.gc-pick-files'));hit(f.$('.gc-dictate'));hit(f.$('.gc-compose-mode'));
    const mention=f.$('.gc-input-box textarea');
    mention.value='@';mention.dispatchEvent(new w.Event('input'));
    assert.equal(doc.querySelectorAll('.gc-member-option').length,2);
    const second=doc.querySelectorAll('.gc-member-option')[1];
    hit(second);second.click();
    assert.ok(mention.value.startsWith('@'+groups[0].members[1].name));
    mention.value='';mention.dispatchEvent(new w.Event('input'));
    const feed=f.$('.gc-messages');
    assert.ok(feed.clientHeight>100 && feed.scrollHeight-feed.clientHeight-feed.scrollTop<2);
    feed.scrollTop=100;
    messages.push({id:'additional',role:'member',senderName:'编辑',text:'补充回复'});
    await waitFor(()=>f.$('[data-id=additional]'),'new message during reading',5500);
    assert.equal(feed,f.$('.gc-messages'));assert.ok(Math.abs(feed.scrollTop-100)<2);
    const alternate={...groups[0],id:'other-team',name:'另一群'};
    groups.splice(0,1,alternate);
    await waitFor(()=>f.$('#group-chat-view').dataset.groupId==='other-team','removed group replaced',5500);
    assert.equal(f.$('.gc-input-box textarea').value,'');
    hit(f.$('.gc-settings summary'));f.$('.gc-settings summary').click();
    const remove=[...f.$('.gc-toolbar-btns').querySelectorAll('button')].find(btn=>btn.textContent==='删除群聊');
    remove.scrollIntoView({block:'nearest'});hit(remove);
    f.$('.gc-dock-close').click();
    const peerKey='long-session';
    f.history=Array.from({length:120},(_,i)=>({type:'user',uuid:'history-'+i,history:true,message:{content:'单聊历史 '+i}}));
    f.convs.push({key:peerKey,title:'单聊滚动验收',sessionId:peerKey,running:false});
    f.state();
    f.$('#menu').click();
    const conversation=[...doc.querySelectorAll('#conversations button')].find(b=>b.textContent.includes('单聊滚动验收'));
    conversation.click();
    await waitFor(()=>f.$('#thread').textContent.includes('单聊历史 119'),'loaded full individual chat');
    const one=f.$('#chat-scroll');
    await waitFor(()=>one.scrollTop>0 && one.scrollHeight-one.clientHeight-one.scrollTop<2,'individual history at bottom');
    one.scrollTop=125;one.dispatchEvent(new w.Event('scroll'));
    f.event({type:'assistant',message:{id:'new-peer-answer',content:[{type:'text',text:'单聊补充回复'}]}},peerKey);
    await waitFor(()=>f.$('#thread').textContent.includes('单聊补充回复'),'new message in individual chat');
    assert.ok(Math.abs(one.scrollTop-125)<2,'individual chat jumped while reading');
    f.$('#jump-bottom').click();
    await waitFor(()=>one.scrollHeight-one.clientHeight-one.scrollTop<2,'individual jump to bottom');
    f.close();pass('真实 '+width+'px 群聊布局、建群分工、群聊与单聊历史滚动及删除同步');
  }
  {
    const member = {id:'dev',name:'Codex',roleId:'fullstack-dev',roleName:'开发',engineId:'codex',engineType:'agent',engineLabel:'Codex',isLeader:true};
    const groups = ['a','b'].map(id => ({id,name:'Group '+id,members:[member],cwd:'/fixture/group-'+id}));
    const role = {id:'fullstack-dev',name:'开发',color:'#654321'};
    const replies = {};
    let running = false, copied, pendingSend, shared;
    const f = await boot({voice:true, groupRpc(action, payload) {
      if (action === 'group.list') return groups;
      if (action === 'group.roles.list') return [role];
      if (action === 'group.engines') return [{engineType:'agent',engineId:'codex',name:'Codex'}];
      if (action === 'group.messages') return {messages:replies[payload.id] || [], running,runId:running?'run-1':null};
      if (action === 'group.send') {
        pendingSend = payload;
        if (payload.text === '后台测试') {
          Object.defineProperty(f.w.document,'hidden',{configurable:true,value:true});
          f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
          Object.defineProperty(f.w.document,'hidden',{configurable:true,value:false});
        }
        return {groupApproval:'fixture-once'};
      }
      if (action === 'group.confirm') {
        assert.equal(payload.groupApproval,'fixture-once');
        replies[pendingSend.groupId]=[
          {id:'r1',memberId:'dev',role:'member',senderName:'Codex',kind:'error',text:'测试：没有回复正文'},
          {id:'r2',memberId:'dev',role:'member',senderName:'Codex',kind:'execution',text:'[报告](./out/report.txt) · [无效路径](../private/test)',
            artifacts:[{type:'file',relPath:'out/project.zip'},{type:'file',relPath:'../private/test'}]},
        ];
        running = true;
        return {ok:true,accepted:true};
      }
      if (action === 'group.stop') { assert.equal(payload.runId,'run-1'); running=false; return true; }
      if (action === 'group.create') {const group={...payload,id:'c'};groups.push(group);return group;}
      throw Error('unexpected group action '+action);
    }});
    const view=()=>f.$('#group-chat-view');
    const input=()=>f.$('.gc-input-box textarea');
    const draft=text=>{ input().value=text; input().dispatchEvent(new f.w.Event('input')); };
    const select=async index=>{
      const picker=f.$('.gc-dock-title select');
      picker.selectedIndex=index;
      const id=picker.value;
      picker.dispatchEvent(new f.w.Event('change'));
      await waitFor(()=>view().dataset.groupId===id,'select group');
    };
    Object.defineProperty(f.w.navigator,'clipboard',{configurable:true,value:{writeText:async text=>{copied=text;}}});
    Object.defineProperties(f.w.navigator,{canShare:{configurable:true,value:()=>true},share:{configurable:true,value:async({files})=>{shared=files[0];}}});
    assert.equal(f.$('#phone-group-chat').hidden,true);
    await waitFor(()=>f.sent.some(p=>p.t==='client_hello'),'authenticated relay');
    f.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload','binary-download','voice-text']});
    f.state({capabilities:{groupChat:1,operations:2,uploads:2,binaryUpload:1,binaryDownload:1}, workspace:'/fixture'});
    await waitFor(()=>!f.$('#phone-group-chat').hidden,'group feature advertised');
    f.$('#phone-group-chat').click();
    await waitFor(input,'group chat loaded');
    draft('draft A'); await select(1); assert.equal(input().value,''); draft('draft B');
    await select(0); assert.equal(input().value,'draft A');
    f.key('Enter',{},input());
    await waitFor(()=>f.$('.gc-msg.is-error'),'visible group failure');
    assert.ok(f.$('.gc-row[data-id="r1"] .gc-avatar svg'));
    f.$('.gc-msg.is-error .gc-copy').click();await waitFor(()=>copied===replies.a[0].text,'copy group message');
    const outputRow = f.$('.gc-row[data-id="r2"]');
    assert.equal(outputRow.querySelectorAll('.file-download').length,2);
    assert.equal(outputRow.querySelector('.gc-msg-body a:nth-of-type(2)').hasAttribute('href'),false);
    outputRow.querySelector('.gc-msg-body .file-download').click();
    const reportRequest=f.sent.findLast(p=>p.t==='download');
    assert.equal(reportRequest.path,'out/report.txt');assert.equal(reportRequest.cwd,'/fixture/group-a');
    const panel = view().querySelector('.phone-download');
    [...panel.querySelectorAll('button')].find(b=>b.textContent==='取消').click();
    outputRow.querySelector('.gc-art-path .file-download').click();
    const zip=f.sent.findLast(p=>p.t==='download');
    assert.equal(zip.path,'out/project.zip');assert.equal(zip.cwd,'/fixture/group-a');
    await select(1);
    f.receive({t:'download_ready',reqId:zip.reqId,name:'project.zip',size:2,mime:'application/zip'});
    const frame=f.w.TTTransport.encodeFrame({t:'download_chunk',to:'phone',reqId:zip.reqId,seq:0,offset:0,last:true},new f.w.Uint8Array([1,2]));
    f.sockets.at(-1).dispatchEvent(new f.w.MessageEvent('message',{data:frame.buffer}));
    assert.equal(panel.querySelector('progress').value,2);assert.ok(view().contains(panel));
    f.receive({t:'download_complete',reqId:zip.reqId});
    [...panel.querySelectorAll('button')].find(b=>b.textContent==='保存到手机').click();
    await waitFor(()=>shared?.name==='project.zip','save group delivery');assert.equal(shared.size,2);
    await select(0);
    assert.ok(input().disabled);[...view().querySelectorAll('button')].find(b=>b.textContent==='停止').click();
    await waitFor(()=>!running,'stop matched group run');
    await waitFor(()=>!input().disabled,'group ready for input');
    draft('后台测试'); f.key('Enter',{},input());
    await waitFor(()=>pendingSend.text==='后台测试' && !input().disabled,'backgrounded approval expired');
    assert.equal(f.sent.filter(p=>p.action==='group.confirm').length,1);
    f.$('.gc-dock-head .chip-btn').click();await waitFor(()=>f.$('dialog.desktop-modal[open] .gc-modal-stack'),'create group dialog');
    assert.ok(view().open);
    const modal=f.$('dialog.desktop-modal[open]');
    const choose=modal.querySelector('input[type=checkbox]');if(!choose.checked)choose.click();
    [...modal.querySelectorAll('button')].find(b=>b.textContent==='创建群聊').click();
    await waitFor(()=>groups.length===3,'group created');
    f.state({capabilities:{}});assert.equal(view().open,false);assert.equal(f.$('#desk-group-chat').hidden,true);
    assert.equal(panel.parentElement,f.w.document.body);
    pass('群聊能力协商、独立草稿、确认离开后失效、错误/图标/复制、成品按群目录下载保存、停止及新建');
    f.close();
  }
  let f = await boot({historyDelay:180});
  assert.equal(f.sockets[0].url,'wss://crab.test/tt/ws/phone');
  await waitFor(()=>/历史回复/.test(f.$('#thread').textContent),'初始历史消息显示');
  assert.equal(f.$('#login').hidden,true); assert.match(f.$('#thread').textContent,/历史回复/);
  assert.equal(f.$('.usage-bar').getAttribute('aria-valuenow'),'28');
  pass('Cookie 登录检查、wss 路径、state/open/history 和额度');

  f.event({type:'system',subtype:'init',model:'Claude Opus'});
  f.event({type:'stream_event',event:{type:'message_start',message:{id:'stream-1'}}});
  f.event({type:'stream_event',event:{type:'content_block_start',index:0,content_block:{type:'thinking'}}});
  f.event({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'thinking_delta',thinking:'认真想一想'}}});
  f.event({type:'stream_event',event:{type:'content_block_start',index:1,content_block:{type:'text'}}});
  f.event({type:'stream_event',event:{type:'content_block_delta',index:1,delta:{type:'text_delta',text:'流式'}}});
  await sleep(60);
  assert.match(f.$('#thread').textContent,/流式/); assert.match(f.$('.thinking-body').textContent,/认真/);
  const assistant = {type:'assistant',message:{id:'stream-1',content:[{type:'thinking',thinking:'认真想一想'},{type:'text',text:'流式完整回复'}]}};
  f.event(assistant); f.event(assistant);
  assert.equal([...f.w.document.querySelectorAll('.md')].filter(e=>e.textContent.trim()==='流式完整回复').length,1);
  assert.equal(f.$('.streaming-caret'),null);
  pass('流式文字/思考、完整回复补齐与 message.id 去重');

  f.event({type:'assistant',message:{id:'tool-message',content:[{type:'tool_use',id:'agent',name:'mcp__helpers__run_agent',input:{agent:'cursor',model:'cursor-grok-4.6-high-fast',task:'检查手机布局'}},{type:'tool_use',id:'bash',name:'Bash',input:{command:'echo test'}}]}});
  f.event({type:'user',message:{content:[{type:'tool_result',tool_use_id:'bash',content:'成功'}]}});
  assert.match(f.$('.tname').textContent,/Cursor · cursor-grok/); assert.ok(f.$('.ticon.logo svg'));
  assert.equal(f.w.document.querySelectorAll('.tool.done').length,1);
  assert.match(f.$('.tool-result').textContent,/成功/);
  f.event({type:'assistant',message:{id:'nested',content:[{type:'text',text:'助手的进度'}]},parent_tool_use_id:'agent'});
  assert.match(f.$('.tool-children').textContent,/助手的进度/);
  f.event({type:'assistant',message:{id:'todo',content:[{type:'tool_use',id:'todo',name:'TodoWrite',input:{todos:[{status:'completed',content:'第一步'},{status:'in_progress',content:'第二步',activeForm:'正在第二步'}]}}]}});
  assert.equal(f.w.document.querySelectorAll('#thread .todos li').length,2);
  pass('工具输入/结果、Cursor logo、子助手事件和 TodoWrite');

  f.event({type:'control_request',request_id:'auto-allowed',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo auto'}}});
  assert.equal(f.$('#permission-dialog').open,false);
  f.event({type:'control_request',request_id:'permission-1',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo approved'}}});
  assert.equal(f.$('#permission-dialog').open,false);
  f.convs[0].perms=['permission-1']; f.convs[0].running=true;
  f.receive({t:'state',active:'a',convs:f.convs,sessions:[]});
  assert.equal(f.$('#permission-dialog').open,true);
  f.deferPermission = true; f.$('#allow').click();
  const perm = f.sent.at(-1);
  assert.deepEqual([perm.t,perm.convKey,perm.requestId,perm.allow],['permission','a','permission-1',true]);
  assert.equal(f.$('#allow').disabled,true);
  f.receive({t:'ack',reqId:perm.reqId,ok:false,error:'暂时无法确认'});
  assert.equal(f.$('#allow').disabled,false); assert.match(f.$('#permission-error').textContent,/暂时/);
  f.$('#deny').click(); f.ack(f.sent.at(-1));
  assert.equal(f.$('#permission-dialog').open,false);
  pass('权限必须匹配 state.perms；允许/拒绝、重复点击防护、失败回执恢复');
  f.convs[0].perms=['permission-2'];
  f.receive({t:'state',active:'a',convs:f.convs,sessions:[]});
  assert.equal(f.$('#permission-dialog').open,false);
  f.event({type:'control_request',request_id:'permission-2',request:{subtype:'can_use_tool',tool_name:'Bash',input:{command:'echo second'}}});
  assert.equal(f.$('#permission-dialog').open,true);
  f.convs[0].perms=[];
  f.receive({t:'state',active:'a',convs:f.convs,sessions:[]});
  assert.equal(f.$('#permission-dialog').open,false);
  pass('state 先到与请求先到均可对账，电脑撤销权限后立即收起弹层');

  const ask = {questions:[{question:'选择主题？',options:[{label:'浅色',description:'明亮界面'},{label:'深色'}]}, {question:'需要哪些？',multiSelect:true,options:[{label:'文档'},{label:'代码'}]}]};
  const openPermission = (id,tool,input) => {
    f.convs[0].perms=[id]; f.state();
    f.event({type:'control_request',request_id:id,request:{subtype:'can_use_tool',tool_name:tool,input}});
  };
  openPermission('ask-card','AskUserQuestion',ask);
  assert.equal(f.$('#permission-title').textContent,'Claude 有问题想问你');
  assert.equal(f.$('#permission-input').hidden,true);
  assert.equal(f.$('#allow').textContent,'提交回答'); assert.equal(f.$('#deny').textContent,'跳过');
  const opts = () => [...f.w.document.querySelectorAll('#permission-content .q-opt')];
  opts()[0].click(); opts()[1].click();
  assert.equal(opts()[0].getAttribute('aria-pressed'),'false'); assert.equal(opts()[1].getAttribute('aria-pressed'),'true');
  opts()[2].click(); opts()[3].click(); opts()[2].click();
  f.state(); // Frequent state updates must preserve answers and the input node.
  assert.equal(opts()[3].getAttribute('aria-pressed'),'true');
  const own = f.$('#permission-content input');
  own.value='自定义主题'; own.dispatchEvent(new f.w.Event('input'));
  f.$('#permission-later').click(); f.$('#permission-reminder').click();
  assert.equal(f.$('#permission-content input').value,'自定义主题');
  f.$('#permission-content input').value=''; f.$('#permission-content input').dispatchEvent(new f.w.Event('input'));
  f.$('#allow').click();
  let answer = f.sent.at(-1);
  assert.equal(JSON.stringify(answer.answers),JSON.stringify({'选择主题？':'深色','需要哪些？':'代码'}));
  assert.ok(opts().every(b=>b.disabled)); f.$('#allow').click(); assert.equal(f.sent.at(-1),answer);
  f.receive({t:'ack',reqId:answer.reqId,ok:false,error:'请重试'});
  assert.equal(opts()[3].disabled,false); assert.match(f.$('#permission-error').textContent,/重试/);
  f.$('#allow').click(); f.ack(f.sent.at(-1)); assert.equal(f.$('#permission-dialog').open,false);
  pass('AskUserQuestion 单选、多选、草稿跨刷新/稍后恢复、清空自填恢复选项、提交与失败重试');

  openPermission('ask-own','AskUserQuestion',ask);
  opts()[2].click(); opts()[3].click();
  const inputNode=f.$('#permission-content input');
  inputNode.value='<script>我的答案</script>'; inputNode.dispatchEvent(new f.w.Event('input'));
  f.receive({t:'agent',online:false});
  assert.equal(inputNode.disabled,true); assert.equal(f.$('#allow').disabled,true);
  f.receive({t:'agent',online:true}); f.state();
  await waitFor(()=>f.$('#thread').getAttribute('aria-busy') === 'false','重连后历史同步');
  assert.equal(f.$('#permission-content input'),inputNode); assert.equal(inputNode.disabled,false);
  f.$('#permission-content input').value='我的答案'; f.$('#permission-content input').dispatchEvent(new f.w.Event('input'));
  f.$('#allow').click(); assert.equal(f.sent.at(-1).answers['选择主题？'],'我的答案'); assert.equal(f.sent.at(-1).answers['需要哪些？'],'文档, 代码'); f.ack(f.sent.at(-1));
  openPermission('ask-skip','AskUserQuestion',ask); f.$('#deny').click();
  assert.equal(f.sent.at(-1).allow,false); assert.equal(f.sent.at(-1).answers,undefined); f.ack(f.sent.at(-1));
  pass('AskUserQuestion 自己输入与跳过使用对应回答');

  openPermission('plan-card','ExitPlanMode',{plan:'## 执行步骤\n\n- **运行测试**\n\n<script>window.planInjected=true</script><img src="https://invalid.test/track">'});
  assert.equal(f.$('#permission-title').textContent,'Claude 制定了执行计划');
  assert.match(f.$('#permission-content h2').textContent,/执行步骤/); assert.equal(f.$('#permission-content strong').textContent,'运行测试');
  assert.equal(f.$('#permission-content img, #permission-content script'),null); assert.equal(f.w.planInjected,undefined);
  assert.equal(f.$('#allow').textContent,'批准并开始执行'); assert.equal(f.$('#deny').textContent,'继续完善计划');
  f.$('#deny').click(); assert.equal(f.sent.at(-1).allow,false); f.ack(f.sent.at(-1));
  openPermission('plan-allow','ExitPlanMode',{plan:'运行测试'}); f.$('#allow').click();
  assert.equal(f.sent.at(-1).allow,true); f.ack(f.sent.at(-1));
  openPermission('generic-after-plan','Bash',{command:'echo fixture'});
  assert.equal(f.$('#permission-content').textContent,''); assert.equal(f.$('#permission-input').hidden,false);
  assert.equal(f.$('#allow').textContent,'允许'); f.convs[0].perms=[]; f.state();
  pass('ExitPlanMode 安全 Markdown、批准/继续完善与普通权限恢复');

  f.event({type:'result',subtype:'success',duration_ms:62000,num_turns:3,total_cost_usd:.0123,usage:{output_tokens:1250}});
  assert.match(f.$('.turn-foot').textContent,/1 分 2 秒.*3 步.*1.3k tokens.*0.0123/);
  assert.equal(f.$('#live-status').hidden,true);
  f.input('手机消息'); f.submit(); await sleep(20);
  assert.equal([...f.w.document.querySelectorAll('.bubble')].filter(e=>e.textContent==='手机消息').length,1);
  const send = f.sent.find(p=>p.t==='send');
  f.receive({t:'user',convKey:'a',text:'手机消息',uuid:'own-' + send.reqId});
  assert.equal([...f.w.document.querySelectorAll('.bubble')].filter(e=>e.textContent==='手机消息').length,1);
  f.$('#live-stop').click(); await sleep(20); assert.equal(f.$('#live-status').hidden,true);
  pass('结果统计、乐观消息与广播去重、中断回执');

  f.event({type:'assistant',message:{id:'xss',content:[{type:'text',text:'<img src="https://evil.test/x" onerror="window.hacked=1"><script>window.hacked=1</script><a href="javascript:alert(1)">链接</a><style>body{display:none}</style>安全文字'}]}});
  assert.equal(f.$('.md img'),null); assert.equal(f.$('.md script'),null); assert.equal(f.$('.md style'),null); assert.equal(f.w.hacked,undefined);
  assert.equal(f.$('.md a[href^="javascript:"]'),null);
  pass('Markdown 注入清洗和远程图片隔离');

  f.input('未发送的草稿');
  f.receive({t:'agent',online:false});
  assert.equal(f.$('#send').disabled,true); assert.equal(f.$('#message').value,'未发送的草稿');
  f.deferOpen = true; f.receive({t:'agent',online:true});
  assert.equal(f.$('#send').disabled,true); f.state();
  const open = f.sent.at(-1); assert.equal(open.t,'open');
  f.event({type:'assistant',message:{id:'after-open',content:[{type:'text',text:'打开期间的新消息'}]}});
  f.openReply(open,[...history,{type:'assistant',history:true,message:{id:'after-open',content:[{type:'text',text:'打开期间的新消息'}]}}]);
  assert.equal([...f.w.document.querySelectorAll('.md')].filter(e=>e.textContent.trim()==='打开期间的新消息').length,1);
  assert.equal(f.$('#message').value,'未发送的草稿');
  pass('电脑离线禁发、草稿保留、history 与实时事件交错去重');

  f.event({type:'result',duration_ms:1,num_turns:1,usage:{output_tokens:1}});
  f.deferSend=true; f.input('结果先到的消息'); f.submit();
  const late=f.sent.at(-1);
  f.event({type:'result',duration_ms:2,num_turns:1,usage:{output_tokens:1}});
  f.ack(late);
  assert.equal(f.$('#live-status').hidden,true);
  pass('迟到的 send ack 不会重新启动已经结束的状态行');

  f.input('断线中的消息'); f.submit();
  const sendCount=f.sent.filter(p=>p.t==='send').length;
  f.sockets.at(-1).close();
  assert.match(f.$('#thread').textContent,/尚未确认/); assert.equal(f.$('#send').disabled,true);
  await sleep(650);
  assert.ok(f.sockets.length>=2); assert.equal(f.sent.filter(p=>p.t==='send').length,sendCount);
  assert.ok(f.sent.at(-1).t==='open'); assert.ok(f.timers.includes(500));
  pass('断线自动重连、重新 open、发送操作不自动重试');
  f.authed=false; f.sockets.at(-1).close(); await sleep(650);
  assert.equal(f.$('#login').hidden,false);
  pass('连接失效后 401 回到登录页'); f.close();

  f=await boot();
  f.convs.push({key:'b',title:'第二个对话',sessionId:'session-b',running:false});
  f.receive({t:'state',active:'a',convs:f.convs,sessions:[]});
  f.deferOpen=true;
  f.$('#menu').click();
  [...f.w.document.querySelectorAll('#conversations button')].find(b=>b.textContent.includes('第二个对话')).click();
  const openB=f.sent.at(-1);
  f.$('#menu').click();
  [...f.w.document.querySelectorAll('#conversations button')].find(b=>b.textContent.includes('测试对话')).click();
  const openA=f.sent.at(-1);
  f.openReply(openA,history);
  f.openReply(openB,[{type:'user',history:true,uuid:'b-only',message:{content:'另一个对话独有的内容'}}]);
  assert.equal(f.$('#chat-title').textContent,'测试对话');
  assert.ok(!f.$('#thread').textContent.includes('另一个对话独有的内容'));
  pass('快速切换对话，迟到的 history 不串线'); f.close();

  f=await boot({failConnect:7,fastBackoff:true});
  await sleep(100);
  assert.deepEqual(f.reconnectDelays.slice(0,7),[500,1000,2000,4000,8000,10000,10000]);
  pass('重连指数退避，最大等待严格不超过 10 秒'); f.close();

  f=await boot({authed:false,http:true});
  assert.equal(f.$('#login').hidden,false);
  f.$('#password').value='wrong'; f.$('#login-form').dispatchEvent(new f.w.Event('submit',{cancelable:true})); await sleep(20);
  assert.match(f.$('#login-error').textContent,/密码不对/);
  f.$('#password').value='rate-limit'; f.$('#login-form').dispatchEvent(new f.w.Event('submit',{cancelable:true})); await sleep(20);
  assert.match(f.$('#login-error').textContent,/一分钟/);
  f.$('#password').value='test-only-password'; f.$('#login-form').dispatchEvent(new f.w.Event('submit',{cancelable:true})); await sleep(40);
  assert.equal(f.$('#password').value,''); assert.equal(f.sockets[0].url,'ws://crab.test/tt/ws/phone');
  assert.equal(f.w.localStorage.getItem('tt.password'),null);
  pass('登录失败/限流/成功、HTTP 使用 ws、不保存密码'); f.close();

  f=await boot({empty:true});
  f.deferSend=true; f.input('首条消息'); f.submit();
  const firstSend=f.sent.at(-1);
  f.event({type:'assistant',message:{id:'new-answer',content:[{type:'text',text:'比回执更早的回复'}]}},'new-key');
  f.event({type:'result',duration_ms:10,num_turns:1,usage:{output_tokens:4}},'new-key');
  f.ack(firstSend,{convKey:'new-key'});
  assert.match(f.$('#thread').textContent,/比回执更早的回复/);
  assert.equal(f.$('#live-status').hidden,true);
  f.receive({t:'user',convKey:'new-key',text:'首条消息',uuid:'new-user'});
  assert.equal([...f.w.document.querySelectorAll('.bubble')].filter(e=>e.textContent==='首条消息').length,1);
  pass('新对话的回复与结果早于 ack，也不会丢内容或重启任务'); f.close();

  f=await boot({initialStatus:503}); assert.equal(f.$('#login').hidden,false); assert.match(f.$('#login-error').textContent,/连不上/);
  pass('服务暂不可用时不会卡在启动画面'); f.close();

  f=await boot({demo:true,dark:true});
  assert.equal(f.requests.length,0); assert.equal(f.sockets.length,0);
  assert.equal(f.$('#demo-badge').hidden,false); assert.ok(f.$('.ticon.logo svg'));
  await sleep(4700); assert.equal(f.$('#permission-dialog').open,true);
  f.$('#deny').click(); assert.equal(f.$('#permission-dialog').open,false);
  f.$('[data-theme="light"]').click(); assert.equal(f.w.localStorage.getItem('tt.theme'),'light');
  assert.equal(f.w.document.documentElement.dataset.theme,'light');
  assert.equal(f.requests.length,0);
  pass('演示完整场景、权限弹层、主题记忆，全程零 HTTP/WS'); f.close();

  f=await boot({authed:false,holdConnect:true,holdState:true,deferOpen:true});
  f.$('#password').value='test-only-password'; f.$('#login-form').dispatchEvent(new f.w.Event('submit',{cancelable:true})); await sleep(20);
  f.input('连接期间的草稿'); f.submit();
  assert.equal(f.$('#send').disabled,true); assert.equal(f.sent.length,0);
  assert.match(f.$('#composer-hint').textContent,/正在连接电脑…/);
  f.sockets[0].connect(); f.submit();
  assert.equal(f.$('#send').disabled,true); assert.equal(f.sent.length,0);
  assert.match(f.$('#composer-hint').textContent,/正在连接电脑…/);
  f.state();
  assert.equal(f.$('#chat-title').textContent,'测试对话'); assert.equal(f.$('.empty'),null);
  assert.ok(f.$('.history-loading')); assert.equal(f.$('#thread').getAttribute('aria-busy'),'true');
  assert.equal(f.$('#send').disabled,true); assert.equal(f.$('#message').value,'连接期间的草稿');
  f.openReply(f.sent.at(-1));
  assert.match(f.$('#thread').textContent,/历史回复/); assert.equal(f.$('#thread').getAttribute('aria-busy'),'false');
  assert.equal(f.$('#send').disabled,false);
  pass('登录后 WS/state/history 分阶段禁发、连接提示、历史加载状态和草稿保留'); f.close();

  const twoConvs=[{key:'a',sessionId:'session-a',title:'电脑当前对话'},{key:'b',sessionId:'session-b',title:'记住的对话'}];
  f=await boot({convs:twoConvs,savedActive:'b',deferOpen:true});
  assert.equal(f.$('#chat-title').textContent,'记住的对话'); assert.equal(f.sent[0].convKey,'b');
  assert.equal(f.$('.empty'),null); assert.ok(f.$('.history-loading'));
  f.state(); f.state(); assert.equal(f.sent.filter(p=>p.t==='open').length,1);
  f.event({type:'assistant',message:{id:'during-load',content:[{type:'text',text:'载入期间到达的回复'}]}},'b');
  f.openReply(f.sent[0]);
  assert.match(f.$('#thread').textContent,/历史回复.*载入期间到达的回复/s);
  pass('记住的 active 优先、慢 history 不显示空状态、重复 state 不重复 open、实时消息合并'); f.close();

  for (const options of [{savedActive:'deleted-key',savedSession:'session-b'}, {savedActive:'session-b'}, {active:'session-b'}]) {
    f=await boot({...options,deferOpen:true});
    const p=f.sent.at(-1);
    assert.equal(p.t,'open'); assert.equal(p.sessionId,'session-b'); assert.equal(p.cwd,'/history-workspace');
    assert.equal(p.convKey,undefined); assert.equal(f.$('#chat-title').textContent,'另一段历史'); assert.equal(f.$('.empty'),null);
    f.openReply(p); f.state();
    assert.equal(f.$('#chat-title').textContent,'另一段历史'); assert.match(f.$('#thread').textContent,/历史回复/);
    assert.equal(f.w.localStorage.getItem('tt.activeSession'),'session-b');
    f.deferSend=true; f.input('接着历史对话发送'); f.submit();
    assert.equal(f.sent.at(-1).sessionId,'session-b'); assert.equal(f.sent.at(-1).cwd,'/history-workspace');
    f.close();
  }
  f=await boot({savedActive:'does-not-exist',convs:twoConvs,active:'b',historyDelay:180});
  assert.equal(f.$('#chat-title').textContent,'记住的对话'); assert.equal(f.sent[0].convKey,'b');
  await waitFor(()=>f.$('#thread').getAttribute('aria-busy')==='false','恢复有效会话的历史加载完成');
  assert.match(f.$('#thread').textContent,/历史回复/);
  pass('旧 key 失效后按 session 恢复、state.active 指向历史会话、彻底失效时选有效会话'); f.close();

  f=await boot({stateFirst:true,holdAgent:true,deferOpen:true});
  f.input('等待电脑在线');
  assert.equal(f.sent.length,0); assert.ok(f.$('.history-loading')); assert.equal(f.$('.empty'),null);
  assert.equal(f.$('#send').disabled,true);
  f.receive({t:'agent',online:true}); assert.equal(f.sent[0].t,'open');
  f.openReply(f.sent[0]); assert.equal(f.$('#send').disabled,false);
  pass('state 早于 agent 在线通知到达时仍会自动打开历史'); f.close();

  f=await boot(); f.deferOpen=true;
  f.$('#sessions button').click(); const historicalOpen=f.sent.at(-1);
  assert.equal(historicalOpen.sessionId,'session-b'); assert.equal(f.$('#chat-title').textContent,'另一段历史');
  assert.equal(f.$('.empty'),null);
  f.input('历史对话的草稿');
  f.convs.push({key:'live-b',sessionId:'session-b',title:'电脑激活后的历史标题',running:false}); f.state();
  f.event({type:'assistant',history:true,message:{id:'live-history',content:[{type:'text',text:'激活后的新记录'}]}},'live-b');
  f.openReply(historicalOpen);
  assert.equal(f.$('#chat-title').textContent,'电脑激活后的历史标题');
  assert.match(f.$('#thread').textContent,/历史回复.*激活后的新记录/s);
  assert.equal(f.$('#message').value,'历史对话的草稿');
  f.event({type:'user',history:true,uuid:'after-history',message:{content:'继续到达的消息'}},'live-b');
  assert.match(f.$('#thread').textContent,/继续到达的消息/);
  f.submit(); assert.equal(f.sent.at(-1).convKey,'live-b');
  pass('sessions 记录打开、历史加载中被电脑激活后沿用新 key、记录/草稿不丢失'); f.close();

  f=await boot({deferOpen:true});
  f.receive({t:'ack',reqId:f.sent[0].reqId,ok:false,error:'读取历史失败'});
  assert.equal(f.$('.empty'),null); assert.match(f.$('.notice').textContent,/重试/);
  f.input('失败时不发送'); f.submit(); assert.equal(f.sent.filter(p=>p.t==='send').length,0);
  f.$('.notice').click(); f.openReply(f.sent.at(-1));
  assert.match(f.$('#thread').textContent,/历史回复/); assert.equal(f.$('#send').disabled,false);
  pass('历史加载失败显示重试，成功后恢复发送'); f.close();

  f=await boot({fine:true}); f.input('键盘发送');
  assert.match(f.$('#composer-hint').textContent,/Enter 发送.*Shift\+Enter 换行/);
  assert.equal(f.key('Enter',{shiftKey:true}).defaultPrevented,false);
  assert.equal(f.key('Enter',{isComposing:true}).defaultPrevented,false);
  assert.equal(f.key('Enter',{keyCode:229}).defaultPrevented,false);
  f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionstart'));
  f.key('Enter'); f.key('Escape'); assert.equal(f.sent.filter(p=>p.t==='send').length,0);
  f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionend'));
  assert.equal(f.key('Enter').defaultPrevented,true); await sleep(20);
  assert.equal(f.sent.filter(p=>p.t==='send').length,1);
  // 运行中输入内容按 Enter：直接发出（插进当前任务），不会中断
  f.input('下一步草稿'); f.key('Enter'); await sleep(20);
  assert.equal(f.sent.filter(p=>p.t==='send').length,2); assert.equal(f.sent.at(-1).text,'下一步草稿'); assert.equal(f.$('#message').value,'');
  assert.equal(f.sent.filter(p=>p.t==='interrupt').length,0);
  f.key('Escape',{isComposing:true}); assert.equal(f.sent.filter(p=>p.t==='interrupt').length,0);
  f.key('Escape'); f.key('Escape',{repeat:true}); await sleep(20);
  assert.equal(f.sent.filter(p=>p.t==='interrupt').length,1);
  f.input('触屏按钮发送'); f.resize(820,1180,false); assert.equal(f.key('Enter').defaultPrevented,false);
  assert.equal(f.sent.filter(p=>p.t==='send').length,2);
  f.$('#send').click(); await sleep(20); assert.equal(f.sent.filter(p=>p.t==='send').length,3);
  pass('物理键盘 Enter/Shift+Enter、IME 防误发、运行中插入消息、Esc 中断、触屏 Enter 换行及按钮发送'); f.close();

  f=await boot({demo:true,width:390});
  f.input('切换尺寸也保留'); const card=f.$('.tool'); card.open=true;
  const thread=f.$('#thread').firstChild;
  f.$('#menu').click(); assert.equal(f.$('#drawer').dataset.mode,'modal');
  f.resize(820,1180);
  assert.equal(f.$('#drawer').open,true); assert.equal(f.$('#drawer').dataset.mode,'nonmodal');
  assert.equal(f.$('#drawer').getAttribute('role'),'navigation');
  assert.equal(f.w.document.body.classList.contains('sidebar-visible'),true);
  f.$('#close-drawer').click(); assert.equal(f.$('#drawer').open,false);
  f.resize(1180,820); assert.equal(f.$('#drawer').open,false);
  f.$('#menu').click(); assert.equal(f.$('#drawer').open,true);
  f.$('#conversations button').click(); assert.equal(f.$('#drawer').open,true);
  f.resize(1440,900,true); assert.equal(f.$('#drawer').open,true);
  f.resize(767,844,false); assert.equal(f.$('#drawer').open,false);
  assert.equal(f.$('#drawer').getAttribute('role'),'dialog'); assert.equal(f.$('#menu').getAttribute('aria-expanded'),'false');
  assert.equal(f.$('#thread').firstChild,thread); assert.equal(card.open,true); assert.equal(f.$('#message').value,'切换尺寸也保留');
  f.resize(768,1024); assert.equal(f.$('#drawer').open,true);
  f.resize(1199,900); assert.equal(f.$('#drawer').open,true);
  f.resize(1200,900); assert.equal(f.$('#drawer').open,true);
  await sleep(4600); assert.equal(f.$('#permission-dialog').open,true);
  assert.equal(f.requests.length,0); assert.equal(f.sockets.length,0);
  pass('手机/平板/电脑断点、横竖屏/拉伸、侧栏收起、非模态焦点模式、草稿/卡片保留及大屏权限弹层'); f.close();

  for (const [width,height] of [[390,844],[820,1180],[1440,900]]) {
    f=await boot({demo:true,file:true,width,height,fine:width>=1200});
    for (const el of f.w.document.querySelectorAll('script[src],link[rel="stylesheet"],link[rel="icon"]')) {
      const value=el.getAttribute('src') || el.getAttribute('href');
      assert.ok(value.startsWith('./')); assert.ok(fs.existsSync(path.resolve(root,value.split(/[?#]/)[0])));
    }
    f.$('#new-chat-top').click(); assert.ok(f.$('.empty .crab')); assert.equal(f.w.document.querySelectorAll('.suggestions button').length,4);
    f.$('.suggestion').click(); assert.equal(f.$('#send').disabled,false);
    assert.equal(f.requests.length,0); assert.equal(f.sockets.length,0);
    assert.equal(f.$('#drawer').open,width>=768);
    f.close();
  }
  pass('file:// demo 三尺寸启动、静态资源路径、空状态建议卡片和零联网');


  f=await boot({fine:true});
  f.convs[0].composer={current:{model:'opus',effort:'high',permissionMode:'default'},efforts:fixtureOptions.efforts};
  f.convs.push({key:'b',title:'第二个对话',sessionId:'session-b',running:false,composer:fixtureOptions});
  f.state();
  assert.match(f.$('#pill-model').textContent,/Opus/);
  assert.match(f.$('#pill-effort').textContent,/高/);
  assert.ok(!f.$('#pill-perm').classList.contains('warn'));
  f.input('A 草稿');
  f.$('#pill-model').click();
  [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('Haiku')).click();
  const delayed=f.sent.at(-1);
  assert.equal(delayed.convKey,'a');
  f.$('#menu').click();
  [...f.w.document.querySelectorAll('#conversations button')].find(b=>b.textContent.includes('第二个对话')).click();
  await waitFor(()=>f.$('#chat-title').textContent==='第二个对话','select second');
  assert.equal(f.$('#message').value,'');
  assert.equal(f.$('#pill-model').disabled,false);
  f.input('B 草稿'); f.ack(delayed);
  assert.match(f.$('#pill-model').textContent,/Haiku/);
  assert.ok(f.$('#pill-perm').classList.contains('warn'));
  assert.equal(f.$('#message').value,'B 草稿');
  f.event({type:'assistant',message:{id:'shot-test',content:[{type:'tool_use',id:'shot',name:'Read',input:{file_path:'test.png'}}]}},'b');
  f.event({type:'user',message:{content:[{type:'tool_result',tool_use_id:'shot',content:[{type:'image',source:{media_type:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='}}]}]}},'b');
  await waitFor(()=>f.$('.tool-images img'),'tool screenshot');
  f.$('.tool-images img').click();
  assert.ok(f.$('.crab-viewer[open]'));
  const buttons=f.w.document.querySelectorAll('.crab-viewer button');
  buttons[2].click(); assert.equal(buttons[1].textContent,'125%');
  buttons[0].click(); assert.equal(buttons[1].textContent,'100%');
  buttons[4].click();assert.ok(!f.$('.crab-viewer'));
  assert.equal(f.$('#message').value,'B 草稿');
  pass('不同会话的模型、权限、迟到回执和草稿隔离，工具截图缩放不影响输入');f.close();
  f=await boot({fine:true});
  f.convs[0].context=25700; f.convs[0].contextWindow=200000; f.state();
  assert.match(f.$('#ctx-meter').textContent,/25.7k/); assert.equal(f.$('#pill-perm').classList.contains('warn'),true);
  f.$('#pill-model').click();
  assert.deepEqual([...f.w.document.querySelectorAll('#option-items .menu-group')].map(e=>e.textContent),['Claude','其他模型']);
  assert.match(f.$('#option-items [aria-checked="true"]').textContent,/Haiku/);
  [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('Opus')).click();
  const change=f.sent.at(-1); assert.deepEqual([change.t,change.model,change.convKey,change.sessionId],['setopt','opus','a','session-a']);
  assert.match(f.$('#pill-model').textContent,/Haiku/); assert.equal(f.$('#pill-model').disabled,true);
  f.input('等设置确认'); f.submit(); assert.equal(f.sent.at(-1).t,'setopt');
  f.ack(change,{ok:false,error:'暂时不能切换'});
  assert.match(f.$('#toast').textContent,/没切换成功.*暂时不能切换/); assert.equal(f.$('#pill-model').disabled,false);
  f.$('#pill-model').click(); [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('外部模型')).click();
  f.ack(f.sent.at(-1)); assert.match(f.$('#pill-model').textContent,/Haiku/);
  f.state({options:{...fixtureOptions,current:{...fixtureOptions.current,model:'ext:test/chat'}}});
  assert.equal(f.$('#pill-effort').hidden,false); assert.match(f.$('#pill-model').textContent,/外部模型/);
  f.$('#pill-effort').click(); [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('高')).click();
  assert.deepEqual([f.sent.at(-1).t,f.sent.at(-1).effort],['setopt','high']); assert.equal(f.sent.at(-1).expectedModel,'ext:test/chat'); f.ack(f.sent.at(-1));
  f.$('#pill-perm').click(); [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('每次询问')).click();
  assert.equal(f.sent.at(-1).permissionMode,'default'); f.ack(f.sent.at(-1));
  f.state({options:{...fixtureOptions,current:{...fixtureOptions.current,permissionMode:'default'}}});
  assert.equal(f.$('#pill-perm').classList.contains('warn'),false);
  f.convs[0].contextWindow=0; f.state(); assert.equal(f.$('#ctx-meter').hidden,true);
  pass('选项分组/说明/勾选、setopt 字段、ack 等待/失败、state 权威值、外部模型思考档位及上下文'); f.close();

  f=await boot({fine:true});
  f.input('@');
  assert.deepEqual([...f.w.document.querySelectorAll('#mention-popup .menu-group')].map(e=>e.textContent),['扩展','助手','技能','子代理']);
  f.input('@s'); f.input('@sr'); assert.equal(f.key('ArrowDown').defaultPrevented,true); await sleep(190);
  assert.equal(f.sent.filter(p=>p.t==='files').length,1); const older=f.sent.at(-1); assert.equal(older.q,'sr');
  f.input('@src/'); await sleep(190); const newer=f.sent.at(-1);
  f.receive({t:'files',reqId:older.reqId,q:'sr',files:['旧结果.js']}); assert.ok(!f.$('#mention-popup').textContent.includes('旧结果'));
  f.receive({t:'files',reqId:newer.reqId,q:'src/',files:['src/','src/renderer/','src/app.js']});
  assert.ok(![...f.w.document.querySelectorAll('#mention-popup b')].some(e=>e.textContent==='src/'));
  f.$('#mention-popup button').click(); assert.equal(f.$('#message').value,'@src/renderer/');
  await sleep(190); const directory=f.sent.at(-1); assert.equal(directory.q,'src/renderer/');
  f.receive({t:'files',reqId:directory.reqId,q:directory.q,files:['src/renderer/app.js']});
  f.key('Tab'); assert.equal(f.$('#message').value,'@src/renderer/app.js '); assert.equal(f.$('#mention-popup').hidden,true);
  f.input('@写代码'); assert.match(f.$('#mention-popup').textContent,/Cursor/); f.key('Enter'); assert.equal(f.$('#message').value,'@Cursor ');
  f.input('@'); f.key('ArrowDown'); f.key('Enter'); assert.equal(f.$('#message').value,'@Cursor ');
  f.input('@'); f.key('ArrowUp'); f.key('Tab'); assert.equal(f.$('#message').value,'@代码审查 ');
  f.input('@'); f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionstart'));
  const fileCount=f.sent.filter(p=>p.t==='files').length;
  f.input('@拼'); f.key('Enter',{isComposing:true}); f.key('ArrowDown',{isComposing:true}); await sleep(190);
  assert.equal(f.$('#message').value,'@拼'); assert.equal(f.$('#mention-popup').hidden,true); assert.equal(f.sent.filter(p=>p.t==='files').length,fileCount);
  f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionend')); f.input('@');
  f.convs[0].running=true; f.state();
  f.key('Escape'); assert.equal(f.$('#mention-popup').hidden,true); assert.equal(f.sent.filter(p=>p.t==='interrupt').length,0);
  f.input('@丢失'); await sleep(190); f.ack(f.sent.at(-1),{ok:false,error:'文件列表失败'}); assert.match(f.$('#mention-popup').textContent,/暂时查不到/);
  f.input('@work'); await sleep(190); const oldWorkspace=f.sent.at(-1);
  f.state({workspace:'/another-workspace'}); await sleep(190); const nextWorkspace=f.sent.at(-1);
  assert.notEqual(oldWorkspace.reqId,nextWorkspace.reqId);
  f.receive({t:'files',reqId:oldWorkspace.reqId,q:'work',files:['旧工作区.js']}); assert.ok(!f.$('#mention-popup').textContent.includes('旧工作区'));
  f.receive({t:'files',reqId:nextWorkspace.reqId,q:'work',files:['新工作区.js']}); assert.match(f.$('#mention-popup').textContent,/新工作区/);
  f.key('Escape'); f.input('/'); assert.equal(f.$('#mention-popup').hidden,false); assert.match(f.$('#mention-popup').textContent,/电脑还没有发来命令列表/); f.key('Escape');
  f.receive({t:'user',convKey:'a',text:'请 @Cursor 看 @src/app.js <img src=x onerror=alert(1)>',uuid:'mention-safe'});
  assert.equal(f.w.document.querySelectorAll('.msg-user .mention').length,2); assert.equal(f.$('.msg-user img'),null);
  pass('@ 分组与说明过滤、150ms 防抖/迟到响应、目录深入、键盘选择/Esc、输入法保护、文件失败及安全高亮'); f.close();

  const until = async (condition, label) => { for (let i=0;i<250;i++) { if (condition()) return; await sleep(20); } throw Error('等待失败：'+label); };
  async function picture(f, name, alpha=false, w=2400, h=1200) {
    const canvas=f.w.document.createElement('canvas'); canvas.width=w; canvas.height=h;
    const ctx=canvas.getContext('2d'); ctx.fillStyle=alpha?'rgba(217,119,87,.5)':'#d97757'; ctx.fillRect(0,0,w,h);
    const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
    return new f.w.File([blob],name,{type:'image/png'});
  }
  function chooseImages(f, files) {
    const transfer=new f.w.DataTransfer(); files.forEach(file=>transfer.items.add(file));
    f.$('#image-input').files=transfer.files; f.$('#image-input').dispatchEvent(new f.w.Event('change'));
  }
  f=await boot();
  const opaque=await picture(f,'橘色.png'), transparent=await picture(f,'透明.png',true);
  chooseImages(f,[opaque,transparent]);
  assert.equal(f.$('#send').disabled,true);
  await until(()=>f.w.document.querySelectorAll('#attachments img').length===2 && !f.$('#send').disabled,'图片压缩');
  const previews=[...f.w.document.querySelectorAll('#attachments img')];
  assert.match(previews[0].src,/^data:image\/png;base64,/); assert.match(previews[1].src,/^data:image\/png;base64,/);
  await Promise.all(previews.map(img=>img.decode()));
  assert.equal(previews[0].naturalWidth,2000); assert.equal(previews[1].naturalWidth,2000);
  const alphaCanvas=f.w.document.createElement('canvas'); alphaCanvas.width=1; alphaCanvas.height=1;
  const alphaContext=alphaCanvas.getContext('2d'); alphaContext.drawImage(previews[1],0,0,1,1); assert.ok(alphaContext.getImageData(0,0,1,1).data[3]<255);
  f.submit(); const imageSend=f.sent.at(-1); await sleep(20);
  assert.equal(imageSend.t,'send'); assert.equal(imageSend.text,''); assert.equal(imageSend.images.length,2);
  assert.ok(imageSend.images.every(img=>!img.data.startsWith('data:') && img.data.length*.75<=5*1024*1024));
  assert.equal(f.w.document.querySelectorAll('.user-images img').length,2); assert.equal(f.w.document.querySelectorAll('.msg-user').length,2);
  f.$('#live-stop').click(); await sleep(20);
  f.sockets.at(-1).close(); await sleep(650);
  assert.equal(f.w.document.querySelectorAll('.user-images img').length,2);
  f.openReply(f.sent.findLast(p=>p.t==='open'),[...history,{type:'user',uuid:'own-'+imageSend.reqId,history:true,message:{content:[{type:'text',text:''}]}}]);
  assert.equal(f.w.document.querySelectorAll('.user-images img').length,2);
  pass('真实 canvas 压缩到 2000px、PNG 保真/JPEG 照片、纯图片发送/base64、桌面文件名广播去重与 history 保留缩略图');
  chooseImages(f,[opaque,transparent,opaque,opaque,opaque,opaque,opaque]);
  await until(()=>f.w.document.querySelectorAll('#attachments img').length===6 && !f.$('#send').disabled,'最多六张');
  assert.match(f.$('#toast').textContent,/最多.*6/);
  f.$('.attachment-remove').click(); assert.equal(f.w.document.querySelectorAll('#attachments img').length,5);
  f.deferSend=true; f.input('图片失败重试'); f.submit();
  f.ack(f.sent.at(-1),{ok:false,error:'未确认送达'}); f.$('.delivery button').click();
  assert.equal(f.w.document.querySelectorAll('#attachments img').length,5); assert.match(f.$('#message').value,/图片失败重试/);
  pass('六张上限、单张删除、失败消息连同图片恢复到草稿'); f.close();

  f=await boot();
  const clip=new f.w.DataTransfer(); clip.items.add(await picture(f,'粘贴.png',false,24,24)); clip.setData('text/plain','粘贴说明');
  const paste=new f.w.ClipboardEvent('paste',{clipboardData:clip,cancelable:true}); f.$('#message').dispatchEvent(paste);
  assert.equal(paste.defaultPrevented,true); assert.equal(f.$('#message').value,'粘贴说明');
  await until(()=>!!f.$('#attachments img'),'粘贴图片');
  const drop=new f.w.DataTransfer(); drop.items.add(await picture(f,'拖入.png',true,24,24));
  f.w.dispatchEvent(new f.w.DragEvent('dragenter',{dataTransfer:drop,cancelable:true})); assert.equal(f.$('#drop-overlay').hidden,false);
  f.w.dispatchEvent(new f.w.DragEvent('drop',{dataTransfer:drop,cancelable:true}));
  await until(()=>f.w.document.querySelectorAll('#attachments img').length===2,'拖入图片'); assert.equal(f.$('#drop-overlay').hidden,true);
  chooseImages(f,[new f.w.File(['坏图'],'坏图.png',{type:'image/png'})]); await until(()=>f.$('#toast').textContent.includes('读不了'),'损坏图片提示');
  assert.equal(f.w.document.querySelectorAll('#attachments img').length,2);
  f.input('图'.repeat(7*1024*1024)); f.submit(); assert.equal(f.sent.filter(p=>p.t==='send').length,0);
  assert.match(f.$('#toast').textContent,/消息太大/); assert.equal(f.w.document.querySelectorAll('#attachments img').length,2);
  pass('粘贴图片和文字、拖拽、损坏图片不影响草稿、整条消息大小限制'); f.close();

  f=await boot();
  const noisy=f.w.document.createElement('canvas'); noisy.width=2000; noisy.height=2000;
  const noisyContext=noisy.getContext('2d'), pixels=noisyContext.createImageData(2000,2000);
  let random=1234567;
  for(let i=0;i<pixels.data.length;i+=4) {
    random=(Math.imul(random,1664525)+1013904223)>>>0;
    pixels.data[i]=random&255; pixels.data[i+1]=(random>>>8)&255; pixels.data[i+2]=(random>>>16)&255; pixels.data[i+3]=128;
  }
  noisyContext.putImageData(pixels,0,0);
  const noisyBlob=await new Promise(r=>noisy.toBlob(r,'image/png')); assert.ok(noisyBlob.size>5*1024*1024);
  chooseImages(f,[new f.w.File([noisyBlob],'大透明图.png',{type:'image/png'})]);
  await until(()=>!!f.$('#attachments img')&&!f.$('#send').disabled,'大 PNG 二次压缩');
  const shrunk=f.$('#attachments img'); await shrunk.decode();
  assert.match(shrunk.src,/^data:image\/png;base64,/); assert.ok(shrunk.naturalWidth<2000); assert.ok(shrunk.src.split(',')[1].length*.75<=5*1024*1024);
  pass('超过 5MB 的透明 PNG 缩小尺寸后仍保留透明格式，单图最终不超过 5MB'); f.close();

  f=await boot();
  f.w.SpeechRecognition=undefined; f.w.webkitSpeechRecognition=undefined; f.$('#mic').click();
  assert.equal(f.$('#toast').textContent,'这个浏览器不支持语音输入，可以用输入法自带的语音');
  let recognition;
  f.w.SpeechRecognition=class { constructor(){recognition=this;} start(){} abort(){this.onend?.();} };
  f.input('原有文字'); f.$('#mic').click();
  assert.equal(recognition.lang,'zh-CN'); assert.equal(recognition.interimResults,true); assert.equal(f.$('#mic').getAttribute('aria-pressed'),'true');
  recognition.onresult({results:[[{transcript:'说到一半'}]]}); assert.equal(f.$('#message').value,'原有文字说到一半');
  recognition.onresult({results:[[{transcript:'说完了'}]]}); assert.equal(f.$('#message').value,'原有文字说完了');
  const old=recognition; f.input('手动改过'); old.onresult({results:[[{transcript:'迟到结果'}]]}); assert.equal(f.$('#message').value,'手动改过');
  f.$('#mic').click(); recognition.onerror({error:'not-allowed'}); assert.match(f.$('#toast').textContent,/麦克风权限/); assert.equal(f.$('#mic').getAttribute('aria-pressed'),'false');
  pass('语音不支持降级、普通话/中间结果、手动修改隔离迟到结果与麦克风拒绝处理'); f.close();

  f=await boot({demo:true}); f.$('#new-chat-top').click(); f.input('@remote/'); await sleep(190);
  assert.match(f.$('#mention-popup').textContent,/remote\/web\//); f.key('Escape');
  f.$('#pill-model').click(); [...f.w.document.querySelectorAll('#option-items button')].find(b=>b.textContent.includes('外部模型')).click(); await sleep(220);
  assert.equal(f.$('#pill-effort').hidden,false); assert.equal(f.requests.length,0); assert.equal(f.sockets.length,0);
  pass('演示 options/mentions/files 交互全程零 HTTP/WS'); f.close();

  // Regression: tt-v2 wake from screen sleep must re-open an already-loaded conversation even when state arrives before client_ready, and transient /me error must still replace the stale socket.
  f=await boot({voice:true,fastBackoff:true});
  await until(()=>f.sockets.length>=2&&f.$('#connection').className==='online'&&/历史回复/.test(f.$('#thread').textContent),'tt-v2 初始同步完成');
  const openBeforeWake=f.sent.filter(p=>p.t==='open').length;
  f.history=[{type:'user',message:{content:'熄屏前的话'}},{type:'assistant',message:{id:'after-sleep',content:[{type:'text',text:'熄屏后新增的回复'}]}}];
  Object.defineProperty(f.w.document,'hidden',{configurable:true,get:()=>false});
  const sockCountBeforeWake=f.sockets.length;
  f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
  await until(()=>f.sockets.length>sockCountBeforeWake&&f.sent.filter(p=>p.t==='open').length>openBeforeWake,'亮屏重建 tt-v2 并拉取最新历史');
  await until(()=>/熄屏后新增的回复/.test(f.$('#thread').textContent),'亮屏后历史消息渲染完成');
  const openAfterNormalWake=f.sent.filter(p=>p.t==='open').length;
  const prevSock=f.sockets.at(-1);
  f.initialStatus=500;
  f.w.document.dispatchEvent(new f.w.Event('visibilitychange'));
  await until(()=>prevSock.readyState===3&&f.requests.filter(r=>r.url.endsWith('/me')).length>=2,'网络瞬断唤醒时也会关闭旧连接并排重连');
  f.initialStatus=0;
  await until(()=>f.sent.filter(p=>p.t==='open').length>openAfterNormalWake,'网络恢复重连后同步历史');
  pass('tt-v2 息屏唤醒、state 早于 client_ready 与唤醒瞬断恢复仍能拉取最新消息'); f.close();

  await require(path.join(root,'workspace.check.cjs'))({boot,sleep,until,pass,assert});
  await require(path.join(root,'download.check.cjs'))({boot,sleep,until,pass,assert});
  await require(path.join(root,'voice.check.cjs'))({boot,sleep,until,pass,assert});

  const cssDOM=new BrowserDOM('<style>'+fs.readFileSync(path.join(root,'style.css'),'utf8')+'</style><span class="tstat"><span class="spinner"></span></span>');
  const spinner=cssDOM.window.getComputedStyle(cssDOM.window.document.querySelector('.spinner'));
  assert.equal(spinner.display,'block'); // flex 子项在 Chromium 中会 blockify。
  assert.equal(spinner.width,'13px'); assert.equal(spinner.height,'13px'); assert.equal(spinner.borderRadius,'50%');
  const cssRules=[...cssDOM.window.document.styleSheets[0].cssRules];
  const query='(prefers-reduced-motion: reduce)';
  const reduced=cssDOM.window.matchMedia(query).matches;
  assert.equal(spinner.animationName,reduced?'none':'spin','spinner must respect system motion settings');
  // Exercise the other preference in this disposable iframe only. Keep the CSS declarations intact.
  const motionRules=cssRules.filter(rule=>rule.media?.mediaText===query);
  assert.ok(motionRules.length,'missing reduced-motion rules');
  for (const rule of motionRules) rule.media.mediaText=reduced?'not all':'all';
  assert.equal(spinner.animationName,reduced?'spin':'none','spinner must support both motion modes');
  const tablet=cssRules.find(r=>r.conditionText==='(min-width: 768px)');
  const desktop=cssRules.find(r=>r.conditionText==='(min-width: 1200px)');
  assert.ok(tablet); assert.ok(desktop);
  for (const selector of ['.send-btn','#live-stop','.theme-seg button','.drawer-actions button','.thinking summary','.permission-reminder']) {
    const styles=[...tablet.cssRules].filter(r=>r.selectorText?.split(',').map(s=>s.trim()).includes(selector)).map(r=>r.style);
    assert.ok(styles.some(s=>s.height==='44px' || s.minHeight==='44px' || s.getPropertyValue('min-height')==='44px'),selector+' must have a 44px touch target');
  }
  cssDOM.window.close();
  pass('CSS 解析、spinner 方形盒子/圆角/正常旋转与减少动态效果、平板 44px 触控尺寸声明（非渲染验收）');

  for (const [source, copy] of [['../../src/renderer/workbench.js','vendor/workbench.js'],['../../src/renderer/workbench.css','vendor/workbench.css'],['../../src/renderer/image-viewer.js','vendor/image-viewer.js'],['../../src/renderer/image-viewer.css','vendor/image-viewer.css'],['../../src/renderer/voice-media.js','vendor/voice-media.js'],['../../src/renderer/voice-stream-source.js','vendor/voice-stream-source.js'],['../../src/renderer/logos.js','vendor/logos.js'],['../../src/renderer/group-chat.js','vendor/group-chat.js'],['../../src/renderer/group-chat.css','vendor/group-chat.css'],['../../node_modules/marked/lib/marked.umd.js','vendor/marked.umd.js'],['../../node_modules/dompurify/dist/purify.min.js','vendor/purify.min.js']]) assert.deepEqual(fs.readFileSync(path.resolve(root,source)),fs.readFileSync(path.join(root,copy)));
  const iconSource={window:{}}, iconCopy={window:{}};
  require('node:vm').runInNewContext(fs.readFileSync(path.resolve(root,'../../src/renderer/icons.js'),'utf8'),iconSource);
  require('node:vm').runInNewContext(fs.readFileSync(path.join(root,'vendor/icons.js'),'utf8'),iconCopy);
  // 桌面会新增网页不用的图标，只核对网页实际携带的每一个图标。
  for (const [name, svg] of Object.entries(iconCopy.window.Icons)) assert.equal(svg,iconSource.window.Icons[name],name);
  const manifest=JSON.parse(fs.readFileSync(path.join(root,'manifest.webmanifest')));
  for(const prefix of ['/tt/','/custom/crab/','/']){
    const address='https://fixture.invalid'+prefix+'manifest.webmanifest';
    for(const key of ['id','scope','start_url'])assert.equal(new URL(manifest[key],address).pathname,prefix);
    for(const icon of manifest.icons)assert.ok(new URL(icon.src,address).pathname.startsWith(prefix));
  }
  assert.equal(manifest.display,'standalone');
  for (const size of [180,512]) { const png=fs.readFileSync(path.join(root,`icon-${size}.png`)); assert.equal(png.readUInt32BE(16),size); assert.equal(png.readUInt32BE(20),size); }
  pass('已有图标与桌面一致、其他 vendor 原件逐字节一致、manifest 和图标尺寸');
  console.log(`\n${checks.length} 组检查通过；浏览器布局与真机键盘仍须独立验收。`);
})();
return checks.length;

}
