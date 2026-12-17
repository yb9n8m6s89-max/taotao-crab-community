'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createDownloadClient,saveFile}=require('../remote/web/download-client');
const wire=require('../remote/web/transport');
test('binary download wire accepts only bounded, typed downlink frames',()=>{
 const h={t:'download_chunk',to:'phone',reqId:'job-1',seq:0,offset:0,last:true};assert.equal(wire.decodeFrame(wire.encodeFrame(h,Uint8Array.of(255))).header.t,'download_chunk');
 for(const patch of [{seq:-1},{offset:-1},{last:1},{evil:'x'}])assert.throws(()=>wire.encodeFrame({...h,...patch},new Uint8Array(1)));
 assert.throws(()=>wire.encodeFrame(h,new Uint8Array(524289)));
});
test('client negotiates both peers, ACKs after receiving, waits complete before save, cancels/discards on failure',()=>{
 let supported=false;const sent=[],states=[];const client=createDownloadClient({canUse:()=>supported,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});
 assert.equal(client.start({path:'a',cwd:'/work'}),false);assert.match(states.at(-1).error,/更新电脑\/中转/);supported=true;client.start({path:'a',cwd:'/work'});const reqId=sent.at(-1).reqId;
 client.receive({t:'download_ready',reqId,size:3,name:'a.txt',mime:'text/plain'});assert.equal(sent.at(-1).seq,-1);
 client.receiveBinary({header:{t:'download_chunk',reqId,seq:0,offset:0,last:true},payload:Uint8Array.of(1,2,3)});assert.equal(sent.at(-1).received,3);assert.ok(!states.at(-1).file);
 client.receive({t:'download_complete',reqId});assert.equal(states.at(-1).file.size,3);
 assert.equal(client.start({path:'b',cwd:'/work'}),false);client.disconnect();assert.equal(states.at(-1).status,'ready');assert.equal(states.at(-1).file.size,3);client.cancel();client.start({path:'b',cwd:'/work'});client.disconnect();assert.equal(states.at(-1).status,'failed');assert.ok(!states.at(-1).file);
});
test('phone saving selects native file sharing or Blob link and keeps share dismissal retryable',async()=>{
 const file=new File(['hello'],'a.txt',{type:'text/plain'}),shared=[];
 assert.equal(await saveFile(file,{navigator:{canShare:({files})=>files[0]===file,share:async p=>shared.push(p)}}),'shared');assert.equal(shared[0].files[0],file);
 const actions=[],anchor={click(){actions.push('click');},remove(){actions.push('remove');}},deps={navigator:{canShare:()=>false},document:{createElement:()=>anchor,body:{append:a=>assert.equal(a,anchor)}},URL:{createObjectURL:()=> 'blob:test',revokeObjectURL:u=>actions.push(u)},setTimer:fn=>fn()};
 assert.equal(await saveFile(file,deps),'downloaded');assert.equal(anchor.download,'a.txt');assert.deepEqual(actions,['click','remove','blob:test']);
 assert.equal(await saveFile(file,{navigator:{canShare:()=>true,share:async()=>{throw Object.assign(Error(),{name:'AbortError'});}}}),'cancelled');
});
test('client rejects malformed/over-limit metadata, out-of-order and short final chunks without exposing a file',()=>{
 for(const bad of [{size:524288001},{size:-1},{name:'../private'},{name:''}]){
  const sent=[],states=[],api=createDownloadClient({canUse:()=>true,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});api.start({path:'a',cwd:'/work'});api.receive({t:'download_ready',reqId:sent[0].reqId,size:3,name:'a',mime:'text/plain',...bad});assert.equal(states.at(-1).status,'failed');assert.ok(!states.at(-1).file);assert.equal(sent.at(-1).t,'download_cancel');
 }
 for(const bad of [{seq:1},{offset:1},{last:true}]){
  const sent=[],states=[],api=createDownloadClient({canUse:()=>true,send:m=>{sent.push(m);return true;},onChange:s=>states.push(s)});api.start({path:'a',cwd:'/work'});const reqId=sent[0].reqId;api.receive({t:'download_ready',reqId,size:3,name:'a',mime:'text/plain'});api.receiveBinary({header:{t:'download_chunk',reqId,seq:0,offset:0,last:false,...bad},payload:Uint8Array.of(1)});assert.equal(states.at(-1).status,'failed');assert.ok(!states.at(-1).file);
 }
});

test('saveFile supports Save As picker (any folder) and explicit direct download bypassing share',async()=>{
 const file=new File(['wavbytes'],'voice.wav',{type:'audio/wav'});
 let pickedOpts=null,written=null,closed=false;
 const picked=await saveFile(file,{
  mode:'picker',
  showSaveFilePicker:async opts=>{pickedOpts=opts;return {createWritable:async()=>({write:async f=>{written=await f.text();},close:async()=>{closed=true;}})};}
 });
 assert.equal(picked,'picked');assert.equal(pickedOpts.suggestedName,'voice.wav');assert.equal(pickedOpts.types[0].accept['audio/wav'][0],'.wav');assert.equal(written,'wavbytes');assert.equal(closed,true);
 assert.equal(await saveFile(file,{mode:'picker',showSaveFilePicker:async()=>{throw Object.assign(Error(),{name:'AbortError'});}}),'cancelled');
 const clicks=[],anchor={click(){clicks.push('click');},remove(){clicks.push('remove');}};
 const direct=await saveFile(file,{mode:'download',navigator:{canShare:()=>true,share:()=>{throw Error('must not call share in download mode');}},document:{createElement:()=>anchor,body:{append:()=>{}}},URL:{createObjectURL:()=> 'blob:direct',revokeObjectURL:()=>{}},setTimer:fn=>fn()});
 assert.equal(direct,'downloaded');assert.equal(anchor.download,'voice.wav');assert.deepEqual(clicks,['click','remove']);
});
