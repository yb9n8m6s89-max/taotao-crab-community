'use strict';
// 动作上下文：renderer 发布的快照经此严校验后按 owner/epoch 缓存。
// 正文、工具参数、密钥不进 context；校验失败整份拒绝（fail closed），不部分采纳。
// 主进程执行/复核永远以 sessions/config 真状态为准，不信任这里的 permissionMode。

const CONTEXT_TTL=30000,MAX_OWNERS=8,MAX_CONVERSATIONS=50,MAX_MODELS=100,MAX_WORKSPACES=50,MAX_PERMISSIONS=50;
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value)&&[null,Object.prototype].includes(Object.getPrototypeOf(value));
// 引用校验：返回真实字符串或 null（不是布尔）。
const ref=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(value)?value:null;
// 模型引用：允许空字符串（CLI 默认）与 ext:provider/model 这类带 / 的真实格式。
const modelRef=value=>typeof value==='string'&&(value===''||/^[A-Za-z0-9][A-Za-z0-9._:/@+\[\]~-]{0,199}$/.test(value))?value:null;
const label=value=>{if(typeof value!=='string'||!value.trim()||value.length>200||/[\r\n\0]/.test(value))return null;return value;};
const cwdValue=value=>{if(typeof value!=='string'||value.length>4096||value.includes('\0')||!value.startsWith('/'))return null;return value;};
const permission=value=>typeof value==='string'&&['default','acceptEdits','plan','bypassPermissions'].includes(value)?value:null;
// plan/auto/dontAsk 都是真实 UI 权限模式，context 里要能表达。
const permissionLoose=value=>typeof value==='string'&&['plan','default','acceptEdits','auto','dontAsk','bypassPermissions'].includes(value)?value:null;

// 单条对话：ref 必填（可指尚未启动的新对话，如 new:1）；正文类字段一律不收。
function conversation(value){
  if(!plain(value))return null;
  const r=ref(value.ref);
  if(!r)return null;
  const out={ref:r,
    ...(ref(value.sessionId)?{sessionId:value.sessionId}:{}),
    ...(r.startsWith('new:')?{isNew:true}:{isNew:false})};
  const title=label(value.title);if(title)out.title=title;
  const cwd=cwdValue(value.cwd);if(cwd)out.cwd=cwd;
  const model=modelRef(value.modelRef);if(model)out.modelRef=model;
  const mode=permissionLoose(value.permissionMode);if(mode)out.permissionMode=mode;
  out.running=value.running===true;
  if(Number.isSafeInteger(value.updatedAt))out.updatedAt=value.updatedAt;
  // 消息元数据（仅 UUID，最多 50 条，供回退动作定位；绝不收正文）。
  if(value.messageIds!==undefined){
    if(!Array.isArray(value.messageIds)||value.messageIds.length>50)return null;
    out.messageIds=value.messageIds.map(id=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)?id.toLowerCase():null);
    if(out.messageIds.some(id=>id===null))return null;
  }
  return out;
}

function validateContext(value){
  if(!plain(value))return null;
  const out={};
  const cwd=cwdValue(value.cwd);if(cwd)out.cwd=cwd;
  if(value.activeConversation!==undefined&&value.activeConversation!==null){
    const active=conversation(value.activeConversation);
    if(!active)return null;
    out.activeConversation=active;
  }
  if(value.conversations!==undefined){
    if(!Array.isArray(value.conversations)||value.conversations.length>MAX_CONVERSATIONS)return null;
    const seen=new Set(),items=[];
    for(const raw of value.conversations){
      const item=conversation(raw);if(!item)return null;
      if(seen.has(item.ref))return null;seen.add(item.ref);
      items.push(item);
    }
    out.conversations=items;
  }
  if(value.models!==undefined){
    if(!Array.isArray(value.models)||value.models.length>MAX_MODELS)return null;
    const seen=new Set(),items=[];
    for(const raw of value.models){
      if(!plain(raw))return null;
      const id=modelRef(raw.id),name=label(raw.name);
      if(id===null||!name||seen.has(id))return null;seen.add(id);
      items.push({id,name});
    }
    out.models=items;
  }
  if(value.workspaces!==undefined){
    if(!Array.isArray(value.workspaces)||value.workspaces.length>MAX_WORKSPACES)return null;
    const seen=new Set(),items=[];
    for(const raw of value.workspaces){
      if(!plain(raw))return null;
      const p=cwdValue(raw.path),name=label(raw.name);
      if(!p||!name||seen.has(p))return null;seen.add(p);
      items.push({path:p,name});
    }
    out.workspaces=items;
  }
  if(value.permissions!==undefined){
    if(!Array.isArray(value.permissions)||value.permissions.length>MAX_PERMISSIONS)return null;
    const seen=new Set(),items=[];
    for(const raw of value.permissions){
      if(!plain(raw))return null;
      const id=ref(raw.ref),convRef=ref(raw.convRef),tool=label(raw.toolName);
      if(!id||!convRef||seen.has(id))return null;seen.add(id);
      // toolName 是固定工具名（如 Bash/Write），只留有界短语。
      items.push({ref:id,convRef,toolName:tool?[...tool].slice(0,40).join(''):''});
    }
    out.permissions=items;
  }
  return out;
}

function createContextStore({now=Date.now}={}){
  const cache=new Map(); // owner -> {epoch,revision,context,until}
  function publish(owner,epoch,snapshot){
    if(typeof owner!=='string'||!Number.isSafeInteger(epoch))return false;
    const revision=snapshot&&snapshot.revision;
    if(!Number.isSafeInteger(revision)||revision<0||revision>Number.MAX_SAFE_INTEGER)return false;
    const context=validateContext(snapshot&&snapshot.context);
    if(context===null)return false;
    const previous=cache.get(owner);
    // 旧快照（或同 epoch 的旧/相同 revision）不得覆盖新状态；Root 心跳按
    // 递增 revision 续 TTL。
    if(previous&&previous.epoch===epoch&&revision<=previous.revision)return false;
    // 有界：同一 renderer 反复发小快照，Map 只按 owner 计。
    if(!cache.has(owner)&&cache.size>=MAX_OWNERS)cache.delete(cache.keys().next().value);
    cache.set(owner,{epoch,revision,context,until:now()+CONTEXT_TTL});
    return true;
  }
  function get(owner,epoch){
    const entry=cache.get(owner);
    if(!entry||entry.epoch!==epoch||now()>=entry.until)return null;
    return entry;
  }
  function closeOwner(owner){cache.delete(owner);}
  function dispose(){cache.clear();}
  return {publish,get,closeOwner,dispose,validateContext,CONTEXT_TTL};
}
module.exports={createContextStore,validateContext};
