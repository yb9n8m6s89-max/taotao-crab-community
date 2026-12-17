'use strict';
// 透明悬浮光球（主进程侧）：浮窗生命周期、owner 绑定、快照通道、拖动/点穿、右键菜单、快捷键叫出与语音错误上报。
// 架构约束：主窗口 voice-panel 是唯一的音频/聊天控制器；浮窗只显示快照并把有限的操作转发回 owner。
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {atomicWriteFile}=require('../atomic-file');
const {localizeMenu}=require('../ui-language');

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// sessionRef 与 core/handoff 的 validRef 同规则；'new-window' 是选择框默认项。
const SESSION_REF=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const PHASES=Object.freeze(['idle','listening','transcribing','review','thinking','countdown','speaking','paused','muted','error','closed']);
const COMMAND_PHASES=Object.freeze(['choosing','prepared','armed']);
const ACTIONS=Object.freeze(['orb','mute','handoff','minimize','expand','end','retry','confirm','cancel','destination','settings','menu']);
const STEPS=Object.freeze(['open','asr','chat','tts','summarize','handoff','ui']);
const SIZE_FOR=Object.freeze({small:{width:360,height:480},medium:{width:400,height:550},large:{width:440,height:620}});
const MINI_SIZE=Object.freeze({width:100,height:100});
const DRAG_THRESHOLD=5;
const SNAPSHOT_MAX_BYTES=64*1024;
const STATE_MAX_BYTES=4096;
const FLOAT_PARTITION='voice-float';
const CHANNELS=Object.freeze({ready:'voice-surface-float:ready',action:'voice-surface-float:action',pointer:'voice-surface-float:pointer',drag:'voice-surface-float:drag',state:'voice-surface:state',toOwner:'voice-surface:action'});

const record=value=>!!value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const failure=(code,message)=>Object.assign(new Error(message||code),{code});
const num01=value=>Number.isFinite(value)?Math.min(1,Math.max(0,value)):0;
function text(value,max){return typeof value==='string'&&value.isWellFormed()?value.slice(0,max):'';}
function plain(value,max){return text(value,max).replace(/[\x00-\x1f\x7f]/g,'');}
function destinationId(value){return value==='new-window'||(typeof value==='string'&&SESSION_REF.test(value))?value:null;}

// —— 快照：闭合 schema，未知键一律丢弃；超限整体拒发（这些是本机已显示的聊天，不联网、不落日志）。
function sanitizeSnapshot(raw,defaults){
  if(!record(raw))return null;
  const out={
    visible:raw.visible===true,
    language:raw.language==='en'?'en':'zh',
    phase:PHASES.includes(raw.phase)?raw.phase:'idle',
    status:plain(raw.status,120),userText:plain(raw.userText,400),assistantText:plain(raw.assistantText,16000),speakingText:plain(raw.speakingText,200),notice:plain(raw.notice,400),
    retry:raw.retry===true,
    mini:raw.mini===true,muted:raw.muted===true,
    hud:defaults.hud===true,reducedMotion:defaults.reducedMotion===true,
    orbSize:['small','medium','large'].includes(defaults.orbSize)?defaults.orbSize:'small',
    // 浮窗文字跟随主软件浅深主题；未知值回落到浅色，body 保持透明。
    theme:raw.theme==='dark'?'dark':'light',
    level:num01(raw.level),
    spectrum:num01(raw.spectrum),
    bins:Array.isArray(raw.bins)?raw.bins.slice(0,128).map(num01):[],
    command:null,
  };
  if(record(raw.command)){
    const c=raw.command;
    if(UUID.test(c.id||'')&&COMMAND_PHASES.includes(c.phase)){
      const destinations=Array.isArray(c.destinations)?c.destinations.slice(0,12).map(item=>{
        const id=record(item)?destinationId(item.id):null;
        return id?{id,title:plain(item.title,200)}:null;
      }).filter(Boolean):[];
      const destinationIdValue=typeof c.destinationId==='string'&&c.destinationId.length<=128&&!/[\x00-\x1f\x7f]/.test(c.destinationId)?c.destinationId:'';
      out.command={id:c.id,phase:c.phase,title:plain(c.title,200),prompt:plain(c.prompt,2000),
        deadline:Number.isFinite(c.deadline)?Math.min(Math.max(c.deadline,0),8.64e15):0,
        requiresMouse:c.requiresMouse===true,answerProcessing:c.answerProcessing===true,destinationId:destinationIdValue,destinations};
    }
  }
  let encoded;try{encoded=Buffer.from(JSON.stringify(out),'utf8');}catch{return null;}
  if(encoded.length>SNAPSHOT_MAX_BYTES)return null;
  return out;
}

