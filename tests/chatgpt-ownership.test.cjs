'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {EventEmitter}=require('node:events');
const {createChatGPTOwnership,MESSAGES,notSent}=require('../src/chatgpt-ownership');
const {createClaudeSession}=require('../src/claude-session');
const {createChatGPTAccount,PLAN_ID}=require('../src/chatgpt-account');
const {providerIdFromModel}=require('../src/provider-quota');

const message=key=>notSent(MESSAGES[key]).message;
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
function tempFile(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-ownership-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  return path.join(dir,'chatgpt-session-owners.json');
}
class Child extends EventEmitter{
  constructor(){super();this.stdout=new EventEmitter();this.stderr=new EventEmitter();this.stdout.setEncoding=()=>{};this.writes=[];this.stdin=new EventEmitter();
    Object.assign(this.stdin,{writable:true,write:(data,cb)=>{this.writes.push(JSON.parse(data));queueMicrotask(()=>cb?.());return true;},end:()=>{}});}
  say(msg){this.stdout.emit('data',JSON.stringify(msg)+'\n');}
}
// Mirrors main.js: a ChatGPT model launches with the active profile, others with no account.
function harness(t,{file=tempFile(t),active={profile:'account-A'},prepare}={}){
  const ownership=createChatGPTOwnership({file,activeProfile:async()=>active.profile});
  const children=[],launches=[];
  const Session=createClaudeSession({
    prepareLaunch:prepare||(async(opts,sessionId)=>{launches.push({model:opts.model,sessionId});return {bin:'/fixture',args:sessionId?['--resume',sessionId]:[],env:{},accountId:opts.model==='gpt'?active.profile:null};}),
    signature:o=>o.model+(o.model==='gpt'?(active.epoch||0):''),
    accountEpoch:()=>active.epoch||0,
    authorize:(...args)=>ownership.authorize(...args),
    bindNew:ownership.bind,
    spawn:()=>{const p=new Child();children.push(p);queueMicrotask(()=>p.emit('spawn'));return p;},
    stopProcess:()=>Promise.resolve(),
  });
  return {file,active,ownership,children,launches,Session};
}
const userWrites=child=>child.writes.filter(w=>w.type==='user').map(w=>w.message.content);

test('ownership rules: new, same account, other account, unowned transcript and cross-provider',t=>{
  const o=createChatGPTOwnership({file:tempFile(t),activeProfile:async()=>'account-A'});
  o.assertAllowed(null,'account-A');o.assertAllowed(null,null);o.assertAllowed('claude-only',null);
  assert.throws(()=>o.assertAllowed('claude-only','account-A'),{message:message('unowned')});
  assert.match(MESSAGES.unowned,/电脑上确认/);
  o.bind('owned','account-A');
  o.assertAllowed('owned','account-A');
  assert.throws(()=>o.assertAllowed('owned','account-B'),{message:message('otherAccount')});
  assert.throws(()=>o.assertAllowed('owned',null),{message:message('otherProvider')});
  assert.throws(()=>o.bind('owned','account-B'),{message:message('otherAccount')});
  assert.throws(()=>o.bind('../escape','account-A'));
  assert.throws(()=>o.bind('valid','bad/profile'));
});

test('ownership survives an app restart and an unreadable record fails closed for existing conversations',async t=>{
  const file=tempFile(t);
  createChatGPTOwnership({file}).bind('owned','account-A');
  assert.equal((fs.statSync(file).mode&0o777),0o600);
  const restarted=createChatGPTOwnership({file,activeProfile:async()=>'account-A'});
  assert.equal(restarted.owner('owned'),'account-A');
  await restarted.authorize('account-A','owned');
  await assert.rejects(createChatGPTOwnership({file,activeProfile:async()=>'account-B'}).authorize('account-A','owned'),{message:message('switched')});
  fs.writeFileSync(file,'{broken');
  const corrupt=createChatGPTOwnership({file,activeProfile:async()=>'account-A'});
  assert.throws(()=>corrupt.assertAllowed('owned',null),{message:message('unreadable')});
  assert.throws(()=>corrupt.assertAllowed('claude-only',null),{message:message('unreadable')});
  corrupt.assertAllowed(null,'account-A');
  assert.throws(()=>corrupt.bind('fresh','account-A'),{message:message('unreadable')});
  assert.equal(fs.readFileSync(file,'utf8'),'{broken','a corrupt record is never overwritten');
});

