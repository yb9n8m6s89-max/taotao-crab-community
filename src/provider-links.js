'use strict';
function httpsLink(value) {
  if(typeof value!=='string' || value.length>2048 || /[\x00-\x20\x7f]/.test(value))return null;
  try{const u=new URL(value);return u.protocol==='https:' && !u.username && !u.password?u.href:null;}catch{return null;}
}
function allowedProviderLink(value,presets,providers=[]) {
  const target=httpsLink(value);if(!target)return false;
  let decoded;
  try{decoded=decodeURIComponent(target);}catch{return false;}
  const secrets=providers.flatMap(p=>[p.apiKey,p.quotaApiKey,p.balanceAuth?.accessKeyId,p.balanceAuth?.secretAccessKey]).filter(s=>typeof s==='string' && s.length);
  if(secrets.some(s=>target.includes(s) || decoded.includes(s)))return false;
  const links=presets.flatMap(p=>[p.consoleUrl,...(p.navigationLinks||[]).map(l=>l.url)]);
  links.push(...providers.map(p=>p.consoleUrl));
  return links.some(link=>httpsLink(link)===target);
}
module.exports={allowedProviderLink};
