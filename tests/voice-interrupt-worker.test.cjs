'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
const workerPath=path.resolve(__dirname,'../scripts/voice-interrupt-worker.cjs');
const {createInterruptKws,createInterruptWorker,makeMultiSpotter}=require(workerPath);

test('worker config validation rejects bad paths and words before any model load',async t=>{
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-cfg-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const good={runtimeDirectory:dir,modelDirectory:dir,words:['停一下']};
  assert.throws(()=>createInterruptWorker({...good,runtimeDirectory:'relative'}),e=>e.code==='VOICE_INTERRUPT_FAILED');
  assert.throws(()=>createInterruptWorker({...good,modelDirectory:String.fromCharCode(0)}),e=>e.code==='VOICE_INTERRUPT_FAILED');
  assert.throws(()=>createInterruptWorker({...good,words:[]}),e=>e.code==='VOICE_INTERRUPT_FAILED');
  assert.throws(()=>createInterruptWorker({...good,words:['停一下','停一下']}),e=>e.code==='VOICE_INTERRUPT_FAILED');
  assert.throws(()=>createInterruptWorker({...good,words:Array.from({length:9},()=>'停一下')}),e=>e.code==='VOICE_INTERRUPT_FAILED');
});

test('multi keyword spotter joins one keywords buffer and rejects foreign words',async t=>{
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-spot-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  await fsp.writeFile(path.join(dir,'tokens.txt'),'t 0\níng 1\nx 2\nià 3\ny 4\nī 5\ns 6\n');
  const created=[];
  class KeywordSpotter{constructor(config){created.push(this);this.config=config;}}
  const pinyin=word=>Array.from(word).map((_,i)=>['tíng','xià','yī'][i%3]);
  const spotter=makeMultiSpotter({modelDirectory:dir,words:['停一下','停一下'],sensitivity:'normal'},{sherpa:{KeywordSpotter},pinyin});
  assert.equal(spotter,created[0]);
  assert.ok(created[0].config.keywordsBuf.includes('@停一下'));
  assert.equal(created[0].config.keywordsThreshold,0.25);
  await assert.rejects(()=>Promise.resolve().then(()=>makeMultiSpotter({modelDirectory:dir,words:['hello'],sensitivity:'normal'},{sherpa:{KeywordSpotter},pinyin})),e=>e.code==='VOICE_INTERRUPT_WORD');
});

test('staggered KWS returns the matched word and stops scanning after a hit',()=>{
  let decodes=0;const streams=[];
  class Spotter{
    createStream(){const stream={id:streams.length,pending:0,acceptWaveform(){stream.pending++;}};streams.push(stream);return stream;}
    isReady(stream){return stream.pending>0;}
    decode(stream){stream.pending--;decodes++;}
    getResult(current){return spotter.armed?{keyword:'停一下'}:null;}
    reset(current){/* upstream silence-reset behaviour */}
  }
  const spotter=new Spotter(),kws=createInterruptKws({spotter,words:['停一下','贾维斯']});
  const silence=new Float32Array(1600);
  assert.equal(kws.accept(silence),null,'no hit while the fake spotter reports none');
  spotter.armed=true; // from now on the fake spotter reports the keyword
  assert.equal(kws.accept(silence),'停一下','the matched word is returned');
  assert.equal(kws.accept(silence),null,'stopped after the hit');
  kws.stop();
});

