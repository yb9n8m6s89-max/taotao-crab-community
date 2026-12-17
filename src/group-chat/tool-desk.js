'use strict';
const {mcpConnection}=require('../mcp-probe');
const {randomUUID}=require('node:crypto');
const {isClaudeUrl}=require('../netguard-browser');
const banned=/^(?:ANTHROPIC_|CLAUDE_|CD_|ELECTRON_|NODE_OPTIONS|DYLD_|LD_PRELOAD)/i;
function sanitizedEnv(input){
  return Object.fromEntries(Object.entries(input||{}).filter(([name,value])=>!banned.test(name)&&typeof value==='string'));
}
function protect(s,config){
  let text=String(s||'');
  for(const value of Object.values({...config.headers,...config.env})){
    if(typeof value!=='string'||value.length<6)continue;
    const secret=value.replace(/^Bearer /i,'');if(secret)text=text.replaceAll(secret,'[已隐藏]');
  }
  return text.replace(/\b(?:sk-[\w-]{12,}|Bearer\s+[\w.-]{12,})/gi,'[已隐藏]');
}
function createToolDesk({resolve,approve,record=()=>{},connect=mcpConnection}){
  const live=new Map();
  function end(owner,id){
    const row=live.get(owner);if(!row||(id&&row.id!==id&&row.ticket!==id))return;
    live.delete(owner);row.stop();
  }
  function list(servers){return Object.keys(servers).filter(k=>/^[\w.-]{1,100}$/.test(k)&&(!servers[k].url||!isClaudeUrl(servers[k].url)));}
  async function action(owner,{groupId,op,server,id,tool,args={}}){
    if(op==='end'){if(live.get(owner)?.groupId===groupId)end(owner,id);return true;}
    let row;
    if(op==='start'){
      end(owner);
      const controller=new AbortController();
      row={id:randomUUID(),ticket:id,server,groupId,controller,stop:()=>controller.abort()};
      live.set(owner,row);
    }
    try{
    const {servers,env,cwd}=await resolve(groupId);
    if(op==='list')return list(servers);
    const entry=servers[server];
    if(!entry||!list(servers).includes(server))throw Error('插件未启用或不允许连接。');
    if(server==='builtin_browser' && (entry.type!=='builtin'||typeof entry.handleRpc!=='function'))throw Error('内置浏览器连接无效。');
    const config={...entry,env:sanitizedEnv(entry.env)};
    const fingerprint=JSON.stringify([config,cwd]);
    if(op==='start'){
      if(live.get(owner)!==row)throw Error('连接已取消');
      const ok=await approve(owner,'连接本机已配置的插件',server);
      if(!ok||owner.isDestroyed()||live.get(owner)!==row)throw Error('已取消连接');
      row.fingerprint=fingerprint;
      return new Promise((done,reject)=>{
        const close=()=>end(owner,row.id);
        owner.once('destroyed',close);
        const base=Object.fromEntries(['HOME','USER','PATH','TMPDIR','LANG','SHELL'].map(k=>[k,env[k]]));
        connect(config,{env:base,cwd,signal:row.controller.signal,timeoutMs:180000,allowLoopback:false},(catalog,call,signal)=>{
          if(live.get(owner)!==row||signal.aborted)throw Error();
          row.call=call;row.catalog=catalog;
          return new Promise(stop=>{
            row.stop=()=>{row.controller.abort();stop();};signal.addEventListener('abort',stop,{once:true});
            done({id:row.id,tools:[...catalog].map(([name,schema])=>({
              name,fields:Object.entries(schema.properties||{}).slice(0,40).map(([key,spec])=>({
                key,type:spec?.type||'string',required:Array.isArray(schema.required)&&schema.required.includes(key)
              }))
            }))});
          });
        }).then(result=>{if(!row.call)reject(Error('无法读取工具列表，检查插件与权限。'+(result?.code||'')));},()=>reject(Error('连接失败'))).finally(()=>{
          owner.removeListener('destroyed',close);close();
        });
      });
    }
    row=live.get(owner);
    if(op!=='call'||!row||row.id!==id||row.groupId!==groupId||row.server!==server||row.fingerprint!==fingerprint||!row.catalog?.has(tool))throw Error('工具连接已过期，请重新连接。');
    if(row.busy||!args||typeof args!=='object'||Array.isArray(args)||JSON.stringify(args).length>32000)throw Error('工具正忙或输入有误。');
    row.busy=true;
    try{
      if(!await approve(owner,'仅允许这一次操作？',server+' / '+tool+'\n'+protect(JSON.stringify(args),config).slice(0,750))||live.get(owner)!==row)throw Error('已取消');
      const result=await row.call(tool,args).catch(()=>{end(owner,id);throw Error('工具调用未完成，请重新连接。');});
      if(live.get(owner)!==row)throw Error('已停止');
      const blocks=Array.isArray(result.content)?result.content:[];
      const text=protect(blocks.filter(b=>b.type==='text').map(b=>b.text).join('\n')||JSON.stringify(result.structuredContent||{}),config).slice(0,32000);
      const image=blocks.find(b=>b.type==='image'&&/^image\/(png|jpeg|webp)$/.test(b.mimeType)&&typeof b.data==='string'&&b.data.length<5200000&&/^[a-zA-Z0-9+/=]+$/.test(b.data));
      record('工具',server);
      return {text,isError:!!result.isError,image:image?'data:'+image.mimeType+';base64,'+image.data:''};
    }finally{row.busy=false;}
    }catch(e){
      if(op==='start'&&row===live.get(owner))end(owner,row.id);
      throw e;
    }
  }
  return {action,dispose:()=>{for(const key of live.keys())end(key);}};
}
module.exports={createToolDesk,sanitizedEnv};