test('a new ChatGPT conversation is bound to its launching profile and same-account resume continues after restart',async t=>{
  const h=harness(t),s=new h.Session('chat',{cwd:'/fixture',model:'gpt'});
  await s.send('hello',{});
  h.children[0].say({type:'system',subtype:'init',session_id:'sid-new'});
  assert.equal(h.ownership.owner('sid-new'),'account-A');
  await s.send('busy follow-up',{});
  assert.deepEqual(userWrites(h.children[0]),['hello','busy follow-up']);
  const after=harness(t,{file:h.file}),resumed=new after.Session('chat',{cwd:'/fixture',model:'gpt',resumeId:'sid-new'});
  await resumed.send('after restart',{});
  assert.deepEqual(after.launches,[{model:'gpt',sessionId:'sid-new'}]);
  assert.deepEqual(userWrites(after.children[0]),['after restart']);
});

test('older unowned transcripts cannot reach a ChatGPT profile; non-account resume is unchanged',async t=>{
  const h=harness(t);
  const legacy=new h.Session('legacy',{cwd:'/fixture',model:'gpt',resumeId:'old-claude'});
  await assert.rejects(legacy.send('continue',{}),{message:message('unowned')});
  assert.equal(h.children.length,0,'no CLI starts with --resume for an unowned transcript');
  const claude=new h.Session('claude',{cwd:'/fixture',model:'sonnet',resumeId:'old-claude'});
  await claude.send('continue',{});
  assert.deepEqual(userWrites(h.children[0]),['continue']);
  // Switching that live Claude conversation to ChatGPT is also refused.
  claude.busy=false;
  await assert.rejects(claude.send('to gpt',{model:'gpt'}),{message:message('unowned')});
  assert.equal(h.children.length,1);
});

test('a bound conversation cannot fall back to another provider while idle or after restart',async t=>{
  const h=harness(t),s=new h.Session('chat',{cwd:'/fixture',model:'gpt'});
  await s.send('hello',{});h.children[0].say({type:'system',subtype:'init',session_id:'sid-bound'});
  h.children[0].say({type:'result',subtype:'success',session_id:'sid-bound'});
  await assert.rejects(s.send('fallback',{model:'sonnet'}),{message:message('otherProvider')});
  assert.equal(h.children.length,1,'the replacement CLI is never spawned');
  assert.deepEqual(userWrites(h.children[0]),['hello']);
  const restarted=harness(t,{file:h.file}),rewind=new restarted.Session('chat',{cwd:'/fixture',model:'sonnet',resumeId:'sid-bound'});
  await assert.rejects(rewind.ensureStarted(),{message:message('otherProvider')});
  assert.equal(restarted.children.length,0);
});

test('profile switches are guarded during preparation and before busy or idle sends',async t=>{
  const gate=deferred(),active={profile:'account-A'};
  let mcp=0;
  const h=harness(t,{active,prepare:async opts=>{const profile=active.profile;await gate.promise;mcp++;return {bin:'/fixture',args:[],env:{},mcpFile:'/nonexistent/mcp.json',accountId:opts.model==='gpt'?profile:null};}});
  const s=new h.Session('chat',{cwd:'/fixture',model:'gpt'});
  const first=s.send('during prepare',{});
  await new Promise(r=>setImmediate(r));active.profile='account-B';gate.resolve();
  await assert.rejects(first,{message:message('switched')});
  assert.equal(h.children.length,0,'a CLI prepared for the old profile never spawns');
  await s.send('fresh conversation',{});
  assert.equal(s.accountId,'account-B');
  h.children[0].say({type:'system',subtype:'init',session_id:'sid-b'});
  active.profile='account-A';
  await assert.rejects(s.send('busy send',{}),{message:message('switched')});
  h.children[0].say({type:'result',subtype:'success',session_id:'sid-b'});
  await assert.rejects(s.send('idle send',{}),{message:message('switched')});
  assert.deepEqual(userWrites(h.children[0]),['fresh conversation']);
  active.profile='account-B';
  await s.send('switched back',{});
  assert.deepEqual(userWrites(h.children[0]),['fresh conversation','switched back']);
  assert.equal(mcp,2);
});

