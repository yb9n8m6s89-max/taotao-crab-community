'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),os=require('node:os');
const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');const file=path.resolve(__dirname,'../scripts/voice-wake-worker.cjs');
function load(){assert.ok(fs.existsSync(file),'wake worker must exist');return require(file);}
test('keywords use a local converter and reject unsupported model tokens or injected syntax',()=>{
  const {keywordTokens}=load(),tokens=new Set(['j','iǎ','w','éi','s','ī','x','iǎo','t','áo']);let calls=0;
  const pinyin=(word,options)=>{calls++;assert.equal(options.toneSandhi,false);return word==='贾维斯'?['jiǎ','wéi','sī']:['xiǎo','táo','táo'];};
  assert.equal(keywordTokens('贾维斯',tokens,pinyin),'j iǎ w éi s ī @贾维斯');assert.equal(keywordTokens('小桃桃',tokens,pinyin),'x iǎo t áo t áo @小桃桃');assert.equal(calls,2);
  assert.throws(()=>keywordTokens('贾维斯',new Set(['j']),pinyin),e=>e.code==='VOICE_WAKE_WORD');assert.throws(()=>keywordTokens('贾维斯\n@x',tokens,pinyin),e=>e.code==='VOICE_WAKE_WORD');
});
async function fixture(t){const root=await fsp.mkdtemp(path.join(os.tmpdir(),'wake-worker-'));t.after(()=>fsp.rm(root,{recursive:true,force:true}));await fsp.writeFile(path.join(root,'tokens.txt'),'j 0\niǎ 1\nw 2\néi 3\ns 4\nī 5\n');
  const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdio=[null,child.stdout,child.stderr,new PassThrough()];child.kill=()=>{queueMicrotask(()=>child.emit('close',0));};
  const events=[],signals=[],audio=[],streams=[],sampleRefs=[];let config,match=false,matchId,throwId;
  class KeywordSpotter{constructor(c){config=c;}createStream(){const s={id:streams.length,chunks:[],decodes:0,acceptWaveform(value){const copy=Array.from(value.samples);audio.push(copy);s.chunks.push(copy);sampleRefs.push(value.samples);}};streams.push(s);return s;}isReady(s){return s.chunks.length>s.decodes;}decode(s){if(s.id===throwId)throw Error('private native error');s.decodes++;}getResult(s){return {keyword:match&&(matchId===undefined||matchId===s.id)?'贾维斯':''};}reset(){}}
  const options={runtimeDirectory:root,modelDirectory:root,captureBin:'/fixture/capture',word:'贾维斯',sensitivity:'normal'};
  const dependencies={sherpa:{KeywordSpotter},pinyin:()=>['jiǎ','wéi','sī'],spawn(command,args,opts){assert.equal(command,'/fixture/capture');assert.equal(opts.detached,false);assert.equal(opts.shell,false);return child;},emit:e=>(e.type==='signal'?signals:events).push(e)};
  return {options,dependencies,child,events,signals,audio,streams,sampleRefs,config:()=>config,match(id){match=true;matchId=id;},failDecode(id){throwId=id;}};
}
test('ready requires capture acknowledgement; arbitrary PCM boundaries stay within worker and one wake stops detection',async t=>{
  const f=await fixture(t),worker=await load().createWakeWorker(f.options,f.dependencies);assert.deepEqual(f.events,[]);assert.equal(f.config().keywordsBuf,'j iǎ w éi s ī @贾维斯');assert.equal(f.config().modelConfig.provider,'cpu');
  f.child.stdio[3].write('{"type":"ready"}\n');assert.deepEqual(f.events,[{type:'ready'}]);const values=new Array(1600).fill(.25);values[1]=-.5;const b=Buffer.alloc(6400);values.forEach((v,i)=>b.writeFloatLE(v,i*4));f.child.stdout.write(b.subarray(0,3));f.match();f.child.stdout.write(b.subarray(3));assert.deepEqual(f.audio,[values]);assert.deepEqual(f.events,[{type:'ready'},{type:'wake',word:'贾维斯'}]);f.child.stdout.write(b);assert.equal(f.audio.length,1);await worker.stop();f.child.stdout.write(b);assert.equal(f.events.length,2);
});
test('capture errors never leak stderr paths and invalid float samples fail closed',async t=>{
  for(const mode of ['stderr','nan','oversize']){const f=await fixture(t),worker=await load().createWakeWorker(f.options,f.dependencies);f.child.stdio[3].write('{"type":"ready"}\n');if(mode==='stderr'){f.child.stderr.write('private filepath');f.child.emit('error',Error('credential'));}else{const b=Buffer.alloc(mode==='nan'?4:65537);if(mode==='nan')b.writeFloatLE(NaN);f.child.stdout.write(b);}await worker.stop();assert.equal(f.events.at(-1).type,'error');assert.equal(f.events.at(-1).code,'VOICE_WAKE_FAILED');assert.equal(JSON.stringify(f.events).includes('private'),false);}
});
test('PCM arriving before the separate ready pipe is bounded and decoded only after ready',async t=>{
  const f=await fixture(t),worker=await load().createWakeWorker(f.options,f.dependencies),b=Buffer.alloc(6400);for(let i=0;i<1600;i++)b.writeFloatLE(0.2,i*4);f.child.stdout.write(b);assert.equal(f.audio.length,0);assert.deepEqual(f.events,[]);f.child.stdio[3].write('{"type":"ready"}\n');assert.equal(f.audio.length,1);assert.deepEqual(f.events,[{type:'ready'}]);await worker.stop();
});
function clock(){let time=0,next=0;const timers=new Map();return {now:()=>time,setTimer(fn,ms){const id=++next;timers.set(id,{fn,at:time+ms});return id;},clearTimer:id=>timers.delete(id),advance(ms){const end=time+ms;for(;;){const first=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];if(!first||first[1].at>end)break;time=first[1].at;timers.delete(first[0]);first[1].fn();}time=end;},get pending(){return timers.size;}};}
test('one simulated hour of quiet PCM and low-rate diagnostics never expires or retains raw stderr',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');
  for(let i=0;i<3600;i++){f.child.stderr.write(Buffer.alloc(256,65));f.child.stdout.write(Buffer.alloc(4));c.advance(1000);}
  assert.deepEqual(f.events,[{type:'ready'}]);assert.equal(f.audio.length,Math.floor(3600/1600));await worker.stop();assert.equal(c.pending,0);
});
test('capture diagnostic burst allows 64KiB then reports only the fixed flood code and cleans its timer',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');
  f.child.stderr.write(Buffer.alloc(65536,65));assert.deepEqual(f.events,[{type:'ready'}]);f.child.stderr.write('x');await worker.stop();assert.deepEqual(f.events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_DIAGNOSTIC_FLOOD'}]);assert.equal(c.pending,0);
});
test('ready capture with no complete valid PCM fails at five seconds but not while startup is unready',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});c.advance(60000);assert.deepEqual(f.events,[]);
  f.child.stdio[3].write('{"type":"ready"}\n');c.advance(4999);assert.deepEqual(f.events,[{type:'ready'}]);f.child.stdout.write(Buffer.alloc(2));c.advance(1);await worker.stop();assert.deepEqual(f.events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_STREAM'}]);assert.equal(c.pending,0);
});
test('valid zero PCM refreshes the stream deadline and stop cancels all future watchdog errors',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');c.advance(4000);f.child.stdout.write(Buffer.alloc(4));c.advance(4000);assert.deepEqual(f.events,[{type:'ready'}]);await worker.stop();assert.equal(c.pending,0);c.advance(60000);assert.deepEqual(f.events,[{type:'ready'}]);
});
test('a fresh PCM deadline detects a later disconnect and a matched wake has no obsolete watchdog',async t=>{
  for(const matched of [false,true]){const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');c.advance(3000);if(matched)f.match();f.child.stdout.write(Buffer.alloc(matched?6400:4));c.advance(4999);assert.equal(f.events.some(e=>e.type==='error'),false);c.advance(1);await worker.stop();assert.deepEqual(f.events,matched?[{type:'ready'},{type:'wake',word:'贾维斯'}]:[{type:'ready'},{type:'error',code:'VOICE_WAKE_STREAM'}]);assert.equal(c.pending,0);}
});
test('finite Float32 headroom is clamped and subsequent PCM can still trigger KWS',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});
  try{
    f.child.stdio[3].write('{"type":"ready"}\n');const values=[1.02,-1.02,2,-2,0.25],expected=[1,-1,1,-1,.25,...new Array(1595).fill(0)],chunk=Buffer.alloc(6400);values.forEach((value,i)=>chunk.writeFloatLE(value,i*4));f.child.stdout.write(chunk);
    assert.deepEqual(f.audio,[expected]);assert.deepEqual(f.events,[{type:'ready'}]);assert.ok(chunk.every(value=>value===0));
    c.advance(4000);f.match();f.child.stdout.write(Buffer.alloc(6400));assert.deepEqual(f.audio,[expected,new Array(1600).fill(0)]);assert.deepEqual(f.events,[{type:'ready'},{type:'wake',word:'贾维斯'}]);
  }finally{await worker.stop();}assert.equal(c.pending,0);
});
test('NaN and both infinities still reject the whole PCM block and clear capture timers',async t=>{
  for(const value of [NaN,Infinity,-Infinity]){
    const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');const chunk=Buffer.alloc(8);chunk.writeFloatLE(0.25,0);chunk.writeFloatLE(value,4);f.child.stdout.write(chunk);await worker.stop();
    assert.deepEqual(f.audio,[]);assert.deepEqual(f.events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_FAILED'}]);assert.ok(chunk.every(byte=>byte===0));assert.equal(c.pending,0);c.advance(60000);assert.equal(f.events.length,2);
  }
});
test('signal diagnostics contain only per-window numeric PCM and decode statistics at most once per second',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});
  try{
    f.child.stdio[3].write('{"type":"ready"}\n');const chunk=Buffer.alloc(8);chunk.writeFloatLE(2,0);chunk.writeFloatLE(-.5,4);f.child.stdout.write(chunk.subarray(0,3));f.child.stdout.write(chunk.subarray(3));
    c.advance(999);assert.deepEqual(f.signals,[]);c.advance(1);assert.deepEqual(f.signals,[{type:'signal',rms:Math.sqrt(4.25/2),peak:2,frames:2,decodes:0}]);
    f.child.stdout.write(Buffer.alloc(4));c.advance(1000);assert.deepEqual(f.signals[1],{type:'signal',rms:0,peak:0,frames:1,decodes:0});
    c.advance(1000);assert.deepEqual(f.signals[2],{type:'signal',rms:0,peak:0,frames:0,decodes:0});assert.deepEqual(f.events,[{type:'ready'}]);
  }finally{await worker.stop();}const count=f.signals.length;c.advance(60000);assert.equal(f.signals.length,count);assert.equal(c.pending,0);
});
test('invalid PCM cannot become signal statistics and a wake match ends diagnostic publication',async t=>{
  for(const invalid of [false,true]){
    const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.child.stdio[3].write('{"type":"ready"}\n');const chunk=Buffer.alloc(invalid?4:6400);if(invalid)chunk.writeFloatLE(NaN);else f.match();f.child.stdout.write(chunk);await worker.stop();c.advance(60000);assert.deepEqual(f.signals,[]);assert.equal(c.pending,0);
  }
});
test('the second long-lived stream starts at sample 12800 exactly across arbitrary pipe byte boundaries',async t=>{
  const f=await fixture(t),worker=await load().createWakeWorker(f.options,f.dependencies);
  try{f.child.stdio[3].write('{"type":"ready"}\n');f.child.stdout.write(Buffer.alloc(12799*4));assert.equal(f.streams.length,1);
    const chunk=Buffer.alloc(12);[1,.5,.75].forEach((v,i)=>chunk.writeFloatLE(v,i*4));f.child.stdout.write(chunk.subarray(0,3));assert.equal(f.streams.length,1);f.child.stdout.write(chunk.subarray(3));
    assert.equal(f.streams.length,1);assert.deepEqual(f.streams[0].chunks.at(-1),[...new Array(1599).fill(0),1]);const tail=Buffer.alloc(1598*4);for(let i=0;i<1598;i++)tail.writeFloatLE(.25,i*4);f.child.stdout.write(tail);assert.equal(f.streams.length,2);assert.deepEqual(f.streams[0].chunks.at(-1),[.5,.75,...new Array(1598).fill(.25)]);assert.deepEqual(f.streams[1].chunks,[[.5,.75,...new Array(1598).fill(.25)]]);
    for(let i=0;i<100;i++)f.child.stdout.write(Buffer.alloc(1600*4));assert.equal(f.streams.length,2);assert.equal(f.streams[1].chunks.length,101);assert.ok(f.sampleRefs.every(a=>a.every(v=>v===0)));
  }finally{await worker.stop();}const count=f.audio.length;f.child.stdout.write(Buffer.alloc(6400));assert.equal(f.audio.length,count);
});
test('dual decoding counts both streams while input signal counts each captured frame once',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});
  try{f.child.stdio[3].write('{"type":"ready"}\n');f.child.stdout.write(Buffer.alloc(16000*4));c.advance(1000);assert.equal(f.streams.length,2);assert.equal(f.streams[0].chunks.reduce((n,a)=>n+a.length,0),16000);assert.equal(f.streams[1].chunks.reduce((n,a)=>n+a.length,0),3200);assert.deepEqual(f.signals,[{type:'signal',rms:0,peak:0,frames:16000,decodes:12}]);}finally{await worker.stop();}assert.equal(c.pending,0);
});
test('either stream or both matching emits one wake and ignores all later PCM',async t=>{
  for(const id of [0,1,undefined]){const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});
    try{f.child.stdio[3].write('{"type":"ready"}\n');f.child.stdout.write(Buffer.alloc(16000*4));f.match(id);const chunk=Buffer.alloc(6403);chunk.writeFloatLE(.25);f.child.stdout.write(chunk);assert.deepEqual(f.events,[{type:'ready'},{type:'wake',word:'贾维斯'}]);const count=f.audio.length;f.child.stdout.write(Buffer.alloc(6400));c.advance(60000);assert.equal(f.audio.length,count);assert.equal(f.signals.length,0);assert.ok(f.sampleRefs.every(a=>a.every(v=>v===0)));}finally{await worker.stop();}assert.equal(c.pending,0);
  }
});
test('a secondary native failure fails closed, zeros delivered samples and never forwards raw details',async t=>{
  const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});f.failDecode(1);f.child.stdio[3].write('{"type":"ready"}\n');const chunk=Buffer.alloc(64000);chunk.writeFloatLE(.25);f.child.stdout.write(chunk);await worker.stop();assert.deepEqual(f.events,[{type:'ready'},{type:'error',code:'VOICE_WAKE_FAILED'}]);assert.ok(chunk.every(v=>v===0));assert.ok(f.sampleRefs.every(a=>a.every(v=>v===0)));const count=f.audio.length;f.child.stdout.write(Buffer.alloc(6400));assert.equal(f.audio.length,count);assert.equal(c.pending,0);
});
test('worker gain is independent of pipe byte cuts and signal reports original weak levels before gain',async t=>{
 const chunks=[];for(const cuts of [[6400],[1,7,1601,3,641,999]]){const f=await fixture(t),c=clock(),worker=await load().createWakeWorker(f.options,{...f.dependencies,...c});try{f.child.stdio[3].write('{"type":"ready"}\n');const bytes=Buffer.alloc(6400);for(let i=0;i<1600;i++)bytes.writeFloatLE(.015,i*4);for(let off=0,i=0;off<bytes.length;i++){const n=Math.min(cuts[i%cuts.length],bytes.length-off);f.child.stdout.write(bytes.subarray(off,off+n));off+=n;}assert.equal(f.audio.length,1);assert.ok(f.audio[0].every(v=>Math.abs(v-.06)<1e-7));chunks.push(f.audio[0]);c.advance(1000);assert.equal(f.signals[0].frames,1600);assert.ok(Math.abs(f.signals[0].rms-.015)<1e-7);assert.ok(Math.abs(f.signals[0].peak-.015)<1e-7);assert.equal(f.signals[0].decodes,1);assert.ok(bytes.every(v=>v===0));}finally{await worker.stop();}}assert.deepEqual(chunks[0],chunks[1]);
});
test('pre-ready byte copies and pending gain are erased on stop or capture failure without decoding late input',async t=>{
 for(const mode of ['stop','error']){const f=await fixture(t),worker=await load().createWakeWorker(f.options,f.dependencies);const before=Buffer.alloc(6000);for(let i=0;i<1500;i++)before.writeFloatLE(.015,i*4);f.child.stdout.write(before.subarray(0,3));f.child.stdout.write(before.subarray(3));assert.ok(before.every(v=>v===0));assert.equal(f.audio.length,0);if(mode==='error')f.child.emit('error',Error('private'));await worker.stop();f.child.stdio[3].write('{"type":"ready"}\n');f.child.stdout.write(Buffer.alloc(6400));assert.equal(f.audio.length,0);assert.equal(f.events.some(e=>e.type==='wake'),false);}
});
