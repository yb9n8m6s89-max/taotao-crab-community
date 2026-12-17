'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createPhoneSpeech}=require('../remote/web/voice-speech');
function harness(){
  const recognizers=[],spoken=[],states=[],texts=[],finals=[],notices=[];
  class Recognition{constructor(){recognizers.push(this);}start(){}abort(){this.onend?.();}stop(){this.onend?.();}}
  class Utterance{constructor(text){this.text=text;}}
  const synth={getVoices:()=>[{name:'Tingting',lang:'zh-CN',voiceURI:'zh-1'},{name:'English',lang:'en-US',voiceURI:'en-1'}],speak:u=>spoken.push(u),cancel(){},addEventListener(){},removeEventListener(){}};
  const prefs={voiceURI:'zh-1',rate:1,volume:.8};const ui=createPhoneSpeech({Recognition,synth,Utterance,onState:v=>states.push(v),onText:v=>texts.push(v),onFinal:v=>finals.push(v),onNotice:v=>notices.push(v),getPreferences:()=>prefs});
  const result=(text,final=false)=>Object.assign([{transcript:text}],{isFinal:final});
  return {ui,recognizers,spoken,states,texts,finals,notices,result,prefs};
}
test('phone speech does not listen until clicked and accumulates final plus current segments',()=>{
  const h=harness();assert.equal(h.recognizers.length,0);h.ui.listen({prefix:'草稿。'});const r=h.recognizers[0];
  r.onresult({results:[h.result('第一句。',true),h.result('第二句') ]});r.onresult({results:[h.result('第一句。',true),h.result('第二句话。',true)]});
  h.ui.finish();assert.equal(h.finals.at(-1),'草稿。第一句。第二句话。');h.ui.dispose();
});
test('stop and dispose invalidate late recognition events without sending text',()=>{
  const h=harness();h.ui.listen();const r=h.recognizers[0];h.ui.cancel();r.onresult?.({results:[h.result('迟到内容',true)]});assert.equal(h.texts.length,0);assert.equal(h.finals.length,0);h.ui.dispose();
});
test('phone speech filters code and paths, selects actual Chinese voice, advances on playback boundaries',()=>{
  const h=harness();h.ui.speak('建议先备份。\n```sh\nrm file\n```\n/secret/key.pem\n再检查。');assert.equal(h.spoken.length,1);assert.equal(h.spoken[0].text,'建议先备份。');assert.equal(h.spoken[0].voice.voiceURI,'zh-1');h.spoken[0].onstart();h.spoken[0].onboundary({charIndex:2});h.spoken[0].onend();assert.equal(h.spoken[1].text,'再检查。');h.ui.dispose();
});
test('starting recognition cancels speech and old speech cannot resume later sentences',()=>{
  const h=harness();h.ui.speak('第一句。第二句。');const old=h.spoken[0];h.ui.listen();old.onend?.();assert.equal(h.spoken.length,1);assert.equal(h.recognizers.length,1);h.ui.dispose();
});
test('muted preference never starts browser synthesis and browser failure is truthful',()=>{
  const h=harness();h.ui.speak('不用读',{muted:true});assert.equal(h.spoken.length,0);h.ui.listen();h.recognizers[0].onerror({error:'not-allowed'});assert.match(h.notices.at(-1),/权限/);assert.equal(h.finals.length,0);h.ui.dispose();
});
test('Chinese voices come from browser and no noise-only transcript is emitted',()=>{
  const h=harness();assert.equal(h.ui.voices().length,1);h.ui.listen();h.recognizers[0].onresult({results:[h.result('嗯啊',true)]});h.ui.finish();assert.equal(h.finals.length,0);h.ui.dispose();
});
test('turning off automatic send invalidates an already scheduled pause completion',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const h=harness();h.prefs.autoSend=true;h.prefs.pauseMs=1000;h.ui.listen();h.recognizers[0].onresult({results:[h.result('不要发送',true)]});h.prefs.autoSend=false;t.mock.timers.tick(1000);assert.equal(h.finals.length,0);h.ui.dispose();
});
test('speech completion waits for the final utterance and cancellation settles the old promise',async()=>{
  const h=harness();let done=false;const pending=Promise.resolve(h.ui.speak('第一句。第二句。')).then(()=>done=true);await Promise.resolve();assert.equal(done,false);
  h.spoken[0].onend();await Promise.resolve();assert.equal(done,false);h.spoken[1].onend();await pending;assert.equal(done,true);
  const cancelled=h.ui.speak('不要续播。下一句。');const old=h.spoken.at(-1);h.ui.cancel();await cancelled;old.onend();assert.equal(h.spoken.at(-1),old);h.ui.dispose();
});
test('speech failure settles with a controlled unsuccessful result without hanging a continuous turn',async()=>{
  const h=harness(),pending=h.ui.speak('这句播放失败。');h.spoken[0].onerror();const result=await pending;assert.equal(result?.completed,false);assert.match(h.notices.at(-1),/朗读失败/);h.ui.dispose();
});
test('a browser without synthesis reports unavailable distinctly so continuous text conversation can continue',async()=>{
  const notices=[],ui=createPhoneSpeech({synth:null,Utterance:null,onNotice:value=>notices.push(value)});const result=await ui.speak('回复仍然显示。');assert.equal(result.unavailable,true);assert.equal(result.completed,false);assert.match(notices[0],/不支持朗读/);ui.dispose();
});
test('fast response cancels an unstarted utterance after two seconds and ignores its late events',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const h=harness();h.prefs.fastResponse=true;let settled=false;const pending=h.ui.speak('迟来的声音。').then(result=>(settled=true,result)),old=h.spoken[0];t.mock.timers.tick(1999);await Promise.resolve();assert.equal(settled,false);t.mock.timers.tick(1);await Promise.resolve();assert.equal(settled,true);assert.equal((await pending).firstAudioTimeout,true);old.onstart();old.onend();assert.equal(h.states.some(s=>s.phase==='speaking'),false);h.ui.dispose();
});
test('actual speech start removes the two-second timer and disabling fast response preserves normal waiting',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const h=harness();h.prefs.fastResponse=true;let settled=false;const pending=h.ui.speak('已经开始。').then(result=>(settled=true,result));h.spoken[0].onstart();t.mock.timers.tick(10000);await Promise.resolve();assert.equal(settled,false);h.spoken[0].onend();assert.equal((await pending).completed,true);
  h.prefs.fastResponse=false;settled=false;const waiting=h.ui.speak('继续等声音。').then(result=>(settled=true,result));t.mock.timers.tick(10000);await Promise.resolve();assert.equal(settled,false);h.ui.cancel();await waiting;h.ui.dispose();
});
test('a later utterance startup timeout returns only unspoken text for the computer fallback',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const h=harness();h.prefs.fastResponse=true;let result;const pending=h.ui.speak('已经说过。没有开始。').then(value=>result=value);h.spoken[0].onstart();h.spoken[0].onend();t.mock.timers.tick(2000);await Promise.resolve();assert.equal(result?.remainingText,'没有开始。');assert.equal(result.started,true);await pending;h.ui.dispose();
});
test('a real word boundary also proves playback began when a browser omits onstart',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});const h=harness();h.prefs.fastResponse=true;let settled=false;const pending=h.ui.speak('已经听到了。').then(result=>(settled=true,result));h.spoken[0].onboundary({charIndex:1});t.mock.timers.tick(2000);await Promise.resolve();assert.equal(settled,false);h.spoken[0].onend();assert.equal((await pending).completed,true);h.ui.dispose();
});
test('13B unavailable recognition reports a recoverable failure but permission denial never does',()=>{
  let instance;const failures=[];class Recognition{constructor(){instance=this;}start(){}abort(){}}
  const ui=createPhoneSpeech({Recognition,onRecognitionFailure:value=>failures.push(value)});ui.listen({prefix:'草稿'});instance.onerror({error:'network'});assert.equal(failures[0].reason,'unavailable');assert.equal(failures[0].prefix,'草稿');
  ui.listen();instance.onerror({error:'not-allowed'});assert.equal(failures.length,1);ui.dispose();
});