function fakeClient(state){
  return {
    async getSession(){return {status:'connected',sharing:true,profileId:state.profile};},
    async listModels(){return [{slug:'fixture',displayName:'Fixture'}];},
    async listProfiles(){return [{id:'account-A'},{id:'account-B'}];},
    async selectProfile(id,expected){if(expected!==state.profile)throw Error('The active ChatGPT account changed.');state.profile=id;},
    async signIn(){throw Error('synthetic sign-in failure');},
    async disconnect(){throw Error('unused');},
    async withSession(op,signal){return op('synthetic-token',signal,state.profile);},
    cancelSignIn(){},
  };
}

test('same-profile refresh and failed actions keep active requests; a real switch aborts only account requests',async t=>{
  const state={profile:'account-A'},signals=[];
  const fetchImpl=(_url,init)=>{signals.push(init.signal);return new Promise((_,reject)=>init.signal.addEventListener('abort',()=>reject(init.signal.reason)));};
  const account=createChatGPTAccount({client:fakeClient(state),fetchImpl});
  t.after(()=>account.dispose());
  const provider=await account.provider();
  const pending=provider.chatgptRequest({model:'fixture',input:[]},new AbortController().signal,true);
  pending.catch(()=>{});
  await new Promise(r=>setImmediate(r));
  assert.equal(signals.length,1);
  assert.equal((await account.action('refresh')).profileId,'account-A');
  assert.match((await account.action('select',{expectedProfileId:'account-B',profileId:'account-A'})).error,/changed/);
  assert.match((await account.action('login',{expectedProfileId:'account-A'})).error,/synthetic/);
  assert.equal((await account.action('select',{expectedProfileId:'account-A',profileId:'account-A'})).profileId,'account-A');
  assert.equal(signals[0].aborted,false,'same profile refresh or failed action must not abort');
  assert.equal(account.profileEpoch(),0);
  assert.equal(await account.activeProfile(),'account-A');
  await account.action('select',{expectedProfileId:'account-A',profileId:'account-B'});
  assert.equal(signals[0].aborted,true);
  assert.equal(account.profileEpoch(),1);
  assert.equal(await account.activeProfile(),'account-B');
  await assert.rejects(pending);
});

const mainSource=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
test('main.js: only ChatGPT sessions restart on a profile change and account actions no longer bump helpers',async()=>{
  let options,epoch=0;
  const ctx={createClaudeSession:o=>{options=o;},prepareClaudeLaunch(){},emitSessionEvent(){},notifyDone(){},config:{},helpersVersion:3,
    providerIdFromModel,PLAN_ID,chatgptAccount:{profileEpoch:()=>epoch},chatgptOwnership:{authorize:async(...args)=>{ctx.authorized=args;}}};
  vm.createContext(ctx);
  vm.runInContext(mainSource.slice(mainSource.indexOf('const ClaudeSession=createClaudeSession({'),mainSource.indexOf('async function prepareClaudeLaunch(')),ctx);
  const gpt={cwd:'/w',model:'ext:chatgpt-plan/fixture'},claude={cwd:'/w',model:'sonnet'},other={cwd:'/w',model:'ext:deepseek/chat'};
  const before=[gpt,claude,other].map(o=>options.signature(o));
  epoch++;
  const after=[gpt,claude,other].map(o=>options.signature(o));
  assert.notEqual(after[0],before[0]);assert.equal(after[1],before[1]);assert.equal(after[2],before[2]);
  assert.equal(options.authorize(null,null),null,'brand-new non-account sessions skip ownership I/O');
  await options.authorize('account-A','sid');assert.deepEqual(ctx.authorized,['account-A','sid']);

  const handlers={},broadcasts=[];
  const hctx={chatgptSnapshotEpoch:0,handle:(name,fn)=>handlers[name]=fn,broadcast:ch=>broadcasts.push(ch),helpersVersion:7,chatgptSnapshot:{models:[]},
    chatgptAccount:{profileEpoch:()=>0,action:async action=>({profileId:'account-A',models:[],action})}};
  const start=mainSource.indexOf("handle('chatgpt:account'");
  vm.createContext(hctx);vm.runInContext(mainSource.slice(start,mainSource.indexOf('\n});',start)+4),hctx);
  for(const action of ['status','refresh','select'])await handlers['chatgpt:account'](null,action);
  assert.equal(hctx.helpersVersion,7,'account actions must not restart every CLI');
  assert.deepEqual(broadcasts,['chatgpt:changed','chatgpt:changed']);
});

