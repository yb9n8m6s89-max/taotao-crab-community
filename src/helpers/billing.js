'use strict';
// Main-process-only signing. Never log the returned headers or credentials.
const crypto = require('node:crypto');
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const hmac = (key, value) => crypto.createHmac('sha256', key).update(value).digest();
const encode = value => encodeURIComponent(String(value)).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
const queryString = query => Object.keys(query).sort().map(k=>encode(k)+'='+encode(query[k])).join('&');
const iso = now => new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
function requireCredentials(provider) {
  const c = provider?.balanceAuth;
  if (!c || !['accessKeyId','secretAccessKey'].every(k=>typeof c[k]==='string' && c[k].length>0 && c[k].length<=4096 && !/[\s\x00-\x1f\x7f]/.test(c[k]))) {
    throw new Error('请填写有效的余额查询密钥');
  }
  return c;
}

// ACS3 replaces the deprecated RPC V2 signature; the gateway supports direct migration.
// https://help.aliyun.com/en/sdk/product-overview/v3-request-structure-and-signature
function signAliyun({host,action,version,credentials,method='GET',query={},now=Date.now(),nonce=crypto.randomUUID()}) {
  const headers={host,'x-acs-action':action,'x-acs-version':version,'x-acs-date':iso(now),'x-acs-signature-nonce':nonce,'x-acs-content-sha256':hash('')};
  const names=Object.keys(headers).sort(), signed=names.join(';'), qs=queryString(query);
  const canonical=[method,'/',qs,names.map(n=>n+':'+headers[n].trim()+'\n').join(''),signed,hash('')].join('\n');
  const signature=hmac(credentials.secretAccessKey,'ACS3-HMAC-SHA256\n'+hash(canonical)).toString('hex');
  headers.Authorization=`ACS3-HMAC-SHA256 Credential=${credentials.accessKeyId},SignedHeaders=${signed},Signature=${signature}`;
  headers.Accept='application/json';
  return {url:`https://${host}/${qs?'?'+qs:''}`,init:{method,headers},canonical};
}

// https://docs.volcengine.com/docs/VideoLIVE/Signaturemethod?lang=en
// The official signature example uses this exact billing host and GET action.
function signVolcengine({credentials,now=Date.now()}) {
  const host='billing.volcengineapi.com', date=iso(now).replace(/[-:]/g,''), short=date.slice(0,8);
  const qs='Action=QueryBalanceAcct&Version=2022-01-01', signed='host;x-date';
  const canonical=['GET','/',qs,`host:${host}\nx-date:${date}\n`,signed,hash('')].join('\n');
  const scope=short+'/cn-beijing/billing/request';
  const key=hmac(hmac(hmac(hmac(credentials.secretAccessKey,short),'cn-beijing'),'billing'),'request');
  const signature=hmac(key,['HMAC-SHA256',date,scope,hash(canonical)].join('\n')).toString('hex');
  return {url:`https://${host}/?${qs}`,init:{method:'GET',headers:{Host:host,'X-Date':date,Accept:'application/json',Authorization:`HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`}},canonical};
}

// https://cloud.tencent.com/document/product/1547/72816
function signTencent({host,credentials,now=Date.now(),service='billing',action='DescribeAccountBalance',version='2018-07-09',body='{}'}) {
  const timestamp=String(Math.floor(now/1000)), date=iso(now).slice(0,10), type='application/json; charset=utf-8';
  const signed='content-type;host;x-tc-action';
  const canonical=['POST','/','',`content-type:${type}\nhost:${host}\nx-tc-action:${action.toLowerCase()}\n`,signed,hash(body)].join('\n');
  const scope=date+'/'+service+'/tc3_request';
  const key=hmac(hmac(hmac('TC3'+credentials.secretAccessKey,date),service),'tc3_request');
  const signature=hmac(key,['TC3-HMAC-SHA256',timestamp,scope,hash(canonical)].join('\n')).toString('hex');
  return {url:`https://${host}/`,init:{method:'POST',body,headers:{Host:host,'Content-Type':type,'X-TC-Action':action,'X-TC-Version':version,'X-TC-Timestamp':timestamp,Authorization:`TC3-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`}},canonical};
}

// Only these fixed official billing operations can be requested by the quota service.
// Alibaba: https://help.aliyun.com/en/user-center/developer-reference/api-bssopenapi-2017-12-14-endpoint
// Tencent: https://cloud.tencent.com/document/api/555/20253 and https://intl.cloud.tencent.com/zh/document/api/555/50284
function buildBillingRequest(adapter,provider,now=Date.now()) {
  const credentials=requireCredentials(provider);
  let result;
  if(adapter==='aliyun-cn' || adapter==='aliyun-intl') result=signAliyun({credentials,now,host:adapter==='aliyun-cn'?'business.aliyuncs.com':'business.ap-southeast-1.aliyuncs.com',action:'QueryAccountBalance',version:'2017-12-14'});
  else if(adapter==='volcengine-cn') result=signVolcengine({credentials,now});
  else if(adapter==='tencent-cn' || adapter==='tencent-intl') result=signTencent({credentials,now,host:adapter==='tencent-cn'?'billing.tencentcloudapi.com':'billing.intl.tencentcloudapi.com'});
  else throw new Error('不支持这种余额查询方式');
  return {url:result.url,init:result.init};
}
module.exports={buildBillingRequest,signAliyun,signVolcengine,signTencent};
