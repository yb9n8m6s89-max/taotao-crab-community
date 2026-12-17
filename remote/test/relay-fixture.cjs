'use strict';
// Synthetic loopback fixture. All credentials and files are created inside an explicit TMPDIR.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const net=require('node:net'),http=require('node:http'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const WebSocket=require('../server/node_modules/ws');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
function inbox(ws){
 const messages=[],waiting=[];
 ws.on('message',(data,binary)=>{
  const value=binary?{binary:true,data}:JSON.parse(data.toString());
  const index=waiting.findIndex(item=>item.match(value));
  if(index>=0){const item=waiting.splice(index,1)[0];clearTimeout(item.timer);item.resolve(value);}
  else {messages.push(value);if(messages.length>100)messages.shift();}
 });
 const next=(match=()=>true,timeout=3000)=>new Promise((resolve,reject)=>{
  const index=messages.findIndex(match);if(index>=0)return resolve(messages.splice(index,1)[0]);
  const item={match,resolve};item.timer=setTimeout(()=>{waiting.splice(waiting.indexOf(item),1);reject(Error('Timed out waiting for fixture message'));},timeout);waiting.push(item);
 });
 return {ws,next,messages,send:value=>ws.send(JSON.stringify(value))};
}
async function fixture(t,{probe=false}={}){
 assert.ok(process.env.TMPDIR && path.isAbsolute(process.env.TMPDIR),'set an isolated TMPDIR before tests');
 const root=fs.realpathSync(os.tmpdir()),dir=fs.mkdtempSync(path.join(root,'relay-v2-'));
 const token=crypto.randomBytes(32).toString('base64url'),cookies=Array.from({length:6},()=>crypto.randomBytes(32).toString('base64url'));
 fs.writeFileSync(path.join(dir,'config.json'),JSON.stringify({agentTokenHash:sha(token)}),{mode:0o600});
 fs.writeFileSync(path.join(dir,'sessions.json'),JSON.stringify(Object.fromEntries(cookies.map(c=>[sha(c),Date.now()]))),{mode:0o600});
 const port=await new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});
 const clients=[],metrics=[];let child,logs='';
 const ctx={dir,port,cookies,token,metrics,sha,origin:'http://127.0.0.1:'+port};
 ctx.stop=async()=>{
  clients.splice(0).forEach(ws=>ws.terminate());if(!child || child.exitCode!==null)return;
  const stopped=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),2500);await stopped;clearTimeout(timer);
 };
 ctx.start=async()=>{
  child=spawn(process.execPath,[...(probe?['--require',path.join(__dirname,'relay-budget-probe.cjs')]:[]),path.join(__dirname,'../server/server.js')],{
   cwd:path.join(__dirname,'../server'),env:{...process.env,TT_DATA_DIR:dir,TT_PORT:String(port),TT_HOST:'127.0.0.1',TT_ALLOWED_ORIGINS:ctx.origin,TT_WEB_DIR:path.join(__dirname,'../web')},stdio:['ignore','pipe','pipe',...(probe?['ipc']:[])]});
  ctx.child=child;child.stdout.on('data',chunk=>{logs=(logs+chunk).slice(-4000);});child.stderr.on('data',chunk=>{logs=(logs+chunk).slice(-4000);});
  if(probe)child.on('message',m=>{metrics.push(m);if(metrics.length>10000)metrics.shift();});
  for(let i=0;i<150;i++){
   if(child.exitCode!==null)throw Error('Fixture relay exited: '+logs);
   const ready=await new Promise(resolve=>{const req=http.get(ctx.origin+'/tt/healthz',res=>{res.resume();resolve(res.statusCode===200);});req.on('error',()=>resolve(false));});
   if(ready)return;await sleep(20);
  }throw Error('Fixture relay failed to start');
 };
 ctx.connect=async(role='phone',{v2=false,cookie=0,collect=true}={})=>{
  const opts=role==='agent'?{headers:{Authorization:'Bearer '+token}}:{headers:{Cookie:'tt_session='+cookies[cookie],Origin:ctx.origin}};
  const ws=new WebSocket('ws://127.0.0.1:'+port+'/tt/ws/'+role,v2?['tt-v2']:[],opts);clients.push(ws);
  const client=collect?inbox(ws):{ws,send:value=>ws.send(JSON.stringify(value))};
  await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});ws.on('error',()=>{});return client;
 };
 ctx.close=async()=>{await ctx.stop();fs.rmSync(dir,{recursive:true,force:true});};
 if(t)t.after(ctx.close);try{await ctx.start();}catch(e){await ctx.close();throw e;}return ctx;
}
async function externalFixture(input){
 function origin(value){const url=new URL(value);assert.ok(url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname)&&url.pathname==='/'&&!url.username&&!url.password&&!url.search&&!url.hash,'only explicit loopback SSH forwards are allowed');return url.origin;}
 const endpoint=origin(input.origin),metricsOrigin=origin(input.metricsOrigin),token=input.agentToken,cookies=input.sessionTokens;
 const valid=s=>typeof s==='string'&&/^[A-Za-z0-9_-]{16,128}$/.test(s);
 assert.ok(valid(token)&&Array.isArray(cookies)&&cookies.length===6&&cookies.every(valid)&&new Set(cookies).size===6,'synthetic credentials required on stdin');
 const clients=[],metrics=[],httpAgent=new http.Agent({keepAlive:true,maxSockets:1});let closed=false,pollTimer;
 function request(route){return new Promise((resolve,reject)=>{
  const req=http.get(metricsOrigin+route,{agent:httpAgent,timeout:10000},res=>{
   let text='';res.setEncoding('utf8');
   res.on('data',chunk=>{text+=chunk;if(text.length>65536)req.destroy(Error('Metrics response too large'));});
   res.on('end',()=>{try{assert.equal(res.statusCode,200);resolve(JSON.parse(text));}catch{reject(Error('Invalid numeric metrics response'));}});
  });
  req.on('timeout',()=>req.destroy(Error('Metrics timeout')));req.on('error',reject);
 });}
 async function poll(){try{const m=await request('/metrics');metrics.push(m);if(metrics.length>10000)metrics.shift();}catch{}if(!closed)pollTimer=setTimeout(poll,20);}
 const first=await request('/metrics');assert.ok(first.budget&&first.memory,'isolated relay probe is required');metrics.push(first);pollTimer=setTimeout(poll,20);
 return {remote:true,metrics,origin:endpoint,
  async connect(role='phone',{v2=false,cookie=0,collect=true}={}){
   const opts=role==='agent'?{headers:{Authorization:'Bearer '+token}}:{headers:{Cookie:'tt_session='+cookies[cookie],Origin:'http://127.0.0.1'}};
   const ws=new WebSocket(endpoint.replace(/^http:/,'ws:')+'/tt/ws/'+role,v2?['tt-v2']:[],opts);clients.push(ws);
   const client=collect?inbox(ws):{ws,send:value=>ws.send(JSON.stringify(value))};
   await new Promise((resolve,reject)=>{ws.once('open',resolve);ws.once('error',reject);});ws.on('error',()=>{});return client;
  },
  async contentUnchanged(){return (await request('/result')).contentFilesUnchanged===true;},
  async close(){closed=true;clearTimeout(pollTimer);clients.forEach(ws=>ws.terminate());httpAgent.destroy();},
 };
}
module.exports={fixture,externalFixture,sleep,WebSocket};
