'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function fixture(){
  const c={key:'one',cwd:'/empty-fixture',title:'测试',started:false,running:false,perms:new Map(),aiTexts:[{text:'本地回复。第二句。'}]},calls=[],input={value:'键盘草稿'},state={convs:new Map([['one',c]]),attachments:[{path:'/user/attachment'}],tasks:[],helpers:{providers:[]},sessions:[]},config={permissionMode:'default',workspaces:[]};
  const ctx={state,input,URL,crypto:require('node:crypto'),MODELS:[{id:'',name:'默认模型'},{id:'haiku',name:'Haiku'}],conversationVisits:new Map(),uiActionTarget:null,console,
    activeConv:()=>c,workspace:()=>'/empty-fixture',cfg:()=>config,basename:p=>p.split('/').at(-1),convRef:x=>(x.started?'c:':'new:')+x.key,
    setConfig:async patch=>{calls.push(['config',patch]);Object.assign(config,patch);},renderComposer(){},renderAttachments(){},autosize(){},
    sendMessage:async options=>{calls.push(['send',input.value,state.attachments.slice(),options]);input.value='';},
    window:{ProviderUsable:require('../src/renderer/provider-usable'),api:{listWebChats:async()=>[{id:'claude',name:'Claude'}],openWebChat:async id=>calls.push(['web',id])}},
    accepted:x=>x,stopConv:async x=>calls.push(['stop',x.key]),renameConversation:async(x,n)=>calls.push(['rename',x.key,n]),togglePin:async x=>calls.push(['pin',x]),
    copyText:async x=>calls.push(['copy',x]),voiceSettingsPanel:{openSettings:async()=>calls.push(['voice-settings'])},refreshProviderQuota:async()=>{},$:()=>null};
  vm.createContext(ctx);
  const from=source.indexOf('  function planModels('),to=source.indexOf('  async function installAppActions(',from);
  vm.runInContext(source.slice(from,to)+';this.handlers=appActionHandlers();',ctx);
  return {ctx,c,calls,input,state,handlers:ctx.handlers,meta:{origin:'voice',targetRef:'new:one',nativeConfirmed:false}};
}
test('voice send isolates the keyboard draft and attachments and applies only its task permission',async()=>{
  const h=fixture();await h.handlers['conversation.send']({text:'只回复你好'},h.meta);
  assert.equal(h.calls[0][0],'send');assert.equal(h.calls[0][1],'只回复你好');assert.equal(h.calls[0][2].length,0);assert.equal(h.calls[0][3].permissionMode,'acceptEdits');assert.equal(h.input.value,'键盘草稿');assert.equal(h.state.attachments[0].path,'/user/attachment');assert.equal(h.ctx.cfg().permissionMode,'default');
});
test('a failed voice send restores the draft without swallowing the failure',async()=>{
  const h=fixture();h.ctx.sendMessage=async()=>{h.input.value='';throw Error('failed');};await assert.rejects(h.handlers['conversation.send']({text:'你好'},h.meta));assert.equal(h.input.value,'键盘草稿');assert.equal(h.state.attachments.length,1);
});
test('changed conversation identity refuses send, model and file operations',async()=>{
  const h=fixture(),meta={...h.meta,targetRef:'c:other'};for(const [id,args]of [['conversation.send',{text:'不要发送'}],['model.set',{model:'haiku'}],['panel.openFile',{path:'readme.md'}]])await assert.rejects(h.handlers[id](args,meta));assert.equal(h.calls.length,0);
});
test('phone file preview rechecks authorization after reading and never uses the unrestricted file path',async()=>{
 const h=fixture(),opened=[];let valid=true;h.ctx.window.api.phonePanelRead=async()=>({path:'/empty-fixture/a.txt',text:'example'});h.ctx.window.api.phonePanelCheck=()=>valid;h.ctx.window.Panel={phoneFileToken:()=>({}),openPhoneFile:(c,result)=>(opened.push([c.key,result.text]),true),openFile:()=>{throw Error('unsafe fallback');}};
 const meta={origin:'phone',targetRef:'new:one',phoneProof:'proof'};await h.handlers['panel.openFile']({path:'a.txt'},meta);assert.deepEqual(opened,[['one','example']]);valid=false;await assert.rejects(h.handlers['panel.openFile']({path:'a.txt'},meta));assert.equal(opened.length,1);
});
test('model selection updates the app conversation without changing voice provider settings',async()=>{
  const h=fixture();await h.handlers['model.set']({model:'haiku'},h.meta);assert.equal(h.calls.length,1);assert.equal(h.calls[0][0],'config');assert.equal(h.calls[0][1].model,'haiku');assert.equal(Object.keys(h.calls[0][1]).length,1);
});
test('phone model and thinking change disclose the inherited global effect',async()=>{
 const h=fixture(),meta={origin:'phone',targetRef:'new:one',phoneProof:'proof'};
 assert.match((await h.handlers['model.set']({model:'haiku'},meta)).text,/全局/);
 assert.match((await h.handlers['effort.set']({level:'low'},meta)).text,/全局/);
});
test('command approval needs native confirmation and ambiguous permission requests do not guess',async()=>{
  const h=fixture();let allowed=0;h.c.perms.set('p',{toolName:'Bash',allow:async()=>allowed++,deny:async()=>{}});await assert.rejects(h.handlers['permission.respond']({allow:true},h.meta));assert.equal(allowed,0);await h.handlers['permission.respond']({allow:true},{...h.meta,nativeConfirmed:true});assert.equal(allowed,1);h.c.perms.set('p2',{toolName:'Write',allow:async()=>allowed++});await assert.rejects(h.handlers['permission.respond']({allow:true},h.meta));assert.equal(allowed,1);
});
test('permission responses bind the exact request id across sidebar switches and cannot approve its replacement',async()=>{
 const h=fixture();let allowed=0;h.c.perms.set('request-one',{toolName:'Write',allow:async()=>allowed++,deny:async()=>{}});
 await h.handlers['permission.respond']({allow:true},{...h.meta,targetRef:'request-one'});assert.equal(allowed,1);
 h.c.perms.delete('request-one');h.c.perms.set('request-two',{toolName:'Write',allow:async()=>allowed++});
 await assert.rejects(h.handlers['permission.respond']({allow:true},{...h.meta,targetRef:'request-one'}));assert.equal(allowed,1);
});
test('web actions accept only a saved named site and never arbitrary model URLs',async()=>{
  const h=fixture();await assert.rejects(h.handlers['web.open']({site:'https://untrusted.example'}));assert.equal(h.calls.length,0);await h.handlers['web.open']({site:'Claude'});assert.deepEqual(h.calls[0],['web','claude']);
});
test('published context includes only bounded metadata, never keys or message bodies',()=>{
  const h=fixture();h.state.helpers.providers=[{id:'fixture',name:'测试',apiKey:'sensitive-fixture',models:[{id:'chat',kind:'chat'}]}];h.c.aiTexts=[{text:'private-conversation-body'}];const context=h.ctx.actionContext(),encoded=JSON.stringify(context);assert.ok(!encoded.includes('sensitive-fixture'));assert.ok(!encoded.includes('private-conversation-body'));assert.equal(context.models[2].id,'ext:fixture/chat');assert.equal(context.conversations[0].ref,'new:one');
});
test('D13 rejected context publication blocks the action and exposes only a plain Chinese error',async()=>{
 const h=fixture(),clientWindow={};new Function('window',fs.readFileSync(path.join(__dirname,'../src/renderer/app-actions.js'),'utf8'))(clientWindow);let invoked=0;
 for(const reject of [()=>{throw Error("Error invoking remote method: private");},async()=>{throw Error("Error invoking remote method: private");}]){
  h.ctx.window.api.appActionPublishContext=reject;
  const client=clientWindow.AppActionsRenderer.create({actions:['conversation.new'],handlers:{},invoke:async()=>{invoked++;},subscribe:()=>()=>{},reply:async()=>{},getContext:()=>({}),publish:v=>h.ctx.publishActionContextSafe(v)});
  await assert.rejects(client.run('conversation.new',{}),e=>e.message==='操作暂时不可用，请稍后重试');client.dispose();
 }assert.equal(invoked,0);
});

