'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createWhisper,validateRecording}=require('../src/voice/whisper');
function wav(samples=16000){
  const b=Buffer.alloc(44+samples*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(samples*2,40);return b;
}
function fixture(t,run,extra={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'voice-whisper-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const modelPath=path.join(directory,'model.bin');fs.writeFileSync(modelPath,'fixture model');
  const download={inspect:async()=>({phase:'ready'}),modelPath};
  const service=createWhisper({directory:path.join(directory,'audio'),bin:'/fixture/whisper-cli',download,run,...extra});
  return {directory,service,download};
}
test('Whisper accepts only bounded PCM16 mono 16kHz WAV with consistent chunk lengths',()=>{
  assert.equal(validateRecording(wav()).durationMs,1000);
  for(const [offset,value,write] of [[20,3,'writeUInt16LE'],[22,2,'writeUInt16LE'],[24,48000,'writeUInt32LE'],[34,32,'writeUInt16LE'],[40,999999,'writeUInt32LE']]){
    const b=wav();b[write](value,offset);assert.throws(()=>validateRecording(b));
  }
  assert.throws(()=>validateRecording(Buffer.from('not wav')));assert.throws(()=>validateRecording(wav(16000*301)));
});
test('Whisper uses fixed arguments and private temporary audio, joins actual CLI segments, then removes recordings',async t=>{
  let seen;const h=fixture(t,async(command,args,options)=>{
    const input=args[args.indexOf('-f')+1],output=args[args.indexOf('-of')+1];seen={command,args,options,input,output};
    assert.equal(fs.statSync(input).mode&0o777,0o600);assert.equal(fs.statSync(path.dirname(input)).mode&0o777,0o700);
    assert.deepEqual(fs.readFileSync(input),wav());fs.writeFileSync(output+'.json',JSON.stringify({transcription:[{text:'第一句。'},{text:'第二句。'}]}));return {stdout:Buffer.alloc(0)};
  });
  const result=await h.service.transcribe({audio:wav()});assert.equal(result,'第一句。第二句。');assert.equal(seen.command,'/fixture/whisper-cli');
  assert.equal(seen.args[seen.args.indexOf('-m')+1],h.download.modelPath);assert.equal(seen.args[seen.args.indexOf('-l')+1],'zh');assert.equal(seen.options.timeoutMs,180000);
  assert.equal(fs.existsSync(seen.input),false);assert.equal(fs.existsSync(seen.output+'.json'),false);
});
test('missing or unverified model never spawns Whisper or creates a recording',async t=>{
  let calls=0;const h=fixture(t,async()=>{calls++;});h.download.inspect=async()=>({phase:'idle'});
  await assert.rejects(h.service.transcribe({audio:wav()}),/下载/);assert.equal(calls,0);assert.deepEqual(fs.readdirSync(path.join(h.directory,'audio')),[]);
});
test('only one transcription runs at a time and cancellation rejects late text while cleaning all owned files',async t=>{
  let release,entered;const started=new Promise(r=>entered=r),controller=new AbortController();
  const h=fixture(t,async(_cmd,args)=>{entered();await new Promise(r=>release=r);fs.writeFileSync(args[args.indexOf('-of')+1]+'.json',JSON.stringify({transcription:[{text:'late'}]}));return {stdout:Buffer.alloc(0)};});
  const one=h.service.transcribe({audio:wav(),signal:controller.signal});await started;await assert.rejects(h.service.transcribe({audio:wav()}),/转写/);
  controller.abort();release();await assert.rejects(one,/取消/);assert.deepEqual(fs.readdirSync(path.join(h.directory,'audio')),[]);
});
test('Whisper failure, malicious output and oversized result are sanitized and cleaned',async t=>{
  for(const mode of ['throw','symlink','oversize','bad-json']) {
    const h=fixture(t,async(_cmd,args)=>{
      const output=args[args.indexOf('-of')+1]+'.json';
      if(mode==='throw')throw Error('private record or key');
      if(mode==='symlink'){fs.unlinkSync(output);fs.symlinkSync(h.download.modelPath,output);}
      if(mode==='oversize')fs.writeFileSync(output,'x'.repeat(1024*1024+1));
      if(mode==='bad-json')fs.writeFileSync(output,'{}');
      return {stdout:Buffer.alloc(0)};
    });
    await assert.rejects(h.service.transcribe({audio:wav()}),e=>/识别/.test(e.message)&&!e.message.includes('private'));
    assert.deepEqual(fs.readdirSync(path.join(h.directory,'audio')),[]);assert.equal(fs.readFileSync(h.download.modelPath,'utf8'),'fixture model');
  }
});
test('cleanup errors are reported without exposing recording paths and release the transcription slot',async t=>{
  const h=fixture(t,async()=>{throw Error('private command detail');}),remove=fs.rmSync;
  fs.rmSync=(target,options)=>{if(String(target).startsWith(path.join(h.directory,'audio','whisper-')))throw Object.assign(Error('private audio path must not escape'),{code:'EACCES'});return remove(target,options);};
  try {await assert.rejects(h.service.transcribe({audio:wav()}),e=>e.code==='VOICE_CLEANUP_FAILED'&&!e.message.includes('private'));assert.equal(h.service.busy,false);}
  finally {fs.rmSync=remove;}
});
test('a substituted recording root is rejected and cleanup never traverses its new target',async t=>{
  let unrelated;const h=fixture(t,async(_cmd,args)=>{
    const job=path.dirname(args[args.indexOf('-f')+1]),root=path.dirname(job),outside=path.join(h.directory,'unrelated');
    fs.mkdirSync(outside);fs.renameSync(root,root+'.moved');fs.symlinkSync(outside,root);fs.mkdirSync(path.join(outside,path.basename(job)));
    unrelated=path.join(outside,path.basename(job),'keep.txt');fs.writeFileSync(unrelated,'keep');return {stdout:Buffer.alloc(0)};
  });
  await assert.rejects(h.service.transcribe({audio:wav()}));assert.equal(fs.readFileSync(unrelated,'utf8'),'keep');assert.equal(h.service.busy,false);
});
test('a substituted job directory never supplies external transcription content',async t=>{
  const h=fixture(t,async(_cmd,args)=>{
    const job=path.dirname(args[args.indexOf('-f')+1]),outside=path.join(h.directory,'external-result');fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside,'result.json'),JSON.stringify({transcription:[{text:'external private content'}]}));fs.renameSync(job,job+'.moved');fs.symlinkSync(outside,job);return {stdout:Buffer.alloc(0)};
  });
  await assert.rejects(h.service.transcribe({audio:wav()}));assert.equal(fs.existsSync(path.join(h.directory,'external-result/result.json')),true);
});