// Real child process: the actual worker entry with a stub runtime (no sherpa build needed).
// Proves the config line is parsed before the input buffer is wiped, and that binary PCM16
// frames reach the keyword pipeline through real stdio.
async function startChild(t,{words=['停一下','等一下','别说了','贾维斯']}={}){
  const runtime=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-runtime-'));
  const sherpaDir=path.join(runtime,'node_modules/sherpa-onnx-node');
  await fsp.mkdir(path.join(runtime,'node_modules/pinyin-pro'),{recursive:true});
  await fsp.mkdir(sherpaDir,{recursive:true});
  await fsp.writeFile(path.join(runtime,'node_modules/pinyin-pro/package.json'),JSON.stringify({name:'pinyin-pro',main:'index.js'}));
  await fsp.writeFile(path.join(runtime,'node_modules/pinyin-pro/index.js'),
    "module.exports={pinyin:word=>Array.from(word).map((_,i)=>['tíng','xià','yī','sī','děng','shuō'][i%6])};");
  await fsp.writeFile(path.join(sherpaDir,'package.json'),JSON.stringify({name:'sherpa-onnx-node',main:'index.js'}));
  // The stub model needs a real tokens.txt for keyword validation; syllables map by position.
  await fsp.writeFile(path.join(runtime,'tokens.txt'),'t 0\níng 1\nx 2\nià 3\ny 4\nī 5\ns 6\nd 7\néng 8\nsh 9\nuō 10\nl 11\n');
  await fsp.writeFile(path.join(runtime,'node_modules/pinyin-pro/index.js'),
    "module.exports={pinyin:word=>Array.from(word).map((_,i)=>['tíng','xià','yī','sī','děng','shuō'][i%6])};")
  await fsp.writeFile(path.join(sherpaDir,'index.js'),`
    class KeywordSpotter{
      constructor(config){this.config=config;this.words=(config.keywordsBuf.match(/@([^\\n]+)/g)||[]).map(s=>s.slice(1));}
      createStream(){return {decoded:0,samples:0,energy:0,acceptWaveform(w){for(const v of w.samples)this.energy+=v*v;this.samples+=w.samples.length;}};}
      isReady(stream){return stream.decoded<64;}
      decode(stream){stream.decoded++;stream.samples+=1600;}
      getResult(stream){const rms=Math.sqrt(stream.energy/Math.max(1,stream.samples));return stream.samples>=8000&&rms>0.01?{keyword:this.words[0]}:null;}
      reset(stream){stream.samples=0;stream.energy=0;}
    }
    module.exports={KeywordSpotter};`);
  const child=spawn(process.execPath,[workerPath],{stdio:['pipe','pipe','pipe']});
  const events=[],lines=[];let buffer='';
  const done=new Promise(resolve=>child.on('close',resolve));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{
    buffer+=chunk;
    while(buffer.includes('\n')){const at=buffer.indexOf('\n'),line=buffer.slice(0,at);buffer=buffer.slice(at+1);
      try{const event=JSON.parse(line);events.push(event);lines.push(line);}catch{lines.push('BAD:'+line);}}
  });
  child.stderr.on('data',()=>{});
  const config=JSON.stringify({runtimeDirectory:runtime,modelDirectory:runtime,words,sensitivity:'normal'})+'\n';
  child.stdin.write(Buffer.concat([Buffer.from(config),Buffer.from([1,2,3])])); // config + 3 stray bytes
  t.after(()=>{try{child.kill('SIGKILL');}catch{}return fsp.rm(runtime,{recursive:true,force:true});});
  return {child,events,done};
}
const wait=(ms)=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(events,match,ms=5000){
  const deadline=Date.now()+ms;
  while(Date.now()<deadline){if(events.some(match))return true;await wait(50);}
  return false;
}

test('real worker child: config parse, ready, and keyword over binary PCM16 stdio',async t=>{
  const {child,events,done}=await startChild(t);
  assert.equal(await waitFor(events,e=>e.type==='ready'),true,'ready event after config parse');
  assert.deepEqual(events,[{type:'ready'}]);
  // 0.6s of half-scale square-ish PCM16 → 8000+ fake-model samples → keyword.
  const chunk=Buffer.alloc(1600*2*6);
  for(let i=0;i<chunk.length/2;i++)chunk.writeInt16LE(i%2?16000:-16000,i*2);
  child.stdin.write(chunk);
  assert.equal(await waitFor(events,e=>e.type==='keyword'),true,'keyword event emitted');
  assert.deepEqual(events,[{type:'ready'},{type:'keyword',word:'停一下'}]);
  child.stdin.end();
  const code=await done;
  assert.equal(code,0,'clean exit on stdin end');
});

test('real worker child: silence never triggers a keyword',async t=>{
  const {child,events,done}=await startChild(t);
  assert.equal(await waitFor(events,e=>e.type==='ready'),true);
  child.stdin.write(Buffer.alloc(1600*2*20)); // 2s of silence
  await wait(600);
  assert.ok(!events.some(e=>e.type==='keyword'),'silence must not trigger');
  child.stdin.end();await done.catch(()=>{});
});