// —— 语音界面错误上报：结构化（时间/步骤/代码），限速，绝不写聊天内容或路径。
function createVoiceErrorReporter({write=()=>{},now=Date.now,maxPerMinute=30,minRepeatMs=1000,maxKeys=256}={}){
  if(typeof write!=='function'||typeof now!=='function')throw failure('VOICE_ERROR_ARGUMENT');
  let windowStart=0,count=0;
  const lastByKey=new Map();
  return input=>{
    if(!record(input)||!STEPS.includes(input.step)||typeof input.code!=='string'||!/^VOICE_[A-Z_]{1,60}$/.test(input.code))return {reported:false};
    const time=now(),key=input.step+':'+input.code;
    if(time-windowStart>=60000){windowStart=time;count=0;}
    const last=lastByKey.get(key)||0;
    if(count>=maxPerMinute||time-last<minRepeatMs)return {reported:false};
    // 有界去重表：不同 code 只增不减会无界增长，超过容量先淘汰最早的键。
    if(!lastByKey.has(key)&&lastByKey.size>=maxKeys)for(const oldest of lastByKey.keys()){lastByKey.delete(oldest);break;}
    lastByKey.set(key,time);count+=1;
    try{write(`${new Date(time).toISOString()} voice-ui step=${input.step} code=${input.code}`);}catch{}
    return {reported:true};
  };
}