test('main binds new CLI session ids once, without rebinding on delayed events',()=>{
  let options;const binds=[];
  const ctx={createClaudeSession:o=>{options=o;},prepareClaudeLaunch(){},emitSessionEvent(){},notifyDone(){},chatgptOwnership:{bind:(...x)=>binds.push(x)}};
  vm.createContext(ctx);vm.runInContext(mainSource.slice(mainSource.indexOf('const ClaudeSession=createClaudeSession({'),mainSource.indexOf('async function prepareClaudeLaunch(')),ctx);
  options.bindNew('sid-a','account-A','gpt');
  options.bindNew('sid-b',null,'sonnet');
  assert.deepEqual(binds,[['sid-a','account-A','gpt'],['sid-b',null,'sonnet']]);
  assert.doesNotMatch(mainSource.slice(mainSource.indexOf('function emitSessionEvent('),mainSource.indexOf('function announceSessionTitle(')),/chatgptOwnership\.bind/);
});

const sendWith=(s,model,confirm)=>s.send('follow up',{model},undefined,undefined,undefined,confirm);

test('local consent transfers the same history between providers and accounts and is remembered after restart',async t=>{
  const h=harness(t),s=new h.Session('chat',{cwd:'/fixture',model:'sonnet'});
  const approvals=[];
  const accept=async route=>{approvals.push(route);return true;};
  await s.send('original',{});
  const old=h.children[0];
  old.say({type:'result',session_id:'history'});
  await sendWith(s,'gpt',accept);
  assert.deepEqual(approvals,[{id:'history',source:{model:'sonnet',profileId:null},target:{model:'gpt',profileId:'account-A'}}]);
  assert.deepEqual(h.launches.at(-1),{model:'gpt',sessionId:'history'});
  assert.deepEqual(userWrites(h.children[1]),['follow up']);
  old.say({type:'result',session_id:'wrong-session'});
  assert.equal(s.sessionId,'history');
  const next=harness(t,{file:h.file}),resumed=new next.Session('chat',{model:'gpt',resumeId:'history'});
  await sendWith(resumed,'gpt',accept);
  assert.equal(approvals.length,1);
  next.children[0].say({type:'result',session_id:'history'});
  next.active.profile='account-B';next.active.epoch=1;
  await sendWith(resumed,'gpt',accept);
  assert.deepEqual(approvals[1],{id:'history',source:{model:'gpt',profileId:'account-A'},target:{model:'gpt',profileId:'account-B'}});
  next.children[1].say({type:'result',session_id:'history'});
  await sendWith(resumed,'ext:vendor/chat',accept);
  assert.equal(approvals[2].source.profileId,'account-B');
  assert.equal(approvals[2].target.model,'ext:vendor/chat');
  next.children[2].say({type:'result',session_id:'history'});
  await sendWith(resumed,'ext:vendor/another-model',accept);
  assert.equal(approvals.length,3,'a new model at the same provider does not need another transfer');
  assert.equal(resumed.sessionId,'history');
});

