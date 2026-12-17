'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
const engineFile=path.resolve(__dirname,'../src/voice/wake-engine.js');
const tick=()=>new Promise(r=>setImmediate(r));
function factory(){assert.ok(fs.existsSync(engineFile),'wake engine must exist');return require(engineFile).createWakeEngine;}
async function fixture(t){
  const root=await fsp.mkdtemp(path.join(os.tmpdir(),'voice-wake-engine-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const runtimeDirectory=path.join(root,'runtime'),modelDirectory=path.join(root,'model');await fsp.mkdir(runtimeDirectory);await fsp.mkdir(modelDirectory);
  async function manifest(dir,names){const files=[];for(const name of names){const body=Buffer.from('fixture '+name);await fsp.mkdir(path.dirname(path.join(dir,name)),{recursive:true});await fsp.writeFile(path.join(dir,name),body);files.push({path:name,size:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')});}await fsp.writeFile(path.join(dir,'wake-manifest.json'),JSON.stringify({version:1,files}));}
  await manifest(runtimeDirectory,['node_modules/sherpa-onnx-node/package.json','node_modules/pinyin-pro/package.json']);
  await manifest(modelDirectory,['encoder.onnx','decoder.onnx','joiner.onnx','tokens.txt']);
  const captureBin=path.join(root,'capture'),workerPath=path.join(root,'worker.cjs');await fsp.writeFile(captureBin,'fixture');await fsp.chmod(captureBin,0o700);await fsp.writeFile(workerPath,'fixture');
  const children=[],stops=[];let releaseStop=null;
  const spawn=(command,args,options)=>{const child=new EventEmitter();Object.assign(child,{pid:undefined,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()});child.stdin.on('data',()=>{});child.options=options;child.args=args;child.command=command;children.push(child);return child;};
  const opts={runtimeDirectory,modelDirectory,captureBin,workerPath,spawn,stopProcess:async child=>{stops.push(child);if(releaseStop)await releaseStop();},groupExists:()=>false};
  return {root,opts,children,stops,holdStop(fn){releaseStop=fn;},async spawned(){for(let i=0;i<100&&!children.length;i++)await new Promise(r=>setTimeout(r,2));assert.equal(children.length,1);return children[0];}};
}
test('inspection rejects absent, modified and symlinked model files without launching a process',async t=>{
  const f=await fixture(t),engine=factory()(f.opts);assert.deepEqual(await engine.inspect(),{ready:true});
  await fsp.writeFile(path.join(f.opts.modelDirectory,'encoder.onnx'),'changed');assert.equal((await engine.inspect()).ready,false);assert.equal(f.children.length,0);
  await fsp.unlink(path.join(f.opts.modelDirectory,'encoder.onnx'));await fsp.symlink(f.opts.captureBin,path.join(f.opts.modelDirectory,'encoder.onnx'));assert.equal((await engine.inspect()).ready,false);
});
test('inspection refuses traversal manifest entries and non executable capture',async t=>{
  const f=await fixture(t);await fsp.chmod(f.opts.captureBin,0o600);assert.equal((await factory()(f.opts).inspect()).ready,false);
  await fsp.chmod(f.opts.captureBin,0o700);await fsp.writeFile(path.join(f.opts.modelDirectory,'wake-manifest.json'),JSON.stringify({version:1,files:[{path:'../capture',size:7,sha256:'0'.repeat(64)}]}));assert.equal((await factory()(f.opts).inspect()).ready,false);
});
test('inspection explains the published addon macOS 14 floor and rejects extra unhashed runtime code',async t=>{
  const f=await fixture(t);const old=factory()({...f.opts,platform:'darwin',arch:'arm64',osRelease:'22.6.0'});assert.deepEqual(await old.inspect(),{ready:false,reason:'贾维斯唤醒需要 macOS 14 或更高版本'});
  await fsp.writeFile(path.join(f.opts.runtimeDirectory,'unlisted.js'),'code');assert.equal((await factory()(f.opts).inspect()).ready,false);
});
test('start waits for explicit ready and forwards only matching keyword events',async t=>{
  const f=await fixture(t),events=[],engine=factory()(f.opts);let ready=false;const pending=engine.start({word:'贾维斯',sensitivity:'normal',onEvent:e=>events.push(e)}).then(v=>{ready=true;return v;});
  const child=await f.spawned();await tick();assert.equal(ready,false);assert.equal(child.options.detached,true);assert.equal(child.options.shell,false);assert.equal(child.options.env.ELECTRON_RUN_AS_NODE,'1');assert.equal(child.options.env.NODE_OPTIONS,undefined);
  child.stdout.write('{"type":"ready"}\n');assert.deepEqual(await pending,{ready:true});child.stdout.write('{"type":"wake","word":"贾维斯","pcm":"must not escape"}\n');child.stdout.write('{"type":"wake","word":"另一词"}\n');
  assert.deepEqual(events,[{type:'ready'},{type:'wake',word:'贾维斯'}]);await engine.stop();
});
test('duplicate starts cannot open two microphones and stop waits cleanup',async t=>{
  const f=await fixture(t),engine=factory()(f.opts);let release;f.holdStop(()=>new Promise(r=>release=r));
  const first=engine.start({word:'贾维斯',sensitivity:'normal'}).catch(e=>e);await assert.rejects(engine.start({word:'贾维斯',sensitivity:'normal'}),e=>e.code==='VOICE_WAKE_BUSY');const child=await f.spawned();
  let stopped=false;const stop=engine.stop().then(()=>stopped=true);await tick();assert.equal(stopped,false);child.stdout.write('{"type":"ready"}\n');await tick();assert.equal(stopped,false);release();await stop;assert.equal((await first).code,'VOICE_WAKE_CANCELLED');assert.equal(f.stops.length,1);
});
test('stop during initial inspection prevents delayed microphone launch',async t=>{
  const f=await fixture(t),engine=factory()(f.opts),pending=engine.start({word:'贾维斯',sensitivity:'normal'}).catch(e=>e);await engine.stop();assert.equal((await pending).code,'VOICE_WAKE_CANCELLED');assert.equal(f.children.length,0);
});
test('late events and stream errors after stop cannot reach a replacement session',async t=>{
  const f=await fixture(t),engine=factory()(f.opts),events=[];const first=engine.start({word:'贾维斯',sensitivity:'normal',onEvent:e=>events.push(e)});const old=await f.spawned();old.stdout.write('{"type":"ready"}\n');await first;await engine.stop();old.stdout.write('{"type":"wake","word":"贾维斯"}\n');old.emit('error',Error('secret'));assert.equal(events.length,1);
  const second=engine.start({word:'小桃桃',sensitivity:'high'});for(let i=0;i<100&&f.children.length<2;i++)await new Promise(r=>setTimeout(r,2));f.children[1].stdout.write('{"type":"ready"}\n');await second;await engine.stop();
});
test('malformed or oversized output closes owned child and exposes fixed error only',async t=>{
  for(const body of ['not-json\n','x'.repeat(4097)]){const f=await fixture(t),engine=factory()(f.opts),events=[];const pending=engine.start({word:'贾维斯',sensitivity:'normal',onEvent:e=>events.push(e)});const child=await f.spawned();child.stdout.write(body);await assert.rejects(pending,e=>e.code==='VOICE_WAKE_FAILED'&&!e.message.includes(body));assert.equal(f.stops.length,1);assert.deepEqual(events,[{type:'error',code:'VOICE_WAKE_FAILED'}]);}
});
test('callback exceptions and child errors safely settle startup and clean its process',async t=>{
  const f=await fixture(t),engine=factory()(f.opts),pending=engine.start({word:'贾维斯',sensitivity:'normal',onEvent(){throw Error('private');}});const child=await f.spawned();child.stdout.write('{"type":"ready"}\n');await assert.rejects(pending,e=>e.code==='VOICE_WAKE_FAILED');assert.equal(f.stops.length,1);
});
test('invalid keyword or sensitivity is rejected before spawning',async t=>{
  const f=await fixture(t),engine=factory()(f.opts);for(const options of [{word:'a;touch x',sensitivity:'normal'},{word:'贾维斯',sensitivity:1},{word:'贾',sensitivity:'normal'},{word:'贾'.repeat(17),sensitivity:'normal'}])await assert.rejects(engine.start(options),e=>e.code==='VOICE_WAKE_INVALID');assert.equal(f.children.length,0);
});
test('startup deadline cleans a child that never acknowledges its microphone',async t=>{
  const f=await fixture(t),engine=factory()({...f.opts,startTimeoutMs:10}),pending=engine.start({word:'贾维斯',sensitivity:'normal'});await f.spawned();await assert.rejects(pending,e=>e.code==='VOICE_WAKE_TIMEOUT');assert.equal(f.stops.length,1);
});
test('failed process-tree cleanup never permits a second microphone process',async t=>{
  const f=await fixture(t),engine=factory()({...f.opts,stopProcess:async()=>{throw Error('cannot reap');},groupExists:()=>true});const start=engine.start({word:'贾维斯',sensitivity:'normal'});const child=await f.spawned();child.stdout.write('{"type":"ready"}\n');await start;
  await assert.rejects(engine.stop(),e=>e.code==='VOICE_WAKE_FAILED');await assert.rejects(engine.start({word:'贾维斯',sensitivity:'normal'}),e=>e.code==='VOICE_WAKE_BUSY');assert.equal(f.children.length,1);
});
test('stop reaps a real owned descendant even when it ignores TERM', {timeout:5000,skip:process.platform==='win32'},async t=>{
  const f=await fixture(t),pidFile=path.join(f.opts.runtimeDirectory,'child.pid');
  await fsp.writeFile(f.opts.workerPath,`const fs=require('node:fs'),{spawn}=require('node:child_process');let input='';process.stdin.on('data',b=>{input+=b;if(!input.includes('\\n'))return;const c=JSON.parse(input);const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);process.send('ready');"],{stdio:['ignore','ignore','ignore','ipc']});child.on('message',()=>{fs.writeFileSync(c.runtimeDirectory+'/child.pid',String(child.pid));process.stdout.write('{"type":"ready"}\\n');});});`);
  const {spawn,stopProcess,groupExists,...options}=f.opts,engine=factory()(options);let pid;
  try{await engine.start({word:'贾维斯',sensitivity:'normal'});pid=Number(await fsp.readFile(pidFile,'utf8'));assert.ok(pid>0);await engine.stop();assert.throws(()=>process.kill(pid,0),e=>e.code==='ESRCH');}finally{await engine.stop().catch(()=>{});if(pid)try{process.kill(pid,'SIGKILL');}catch{}}
});
test('engine permits an hour of low-rate stderr but stops a 64KiB per-second diagnostic burst',async t=>{
  const f=await fixture(t),events=[];let time=0;const engine=factory()({...f.opts,now:()=>time}),pending=engine.start({onEvent:event=>events.push(event)});const child=await f.spawned();child.stdout.write('{"type":"ready"}\n');await pending;
  for(let i=0;i<3600;i++){time=i*1000;child.stderr.write(Buffer.alloc(256,65));}await tick();assert.deepEqual(events,[{type:'ready'}]);assert.equal(f.stops.length,0);
  time+=1000;child.stderr.write(Buffer.alloc(65536,65));await tick();assert.equal(f.stops.length,0);child.stderr.write('x');await engine.stop();assert.deepEqual(events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_DIAGNOSTIC_FLOOD'}]);assert.equal(f.stops.length,1);
});
test('engine preserves controlled permission, stream and diagnostic codes without forwarding raw details',async t=>{
  for(const code of ['VOICE_WAKE_PERMISSION','VOICE_WAKE_WORD','VOICE_WAKE_TIMEOUT','VOICE_WAKE_STREAM','VOICE_WAKE_DIAGNOSTIC_FLOOD','untrusted-error']){
    const f=await fixture(t),events=[],engine=factory()(f.opts),pending=engine.start({onEvent:event=>events.push(event)});const child=await f.spawned();child.stdout.write(JSON.stringify({type:'error',code,message:'/private/secret',stderr:'private'})+'\n');const expected=code==='untrusted-error'?'VOICE_WAKE_FAILED':code;await assert.rejects(pending,e=>e.code===expected);assert.deepEqual(events,[{type:'error',code:expected}]);await engine.stop();
  }
});
test('signal is a private bounded snapshot with age and never enters the controller event stream',async t=>{
  const f=await fixture(t),events=[];let time=0;const engine=factory()({...f.opts,now:()=>time});assert.equal(engine.getSignal(),null);const pending=engine.start({onEvent:e=>events.push(e)}),child=await f.spawned();child.stdout.write('{"type":"ready"}\n');await pending;
  child.stdout.write('{"type":"signal","rms":0.125,"peak":0.5,"frames":16000,"decodes":100}\n');time=250;
  assert.deepEqual(engine.getSignal(),{rms:.125,peak:.5,frames:16000,decodes:100,ageMs:250});const copy=engine.getSignal();copy.peak=99;assert.equal(engine.getSignal().peak,.5);assert.deepEqual(events,[{type:'ready'}]);
  const stopping=engine.stop();assert.equal(engine.getSignal(),null);child.stdout.write('{"type":"signal","rms":0,"peak":0,"frames":0,"decodes":0}\n');await stopping;assert.equal(engine.getSignal(),null);
});
test('signal schema rejects additional content, invalid numbers and unready messages without retaining them',async t=>{
  const valid={type:'signal',rms:0,peak:0,frames:0,decodes:0};
  for(const invalid of [{...valid,text:'private transcript'},{...valid,rms:-1},{...valid,rms:1,peak:0},{...valid,peak:1e39},{...valid,frames:1.5},{...valid,decodes:2147483648},{...valid,rms:null},'before-ready']){
    const f=await fixture(t),events=[],engine=factory()(f.opts),pending=engine.start({onEvent:e=>events.push(e)}),child=await f.spawned();
    if(invalid!=='before-ready'){child.stdout.write('{"type":"ready"}\n');await pending;}else pending.catch(()=>{});
    child.stdout.write(JSON.stringify(invalid==='before-ready'?valid:invalid)+'\n');await tick();await engine.stop();
    assert.equal(events.at(-1)?.code,'VOICE_WAKE_FAILED');assert.equal(engine.getSignal(),null);assert.doesNotMatch(JSON.stringify(events),/private transcript/);
  }
});
test('many individually small signal records still hit the stdout per-second flood limit',async t=>{
  const f=await fixture(t),events=[],engine=factory()({...f.opts,now:()=>0}),pending=engine.start({onEvent:e=>events.push(e)}),child=await f.spawned();child.stdout.write('{"type":"ready"}\n');await pending;
  const line='{"type":"signal","rms":0,"peak":0,"frames":0,"decodes":0}\n';for(let bytes=0;bytes<65536+line.length;bytes+=line.length)child.stdout.write(line);await engine.stop();assert.deepEqual(events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_DIAGNOSTIC_FLOOD'}]);assert.equal(engine.getSignal(),null);
});
