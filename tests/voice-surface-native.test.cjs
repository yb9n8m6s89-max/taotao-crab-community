'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base='/Volumes/缓存盘/Claude/tmp/voice-round1-20261029';
if(!process.versions.electron){
  const test=require('node:test');fs.mkdirSync(base,{recursive:true});const dir=fs.mkdtempSync(path.join(base,'surface-native-'));
  const result=spawnSync(require('electron'),[__filename],{env:{...process.env,CD_DATA_DIR:dir,CD_HELPERS_FILE:path.join(dir,'helpers.json'),TMPDIR:dir,ELECTRON_RUN_AS_NODE:''},encoding:'utf8',timeout:30000});
  test('native transparent surface uses its production preload and preserves owner isolation through hide, resize and destroy',()=>{assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.match(result.stdout,/SURFACE_NATIVE_OK/);});
}else{
  const {app,BrowserWindow,screen,Menu,ipcMain,session}=require('electron'),dir=process.env.CD_DATA_DIR;
  assert.ok(dir.startsWith(base+'/surface-native-'));for(const key of ['userData','sessionData','crashDumps'])app.setPath(key,dir);
  setTimeout(()=>app.exit(1),25000).unref();
  app.whenReady().then(async()=>{
    for(const partition of ['', 'voice-float']){const s=partition?session.fromPartition(partition):session.defaultSession;s.setPermissionRequestHandler((_w,_p,cb)=>cb(false));s.setPermissionCheckHandler(()=>false);s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!d.url.startsWith('file:')&&!d.url.startsWith('data:')}));}
    const {createVoiceSurfaceDesktop}=require('../src/voice/surface-main');
    const owner=new BrowserWindow({show:false,webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false}}),wc=owner.webContents,actions=[],errors=[];
    await owner.loadURL('data:text/html,<title>isolated owner</title>');let epoch=1;const prefs={orbSize:'medium',hud:true,reducedMotion:false};
    const facade=createVoiceSurfaceDesktop({BrowserWindow,screen,Menu,ipcMain,floatHtmlPath:path.join(root,'src/renderer/voice-floating.html'),floatPreloadPath:path.join(root,'src/voice/surface-preload.js'),
      preferences:{get:()=>prefs},isMainSender:e=>e.sender===wc&&e.senderFrame===wc.mainFrame,identityOf:s=>s===wc?{owner:'desktop:'+wc.id,epoch}:null,
      getOwnerSender:id=>id==='desktop:'+wc.id?wc:null,getMainSender:()=>wc,onAction:(s,a)=>actions.push({owner:s.id,...a}),logError:e=>errors.push(e)});
    const event={sender:wc,senderFrame:wc.mainFrame},pause=()=>new Promise(r=>setTimeout(r,80));
    try{
      facade.register();assert.equal(facade.show(event,{mini:false}).shown,true);
      const float=BrowserWindow.getAllWindows().find(w=>w!==owner);assert.ok(float);
      if(float.webContents.isLoading())await new Promise(resolve=>float.webContents.once('did-finish-load',resolve));
      facade.publish(event,{visible:true,phase:'listening',status:'你好贾维斯 · 在听',theme:'light',userText:'公开测试字幕',bins:[.1,.2],level:.1});await pause();
      const run=js=>float.webContents.executeJavaScript(js);
      await run(`window.captionMutations=0;new MutationObserver(()=>window.captionMutations++).observe(document.querySelector('#assistant'),{childList:true,characterData:true,subtree:true});`);
      for(let n=0;n<4;n++)facade.publish(event,{visible:true,phase:'listening',status:'你好贾维斯 · 在听',theme:'light',userText:'公开测试字幕',assistantText:'同一句字幕',bins:[.1,.2],level:n/10});await pause();
      assert.equal(await run('window.captionMutations'),1,'audio frames with identical captions must not rewrite text');
      facade.publish(event,{visible:true,phase:'listening',status:'你好贾维斯 · 在听',theme:'light',userText:'公开测试字幕',assistantText:'同一句字幕',level:.5});await pause();assert.equal(await run('window.captionMutations'),1);
      assert.equal(await run('document.querySelector("#status").textContent'),'你好贾维斯 · 在听');
      assert.equal(await run('getComputedStyle(document.body).backgroundColor'),'rgba(0, 0, 0, 0)');assert.equal(await run('typeof window.api'),'undefined');assert.equal(await run('typeof require'),'undefined');
      assert.equal(float.isAlwaysOnTop(),true);assert.equal(owner.isVisible(),false);
      await run('document.querySelector("#mute").click()');await pause();assert.deepEqual(actions.at(-1),{owner:wc.id,type:'mute'});
      prefs.orbSize='small';facade.preferencesChanged();await pause();assert.deepEqual(float.getSize(),[360,480]);
      facade.show(event,{mini:true});facade.publish(event,{visible:true,mini:true,phase:'idle'});await pause();assert.deepEqual(float.getSize(),[100,100]);
      await run('document.querySelector("#orb-hit").click()');await pause();assert.equal(actions.at(-1).type,'expand');
      const count=actions.length;epoch++;facade.closeOwner(wc,1);await run('document.querySelector("#mute").click()');await pause();assert.equal(actions.length,count);assert.equal(float.isVisible(),false);
      assert.deepEqual(errors,[]);facade.dispose();assert.equal(float.isDestroyed(),true);owner.destroy();console.log('SURFACE_NATIVE_OK');app.exit(0);
    }catch(e){console.error(e.stack);facade.dispose();owner.destroy();app.exit(1);}
  });
}
