'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createTencentAudio}=require('../src/voice/providers/tencent');
test('8.4 Tencent ASR signs the documented sentence API and sends PCM in memory',async()=>{
  let call;const provider=createTencentAudio({now:()=>1551113065000,fetchImpl:async(url,options)=>{call={url,options};return new Response(JSON.stringify({Response:{Result:'本地识别结果'}}));}});
  const config={vendor:'tencent',auth:{mode:'tencent-secret',secretId:'fixture-id',secretKey:'fixture-secret'}};
  const job=await provider.openRecognition({config});await job.pushAudio(new Uint8Array(3200));assert.equal((await job.finish()).text,'本地识别结果');
  const body=JSON.parse(call.options.body);assert.equal(call.url,'https://asr.tencentcloudapi.com/');assert.equal(body.SourceType,1);assert.equal(body.VoiceFormat,'pcm');assert.equal(body.DataLen,3200);assert.equal(Buffer.from(body.Data,'base64').length,3200);
  assert.equal(call.options.headers['x-tc-action'],'SentenceRecognition');assert.equal(call.options.headers['x-tc-version'],'2019-06-14');assert.match(call.options.headers.authorization,/^TC3-HMAC-SHA256 Credential=fixture-id\/2019-02-25\/asr\/tc3_request/);assert.equal(call.options.redirect,'error');
  assert.match(call.options.headers.authorization,/Signature=d7d028e3fc31313d6da557f7abc839773fc16e41eb21a3bd935f07088c2e59dd$/);
});
test('8.4 Tencent rejects errors without forwarding upstream text or credentials',async()=>{
  const provider=createTencentAudio({fetchImpl:async()=>new Response(JSON.stringify({Response:{Error:{Message:'fixture-secret'}}}))});
  const job=await provider.openRecognition({config:{vendor:'tencent',auth:{mode:'tencent-secret',secretId:'fixture-id',secretKey:'fixture-secret'}}});await job.pushAudio(new Uint8Array(3200));await assert.rejects(job.finish(),e=>!/fixture-secret/.test(e.message));
});
test('8.4 Tencent aborts a stalled request and bounds upstream replies',async()=>{
  const config={vendor:'tencent',auth:{mode:'tencent-secret',secretId:'fixture-id',secretKey:'fixture-secret'}};
  const stalled=createTencentAudio({timeoutMs:20,fetchImpl:()=>new Promise(()=>{})});
  const pending=await stalled.openRecognition({config});await pending.pushAudio(new Uint8Array(3200));await assert.rejects(pending.finish(),{code:'VOICE_PROVIDER_ERROR'});
  const oversize=createTencentAudio({fetchImpl:async()=>new Response(new Uint8Array(128*1024+1))});
  const job=await oversize.openRecognition({config});await job.pushAudio(new Uint8Array(3200));await assert.rejects(job.finish(),{code:'VOICE_PROVIDER_ERROR'});
});
test('8.4 Tencent secret fields join the central redaction list',()=>{
  const {collectSecrets}=require('../src/voice/controller');
  const values=collectSecrets({voiceServices:{services:[{auth:{secretId:'fixture-id',secretKey:'fixture-secret',apiSecret:'fixture-api-secret'}}]}});
  assert.deepEqual(new Set(values),new Set(['fixture-id','fixture-secret','fixture-api-secret']));
});
