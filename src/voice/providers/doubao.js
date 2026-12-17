'use strict';
const {randomUUID}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
const {createPreviewDownloader}=require('../preview-download');

// Official binary layouts and lifecycle: docs/voice/doubao-sources.md §§3–5.
// https://docs.volcengine.com/docs/DoubaoVoice/bidirectional-streaming-text-to-speech-websocket?lang=zh
const HOST='https://openspeech.bytedance.com',MODEL='seed-tts-2.0-standard',ASR_RESOURCE='volc.seedasr.sauc.duration';
const MiB=1024*1024,FRAME_LIMIT=MiB,QUEUE_LIMIT=MiB,CHUNK_LIMIT=64*1024;
const messages={
  VOICE_PROVIDER_CONFIG:'豆包语音设置无效，请检查服务配置',VOICE_PROVIDER_ARGUMENT:'豆包语音请求无效',
  VOICE_PROVIDER_FAILED:'豆包语音服务暂时不可用，请稍后重试',VOICE_PROVIDER_PROTOCOL:'豆包语音返回格式异常',
  VOICE_AUDIO_LIMIT:'语音数据超出安全限制',VOICE_CANCELLED:'已取消本轮语音',VOICE_TIMEOUT:'豆包语音请求超时',
  VOICE_ACTIVATION_REQUIRED:'此音色尚未确认激活费用，请先在设置中确认',
  VOICE_DELETE_UNSUPPORTED:'豆包暂未提供已核实的音色删除接口，请到官方控制台管理',
  VOICE_PREVIEW_UNAVAILABLE:'此音色暂未提供可用的训练试听，请刷新状态后重试'
};
const failure=code=>Object.assign(new Error(messages[code]),{code});
const isRecord=x=>!!x&&typeof x==='object'&&!Array.isArray(x);
const check=(condition,code='VOICE_PROVIDER_PROTOCOL')=>{if(!condition)throw failure(code);};
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return{promise,resolve,reject};};
const knownError=e=>Object.hasOwn(messages,e?.code)&&e.message===messages[e.code]?e:failure('VOICE_PROVIDER_FAILED');
const integer=(n,max)=>Number.isSafeInteger(n)&&n>=0&&n<=max;
const secret=x=>typeof x==='string'&&x.length>0&&x.length<=16384&&!/[\x00-\x20\x7f]/.test(x);
function activeWaiters(){
  const pending=new Set();let stopped=null;
  return{
    wait(promise){return new Promise((resolve,reject)=>{const cancel=reject;if(stopped){Promise.resolve(promise).catch(()=>{});reject(stopped);return;}pending.add(cancel);Promise.resolve(promise).then(value=>{pending.delete(cancel);resolve(value);},error=>{pending.delete(cancel);reject(error);});});},
    stop(error){if(stopped)return;stopped=error;for(const cancel of pending)cancel(error);pending.clear();}
  };
}

// Verified 2.0 Chinese catalog, not an account-wide cloned-voice listing.
// https://docs.volcengine.com/docs/DoubaoVoice/Tonelist-1?lang=zh
const VOICES=Object.freeze([
  {id:'zh_female_vv_uranus_bigtts',name:'Vivi 2.0',gender:'female'},
  {id:'zh_male_m191_uranus_bigtts',name:'云舟 2.0',gender:'male'}
].map(v=>Object.freeze({...v,locale:'zh-CN',engine:'doubao',kind:'system',targetModel:MODEL})));

