'use strict';
// 动作注册表：严格校验、目标解析、确定性执行、一行日志（只动作名/结果码/时间）、
// 有界撤销记录与明确禁用清单。主进程与语音共用，不得另写第二套执行逻辑。

const {byId,CATALOG,DENIED_TOPICS,DENIED_NOTICE}=require('./catalog');

const MAX_UNDO=32,MAX_LOG=256;
const codes={ok:'ok',invalid:'invalid',denied:'denied',failed:'failed',cancelled:'cancelled',ambiguous:'ambiguous',unwired:'unwired'};

function isPlainObject(value){return value!==null&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value));}

// 严格参数校验：未知键、缺必填、超长、越界、枚举外一律拒绝。
// 允许接受模型/语音来的任意多余字段为无效——参数对象必须完全匹配 schema。
function validateParams(action,input){
  // null/undefined 等价空参数对象：缺必填仍会在下面逐字段校验时失败。
  if(input===undefined||input===null)input={};
  if(!isPlainObject(input))return null;
  const schema=action.params,out={};
  for(const key of Object.keys(input)){
    if(!Object.prototype.hasOwnProperty.call(schema,key))return null; // 额外参数（含模型伪造 risk/source）拒绝
  }
  for(const [key,rule] of Object.entries(schema)){
    const value=input[key];
    // 空字符串：schema 明确允许（minChars:0，如「恢复默认模型」）或枚举显式
    // 含空值（effort「CLI 默认」）时有效。
    if(value===''){
      if(rule.type==='string'&&(rule.minChars===0||Array.isArray(rule.enum)&&rule.enum.includes(''))){out[key]='';continue;}
      if(rule.optional)continue;
      return null;
    }
    if(value===undefined||value===null){
      if(rule.optional)continue;
      return null;
    }
    if(rule.type==='string'){
      if(typeof value!=='string'||value.includes('\0')||(rule.line&&/[\r\n]/.test(value)))return null;
      if(rule.minChars&&value.trim().length<rule.minChars)return null;
      if(Array.from(value).length>rule.max)return null;
      if(rule.enum&&!rule.enum.includes(value))return null;
      out[key]=value;
    }else if(rule.type==='integer'){
      if(!Number.isSafeInteger(value)||value<rule.min||value>rule.max)return null;
      out[key]=value;
    }else if(rule.type==='number'){
      if(typeof value!=='number'||!Number.isFinite(value)||value<rule.min||value>rule.max)return null;
      out[key]=value;
    }else if(rule.type==='boolean'){
      if(typeof value!=='boolean')return null;
      out[key]=value;
    }
  }
  return out;
}

