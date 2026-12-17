'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),base=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test'),scratch=fs.mkdtempSync(path.join(base,'voice-home-status-')),env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:45000}),line=result.stdout?.split('\n').find(value=>value.startsWith('VOICE_HOME_RESULTS='));
  test('home wake status runs in an isolated offline DOM without audio',()=>{assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stdout+'\n'+result.stderr);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('VOICE_HOME_RESULTS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;if(!scratch?.startsWith(base+'/'))throw Error('Isolated data required');
  app.setPath('userData',scratch);app.setPath('sessionData',scratch);app.setPath('crashDumps',path.join(scratch,'crashes'));setTimeout(()=>app.exit(1),40000).unref();
  app.whenReady().then(async()=>{
    session.defaultSession.webRequest.onBeforeRequest((details,callback)=>callback({cancel:!details.url.startsWith('data:')}));session.defaultSession.setPermissionRequestHandler((_w,_p,callback)=>callback(false));
    const win=new BrowserWindow({show:false,width:1100,height:800,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false,backgroundThrottling:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('VOICE_HOME_RESULTS='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`)));app.exit(0);}catch(error){console.error(error);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),results=[];
  const source=fs.readFileSync(path.join(root,'src/renderer/app.js'),'utf8'),start=source.indexOf('    const voicePanel=window.VoicePanel.create('),end=source.indexOf("    $('#btn-ext .i')",start);assert.ok(start>=0&&end>start);
  const binding=source.slice(start,end),html=fs.readFileSync(path.join(root,'src/renderer/index.html'),'utf8').replace(/<script\b[^>]*>[\s\S]*?<\/script>/g,'').replace(/<meta\b[^>]*http-equiv="Content-Security-Policy"[^>]*>/gi,'').replace(/<link\b[^>]*>/g,''),css=fs.readFileSync(path.join(root,'src/renderer/styles.css'),'utf8');
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0)),deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
  async function check(name,run){
    const frame=document.createElement('iframe');frame.style.cssText='width:1100px;height:800px';document.body.append(frame);const w=frame.contentWindow,d=w.document;d.open();d.write(html);d.close();const style=d.createElement('style');style.textContent=css;d.head.append(style);
    const read=deferred(),calls=[],errors=[];let event;
    const panel={open:()=>calls.push('open'),wake:()=>calls.push('wake'),sleep:()=>calls.push('sleep'),setWakeState:value=>calls.push(['state',value]),setCommandState(){},executionResult(){},collapse(){}};
    w.addEventListener('unhandledrejection',value=>{errors.push(String(value.reason));value.preventDefault();});
    w.VoicePanel={create:()=>panel};w.api={voiceWakeState:()=>{calls.push('read');return read.promise;},onVoiceWake:fn=>{event=fn;},onVoiceCommand(){},onVoiceExecutionResult(){}};
    w.$=selector=>d.querySelector(selector);w.I={mic:'<svg aria-hidden="true"></svg>'};w.activeConv=()=>null;w.workspace=()=>'/fixture';w.openCollab=()=>{};w.uiAction=fn=>(...args)=>Promise.resolve().then(()=>fn(...args)).catch(error=>errors.push(String(error)));w.listen=(node,type,fn)=>node.addEventListener(type,w.uiAction(fn));
    w.runAppAction=(id,params,fallback)=>{calls.push(['action',id,params]);return fallback?.();};
    const {withUiText}=require(path.join(root,'tests/ui-text-fixture.cjs'));const copy=withUiText({document:d});w.tr=copy.tr;w.bindUI=copy.bindUI;
    w.eval(binding);const status=()=>d.querySelector('#voice-home-status');
    try{await run({w,d,read,calls,status,emit:value=>event(value),tick});await tick();assert.deepEqual(errors,[]);results.push({name});}catch(error){results.push({name,error:error.stack});}finally{read.resolve({phase:'disabled'});await tick();frame.remove();}
  }
  await check('home reads real standby and shows the configured wake word without opening voice chat',async h=>{
    assert.ok(h.status(),'The home navigation needs a visible wake status');h.read.resolve({phase:'standby',settings:{enabled:true,word:'贾维斯'}});await h.tick();await h.tick();assert.equal(h.status().textContent,'待命 · 直接喊“贾维斯”');assert.equal(h.calls.filter(value=>value==='read').length,1);assert.equal(h.calls.includes('open'),false);assert.equal(h.status().previousElementSibling.id,'btn-voice-chat');
    h.d.querySelector('#btn-voice-chat').click();await h.tick();assert.equal(h.calls.filter(value=>value==='open').length,1);assert.ok(h.calls.some(value=>Array.isArray(value)&&value[0]==='action'&&value[1]==='voice.chat.control'&&value[2].operation==='open'));
  });
  await check('wake state events replace status using only safe fixed labels and text',async h=>{
    h.read.resolve({phase:'disabled'});await h.tick();
    const labels={starting:'唤醒准备中…',disabled:'唤醒已关闭',error:'唤醒暂不可用',paused:'唤醒已暂停',waking:'语音聊天中',engaged:'语音聊天中',sleeping:'正在恢复待命…',disposed:'唤醒已停止'};
    for(const [phase,label]of Object.entries(labels)){await h.emit({type:'state',state:{phase,error:{message:'synthetic-private-diagnostic',detail:'synthetic-secret'},warning:'synthetic-warning'}});assert.equal(h.status()?.textContent,label);}
    for(const phase of ['constructor','__proto__','unrecognized']){await h.emit({type:'state',state:{phase}});assert.equal(h.status()?.textContent,'唤醒状态待确认');}
    await h.emit({type:'state',state:{phase:'standby',settings:{word:'<img src=x onerror=alert(1)>'}}});assert.equal(h.status()?.textContent,'待命 · 可喊唤醒词');assert.equal(h.status()?.children.length,0);assert.doesNotMatch(h.d.body.textContent,/synthetic-private|synthetic-secret|synthetic-warning/);assert.equal(h.calls.includes('open'),false);
  });
  for(const rejected of [false,true])await check('a late initial '+(rejected?'read failure':'snapshot')+' cannot overwrite a newer state event',async h=>{
    await h.emit({type:'state',state:{phase:'standby',settings:{word:'小螃蟹'}}});if(rejected)h.read.reject(Error('synthetic-private-error'));else h.read.resolve({phase:'disabled'});await h.tick();await h.tick();assert.equal(h.status()?.textContent,'待命 · 直接喊“小螃蟹”');assert.doesNotMatch(h.d.body.textContent,/synthetic-private/);
  });
  await check('an initial read failure displays unavailable without exposing the underlying diagnostic',async h=>{
    h.read.reject(Error('synthetic-private-error'));await h.tick();await h.tick();assert.equal(h.status()?.textContent,'唤醒暂不可用');assert.doesNotMatch(h.d.body.textContent,/synthetic-private/);assert.equal(h.calls.includes('open'),false);
  });
  await check('wake and sleep events still reach the panel and invalidate an old initial snapshot',async h=>{
    await h.emit({type:'wake',wakeId:'synthetic-id',settings:{word:'贾维斯'}});assert.equal(h.status()?.textContent,'语音聊天中');assert.ok(h.calls.includes('wake'));h.read.resolve({phase:'disabled'});await h.tick();assert.equal(h.status()?.textContent,'语音聊天中');await h.emit({type:'sleep',wakeId:'synthetic-id'});assert.equal(h.status()?.textContent,'正在恢复待命…');assert.ok(h.calls.includes('sleep'));
  });
  await check('G2 cooldown is shown on the homepage without opening the voice panel',async h=>{h.read.resolve({phase:'cooldown',settings:{word:'你好贾维斯'}});await h.tick();await h.tick();assert.match(h.status().textContent,/冷却 30 秒/);assert.equal(h.calls.includes('open'),false);});
  for(const theme of ['light','dark'])await check('the '+theme+' navigation status remains readable and inside the sidebar with a long wake word',async h=>{
    h.d.documentElement.dataset.theme=theme;h.read.resolve({phase:'standby',settings:{word:'一二三四五六七八九十一二三四五六'}});await h.tick();await h.tick();const node=h.status();assert.ok(node);const bounds=node.getBoundingClientRect(),sidebar=h.d.querySelector('#sidebar').getBoundingClientRect(),next=h.status().nextElementSibling.getBoundingClientRect();assert.ok(bounds.width>0&&bounds.height>=15);assert.ok(bounds.left>=sidebar.left&&bounds.right<=sidebar.right);assert.ok(node.scrollWidth<=node.clientWidth+1);assert.ok(next.top>=bounds.bottom);assert.notEqual(h.w.getComputedStyle(node).color,h.w.getComputedStyle(h.d.querySelector('#sidebar')).backgroundColor);
  });
  return results;
}