function validateConfig(config){
  check(isRecord(config)&&config.vendor==='doubao'&&config.asrResourceId===ASR_RESOURCE&&config.ttsModel===MODEL,'VOICE_PROVIDER_CONFIG');
  check(!['baseUrl','url','headers','endpoint'].some(k=>Object.hasOwn(config,k)),'VOICE_PROVIDER_CONFIG');
  const auth=config.auth;check(isRecord(auth),'VOICE_PROVIDER_CONFIG');
  if(auth.mode==='api-key')check(secret(auth.apiKey)&&!Object.hasOwn(auth,'accessToken')&&!Object.hasOwn(auth,'appId'),'VOICE_PROVIDER_CONFIG');
  else check(auth.mode==='app-token'&&secret(auth.appId)&&secret(auth.accessToken)&&!Object.hasOwn(auth,'apiKey'),'VOICE_PROVIDER_CONFIG');
  return {...config,auth:{...auth}};
}
function authHeaders(config,kind){
  const a=config.auth;return a.mode==='api-key'?{'X-Api-Key':a.apiKey}:{[kind==='tts'?'X-Api-App-Id':'X-Api-App-Key']:a.appId,'X-Api-Access-Key':a.accessToken};
}
function cleanText(text,config,partial=false){
  check(typeof text==='string'&&text.length<=16000);
  const secrets=Object.values(config.auth).filter(x=>typeof x==='string'&&x!==config.auth.mode).sort((a,b)=>b.length-a.length);
  for(const value of secrets){text=text.split(value).join('[已隐藏]');if(partial)for(let n=Math.min(value.length-1,text.length);n>0;n--)if(text.endsWith(value.slice(0,n))){text=text.slice(0,-n);break;}}
  return text;
}
function u32(value){const b=Buffer.alloc(4);b.writeUInt32BE(value);return b;}
function asrFrame(type,sequence,payload,final=false){const s=Buffer.alloc(4);s.writeInt32BE(final?-sequence:sequence);return Buffer.concat([Buffer.from([0x11,(type<<4)|(final?3:1),type===1?0x10:0,0]),s,u32(payload.length),payload]);}
function ttsFrame(event,id,body={}){const json=Buffer.from(JSON.stringify(body)),parts=[Buffer.from([0x11,0x14,0x10,0]),u32(event)];if(id!==null){const b=Buffer.from(id);parts.push(u32(b.length),b);}return Buffer.concat([...parts,u32(json.length),json]);}
function decode(buffer,kind){
  check(Buffer.isBuffer(buffer)&&buffer.length>=8&&buffer.length<=FRAME_LIMIT);
  check(buffer[0]===0x11&&buffer[3]===0);const type=buffer[1]>>4,flags=buffer[1]&15,serialization=buffer[2]>>4,compression=buffer[2]&15;
  check(compression<=1&&serialization<=1);let offset=4,sequence=null,event=null,id=null;
  const takeInt=signed=>{check(offset+4<=buffer.length);const n=signed?buffer.readInt32BE(offset):buffer.readUInt32BE(offset);offset+=4;return n;};
  const takeId=()=>{const n=takeInt(false);check(n>0&&n<=128&&offset+n<=buffer.length);const s=new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(offset,offset+n));offset+=n;return s;};
  if(kind==='asr'){
    check([9,15].includes(type)&&flags<=7);if(flags&1)sequence=takeInt(true);if(flags&4)event=takeInt(true);
    if(sequence!==null)check((flags&2)?sequence<0:sequence>0);
  }else{
    check([9,11,15].includes(type));check(type===15?flags===0:flags===4);
    if(type!==15){event=takeInt(true);id=takeId();}
  }
  if(type===15){takeInt(false);const length=takeInt(false);check(offset+length===buffer.length);throw failure('VOICE_PROVIDER_FAILED');}
  const length=takeInt(false);check(offset+length===buffer.length);let payload=buffer.subarray(offset);
  if(compression)payload=gunzipSync(payload,{maxOutputLength:FRAME_LIMIT});
  check(payload.length<=FRAME_LIMIT);
  // Official V3 audio-only examples also use JSON's nibble; message type owns raw audio.
  if(type===11){check(event===352);return{type,event,id,payload};}
  check(serialization===1);const json=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(payload));check(isRecord(json));
  return{type,event,id,json,final:!!(flags&2),sequence};
}

