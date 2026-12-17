'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {normalizeWebChats}=require('../web-chats');

function createPhoneWebManage({list,save}){
  function prepare(params){
    if(!params||!['add','up','down'].includes(params.operation)||typeof params.name!=='string')return null;
    const sites=list();if(!Array.isArray(sites)||sites.length>64)return null;
    const name=params.name.trim(),hits=sites.filter(site=>site?.id===name||site?.name===name);
    const digest=createHash('sha256').update(JSON.stringify(sites)).digest('hex');
    if(params.operation==='add'){
      if(hits.length||sites.length>=64)return null;
      let added;try{[added]=normalizeWebChats([{id:'custom-'+randomUUID(),name:params.name,url:params.url,region:'cn'}]);}catch{return null;}
      return {snapshot:{digest,operation:'add',name:added.name,url:added.url},next:[...sites,added]};
    }
    if(hits.length!==1)return null;
    const target=hits[0],same=sites.filter(site=>site.region===target.region),other=same[same.indexOf(target)+(params.operation==='up'?-1:1)];if(!other)return null;
    const next=sites.slice(),at=sites.indexOf(target),otherAt=sites.indexOf(other);[next[at],next[otherAt]]=[next[otherAt],next[at]];
    return {snapshot:{digest,target:target.id,neighbour:other.id,operation:params.operation},next};
  }
  function snapshot(params){try{return prepare(params)?.snapshot||null;}catch{return null;}}
  async function execute(params,guard){
    if(typeof guard!=='function')throw Error('手机授权无效');guard();const value=prepare(params);if(!value)throw Error('网页导航无法排序');
    guard();await save(value.next);return {status:'ok',text:'网页导航已更新，登录状态保留'};
  }
  return {snapshot,execute};
}
module.exports={createPhoneWebManage};