test('v1 account records and unknown legacy histories require local approval before another service can launch',async t=>{
  const file=tempFile(t);
  fs.writeFileSync(file,JSON.stringify({version:1,owners:{legacy:'account-A'}}));
  const h=harness(t,{file}),s=new h.Session('legacy',{model:'sonnet',resumeId:'legacy'});
  await assert.rejects(sendWith(s,'sonnet'),/CRAB_SWITCH_NOT_SENT/);
  await assert.rejects(sendWith(s,'sonnet',async()=>false),/CRAB_SWITCH_NOT_SENT.*取消/);
  assert.equal(h.children.length,0);assert.equal(JSON.parse(fs.readFileSync(file)).version,1);
  await sendWith(s,'sonnet',async({source})=>{assert.deepEqual(source,{profileId:'account-A',model:null});return true;});
  assert.equal(JSON.parse(fs.readFileSync(file)).version,2);
  const unknown=new h.Session('unknown',{model:'ext:deepseek/chat',resumeId:'unknown-id'});
  await assert.rejects(sendWith(unknown,'ext:deepseek/chat'),/CRAB_SWITCH_NOT_SENT/);
  await sendWith(unknown,'ext:deepseek/chat',async({source})=>{assert.equal(source,undefined);return true;});
});

test('pending local decisions cannot survive a changed profile, an intervening route transfer or a stopped session',async t=>{
  for(const change of ['profile','route','stop']){
    const h=harness(t),id='history',s=new h.Session(change,{model:'gpt',resumeId:id});
    h.ownership.bind(id,null,'sonnet');
    const waiting=deferred(),approval=deferred();
    const sending=sendWith(s,'gpt',async()=>{waiting.resolve();return approval.promise;});
    await waiting.promise;
    if(change==='profile')h.active.profile='account-B';
    if(change==='route')await h.ownership.authorize(null,id,{model:'ext:second/chat',launch:true,confirm:async()=>true});
    if(change==='stop')await s.kill();
    approval.resolve(true);
    await assert.rejects(sending,/CRAB_SWITCH_NOT_SENT/);
    assert.equal(h.children.length,0);
    assert.equal(h.ownership.owner(id),undefined);
  }
});

test('late route changes during final dispatch and old process output cannot silently send to the prior service',async t=>{
  const h=harness(t),old=new h.Session('old',{model:'sonnet',resumeId:'history'});
  await old.send('original',{});
  h.children[0].say({type:'result',session_id:'history'});
  const next=new h.Session('next',{model:'gpt',resumeId:'history'});
  await sendWith(next,'gpt',async()=>true);
  h.children[0].say({type:'system',session_id:'history'});
  await assert.rejects(old.send('stale',{}),/CRAB_SWITCH_NOT_SENT/);
  assert.deepEqual(userWrites(h.children[0]),['original']);
  assert.equal(h.ownership.owner('history'),'account-A');
  await sendWith(old,'sonnet',async({source,target})=>{
    assert.equal(source.profileId,'account-A');assert.equal(target.model,'sonnet');return true;
  });
  assert.equal(h.launches.at(-1).sessionId,'history');
  assert.deepEqual(userWrites(h.children.at(-1)),['follow up']);
});

test('desktop send only provides the native confirmation capability when explicitly requested by a local human send',async()=>{
  const sendSection=mainSource.slice(mainSource.indexOf("handle('claude:send'"),mainSource.indexOf('// 对话回退'));
  let handler,promptCalls=0,confirm;
  const sender={id:1,isDestroyed:()=>false};
  const session={opts:{permissionMode:'default'},sessionId:'history',send:async(...args)=>{confirm=args[5];}};
  const ctx={handle:(_c,fn)=>handler=fn,quitting:false,process:{env:{}},sessions:new Map([['tab',session]]),sessionOpts:o=>o,
    rendererEpochs:new Map(),deleteSessionFile:{isDeleting:()=>false},assertRemoteEpoch(){},remoteFiles:{validateCwd(){}},publishTaskState(){},config:{},
    phoneActionGate:{claim:()=>({assertCurrent(){},permissionMode:'default',release(){}})},
    desktopModelConfirmation:()=>{promptCalls++;return ()=>true;}};
  vm.runInNewContext(sendSection,ctx);
  for(const opts of [{},{localModelSwitch:true,remote:true},{localModelSwitch:true,phoneProof:'proof'}]){
    await handler({sender},{convKey:'tab',opts});assert.equal(confirm,undefined);
  }
  session.delegated=true;
  await handler({sender},{convKey:'tab',opts:{localModelSwitch:true}});assert.equal(confirm,undefined);
  session.delegated=false;
  await handler({sender},{convKey:'tab',opts:{localModelSwitch:true}});assert.equal(typeof confirm,'function');
  assert.equal(promptCalls,1);
});

