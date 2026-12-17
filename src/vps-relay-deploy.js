'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const {isIPv4}=require('node:net');
const {check,remote,target,fingerprint}=require('./vps-ssh');
const read=name=>fs.readFileSync(path.join(__dirname,'vps-'+name+'.py'),'utf8');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function bundle(dir){
 const manifest=JSON.parse(fs.readFileSync(path.join(dir,'bundle-manifest.json')));
 const files={};
 for(const [name,hash] of Object.entries(manifest.files)){
  check(/^(web|server)\//.test(name)&&!name.split('/').includes('..'),'中转包路径异常');
  const bytes=fs.readFileSync(path.join(dir,name));
  check(sha(bytes)===hash,'中转包校验失败');files[name]=bytes.toString('base64');
 }
 const bytes=zlib.gzipSync(JSON.stringify({manifest,files}));
 return {digest:sha(bytes),archive:bytes.toString('base64'),version:manifest.version};
}
function createRelay({connect=remote,scan=fingerprint,dir=path.join(__dirname,'../remote-bundle')}={}){
 let plan;
 return async(o)=>{
  if(o.action==='clear'){plan=null;return {};}
  const dest=target(o),port=Number(o.port||8443);
  check(Number.isInteger(port)&&port>0&&port<=65535&&![80,443].includes(port),'请使用 8443 或其他非保留端口');
  const domain=(o.domain||'').trim().toLowerCase();
  check(!domain||/^(?=.{3,253}$)(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(domain),'请检查中转域名');
  if(o.action==='fingerprint'){plan=null;return {hash:(await scan(o)).hash};}
  const id=JSON.stringify([dest,port,domain,o.confirmed]);
  const send=extra=>connect(o,read('inspect')+read('relay'),{action:o.action,port,domain,...extra});
  if(o.action==='inspect'){
   plan=null;
   const defaultDomain=!domain&&isIPv4(dest.host)?dest.host.replaceAll('.','-')+'.sslip.io':'';
   const r=await send({defaultDomain});
   check(r.node>=18,'需要预装 Node 18 或更高版本，已保留原环境');
   check(!r.conflict,'端口或 /tt/ 路径冲突，请更换端口或检查 Nginx 配置');
   const selected=domain||(r.existing?'':defaultDomain);
   check(r.existing||selected,'IPv6 新部署请填写指向此服务器的域名');
   plan={id,r,domain:selected};
   return {summary:(r.existing?'原地升级，留空保留网页密码':'全新部署，须设置网页密码 · '+selected)+' · Node '+r.node+' · '+r.port+' /tt/ → 127.0.0.1:'+r.backend+' · 已有站点 '+r.sites+' · 保护现有服务 '+(r.xray?'Xray ':'')+Object.entries(r.ports).map(([p,n])=>n+' '+p).join('、')};
  }
  check(o.action==='apply'&&plan?.id===id,'请先核对指纹并只读检查');
  const password=o.webPassword||'';
  check((plan.r.existing&&!password)||(password.trim().length>=8&&password.length<=128&&!/[\0\n\r]/.test(password)),'网页密码需要 8 至 128 位');
  const {r:before,domain:selected}=plan;plan=null;
  const r=await send({...bundle(dir),before,password,domain:selected});
  return {relay:true,url:r.url,token:r.token,summary:'中转服务已验证 · '+r.version+' · '+r.url};
 };
}
module.exports={createRelay,bundle};
