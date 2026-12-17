'use strict';
// 12.2：交接流程只记「哪一步」。固定白名单之外一律拒绝；条目只有步骤名和时间戳，
// 绝不写文本、模型、用户标识、路径或密钥。write 抛异常一律吞掉，trace 永不影响安全链路。
const HANDOFF_TRACE_STAGES=Object.freeze(['intent','summarize','ask-plan','ask-window','readout','readout-ended','listening','confirm','dispatch','cancel','timeout']);
const RATE_WINDOW=60000,RATE_LIMIT=120;
function createHandoffTrace({stages=HANDOFF_TRACE_STAGES,now=Date.now,write}={}){
  const allowed=Array.isArray(stages)&&stages.length&&stages.every(s=>typeof s==='string')?Object.freeze([...stages]):HANDOFF_TRACE_STAGES;
  let stamps=[];
  function trace(step){
    if(typeof step!=='string'||!allowed.includes(step))return false;
    const time=now();
    if(!Number.isSafeInteger(time)||time<0)return false;
    stamps=stamps.filter(value=>time-value<RATE_WINDOW);
    if(stamps.length>=RATE_LIMIT)return false;
    stamps.push(time);
    if(typeof write==='function')try{write({step,at:time});}catch{}
    return true;
  }
  return {trace,allowed};
}
module.exports={createHandoffTrace,HANDOFF_TRACE_STAGES};
