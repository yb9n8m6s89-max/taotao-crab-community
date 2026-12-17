'use strict';
const {PROTOCOLS}=require('../helpers/model-protocol');
// 13A 主进程接线工厂：main.js 以显式依赖调用，UI 与语音共用同一 registry。
// 返回 {service,registry,coordinator,bridge,announceEvent,resolveTarget,summary}。
// service 传给 createVoiceCommandDesktop 的 actionService。

const path=require('node:path'),crypto=require('node:crypto');
const {randomUUID}=require('node:crypto');
const {within,createPathPolicy}=require('../path-policy');
const {createAppActionRegistry}=require('./registry');
const {createAppActionCoordinator}=require('./coordinator');
const {createActionPlanner}=require('./planner');
const {createDesktopBridge}=require('./desktop');
const {createContextStore}=require('./context');
const {ACTIONS}=require('./catalog');
const {requiresIntentReview}=require('../voice/handoff-intent');

const PERMISSION_RANK={plan:0,default:1,acceptEdits:2,dontAsk:2,auto:3,bypassPermissions:4};
const MAX_MODEL_ITEMS=10;
// 18.4：执行器数值范围表（模块级导出，与 catalog.js 的 schema 单测对齐，防止漂移）。
const SETTINGS_KEYS={
  notify:{type:'bool',field:'notify'},
  openingEnabled:{type:'bool',field:'openingEnabled'},
  remoteSafeMode:{type:'bool',field:'remoteSafeMode'},
  keepAwakeWhileRemote:{type:'bool',field:'remote.keepAwake'},
  fontSize:{type:'number',field:'fontSize',min:11,max:24,int:true},
  launchAtLogin:{type:'bool',field:'openAtLogin'},
  delegationMode:{type:'string',field:'delegationMode',enum:['eager','balanced']},
};
const VOICE_KEYS={
  rate:{type:'number',min:0.5,max:2,pref:'rate'},
  fallbackVoice:{type:'string',pref:'fallbackVoice',max:160},
  fastResponse:{type:'bool',pref:'fastResponse'},
  continuous:{type:'bool',pref:'continuous'},
  silenceMs:{type:'number',min:1000,max:10000,int:true,pref:'silenceMs'},
  defaultDestination:{type:'string',enum:['new-window','ask'],pref:'destinationMode'},
  recognition:{type:'string',enum:['mac','whisper','online'],pref:'recognition'},
  voiceCommandsEnabled:{type:'bool',wake:'voiceCommandsEnabled'},
  sensitivity:{type:'string',enum:['low','normal','high'],wake:'sensitivity'},
};
const COMMAND_TOOLS=/^(?:bash|terminal|shell|command|exec|computer|mcp__helpers__run_agent)/i;
// 主进程可信且明确只读的工具集合；其余未知/自称只读的一律 fail closed。
const SAFE_READ_TOOLS=new Set(['Read','Grep','Glob','LS','TodoWrite','Task','NotebookRead','WebFetch','WebSearch']);
const FILE_WRITE_TOOLS=new Set(['Write','Edit','MultiEdit','NotebookEdit']);
// 固定分类（权限播报与 native 判定共用）：绝不返回工具参数/正文。
function permissionCategory(toolName){
  if(COMMAND_TOOLS.test(toolName))return 'command';
  if(FILE_WRITE_TOOLS.has(toolName))return 'write';
  if(SAFE_READ_TOOLS.has(toolName))return 'read';
  return 'unknown'; // 含全部 mcp__* 与任何未知工具
}
const PERMISSION_NOTICE={command:'请求运行命令',write:'请求修改文件',read:'请求读取文件',unknown:'请求使用一个扩展工具'};

