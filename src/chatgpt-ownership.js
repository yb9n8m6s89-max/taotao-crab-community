'use strict';
const fs=require('node:fs');
const {atomicWriteJson}=require('./atomic-file');
const {validSessionId}=require('./session-deletion');
const {providerIdFromModel}=require('./provider-quota');

const validProfileId=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id);
const validModel=ref=>typeof ref==='string'&&ref.length<=1024&&!/[\x00-\x1f\x7f]/.test(ref)&&(!ref.startsWith('ext:')||!!providerIdFromModel(ref));
const notSent=message=>Error('CRAB_SWITCH_NOT_SENT '+message);
const MESSAGES=Object.freeze({
  unowned:'请在电脑上确认，才可用这个 ChatGPT 账户继续已有对话。',
  otherAccount:'请在电脑上确认，才可更换这个对话使用的 ChatGPT 账户。',
  otherProvider:'请在电脑上确认，才可用其他服务继续这个 ChatGPT 对话。',
  otherService:'请在电脑上确认，才可用这个模型服务继续已有对话。',
  switched:'ChatGPT 账户已变化，请核对当前账户后重新发送。',
  changed:'对话、账户或模型已变化，请核对后重新发送。',
  cancelled:'已取消切换，这条消息没有发送。',
  unreadable:'对话模型归属记录无法读取，请检查本地记录后重试。',
});
function service(route){return providerIdFromModel(route?.model)||null;}
function sameService(a,b){
  if(a?.profileId||b.profileId)return a?.profileId===b.profileId;
  return service(a)===service(b);
}
function mismatch(source,target){
  if(source?.profileId)return target.profileId?MESSAGES.otherAccount:MESSAGES.otherProvider;
  return target.profileId?MESSAGES.unowned:MESSAGES.otherService;
}

function createChatGPTOwnership({file,activeProfile}){
  let routes;
  function load(){
    if(routes)return routes;
    let data;
    try{data=JSON.parse(fs.readFileSync(file,'utf8'));}
    catch(e){if(e.code==='ENOENT')return routes=new Map(); throw notSent(MESSAGES.unreadable);}
    const legacy=data?.version===1;
    const records=legacy?data.owners:data?.version===2&&data.routes;
    if(!records||typeof records!=='object'||Array.isArray(records))throw notSent(MESSAGES.unreadable);
    const parsed=new Map();
    for(const [id,value] of Object.entries(records)){
      const route=legacy?{profileId:value,model:null}:value;
      if(!validSessionId(id)||!route||(route.profileId!==null&&!validProfileId(route.profileId))||
        (route.model===null?!validProfileId(route.profileId):!validModel(route.model)))throw notSent(MESSAGES.unreadable);
      parsed.set(id,route);
    }
    return routes=parsed;
  }
  function save(id,target){
    const next=new Map(load()).set(id,target);
    try{atomicWriteJson(file,{version:2,routes:Object.fromEntries(next)},{backup:false});}
    catch{throw notSent('无法保存对话使用的模型，请检查本地存储后重试。');}
    routes=next;
  }
  function owner(id){return load().get(id)?.profileId||undefined;}
  function assertAllowed(id,profileId){
    if(!id)return;
    const source=load().get(id);
    if((source?.profileId||null)!==(profileId||null))throw notSent(mismatch(source,{profileId}));
  }
  function checkRoute(id,expected){
    return ()=>{if(load().get(id)!==expected)throw notSent(MESSAGES.changed);};
  }
  function bind(id,profileId,model=null){
    if(!validSessionId(id)||(profileId!==null&&!validProfileId(profileId))||
      (model===null?!profileId:!validModel(model)))throw notSent('对话模型归属无效');
    const target={profileId,model},source=load().get(id);
    if(source&&!sameService(source,target))throw notSent(mismatch(source,target));
    if(source&&source.model===model)return checkRoute(id,source);
    save(id,target);
    return checkRoute(id,target);
  }
  async function authorize(profileId,id,{model,confirm,assertCurrent=()=>{},launch=false}={}){
    const checkProfile=async()=>{
      if(profileId&&await activeProfile()!==profileId)throw notSent(MESSAGES.switched);
      assertCurrent();
    };
    await checkProfile();
    if(!id)return;
    if(!validSessionId(id))throw notSent('无效的对话 ID');
    if(model===undefined){assertAllowed(id,profileId);return;}
    if(!validModel(model)||(profileId&&!validProfileId(profileId)))throw notSent('对话目标模型或账户无效');
    const source=load().get(id),target={profileId:profileId||null,model};
    const current=expected=>{assertCurrent();if(load().get(id)!==expected)throw notSent(MESSAGES.changed);};
    if(!sameService(source,target)){
      if(!launch||!confirm)throw notSent(mismatch(source,target));
      const approved=await confirm({id,source,target});
      if(!approved)throw notSent(MESSAGES.cancelled);
      await checkProfile();
      if(typeof approved==='function')approved();
      current(source);
    }
    if(source?.model!==model||source?.profileId!==target.profileId){
      // Only the selected launch can update a route. A stale CLI cannot reclaim it.
      if(!launch)throw notSent(MESSAGES.changed);
      save(id,target);
    }
    return checkRoute(id,load().get(id));
  }
  return {owner,assertAllowed,authorize,bind};
}
module.exports={createChatGPTOwnership,MESSAGES,notSent};
