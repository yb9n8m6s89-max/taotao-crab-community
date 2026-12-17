'use strict';
const path=require('node:path');

const SECTION_KEYS=['goal','background','steps','files','constraints','acceptance'];
const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FALLBACK=Object.freeze({error:'语音操作暂时无法完成，请稍后重试',code:'VOICE_IPC_ERROR'});
const IPC_MESSAGES={VOICE_IPC_ARGUMENT:'语音请求参数无效',VOICE_OWNER_INVALID:'语音窗口身份无效',VOICE_QUITTING:'应用正在退出，请稍后重新打开'};

// Prefixes alone are not a trust boundary: a network or filesystem failure may
// carry an arbitrary message. Only these exact application-authored texts cross IPC.
const CONTROLLED={
  VOICE_STATE_ERROR:new Set([
    '模型配置过大，请先整理服务设置','凭据数量超过语音保护上限','语音服务配置无效','语音记录目录不能是链接','语音记录目录已变化',
    '聊天模型数量过多','此工作区不能用于语音聊天','请先打开语音聊天','语音聊天编号无效','语音记录目录项目过多','语音记录已达上限',
    '语音记录无效','语音记录正在变化','语音记录格式无效','这段语音聊天已满，请新建聊天继续','语音拥有者无效','同时打开的语音聊天过多',
    '这段语音聊天正在另一个窗口使用','语音历史已达上限，请先整理记录','所选聊天模型不可用','正在回复，请先停止后修改资料',
    '语音消息无效或过长','语音已暂停，请先继续','正在处理语音，请稍候','请先在协作中心配置可用的聊天模型','回复过长','模型回复过长或无效',
    '方案格式无效','请先在语音面板中打开这份方案','正在回复，请先停止后修改方案','方案版本已变化','方案章节无效或过长',
    '正在整理，请等待方案完成','方案版本已变化，请查看当前卡片','执行服务尚不可用'
  ]),
  VOICE_CANCELLED:new Set(['已取消本轮语音']),
  VOICE_CHAT_FAILED:new Set(['方案整理失败，请检查模型回复后重试','聊天模型暂时无法回复，请检查服务设置后重试']),
  VOICE_INPUT_LIMIT:new Set(['聊天内容过多，请减少参考资料或新建语音聊天','脱敏后的聊天内容过长，请缩短消息或新建语音聊天','脱敏后的聊天内容过长，请新建语音聊天']),
  VOICE_HANDOFF_ARGUMENT:new Set(['执行方案参数无效']),
  VOICE_PLAN_UNAVAILABLE:new Set(['无法读取已保存的方案']),
  VOICE_PLAN_CHANGED:new Set(['方案版本已变化，请刷新后再执行']),
  VOICE_WORKSPACE_DENIED:new Set(['此工作区当前不可执行']),
  VOICE_HANDOFF_STORAGE:new Set(['执行记录不可用，请先检查记录，不能重复启动']),
  VOICE_HANDOFF_LIMIT:new Set(['执行记录已达500份上限，不能启动新方案']),
  VOICE_DESTINATION_UNAVAILABLE:new Set(['当前版本不能交给这个对话，请改用新建窗口','这个对话已经不可用，请重新选择','现有对话列表暂不可用','选择执行位置暂不可用']),
  VOICE_DESTINATION_BUSY:new Set(['这个对话正在执行任务，请等它结束后再交给它']),
  VOICE_EXECUTION_POLICY:new Set(['权限设置无法识别，已取消这次语音执行']),
  VOICE_EXECUTION_RISK:new Set(['这个对话是全部放行，语音任务需要明确的鼠标确认，已取消执行']),
  VOICE_HANDOFF_UNKNOWN:new Set(['已经尝试交给 Claude，结果需要确认，不会自动重复执行'])
};
class IpcError extends Error{constructor(code){super(IPC_MESSAGES[code]);this.code=code;}}
const invalid=()=>{throw new IpcError('VOICE_IPC_ARGUMENT');};
function record(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const proto=Object.getPrototypeOf(value);return proto===Object.prototype||proto===null;
}
function text(value,maxChars,maxBytes,{empty=false,line=false}={}){
  if(typeof value!=='string'||value.length>maxChars||Buffer.byteLength(value)>maxBytes||value.includes('\0')||
    (!empty&&!value.trim())||(line&&/[\r\n]/.test(value)))invalid();
  return value;
}
const id=value=>{if(typeof value!=='string'||!ID.test(value))invalid();return value;};
const revision=value=>{if(!Number.isSafeInteger(value)||value<1)invalid();return value;};
const boolean=value=>{if(typeof value!=='boolean')invalid();return value;};
const model=value=>text(value,512,2048,{line:true});
const message=value=>text(value,16000,64*1024);
const localPath=value=>text(value,4096,4096,{line:true});
const cwd=value=>{localPath(value);if(!path.isAbsolute(value))invalid();return value;};
const paths=value=>{
  if(!Array.isArray(value)||value.length>20)invalid();
  // Array.from also checks sparse slots; map alone could silently retain holes.
  return Array.from(value,localPath);
};
const title=value=>{text(value,400,800,{line:true});if(Array.from(value).length>200)invalid();return value;};
const sections=value=>{
  if(!record(value))invalid();const selected={};
  for(const key of SECTION_KEYS){if(!Object.hasOwn(value,key))invalid();selected[key]=text(value[key],8000,32*1024,{empty:true});}
  return selected;
};
const destination=value=>{if(!['new-window','current-window','existing-session'].includes(value))invalid();return value;};
const ref=value=>{if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value))invalid();return value;};
// A handoff whose result is unknown may already have started Claude: never offer 重试.
const RETRYABLE=new Set(['VOICE_CHAT_FAILED','VOICE_INPUT_LIMIT','VOICE_HANDOFF_STORAGE','VOICE_DESTINATION_UNAVAILABLE','VOICE_DESTINATION_BUSY']);

