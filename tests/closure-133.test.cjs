'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {inspect}=require('../src/guard-check');
const {readNetguardStatus}=require('../src/netguard-status');
const {createGroupChatStore}=require('../src/group-chat/store');
const {createGroupChatOrchestrator,resolveDirectAssignments}=require('../src/group-chat/orchestrator');
const {personalWorkbench}=require('../src/personal-workbench');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function temp(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-candidate-'));
 t.after(()=>fs.rmSync(dir,{force:true,recursive:true}));return dir;
}
test('offline inspection fails closed without observed IP, fresh state, safe policy and unpinned CLI',async t=>{
 const home=temp(t),base=path.join(home,'.config/claude-netguard'),state=path.join(base,'logs/state.json');
 const launcher=path.join(base,'claude-taotao'),ip='192.0.2.10';
 fs.mkdirSync(path.dirname(state),{recursive:true});fs.writeFileSync(launcher,'',{mode:0o700});
 fs.writeFileSync(path.join(base,'netguard.env'),'EXPECTED_EXIT_IP="'+ip+'"\nEXPECTED_LOC="US"\nNODE_TZ="America/Los_Angeles"\n');
 const config={claudePath:launcher,disableCliUpdates:true,claudeWindowAllowOfficial:false};
 const page={language:true,zone:'America/Los_Angeles',rtc:true,attempts:0};
 const read=()=>inspect({home,config,versions:home,measure:async()=>page});
 const now=Date.now();
 const write=patch=>fs.writeFileSync(state,JSON.stringify({status:'OPEN',ts:new Date(now+1000),exit_ip:ip,expected_exit_ip:ip,loc:'US',colo:'LAX',...patch}));
 assert.equal((await read()).gate,false);
 write();assert.equal(readNetguardStatus(state,now).status,'OPEN');assert.equal(readNetguardStatus(state,now-5000).status,'STALE');
 assert.deepEqual(await read(),{gate:true,region:true,language:true,timezone:true,rtc:true,locked:true});
 write({exit_ip:''});assert.equal((await read()).gate,false);
 write({status:'CLOSED'});assert.equal((await read()).gate,false);
 write({loc:'HK'});assert.equal((await read()).region,false);
 write({ts:new Date(now-40000)});assert.equal((await read()).gate,false);
 write();page.zone='UTC';page.attempts=1;fs.writeFileSync(path.join(home,'.pinned-version'),'fixture');
 assert.deepEqual(await read(),{gate:true,region:true,language:true,timezone:false,rtc:false,locked:false});
});
test('disconnected drive, malformed URI, full expert text and external link policy',async()=>{
 assert.throws(()=>require('../installer/fresh/storage').checkDisk('/tmp',{root:'/Volumes/not-present-crab-test'}),/外接硬盘/);
 const {parseProxyInput}=require('../installer/node-parser');
 try{parseProxyInput('ss://bad%zz#bad%');}catch(e){assert.notEqual(e.name,'URIError');}
 const {expertPrompt}=require('../src/group-chat/roles');
 assert.equal(expertPrompt(' plain text '),'plain text');assert.equal(expertPrompt('---\n# Name\nvalue'),'# Name\nvalue');
 const {isClaudeUrl,openSafeExternal}=require('../src/netguard-browser');
 for(const host of ['160.79.105.9','153.61.227.9','[2607:6bc0::a]'])assert.equal(isClaudeUrl('https://'+host+'/'),true);
 await assert.rejects(async()=>openSafeExternal('file:///tmp/test',{}),/HTTP/);
});
test('missing or damaged profile is recoverable and stale skill delete is rejected',t=>{
 const dir=path.join(temp(t),'nested'),file=path.join(dir,'personal-workbench.json');
 const work=personalWorkbench(dir);work.change('skill',{title:'x',text:'y'});
 const skill=work.change('read').skills[0];
 assert.throws(()=>work.change('deleteSkill',{...skill,revision:'old'}),/变化/);
 fs.writeFileSync(file,'broken');const damaged=personalWorkbench(dir);damaged.change('erase');
 assert.equal(fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(n=>n.includes('.damaged-'))),'utf8'),'broken');
 assert.deepEqual(personalWorkbench(dir).change('read').skills,[]);
});
const teammate={id:'lin',name:'Lin',engineType:'model',engineId:'test/lin'};
const leader={id:'lead',name:'Lead',engineType:'claude',engineId:'claude'};
test('full width, same name and prefix matches are routed once to the selected member',()=>{
 const members=[teammate,{...teammate,id:'second'},{...teammate,id:'long',name:'Lin Q'}];
 const jobs=resolveDirectAssignments({members},{text:'＠Lin〔2〕 标题 @Lin Q 图片',mentionIds:['second','long'],dispatch:true});
 assert.deepEqual(jobs.map(j=>[j.memberId,j.prompt]),[['second','标题'],['long','图片']]);
 assert.throws(()=>resolveDirectAssignments({members},{text:'@Lin title',dispatch:true}),/点名/);
});
test('quota mode delegates discussion, waits for approval, summarizes and accepts with Claude',async t=>{
 const cwd=temp(t),store=createGroupChatStore(cwd);
 const group=store.createGroup({cwd,members:[teammate,leader],rounds:1});
 assert.equal(group.executionMode,'confirm');assert.equal(group.saveClaudeQuota,true);
 const calls=[];
 const runner=createGroupChatOrchestrator({store,runChatModel:async()=>{calls.push('peer');return {text:'suggestion'};},
   runClaudeTurn:async()=>{calls.push('lead');return {text:'summary\n\x60\x60\x60json\n{"tasks":[{"kind":"text","memberId":"lin","prompt":"write title"}]}\n\x60\x60\x60'};}});
 const groupId=group.id;
 const result=await runner.sendMessage({groupId,text:'plan'});
 assert.equal(result.ok,true);assert.deepEqual(calls,['peer','lead']);
 const messageId=result.planMessageId;
 assert.equal(store.listMessages(groupId).find(x=>x.id===messageId).plan.status,'proposed');
 assert.equal((await runner.executePlan({groupId,messageId})).ok,true);
 assert.deepEqual(calls,['peer','lead','peer','lead']);
 calls.length=0;
 await runner.sendMessage({groupId,text:'@Lead 请回答'});
 assert.deepEqual(calls,['lead']);
 const only=store.createGroup({cwd,members:[leader]});
 await runner.sendMessage({groupId:only.id,text:'hello'});assert.equal(calls.length,2);
 const data=path.join(cwd,'group-chats.json');
 const snapshot=JSON.parse(fs.readFileSync(data));
 for(const g of snapshot.groups)delete g.saveClaudeQuota;
 fs.writeFileSync(data,JSON.stringify(snapshot));assert.equal(store.getGroup(groupId).saveClaudeQuota,false);
 const auto=store.createGroup({cwd,members:[teammate],executionMode:'auto',saveClaudeQuota:false});
 assert.equal(store.getGroup(auto.id).executionMode,'auto');assert.equal(store.getGroup(auto.id).saveClaudeQuota,false);
});
test('cancel middle workspace waiter promptly without letting a later job enter early',{timeout:4500},async t=>{
 const cwd=temp(t),store=createGroupChatStore(cwd),calls=[];
 let free;const hold=new Promise(resolve=>{free=resolve;});
 const runner=createGroupChatOrchestrator({store,runAgentTask:async({agent})=>{
   calls.push(agent);if(agent==='a')await hold;throw Error('fixture end');
 }});
 const groups=['a','b','c'].map(id=>store.createGroup({cwd,members:[{id,engineId:id,name:id,engineType:'agent'}]}));
 const send=g=>runner.sendMessage({groupId:g.id,text:'test',mentionIds:[g.members[0].id],dispatch:true});
 const first=send(groups[0]);while(!calls.length)await pause(10);
 const middle=send(groups[1]);await pause(20);runner.stopGroup(groups[1].id);
 try{
   const stopped=await Promise.race([middle.then(()=>true),pause(450).then(()=>false)]);
   assert.ok(stopped);const last=send(groups[2]);await pause(50);
   assert.deepEqual(calls,['a']);free();await Promise.all([first,last]);assert.deepEqual(calls,['a','c']);
 }finally{free();}
});