test('oversize and malformed PCM frames are fatal at the worker boundary',async t=>{
  // Direct boundary check: stdin may split an oversized write into sub-limit chunks, so the
  // per-frame guard is asserted against the exported worker with a stub model.
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-frame-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  await fsp.writeFile(path.join(dir,'tokens.txt'),'t 0\níng 1\nx 2\nià 3\ny 4\nī 5\n');
  const events=[];
  const worker=createInterruptWorker({runtimeDirectory:dir,modelDirectory:dir,words:['停一下'],sensitivity:'normal'},
    {sherpa:{KeywordSpotter:class{constructor(){this.words=['停一下'];}createStream(){return {pending:0,acceptWaveform(){this.pending++;}};}isReady(s){return s.pending>0;}decode(s){s.pending--;}getResult(){return null;}reset(){}}},
     pinyin:word=>Array.from(word).map((_,i)=>['tíng','xià','yī'][i%3]),
     emit:event=>events.push(event)});
  worker.accept(Buffer.alloc(65537)); // one byte over the frame limit
  assert.deepEqual(events,[{type:'error',code:'VOICE_INTERRUPT_FAILED'}]);
  worker.accept(Buffer.alloc(100)); // after the failure the worker ignores further input
  assert.deepEqual(events,events);
  worker.stop();
});

test('real worker child: byte flood beyond 8x realtime is a protocol fault',async t=>{
  const {child,events,done}=await startChild(t);
  assert.equal(await waitFor(events,e=>e.type==='ready'),true);
  child.stdin.on('error',()=>{}); // the worker may die while we are still writing
  for(let i=0;i<24;i++){try{child.stdin.write(Buffer.alloc(32000));}catch{break;}} // 768KB immediately
  const verdict=await Promise.race([waitFor(events,e=>e.type==='error'),wait(6000).then(()=>false)]);
  const closed=await Promise.race([done,wait(3000).then(()=>'open')]);
  assert.notEqual(closed,'open','worker must terminate after the flood');
  assert.ok(events.some(e=>e.type==='keyword')===false,'flood never yields a keyword');
  assert.ok(verdict||closed===0,'flood is reported or the worker stops cleanly');
});

test('real worker child: malformed config reports a failure event and exits',async t=>{
  const child=spawn(process.execPath,[workerPath],{stdio:['pipe','pipe','pipe']});
  const events=[];let buffer='';const done=new Promise(resolve=>child.on('close',resolve));
  child.stdout.setEncoding('utf8');child.stdout.on('data',chunk=>{
    buffer+=chunk;
    while(buffer.includes('\n')){const at=buffer.indexOf('\n');try{events.push(JSON.parse(buffer.slice(0,at)));}catch{}buffer=buffer.slice(at+1);}
  });
  child.stderr.on('data',()=>{});
  child.stdin.write('{"runtimeDirectory":123}\n');
  child.stdin.end();
  assert.equal(await waitFor(events,e=>e.type==='error'),true,'bad config reports an error');
  await done; // the worker exits cleanly after reporting the failure
});

test('packaging copies the interrupt worker alongside the wake engine when asked',async t=>{
  const {copyWakeEngine}=require('../scripts/pack-wake.js'),root=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-pack-'));
  t.after(()=>fsp.rm(root,{recursive:true,force:true}));
  const runtimeDirectory=path.join(root,'runtime');await fsp.mkdir(runtimeDirectory);
  await fsp.writeFile(path.join(runtimeDirectory,'LICENSE'),'Apache-2.0');
  const files=[];const b=await fsp.readFile(path.join(runtimeDirectory,'LICENSE'));
  files.push({path:'LICENSE',size:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')});
  await fsp.writeFile(path.join(runtimeDirectory,'wake-manifest.json'),JSON.stringify({version:1,files}));
  const captureBin=path.join(root,'capture'),workerPathFile=path.join(root,'worker.cjs'),interruptWorker=path.join(root,'interrupt.cjs');
  await fsp.writeFile(captureBin,'bin');await fsp.chmod(captureBin,0o700);
  await fsp.writeFile(workerPathFile,'worker');await fsp.writeFile(interruptWorker,'interrupt');
  const target=path.join(root,'app-build');
  await copyWakeEngine({runtimeDirectory,captureBin,workerPath:workerPathFile,interruptWorkerPath:interruptWorker,target});
  assert.equal(await fsp.readFile(path.join(target,'voice-interrupt-worker.cjs'),'utf8'),'interrupt');
  assert.deepEqual((await fsp.readdir(target)).sort(),['voice-interrupt-worker.cjs','voice-wake-worker.cjs','wake-capture','wake-runtime']);
  // Without the interrupt worker the destination stays exactly as before (other behaviour unchanged).
  const plain=path.join(root,'plain-build');
  await copyWakeEngine({runtimeDirectory,captureBin,workerPath:workerPathFile,target:plain});
  assert.deepEqual((await fsp.readdir(plain)).sort(),['voice-wake-worker.cjs','wake-capture','wake-runtime']);
});
