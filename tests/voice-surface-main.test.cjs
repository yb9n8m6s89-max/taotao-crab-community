'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createVoiceSurfaceDesktop,sanitizeSnapshot,createVoiceErrorReporter,createVoiceHotkey,SIZE_FOR,CHANNELS}=require('../src/voice/surface-main');

function fixture(t,{prefs={orbSize:'medium',hud:true,reducedMotion:false},state=true,workArea={x:0,y:0,width:1440,height:900},noMain=false,readyTimeoutMs=20000}={}){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-surface-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const stateFile=path.join(dir,'surface-state.json');
  const windows=[];let nextId=1;
  const screen={getPrimaryDisplay:()=>({workArea}),getDisplayMatching:()=>({workArea})};
  class FakeWC extends require('node:events').EventEmitter{
    constructor(win){super();this.id=nextId++;this.win=win;this.url='';this.frame='main';this.sent=[];this.destroyed=false;}
    get mainFrame(){return this.frame==='main'?this:null;}
    send(ch,payload){this.sent.push([ch,payload]);}
    getURL(){return this.url;}
    isDestroyed(){return this.destroyed;}
    setWindowOpenHandler(fn){this.openHandler=fn;}
    session={setPermissionRequestHandler(fn){this.permissionHandler=fn;}}
  }
  class FakeWindow extends require('node:events').EventEmitter{
    constructor(options){super();this.options=options;this.wc=new FakeWC(this);this._wc=this.wc;this.bounds={x:options.x,y:options.y,width:options.width,height:options.height};
      this.shown=false;this.ignoreMouse=null;this.alwaysOnTop=null;this.destroyed=false;windows.push(this);}
    get webContents(){return this._wc;}
    setAlwaysOnTop(_v,level){this.alwaysOnTop=level;}
    setIgnoreMouseEvents(ignore,options){this.ignoreMouse={ignore,...options};}
    getBounds(){return {...this.bounds};}
    setBounds(b){this.bounds={...this.bounds,...b};}
    isVisible(){return this.shown;}
    show(){this.shown=true;}
    showInactive(){this.shown=true;this.shownInactive=true;}
    hide(){this.shown=false;}
    loadFile(){this.wc.url='file:///fixture/voice-floating.html';return Promise.resolve();}
    isDestroyed(){return this.destroyed;}
    destroy(){this.destroyed=true;this.wc.destroyed=true;}
  }
  const menus=[];
  const Menu={buildFromTemplate:template=>({template,popup:({window})=>menus.push({template,window})})};
  const handlers=new Map();
  const ipcMain={handle:(ch,fn)=>handlers.set(ch,fn)};
  const ownerWC=new FakeWC();ownerWC.id=77;ownerWC.epoch=3;ownerWC.url='file:///fixture/index.html';
  const identityOf=wc=>wc===ownerWC?{owner:'desktop:77',epoch:ownerWC.epoch}:null;
  const forwarded=[];let hiddenCreated=0,settingsPresented=false;
  const surface=createVoiceSurfaceDesktop({BrowserWindow:FakeWindow,screen,Menu,ipcMain,
    floatHtmlPath:'/fixture/voice-floating.html',floatPreloadPath:'/fixture/surface-preload.js',
    stateFile:state?stateFile:null,preferences:{get:()=>({...prefs})},
    isQuitting:()=>false,isMainSender:e=>e.sender===ownerWC,
    identityOf,getOwnerSender:()=>ownerWC,getMainSender:()=>noMain?null:ownerWC,
    createHiddenMain:()=>{hiddenCreated++;const win=new FakeWindow({x:0,y:0,width:800,height:600,show:false});return {win,wc:win.wc};},
    onAction:(sender,action)=>forwarded.push([sender,action]),
    presentSettings:()=>{settingsPresented=true;},
    logError:()=>{},readyTimeoutMs});
  surface.register();
  const ownerEvent=()=>({sender:ownerWC,senderFrame:ownerWC.mainFrame});
  const floatInvoke=(ch,payload,event)=>handlers.get(ch)(event||floatEvent(),payload);
  let floatWC=null;
  function floatEvent(){return {sender:floatWC,senderFrame:floatWC.mainFrame};}
  return {surface,windows,screen,Menu,menus,handlers,ownerWC,ownerEvent,floatInvoke,setFloat:wc=>{floatWC=wc;},
    get forwarded(){return forwarded;},get settingsPresented(){return settingsPresented;},
    get hiddenCreated(){return hiddenCreated;},
    stateFile,dir,show:input=>surface.show(ownerEvent(),input)};
}
function openFloat(t,h,{mini=false}={}){
  const result=h.show({mini});
  assert.deepEqual(result,{shown:true});
  const win=h.windows.at(-1);h.setFloat(win.wc);win.wc.url='file:///fixture/voice-floating.html';
  return win;
}