test('installer stops duplicate launch before registering IPC and consumes the manifest version',t=>{
 const source=fs.readFileSync(path.join(__dirname,'../installer/fresh/main.js'),'utf8');
 const home=temp(t),{locations}=require('../installer/fresh/install');
 assert.equal(locations(home,home,'9.8.7').cli,path.join(home,'.local/share/claude/versions/9.8.7'));
 assert.throws(()=>locations(home,home,'../fake'),/版本/);
 let quit=0;
 const app={setName(){},requestSingleInstanceLock:()=>false,quit:()=>{quit++;}};
 const fake=id=>id==='electron'?{app}:id.startsWith('node:')?require(id):{};
 require('node:vm').runInNewContext('(function(require){'+source+'\n})(fake)',{fake});
 assert.equal(quit,1);assert.ok(source.includes('https://www.google.cn/chrome/'));
});

test('legacy inspection uses state only when netguard.env is absent',async t=>{
 const home=temp(t),base=path.join(home,'.config/claude-netguard');
 const state=path.join(base,'logs/state.json'),env=path.join(base,'netguard.env');
 fs.mkdirSync(path.dirname(state),{recursive:true});
 const ip='192.0.2.26';
 const write=patch=>fs.writeFileSync(state,JSON.stringify({status:'OPEN',ts:new Date(),exit_ip:ip,expected_exit_ip:ip,loc:'JP',colo:'NRT',...patch}));
 let expected;
 const read=()=>inspect({home,config:{},versions:home,measure:async(_,tz)=>{expected=tz;return {zone:'Asia/Tokyo'};}});
 write();
 const legacy=await read();
 assert.equal(expected,'Asia/Tokyo');
 assert.ok(legacy.gate&&legacy.region&&legacy.timezone);
 for(const patch of [{exit_ip:''},{expected_exit_ip:''},{exit_ip:'192.0.2.27'},{ts:new Date(Date.now()-60000)},{status:'CLOSED'}]){
  write(patch);assert.equal((await read()).gate,false);
 }
 write({loc:'HK'});assert.equal((await read()).region,false);
 write();
 fs.writeFileSync(env,'EXPECTED_EXIT_IP=192.0.2.28\nEXPECTED_LOC=US\nNODE_TZ=America/New_York\n');
 const mismatch=await read();
 assert.equal(expected,'America/New_York');
 assert.ok(!mismatch.gate&&!mismatch.region&&!mismatch.timezone);
 fs.writeFileSync(env,'');
 const empty=await read();
 assert.ok(!empty.gate&&!empty.region&&!empty.timezone);
 fs.unlinkSync(env);fs.symlinkSync('absent',env);
 assert.equal((await read()).gate,false);
});