function createAppActionRegistry({executors,assessNative,write=null,now=Date.now}={}){
  // write：固定一行应用日志钩子（main 接 console.info）。只写时间/固定动作名/
  // 固定结果码；未知动作 ID 用固定码，绝不写参数/正文/路径/标题。
  if(write!==null&&typeof write!=='function')throw new Error('动作日志钩子无效');
  // executors: Map<actionId, async ({params, owner, epoch, source, action}) => {status,text,readText?,undo?}>
  // assessNative: 可选 (actionId, params, {owner,epoch}) => 'voice'|'native'，
  //   只对 native:'assess' 的动作调用；主进程用真状态判定，renderer/模型布尔无效。
  if(!(executors instanceof Map))throw new Error('动作执行器无效');
  for(const id of CATALOG.keys()){
    const fn=executors.get(id);
    if(fn!==undefined&&typeof fn!=='function')throw new Error('动作执行器无效：'+id);
  }
  if(assessNative!==undefined&&typeof assessNative!=='function')throw new Error('鼠标确认判定器无效');
  const logs=[],undoRecords=[];
  function log(actionId,code){
    const line={time:now(),action:safeLogId(actionId),result:code};
    // 只固定动作名、固定结果码、时间；不写正文/参数/路径/标题/ID。
    logs.push(line);if(logs.length>MAX_LOG)logs.shift();
    try{if(write)write('动作 '+line.action+' '+line.result);}catch{}
    return line;
  }
  // 语义校验入口：返回 {ok,params,action} 或 {ok:false,code}
  function check(actionId,input){
    const action=typeof actionId==='string'?byId(actionId):null;
    if(!action)return {ok:false,code:codes.invalid,message:'没有这个动作'};
    const params=validateParams(action,input);
    if(params===null)return {ok:false,code:codes.invalid,message:'动作参数无效'};
    return {ok:true,action,params};
  }
  function deniedFor(text){
    const value=String(text||'').toLowerCase();
    return DENIED_TOPICS.some(topic=>value.includes(topic.toLowerCase()));
  }
  // 日志只写目录内动作名；目录外（不可信）一律记 unknown，不落正文。
  const safeLogId=value=>typeof value==='string'&&byId(value)?value:'unknown';
  // 该动作本次执行是否需要主进程原生鼠标确认。只有四类（13A 明确清单）；
  // assess 由主进程真状态判定。任何 renderer/模型提供的布尔都不参与判定。
  function needsNative(action,params,context){
    if(action.native==='always')return true;
    if(action.native==='assess'){
      // fail closed：判定器缺失或异常都按需要鼠标确认处理，绝不放宽。
      if(typeof assessNative!=='function')return true;
      try{return assessNative(action.id,params,context)==='native';}catch{return true;}
    }
    return false;
  }
  // 唯一执行入口：UI（source:'ui'，固定 invoke 通道，输入只有 actionId/params）
  // 与语音（source:'voice'，仅 coordinator 私有路径）都必须走这里。
  // origin/targetRef/nativeConfirmed 由主进程固定生成：模型与 renderer 参数里
  // 的同名字段一律不被采纳（clean 参数已剔除）；nativeConfirmed 仅在真实原生
  // 对话框批准后为 true。targetRef 是确认时捕获的目标，UI 切换后必须拒绝。
  async function execute({actionId,params,owner,epoch,source,riskAcknowledged=false,
    targetRef=null,nativeConfirmed=false,permissionMode,phoneProof,phoneGuard,phoneOwner,phoneCancelRegister,phoneTask}){
    if(source!=='ui'&&source!=='voice'&&source!=='phone')return {actionId,status:codes.invalid,error:'动作来源无效'};
    if(source==='phone'&&permissionMode!==undefined&&!['default','acceptEdits'].includes(permissionMode))return {actionId,status:codes.invalid,error:'动作来源无效'};
    if(source==='phone'&&permissionMode===undefined)permissionMode='default';
    if(targetRef!==null&&(typeof targetRef!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(targetRef)))return {actionId,status:codes.invalid,error:'动作目标无效'};
    if(typeof nativeConfirmed!=='boolean'||typeof riskAcknowledged!=='boolean')return {actionId,status:codes.invalid,error:'动作来源无效'};
    const checked=check(actionId,params);
    if(!checked.ok){log(safeLogId(actionId),checked.code);return {actionId,status:checked.code,error:checked.message};}
    const {action,params:clean}=checked;
    const phoneSend=['conversation.send','conversation.retry','agent.delegate'].includes(actionId);
    const phoneControl=['conversation.stop','conversation.close'].includes(actionId);
    const phoneGuarded=(actionId==='schedule.run'||actionId==='agent.manage'&&clean.operation==='disable'||actionId==='web.manage'&&['add','up','down'].includes(clean.operation))&&typeof phoneGuard==='function';
    const validPhoneProof=typeof phoneProof==='string'&&/^[a-f0-9-]{36}$/.test(phoneProof);
    if(source==='phone'&&(!action.phoneAllowed||nativeConfirmed||action.risk==='risky'&&!phoneGuarded&&(!(phoneSend||actionId==='conversation.export')||!validPhoneProof)||(phoneControl||['model.set','effort.set','conversation.new','conversation.switch','conversation.copyReply','panel.openFile'].includes(actionId))&&!validPhoneProof||['voice.chat.control','voice.end'].includes(actionId)&&(typeof phoneGuard!=='function'||typeof phoneOwner!=='string'||!phoneOwner.startsWith('phone:')))){log(actionId,codes.denied);return {actionId,status:codes.denied,error:'请在电脑上确认'};}
    const fn=executors.get(actionId);
    if(!fn){log(actionId,codes.unwired);return {actionId,status:codes.unwired,error:'该动作尚未接线，请稍后再试'};}
    const origin=source;
    const context={owner,epoch,source,...(targetRef?{targetRef}:{})};
    if(action.risk==='risky'){
      const native=needsNative(action,clean,context);
      if(native){
        if(source==='phone'){log(actionId,codes.denied);return {actionId,status:codes.denied,error:'请在电脑上确认'};}
        // 语音链必须有主进程原生对话框批准（nativeConfirmed）；UI 链保留原有
        // 点击确认习惯，不经这里强制。renderer/模型的任何布尔都无法替代原生批准。
        if(source==='voice'&&nativeConfirmed!==true){
          log(actionId,codes.cancelled);return {actionId,status:codes.cancelled,error:'这个动作需要在主窗口用鼠标确认'};
        }
      }else if((source==='voice'||source==='phone')&&riskAcknowledged!==true){
        // 语音的复述+口头确认链路必须携带 riskAcknowledged；UI 载荷不允许填。
        log(actionId,codes.invalid);return {actionId,status:codes.invalid,error:'缺少口头确认'};
      }
    }
    let outcome;
    try{outcome=await fn({params:clean,owner,epoch,source,origin,action,
      ...(targetRef?{targetRef}:{}),...(nativeConfirmed?{nativeConfirmed:true}:{}),...(source==='phone'&&permissionMode?{permissionMode}:{}),...(source==='phone'&&phoneProof?{phoneProof}:{}),...(source==='phone'&&phoneGuard?{phoneGuard}:{}),...(source==='phone'&&phoneOwner?{phoneOwner}:{}),...(source==='phone'&&typeof phoneCancelRegister==='function'?{phoneCancelRegister}:{}),...(source==='phone'&&actionId==='voice.chat.control'&&clean.operation==='handoff'&&typeof phoneTask==='string'?{phoneTask}:{})});}
    catch(error){log(actionId,codes.failed);return {actionId,status:codes.failed,error:'动作执行失败'};}
    const raw=outcome&&typeof outcome==='object'?outcome:{};
    const status=Object.prototype.hasOwnProperty.call(codes,raw.status)?raw.status:codes.ok;
    const final={actionId,status,...(typeof raw.text==='string'?{text:raw.text}:{}),
      ...(['conversation.new','conversation.switch'].includes(actionId)&&typeof raw.targetKey==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(raw.targetKey)?{targetKey:raw.targetKey}:{}),
      ...(typeof raw.error==='string'?{error:raw.error}:{}),
      ...(typeof raw.readText==='string'?{readText:raw.readText}:{})};
    log(actionId,final.status);
    if(final.status===codes.ok&&typeof raw.undo==='function'){
      undoRecords.push({actionId,undo:raw.undo,owner,epoch,at:now()});
      if(undoRecords.length>MAX_UNDO)undoRecords.shift();
    }
    return final;
  }
  // 撤销最近一次可撤销动作（「撤销」口令）。按 owner+epoch 隔离：关窗/换代后
  // 该窗口的撤销记录全部失效，绝不跨窗口撤销别人的操作。
  async function undoLast(owner,epoch){
    let index=-1;
    for(let i=undoRecords.length-1;i>=0;i--){
      if(undoRecords[i].owner===owner&&undoRecords[i].epoch===epoch){index=i;break;}
    }
    if(index<0)return {status:codes.failed,error:'没有可撤销的操作'};
    const [record]=undoRecords.splice(index,1);
    try{await record.undo();log(record.actionId,'undone');return {status:codes.ok,text:'已撤销'};}
    catch{log(record.actionId,'undone-failed');return {status:codes.failed,error:'撤销失败'};}
  }
  function closeOwner(owner,epoch){
    for(let i=undoRecords.length-1;i>=0;i--){
      if(undoRecords[i].owner===owner&&undoRecords[i].epoch===epoch)undoRecords.splice(i,1);
    }
  }
  const recentLogs=()=>logs.slice();
  return {check,execute,undoLast,closeOwner,recentLogs,needsNative,codes,deniedFor,DENIED_NOTICE};
}
module.exports={createAppActionRegistry,validateParams,codes};
