'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const {createBinaryUploadClient}=require('../remote/web/upload-client'),wire=require('../remote/web/transport');
const source=fs.readFileSync(require.resolve('../remote/web/workspace.js'),'utf8');
function fixture({cryptoImpl=crypto.webcrypto}={}){
  const c={files:[]},other={files:[]},state={active:c},requests=[],binary=[],cancelled=[];let connected=true;
  const host={state,canSend:()=>connected,canBinaryUploads:()=>connected,uploadContext:()=>({agentEpoch:'epoch-workspace',opWindow:'window-workspace',retryMs:120000,authContext:'1'.repeat(64)}),
    request:(type,fields,cb)=>{requests.push({type,...fields,cb});return 'request-'+requests.length;},requestBinary:(header,bytes,cb)=>{binary.push({header,bytes,cb});return 'binary-'+binary.length;},cancelRequest:id=>cancelled.push(id),toast:()=>{},renderAttachments:()=>{},renderComposer:()=>{}};
  const ctx={window:{createBinaryUploadClient:options=>createBinaryUploadClient({...options,crypto:cryptoImpl}),TTTransport:wire},crypto:cryptoImpl,Uint8Array,console,btoa:s=>Buffer.from(s,'binary').toString('base64')};vm.createContext(ctx);
  // Exercise the real attachment/upload closure without booting unrelated preview DOM.
  vm.runInContext(source.slice(0,source.indexOf('  function renderTodo()'))+' return {addFiles, disconnected, ...(typeof reconnected === "function" ? {reconnected} : {}), ...(typeof addBinaryImages === "function" ? {addBinaryImages} : {}), ...(typeof authenticationChanged === "function" ? {authenticationChanged} : {})};};',ctx);
  const work=ctx.window.createWorkspace(host);
  return {work,host,c,other,state,requests,binary,cancelled,setConnected:v=>connected=v};
}
function prefixHashGate(){
  const real=crypto.webcrypto;let first=true,release;const wait=new Promise(r=>{release=r;});
  const cryptoImpl={getRandomValues:real.getRandomValues.bind(real),subtle:{digest:async(algorithm,data)=>{
    const bytes=new Uint8Array(data),prefix=bytes.length===17&&bytes[0]===84&&bytes[1]===84&&bytes[2]===85&&bytes[3]===80&&bytes[4]===49;
    if(prefix&&first){first=false;await wait;}
    return real.subtle.digest(algorithm,data);
  }}};
  return {cryptoImpl,release};
}
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await new Promise(r=>setTimeout(r,1));}assert.fail('workspace upload did not become ready');}
test('workspace binary images use the captured conversation and no base64 request',async()=>{
  const f=fixture();assert.equal(typeof f.work.addBinaryImages,'function');
  assert.equal(f.work.addBinaryImages(f.other,[new File(['abc'],'photo.jpg',{type:'image/jpeg'})]),1);f.state.active=f.c;
  await until(()=>f.requests.length===1);assert.equal(f.c.files.length,0);assert.equal(f.other.files.length,1);assert.equal(f.requests[0].type,'upload_init');assert.equal(f.requests[0].mime,'image/jpeg');
  f.work.disconnected('offline');assert.equal(f.other.files[0].status,'paused');assert.equal(f.requests.some(m=>m.type==='upload_cancel'),false);
  // Release the pending retry timer without creating requests in this fixture.
  f.other.files[0].file=null;f.work.reconnected();
});
test('workspace admits at most three binary jobs and queues the rest without losing Files',async()=>{
  const f=fixture();f.work.addFiles(Array.from({length:4},(_,i)=>new File(['x'],'file-'+i)));await until(()=>f.requests.length===3);
  assert.equal(f.c.files.filter(a=>a.status==='queued').length,1);assert.equal(f.c.files.length,4);
  for(const a of f.c.files)assert.ok(a.file);f.work.disconnected('offline');
  for(const a of f.c.files)a.file=null;f.work.reconnected();
});
test('finishing one binary file starts exactly one queued file',async()=>{
  const f=fixture();f.work.addFiles(Array.from({length:4},(_,i)=>new File(['x'],'file-'+i)));await until(()=>f.requests.length===3);
  const init=f.requests[0],prefixHash=crypto.createHash('sha256').update(wire.chainStartBytes(1)).digest('hex');
  init.cb(null,{ok:true,id:init.id,status:'active',received:0,nextSeq:0,prefixHash});await until(()=>f.binary.length===1);
  const block=f.binary[0];block.cb(null,{ok:true,id:init.id,seq:0,status:'complete',done:true,path:'/fixture/file',received:1,nextSeq:1,prefixHash:block.header.rootHash});
  await until(()=>f.requests.length===4);const completed=f.c.files.find(a=>a.id===init.id);assert.ok(completed);assert.equal(completed.status,'done');assert.equal(f.c.files.filter(a=>a.status==='uploading').length,3);
  f.work.disconnected('offline');for(const a of f.c.files)a.file=null;f.work.reconnected();
});
test('finishing a hash-reordered binary file matches completion by upload id',async()=>{
  const gate=prefixHashGate(),f=fixture({cryptoImpl:gate.cryptoImpl});
  try{
    f.work.addFiles(Array.from({length:4},(_,i)=>new File(['x'],'reordered-'+i)));
    await until(()=>f.requests.length===2);assert.equal(f.c.files.filter(a=>a.status==='uploading').length,3);gate.release();
    await until(()=>f.requests.length===3);const init=f.requests[0];assert.notEqual(init.id,f.c.files[0].id);
    const prefixHash=crypto.createHash('sha256').update(wire.chainStartBytes(1)).digest('hex');
    init.cb(null,{ok:true,id:init.id,status:'active',received:0,nextSeq:0,prefixHash});await until(()=>f.binary.length===1);
    const block=f.binary[0];block.cb(null,{ok:true,id:init.id,seq:0,status:'complete',done:true,path:'/fixture/reordered-file',received:1,nextSeq:1,prefixHash:block.header.rootHash});
    await until(()=>f.requests.length===4);const completed=f.c.files.find(a=>a.id===init.id);assert.ok(completed);assert.equal(completed.status,'done');assert.equal(f.c.files[0].status,'uploading');assert.equal(f.c.files.filter(a=>a.status==='uploading').length,3);
  }finally{f.work.disconnected('offline');for(const a of f.c.files)a.file=null;f.work.reconnected();}
});
test('without negotiated binary capability workspace keeps legacy base64 behavior',async()=>{
  const f=fixture();f.host.canBinaryUploads=()=>false;f.work.addFiles([new File(['abc'],'legacy.txt')]);await until(()=>f.requests.length===1);
  const request=f.requests[0];assert.equal(request.type,'upload');assert.equal(request.data,'YWJj');assert.equal(request.last,true);
  request.cb(null,{ok:true,id:request.id,seq:0,received:3,done:true,path:'/fixture/legacy.txt'});assert.equal(f.c.files[0].status,'done');assert.equal(f.c.files[0].path,'/fixture/legacy.txt');assert.equal(f.binary.length,0);
});
test('authentication change marks queued and active files unknown without starting queued uploads',async()=>{
  const f=fixture();f.work.addFiles(Array.from({length:4},(_,i)=>new File(['x'],'file-'+i)));await until(()=>f.requests.length===3);
  f.work.authenticationChanged('登录已改变，请先核对');f.work.reconnected();await new Promise(r=>setTimeout(r,5));
  assert.equal(f.requests.length,3);assert.equal(f.c.files.length,4);for(const a of f.c.files){assert.equal(a.status,'failed');assert.equal(a.unknown,true);assert.ok(a.file);}
});
test('stage4 upload owner comes from the captured conversation even after switching active chat',async()=>{
 const f=fixture();Object.assign(f.other,{sessionId:'chat-owner',cwd:'/fixture/owner'});Object.assign(f.c,{sessionId:'wrong-chat',cwd:'/fixture/wrong'});
 f.work.addBinaryImages(f.other,[new File(['abc'],'owned.jpg',{type:'image/jpeg'})]);await until(()=>f.requests.length===1);
 assert.equal(f.requests[0].sessionId,'chat-owner');assert.equal(f.requests[0].cwd,'/fixture/owner');f.work.disconnected('offline');f.other.files[0].file=null;f.work.reconnected();
});