test('native confirmation shows source, target and account, defaults to cancel, and rejects a changed window, selection or concurrent run',async()=>{
  const start=mainSource.indexOf('function desktopModelConfirmation('),end=mainSource.indexOf("handle('claude:send'",start);
  const code=mainSource.slice(start,end);
  const id='history',model='ext:chatgpt-plan/b',sender={},session={convKey:'tab',owner:sender,sessionId:id,opts:{cwd:'/fixture'}};
  for(const change of ['window','model','busy','accept','reject']){
    const waiting=deferred(),selection=deferred(),config={model};
    const sessions=new Map([['tab',session]]),rendererEpochs=new Map([[sender,1]]);
    const ctx={rendererEpochs,sessions,isMainRenderer:()=>true,config,quitting:false,BrowserWindow:{fromWebContents:()=>({})},
      chatgptSnapshot:{profiles:[{id:'account-B',label:'Work account'}]},deleteSessionFile:{isDeleting:()=>false},
      nativeText:(key,params)=>require('../src/ui-language').text(key,'en',params),require:()=>({notSent}),
      dialog:{showMessageBox:async(_win,opts)=>{waiting.resolve(opts);return selection.promise;}}};
    vm.runInNewContext(code,ctx);
    const prompt=ctx.desktopModelConfirmation({sender},session,model)({id,source:{model:'sonnet',profileId:null},target:{model,profileId:'account-B'}});
    const options=await waiting.promise;
    assert.equal(options.defaultId,options.cancelId);assert.equal(options.defaultId,0);
    assert.equal(options.buttons[1],'Switch and send');assert.match(options.detail,/history[\s\S]*sonnet[\s\S]*chatgpt-plan\/b · Work account/);
    if(change==='window')rendererEpochs.set(sender,2);
    if(change==='model')config.model='another';
    if(change==='busy')sessions.set('other',{sessionId:id,occupied:true});
    selection.resolve({response:change==='reject'?0:1});
    if(change==='accept'){const check=await prompt;check();rendererEpochs.set(sender,2);assert.throws(check,/CRAB_SWITCH_NOT_SENT/);}
    else if(change==='reject')assert.equal(await prompt,false);
    else await assert.rejects(prompt,/CRAB_SWITCH_NOT_SENT/);
  }
});

test('switching away and back to an account during a busy turn cannot write through its stale CLI',async t=>{
  const h=harness(t),s=new h.Session('tab',{model:'gpt'});
  await s.send('original',{});h.children[0].say({type:'system',session_id:'history'});
  h.active.epoch=2;
  await assert.rejects(s.send('wrong process',{}),/CRAB_SWITCH_NOT_SENT/);
  assert.deepEqual(userWrites(h.children[0]),['original']);
  h.children[0].say({type:'result',session_id:'history'});
  await s.send('retry',{});
  assert.equal(h.launches.at(-1).sessionId,'history');assert.deepEqual(userWrites(h.children[1]),['retry']);
});

