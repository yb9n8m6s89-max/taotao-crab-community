'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {importGroupFiles,validateGroupAttachments} = require('../src/group-chat/attachments');
const {createBinaryUploadClient} = require('../remote/web/upload-client');
const {createUploads} = require('../src/remote-upload');
const {createRemoteGroupChat} = require('../src/remote-group-chat');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'group-media-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cwd = path.join(dir,'workspace');
  fs.mkdirSync(cwd);
  return {dir, group:{id:'room-a',cwd,name:'测试群',executionMode:'confirm',members:[{id:'m1',name:'测试',engineType:'model'}]}};
}

test('desktop import keeps video, image, generic and empty files scoped to a group and rejects replaced links', async t=>{
  const {dir,group} = fixture(t);
  const names = ['产品.mp4','参考.png','商品.json','空文件'];
  const files = names.map((name,i)=>{
    const file=path.join(dir,name);
    fs.writeFileSync(file,Buffer.alloc(i===3?0:80+i,i));
    return file;
  });
  const paths = await importGroupFiles(group,files);
  assert.deepEqual(validateGroupAttachments(group,paths).map(a=>a.name),names);
  paths.forEach((rel,i)=>assert.deepEqual(fs.readFileSync(path.join(group.cwd,rel)),fs.readFileSync(files[i])));
  assert.throws(()=>validateGroupAttachments({...group,id:'room-b'},paths),/本群/);
  for(const bad of ['../outside','/etc/passwd','./config.json']) assert.throws(()=>validateGroupAttachments(group,[bad]));
  const target=path.join(group.cwd,paths[0]);fs.unlinkSync(target);fs.symlinkSync(files[0],target);
  assert.throws(()=>validateGroupAttachments(group,[paths[0]]),/链接/);
  await assert.rejects(importGroupFiles(group,[target]));
  const huge=path.join(dir,'large.mp4');fs.writeFileSync(huge,'');fs.truncateSync(huge,500*1024*1024+1);
  await assert.rejects(importGroupFiles(group,[huge]),/500 MB/);
});

test('browser binary upload transfers video through native confirmation to the chosen group and then to the send adapter', async t=>{
  const {dir,group}=fixture(t);
  const authContext='a'.repeat(64), peer={from:'original-phone',source:'b'.repeat(64)};
  const context={authContext,agentEpoch:'fixture-epoch',opWindow:'fixture-window'};
  const callbacks=new Map();let nextId=0;
  const uploads=createUploads({tempDir:path.join(dir,'temporary'),rootDir:path.join(dir,'uploads'),
    getOperationContext:()=>context,send:ack=>{const cb=callbacks.get(ack.reqId);callbacks.delete(ack.reqId);queueMicrotask(()=>cb(null,ack));}});
  t.after(()=>uploads.reset());
  function send(packet,bytes,cb) {
    const reqId=String(++nextId);callbacks.set(reqId,cb);
    uploads.handle({...packet,...peer,reqId},bytes);return reqId;
  }
  const receipt=Promise.withResolvers();
  const client=createBinaryUploadClient({canSend:()=>true,context:()=>context,
    request:(type,msg,cb)=>send({t:type,...msg},undefined,cb),requestBinary:send,cancelRequest:()=>{},
    onChange:a=>{if(a.status==='failed')receipt.reject(Error(a.error));},onComplete:(_a,proof)=>receipt.resolve(proof)});
  const data=Buffer.alloc(524288+17,8),file=new File([data],'电影.mp4',{type:'video/mp4'});
  await client.start({file,name:file.name,size:file.size});
  const proof=await receipt.promise;
  let forwarded, approvals=0;
  const api=createRemoteGroupChat({store:{getGroup:id=>id===group.id?group:null},
    runner:{isRunning:()=>false,sendMessage:async payload=>{forwarded=payload;return {ok:true};}},
    workspace:()=>group.cwd,makeRedactor:()=>s=>s,readOnlyAgent:()=>true,allowsUnattendedTools:()=>false,
    resolveUpload:uploads.resolveGroupUpload,confirm:async()=>{approvals++;return true;}});
  const handle=(action,payload,from=peer)=>api.handle(action,payload,()=>{},from);
  const add={groupId:group.id,proofs:[proof]};
  await assert.rejects(handle('attach',add,{...peer,from:'replacement-phone'}),/凭据/);
  await assert.rejects(handle('attach',add,{...peer,source:'c'.repeat(64)}),/凭据/);
  await assert.rejects(handle('attach',{...add,proofs:[{id:proof.id,resumeToken:'f'.repeat(64)}]}),/凭据/);
  await assert.rejects(handle('attach',{groupId:group.id,paths:['/tmp/local-file']}),/重新选择/);
  const approval=await handle('attach',add);
  assert.equal(fs.existsSync(path.join(group.cwd,'群聊附件')),false);
  await assert.rejects(handle('confirm',approval,{...peer,from:'replacement-phone'}),/失效/);
  const paths=await handle('confirm',approval);
  assert.equal(approvals,1);
  assert.deepEqual(fs.readFileSync(path.join(group.cwd,paths[0])),data);
  await handle('send',{groupId:group.id,text:'',mentionIds:['m1'],attachments:paths.map(relPath=>({relPath}))});
  assert.deepEqual(forwarded.attachments,[{name:'电影.mp4',relPath:paths[0],size:data.length}]);
  assert.equal(approvals,1);
  const source=uploads.resolveGroupUpload(proof,peer);
  fs.renameSync(source.file,source.file+'.original');fs.writeFileSync(source.file,'replacement');
  const changed=await handle('attach',add);
  await assert.rejects(handle('confirm',changed),/已变化/);
});

