'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base='/Volumes/缓存盘/Claude/tmp/voice-round1-20261029';
if(!process.versions.electron){
  const test=require('node:test');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'floating-ui-'));
  const result=spawnSync(require('electron'),[__filename],{env:{...process.env,CD_DATA_DIR:dir,CD_HELPERS_FILE:path.join(dir,'helpers.json'),TMPDIR:dir,ELECTRON_RUN_AS_NODE:''},encoding:'utf8',timeout:30000});
  test('floating surface receives real state and routes bounded controls without audio or network',()=>{assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.match(result.stdout,/FLOATING_UI_OK/);});
}else{
  const {app,BrowserWindow,ipcMain,session}=require('electron'),dir=process.env.CD_DATA_DIR;assert.ok(dir.startsWith(base+'/floating-ui-'));
  app.setPath('userData',dir);app.setPath('sessionData',dir);app.setPath('crashDumps',dir);
  const preload=path.join(dir,'preload.cjs');fs.writeFileSync(preload,`const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('voiceSurface',{ready:()=>ipcRenderer.invoke('fixture:ready'),action:x=>ipcRenderer.invoke('fixture:action',x),pointer:x=>ipcRenderer.invoke('fixture:pointer',x),drag:x=>ipcRenderer.invoke('fixture:drag',x),onState:fn=>{const h=(_e,x)=>fn(x);ipcRenderer.on('fixture:state',h);return()=>ipcRenderer.removeListener('fixture:state',h);}});`);
  const actions=[],drags=[],pointers=[];let seed={phase:'idle',visible:true,status:'待命 · 喊“你好贾维斯”',hud:true};
  ipcMain.handle('fixture:ready',()=>seed);ipcMain.handle('fixture:action',(_e,x)=>actions.push(x));ipcMain.handle('fixture:drag',(_e,x)=>drags.push(x));ipcMain.handle('fixture:pointer',(_e,x)=>pointers.push(x));
  setTimeout(()=>app.exit(1),25000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));session.defaultSession.setPermissionCheckHandler(()=>false);
    session.defaultSession.webRequest.onBeforeRequest((details,done)=>done({cancel:!details.url.startsWith('file://')}));
    const win=new BrowserWindow({show:false,width:420,height:650,transparent:true,frame:false,hasShadow:false,webPreferences:{preload,sandbox:true,contextIsolation:true,nodeIntegration:false}}),wc=win.webContents,errors=[];
    wc.on('console-message',e=>{if(e.level==='error')errors.push(e.message);});
    const run=code=>wc.executeJavaScript(code),pause=()=>new Promise(r=>setTimeout(r,50));
    try{
      await win.loadFile(path.join(root,'src/renderer/voice-floating.html'));await pause();
      assert.equal(await run('document.getElementById("status").textContent'),seed.status);
      assert.equal(await run('getComputedStyle(document.body).backgroundColor'),'rgba(0, 0, 0, 0)');
      assert.equal(await run('typeof require'),'undefined');
      assert.equal(await run('getComputedStyle(document.getElementById("you")).textAlign'),'center');
      assert.equal(await run('document.getElementById("surface").dataset.size'),'small');
      assert.equal(await run('document.getElementById("orb-wrap").getBoundingClientRect().width'),220);
      wc.send('fixture:state',{...seed,language:'en',userText:'设置',assistantText:'小螃蟹'});await pause();
      assert.equal(await run('document.documentElement.lang'),'en');
      assert.equal(await run('document.title'),'Voice orb');
      assert.equal(await run('document.getElementById("end-no").textContent'),'Keep chatting');
      assert.equal(await run('document.getElementById("you").textContent'),'设置');
      assert.equal(await run('document.getElementById("assistant").textContent'),'小螃蟹');
      wc.send('fixture:state',seed);await pause();
      assert.equal(await run('document.documentElement.lang'),'zh-CN');
      for(const phase of ['idle','listening','thinking','speaking']){wc.send('fixture:state',{...seed,phase,level:.1,bins:[.1,.5,.7],userText:'用户的真实状态',assistantText:'回复状态'});await pause();assert.equal(await run('document.getElementById("surface").dataset.phase'),phase);}
      await run('document.getElementById("orb-hit").click();document.getElementById("mute").click();document.getElementById("send-plan").click()');await pause();assert.deepEqual(actions.slice(-3).map(x=>x.type),['orb','mute','handoff']);
      await run('document.getElementById("end").click()');assert.equal(await run('document.getElementById("end-confirm").hidden'),false);assert.notEqual(actions.at(-1).type,'end');
      await run('document.getElementById("end-no").click()');assert.equal(await run('document.getElementById("end-confirm").hidden'),true);
      await run('document.getElementById("end").click();document.getElementById("end-yes").click()');await pause();assert.deepEqual(actions.at(-1),{type:'end',confirmed:true});
      wc.send('fixture:state',{...seed,mini:true});await pause();await run('document.getElementById("orb-hit").click()');await pause();assert.equal(actions.at(-1).type,'expand');
      assert.equal(await run('getComputedStyle(document.getElementById("tools")).display'),'none');
      wc.send('fixture:state',{...seed,notice:'转写暂时没完成',retry:true,command:{phase:'choosing',title:'测试方案',prompt:'选择执行位置',destinations:[{id:'new-window',title:'新建窗口'},{id:'abc',title:'已有对话'}]}});await pause();
      assert.equal(await run('document.getElementById("assistant").textContent'),'选择执行位置');
      assert.match(await run('document.getElementById("caption-choices").textContent'),/1 新建窗口.*2 已有对话/s);
      assert.notEqual(await run('getComputedStyle(document.getElementById("captions")).display'),'none');
      await run('document.querySelectorAll("#destinations button")[1].click();document.getElementById("retry").click()');await pause();assert.deepEqual(actions.slice(-2),[{type:'destination',id:'abc'},{type:'retry'}]);
      assert.equal(await run('document.getElementById("confirm").disabled'),true);assert.deepEqual(errors,[]);
      wc.send('fixture:state',{...seed,command:{phase:'choosing',title:'测试方案',destinationId:'new-window',destinations:[{id:'new-window',title:'新建窗口'}]}});await pause();
      assert.equal(await run('document.getElementById("confirm").disabled'),false);await run('document.getElementById("confirm").click()');await pause();assert.deepEqual(actions.at(-1),{type:'destination',id:'new-window'});

      wc.send('fixture:state',{...seed,command:{phase:'armed',title:'测试方案',prompt:'新建窗口执行。确定发送吗？',deadline:Date.now()+5000}});await pause();
      assert.match(await run('document.getElementById("assistant").textContent'),/确定发送吗/);
      assert.match(await run('document.getElementById("deadline").textContent'),/说“确定”发送/);
      assert.equal(await run('document.getElementById("caption-choices").hidden'),true);
      const question='这份方案的详细说明。'.repeat(65)+'确定发送吗？';
      wc.send('fixture:state',{...seed,command:{phase:'prepared',title:'长方案',prompt:question}});await pause();
      assert.equal(await run('document.getElementById("assistant").textContent'),question);
      const full='这是一段需要完整保存的长回答。'.repeat(180)+'全文的最后一句。';
      wc.send('fixture:state',{...seed,phase:'speaking',assistantText:full,speakingText:'正在念的这一句必须完整显示。'});await pause();
      assert.equal(await run('document.getElementById("assistant").textContent'),'正在念的这一句必须完整显示。');
      assert.equal(await run('getComputedStyle(document.getElementById("assistant")).webkitLineClamp'),'none');
      win.setSize(360,480);
      wc.send('fixture:state',{...seed,phase:'speaking',userText:'较长的用户问题。'.repeat(40),assistantText:full,speakingText:'正在念的片段必须从头到尾完整显示。'.repeat(3)});await pause();
      const speakingBounds=await run('(()=>{const c=document.getElementById("captions").getBoundingClientRect(),a=document.getElementById("assistant").getBoundingClientRect();return {top:a.top,bottom:a.bottom,viewTop:c.top,viewBottom:c.bottom};})()');
      assert.ok(speakingBounds.top>=speakingBounds.viewTop-1&&speakingBounds.bottom<=speakingBounds.viewBottom+1,JSON.stringify(speakingBounds));
      wc.send('fixture:state',{...seed,phase:'idle',assistantText:full});await pause();
      assert.equal(await run('document.getElementById("assistant").textContent'),full);
      const scrolling=await run('(()=>{const c=document.getElementById("captions");c.scrollTop=c.scrollHeight;return {scroll:c.scrollTop,full:c.scrollHeight,height:c.clientHeight};})()');
      assert.ok(scrolling.scroll>0&&scrolling.full>scrolling.height);
      for(const [theme,width,height,size] of [['light',360,480,'small'],['dark',440,620,'large']]){
        win.setSize(width,height);wc.send('fixture:state',{...seed,theme,orbSize:size,command:{phase:'choosing',title:'一个较长的测试方案名称',prompt:'请把方案交给新窗口或选择已有对话。'.repeat(12),destinations:Array.from({length:12},(_,i)=>({id:i?'session-'+i:'new-window',title:'项目 · 对话 '+i+' · 10/29 04:30'}))}});await pause();
        assert.equal(await run('document.getElementById("surface").dataset.theme'),theme);
        await run('document.getElementById("backup-controls").open=true');
        const bounds=await run('(()=>{const r=document.getElementById("cancel").getBoundingClientRect();return {bottom:r.bottom,right:r.right,height:innerHeight,width:innerWidth,bodyWidth:document.body.scrollWidth}})()');
        assert.ok(bounds.bottom<=bounds.height,JSON.stringify(bounds));assert.ok(bounds.right<=bounds.width);assert.ok(bounds.bodyWidth<=bounds.width);
      }
      console.log('FLOATING_UI_OK');app.exit(0);
    }catch(error){console.error(error.stack);app.exit(1);}
  });
}
