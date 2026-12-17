'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'mobile-protocol-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=require('node:child_process').spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:60000});
  const line=result.stdout?.split('\n').find(s=>s.startsWith('MOBILE_PROTOCOL=')),test=require('node:test');
  test('D11 browser protocol negotiation harness completes',()=>{assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('MOBILE_PROTOCOL='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(temp+'/'))throw Error('isolated data required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));
  setTimeout(()=>app.exit(1),50000).unref();app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!/^(file|data|blob):/.test(details.url)}));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');const result=await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`);console.log('MOBILE_PROTOCOL='+JSON.stringify(result));app.exit(0);}catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[],tick=()=>new Promise(r=>setTimeout(r,0));
  async function check(name,run){
    const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow;
    const html=fs.readFileSync(path.join(root,'remote/web/index.html'),'utf8');w.document.open();w.document.write(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,''));w.document.close();
    const values=new Map(),copied=[],vibrations=[],nodes=[],sent=[],sockets=[];Object.defineProperty(w,'localStorage',{value:{getItem:k=>values.get(k),setItem:(k,v)=>values.set(k,String(v))}});Object.defineProperty(w.navigator,'vibrate',{value:v=>vibrations.push(v),configurable:true});
    Object.defineProperty(w,'isSecureContext',{value:true});Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>copied.push(text)},configurable:true});w.WebSocket=class{static OPEN=1;static CONNECTING=0;constructor(url,protocol){this.protocol=protocol||'';this.readyState=0;this.listeners={};sockets.push(this);}addEventListener(type,fn){this.listeners[type]=fn;}emit(type,data){if(type==='open')this.readyState=1;this.listeners[type]?.(data);}send(raw){sent.push(typeof raw==='string'?JSON.parse(raw):raw);}close(){this.readyState=3;this.emit('close');}};w.fetch=()=>Promise.reject(Error('offline fixture'));
    w.AudioContext=class{constructor(){this.state='running';this.currentTime=0;this.destination={};}createOscillator(){const n={frequency:{},connect:()=>n,start(){n.started=true;},stop(){n.stopped=true;},disconnect(){}};nodes.push(n);return n;}createGain(){return {gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},connect:()=>({})};}};
    try{
      const scriptPaths=[...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(m=>path.resolve(root,'remote/web',m[1].split(/[?#]/)[0]));
      for(const file of scriptPaths){let source=fs.readFileSync(file,'utf8');if(file.endsWith('/app.js'))source=source.slice(0,source.lastIndexOf('  viewport();\n  if (demo)'))+'window.mobileTest={state,createConv,selectConv,handleEvent,markdown,notifyDone,unlockAudio,renderSidebar,renderComposer,receive,newChat,clientId,connect,request,requestBinary,work,sendMessage,showLogin,setTransport(value){connectionV2=value;},setSocket(value){socket=value;}};})();';w.eval('(function(module,exports,require){'+source+'\n})(undefined,undefined,undefined);');}
      const ui=w.mobileTest;ui.setSocket({readyState:1,send:raw=>sent.push(JSON.parse(raw))});ui.state.operationsReady=true;ui.state.authenticated=ui.state.connected=ui.state.online=ui.state.synced=true;const c=ui.createConv({key:'a',sessionId:'s',loaded:true,cwd:'/fixture'});ui.state.convs.set(c.key,c);ui.selectConv(c);
      await run({w,ui,c,values,copied,vibrations,nodes,sent,sockets});results.push({name});
    }catch(error){results.push({name,error:error.stack||String(error)});}finally{frame.remove();}
  }
  const modern={operations:2,uploads:2,binaryUpload:1};
  function sync(ui,capabilities={}){ui.receive({t:'agent',online:true});ui.receive({t:'state',workspace:'/fixture',capabilities,operations:{agentEpoch:'epoch-a',opWindow:'window-a',retryMs:120000},convs:[{key:'a',sessionId:'s',cwd:'/fixture',loaded:true}],sessions:[]});}
  function finishRead(ui,sent){const q=sent.filter(x=>x.t==='open').at(-1);if(q)ui.receive({t:'history',reqId:q.reqId,convKey:'a',sessionId:'s',events:[]});}
  function start(ui,sockets){ui.setSocket(null);ui.connect();sockets.at(-1).emit('open');}
  const relay=ui=>ui.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload']});
  await check('D11 new relay with an old computer remains legacy and sends one image-compatible request',async({ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,{});ui.request('send',{text:'old computer',images:[{data:'base64'}]},()=>{});assert.equal(sockets.length,1);assert.equal(sockets[0].protocol,'');assert.equal(sent.at(-1).opId,undefined);assert.equal(sent.at(-1).images[0].data,'base64');
  });
  await check('D11 old relay with the new phone keeps single-send behavior and never starts a v2 handshake',async({ui,sent,sockets})=>{
    start(ui,sockets);sync(ui,modern);ui.request('new',{},()=>{});assert.equal(sockets.length,1);assert.equal(sent.filter(x=>x.t==='client_hello').length,0);assert.equal(sent.at(-1).opId,undefined);assert.equal(ui.state.operationsReady,false);
  });
  await check('D11 a complete modern stack upgrades once and waits for ready plus a fresh state',async({ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);assert.equal(sockets.length,2);assert.equal(sockets[1].protocol,'tt-v2');sockets[1].emit('open');relay(ui);const hello=sent.at(-1);assert.equal(hello.t,'client_hello');ui.receive({t:'client_ready',protocol:2,clientId:hello.clientId,authContext:'a'.repeat(64)});assert.equal(ui.state.operationsReady,false);sync(ui,modern);assert.equal(ui.state.operationsReady,true);ui.request('send',{text:'modern'},()=>{});assert.ok(sent.at(-1).opId);sync(ui,modern);assert.equal(sockets.length,2);
  });
  await check('D11 v2 rejects an oversized draft before clearing it and authentication loss stops pending work',async({w,ui,c,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});sync(ui,modern);finishRead(ui,sent);
    const input=w.document.querySelector('#message');input.value='x'.repeat(520*1024);const before=sent.length;ui.sendMessage({preventDefault(){}});assert.equal(input.value.length,520*1024);assert.equal(sent.length,before);
    let result;ui.request('new',{},(error,ack)=>result={error,ack});ui.showLogin('expired');assert.equal(result.ack.status,'unknown');assert.equal(ui.state.operationsReady,false);
  });
  await check('D11 switching to an older computer drops uncertain operations and explicitly returns to legacy once',async({ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});sync(ui,modern);finishRead(ui,sent);
    let result;ui.request('new',{},(error,ack)=>result={error,ack});const count=sent.filter(q=>q.t==='new').length;sync(ui,{});assert.equal(result.ack.status,'unknown');assert.equal(sockets.length,3);assert.equal(sockets.at(-1).protocol,'');sockets.at(-1).emit('open');relay(ui);sync(ui,{});assert.equal(sockets.length,3);assert.equal(sent.filter(q=>q.t==='new').length,count);
  });
  await check('D14 binary pending acknowledgements preserve their full resume metadata',async({w,ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});sync(ui,modern);finishRead(ui,sent);
    let result;const reqId=ui.requestBinary({t:'upload',id:'file',seq:1},new w.Uint8Array([1,2]),(error,ack)=>result={error,ack});const frame=w.TTTransport.decodeFrame(sent.at(-1));assert.equal(frame.header.reqId,reqId);assert.equal(frame.payload.length,2);ui.receive({t:'upload_ack',reqId,id:'file',seq:1,ok:false,status:'active',code:'pending',nextSeq:1,prefixHash:'abc'});assert.ok(result.error);assert.equal(result.ack.code,'pending');assert.equal(result.ack.prefixHash,'abc');
  });
  await check('D11 a changed cookie on reconnect cannot replay an already executed send under the same epoch',async({ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});sync(ui,modern);finishRead(ui,sent);
    let stopped='';ui.work.authenticationChanged=reason=>{stopped=reason;};let result;ui.request('send',{text:'execution A succeeded but ack was lost'},(error,ack)=>result={error,ack});assert.equal(sent.filter(q=>q.t==='send').length,1);
    sockets.at(-1).close();ui.connect();sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'b'.repeat(64)});sync(ui,modern);assert.equal(result.ack.status,'unknown');assert.equal(sent.filter(q=>q.t==='send').length,1);assert.match(stopped,/登录身份已变化/);
  });
  await check('D11 v2 without an authentication context stays blocked and never falls back with its pending operation',async({w,ui,sent,sockets})=>{
    start(ui,sockets);relay(ui);sync(ui,modern);finishRead(ui,sent);sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId,authContext:'a'.repeat(64)});sync(ui,modern);finishRead(ui,sent);let result;ui.request('send',{text:'old pending'},(error,ack)=>result={error,ack});
    sockets.at(-1).close();ui.connect();sockets.at(-1).emit('open');relay(ui);ui.receive({t:'client_ready',protocol:2,clientId:ui.clientId});sync(ui,modern);assert.equal(result.ack.status,'unknown');assert.equal(ui.state.operationsReady,false);assert.equal(sockets.at(-1).protocol,'tt-v2');assert.equal(sent.filter(q=>q.t==='send').length,1);assert.match(w.document.querySelector('#connection-banner').textContent,/中转.*更新/);
  });
  return results;
}
