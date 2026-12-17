'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createMiniMaxAudio}=require('../src/voice/providers/minimax');
test('8.4 MiniMax TTS uses the documented host, fields and hex audio',async()=>{
  let call;const p=createMiniMaxAudio({fetchImpl:async(url,options)=>{call={url,options};return new Response(JSON.stringify({base_resp:{status_code:0},data:{audio:'49443301',status:2}}));}});
  const config={vendor:'minimax',region:'cn',auth:{mode:'api-key',apiKey:'fixture-credential'},ttsModel:'speech-2.8-hd',ttsVoice:'male-qn-qingse'};let audio=[];
  await p.synthesize({config,text:'你好',voice:{id:config.ttsVoice},rate:1,onAudio:async bytes=>audio.push(...bytes)});
  assert.equal(call.url,'https://api.minimax.cn/v1/t2a_v2');assert.deepEqual(audio,[73,68,51,1]);assert.equal(call.options.redirect,'error');
  const body=JSON.parse(call.options.body);assert.equal(body.model,'speech-2.8-hd');assert.equal(body.voice_setting.voice_id,'male-qn-qingse');assert.equal(body.audio_setting.format,'mp3');assert.equal(body.stream,false);
});
test('8.4 MiniMax rejects provider errors and malformed hex without leaking the key',async()=>{
  const p=createMiniMaxAudio({fetchImpl:async()=>new Response(JSON.stringify({base_resp:{status_code:1,status_msg:'fixture-credential'},data:{audio:'bad'}}))});
  const config={vendor:'minimax',region:'intl',auth:{mode:'api-key',apiKey:'fixture-credential'},ttsModel:'model',ttsVoice:'voice'};
  await assert.rejects(p.synthesize({config,text:'你好',voice:{id:'voice'},onAudio:async()=>{}}),e=>!e.message.includes('fixture-credential'));
});
