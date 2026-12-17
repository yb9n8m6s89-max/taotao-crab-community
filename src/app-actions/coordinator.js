'use strict';
// 13A 全局动作协调器：动作待问/复述/确认状态机 + 一次性 proof 消费。
// 与 12 节方案交接互斥（交接优先）；同一 owner 一次只有一个动作问题；
// 同一 ASR final 只能执行一次；锁屏/退出/owner 切换/await 中取消全部失效。
// 优先级：活动交接问题 > 活动动作问题 > 新 handoff-intent（decline，交给 12）
// > 本地规则/tools 规划 > 普通聊天（onFinal 返回 false）。

const crypto=require('node:crypto');
const FINAL_TTL=30000,PREPARE_TTL=180000,CONFIRM_MS=5000,ANSWER_GRACE=30000,NATIVE_TTL=120000,MAX_FINALS=256,MAX_OWNERS=32,MAX_ITEMS=10;
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value));
const CANCEL_WORDS=new Set(['取消','算了','不用了','取消操作','先取消','不弄了']);
const CONFIRM_WORDS=new Set(['确定','确认','是','好','可以','确定执行','确认执行','执行吧','好的','嗯']);
const messages={INVALID:'语音口令请求无效',LIMIT:'待确认的语音请求过多，请稍后再试'};

function normalizeAnswer(text){
  return String(text||'').trim().toLowerCase().replace(/\s+/gu,'').replace(/[。！!？?，,、；;：:.]+$/u,'');
}
function classifyAnswer(text){
  const value=normalizeAnswer(text);
  if(!value)return null;
  if(CANCEL_WORDS.has(value))return {kind:'cancel'};
  if(CONFIRM_WORDS.has(value))return {kind:'confirm'};
  let m=value.match(/^第([一二两三四五六七八九十\d]+)个$/u)||value.match(/^([一二两三四五六七八九十\d]+)$/u);
  if(m){const map={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10};
    const raw=m[1];let index=null;
    if(/^\d+$/.test(raw))index=Number(raw);
    else if(raw.length===1)index=map[raw];
    else if(raw.length===2&&raw[0]==='十')index=10+(map[raw[1]]||0);
    else if(raw.length===2&&raw[1]==='十')index=(map[raw[0]]||1)*10;
    else if(raw.length===3&&raw[0]==='一'&&raw[1]==='十')index=10+(map[raw[2]]||0);
    if(index)return {kind:'index',index};}
  if((m=value.match(/^(?:第|选|要)?(?:「([^」]+)」|(.+))(?:这个|那个)?$/u))&&!CONFIRM_WORDS.has(value)){
    const name=(m[1]||m[2]||'').trim();
    if(name&&name.length<=120)return {kind:'name',name};
  }
  return null;
}

