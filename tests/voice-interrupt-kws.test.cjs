'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFile,spawn}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile);
const runtime=process.env.CD_INTERRUPT_KWS_RUNTIME||'/Volumes/缓存盘/Claude/tools/jarvis-wake-2.0.1-task1/runtime';
const modelDirectory=process.env.CD_INTERRUPT_KWS_MODEL||'/Volumes/缓存盘/Claude/models/sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20';
const workerPath=path.resolve(__dirname,'../scripts/voice-interrupt-worker.cjs');
const WORDS=['停一下','等一下','别说了','贾维斯'];

async function synth(t,dir,text,voice='Tingting',rate=160){
  const file=path.join(dir,`${text.slice(0,6)}.wav`);
  await exec('/usr/bin/say',['-v',voice,'-r',String(rate),'--file-format=WAVE','--data-format=LEI16@16000','-o',file,text],{timeout:20000});
  return file;
}
function readWave(file){
  const buffer=fs.readFileSync(file);
  let offset=12,samples=null;
  while(offset+8<=buffer.length){
    const type=buffer.toString('ascii',offset,offset+4),size=buffer.readUInt32LE(offset+4),start=offset+8;
    if(type==='data'){samples=new Float32Array(size/2);
      for(let i=0;i<samples.length;i++)samples[i]=buffer.readInt16LE(start+i*2)/32768;}
    offset=start+size+(size%2);
  }
  return samples;
}

test('real offline KWS model recognises the public stop words and rejects unrelated audio',{skip:!fs.existsSync(path.join(runtime,'node_modules/sherpa-onnx-node'))||!fs.existsSync(path.join(modelDirectory,'encoder.onnx')),timeout:180000},async t=>{
  const sherpa=require(path.join(runtime,'node_modules/sherpa-onnx-node')),pinyin=require(path.join(runtime,'node_modules/pinyin-pro')).pinyin;
  const {makeMultiSpotter,createInterruptKws}=require(workerPath);
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-kws-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const positives=[['停一下','停一下，先别念了。'],['等一下','等一下，我有话说。'],['别说了','别说了，听我说。'],['贾维斯','贾维斯，帮我看一下。']];
  for(const [word,text] of positives){
    const file=await synth(t,dir,text),samples=readWave(file),arrays=[samples];
    const padded=new Float32Array(samples.length+16000);arrays.push(padded);padded.set(samples);
    const spotter=makeMultiSpotter({modelDirectory,words:WORDS,sensitivity:'normal'},{sherpa,pinyin});
    const kws=createInterruptKws({spotter,words:WORDS});
    let hit=null;
    try{
      for(let offset=0;offset<padded.length&&!hit;offset+=1600)hit=kws.accept(padded.subarray(offset,Math.min(padded.length,offset+1600)));
      assert.equal(hit,word,`${word} must be recognised from public synthetic audio`);
    }finally{kws.stop();for(const a of arrays)a.fill(0);}
  }
  const negatives=[['中文负例','你好，需要什么帮忙'],['英文负例','stop it please, I am talking'],['朗读负例','这是一段正在朗读的回答内容，不会被打断']];
  for(const [name,text] of negatives){
    const file=await synth(t,dir,text,name==='英文负例'?'Samantha':'Tingting'),samples=readWave(file),arrays=[samples];
    const padded=new Float32Array(samples.length+16000);arrays.push(padded);padded.set(samples);
    const spotter=makeMultiSpotter({modelDirectory,words:WORDS,sensitivity:'normal'},{sherpa,pinyin});
    const kws=createInterruptKws({spotter,words:WORDS});
    let hit=null;
    try{
      for(let offset=0;offset<padded.length&&!hit;offset+=1600)hit=kws.accept(padded.subarray(offset,Math.min(padded.length,offset+1600)));
      assert.equal(hit,null,`${name} must not trigger a stop word`);
    }finally{kws.stop();for(const a of arrays)a.fill(0);}
  }
});

test('real worker child starts on the actual model and reports the keyword once',{skip:!fs.existsSync(path.join(runtime,'node_modules/sherpa-onnx-node'))||!fs.existsSync(path.join(modelDirectory,'encoder.onnx')),timeout:180000},async t=>{
  const dir=await fsp.mkdtemp(path.join(os.tmpdir(),'interrupt-kws-child-'));t.after(()=>fsp.rm(dir,{recursive:true,force:true}));
  const file=await synth(t,dir,'停一下，先别念了。'),samples=readWave(file);
  const child=spawn(process.execPath,[workerPath],{stdio:['pipe','pipe','pipe']});
  // Immediate backstop: the child and the pump never outlive the test, even on assertion failure.
  let pump=null;
  t.after(()=>{if(pump)clearInterval(pump);try{child.kill('SIGKILL');}catch{}});
  const events=[],pipeErrors=[];let buffer='',stderr=0;
  const stopPump=()=>{if(pump)clearInterval(pump);pump=null;};
  // The worker exits immediately after its single keyword. A queued write can
  // still complete with asynchronous EPIPE before stdout/close reaches us.
  child.stdin.on('error',error=>{pipeErrors.push(error.code);stopPump();});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{buffer+=chunk;
    while(buffer.includes('\n')){const at=buffer.indexOf('\n');try{const event=JSON.parse(buffer.slice(0,at));events.push(event);if(event.type==='keyword'||event.type==='error')stopPump();}catch{}buffer=buffer.slice(at+1);}});
  child.stderr.on('data',b=>{stderr+=b.length;});
  const done=new Promise(resolve=>child.on('close',code=>{stopPump();resolve(code);}));
  const config=JSON.stringify({runtimeDirectory:runtime,modelDirectory,words:WORDS,sensitivity:'normal'})+'\n';
  child.stdin.write(config);
  // Stream the utterance as 100ms PCM16 frames, exactly like the renderer tap.
  const block=1600;let offset=0;
  pump=setInterval(()=>{
    if(offset>=samples.length){clearInterval(pump);pump=null;child.stdin.end();return;}
    const count=Math.min(block,samples.length-offset),pcm=Buffer.alloc(count*2);
    for(let i=0;i<count;i++)pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(samples[offset+i]*32767))),i*2);
    offset+=count;
    try{child.stdin.write(pcm);}catch{clearInterval(pump);}
  },30);
  const deadline=Date.now()+60000;
  while(Date.now()<deadline&&!events.some(e=>e.type==='keyword')&&!events.some(e=>e.type==='error'))await new Promise(r=>setTimeout(r,100));
  clearInterval(pump);
  assert.ok(events.some(e=>e.type==='ready'),'real model reached ready');
  assert.deepEqual(events.filter(e=>e.type==='keyword'),[{type:'keyword',word:'停一下'}],'exactly one keyword event');
  assert.ok(!events.some(e=>e.type==='error'),`no error events (stderr ${stderr}B)`);
  child.stdin.end();
  const code=await Promise.race([done,new Promise(r=>setTimeout(()=>r('timeout'),5000))]);
  assert.equal(code,0,'keyword worker exits cleanly');
  assert.ok(pipeErrors.every(code=>code==='EPIPE'),'only the expected post-keyword pipe closure is allowed');
  try{child.kill('SIGKILL');}catch{}
});