test('remote snapshots carry bounded delivery evidence while omitting baseline fingerprints and absolute paths', async t=>{
  const {group}=fixture(t);
  const evidence={passed:true,files:[{path:'src/index.js',status:'changed',digest:'private'},{path:'/tmp/hidden',status:'new'}],
    tests:[{command:'npm test',code:0,output:'x'.repeat(2400),environment:'private'}]};
  const message={id:'message',plan:{type:'direct',baseline:{private:true},evidence,tasks:[{id:'task',kind:'code',reviewer:'验收员',evidence,baseline:{private:true}}]}};
  const api=createRemoteGroupChat({store:{getGroup:()=>group,listMessages:()=>[message]},runner:{runId:()=>''},workspace:()=>true,makeRedactor:()=>s=>s});
  const {messages}=await api.handle('messages',{id:group.id},()=>{},{});
  const wire=messages[0].plan;
  assert.deepEqual(wire.evidence.files,[{path:'src/index.js',status:'changed'}]);
  assert.equal(wire.tasks[0].evidence.tests[0].output.length,1600);
  assert.equal(wire.tasks[0].reviewer,'验收员');
  assert.doesNotMatch(JSON.stringify(wire),/private|baseline|hidden/);
});

test('chat adapter sends selected text and actual image bytes through supported protocols and labels unreadable videos',async t=>{
  const {dir,group}=fixture(t);
  const docs=path.join(dir,'说明.md'),photo=path.join(dir,'图片.png'),clip=path.join(dir,'电影.mp4');
  fs.writeFileSync(docs,'这是需要模型阅读的文件正文');
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+X2uQAAAAASUVORK5CYII=','base64');
  fs.writeFileSync(photo,png);fs.writeFileSync(clip,Buffer.from('fake-video'));
  const files=await importGroupFiles(group,[docs,photo,clip]);
  const {modelAttachmentInput}=require('../src/group-chat/attachments');
  const text=await modelAttachmentInput(group,files,{vision:false,prompt:'看一下'});
  assert.match(text.prompt,/这是需要模型阅读的文件正文/);assert.match(text.prompt,/模型未声明图像输入能力/);assert.match(text.prompt,/电影.mp4：此模型无法/);
  assert.equal(text.images.length,0);
  const input=await modelAttachmentInput(group,files,{vision:true,prompt:'看一下'});
  assert.deepEqual(input.images,[{bytes:png,mediaType:'image/png'}]);
  const {chatCompletion}=require('../src/helpers/chat-client');
  for (const protocol of ['openai','anthropic','openai-responses','gemini']) {
    let request;
    await assert.rejects(chatCompletion({...input,model:'fixture',provider:{id:'fixture',baseUrl:'http://127.0.0.1/v1',protocol},
      fetchImpl:async(_url,options)=>{request=JSON.parse(options.body);return new Response('',{status:400});}}));
    assert.ok(request,protocol);
    assert.ok(JSON.stringify(request).includes(png.toString('base64')),protocol);
  }
});

