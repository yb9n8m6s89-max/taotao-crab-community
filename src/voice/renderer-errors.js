'use strict';
// 10.4 渲染进程 console 错误的隐私化日志。
// 固定规则：只输出常量错误码 RENDERER_ERROR 加白名单内的一方本地渲染源基名和有界行号；
// 日志字符串绝不从消息或任意来源派生（结构化语音错误走独立的 voice-error 通道）。
// 第三方/内嵌页面（http 等）与未知文件一律不产生位置信息。
const RENDERER_ERROR='RENDERER_ERROR';
// 一方渲染源基名白名单：应用脚本、本地 vendored 库、页面本身与 preload。
const FIRST_PARTY_BASENAMES=Object.freeze(new Set([
  'app.js','app-actions.js','chatgpt-account.js','group-chat.js','icons.js','logos.js','model-effort.js','panel.js','provider-usable.js','task-history.js','web-chat-nav.js',
  'voice-barge.js','voice-floating.js','voice-flow.js','voice-media.js','voice-online-client.js',
  'voice-orb.js','voice-panel.js','voice-reply-stream.js','voice-services.js','voice-stream-source.js',
  'highlight.min.js','purify.min.js','marked.umd.js',
  'index.html','voice-floating.html','preload.js','surface-preload.js',
]));
const MAX_LINE=10000000; // 有界正整数行号，异常大值视为无效
function sanitizeLocation(sourceId,lineNumber){
  try{
    if(typeof sourceId!=='string'||!sourceId)return null;
    let decoded;
    try{decoded=decodeURIComponent(sourceId);}catch{return null;}
    if(!decoded.startsWith('file:'))return null; // 仅一方本地源；内嵌第三方页面一律不给位置
    const name=decoded.split(/[?#]/)[0].split(/[\\/]/).pop()||'';
    if(!FIRST_PARTY_BASENAMES.has(name))return null;
    return Number.isSafeInteger(lineNumber)&&lineNumber>0&&lineNumber<=MAX_LINE?name+':'+lineNumber:name;
  }catch{return null;}
}
// 返回是否写入了日志；write 收到单条无换行整串（无注入面）。
function createRendererErrorLogger({write=line=>console.error(line)}={}){
  if(typeof write!=='function')throw Object.assign(new Error(RENDERER_ERROR),{code:RENDERER_ERROR});
  return event=>{
    try{
      if(!event||event.level!=='error')return false;
      const location=sanitizeLocation(event.sourceId,event.lineNumber);
      write('[界面] '+RENDERER_ERROR+(location?' '+location:''));
      return true;
    }catch{return false;}
  };
}
module.exports={createRendererErrorLogger,RENDERER_ERROR};
