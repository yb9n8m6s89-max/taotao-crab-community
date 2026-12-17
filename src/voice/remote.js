'use strict';
const crypto=require('node:crypto');
const {voiceValidators:v,publicVoiceError}=require('./ipc');

const MAX_JSON=256*1024,PAGE_BYTES=96*1024,PAGE_COUNT=20,IDLE_MS=10*60*1000;
const MAX_ACTIVE=8,MAX_SOURCE=2,MAX_BINDINGS=128,MAX_REQUESTS=256,MAX_CACHE_BYTES=32*1024*1024;
const HEX=/^[a-f0-9]{64}$/,ROUTE=/^[A-Za-z0-9._:-]{1,128}$/;
const SECTION_KEYS=['goal','background','steps','files','constraints','acceptance'];
const MODES=new Set(['default','acceptEdits','plan','bypassPermissions','dontAsk','auto']);
const READS=new Set(['state','models','history','messages','documents','plan','audio-services','audio-voices','audio-tts-read']);
const ERRORS={VOICE_REMOTE_ARGUMENT:'手机语音请求参数无效',VOICE_REMOTE_IDENTITY:'手机语音身份不一致，请重新打开',
  VOICE_REMOTE_EXPIRED:'这段手机语音已结束，请重新打开历史核对',VOICE_REMOTE_EPOCH:'电脑连接身份已变化，请重新打开语音聊天',
  VOICE_REMOTE_LIMIT:'手机语音或操作记录已达上限，请稍后重新打开',VOICE_REMOTE_CONFLICT:'语音请求编号或会话内容冲突，请核对历史',
  VOICE_REMOTE_SIZE:'语音内容过长，请在电脑上查看或减少内容',VOICE_QUITTING:'应用正在退出，请稍后重新打开'};
