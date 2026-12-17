'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const filename=path.resolve(__dirname,'../src/voice/local-audio.js');
const EDGE='Name                               Gender    ContentCategories\n---------------------------------  --------  -----------------\nzh-CN-XiaoxiaoNeural                Female    General\nzh-HK-WanLungNeural                 Male      General\nzh-TW-HsiaoChenNeural               Female    General\nen-US-AriaNeural                    Female    General\n';
const MAC='Tingting (Enhanced)  zh_CN    # 你好。\nSinji                zh_HK    # 你好。\nMeijia               zh_TW    # 您好。\nAlex                 en_US    # Hello.\n';
const WAV=Buffer.from('RIFF0000WAVEfixture-audio'),MP3=Buffer.from('ID3fixture-audio');
function create(options){assert.ok(fs.existsSync(filename),'local audio must be implemented');return require(filename).createLocalAudio(options);}
function fixture(t,custom={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'voice-audio-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const directory=path.join(root,'audio'),calls=[];
  const run=async(command,args,options)=>{
    calls.push({command,args,options});
    if(args.includes('--list-voices'))return {stdout:Buffer.from(EDGE)};
    if(args[0]==='-v'&&args[1]==='?')return {stdout:Buffer.from(MAC)};
    const output=command==='/fixture/edge'?args[args.indexOf('--write-media')+1]:command==='/fixture/say'?args[args.indexOf('-o')+1]:args.at(-1);
    assert.equal(fs.statSync(output).mode&0o777,0o600);
    fs.writeFileSync(output,command==='/fixture/edge'?MP3:WAV);return {stdout:Buffer.alloc(0)};
  };
  const options={directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run,...custom};
  return {root,directory,calls,run,audio:create(options),empty(){assert.deepEqual(fs.existsSync(directory)?fs.readdirSync(directory):[],[]);}};
}
test('local voice menus parse live Chinese variants and do not invent Mac genders',async t=>{
  const h=fixture(t),edge=await h.audio.listVoices('edge'),mac=await h.audio.listVoices('mac');
  assert.deepEqual(edge.map(v=>[v.id,v.locale,v.gender]),[['zh-CN-XiaoxiaoNeural','zh-CN','female'],['zh-HK-WanLungNeural','zh-HK','male'],['zh-TW-HsiaoChenNeural','zh-TW','female']]);
  assert.deepEqual(mac.map(v=>[v.id,v.locale,v.gender]),[['Tingting (Enhanced)','zh-CN','unknown'],['Sinji','zh-HK','unknown'],['Meijia','zh-TW','unknown']]);assert.equal(fs.existsSync(h.directory),false);
});
test('voice menus are refreshed instead of returning a hardcoded or stale voice list',async t=>{
  let count=0;const h=fixture(t,{run:async()=>({stdout:Buffer.from(++count===1?EDGE:'zh-CN-NewVoiceNeural Male General\n')})});
  assert.equal((await h.audio.listVoices('edge'))[0].id,'zh-CN-XiaoxiaoNeural');assert.deepEqual((await h.audio.listVoices('edge')).map(v=>v.id),['zh-CN-NewVoiceNeural']);
});
test('edge synthesis defaults to live Xiaoxiao, keeps text off argv, and removes private files before returning',async t=>{
  const h=fixture(t),text='你好，桃桃。$(private-command)';let sawText=false;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
    if(command==='/fixture/edge'&&!args.includes('--list-voices')){assert.ok(!args.includes(text));const file=args[args.indexOf('--file')+1];assert.equal(fs.readFileSync(file,'utf8'),text);assert.equal(fs.statSync(file).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);sawText=true;}
    return h.run(command,args,options);
  }});
  const out=await audio.synthesize({text,engine:'edge',rate:1.5,volume:0.25});assert.equal(sawText,true);assert.equal(out.voice,'zh-CN-XiaoxiaoNeural');assert.equal(out.engine,'edge');assert.equal(out.usedFallback,false);assert.equal(out.mime,'audio/mpeg');assert.deepEqual(out.bytes,MP3);assert.match(out.id,/^[a-f0-9-]{36}$/);assert.ok(h.calls.some(c=>c.args.includes('--rate=+50%')));assert.ok(!h.calls.some(c=>c.args.some(a=>a.includes('-75%'))));h.empty();
});
test('Mac synthesis always writes AIFF then converts WAV rather than speaking directly',async t=>{
  const h=fixture(t),out=await h.audio.synthesize({text:'你好，桃桃。',engine:'mac',voice:'Sinji'});const say=h.calls.find(c=>c.command==='/fixture/say'&&c.args[1]!=='?'),convert=h.calls.find(c=>c.command==='/fixture/afconvert');
  assert.ok(say.args.includes('-o')&&say.args.includes('-f'));assert.ok(say.args[say.args.indexOf('-o')+1].endsWith('.aiff'));assert.deepEqual(convert.args.slice(0,4),['-f','WAVE','-d','LEI16']);assert.equal(out.mime,'audio/wav');assert.equal(out.voice,'Sinji');assert.equal(out.usedFallback,false);h.empty();
});
for(const phase of ['list','synthesize'])test('edge '+phase+' failure falls back to an installed Chinese Mac voice',async t=>{
  const h=fixture(t);const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{if(command==='/fixture/edge'&&(phase==='list'||!args.includes('--list-voices')))throw Error('private upstream key');return h.run(command,args,opts);}});
  const out=await audio.synthesize({text:'你好。',engine:'edge',fallbackVoice:'Meijia'});assert.equal(out.engine,'mac');assert.equal(out.voice,'Meijia');assert.equal(out.usedFallback,true);assert.ok(out.notice);assert.doesNotMatch(out.notice,/private|key/);h.empty();
});
test('cancelled speech never falls back and removes its private temporary files',async t=>{
  const h=fixture(t),abort=new AbortController();let macCalls=0;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{if(command==='/fixture/say')macCalls++;if(!args.includes('--list-voices')){abort.abort();throw Object.assign(Error('private'),{name:'AbortError'});}return h.run(command,args,opts);}});
  await assert.rejects(audio.synthesize({text:'你好。',engine:'edge',signal:abort.signal}),e=>e.name==='AbortError');assert.equal(macCalls,0);h.empty();
});
test('invalid text, engine, rates and volumes do not invoke any voice tool',async t=>{
  const h=fixture(t);for(const value of [{text:''},{text:'x'.repeat(16001)},{rate:Infinity},{rate:0.49},{rate:2.01},{volume:-0.1},{volume:1.01},{engine:'other'},{voice:'bad\nvoice'}])await assert.rejects(h.audio.synthesize({text:'你好。',engine:'mac',...value}));assert.equal(h.calls.length,0);h.empty();
});
test('oversized or substituted generated audio is rejected without reading outside files',async t=>{
  for(const kind of ['oversize','symlink']){const h=fixture(t),outside=path.join(h.root,'do-not-read');fs.writeFileSync(outside,WAV);
    const audio=create({directory:h.directory,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{if(command!=='/fixture/afconvert')return h.run(command,args,opts);const out=args.at(-1);if(kind==='oversize')fs.truncateSync(out,8*1024*1024+1);else{fs.unlinkSync(out);fs.symlinkSync(outside,out);}return {stdout:Buffer.alloc(0)};}});
    await assert.rejects(audio.synthesize({text:'你好。',engine:'mac'}));h.empty();assert.deepEqual(fs.readFileSync(outside),WAV);
  }
});
test('concurrent speech requests own separate files and results',async t=>{
  const h=fixture(t);const results=await Promise.all([h.audio.synthesize({text:'第一句。',engine:'mac'}),h.audio.synthesize({text:'第二句。',engine:'mac'})]);assert.notEqual(results[0].id,results[1].id);const paths=h.calls.filter(c=>c.command==='/fixture/say'&&c.args[1]!=='?').map(c=>c.args[c.args.indexOf('-f')+1]);assert.equal(new Set(paths).size,2);h.empty();
});
test('missing Chinese voices and tool failure return fixed safe errors and no leaked temporary files',async t=>{
  const h=fixture(t,{run:async()=>({stdout:Buffer.from('Alex en_US # Hello\n')})});await assert.rejects(h.audio.synthesize({text:'你好。',engine:'mac'}),e=>e.code==='VOICE_NO_VOICES');h.empty();
  const audio=create({directory:h.directory,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async()=>{throw Error('private /path/token=secret');}});await assert.rejects(audio.synthesize({text:'你好。',engine:'mac'}),e=>!e.message.includes('private')&&!e.message.includes('secret'));h.empty();
});
test('a failing selected Mac voice tries the different installed backup once',async t=>{
  const h=fixture(t),attempts=[];
  const audio=create({directory:h.directory,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{if(command==='/fixture/say'&&args[1]!=='?'){attempts.push(args[1]);if(args[1]==='Sinji')throw Error('private voice failure');}return h.run(command,args,opts);}});
  const out=await audio.synthesize({text:'你好。',engine:'mac',voice:'Sinji',fallbackVoice:'Meijia'});assert.equal(out.voice,'Meijia');assert.equal(out.engine,'mac');assert.equal(out.usedFallback,true);assert.ok(out.notice);assert.deepEqual(attempts,['Sinji','Meijia']);h.empty();
});
test('an uninstalled selected Mac voice can use a different installed backup without retrying missing voices',async t=>{
  const h=fixture(t),out=await h.audio.synthesize({text:'你好。',engine:'mac',voice:'Uninstalled Voice',fallbackVoice:'Meijia'});
  assert.equal(out.voice,'Meijia');assert.equal(out.engine,'mac');assert.equal(out.usedFallback,true);assert.ok(out.notice);
  assert.deepEqual(h.calls.filter(c=>c.command==='/fixture/say'&&c.args[1]!=='?').map(c=>c.args[1]),['Meijia']);h.empty();
  const before=h.calls.length;await assert.rejects(h.audio.synthesize({text:'你好。',engine:'mac',voice:'Uninstalled Voice',fallbackVoice:'Uninstalled Voice'}),e=>e.code==='VOICE_NOT_AVAILABLE');
  assert.equal(h.calls.length,before+1);h.empty();
});
test('Mac backup never repeats the failed voice or starts after cancellation',async t=>{
  for(const cancel of [false,true]){const h=fixture(t),abort=new AbortController(),attempts=[];
    const audio=create({directory:h.directory,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{if(command==='/fixture/say'&&args[1]!=='?'){attempts.push(args[1]);if(cancel)abort.abort();throw Error('private');}return h.run(command,args,opts);}});
    await assert.rejects(audio.synthesize({text:'你好。',engine:'mac',voice:'Sinji',fallbackVoice:cancel?'Meijia':'Sinji',signal:abort.signal}),e=>cancel?e.name==='AbortError':!e.message.includes('private'));assert.deepEqual(attempts,['Sinji']);h.empty();
  }
});
test('speech concurrency is bounded by default and releases every completed slot',async t=>{
  for(const maxConcurrent of [undefined,1]){const h=fixture(t),slots=maxConcurrent??2;let entered=0,ready,release,hold=true;
    const started=new Promise(resolve=>ready=resolve),gate=new Promise(resolve=>release=resolve);
    const audio=create({directory:h.directory,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',...(maxConcurrent?{maxConcurrent}:{}),run:async(command,args,opts)=>{if(hold&&command==='/fixture/say'&&args[1]!=='?'){if(++entered===slots)ready();await gate;}return h.run(command,args,opts);}});
    const pending=Array.from({length:slots},()=>audio.synthesize({text:'你好。',engine:'mac'}));await started;
    let rejected;const extra=audio.synthesize({text:'不能排队。',engine:'mac'}).catch(e=>{rejected=e;});await new Promise(resolve=>setImmediate(resolve));
    try{assert.equal(rejected?.code,'VOICE_BUSY');}finally{hold=false;release();await Promise.all([...pending,extra]);}
    await audio.synthesize({text:'释放后重试。',engine:'mac'});h.empty();
  }
});
for(const changed of ['root','work'])test('a replaced audio '+changed+' cannot read, write or clean foreign files',async t=>{
  const h=fixture(t),foreign=path.join(h.root,'foreign');fs.mkdirSync(foreign);let swapped=false,synthesisCalls=0,foreignJob;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
    if(!swapped&&args.includes('--list-voices')){
      swapped=true;const name=fs.readdirSync(h.directory)[0],job=path.join(h.directory,name);foreignJob=changed==='root'?path.join(foreign,name):foreign;fs.mkdirSync(foreignJob,{recursive:true});
      fs.writeFileSync(path.join(foreignJob,'foreign.txt'),'must remain');fs.writeFileSync(path.join(foreignJob,'text.txt'),'private fixture that must never reach a voice tool');
      const replaced=changed==='root'?h.directory:job;fs.renameSync(replaced,replaced+'-original');fs.symlinkSync(foreign,replaced);return {stdout:Buffer.from(EDGE)};
    }
    if(!args.includes('--list-voices')&&!(args[0]==='-v'&&args[1]==='?'))synthesisCalls++;
    return h.run(command,args,options);
  }});
  await assert.rejects(audio.synthesize({text:'允许朗读的文本。',engine:'edge'}),e=>e.code==='VOICE_CLEANUP_FAILED');assert.equal(synthesisCalls,0);assert.deepEqual(fs.readdirSync(foreignJob).sort(),['foreign.txt','text.txt']);
});
test('failed and cancelled synthesis both release their concurrency slot',async t=>{
  for(const cancel of [false,true]){const h=fixture(t),abort=new AbortController();let failOnce=true;
    const audio=create({directory:h.directory,maxConcurrent:1,sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{if(failOnce&&command==='/fixture/say'&&args[1]!=='?'){failOnce=false;if(cancel)abort.abort();throw Error('private failure');}return h.run(command,args,options);}});
    await assert.rejects(audio.synthesize({text:'第一句。',engine:'mac',voice:'Sinji',fallbackVoice:'Sinji',signal:abort.signal}));await audio.synthesize({text:'再试一次。',engine:'mac',voice:'Sinji'});h.empty();
  }
});
test('successful voice discovery is reused for consecutive sentences separately per engine and factory',async t=>{
  const h=fixture(t);
  for(const engine of ['edge','mac'])for(const text of ['第一句。','第二句。'])await h.audio.synthesize({text,engine});
  assert.equal(h.calls.filter(c=>c.args.includes('--list-voices')).length,1);
  assert.equal(h.calls.filter(c=>c.args[0]==='-v'&&c.args[1]==='?').length,1);
  const other=create({directory:h.directory,edgePath:'/fixture/edge',run:h.run});await other.synthesize({text:'另一个工厂。'});
  assert.equal(h.calls.filter(c=>c.args.includes('--list-voices')).length,2);h.empty();
});
test('explicit voice listing always refreshes the synthesis cache and returned entries cannot mutate it',async t=>{
  let lists=0;const h=fixture(t),audio=create({directory:h.directory,edgePath:'/fixture/edge',run:async(command,args,options)=>{
    if(args.includes('--list-voices'))return {stdout:Buffer.from(++lists===1?EDGE:'zh-CN-NewVoiceNeural Male General\n')};return h.run(command,args,options);
  }});
  const first=await audio.listVoices('edge');first[0].id='zh-CN-MutatedNeural';first.splice(1);first.push({id:'zh-CN-InjectedNeural'});
  assert.equal((await audio.synthesize({text:'第一句。'})).voice,'zh-CN-XiaoxiaoNeural');assert.equal(lists,1);
  const refreshed=await audio.listVoices('edge');assert.equal(refreshed[0].id,'zh-CN-NewVoiceNeural');refreshed[0].id='zh-CN-ChangedNeural';refreshed.length=0;
  assert.equal((await audio.synthesize({text:'第二句。'})).voice,'zh-CN-NewVoiceNeural');assert.equal(lists,2);h.empty();
});
test('synthesis refreshes a voice list at the sixty second expiry without a real timer',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});const h=fixture(t);
  await h.audio.synthesize({text:'第一句。'});t.mock.timers.setTime(60999);await h.audio.synthesize({text:'到期前。'});
  assert.equal(h.calls.filter(c=>c.args.includes('--list-voices')).length,1);
  t.mock.timers.setTime(61000);await h.audio.synthesize({text:'到期后。'});
  assert.equal(h.calls.filter(c=>c.args.includes('--list-voices')).length,2);h.empty();
});
test('a requested voice missing from fresh cache is rediscovered before rejection or fallback',async t=>{
  let lists=0;const h=fixture(t),audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
    if(args.includes('--list-voices'))return {stdout:Buffer.from(++lists===1?EDGE:EDGE+'zh-CN-NewVoiceNeural Male General\n')};return h.run(command,args,options);
  }});
  await audio.listVoices('edge');const selected=await audio.synthesize({text:'新安装的声音。',voice:'zh-CN-NewVoiceNeural'});
  assert.equal(selected.voice,'zh-CN-NewVoiceNeural');assert.equal(selected.usedFallback,false);assert.equal(lists,2);
  await audio.synthesize({text:'继续用同一声音。',voice:'zh-CN-NewVoiceNeural'});assert.equal(lists,2);
  const fallback=await audio.synthesize({text:'未找到后使用备用。',voice:'zh-CN-MissingNeural',fallbackVoice:'Meijia'});
  assert.equal(lists,3);assert.equal(fallback.voice,'Meijia');assert.equal(fallback.usedFallback,true);h.empty();
});
test('failed or cancelled explicit refresh cannot replace a successful voice cache',async t=>{
  for(const cancelled of [false,true]){
    const h=fixture(t),abort=new AbortController();let lists=0;
    const audio=create({directory:h.directory,edgePath:'/fixture/edge',run:async(command,args,options)=>{
      if(args.includes('--list-voices')){lists++;if(lists===2){if(cancelled){abort.abort();return {stdout:Buffer.from('zh-CN-LateVoiceNeural Male General\n')};}throw Error('private upstream detail');}return {stdout:Buffer.from(EDGE)};}return h.run(command,args,options);
    }});
    await audio.listVoices('edge');await assert.rejects(audio.listVoices('edge',{signal:abort.signal}),e=>e.code===(cancelled?'ABORT_ERR':'VOICE_LIST_FAILED')&&!e.message.includes('private'));
    assert.equal((await audio.synthesize({text:'仍用最近成功的声音。'})).voice,'zh-CN-XiaoxiaoNeural');assert.equal(lists,2);h.empty();
  }
});
test('empty discovery removes stale voices and first-time failures are not negatively cached',async t=>{
  for(const result of ['empty','failed','cancelled']){
    const h=fixture(t),abort=new AbortController();let lists=0;
    const audio=create({directory:h.directory,edgePath:'/fixture/edge',run:async(command,args,options)=>{
      if(args.includes('--list-voices')){lists++;if(lists===1){if(result==='empty')return {stdout:Buffer.from('en-US-AriaNeural Female General\n')};if(result==='cancelled')abort.abort();throw Error('private upstream detail');}return {stdout:Buffer.from(EDGE)};}return h.run(command,args,options);
    }});
    if(result==='empty')assert.deepEqual(await audio.listVoices('edge'),[]);else await assert.rejects(audio.listVoices('edge',{signal:abort.signal}));
    assert.equal((await audio.synthesize({text:'重新查到中文声音。'})).voice,'zh-CN-XiaoxiaoNeural');assert.equal(lists,2);h.empty();
  }
  const h=fixture(t);let lists=0;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',run:async(command,args,options)=>{
    if(args.includes('--list-voices'))return {stdout:Buffer.from(++lists===2?'en-US-AriaNeural Female General\n':EDGE)};return h.run(command,args,options);
  }});
  await audio.listVoices('edge');assert.deepEqual(await audio.listVoices('edge'),[]);await audio.synthesize({text:'空列表后重新查找。'});assert.equal(lists,3);h.empty();
});
const flush=()=>new Promise(resolve=>setImmediate(resolve));
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};
test('fast response is an explicitly typed boolean before a tool or temporary file is created',async t=>{
  const h=fixture(t);for(const fastResponse of ['true',1,null,{},[]])await assert.rejects(h.audio.synthesize({text:'你好。',fastResponse}),e=>e.code==='VOICE_INVALID_ARGUMENT');
  assert.equal(h.calls.length,0);assert.equal(fs.existsSync(h.directory),false);
});
test('the two second fast Edge deadline includes voice discovery and discards its late result',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const h=fixture(t),gate=deferred();let edgeSignal,edgeGeneration=0;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
    if(command==='/fixture/edge'){if(args.includes('--list-voices')){edgeSignal=options.signal;await gate.promise;}else edgeGeneration++;}return h.run(command,args,options);
  }});
  const pending=audio.synthesize({text:'尽快朗读。',fastResponse:true,fallbackVoice:'Meijia'});await flush();
  try{t.mock.timers.tick(1999);assert.equal(edgeSignal?.aborted,false);t.mock.timers.tick(1);assert.equal(edgeSignal?.aborted,true);}
  finally{gate.resolve();await pending;}
  const out=await pending;assert.equal(out.engine,'mac');assert.equal(out.voice,'Meijia');assert.equal(out.usedFallback,true);assert.match(out.notice,/2 秒/);assert.equal(edgeGeneration,0);h.empty();
});
test('timed out Edge generation finishes cleanup before one Mac attempt and cannot publish late MP3 bytes',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const h=fixture(t),gate=deferred(),parent=new AbortController();let edgeSignal,macRuns=0;
  const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
    if(command==='/fixture/edge'&&args.includes('--list-voices'))t.mock.timers.tick(1500);
    if(command==='/fixture/edge'&&!args.includes('--list-voices')){edgeSignal=options.signal;await gate.promise;}
    if(command==='/fixture/say'){assert.equal(options.signal,parent.signal);if(args[1]!=='?')macRuns++;}
    return h.run(command,args,options);
  }});
  const pending=audio.synthesize({text:'晚到结果不能抢播放。',fastResponse:true,signal:parent.signal});await flush();
  try{t.mock.timers.tick(499);assert.equal(edgeSignal?.aborted,false);t.mock.timers.tick(1);await flush();assert.equal(edgeSignal?.aborted,true);assert.equal(parent.signal.aborted,false);assert.equal(macRuns,0);assert.equal(fs.readdirSync(h.directory).length,1);}
  finally{gate.resolve();await pending;}
  const out=await pending;assert.equal(macRuns,1);assert.equal(out.engine,'mac');assert.deepEqual(out.bytes,WAV);assert.equal(out.usedFallback,true);h.empty();
});
test('parent cancellation immediately before or after the Edge deadline never starts the Mac fallback',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  for(const before of [true,false]){
    const h=fixture(t),gate=deferred(),parent=new AbortController();let edgeSignal,macRuns=0;
    const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,options)=>{
      if(command==='/fixture/edge'&&!args.includes('--list-voices')){edgeSignal=options.signal;await gate.promise;}if(command==='/fixture/say')macRuns++;return h.run(command,args,options);
    }});
    const pending=audio.synthesize({text:'用户取消优先。',fastResponse:true,signal:parent.signal});await flush();
    t.mock.timers.tick(before?1999:2000);parent.abort();assert.equal(edgeSignal.aborted,true);t.mock.timers.tick(1);gate.resolve();
    await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(macRuns,0);h.empty();
  }
});
test('default Edge and fast Mac keep their existing deadline while timely fast Edge releases its timer',async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
  for(const options of [{engine:'edge'},{engine:'edge',fastResponse:false},{engine:'mac',fastResponse:true}]){
    const h=fixture(t),gate=deferred(),parent=new AbortController();let captured;
    const audio=create({directory:h.directory,edgePath:'/fixture/edge',sayPath:'/fixture/say',afconvertPath:'/fixture/afconvert',run:async(command,args,opts)=>{
      if(command==='/fixture/edge'&&!args.includes('--list-voices')||command==='/fixture/say'&&args[1]!=='?'){captured=opts.signal;await gate.promise;}return h.run(command,args,opts);
    }});
    const pending=audio.synthesize({text:'兼容旧请求。',signal:parent.signal,...options});await flush();t.mock.timers.tick(2001);assert.equal(captured.aborted,false);gate.resolve();const out=await pending;assert.equal(out.engine,options.engine);assert.equal(out.usedFallback,false);h.empty();
  }
  const h=fixture(t);let captured;const audio=create({directory:h.directory,edgePath:'/fixture/edge',run:(command,args,opts)=>{captured=opts.signal;return h.run(command,args,opts);}});
  const out=await audio.synthesize({text:'及时完成。',fastResponse:true});assert.equal(out.engine,'edge');assert.equal(out.usedFallback,false);t.mock.timers.tick(3000);assert.equal(captured?.aborted,false);h.empty();
});
test('only fast Edge discovery and generation request a short process-group stop grace',async t=>{
  const h=fixture(t);await h.audio.synthesize({text:'快速微软声音。',fastResponse:true});
  const fast=h.calls.filter(c=>c.command==='/fixture/edge');assert.equal(fast.length,2);assert.ok(fast.every(c=>c.options.stopGraceMs===100));
  const before=h.calls.length;await h.audio.listVoices('edge');await h.audio.synthesize({text:'原有微软行为。'});await h.audio.synthesize({text:'Mac行为不变。',engine:'mac',fastResponse:true});
  assert.ok(h.calls.slice(before).every(c=>c.options.stopGraceMs===undefined));h.empty();
});