function createAppActionWiring(deps){
  const {handle,voiceSender,rendererEpochs,liveWindows,voiceWindow,activeWindow,createWindow,
    sessions,getConfig,setConfig,saveConfig,validConfig,nativeTheme,broadcast,dialog,BrowserWindow,
    voiceContext,dataDir,homeDir,helpersStore,runSchedule,createTray,publishRemoteState,
    voicePreferences,voiceSurface,voiceWake,powerMonitor,isQuitting,classifyHandoff,
    getVoiceChat=null,getVoiceCommands=()=>null,remote=null,applyKeepAwake=null,prefEffects=null,
    nativeConfirm=null,getAnnounceOwner=()=>null}=deps;
  // 依赖按真实类型校验：函数用 typeof，容器/对象逐一核对；启动即失败，绝不静默降级。
  for(const name of ['handle','voiceSender','liveWindows','getConfig','setConfig','saveConfig','validConfig',
    'broadcast','runSchedule','publishRemoteState','isQuitting','classifyHandoff']){
    if(typeof deps[name]!=='function')throw new Error('动作接线依赖无效（应为函数）：'+name);
  }
  // 对象依赖按成员校验（真实 Electron/主进程对象不是函数）。
  for(const [name,member,type] of [
    ['voiceContext','resolveWorkspace','function'],
    ['helpersStore','loadHelpers','function'],
    ['voicePreferences','get','function'],
    ['voiceWake','setSettings','function'],
    ['powerMonitor','on','function'],
  ]){
    const value=deps[name];
    if(!value||typeof value!=='object'||typeof value[member]!==type)
      throw new Error('动作接线依赖无效（缺少 '+member+'）：'+name);
  }
  // main.js 真实实现是 WeakMap（按 webContents 弱引用）：按 get/set 鸭子校验，
  // Map/WeakMap 都接受。
  if(!(rendererEpochs instanceof Map)&&!(rendererEpochs instanceof WeakMap))
    throw new Error('动作接线依赖无效：rendererEpochs 应为 Map/WeakMap');
  if(typeof rendererEpochs.get!=='function'||typeof rendererEpochs.set!=='function')
    throw new Error('动作接线依赖无效：rendererEpochs.get/set');
  if(!(sessions instanceof Map))throw new Error('动作接线依赖无效：sessions 应为 Map');
  // BrowserWindow 是 Electron 的 class（function）；其余按对象成员校验。
  if(typeof deps.BrowserWindow!=='function'&&(!deps.BrowserWindow||typeof deps.BrowserWindow!=='object'))
    throw new Error('动作接线依赖无效：BrowserWindow');
  for(const name of ['nativeTheme','dialog','voiceSurface']){
    const value=deps[name];
    if(!value||typeof value!=='object')throw new Error('动作接线依赖无效（应为对象）：'+name);
  }
  if(typeof createWindow!=='function'||typeof createTray!=='function')throw new Error('动作接线依赖无效：createWindow/createTray');
  if(typeof dataDir!=='string'||!path.isAbsolute(dataDir))throw new Error('动作接线依赖无效：dataDir');
  if(typeof homeDir!=='string'||!path.isAbsolute(homeDir))throw new Error('动作接线依赖无效：homeDir');
  const appActionContextStore=createContextStore();
  // renderer 发布的上下文快照（Root 心跳续期）：严校验、按 owner/epoch 缓存、
  // 旧 revision 不覆盖新状态。正文/工具参数/密钥不进 context。
  handle('app-action:context',(e,snapshot)=>{
    const owner='desktop:'+e.sender.id;
    if(!appActionContextStore.publish(owner,rendererEpochs.get(e.sender),snapshot))throw new Error('动作上下文无效');
    return {ok:true};
  });
  // 固定 getter：只回动作 id 列表，不做任意桥接。
  handle('app-action:catalog',()=>ACTIONS.map(action=>({id:action.id})));
  const appActionBridge=createDesktopBridge({
    getSender:(owner,epoch)=>{const sender=voiceSender(owner);
      return sender&&!sender.isDestroyed()&&rendererEpochs.get(sender)===epoch?sender:null;},
    isLive:(sender,owner,epoch)=>liveWindows().some(w=>w.webContents===sender)&&rendererEpochs.get(sender)===epoch,
    registerAck:ack=>{handle('app-action:ack',(e,payload)=>({ok:ack(e.sender,payload||{})}));},
  });
  // renderer 侧固定 handler 的统一执行器：UI 与语音都经 registry 走同一条桥。
  const appActionExecutors=new Map();
  const invokeRenderer=actionId=>async({params,owner,epoch,origin,targetRef,nativeConfirmed,permissionMode,phoneProof})=>
    appActionBridge.invoke({actionId,params,owner,epoch,origin,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed?{nativeConfirmed:true}:{}),...(permissionMode?{permissionMode}:{}),...(phoneProof?{phoneProof}:{})});
  for(const action of ACTIONS){
    if(action.route==='renderer')appActionExecutors.set(action.id,invokeRenderer(action.id));
  }
  const desktopVoiceControl=appActionExecutors.get('voice.chat.control');
  appActionExecutors.set('voice.chat.control',async input=>{
    if(input.origin!=='phone')return desktopVoiceControl(input);
    if(typeof deps.phoneVoiceControl!=='function'||typeof input.phoneGuard!=='function'||input.params.index!==undefined||!['open','new','history','pause','resume','summarize','handoff'].includes(input.params.operation))return {status:'denied',error:'请在电脑上确认'};
    input.phoneGuard();return deps.phoneVoiceControl(input.phoneOwner,input.params.operation,input.phoneGuard,input.phoneCancelRegister,input.phoneTask);
  });
  const desktopVoiceEnd=appActionExecutors.get('voice.end');
  appActionExecutors.set('voice.end',async input=>{
    if(input.origin!=='phone')return desktopVoiceEnd(input);
    if(typeof deps.phoneVoiceControl!=='function'||typeof input.phoneGuard!=='function')return {status:'denied',error:'请在电脑上确认'};
    input.phoneGuard();return deps.phoneVoiceControl(input.phoneOwner,'end',input.phoneGuard);
  });
  const desktopWebManage=appActionExecutors.get('web.manage');
  appActionExecutors.set('web.manage',async input=>{
    if(input.origin!=='phone')return desktopWebManage(input);
    if(typeof deps.phoneWebManage!=='function'||typeof input.phoneGuard!=='function'||!['add','up','down'].includes(input.params.operation))return {status:'denied',error:'请在电脑上确认'};
    return deps.phoneWebManage(input.params,input.phoneGuard);
  });
  const desktopAgentManage=appActionExecutors.get('agent.manage');
  appActionExecutors.set('agent.manage',async input=>{
    if(input.origin!=='phone')return desktopAgentManage(input);
    if(typeof deps.phoneAgentManage!=='function'||typeof input.phoneGuard!=='function'||input.params.operation!=='disable')return {status:'denied',error:'请在电脑上确认'};
    return deps.phoneAgentManage(input.params,input.phoneGuard);
  });
  // ---------- 主进程侧辅助（复用现有逻辑，不另写第二套业务） ----------
  // 权限请求按 owner/epoch 隔离：别窗或重载前的权限绝不影响本窗的判定与目标。
  function pendingPermissionRequests(owner,epoch){
    const out=[];
    for(const session of sessions.values()){
      if(!session||!session.permissions)continue;
      if(owner&&'desktop:'+(session.owner&&session.owner.id)!==owner)continue;
      if(epoch!==undefined&&(!session.owner||rendererEpochs.get(session.owner)!==epoch))continue;
      for(const [requestId,request] of session.permissions)
        out.push({session,requestId,toolName:typeof request?.tool_name==='string'?request.tool_name:'',
          title:session.displayTitle||getConfig().titles?.[session.sessionId]||'当前对话'});
    }
    return out;
  }
  // ref 形如 new:<key> / c:<key> / session:<id>：先经 context 找到真实条目，
  // 再核同 owner 真正的 session；尚未发过的新对话（new:）允许发第一条消息。
  function resolveConversation(owner,epoch,ref){
    if(typeof ref!=='string'||!ref)return {ok:false,error:'没有找到这个对话'};
    const entry=appActionContextStore.get(owner,epoch);
    const conversations=entry?.context.conversations||[];
    const conv=conversations.find(item=>item.ref===ref)||null;
    if(!conv)return {ok:false,error:'没有找到这个对话'};
    if(conv.sessionId){
      const live=[...sessions.values()].find(s=>s.sessionId===conv.sessionId);
      // 跨窗口隔离：会话 owner 必须与发起 owner 一致（模型输出撞上别窗
      // sessionId 也发不进去）。
      if(live&&live.owner&&!live.owner.isDestroyed()&&owner==='desktop:'+live.owner.id)
        return {ok:true,conv,session:live};
      // 重启后从历史打开的对话还没有进程：发送时由界面按 sessionId 续接。
      // 权限按该对话自己的模式评估（不套用语音新对话的 acceptEdits）。
      if(!live)return {ok:true,conv,session:null,
        mode:['default','acceptEdits','plan','auto','bypassPermissions'].includes(conv.permissionMode)?conv.permissionMode:'default'};
      return {ok:false,error:'这个对话已经不可用，请重新选择'};
    }
    // 新对话：未启动，允许发送第一条。8.7：语音新任务固定 acceptEdits，
    // 不受全局 auto/bypass 影响（UI 来源保持原有全局选项不变）。
    return {ok:true,conv,session:null,mode:'acceptEdits'};
  }
  // 语音打开文件/目录：基准 cwd 是该 owner 当前对话的真实工作区（targetRef
  // 对应 session.opts.cwd），不是全局 currentWorkspace；仍拒绝越界/链接/秘密。
  function voicePathAllowed(target,owner,epoch,targetRef){
    try{
      if(typeof target!=='string'||!target.trim()||target.includes('\0')||target.length>4096)return false;
      let cwd=null;
      try{
        const entry=appActionContextStore.get(owner,epoch);
        const activeRef=(entry&&entry.context.activeConversation&&entry.context.activeConversation.ref)||targetRef||null;
        if(activeRef){
          const conv=resolveConversation(owner,epoch,activeRef);
          if(conv&&conv.ok){
            const dir=conv.session?conv.session.opts.cwd:(conv.conv&&conv.conv.cwd);
            if(typeof dir==='string'&&dir)cwd=voiceContext.resolveWorkspace(dir);
          }
        }
      }catch{}
      if(!cwd)cwd=voiceContext.resolveWorkspace(getConfig().currentWorkspace);
      const resolved=path.isAbsolute(target)?path.resolve(target):path.resolve(cwd,target);
      if(!within(resolved,cwd))return false;
      const policy=createPathPolicy({roots:[cwd],denied:[dataDir,path.join(homeDir,'Library','Keychains'),
        path.join(homeDir,'.ssh'),path.join(homeDir,'.claude'),path.join(homeDir,'.codex'),
        path.join(homeDir,'.aws'),path.join(homeDir,'.gnupg')]});
      const real=policy.resolveRead(resolved,{kind:'file'});
      const parts=real.toLowerCase().split(path.sep);
      return !parts.some(p=>['node_modules','.git','.ssh','.claude','.codex','.aws','.gnupg','.config'].includes(p)||
        p.startsWith('.env')||p.startsWith('id_rsa')||p==='helpers.json'||p==='config.json'||/\.(pem|key)$/.test(p));
    }catch{return false;}
  }
  // 发送/重试：主进程核实真实会话权限（auto/bypass 需要鼠标确认——native 走
  // 协调器真对话框），把可信 resolvedPermissionMode 交给桥；不信任 renderer
  // context 里的旧模式。
  for(const sendId of ['conversation.send','conversation.retry']){
    appActionExecutors.set(sendId,async({params,owner,epoch,origin,targetRef,nativeConfirmed,phoneProof})=>{
      const ref=targetRef||params.ref||'';
      const resolved=resolveConversation(owner,epoch,ref);
      if(!resolved.ok)return {status:'failed',error:resolved.error};
      if(origin==='phone'&&(resolved.session||resolved.conv?.sessionId)&&(PERMISSION_RANK[resolved.session?(resolved.session.opts.permissionMode||'default'):resolved.mode]??Infinity)>
        (getConfig().remoteSafeMode?PERMISSION_RANK.default:PERMISSION_RANK.acceptEdits))return {status:'failed',error:'请在电脑上确认'};
      // 语音新对话固定 acceptEdits（8.7）；已有会话按真实 opts；UI 来源保持原全局选项。
      const mode=resolved.session?(resolved.session.opts.permissionMode||'default'):
        origin==='phone'?(getConfig().remoteSafeMode?'default':'acceptEdits'):origin==='voice'?(resolved.mode||'acceptEdits'):(getConfig().permissionMode||'default');
      return appActionBridge.invoke({actionId:sendId,params,owner,epoch,origin,
        ...(ref?{targetRef:ref}:{}),...(nativeConfirmed?{nativeConfirmed:true}:{}),...(mode?{permissionMode:mode}:{}),...(phoneProof?{phoneProof}:{})});
    });
  }
  // agent.delegate 经当前对话发送（Root sendActionText）：与 conversation.send
  // 相同的真实 owner/目标/权限判定，把可信 permissionMode 交给桥。
  // 18.1/19.2：不带 ref 时按当前对话解析（照 conversation.send），不再返回
  // 「没有找到这个对话」；语音未启动的新对话固定 acceptEdits（8.7），不吃全局权限。
  appActionExecutors.set('agent.delegate',async({params,owner,epoch,origin,targetRef,nativeConfirmed,phoneProof})=>{
    const ref=targetRef||params.ref||'';
    const resolved=resolveConversation(owner,epoch,ref);
    if(!resolved.ok)return {status:'failed',error:resolved.error};
    if(origin==='phone'&&(resolved.session||resolved.conv?.sessionId)&&(PERMISSION_RANK[resolved.session?(resolved.session.opts.permissionMode||'default'):resolved.mode]??Infinity)>
      (getConfig().remoteSafeMode?PERMISSION_RANK.default:PERMISSION_RANK.acceptEdits))return {status:'failed',error:'请在电脑上确认'};
    const mode=resolved.session?(resolved.session.opts.permissionMode||'default'):
      origin==='phone'?(getConfig().remoteSafeMode?'default':'acceptEdits'):origin==='voice'?(resolved.mode||'acceptEdits'):(getConfig().permissionMode||'default');
    return appActionBridge.invoke({actionId:'agent.delegate',params,owner,epoch,origin,
      ...(ref?{targetRef:ref}:{}),...(nativeConfirmed?{nativeConfirmed:true}:{}),...(mode?{permissionMode:mode}:{}),...(phoneProof?{phoneProof}:{})});
  });
  // 权限回应：执行时刻再核同一请求仍在本 owner/epoch 的真实 pending 里；ref 只
  // 用于主进程选择，交给 UI 的只有 targetRef 请求 id。
  appActionExecutors.set('permission.respond',async({params,owner,epoch,origin,targetRef,nativeConfirmed})=>{
    const {ref,...rest}=params;
    const requestId=targetRef||ref||'';
    if((ref!==undefined&&ref!==requestId)||!pendingPermissionRequests(owner,epoch).some(item=>item.requestId===requestId))
      return {status:'failed',error:'这个权限请求已经处理或失效'};
    return appActionBridge.invoke({actionId:'permission.respond',params:rest,owner,epoch,origin,targetRef:requestId,
      ...(nativeConfirmed?{nativeConfirmed:true}:{})});
  });
  appActionExecutors.set('panel.openFile',async({params,owner,epoch,origin,targetRef,nativeConfirmed,phoneProof})=>{
    if((origin==='voice'||origin==='phone')&&!voicePathAllowed(params.path,owner,epoch,targetRef))return {status:'failed',error:'这个文件不能通过语音打开'};
    return appActionBridge.invoke({actionId:'panel.openFile',params,owner,epoch,origin,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed?{nativeConfirmed}:{}),...(phoneProof?{phoneProof}:{})});
  });
  // 打开/终端/显示工作区目录：目录必须真正属于工作区（或未指 path 时用当前
  // 对话工作区），与 panel.openFile 同一策略，不接命令文本。
  appActionExecutors.set('workspace.openFolder',async({params,owner,epoch,origin,targetRef,nativeConfirmed})=>{
    if((origin==='voice'||origin==='phone')&&params.path&&!voicePathAllowed(params.path,owner,epoch,targetRef))
      return {status:'failed',error:'这个目录不能通过语音打开'};
    return appActionBridge.invoke({actionId:'workspace.openFolder',params,owner,epoch,origin,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed?{nativeConfirmed}:{})});
  });
  appActionExecutors.set('theme.set',async({params})=>{
    if(!['system','light','dark'].includes(params.theme))return {status:'failed',error:'主题无效'};
    setConfig({...getConfig(),theme:params.theme});saveConfig();nativeTheme.themeSource=params.theme;
    broadcast('theme:updated',params.theme);return {status:'ok',text:'已切换外观'};
  });
  appActionExecutors.set('workspace.list',async()=>({status:'ok',
    readText:`当前是「${path.basename(getConfig().currentWorkspace||'未选择')}」，共有 ${(getConfig().workspaces||[]).length} 个工作区`}));
  appActionExecutors.set('workspace.switch',async({params})=>{
    const config=getConfig();
    const found=(config.workspaces||[]).find(w=>w===params.name||path.basename(w)===params.name);
    if(!found)return {status:'failed',error:'没有找到这个工作区'};
    setConfig({...config,currentWorkspace:found});saveConfig();publishRemoteState();
    return {status:'ok',text:'已切换到「'+path.basename(found)+'」'};
  });
  appActionExecutors.set('workspace.remove',async({params})=>{
    const config=getConfig();
    const matches=(config.workspaces||[]).filter(w=>w===params.name||path.basename(w)===params.name);
    if(matches.length===0)return {status:'failed',error:'没有找到这个工作区'};
    if(matches.length>1)return {status:'ambiguous',error:'有多个同名工作区，请在界面里选择'};
    const next=(config.workspaces||[]).filter(w=>w!==matches[0]);
    if(!next.length)return {status:'failed',error:'至少要保留一个工作区'};
    const patch={...config,workspaces:next,...(config.currentWorkspace===matches[0]?{currentWorkspace:next[0]}:{})};
    if(!validConfig(patch))return {status:'failed',error:'设置无效，未保存'};
    setConfig(patch);saveConfig();publishRemoteState();
    return {status:'ok',text:'已移除「'+path.basename(matches[0])+'」'};
  });
  appActionExecutors.set('schedule.list',async()=>({status:'ok',
    readText:`共有 ${(getConfig().schedules||[]).length} 个定时任务`}));
  appActionExecutors.set('schedule.run',async({params,origin,phoneGuard})=>{
    const matches=(getConfig().schedules||[]).filter(t=>t.name===params.name||t.id===params.name);
    if(matches.length===0)return {status:'failed',error:'没有找到这个定时任务'};
    if(matches.length>1)return {status:'ambiguous',error:'有多个同名定时任务，请用界面选择'};
    if(origin==='phone'){if(typeof phoneGuard!=='function')return {status:'denied',error:'请在电脑上确认'};phoneGuard();}
    const result=await runSchedule(matches[0],true,origin==='phone'?{phoneGuard}:{});
    return result&&result.ok===false?{status:'failed',error:origin==='phone'?'结果待确认，请先在电脑核对，不要重复运行':'定时任务未能启动，请在电脑核对'}:{status:'ok',text:'已开始运行「'+matches[0].name+'」'};
  });
  appActionExecutors.set('schedule.create',async({params})=>{
    const config=getConfig();
    if((config.schedules||[]).some(t=>t.name===params.name))return {status:'failed',error:'已有同名定时任务，请先改名或删除'};
    // 真实 schema：repeat/time/weekday/date/cwd/model/permissionMode；语音创建
    // 固定 default 权限与当前工作区，绝不放宽。
    const entry={id:randomUUID(),name:params.name,prompt:params.prompt,
      repeat:params.repeat,enabled:true,cwd:getConfig().currentWorkspace||'',
      permissionMode:'default',model:'',
      ...(params.time?{time:params.time}:{}),...(params.weekday!==undefined?{weekday:params.weekday}:{}),
      ...(params.date?{date:params.date}:{})};
    const next=[...(config.schedules||[]),entry];
    if(!validConfig({...config,schedules:next}))return {status:'failed',error:'定时任务格式无效，未保存'};
    setConfig({...config,schedules:next});saveConfig();
    if(next.some(t=>t.enabled))createTray();
    return {status:'ok',text:'已新建「'+params.name+'」'};
  });
  appActionExecutors.set('schedule.update',async({params})=>{
    const config=getConfig();
    const matches=(config.schedules||[]).filter(t=>t.name===params.name||t.id===params.name);
    if(matches.length===0)return {status:'failed',error:'没有找到这个定时任务'};
    if(matches.length>1)return {status:'ambiguous',error:'有多个同名定时任务，请用界面选择'};
    const next=(config.schedules||[]).map(t=>t===matches[0]?{...t,...(params.enable===undefined?{}:{enabled:!!params.enable})}:t);
    if(!validConfig({...config,schedules:next}))return {status:'failed',error:'定时任务格式无效，未保存'};
    setConfig({...config,schedules:next});saveConfig();
    return {status:'ok',text:'已修改「'+params.name+'」'};
  });
  appActionExecutors.set('schedule.delete',async({params})=>{
    const config=getConfig();
    const matches=(config.schedules||[]).filter(t=>t.name===params.name||t.id===params.name);
    if(matches.length===0)return {status:'failed',error:'没有找到这个定时任务'};
    if(matches.length>1)return {status:'ambiguous',error:'有多个同名定时任务，请用界面选择'};
    const next=(config.schedules||[]).filter(t=>t!==matches[0]);
    if(!validConfig({...config,schedules:next}))return {status:'failed',error:'定时任务格式无效，未保存'};
    setConfig({...config,schedules:next});saveConfig();
    return {status:'ok',text:'已删除「'+params.name+'」'};
  });
  // 单项设置：类型恰一匹配 + 真实字段；效果与设置界面同一函数链。
  // 18.4：SETTINGS_KEYS 在模块级定义（导出供单测与 catalog schema 对齐）。
  // settings.option.set 按合同走 renderer 统一桥（Root 复用 setConfig/
  // setLoginItem 等既有业务）；主进程只做严格 key/值恰一项校验 + native 判定。
  appActionExecutors.set('settings.option.set',async({params,owner,epoch,origin,targetRef,nativeConfirmed})=>{
    const rule=SETTINGS_KEYS[params.key];
    if(!rule)return {status:'failed',error:'不支持这个设置项'};
    const value=rule.type==='bool'?params.boolValue:rule.type==='number'?params.numberValue:params.stringValue;
    if(rule.type==='bool'&&typeof params.boolValue!=='boolean')return {status:'failed',error:'需要一个开关值'};
    if(rule.type==='number'&&(!Number.isFinite(params.numberValue)||(rule.min!==undefined&&(params.numberValue<rule.min||params.numberValue>rule.max))||(rule.int&&!Number.isInteger(params.numberValue))))
      return {status:'failed',error:'数值超出范围'};
    if(rule.type==='string'){
      if(typeof params.stringValue!=='string'||!params.stringValue)return {status:'failed',error:'需要一个文本值'};
      if(rule.enum&&!rule.enum.includes(params.stringValue))return {status:'failed',error:'只支持 '+rule.enum.join('/')};
    }
    return appActionBridge.invoke({actionId:'settings.option.set',params,owner,epoch,origin,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed?{nativeConfirmed}:{})});
  });
  // VOICE_KEYS 在模块级定义（18.4 导出供单测与 catalog schema 对齐）。
  appActionExecutors.set('voice.option.set',async({params,owner,epoch})=>{
    const rule=VOICE_KEYS[params.key];
    if(!rule)return {status:'failed',error:'不支持这个语音设置项'};
    const value=rule.type==='bool'?params.boolValue:rule.type==='number'?params.numberValue:params.stringValue;
    if(rule.type==='bool'&&typeof params.boolValue!=='boolean')return {status:'failed',error:'需要一个开关值'};
    if(rule.type==='number'&&(!Number.isFinite(params.numberValue)||params.numberValue<rule.min||params.numberValue>rule.max||(rule.int&&!Number.isInteger(params.numberValue))))
      return {status:'failed',error:'数值超出范围'};
    if(rule.type==='string'){
      if(typeof params.stringValue!=='string'||!params.stringValue)return {status:'failed',error:'需要一个文本值'};
      if(rule.max&&Array.from(params.stringValue).length>rule.max)return {status:'failed',error:'文本过长'};
      if(rule.enum&&!rule.enum.includes(params.stringValue))return {status:'failed',error:'只支持 '+rule.enum.join('/')};
    }
    if(rule.wake){
      try{await voiceWake.setSettings({[rule.wake]:value});}catch{return {status:'failed',error:'语音设置无效，未保存'};}
      return {status:'ok',text:'已完成'};
    }
    let patch;
    try{patch=voicePreferences.set({[rule.pref]:value});}catch{return {status:'failed',error:'语音设置无效，未保存'};}
    try{if(prefEffects)prefEffects({[rule.pref]:value});else voiceSurface.preferencesChanged();}catch{}
    return {status:'ok',text:'已完成'};
  });
  appActionExecutors.set('remote.status',async()=>({status:'ok',
    readText:getConfig().remote?.enabled===true?'手机远程控制已打开':'手机远程控制已关闭'}));
  appActionExecutors.set('remote.toggle',async({params})=>{
    const config=getConfig();
    const next={...config,remote:{...config.remote,enabled:params.enable===true}};
    if(!validConfig(next))return {status:'failed',error:'设置无效，未保存'};
    setConfig(next);saveConfig();
    try{remote?.refresh?.();applyKeepAwake?.();}catch{}
    publishRemoteState();
    return {status:'ok',text:params.enable===true?'已打开手机远程控制':'已关闭手机远程控制'};
  });
  for(const [voiceId,patchOf] of [
    ['voice.mute',params=>({muted:params.muted===undefined?true:params.muted})],
    ['voice.volume.set',params=>({volume:params.volume})],
    ['voice.engine.set',params=>({voice:params.voice||''})],
    ['voice.orbSize.set',params=>({orbSize:params.size})],
    ['voice.announce.set',params=>({announceEvents:params.enabled===true})],
  ]){
    appActionExecutors.set(voiceId,async({params})=>{
      let patch;
      try{patch=voicePreferences.set(patchOf(params));}catch{return {status:'failed',error:'语音设置无效，未保存'};}
      // 偏好效果与设置界面同一份：静音取消在途朗读、光球/热键等钩子照旧。
      try{if(prefEffects)prefEffects(patchOf(params));else voiceSurface.preferencesChanged();}catch{}
      return {status:'ok',text:'已完成'};
    });
  }
  appActionExecutors.set('voice.wake.pause',async({params})=>{
    const paused=params.paused===undefined?true:params.paused;
    try{await voiceWake.setSettings({enabled:!paused});}catch{return {status:'failed',error:'唤醒设置无效'};}
    return {status:'ok',text:paused?'已暂停语音唤醒':'已恢复语音唤醒'};
  });
  appActionExecutors.set('window.new',async()=>{createWindow();return {status:'ok',text:'已新建窗口'};});
  appActionExecutors.set('window.showMain',async()=>{
    const win=activeWindow()||createWindow();
    win.show();win.focus();return {status:'ok',text:'已显示主窗口'};});
  appActionExecutors.set('window.minimize',async()=>{const win=activeWindow();if(win)win.minimize();return {status:'ok',text:'已最小化'};});
  appActionExecutors.set('window.fullscreen',async()=>{const win=activeWindow();if(win)win.setFullScreen(!win.isFullScreen());return {status:'ok',text:'已切换全屏'};});
  // UI 固定入口：只接受 {actionId,params}；来源固定 ui，无任何授权字段。
  // 主进程在 invoke 时刻捕获 targetRef（防 UI 切换串目标）并解析目标。
  handle('app-action:invoke',(e,input)=>{
    if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('动作请求无效');
    if(!['actionId','params'].every(k=>Object.prototype.hasOwnProperty.call(input,k))||
      Object.keys(input).some(k=>!['actionId','params'].includes(k)))throw new Error('动作请求无效');
    const owner='desktop:'+e.sender.id,epoch=rendererEpochs.get(e.sender);
    const resolved=appActionResolve({actionId:input.actionId,params:input.params||{},owner,epoch,source:'ui'});
    if(!resolved.ok)return {status:'error',error:resolved.error||'目标不存在'};
    return appActionRegistry.execute({actionId:input.actionId,params:resolved.params,source:'ui',owner,epoch,
      ...(resolved.targetRef?{targetRef:resolved.targetRef}:{})});
  });
  // 目标解析：context 缺失/不明确就问，绝不猜；ref 必须绑定真实对象。
  // source：voice（协调器，undefined 同样按 voice）/ ui（固定 invoke 入口）。
  // 模型名枚举歧义只约束 voice；UI 自定义输入保持原习惯直通。
  function appActionResolve({actionId,params,owner,epoch,targetRef=null,source='voice'}){
    const entry=appActionContextStore.get(owner,epoch);
    const conversations=entry?.context.conversations||[];
    const activeConv=entry?.context.activeConversation||null;
    const byRef=ref=>conversations.find(item=>item.ref===ref)||null;
    if(['workspace.switch','workspace.remove'].includes(actionId)&&params.name){
      const config=getConfig();
      const matches=(config.workspaces||[]).filter(w=>w===params.name||path.basename(w)===params.name);
      if(matches.length===0)return {ok:false,error:'没有找到这个工作区'};
      if(matches.length>1)return {ambiguous:true,prompt:'有几个同名工作区，你要哪一个？',
        items:matches.map(w=>({label:path.basename(w),patch:{name:w}}))};
      return {ok:true,params:{...params,name:matches[0]}};
    }
    if(['schedule.run','schedule.update','schedule.delete','schedule.result'].includes(actionId)&&params.name){
      const matches=(getConfig().schedules||[]).filter(t=>t.name===params.name||t.id===params.name);
      if(matches.length===0)return {ok:false,error:'没有找到这个定时任务'};
      if(matches.length>1)return {ambiguous:true,prompt:'有几个同名定时任务，你要哪一个？',
        items:matches.map(t=>({label:t.name,patch:{name:t.id}}))};
      return {ok:true,params:{...params,name:matches[0].id}};
    }
    if(actionId==='conversation.switch'){
      if(params.ref){const found=byRef(params.ref);return found?{ok:true,params}:{ok:false,error:'没有找到这个对话'};}
      if(params.recent){
        // 最近访问：按 updatedAt 降序取第一个非当前项（Root 发布的顺序不保证）。
        const sorted=[...conversations].sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0));
        const recent=sorted.find(item=>item.ref!==activeConv?.ref);
        return recent?{ok:true,params:{...params,ref:recent.ref}}:{ok:false,error:'没有其他对话可以切换'};}
      if(params.index!==undefined){const item=conversations[params.index-1];
        if(!item)return {ok:false,error:`列表里只有 ${conversations.length} 个对话`};
        return {ok:true,params:{...params,ref:item.ref}};}
      if(params.name){const needle=params.name.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
        const matches=conversations.filter(item=>{const title=(item.title||'').normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
          return title.includes(needle)||needle.includes(title);});
        if(matches.length===1)return {ok:true,params:{...params,ref:matches[0].ref}};
        if(!matches.length)return {ok:false,error:'没有找到这个对话'};
        return {ambiguous:true,prompt:'有几个对话都叫这个名字，你要哪一个？',
          items:matches.map(item=>({label:item.title||item.ref,ref:item.ref}))};}
      return {ok:false,error:'请说要切换到哪个对话'};
    }
    if(['conversation.rename','conversation.pin','conversation.delete','conversation.export','conversation.stop','conversation.close','conversation.readLastReply','conversation.summarize','conversation.copyReply','panel.openFile'].includes(actionId)){
      // 没有 ref 时作用于当前对话：开始时就捕获它的 convRef。确认后重解析若
      // 当前对话或指定目标已变，安全拒绝，绝不改去操作后来的对话。
      const changed=typeof targetRef==='string'&&!!targetRef;
      const ref=(actionId!=='conversation.export'&&params.ref)||activeConv?.ref||null;
      const found=ref?byRef(ref):null;
      if(!found)return {ok:false,error:changed?'对话已变化，已取消':params.ref?'没有找到这个对话':'请先选择一个对话'};
      if(changed&&targetRef!==ref)return {ok:false,error:'对话已变化，已取消'};
      return {ok:true,params,...(actionId==='conversation.delete'?{title:found.title}:{}),targetRef:ref};
    }
    if(['conversation.send','conversation.retry'].includes(actionId)){
      const ref=params.ref||activeConv?.ref||null;
      if(!ref)return {ok:false,error:'请先选择一个对话'};
      const resolved=resolveConversation(owner,epoch,ref);
      if(!resolved.ok)return {ok:false,error:resolved.error};
      const mode=resolved.session?(resolved.session.opts.permissionMode||'default'):(resolved.mode||'acceptEdits');
      return {ok:true,params:params.ref?params:{...params,ref},native:['auto','bypassPermissions'].includes(mode),
        targetRef:ref,mode};
    }
    if(actionId==='agent.delegate'){
      // 18.1：与 conversation.send 同一解析——默认当前对话、返回 targetRef/mode/native；
      // 未启动的新对话固定 acceptEdits（8.7），全局 bypass 不能抬高语音派活的权限。
      const ref=params.ref||activeConv?.ref||null;
      if(!ref)return {ok:false,error:'请先选择一个对话'};
      const resolved=resolveConversation(owner,epoch,ref);
      if(!resolved.ok)return {ok:false,error:resolved.error};
      const mode=resolved.session?(resolved.session.opts.permissionMode||'default'):(resolved.mode||'acceptEdits');
      return {ok:true,params:params.ref?params:{...params,ref},native:['auto','bypassPermissions'].includes(mode),
        targetRef:ref,mode};
    }
    if(actionId==='permission.respond'){
      const pending=pendingPermissionRequests(owner,epoch);
      const allowNeedsNative=item=>params.allow===true&&!['read','write'].includes(permissionCategory(item.toolName));
      // 选择后带 ref：只在本 owner/epoch 真实 pending 里查同一请求，绝不换成下一条。
      if(params.ref!==undefined){
        const bound=pending.find(item=>item.requestId===params.ref);
        if(!bound||(typeof targetRef==='string'&&targetRef&&targetRef!==params.ref))
          return {ok:false,error:'这个权限请求已经处理或失效'};
        return {ok:true,params,native:allowNeedsNative(bound),targetRef:bound.requestId};
      }
      // 确认后重解析：必须还是同一个 requestId（targetRef 精确绑定），
      // 请求 A 被处理后变成唯一 pending 的 B 绝不能被放行。
      if(typeof targetRef==='string'&&targetRef){
        const bound=pending.find(item=>item.requestId===targetRef);
        if(!bound)return {ok:false,error:'这个权限请求已经处理或失效'};
        return {ok:true,params,native:allowNeedsNative(bound),targetRef};
      }
      if(!pending.length)return {ok:false,error:'现在没有待回应的权限请求'};
      if(pending.length===1){
        const only=pending[0];
        return {ok:true,params,native:allowNeedsNative(only),targetRef:only.requestId};
      }
      return {ambiguous:true,prompt:'有多个待回应的权限请求，回应哪一个？',
        items:pending.map(item=>({label:`${item.title}：${item.toolName||'操作'}`,ref:item.requestId}))};
    }
    if(actionId==='conversation.rewind'){
      // targetRef 固定捕获当前对话 convRef（Root currentForAction 按它定位），确切
      // 消息放 params.messageId 且必须属于该对话的 messageIds。批准后重解析：
      // 对话已切换或消息不在原对话里一律拒绝，绝不回退到别的目标。
      const changed=typeof targetRef==='string'&&!!targetRef;
      if(!activeConv||typeof activeConv.ref!=='string'||!byRef(activeConv.ref))
        return {ok:false,error:changed?'回退目标已变化，已取消':'请先选择一个对话'};
      if(changed&&targetRef!==activeConv.ref)return {ok:false,error:'回退目标已变化，已取消'};
      const ids=Array.isArray(activeConv.messageIds)?activeConv.messageIds:[];
      if(params.messageId!==undefined){
        if(typeof params.messageId!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(params.messageId))
          return {ok:false,error:'消息定位无效'};
        if(!ids.includes(params.messageId))return {ok:false,error:changed?'回退目标已变化，已取消':'这条消息不在当前对话里'};
        return {ok:true,params,targetRef:activeConv.ref};
      }
      if(params.index!==undefined){
        const messageId=ids[params.index-1]||null;
        if(!messageId)return {ok:false,error:`当前对话只有 ${ids.length} 条可回退的消息`};
        return {ok:true,params:{...params,messageId},targetRef:activeConv.ref};
      }
      return {ok:false,error:'请说明要回退到第几句'};
    }
    const phoneSettingsTarget=source==='phone'&&['model.set','effort.set'].includes(actionId)?activeConv?.ref:null;
    if(source==='phone'&&['model.set','effort.set'].includes(actionId)&&!phoneSettingsTarget)return {ok:false,error:'请先选择一个对话'};
    const settingTarget=phoneSettingsTarget?{targetRef:phoneSettingsTarget}:{};
    if(actionId==='model.set'&&params.model){
      const models=entry?.context.models||[];
      if(models.length){
        const needle=params.model.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
        const exact=models.find(m=>m.id===params.model);
        if(exact)return {ok:true,params,...settingTarget};
        const matches=models.filter(m=>{const name=m.name.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
          return name.includes(needle)||needle.includes(name);});
        if(matches.length===1)return {ok:true,params:{...params,model:matches[0].id},...settingTarget};
        if(matches.length>1)return {ambiguous:true,prompt:'有几个匹配的模型，你要哪一个？',
          items:matches.slice(0,MAX_MODEL_ITEMS).map(m=>({label:m.name,patch:{model:m.id}}))};
        // 完全未知名：voice 给具体已配置候选询问，绝不猜第一项；UI 自定义输入直通。
        if(source!=='ui')return {ambiguous:true,prompt:'没有找到这个名字的模型，已配置的有：',
          items:models.slice(0,MAX_MODEL_ITEMS).map(m=>({label:m.name,patch:{model:m.id}}))};
      }
      return {ok:true,params,...settingTarget};
    }
    return {ok:true,params,...settingTarget};
  }
  // 目标会话的真实权限模式：context 活动对话 → 主进程 session；没有已启动会话返回 null。
  function targetPermissionMode(owner,epoch,ref){
    try{
      const entry=appActionContextStore.get(owner,epoch);
      const activeRef=ref||(entry&&entry.context.activeConversation&&entry.context.activeConversation.ref)||null;
      if(activeRef){
        const conv=resolveConversation(owner,epoch,activeRef);
        if(conv&&conv.ok&&conv.session)return conv.session.opts.permissionMode||'default';
      }
    }catch{}
    return null;
  }
  // 鼠标确认判定（assess）：只有主进程真状态说了算；异常/歧义一律 fail closed。
  // conversation.send/retry/agent.delegate 的目标权限按 owner 真实会话核实，
  // 不信任 renderer context；schedule.run 与实际运行逻辑一样回退到全局权限。
  function appActionAssessNative(actionId,params,context={}){
    const owner=context.owner,epoch=context.epoch,targetRef=context.targetRef||null;
    if(actionId==='permission.mode.set'){
      // 切换同时写全局配置和当前会话：比全局或真实当前会话任一个更宽都必须原生确认。
      const globalRank=PERMISSION_RANK[getConfig().permissionMode||'default']??0;
      const sessionMode=targetPermissionMode(owner,epoch,targetRef);
      const currentRank=sessionMode===null?globalRank:(PERMISSION_RANK[sessionMode]??0);
      const nextRank=PERMISSION_RANK[params.mode];
      if(nextRank===undefined)return 'native';
      return nextRank>globalRank||nextRank>currentRank?'native':'voice';
    }
    if(actionId==='permission.respond'){
      if(params.allow!==true)return 'voice'; // deny 永远只需口头；目标失效由执行器拒绝
      const pending=pendingPermissionRequests(owner,epoch);
      const ref=targetRef||(typeof params.ref==='string'?params.ref:null);
      const bound=ref?pending.find(item=>item.requestId===ref):null;
      if(ref&&!bound)return 'native'; // 目标失效：fail closed
      const match=bound||(pending.length===1?pending[0]:null);
      if(!match)return 'native';
      // allow 只对可信只读/已知文件编辑口头确认；运行命令与未知/MCP 工具
      // 一律鼠标确认。deny 永远只需口头。
      return params.allow===true&&permissionCategory(match.toolName)!=='read'&&permissionCategory(match.toolName)!=='write'?'native':'voice';
    }
    if(actionId==='schedule.run'){
      const matches=(getConfig().schedules||[]).filter(t=>t.name===params.name||t.id===params.name);
      if(matches.length!==1)return 'native'; // 歧义/缺失：fail closed
      const limit=context.source==='phone'&&getConfig().remoteSafeMode?PERMISSION_RANK.default:PERMISSION_RANK.acceptEdits;
      const mode=matches[0].permissionMode||getConfig().permissionMode||'default';
      return (PERMISSION_RANK[mode]??Infinity)>limit?'native':'voice';
    }
    if(actionId==='settings.option.set'){
      // 放宽才需要鼠标：关安全模式、派活调积极；其余开关/字号口头确认即可。
      if(params.key==='remoteSafeMode')return params.boolValue===false?'native':'voice';
      if(params.key==='delegationMode')return params.stringValue==='eager'?'native':'voice';
      return 'voice';
    }
    if(actionId==='web.manage')return params.operation==='remove'?'native':'voice';
    if(actionId==='agent.manage')return params.operation==='enable'?'native':'voice';
    if(actionId==='conversation.send'||actionId==='conversation.retry'||actionId==='agent.delegate'){
      const ref=params.ref||targetRef||'';
      const resolved=resolveConversation(owner,epoch,ref);
      if(context.source==='phone'&&!resolved.ok)return 'native';
      const mode=resolved.ok?(resolved.session?(resolved.session.opts.permissionMode||'default'):
        (resolved.mode||'acceptEdits')):'default';
      if(context.source==='phone'&&getConfig().remoteSafeMode&&resolved.session&&
        (PERMISSION_RANK[mode]??Infinity)>PERMISSION_RANK.default)return 'native';
      return PERMISSION_RANK[mode]>PERMISSION_RANK.acceptEdits?'native':'voice';
    }
    return 'voice';
  }
  // risky 复述摘要：固定短语 + 有界参数摘要，绝不读长正文。
  function appActionSummary(actionId,params){
    if(actionId==='conversation.send')return '发送「'+[...(params.text||'').trim()].slice(0,30).join('')+'」';
    if(actionId==='conversation.delete')return '删除'+(params.title?'「'+params.title+'」':'这个对话');
    if(actionId==='permission.respond')return (params.allow===true?'允许':'拒绝')+'这一次权限请求';
    if(actionId==='permission.mode.set')return '把权限模式切换到「'+params.mode+'」';
    if(actionId==='agent.delegate')return '把任务派给「'+params.agent+'」';
    if(actionId==='schedule.create')return '新建定时任务「'+params.name+'」';
    if(actionId==='schedule.update')return '修改定时任务「'+params.name+'」';
    if(actionId==='schedule.delete')return '删除定时任务「'+params.name+'」';
    if(actionId==='remote.toggle')return (params.enable===true?'打开':'关闭')+'手机远程控制';
    if(actionId==='conversation.retry')return '在当前对话重新发一次任务';
    return '';
  }
  const appActionRegistry=createAppActionRegistry({executors:appActionExecutors,
    assessNative:appActionAssessNative,now:()=>Date.now(),
    write:line=>{try{console.info(line);}catch{}}});
  // 规划用当前语音聊天模型（对话状态 modelKey 优先，退回统一偏好），绝不向
  // 未选服务发请求；未配置返回 null（未实测，不注册）。OpenAI 协议同样支持。
  function chooseActionModel(owner){
    try{
      const helpers=helpersStore.loadHelpers();
      // 真实 controller.getState 返回公开 DTO，modelKey 在根级（没有 record）。
      let key='';
      try{const state=getVoiceChat()?.getState?.(owner);
        if(state&&typeof state.modelKey==='string')key=state.modelKey;}catch{}
      if(!key){try{key=voicePreferences.get().chatModelKey||'';}catch{}}
      if(typeof key!=='string'||!key.startsWith('ext:'))return null;
      const slash=key.indexOf('/',4);
      if(slash<0)return null;
      const pid=key.slice(4,slash),mid=key.slice(slash+1);
      if(!pid||!mid)return null;
      const provider=(helpers.providers||[]).find(p=>p.id===pid&&p.enabled!==false&&p.apiKey&&
        PROTOCOLS.includes(p.protocol||'openai'));
      const model=(provider?.models||[]).find(m=>m.id===mid&&m.kind==='chat'&&m.enabled!==false);
      if(!provider||!model)return null;
      return {provider:{...provider,protocol:provider.protocol||'openai'},model:mid};
    }catch{return null;}
  }
  const appActionPlanner=createActionPlanner({chooseModel:owner=>chooseActionModel(owner),
    // 19.2：agent.delegate 只认原话里点名的助手（内置 id/显示名 + 协作中心里的助手）。
    agentNames:()=>{
      const out=new Set(['zcode','codebuddy','codex','cursor','gemini']);
      try{
        for(const [id,def] of Object.entries(helpersStore.AGENTS||{})){
          out.add(String(id).toLowerCase());
          if(typeof def?.name==='string')out.add(def.name.toLowerCase().replace(/\s+/gu,''));
        }
        const helpers=helpersStore.loadHelpers();
        if(helpers&&typeof helpers.agents==='object'&&!Array.isArray(helpers.agents))
          for(const key of Object.keys(helpers.agents))out.add(String(key).toLowerCase());
      }catch{}
      return [...out];
    }});
  const appActionCoordinator=createAppActionCoordinator({
    registry:appActionRegistry,planner:appActionPlanner,
    allowed:(owner,epoch)=>{try{
      if(isQuitting())return false;
      const sender=voiceSender(owner);
      return sender&&!sender.isDestroyed()&&rendererEpochs.get(sender)===epoch&&liveWindows().some(w=>w.webContents===sender);
    }catch{return false;}},
    // 12→13 优先级由 command-main 在可信 final 登记处把关（活动 12 问题绝不
    // 调用 13A onFinal）；这里不再猜测 facade 状态。
    handoffIntent:text=>{try{return classifyHandoff(text);}catch{return null;}},
    // 12 节 courtesy 审查只针对「方案」指代类模糊句（Root 例子：「把这个方案
    // 发送给Clot去做」）。requiresIntentReview 的宽匹配会把「把X发给当前对话」
    // 这类明确动作也标 true——那些归 13A 本地规则，12 层本就只会当聊天。
    intentReview:text=>{try{return requiresIntentReview(text)===true&&/方案/u.test(text);}catch{return false;}},
    resolveTarget:appActionResolve,
    nativeSummary:appActionSummary,
    nativeConfirm:nativeConfirm?nativeConfirm:({owner,summary})=>{
      // 18.5：语音面板只显示浮窗、主窗口隐藏时，确认框必须挂在可见窗口上，
      // 否则只能等 2 分钟超时。先找可见窗口；没有就把主窗口显示并聚焦。
      const contents=voiceWindow(owner);
      const candidates=[];
      if(contents&&!contents.isDestroyed())candidates.push(BrowserWindow.fromWebContents(contents));
      const active=activeWindow();
      if(active&&!active.isDestroyed())candidates.push(active);
      let win=candidates.find(item=>item&&!item.isDestroyed()&&item.isVisible())||null;
      if(!win){
        win=active&&!active.isDestroyed()?active:createWindow();
        if(!win.isDestroyed()){win.show();win.focus();}
      }
      return dialog.showMessageBox(win,{type:'warning',
        message:'语音请求确认',detail:(summary||'这个操作')+'\n\n确定要继续吗？',
        buttons:['取消','确定'],defaultId:0,cancelId:0,noLink:true}).then(r=>r.response===1);
    },
    onState:({owner,confirmation})=>{
      const sender=voiceSender(owner);
      if(sender&&!sender.isDestroyed()&&!isQuitting())sender.send('voice-command:event',{type:'state',state:confirmation});
    },
  });
  const appActionService={
    onFinal:({owner,epoch,recognitionId,text,echo})=>appActionCoordinator.onFinal({owner,epoch,recognitionId,text,echo}),
    consume:({owner,epoch,recognitionId})=>appActionCoordinator.consume({owner,epoch,recognitionId}),
    arm:({owner,epoch,id})=>appActionCoordinator.arm({owner,epoch,id}),
    confirm:({owner,epoch,id,source})=>appActionCoordinator.confirm({owner,epoch,id,source}),
    cancel:({owner,epoch,id})=>appActionCoordinator.cancel({owner,epoch,id}),
    selectItem:({owner,epoch,id,turn,ref,choice})=>appActionCoordinator.selectItem({owner,epoch,id,turn,ref,choice}),
    getState:(owner,epoch)=>appActionCoordinator.getState(owner,epoch),
    contextOf:(owner,epoch)=>appActionCoordinator.contextOf(owner,epoch),
    holdAnswer:(owner,epoch)=>appActionCoordinator.holdAnswer(owner,epoch),
    speechStarted:(owner,epoch,id)=>appActionCoordinator.speechStarted(owner,epoch,id),
    // 关窗/重载统一清理：上下文快照、在途回执、撤销记录一并失效。
    closeOwner:(owner,epoch)=>{
      appActionContextStore.closeOwner(owner);
      try{appActionBridge.closeOwner(voiceSender(owner));}catch{}
      appActionCoordinator.closeOwner(owner,epoch);
    },
    setPaused:(reason,value)=>appActionCoordinator.setPaused(reason,value),
    dispose:()=>appActionCoordinator.dispose(),
  };
  // 主动播报：任务完成/出错/权限请求 → 固定概述（无正文/参数）。eventId 用
  // UUID（Root 校验），内部 task key 去重；锁屏/静音/关闭播报不念；有界队列、
  // 30 秒过期。播放由 Root 的语音面板完成。
  const announceSeen=new Set(),announceQueue=[];
  // 主动播报只发给一个可信语音 owner（主进程选择，绝不 broadcast）——多窗口
  // 各自的语音面板会重复念并争抢同一浮窗。无活动语音 owner 时回退当前主窗口。
  function announceTarget(){
    try{
      const owner=getAnnounceOwner();
      if(typeof owner==='string'&&/^desktop:[1-9]\d{0,15}$/.test(owner)){
        const sender=voiceSender(owner);
        if(sender&&!sender.isDestroyed()&&liveWindows().some(w=>w.webContents===sender))return sender;
      }
    }catch{}
    const win=activeWindow();
    return win&&!win.isDestroyed()?win.webContents:null;
  }
  function announceEvent(type,detail={}){
    try{
      if(announceQueue.length>=8)return;
      const prefs=voicePreferences.get();
      if(prefs.announceEvents!==true||prefs.muted===true)return;
      let locked=true;try{locked=powerMonitor.getSystemIdleState(1)==='locked';}catch{}
      if(locked)return;
      const dedupe=type+':'+String(detail.key||detail.eventId||'');
      if(announceSeen.has(dedupe))return;
      announceSeen.add(dedupe);
      const event={kind:'voice-announce',eventId:randomUUID(),type,
        title:typeof detail.title==='string'?[...detail.title].slice(0,60).join(''):'',
        text:type==='task-error'?'任务遇到了问题，要我看看吗？':
          type==='permission'?'Claude '+PERMISSION_NOTICE[permissionCategory(typeof detail.toolName==='string'?detail.toolName:'')]+'，请到主窗口确认。':
          '任务完成了，要我念一下结果吗？'};
      announceQueue.push(event);
      const target=announceTarget();
      if(target&&!target.isDestroyed())target.send('voice-announce:event',event);
      setTimeout(()=>{const index=announceQueue.indexOf(event);if(index>=0)announceQueue.splice(index,1);},30000).unref?.();
      if(announceSeen.size>64)for(const first of announceSeen){announceSeen.delete(first);break;}
    }catch{}
  }
  return {service:appActionService,registry:appActionRegistry,coordinator:appActionCoordinator,planner:appActionPlanner,
    bridge:appActionBridge,announceEvent,resolveTarget:appActionResolve,summary:appActionSummary,
    assessNative:appActionAssessNative,
    contextStore:appActionContextStore,voicePathAllowed,chooseActionModel};
}
// 18.4：执行器数值范围表提升到模块级并导出——与 catalog.js 的 schema 用单测
// 对齐，防止两边漂移（fontSize 与界面 11–24 同源）。
module.exports={createAppActionWiring,SETTINGS_KEYS,VOICE_KEYS};
