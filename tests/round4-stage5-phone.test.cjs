'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),cp=require('node:child_process');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir(),shots=process.argv.includes('--shots');
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'phone-')),home=path.join(scratch,'home');fs.mkdirSync(home);const env={...process.env,HOME:home,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),CLAUDE_CONFIG_DIR:path.join(home,'.claude'),TMPDIR:scratch,CD_STAGE5_NODE:process.execPath};delete env.ELECTRON_RUN_AS_NODE;
 const r=cp.spawnSync(require('electron'),[__filename,...(shots?['--shots']:[])],{env,encoding:'utf8',timeout:60000}),line=r.stdout?.split('\n').find(s=>s.startsWith('STAGE5_PHONE=')),test=require('node:test');
 test('stage5 phone runs real web assets via a loopback relay with 390x844 viewport',()=>{assert.equal(r.status,0,r.stderr+'\n'+r.stdout);assert.ok(line);});for(const item of line?JSON.parse(line.slice(13)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch.startsWith(temp+'/'));assert.equal(process.env.CD_HELPERS_FILE,path.join(scratch,'helpers.json'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,path.join(scratch,key));
 let relay,agent;const timer=setTimeout(()=>{relay?.kill('SIGTERM');app.exit(1);},55000);timer.unref();
 app.whenReady().then(async()=>{
  const results=[],run=async(name,fn)=>{try{await fn();results.push({name});}catch(e){results.push({name,error:e.stack||String(e)});}};
  const pause=ms=>new Promise(r=>setTimeout(r,ms));let win;
  const js=code=>win.webContents.executeJavaScript(code),until=async code=>{for(let n=0;n<120;n++){if(await js(code))return;await pause(25);}throw Error('UI did not settle: '+code+'; download UI: '+await js(`document.querySelector('.phone-download')?.textContent`));};
  const shot=async name=>{if(shots){await pause(300);const dir='/Volumes/缓存盘/Claude/tmp/round4-stage5/'+(process.env.CD_STAGE5_BASELINE==='1'?'before':'shots');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());}};
  try{
   const reserve=require('node:net').createServer();await new Promise(r=>reserve.listen(0,'127.0.0.1',r));const port=reserve.address().port;await new Promise(r=>reserve.close(r));const origin='http://127.0.0.1:'+port,relayData=path.join(scratch,'relay'),server=path.join(root,'remote/server/server.js');
   fs.cpSync(path.join(root,'remote/web'),path.join(scratch,'web'),{recursive:true});if(process.env.CD_STAGE5_BASELINE==='1')for(const f of ['index.html','mobile-tools.js','mobile-controls.css'])fs.writeFileSync(path.join(scratch,'web',f),cp.execFileSync('git',['show','HEAD:remote/web/'+f],{cwd:root}));
   const env={...process.env,TT_PORT:String(port),TT_HOST:'127.0.0.1',TT_DATA_DIR:relayData,TT_WEB_DIR:path.join(scratch,'web'),TT_ALLOWED_ORIGINS:origin,TT_BASE:'/audit'};
   cp.execFileSync(process.env.CD_STAGE5_NODE,[server,'set-password','--stdin'],{env,input:'synthetic-stage5-password',stdio:['pipe','ignore','ignore']});
   relay=cp.spawn(process.env.CD_STAGE5_NODE,[server],{env,stdio:'ignore'});
   for(let n=0;n<100;n++){try{if((await fetch(origin+'/audit/api/status')).ok)break;}catch{}await pause(30);}
   const WebSocket=require('ws'),token=fs.readFileSync(path.join(relayData,'agent-token'),'utf8').trim();
   agent=new WebSocket('ws://127.0.0.1:'+port+'/audit/ws/agent',{headers:{Authorization:'Bearer '+token}});await new Promise((res,rej)=>{agent.once('open',res);agent.once('error',rej);});
   const state={t:'state',workspace:scratch,convs:[{key:'stage5-chat',title:'本地审查对话',cwd:scratch,modelRef:'ext:p/deepseek-chat',running:false}],sessions:[],providerQuotas:{p:{providerId:'p',providerName:'DeepSeek',kind:'unsupported'}},language:'zh',capabilities:{binaryDownload:1,operations:2,uploads:2,binaryUpload:1},operations:{agentEpoch:'stage5-epoch',opWindow:'stage5-window'},options:{models:[{id:'ext:p/deepseek-chat',name:'DeepSeek · deepseek-chat'}],efforts:[{id:'',name:'默认'}],perms:[{id:'default',name:'每次询问'}],current:{model:'ext:p/deepseek-chat',effort:'',permissionMode:'default'}}};
   const send=m=>agent.send(JSON.stringify(m));send({t:'hello',name:'隔离电脑',capabilities:{binaryDownload:1}});send(state);
   const payload=Buffer.from('stage5-memory-only-download'),historyEvents=[];const received=[];let previousRoutes;agent.on('message',data=>{let m;try{m=JSON.parse(data);}catch{return;}received.push(m);
    if(m.t==='quota')send({t:'quota',to:m.from,reqId:m.reqId,providerId:m.providerId,quota:{providerId:m.providerId,providerName:'DeepSeek',kind:'unsupported',updatedAt:Date.now()}});
    if(m.t==='sessions')send({t:'sessions',to:m.from,reqId:m.reqId,cwd:m.cwd,sessions:[]});
    if(m.t==='open')send({t:'history',to:m.from,reqId:m.reqId,convKey:'stage5-chat',cwd:scratch,events:historyEvents});
    if(m.t==='download')send({t:'download_ready',to:m.from,reqId:m.reqId,size:payload.length,name:'result.txt',mime:'text/plain'});
    if(m.t==='download_ack'){
     if(m.seq===-1)agent.send(require('../remote/web/transport').encodeFrame({t:'download_chunk',to:m.from,reqId:m.reqId,seq:0,offset:0,last:true},payload));
     else send({t:'download_complete',to:m.from,reqId:m.reqId});
    }
    if(m.t==='send'){
     const reply={type:'assistant',message:{id:'stage5-reply',content:[{type:'text',text:'这是本地合成回复。国产模型无需 Claude 登录。\n\n[审查文件](result.txt)'}]}};
     historyEvents.push({type:'user',message:{content:[{type:'text',text:m.text}]}},reply);
     send({t:'ack',to:m.from,reqId:m.reqId,ok:true,convKey:'stage5-chat',opId:m.opId,agentEpoch:m.agentEpoch,opWindow:m.opWindow});send({t:'event',to:m.from,convKey:'stage5-chat',msg:reply});send({t:'event',to:m.from,convKey:'stage5-chat',msg:{type:'result',subtype:'success'}});
    }

   });
   session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));session.defaultSession.webRequest.onBeforeRequest((d,cb)=>{let allowed=/^(data|blob):/.test(d.url);try{allowed ||= new URL(d.url).origin===origin||new URL(d.url).origin===origin.replace('http:','ws:');}catch{}cb({cancel:!allowed});});
   win=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,enableLargerThanScreen:true,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false}});
   await win.loadURL(origin+'/audit/');await until('!document.querySelector("#login").hidden');await shot('10-phone-login');
   await run('phone shows wrong-password error and recovers to a domestic-model chat',async()=>{
    await js(`document.querySelector('#password').value='wrong';document.querySelector('#login-form').requestSubmit()`);await until('!!document.querySelector("#login-error").textContent');await shot('11-phone-login-error');
    await js(`document.querySelector('#password').value='synthetic-stage5-password';document.querySelector('#login-form').requestSubmit()`);await until('!document.querySelector("#shell").hidden');await until('document.querySelector("#connection").textContent.includes("在线") || document.querySelector("#pill-model").textContent.includes("deepseek")');await pause(150);await shot('12-phone-connected');
    await js(`document.querySelector('#message').value='本地中转聊天测试';document.querySelector('#message').dispatchEvent(new Event('input',{bubbles:true}));void 0`);await until('!document.querySelector("#send").disabled');await js(`document.querySelector('#composer').requestSubmit()`);await until('document.querySelector("#chat-scroll").textContent.includes("本地合成回复")');assert.equal(received.filter(m=>m.t==='send').length,1);await shot('13-phone-chat');
   });
   await run('phone sound is an obvious accessible switch in Chinese and English, persists after reload',async()=>{
    await js(`document.querySelector('#menu').click();document.querySelector('#drawer-settings').open=true;`);await shot('14-phone-sound-on-zh');
    assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('role')`),'switch');
    assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('aria-checked')`),'true');
    const metrics=await js(`(()=>{const n=document.querySelector('.sound-switch').getBoundingClientRect();return {width:n.width,height:n.height,right:n.right,view:innerWidth};})()`);assert.ok(metrics.width>=36&&metrics.height>=20&&metrics.right<=metrics.view);
    await js(`document.querySelector('#mute-toggle').click()`);assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('aria-checked')`),'false');await shot('15-phone-muted-zh');
    await js(`document.querySelector('[data-language-select]').value='en';document.querySelector('[data-language-select]').dispatchEvent(new Event('change'))`);await shot('16-phone-muted-en');assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('aria-label')`),'Notification sounds');
    previousRoutes = new Set(received.map(packet=>packet.from));
    const navigated = new Promise(resolve=>win.webContents.once('did-finish-load',resolve));
    win.reload();
    await navigated;
    await until('!document.querySelector("#shell").hidden');await js(`document.querySelector('#menu').click();document.querySelector('#drawer-settings').open=true`);assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('aria-checked')`),'false');await js(`document.querySelector('#mute-toggle').click()`);await shot('17-phone-sound-on-en');
    await js(`document.querySelector('[data-theme="dark"]').click()`);await shot('18-phone-sound-dark-en');await js(`document.querySelector('[data-theme="light"]').click()`);await shot('18-phone-sound-light-en');await js(`document.querySelector('#mute-toggle').click()`);assert.equal(await js(`document.querySelector('#mute-toggle').getAttribute('aria-checked')`),'false');await shot('18-phone-muted-light-en');await js(`document.querySelector('#mute-toggle').click()`);
   });
   await run('real relay completes a binary file download without persisting its bytes',async()=>{
    // Legacy history can be visible while the page negotiates tt-v2. The relay
    // stamps source only after the new socket's authenticated handshake.
    const pairedHistory = () => received.some(m=>m.t === 'open' && /^[a-f0-9]{64}$/.test(m.source || '') && !previousRoutes.has(m.from));
    for (let n=0; !pairedHistory() && n<200; n++) await pause(25);
    assert.ok(pairedHistory(),'new page must load history over the paired binary-download connection');
    await js(`document.querySelector('#close-drawer').click()`);await until('!!document.querySelector(".file-download")');
    const inventory=()=>fs.readdirSync(relayData).sort().map(n=>[n,require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(relayData,n))).digest('hex')]);const before=inventory();
    await js(`document.querySelector('.file-download').click()`);await until('document.querySelector(".phone-download").textContent.includes("Download complete") || document.querySelector(".phone-download").textContent.includes("下载完成")');await shot('20-phone-download-ready');assert.deepEqual(inventory(),before);
   });
   await run('offline desktop gives a visible message and disables sending without clearing drafts',async()=>{
    await js(`document.querySelector('#message').value='断线时保留的草稿';document.querySelector('#message').dispatchEvent(new Event('input'))`);
    agent.close();await until('document.querySelector("#send").disabled');assert.equal(await js(`document.querySelector('#message').value`),'断线时保留的草稿');await shot('19-phone-desktop-offline');
    assert.ok(await js(`!!document.querySelector('#connection-banner').textContent.trim()`));assert.ok(await js(`document.querySelector('.phone-download').textContent.includes('Download complete') || document.querySelector('.phone-download').textContent.includes('下载完成')`));
   });
   await run('logging out explicitly discards the retained download and removes its UI',async()=>{
    await js(`document.querySelector('#menu').click();document.querySelector('#drawer-settings').open=true;document.querySelector('#logout').click()`);await until('!document.querySelector("#login").hidden');assert.equal(await js(`document.querySelector('.phone-download').hidden`),true);assert.equal(await js(`document.querySelector('.phone-download').textContent`),'');await shot('21-phone-logged-out');
   });
   await run('phone changes password on loopback, clears the session and signs back in',async()=>{
    const login=async value=>{
      await js("document.querySelector('#password').value="+JSON.stringify(value)+";document.querySelector('#login-form').requestSubmit()");
      await until('!document.querySelector("#shell").hidden');
    };
    await login('synthetic-stage5-password');
    await js("document.querySelector('#menu').click();document.querySelector('#drawer-settings').open=true;document.querySelector('#change-pass').click()");
    await until('document.querySelector("#pass-dialog").open');
    await js("document.querySelector('[name=oldPassword]').value='synthetic-stage5-password';document.querySelector('[name=newPassword]').value='synthetic-stage5-rotated';document.querySelector('#pass-form').requestSubmit()");
    await pause(700);
    await until('!document.querySelector("#login").hidden');
    await login('synthetic-stage5-rotated');
   });
   await win.close();console.log('STAGE5_PHONE='+JSON.stringify(results));
  }catch(e){console.error(e);process.exitCode=1;}finally{agent?.terminate();if(relay&&relay.exitCode===null){const exit=new Promise(r=>relay.once('exit',r));relay.kill('SIGTERM');await exit;}app.exit(process.exitCode||0);}
 });
}
