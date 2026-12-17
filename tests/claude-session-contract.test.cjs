'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createClaudeSession}=require('../src/claude-session');
function fixture(){const events=[],unknown=[];const Session=createClaudeSession({prepareLaunch:async()=>{},signature:()=>'',onEvent:(_s,m)=>events.push(m),onUnknownType:type=>unknown.push(type)});const session=new Session('fixture',{cwd:'/fixture',resumeId:'original'});return{session,events,unknown};}
test('16.4 unknown CLI message types are ignored before state mutation and logged only once without body',()=>{
 const f=fixture();f.session.busy=true;const line=JSON.stringify({type:'future_notice',session_id:'poison',message:'private body must not log'})+'\n';f.session.onData(line+line);assert.equal(f.session.sessionId,'original');assert.equal(f.session.busy,true);assert.equal(f.events.length,0);assert.deepEqual(f.unknown,['future_notice']);
 f.session.onData(JSON.stringify({type:'assistant',session_id:'original',message:{content:[]}})+'\n');assert.equal(f.session.sessionId,'original');assert.equal(f.events.length,1);
});
test('16.4 malformed or excessive unknown identifiers never log raw values or grow without bound',()=>{
 const f=fixture();f.session.onData(JSON.stringify({type:'PRIVATE BODY / secret-looking-value'})+'\n');for(let i=0;i<100;i++)f.session.onData(JSON.stringify({type:'future_'+i})+'\n');assert.ok(f.unknown.includes('INVALID_TYPE'));assert.ok(f.unknown.length>=64&&f.unknown.length<=65);assert.ok(!f.unknown.some(x=>x.includes('PRIVATE')||x.includes('secret-looking-value')));
});
test('16.3a init records actual CLI version, emits safe version metadata and ignores malformed versions',()=>{
 const f=fixture();f.session.onData(JSON.stringify({type:'system',subtype:'init',claude_code_version:'2.1.311'})+'\n');assert.equal(f.session.cliVersion,'2.1.311');assert.ok(f.events.some(e=>e.type==='app_cli_version'&&e.version==='2.1.311'));f.session.onData(JSON.stringify({type:'system',subtype:'init',claude_code_version:'private body'})+'\n');assert.equal(f.session.cliVersion,'2.1.311');
});
test('17.2 delegated sessions cannot change their fixed mode through send options or control requests',async()=>{
 const f=fixture();f.session.lockedPermissionMode='acceptEdits';f.session.opts.permissionMode='acceptEdits';f.session.proc={stdin:{writable:true,write:(_s,cb)=>cb()},removeListener(){}};f.session.sig='';f.session.busy=true;f.session.emit=()=>{};await f.session.send('fixture',{permissionMode:'bypassPermissions'});assert.equal(f.session.opts.permissionMode,'acceptEdits');await assert.rejects(f.session.send('fixture',{requiredPermissionMode:'default'}),/权限固定/);const response=await f.session.request({subtype:'set_permission_mode',mode:'bypassPermissions'});assert.equal(response.subtype,'error');assert.match(response.error,/权限固定/);
});
test('17.2 permission responses cannot smuggle a mode change into a locked delegated CLI',async()=>{const f=fixture();f.session.lockedPermissionMode='acceptEdits';f.session.permissions.set('permit',{tool_name:'Bash'});let writes=0;f.session.write=async()=>writes++;await assert.rejects(f.session.respondPermission('permit',{behavior:'allow',updatedPermissions:[{type:'setMode',mode:'bypassPermissions',destination:'session'}]}),/权限固定/);assert.equal(writes,0);assert.equal(f.session.permissions.has('permit'),true);await f.session.respondPermission('permit',{behavior:'deny',message:'fixture'});assert.equal(writes,1);});
test('17.2 bypassPermissions-locked delegated sessions reject mode downgrade attempts',async()=>{const f=fixture();f.session.lockedPermissionMode='bypassPermissions';f.session.opts.permissionMode='bypassPermissions';await assert.rejects(f.session.send('fixture',{requiredPermissionMode:'acceptEdits'}),/权限固定.*bypassPermissions/);const response=await f.session.request({subtype:'set_permission_mode',mode:'default'});assert.equal(response.subtype,'error');assert.match(response.error,/权限固定.*bypassPermissions/);});

test('approving a plan reconnects execution tools before the CLI receives approval',async()=>{
 const {session}=fixture();session.opts.permissionMode='plan';session.proc={};
 session.permissions.set('id',{tool_name:'ExitPlanMode'});
 const calls=[];
 session.approvedServers=()=>({helpers:{type:'stdio',command:'fixture'}});
 session.request=async req=>{calls.push(req.subtype);return {subtype:'success',response:{added:['helpers'],errors:{}}};};
 session.write=async msg=>calls.push(msg.response.response.behavior);
 await session.respondPermission('id',{behavior:'allow'});
 assert.deepEqual(calls,['mcp_set_servers','allow']);
 assert.equal(session.opts.permissionMode,'acceptEdits');
});

test('plan extension config omits global and custom drivers while preserving the window read-only flag',()=>{
 const store=require('../src/helpers/store');
 const config={extensions:{window:true,computer:true,browser:true,mac:true},customMcp:[{id:'external',command:'test',enabled:true}]};
 const plan=store.extensionServers(config,process.execPath,'/tmp',true);
 assert.deepEqual(Object.keys(plan),process.platform==='darwin'?['window']:[]);
 if(plan.window)assert.ok(plan.window.args.includes('--read-only'));
 assert.ok(store.extensionServers(config,process.execPath,'/tmp',false).external);
});