test('float window is transparent, frameless, unshadowed, always-on-top, sandboxed and never steals focus',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  assert.equal(win.options.transparent,true);assert.equal(win.options.frame,false);assert.equal(win.options.hasShadow,false);
  assert.equal(win.options.alwaysOnTop,true);assert.equal(win.alwaysOnTop,'floating');assert.equal(win.options.skipTaskbar,true);
  assert.equal(win.options.resizable,false);assert.equal(win.shownInactive,true);
  const web=win.options.webPreferences;
  assert.equal(web.sandbox,true);assert.equal(web.contextIsolation,true);assert.equal(web.nodeIntegration,false);
  assert.equal(web.backgroundThrottling,false);assert.equal(web.webviewTag,false);assert.match(web.preload,/surface-preload\.js$/);
  assert.match(win.options.webPreferences.partition,/voice-float/);
});
test('same owner re-show does not rebuild the window or clear mini state; other live owners are rejected',t=>{
  const h=fixture(t);const first=openFloat(t,h);
  assert.deepEqual(h.show({mini:false}),{shown:true});assert.equal(h.windows.length,1);assert.equal(h.windows[0],first);
  const other={sender:{id:99,isDestroyed:()=>false,mainFrame:null,getURL:()=>'file:///fixture/index.html'},senderFrame:null};
  assert.equal(h.surface.show(other,{mini:false}).shown,false);
  assert.equal(h.windows.length,1);
});
test('owner destroy or epoch bump unbinds and hides the float, and nothing is sent to the old WC',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  h.surface.publish(h.ownerEvent(),{visible:true,phase:'listening',userText:'你好'});
  assert.ok(win.wc.sent.some(([ch])=>ch===CHANNELS.state));
  h.ownerWC.epoch=4; // reload
  h.surface.closeOwner(h.ownerWC,3);
  assert.equal(win.shown,false);
  win.wc.sent.length=0;
  h.surface.publish(h.ownerEvent(),{visible:true});
  assert.equal(win.wc.sent.some(([ch])=>ch===CHANNELS.state),false);
});
test('snapshot sanitize keeps the closed schema: theme, scalar spectrum, bounded bins and unknown-key drop',t=>{
  const bins=Array.from({length:64},(_,i)=>0.25+i/256);
  const raw={visible:true,phase:'transcribing',status:'在听',userText:'你说的',assistantText:'答',notice:'',retry:false,
    mini:false,muted:false,level:1.7,spectrum:0.5,bins,hud:false,reducedMotion:true,orbSize:'large',theme:'dark',
    secret:'synthetic-should-drop',extraArray:[1,2,3],
    command:{id:'12345678-1234-4234-8234-123456789abc',phase:'prepared',title:'标题',prompt:'p'.repeat(2600),deadline:1234,requiresMouse:true,
      destinationId:'conv-1',destinations:[{id:'new-window',title:'新建窗口'},{id:'bad id',title:'丢弃'}]}};
  const out=sanitizeSnapshot(raw,{orbSize:'medium',hud:true,reducedMotion:false});
  assert.equal(out.theme,'dark');assert.equal(out.phase,'transcribing');
  assert.equal(out.spectrum,0.5);assert.equal(out.level,1);
  assert.equal(out.bins.length,64);assert.deepEqual(out.bins,bins);
  assert.equal(out.hud,true);assert.equal(out.orbSize,'medium'); // hud/orbSize 以本机设置为准
  assert.equal(out.secret,undefined);assert.equal(out.extraArray,undefined);
  assert.equal(out.command.prompt,'p'.repeat(2000)); // 超长截断
  assert.deepEqual(out.command.destinations,[{id:'new-window',title:'新建窗口'}]);
  assert.equal(sanitizeSnapshot({visible:true,phase:'hacked'},{}).phase,'idle');
  assert.equal(sanitizeSnapshot({visible:true,theme:'neon'},{}).theme,'light');
  assert.equal(sanitizeSnapshot('string',{}),null);
});
test('snapshot fields are hard-truncated and the serialized result stays far below 64KB',()=>{
  const out=sanitizeSnapshot({visible:true,userText:'好'.repeat(70000),assistantText:'答'.repeat(70000),
    bins:Array.from({length:500},(_,i)=>i%2)},{});
  assert.equal(out.userText.length,400);assert.equal(out.assistantText.length,16000);
  assert.equal(out.bins.length,128);
  assert.ok(Buffer.byteLength(JSON.stringify(out))<=64*1024);
});
test('float actions follow the allowlist and forward only whitelisted shapes to the owner',t=>{
  const h=fixture(t);openFloat(t,h);
  const call=(payload)=>h.floatInvoke(CHANNELS.action,payload);
  assert.deepEqual(call({type:'mute'}),{ok:true});assert.deepEqual(h.forwarded.at(-1)[1],{type:'mute'});
  assert.deepEqual(call({type:'destination',id:'session-abc_1.2:3'}),{ok:true});assert.deepEqual(h.forwarded.at(-1)[1],{type:'destination',id:'session-abc_1.2:3'});
  assert.deepEqual(call({type:'destination',id:'new-window'}),{ok:true});
  assert.equal(call({type:'destination',id:'../escape'}).ok,false);
  assert.equal(call({type:'end',confirmed:'yes'}).ok,false);
  assert.deepEqual(call({type:'end',confirmed:false}),{ok:true});assert.deepEqual(h.forwarded.at(-1)[1],{type:'end',confirmed:false});
  assert.equal(call({type:'shell',command:'rm -rf'}).ok,false);
  assert.equal(call({type:'orb',owner:'desktop:1'}).ok,true); // 额外载荷剥离
  assert.deepEqual(h.forwarded.at(-1)[1],{type:'orb'});
  assert.deepEqual(call({type:'settings'}),{ok:true});assert.equal(h.settingsPresented,true);
});
test('right-click menu is a fixed native menu; menu actions re-check the owner before forwarding',t=>{
  const h=fixture(t);openFloat(t,h);
  assert.deepEqual(h.floatInvoke(CHANNELS.action,{type:'menu'}),{ok:true});
  assert.equal(h.menus.length,1);
  const labels=h.menus[0].template.map(item=>item.label);
  assert.deepEqual(labels,['语音设置','静音','缩小','结束语音聊天']);
  h.menus[0].template[3].click(); // 结束语音聊天
  assert.deepEqual(h.forwarded.at(-1)[1],{type:'end'});
  h.menus[0].template[0].click(); // 语音设置 → 聚焦主窗口 + settings action
  assert.equal(h.settingsPresented,true);assert.deepEqual(h.forwarded.at(-1)[1],{type:'settings'});
});
test('drag moves only at or beyond 5px, clamps into the screen, and mini snaps to the nearest edge',t=>{
  const h=fixture(t,{state:false});const win=openFloat(t,h);
  const start={x:win.bounds.x,y:win.bounds.y};
  h.floatInvoke(CHANNELS.drag,{phase:'start',x:start.x+50,y:start.y+50});
  assert.deepEqual(h.floatInvoke(CHANNELS.drag,{phase:'move',x:start.x+52,y:start.y+51}),{ok:true,moved:false}); // <5px 不动
  assert.deepEqual(win.bounds,{x:start.x,y:start.y,width:win.bounds.width,height:win.bounds.height});
  h.floatInvoke(CHANNELS.drag,{phase:'move',x:start.x+70,y:start.y+70}); // ≥5px 开始移动
  assert.equal(win.bounds.x>start.x,true);assert.equal(win.bounds.y>start.y,true);
  // 拖出屏幕右边界会被钳回
  h.floatInvoke(CHANNELS.drag,{phase:'move',x:90000,y:90000});
  assert.equal(win.bounds.x<=1360,true); // 最多拖到只留 80px 可见
  assert.deepEqual(h.floatInvoke(CHANNELS.drag,{phase:'end',x:90000,y:90000}),{ok:true,moved:true});
});
test('position is remembered per mini state and reset-position returns to the top-right default',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  h.floatInvoke(CHANNELS.drag,{phase:'start',x:200,y:200});
  h.floatInvoke(CHANNELS.drag,{phase:'move',x:300,y:260});
  h.floatInvoke(CHANNELS.drag,{phase:'end',x:300,y:260});
  const saved=JSON.parse(fs.readFileSync(h.stateFile,'utf8'));
  assert.equal(saved.mini,false);assert.equal(saved.x,win.bounds.x);
  assert.deepEqual(h.surface.resetPosition(h.ownerEvent()),{reset:true});
  const after=JSON.parse(fs.readFileSync(h.stateFile,'utf8'));
  assert.match(String(after.x),/^\d+$/);assert.equal(after.x>900,true); // 右上（1440-420-24）
  const cleared=fixture(t,{state:false});openFloat(t,cleared);
  assert.deepEqual(cleared.surface.resetPosition(cleared.ownerEvent()),{reset:true});
});
test('pointer toggles click-through with forward:true and the window starts click-through',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  assert.deepEqual(win.ignoreMouse,{ignore:true,forward:true}); // 初始透明点穿，不挡下面的软件
  h.floatInvoke(CHANNELS.pointer,{interactive:false});assert.deepEqual(win.ignoreMouse,{ignore:true,forward:true});
  h.floatInvoke(CHANNELS.pointer,{interactive:true});assert.deepEqual(win.ignoreMouse,{ignore:false,forward:true});
});
test('mini window is 100x100 and orbSize drives the normal window size',t=>{
  const h=fixture(t);const win=openFloat(t,h,{mini:true});
  assert.deepEqual({width:win.bounds.width,height:win.bounds.height},{width:100,height:100});
  const h2=fixture(t,{prefs:{orbSize:'large',hud:true,reducedMotion:false}});const win2=openFloat(t,h2);
  assert.deepEqual({width:win2.bounds.width,height:win2.bounds.height},SIZE_FOR.large);
});
test('hotkey goes to the bound owner, else to the live main window, else creates a hidden one',async t=>{
  const h=fixture(t);
  assert.deepEqual(await h.surface.hotkeyPressed(),{ok:true}); // 无绑定时走 getMainSender
  assert.deepEqual(h.ownerWC.sent.at(-1),[CHANNELS.toOwner,{type:'hotkey'}]);
  openFloat(t,h);h.ownerWC.sent.length=0;
  await h.surface.hotkeyPressed(); // 绑定 owner 优先
  assert.deepEqual(h.ownerWC.sent.at(-1),[CHANNELS.toOwner,{type:'hotkey'}]);
});
test('float frame auth rejects wrong URL, subframes and unknown senders',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  const stranger={sender:win.wc,senderFrame:{notMain:true}};
  assert.equal(h.handlers.get(CHANNELS.action)(stranger,{type:'mute'}).ok,false);
  const badUrl={sender:win.wc,senderFrame:win.wc.mainFrame};
  win.wc.url='file:///fixture/other.html';
  assert.equal(h.handlers.get(CHANNELS.action)(badUrl,{type:'mute'}).ok,false);
  win.wc.url='file:///fixture/voice-floating.html';
  assert.deepEqual(h.handlers.get(CHANNELS.action)(badUrl,{type:'mute'}),{ok:true});
});
test('publish resize follows the mini flag and forwards the sanitized snapshot',t=>{
  const h=fixture(t);const win=openFloat(t,h);
  assert.deepEqual(h.surface.publish(h.ownerEvent(),{visible:true,mini:true}),{published:true});
  assert.equal(win.bounds.width,100);assert.equal(h.surface.debug.float.mini,true);
});
test('error reporter is bounded, rate limited and never carries content',t=>{
  const lines=[];let time=1000;
  const report=createVoiceErrorReporter({write:l=>lines.push(l),now:()=>time});
  assert.deepEqual(report({step:'chat',code:'VOICE_CHAT_FAILED'}),{reported:true});
  assert.match(lines[0],/voice-ui step=chat code=VOICE_CHAT_FAILED/);
  assert.equal(lines[0].includes('synthetic'),false);
  assert.deepEqual(report({step:'chat',code:'VOICE_CHAT_FAILED'}),{reported:false}); // 1s 内限速
  time+=1001;assert.deepEqual(report({step:'chat',code:'VOICE_CHAT_FAILED'}),{reported:true});
  assert.deepEqual(report({step:'nope',code:'VOICE_CHAT_FAILED'}),{reported:false});
  assert.deepEqual(report({step:'chat',code:'DROP TABLE'}),{reported:false});
  assert.deepEqual(report({step:'chat',code:'VOICE_'+('A'.repeat(61))}),{reported:false});
  time+=1001;
  for(let i=0;i<400;i++)report({step:'ui',code:'VOICE_UI_'+String(i).padStart(3,'0')});
  assert.ok(lines.length<=32+2); // 每分钟限速生效
});
test('hotkey manager registers voice first, yields same-key app hotkey and reports conflicts',t=>{
  const registered=new Map();
  const globalShortcut={register:(acc,fn)=>{if(registered.has(acc))return false;registered.set(acc,fn);return true;},unregister:acc=>registered.delete(acc)};
  const prefs={get:()=>({shortcut:'Alt+Space',shortcutEnabled:true})};
  let voicePressed=0,appPressed=0;
  const hk=createVoiceHotkey({globalShortcut,preferences:prefs,onVoiceHotkey:()=>voicePressed++,onAppHotkey:()=>appPressed++,getAppHotkey:()=>'Alt+Space'});
  let result=hk.register();
  assert.equal(result.voice.ok,true);assert.equal(result.app.ok,false);assert.equal(result.app.conflict,true);
  registered.get('Alt+Space')();assert.equal(voicePressed,1);assert.equal(appPressed,0);
  // 换键后两边都能注册
  result=hk.register(); // 同键仍冲突
  assert.equal(registered.size,1);
  hk.dispose(); // 换键前先释放语音键
  const hk2=createVoiceHotkey({globalShortcut,preferences:{get:()=>({shortcut:'Alt+Shift+V',shortcutEnabled:true})},onVoiceHotkey:()=>{},onAppHotkey:()=>{},getAppHotkey:()=>'Alt+Space'});
  result=hk2.register();
  assert.equal(result.voice.ok,true);assert.equal(result.app.ok,true);assert.equal(result.app.conflict,false);
  assert.deepEqual([...registered.keys()].sort(),['Alt+Shift+V','Alt+Space']);
  hk2.dispose();assert.equal(registered.size,0);
  // 语音键被占用：应用键照常注册，语音不可用
  registered.set('Alt+Space',()=>{});const hk3=createVoiceHotkey({globalShortcut,preferences:{get:()=>({shortcut:'Alt+Space',shortcutEnabled:true})},onVoiceHotkey:()=>{},onAppHotkey:()=>{},getAppHotkey:()=>'Ctrl+K'});
  result=hk3.register();assert.equal(result.voice.ok,false);assert.equal(result.app.ok,true);
  // 关闭语音键：只注册应用键
  hk3.dispose(); // 先释放 Ctrl+K
  const hk4=createVoiceHotkey({globalShortcut,preferences:{get:()=>({shortcut:'Alt+Space',shortcutEnabled:false})},onVoiceHotkey:()=>{},onAppHotkey:()=>{},getAppHotkey:()=>'Ctrl+K'});
  result=hk4.register();assert.equal(result.voice.accelerator,'');assert.equal(result.app.ok,true);
  hk4.dispose();
});
test('hotkey with no main window creates a hidden one and only that exact renderer-ready unlocks it',async t=>{
  const h=fixture(t,{noMain:true,readyTimeoutMs:60});
  const pending=h.surface.hotkeyPressed();
  await Promise.resolve();
  assert.equal(h.hiddenCreated,1); // 隐藏建窗（show:false，不抢焦点）
  const hidden=h.windows.at(-1);
  assert.equal(hidden.options.show,false);
  // 另一个 WC 的 ready 不能解锁
  const stranger=new (Object.getPrototypeOf(h.ownerWC).constructor)(null);stranger.id=555;
  h.surface.rendererReady(stranger);
  let settled=false;pending.then(()=>settled=true);
  await Promise.resolve();await Promise.resolve();assert.equal(settled,false);
  // 正确的隐藏 WC ready → 解锁并收到 hotkey
  h.surface.rendererReady(hidden.wc);
  assert.deepEqual(await pending,{ok:true});
  assert.deepEqual(hidden.wc.sent.at(-1),[CHANNELS.toOwner,{type:'hotkey'}]);
  // 再次按键：上一次等待已消费，重新隐藏建窗
  const pending2=h.surface.hotkeyPressed();
  await Promise.resolve();
  assert.equal(h.hiddenCreated,2);
  const win2=h.windows.at(-1);
  win2.emit('closed'); // 窗口关闭放行失败
  assert.deepEqual(await pending2,{ok:false,error:'语音面板尚未就绪'});
  const pending3=h.surface.hotkeyPressed();
  await Promise.resolve();
  h.windows.at(-1).wc.emit('render-process-gone'); // 渲染崩溃同样放行
  assert.deepEqual(await pending3,{ok:false,error:'语音面板尚未就绪'});
  const pending4=h.surface.hotkeyPressed(); // 60ms 超时放行，永不悬挂
  assert.deepEqual(await pending4,{ok:false,error:'语音面板尚未就绪'});
});
test('dragging reaches the left edge (80px visible) and clamps on negative-x multi-monitor workareas',t=>{
  const h=fixture(t,{state:false});const win=openFloat(t,h);
  const start={x:win.bounds.x,y:win.bounds.y};
  h.floatInvoke(CHANNELS.drag,{phase:'start',x:start.x+50,y:start.y+50});
  h.floatInvoke(CHANNELS.drag,{phase:'move',x:-50000,y:start.y}); // 拖向左屏外
  h.floatInvoke(CHANNELS.drag,{phase:'end',x:-50000,y:start.y});
  assert.equal(win.bounds.x,0-SIZE_FOR.medium.width+80); // 左缘留 80px 可见（原公式会禁掉左半屏）
  // 负坐标显示器
  const h2=fixture(t,{state:false,workArea:{x:-1920,y:0,width:1920,height:1080}});
  const win2=openFloat(t,h2);
  const start2={x:win2.bounds.x,y:win2.bounds.y};
  h2.floatInvoke(CHANNELS.drag,{phase:'start',x:start2.x+50,y:start2.y+50});
  h2.floatInvoke(CHANNELS.drag,{phase:'move',x:-90000,y:start2.y});
  h2.floatInvoke(CHANNELS.drag,{phase:'end',x:-90000,y:start2.y});
  assert.equal(win2.bounds.x,-1920-SIZE_FOR.medium.width+80); // 同样只留 80px，右缘公式不受负 workArea 影响
  h2.floatInvoke(CHANNELS.drag,{phase:'start',x:win2.bounds.x+50,y:win2.bounds.y+50});
  h2.floatInvoke(CHANNELS.drag,{phase:'move',x:90000,y:win2.bounds.y+50});
  h2.floatInvoke(CHANNELS.drag,{phase:'end',x:90000,y:win2.bounds.y+50});
  assert.equal(win2.bounds.x,-1920+1920-80); // 右缘
});
test('preference effects: broadcast everything, cancel audio only for audio keys, appearance never interrupts speech',async t=>{
  const {createPreferenceEffects}=require('../src/voice/surface-main');
  const calls={hotkey:0,resize:0,cancel:0,broadcast:0};
  const effects=createPreferenceEffects({
    registerHotkey:()=>calls.hotkey++,
    preferencesChanged:()=>calls.resize++,
    cancelAudio:async()=>{calls.cancel++;},
    broadcast:()=>calls.broadcast++});
  const step=async(patch,expect)=>{const before={...calls};await effects({},patch);
    assert.equal(calls.hotkey-before.hotkey,expect.hotkey||0,JSON.stringify(patch));
    assert.equal(calls.resize-before.resize,expect.resize||0,JSON.stringify(patch));
    assert.equal(calls.cancel-before.cancel,expect.cancel||0,JSON.stringify(patch));
    assert.equal(calls.broadcast-before.broadcast,1,JSON.stringify(patch)); // 全部设置都广播
  };
  // 非音频改动绝不打断朗读
  for(const patch of [{volume:0.5},{continuous:false},{silenceMs:3000},{fastResponse:true},{autoSend:true},{chatModelKey:'ext:x/y'}])await step(patch,{});
  await step({orbSize:'small'},{resize:1});
  await step({hud:false},{resize:1});
  await step({reducedMotion:true},{resize:1});
  await step({shortcut:'Ctrl+K'},{hotkey:1});
  await step({shortcutEnabled:false},{hotkey:1});
  await step({engine:'mac'},{cancel:1});
  await step({recognition:'whisper'},{cancel:1});
  await step({voice:'晓晓'},{cancel:1});
  await step({muted:true},{cancel:1});
  // 组合改动：音频+外观同时变 → 取消且调整
  await step({engine:'edge',orbSize:'large'},{cancel:1,resize:1});
  assert.throws(()=>createPreferenceEffects({cancelAudio:'nope'}));
});
test('preference effects route shortcut changes through the transaction commit point (10.4)',async t=>{
  const {createPreferenceEffects}=require('../src/voice/surface-main');
  const seen=[];
  const effects=createPreferenceEffects({
    registerHotkey:()=>seen.push('registerHotkey'),
    changeVoiceShortcut:async(next,write)=>{seen.push(['changeVoiceShortcut',{...next}]);await write();seen.push('committed');},
    broadcast:()=>seen.push('broadcast')});
  await effects({shortcut:'Ctrl+Q',shortcutEnabled:true},{shortcut:'Ctrl+Q'},{commit:()=>seen.push('commit')});
  assert.deepEqual(seen,[['changeVoiceShortcut',{shortcut:'Ctrl+Q',shortcutEnabled:true}],'commit','committed','broadcast']);
  seen.length=0;
  await effects({shortcut:'Ctrl+Q',shortcutEnabled:true},{orbSize:'small'},{commit:()=>seen.push('commit')}); // 非快捷键改动直接提交
  assert.deepEqual(seen,['commit','broadcast']);
  // 无事务依赖时保持旧契约：仅注册（启动期行为不变）
  seen.length=0;
  const legacy=createPreferenceEffects({registerHotkey:()=>seen.push('registerHotkey'),broadcast:()=>seen.push('broadcast')});
  await legacy({},{shortcut:'X'});
  assert.deepEqual(seen,['registerHotkey','broadcast']);
  assert.throws(()=>createPreferenceEffects({changeVoiceShortcut:'nope'}));
});