test('sidebar actions preserve the explicitly selected saved conversation instead of acting on the current one',async()=>{
 const h=fixture();h.state.sessions=[{id:'saved-other',cwd:'/other',title:'另一个对话'}];
 await h.handlers['conversation.rename']({name:'新标题',ref:'session:saved-other'},{origin:'ui'});assert.equal(h.calls[0][0],'rename');assert.equal(h.calls[0][1],undefined);
 await h.handlers['conversation.pin']({ref:'session:saved-other'},{origin:'ui'});assert.deepEqual(h.calls[1],['pin','saved-other']);
 await assert.rejects(h.handlers['conversation.rename']({name:'不该改',ref:'session:saved-other'},{origin:'voice',targetRef:'new:one'}));
});

test('17.3 reopened sidebar target appears once in the real validated action context',()=>{
 const h=fixture();h.state.sessions=[{id:'saved-child',cwd:'/empty-fixture',title:'派活子对话'},{id:'other',cwd:'/empty-fixture',title:'另一个对话'}];h.ctx.uiActionTarget='session:saved-child';
 const context=JSON.parse(JSON.stringify(h.ctx.actionContext()));
 assert.equal(context.conversations.filter(c=>c.ref==='session:saved-child').length,1);
 assert.equal(context.activeConversation.ref,'new:one');
 assert.ok(context.conversations.some(c=>c.ref==='session:other'));
 assert.ok(require('../src/app-actions/context').validateContext(context),'main process accepts the real sidebar snapshot');
});

