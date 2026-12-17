'use strict';

function createPhoneAgentManage({load,save,revision,agents,onWrite=()=>{}}){
  function prepare(params){
    if(!params||params.operation!=='disable'||typeof params.name!=='string')return null;
    const h=load(),name=params.name.trim().toLowerCase(),matches=Object.entries(agents).filter(([id,def])=>id.toLowerCase()===name||String(def.name||'').toLowerCase()===name);
    if(matches.length!==1)return null;const [id]=matches[0];if(!h.agents||!Object.hasOwn(h.agents,id)||typeof h.agents[id]?.enabled!=='boolean')return null;
    return {h,id,snapshot:{id,enabled:h.agents[id].enabled,revision:revision(h)}};
  }
  function snapshot(params){try{return prepare(params)?.snapshot||null;}catch{return null;}}
  async function execute(params,guard){
    if(typeof guard!=='function')throw Error('手机授权无效');guard();const prepared=prepare(params);if(!prepared)throw Error('没有找到唯一的助手');
    guard();if(prepared.h.agents[prepared.id].enabled){save({...prepared.h,agents:{...prepared.h.agents,[prepared.id]:{...prepared.h.agents[prepared.id],enabled:false}}});onWrite();}
    return {status:'ok',text:'助手已停用；已运行的任务不会自动中断。'};
  }
  return {snapshot,execute};
}
module.exports={createPhoneAgentManage};
