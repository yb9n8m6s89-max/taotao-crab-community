'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),{execFile,spawn}=require('node:child_process'),{promisify}=require('node:util');
const exec=promisify(execFile);
const helper=path.resolve(__dirname,'../build/voice-interrupt-mac-asr');
// The helper is offline-only: requiresOnDeviceRecognition stays true and no network request
// path exists. Actual recognition additionally needs the app-bundle speech permission
// (NSSpeechRecognitionUsageDescription) — that step is human-permission gated, marked 未实测.
const run=(input,{maxBuffer=1024*1024}={})=>new Promise(resolve=>{
  const child=spawn(helper,[],{stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='';const chunks=[];
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>maxBuffer)child.kill('SIGKILL');});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  child.on('close',(code,signal)=>resolve({code,signal,stdout,stderr}));
  if(input===null)child.stdin.end();
  else{child.stdin.on('error',()=>{});child.stdin.write(input);child.stdin.end();}
});

test('compiled helper exists next to the packed wake worker',()=>{
  assert.ok(fs.existsSync(helper),'run scripts/build-voice-interrupt.sh first');
  assert.ok(fs.statSync(helper).mode&0o111,'helper must be executable');
});

test('non-WAV input is rejected cleanly with a JSON error and no crash',async t=>{
  const result=await run('this is not audio at all');
  assert.equal(result.code,1,'exit code 1');
  assert.equal(result.signal,null,'no crash signal');
  const parsed=JSON.parse(result.stdout.trim());
  assert.match(parsed.error,/WAV/);
});

test('truncated and malformed RIFF structures are rejected without native crashes',async t=>{
  const cases=[
    ['short header',Buffer.alloc(20,1)],
    ['bad magic',Buffer.concat([Buffer.from('RIFX'),Buffer.alloc(40)])],
    ['not wave',Buffer.concat([Buffer.from('RIFF'),Buffer.from([44,0,0,0]),Buffer.from('JUNK'),Buffer.alloc(40)])],
    ['fmt too small',Buffer.concat([Buffer.from('RIFF'),Buffer.from([30,0,0,0]),Buffer.from('WAVE'),Buffer.from('fmt '),Buffer.from([8,0,0,0]),Buffer.alloc(8)])],
    ['odd data length',Buffer.concat([Buffer.from('RIFF'),Buffer.from([36,0,0,0]),Buffer.from('WAVE'),Buffer.from('fmt '),Buffer.from([16,0,0,0]),Buffer.from([1,0,1,0,128,62,0,0,0,127,0,0,2,0,16,0]),Buffer.from('data'),Buffer.from([3,0,0,0]),Buffer.alloc(3)])],
    ['truncated data',Buffer.concat([Buffer.from('RIFF'),Buffer.from([36,0,0,0]),Buffer.from('WAVE'),Buffer.from('fmt '),Buffer.from([16,0,0,0]),Buffer.from([1,0,1,0,128,62,0,0,0,127,0,0,2,0,16,0]),Buffer.from('data'),Buffer.from([200,0,0,0]),Buffer.alloc(10)])],
    ['no fmt chunk',Buffer.concat([Buffer.from('RIFF'),Buffer.from([36,0,0,0]),Buffer.from('WAVE'),Buffer.from('data'),Buffer.from([4,0,0,0]),Buffer.alloc(4)])],
  ];
  for(const [name,input] of cases){
    const result=await run(input);
    assert.equal(result.code,1,name+' exits 1');
    assert.equal(result.signal,null,name+' does not crash');
    const parsed=JSON.parse(result.stdout.trim());
    assert.equal(typeof parsed.error,'string',name+' reports a Chinese error');
  }
});

test('oversized input is refused immediately instead of buffering unboundedly',async()=>{
  const big=Buffer.concat([Buffer.from('RIFF'),Buffer.from('WAVE'),Buffer.alloc(10*1024*1024+1)]);
  const result=await run(big);
  assert.equal(result.code,1);
  assert.match(JSON.parse(result.stdout.trim()).error,/上限/);
},{timeout:30000});

test('native recognition requires on-device support and never introduces a cloud or file fallback',()=>{
  // Real recognition is intentionally left to the packaged-app human test. A TCC abort
  // is not a passing transcription and is not triggered by this automated suite.
  const source=fs.readFileSync(path.resolve(__dirname,'../scripts/voice-interrupt-mac-asr.swift'),'utf8');
  assert.match(source,/guard recognizer\.supportsOnDeviceRecognition/);
  assert.match(source,/request\.requiresOnDeviceRecognition = true/);
  assert.doesNotMatch(source,/requiresOnDeviceRecognition\s*=\s*false|SFSpeechURLRecognitionRequest|temporaryDirectory/);
  assert.ok(source.indexOf('guard sawFmt, sawData')<source.indexOf('SFSpeechRecognizer.requestAuthorization'));
});
