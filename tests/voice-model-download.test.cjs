'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createModelDownload,WHISPER_MODEL}=require('../src/voice/model-download');
const bytes=Buffer.from('synthetic binary model contents');
function fixture(t,fetchImpl,extra={}){
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'voice-model-'));t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
  const model={name:'fixture.bin',url:'https://models.invalid/fixture.bin',bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};
  return {directory,model,download:createModelDownload({directory,model,fetchImpl,...extra})};
}
test('Whisper preset fixes official model revision, bytes and content hash',()=>{
  assert.equal(WHISPER_MODEL.name,'ggml-large-v3-turbo-q5_0.bin');assert.equal(WHISPER_MODEL.bytes,574041195);
  assert.match(WHISPER_MODEL.url,/huggingface.co\/ggerganov\/whisper.cpp\/resolve\/5359861c739e955e79d9a303bcbc70fb988958b1\//);
  assert.equal(WHISPER_MODEL.sha256,'394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2');
});
test('model never contacts the network before explicit download consent',async t=>{
  let requests=0;const h=fixture(t,()=>{requests++;throw Error('unexpected network');});
  assert.equal((await h.download.inspect()).phase,'idle');await assert.rejects(h.download.start(),/同意/);assert.equal(requests,0);assert.deepEqual(fs.readdirSync(h.directory),[]);
});
test('complete model is published only after exact size/hash check with private mode',async t=>{
  const progress=[];const h=fixture(t,async()=>new Response(bytes),{onProgress:p=>progress.push(p)});
  const out=await h.download.start({confirmed:true});assert.equal(out.phase,'ready');assert.equal(out.bytes,bytes.length);
  const file=path.join(h.directory,h.model.name);assert.deepEqual(fs.readFileSync(file),bytes);assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(fs.existsSync(file+'.part'),false);assert.ok(progress.some(p=>p.phase==='verifying'));assert.equal((await h.download.inspect()).phase,'ready');
});
test('partial download requests exact Range and validates the response start and total',async t=>{
  let range;const h=fixture(t,async(_url,opts)=>{range=opts.headers.Range;return new Response(bytes.subarray(9),{status:206,headers:{'Content-Range':`bytes 9-${bytes.length-1}/${bytes.length}`,'Content-Length':String(bytes.length-9)}});});
  fs.writeFileSync(path.join(h.directory,h.model.name+'.part'),bytes.subarray(0,9));
  assert.equal((await h.download.start({confirmed:true})).phase,'ready');assert.equal(range,'bytes=9-');
});
test('server ignoring Range safely restarts without appending duplicate bytes',async t=>{
  const h=fixture(t,async()=>new Response(bytes,{status:200}));fs.writeFileSync(path.join(h.directory,h.model.name+'.part'),bytes.subarray(0,5));
  await h.download.start({confirmed:true});assert.deepEqual(fs.readFileSync(path.join(h.directory,h.model.name)),bytes);
});
test('bad ranges, oversize streams and incorrect hashes never become a usable model',async t=>{
  for(const mode of ['range','oversize','hash']){
    const h=fixture(t,async()=>mode==='range'?new Response(bytes,{status:206,headers:{'Content-Range':'bytes 1-30/31'}}):new Response(mode==='oversize'?Buffer.concat([bytes,bytes]):Buffer.alloc(bytes.length,65)));
    await assert.rejects(h.download.start({confirmed:true}));assert.equal(h.download.getState().phase,'error');
    assert.equal(fs.existsSync(path.join(h.directory,h.model.name)),false);assert.notEqual((await h.download.inspect()).phase,'ready');
  }
});
test('cancel closes the stream, keeps a resumable prefix and concurrent starts share one transfer',async t=>{
  let send,aborted=false,requests=0;const h=fixture(t,async(_url,{signal})=>{
    requests++;signal.addEventListener('abort',()=>{aborted=true;send?.error(new Error('cancelled'));});
    return new Response(new ReadableStream({start(controller){send=controller;controller.enqueue(bytes.subarray(0,4));}}));
  });
  const one=h.download.start({confirmed:true}),two=h.download.start({confirmed:true});assert.equal(one,two);
  const rejected=assert.rejects(one,/取消/);
  while(!send || h.download.getState().bytes!==4)await new Promise(r=>setTimeout(r,2));
  await h.download.cancel();await rejected;assert.equal(aborted,true);assert.equal(requests,1);assert.equal(h.download.getState().phase,'cancelled');
  assert.equal(fs.readFileSync(path.join(h.directory,h.model.name+'.part')).length,4);
});
test('existing model is verified rather than trusted by filename and bad cache is not overwritten',async t=>{
  let requests=0;const h=fixture(t,async()=>{requests++;return new Response(bytes);});const file=path.join(h.directory,h.model.name);
  fs.writeFileSync(file,Buffer.alloc(bytes.length,9));assert.equal((await h.download.inspect()).phase,'error');
  await assert.rejects(h.download.start({confirmed:true}));assert.equal(requests,0);assert.deepEqual(fs.readFileSync(file),Buffer.alloc(bytes.length,9));
});
test('symlink or hardlink cache files and observer exceptions cannot escape the download boundary',async t=>{
  const h=fixture(t,async()=>new Response(bytes),{onProgress:()=>{throw Error('observer');}});
  const outside=path.join(h.directory,'outside');fs.writeFileSync(outside,'unchanged');fs.symlinkSync(outside,path.join(h.directory,h.model.name+'.part'));
  await assert.rejects(h.download.start({confirmed:true}));assert.equal(fs.readFileSync(outside,'utf8'),'unchanged');
  const good=fixture(t,async()=>new Response(bytes),{onProgress:()=>{throw Error('observer');}});
  assert.equal((await good.download.start({confirmed:true})).phase,'ready');
});
test('download timeout aborts waiting for headers with a safe error',async t=>{
  const h=fixture(t,async(_url,{signal})=>new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('private URL should not leak')))),{timeoutMs:20});
  await assert.rejects(h.download.start({confirmed:true}),e=>/超时/.test(e.message)&&!e.message.includes('private URL'));
});
test('insufficient disk space rejects before contacting the model host',async t=>{
  let requests=0;const h=fixture(t,async()=>{requests++;return new Response(bytes);},{getFreeBytes:async()=>0});
  await assert.rejects(h.download.start({confirmed:true}),/空间/);assert.equal(requests,0);
});
test('a hash-failed partial is only restarted after an explicit restart action',async t=>{
  let requests=0;const h=fixture(t,async()=>{requests++;return new Response(bytes);});const part=path.join(h.directory,h.model.name+'.part');fs.writeFileSync(part,Buffer.alloc(bytes.length,65));
  await assert.rejects(h.download.start({confirmed:true}),/哈希/);assert.equal(requests,0);
  assert.equal((await h.download.start({confirmed:true,restart:true})).phase,'ready');assert.equal(requests,1);
});
test('a replaced partial between verification and publication cannot become a trusted model',async t=>{
  const h=fixture(t,async()=>new Response(bytes)),link=fs.promises.link;let replaced=false;
  fs.promises.link=async(from,to)=>{
    if(from===path.join(h.directory,h.model.name+'.part')&&!replaced){replaced=true;fs.unlinkSync(from);fs.writeFileSync(from,Buffer.alloc(bytes.length,65));}
    return link.call(fs.promises,from,to);
  };
  try {await assert.rejects(h.download.start({confirmed:true}));assert.notEqual((await h.download.inspect()).phase,'ready');}
  finally {fs.promises.link=link;}
});
test('publication interrupted after linking is recoverable without trusting outside hardlinks',async t=>{
  const h=fixture(t,async()=>new Response(bytes)),unlink=fs.promises.unlink;let failed=false;
  fs.promises.unlink=async name=>{
    if(name===path.join(h.directory,h.model.name+'.part')&&!failed){failed=true;throw Object.assign(Error('synthetic disk failure'),{code:'EIO'});}
    return unlink.call(fs.promises,name);
  };
  try {await assert.rejects(h.download.start({confirmed:true}));} finally {fs.promises.unlink=unlink;}
  assert.equal((await h.download.start({confirmed:true,restart:true})).phase,'ready');assert.equal(fs.statSync(h.download.modelPath).nlink,1);
  assert.equal(fs.existsSync(h.download.modelPath+'.part'),false);
});
