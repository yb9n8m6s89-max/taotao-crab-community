'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {EventEmitter}=require('node:events');
const {createToolDesk}=require('../src/group-chat/tool-desk');
const {personalWorkbench}=require('../src/personal-workbench');
const {source,validate,swap,createRelease}=require('../src/application-release');
const {select}=require('../installer/fresh/storage');
function tmp(t){const d=fs.mkdtempSync(path.join(os.tmpdir(),'crab-profile-'));t.after(()=>fs.rmSync(d,{force:true,recursive:true}));return d;}
test('preferences require user opt-in, keep exact scope, no text in statistics and support erasure',t=>{
 const dir=tmp(t),p=personalWorkbench(dir);
 const init={profile:'中文为主',previous:'',previousSingle:false,previousGroup:false,previousCount:false,single:true,count:true};
 p.record('单聊','off');assert.equal(p.change('read').stats.length,0);
 p.change('profile',init);assert.match(p.prompt(false),/中文/);assert.equal(p.prompt(true),'');assert.throws(()=>p.change('profile',init));
 p.record('群聊','demo');p.record('群聊','demo');
 let s=p.change('skill',{title:'复核',text:'确认范围再核对结果'}).skills[0];
 assert.equal(personalWorkbench(dir).change('read').stats[0].n,2);
 p.change('skill',{...s,title:'复验'});assert.throws(()=>p.change('skill',s));
 p.change('erase');assert.equal(p.prompt(false),'');assert(!fs.readFileSync(path.join(dir,'personal-workbench.json'),'utf8').includes('复验'));
 assert(!fs.existsSync(path.join(dir,'personal-workbench.json.bak')));
});
test('per-member effort validated against each model; group, member and service isolation',t=>{
 const p=personalWorkbench(tmp(t)),h={providers:[{id:'p',models:[{id:'a',effortLevels:['low','high']}]}]};
 const m={id:'x',name:'助手',engineType:'model',engineId:'p/a'},g={id:'g',members:[m]};
 const rows=()=>p.options(g,h,'opus')[0];
 p.effort(g,m,rows().allowed,'high');assert.equal(rows().current,'high');
 assert.throws(()=>p.effort(g,m,rows().allowed,'max'));
 assert.equal(p.options({...g,id:'z'},h,'')[0].current,'');
 m.engineId='p/b';assert.equal(rows().current,'');assert.deepEqual(rows().allowed,[]);
});
test('MCP panel binds to window and group, confirms each action, filters secrets, expires on close',async t=>{
 const root=tmp(t),server=path.join(root,'mcp.cjs');
 fs.writeFileSync(server,`const reader=require('node:readline').createInterface({input:process.stdin});
 reader.on('line',s=>{const m=JSON.parse(s);if(!m.id)return;
 const result=m.method==='initialize'?{capabilities:{tools:{}},protocolVersion:'2025-06-18'}:
 m.method==='tools/list'?{tools:[{name:'echo',inputSchema:{properties:{value:{type:'string'}}}}]}:
 {content:[{type:'text',text:m.params.arguments.value+' '+process.env.TEST_SECRET+' '+(process.env.CLAUDE_CODE_OAUTH_TOKEN||'clean')}]};
 console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,result}));});`);
 const owner=Object.assign(new EventEmitter(),{isDestroyed:()=>false});
 let ok=true,count=0;
 const desk=createToolDesk({resolve:async()=>({env:{...process.env,CLAUDE_CODE_OAUTH_TOKEN:'fake-private'},cwd:root,servers:{
 demo:{type:'stdio',command:process.execPath,args:[server],env:{TEST_SECRET:'private-1234',CLAUDE_CODE_OAUTH_TOKEN:'also-private'}},
 blocked:{type:'http',url:'https://claude.ai'}}}),approve:async()=>ok,record:()=>count++});
 t.after(()=>desk.dispose());
 const base={groupId:'g',server:'demo'};
 assert.deepEqual(await desk.action(owner,{...base,op:'list'}),['demo']);
 const session=await desk.action(owner,{...base,op:'start'});
 assert.equal(session.tools[0].fields[0].key,'value');
 const call={...base,op:'call',id:session.id,tool:'echo',args:{value:'测试'}};
 await assert.rejects(desk.action(owner,{...call,groupId:'g2'}));
 await assert.rejects(desk.action(owner,{...call,tool:'wrong'}));
 ok=false;await assert.rejects(desk.action(owner,call));ok=true;
 const r=await desk.action(owner,call);assert.equal(r.text,'测试 [已隐藏] clean');assert.equal(count,1);
 owner.emit('destroyed');await assert.rejects(desk.action(owner,call));
});
test('low space only selects an eligible external disk and defaults to home otherwise',()=>{
 const gb=1024**3, disks=[{root:'/Volumes/A',free:gb},{root:'/Volumes/B',free:20*gb}];
 assert.equal(select('/Users/demo',2*gb,disks).selected,1);assert.equal(select('/Users/demo',20*gb,disks).selected,0);
 assert.equal(select('/Users/demo',3*gb,disks).disks[1].root,'/Volumes/B');
});
const pair=crypto.generateKeyPairSync('ed25519'),bytes=Buffer.from('zip fixture');
function doc(patch={}){
 const body=JSON.stringify({id:'local.taotao.crab.gpt',platform:'darwin-arm64',percent:25,bytes:bytes.length,sha256:crypto.createHash('sha256').update(bytes).digest('hex'),file:'candidate.zip',version:'1.3.0',cdhash:'a'.repeat(40),...patch});
 return {body,signature:crypto.sign(null,Buffer.from(body),pair.privateKey).toString('base64')};
}
test('signed rollout, full update, invalid origin/manifest and downgrade rejected',()=>{
 const check=(d,n=10,full=false)=>validate(d,pair.publicKey,'1.2.0',n,full);
 for(const bucket of [undefined,NaN,-1,null,'0',100])assert.equal(validate(doc(),pair.publicKey,'1.2.0',bucket,false),null);
 assert(check(doc()));assert(!check(doc(),25));assert(check(doc(),99,true));assert(!check(doc({percent:0}),0,true));assert(!check(doc({version:'1.1.9'}),0,true));
 assert.throws(()=>check({...doc(),signature:'invalid'}));assert.throws(()=>check(doc({file:'../test.zip'})));assert.throws(()=>source('http://localhost'));assert.throws(()=>source('https://claude.ai/'));
});
test('rename failure restores old app and keeps user data',t=>{
 const root=tmp(t),file=root+'/old',dir=root+'/new';fs.mkdirSync(file);fs.mkdirSync(dir);
 fs.writeFileSync(root+'/data','kept');let n=0;
 assert.throws(()=>swap(file,dir,root+'/backup',(a,b)=>{if(++n===2)throw Error('busy');fs.renameSync(a,b);}));
 assert(fs.existsSync(file));assert.equal(fs.readFileSync(root+'/data','utf8'),'kept');
});
for(const fault of ['none','renamed','truncated','damaged','interrupted','invalidApp']){
 test('update '+fault+' never touches profile or history',async t=>{
  const base=tmp(t),bundle=path.join(base,'小螃蟹 GPT.app'),dir=path.join(base,'data');fs.mkdirSync(dir);fs.mkdirSync(bundle);
  const history=path.join(dir,'group-chats.json');fs.writeFileSync(history,'test-history');fs.writeFileSync(bundle+'/old','old');
  const release=createRelease({dir,bundle,key:pair.publicKey,version:'1.2.0',
    fetcher:async url=>{
      if(url.endsWith('.json'))return new Response(JSON.stringify(doc({percent:100})));
      if(fault==='interrupted')throw Error('network');
      return new Response(fault==='damaged'?Buffer.alloc(bytes.length):fault==='truncated'?bytes.subarray(1):bytes);
    },
    verifyBundle:b=>{if(fault==='invalidApp')throw Error();assert(fs.existsSync(b+'/new'));},
    unzip:async (f,stage)=>{const p=stage+(fault==='renamed'?'/小螃蟹.app':'/小螃蟹 GPT.app');fs.mkdirSync(p);fs.writeFileSync(p+'/new','yes');}});
  await release.action('save',{url:'https://updates.example.test/release.json',enabled:true});
  await release.action('auto');assert(fs.existsSync(bundle+'/old'));
  release.commit();assert.equal(fs.existsSync(bundle+'/new'),['none','renamed'].includes(fault));
  assert.equal(fs.readFileSync(history,'utf8'),'test-history');
  if(['none','renamed'].includes(fault))assert(fs.readdirSync(base).some(p=>p.includes('备份')));
 });
}
test('Claude and Codex members remember effort per selected model and require actual Codex capabilities',t=>{
 const p=personalWorkbench(tmp(t)),h={agents:{codex:{model:'one'}}};
 const a={id:'a',engineType:'claude',engineId:'claude'},b={id:'b',engineType:'agent',engineId:'codex'},g={id:'g',members:[a,b]};
 const rows=model=>p.options(g,h,model,[{id:'one',supported_reasoning_levels:['low','high','invalid']},{id:'two',supported_reasoning_levels:['high']}]);
 const [x,y]=rows('opus');assert.deepEqual(y.allowed,['low','high']);
 p.effort(g,a,x.allowed,'high',x.ref);p.effort(g,b,y.allowed,'high',y.ref);
 assert.deepEqual(rows('opus').map(r=>r.current),['high','high']);
 h.agents.codex.model='two';assert.deepEqual(rows('sonnet').map(r=>r.current),['','']);
 assert.deepEqual(p.options(g,h,'opus')[1].allowed,[]);
});
test('group Codex constructs the requested effort only for the selected model, no process started',async t=>{
 const vm=require('node:vm'),source=fs.readFileSync(require.resolve('../src/main'),'utf8');
 const ctx={fs,path,crypto,process,config:{},...require('../src/third-party-env'),groupChildren:require('../src/group-chat/children').createGroupChildren(),DATA_DIR:tmp(t),ensureGroupWorkDir:x=>x,loadShellEnv:async()=>({CLAUDE_CODE_OAUTH_TOKEN:'fixture'}),
   findCustomCommand:()=>'/fake/bin',modelEffort:require('../src/renderer/model-effort'),helpersStore:{
    AGENTS:{codex:{args:({model})=>['exec','-m',model],bin:()=>'/fake/bin'}},loadHelpers:()=>({agents:{codex:{model:'example',enabled:true}}})}};
 const invocations=[];
 ctx.spawn=(bin,args,opt)=>{invocations.push({args:[...args],env:opt.env});throw Error('captured');};
 vm.runInNewContext(source.slice(source.indexOf('async function runGroupAgentTask'),source.indexOf('async function runGroupClaudeTurn')),ctx);
 for(const effortRef of ['codex:example','codex:other'])await assert.rejects(ctx.runGroupAgentTask({agent:'codex',effort:'high',effortRef,cwd:ctx.DATA_DIR}),/captured/);
 assert.deepEqual(invocations[0].args,['exec','-c','model_reasoning_effort="high"','-m','example']);
 assert.equal(invocations[0].env.CLAUDE_CODE_OAUTH_TOKEN,undefined);
 assert.deepEqual(invocations[1].args,['exec','-m','example']);
});
test('group model uses the selected effort in request data, defaults omit it, unsupported input sends nothing',async()=>{
 const {chatCompletion}=require('../src/helpers/chat-client');
 const provider={baseUrl:'https://example.invalid/v1/',protocol:'openai',apiKey:'fixture',models:[{id:'demo',effortLevels:['high']}]};
 const calls=[];
 const ask=effort=>chatCompletion({provider,model:'demo',effort,prompt:'test',fetchImpl:async(_,options)=>{
   calls.push(JSON.parse(options.body));return Response.json({choices:[{message:{content:'done'}}]});
 }});
 await ask('high');await ask('');await assert.rejects(ask('max'),/不支持/);
 assert.equal(calls.length,2);assert.equal(calls[0].reasoning_effort,'high');assert.equal('reasoning_effort' in calls[1],false);
});
test('下次启动安全回收上次更新留下的目录，保留未知目录和用户数据',async t=>{
 const base=tmp(t),bundle=path.join(base,'fixture.app'),stage=fs.mkdtempSync(path.join(base,'.crab-update-'));
 fs.mkdirSync(bundle);
 const keep=fs.mkdtempSync(path.join(base,'.crab-update-'));
 fs.writeFileSync(path.join(stage,'partial'),'fixture');
 const {dev,ino}=fs.lstatSync(stage);
 fs.writeFileSync(path.join(base,'application-stage.json'),JSON.stringify({stage,dev,ino,owner:bundle}));
 const release=createRelease({dir:base,bundle,version:'1.3.0',key:pair.publicKey});
 await release.action('auto');
 assert(!fs.existsSync(stage));assert(fs.existsSync(bundle));assert(fs.existsSync(keep));
});
