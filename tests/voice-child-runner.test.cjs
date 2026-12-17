'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream'),{createRequire}=require('node:module');
const filename=path.resolve(__dirname,'../src/voice/child-runner.js');
function runner(stop=async()=>{}) {
  assert.ok(fs.existsSync(filename),'voice command runner must be implemented');
  const module={exports:{}},nativeRequire=createRequire(filename);
  vm.runInNewContext('(function(require,module,exports){'+fs.readFileSync(filename,'utf8')+'\n})', {Buffer,process,setTimeout,clearTimeout,Uint8Array})(name=>name==='../process-tree'?{stopProcess:stop}:nativeRequire(name),module,module.exports);
  return module.exports.runVoiceCommand;
}
function child(){const p=new EventEmitter();p.stdin=new PassThrough();p.stdout=new PassThrough();p.stderr=new PassThrough();p.kill=()=>true;return p;}
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('voice commands use a private process group and argument array, and send input through stdin',async()=>{
  const run=runner(),p=child(),received=[];p.stdin.on('data',b=>received.push(b));
  const text='private $(touch unexpected)';
  const result=run('/fixture/tool',['--name',text],{input:'stdin only',spawn(command,args,opts){assert.equal(command,'/fixture/tool');assert.deepEqual(Array.from(args),['--name',text]);assert.equal(opts.detached,process.platform!=='win32');assert.equal(opts.shell,false);assert.deepEqual(Array.from(opts.stdio),['pipe','pipe','pipe']);return p;}});
  p.stdout.write(Buffer.from('音'));p.stdout.write(Buffer.from('频'));p.emit('close',0,null);
  assert.equal((await result).stdout.toString(),'音频');assert.equal(Buffer.concat(received).toString(),'stdin only');assert.equal(p.stdin.writableEnded,true);
});
test('a pre-cancelled voice command never starts a child',async()=>{
  const abort=new AbortController();abort.abort();let spawned=false;
  await assert.rejects(runner()('/fixture/tool',[],{signal:abort.signal,spawn(){spawned=true;}}),e=>e.name==='AbortError');assert.equal(spawned,false);
});
test('voice cancellation waits for its process group and ignores a late successful close',async()=>{
  let release,stops=0,settled=false;const p=child(),abort=new AbortController(),run=runner(value=>{assert.equal(value,p);stops++;return new Promise(resolve=>release=resolve);});
  const result=run('/fixture/tool',[],{signal:abort.signal,spawn:()=>p}).then(()=>{settled=true;throw Error('must cancel');},e=>{settled=true;return e;});
  abort.abort();await tick();p.emit('close',0,null);p.stdout.write('late result');await tick();assert.equal(settled,false);assert.equal(stops,1);release();assert.equal((await result).name,'AbortError');
});
test('voice timeout waits for stopProcess before rejecting', {timeout:2000},async()=>{
  let release,entered;const stopped=new Promise(resolve=>entered=resolve),p=child();let settled=false;
  const result=runner(()=>{entered();return new Promise(resolve=>release=resolve);})('/fixture/tool',[],{timeoutMs:5,spawn:()=>p}).catch(e=>{settled=true;return e;});
  await stopped;assert.equal(settled,false);release();assert.equal((await result).code,'VOICE_TIMEOUT');
});
for(const stream of ['stdout','stderr'])test('voice '+stream+' output is bounded and kills the owned command',async()=>{
  const p=child();let stopped=0;const result=runner(async()=>{stopped++;})('/fixture/tool',[],{maxOutputBytes:4,spawn:()=>p});
  p[stream].write('12345');await assert.rejects(result,e=>e.code==='VOICE_OUTPUT_LIMIT');assert.equal(stopped,1);
});
test('voice output budget includes both streams without retaining private stderr',async()=>{
  const p=child(),result=runner()('/fixture/tool',[],{maxOutputBytes:6,spawn:()=>p});p.stdout.write('1234');p.stderr.write('private-secret');await assert.rejects(result,e=>e.code==='VOICE_OUTPUT_LIMIT'&&!e.message.includes('private'));
});
test('spawn, exit and stream failures never expose the command or stderr',async()=>{
  const run=runner();await assert.rejects(run('/fixture/private-key',['secret-value'],{spawn(){throw Error('private-key secret-value');}}),e=>!JSON.stringify(e).includes('secret')&&!e.message.includes('private'));
  for(const cause of ['exit','error','stdin']){const p=child(),result=run('/fixture/private-key',['secret-value'],{spawn:()=>p});p.stderr.write('private upstream response');if(cause==='exit')p.emit('close',1,null);else if(cause==='error')p.emit('error',Error('secret-value'));else p.stdin.emit('error',Error('secret-value'));await assert.rejects(result,e=>!e.message.includes('secret')&&!e.message.includes('private'));}
});
test('invalid command options are rejected before spawning',async()=>{
  const run=runner();let spawned=false;const spawn=()=>{spawned=true;return child();};
  for(const options of [{timeoutMs:0},{timeoutMs:Infinity},{maxOutputBytes:-1},{input:{private:'value'}}])await assert.rejects(run('/fixture/tool',[],{...options,spawn}));
  await assert.rejects(run('/fixture/tool',[42],{spawn}));assert.equal(spawned,false);
});
test('successful voice leaders cannot leave a detached-stdio descendant running', {timeout:8000,skip:process.platform==='win32'},async()=>{
  assert.ok(fs.existsSync(filename));const run=require(filename).runVoiceCommand;let descendant;
  const program=`const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);process.send('ready');"],{stdio:['ignore','ignore','ignore','ipc']});child.on('message',()=>{process.stdout.write(String(child.pid),()=>process.exit(0));});`;
  try{
    const result=await run(process.execPath,['-e',program]);descendant=Number(result.stdout.toString());assert.ok(descendant>0);
    assert.throws(()=>process.kill(descendant,0),error=>error.code==='ESRCH');
  }finally{if(descendant)try{process.kill(descendant,'SIGKILL');}catch{}}
});
test('voice stop grace defaults to two seconds and accepts only integers from zero through two seconds',async()=>{
  for(const value of [undefined,0,100,2000]){
    const p=child(),abort=new AbortController();let grace;
    const run=runner(async(_child,options)=>{grace=options?.graceMs;});
    const pending=run('/fixture/tool',[],{signal:abort.signal,...(value===undefined?{}:{stopGraceMs:value}),spawn:()=>p});abort.abort();
    await assert.rejects(pending,e=>e.name==='AbortError');assert.equal(grace,value??2000);
  }
  let spawned=0;for(const stopGraceMs of [-1,2001,0.5,'100',null,Infinity])await assert.rejects(runner()('/fixture/tool',[],{stopGraceMs,spawn:()=>{spawned++;return child();}}),e=>e.code==='VOICE_INVALID_ARGUMENT');assert.equal(spawned,0);
});
for(const reason of ['parent cancellation','timeout'])test('100ms grace still sends TERM and KILL to only the owned group and awaits reaping after '+reason,async t=>{
  t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});const signals=[],p=child(),abort=new AbortController();p.pid=30303;let reapedAt=Infinity;
  const ownedProcess={platform:'darwin',kill(pid,signal){assert.equal(pid,-p.pid);if(signal===0){if(Date.now()>=reapedAt)throw Object.assign(Error('gone'),{code:'ESRCH'});return true;}signals.push({signal,at:Date.now()});if(signal==='SIGKILL')reapedAt=Date.now()+20;return true;}};
  const context={Buffer,process:ownedProcess,setTimeout,clearTimeout,Uint8Array,Date},tree={exports:{}},module={exports:{}},nativeRequire=createRequire(filename);
  vm.runInNewContext('(function(module,exports){'+fs.readFileSync(path.resolve(__dirname,'../src/process-tree.js'),'utf8')+'\n})',context)(tree,tree.exports);
  vm.runInNewContext('(function(require,module,exports){'+fs.readFileSync(filename,'utf8')+'\n})',context)(name=>name==='../process-tree'?tree.exports:nativeRequire(name),module,module.exports);
  let settled=false;const pending=module.exports.runVoiceCommand('/fixture/tool',[],{signal:abort.signal,timeoutMs:reason==='timeout'?50:10000,stopGraceMs:100,spawn:()=>p}).catch(error=>{settled=true;return error;});
  if(reason==='parent cancellation')abort.abort();else t.mock.timers.tick(50);await tick();const start=Date.now();
  assert.deepEqual(signals,[{signal:'SIGTERM',at:start}]);p.emit('close',0,null);p.stdout.write('late output');
  t.mock.timers.tick(99);await tick();assert.equal(settled,false);assert.equal(signals.length,1);
  t.mock.timers.tick(1);await tick();assert.deepEqual(signals,[{signal:'SIGTERM',at:start},{signal:'SIGKILL',at:start+100}]);assert.equal(settled,false);
  t.mock.timers.tick(10);await tick();assert.equal(settled,false);t.mock.timers.tick(10);await tick();assert.equal((await pending).code,reason==='parent cancellation'?'ABORT_ERR':'VOICE_TIMEOUT');
});
