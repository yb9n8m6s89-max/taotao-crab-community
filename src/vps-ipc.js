'use strict';
function createVps(){
 let deploy;
 let address={};
 return async input=>{
  try{
   if(input.action==='defaults')return address;
   if(input.relay){
    if(!deploy)deploy=require('./vps-relay-deploy').createRelay();
    const r=await deploy(input);
    if(r?.summary)address={host:input.host,user:input.user,sshPort:input.sshPort};
    return r;
   }
   if(input.action==='clear')return {};
   return {error:'开源版不内置代理服务端创建，请导入自有代理配置'};
  }catch(e){return {error:/^[\u4e00-\u9fff]|^SSH /.test(e.message)?e.message:'操作未完成，请检查系统和连接'};}
 };
}
module.exports={createVps};
