/* v2 操作只保留在本页内存；网络重发沿用原始操作身份与内容。 */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.createReliableOperations=api.createReliableOperations;})(globalThis,()=>{
  'use strict';
  function createReliableOperations(host) {
    const now=host.now||Date.now,setTimer=host.setTimer||setTimeout,clearTimer=host.clearTimer||clearTimeout;
    const operations=new Map(),transports=new Map();
    function remove(op) {clearTimer(op.timer);operations.delete(op.id);for(const id of op.reqIds)transports.delete(id);}
    function finish(op,error,ack) {if(!operations.has(op.id))return;remove(op);op.callback?.(error,ack);}
    function unknown(op,status='unknown',error='尚未确认是否完成，请先核对对话，不要重复执行') {
      finish(op,error,{t:'ack',ok:false,status,opId:op.id,agentEpoch:op.epoch,opWindow:op.window,error});
    }
    function arm(op,delay) {
      clearTimer(op.timer);op.timer=setTimer(()=>attempt(op),Math.max(0,Math.min(delay,op.deadline-now())));
    }
    function attempt(op) {
      if(!operations.has(op.id))return;
      if(now()>=op.deadline)return unknown(op);
      const context=host.getContext();
      if(context?.authContext!==op.authContext)return unknown(op,'unknown','登录身份已变化，操作结果未确认，请先核对');
      if(context?.agentEpoch&&context.agentEpoch!==op.epoch)return unknown(op,'stale_epoch','电脑已重启或连接身份改变，请先核对操作结果');
      if(!host.canTransmit()) {op.paused=true;arm(op,1000);return;}
      const reqId=op.attempt?host.uuid():op.handle;op.attempt++;op.paused=false;op.last=reqId;op.reqIds.add(reqId);transports.set(reqId,op);
      try{host.transmit({...JSON.parse(op.body),reqId});}catch{op.paused=true;}
      if(op.attempt>1)host.onProgress?.(op.id,'正在核对送达，安全重试中…');
      arm(op,Math.min(16000,op.wait*2**Math.min(5,op.attempt-1)));
    }
    function request(type,fields,callback,timeout=10000) {
      if(operations.size>=32){callback?.('待确认操作较多，请稍后再试',{ok:false,status:'busy'});return null;}
      const context=host.getContext();
      if(!context?.agentEpoch||!context.opWindow||!context.authContext){callback?.('可靠连接尚未就绪',{ok:false,status:'unknown'});return null;}
      const id=fields.opId||host.uuid(),handle=host.uuid();
      if(operations.has(id)){callback?.('操作编号重复，请先核对',{ok:false,status:'conflict'});return null;}
      const body=JSON.stringify({...fields,t:type,opId:id,agentEpoch:context.agentEpoch,opWindow:context.opWindow});
      const op={id,handle,body,epoch:context.agentEpoch,window:context.opWindow,authContext:context.authContext,callback,deadline:now()+Math.min(120000,Number(context.retryMs)||120000),wait:Math.max(1000,Math.min(10000,timeout)),reqIds:new Set([handle]),attempt:0,timer:null,paused:false};
      operations.set(id,op);transports.set(handle,op);attempt(op);return handle;
    }
    function receive(packet) {
      const op=transports.get(packet.reqId);if(!op)return false;
      if(packet.t!=='ack'||packet.opId!==op.id||packet.agentEpoch!==op.epoch||packet.opWindow!==op.window)return true;
      if(packet.status==='pending') {if(packet.reqId===op.last)arm(op,1000);return true;}
      if(packet.ok===true)finish(op,null,packet);
      else finish(op,packet.error||(['unknown','stale_epoch'].includes(packet.status)?'操作结果未确认，请先核对，勿重复执行':'电脑未完成操作'),packet);
      return true;
    }
    function changed() {
      for(const op of [...operations.values()]){
        const context=host.getContext();
        if(context?.authContext!==op.authContext)unknown(op,'unknown','登录身份已变化，操作结果未确认，请先核对');
        else if(context?.agentEpoch&&context.agentEpoch!==op.epoch)unknown(op,'stale_epoch','电脑已重启或连接身份改变，请先核对操作结果');
        else if(op.paused&&host.canTransmit()){clearTimer(op.timer);attempt(op);}
      }
    }
    function pause() {for(const op of operations.values())op.paused=true;}
    function reset(reason) {for(const op of [...operations.values()])unknown(op,'unknown',reason||'登录已变化，请先核对操作结果');}
    function cancel(id) {const op=transports.get(id)||operations.get(id);if(op)remove(op);}
    return {request,receive,changed,pause,reset,cancel,hasPending:()=>operations.size>0};
  }
  return {createReliableOperations};
});