test('voice model names resolve to real picker ids; default clears the id and unknown names fail closed',async()=>{
 const h=fixture();await h.handlers['model.set']({model:'默认'},h.meta);assert.equal(h.calls[0][1].model,'');
 await h.handlers['model.set']({model:'海酷'},h.meta);assert.equal(h.calls[1][1].model,'haiku');
 await assert.rejects(h.handlers['model.set']({model:'不存在的模型'},h.meta));assert.equal(h.calls.length,2);
});
test('voice settings change only a fixed option and preserve the nested remote connection',async()=>{
 const h=fixture();h.ctx.cfg().remote={enabled:true,keepAwake:false};await h.handlers['settings.option.set']({key:'keepAwakeWhileRemote',boolValue:true});assert.equal(h.ctx.cfg().remote.enabled,true);assert.equal(h.ctx.cfg().remote.keepAwake,true);await assert.rejects(h.handlers['settings.option.set']({key:'apiKey',stringValue:'not-a-key'}));await assert.rejects(h.handlers['settings.option.set']({key:'notify',stringValue:'true'}));assert.equal(h.calls.length,1);
});
test('assistant switches preserve providers and update only the named existing assistant',async()=>{
 const h=fixture();h.state.helpers={providers:[{id:'local-fixture'}],agents:{codex:{enabled:false,model:'fixture'},cursor:{enabled:true,model:'other'}}};h.ctx.window.api.saveHelpers=async value=>{h.calls.push(['helpers',value]);return value;};h.ctx.renderCollabBadge=()=>{};
 await assert.rejects(h.handlers['agent.manage']({operation:'enable',name:'codex'},h.meta));assert.equal(h.calls.length,0);await h.handlers['agent.manage']({operation:'disable',name:'cursor'},h.meta);assert.equal(h.state.helpers.agents.cursor.enabled,false);assert.equal(h.state.helpers.agents.codex.model,'fixture');assert.equal(h.state.helpers.providers[0].id,'local-fixture');
});
test('website management refuses credential URLs, duplicate names and removal without the native gate',async()=>{
 const h=fixture();h.ctx.window.api.saveWebChats=async value=>{h.calls.push(['web-save',value]);return value;};for(const url of ['http://example.invalid','https://user:password@example.invalid'])await assert.rejects(h.handlers['web.manage']({operation:'add',name:'测试',url},h.meta));await assert.rejects(h.handlers['web.manage']({operation:'add',name:'Claude',url:'https://example.invalid'},h.meta));await assert.rejects(h.handlers['web.manage']({operation:'remove',name:'Claude'},h.meta));assert.equal(h.calls.length,0);await h.handlers['web.manage']({operation:'remove',name:'Claude'},{...h.meta,nativeConfirmed:true});assert.equal(h.calls[0][1].length,0);
});
test('rewind uses the captured message id and refuses a missing checkpoint or missing native confirmation',async()=>{
 const h=fixture();h.c.thread={querySelectorAll:()=>[{dataset:{userMessageId:'first-checkpoint'}}]};h.ctx.rewindTo=async(c,id,options)=>h.calls.push(['rewind',id,options.actionConfirmed]);await assert.rejects(h.handlers['conversation.rewind']({messageId:'first-checkpoint'},h.meta));await assert.rejects(h.handlers['conversation.rewind']({messageId:'replacement'},{...h.meta,nativeConfirmed:true}));assert.equal(h.calls.length,0);await h.handlers['conversation.rewind']({messageId:'first-checkpoint'},{...h.meta,nativeConfirmed:true});assert.deepEqual(h.calls[0],['rewind','first-checkpoint',true]);
});
test('voice chat controls are deferred until the authorized action result, without opening a second voice controller',async()=>{
 const h=fixture();h.ctx.voiceSettingsPanel.control=async(args,options)=>{h.calls.push(['control',args.operation,options.defer]);return {text:''};};await h.handlers['voice.chat.control']({operation:'handoff'},h.meta);await h.handlers['voice.chat.control']({operation:'open'},{origin:'ui'});assert.deepEqual(h.calls,[['control','handoff',true],['control','open',false]]);
});
test('assistant progress comes from matching tool receipts and never substitutes unrelated Claude task counts',()=>{
 const h=fixture();h.state.tasks=[{running:true},{running:true}];h.c.tools=new Map([['one',{name:'mcp__helpers__run_agent',input:{agent:'codex',task:'private-task-body'},state:'running'}],['two',{name:'mcp__helpers__run_agent',input:{agent:'cursor'},state:'done'}]]);const codex=h.handlers['agent.status']({agent:'codex'});assert.match(codex.readText,/运行中 1 个，已返回 0 个/);assert.ok(!JSON.stringify(codex).includes('private-task-body'));const missing=h.handlers['agent.status']({agent:'zcode'});assert.match(missing.text,/没有这个助手的执行记录/);
});
test('main action requests omit absent optional metadata rather than passing invalid undefined fields',()=>{
 const h=fixture(),v=h.ctx.mainActionRequest({requestId:'fixture',actionId:'conversation.list',origin:'voice'});assert.equal(Object.hasOwn(v.meta,'targetRef'),false);assert.equal(Object.hasOwn(v.meta,'permissionMode'),false);assert.equal(v.meta.nativeConfirmed,false);assert.equal(v.meta.origin,'voice');
});
test('13B phone stop and close pass their authorization to the final IPC path',async()=>{
 const h=fixture();h.c.started=true;h.c.running=true;h.ctx.stopConv=async(c,run,epoch,proof)=>h.calls.push(['stop',c.key,proof]);h.ctx.window.api.close=async(key,proof)=>{h.calls.push(['close',key,proof]);return true;};h.ctx.endRun=()=>{};
 const meta={origin:'phone',targetRef:'c:one',phoneProof:'01234567-89ab-4def-8123-456789abcdef'};
 await h.handlers['conversation.stop']({},meta);await h.handlers['conversation.close']({},meta);assert.deepEqual(h.calls,[['stop','one',meta.phoneProof],['close','one',meta.phoneProof]]);
 await assert.rejects(h.handlers['conversation.stop']({}, {...meta,phoneProof:null}));await assert.rejects(h.handlers['conversation.close']({}, {...meta,phoneProof:null}));assert.equal(h.calls.length,2);
});
test('13B creating a conversation for a phone publishes its context before returning its key',async()=>{
 const h=fixture(),sequence=[];h.ctx.window.api.appActionInvalidate=proof=>{assert.equal(proof,'proof');sequence.push('authorized');return true;};h.ctx.newConversation=(_cwd,options)=>{assert.equal(options.transitionApproved,true);sequence.push('new');return {key:'new-fixture'};};h.ctx.appActions={refresh:async()=>sequence.push('published')};h.ctx.pushRemoteState=async()=>sequence.push('remote');
 const result=await h.handlers['conversation.new']({}, {origin:'phone',phoneProof:'proof'});assert.deepEqual(sequence,['authorized','new','published','remote']);assert.equal(result.targetKey,'new-fixture');
});
test('13B phone switch passes its proof and exact destination to the final activation',async()=>{
 const h=fixture(),target={key:'two',cwd:'/empty-fixture',title:'另一个',started:false,running:false,perms:new Map(),aiTexts:[]};h.state.convs.set('two',target);let current=h.c,received;
 h.ctx.activeConv=()=>current;h.ctx.focusTaskView=async value=>{received=value;current=target;return target;};h.ctx.appActions={refresh:async()=>{}};h.ctx.pushRemoteState=async()=>{};
 const result=await h.handlers['conversation.switch']({ref:'new:two'},{origin:'phone',phoneProof:'proof'});assert.equal(received.transitionProof,'proof');assert.equal(received.transitionTarget,'new:two');assert.equal(result.targetKey,'two');
});
test('13B failed phone history loading says the desktop may already have switched',async()=>{
 const h=fixture(),target={key:'saved',cwd:'/empty-fixture',sessionId:'saved',title:'历史',started:true,running:false,perms:new Map()};h.state.sessions=[{id:'saved',cwd:'/empty-fixture',title:'历史'}];let current=h.c;
 h.ctx.activeConv=()=>current;h.ctx.openSession=async()=>{current=target;return null;};
 const result=await h.handlers['conversation.switch']({ref:'session:saved'},{origin:'phone',phoneProof:'proof'});assert.equal(result.status,'failed');assert.match(result.text,/可能已切换/);assert.equal(result.targetKey,undefined);
});