class RemoteError extends Error{constructor(code){super(ERRORS[code]);this.code=code;}}
const fail=code=>{throw new RemoteError(code);};
const size=value=>Buffer.byteLength(JSON.stringify(value));
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
const offset=value=>{if(!Number.isSafeInteger(value)||value<0||value>5000)fail('VOICE_REMOTE_ARGUMENT');return value;};
function shape(input,schema,required=[]){
  if(!v.record(input)||Object.keys(input).some(key=>!Object.hasOwn(schema,key)))fail('VOICE_REMOTE_ARGUMENT');
  const out={};for(const [key,parse]of Object.entries(schema)){
    if(Object.hasOwn(input,key)){if(input[key]===undefined)fail('VOICE_REMOTE_ARGUMENT');out[key]=parse(input[key]);}
    else if(required.includes(key))fail('VOICE_REMOTE_ARGUMENT');
  }return out;
}
function parseInput(action,input){
  switch(action){
    case 'start':return shape(input,{cwd:v.cwd,modelKey:value=>v.text(value,512,2048,{empty:true,line:true}),historyId:v.id},['cwd']);
    case 'state':case 'cancel':case 'pause':case 'resume':case 'end':case 'documents':case 'app-action-cancel':return shape(input,{});
    case 'models':case 'history':return shape(input,{offset});
    case 'messages':return shape(input,{before:v.id});
    case 'send':return shape(input,{text:v.message,requestId:v.id},['text','requestId']);
    case 'app-action':return shape(input,{text:v.message,targetKey:value=>{if(typeof value!=='string'||!ROUTE.test(value))fail('VOICE_REMOTE_ARGUMENT');return value;}},['text']);
    case 'app-action-confirm':return shape(input,{confirmationId:v.id},['confirmationId']);
    case 'summarize':return shape(input,{instruction:v.message,requestId:v.id},['requestId']);
    case 'model':return shape(input,{key:v.model},['key']);
    case 'context':return shape(input,{selectedPaths:v.paths},['selectedPaths']);
    case 'plan':return shape(input,{id:v.id},['id']);
    case 'save-plan':return shape(input,{planId:v.id,title:v.title,sections:value=>{shape(value,Object.fromEntries(SECTION_KEYS.map(key=>[key,x=>x])),SECTION_KEYS);return v.sections(value);},revision:v.revision,exportToProject:v.boolean},['planId','title','sections','revision']);
    case 'execute-plan':return shape(input,{planId:v.id,revision:v.revision},['planId','revision']);
    default:fail('VOICE_REMOTE_ARGUMENT');
  }
}
function errorDto(error){return error instanceof RemoteError?{code:error.code,error:ERRORS[error.code]}:publicVoiceError(error);}
function bounded(value){if(size(value)>MAX_JSON-1024)fail('VOICE_REMOTE_SIZE');return value;}
function label(value,empty=false){return v.text(value,400,1600,{empty,line:true});}
function messageDto(item){
  if(!item||!['user','assistant'].includes(item.role)||!['complete','pending','failed','cancelled'].includes(item.status))fail('VOICE_REMOTE_SIZE');
  return {id:v.id(item.id),role:item.role,text:v.text(item.text,16000,64*1024,{empty:true}),status:item.status};
}
function messagesPage(messages,before){
  if(!Array.isArray(messages)||messages.length>500)fail('VOICE_REMOTE_SIZE');
  let end=messages.length;if(before!==undefined){end=messages.findIndex(item=>item.id===before);if(end<0)fail('VOICE_REMOTE_ARGUMENT');}
  const items=[];let bytes=2,index=end;
  while(index>0&&items.length<PAGE_COUNT){const item=messageDto(messages[index-1]),length=size(item)+(items.length?1:0);if(bytes+length>PAGE_BYTES){if(!items.length)fail('VOICE_REMOTE_SIZE');break;}items.unshift(item);bytes+=length;index--;}
  return {items,nextBefore:index>0?items[0].id:null};
}
function stateDto(state){
  if(state?.phase==='closed')return {phase:'closed',messages:[],nextBefore:null,planId:null,planRevision:null};
  if(!state||!['idle','thinking','paused'].includes(state.phase)||!MODES.has(state.permissionMode)||!Number.isSafeInteger(state.updatedAt))fail('VOICE_REMOTE_SIZE');
  const page=messagesPage(state.messages);
  return bounded({id:v.id(state.id),cwd:v.cwd(state.cwd),modelKey:v.text(state.modelKey,512,2048,{empty:true,line:true}),phase:state.phase,
    permissionMode:state.permissionMode,highlightExecute:!!state.highlightExecute,updatedAt:state.updatedAt,contextNotice:label(state.contextNotice===undefined?'':state.contextNotice,true),
    planId:state.plan?v.id(state.plan.id):null,planRevision:state.plan?v.revision(state.plan.revision):null,selectedPaths:v.paths(state.selectedPaths),messages:page.items,nextBefore:page.nextBefore});
}
function planDto(plan){
  return bounded({id:v.id(plan?.id),title:v.title(plan.title),cwd:v.cwd(plan.cwd),revision:v.revision(plan.revision),sections:v.sections(plan.sections)});
}
function receiptDto(receipt){
  if(!receipt||!['started','launching','unknown'].includes(receipt.status))fail('VOICE_REMOTE_SIZE');
  const out={status:receipt.status};
  for(const key of ['planId','executionId'])if(receipt[key]!==undefined)out[key]=v.id(receipt[key]);
  if(receipt.revision!==undefined)out.revision=v.revision(receipt.revision);
  for(const key of ['convKey','sessionId'])if(receipt[key]!==undefined){if(typeof receipt[key]!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(receipt[key]))fail('VOICE_REMOTE_SIZE');out[key]=receipt[key];}
  if(receipt.status==='started'&&!out.convKey)fail('VOICE_REMOTE_SIZE');
  if(receipt.status!=='started')out.notice='执行结果待确认，请检查对应对话；系统不会自动重复执行。';
  return out;
}

