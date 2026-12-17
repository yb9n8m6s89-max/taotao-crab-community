'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createRemoteTools}=require('../src/group-chat/remote-tools');
const {createRemoteGroupChat}=require('../src/remote-group-chat');
test('工作台的工具授权仅当前连接可单次使用，切群、拒绝、断开和重放均不执行', async t=>{
 let accept=true,calls=0,connections=0,now=0;
 const peer={from:'one',source:'abc'},other={...peer,from:'two'};
 const tools=createRemoteTools({
  resolve:async()=>({cwd:'/fixture',env:{},servers:{demo:{env:{SAMPLE:'private-test'}}}}),
  connect:async(cfg,options,consume)=>{
   connections++;
   await consume(new Map([['read',{}]]),async()=>{calls++;return {content:[{type:'text',text:'private-test'}]};},new AbortController().signal);
  },
 });
 const chat=createRemoteGroupChat({tools,runner:{isRunning:()=>false},workspace:x=>x,makeRedactor:()=>s=>s,
   store:{getGroup:id=>({id,cwd:'/fixture',members:[]})},confirm:async()=>accept,allowsUnattendedTools:()=>true,now:()=>now});
 t.after(()=>chat.reset());
 const rpc=(request,who=peer)=>chat.handle('tools',{groupId:'g',server:'demo',...request},()=>{},who);
 const confirm=(token,who=peer)=>chat.handle('confirm',token,()=>{},who);
 assert.deepEqual(await rpc({op:'list'}),['demo']);
 const auth=await rpc({op:'start'});assert.equal(connections,0);
 await assert.rejects(confirm(auth,other));await assert.rejects(confirm(auth,{...peer,source:'other'}));
 const {id}=await confirm(auth);await assert.rejects(confirm(auth));assert.equal(connections,1);
 const request={op:'call',id,tool:'read',args:{}};
 await assert.rejects(rpc({...request,args:[]}));
 await assert.rejects(confirm(await rpc({...request,groupId:'other'})));
 await assert.rejects(confirm(await rpc(request,other),other));
 accept=false;await assert.rejects(rpc(request));accept=true;
 const expired=await rpc(request);now+=90000;await assert.rejects(confirm(expired));
 const good=await rpc(request);assert.equal(calls,0);
 assert.equal((await confirm(good)).text,'[已隐藏]');await assert.rejects(confirm(good));
 const pending=await rpc(request);chat.disconnect(peer);
 await assert.rejects(confirm(pending));await assert.rejects(confirm(await rpc(request)));
 assert.equal(calls,1);
});

test('手机工具截图压缩仍过大时给出明确提示',async t=>{
 const tools=createRemoteTools({
   resolve:async()=>({cwd:'/fixture',env:{},servers:{demo:{}}}),resize:()=>undefined,
   connect:async(_cfg,_options,consume)=>consume(new Map([['view',{}]]),async()=>({
     content:[{type:'image',mimeType:'image/png',data:'A'.repeat(600000)}]
   }),new AbortController().signal)
 });
 t.after(()=>tools.reset());
 const call=body=>tools.handle({from:'one',source:'abc'},{server:'demo',groupId:'g',...body},()=>{});
 const {id}=await call({op:'start'});
 const reply=await call({op:'call',id,tool:'view',args:{}});
 assert.equal(reply.image,undefined);assert.match(reply.text,/截图过大已省略/);
});
