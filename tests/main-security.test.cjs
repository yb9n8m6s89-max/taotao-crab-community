const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const {pathToFileURL}=require('node:url');
const {writePrivateMcp}=require('../src/mcp-config');
test('A8 MCP headers and stdio environment remain in the child environment only',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-config-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'mcp','session.json'), env={};
  const servers={http:{type:'http',url:'https://example.invalid/mcp',headers:{Authorization:'Bearer fixture-private-value'}},stdio:{type:'stdio',command:'node',env:{API_KEY:'fixture-stdio-value',CD_HELPER_READ_ONLY:'1'}}};
  writePrivateMcp(file,servers,env);
  const raw=fs.readFileSync(file,'utf8');
  assert.ok(!raw.includes('fixture-private-value'));assert.ok(!raw.includes('fixture-stdio-value'));
  const stored=JSON.parse(raw).mcpServers;
  const expand=s=>s.replace(/\$\{([^}]+)\}/g,(_,key)=>env[key]);
  assert.equal(expand(stored.http.headers.Authorization),servers.http.headers.Authorization);
  assert.equal(expand(stored.stdio.env.API_KEY),servers.stdio.env.API_KEY);
  assert.equal(expand(stored.stdio.env.CD_HELPER_READ_ONLY),'1');
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.equal(fs.statSync(path.dirname(file)).mode&0o777,0o700);
  assert.ok(!fs.existsSync(file+'.bak'));
});
test('A13 privileged IPC rejects frames, unknown windows and different local pages',()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  const handlers=new Map(),wc={mainFrame:{},getURL:()=> 'file:///mock/renderer/index.html'},owner={webContents:wc,isDestroyed:()=>false};
  const ctx={path,pathToFileURL,__dirname:'/mock',windows:new Set([owner]),winOf:e=>e.sender===wc?owner:null,ipcMain:{handle:(name,fn)=>handlers.set(name,fn)}};
  vm.runInNewContext(src.slice(src.indexOf('function isMainRenderer('),src.indexOf('function panelHandle('))+'\nhandle("fixture",()=>"allowed");',ctx);
  const event={sender:wc,senderFrame:wc.mainFrame},invoke=handlers.get('fixture');
  assert.equal(invoke(event),'allowed');
  assert.throws(()=>invoke({...event,senderFrame:{}}));assert.throws(()=>invoke({...event,sender:{}}));
  for(const url of ['file:///mock/renderer/other.html','file:///tmp/payload.html','https://example.invalid']) {wc.getURL=()=>url;assert.throws(()=>invoke(event));}
  assert.equal((src.match(/ipcMain\.handle\(/g)||[]).length,2,'all registrations must go through the two audited guards');
});
test('A2 main enforces remote permission mode before CLI permission requests',async()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
  const start=src.indexOf("handle('claude:send'");
  const calls=[],sessions=new Map();let handler;
  class FakeSession {
    constructor(key,opts){this.opts=opts;this.convKey=key;}
    emit(msg){calls.push(msg);}
    async send(content,opts){calls.push({type:'send',permissionMode:opts.permissionMode,requiredPermissionMode:opts.requiredPermissionMode});}
  }
  const guard=require('../src/remote-guard').createRemoteGuard({getEpoch:()=> 'fixture-epoch',isEnabled:()=>true});
  const ctx={assertRemoteEpoch:guard.assertCurrent,deleteSessionFile:{isDeleting:()=>false},quitting:false,process:{env:{}},sessions,sessionOpts:o=>({cwd:'/workspace',permissionMode:'bypassPermissions',...o}),config:{remoteSafeMode:true},remoteFiles:{validateCwd:p=>p},ClaudeSession:FakeSession,publishTaskState(){},initializeSessionTitle(){},handle:(name,fn)=>handler=fn};
  vm.runInNewContext(src.slice(start,src.indexOf('\n});',start)+4),ctx);
  await handler({sender:{}},{convKey:'new',content:[],opts:{remote:true,remoteEpoch:'fixture-epoch'}});
  assert.deepEqual(JSON.parse(JSON.stringify(calls)),[{type:'send',permissionMode:'default',requiredPermissionMode:'default'}]);
  calls.length=0;sessions.get('new').busy=true;sessions.get('new').opts.permissionMode='bypassPermissions';
  await assert.rejects(()=>handler({sender:{}},{convKey:'new',content:[],opts:{remote:true,remoteEpoch:'fixture-epoch'}}));
  assert.equal(calls.length,0);
});

test('D3 remote history and resumed sends preserve the validated workspace spelling used by CLI history',async()=>{
  const src=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),handlers={},loaded=[],sent=[];
  const guard=require('../src/remote-guard').createRemoteGuard({getEpoch:()=> 'fixture-epoch',isEnabled:()=>true});
  const ctx={assertRemoteEpoch:guard.assertCurrent,deleteSessionFile:{isDeleting:()=>false},quitting:false,process:{env:{}},sessions:new Map(),sessionOpts:o=>({...o}),config:{remoteSafeMode:false},
    remoteFiles:{validateCwd:p=>p.replace(/^\/var\//,'/private/var/'),validateCommand:m=>({...m,cwd:m.cwd.replace(/^\/var\//,'/private/var/')})},
    loadSession:(cwd,id)=>loaded.push({cwd,id}),initializeSessionTitle(){},publishTaskState(){},handle:(name,fn)=>handlers[name]=fn,
    ClaudeSession:class{constructor(key,opts){this.convKey=key;this.opts=opts;this.sessionId=opts.resumeId;}async send(_content,opts){sent.push(opts.cwd);}}};
  for(const name of ['sessions:load-remote','claude:send']){
    const start=src.indexOf("handle('"+name+"'");vm.runInNewContext(src.slice(start,src.indexOf('\n});',start)+4),ctx);
  }
  await handlers['sessions:load-remote']({},'/var/workspace','history');
  await handlers['claude:send']({sender:{}},{convKey:'chat',content:[],opts:{cwd:'/var/workspace',resumeId:'history',remote:true,remoteEpoch:'fixture-epoch'}});
  assert.deepEqual(loaded,[{cwd:'/var/workspace',id:'history'}]);assert.deepEqual(sent,['/var/workspace']);
});