function createAppActionCoordinator({registry,planner,allowed,planActive=()=>false,handoffIntent=()=>null,
  intentReview=null,resolveTarget,onState=()=>{},now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,
  nativeConfirm,nativeSummary}={}){
  if(!registry||!planner||typeof allowed!=='function')throw new Error(messages.INVALID);
  if(typeof resolveTarget!=='function')throw new Error(messages.INVALID);
  if(nativeConfirm!==undefined&&typeof nativeConfirm!=='function')throw new Error(messages.INVALID);
  const finals=new Map(),states=new Map(),generations=new Map(); // finals: recognitionId→proof；states: owner→state
  const paused=new Set();let disposed=false;
  const pauseState=()=>paused.size>0||disposed;
  function bump(owner){generations.set(owner,(generations.get(owner)||0)+1);if(generations.size>64){const first=generations.keys().next().value;if(first!==owner)generations.delete(first);}}
  const key=(owner,epoch)=>owner+':'+epoch;
  function clock(){const time=now();if(!Number.isSafeInteger(time))throw new Error(messages.INVALID);return time;}
  function dto(c){
    const out={kind:'app-action',id:c.id,phase:c.phase,turn:c.turn||0,prompt:c.prompt,title:c.title,
      deadline:c.deadline??null,riskConfirm:c.nativeNeeded===true,actionId:c.actionId};
    if(c.projectName)out.projectName=c.projectName;
    if(c.phase==='selecting')out.items=c.items.map(item=>({kind:'choice',label:item.label,...(item.ref?{ref:item.ref}:{}),...(Number.isSafeInteger(item.index)?{index:item.index}:{})}));
    return out;
  }
  function notifyState(owner,epoch,confirmation){
    try{const result=onState({owner,epoch,confirmation});if(result&&typeof result.catch==='function')result.catch(()=>{});}catch{}
  }
  // 状态移除即失效：在途执行与旧 proof 一律作废。
  function remove(c){
    if(!c||states.get(c.owner)!==c)return false;
    states.delete(c.owner);
    try{clearTimer(c.timer);}catch{}
    notifyState(c.owner,c.epoch,null);
    return true;
  }
  function current(owner,epoch){
    const c=states.get(owner);
    if(!c||c.epoch!==epoch)return null;
    if(pauseState()||!allowed(owner,epoch)||clock()>=(c.deadline??c.preparedUntil)){remove(c);return null;}
    return states.get(owner)===c?c:null;
  }
  function schedule(c,delay){
    try{c.timer=setTimer(()=>{try{if(states.get(c.owner)===c&&clock()>=(c.deadline??c.preparedUntil))remove(c);}catch{remove(c);}},delay);c.timer?.unref?.();}
    catch{remove(c);}
  }
  function pruneFinals(){const time=clock();for(const [id,f] of finals)if(f.until<=time)finals.delete(id);}
  function closeOwner(owner,epoch){
    bump(owner);
    const c=states.get(owner);
    if(c&&c.epoch===epoch){c.cancelled=true;remove(c);}
    for(const [id,f] of finals)if(f.owner===owner&&f.epoch===epoch)finals.delete(id);
    try{registry.closeOwner(owner,epoch);}catch{}
  }
  function cancel({owner,epoch,id}={}){
    bump(owner);
    const c=states.get(owner);
    if(c&&c.epoch===epoch&&(!id||id===c.id)){c.cancelled=true;remove(c);return true;}
    return false;
  }
  function setPaused(reason,value){
    if(value){paused.add(reason);for(const c of [...states.values()]){c.cancelled=true;remove(c);}finals.clear();
      for(const owner of [...generations.keys()])bump(owner);}
    else paused.delete(reason);
  }
  function dispose(){disposed=true;paused.add('dispose');for(const c of [...states.values()])remove(c);states.clear();finals.clear();generations.clear();}

  // ---------- proof 登记（onFinal）----------
  // 返回 true 表示该 final 已被动作服务登记（消费走 consume）；false 放行给
  // 12 节流程（handoff-intent 优先）或普通聊天。
  function onFinal({owner,epoch,recognitionId,text,echo=false}={}){
    if(pauseState()||!allowed(owner,epoch))return false;
    if(!uuid(recognitionId)||typeof text!=='string'||!text.trim())return false;
    if(planActive(owner,epoch)===true)return false; // 交接优先：不开动作问题
    const active=current(owner,epoch);
    if(!active&&!echo){
      // 优先级 2.5：12 节意图审查（模糊交接 courtesy）优先——「把这个方案发送
      // 给Clot去做」这类句子归 12 节，动作规划绝不抢。
      try{if(typeof intentReview==='function'&&intentReview(text))return false;}catch{}
      // 优先级 3：新 handoff-intent 走 12 节，动作服务不抢。
      try{if(typeof handoffIntent==='function'&&handoffIntent(text))return false;}catch{return false;}
      // 普通聊天零规划：只有本地规则命中/禁止话术/疑似动作才登记给动作服务；
      // 其余放行给 12 节 legacy（无 pending 时 ignored(allowChat) → 正常聊天）。
      const value=String(text||'').trim();
      const isUndo=['撤销','撤销操作','撤回'].includes(normalizeAnswer(value));
      if(!isUndo&&!(typeof planner.localRules==='function'&&planner.localRules(value))&&
        !(typeof planner.isDenied==='function'&&planner.isDenied(value)&&planner.suspicious(value))&&
        !(typeof planner.suspicious==='function'&&planner.suspicious(value)))return false;
    }
    try{pruneFinals();if(finals.has(recognitionId)||finals.size>=MAX_FINALS)return false;}catch{return false;}
    let command;
    if(echo)command={type:'echo'};
    else if(active)command={type:'answer'};
    else{
      // 本地撤销口令（无 pending 时）。
      const value=normalizeAnswer(text);
      command=['撤销','撤销操作','撤回'].includes(value)?{type:'undo'}:{type:'plan'};

    }
    finals.set(recognitionId,{owner,epoch,text,command,turn:active?(active.turn||0):null,
      choiceId:active?active.id:null,choicePhase:active?active.phase:null,
      confirmationId:active&&active.phase==='armed'?active.id:null,
      until:clock()+FINAL_TTL,used:false});
    return true;
  }
  // ---------- proof 消费（route('consume')）----------
  async function consume({owner,epoch,recognitionId}={}){
    if(pauseState()||!allowed(owner,epoch))return null;
    try{pruneFinals();}catch{return null;}
    const f=typeof recognitionId==='string'?finals.get(recognitionId):null;
    if(!f||f.used||f.owner!==owner||f.epoch!==epoch)return null;
    f.used=true;finals.delete(recognitionId);
    if(f.command.type==='echo')return {kind:'ignored'}; // 回声：不执行、不进聊天
    const active=current(owner,epoch);
    if(f.command.type==='answer'){
      if(!active||active.id!==f.choiceId||f.choicePhase!==active.phase||f.turn!==(active.turn||0))return {kind:'ignored'};
      return answer(active,f.text,f);
    }
    if(f.command.type==='undo'){
      const outcome=await registry.undoLast(owner,epoch);
      return finish(owner,epoch,null,outcome);
    }
    if(f.command.type==='plan'){
      // 本地规则可能已命中；否则疑似动作才等模型规划（失败→显式提示，不重试）。
      // await 期间取消/关窗/锁屏/重载：代次变化即放弃，绝不晚建问题或执行。
      const guard=generations.get(owner)||0;
      let planned;
      try{planned=await planner.plan(f.text,{owner});}
      catch{return finish(owner,epoch,null,{status:'failed',error:'动作识别暂时不可用，请稍后再说一遍'});}
      if((generations.get(owner)||0)!==guard)return null;
      if(pauseState()||!allowed(owner,epoch))return null;
      if(planned&&planned.kind==='failed')
        return finish(owner,epoch,null,{status:'failed',error:'动作识别暂时不可用，请检查模型配置后再说一遍'});
      if(planned&&planned.kind==='denied')return finish(owner,epoch,null,{status:'ok',readText:'这个要你在设置里手动做'});
      // 19.2：想要的功能没有对应动作（或硬套了派活）——如实回答做不了，并指个手动位置。
      if(planned&&planned.kind==='unavailable')
        return finish(owner,epoch,null,{status:'ok',readText:'这个我现在做不了，可以在界面或设置里手动做'});
      // 疑似语句但模型明确“不是动作”：放行普通聊天（本 final 不再触发其他流程）。
      if(!planned||planned.kind!=='action')return {kind:'ignored',allowChat:true};
      return start(owner,epoch,planned.actionId,planned.params,planned.via);
    }
    return null;
  }
  // ---------- 动作开始 ----------
  async function start(owner,epoch,actionId,params,via){
    const checked=registry.check(actionId,params);
    if(!checked.ok)return null; // 模型伪造/未知参数：拒绝，普通聊天继续
    const action=checked.action,paramsClean=checked.params;
    // 目标解析：主进程真状态/context；不明确就问（绝不猜）。
    let resolved;
    try{resolved=resolveTarget({actionId,params:paramsClean,owner,epoch});}
    catch{return finish(owner,epoch,actionId,{status:'failed',error:'这个动作暂时无法完成'});}
    let items=null;
    if(resolved&&resolved.ambiguous&&Array.isArray(resolved.items)){
      items=resolved.items.slice(0,MAX_ITEMS).map(item=>{
        if(!item||typeof item.label!=='string'||!item.label.trim())return null;
        const out={label:[...item.label.trim()].slice(0,120).join('')};
        if(typeof item.ref==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(item.ref))out.ref=item.ref;
        if(plain(item.patch))out.patch=item.patch;
        return out;}).filter(Boolean);
      if(!items.length)items=null;
    }
    if(items&&items.length){
      if(!beginQuestion(owner,epoch,actionId,{title:action.title,params:paramsClean,phase:'selecting',items,
        prompt:resolved.prompt||`有 ${items.length} 个匹配的选项，你要哪一个？`}))return null;
      return {kind:'app-action',confirmation:dto(current(owner,epoch))};
    }
    if(!resolved||resolved.ok===false)return finish(owner,epoch,actionId,
      {status:'failed',error:resolved&&typeof resolved.error==='string'?resolved.error:'没有找到目标'});
    const finalParams=resolved.params!==undefined?resolved.params:paramsClean;
    const recheck=registry.check(actionId,finalParams);
    if(!recheck.ok)return finish(owner,epoch,actionId,{status:'failed',error:'没有找到目标'});
    // 确认时捕获目标：之后 UI 改选不能换目标（bridge targetRef 原样传达）。
    const targetRef=typeof resolved.targetRef==='string'?resolved.targetRef:null;
    return proceed(owner,epoch,recheck.action,recheck.params,via,{targetRef,native:resolved.native===true});
  }
  async function proceed(owner,epoch,action,params,via,{targetRef=null,native=false}={}){
    // 语音路径的发送不允许空正文（UI 可以空正文只带附件；语音必须说内容）。
    if(action.id==='conversation.send'&&!(typeof params.text==='string'&&params.text.trim()))
      return finish(owner,epoch,action.id,{status:'failed',error:'要发送的内容是空的，请再说一遍'});
    const needsNative=native||registry.needsNative(action,params,{owner,epoch,source:'voice'});
    if(action.risk!=='risky'){
      const outcome=await executeGuarded(owner,epoch,action.id,params,{targetRef});
      return finish(owner,epoch,action.id,outcome);
    }
    // risky：先复述，等问完后新录音里的「确定」；native 另需鼠标确认。
    const summary=nativeSummary?nativeSummary(action.id,params):'';
    const prompt=`要执行「${action.title}」${summary?`：${summary}`:''}${needsNative?'。这个操作需要在主窗口用鼠标点一下确认。':'，确定吗？'}`;
    if(!beginQuestion(owner,epoch,action.id,{title:action.title,params,phase:'prepared',items:[],
      nativeNeeded:needsNative,prompt,targetCaptured:true,targetRef}))return null;
    const c=current(owner,epoch);
    return c?{kind:'app-action',confirmation:dto(c)}:null;
  }
  // 有界在途执行：取消/关窗/锁屏后结果作废；同一 owner 一次一个在途。
  // 私有语音确认路径必须携带 riskAcknowledged（复述+新录音确定链路的产物）。
  async function executeGuarded(owner,epoch,actionId,params,extra={}){
    const c=states.get(owner);
    const guard=c?c.id:null;
    try{
      const outcome=await registry.execute({actionId,params,owner,epoch,source:'voice',
        riskAcknowledged:true,...(extra.targetRef?{targetRef:extra.targetRef}:{})});
      const live=states.get(owner);
      if(guard&&(!live||live.id!==guard||live.cancelled))return {actionId,status:'cancelled'};
      return outcome;
    }catch{return {actionId,status:'failed',error:'动作执行失败'};}
  }
  function finish(owner,epoch,actionId,outcome){
    const raw=outcome&&typeof outcome==='object'?outcome:{};
    // UI 契约固定 ok/error/cancelled；内部 failed/unwired/invalid 一律映射 error。
    const status=raw.status==='ok'?'ok':raw.status==='cancelled'?'cancelled':
      ['error','failed','unwired','invalid','denied','ambiguous'].includes(raw.status)?'error':'ok';
    // 19.2：失败要念出原因，并说明没有做任何改动（动作失败都发生在执行前或整体失败）。
    const detail=typeof raw.error==='string'&&raw.status!=='ok'?raw.error+'，没有做任何改动':
      typeof raw.error==='string'?raw.error:undefined;
    const dtoOut={kind:'app-action-result',actionId:raw.actionId||actionId,status,
      ...(typeof raw.text==='string'?{text:raw.text}:{}),
      ...(detail?{text:detail}:{}),
      ...(typeof raw.readText==='string'?{readText:raw.readText}:raw.status==='ok'&&typeof raw.text==='string'?{readText:raw.text}:{})};
    notifyState(owner,epoch,dtoOut);
    return dtoOut;
  }
  function beginQuestion(owner,epoch,actionId,{title,params,phase,items,prompt,nativeNeeded=false,targetCaptured=false,targetRef=null}){
    // 浮窗 command.title 必填：只用已校验 catalog 动作的真实标题，缺失即不开问题。
    if(typeof title!=='string'||!title.trim())return false;
    if(states.has(owner))remove(states.get(owner));
    if(!allowed(owner,epoch))return false;
    if(states.size>=MAX_OWNERS&&!states.has(owner))return false;
    const c={owner,epoch,key:key(owner,epoch),id:crypto.randomUUID(),actionId,title,params,phase,turn:0,
      items:items||[],prompt,nativeNeeded:nativeNeeded===true,targetCaptured:targetCaptured===true,
      targetRef:typeof targetRef==='string'?targetRef:null,
      deadline:null,preparedUntil:clock()+PREPARE_TTL,timer:null,cancelled:false};
    states.set(owner,c);schedule(c,PREPARE_TTL);
    notifyState(owner,epoch,dto(c));
    if(states.get(owner)!==c)return false;
    return true;
  }
  // ---------- 回答路由 ----------
  async function answer(c,text,proof){
    const parsed=classifyAnswer(text);
    if(!parsed)return reask(c);
    if(parsed.kind==='cancel'){remove(c);return {kind:'app-action-result',actionId:c.actionId,status:'cancelled',text:'已取消',readText:'已取消'};}
    if(parsed.kind==='confirm'){
      // 选择阶段绝不默认选择；复述一次等明确选项。确认只在 armed 窗口有效：
      // proof 必须在登记时已绑定本问题且当时处于 armed 阶段。
      if(c.phase==='selecting')return reask(c);
      if(!proof||proof.confirmationId!==c.id||c.phase!=='armed')return {kind:'ignored'};
      if(c.confirming)return {kind:'ignored'}; // 对话框/执行进行中：不重入
      if(c.nativeNeeded)return executeNative(c,{});
      return executeConfirmed(c,{});
    }
    if(c.phase!=='selecting')return reask(c);
    let item=null;
    if(parsed.kind==='index')item=c.items[parsed.index-1]||null;
    else if(parsed.kind==='name'){
      const needle=parsed.name.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
      const matches=c.items.filter(item2=>{const title=item2.label.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
        return title.includes(needle)||needle.includes(title);});
      if(matches.length!==1)return reask(c);
      item=matches[0];
    }
    if(!item)return reask(c);
    return chooseItem(c,item);
  }
  // 选中候选（口头与备用按钮共用）：patch/ref 补参 → registry 严格校验 → 按主进程
  // 真实状态重新解析目标 → proceed（risky 照旧复述/原生确认）。
  async function chooseItem(c,item){
    const merged={...(c.params||{}),...(plain(item.patch)?item.patch:{}),...(item.ref?{ref:item.ref}:{})};
    const checked=registry.check(c.actionId,merged);
    if(!checked.ok)return reask(c);
    remove(c);
    let resolved;
    try{resolved=resolveTarget({actionId:c.actionId,params:checked.params,owner:c.owner,epoch:c.epoch,...(item.ref?{targetRef:item.ref}:{})});}
    catch{resolved=null;}
    if(!resolved||resolved.ok!==true)return finish(c.owner,c.epoch,c.actionId,
      {status:'failed',error:resolved&&typeof resolved.error==='string'?resolved.error:'没有找到目标'});
    const recheck=registry.check(c.actionId,resolved.params!==undefined?resolved.params:checked.params);
    if(!recheck.ok)return finish(c.owner,c.epoch,c.actionId,{status:'failed',error:'没有找到目标'});
    const targetRef=typeof resolved.targetRef==='string'?resolved.targetRef:(item.ref||null);
    return proceed(c.owner,c.epoch,recheck.action,recheck.params,'voice',{targetRef,native:resolved.native===true});
  }
  async function executeConfirmed(c,extra={}){
    remove(c);
    // 口头确认等待期间目标可能已变化：按捕获的 targetRef 重新解析，变了就放弃；
    // 期间变成需要鼠标确认的同样放弃，绝不重定位或越过原生闸门。
    let resolved;
    try{resolved=resolveTarget({actionId:c.actionId,params:c.params,owner:c.owner,epoch:c.epoch,
      ...(c.targetRef?{targetRef:c.targetRef}:{})});}
    catch{resolved=null;}
    if(!resolved||resolved.ok!==true||(resolved.native===true&&!c.nativeNeeded))
      return finish(c.owner,c.epoch,c.actionId,{status:'failed',error:'目标或权限已变化，已取消执行'});
    const recheck=registry.check(c.actionId,resolved.params!==undefined?resolved.params:c.params);
    if(!recheck.ok)return finish(c.owner,c.epoch,c.actionId,{status:'failed',error:'目标或权限已变化，已取消执行'});
    const outcome=await registry.execute({actionId:c.actionId,params:recheck.params,owner:c.owner,epoch:c.epoch,
      source:'voice',riskAcknowledged:true,...(c.nativeNeeded?{nativeConfirmed:extra.nativeConfirmed===true}:{}),
      ...(c.targetRef?{targetRef:c.targetRef}:{})});
    return finish(c.owner,c.epoch,c.actionId,outcome);
  }
  // 需要鼠标确认的动作：口头「确定」后打开主进程原生对话框（复用 8.7 模式）。
  // 原生取消不执行；原生真批准后还要重新核真实目标/权限，再以 nativeConfirmed
  // 执行——renderer 或模型的任何布尔都替代不了这一步。
  async function executeNative(c,extra){
    // 幂等占位：对话框打开期间第二路 confirm/口头确定直接拒绝，绝不双执行。
    if(c.confirming)return {kind:'ignored'};
    if(typeof nativeConfirm!=='function'){remove(c);
      return finish(c.owner,c.epoch,c.actionId,{status:'cancelled',error:'这个动作需要在主窗口用鼠标确认'});}
    c.confirming=true;
    // 原生阶段单独有界期限：人类鼠标操作可能超过 5 秒窗口，这里给 2 分钟；
    // 超时/取消/关窗/锁屏仍由守卫兜底，重复 confirm 不会弹第二只框。
    try{clearTimer(c.timer);}catch{}
    c.deadline=clock()+NATIVE_TTL;schedule(c,NATIVE_TTL);
    let approved=false;
    try{approved=await nativeConfirm({actionId:c.actionId,owner:c.owner,epoch:c.epoch,
      summary:nativeSummary?nativeSummary(c.actionId,c.params):''})===true;}
    catch{approved=false;}
    // await 期间取消/关窗/换代/锁屏：真实状态复核，绝不执行已放弃的确认。
    const live=states.get(c.owner);
    if(!approved||c.cancelled||!live||live.id!==c.id||pauseState()||!allowed(c.owner,c.epoch)){
      if(live&&live.id===c.id)remove(c);
      return finish(c.owner,c.epoch,c.actionId,{status:'cancelled',text:'已取消'});
    }
    // 批准后目标/权限可能已变化：按确认时捕获的 targetRef 精确重解析，不明确即放弃。
    let resolved;
    try{resolved=resolveTarget({actionId:c.actionId,params:c.params,owner:c.owner,epoch:c.epoch,
      ...(c.targetRef?{targetRef:c.targetRef}:{})});}
    catch{resolved={ok:false};}
    if(!resolved||resolved.ok===false){remove(c);
      return finish(c.owner,c.epoch,c.actionId,{status:'failed',error:'目标或权限已变化，已取消执行'});}
    const finalParams=resolved.params!==undefined?resolved.params:c.params;
    const recheck=registry.check(c.actionId,finalParams);
    if(!recheck.ok){remove(c);
      return finish(c.owner,c.epoch,c.actionId,{status:'failed',error:'目标或权限已变化，已取消执行'});}
    remove(c);
    const outcome=await registry.execute({actionId:c.actionId,params:recheck.params,owner:c.owner,epoch:c.epoch,
      source:'voice',riskAcknowledged:true,nativeConfirmed:true,
      ...(c.targetRef?{targetRef:c.targetRef}:{})});
    return finish(c.owner,c.epoch,c.actionId,outcome);
  }
  function reask(c){
    if((c.turn||0)>=2){remove(c);return {kind:'app-action-result',actionId:c.actionId,status:'cancelled',text:'已取消',readText:'听了几遍都没听清，已取消'};}
    c.turn=(c.turn||0)+1;c.hold=null;
    if(c.phase==='armed'){c.phase='prepared';c.deadline=null;c.preparedUntil=clock()+PREPARE_TTL;}
    else{c.deadline=null;c.preparedUntil=clock()+PREPARE_TTL;}
    // 阶段/轮次移动即失效：旧 proof 不能在新一轮复活。
    for(const f of finals.values())if(f.choiceId===c.id)f.confirmationId=null;
    try{clearTimer(c.timer);}catch{}
    schedule(c,PREPARE_TTL);
    notifyState(c.owner,c.epoch,dto(c));
    return {kind:'app-action',confirmation:dto(c)};
  }
  // 备用选择按钮（Root UI，不造 ASR）：与口头选择同一条路径。必须是当前
  // owner/epoch/id 的 selecting 问题且 turn 一致（旧轮按钮作废）；ref 命中带 ref
  // 的候选，choice（1 起序号）只用于没有 ref 的候选。
  async function selectItem({owner,epoch,id,turn,ref,choice}={}){
    const c=current(owner,epoch);
    if(!c||c.id!==id||c.phase!=='selecting')return null;
    if(!Number.isSafeInteger(turn)||turn!==(c.turn||0))return null;
    if((ref===undefined)===(choice===undefined))return null;
    let item=null;
    if(ref!==undefined){
      if(typeof ref!=='string'||!ref)return null;
      item=c.items.find(entry=>entry.ref===ref)||null;
    }else{
      if(!Number.isSafeInteger(choice)||choice<1)return null;
      const candidate=c.items[choice-1];
      item=candidate&&!candidate.ref?candidate:null;
    }
    if(!item)return null;
    return chooseItem(c,item);
  }
  // ---------- 按钮入口（command-main 落地）----------
  function arm({owner,epoch,id}={}){
    const c=current(owner,epoch);
    if(!c||c.id!==id)return null;
    if(c.deadline!=null)return dto(c);
    if(!['prepared','selecting'].includes(c.phase))return null;
    if(c.phase==='prepared')c.phase='armed';
    try{clearTimer(c.timer);}catch{}
    c.deadline=clock()+CONFIRM_MS;schedule(c,CONFIRM_MS);
    notifyState(owner,epoch,dto(c));
    return current(owner,epoch)===c?dto(c):null;
  }
  async function confirm({owner,epoch,id,source}={}){
    if(source!=='button')return {kind:'ignored'};
    const c=current(owner,epoch);
    if(!c||c.id!==id)return {kind:'ignored'};
    if(c.phase!=='armed')return {kind:'ignored'};
    if(c.confirming)return {kind:'ignored'};
    if(c.nativeNeeded)return executeNative(c,{});
    return executeConfirmed(c,{});
  }
  function getState(owner,epoch){const c=current(owner,epoch);return c?dto(c):null;}
  // 回答宽限（14.1 同规）：「检测到开口」（speechStarted）与「已开始转写」
  // （holdAnswer）共用同一枚按窗口铸造的标记 id:phase:turn，一次回答最多
  // 顺延一次到 30 秒；静音（没有开口/转写事件）仍按 5 秒取消；
  // 禁用/锁屏/暂停由 allowed/pauseState 拦截。id/phase/turn 绑定，旧录音不可复用。
  function extendForAnswer(owner,epoch,questionId=null){
    const c=current(owner,epoch);
    if(!c||c.deadline==null)return false;
    if(questionId!==null&&questionId!==c.id)return false; // 不同问题不能续命
    const stamp=c.id+':'+c.phase+':'+(c.turn||0);
    if(c.hold===stamp)return false;
    const until=clock()+ANSWER_GRACE;
    if(until<=c.deadline)return false;
    try{clearTimer(c.timer);}catch{}
    c.hold=stamp;c.deadline=until;schedule(c,ANSWER_GRACE);
    return true;
  }
  function holdAnswer(owner,epoch){return extendForAnswer(owner,epoch);}
  function speechStarted(owner,epoch,questionId=null){return extendForAnswer(owner,epoch,questionId);}
  // capture context（旧录音反用防护）：活动动作问题以 id:phase:turn 进入录音 scope。
  function contextOf(owner,epoch){
    const c=states.get(owner);
    if(!c||c.epoch!==epoch)return null;
    return c.id+':'+c.phase+':'+(c.turn||0);
  }
  return {onFinal,consume,arm,confirm,cancel,selectItem,getState,holdAnswer,speechStarted,closeOwner,setPaused,dispose,contextOf,
    hasPending:(owner,epoch)=>{const c=states.get(owner);return !!(c&&c.epoch===epoch);}};
}
module.exports={createAppActionCoordinator,classifyAnswer,FINAL_TTL,CONFIRM_MS,ANSWER_GRACE};
