/* Fixed renderer operations for the main-process action registry. No model,
   channel name, script or selector is evaluated here. */
(function(root){
  'use strict';
  const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const forbidden=new Set(['__proto__','prototype','constructor']);
  const fail=code=>Object.assign(new Error(code),{code});
  function copy(value){
    let nodes=0;
    function visit(v,depth){
      if(++nodes>2048||depth>7)throw fail('APP_ACTION_INVALID');
      if(v===null||typeof v==='boolean')return v;
      if(typeof v==='number'&&Number.isFinite(v))return v;
      if(typeof v==='string'&&v.length<=32768&&!v.includes('\0'))return v;
      if(Array.isArray(v)){if(v.length>256)throw fail('APP_ACTION_INVALID');return v.map(x=>visit(x,depth+1));}
      if(v&&typeof v==='object'&&[Object.prototype,null].includes(Object.getPrototypeOf(v))){
        const keys=Object.keys(v).sort();if(keys.length>256)throw fail('APP_ACTION_INVALID');
        const out={};for(const key of keys){if(forbidden.has(key)||key.length>128)throw fail('APP_ACTION_INVALID');out[key]=visit(v[key],depth+1);}return out;
      }
      throw fail('APP_ACTION_INVALID');
    }
    const result=visit(value,0);if(new TextEncoder().encode(JSON.stringify(result)).byteLength>96*1024)throw fail('APP_ACTION_INVALID');return result;
  }
  function create({actions,handlers,invoke,subscribe,reply,getContext=()=>({}),publish=async()=>{},maxRequests=256,now=Date.now}={}){
    if(!Array.isArray(actions)||!actions.length||actions.some(x=>typeof x!=='string'||!x||x.length>100)||!handlers||
      [invoke,subscribe,reply,getContext,publish,now].some(x=>typeof x!=='function')||!Number.isSafeInteger(maxRequests)||maxRequests<1||maxRequests>1024)throw fail('APP_ACTION_INVALID');
    const allowed=new Set(actions),requests=new Map();let disposed=false,revision=0,lastContext='',queuedContext='',publication=Promise.resolve();
    const post=async value=>{if(!disposed)try{await reply(value);}catch{/* Main owns acknowledgement timeout; never retry an operation. */}};
    async function accept(input){
      if(disposed)return;
      const requestId=input?.requestId;if(typeof requestId!=='string'||!UUID.test(requestId))return;
      let actionId,args,meta,signature;
      try{
        actionId=input.actionId;if(!allowed.has(actionId)||!Object.hasOwn(handlers,actionId)||typeof handlers[actionId]!=='function')throw fail('APP_ACTION_INVALID');
        args=copy(input.args??{});meta=copy(input.meta??{});signature=JSON.stringify([actionId,args,meta]);
      }catch{return post({requestId,...(typeof actionId==='string'&&allowed.has(actionId)?{actionId}:{}),error:'APP_ACTION_INVALID'});}
      const previous=requests.get(requestId);
      if(previous){
        if(previous.signature!==signature)return post({requestId,error:'APP_ACTION_INVALID'});
        if(previous.receipt)return post(previous.receipt);
        return; // The first delivery already owns the pending operation.
      }
      const time=now();for(const [id,entry] of requests)if(entry.receipt&&time-entry.finishedAt>300000)requests.delete(id);
      if(requests.size>=maxRequests)return post({requestId,error:'APP_ACTION_LIMIT'});
      const entry={signature,receipt:null,finishedAt:0};requests.set(requestId,entry);
      let receipt;
      try{const value=await handlers[actionId](args,meta);receipt={requestId,actionId,result:copy(value===undefined?{ok:true}:value)};}
      catch{receipt={requestId,actionId,error:'APP_ACTION_FAILED'};}
      if(disposed)return;
      entry.receipt=receipt;entry.finishedAt=now();await post(receipt);
    }
    const off=subscribe(input=>{accept(input).catch(()=>{});});
    function refresh({force=false}={}){
      if(disposed)return Promise.reject(fail('APP_ACTION_CLOSED'));
      let context,signature;try{context=copy(getContext());signature=JSON.stringify(context);}catch(error){return Promise.reject(error);}
      if(signature===queuedContext||!force&&signature===lastContext)return publication;
      queuedContext=signature;
      const next=++revision;
      const job=publication.catch(()=>{}).then(async()=>{if(disposed)return;await publish({revision:next,context});if(next===revision){lastContext=signature;queuedContext='';}});
      publication=job.catch(error=>{if(next===revision)queuedContext='';throw error;});return publication;
    }
    async function run(actionId,args={}){
      if(disposed)throw fail('APP_ACTION_CLOSED');
      if(!allowed.has(actionId))throw fail('APP_ACTION_INVALID');
      const parameters=copy(args);await refresh();if(disposed)throw fail('APP_ACTION_CLOSED');
      return invoke({actionId,args:parameters});
    }
    function dispose(){if(disposed)return;disposed=true;requests.clear();if(typeof off==='function')off();}
    return {run,refresh,dispose};
  }
  root.AppActionsRenderer={create};
})(window);
