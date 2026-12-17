'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
// Real offline Chromium, synthetic chats/audio; no production data or device access.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),temp=process.env.CD_TEST_TMP || require('node:os').tmpdir();
const shots=process.argv.includes('--shots'),shotDir=require('node:path').join(require('node:os').tmpdir(), 'round4-s1b-shots');
if(!process.versions.electron){
 fs.mkdirSync(temp,{recursive:true});const scratch=fs.mkdtempSync(path.join(temp,'round4-s1b-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),HOME:path.join(scratch,'home'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};fs.mkdirSync(env.HOME);delete env.ELECTRON_RUN_AS_NODE;
 const r=require('node:child_process').spawnSync(require('electron'),[__filename,...(shots?['--shots']:[])],{env,encoding:'utf8',timeout:60000}),line=r.stdout?.split('\n').find(s=>s.startsWith('S1B_LAYOUT=')),test=require('node:test');
 test('stage1 supplement offline mobile harness completes',()=>{assert.equal(r.status,0,r.stderr+'\n'+r.stdout);assert.ok(line);});
 for(const item of line?JSON.parse(line.slice(11)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
 const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;assert.ok(scratch?.startsWith(temp+'/'));assert.equal(process.env.CD_HELPERS_FILE,path.join(scratch,'helpers.json'),'Temporary helpers path required');for(const k of ['userData','sessionData','crashDumps'])app.setPath(k,path.join(scratch,k));setTimeout(()=>app.exit(1),55000).unref();
 app.whenReady().then(async()=>{
  session.defaultSession.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!/^(data|blob):/.test(d.url)}));session.defaultSession.setPermissionRequestHandler((_w,_p,cb)=>cb(false));
  const win=new BrowserWindow({show:false,width:390,height:844,useContentSize:true,enableLargerThanScreen:true,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}}),results=[];
  const run=async(name,fn)=>{try{const error=await win.webContents.executeJavaScript(`(()=>{try{(${fn})();return null;}catch(e){return e.stack||e.message;}})()`);results.push({name,...(error?{error}:{})});}catch(e){results.push({name,error:e.message});}};
  const shot=async name=>{if(shots){
   await win.webContents.executeJavaScript('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
   const metrics=await win.webContents.executeJavaScript(`(()=>{const d=document.querySelector('#drawer'),h=document.querySelector('.drawer-head');return {width:innerWidth,height:innerHeight,scale:devicePixelRatio,drawerScroll:d?.scrollTop,headerTop:h?.getBoundingClientRect().top};})()`);
   fs.mkdirSync(shotDir,{recursive:true});fs.writeFileSync(path.join(shotDir,name+'.json'),JSON.stringify(metrics,null,2)+'\n');
   fs.writeFileSync(path.join(shotDir,name+'.png'),(await win.webContents.capturePage(undefined,{stayHidden:true,stayAwake:true})).toPNG());
  }};
  try{for(const [width,height]of [[390,844],[430,932]])for(const theme of ['dark','light']){
   const suffix=width+'x'+height+'-'+theme;win.setContentSize(width,height);await win.loadURL('data:text/html,<html><body></body></html>');await win.webContents.executeJavaScript(`(${setup})(${JSON.stringify(root)},${JSON.stringify({theme})})`);await new Promise(r=>setTimeout(r,250));
   await run('22 sidebar prioritizes full current and history rows: '+suffix,checkSidebar);await shot('sidebar-'+suffix);
   await run('22 settings expand, scroll and retain working language/theme controls: '+suffix,checkSettings);await shot('settings-'+suffix);
   await win.webContents.executeJavaScript(`(()=>{document.querySelector('#drawer').close();return window.fixture.openVoice();})()`);await new Promise(r=>setTimeout(r,100));
   await run('23 voice caption and compact privacy fit mobile viewport: '+suffix,checkVoice);await shot('voice-'+suffix);
   await win.webContents.executeJavaScript(`document.querySelector('details.pv-privacy summary')?.click()`);await shot('voice-privacy-'+suffix);
   await run('22 long history can scroll to its last complete row: '+suffix,checkLongList);
  }console.log('S1B_LAYOUT='+JSON.stringify(results));app.exit(0);}catch(e){console.error(e);app.exit(1);}
 });
}
function setup(root,{theme}){
 const fs=require('node:fs'),path=require('node:path'),read=f=>process.env.CD_S1B_BASELINE==='1'?require('node:child_process').execFileSync('git',['show','8d91e46:remote/web/'+f],{cwd:root,encoding:'utf8'}):fs.readFileSync(path.join(root,'remote/web',f),'utf8');
 const manifest=JSON.parse(fs.readFileSync(path.join(root,'scripts/app-action-coverage.json'),'utf8'));if(!manifest.phoneUi?.['html:remote/web/index.html#drawer-settings-summary']||!manifest.phoneUi?.['ui:remote/web/voice-panel.js#privacySummary'])throw Error('Phone UI entries must be registered');
 const source=read('index.html');document.open();document.write(source.replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace(/<link\b[^>]*>/g,''));document.close();
 for(const file of ['style.css','mobile-controls.css','voice.css']){const s=document.createElement('style');s.textContent=read(file);document.head.append(s);}
 const values=new Map();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,String(v))}});
 window.fetch=async()=>{throw Error('Network forbidden');};window.WebSocket=class{static OPEN=1;static CONNECTING=0;constructor(){throw Error('Sockets forbidden');}};
 const match=window.matchMedia.bind(window);window.matchMedia=q=>q.includes('pointer: fine')?Object.assign(new EventTarget(),{matches:false}):match(q);
 for(const file of [...source.matchAll(/<script\b[^>]*src="([^"?]+)[^"]*"/g)].map(m=>m[1].replace(/^\.\//,'')).filter(f=>f!=='app.js'))window.eval('(function(module,exports,require){'+read(file)+'\n}).call(window,undefined,undefined,undefined);');
 const app=read('app.js'),end=app.lastIndexOf('  viewport();\n  if (demo)');assert(end>=0);
 window.eval(app.slice(0,end)+'window.fixture={state,createConv,showShell,applyTheme,viewport,renderSidebar};})();');const ui=window.fixture;
 Object.assign(ui.state,{connected:true,online:true,synced:true,authenticated:true,workspace:'/fixture',selectedWorkspace:'/fixture',workspaces:[{cwd:'/fixture',name:'截图演示工作区'}],capabilities:{management:1},options:{models:[{id:'sonnet',name:'Sonnet'}],current:{model:'sonnet',effort:'',permissionMode:'default'}},usage:{five_hour:{pct:52},seven_day:{pct:78}}});
 const c=ui.createConv({key:'fixture-current',title:'当前对话（截图演示）',cwd:'/fixture',loaded:true});ui.state.active=c;ui.state.convs.set(c.key,c);
 ui.state.sessions=['整理旅行清单（演示）','修改商品说明（演示）','周末学习计划（演示）','阅读笔记（演示）'].map((title,i)=>({id:'fixture-'+i,cwd:'/fixture',title,mtime:new Date().toISOString()}));ui.showShell();ui.applyTheme(theme);ui.viewport();ui.renderSidebar();
 for(const id of ['workspace-controls','phone-schedules','phone-voice-chat'])document.getElementById(id).hidden=false;document.querySelector('#phone-workspace').innerHTML='<option>截图演示工作区</option>';document.querySelector('#drawer').showModal();
 let speechOptions;const speech={unlock:async()=>{},cancel(){},listen(){speechOptions.onState({phase:'listening'});},finish(){},speak:async()=>({completed:true}),voices:()=>[],dispose(){}};
 window.PhoneAudioFlow={createPhoneAudioFlow:o=>(speechOptions=o,speech)};
 ui.openVoice=async()=>{
  document.querySelectorAll('.pv-root,.pv-launcher').forEach(node=>node.remove());
  const state={id:'fixture-voice',cwd:'/fixture',phase:'idle',modelKey:'fixture-model',messages:[],selectedPaths:[]};
  const voice=window.createPhoneVoicePanel({client:{identity:()=>null,start:async()=>state,request:async a=>a==='models'?{items:[{key:'fixture-model',providerName:'截图演示服务',name:'聊天模型'}]}:{items:[]},end:async()=>{}},getCwd:()=>'/fixture',canUse:()=>true,canOnline:()=>true,canDesktopTts:()=>false,stopOtherAudio(){},store:{get:()=>'',set(){}}});
  await voice.open();speechOptions.onFallback('电脑版本较旧，已改用手机声音；更新电脑 App 后可用电脑声音。');speechOptions.onState({phase:'speaking',sentence:'请在电脑上确认'});speechOptions.onState({phase:'listening'});
 };
 function assert(v){if(!v)throw Error('Initialization marker changed');}
}
function checkSidebar(){
 const assert=require('node:assert/strict'),$=s=>document.querySelector(s),list=$('.drawer-scroll'),r=list.getBoundingClientRect();
 assert.ok(r.height>=innerHeight*.46,'Conversations need the main space, actual '+r.height);assert.equal(list.scrollTop,0);
 for(const row of [$('#conversations .conv-item'),$('#sessions .conv-item')]){const box=row.getBoundingClientRect();assert.ok(box.top>=r.top&&box.bottom<=r.bottom,'First current and history cards must be fully visible');}
 assert.ok($('#drawer').getBoundingClientRect().bottom<=innerHeight+1);assert.ok($('#drawer-settings'));assert.equal($('#drawer-settings').open,false);
 const rows=[...$('#sessions').querySelectorAll('.conv-item')];assert.ok(rows.at(-1).getBoundingClientRect().bottom<=r.bottom,'Default screenshot must not cut a card');
}
function checkSettings(){
 const assert=require('node:assert/strict'),$=s=>document.querySelector(s),settings=$('#drawer-settings');assert.ok(settings,'Settings grouped');settings.querySelector('summary').click();assert.equal(settings.open,true);
 const content=$('.drawer-settings-body'),r=content.getBoundingClientRect();assert.ok(r.bottom<=innerHeight-12,'Settings inside viewport');assert.ok(r.height>250);content.scrollTop=content.scrollHeight;assert.ok($('#logout').getBoundingClientRect().bottom<=r.bottom+1,'Last setting reachable');
 content.scrollTop=0;const labels=[...content.querySelectorAll('.setting-label')];const xs=labels.map(n=>n.getBoundingClientRect().x);assert.ok(Math.max(...xs)-Math.min(...xs)<1,'Setting labels align');const select=$('[data-language-select]');select.value='en';select.dispatchEvent(new Event('change'));assert.equal(document.documentElement.lang,'en');assert.equal(settings.querySelector('summary').textContent.trim(),'Settings');select.value='zh';select.dispatchEvent(new Event('change'));
 const before=document.documentElement.dataset.theme;const other=before==='dark'?'light':'dark';$('[data-theme="'+other+'"]').click();assert.equal(document.documentElement.dataset.theme,other);$('[data-theme="'+before+'"]').click();assert.equal($('#drawer').scrollTop,0,'Only settings content may scroll');assert.ok($('.drawer-head').getBoundingClientRect().top>=0,'Drawer header stays visible');
}
function checkVoice(){
 const assert=require('node:assert/strict'),$=s=>document.querySelector(s);assert.equal($('.pv-status').textContent,'在听');assert.doesNotMatch($('.pv-caption').textContent,/请在电脑/);
 const privacy=$('details.pv-privacy');assert.ok(privacy);assert.equal(privacy.open,false);assert.ok(privacy.getBoundingClientRect().height<30,'Privacy summary is one line');assert.ok($('.pv-actions').getBoundingClientRect().bottom<innerHeight-80,'Input actions visible');assert.equal($('.pv-notice').getAttribute('role'),'status');
}
function checkLongList(){
 const assert=require('node:assert/strict'),ui=window.fixture;document.querySelector('.pv-root')?.remove();const drawer=document.querySelector('#drawer'),settings=document.querySelector('#drawer-settings');if(settings)settings.open=false;drawer.showModal();
 ui.state.sessions=Array.from({length:30},(_,i)=>({id:'long-'+i,cwd:'/fixture',title:'滚动演示 '+i,mtime:new Date().toISOString()}));ui.renderSidebar();const list=document.querySelector('.drawer-scroll');assert.ok(list.scrollHeight>list.clientHeight);list.scrollTop=list.scrollHeight;const last=document.querySelector('#sessions .conv-item:last-child')||[...document.querySelectorAll('#sessions .conv-item')].at(-1),r=last.getBoundingClientRect(),box=list.getBoundingClientRect();assert.ok(r.top>=box.top&&r.bottom<=box.bottom+1,'Last complete card reachable');
}
