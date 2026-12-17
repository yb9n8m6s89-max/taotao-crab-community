'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const filename=path.resolve(__dirname,'../src/renderer/voice-flow.js');
function clock(){let at=10000,id=0;const tasks=new Map();return {now:()=>at,setTimeout(fn,ms){const key=++id;tasks.set(key,{fn,at:at+ms});return key;},clearTimeout:key=>tasks.delete(key),pending:()=>tasks.size,advance(ms){const end=at+ms;let budget=1000;for(;;){const next=[...tasks].filter(([,task])=>task.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;if(--budget<0)throw Error('timer loop');at=next[1].at;tasks.delete(next[0]);next[1].fn();}at=end;}};}
function fixture(options={}){assert.ok(fs.existsSync(filename),'voice flow must be implemented');const time=clock(),changes=[],sends=[],silences=[];const flow=require(filename).create({now:time.now,setTimeout:time.setTimeout,clearTimeout:time.clearTimeout,onChange:s=>changes.push(s),onAutoSend:(...args)=>sends.push(args),onSilence:token=>silences.push(token),...options});return {flow,time,changes,sends,silences};}
const transcript=(text='你好，桃桃。',rms=0.03)=>({text,rms,durationMs:1500});
test('voice flow exports in Node and a browser without media, DOM or IPC dependencies',()=>{
  const h=fixture();assert.equal(h.flow.getState().phase,'idle');const context={window:{},setTimeout,clearTimeout,Date};vm.runInNewContext(fs.readFileSync(filename,'utf8'),context);assert.equal(typeof context.window.VoiceFlow.create,'function');
});
test('automatic sending is off by default and accepted text stays available for review',()=>{
  const h=fixture(),token=h.flow.startListening();assert.ok(token);assert.equal(h.flow.partial(token,'你好'),true);assert.equal(h.flow.finishListening(token,transcript()),true);h.time.advance(10000);assert.equal(h.flow.getState().phase,'review');assert.equal(h.flow.getState().text,'你好，桃桃。');assert.equal(h.flow.getState().countdownUntil,null);assert.deepEqual(h.sends,[]);
});
test('default recording keeps listening through ten seconds of silence after speech until manually stopped',()=>{
  const h=fixture(),token=h.flow.startListening();h.flow.observeLevel(token,{rms:0.03});h.flow.partial(token,'说完第一段');h.time.advance(10000);
  assert.equal(h.flow.getState().phase,'listening');assert.equal(h.flow.getState().text,'说完第一段');assert.equal(h.silences.length,0);assert.equal(h.sends.length,0);assert.equal(h.time.pending(),0);
  assert.equal(h.flow.partial(token,'说完第一段，再说第二段。'),true);assert.equal(h.flow.beginTranscribing(token),true);h.flow.finishListening(token,transcript('说完第一段，再说第二段。'));assert.equal(h.flow.getState().phase,'review');
});
for(const activity of ['sound','partial'])test('disabling automatic sending preserves listening and re-enabling waits for fresh '+activity,()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.observeLevel(token,{rms:0.03});h.time.advance(500);h.flow.setPreferences({autoSend:false});
  assert.equal(h.flow.getState().phase,'listening');assert.equal(h.time.pending(),0);h.time.advance(10000);assert.equal(h.silences.length,0);assert.equal(h.flow.getState().phase,'listening');
  h.flow.setPreferences({autoSend:true});h.flow.setPreferences({muted:true,silenceMs:2000});h.time.advance(10000);assert.equal(h.silences.length,0);assert.equal(h.flow.getState().phase,'listening');
  if(activity==='sound')h.flow.observeLevel(token,{rms:0.03});else h.flow.partial(token,'开启后继续说话');h.time.advance(1999);assert.equal(h.silences.length,0);h.time.advance(1);assert.deepEqual(h.silences,[token]);assert.equal(h.flow.getState().phase,'transcribing');
});
test('enabling automatic sending during a default recording does not reuse earlier sound',()=>{
  const h=fixture(),token=h.flow.startListening();h.flow.observeLevel(token,{rms:0.03});h.flow.setPreferences({autoSend:true});h.time.advance(10000);assert.equal(h.silences.length,0);assert.equal(h.flow.getState().phase,'listening');h.flow.observeLevel(token,{rms:0.03});h.time.advance(1800);assert.deepEqual(h.silences,[token]);
});
test('automatic sending waits a complete two seconds and notifies only once',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.finishListening(token,transcript());assert.equal(h.flow.getState().phase,'countdown');assert.equal(h.flow.getState().countdownUntil,12000);h.time.advance(1999);assert.equal(h.sends.length,0);h.time.advance(1);assert.deepEqual(h.sends,[['你好，桃桃。',token]]);assert.equal(h.flow.getState().phase,'review');h.time.advance(10000);assert.equal(h.sends.length,1);
});
test('cancelling within two seconds stops sending, retains the draft and invalidates the old token',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.finishListening(token,transcript());h.time.advance(1900);h.flow.cancel();assert.equal(h.flow.getState().text,'你好，桃桃。');assert.equal(h.flow.isCurrent(token),false);h.time.advance(3000);assert.equal(h.sends.length,0);assert.equal(h.time.pending(),0);
});
test('late partial transcripts, recognition and model replies cannot enter another generation',()=>{
  const h=fixture(),old=h.flow.startListening();h.flow.partial(old,'旧文本');h.flow.cancel();const current=h.flow.startListening();assert.notEqual(current,old);assert.equal(h.flow.partial(old,'旧结果'),false);assert.equal(h.flow.finishListening(old,transcript('旧识别')),false);h.flow.partial(current,'新文本');assert.equal(h.flow.getState().text,'新文本');
  const a=h.flow.beginSend('问题一');h.flow.cancel();const b=h.flow.beginSend('问题二');assert.equal(h.flow.completeReply(a,{text:'旧回答'}),false);assert.equal(h.flow.completeReply(b,{text:'新回答'}),true);assert.equal(h.flow.getState().reply,'新回答');
});
test('pause cancels pending work and resume preserves the draft without reviving old activity',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.finishListening(token,transcript());h.flow.pause();assert.equal(h.flow.getState().phase,'paused');assert.equal(h.flow.startListening(),false);assert.equal(h.flow.beginSend('暂停中'),false);h.time.advance(5000);assert.equal(h.sends.length,0);assert.equal(h.flow.isCurrent(token),false);assert.equal(h.flow.resume(),true);assert.equal(h.flow.getState().phase,'review');assert.equal(h.flow.getState().text,'你好，桃桃。');assert.equal(h.time.pending(),0);
});
test('end is terminal, cancels timers and rejects late recognition and replies',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.finishListening(token,transcript());h.flow.end();assert.equal(h.flow.getState().phase,'closed');assert.equal(h.flow.resume(),false);assert.equal(h.flow.startListening(),false);assert.equal(h.flow.finishListening(token,transcript()),false);h.time.advance(5000);assert.equal(h.sends.length,0);assert.equal(h.time.pending(),0);
});
test('speaking ends only for its active reply token and preserves the visible reply',()=>{
  const h=fixture(),token=h.flow.beginSend('给我建议');assert.equal(h.flow.getState().phase,'thinking');h.flow.completeReply(token,{text:'先检查配置。'});assert.equal(h.flow.getState().phase,'speaking');assert.equal(h.flow.speakingEnded(token-1),false);assert.equal(h.flow.speakingEnded(token),true);assert.equal(h.flow.getState().phase,'idle');assert.equal(h.flow.getState().reply,'先检查配置。');assert.equal(h.flow.completeReply(token,{text:'重复结果'}),false);
});
test('muted replies never enter speaking and unmuting does not replay the old reply',()=>{
  const h=fixture({muted:true}),token=h.flow.beginSend('问题');h.flow.completeReply(token,{text:'只显示文字'});assert.equal(h.flow.getState().phase,'idle');assert.equal(h.flow.getState().muted,true);h.flow.setPreferences({muted:false});assert.equal(h.flow.getState().phase,'idle');const next=h.flow.beginSend('下一个问题');h.flow.completeReply(next,{text:'正在朗读'});h.flow.setPreferences({muted:true});assert.equal(h.flow.getState().phase,'idle');assert.equal(h.flow.getState().reply,'正在朗读');
});
test('short, filler, punctuation-only and quiet recognition is filtered before countdown',()=>{
  const h=fixture({autoSend:true});for(const value of [transcript('好'),transcript('嗯，啊。'),transcript('……'),transcript('你好',0.0079),transcript('你好',NaN),transcript('x'.repeat(16001))]){const token=h.flow.startListening();assert.equal(h.flow.finishListening(token,value),false);assert.equal(h.flow.getState().phase,'idle');assert.equal(h.flow.getState().text,'');h.time.advance(2100);}assert.equal(h.sends.length,0);const valid=h.flow.startListening();assert.equal(h.flow.finishListening(valid,transcript('好的',0.008)),true);
});
test('sustained high level without transcription shows a conservative noise hint but sends nothing',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();for(let n=0;n<=31;n++){h.flow.observeLevel(token,{rms:0.1});h.time.advance(100);}assert.equal(h.flow.getState().noiseWarning,true);assert.equal(h.flow.getState().phase,'listening');assert.equal(h.sends.length,0);h.flow.partial(token,'听清文字');assert.equal(h.flow.getState().noiseWarning,false);
});
test('initial silence never triggers and a pause after observed speech notifies exactly once',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.observeLevel(token,{rms:0});h.time.advance(3000);assert.equal(h.silences.length,0);h.flow.observeLevel(token,{rms:0.03});h.time.advance(1799);assert.equal(h.silences.length,0);h.time.advance(1);assert.deepEqual(h.silences,[token]);assert.equal(h.flow.getState().phase,'transcribing');h.time.advance(5000);h.flow.observeLevel(token,{rms:0});assert.equal(h.silences.length,1);h.flow.finishListening(token,transcript());assert.equal(h.flow.getState().phase,'countdown');
});
test('new sound extends the silence deadline and manual transcription removes that timer',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.observeLevel(token,{rms:0.02});h.time.advance(1500);h.flow.observeLevel(token,{rms:0.02});h.time.advance(1500);assert.equal(h.silences.length,0);assert.equal(h.flow.beginTranscribing(token),true);h.time.advance(2000);assert.equal(h.silences.length,0);assert.equal(h.time.pending(),0);h.flow.finishListening(token,transcript());assert.equal(h.flow.getState().phase,'countdown');
});
test('preferences are bounded and whitelisted; disabling auto-send cancels an active countdown',()=>{
  const h=fixture({autoSend:true}),token=h.flow.startListening();h.flow.finishListening(token,transcript());h.flow.setPreferences({autoSend:false});assert.equal(h.flow.getState().phase,'review');h.time.advance(3000);assert.equal(h.sends.length,0);assert.equal(h.flow.setPreferences({model:'untrusted'}),false);assert.equal(h.flow.setPreferences({silenceMs:-1}),false);assert.equal(h.flow.setPreferences({muted:'false'}),false);assert.equal(h.flow.getState().muted,false);assert.equal(h.flow.setPreferences({silenceMs:2500}),true);assert.equal(h.flow.getState().silenceMs,2500);h.flow.setPreferences({autoSend:true});h.time.advance(3000);assert.equal(h.sends.length,0);
});
test('state snapshots cannot mutate the controller and stale errors cannot overwrite a new round',()=>{
  const h=fixture(),token=h.flow.beginSend('你好');const state=h.flow.getState();state.text='外部修改';assert.equal(h.flow.getState().text,'你好');h.flow.cancel();assert.equal(h.flow.setError(token,'旧错误'),false);const next=h.flow.startListening();assert.equal(h.flow.setError(next,'请检查麦克风权限。'),true);assert.equal(h.flow.getState().phase,'error');assert.equal(h.flow.getState().error,'请检查麦克风权限。');assert.equal(h.time.pending(),0);
});
test('cancellation from a countdown observer prevents the queued auto-send callback',()=>{
  let flow,armed=false;const h=fixture({autoSend:true,onChange:state=>{if(armed&&state.phase==='review')flow.cancel();}});flow=h.flow;const token=flow.startListening();flow.finishListening(token,transcript());armed=true;h.time.advance(2000);assert.equal(h.sends.length,0);assert.equal(flow.isCurrent(token),false);
});
test('turning automatic sending off then on inside the expiry observer revokes the old send authorization without replacing the recording token',()=>{
  let flow,armed=false;const h=fixture({autoSend:true,onChange:state=>{if(armed&&state.phase==='review'){flow.setPreferences({autoSend:false});flow.setPreferences({autoSend:true});}}});flow=h.flow;
  const token=flow.startListening();flow.finishListening(token,transcript());armed=true;h.time.advance(2000);
  assert.equal(h.sends.length,0);assert.equal(flow.isCurrent(token),true);assert.equal(flow.getState().phase,'review');assert.equal(flow.getState().text,'你好，桃桃。');assert.equal(h.time.pending(),0);
  armed=false;const next=flow.startListening();flow.finishListening(next,transcript('新一轮语音'));h.time.advance(2000);assert.deepEqual(h.sends,[['新一轮语音',next]]);
});
test('rejected asynchronous state observers are contained without recursive notifications or unhandled rejection',async()=>{
  const unhandled=[];let notifications=0;const listener=reason=>unhandled.push(reason);process.on('unhandledRejection',listener);
  try{
    const h=fixture({onChange:async()=>{notifications++;throw Error('synthetic private observer failure');}}),token=h.flow.startListening();
    await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(unhandled,[]);assert.equal(notifications,1);assert.equal(h.flow.getState().phase,'listening');assert.equal(h.flow.isCurrent(token),true);
  }finally{process.removeListener('unhandledRejection',listener);}
});
test('streaming replies keep their token and remain speaking until the caller drains playback',()=>{
  const h=fixture(),token=h.flow.beginSend('问题');assert.equal(h.flow.beginReply(token),true);assert.equal(h.flow.getState().phase,'speaking');assert.equal(h.flow.getState().token,token);assert.equal(h.flow.beginReply(token),true);
  assert.equal(h.flow.completeReply(token,{text:'完整答复。'}),true);assert.equal(h.flow.getState().phase,'speaking');assert.equal(h.flow.getState().reply,'完整答复。');assert.equal(h.flow.getState().token,token);assert.equal(h.flow.speakingEnded(token),true);assert.equal(h.flow.getState().phase,'idle');
});
test('streaming reply start rejects cancelled, paused and muted turns without starting playback',()=>{
  const h=fixture(),token=h.flow.beginSend('问题');h.flow.cancel();assert.equal(h.flow.beginReply(token),false);const next=h.flow.beginSend('新问题');h.flow.pause();assert.equal(h.flow.beginReply(next),false);
  const muted=fixture({muted:true}),quiet=muted.flow.beginSend('只读文字');assert.equal(muted.flow.beginReply(quiet),false);assert.equal(muted.flow.getState().phase,'thinking');assert.equal(muted.flow.completeReply(quiet,{text:'只显示文字'}),true);assert.equal(muted.flow.getState().phase,'idle');
});
test('zero send delay sends on the next timer turn without a two-second countdown',()=>{
  const h=fixture({autoSend:true,sendDelayMs:0}),token=h.flow.startListening();h.flow.finishListening(token,transcript());assert.equal(h.sends.length,0);assert.equal(h.flow.getState().countdownUntil,10000);h.time.advance(0);assert.deepEqual(h.sends,[['你好，桃桃。',token]]);assert.equal(h.time.pending(),0);
});
test('synchronous cancellation or preference revocation still blocks a zero-delay automatic send',()=>{
  for(const stop of [flow=>flow.cancel(),flow=>flow.setPreferences({autoSend:false}),flow=>flow.setPreferences({sendDelayMs:2000})]){const h=fixture({autoSend:true,sendDelayMs:0}),token=h.flow.startListening();h.flow.finishListening(token,transcript());stop(h.flow);h.time.advance(0);assert.deepEqual(h.sends,[]);}
});
test('send delay only accepts zero or the existing two seconds and applies to a fresh recording',()=>{
  for(const value of [-1,1,500,'0',null])assert.throws(()=>fixture({sendDelayMs:value}));const h=fixture({autoSend:true});assert.equal(h.flow.setPreferences({sendDelayMs:500}),false);assert.equal(h.flow.setPreferences({sendDelayMs:0}),true);const token=h.flow.startListening();h.flow.finishListening(token,transcript());h.time.advance(0);assert.equal(h.sends.length,1);
});