function createRemoteVoice({controller,send,getContext,authorizeWorkspace,audio,phoneActions,isQuitting=()=>false,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  if(!controller||[send,getContext,authorizeWorkspace,isQuitting,now,setTimer,clearTimer].some(fn=>typeof fn!=='function'))throw new Error('手机语音服务配置无效');
  const entries=new Map(),owners=new Map(),cleaning=new Set();let disposed=false,cacheBytes=0,disposal;
  function contextEpoch(){const epoch=getContext()?.agentEpoch;if(typeof epoch!=='string'||!epoch||epoch.length>128)fail('VOICE_REMOTE_EPOCH');return epoch;}
  function assertOwner(owner){
    const entry=owners.get(owner);if(disposed||isQuitting())fail('VOICE_QUITTING');
    if(!entry||entry.closed||entry.revoked)fail('VOICE_REMOTE_EXPIRED');
    if(contextEpoch()!==entry.agentEpoch)fail('VOICE_REMOTE_EPOCH');
    return entry;
  }
  function route(owner,reqId){const entry=assertOwner(owner);return {owner,reqId,voiceId:entry.voiceId,agentEpoch:entry.agentEpoch,from:entry.from,assertCurrent:()=>{if(assertOwner(owner)!==entry)fail('VOICE_REMOTE_EXPIRED');}};}
  function authorize(raw){
    if(!v.record(raw))fail('VOICE_REMOTE_ARGUMENT');v.id(raw.reqId);v.id(raw.voiceId);
    if(typeof raw.source!=='string'||!HEX.test(raw.source)||typeof raw.sessionToken!=='string'||!HEX.test(raw.sessionToken)||typeof raw.from!=='string'||!ROUTE.test(raw.from))fail('VOICE_REMOTE_IDENTITY');
    const entry=entries.get(raw.voiceId);if(!entry)fail('VOICE_REMOTE_EXPIRED');
    if(entry.source!==raw.source||entry.from!==raw.from||entry.tokenHash!==digest(raw.sessionToken)||entry.agentEpoch!==raw.agentEpoch)fail('VOICE_REMOTE_IDENTITY');
    const value=route(entry.owner,raw.reqId);touch(entry);return value;
  }
  function actionError(action,error){return !(error instanceof RemoteError)&&typeof action==='string'&&action.startsWith('audio-')&&audio?.publicError?audio.publicError(error):errorDto(error);}
  function releaseCache(entry){for(const record of entry.requests.values())cacheBytes-=record.bytes;entry.requests.clear();}
  function endEntry(entry,{revoke=false}={}){
    if(revoke)entry.revoked=true;clearTimer(entry.eventTimer);entry.eventTimer=null;entry.queued=false;
    if(!entry.closed){entry.closed=true;owners.delete(entry.owner);try{phoneActions?.close(entry.owner);}catch{}try{controller.end(entry.owner);}catch{}}
    if(revoke)releaseCache(entry);
    if(!entry.cleanup){entry.cleanup=Promise.resolve().then(()=>audio?.onClose?.(entry.owner)).catch(()=>{});cleaning.add(entry.cleanup);entry.cleanup.finally(()=>cleaning.delete(entry.cleanup));}
    return entry.cleanup;
  }
  function remove(entry){endEntry(entry,{revoke:true});clearTimer(entry.idleTimer);if(entries.get(entry.voiceId)===entry)entries.delete(entry.voiceId);}
  function touch(entry){clearTimer(entry.idleTimer);entry.expiresAt=now()+IDLE_MS;entry.idleTimer=setTimer(()=>remove(entry),IDLE_MS);entry.idleTimer?.unref?.();}
  function prune(){for(const entry of entries.values())if(now()>=entry.expiresAt)remove(entry);}
  function emit(entry,message){
    if(entry.revoked||disposed||entry.agentEpoch!==contextEpoch())return false;
    const value={...message,to:entry.from,voiceId:entry.voiceId,agentEpoch:entry.agentEpoch};if(size(value)>MAX_JSON)fail('VOICE_REMOTE_SIZE');
    try{return send(value)!==false;}catch{return false;}
  }
  function flush(entry){
    entry.eventTimer=null;if(!entry.queued)return;entry.queued=false;
    try{assertOwner(entry.owner);entry.lastEvent=now();emit(entry,{t:'voice_state',state:stateDto(controller.getState(entry.owner))});}catch{}
  }
  function publish(owner,_state){
    const entry=owners.get(owner);if(!entry||entry.closed||entry.revoked)return false;
    entry.queued=true;if(entry.eventTimer!==null)return true;
    const wait=Math.max(0,150-(now()-entry.lastEvent));if(!wait)flush(entry);
    else {entry.eventTimer=setTimer(()=>flush(entry),wait);entry.eventTimer?.unref?.();}return true;
  }
  function authorized(cwd,owner){const allowed=authorizeWorkspace(cwd,owner);if(allowed===true)return cwd;if(typeof allowed==='string')return v.cwd(allowed);fail('VOICE_REMOTE_IDENTITY');}
  function page(items,start=0){if(!Array.isArray(items)||items.length>5000||start>items.length)fail('VOICE_REMOTE_ARGUMENT');return {items:items.slice(start,start+PAGE_COUNT),nextOffset:start+PAGE_COUNT<items.length?start+PAGE_COUNT:null};}
  async function run(entry,action,input,reqId){
    const owner=entry.owner;assertOwner(owner);
    if(action==='app-action'||action==='app-action-confirm'||action==='app-action-cancel'){
      if(!phoneActions)fail('VOICE_REMOTE_ARGUMENT');
      if(action==='app-action-cancel'){phoneActions.close(owner);return {kind:'cancelled'};}
      return action==='app-action'?phoneActions.intent(owner,input.text,input.targetKey):phoneActions.confirm(owner,input.confirmationId);
    }
    if(action.startsWith('audio-')){if(typeof audio?.run!=='function')fail('VOICE_REMOTE_ARGUMENT');return audio.run(owner,action,input,route(owner,reqId));}
    switch(action){
      case 'start':return stateDto(await controller.start(owner,input));
      case 'state':return stateDto(controller.getState(owner));
      case 'models':{
        const models=controller.getState(owner).models;if(!Array.isArray(models)||models.length>500)fail('VOICE_REMOTE_SIZE');
        return page(models.map(item=>({key:v.model(item.key),name:label(item.name),providerName:label(item.providerName),region:v.text(item.region,32,128,{line:true})})),input.offset);
      }
      case 'history':{
        const history=controller.listHistory();if(!Array.isArray(history)||history.length>500)fail('VOICE_REMOTE_SIZE');
        const allowed=history.filter(item=>{try{authorized(item.cwd,owner);return true;}catch{return false;}});
        return page(allowed.map(item=>({id:v.id(item.id),cwd:v.cwd(item.cwd),title:label(item.title),modelKey:v.text(item.modelKey,512,2048,{empty:true,line:true}),updatedAt:Number.isSafeInteger(item.updatedAt)?item.updatedAt:0})),input.offset);
      }
      case 'messages':return messagesPage(controller.getState(owner).messages,input.before);
      case 'documents':{const result=controller.listDocuments(owner);if(!Array.isArray(result?.items)||result.items.length>500)fail('VOICE_REMOTE_SIZE');return bounded({cwd:v.cwd(result.cwd),items:result.items.map(item=>v.text(item,4096,4096,{line:true})),truncated:result.truncated===true});}
      case 'plan':return planDto(controller.getPlan(owner,input.id));
      case 'execute-plan':return receiptDto(await controller.execute(owner,{...input,destination:'new-window'}));
      case 'end':await endEntry(entry);return stateDto({phase:'closed'});
      case 'send':return stateDto(await controller.send(owner,input));
      case 'summarize':return stateDto(await controller.summarize(owner,input));
      case 'cancel':return stateDto(await controller.cancel(owner));
      case 'pause':return stateDto(await controller.pause(owner));
      case 'resume':return stateDto(await controller.resume(owner));
      case 'model':return stateDto(await controller.setModel(owner,input.key));
      case 'context':return stateDto(await controller.setContext(owner,input.selectedPaths));
      case 'save-plan':return stateDto(await controller.savePlan(owner,input));
      default:fail('VOICE_REMOTE_ARGUMENT');
    }
  }
  async function dispatch(raw){
    let entry,request,action,input,claim,created=false;
    try{
      if(!v.record(raw)||raw.t!=='voice'||size(raw)>MAX_JSON||Object.keys(raw).some(key=>!['t','action','reqId','voiceId','sessionToken','agentEpoch','input','source','from'].includes(key)))fail('VOICE_REMOTE_ARGUMENT');
      v.id(raw.reqId);v.id(raw.voiceId);
      if(typeof raw.from!=='string'||!ROUTE.test(raw.from)||typeof raw.source!=='string'||!HEX.test(raw.source)||typeof raw.sessionToken!=='string'||!HEX.test(raw.sessionToken))fail('VOICE_REMOTE_IDENTITY');
      if(disposed||isQuitting())fail('VOICE_QUITTING');if(raw.agentEpoch!==contextEpoch())fail('VOICE_REMOTE_EPOCH');
      action=raw.action;input=typeof action==='string'&&action.startsWith('audio-')&&audio?.parseInput?audio.parseInput(action,raw.input):parseInput(action,raw.input);request={reqId:raw.reqId,voiceId:raw.voiceId,from:raw.from,agentEpoch:raw.agentEpoch};
      const tokenHash=digest(raw.sessionToken),inputHash=digest(JSON.stringify({action,input}));prune();entry=entries.get(raw.voiceId);
      if(entry){
        if(entry.source!==raw.source||entry.from!==raw.from||entry.tokenHash!==tokenHash||entry.agentEpoch!==raw.agentEpoch)fail('VOICE_REMOTE_IDENTITY');
        if(entry.revoked)fail('VOICE_REMOTE_EXPIRED');
      }else{
        if(action!=='start')fail('VOICE_REMOTE_EXPIRED');
        if(owners.size>=MAX_ACTIVE||[...owners.values()].filter(item=>item.source===raw.source).length>=MAX_SOURCE||entries.size>=MAX_BINDINGS)fail('VOICE_REMOTE_LIMIT');
        authorized(input.cwd);entry={...request,source:raw.source,tokenHash,owner:'phone:'+crypto.randomUUID(),startHash:inputHash,requests:new Map(),closed:false,revoked:false,eventTimer:null,lastEvent:-Infinity,queued:false};
        entries.set(entry.voiceId,entry);owners.set(entry.owner,entry);touch(entry);created=true;
      }
      const recorded=entry.requests.get(raw.reqId);
      if(recorded){if(recorded.hash!==inputHash)fail('VOICE_REMOTE_CONFLICT');touch(entry);const cached=await recorded.promise;if(!entry.revoked)emit(entry,{t:'voice_ack',reqId:raw.reqId,...cached});return {t:'voice_ack',to:raw.from,reqId:raw.reqId,voiceId:raw.voiceId,agentEpoch:raw.agentEpoch,...cached};}
      if(entry.closed)fail('VOICE_REMOTE_EXPIRED');
      if(action==='start'&&entry.startHash!==inputHash)fail('VOICE_REMOTE_CONFLICT');
      if(!READS.has(action)){
        if(entry.requests.size>=MAX_REQUESTS||cacheBytes+MAX_JSON>MAX_CACHE_BYTES)fail('VOICE_REMOTE_LIMIT');
        let resolve;const promise=new Promise(r=>resolve=r);claim={hash:inputHash,promise,resolve,bytes:MAX_JSON};entry.requests.set(raw.reqId,claim);cacheBytes+=MAX_JSON;
      }
      touch(entry);
      let outcome;
      try{outcome={ok:true,result:bounded(await run(entry,action,input,raw.reqId))};}
      catch(error){outcome={ok:false,...actionError(action,error)};if(created)endEntry(entry);}
      // A disconnect invalidates the route before aborting jobs, including reentrant callbacks.
      if(claim){if(entry.requests.get(raw.reqId)===claim){cacheBytes-=claim.bytes;claim.bytes=size(outcome);cacheBytes+=claim.bytes;}claim.resolve(outcome);}
      if(!entry.revoked)emit(entry,{t:'voice_ack',reqId:raw.reqId,...outcome});
      return {t:'voice_ack',to:raw.from,reqId:raw.reqId,voiceId:raw.voiceId,agentEpoch:raw.agentEpoch,...outcome};
    }catch(error){
      if(created&&entry)endEntry(entry);
      const outcome={ok:false,...actionError(action,error)};if(claim)claim.resolve(outcome);
      const safeRoute=typeof raw?.from==='string'&&ROUTE.test(raw.from),safeId=typeof raw?.reqId==='string'&&/^[a-f0-9-]{36}$/.test(raw.reqId),safeVoice=typeof raw?.voiceId==='string'&&/^[a-f0-9-]{36}$/.test(raw.voiceId);
      const ack={t:'voice_ack',...(safeRoute?{to:raw.from}:{}),...(safeId?{reqId:raw.reqId}:{}),...(safeVoice?{voiceId:raw.voiceId}:{}),agentEpoch:typeof raw?.agentEpoch==='string'&&raw.agentEpoch.length<=128?raw.agentEpoch:'',...outcome};
      if(safeRoute&&safeId&&safeVoice)try{send(ack);}catch{}return ack;
    }
  }
  function disconnect({from,source}={}){const waits=[];for(const entry of entries.values())if(entry.from===from&&entry.source===source)waits.push(endEntry(entry,{revoke:true}));return Promise.allSettled(waits);}
  function closeAll(){for(const entry of entries.values())endEntry(entry,{revoke:true});return Promise.allSettled([...cleaning]);}
  function dispose(){if(disposal)return disposal;disposed=true;const pending=closeAll();for(const entry of entries.values())clearTimer(entry.idleTimer);entries.clear();disposal=pending;return disposal;}
  return {dispatch,publish,disconnect,closeAll,dispose,authorize,route,owns:owner=>owners.has(owner),assertOwner};
}
module.exports={createRemoteVoice};