function createVoiceSurfaceDesktop({BrowserWindow,screen,Menu,ipcMain,
  floatHtmlPath,floatPreloadPath,stateFile=null,preferences=null,
  isQuitting=()=>false,isMainSender=()=>false,identityOf=()=>null,getOwnerSender=()=>null,
  getMainSender=()=>null,createHiddenMain=null,onAction=()=>{},presentSettings=()=>{},
  logError=()=>{},readyTimeoutMs=20000}={}){
  if(!BrowserWindow||!screen||!Menu||!ipcMain||typeof floatHtmlPath!=='string'||typeof floatPreloadPath!=='string')throw failure('VOICE_SURFACE_ARGUMENT');
  if([isQuitting,isMainSender,identityOf,getOwnerSender,getMainSender,onAction,presentSettings,logError].some(fn=>typeof fn!=='function')||
    (createHiddenMain!==null&&typeof createHiddenMain!=='function'))throw failure('VOICE_SURFACE_ARGUMENT');
  const htmlURL=pathToFileURL(floatHtmlPath).href;
  let bound=null;            // {owner:'desktop:N', epoch, wc}
  let float=null;            // {win, wc, mini}
  let lastSnapshot=null;
  let dragState=null;
  let disposed=false;
  const prefs=()=>{try{const value=preferences?.get?.();return record(value)?value:{};}catch{return {};}};
  const sizeFor=mini=>mini?{...MINI_SIZE}:(SIZE_FOR[prefs().orbSize]||SIZE_FOR.small);

  function loadState(){
    if(!stateFile)return null;
    let fd;try{
      fd=fs.openSync(stateFile,'r');
      const stat=fs.fstatSync(fd);
      if(!stat.isFile()||stat.size>STATE_MAX_BYTES)throw Error();
      const buffer=Buffer.alloc(stat.size);fs.readSync(fd,buffer,0,buffer.length,0);
      const value=JSON.parse(buffer.toString('utf8'));
      if(!record(value)||!Number.isFinite(value.x)||!Number.isFinite(value.y)||Math.abs(value.x)>100000||Math.abs(value.y)>100000)return null;
      return {x:Math.round(value.x),y:Math.round(value.y),mini:value.mini===true};
    }catch{return null;}
    finally{if(fd!==undefined)try{fs.closeSync(fd);}catch{}}
  }
  function saveState(bounds,mini){
    if(!stateFile)return;
    try{atomicWriteFile(stateFile,JSON.stringify({x:Math.round(bounds.x),y:Math.round(bounds.y),mini:mini===true})+'\n',{mode:0o600});}
    catch(error){logError('语音悬浮窗位置保存失败');}
  }
  function clearState(){if(stateFile)try{fs.rmSync(stateFile,{force:true});}catch{}}
  function clampInto(bounds,mini){
    let area;try{area=screen.getDisplayMatching(bounds).workArea;}catch{try{area=screen.getPrimaryDisplay().workArea;}catch{return bounds;}}
    const width=bounds.width||sizeFor(mini).width,height=bounds.height||sizeFor(mini).height;
    // 左右对称：拖到左右边缘都各留 80px 可见（负坐标的多显示器 workArea 同样适用）。
    const x=Math.min(Math.max(bounds.x,area.x-width+80),area.x+area.width-80);
    const y=Math.min(Math.max(bounds.y,area.y-4),area.y+area.height-60);
    return {x:Math.round(x),y:Math.round(y),width,height};
  }
  function defaultBounds(mini){
    const size=sizeFor(mini);let area;
    try{area=screen.getPrimaryDisplay().workArea;}catch{return {x:40,y:40,...size};}
    return {x:area.x+area.width-size.width-24,y:area.y+24,...size};
  }
  function attachGuards(win){
    const deny=event=>{try{event.preventDefault();}catch{}};
    win.webContents.on('will-navigate',deny);
    win.webContents.on('will-attach-webview',deny);
    win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
    try{win.webContents.session.setPermissionRequestHandler((_wc,_permission,callback)=>callback(false));}catch{}
  }
  function createFloatWindow(mini){
    const size=sizeFor(mini);
    const saved=loadState();
    const initial=saved&&saved.mini===mini?clampInto({x:saved.x,y:saved.y,width:size.width,height:size.height},mini):defaultBounds(mini);
    const win=new BrowserWindow({...initial,width:size.width,height:size.height,
      transparent:true,frame:false,hasShadow:false,alwaysOnTop:true,skipTaskbar:true,
      resizable:false,movable:false,minimizable:false,maximizable:false,fullscreenable:false,
      show:false,backgroundColor:'#00000000',
      webPreferences:{preload:floatPreloadPath,contextIsolation:true,nodeIntegration:false,sandbox:true,
        backgroundThrottling:false,spellcheck:false,webviewTag:false,partition:FLOAT_PARTITION}});
    try{win.setAlwaysOnTop(true,'floating');}catch{}
    // 初始即为点穿状态：透明区域不挡住下面的软件，等渲染端 pointer({interactive:true}) 解锁。
    try{win.setIgnoreMouseEvents(true,{forward:true});}catch{}
    attachGuards(win);
    win.on('closed',()=>{if(float&&float.win===win)float=null;});
    win.loadFile(floatHtmlPath).catch(()=>logError('语音悬浮窗页面加载失败'));
    float={win,wc:win.webContents,mini:mini===true};
    win.once('ready-to-show',()=>{if(!disposed&&float&&float.win===win&&!isQuitting())win.showInactive();});
    return win;
  }
  // 浮窗事件鉴权：精确 mainFrame URL + 本浮窗 WC + 存活的 owner（epoch 一致）；owner 已变则解绑。
  function ownerAlive(){
    if(!bound)return null;
    const owner=getOwnerSender(bound.owner);
    if(!owner||owner.isDestroyed()){unbind();return null;}
    const identity=identityOf(owner);
    if(!identity||identity.epoch!==bound.epoch){unbind();return null;}
    return owner;
  }
  function unbind(){
    bound=null;lastSnapshot=null;
    if(float&&!float.win.isDestroyed()){try{float.win.hide();}catch{}}
  }
  function sendState(snapshot){
    if(!float||float.win.isDestroyed()||disposed)return false;
    try{float.wc.send(CHANNELS.state,snapshot);return true;}catch{return false;}
  }
  function resize(mini){
    if(!float||float.win.isDestroyed())return;
    const win=float.win,bounds=win.getBounds();
    const size=sizeFor(mini);
    const clamped=clampInto({x:bounds.x,y:bounds.y,width:size.width,height:size.height},mini);
    try{win.setBounds({x:clamped.x,y:clamped.y,width:size.width,height:size.height});}catch{}
    float.mini=mini;
  }
  function snapMiniToEdge(){
    if(!float||float.win.isDestroyed()||!float.mini)return;
    const win=float.win,bounds=win.getBounds();
    let area;try{area=screen.getDisplayMatching(bounds).workArea;}catch{return;}
    const x=(bounds.x+bounds.width/2)<area.x+area.width/2?area.x:area.x+area.width-bounds.width;
    const y=Math.min(Math.max(bounds.y,area.y),area.y+area.height-bounds.height);
    try{win.setBounds({x:Math.round(x),y:Math.round(y),width:bounds.width,height:bounds.height});}catch{}
    saveState({x,y},true);
  }

  // —— owner 侧通道（main.js 的 handle() 已先做 isMainRenderer 鉴权）——
  function ownerIdentity(event){
    if(disposed||isQuitting())return null;
    if(!isMainSender(event))return null;
    const identity=identityOf(event.sender);
    if(!identity||!/^desktop:[1-9]\d{0,15}$/.test(identity.owner)||!Number.isSafeInteger(identity.epoch))return null;
    return {...identity,wc:event.sender};
  }
  function show(event,input){
    const owner=ownerIdentity(event);
    if(!owner)return {shown:false,error:'语音悬浮窗只能由语音面板打开'};
    const mini=record(input)?input.mini===true:false;
    if(bound&&bound.owner!==owner.owner){
      const current=getOwnerSender(bound.owner);
      const identity=current&&!current.isDestroyed()?identityOf(current):null;
      if(current&&identity&&identity.epoch===bound.epoch)return {shown:false,error:'语音悬浮窗正在另一个窗口使用'};
      unbind();
    }
    if(!float||float.win.isDestroyed())createFloatWindow(mini);
    bound={owner:owner.owner,epoch:owner.epoch,wc:owner.wc};
    if(float&&float.mini!==mini)resize(mini);
    if(float&&!float.win.isDestroyed()&&!float.win.isVisible())float.win.showInactive();
    if(lastSnapshot)sendState(lastSnapshot);
    return {shown:true};
  }
  function hide(event){
    const owner=ownerIdentity(event);
    if(!owner)return {hidden:false,error:'语音悬浮窗只能由语音面板关闭'};
    if(bound&&bound.owner===owner.owner&&float&&!float.win.isDestroyed())float.win.hide();
    return {hidden:true};
  }
  function publish(event,snapshot){
    const owner=ownerIdentity(event);
    if(!owner||!bound||bound.owner!==owner.owner)return {published:false,error:'语音悬浮窗未绑定'};
    const value=sanitizeSnapshot(snapshot,{orbSize:prefs().orbSize,hud:prefs().hud===true,reducedMotion:prefs().reducedMotion===true});
    if(!value)return {published:false,error:'语音界面数据无效'};
    lastSnapshot=value;
    if(!float||float.mini!==value.mini)resize(value.mini);
    sendState(value);
    return {published:true};
  }
  function resetPosition(event){
    const owner=ownerIdentity(event);
    if(!owner)return {reset:false,error:'语音悬浮窗只能由语音面板重置'};
    clearState();
    if(float&&!float.win.isDestroyed()){
      const mini=float.mini,bounds=defaultBounds(mini);
      try{float.win.setBounds(bounds);}catch{}
      saveState(bounds,mini);
    }
    return {reset:true};
  }

  // —— 浮窗侧通道（独立鉴权，不复用 isMainRenderer）——
  function register(){
    const wrap=(channel,work)=>ipcMain.handle(channel,(event,input)=>{
      try{
        if(disposed||isQuitting()||!float||float.wc!==event?.sender||event.sender.isDestroyed())return {ok:false,error:'语音悬浮窗未就绪'};
        if(event.senderFrame!==event.sender.mainFrame||event.sender.getURL().split(/[?#]/)[0]!==htmlURL)return {ok:false,error:'语音悬浮窗未就绪'};
        return work(event,input);
      }catch(error){logError('语音悬浮窗通道失败');return {ok:false,error:'语音悬浮窗未就绪'};}
    });
    wrap(CHANNELS.ready,()=>lastSnapshot);
    wrap(CHANNELS.pointer,(event,input)=>{
      if(!record(input))return {ok:false};
      const interactive=input.interactive===true;
      if(float&&!float.win.isDestroyed()){try{float.win.setIgnoreMouseEvents(!interactive,{forward:true});}catch{}}
      return {ok:true};
    });
    wrap(CHANNELS.drag,(event,input)=>dragHandler(input));
    wrap(CHANNELS.action,(event,input)=>actionHandler(event,input));
  }
  function dragHandler(input){
    if(!record(input)||!['start','move','end','cancel'].includes(input.phase)||!float||float.win.isDestroyed())return {ok:false};
    const win=float.win;
    const x=Number(input.x),y=Number(input.y);
    if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>100000||Math.abs(y)>100000)return {ok:false};
    if(input.phase==='start'){dragState={x0:x,y0:y,last:{x,y},origin:win.getBounds(),moved:false};return {ok:true,moved:false};}
    if(!dragState)return {ok:false};
    if(input.phase==='move'){
      const dx=x-dragState.last.x,dy=y-dragState.last.y;
      dragState.last={x,y};
      if(!dragState.moved){
        if(Math.hypot(x-dragState.x0,y-dragState.y0)<DRAG_THRESHOLD)return {ok:true,moved:false};
        dragState.moved=true;
      }
      const next=clampInto({x:dragState.origin.x+(x-dragState.x0),y:dragState.origin.y+(y-dragState.y0),width:dragState.origin.width,height:dragState.origin.height},float.mini);
      try{win.setBounds({x:next.x,y:next.y,width:dragState.origin.width,height:dragState.origin.height});}catch{}
      return {ok:true,moved:true};
    }
    const moved=dragState.moved;dragState=null;
    if(moved&&input.phase==='end'){
      const bounds=win.getBounds();
      if(float.mini)snapMiniToEdge();else saveState(bounds,false);
    }
    return {ok:true,moved};
  }
  function popupMenu(win){
    if(!Menu)return;
    const forward=action=>{const owner=ownerAlive();if(owner)try{onAction(owner,action);}catch{}};
    const template=[
      {label:'语音设置',click:()=>{try{presentSettings();}catch{}forward({type:'settings'});}},
      {label:lastSnapshot?.muted?'取消静音':'静音',click:()=>forward({type:'mute'})},
      {label:'缩小',click:()=>forward({type:'minimize'})},
      {label:'结束语音聊天',click:()=>forward({type:'end'})},
    ];
    localizeMenu(template,lastSnapshot?.language);
    const menu=Menu.buildFromTemplate(template);
    try{menu.popup({window:win});}catch(error){logError('语音悬浮窗菜单无法显示');}
  }
  function actionHandler(event,input){
    if(!record(input))return {ok:false,error:'语音操作无效'};
    const type=ACTIONS.includes(input.type)?input.type:null;
    if(!type)return {ok:false,error:'语音操作无效'};
    if(type==='menu'){if(ownerAlive())popupMenu(float.win);return {ok:true};}
    const owner=ownerAlive();
    if(!owner)return {ok:false,error:'语音悬浮窗未绑定'};
    let action={type};
    if(type==='settings'){try{presentSettings();}catch{}} // 浮窗进入语音设置的唯一入口：聚焦主窗口再转发
    if(type==='destination'){
      const id=destinationId(input.id);
      if(!id)return {ok:false,error:'语音执行目标无效'};
      action.id=id;
    }else if(type==='end'){
      if(typeof input.confirmed!=='boolean')return {ok:false,error:'语音结束确认无效'};
      action.confirmed=input.confirmed;
    }else if(type==='confirm'||type==='cancel'){
      if(input.id!==undefined){if(typeof input.id!=='string'||!UUID.test(input.id))return {ok:false,error:'语音操作无效'};action.id=input.id;}
    }
    try{onAction(owner,action);}catch{}
    return {ok:true};
  }

  // —— 快捷键叫出 ——
  // 没有主窗口时隐藏建一个并等它的 voiceRendererReady（由 main 的 renderer-ready
  // handle 调 rendererReady(wc) 通知）；窗口关闭/渲染崩溃/超时都会放行失败。
  let hiddenWaiter=null;
  function hiddenMainReady(){
    if(hiddenWaiter)return hiddenWaiter.promise;
    if(typeof createHiddenMain!=='function')return Promise.resolve(null);
    let created;
    try{created=createHiddenMain();}catch(error){logError('语音面板隐藏窗口创建失败');return Promise.resolve(null);}
    if(!created||!created.win||!created.wc)return Promise.resolve(null);
    const {win,wc}=created;
    let done=false,timer=null;
    const waiter={wc,promise:null,finish:null};
    waiter.finish=ok=>{
      if(done)return;done=true;
      clearTimeout(timer);
      if(hiddenWaiter===waiter)hiddenWaiter=null;
      try{win.removeListener('closed',onGone);}catch{}
      try{wc.removeListener('destroyed',onGone);}catch{}
      try{wc.removeListener('render-process-gone',onGone);}catch{}
      resolveWaiter(ok&&!wc.isDestroyed()?wc:null);
    };
    let resolveWaiter;
    waiter.promise=new Promise(resolve=>{resolveWaiter=resolve;});
    waiter.promise.catch(()=>{});
    const onGone=()=>waiter.finish(false);
    timer=setTimeout(()=>waiter.finish(false),readyTimeoutMs);
    timer.unref?.();
    try{win.once('closed',onGone);}catch{}
    try{wc.once('destroyed',onGone);}catch{}
    try{wc.once('render-process-gone',onGone);}catch{}
    hiddenWaiter=waiter;
    return waiter.promise;
  }
  function rendererReady(wc){
    if(hiddenWaiter&&wc&&hiddenWaiter.wc===wc)hiddenWaiter.finish(true); // 只有这个确切的 WC 能解锁
    return hiddenWaiter?false:true;
  }
  async function hotkeyPressed(){
    if(disposed||isQuitting())return {ok:false,error:'应用正在退出'};
    let target=ownerAlive();
    if(!target){const current=getMainSender();if(current&&!current.isDestroyed())target=current;}
    if(!target)target=await hiddenMainReady();
    if(!target||target.isDestroyed())return {ok:false,error:'语音面板尚未就绪'};
    try{target.send(CHANNELS.toOwner,{type:'hotkey'});}catch{return {ok:false,error:'语音面板尚未就绪'};}
    return {ok:true};
  }
  function preferencesChanged(){
    if(!float||float.win.isDestroyed())return;
    resize(float.mini);
    if(lastSnapshot){const value=sanitizeSnapshot(lastSnapshot,{orbSize:prefs().orbSize,hud:prefs().hud===true,reducedMotion:prefs().reducedMotion===true});if(value){lastSnapshot=value;sendState(value);}}
  }
  function closeOwner(wc,epoch){
    if(!bound||!wc||bound.wc!==wc||bound.epoch!==epoch)return false;
    unbind();return true;
  }
  function dispose(){
    if(disposed)return;disposed=true;
    if(float&&!float.win.isDestroyed()){try{float.win.destroy();}catch{}}
    float=null;bound=null;lastSnapshot=null;dragState=null;
  }
  return {show,hide,publish,resetPosition,register,hotkeyPressed,rendererReady,preferencesChanged,closeOwner,dispose,
    get debug(){return {get bound(){return bound;},get float(){return float?{mini:float.mini,bounds:float.win.isDestroyed()?null:float.win.getBounds()}:null;},get lastSnapshot(){return lastSnapshot;}};}};
}

// —— 语音偏好生效回调：外观/快捷键即时生效，仅音频类改动取消进行中的任务，全部改动都广播。
// hooks.commit（10.4）：快捷键改动时由调用方传入的提交点（原子写偏好），在「新键已保留、
// 旧键未释放」的事务窗口内执行；冲突/写失败会抛出且不产生任何生效广播。
function createPreferenceEffects({registerHotkey=()=>{},changeVoiceShortcut=null,preferencesChanged=()=>{},cancelAudio=async()=>{},broadcast=()=>{}}={}){
  if([registerHotkey,preferencesChanged,broadcast].some(fn=>typeof fn!=='function')||typeof cancelAudio!=='function')throw failure('VOICE_SURFACE_ARGUMENT');
  if(changeVoiceShortcut!==null&&typeof changeVoiceShortcut!=='function')throw failure('VOICE_SURFACE_ARGUMENT');
  return async(_prefs,patch,hooks={})=>{
    if(!record(patch))return;
    const commit=hooks&&typeof hooks.commit==='function'?hooks.commit:null;
    if(['shortcut','shortcutEnabled'].some(key=>Object.hasOwn(patch,key))){
      if(commit&&changeVoiceShortcut){
        // 10.4 事务：先保留新键 → commit() 落盘 → 成功后才释放旧键
        await changeVoiceShortcut({shortcut:_prefs&&_prefs.shortcut,shortcutEnabled:_prefs&&_prefs.shortcutEnabled===true},commit);
      }else if(commit){
        commit();
      }else{
        registerHotkey(); // 旧契约兼容：无提交点时仅注册
      }
    }else if(commit){
      commit();
    }
    if(['orbSize','hud','reducedMotion'].some(key=>Object.hasOwn(patch,key)))preferencesChanged();
    // 只有真正影响音频的改动才取消进行中的语音任务；外观/快捷键/停顿时长等绝不打断朗读。
    if(['recognition','engine','voice','muted'].some(key=>Object.hasOwn(patch,key)))await cancelAudio();
    // 所有设置改动都广播，主窗口与浮窗保持同步（continuous/silenceMs/volume 等也要）。
    broadcast('voice-audio:event',{kind:'preferences-changed'});
  };
}

// —— 全局快捷键：语音键优先，应用键同键时让位并报告冲突；分别注册，绝不用 unregisterAll 清掉语音键。
function createVoiceHotkey({globalShortcut,preferences,isDev=false,onVoiceHotkey=()=>{},onAppHotkey=()=>{},getAppHotkey=()=>'',log=()=>{}}={}){
  if(!globalShortcut||typeof onVoiceHotkey!=='function'||typeof onAppHotkey!=='function'||typeof getAppHotkey!=='function'||typeof log!=='function')throw failure('VOICE_HOTKEY_ARGUMENT');
  const APP_CONFLICT='这个快捷键已用于呼出语音光球；如要保留原来的主窗口呼出，请在语音设置里换一个键';
  const APP_OCCUPIED='这个快捷键被其他程序占用了，换一个试试';
  const HOTKEY_CONFLICT='这个快捷键被占用了，请换一个';
  const accelerator=value=>typeof value==='string'&&/^[A-Za-z0-9]+(\+[A-Za-z0-9]+){0,3}$/.test(value)&&value?value:'';
  let voiceRegistered='';   // 当前持有的语音键
  let appRegistered='';     // 当前持有的主窗口键
  const drop=accel=>{try{globalShortcut.unregister(accel);}catch{}};
  const grab=(accel,handler)=>{
    try{return globalShortcut.register(accel,handler)===true;}
    catch(error){log('快捷键注册失败：'+(error&&error.message||''));return false;}
  };
  const voiceHandler=()=>{try{onVoiceHotkey();}catch(error){log('语音快捷键处理失败');}};
  function release(){
    if(voiceRegistered)drop(voiceRegistered);
    if(appRegistered)drop(appRegistered);
    voiceRegistered='';appRegistered='';
  }
  // 返回 {voice:{ok,accelerator},app:{ok,conflict,error}}；注册成功才算可用。（仅启动期全量重注册）
  function register(){
    release();
    if(isDev)return {voice:{ok:true,accelerator:''},app:{ok:true,conflict:false}};
    let voicePrefs={};
    try{voicePrefs=preferences?.get?.()||{};}catch{}
    const voiceAccelerator=voicePrefs.shortcutEnabled===true?accelerator(voicePrefs.shortcut):'';
    const voice={ok:true,accelerator:voiceAccelerator};
    if(voiceAccelerator){
      voice.ok=grab(voiceAccelerator,voiceHandler);
      if(voice.ok)voiceRegistered=voiceAccelerator;
      else log('语音快捷键 '+voiceAccelerator+' 被其他程序占用，悬浮球快捷键不可用');
    }
    const appAccelerator=accelerator(getAppHotkey());
    let app={ok:true,conflict:false};
    if(appAccelerator){
      if(appAccelerator===voiceAccelerator&&voice.ok){
        // 同键语音优先：主窗口呼出键不注册，由设置界面提示换键。
        app={ok:false,conflict:true,error:APP_CONFLICT};
      }else{
        app.ok=grab(appAccelerator,onAppHotkey);
        if(app.ok)appRegistered=appAccelerator;
        else{app.error=APP_OCCUPIED;log('主窗口快捷键 '+appAccelerator+' 注册失败');}
      }
    }
    return {voice,app};
  }
  // 10.4 设置事务：先保留新键（旧键原封不动，不先释放），提交点 write() 原子写偏好成功后才释放旧键。
  // 新键被占 → 在提交前抛 VOICE_HOTKEY_CONFLICT（偏好与按键保持原状）；写失败 → 注销保留的新键并恢复
  // 让出的应用键（旧键从未被动过）。next:{shortcut,shortcutEnabled}；成功返回 {ok:true,voice,app}。
  async function changeVoiceShortcut(next,write){
    if(!record(next)||typeof write!=='function')throw failure('VOICE_HOTKEY_ARGUMENT');
    const desired=next.shortcutEnabled===true?accelerator(next.shortcut):'';
    if(isDev){await write();return {ok:true,voice:{ok:true,accelerator:desired},app:{ok:true,conflict:false}};}
    const appKey=accelerator(getAppHotkey());
    let reserved='',yieldedApp=false;
    try{
      if(desired&&desired!==voiceRegistered){
        if(appKey&&appRegistered===appKey&&desired===appKey){
          drop(appKey);appRegistered='';yieldedApp=true; // 同键语音优先：先让出自己的应用键再保留
        }
        if(!grab(desired,voiceHandler)){
          if(yieldedApp&&grab(appKey,onAppHotkey))appRegistered=appKey; // 让键后保留失败：立即恢复应用键
          throw failure('VOICE_HOTKEY_CONFLICT',HOTKEY_CONFLICT);
        }
        reserved=desired;
      }
      await write(); // 提交点：偏好原子落盘；抛错=写失败
      if(voiceRegistered&&voiceRegistered!==desired)drop(voiceRegistered); // 成功后才释放旧键
      voiceRegistered=desired;
      if(!yieldedApp&&appKey&&appRegistered===''&&appKey!==voiceRegistered){
        if(grab(appKey,onAppHotkey))appRegistered=appKey; // 语音键移走/关闭后尽力补回主窗口键
      }
      return {ok:true,voice:{ok:true,accelerator:desired},
        app:yieldedApp?{ok:false,conflict:true,error:APP_CONFLICT}:{ok:!appKey||appRegistered===appKey,conflict:false}};
    }catch(error){
      if(reserved)drop(reserved); // 注销保留的新键；旧语音键全程未动
      if(yieldedApp&&grab(appKey,onAppHotkey))appRegistered=appKey;
      throw error;
    }
  }
  function dispose(){release();}
  return {register,changeVoiceShortcut,dispose};
}

module.exports={createVoiceSurfaceDesktop,sanitizeSnapshot,createVoiceErrorReporter,createVoiceHotkey,createPreferenceEffects,SIZE_FOR,MINI_SIZE,DRAG_THRESHOLD,ACTIONS,STEPS,CHANNELS};
