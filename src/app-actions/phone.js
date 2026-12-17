'use strict';
// Phone identity and desktop target are separate; only main-process callers provide either.
const {randomUUID}=require('node:crypto');
const {redactSecrets}=require('../voice/safety');
const {extractHandoffTask,LABELS}=require('../voice/handoff-intent');
const DENIED={kind:'denied',text:'请在电脑上确认'};
function createPhoneActions({registry,plan,resolve,bind,isCurrent,validateNewTarget=()=>false,getActionSnapshot=()=>null,getSessionMode=()=>null,getSecrets=()=>[],summarize=()=>'',now=Date.now}={}){
  if(!registry||[plan,resolve,bind,isCurrent,validateNewTarget,getActionSnapshot,getSessionMode,getSecrets,summarize,now].some(v=>typeof v!=='function'))throw Error('手机动作配置无效');
  const pending=new Map(),proofs=new Map(),generations=new Map(),cancellations=new Map(),inFlight=new Map(),TTL=30000;
  const sendActions=new Set(['conversation.send','conversation.retry','agent.delegate']);
  const controlActions=new Set(['conversation.stop','conversation.close']);
  const exportActions=new Set(['conversation.export']);
  const settingActions=new Set(['model.set','effort.set']);
  const selectedConversationActions=new Set(['conversation.readLastReply','conversation.summarize','conversation.copyReply','conversation.rename','conversation.pin','model.set','effort.set','panel.openFile']);
  const guardedActions=new Set(['schedule.run','web.manage','agent.manage']);
  const liveControls=new Set(['voice.chat.control','voice.end']);
  const sendText=(id,params)=>id==='conversation.send'?String(params.text||'').trim():id==='conversation.retry'?'继续':id==='agent.delegate'?`请用协作中心的 ${params.agent} 助手完成以下任务：\n${params.task}`.trim():'';
  const clean=value=>redactSecrets(String(value||''),getSecrets()).slice(0,24000);
  function containsSecret(value){
    if(typeof value!=='string')return false;const secrets=getSecrets().filter(s=>typeof s==='string'&&s.length>0);let current=value;
    for(let depth=0;depth<=8;depth++){if(secrets.some(s=>current.includes(s))||redactSecrets(current,[])!==current||/(?:^|[?&#;])\s*(?:authorization|bearer|client[_-]?secret|private[_-]?key)\s*[=:]/i.test(current))return true;const decoded=new URLSearchParams('value='+current.replace(/&/g,'%26')).get('value');if(decoded===null||decoded===current)return false;if(depth===8)return true;current=decoded;}return true;
  }
  function close(owner){pending.delete(owner);inFlight.delete(owner);for(const [id,value] of proofs)if(value.owner===owner)proofs.delete(id);generations.set(owner,(generations.get(owner)||0)+1);const cancel=cancellations.get(owner);cancellations.delete(owner);if(cancel)try{cancel.fn();}catch{}if(generations.size>128)generations.delete(generations.keys().next().value);}
  function invalidateDesktop(desktopOwner,epoch,transitionProof,transitionTarget){let spare=null;
    if(transitionProof!==undefined){const p=proofs.get(transitionProof),action=p?.prepared.action.id;if(!p||p.claimed||!['conversation.new','conversation.switch'].includes(action)||action==='conversation.switch'&&p.prepared.params.ref!==transitionTarget||p.binding.owner!==desktopOwner||p.binding.epoch!==epoch||now()>=p.until||!live(p.owner,p.binding,p.generation))return false;p.claimed=true;spare=p.owner;}
    const owners=new Set();for(const [owner,item] of pending)if(item.binding.owner===desktopOwner)owners.add(owner);for(const [owner,item] of inFlight)if(item.binding.owner===desktopOwner)owners.add(owner);for(const proof of proofs.values())if(proof.binding.owner===desktopOwner)owners.add(proof.owner);for(const owner of owners)if(owner!==spare)close(owner);return true;}
  function live(owner,binding,generation){try{return generations.get(owner)===generation&&isCurrent(owner,binding)===true;}catch{return false;}}
  function resolveAction(actionId,params,binding){
    // Only message-producing risky actions have a final-entry authorization guard.
    const checked=registry.check(actionId,params);if(!checked.ok||!checked.action.phoneAllowed||actionId==='agent.manage'&&checked.params.operation!=='disable'||actionId==='web.manage'&&!['add','up','down'].includes(checked.params.operation)||checked.action.risk==='risky'&&!sendActions.has(actionId)&&!guardedActions.has(actionId)&&!exportActions.has(actionId)||actionId==='voice.chat.control'&&(!['open','new','history','pause','resume','summarize','handoff'].includes(checked.params.operation)||checked.params.index!==undefined))return null;
    const result=resolve({actionId,params:checked.params,owner:binding.owner,epoch:binding.epoch,source:'phone'});
    if(!result||result.ok===false||result.ambiguous)return null;
    const verified=registry.check(actionId,result.params===undefined?checked.params:result.params);if(!verified.ok)return null;
    if(['web.manage','agent.manage'].includes(actionId)&&[verified.params.name,verified.params.url].some(containsSecret))return null;
    const targetRef=typeof result.targetRef==='string'?result.targetRef:null;
    if(controlActions.has(actionId)&&(!binding.runId||!binding.activeRef?.startsWith('c:')||targetRef!==binding.activeRef||binding.mobileTargetKey!==targetRef.slice(2)))return null;
    if(actionId==='conversation.switch'&&(!binding.mobileTargetKey||!['c:'+binding.mobileTargetKey,'new:'+binding.mobileTargetKey].includes(binding.activeRef)||typeof verified.params.ref!=='string'))return null;
    if(exportActions.has(actionId)&&(!binding.activeRef?.startsWith('c:')||targetRef!==binding.activeRef||binding.mobileTargetKey!==targetRef.slice(2)))return null;
    if(selectedConversationActions.has(actionId)&&(!binding.mobileTargetKey||targetRef!==binding.activeRef||!['c:'+binding.mobileTargetKey,'new:'+binding.mobileTargetKey].includes(targetRef)))return null;
    if(sendActions.has(actionId)&&(!binding.mobileTargetKey||!['c:'+binding.mobileTargetKey,'new:'+binding.mobileTargetKey].includes(targetRef)))return null;
    if(sendActions.has(actionId)&&(!sendText(actionId,verified.params)||Array.from(sendText(actionId,verified.params)).length>240))return null;
    if(sendActions.has(actionId)&&getSecrets().some(secret=>typeof secret==='string'&&secret&&sendText(actionId,verified.params).includes(secret)))return null;
    if(result.native===true||registry.needsNative(verified.action,verified.params,{owner:binding.owner,epoch:binding.epoch,source:'phone',targetRef}))return null;
    const mode=sendActions.has(actionId)?targetRef?.startsWith('new:')?(binding.permissionMode||'default'):(result.mode||binding.permissionMode||'default'):null;
    let snapshot=null;if(guardedActions.has(actionId)){try{const value=getActionSnapshot(actionId,verified.params,binding);if(!value)return null;snapshot=JSON.stringify(value);if(!snapshot||Buffer.byteLength(snapshot)>16384)return null;}catch{return null;}}
    return {action:verified.action,params:verified.params,targetRef,mode,snapshot};
  }
  async function execute(owner,binding,generation,prepared,confirmed){
    if(!live(owner,binding,generation))return DENIED;
    const checked=resolveAction(prepared.action.id,prepared.params,binding);
    if(!checked||checked.targetRef!==prepared.targetRef||checked.mode!==prepared.mode||checked.snapshot!==prepared.snapshot||JSON.stringify(checked.params)!==JSON.stringify(prepared.params)||!live(owner,binding,generation))return DENIED;
    let phoneProof;
    if(checked.action.risk==='risky'&&!guardedActions.has(checked.action.id)||controlActions.has(checked.action.id)||settingActions.has(checked.action.id)||['conversation.new','conversation.switch','conversation.copyReply','panel.openFile'].includes(checked.action.id)){
      if(checked.action.risk==='risky'&&(!confirmed||!(sendActions.has(checked.action.id)&&/^(?:c|new):/.test(checked.targetRef||'')&&sendText(checked.action.id,checked.params)||exportActions.has(checked.action.id)&&checked.targetRef?.startsWith('c:')))||proofs.size>=32)return DENIED;
      phoneProof=randomUUID();proofs.set(phoneProof,{owner,binding,generation,prepared:checked,until:now()+(exportActions.has(checked.action.id)?110000:TTL),claimed:false});
    }
    const longVoice=checked.action.id==='voice.chat.control'&&(checked.params.operation==='summarize'||checked.params.operation==='handoff'&&typeof prepared.phoneTask==='string');
    const guardExpiry=now()+(longVoice?120000:TTL);
    const phoneGuard=guardedActions.has(checked.action.id)||liveControls.has(checked.action.id)?()=>{const current=resolveAction(checked.action.id,checked.params,binding);if(checked.action.risk==='risky'&&!confirmed||now()>=guardExpiry||!live(owner,binding,generation)||!current||current.snapshot!==checked.snapshot||JSON.stringify(current.params)!==JSON.stringify(checked.params))throw Error('手机授权已失效');}:null;
    const cancellation={fn:null};
    const phoneCancelRegister=longVoice?fn=>{if(typeof fn!=='function'||cancellation.fn)throw Error('手机取消注册无效');cancellation.fn=fn;if(!live(owner,binding,generation)){fn();throw Error('手机授权已失效');}cancellations.set(owner,cancellation);}:null;
    const flight=inFlight.get(owner);if(flight?.generation===generation)flight.actionId=checked.action.id;
    let result;try{result=await registry.execute({actionId:checked.action.id,params:checked.params,owner:binding.owner,epoch:binding.epoch,source:'phone',phoneOwner:owner,riskAcknowledged:confirmed,targetRef:checked.targetRef,permissionMode:binding.permissionMode||'default',...(phoneProof?{phoneProof}:{}),...(phoneGuard?{phoneGuard}:{}),...(phoneCancelRegister?{phoneCancelRegister}:{}),...(longVoice&&prepared.phoneTask?{phoneTask:prepared.phoneTask}:{})});}
    finally{if(phoneProof)proofs.delete(phoneProof);if(cancellations.get(owner)===cancellation)cancellations.delete(owner);}
    if(!live(owner,binding,generation))return DENIED;
    const message=(checked.action.risk==='risky'||controlActions.has(checked.action.id)||checked.action.id==='conversation.switch')&&result.error==='界面动作超时'?'结果待确认，请先查看电脑对话，不要重复操作。':typeof result.text==='string'?result.text:result.error||'操作未完成';
    return {kind:'result',status:result.status,text:clean(message),...(typeof result.readText==='string'?{readText:clean(result.readText)}:{}),
      ...(checked.action.id==='voice.chat.control'&&result.status==='ok'&&['open','new','history','pause','resume','summarize','handoff'].includes(checked.params.operation)?{voiceControl:checked.params.operation}:{}),
      ...(checked.action.id==='voice.end'&&result.status==='ok'?{voiceControl:'end'}:{}),
      ...(['conversation.new','conversation.switch'].includes(checked.action.id)&&result.status==='ok'&&typeof result.targetKey==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(result.targetKey)&&validateNewTarget(binding,result.targetKey)?{targetKey:result.targetKey}:{})};
  }
  async function intent(owner,text,targetKey){
    close(owner);const generation=generations.get(owner);
    if(typeof owner!=='string'||!owner.startsWith('phone:')||typeof text!=='string'||!text.trim()||text.length>16000)return DENIED;
    try{
      if(getSecrets().some(s=>typeof s==='string'&&s&&text.includes(s)))return DENIED;
      const binding=bind(owner,targetKey);if(!binding||!live(owner,binding,generation))return DENIED;
      inFlight.set(owner,{binding,generation});
      const handoff=extractHandoffTask(text);
      const normalized=text.normalize('NFKC').toLowerCase();
      if(!handoff&&/(?:交|发|转|派|执行|让|叫|给|做|处理)/u.test(normalized)&&Object.values(LABELS).flat().some(alias=>normalized.includes(alias)))return {kind:'chat'};
      if(handoff&&(handoff.target!=='claude'||!['bare','refers','new'].includes(handoff.kind)))return {kind:'result',status:'failed',text:'请说明是沿用旧方案，还是先整理新方案。'};
      const choice=handoff?{kind:'action',actionId:'voice.chat.control',params:{operation:'handoff'}}:await plan(text,{owner});if(!live(owner,binding,generation))return DENIED;
      if(choice?.kind==='none')return {kind:'chat'};
      if(choice?.kind!=='action')return {kind:'result',status:'failed',text:'这个操作暂时无法完成，请在电脑上查看'};
      if(choice.actionId==='voice.chat.control'&&choice.params?.operation==='handoff'){
        const intent=extractHandoffTask(text);
        if(!intent||intent.target!=='claude'||!['bare','refers','new'].includes(intent.kind))return {kind:'result',status:'failed',text:'请先整理并核对这次的新方案，再选择交给 Claude。'};
      }
      const value=resolveAction(choice.actionId,choice.params,binding);if(!value)return DENIED;
      if(handoff?.kind==='new'&&choice.actionId==='voice.chat.control'&&choice.params?.operation==='handoff'){if(containsSecret(handoff.task))return DENIED;value.phoneTask=handoff.task;}
      if(value.action.risk==='risky'){
        const details=clean(summarize(value.action.id,value.params,binding,value.targetRef));
        if(!details||Array.from(details).length>400)return DENIED;
        if(pending.size>=8)return DENIED;const confirmationId=randomUUID();pending.set(owner,{confirmationId,binding,generation,prepared:value,until:now()+TTL});
        return {kind:'confirm',confirmationId,title:value.action.title,text:'确认执行「'+value.action.title+'」'+(details?'：'+details:'')+'吗？'};
      }
      return await execute(owner,binding,generation,value,false);
    }catch{return DENIED;}finally{if(inFlight.get(owner)?.generation===generation)inFlight.delete(owner);}
  }
  async function confirm(owner,id){
    const item=pending.get(owner);if(!item||item.confirmationId!==id)return DENIED;
    pending.delete(owner);if(now()>=item.until||!live(owner,item.binding,item.generation))return DENIED;
    inFlight.set(owner,{binding:item.binding,generation:item.generation});
    try{return await execute(owner,item.binding,item.generation,item.prepared,true);}catch{return DENIED;}finally{if(inFlight.get(owner)?.generation===item.generation)inFlight.delete(owner);}
  }
  function claim(id,{owner,epoch,convKey,cwd,content}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');};
    if(!proof||proof.claimed||!sendActions.has(proof.prepared.action.id)||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||owner!==proof.binding.owner||epoch!==proof.binding.epoch||
      typeof convKey!=='string'||proof.prepared.targetRef.split(':').slice(1).join(':')!==convKey||cwd!==proof.binding.cwd||!Array.isArray(content)||content.length!==1||
      content[0]?.type!=='text'||content[0].text!==sendText(proof.prepared.action.id,proof.prepared.params))return bad();
    proof.claimed=true;
    return {permissionMode:proof.prepared.mode,assertCurrent(){if(proofs.get(id)!==proof||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation))bad();
      let current=resolveAction(proof.prepared.action.id,proof.prepared.params,proof.binding),expected=proof.prepared;
      // A new conversation becomes c:<same key> as the renderer starts it.
      // Only this exact identity transition is accepted; another target is never substituted.
      if(!current&&expected.targetRef?.startsWith('new:')&&expected.params.ref===expected.targetRef){
        const next='c:'+expected.targetRef.slice(4),params={...expected.params,ref:next};current=resolveAction(expected.action.id,params,proof.binding);
        if(current&&getSessionMode(proof.binding,next)===expected.mode)current={...current,mode:expected.mode};
        expected={...expected,targetRef:next,params};
      }
      if(!current||current.targetRef!==expected.targetRef||current.mode!==expected.mode||JSON.stringify(current.params)!==JSON.stringify(expected.params))bad();},
      release(){if(proofs.get(id)===proof)proofs.delete(id);}};
  }
  function claimControl(id,{actionId,owner,epoch,convKey,cwd,runId}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');};
    if(!proof||proof.claimed||!controlActions.has(actionId)||proof.prepared.action.id!==actionId||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||
      owner!==proof.binding.owner||epoch!==proof.binding.epoch||proof.prepared.targetRef!=='c:'+convKey||cwd!==proof.binding.cwd||runId!==proof.binding.runId)return bad();
    proof.claimed=true;
    return {assertCurrent(){const current=resolveAction(actionId,proof.prepared.params,proof.binding);if(proofs.get(id)!==proof||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||!current||current.targetRef!==proof.prepared.targetRef)bad();},
      release(){if(proofs.get(id)===proof)proofs.delete(id);}};
  }
  function claimExport(id,{owner,epoch,convKey,cwd}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');};
    if(!proof||proof.claimed||proof.prepared.action.id!=='conversation.export'||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||owner!==proof.binding.owner||epoch!==proof.binding.epoch||proof.prepared.targetRef!=='c:'+convKey||cwd!==proof.binding.cwd)return bad();
    proof.claimed=true;
    return {assertCurrent(){const current=resolveAction('conversation.export',proof.prepared.params,proof.binding);if(proofs.get(id)!==proof||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||!current||current.targetRef!==proof.prepared.targetRef)bad();},release(){if(proofs.get(id)===proof)proofs.delete(id);}};
  }
  function claimCopy(id,{owner,epoch,convKey,cwd}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');};
    if(!proof||proof.claimed||proof.prepared.action.id!=='conversation.copyReply'||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||owner!==proof.binding.owner||epoch!==proof.binding.epoch||proof.prepared.targetRef!=='c:'+convKey||cwd!==proof.binding.cwd)return bad();
    proof.claimed=true;
    return {assertCurrent(){const current=resolveAction('conversation.copyReply',proof.prepared.params,proof.binding);if(proofs.get(id)!==proof||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||!current||current.targetRef!==proof.prepared.targetRef)bad();},release(){if(proofs.get(id)===proof)proofs.delete(id);}};
  }
  function panelCurrent(id,{owner,epoch,convKey,cwd,file,claimed}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');};
    if(!proof||proof.claimed!==claimed||proof.prepared.action.id!=='panel.openFile'||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||owner!==proof.binding.owner||epoch!==proof.binding.epoch||!['c:'+convKey,'new:'+convKey].includes(proof.prepared.targetRef)||cwd!==proof.binding.cwd||file!==proof.prepared.params.path)return bad();
    const current=resolveAction('panel.openFile',proof.prepared.params,proof.binding);if(!current||current.targetRef!==proof.prepared.targetRef||JSON.stringify(current.params)!==JSON.stringify(proof.prepared.params))bad();return proof;
  }
  function claimPanel(id,info){const proof=panelCurrent(id,{...info,claimed:false});proof.claimed=true;return {assertCurrent(){panelCurrent(id,{...info,claimed:true});},release(){if(proofs.get(id)===proof)proofs.delete(id);}};}
  function validatePanel(id,info){try{panelCurrent(id,{...info,claimed:true});return true;}catch{return false;}}
  function claimSetting(id,{owner,epoch,cwd,patch}={}){
    const proof=proofs.get(id),bad=()=>{throw Error('手机授权已失效');},actionId=proof?.prepared.action.id;
    const key=actionId==='model.set'?'model':actionId==='effort.set'?'effort':null,expected=key==='model'?proof?.prepared.params.model:proof?.prepared.params.level;
    if(!proof||proof.claimed||!key||!patch||Object.keys(patch).length!==1||patch[key]!==expected||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||owner!==proof.binding.owner||epoch!==proof.binding.epoch||cwd!==proof.binding.cwd)return bad();
    proof.claimed=true;
    return {assertCurrent(){const current=resolveAction(actionId,proof.prepared.params,proof.binding);if(proofs.get(id)!==proof||now()>=proof.until||!live(proof.owner,proof.binding,proof.generation)||!current||current.targetRef!==proof.prepared.targetRef||JSON.stringify(current.params)!==JSON.stringify(proof.prepared.params))bad();},release(){if(proofs.get(id)===proof)proofs.delete(id);}};
  }
  return {intent,confirm,claim,claimControl,claimExport,claimCopy,claimPanel,validatePanel,claimSetting,invalidateDesktop,close,dispose(){for(const owner of [...cancellations.keys()])close(owner);pending.clear();proofs.clear();inFlight.clear();generations.clear();}};
}
module.exports={createPhoneActions};