test('independent preview preserves an empty draft and cancels to idle without creating a chat label',()=>{
  const h=fixture({autoSend:true}),old=h.flow.beginSend('已经发过的问题'),token=h.flow.beginPreview('');assert.equal(h.flow.isCurrent(old),false);assert.ok(token);assert.equal(h.flow.getState().phase,'thinking');assert.equal(h.flow.getState().text,'');h.flow.cancel();assert.equal(h.flow.getState().phase,'idle');assert.equal(h.flow.getState().text,'');h.time.advance(10000);assert.deepEqual(h.sends,[]);assert.deepEqual(h.silences,[]);
});
test('independent preview keeps the real unsent draft and cancellation cannot arm automatic sending',()=>{
  const h=fixture({autoSend:true}),token=h.flow.beginPreview('尚未发送的文字');h.flow.completeReply(token,{text:'平台提供的音频'});h.flow.cancel();assert.equal(h.flow.getState().phase,'review');assert.equal(h.flow.getState().text,'尚未发送的文字');h.time.advance(10000);assert.deepEqual(h.sends,[]);assert.equal(h.time.pending(),0);
});
test('independent preview rejects invalid drafts and never resumes a paused or closed conversation',()=>{
  const h=fixture();for(const invalid of [null,{},'x'.repeat(16001),'a\0b']){const prior=h.flow.getState();assert.equal(h.flow.beginPreview(invalid),false);assert.deepEqual(h.flow.getState(),prior);}h.flow.pause();const paused=h.flow.getState();assert.equal(h.flow.beginPreview(''),false);assert.deepEqual(h.flow.getState(),paused);h.flow.end();const closed=h.flow.getState();assert.equal(h.flow.beginPreview(''),false);assert.deepEqual(h.flow.getState(),closed);
});
