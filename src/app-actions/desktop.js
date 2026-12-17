'use strict';
// renderer 桥接：授权动作经固定通道调用 renderer 已登记的固定 handler。
// 只发固定 actionId + 已校验参数；回执一次性、绑定窗口/epoch/请求/动作，有上限、超时、取消。
// 不能传代码、DOM 选择器或任意 channel，也绝不暴露 invoke 任意 IPC 的能力。
// renderer 失败只回固定 errorCode；主进程映射为固定文案，绝不记录 error.message 正文。

const {randomUUID}=require('node:crypto');
const ACK_CHANNEL='app-action:ack',REQUEST_CHANNEL='app-action:request';
const MAX_PENDING=16,TIMEOUT_MS=10000;
// renderer 只能回这些固定码；其他值一律按 failed 处理。
const ERROR_CODES=new Set(['not-registered','failed','busy','timeout','unsupported']);
const ERROR_TEXT={'not-registered':'该动作尚未在界面登记',failed:'界面动作未完成',busy:'界面正忙，请稍后再试',
  timeout:'界面动作超时',unsupported:'该动作不支持当前界面状态',cancelled:'已取消',unknown:'界面动作未完成'};
const textFor=code=>ERROR_TEXT[code]||ERROR_TEXT.unknown;

function createDesktopBridge({getSender,isLive,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,registerAck}={}){
  if(typeof getSender!=='function'||typeof isLive!=='function')throw new Error('桥接配置无效');
  if(registerAck!==undefined&&typeof registerAck!=='function')throw new Error('桥接配置无效');
  const pending=new Map();
  function fail(entry,code){
    if(!pending.has(entry.requestId))return;
    pending.delete(entry.requestId);
    try{clearTimer(entry.timer);}catch{}
    try{entry.resolve({status:'failed',error:textFor(code)});}catch{}
  }
  // 一次性回执：只接受发起请求的同一窗口、动作一致、requestId 未用，且该
  // owner/epoch 仍存活（窗口重载/换代后旧 ack 不能复活）。
  function ack(sender,input){
    const requestId=input&&typeof input==='object'?input.requestId:null;
    const entry=typeof requestId==='string'?pending.get(requestId):null;
    if(!entry||entry.sender!==sender)return false;
    if(!isLive(sender,entry.owner,entry.epoch))return false;
    if(input.actionId!==entry.actionId)return false; // 绑定动作；不匹配当无效回执丢弃
    pending.delete(requestId);
    try{clearTimer(entry.timer);}catch{}
    if(input.ok===true){
      const result=input.result&&typeof input.result==='object'&&!Array.isArray(input.result)?input.result:{};
      entry.resolve({status:typeof result.status==='string'?result.status:'ok',
        ...(typeof result.text==='string'?{text:result.text}:{}),
        ...(typeof result.readText==='string'?{readText:result.readText}:{}),
        ...(['conversation.new','conversation.switch'].includes(entry.actionId)&&typeof result.targetKey==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(result.targetKey)?{targetKey:result.targetKey}:{}),
        ...(typeof result.error==='string'&&result.error.length<=200?{error:result.error}:{})});
    }else{
      const code=typeof input.errorCode==='string'&&ERROR_CODES.has(input.errorCode)?input.errorCode:'unknown';
      entry.resolve({status:'failed',error:textFor(code)});
    }
    return true;
  }
  if(registerAck)registerAck(ack);
  // 发起一次桥接执行。origin/targetRef/nativeConfirmed 由主进程固定生成：
  // origin 标记授权来源（ui/voice），targetRef 是确认时捕获的目标（UI 切换后
  // renderer handler 必须拒绝或沿用原目标），nativeConfirmed 仅在真实原生
  // 对话框批准后为 true。参数必须已经过 registry 校验。
  const VALID_ORIGIN=new Set(['ui','voice','phone']);
  async function invoke({actionId,params,owner,epoch,origin='voice',targetRef=null,nativeConfirmed=false,permissionMode=null,phoneProof=null}){
    if(!VALID_ORIGIN.has(origin))throw Object.assign(new Error(textFor('failed')),{code:'APP_ACTION_BRIDGE'});
    if(targetRef!==null&&(typeof targetRef!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(targetRef)))throw Object.assign(new Error(textFor('failed')),{code:'APP_ACTION_BRIDGE'});
    if(permissionMode!==null&&!(typeof permissionMode==='string'&&['plan','default','acceptEdits','auto','dontAsk','bypassPermissions'].includes(permissionMode)))throw Object.assign(new Error(textFor('failed')),{code:'APP_ACTION_BRIDGE'});
    if(phoneProof!==null&&(origin!=='phone'||typeof phoneProof!=='string'||!/^[a-f0-9-]{36}$/.test(phoneProof)))throw Object.assign(new Error(textFor('failed')),{code:'APP_ACTION_BRIDGE'});
    if(pending.size>=MAX_PENDING)throw Object.assign(new Error(textFor('busy')),{code:'APP_ACTION_BRIDGE'});
    const sender=getSender(owner,epoch);
    if(!sender||!isLive(sender,owner,epoch))throw Object.assign(new Error('语音窗口已变化'),{code:'APP_ACTION_BRIDGE'});
    const requestId=randomUUID(),entry={sender,requestId,actionId,owner,epoch,resolve:null,timer:null};
    const promise=new Promise(resolve=>{entry.resolve=resolve;});
    pending.set(requestId,entry);
    entry.timer=setTimer(()=>fail(entry,'timeout'),origin==='phone'&&actionId==='conversation.export'?110000:TIMEOUT_MS);
    entry.timer?.unref?.();
    try{sender.send(REQUEST_CHANNEL,{requestId,actionId,origin,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed===true?{nativeConfirmed:true}:{}),
      ...(permissionMode?{permissionMode}:{}),
      ...(phoneProof?{phoneProof}:{}),
      ...(params&&Object.keys(params).length?{params}:{})});}
    catch{fail(entry,'failed');throw Object.assign(new Error(textFor('failed')),{code:'APP_ACTION_BRIDGE'});}
    const outcome=await promise;
    if(pending.get(requestId)===entry)fail(entry,'cancelled'); // 兜底清理（正常路径 pending 已删）
    return outcome;
  }
  // owner 关窗/epoch 推进/退出：该窗口在途回执全部作废。
  function closeOwner(sender){
    for(const entry of [...pending.values()])if(!sender||entry.sender===sender)fail(entry,'cancelled');
  }
  function dispose(){for(const entry of [...pending.values()])fail(entry,'cancelled');}
  return {invoke,ack,closeOwner,dispose,ACK_CHANNEL,REQUEST_CHANNEL,ERROR_CODES};
}
module.exports={createDesktopBridge,ACK_CHANNEL,REQUEST_CHANNEL,ERROR_CODES};