test('phone history deletion, explicit kind-only dispatch and failed-task reassignment keep confirmation and group ownership',async t=>{
  const {group}=fixture(t), events=[], calls=[], prompts=[];
  group.members.push({id:'m2',name:'工程师',engineType:'agent',engineId:'codex',canWrite:true});
  const plan={id:'msg',plan:{type:'direct',status:'partial',tasks:[{id:'task',title:'工作',memberId:'m1',status:'error'}]}};
  const store={getGroup:()=>group,listMessages:()=>[plan],deleteMessage:(id,messageId)=>calls.push({deleted:messageId,id})};
  const runner={isRunning:()=>false,runId:()=>null,
    sendMessage:async data=>{calls.push(data);return {ok:true};},executePlan:async data=>{calls.push(data);return {ok:true};}};
  const api=createRemoteGroupChat({store,runner,workspace:()=>group.cwd,makeRedactor:()=>s=>s,event:e=>events.push(e),
    readOnlyAgent:()=>true,allowsUnattendedTools:()=>false,confirm:async (...args)=>{prompts.push(args);return true;}});
  const peer={from:'orig',source:'fixture'}, call=(action,data,caller=peer)=>api.handle(action,data,()=>{},caller);
  const post={groupId:group.id,dispatch:true,text:'实现并验证',mentionIds:['m2'],assignments:[{memberId:'m2',kind:'code'}]};
  const approval=await call('send',post);
  assert.equal(calls.length,0);
  await call('confirm',approval);assert.equal(calls[0].assignments[0].kind,'code');
  const retry={groupId:group.id,messageId:'msg',taskId:'task',memberId:'m2'};
  await assert.rejects(call('execute-plan',{...retry,memberId:'other'}));
  const retryApproval=await call('execute-plan',retry);
  await assert.rejects(call('confirm',retryApproval,{...peer,from:'new'}),/失效/);
  await call('confirm',retryApproval);assert.deepEqual(calls[1],retry);
  const deletion=await call('delete-message',{groupId:group.id,messageId:'msg'});
  assert.equal(calls.length,2);
  await call('confirm',deletion);assert.deepEqual(calls[2],{deleted:'msg',id:group.id});
  assert.deepEqual(events,[{type:'groups-changed',groupId:group.id}]);assert.equal(prompts.length,3);
});

test('desktop native speech events update only the owning group draft and discard a late final after leaving it',async ()=>{
  const vm=require('node:vm');
  const app=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
  const block=app.slice(app.indexOf("  const voice = { on: false, base: '' };"),app.indexOf('  // ================= 发送 ================='));
  const input={value:'原普通草稿'};
  let onVoice, end=0, stopCalls=0;
  const groupDictate=vm.runInNewContext(block+'\ngroupDictate',{
    window:{api:{voiceStart:async()=>true,voiceStop:async()=>{stopCalls++;},onVoice:handler=>{onVoice=handler;}}},
    tr:s=>s,accepted:b=>{if(!b)throw Error();},reportError:e=>{throw e;},input});
  const text=[], errors=[];
  const stop=groupDictate(s=>text.push(s),e=>errors.push(e),()=>end++);
  await new Promise(r=>setImmediate(r));
  onVoice({type:'partial',text:'部分'});stop(false);onVoice({type:'final',text:'完整文本'});onVoice({type:'end'});
  assert.deepEqual(text,['部分','完整文本']);assert.equal(end,1);
  const cancel=groupDictate(s=>text.push(s),e=>errors.push(e),()=>end++);
  await new Promise(r=>setImmediate(r));cancel(true);
  onVoice({type:'final',text:'离开群后'});onVoice({type:'end'});
  assert.equal(text.length,2);assert.equal(input.value,'原普通草稿');assert.equal(stopCalls,2);assert.equal(errors.length,0);
});
test('群聊拦截配置、密钥、隐藏目录中的普通文件，历史选择也复查', async t=>{
 const {group,dir}=fixture(t);
 for(const name of ['.env','.env.local','helpers.json','config.json','id_rsa','id_ed25519','server.key','key.pem','.ssh/note.txt']){
  const file=path.join(dir,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,'test only');
  await assert.rejects(importGroupFiles(group,[file]),/敏感/);
 }
 const normal=path.join(dir,'info.txt');fs.writeFileSync(normal,'fixture');
 const [rel]=await importGroupFiles(group,[normal]);
 const blocked=path.join(path.dirname(rel),'helpers.json');
 fs.renameSync(path.join(group.cwd,rel),path.join(group.cwd,blocked));
 assert.throws(()=>validateGroupAttachments(group,[blocked]),/敏感/);
});
