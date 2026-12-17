'use strict';
const validId=id=>typeof id==='string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(id);
function providerIdFromModel(ref) {
  if(typeof ref!=='string' || !ref.startsWith('ext:'))return null;
  const slash=ref.indexOf('/',4), id=ref.slice(4,slash);
  return slash>4 && ref.length>slash+1 && validId(id)?id:null;
}

// A second explicit projection at the IPC/remote boundary. Never spread a provider,
// HTTP response, request header or arbitrary renderer quota object onto the wire.
function publicQuota(value,provider={}) {
  const v=value && typeof value==='object'?value:{};
  const secrets=[provider.apiKey,provider.quotaApiKey,provider.balanceAuth?.accessKeyId,provider.balanceAuth?.secretAccessKey].filter(s=>typeof s==='string' && s.length);
  const text=(s,max=200)=>{
    let out=typeof s==='string'?s:'';
    for(const secret of secrets)out=out.split(secret).join('[已隐藏]');
    return out.replace(/[\x00-\x1f\x7f]/g,' ').slice(0,max);
  };
  const amount=b=>b && typeof b.amount==='number' && Number.isFinite(b.amount)?{amount:b.amount,currency:typeof b.currency==='string' && /^[A-Z]{3}$/.test(b.currency)?b.currency:null,...(b.label?{label:text(b.label,120)}:{})}:null;
  const windows=Array.isArray(v.windows)?v.windows.slice(0,32).filter(w=>w && typeof w.usedPct==='number' && Number.isFinite(w.usedPct) && w.usedPct>=0).map(w=>({label:text(w.label,120),usedPct:w.usedPct,resetsAt:typeof w.resetsAt==='number' && Number.isFinite(w.resetsAt) && w.resetsAt>0?w.resetsAt:null})):[];
  let consoleUrl='';
  try{const u=new URL(v.consoleUrl),decoded=decodeURIComponent(u.href);if(u.protocol==='https:' && !u.username && !u.password && !secrets.some(s=>u.href.includes(s)||decoded.includes(s)))consoleUrl=u.href.slice(0,2048);}catch{}
  const result={providerId:text(provider.id||v.providerId,128),providerName:text(v.providerName||provider.name,100),region:['cn','intl','global'].includes(v.region)?v.region:'global',title:text(v.title,160),kind:['window','balance','unsupported'].includes(v.kind)?v.kind:'unsupported',windows,balance:amount(v.balance),consoleUrl,updatedAt:typeof v.updatedAt==='number' && Number.isFinite(v.updatedAt)?v.updatedAt:0,error:v.error?text(v.error,400):null};
  if(Array.isArray(v.balances))result.balances=v.balances.slice(0,12).map(amount).filter(Boolean);
  if(v.notice)result.notice=text(v.notice,600);
  if((result.kind==='balance' && !result.balance) || (result.kind==='window' && !windows.length))result.error=result.error||'额度响应格式无效';
  return result;
}

function createProviderQuotaBridge({getProviders,service,onUpdate=()=>{}}) {
  const find=id=>validId(id)?getProviders().find(p=>p.id===id && p.enabled!==false):null;
  async function get(id) {
    let provider;
    try{
      provider=find(id);
      if(!provider)return publicQuota({error:'模型服务不存在或已停用'},{id:validId(id)?id:''});
      const version=JSON.stringify(provider), value=await service.get(provider);
      if(JSON.stringify(find(id))!==version)return publicQuota({error:'服务配置已更新，请重新查询额度'},provider);
      const result=publicQuota(value,provider);
      onUpdate();
      return result;
    }catch{return publicQuota({error:'额度查询失败，请稍后重试'},provider);}
  }
  function snapshot(state) {
    const providerQuotas=Object.create(null), ids=new Set([providerIdFromModel(state.options?.current?.model),...(state.convs||[]).map(c=>providerIdFromModel(c.modelRef))]);
    for(const id of [...ids].filter(Boolean).slice(0,30)) {
      const p=find(id);if(!p)continue;
      const cached=service.peek(p);
      if(cached)providerQuotas[id]=publicQuota(cached,p);
    }
    return {...state,providerQuotas};
  }
  return {get,snapshot};
}
module.exports={providerIdFromModel,publicQuota,createProviderQuotaBridge};
