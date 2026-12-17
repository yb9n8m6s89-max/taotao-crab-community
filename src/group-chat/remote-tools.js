'use strict';
const {EventEmitter}=require('node:events');
const {createToolDesk}=require('./tool-desk');

// The local user approves the exact request, then the original relay socket
// has to acknowledge it. No desktop WebContents or plugin config crosses RPC.
function createRemoteTools({resolve,record,connect,resize}){
 const owners=new Map();
 const key=({from,source})=>JSON.stringify([from,source]);
 function drop(owner){
  if(!owner||owners.get(owner.key)!==owner)return;
  clearTimeout(owner.timer);owners.delete(owner.key);owner.emit('destroyed');
 }
 const desk=createToolDesk({resolve,record,connect,approve:async owner=>{
   const check=owner.grant;
   owner.grant=null;
   if(!check||owner.isDestroyed())return false;
   check();
   return true;
 }});
 function disconnect(peer){drop(owners.get(key(peer)));}
 function reset(){for(const owner of owners.values())drop(owner);desk.dispose();}
 async function handle(peer,request,checkApproved){
  const id=key(peer);
  let owner=owners.get(id);
  if(request.op==='list')return desk.action(null,request);
  if(request.op==='end'){
   if(owner?.group===request.groupId && (owner?.session===request.id||owner?.ticket===request.id))drop(owner);
   return true;
  }
  if(!['start','call'].includes(request.op)||typeof checkApproved!=='function')throw Error('操作未授权');
  checkApproved();
  if(request.op==='start'){
    drop(owner);
    if(owners.size>=16)throw Error('工具连接已满，请稍后再试');
    owner=Object.assign(new EventEmitter(),{key:id,group:request.groupId,ticket:request.id,isDestroyed:()=>owners.get(id)!==owner});
    owners.set(id,owner);
    owner.timer=setTimeout(()=>drop(owner),180000);owner.timer.unref?.();
  }else if(!owner||owner.session!==request.id||owner.group!==request.groupId||owner.busy)throw Error('请重新连接工具');
  owner.grant=checkApproved;owner.busy=true;
  try{
   const result=await desk.action(owner,request);
   if(owner.isDestroyed())throw Error('连接失效');
   if(request.op==='start')owner.session=result.id;
   if(result.image?.length>500000){
     result.image=resize?.(result.image);
     if(!result.image)result.text=[result.text,'截图过大已省略，请在电脑端查看'].filter(Boolean).join('\n');
   }
   if(JSON.stringify(result).length>850000)throw Error('结果过大，请在电脑上查看');
   return result;
  }catch{
   drop(owner);
   throw Error('工具操作未完成，请在电脑上核对并重新连接');
  }finally{owner.busy=false;owner.grant=null;}
 }
 return {handle,disconnect,reset};
}
module.exports={createRemoteTools};
