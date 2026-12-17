'use strict';
const {commandDigest}=require('./remote-operations');
const MUTATIONS=new Set(['send','interrupt','permission','new','setopt','session_action','schedule_run']);
const errors={pending:'操作仍在处理，请稍候',unknown:'无法确认上次操作结果，请先核对对话',stale_epoch:'电脑已重新启动，请核对上次操作结果',conflict:'操作编号与内容不一致，未重复执行',busy:'电脑繁忙，本次操作未执行',invalid:'操作身份无效，未执行'};
function createReliableDispatch({ledger,execute,send}) {
  async function handle(m) {
    const reply=(status,result)=>send({t:'ack',to:m.from,reqId:m.reqId,opId:m.opId,agentEpoch:m.agentEpoch,opWindow:m.opWindow,status,...result});
    let registered;
    try {registered=ledger.begin({...m,kind:m.t,digest:commandDigest(m)});}
    catch(error){reply('invalid',{ok:false,error:error.message});return;}
    if(registered.status!=='execute') {
      reply(registered.status,registered.result||{ok:false,error:errors[registered.status]||errors.invalid});return;
    }
    try {
      const result=await execute(m);
      ledger.finish(registered.ticket,result);
    } catch(error) {
      if(error.code==='OPERATION_UNKNOWN')ledger.markUnknown(registered.ticket);
      else ledger.finish(registered.ticket,{ok:false,error:error.message||'操作失败'});
    }
    const outcome=ledger.begin({...m,kind:m.t,digest:commandDigest(m)});
    reply(outcome.status,outcome.result||{ok:false,error:errors[outcome.status]||errors.unknown});
  }
  return {handle};
}
module.exports={createReliableDispatch,MUTATIONS};
