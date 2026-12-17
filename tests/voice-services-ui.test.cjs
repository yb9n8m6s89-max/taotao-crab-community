'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..'),tempRoot=(process.env.CD_TEST_TMP || require('node:os').tmpdir());
if(!process.versions.electron){
  const test=require('node:test');fs.mkdirSync(tempRoot,{recursive:true});const scratch=fs.mkdtempSync(path.join(tempRoot,'voice-services-ui-'));
  const env={...process.env,CD_DATA_DIR:scratch,CD_HELPERS_FILE:path.join(scratch,'helpers.json'),TMPDIR:scratch,XDG_CACHE_HOME:scratch};delete env.ELECTRON_RUN_AS_NODE;
  const result=spawnSync(require('electron'),[__filename],{env,encoding:'utf8',timeout:40000});
  const line=result.stdout?.split('\n').find(value=>value.startsWith('VOICE_SERVICES_RESULTS='));
  test('online voice settings run in an isolated renderer without network or devices',()=>{assert.equal(result.error,undefined,result.stderr);assert.equal(result.status,0,result.stderr+'\n'+result.stdout);assert.ok(line);});
  for(const item of line?JSON.parse(line.slice('VOICE_SERVICES_RESULTS='.length)):[])test(item.name,()=>{if(item.error)assert.fail(item.error);});
}else{
  const {app,BrowserWindow,session}=require('electron'),scratch=process.env.CD_DATA_DIR;
  if(!scratch?.startsWith(tempRoot+path.sep))throw Error('Isolated profile required');app.setPath('userData',scratch);app.setPath('sessionData',scratch);
  setTimeout(()=>app.exit(1),30000).unref();
  app.whenReady().then(async()=>{session.defaultSession.webRequest.onBeforeRequest((d,done)=>done({cancel:!d.url.startsWith('data:')}));session.defaultSession.setPermissionRequestHandler((_w,_p,done)=>done(false));
    const win=new BrowserWindow({show:false,webPreferences:{nodeIntegration:true,contextIsolation:false,sandbox:false}});
    try{await win.loadURL('data:text/html,<html><body></body></html>');console.log('VOICE_SERVICES_RESULTS='+JSON.stringify(await win.webContents.executeJavaScript(`(${checks})(${JSON.stringify(root)})`)));app.exit(0);}catch(e){console.error(e);app.exit(1);}
  });
}
async function checks(root){
  const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
  const source=fs.readFileSync(path.join(root,'src/renderer/voice-services.js'),'utf8'),results=[];
  const tick=()=>new Promise(r=>setTimeout(r,0));
  async function until(fn){for(let i=0;i<100;i++){if(fn())return;await tick();}throw Error('UI did not settle');}
  async function check(name,run){
    const frame=document.createElement('iframe');document.body.append(frame);const w=frame.contentWindow,d=w.document;w.confirm=()=>true;w.crypto.randomUUID=()=>require('node:crypto').randomUUID();
    const calls=[],notices=[],confirmations=[];w.confirm=text=>{confirmations.push(text);return true;};let services=[],voices=[],operations=[];let saves=0,beforeGate=null,beginGate=null;
    const api={voiceAudioBeginListening:async()=>beginGate?beginGate:{ready:true},voiceOnlineServices:async()=>({version:1,services,baseRevision:"fixture-revision"}),voiceOnlineSaveServices:async payload=>{calls.push(['save',JSON.parse(JSON.stringify(payload))]);saves++;return {version:1,services:[]};},voiceOnlineCloneList:async()=>({voices,operations}),voiceOnlineCloneRemove:async value=>{calls.push(['remove',value]);return {status:'succeeded'};},voiceOnlineCloneRefresh:async value=>{calls.push(['refresh',value]);return {status:'unknown',notice:'待确认'};},voiceOnlineCloneActivate:async value=>{calls.push(['activate',value]);return {};},voiceOnlineConsole:async value=>calls.push(['console',value]),voiceOnlineCancel:async()=>calls.push(['cancel']),voiceOnlineCloneCreate:async value=>{calls.push(['create',{...value,sampleFirstByte:value.audio[0]}]);return {status:'succeeded'};}};
    w.VoiceMedia={create:()=>({cancelMicrophone(){},stopPlayback(){},dispose(){},startMicrophone:async()=>{calls.push(['microphone']);}})};
    w.eval(source);const ui=w.VoiceServices.create({api,container:d.body,onNotice:(...v)=>notices.push(v),beforeAction:async()=>{calls.push(['before']);if(beforeGate)await beforeGate;},onChanged:async()=>calls.push(['changed']),onAsrTest:async value=>calls.push(['asr-test',value]),onPreview:async value=>calls.push(['preview',value]),onTrainingPreview:async value=>calls.push(['training-preview',value]),onTrainingPreviewCancel:()=>calls.push(['training-cancel'])});
    const button=text=>[...d.querySelectorAll('button')].find(v=>v.textContent===text),input=name=>d.querySelector(`[aria-label="${name}"]`);
    try{await run({api,w,d,ui,calls,notices,confirmations,button,input,tick,until,setServices:value=>services=value,setClones:(v,o=[])=>{voices=v;operations=o;},saves:()=>saves,deferBegin:()=>{let resolve;beginGate=new Promise(r=>resolve=r);return resolve;},deferBefore:()=>{let resolve;beforeGate=new Promise(r=>resolve=r);return resolve;}});results.push({name});}catch(e){results.push({name,error:e.stack});}finally{ui.dispose();frame.remove();}
  }
  await check('new settings never request or display credentials and add distinct speech authentication',async h=>{
    await h.ui.refresh();assert.equal(h.saves(),0);h.button('添加千问语音').click();
    assert.equal(h.input('API Key').type,'password');assert.equal(h.input('API Key').value,'');h.input('工作空间 ID').value='fixture';h.input('API Key').value='SYNTHETIC-SPEECH-ONLY';h.button('保存并启用').click();await h.until(()=>h.saves()===1);
    const value=h.calls.find(v=>v[0]==='save')[1].services[0];assert.equal(value.vendor,'qwen');assert.equal(value.auth.apiKey,'SYNTHETIC-SPEECH-ONLY');assert.equal(value.enabled,true);await h.tick();assert.equal(h.d.body.textContent.includes('SYNTHETIC-SPEECH-ONLY'),false);
  });
  await check('editing preserves blank secret inputs and retains the complete service list',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',authMode:'api-key',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]},{id:'two',vendor:'doubao',enabled:false,configured:false,authMode:'api-key',ttsModel:'seed-tts-2.0-standard',clonedVoices:[]}]);await h.ui.refresh();h.button('编辑').click();h.button('保存并启用').click();await h.until(()=>h.saves()===1);
    const values=h.calls.find(v=>v[0]==='save')[1].services;assert.equal(values.length,2);assert.deepEqual(Object.keys(values[0].auth),['mode']);assert.deepEqual(values[1],{id:'two'});
  });
  await check('unconfirmed cloning cannot upload a sample and consent is stated beside the form',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',authMode:'api-key',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}]);await h.ui.refresh();h.button('复刻我的声音').click();await h.tick();
    assert.match(h.d.body.textContent,/本人同意/);assert.match(h.d.body.textContent,/上传/);h.button('上传并创建音色').click();await h.tick();assert.equal(h.calls.some(v=>v[0]==='create'),false);
  });
  await check('unactivated Doubao clone is not previewed or deleted through a misleading local action',async h=>{
    h.setServices([{id:'two',vendor:'doubao',enabled:true,configured:true,authMode:'api-key',ttsModel:'seed-tts-2.0-standard',clonedVoices:[]}]);h.setClones([{id:'CrabVoice_fixture',name:'我的音色',status:'ready',billingMode:'postpay',billingStatus:'unactivated',targetModel:'seed-tts-2.0-standard'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('确认激活费用'));
    assert.equal(h.button('试听').disabled,true);assert.equal(h.button('删除'),undefined);assert.match(h.d.body.textContent,/平台上的声音请到火山引擎控制台删除/);h.button('确认激活费用').click();await h.until(()=>h.calls.some(v=>v[0]==='activate'));assert.equal(h.calls.some(v=>v[0]==='preview'||v[0]==='remove'),false);assert.match(h.confirmations[0],/“试听”按钮会正式合成/);assert.match(h.confirmations[0],/“训练试听”只播放平台已生成的音频/);
  });
  await check('Doubao local removal requires explicit confirmation and states platform cleanup separately',async h=>{
    h.setServices([{id:'two',vendor:'doubao',enabled:true,configured:true}]);h.setClones([{id:'CrabVoice_fixture',name:'我的音色',status:'ready',billingMode:'prepay'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('移除本机记录'));
    h.w.confirm=message=>{h.confirmations.push(message);return false;};h.button('移除本机记录').click();await h.tick();assert.equal(h.calls.some(v=>v[0]==='remove'),false);
    assert.match(h.confirmations[0],/只移除.*本机/);assert.match(h.confirmations[0],/平台上的声音请到火山引擎控制台删除/);
    h.w.confirm=()=>true;h.button('移除本机记录').click();await h.until(()=>h.calls.some(v=>v[0]==='remove'));assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(v=>v[0]==='remove')[1])),{serviceId:'two',id:'CrabVoice_fixture',confirmed:true,localOnly:true});assert.equal(h.calls.some(v=>['create','activate','preview'].includes(v[0])),false);
    await h.until(()=>h.button('去火山引擎控制台'));h.button('去火山引擎控制台').click();await h.until(()=>h.calls.some(v=>v[0]==='console'));assert.equal(h.calls.find(v=>v[0]==='console')[1].purpose,'voices');
  });
  await check('closing manager during cleanup prevents late local removal',async h=>{
    h.setServices([{id:'two',vendor:'doubao',enabled:true,configured:true}]);h.setClones([{id:'CrabVoice_fixture',status:'ready',billingMode:'prepay'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('移除本机记录'));const resume=h.deferBefore();h.button('移除本机记录').click();await h.tick();h.ui.dispose();resume();await h.tick();await h.tick();assert.equal(h.calls.some(v=>v[0]==='remove'),false);
  });
  await check('ready unactivated Doubao offers platform training preview without formal synthesis or activation',async h=>{
    h.setServices([{id:'two',vendor:'doubao',enabled:true,configured:true,clonedVoices:[]}]);h.setClones([{id:'CrabVoice_fixture',status:'ready',billingMode:'postpay',billingStatus:'unactivated'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('确认激活费用'));
    assert.ok(h.button('训练试听'));assert.equal(h.button('训练试听').disabled,false);assert.equal(h.button('试听').disabled,true);assert.match(h.d.body.textContent,/训练试听.*平台提供/);assert.equal(h.d.body.textContent.includes('免费'),false);
    h.button('训练试听').click();await h.until(()=>h.calls.some(v=>v[0]==='training-preview'));assert.deepEqual(JSON.parse(JSON.stringify(h.calls.find(v=>v[0]==='training-preview')[1])),{serviceId:'two',id:'CrabVoice_fixture'});assert.equal(h.calls.some(v=>['before','preview','activate','create','remove'].includes(v[0])),false);
  });
  await check('training preview never enables unfinished clones or appears for Qwen',async h=>{
    h.setServices([{id:'two',vendor:'doubao',enabled:true,configured:true}]);h.setClones([{id:'CrabVoice_fixture',status:'deploying',billingMode:'postpay',billingStatus:'unactivated'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('确认激活费用'));assert.ok(h.button('训练试听'));assert.equal(h.button('训练试听').disabled,true);
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true}]);h.setClones([{id:'qwen_fixture',status:'ready',billingMode:'standard'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('删除'));assert.equal(h.button('训练试听'),undefined);assert.equal(h.button('试听').disabled,false);
  });
  await check('a late file selection cannot replace the most recently chosen clone sample',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',authMode:'api-key',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}]);await h.ui.refresh();h.button('复刻我的声音').click();await h.tick();const upload=h.input('上传 WAV 录音');
    let first;Object.defineProperty(upload,'files',{configurable:true,value:[{name:'first.wav',size:100,arrayBuffer:()=>new Promise(resolve=>first=resolve)}]});upload.dispatchEvent(new h.w.Event('change'));await h.tick();
    Object.defineProperty(upload,'files',{configurable:true,value:[{name:'second.wav',size:200,arrayBuffer:async()=>new h.w.Uint8Array([2,2]).buffer}]});upload.dispatchEvent(new h.w.Event('change'));await h.tick();first(new h.w.Uint8Array([1,1]).buffer);await h.tick();
    for(const name of ['确认本人授权','同意上传录音','接受平台费用'])h.input(name).checked=true;h.button('上传并创建音色').click();await h.until(()=>h.calls.some(v=>v[0]==='create'));
    assert.equal(h.calls.find(v=>v[0]==='create')[1].sampleFirstByte,2);
  });
  await check('closing the panel while cleanup is pending never saves credentials afterward',async h=>{
    await h.ui.refresh();h.button('添加千问语音').click();h.input('工作空间 ID').value='fixture';h.input('API Key').value='SYNTHETIC-SPEECH-ONLY';const resume=h.deferBefore();h.button('保存并启用').click();await h.tick();h.ui.dispose();resume();await h.tick();await h.tick();assert.equal(h.saves(),0);
  });
  await check('closing a clone manager before cleanup completes prevents a later platform deletion',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',authMode:'api-key',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}]);h.setClones([{id:'qwen-fixture',name:'我的音色',status:'ready',billingMode:'standard',billingStatus:'unknown',targetModel:'qwen-audio-3.1-tts-flash'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('删除'));const resume=h.deferBefore();h.button('删除').click();await h.tick();h.ui.dispose();resume();await h.tick();await h.tick();assert.equal(h.calls.some(v=>v[0]==='remove'),false);
  });
  await check('stopping while microphone authorization is pending cannot begin clone recording afterward',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true,region:'cn-beijing',workspaceId:'fixture',authMode:'api-key',ttsModel:'qwen-audio-3.1-tts-flash',clonedVoices:[]}]);await h.ui.refresh();h.button('复刻我的声音').click();await h.tick();const resume=h.deferBegin();h.button('开始录制').click();await h.tick();h.button('停止本次操作').click();await h.tick();resume({ready:true});await h.tick();await h.tick();assert.equal(h.calls.some(v=>v[0]==='microphone'),false);
  });
  await check('G7 a clone removed by another window refreshes the visible list with an explicit notice',async h=>{
    h.setServices([{id:'one',vendor:'qwen',enabled:true,configured:true}]);h.setClones([{id:'qwen-fixture',name:'我的音色',status:'ready'}]);await h.ui.refresh();h.button('管理音色').click();await h.until(()=>h.button('删除'));
    h.api.voiceOnlineCloneRemove=async()=>{h.setClones([]);return {error:'这个音色已经移除了',code:'VOICE_CLONE_REMOVED'};};h.button('删除').click();await h.until(()=>h.d.body.textContent.includes('还没有复刻音色'));assert.equal(h.button('删除'),undefined);assert.ok(h.notices.some(v=>v[0]==='这个音色已经移除了'));
  });
  await check('8.4 compatible speech setup and per-service tests do not expose credentials',async h=>{
    await h.ui.refresh();h.button('添加 OpenAI 兼容语音').click();h.input('接口地址').value='https://example.invalid/v1';h.input('API Key').value='SYNTHETIC-CREDENTIAL';h.input('识别模型').value='fixture-asr';
    h.button('保存并启用').click();await h.until(()=>h.calls.some(c=>c[0]==='save'));
    const saved=h.calls.find(c=>c[0]==='save')[1].services[0];assert.equal(saved.vendor,'openai-compatible');assert.equal(saved.asrModel,'fixture-asr');
    h.setServices([{id:'compat',vendor:'openai-compatible',enabled:true,configured:true,baseUrl:'https://example.invalid/v1',asrModel:'fixture-asr',ttsModel:'fixture-tts',ttsVoice:'alloy',authMode:'api-key'}]);await h.ui.refresh();
    assert.ok(!h.d.body.textContent.includes('SYNTHETIC-CREDENTIAL'));h.button('测试识别').click();await h.until(()=>h.calls.some(c=>c[0]==='asr-test'));h.button('测试朗读').click();await h.until(()=>h.calls.some(c=>c[0]==='preview'));
  });
  await check('8.4 MiniMax setup offers TTS test without suggesting unsupported recognition',async h=>{
    await h.ui.refresh();h.button('添加 MiniMax 朗读').click();h.input('API Key').value='SYNTHETIC-CREDENTIAL';h.button('保存并启用').click();await h.until(()=>h.calls.some(c=>c[0]==='save'));
    const saved=h.calls.find(c=>c[0]==='save')[1].services[0];assert.equal(saved.vendor,'minimax');assert.equal(saved.region,'cn');assert.equal(saved.asrModel,'');
    h.setServices([{id:'minimax-fixture',vendor:'minimax',enabled:true,configured:true,region:'cn',ttsModel:'speech-2.8-hd',ttsVoice:'male-qn-qingse',authMode:'api-key'}]);await h.ui.refresh();
    assert.equal(h.button('测试识别').disabled,true);h.button('测试朗读').click();await h.until(()=>h.calls.some(c=>c[0]==='preview'));
  });
  await check('8.4 Tencent credentials are masked and only recognition can be tested',async h=>{
    await h.ui.refresh();h.button('添加腾讯云识别').click();assert.equal(h.input('SecretId').type,'password');assert.equal(h.input('SecretKey').type,'password');
    h.input('SecretId').value='SYNTHETIC-ID';h.input('SecretKey').value='SYNTHETIC-SECRET';h.button('保存并启用').click();await h.until(()=>h.calls.some(c=>c[0]==='save'));
    const saved=h.calls.find(c=>c[0]==='save')[1].services[0];assert.equal(saved.vendor,'tencent');assert.equal(saved.auth.mode,'tencent-secret');
    h.setServices([{id:'tencent-fixture',vendor:'tencent',enabled:true,configured:true,asrModel:'16k_zh',ttsModel:'',ttsVoice:'',authMode:'tencent-secret'}]);await h.ui.refresh();
    assert.equal(h.button('测试朗读').disabled,true);h.button('测试识别').click();await h.until(()=>h.calls.some(c=>c[0]==='asr-test'));assert.ok(!h.d.body.textContent.includes('SYNTHETIC-SECRET'));
  });
  await check('8.4 Xunfei setup masks its credentials and offers recognition test',async h=>{
    await h.ui.refresh();h.button('添加讯飞听写').click();for(const name of ['AppID','API Key','API Secret']){assert.equal(h.input(name).type,'password');h.input(name).value='SYNTHETIC-'+name;}
    h.button('保存并启用').click();await h.until(()=>h.calls.some(c=>c[0]==='save'));const saved=h.calls.find(c=>c[0]==='save')[1].services[0];assert.equal(saved.vendor,'xfyun');assert.equal(saved.auth.mode,'xfyun-key');
    h.setServices([{id:'xfyun-fixture',vendor:'xfyun',enabled:true,configured:true,asrModel:'iat',ttsModel:'',ttsVoice:'',authMode:'xfyun-key'}]);await h.ui.refresh();
    assert.equal(h.button('测试朗读').disabled,true);h.button('测试识别').click();await h.until(()=>h.calls.some(c=>c[0]==='asr-test'));assert.ok(!h.d.body.textContent.includes('SYNTHETIC-'));
  });
  return results;
}
