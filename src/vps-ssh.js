'use strict';
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process'),crypto=require('node:crypto');
const {thirdPartyEnv}=require('./third-party-env');
function check(ok,msg){if(!ok)throw Error(msg);}
function target(o){
 const host=String(o.host||'').trim(),user=o.user||'root',port=Number(o.sshPort||22);
 check(require('node:net').isIP(host)&&!host.includes('%')&&/^[a-z_][a-z0-9_-]{0,31}$/i.test(user)&&Number.isInteger(port)&&port>0&&port<=65535,'请检查固定 IP、SSH 端口和用户名');
 return {host,user,port};
}
function run(file,args,env,input='',timeout=120000){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{env:thirdPartyEnv(env),stdio:['pipe','pipe','ignore'],timeout,killSignal:'SIGKILL'});
  const chunks=[];let size=0;
  const fail=()=>reject(Error('SSH 或远端操作失败，请检查指纹、凭据、sudo 和服务状态'));
  child.once('error',fail);child.stdout.on('data',b=>{size+=b.length;if(size>1024*1024)child.kill();else chunks.push(b);});
  child.once('close',code=>code===0&&size<=1024*1024?resolve(Buffer.concat(chunks).toString()):fail());
  child.stdin.on('error',()=>{});child.stdin.end(input);
 });
}
const base={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LC_ALL:'C'};
async function fingerprint(o,exec=run){
 const {host,port}=target(o);
 const out=await exec('/usr/bin/ssh-keyscan',['-T','6','-p',String(port),'-t','ed25519,ecdsa,rsa',host],base,'',24000);
 const keys=out.split('\n').map(s=>s.split(/\s+/)).filter(k=>/^(ssh-ed25519|ecdsa-sha2-nistp256|ssh-rsa)$/.test(k[1])&&/^[\w+/]+=*$/.test(k[2]));
 const key=keys.find(x=>x[1]==='ssh-ed25519')||keys[0];
 check(key,'未获得 SSH 主机公钥');
 return {line:(port===22?host:'['+host+']:'+port)+' '+key[1]+' '+key[2],hash:'SHA256:'+crypto.createHash('sha256').update(Buffer.from(key[2],'base64')).digest('base64').replace(/=+$/,'')};
}
async function remote(o,script,payload={},exec=run){
 const {host,user,port}=target(o),key=await fingerprint(o,exec);
 check(o.confirmed===key.hash,'主机指纹尚未确认或已改变，请重新核对');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-ssh-'));
 let agent;
 try{
  const known=path.join(dir,'known'),env={...base,HOME:dir,DISPLAY:':0',SSH_ASKPASS_REQUIRE:'force'};
  fs.writeFileSync(known,key.line+'\n',{mode:0o600});
  const argv=['-F','/dev/null','-T','-p',String(port),'-o','StrictHostKeyChecking=yes','-o','UserKnownHostsFile='+known,'-o','GlobalKnownHostsFile=/dev/null','-o','UpdateHostKeys=no','-o','ConnectTimeout=10','-o','NumberOfPasswordPrompts=1','-o','ForwardAgent=no','-o','IdentityFile=none'];
  if(o.key){
   env.SSH_AUTH_SOCK=path.join(dir,'agent');
   agent=spawn('/usr/bin/ssh-agent',['-D','-a',env.SSH_AUTH_SOCK],{env:thirdPartyEnv(base),stdio:'ignore'});
   for(let i=0;i<60&&!fs.existsSync(env.SSH_AUTH_SOCK);i++)await new Promise(r=>setTimeout(r,25));
   await exec('/usr/bin/ssh-add',['-'],{...env,SSH_ASKPASS_REQUIRE:'never'},o.key.trim()+'\n',8000);
   argv.push('-o','BatchMode=yes');
  }else{
   check(o.password&&!/[\0\r\n]/.test(o.password),'请输入 SSH 密码或私钥');
   env.SSH_ASKPASS=path.join(dir,'prompt');
   fs.writeFileSync(env.SSH_ASKPASS,'#!/bin/sh\nprintf "%s\\n" "$ASK_SECRET"\n',{mode:0o700});
   env.ASK_SECRET=o.password;
   argv.push('-o','PreferredAuthentications=password,keyboard-interactive');
  }
  const cmd=(user==='root'?'':'sudo -n ')+`python3 -I -c 'import json,sys; d=json.load(sys.stdin); exec(d.pop("program"))'`;
  const response=await exec('/usr/bin/ssh',[...argv,user+'@'+host,cmd],env,JSON.stringify({...payload,program:script}),240000);
  let result;try{result=JSON.parse(response);}catch{throw Error('远端响应格式错误');}
  check(result.ok===true,'远端未完成，请检查系统、权限和端口');return result;
 }finally{agent?.kill();fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={remote,fingerprint,target,check,run};
