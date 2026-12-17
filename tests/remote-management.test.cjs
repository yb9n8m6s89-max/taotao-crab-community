'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createRemoteManagement,createRunIdentity}=require('../src/remote-management');
function fixture(){let config={workspaces:['/a','/b','/denied'],currentWorkspace:'/a',titles:{other:'keep'},pinned:['other'],schedules:[{id:'daily',name:'检查',cwd:'/a',prompt:'private instructions',secret:'private-value',lastSummary:'done',enabled:true}]};const writes=[],changes=[],runs=[];
 const api=createRemoteManagement({getConfig:()=>config,saveConfig:next=>{config=next;writes.push(next);},validateCwd:p=>{if(!['/a','/b'].includes(p))throw Error('denied');return p;},listSessions:async cwd=>Array.from({length:122},(_,i)=>({id:'s-'+i,title:cwd+i,mtime:200-i,extra:'private'})),isRunning:id=>id==='daily',runSchedule:async(t,manual,opts)=>{runs.push({t,manual,opts});return {ok:true,convKey:'run'};},onChange:m=>changes.push(m)});return {api,writes,changes,runs,config:()=>config};}
test('D3 configured workspaces are filtered and paged history does not leak arbitrary fields',async()=>{const f=fixture();assert.deepEqual(f.api.workspaces(),[{cwd:'/a',name:'a'},{cwd:'/b',name:'b'}]);let cursor,all=[];do{const page=await f.api.sessions({cwd:'/b',cursor});assert.equal(page.cwd,'/b');assert.ok(page.sessions.length<=60);assert.equal(page.sessions[0].extra,undefined);all.push(...page.sessions);cursor=page.nextCursor;}while(cursor);assert.equal(all.length,122);assert.equal(new Set(all.map(s=>s.id)).size,122);await assert.rejects(f.api.sessions({cwd:'/denied'}));await assert.rejects(f.api.sessions({cwd:'/b',cursor:'bad'}));});
test('D5 rename and pin merge the latest config and preserve unrelated preferences',async()=>{const f=fixture();await f.api.sessionAction({cwd:'/a',sessionId:'s-1',action:'rename',title:' 项目 · 检查 '});await f.api.sessionAction({cwd:'/b',sessionId:'s-2',action:'pin',pinned:true});assert.deepEqual(f.config().titles,{other:'keep','s-1':'项目 · 检查'});assert.deepEqual(f.config().pinned,['s-2','other']);assert.equal(f.changes.length,2);await assert.rejects(f.api.sessionAction({cwd:'/a',sessionId:'s-1',action:'rename',title:'字'.repeat(121)}));await assert.rejects(f.api.sessionAction({cwd:'/a',sessionId:'absent',action:'pin',pinned:true}));});
test('D5 save failure is reported without publishing success; delete remains on the shared renderer flow',async()=>{const f=fixture();await assert.rejects(f.api.sessionAction({cwd:'/a',sessionId:'s-1',action:'delete'}));const api=createRemoteManagement({getConfig:f.config,saveConfig:()=>{throw Error('disk full');},validateCwd:p=>p,listSessions:async()=>[{id:'s-1'}],onChange:()=>assert.fail('must not publish')});await assert.rejects(api.sessionAction({cwd:'/a',sessionId:'s-1',action:'rename',title:'x'}),/disk full/);});
test('D10 schedules expose metadata only and remote manual runs reject duplicates',async()=>{const f=fixture(),list=f.api.schedules();assert.equal(list[0].running,true);assert.equal(list[0].prompt,undefined);assert.equal(list[0].secret,undefined);await assert.rejects(f.api.run({id:'daily'}),/正在运行/);await assert.rejects(f.api.run({id:'missing'}));const api=createRemoteManagement({getConfig:f.config,validateCwd:p=>p,isRunning:()=>false,runSchedule:async(t,manual,options)=>({ok:manual&&options.remote===true})});assert.deepEqual(await api.run({id:'daily',prompt:'overwrite',permissionMode:'bypassPermissions'}),{ok:true});});
test('D11 run identity changes across turns and replacement processes even for reused keys',()=>{const identity=createRunIdentity(),a={turnId:1,generation:0},b={turnId:1,generation:0};assert.equal(identity(a),identity(a));assert.notEqual(identity(a),identity(b));const prior=identity(a);a.turnId++;assert.notEqual(identity(a),prior);const next=identity(a);a.generation++;assert.notEqual(identity(a),next);});
test('D3 paging does not skip old history when newer rows are inserted or removed between requests',async()=>{
 let entries=Array.from({length:65},(_,i)=>({id:'s-'+i,mtime:200-i,title:'history'}));
 const api=createRemoteManagement({getConfig:()=>({workspaces:['/a']}),validateCwd:p=>p,listSessions:async()=>entries});
 const one=await api.sessions({cwd:'/a'});assert.equal(one.sessions.length,60);
 entries=[{id:'new',mtime:999,title:'new'},...entries.slice(2)];const two=await api.sessions({cwd:'/a',cursor:one.nextCursor});
 assert.deepEqual(two.sessions.map(s=>s.id),['s-60','s-61','s-62','s-63','s-64']);
});

test('D3/D5 a removed workspace cannot publish old history or mutate titles after an asynchronous read',async()=>{
 for(const action of ['sessions','rename']){
  let config={workspaces:['/a'],currentWorkspace:'/a',titles:{}},release,writes=0;
  const api=createRemoteManagement({getConfig:()=>config,validateCwd:p=>p,saveConfig:()=>writes++,listSessions:()=>new Promise(r=>release=r)});
  const result=action==='sessions'?api.sessions({cwd:'/a'}):api.sessionAction({cwd:'/a',sessionId:'history',action,title:'new'});
  config={workspaces:[],titles:{}};release([{id:'history',mtime:1,title:'old'}]);
  await assert.rejects(result,/工作区/);assert.equal(writes,0);
 }
});
test('D5 deletion after a history read prevents metadata from being saved to a stale session',async()=>{
 let release,writes=0,available=true;
 const api=createRemoteManagement({getConfig:()=>({workspaces:['/a'],titles:{}}),validateCwd:p=>p,saveConfig:()=>writes++,listSessions:()=>new Promise(r=>release=r),validateSession:()=>{if(!available)throw Error('对话正在删除或已不存在');}});
 const result=api.sessionAction({cwd:'/a',sessionId:'history',action:'rename',title:'new'});
 available=false;release([{id:'history'}]);await assert.rejects(result,/删除/);assert.equal(writes,0);
});
