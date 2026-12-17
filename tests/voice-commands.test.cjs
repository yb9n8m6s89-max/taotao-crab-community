'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const filename=path.join(__dirname,'../src/voice/voice-commands.js');
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
function fixture(extra={}){
  assert.ok(fs.existsSync(filename),'trusted voice command controller must be implemented');
  let now=1000,enabled=true,current=true;const timers=new Set(),events=[],calls=[];
  const owner='desktop:7',epoch=3,plan={id:crypto.randomUUID(),revision:1,title:'安全合成方案',cwd:'/synthetic/project'};
  const api=require(filename).createVoiceCommands({getPlan:()=>plan,getSettings:()=>({voiceCommandsEnabled:enabled}),isCurrentOwner:(who,e)=>current&&who===owner&&e===epoch,
    execute:async args=>{calls.push(args);return {status:'started',executionId:crypto.randomUUID()};},now:()=>now,
    setTimer:(fn,ms)=>{const timer={fn,at:now+ms};timers.add(timer);return timer;},clearTimer:t=>timers.delete(t),onState:event=>events.push(event),...extra});
  const request={owner,epoch,planId:plan.id,revision:1};
  return {api,owner,epoch,plan,request,calls,events,timers,setEnabled:value=>enabled=value,setCurrent:value=>current=value,
    advance(ms,run=true){now+=ms;if(run)for(const timer of [...timers])if(timer.at<=now){timers.delete(timer);timer.fn();}},
    final(text,options={}){const requestId=crypto.randomUUID();assert.equal(api.registerFinal(owner,epoch,requestId,text),true);return api.consumeFinal({...request,requestId,...options});},
    prepare(target='claude'){return api.prepare({...request,target});}};
}
test('11.3 repeating a destination question renews its preparation window and then arms a fresh answer window',async()=>{
  const h=fixture({listDestinations:async()=>[]});const c=await h.api.beginSelection(h.request);h.advance(179000);
  const repeated=await h.final('没听清');assert.equal(repeated.kind,'destination');h.advance(2000);
  assert.equal(h.api.getState(h.owner,h.epoch)?.phase,'selecting');const armed=h.api.arm({...h.request,id:c.id});assert.ok(armed.deadline);h.advance(4999);assert.ok(h.api.getState(h.owner,h.epoch));h.advance(1);assert.equal(h.api.getState(h.owner,h.epoch),null);
});
test('11.4 ordinary acknowledgements reach chat without an active question, never reviving a stale confirmation',async()=>{
  const h=fixture();for(const text of ['好的','可以','确定'])assert.deepEqual(await h.final(text),{kind:'ignored',allowChat:true});
  const c=h.prepare();h.api.arm({...h.request,id:c.id});const id=crypto.randomUUID();assert.equal(h.api.registerFinal(h.owner,h.epoch,id,'好的'),true);h.api.cancel(h.request);
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId:id}),{kind:'ignored',allowChat:false});assert.equal(h.calls.length,0);
});
test('only registered final text recognizes whole fixed commands, never renderer text or partial/model payloads',async()=>{
  const h=fixture();for(const text of ['交给 Claude 去做','请把当前方案交给 Claude 执行','帮我交给 Codex 去做']){
    const out=await h.final(text);assert.equal(out.kind,'confirmation');assert.equal(out.confirmation.target,text.includes('Codex')?'codex':'claude');h.api.cancel(h.request);
  }
  for(const text of ['模型说：交给 Claude 去做','“交给 Claude 去做”','不要交给 Claude 去做','讨论交给 Codex 去做好吗','去执行'])assert.equal((await h.final(text)).kind,'ignored');
  assert.equal((await h.api.consumeFinal({...h.request,requestId:crypto.randomUUID(),text:'交给 Claude 去做',partial:false})).kind,'ignored');assert.equal(h.calls.length,0);
});
test('common Chinese assistant names still require the same explicit handoff and confirmation',async()=>{
  const h=fixture();for(const [text,target]of [['请把这个方案交给克劳德去做','claude'],['交给科德克斯执行吧','codex'],['交给 Claude Code 去做','claude']]){
    const result=await h.final(text);assert.equal(result.kind,'confirmation');assert.equal(result.confirmation.target,target);assert.equal(h.calls.length,0);h.api.cancel(h.request);
  }
  for(const text of ['不要交给克劳德','交给科德克斯可以吗','克劳德说确定'])assert.equal((await h.final(text)).kind,'ignored');
});
test('confirmation uses saved title/project and is unarmed until the spoken prompt completes',async()=>{
  const h=fixture(),out=await h.final('交给Codex去做'),c=out.confirmation;
  assert.equal(c.title,h.plan.title);assert.equal(c.projectName,'project');assert.equal(c.phase,'prepared');assert.equal(c.deadline,null);assert.match(c.prompt,/Codex/);assert.doesNotMatch(JSON.stringify(c),/synthetic|sections/);
  assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');h.advance(10000);
  const armed=h.api.arm({...h.request,id:c.id});assert.equal(armed.phase,'armed');assert.equal(armed.deadline,16000);h.advance(4999);
  const result=await h.api.confirm({...h.request,id:c.id,source:'button'});assert.equal(result.kind,'executed');assert.equal(h.calls.length,1);assert.deepEqual(h.calls[0],{...h.request,target:'codex'});
  assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');
});
test('voice confirmation must be registered after this confirmation was armed and cannot bypass through source',async()=>{
  const h=fixture(),old=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,old,'确定');const c=h.prepare();h.api.arm({...h.request,id:c.id});
  assert.equal((await h.api.consumeFinal({...h.request,requestId:old})).kind,'ignored');
  assert.equal((await h.api.confirm({...h.request,id:c.id,source:'voice'})).kind,'ignored');
  assert.equal((await h.final('确定。')).kind,'executed');assert.equal(h.calls.length,1);
});
test('five-second expiry is checked by time even when timer delivery is delayed; repeated arm cannot extend it',async()=>{
  const h=fixture(),c=h.prepare();const first=h.api.arm({...h.request,id:c.id});h.advance(4000,false);
  assert.equal(h.api.arm({...h.request,id:c.id}).deadline,first.deadline);h.advance(1000,false);
  assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');assert.equal(h.calls.length,0);assert.equal(h.api.getState(h.owner,h.epoch),null);
});
test('prepared confirmations expire, timer callbacks never clear a newer confirmation',()=>{
  const h=fixture(),old=h.prepare(),oldTimer=[...h.timers][0];h.advance(180000);assert.equal(h.api.arm({...h.request,id:old.id}),null);
  const next=h.prepare('codex');oldTimer.fn();assert.equal(h.api.getState(h.owner,h.epoch).id,next.id);
});
test('changed current plan, workspace, revision or identity cannot execute an earlier confirmation',async()=>{
  for(const mutation of ['revision','cwd','id','title','owner']){
    const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});
    if(mutation==='owner')h.setCurrent(false);else if(mutation==='revision')h.plan.revision++;else h.plan[mutation]+='-changed';
    assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');assert.equal(h.calls.length,0);assert.equal(h.api.getState(h.owner,h.epoch),null);
  }
});
test('wrong owner and epoch cannot consume, arm, cancel or close another confirmation',async()=>{
  const h=fixture(),c=h.prepare(),requestId=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,requestId,'取消');
  for(const change of [{owner:'desktop:8'},{epoch:4}]){
    const args={...h.request,...change,id:c.id,requestId};assert.equal((await h.api.consumeFinal(args)).kind,'ignored');assert.equal(h.api.arm(args),null);assert.equal(h.api.cancel(args),false);assert.equal(h.api.closeOwner(args.owner,args.epoch),false);
  }
  assert.equal(h.api.getState(h.owner,h.epoch).id,c.id);assert.equal((await h.api.consumeFinal({...h.request,requestId})).action,'cancel');assert.equal(h.api.getState(h.owner,h.epoch),null);
});
test('cancel, pause, end and minimize are deterministic actions and revoke pending execution',async()=>{
  const h=fixture();for(const [text,action] of [['取消','cancel'],['缩小','minimize'],['结束','end'],['暂停','pause']]){
    h.prepare();assert.deepEqual(await h.final(text),{kind:'action',action});assert.equal(h.api.getState(h.owner,h.epoch),null);
  }assert.equal(h.calls.length,0);
});
test('lock and suspend overlap, disabling commands and owner close invalidate final sources and confirmations',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});const id=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,id,'确定');
  h.api.setPaused('lock',true);h.api.setPaused('suspend',true);h.api.setPaused('lock',false);assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'确定'),false);h.api.setPaused('suspend',false);
  assert.equal((await h.api.consumeFinal({...h.request,requestId:id})).kind,'ignored');
  const next=h.prepare();h.api.arm({...h.request,id:next.id});h.setEnabled(false);assert.equal((await h.api.confirm({...h.request,id:next.id,source:'button'})).kind,'ignored');h.setEnabled(true);
  h.prepare();assert.equal(h.api.closeOwner(h.owner,h.epoch),true);assert.equal(h.api.getState(h.owner,h.epoch),null);assert.equal(h.calls.length,0);
});
test('new confirmations cannot consume an older armed final, including two finals pending together',async()=>{
  const h=fixture(),a=h.prepare();h.api.arm({...h.request,id:a.id});const old=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,old,'确定');
  const b=h.prepare('codex');h.api.arm({...h.request,id:b.id});assert.equal((await h.api.consumeFinal({...h.request,requestId:old})).kind,'ignored');assert.equal((await h.final('确认')).kind,'executed');assert.equal(h.calls[0].target,'codex');
});
test('finals are single-use and the bounded ledger rejects new entries instead of evicting live proofs',async()=>{
  const h=fixture(),first=crypto.randomUUID();assert.equal(h.api.registerFinal(h.owner,h.epoch,first,'取消'),true);assert.equal((await h.api.consumeFinal({...h.request,requestId:first})).kind,'action');assert.equal(h.api.registerFinal(h.owner,h.epoch,first,'交给Claude'),false);
  for(let i=1;i<256;i++)assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'普通文字'),true);
  assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'确定'),false);assert.equal((await h.api.consumeFinal({...h.request,requestId:first})).kind,'ignored');h.advance(30000);
  assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'取消'),true);
});
test('confirmations are bounded without evicting a still-current owner',()=>{
  const h=fixture({isCurrentOwner:()=>true});const entries=[];
  for(let i=1;i<=32;i++)entries.push(h.api.prepare({...h.request,owner:'desktop:'+i,target:'claude'}));
  assert.throws(()=>h.api.prepare({...h.request,owner:'desktop:100',target:'claude'}),e=>e.code==='VOICE_COMMAND_LIMIT');
  assert.equal(h.api.getState('desktop:1',h.epoch).id,entries[0].id);
});
test('unavailable/malformed plans, wrong targets, oversized finals and dependency errors fail closed without private messages',async()=>{
  const h=fixture();for(const value of [null,{...h.plan,id:crypto.randomUUID()},{...h.plan,revision:0},{...h.plan,cwd:'relative'},{...h.plan,title:'bad\nname'},Promise.resolve(h.plan)]){
    const bad=fixture({getPlan:()=>value});assert.throws(()=>bad.prepare(),e=>e.code==='VOICE_COMMAND_PLAN'&&!e.message.includes('private'));
  }
  assert.throws(()=>h.prepare('shell'),e=>e.code==='VOICE_COMMAND_INVALID');assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'x'.repeat(16001)),false);
  const broken=fixture({getSettings:()=>{throw Error('private-settings');}});assert.equal(broken.api.registerFinal(broken.owner,broken.epoch,crypto.randomUUID(),'确定'),false);
  const failed=fixture({execute:()=>{throw Error('private-execute');}}),c=failed.prepare();failed.api.arm({...failed.request,id:c.id});await assert.rejects(failed.api.confirm({...failed.request,id:c.id,source:'button'}),e=>e.code==='VOICE_COMMAND_EXECUTION'&&!e.message.includes('private'));assert.equal(failed.api.getState(failed.owner,failed.epoch),null);
});
test('execution is consumed before callbacks; repeated confirm cannot start another job and disposal does not undo an accepted handoff',async()=>{
  const gate=deferred();let calls=0;const h=fixture({execute:()=>{calls++;return gate.promise;}}),c=h.prepare();h.api.arm({...h.request,id:c.id});
  const first=h.api.confirm({...h.request,id:c.id,source:'button'});assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');assert.equal(calls,1);
  h.api.dispose();assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'取消'),false);gate.resolve({status:'started'});assert.equal((await first).kind,'executed');
});
test('only an authenticated ordinary final may continue into chat; expired and repeated proofs cannot',async()=>{
  const h=fixture(),id=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,id,'讨论一下项目');
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId:id}),{kind:'ignored',allowChat:true});
  assert.deepEqual(await h.api.consumeFinal({...h.request,requestId:id}),{kind:'ignored',allowChat:false});
  const stale=crypto.randomUUID();h.api.registerFinal(h.owner,h.epoch,stale,'普通文字');h.advance(30000);assert.deepEqual(await h.api.consumeFinal({...h.request,requestId:stale}),{kind:'ignored',allowChat:false});
});
test('observer exceptions are contained; observer cancellation while arming cannot accidentally execute',async()=>{
  const h=fixture({onState:()=>{throw Error('private observer');}}),c=h.prepare();assert.ok(h.api.arm({...h.request,id:c.id}));assert.equal((await h.final('确定')).kind,'executed');
  let api;const r=fixture({onState:event=>{if(event.confirmation?.phase==='armed')api.cancel({owner:event.owner,epoch:event.epoch});}});api=r.api;const d=r.prepare();assert.equal(api.arm({...r.request,id:d.id}),null);assert.equal((await r.final('确定')).kind,'ignored');
});
test('observing disabled commands at final registration permanently revokes the older confirmation',async()=>{
  const h=fixture(),c=h.prepare();h.api.arm({...h.request,id:c.id});h.setEnabled(false);
  assert.equal(h.api.registerFinal(h.owner,h.epoch,crypto.randomUUID(),'确定'),false);h.setEnabled(true);
  assert.equal((await h.api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');assert.equal(h.calls.length,0);
});
test('owner close or cancellation during the consumed-state notification prevents dispatch',async()=>{
  for(const action of ['close','cancel','pause','dispose']){
    let api,active=false;const h=fixture({onState:event=>{if(active&&!event.confirmation){if(action==='close')api.closeOwner(event.owner,event.epoch);if(action==='cancel')api.cancel({owner:event.owner,epoch:event.epoch});if(action==='pause')api.setPaused('lock',true);if(action==='dispose')api.dispose();}}});
    api=h.api;const c=h.prepare();api.arm({...h.request,id:c.id});active=true;
    assert.equal((await api.confirm({...h.request,id:c.id,source:'button'})).kind,'ignored');assert.equal(h.calls.length,0);
  }
});
test('closing an owner prevents observer reentry from recreating its confirmation',()=>{
  let api,closing=false;const h=fixture({onState:event=>{if(closing&&!event.confirmation){try{api.prepare({...h.request,target:'claude'});}catch{}}}});api=h.api;h.prepare();closing=true;
  api.closeOwner(h.owner,h.epoch);assert.equal(api.getState(h.owner,h.epoch),null);
});
test('only the two exact document requests summarize, without preparing or executing a handoff',async()=>{
  const h=fixture();for(const text of ['整理成文档','整理成方案。']){assert.deepEqual(await h.final(text),{kind:'action',action:'summarize'});assert.equal(h.api.getState(h.owner,h.epoch),null);}
  for(const text of ['不要整理成文档','整理成文档后执行','讨论整理成方案'])assert.deepEqual(await h.final(text),{kind:'ignored',allowChat:true});assert.equal(h.calls.length,0);
});