test('remote send provides remoteModelConfirmation only when config.remoteAllowModelSwitch is true and rejects unsafe states',async()=>{
  const sendSection=mainSource.slice(mainSource.indexOf("handle('claude:send'"),mainSource.indexOf('// 对话回退'));
  let handler,promptCalls=0,remoteCalls=0,confirm;
  const sender={id:1,isDestroyed:()=>false};
  const session={opts:{permissionMode:'default'},sessionId:'history',delegated:false,send:async(...args)=>{confirm=args[5];}};
  const config={remoteAllowModelSwitch:false,model:'ext:deepseek/deepseek-chat'};
  const ctx={handle:(_c,fn)=>handler=fn,quitting:false,process:{env:{}},sessions:new Map([['tab',session]]),sessionOpts:o=>({...o,model:config.model}),
    rendererEpochs:new Map(),deleteSessionFile:{isDeleting:()=>false},assertRemoteEpoch(){},remoteFiles:{validateCwd(){}},publishTaskState(){},config,
    phoneActionGate:{claim:()=>({assertCurrent(){},permissionMode:'default',release(){}})},
    desktopModelConfirmation:()=>{promptCalls++;return ()=>true;},
    remoteModelConfirmation:(_e,_s,_m,ep)=>{remoteCalls++;return ()=>ep;}};
  vm.runInNewContext(sendSection,ctx);

  await handler({sender},{convKey:'tab',opts:{remote:true,remoteEpoch:'ep1'}});
  assert.equal(confirm,undefined);

  config.remoteAllowModelSwitch=true;
  await handler({sender},{convKey:'tab',opts:{remote:true,remoteEpoch:'ep1'}});
  assert.equal(typeof confirm,'function');
  assert.equal(confirm(),'ep1');
  assert.equal(promptCalls,0);assert.equal(remoteCalls,1);

  session.delegated=true;
  await handler({sender},{convKey:'tab',opts:{remote:true,remoteEpoch:'ep1'}});
  assert.equal(confirm,undefined);
  session.delegated=false;
  await handler({sender},{convKey:'tab',opts:{phoneProof:'proof'}});
  assert.equal(confirm,undefined);
  await assert.rejects(handler({sender},{convKey:'tab',opts:{remote:true,remoteEpoch:'ep1',phoneProof:'proof'}}),/手机授权已失效/);

  const remoteStart=mainSource.indexOf('function remoteModelConfirmation('),remoteEnd=mainSource.indexOf('function desktopModelConfirmation(',remoteStart);
  const remoteCode=mainSource.slice(remoteStart,remoteEnd);
  const id='history',model='ext:chatgpt-plan/b';
  for(const change of ['valid','epoch','window','model','deleting','busy']){
    const sess={convKey:'tab',owner:sender,sessionId:id,opts:{cwd:'/fixture'}};
    const cfg={model};
    const sessions=new Map([['tab',sess]]),rendererEpochs=new Map([[sender,1]]);
    let epochValid=true,deleting=false;
    const rctx={rendererEpochs,sessions,isMainRenderer:()=>true,config:cfg,quitting:false,
      assertRemoteEpoch:ep=>{if(!epochValid||ep!=='ep1')throw Error('远程会话已失效');},
      deleteSessionFile:{isDeleting:()=>deleting},
      require:()=>({notSent})};
    vm.runInNewContext(remoteCode,rctx);
    const fn=rctx.remoteModelConfirmation({sender},sess,model,'ep1');
    if(change==='valid'){
      const check=await fn({id});
      assert.equal(typeof check,'function');
      check();
      epochValid=false;
      assert.throws(check,/远程会话已失效/);
      continue;
    }
    if(change==='epoch')epochValid=false;
    if(change==='window')rendererEpochs.set(sender,2);
    if(change==='model')cfg.model='another';
    if(change==='deleting')deleting=true;
    if(change==='busy')sessions.set('other',{sessionId:id,occupied:true});
    await assert.rejects(fn({id}),change==='epoch'?/远程会话已失效/: /CRAB_SWITCH_NOT_SENT/);
  }
});

test('remoteModelConfirmation enables cross-provider switching in an existing conversation without desktop prompts',async t=>{
  const h=harness(t);
  const remoteConfirm=({source,target})=>{
    assert.notEqual(source?.model,target.model);
    return ()=>true;
  };
  const s=new h.Session('tab',{model:'sonnet'});
  await s.send('start',{});
  h.children[0].say({type:'result',session_id:'history'});
  assert.equal(s.sessionId,'history');

  await sendWith(s,'gpt',remoteConfirm);
  h.children[1].say({type:'result',session_id:'history'});
  assert.equal(h.ownership.owner('history'),'account-A');

  await sendWith(s,'ext:deepseek/chat',remoteConfirm);
  h.children[2].say({type:'result',session_id:'history'});
  assert.equal(h.ownership.owner('history'),undefined);

  await sendWith(s,'sonnet',remoteConfirm);
  h.children[3].say({type:'result',session_id:'history'});
  assert.equal(h.launches.at(-1).model,'sonnet');
  assert.equal(h.launches.at(-1).sessionId,'history');
});