function createDoubaoAudio({WebSocketImpl,fetchImpl=globalThis.fetch,previewDownload=createPreviewDownloader(),connectTimeoutMs=10000,idleTimeoutMs=30000,maxDurationMs=300000,maxAudioBytes=10*MiB,maxOutputBytes=8*MiB}={}){
  check(typeof previewDownload==='function','VOICE_PROVIDER_ARGUMENT');
  for(const [value,limit]of [[connectTimeoutMs,60000],[idleTimeoutMs,120000],[maxDurationMs,300000],[maxAudioBytes,10*MiB],[maxOutputBytes,8*MiB]])check(Number.isInteger(value)&&value>0&&value<=limit,'VOICE_PROVIDER_ARGUMENT');
  function channel({url,headers,signal,onFrame,onCancel}){
    const ready=deferred(),done=deferred(),waiters=activeWaiters();let ws,closed=false,error=null,rxBytes=0,rxCount=0,txBytes=0,txCount=0,rx=Promise.resolve(),tx=Promise.resolve(),connectTimer,idleTimer,durationTimer;
    const ensure=()=>{if(closed)throw error||failure('VOICE_CANCELLED');};
    const race=promise=>waiters.wait(promise);
    const cleanup=()=>{clearTimeout(connectTimer);clearTimeout(idleTimer);clearTimeout(durationTimer);signal?.removeEventListener('abort',abort);if(ws){ws.off('open',opened);ws.off('message',message);ws.off('unexpected-response',unexpected);}};
    const removeTerminal=()=>{ws?.off('error',socketError);ws?.off('close',socketClosed);};
    function end(err,value){
      if(closed)return;closed=true;error=err||null;cleanup();
      if(err){try{onCancel?.(ws);}catch{}ready.reject(err);done.reject(err);}else done.resolve(value);waiters.stop(err||failure('VOICE_CANCELLED'));
      try{ws?.terminate();}catch{removeTerminal();}if(ws?.readyState===3)removeTerminal();
    }
    const fail=code=>end(failure(code));
    function abort(){fail('VOICE_CANCELLED');}
    function touch(){clearTimeout(idleTimer);idleTimer=setTimeout(()=>fail('VOICE_TIMEOUT'),idleTimeoutMs);}
    function opened(){if(closed)return;clearTimeout(connectTimer);touch();ready.resolve();}
    function socketError(){fail('VOICE_PROVIDER_FAILED');}
    function socketClosed(){
      // A final frame may already be queued behind the consumer's playback ACK.
      if(!closed&&rxCount)rx.finally(()=>{if(!closed)fail('VOICE_PROVIDER_FAILED');removeTerminal();});
      else{if(!closed)fail('VOICE_PROVIDER_FAILED');removeTerminal();}
    }
    function unexpected(_request,response){response?.destroy?.();fail('VOICE_PROVIDER_FAILED');}
    function message(data,binary){
      if(closed)return;
      if(binary!==true||!(data instanceof Uint8Array)||data.byteLength>FRAME_LIMIT){fail('VOICE_PROVIDER_PROTOCOL');return;}
      if(rxBytes+data.byteLength>QUEUE_LIMIT||rxCount>=64){fail('VOICE_AUDIO_LIMIT');return;}
      const bytes=Buffer.from(data.buffer,data.byteOffset,data.byteLength);rxBytes+=bytes.length;rxCount++;touch();
      rx=rx.then(async()=>{ensure();await race(Promise.resolve().then(()=>onFrame(bytes)));}).catch(e=>end(knownError(e))).finally(()=>{rxBytes-=bytes.length;rxCount--;});
    }
    function send(bytes){
      try{ensure();check(txBytes+bytes.length<=256*1024&&txCount<64&&(ws?.bufferedAmount||0)<=256*1024,'VOICE_AUDIO_LIMIT');}catch(e){return Promise.reject(e);}
      txBytes+=bytes.length;txCount++;
      const result=tx.then(async()=>{ensure();await race(new Promise((resolve,reject)=>{try{ws.send(bytes,e=>e?reject(failure('VOICE_PROVIDER_FAILED')):resolve());}catch{reject(failure('VOICE_PROVIDER_FAILED'));}}));ensure();touch();});
      tx=result.catch(e=>end(knownError(e))).finally(()=>{txBytes-=bytes.length;txCount--;});return result;
    }
    const bestEffort=bytes=>{if(!closed&&ws?.readyState===1)try{ws.send(bytes,()=>{});}catch{}};
    if(signal?.aborted){abort();return{ready:ready.promise,done:done.promise,send,fail,complete:value=>end(null,value),cancel:abort,ensure,race,bestEffort};}
    try{const Impl=WebSocketImpl||require('ws');ws=new Impl(url,{headers,maxPayload:FRAME_LIMIT,perMessageDeflate:false,followRedirects:false,handshakeTimeout:connectTimeoutMs});
      ws.on('open',opened);ws.on('message',message);ws.on('error',socketError);ws.on('close',socketClosed);ws.on('unexpected-response',unexpected);
      signal?.addEventListener('abort',abort,{once:true});connectTimer=setTimeout(()=>fail('VOICE_TIMEOUT'),connectTimeoutMs);durationTimer=setTimeout(()=>fail('VOICE_TIMEOUT'),maxDurationMs);
      if(signal?.aborted)abort();
    }catch{fail('VOICE_PROVIDER_FAILED');}
    return{ready:ready.promise,done:done.promise,send,fail,complete:value=>end(null,value),cancel:abort,ensure,race,bestEffort};
  }

  async function openRecognition({config:rawConfig,signal,onText=()=>{}}={}){
    const config=validateConfig(rawConfig);check(typeof onText==='function','VOICE_PROVIDER_ARGUMENT');if(signal?.aborted)throw failure('VOICE_CANCELLED');
    let text='',sequence=1,total=0,finishing=false,finishPromise,session;
    session=channel({url:'wss://openspeech.bytedance.com/api/v3/sauc/bigmodel_async',headers:{...authHeaders(config,'asr'),'X-Api-Resource-Id':ASR_RESOURCE,'X-Api-Request-Id':randomUUID()},signal,
      onFrame:async bytes=>{
        let frame;try{frame=decode(bytes,'asr');}catch(e){throw Object.hasOwn(messages,e?.code)?e:failure('VOICE_PROVIDER_PROTOCOL');}
        const result=frame.json.result;check(isRecord(result)&&typeof result.text==='string');if(frame.final)check(finishing);
        text=cleanText(result.text,config,!frame.final);await session.race(Promise.resolve().then(()=>onText({text,final:frame.final})));session.ensure();
        if(frame.final){const answer={text};if(frame.json.audio_info?.duration!==undefined){check(Number.isFinite(frame.json.audio_info.duration)&&frame.json.audio_info.duration>=0&&frame.json.audio_info.duration<=maxDurationMs);answer.usage={audioMs:frame.json.audio_info.duration};}session.complete(answer);}
      }});
    await session.ready;
    await session.send(asrFrame(1,sequence++,Buffer.from(JSON.stringify({audio:{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1},request:{model_name:'bigmodel',enable_nonstream:true,enable_itn:true,enable_punc:true,show_utterances:true,result_type:'full',end_window_size:800}}))));
    return{
      async pushAudio(bytes){session.ensure();check(!finishing,'VOICE_PROVIDER_ARGUMENT');check(bytes instanceof Uint8Array&&bytes.byteLength>0&&bytes.byteLength<=CHUNK_LIMIT&&bytes.byteLength%2===0&&total+bytes.byteLength<=Math.min(maxAudioBytes,maxDurationMs*32),'VOICE_AUDIO_LIMIT');total+=bytes.byteLength;await session.send(asrFrame(2,sequence++,Buffer.from(bytes)));},
      finish(){if(!finishPromise){finishing=true;finishPromise=session.send(asrFrame(2,sequence++,Buffer.alloc(0),true)).then(()=>session.done);finishPromise.catch(()=>{});}return finishPromise;},
      async cancel(){session.cancel();}
    };
  }

  function validateVoice(voice){
    check(isRecord(voice)&&['system','clone'].includes(voice.kind)&&(!voice.targetModel||voice.targetModel===MODEL),'VOICE_PROVIDER_ARGUMENT');
    if(voice.kind==='system')check(VOICES.some(v=>v.id===voice.id),'VOICE_PROVIDER_ARGUMENT');
    else{cloneIdentity(voice.id,voice.billingMode);if(voice.billingMode==='postpay')check(voice.activated===true||voice.activationConfirmed===true,'VOICE_ACTIVATION_REQUIRED');}
  }
  async function synthesize({config:rawConfig,text,voice,rate=1,volume=1,signal,onAudio=()=>{},onSubtitle=()=>{}}={}){
    const config=validateConfig(rawConfig);validateVoice(voice);
    check(typeof text==='string'&&text.trim().length>0&&[...text].length<=600&&typeof onAudio==='function'&&typeof onSubtitle==='function'&&Number.isFinite(rate)&&rate>=0.5&&rate<=2&&Number.isFinite(volume)&&volume>0&&volume<=1,'VOICE_PROVIDER_ARGUMENT');
    if(signal?.aborted)throw failure('VOICE_CANCELLED');
    const id=randomUUID(),output=Buffer.alloc(maxOutputBytes),subtitleWords=[];let state='connection',connectionId=null,total=0,session,subtitleText='',subtitleEmitted=0;
    async function subtitles(words=[],final=false){
      check(Array.isArray(words)&&subtitleWords.length+words.length<=600);
      for(const w of words){check(isRecord(w)&&typeof w.word==='string'&&w.word.length<=16000&&Number.isFinite(w.startTime)&&Number.isFinite(w.endTime)&&w.startTime>=0&&w.endTime>=w.startTime&&w.endTime<=maxDurationMs/1000);const start=subtitleText.length;subtitleText+=w.word;check(subtitleText.length<=16000);subtitleWords.push({word:w.word,startTime:w.startTime,endTime:w.endTime,start,end:subtitleText.length});}
      let cutoff=subtitleText.length;const hidden=[];
      for(const key of Object.values(config.auth).filter(v=>typeof v==='string'&&v!==config.auth.mode)){
        for(let at=subtitleText.indexOf(key);at>=0;at=subtitleText.indexOf(key,at+key.length))hidden.push([at,at+key.length]);
        for(let n=Math.min(key.length-1,subtitleText.length);n>0;n--)if(subtitleText.endsWith(key.slice(0,n))){if(final)hidden.push([subtitleText.length-n,subtitleText.length]);else cutoff=Math.min(cutoff,subtitleText.length-n);break;}
      }
      const safe=[];while(subtitleEmitted<subtitleWords.length&&subtitleWords[subtitleEmitted].end<=cutoff){const w=subtitleWords[subtitleEmitted++];safe.push({word:hidden.some(([a,b])=>w.start<b&&w.end>a)?'[已隐藏]':w.word,startTime:w.startTime,endTime:w.endTime});}
      if(safe.length){await session.race(Promise.resolve().then(()=>onSubtitle({words:safe})));session.ensure();}
    }
    // Playback gain owns volume; the vendor's 0.5–2 range cannot represent 0–1 preferences.
    const params={speaker:voice.id,audio_params:{format:'mp3',sample_rate:24000,bit_rate:64000,speech_rate:Math.round((rate-1)*100),loudness_rate:0,enable_subtitle:true}};
    if(voice.kind==='clone')params.model=MODEL;
    session=channel({url:'wss://openspeech.bytedance.com/api/v3/tts/bidirection',headers:{...authHeaders(config,'tts'),'X-Api-Resource-Id':voice.kind==='clone'?'seed-icl-2.0':'seed-tts-2.0','X-Api-Connect-Id':randomUUID(),'X-Control-Require-Usage-Tokens-Return':'*'},signal,
      onCancel:ws=>{if(ws?.readyState===1&&['session','audio'].includes(state))ws.send(ttsFrame(101,id),()=>{});},
      onFrame:async bytes=>{
        let f;try{f=decode(bytes,'tts');}catch(e){throw Object.hasOwn(messages,e?.code)?e:failure('VOICE_PROVIDER_PROTOCOL');}
        if(f.json?.status_code!==undefined)check(f.json.status_code===20000000,'VOICE_PROVIDER_FAILED');
        if([50,51,52].includes(f.event)){if(connectionId)check(f.id===connectionId);else connectionId=f.id;}
        else check(f.id===id);
        if([51,151,153].includes(f.event))throw failure('VOICE_PROVIDER_FAILED');
        if(f.event===50){check(state==='connection');state='session';await session.send(ttsFrame(100,id,{event:100,req_params:params}));return;}
        if(f.event===150){check(state==='session');state='audio';await session.send(ttsFrame(200,id,{event:200,req_params:{...params,text}}));await session.send(ttsFrame(102,id));return;}
        check(state==='audio');
        if(f.event===352){check(f.payload.length>0);check(total+f.payload.length<=maxOutputBytes,'VOICE_AUDIO_LIMIT');f.payload.copy(output,total);total+=f.payload.length;await session.race(Promise.resolve().then(()=>onAudio(Uint8Array.from(f.payload))));session.ensure();return;}
        if(f.event===364){await subtitles(f.json.words??f.json.sentence?.words);return;}
        if([350,351].includes(f.event))return;
        check(f.event===152&&total>0);await subtitles([],true);const result={bytes:Uint8Array.from(output.subarray(0,total)),mime:'audio/mpeg',engine:'doubao',voice:voice.id};
        if(f.json.usage?.text_words!==undefined){check(integer(f.json.usage.text_words,1000000));result.usage={textWords:f.json.usage.text_words};}
        state='finished';session.bestEffort(ttsFrame(2,null));session.complete(result);
      }});
    try{await session.ready;await session.send(ttsFrame(1,null));return await session.done;}finally{output.fill(0);subtitleWords.length=0;subtitleText='';}
  }

  // V3 clone HTTP: https://docs.volcengine.com/docs/DoubaoVoice/tone-training-http?lang=zh
  function cloneIdentity(id,billingMode){
    check(typeof id==='string','VOICE_PROVIDER_ARGUMENT');
    if(billingMode==='prepay')check(/^S_[A-Za-z0-9_-]{1,128}$/.test(id),'VOICE_PROVIDER_ARGUMENT');
    else{
      check(billingMode==='postpay'&&/^[A-Za-z][A-Za-z0-9_-]{6,254}[A-Za-z0-9]$/.test(id),'VOICE_PROVIDER_ARGUMENT');
      check(!/^(?:S_|ICL_|MIX_|DiT_|BV|(?:wvae|moon|mercury|venus|earth|mars|jupiter|saturn|uranus|neptune|pluto|umm)_)/i.test(id)&&!/^[a-z]{2}_/.test(id)&&!/_(?:bigtts|bigtts_cc|tob|cs_tob|streaming)$/i.test(id),'VOICE_PROVIDER_ARGUMENT');
    }
    return billingMode==='postpay'?{speaker_id:'custom_speaker_id',custom_speaker_id:id}:{speaker_id:id};
  }
  function validateWav(audio){
    check(audio instanceof Uint8Array&&audio.byteLength>=44&&audio.byteLength<=maxAudioBytes,'VOICE_AUDIO_LIMIT');
    const b=Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength);check(b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WAVE'&&b.readUInt32LE(4)===b.length-8,'VOICE_PROVIDER_ARGUMENT');
    let pos=12,rate=0,dataLength=0;
    while(pos<b.length){check(pos+8<=b.length,'VOICE_PROVIDER_ARGUMENT');const type=b.toString('ascii',pos,pos+4),size=b.readUInt32LE(pos+4);pos+=8;check(pos+size<=b.length,'VOICE_PROVIDER_ARGUMENT');
      if(type==='fmt '){check(!rate&&size>=16&&b.readUInt16LE(pos)===1&&b.readUInt16LE(pos+2)===1&&b.readUInt16LE(pos+14)===16,'VOICE_PROVIDER_ARGUMENT');rate=b.readUInt32LE(pos+4);check(rate>=8000&&rate<=48000&&b.readUInt32LE(pos+8)===rate*2&&b.readUInt16LE(pos+12)===2,'VOICE_PROVIDER_ARGUMENT');}
      if(type==='data'){check(!dataLength&&size>0&&size%2===0,'VOICE_PROVIDER_ARGUMENT');dataLength=size;}pos+=size+(size%2);
    }
    check(pos===b.length&&rate>0&&dataLength>0&&dataLength/(rate*2)<=60,'VOICE_PROVIDER_ARGUMENT');return b;
  }
  function cloneResult(body,id,billingMode){
    check(isRecord(body)&&body.speaker_id===id&&integer(body.status,4)&&(body.code===undefined||body.code===0));
    const result={id,status:['not-found','training','ready','failed','active'][body.status],targetModel:MODEL,billingMode,activated:body.status===4,billingStatus:billingMode==='prepay'?'prepaid':body.status===4?'active':'unactivated'};
    if(body.available_training_times!==undefined){check(integer(body.available_training_times,1000000));result.availableTrainingTimes=body.available_training_times;}
    if(body.create_time!==undefined){check(integer(body.create_time,8640000000000000));result.createdAt=body.create_time;}
    return result;
  }
  async function post(config,path,body,signal){
    if(signal?.aborted)throw failure('VOICE_CANCELLED');const aborter=new AbortController(),waiters=activeWaiters();let reader;
    const stop=()=>{aborter.abort();waiters.stop(failure('VOICE_CANCELLED'));};signal?.addEventListener('abort',stop,{once:true});
    const timer=setTimeout(()=>{aborter.abort();waiters.stop(failure('VOICE_TIMEOUT'));},connectTimeoutMs);
    const wait=p=>waiters.wait(p);
    try{
      const response=await wait(Promise.resolve().then(()=>fetchImpl(HOST+path,{method:'POST',redirect:'error',headers:{...authHeaders(config,'clone'),'Content-Type':'application/json','X-Api-Request-Id':randomUUID()},body:JSON.stringify(body),signal:aborter.signal})));
      if(response.status!==200){response.body?.cancel().catch(()=>{});const e=failure('VOICE_PROVIDER_FAILED');if(response.status>=400&&response.status<500)e.definitive=true;throw e;}
      const length=response.headers.get('content-length');check(length===null||(/^\d+$/.test(length)&&Number(length)<=FRAME_LIMIT));check(response.body?.getReader);reader=response.body.getReader();let total=0;const buffer=Buffer.alloc(FRAME_LIMIT);
      for(;;){const part=await wait(reader.read());if(part.done)break;check(part.value instanceof Uint8Array&&total+part.value.byteLength<=FRAME_LIMIT);buffer.set(part.value,total);total+=part.value.byteLength;}
      const result=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,total)));check(isRecord(result));return result;
    }catch(e){throw knownError(e);}finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);aborter.abort();waiters.stop(failure('VOICE_CANCELLED'));try{reader?.cancel().catch(()=>{});}catch{}}
  }
  async function createVoice({config:rawConfig,audio,format,targetModel=MODEL,speakerId,billingMode,customSpeakerId,text,signal}={}){
    const config=validateConfig(rawConfig);check(format==='wav'&&targetModel===MODEL,'VOICE_PROVIDER_ARGUMENT');const bytes=validateWav(audio),id=billingMode==='postpay'?customSpeakerId:speakerId,body=cloneIdentity(id,billingMode);
    if(text!==undefined)check(typeof text==='string'&&text.length>0&&[...text].length<=600,'VOICE_PROVIDER_ARGUMENT');if(signal?.aborted)throw failure('VOICE_CANCELLED');
    Object.assign(body,{audio:{data:bytes.toString('base64'),format:'wav'},language:0});if(text!==undefined)body.text=text;
    try{return cloneResult(await post(config,'/api/v3/tts/voice_clone',body,signal),id,billingMode);}catch(e){if(e.definitive)throw e;return{id,status:'unknown',targetModel:MODEL,billingMode,activated:false,billingStatus:'unknown',notice:'创建结果尚未确认，请查询音色状态，勿重复创建'};}
  }
  async function getVoice({config:rawConfig,id,targetModel=MODEL,billingMode,signal}={}){const config=validateConfig(rawConfig);check(targetModel===MODEL,'VOICE_PROVIDER_ARGUMENT');return cloneResult(await post(config,'/api/v3/tts/get_voice',cloneIdentity(id,billingMode),signal),id,billingMode);}
  async function previewVoice({config:rawConfig,id,targetModel=MODEL,billingMode,signal}={}){
    const config=validateConfig(rawConfig);check(targetModel===MODEL,'VOICE_PROVIDER_ARGUMENT');const identity=cloneIdentity(id,billingMode),waiters=activeWaiters();let downloaded,finished=false,delivered=false;
    const cancel=()=>waiters.stop(failure('VOICE_CANCELLED'));
    const wipe=value=>{if(value?.bytes instanceof Uint8Array)value.bytes.fill(0);};
    try{
      if(signal?.aborted)throw failure('VOICE_CANCELLED');signal?.addEventListener('abort',cancel,{once:true});
      // Requery on every explicit preview: demo_audio is an expiring URL, not a persisted voice field.
      const body=await post(config,'/api/v3/tts/get_voice',identity,signal);cloneResult(body,id,billingMode);
      check([2,4].includes(body.status)&&Array.isArray(body.speaker_status)&&body.speaker_status.length<=64,'VOICE_PREVIEW_UNAVAILABLE');
      const rows=body.speaker_status.filter(row=>isRecord(row)&&row.model_type===5);
      check(rows.length===1&&typeof rows[0].demo_audio==='string'&&rows[0].demo_audio.length>0&&rows[0].demo_audio.length<=8192,'VOICE_PREVIEW_UNAVAILABLE');
      const url=rows[0].demo_audio,secrets=Object.values(config.auth).filter(value=>typeof value==='string'&&value!==config.auth.mode);
      // A signed download URL may contain its own signature, never this service's API credentials.
      let decoded=url;for(let n=0;n<8;n++){check(!secrets.some(value=>decoded.includes(value)),'VOICE_PREVIEW_UNAVAILABLE');let next;try{next=decodeURIComponent(decoded);}catch{break;}if(next===decoded)break;decoded=next;if(n===7)throw failure('VOICE_PREVIEW_UNAVAILABLE');}
      if(signal?.aborted)throw failure('VOICE_CANCELLED');
      const pending=Promise.resolve().then(()=>{if(signal?.aborted)throw failure('VOICE_CANCELLED');return previewDownload(url,{signal});});
      pending.then(value=>{downloaded=value;if(finished)wipe(value);},()=>{});
      const audio=await waiters.wait(pending);if(signal?.aborted)throw failure('VOICE_CANCELLED');
      check(audio?.bytes instanceof Uint8Array&&audio.bytes.byteLength>0&&['audio/mpeg','audio/wav'].includes(audio.mime),'VOICE_PREVIEW_UNAVAILABLE');check(audio.bytes.byteLength<=maxOutputBytes,'VOICE_AUDIO_LIMIT');
      delivered=true;return {bytes:audio.bytes,mime:audio.mime,engine:'doubao',voice:id};
    }catch(error){throw knownError(error);}
    finally{finished=true;signal?.removeEventListener('abort',cancel);waiters.stop(failure('VOICE_CANCELLED'));if(!delivered)wipe(downloaded);downloaded=null;}
  }
  return{openRecognition,synthesize,createVoice,getVoice,previewVoice,async listVoices({config}){validateConfig(config);return VOICES.map(v=>({...v}));},async deleteVoice(){throw failure('VOICE_DELETE_UNSUPPORTED');}};
}
module.exports={createDoubaoAudio};