function pick(input,schema,required=[]){
  const out={};
  for(const [key,validate] of Object.entries(schema)){
    if(!Object.hasOwn(input,key)||input[key]===undefined){if(required.includes(key))invalid();continue;}
    out[key]=validate(input[key]);
  }
  if(Buffer.byteLength(JSON.stringify(out))>128*1024)invalid();
  return out;
}
function publicError(error){
  try{
    if(error instanceof IpcError)return {error:IPC_MESSAGES[error.code],code:error.code};
    if(error instanceof Error){
      const code=error.code,message=error.message;
      if(typeof code==='string'&&Object.hasOwn(CONTROLLED,code)&&CONTROLLED[code].has(message))return RETRYABLE.has(code)?{error:message,code,retry:true}:{error:message,code};
    }
  }catch{/* Exception metadata is untrusted too. */}
  return {...FALLBACK};
}

function registerVoiceIpc({handle,getOwner,controller,isQuitting=()=>false}){
  if(typeof handle!=='function'||typeof getOwner!=='function'||typeof isQuitting!=='function'||!controller)throw new IpcError('VOICE_IPC_ARGUMENT');
  const start=input=>{
    const out=pick(input,{cwd,modelKey:value=>text(value,512,2048,{empty:true,line:true}),historyId:id,selectedPaths:paths});
    if(!out.historyId&&!out.cwd)invalid();return out;
  };
  // The fixed dispatch list is intentionally separate from untrusted payloads.
  const routes=[
    ['start','start',start,(owner,input)=>[owner,input]],
    ['state','getState',()=>null,owner=>[owner],true],
    ['history','listHistory',()=>null,()=>[]],
    ['documents','listDocuments',()=>null,owner=>[owner]],
    ['send','send',input=>pick(input,{text:message,requestId:id},['text','requestId']),(owner,input)=>[owner,input]],
    ['summarize','summarize',input=>pick(input,{instruction:message,requestId:id},['requestId']),(owner,input)=>[owner,input]],
    ['cancel','cancel',()=>null,owner=>[owner],true],
    // 7.1: user-interrupted playback marks the last reply instead of the
    // renderer faking the flag. Same cancel family: allowed while quitting.
    ['interrupt-reply','interruptReply',input=>pick(input,{messageId:id},['messageId']),(owner,input)=>[owner,input],true],
    ['pause','pause',()=>null,owner=>[owner]],
    ['resume','resume',()=>null,owner=>[owner]],
    ['end','end',()=>null,owner=>[owner],true],
    ['model','setModel',input=>pick(input,{key:model},['key']),(owner,input)=>[owner,input.key]],
    ['context','setContext',input=>pick(input,{selectedPaths:paths},['selectedPaths']),(owner,input)=>[owner,input.selectedPaths]],
    ['plan','getPlan',input=>pick(input,{id},['id']),(owner,input)=>[owner,input.id]],
    ['save-plan','savePlan',input=>pick(input,{title,sections,revision,exportToProject:boolean},['title','sections']),(owner,input)=>[owner,input]],
    // Optional: registered only when the controller actually supports them.
    ['destinations','listDestinations',()=>null,owner=>[owner]],
    ['select','selectDestination',input=>{
      const out=pick(input,{id,destination,sessionId:ref},['id','destination']);
      if(out.destination==='existing-session'){if(!out.sessionId)invalid();}
      else if(out.sessionId!==undefined)invalid();
      return out;
    },(owner,input)=>[owner,input]],
    // execute is always called with exactly (owner, args): the riskAcknowledged
    // capability lives only in a third main-closure parameter and can never be
    // injected through this payload.
    ['execute-plan','execute',input=>pick(input,{planId:id,revision,destination,sessionId:ref},['planId','revision']),(owner,input)=>[owner,input]]
  ];
  const OPTIONAL=new Set(['destinations','select','interrupt-reply']);
  const required=routes.filter(route=>!OPTIONAL.has(route[0]));
  if(required.some(([,method])=>typeof controller[method]!=='function'))throw new IpcError('VOICE_IPC_ARGUMENT');
  for(const [channel,method,parse,args,allowQuitting=false] of routes){
    if(OPTIONAL.has(channel)&&typeof controller[method]!=='function')continue;
    handle('voice-chat:'+channel,async(event,payload)=>{
      try{
        const owner=getOwner(event);
        if(typeof owner!=='string'||!/^desktop:[1-9]\d{0,15}$/.test(owner)||!Number.isSafeInteger(Number(owner.slice(8))))throw new IpcError('VOICE_OWNER_INVALID');
        const quitting=isQuitting();
        if(typeof quitting!=='boolean')throw new Error();
        if(quitting&&!allowQuitting)throw new IpcError('VOICE_QUITTING');
        const input=payload===undefined?{}:payload;
        if(!record(input)||Object.hasOwn(input,'owner'))invalid();
        const value=parse(input);
        return await controller[method](...args(owner,value));
      }catch(error){return publicError(error);}
    });
  }
}
module.exports={registerVoiceIpc,publicVoiceError:publicError,voiceValidators:{record,text,id,revision,boolean,model,message,cwd,paths,title,sections}};
