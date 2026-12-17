'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {getWebChatPresets,normalizeWebChats,createWebChatManager}=require('../src/web-chats');
const custom={id:'custom-12345678',name:'我的聊天',url:'https://chat.example.com/',region:'cn'};
function harness(initial,overrides={}){
  let config=initial===undefined?{}:{webChats:initial};const created=[],external=[],notifications=[];
  class Window extends EventEmitter{
    constructor(options){super();this.options=options;this.dead=false;this.title=options.title;this.webContents=new EventEmitter();this.webContents.setWebRTCIPHandlingPolicy=value=>this.rtc=value;this.webContents.setUserAgent=value=>this.ua=value;this.webContents.setWindowOpenHandler=handler=>this.popup=handler;created.push(this);}
    isDestroyed(){return this.dead;}isMinimized(){return !!this.minimized;}restore(){this.minimized=false;this.restored=true;}show(){this.shown=true;}focus(){this.focused=true;}setTitle(value){this.title=value;}
    async loadURL(url){this.loaded=url;}close(){this.dead=true;this.emit('closed');}
  }
  const preparePartition=async partition=>({partition});
  const shell={openExternal:async url=>external.push(url)};
  const manager=createWebChatManager({BrowserWindow:Window,screen:{getPrimaryDisplay:()=>({workArea:{width:1400,height:1000}})},shell,getConfig:()=>config,
    saveConfig:async patch=>{config={...config,...patch};},backgroundColor:()=> '#ffffff',userAgent:()=> 'FixtureBrowser',notify:message=>notifications.push(message),preparePartition,home:null,...overrides});
  return {manager,created,external,notifications,Window,shell,preparePartition,config:()=>config};
}
test('C7 verified built-in cards resolve each requested service to its official HTTPS endpoint',()=>{
  const expected={claude:'https://claude.ai/new',chatgpt:'https://chatgpt.com/',gemini:'https://gemini.google.com/app',grok:'https://grok.com/',zhipu:'https://chatglm.cn/',doubao:'https://www.doubao.com/chat/',kimi:'https://www.kimi.com/',deepseek:'https://chat.deepseek.com/',qwen:'https://www.qianwen.com/',yuanbao:'https://yuanbao.tencent.com/',wenxin:'https://wenxin.baidu.com/',minimax:'https://agent.minimax.cn/',spark:'https://xinghuo.xfyun.cn/',stepfun:'https://chat.stepfun.com/'};
  const list=harness().manager.list();assert.deepEqual(Object.fromEntries(list.map(x=>[x.id,x.url])),expected);
  assert.equal(list.filter(x=>x.region==='intl').length,4);
  for(const card of list){assert.ok(card.source.startsWith('https://'));assert.equal(card.verifiedAt,'2026-10-27');assert.ok(card.verification);}
});
test('C7 explicit empty lists stay empty and card ordering/custom entries survive save and reload',async()=>{
  const f=harness(),presets=f.manager.list();const selected=[presets[7],custom,presets[0]];
  assert.deepEqual((await f.manager.save(selected)).map(x=>x.id),['deepseek','custom-12345678','claude']);
  assert.deepEqual(harness(f.config().webChats).manager.list().map(x=>x.id),['deepseek','custom-12345678','claude']);
  await f.manager.save([]);assert.deepEqual(f.manager.list(),[]);assert.deepEqual(harness(f.config().webChats).manager.list(),[]);
});
test('13B stale desktop navigation cannot overwrite a phone or another window update',async()=>{
  const f=harness(),desktop=f.manager.list(),phone=[...desktop];[phone[0],phone[1]]=[phone[1],phone[0]];
  await f.manager.save(phone,desktop);await assert.rejects(f.manager.save([...desktop,custom],desktop),/已变化/);assert.deepEqual(f.manager.list().map(x=>x.id),phone.map(x=>x.id));
  const current=f.manager.list();await f.manager.save([...current,custom],current);assert.equal(f.manager.list().at(-1).id,custom.id);
});
test('C7 built-in identity and partition identifiers cannot be overridden by saved card data',()=>{
  for(const patch of [{url:'https://attacker.example/'},{region:'cn'},{name:'Other'}])assert.throws(()=>normalizeWebChats([{...getWebChatPresets()[0],...patch}]));
  for(const id of ['claude-web','../claude','custom-../escape','persist:claude-web','', '__proto__'])assert.throws(()=>normalizeWebChats([{...custom,id}]));
  assert.throws(()=>normalizeWebChats([custom,custom]));
  assert.equal(normalizeWebChats([{...custom,partition:'persist:claude-web',preload:'/bad'}])[0].partition,undefined);
});
test('C7 custom cards reject credentials, insecure schemes and local hosts before opening',()=>{
  for(const url of ['http://example.com','file:///etc/passwd','javascript:alert(1)','data:text/html,bad','https://u:p@example.com/','https://localhost/','https://127.0.0.1/','https://0x7f000001/','https://[::1]/','https://192.168.1.2/','https://printer.local/','https://intranet/','https://example.com/\nnext'])assert.throws(()=>normalizeWebChats([{...custom,url}]),url);
  for(const bad of [null,{},'cards',[{...custom,name:''}],[{...custom,region:'other'}]])assert.throws(()=>normalizeWebChats(bad));
  assert.throws(()=>normalizeWebChats(Array.from({length:65},(_,i)=>({...custom,id:'custom-'+String(i).padStart(8,'0')}))));
});
test('non-Claude cards use separate prepared sessions and secure web preferences',async()=>{
  const f=harness();for(const card of f.manager.list().filter(c=>c.id!=='claude'))await f.manager.open(card.id);
  assert.equal(f.created.length,13);const partitions=f.created.map(w=>w.options.webPreferences.session.partition);assert.equal(new Set(partitions).size,13);
  for(const win of f.created){const p=win.options.webPreferences;assert.equal(win.rtc,'disable_non_proxied_udp');assert.equal(p.sandbox,true);assert.equal(p.contextIsolation,true);assert.equal(p.nodeIntegration,false);assert.equal(p.nodeIntegrationInSubFrames,false);assert.equal(p.nodeIntegrationInWorker,false);assert.equal(p.webviewTag,false);assert.equal(p.webSecurity,true);assert.equal(p.preload,undefined);assert.equal(win.ua,'FixtureBrowser');}
  assert.equal(partitions[0],'persist:web-chatgpt');
});
test('C7 reopening focuses an existing page without navigating away, closing preserves its partition',async()=>{
  const f=harness();await f.manager.open('chatgpt');const first=f.created[0];first.loaded='https://chatgpt.com/c/fixture';first.minimized=true;
  await f.manager.open('chatgpt');assert.equal(f.created.length,1);assert.equal(first.loaded,'https://chatgpt.com/c/fixture');assert.equal(first.restored,true);assert.equal(first.focused,true);
  first.close();await f.manager.open('chatgpt');assert.equal(f.created.length,2);assert.equal(f.created[1].options.webPreferences.session.partition,'persist:web-chatgpt');
});
test('C7 removing cards never closes their existing window or clears website storage',async()=>{
  const f=harness();await f.manager.open('chatgpt');const win=f.created[0];await f.manager.save([]);
  assert.equal(win.dead,false);assert.deepEqual(f.manager.list(),[]);await assert.rejects(f.manager.open('chatgpt'));await assert.rejects(f.manager.openExternal('chatgpt'));assert.deepEqual(f.external,[]);
});
test('C7 browser buttons resolve a saved card by id and reject arbitrary URL/partition arguments',async()=>{
  const f=harness([custom]);await f.manager.openExternal(custom.id);assert.deepEqual(f.external,['https://chat.example.com/']);
  for(const id of ['https://attacker.example/',{id:custom.id,url:'file:///private'}]){await assert.rejects(f.manager.open(id));await assert.rejects(f.manager.openExternal(id));}
  assert.equal(f.created.length,0);
});
test('OAuth popups inherit the same session and install WebRTC and navigation controls before returning',async()=>{
  const f=harness();await f.manager.open('chatgpt');const win=f.created[0];
  const allowed=win.popup({url:'https://accounts.google.com/signin'});assert.equal(allowed.action,'allow');
  const p=allowed.overrideBrowserWindowOptions.webPreferences;assert.equal(p.session,win.options.webPreferences.session);assert.equal(p.sandbox,true);assert.equal(p.nodeIntegration,false);assert.equal(p.preload,undefined);
  const wc=allowed.createWindow(allowed.overrideBrowserWindowOptions),child=f.created[1];assert.equal(wc,child.webContents);assert.equal(child.rtc,'disable_non_proxied_udp');
  for(const url of ['file:///private','https://claude.ai/login','https://example.com/']){
    let blocked=false;wc.emit('will-redirect',{url,preventDefault(){blocked=true;}});assert.equal(blocked,true);
    assert.equal(child.popup({url}).action,'deny');assert.equal(win.popup({url}).action,'deny');
  }
  assert.deepEqual(f.external,[]);
});
test('C7 unsafe top-level navigation and popup schemes stay blocked instead of reaching the OS',async()=>{
  const f=harness([custom]);await f.manager.open(custom.id);const win=f.created[0];
  for(const url of ['file:///private','javascript:alert(1)','http://example.com/','https://user:secret@example.com/','https://127.0.0.1/']){
    let blocked=false;win.webContents.emit('will-navigate',{preventDefault(){blocked=true;}},url);assert.equal(blocked,true);assert.equal(win.popup({url}).action,'deny');
  }
  assert.deepEqual(f.external,[]);let blocked=false;win.webContents.emit('will-navigate',{preventDefault(){blocked=true;}},'https://chat.example.com/login');assert.equal(blocked,false);
});
test('C7 page-load rejections stay handled and report only a safe message',async()=>{
  const f=harness();f.Window.prototype.loadURL=async()=>{throw Error('fixture private transport details');};
  await assert.rejects(f.manager.open('gemini'),e=>!e.message.includes('private')&&/网络护栏/.test(e.message));
});
test('C7 explicitly opening an ordinary site reports a safe system browser error',async()=>{
  const f=harness();f.shell.openExternal=async()=>{throw Error('fixture private transport details');};
  await assert.rejects(f.manager.openExternal('chatgpt'),e=>!e.message.includes('private')&&/系统浏览器/.test(e.message));
});
test('C7 a failed first page load can be retried by opening the same card again',async()=>{
  const f=harness();let calls=0;
  f.Window.prototype.loadURL=async function(url){this.loaded=url;if(++calls===1)throw Error('fixture failure');};
  await assert.rejects(f.manager.open('chatgpt'));assert.equal(await f.manager.open('chatgpt'),true);
  assert.equal(calls,2);assert.equal(f.created.length,1);assert.equal(f.created[0].options.webPreferences.session.partition,'persist:web-chatgpt');
});
test('C7 concurrent opens share one window and both observe its actual load outcome',async()=>{
  const f=harness();let rejectLoad,calls=0;
  f.Window.prototype.loadURL=()=>{calls++;return new Promise((_resolve,reject)=>rejectLoad=reject);};
  const results=Promise.allSettled([f.manager.open('gemini'),f.manager.open('gemini')]);
  await new Promise(r=>setImmediate(r));assert.equal(f.created.length,1);assert.equal(calls,1);rejectLoad(Error('fixture load failed'));
  for(const result of await results){assert.equal(result.status,'rejected');assert.match(result.reason.message,/网络护栏/);}
});
test('card windows wait for partition preparation and can retry a failed setup',async()=>{
  let calls=0,ready,fail;
  const f=harness(undefined,{preparePartition:()=>{
    calls++;return new Promise((resolve,reject)=>{ready=resolve;fail=reject;});
  }});
  const pending=Promise.allSettled([f.manager.open('chatgpt'),f.manager.open('chatgpt')]);
  assert.equal(calls,1);assert.deepEqual(f.created,[]);fail(Error('private fixture details'));
  for(const result of await pending){assert.equal(result.status,'rejected');assert.match(result.reason.message,/网络护栏/);}
  const next=f.manager.open('chatgpt');assert.deepEqual(f.created,[]);assert.equal(calls,2);
  const session={};ready(session);await next;assert.equal(f.created[0].options.webPreferences.session,session);
});
test('protected cards and aliases cannot open without the isolated helper',async()=>{
  const alias={...custom,url:'https://console.anthropic.com./login'};
  const f=harness([{id:'claude'},alias],{openExternalImpl:async()=>assert.fail('generic launcher invoked')});
  for(const id of ['claude',alias.id]){
    await assert.rejects(f.manager.open(id),/chrome-claude/);await assert.rejects(f.manager.openExternal(id),/chrome-claude/);
  }
  await assert.rejects(f.manager.openLegacyClaude(false),/chrome-claude/);await assert.rejects(f.manager.openLegacyClaude(true),/chrome-claude/);
  assert.deepEqual(f.created,[]);assert.deepEqual(f.external,[]);
});
test('subframes cannot navigate to protected hosts or hand off external protocols',async()=>{
  const f=harness([custom]);await f.manager.open(custom.id);
  for(const url of ['https://claude.ai/chat','custom-launcher://example','mailto:example@example.org']){
    let blocked=false;f.created[0].webContents.emit('will-frame-navigate',{url,isMainFrame:false,preventDefault(){blocked=true;}});assert.equal(blocked,true);
  }
  assert.deepEqual(f.external,[]);
});
test('C7 generic config validation rejects malformed webChats and accepts explicit removals',()=>{
  const {validConfig}=require('../src/app-config');
  assert.equal(validConfig({webChats:[]}),true);assert.equal(validConfig({webChats:[custom]}),true);assert.equal(validConfig({webChats:[{...custom,url:'file:///private'}]}),false);assert.equal(validConfig({webChats:null}),false);
});
test('C7 preload APIs reach guarded main handlers and failed saves do not change the live card list',async()=>{
  const f=harness(),handlers=new Map(),stored=[];let failWrite=false,api;
  const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  const start=main.indexOf('// ---------- 网页聊天 ----------'),end=main.indexOf('function sessionOpts(',start);
  const prepared=[];
  const ctx={createWebChatManager,require:name=>{assert.equal(name,'electron');return {session:{fromPartition:partition=>({partition})}};},
    prepareGuardedSession:async session=>{prepared.push(session);return session;},BrowserWindow:f.Window,screen:{getPrimaryDisplay:()=>({workArea:{width:1200,height:900}})},shell:f.shell,
    app:{userAgentFallback:'Browser Electron/38.8.6'},config:{},CONFIG_FILE:'/fixture/config.json',validConfig:require('../src/app-config').validConfig,
    atomicWriteJson(_file,next,{validate}){assert.equal(validate(next),true);if(failWrite)throw Error('fixture storage failure');stored.push(next);},bgColor:()=> '#fff',broadcast(){},handle:(name,fn)=>handlers.set(name,fn)};
  vm.runInNewContext(main.slice(start,end),ctx);
  const preload=fs.readFileSync(path.join(__dirname,'../src/preload.js'),'utf8');
  vm.runInNewContext(preload,{require:()=>({contextBridge:{exposeInMainWorld:(_name,value)=>api=value},ipcRenderer:{invoke:(name,...args)=>Promise.resolve().then(()=>handlers.get(name)({},...args))},webUtils:{}})});
  const initial=await api.listWebChats();assert.equal(initial.length,14);await assert.rejects(api.saveWebChats([custom]),/网页导航已变化/);await api.saveWebChats([custom],initial);assert.equal(stored.length,1);assert.deepEqual((await api.listWebChats()).map(x=>x.id),[custom.id]);
  failWrite=true;await assert.rejects(api.saveWebChats([],await api.listWebChats()),/storage failure/);assert.equal((await api.listWebChats()).length,1);
  await api.openWebChat(custom.id);assert.equal(f.created[0].loaded,custom.url);assert.deepEqual(prepared,[{partition:'persist:web-'+custom.id}]);assert.equal(f.created[0].options.webPreferences.session,prepared[0]);await api.openWebChatExternal(custom.id);assert.deepEqual(f.external,[custom.url]);
  await assert.rejects(api.openWebChat('claude'));await assert.rejects(api.openClaudeWeb('app'),/chrome-claude/);assert.equal(f.created.length,1);
});

test('persistent web chat rejects microphone and location permissions before navigation',async()=>{
  let ask,check;
  const f=harness(undefined,{preparePartition:async partition=>({
    partition,setPermissionRequestHandler:fn=>{ask=fn;},setPermissionCheckHandler:fn=>{check=fn;}
  })});
  await f.manager.open('chatgpt');
  assert.equal(check(null,'geolocation'),false);
  let mic;ask(null,'media',allowed=>{mic=allowed;});assert.equal(mic,false);
});
