'use strict';
function openCrabRelayOnlyError(dialog){const p=document.createElement('p');p.textContent='开源版仅支持部署自托管中转服务，请直接导入自有代理配置。';dialog.append(p);}
window.openCrabVps=function({invoke,relay=false,selected,defaults={}}){
 if(!relay){const d=document.createElement('dialog');openCrabRelayOnlyError(d);const b=document.createElement('button');b.textContent='关闭';b.onclick=()=>d.close();d.append(b);document.body.append(d);d.onclose=()=>d.remove();d.showModal();return;}
 const dialog=document.createElement('dialog');dialog.className='vps-panel';document.body.append(dialog);
 function add(tag,text,parent=dialog){const el=document.createElement(tag);el.textContent=text;parent.append(el);return el;}
 add('h2','部署 / 升级 VPS 中转');
 const fields={};
 for(const [key,label,value] of [['host','服务器 IP',''],['sshPort','SSH 端口','22'],['user','用户名','root'],['port',relay?'中转外部端口':'代理端口',relay?'8443':'443'],['password','SSH 密码',''],['key','或粘贴 SSH 私钥','']]){
  const line=add('label',label),field=fields[key]=add(key==='key'?'textarea':'input','',line);
  field.value=defaults[key]||value;field.autocomplete='off';field.spellcheck=false;
  if(key==='password')field.type='password';
 }
 if(relay){
  const domain=fields.domain=add('input','',add('label','中转域名'));domain.placeholder='IPv4 留空生成 sslip.io 域名，升级自动识别';
  const pwd=fields.webPassword=add('input','',add('label','中转网页登录密码'));pwd.type='password';pwd.autocomplete='new-password';
  button('显示 / 隐藏',()=>{pwd.type=pwd.type==='password'?'text':'password';},dialog);
  button('随机生成强密码',()=>{pwd.value=Array.from(crypto.getRandomValues(new Uint8Array(16)),b=>'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b%64]).join('');},dialog);
 }
 const controls=add('div',''),status=add('p','先与云控制台核对主机指纹。'),output=add('div','');
 status.setAttribute('role','status');
 function button(label,fn,parent=controls){const b=add('button',label,parent);b.type='button';b.onclick=fn;return b;}
 let confirmed='',busy=false;
 const values=()=>Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]));
 async function step(action){
  if(busy)return;
  busy=true;status.textContent='正在检查，请稍候…';
  const args={...values(),confirmed,action,relay};
  if(action==='fingerprint'){delete args.password;delete args.key;}
  if(action!=='apply')delete args.webPassword;
  dialog.querySelectorAll('input,textarea,button').forEach(el=>el.disabled=true);
  let next='fingerprint';
  try{
   const r=await invoke(args);
   if(r.error){status.textContent=r.error;return;}
   if(r.hash){confirmed=r.hash;status.textContent='请核对主机公钥指纹 '+confirmed;next='inspect';return;}
   status.textContent=r.summary;
   if(action==='inspect'){next='apply';return;}
   if(r.link){
    for(const [label,key] of [['复制小火箭 JSON','json'],['复制分享链接','link']]){
     const field=add('textarea','',output);field.readOnly=true;field.value=r[key];
     button(label,()=>navigator.clipboard.writeText(field.value),output);
    }
    button('保存 JSON（包含凭据）',()=>invoke({action:'save'}),output);
    const canvas=add('canvas','',output),n=r.qr.length;
    canvas.width=canvas.height=4*(n+8);
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#000';
    r.qr.forEach((row,y)=>row.forEach((dot,x)=>{if(dot)ctx.fillRect((x+4)*4,(y+4)*4,4,4);}));
    if(r.verified)selected?.(r);
   }
   if(r.relay){
    if(fields.webPassword.value)button('复制网页密码',()=>navigator.clipboard.writeText(args.webPassword),output);
    button('填入远程控制',()=>{selected?.(r);dialog.close();},output);
   }
   next='done';
  }catch{status.textContent='操作未完成，请检查连接。';}
  finally{
   delete args.password;delete args.key;
   busy=false;dialog.querySelectorAll('input,textarea,button').forEach(el=>el.disabled=false);
   run.hidden=next==='done';run.textContent=labels[next];run.onclick=()=>step(next);
   if(next==='done'){fields.password.value=fields.key.value='';for(const el of Object.values(fields))el.disabled=true;}
  }
 }
 if(!relay)button('复查本次已选节点',async()=>{
  const selected=await invoke({action:'selected'});
  status.textContent=selected.host?selected.host+' · '+selected.port+(selected.verified?' · 已验证':' · 连接未通过'):'本次尚未选择节点';
 });
 const labels={fingerprint:'读取指纹',inspect:'确认指纹并只读检查',apply:relay?'确认部署或升级':'确认创建代理'};
 const run=button(labels.fingerprint,()=>step('fingerprint'));
 dialog.oninput=e=>{if(e.target===fields.webPassword)return;reset();};
 const reset=()=>{confirmed='';run.textContent=labels.fingerprint;run.onclick=()=>step('fingerprint');};
 button('关闭',()=>dialog.close());dialog.oncancel=e=>{if(busy)e.preventDefault();};
 dialog.onclose=()=>{for(const field of Object.values(fields))field.value='';dialog.remove();invoke({action:'clear',relay}).catch(()=>{});};
 dialog.showModal();
};
