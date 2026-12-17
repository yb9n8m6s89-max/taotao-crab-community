'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createVoicePreferences}=require('../src/voice/preferences');
const {onlinePreferencePatch}=require('../src/voice/preferences');
const defaults={recognition:'whisper',engine:'edge',voice:'',fallbackVoice:'',rate:1,volume:1,muted:false,autoSend:false,silenceMs:1000,interruptSpeech:true,asrServiceId:'',ttsServiceId:'',version:3,continuous:true,fastResponse:true,chatModelKey:'',shortcut:'Alt+Space',shortcutEnabled:true,orbSize:'small',hud:true,reducedMotion:false,executionMode:'acceptEdits',destinationMode:'new-window',rendererMigrated:false,announceEvents:true};
function fixture(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'voice-prefs-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {dir,file:path.join(dir,'voice-preferences.json')};}
test('new preferences use safe defaults and do not create files or enable listening',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});assert.deepEqual(store.get(),defaults);assert.equal(store.getWarning(),null);assert.equal(fs.existsSync(f.file),false);
  const copy=store.get();copy.autoSend=true;assert.equal(store.get().autoSend,false);
});
test('old complete preferences migrate once to disk and preserve explicit local engine choices',t=>{
  const f=fixture(t),old={recognition:'mac',engine:'mac',voice:'',fallbackVoice:'',rate:1,volume:1,muted:false,autoSend:true,silenceMs:1800,interruptSpeech:true};
  fs.writeFileSync(f.file,JSON.stringify(old));
  const store=createVoicePreferences({file:f.file});
  assert.equal(store.get().recognition,'mac');assert.equal(store.get().engine,'mac');assert.equal(store.get().autoSend,true);
  assert.equal(store.get().silenceMs,1800); // 旧设置保留已设值
  assert.equal(store.getWarning(),null);
  const onDisk=JSON.parse(fs.readFileSync(f.file,'utf8'));
  assert.equal(onDisk.version,3);assert.equal(onDisk.engine,'mac'); // 迁移已原子写回
  assert.equal(JSON.parse(fs.readFileSync(f.file+'.bak','utf8')).engine,'mac'); // 备份留旧值
  assert.equal(createVoicePreferences({file:f.file}).get().engine,'mac'); // 二次打开不再变化
});
test('online preference requires a safe service identifier and never stores credentials',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});assert.throws(()=>store.set({recognition:'online'}));assert.throws(()=>store.set({engine:'online',ttsServiceId:'https://invalid.test'}));
  store.set({recognition:'online',asrServiceId:'qwen-fixture',engine:'online',ttsServiceId:'qwen-fixture',voice:'x'.repeat(256)});assert.equal(store.get().engine,'online');
  store.set({engine:'mac',voice:''});assert.equal(store.get().ttsServiceId,'qwen-fixture');assert.throws(()=>store.set({auth:{apiKey:'fixture'}}));
});
test('newly enabled online services become default once, while later explicit local choices persist',()=>{
  const enabled={id:'qwen-fixture',enabled:true,auth:{mode:'api-key',apiKey:'fixture'}},next={services:[enabled]};
  assert.deepEqual(onlinePreferencePatch(undefined,next,defaults),{recognition:'online',engine:'online',asrServiceId:'qwen-fixture',ttsServiceId:'qwen-fixture',voice:''});
  assert.deepEqual(onlinePreferencePatch(next,next,{...defaults,recognition:'mac',engine:'mac'}),{});
  assert.deepEqual(onlinePreferencePatch(next,{services:[]},{...defaults,recognition:'online',engine:'online',asrServiceId:'qwen-fixture',ttsServiceId:'qwen-fixture'}),{recognition:'whisper',asrServiceId:'',engine:'mac',ttsServiceId:'',voice:''});
});
test('validated partial updates persist all preferences privately and preserve a valid backup',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});
  assert.deepEqual(store.set({engine:'mac',voice:'Tingting (Enhanced)',rate:1.4,volume:0.25}),{...defaults,engine:'mac',voice:'Tingting (Enhanced)',rate:1.4,volume:0.25});
  store.set({autoSend:true,silenceMs:1000,interruptSpeech:true});
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);assert.equal(fs.statSync(f.file+'.bak').mode&0o777,0o600);
  assert.equal(JSON.parse(fs.readFileSync(f.file+'.bak')).autoSend,false);assert.deepEqual(createVoicePreferences({file:f.file}).get(),store.get());
});
test('invalid preference patches fail without changing memory, disk, or adding secrets',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});store.set({rate:1.2});const before=fs.readFileSync(f.file,'utf8');
  for(const value of [null,[],3,{apiKey:'synthetic-key'},{recognition:'cloud'},{engine:'other'},{rate:0.49},{rate:2.01},{rate:'1'},{volume:-1},{volume:NaN},{muted:'true'},{autoSend:1},{silenceMs:999},{silenceMs:10001},{silenceMs:1800.5},{interruptSpeech:null},{voice:'--option'},{voice:'bad\nvoice'},{voice:'x'.repeat(161)}]){
    assert.throws(()=>store.set(value),e=>e.code==='VOICE_PREFERENCES_INVALID'&&!e.message.includes('synthetic'));assert.equal(fs.readFileSync(f.file,'utf8'),before);assert.equal(store.get().rate,1.2);
  }
});
test('valid boundaries and empty automatic voice selections round-trip',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});
  for(const patch of [{rate:0.5,volume:0,silenceMs:1000},{rate:2,volume:1,silenceMs:10000},{recognition:'mac',voice:'',fallbackVoice:'',muted:true}])store.set(patch);
  assert.deepEqual(createVoicePreferences({file:f.file}).get(),store.get());
});
test('corrupted primary recovers only a validated backup and reports a fixed warning',t=>{
  const f=fixture(t),warnings=[];fs.writeFileSync(f.file,'{broken synthetic-key');fs.writeFileSync(f.file+'.bak',JSON.stringify({...defaults,engine:'mac'}));
  const store=createVoicePreferences({file:f.file,onWarning:w=>warnings.push(w)});assert.equal(store.get().engine,'mac');assert.match(store.getWarning(),/备份/);assert.equal(warnings.length,1);assert.doesNotMatch(warnings[0],/synthetic|voice-prefs/);
  store.set({rate:1.3});assert.equal(store.getWarning(),null);assert.equal(JSON.parse(fs.readFileSync(f.file+'.bak')).engine,'mac');
});
test('null, arrays, incomplete schemas and oversized files fail closed with a visible warning',t=>{
  for(const content of ['null','[]','"string"','{"autoSend":true}',JSON.stringify({...defaults,token:'synthetic-key'}),' '.repeat(17000)]){
    const f=fixture(t);fs.writeFileSync(f.file,content);fs.writeFileSync(f.file+'.bak','invalid');const store=createVoicePreferences({file:f.file});
    assert.deepEqual(store.get(),defaults);assert.match(store.getWarning(),/损坏|无法读取/);assert.equal(store.get().autoSend,false);assert.equal(store.get().interruptSpeech,true);
  }
});
test('missing primary with corrupt backup is diagnosed rather than treated as a new installation',t=>{
  const f=fixture(t);fs.writeFileSync(f.file+'.bak','null');const store=createVoicePreferences({file:f.file});assert.deepEqual(store.get(),defaults);assert.ok(store.getWarning());
});
test('existing settings and backup permissions are repaired to 0600',t=>{
  const f=fixture(t);for(const file of [f.file,f.file+'.bak'])fs.writeFileSync(file,JSON.stringify(defaults),{mode:0o644});
  createVoicePreferences({file:f.file});assert.equal(fs.statSync(f.file).mode&0o777,0o600);assert.equal(fs.statSync(f.file+'.bak').mode&0o777,0o600);
});
test('links are neither read nor chmodded and cannot be overwritten through settings writes',t=>{
  for(const kind of ['symlink','hardlink']){
    const f=fixture(t),outside=path.join(f.dir,'outside');fs.writeFileSync(outside,JSON.stringify({...defaults,autoSend:true}),{mode:0o644});
    if(kind==='symlink')fs.symlinkSync(outside,f.file);else fs.linkSync(outside,f.file);
    const store=createVoicePreferences({file:f.file});assert.deepEqual(store.get(),defaults);assert.ok(store.getWarning());assert.equal(fs.statSync(outside).mode&0o777,0o644);
    assert.throws(()=>store.set({rate:1.2}),e=>e.code==='VOICE_PREFERENCES_STORAGE');assert.equal(JSON.parse(fs.readFileSync(outside)).autoSend,true);
  }
});
test('failed atomic publication retains prior in-memory and on-disk preferences',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});store.set({rate:1.2});const rename=fs.renameSync;
  try{fs.renameSync=(from,to)=>{if(to===f.file)throw Error('synthetic /private/path');return rename(from,to);};assert.throws(()=>store.set({rate:1.5}),e=>e.code==='VOICE_PREFERENCES_STORAGE'&&!e.message.includes('synthetic'));}
  finally{fs.renameSync=rename;}
  assert.equal(store.get().rate,1.2);assert.equal(JSON.parse(fs.readFileSync(f.file)).rate,1.2);assert.ok(fs.readdirSync(f.dir).every(name=>!name.endsWith('.tmp')));
});
test('v1 and v0 legacy files validate under their own contract and never lose saved settings',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});
  // v1（12 键）：旧默认音色/引擎/静音等全部保留，补齐 v2 字段并立即原子写回
  const v1={recognition:'mac',engine:'edge',voice:'晓晓',fallbackVoice:'Meijia',rate:1.3,volume:0.4,muted:true,autoSend:true,silenceMs:3000,interruptSpeech:false,asrServiceId:'qwen-fixture',ttsServiceId:'qwen-fixture'};
  fs.writeFileSync(f.file,JSON.stringify(v1));
  const migrated=createVoicePreferences({file:f.file,onWarning:()=>{}});
  assert.deepEqual(migrated.get(),{...v1,version:3,continuous:true,fastResponse:true,chatModelKey:'',shortcut:'Alt+Space',shortcutEnabled:true,orbSize:'small',hud:true,reducedMotion:false,executionMode:'acceptEdits',destinationMode:'new-window',rendererMigrated:false,announceEvents:true,interruptSpeech:true});
  assert.equal(JSON.parse(fs.readFileSync(f.file+'.bak')).voice,'晓晓'); // 备份保留原值
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);
  // v0（10 键，无服务 id）
  const f0=fixture(t),v0={recognition:'mac',engine:'mac',voice:'Tingting',fallbackVoice:'',rate:1,volume:1,muted:false,autoSend:false,silenceMs:1800,interruptSpeech:false};
  fs.writeFileSync(f0.file,JSON.stringify(v0));
  const migrated0=createVoicePreferences({file:f0.file});
  assert.equal(migrated0.get().voice,'Tingting');assert.equal(migrated0.get().asrServiceId,'');assert.equal(migrated0.get().version,3);
  // 旧文件缺 v2 键绝不能被当成损坏（v0 带 interruptSpeech:false → 一次性迁移提示）
  assert.match(migrated0.getWarning(),/声音打断朗读/);
  // 迁移一次后 interruptSpeech=false 持久保留，不再被反复打开
  migrated0.set({interruptSpeech:false});
  assert.equal(createVoicePreferences({file:f0.file}).get().interruptSpeech,false);
  // 迁移提示只出现一次
  const f1=fixture(t);fs.writeFileSync(f1.file,JSON.stringify({...v1,interruptSpeech:false}));
  const notices=[];createVoicePreferences({file:f1.file,onWarning:w=>notices.push(w)});
  assert.deepEqual(notices,['已为你打开「声音打断朗读」，可在语音设置里关闭']);
});
test('saved v2 preferences migrate orbSize to small exactly once; deliberate sizes survive reload (10.3)',t=>{
  const f=fixture(t),v2={...defaults,version:2,orbSize:'large',autoSend:true,silenceMs:4200,rate:1.3,voice:'晓晓'};
  fs.writeFileSync(f.file,JSON.stringify(v2));
  const store=createVoicePreferences({file:f.file});
  assert.equal(store.get().orbSize,'small');assert.equal(store.get().version,3); // 已保存的 large 一次性改为小
  assert.equal(store.get().autoSend,true);assert.equal(store.get().silenceMs,4200);assert.equal(store.get().rate,1.3);assert.equal(store.get().voice,'晓晓'); // 无关设置全部保留
  const onDisk=JSON.parse(fs.readFileSync(f.file,'utf8'));
  assert.equal(onDisk.version,3);assert.equal(onDisk.orbSize,'small');
  const backup=JSON.parse(fs.readFileSync(f.file+'.bak','utf8'));
  assert.equal(backup.version,2);assert.equal(backup.orbSize,'large'); // 备份保留迁移前原值
  assert.equal(fs.statSync(f.file).mode&0o777,0o600);assert.equal(fs.statSync(f.file+'.bak').mode&0o777,0o600);
  // 迁移一次后自选 medium/large 不再被改动（重启同样保留）
  store.set({orbSize:'medium'});
  const reopened=createVoicePreferences({file:f.file});
  assert.equal(reopened.get().orbSize,'medium');assert.equal(reopened.get().version,3);
  assert.equal(JSON.parse(fs.readFileSync(f.file,'utf8')).orbSize,'medium');
  // 已保存的 medium 同样一次性改为 small
  const f2=fixture(t);fs.writeFileSync(f2.file,JSON.stringify({...v2,orbSize:'medium'}));
  const store2=createVoicePreferences({file:f2.file});
  assert.equal(store2.get().orbSize,'small');
  // 迁移后的 v3 文件二次打开不再有任何写回（幂等）
  const before=fs.readFileSync(f.file,'utf8');
  createVoicePreferences({file:f.file});
  assert.equal(fs.readFileSync(f.file,'utf8'),before);
});
test('pre-13A v2/v3 files without announceEvents keep every saved setting and only gain announceEvents:true',t=>{
  const {announceEvents,...preAnnounce}=defaults;
  const saved={...preAnnounce,engine:'mac',voice:'Tingting',fallbackVoice:'Meijia',rate:1.4,volume:0.3,muted:true,autoSend:true,silenceMs:2600,
    continuous:false,fastResponse:false,shortcut:'Ctrl+Shift+V',shortcutEnabled:false,hud:false,reducedMotion:true,executionMode:'follow-global',destinationMode:'ask',rendererMigrated:true};
  // 真实旧 v3：所有已存设置原样保留（含 large 光球），补 announceEvents 并带备份写回
  const f3=fixture(t),v3={...saved,version:3,orbSize:'large'};
  fs.writeFileSync(f3.file,JSON.stringify(v3));
  const store3=createVoicePreferences({file:f3.file});
  assert.equal(store3.getWarning(),null);
  assert.deepEqual(store3.get(),{...v3,announceEvents:true});
  assert.deepEqual(JSON.parse(fs.readFileSync(f3.file,'utf8')),{...v3,announceEvents:true});
  assert.deepEqual(JSON.parse(fs.readFileSync(f3.file+'.bak','utf8')),v3);
  assert.deepEqual(createVoicePreferences({file:f3.file}).get(),{...v3,announceEvents:true});
  // 真实旧 v2：只有 orbSize 按 10.3 规则改为 small，其余照旧
  const f2=fixture(t),v2={...saved,version:2,orbSize:'large'};
  fs.writeFileSync(f2.file,JSON.stringify(v2));
  const store2=createVoicePreferences({file:f2.file});
  assert.equal(store2.getWarning(),null);
  assert.deepEqual(store2.get(),{...v2,version:3,orbSize:'small',announceEvents:true});
  assert.deepEqual(JSON.parse(fs.readFileSync(f2.file+'.bak','utf8')),v2);
});
test('pre-13A shape is still validated field by field: bad booleans, extras or version fail closed',t=>{
  const {validVoicePreferences}=require('../src/voice/preferences');
  const {announceEvents,...preAnnounce}=defaults;
  assert.equal(validVoicePreferences(preAnnounce),true);
  assert.equal(validVoicePreferences({...preAnnounce,version:2}),true);
  for(const bad of [{continuous:'yes'},{executionMode:'bypassPermissions'},{version:999},{version:1},{hud:1},{rendererMigrated:null},
    {orbSize:'huge'},{destinationMode:'cloud'},{shortcut:'bad key'},{chatModelKey:null}]){
    assert.equal(validVoicePreferences({...preAnnounce,...bad}),false,JSON.stringify(bad));
    assert.equal(validVoicePreferences({...defaults,...bad}),false,JSON.stringify(bad));
    const f=fixture(t);fs.writeFileSync(f.file,JSON.stringify({...preAnnounce,...bad,autoSend:true}));
    const store=createVoicePreferences({file:f.file});
    assert.deepEqual(store.get(),defaults);assert.match(store.getWarning(),/损坏|无法读取/);
  }
});
test('v2 schema validates every new key and renderer migration is persisted exactly once',t=>{
  const f=fixture(t),store=createVoicePreferences({file:f.file});
  for(const patch of [{orbSize:'huge'},{executionMode:'bypass'},{destinationMode:'cloud'},{shortcut:'bad key'},{chatModelKey:null},{shortcutEnabled:'yes'},{version:3},{version:2}])
    assert.throws(()=>store.set(patch),e=>e.code==='VOICE_PREFERENCES_INVALID');
  store.set({orbSize:'small',shortcut:'Ctrl+Shift+V'});
  // 首次迁移生效并封存（含空 patch）；重启后仍是 no-op
  assert.deepEqual(store.migrateRenderer({continuous:false,fastResponse:false,silenceMs:3000}),{...store.get(),continuous:false,fastResponse:false,silenceMs:3000});
  assert.equal(store.get().rendererMigrated,true);
  assert.deepEqual(store.migrateRenderer({continuous:true}),store.get()); // 再调用被忽略
  const reopened=createVoicePreferences({file:f.file});
  assert.equal(reopened.get().rendererMigrated,true);
  assert.deepEqual(reopened.migrateRenderer({continuous:true}),reopened.get()); // 跨进程一次性
  // 空 patch 也封存
  const f2=fixture(t),store2=createVoicePreferences({file:f2.file});
  store2.migrateRenderer({});
  assert.equal(createVoicePreferences({file:f2.file}).get().rendererMigrated,true);
  // 无效 patch 抛错且不封存
  const f3=fixture(t),store3=createVoicePreferences({file:f3.file});
  assert.throws(()=>store3.migrateRenderer({continuous:'yes'}),e=>e.code==='VOICE_PREFERENCES_INVALID');
  assert.throws(()=>store3.migrateRenderer({evil:1}),e=>e.code==='VOICE_PREFERENCES_INVALID');
  assert.equal(createVoicePreferences({file:f3.file}).get().rendererMigrated,false);
  // 保存失败不能吞掉或假报成功
  const f4=fixture(t),store4=createVoicePreferences({file:f4.file});
  fs.mkdirSync(f4.file); // 占位成目录，写入必失败
  assert.throws(()=>store4.migrateRenderer({continuous:false}),e=>e.code==='VOICE_PREFERENCES_STORAGE');
  assert.equal(createVoicePreferences({file:f4.file}).get().rendererMigrated,false);
});
test('unknown extra keys make the whole file invalid instead of leaking through get()',t=>{
  const {validVoicePreferences}=require('../src/voice/preferences');
  assert.equal(validVoicePreferences({...defaults,token:'synthetic-key'}),false);
  assert.equal(validVoicePreferences({...defaults,extra:{nested:1}}),false);
  assert.equal(validVoicePreferences(defaults),true);
});
test('legacy migration that cannot persist reports the failure instead of staying silent',t=>{
  const f=fixture(t),v1={recognition:'mac',engine:'mac',voice:'晓晓',fallbackVoice:'',rate:1,volume:1,muted:false,autoSend:false,silenceMs:1800,interruptSpeech:true};
  fs.writeFileSync(f.file,JSON.stringify(v1));
  fs.mkdirSync(f.file+'.bak'); // 备份位置被目录占位：迁移写回必然失败
  const notices=[];const store=createVoicePreferences({file:f.file,onWarning:w=>notices.push(w)});
  assert.equal(store.get().engine,'mac');assert.equal(store.get().version,3); // 内存迁移仍可用
  assert.ok(notices.some(w=>w.includes('迁移未能保存')),JSON.stringify(notices));
  assert.equal(JSON.parse(fs.readFileSync(f.file,'utf8')).interruptSpeech,true); // 磁盘保持旧值
});
test('8.4 an ASR-only or TTS-only service never silently selects an unsupported capability',()=>{
  const defaults={recognition:'mac',engine:'mac',asrServiceId:'',ttsServiceId:'',voice:''};
  const asr={id:'asr-only',vendor:'openai-compatible',enabled:true,auth:{mode:'api-key',apiKey:'fixture'},asrModel:'model',ttsModel:'',ttsVoice:''};
  const tts={id:'tts-only',vendor:'openai-compatible',enabled:true,auth:{mode:'api-key',apiKey:'fixture'},asrModel:'',ttsModel:'model',ttsVoice:'voice'};
  const tencent={id:'tencent-asr',vendor:'tencent',enabled:true,auth:{mode:'tencent-secret',secretId:'fixture-id',secretKey:'fixture-key'},asrModel:'16k_zh',ttsModel:'',ttsVoice:''};
  const xfyun={id:'xfyun-asr',vendor:'xfyun',enabled:true,auth:{mode:'xfyun-key',appId:'fixture-app',apiKey:'fixture-key',apiSecret:'fixture-secret'},asrModel:'iat',ttsModel:'',ttsVoice:''};
  assert.deepEqual(onlinePreferencePatch(undefined,{services:[asr]},defaults),{recognition:'online',asrServiceId:'asr-only'});
  assert.deepEqual(onlinePreferencePatch(undefined,{services:[tts]},defaults),{engine:'online',ttsServiceId:'tts-only',voice:''});
  assert.deepEqual(onlinePreferencePatch(undefined,{services:[tencent]},defaults),{recognition:'online',asrServiceId:'tencent-asr'});
  assert.deepEqual(onlinePreferencePatch(undefined,{services:[xfyun]},defaults),{recognition:'online',asrServiceId:'xfyun-asr'});
  assert.deepEqual(onlinePreferencePatch({services:[asr]},{services:[]},{...defaults,recognition:'online',asrServiceId:'asr-only'}),{recognition:'whisper',asrServiceId:''});
});
