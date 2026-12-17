'use strict';
// One line per failed voice step: time, step, code. Never the text, the reply,
// a workspace path or a key. The message is the same controlled Chinese text the
// UI already knows, plus whether the user may safely press 重试.
const STEPS=Object.freeze({asr:'识别',chat:'聊天请求',speech:'朗读',summarize:'整理方案',handoff:'交给执行',permission:'权限'});
const CATALOG=Object.freeze({
  VOICE_ASR_FAILED:{message:'没有听清，请再说一次',retry:true},
  VOICE_CHAT_FAILED:{message:'聊天模型没有响应，请检查网络或换一个模型',retry:true},
  VOICE_SPEECH_FAILED:{message:'朗读失败，已经改成文字显示',retry:true},
  VOICE_CANCELLED:{message:'已取消本轮语音',retry:false},
  VOICE_INPUT_LIMIT:{message:'聊天内容过多，请减少参考资料或新建语音聊天',retry:true},
  VOICE_HANDOFF_STORAGE:{message:'执行记录不可用，请先检查记录，不能重复启动',retry:true},
  // An unknown handoff may already have started Claude: never blind-retry it.
  VOICE_HANDOFF_UNKNOWN:{message:'已经尝试交给 Claude，结果需要确认，不会自动重复执行',retry:false},
  VOICE_EXECUTION_UNKNOWN:{message:'已经尝试交给 Claude，结果需要确认，不会自动重复执行',retry:false},
  VOICE_EXECUTION_UNSUPPORTED:{message:'当前版本不能交给这个对话，请改用新建窗口',retry:false},
  VOICE_EXECUTION_BUSY:{message:'这个对话正在执行任务，请等它结束后再交给它',retry:true},
  VOICE_DESTINATION_BUSY:{message:'这个对话正在执行任务，请等它结束后再交给它',retry:true},
  VOICE_DESTINATION_UNAVAILABLE:{message:'这个对话已经不可用，请重新选择',retry:true},
  VOICE_EXECUTION_POLICY:{message:'权限设置不允许这次执行，请检查语音设置',retry:false},
  VOICE_EXECUTION_RISK:{message:'这个对话是全部放行，语音任务需要明确的鼠标确认，已取消执行',retry:false},
  VOICE_PLAN_UNAVAILABLE:{message:'无法读取已保存的方案',retry:true},
  VOICE_PLAN_CHANGED:{message:'方案版本已变化，请刷新后再执行',retry:false},
  VOICE_WORKSPACE_DENIED:{message:'此工作区当前不可执行',retry:true},
  VOICE_HANDOFF_LIMIT:{message:'执行记录已达上限，不能启动新方案',retry:false}
});
const UNKNOWN={message:'语音操作暂时无法完成，请稍后重试',retry:false};
function describeVoiceError(step,error,now=Date.now){
  const key=Object.hasOwn(STEPS,step)?step:'chat';
  let code='VOICE_INTERNAL';
  try{const raw=error?.code;if(typeof raw==='string'&&Object.hasOwn(CATALOG,raw))code=raw;}catch{/* untrusted getters */}
  const entry=CATALOG[code]||UNKNOWN;
  const time=Number.isSafeInteger(now)?now:Date.now();
  return {time,step:key,code,message:entry.message,retry:entry.retry};
}
// The log line is deliberately minimal: time, step, code. Never the message,
// never the reply, never a retry hint — the UI gets those through IPC.
function formatVoiceErrorLine(record){
  return `语音错误 ${new Date(record.time).toISOString()} step=${record.step} code=${record.code}`;
}
function createVoiceErrorReporter({onError,now=()=>Date.now()}={}){
  if(onError!==undefined&&typeof onError!=='function')throw new Error('语音错误记录配置无效');
  function report(step,error){
    let record;
    try{record=describeVoiceError(step,error,now());}
    catch{let time=Date.now();try{time=now();}catch{}record=describeVoiceError('chat',null,time);}
    // The record is the structured callback payload (time/step/code plus the
    // controlled message and retry flag — never chat text, paths or keys).
    // The separate line stays deliberately minimal for the log file.
    try{onError?.(record,formatVoiceErrorLine(record));}catch{/* logging must never break voice */ }
    return record;
  }
  return {report};
}
module.exports={describeVoiceError,formatVoiceErrorLine,createVoiceErrorReporter,STEPS,CATALOG};
