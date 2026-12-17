'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createPhoneWebManage}=require('../src/app-actions/phone-web-manage');

const items=()=>[{id:'claude',name:'Claude',region:'intl',url:'https://claude.ai/new'},{id:'chatgpt',name:'ChatGPT',region:'intl',url:'https://chatgpt.com/'},{id:'one',name:'一',region:'cn',url:'https://example.org/'},{id:'two',name:'二',region:'cn',url:'https://example.com/'}];
test('phone navigation sorting checks current snapshot immediately before saving',async()=>{
 let current=items(),writes=0,valid=true;const manager=createPhoneWebManage({list:()=>current,save:next=>{writes++;current=next;return Promise.resolve(next);}}),params={operation:'down',name:'Claude'},snapshot=manager.snapshot(params);
 assert.ok(snapshot);await manager.execute(params,()=>{if(!valid||JSON.stringify(manager.snapshot(params))!==JSON.stringify(snapshot))throw Error('revoked');});assert.equal(writes,1);assert.deepEqual(current.map(x=>x.id),['chatgpt','claude','one','two']);
 current=items();const stale=manager.snapshot(params);current=[...current,{id:'later',name:'后添加',region:'cn',url:'https://example.net/'}];await assert.rejects(manager.execute(params,()=>{if(JSON.stringify(manager.snapshot(params))!==JSON.stringify(stale))throw Error('revoked');}));assert.equal(writes,1);
 valid=false;await assert.rejects(manager.execute(params,()=>{if(!valid)throw Error('revoked');}));assert.equal(writes,1);
 valid=true;current=items();const before=manager.snapshot(params);let checks=0;await assert.rejects(manager.execute(params,()=>{if(++checks===2)current=items().reverse();if(JSON.stringify(manager.snapshot(params))!==JSON.stringify(before))throw Error('revoked');}));assert.equal(writes,1);
});
test('phone navigation rejects ambiguous, boundary and dangerous operations',async()=>{
 let list=items(),writes=0;const manager=createPhoneWebManage({list:()=>list,save:()=>{writes++;}});
 for(const params of [{operation:'up',name:'Claude'},{operation:'down',name:'ChatGPT'},{operation:'remove',name:'Claude'},{operation:'add',name:'新网站'},{operation:'up',name:'不存在'}]){assert.equal(manager.snapshot(params),null);await assert.rejects(manager.execute(params,()=>{}));}
 list=[...list,{id:'duplicate',name:'Claude',region:'cn',url:'https://example.net/'}];assert.equal(manager.snapshot({operation:'down',name:'Claude'}),null);assert.equal(writes,0);
});
test('phone adds only a unique public HTTPS site after checking the current list',async()=>{
 let current=items(),writes=0;const manager=createPhoneWebManage({list:()=>current,save:next=>{writes++;current=next;}}),params={operation:'add',name:'新网站',url:'https://example.net/chat'};
 const snapshot=manager.snapshot(params);assert.ok(snapshot);await manager.execute(params,()=>{if(JSON.stringify(manager.snapshot(params))!==JSON.stringify(snapshot))throw Error('revoked');});
 assert.equal(writes,1);assert.equal(current.at(-1).name,'新网站');assert.match(current.at(-1).id,/^custom-/);assert.equal(current.at(-1).url,'https://example.net/chat');
 for(const bad of [{...params,url:'http://example.net/'},{...params,url:'https://127.0.0.1/'},{...params,url:'https://u:p@example.net/'},{...params,name:'Claude'},{...params,name:' Claude '}])assert.equal(manager.snapshot(bad),null);
});
test('phone navigation reports save failure instead of success',async()=>{
 const manager=createPhoneWebManage({list:items,save:()=>{throw Error('storage failed');}});await assert.rejects(manager.execute({operation:'down',name:'Claude'},()=>{}));
});
test('phone navigation uses the real normalized web-chat manager and preserves Claude identity',async()=>{
 const {createWebChatManager}=require('../src/web-chats');let config={};const chats=createWebChatManager({getConfig:()=>config,saveConfig:patch=>{config={...config,...patch};}});
 const manager=createPhoneWebManage({list:()=>chats.list(),save:items=>chats.save(items)}),before=chats.list().find(site=>site.id==='claude');await manager.execute({operation:'down',name:'Claude'},()=>{});
 const after=chats.list().find(site=>site.id==='claude');assert.deepEqual(after,before);assert.deepEqual(chats.list().slice(0,2).map(site=>site.id),['chatgpt','claude']);
});
test('phone navigation confirmation is single-use and stale or cancelled snapshots do not write',async()=>{
 const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');let current=items(),writes=0,alive=true;
 const manager=createPhoneWebManage({list:()=>current,save:next=>{writes++;current=next;}}),registry=createAppActionRegistry({executors:new Map([['web.manage',({params,phoneGuard})=>manager.execute(params,phoneGuard)]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'web.manage',params:{operation:'down',name:'Claude'}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>alive,getActionSnapshot:(_id,params)=>manager.snapshot(params),summarize:()=> '将 Claude 下移一位'});
 let pending=await gate.intent('phone:one','调整顺序');assert.equal(pending.kind,'confirm');assert.equal((await gate.confirm('phone:two',pending.confirmationId)).kind,'denied');
 current=items().reverse();assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(writes,0);
 current=items();pending=await gate.intent('phone:one','调整顺序');gate.close('phone:one');assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(writes,0);
 pending=await gate.intent('phone:one','调整顺序');assert.equal((await gate.confirm('phone:one',pending.confirmationId)).status,'ok');assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(writes,1);assert.deepEqual(current.map(x=>x.id),['chatgpt','claude','one','two']);
});
test('phone adding a website requires one confirmation and rejects a changed list',async()=>{
 const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');let current=items(),writes=0;
 const params={operation:'add',name:'测试站点',url:'https://example.net/'},manager=createPhoneWebManage({list:()=>current,save:next=>{writes++;current=next;}}),registry=createAppActionRegistry({executors:new Map([['web.manage',({params,phoneGuard})=>manager.execute(params,phoneGuard)]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'web.manage',params}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,getActionSnapshot:(_id,value)=>manager.snapshot(value),summarize:()=> '添加测试站点 https://example.net/'});
 let pending=await gate.intent('phone:one','添加网站');assert.equal(pending.kind,'confirm');assert.equal(writes,0);current=items().reverse();assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(writes,0);
 current=items();pending=await gate.intent('phone:one','添加网站');assert.equal((await gate.confirm('phone:one',pending.confirmationId)).status,'ok');assert.equal(writes,1);assert.equal((await gate.confirm('phone:one',pending.confirmationId)).kind,'denied');assert.equal(writes,1);
});
test('phone website parameters containing a known secret are rejected even when URL encoded',async()=>{
 const {createPhoneActions}=require('../src/app-actions/phone'),{createAppActionRegistry}=require('../src/app-actions/registry');let writes=0,url;
 const secret='synthetic secret & value',manager=createPhoneWebManage({list:items,save:()=>{writes++;}}),registry=createAppActionRegistry({executors:new Map([['web.manage',({params,phoneGuard})=>manager.execute(params,phoneGuard)]]),assessNative:()=> 'voice'});
 const gate=createPhoneActions({registry,plan:async()=>({kind:'action',actionId:'web.manage',params:{operation:'add',name:'测试站点',url}}),resolve:({params})=>({ok:true,params}),bind:()=>({owner:'desktop:1',epoch:1,cwd:'/safe'}),isCurrent:()=>true,getActionSnapshot:(_id,value)=>manager.snapshot(value),getSecrets:()=>[secret],summarize:()=> '添加网站'});
 for(const value of [encodeURIComponent(secret),encodeURIComponent(encodeURIComponent(secret)),encodeURIComponent(encodeURIComponent(encodeURIComponent(secret))),'%ZZ'+encodeURIComponent(secret)]){url='https://example.net/?value='+value;assert.equal((await gate.intent('phone:one','添加网站')).kind,'denied');}
 for(const key of ['api_key','authorization','bearer','client_secret','private_key']){url='https://example.net/?'+key+'=synthetic-value';assert.equal((await gate.intent('phone:one','添加网站')).kind,'denied');}url='https://example.net/?value=normal';assert.equal((await gate.intent('phone:one','添加网站')).kind,'confirm');assert.equal(writes,0);
});
