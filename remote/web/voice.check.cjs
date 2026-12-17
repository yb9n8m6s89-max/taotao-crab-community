/* Real DOM, synthetic transport; never connects to a provider or device. */
module.exports=async function({boot,sleep,until,pass,assert}){
  let f=await boot();assert.equal(f.$('#phone-voice-chat').hidden,true);assert.equal(f.sent.some(p=>p.t==='voice'),false);f.close();pass('旧端不显示手机语音入口，也不发送新语音命令');
  f=await boot({voice:true});await until(()=>!f.$('#phone-voice-chat').hidden,'语音三方能力握手');f.$('#phone-voice-chat').click();
  await until(()=>f.sent.some(p=>p.t==='voice'&&p.action==='start'),'语音start').catch(e=>{throw Error(e.message+'; notice='+f.$('.pv-notice').textContent+'; randomUUID='+typeof f.w.crypto.randomUUID+'; errors='+f.errors.map(x=>x.message).join(','));});
  const start=f.sent.find(p=>p.t==='voice'&&p.action==='start');assert.equal(start.input.cwd,'/fixture');assert.match(start.sessionToken,/^[a-f0-9]{64}$/);
  const state={id:'fixture-chat',cwd:'/fixture',modelKey:'',phase:'idle',permissionMode:'default',messages:[],selectedPaths:[],planId:null,planRevision:null};
  const reply=(p,result)=>f.receive({t:'voice_ack',reqId:p.reqId,voiceId:p.voiceId,agentEpoch:p.agentEpoch,ok:true,result});reply(start,state);
  await until(()=>f.sent.some(p=>p.t==='voice'&&p.action==='models'),'语音models');reply(f.sent.find(p=>p.t==='voice'&&p.action==='models'),{items:[],nextOffset:null});await sleep(20);
  const input=f.$('[aria-label="待发送的语音文字"]');input.value='交给 Claude 去执行';input.dispatchEvent(new f.w.Event('input'));const send=[...f.w.document.querySelectorAll('.pv-root button')].find(b=>b.textContent==='发送');send.click();
  await until(()=>f.sent.some(p=>p.t==='voice'&&p.action==='send'),'独立语音发送');const sent=f.sent.find(p=>p.t==='voice'&&p.action==='send');assert.equal(sent.input.text,input.value);assert.equal(f.sent.some(p=>p.t==='send'),false);assert.equal(f.sent.some(p=>p.action==='execute-plan'),false);
  reply(sent,{...state,messages:[{id:'answer',role:'assistant',text:'<img src=x onerror=alert(1)>',status:'complete'}]});await sleep(20);assert.equal(f.$('.pv-root img'),null);
  pass('手机语音文字只走独立通道，口头执行不变命令，模型内容作为纯文字显示');
  input.value='断线草稿';input.dispatchEvent(new f.w.Event('input'));const count=f.sent.filter(p=>p.t==='voice').length;f.receive({t:'agent',online:false});await sleep(20);assert.equal(input.value,'断线草稿');assert.equal(send.disabled,true);assert.equal(f.$('#phone-voice-chat').hidden,true);
  f.receive({t:'voice_state',voiceId:start.voiceId,agentEpoch:start.agentEpoch,state:{...state,messages:[{id:'late',role:'assistant',text:'不应该显示的迟到回复',status:'complete'}]}});await sleep(20);assert.ok(!f.$('.pv-root').textContent.includes('不应该显示的迟到回复'));assert.equal(f.sent.filter(p=>p.t==='voice').length,count);f.close();pass('断线停止手机语音、保留草稿并隔离旧身份回复，不自动重发');
};
