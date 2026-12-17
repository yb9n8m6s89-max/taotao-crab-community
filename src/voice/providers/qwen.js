'use strict';
const {randomUUID}=require('node:crypto');
// Official wire contracts and region restrictions, verified 2026-10-27:
// https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-client-events
// https://help.aliyun.com/zh/model-studio/qwen-audio-asr-streaming-server-events
// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-client-events
// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-server-events
// https://help.aliyun.com/zh/model-studio/voice-clone-design-http-api
// https://www.alibabacloud.com/help/en/model-studio/voice-cloning-user-guide
const MiB=1024*1024,CONTROL_LIMIT=128*1024,QUEUE_LIMIT=256*1024,HTTP_LIMIT=512*1024;
const TTS_MODELS=new Set(['qwen-audio-3.1-tts-flash','qwen-audio-3.1-tts-plus','qwen-audio-3.0-tts-flash','qwen-audio-3.0-tts-plus']);
const STATUS=new Set(['DEPLOYING','OK','UNDEPLOYED']);
const MESSAGES={VOICE_CONFIG_INVALID:'千问语音配置无效，请检查地域、业务空间和模型',VOICE_INPUT_INVALID:'语音输入或音色参数无效',VOICE_CANCELLED:'已取消语音任务',VOICE_TIMEOUT:'千问语音请求超时，请稍后重试',VOICE_NETWORK_ERROR:'千问语音连接中断，请稍后重试',VOICE_PROTOCOL_ERROR:'千问语音返回的数据无效',VOICE_LIMIT:'语音数据超过大小或时长上限',VOICE_PROVIDER_ERROR:'千问语音请求未完成，请检查服务配置',VOICE_OPERATION_UNKNOWN:'音色操作结果待确认，请查询平台记录，勿重复创建',VOICE_MUTED:'语音已静音'};
const fail=code=>Object.assign(new Error(MESSAGES[code]),{code});
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const safeError=e=>fail(Object.hasOwn(MESSAGES,e?.code)?e.code:'VOICE_NETWORK_ERROR');
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});promise.catch(()=>{});return {promise,resolve,reject};}
function validString(v,max=256){return typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);}
const validId=id=>validString(id)&&/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(id);
function settings(raw){
  if(!record(raw)||raw.vendor!=='qwen'||!['cn-beijing','ap-southeast-1'].includes(raw.region)||typeof raw.workspaceId!=='string'||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(raw.workspaceId)||raw.auth?.mode!=='api-key'||!validString(raw.auth.apiKey,4096)||raw.auth.apiKey.trim()!==raw.auth.apiKey||
    raw.asrModel!=='qwen-audio-3.1-asr-flash-streaming'||!TTS_MODELS.has(raw.ttsModel))throw fail('VOICE_CONFIG_INVALID');
  return {region:raw.region,workspaceId:raw.workspaceId,apiKey:raw.auth.apiKey,asrModel:raw.asrModel,ttsModel:raw.ttsModel,host:raw.workspaceId+'.'+raw.region+'.maas.aliyuncs.com'};
}
function cloneModel(c,model){if(!TTS_MODELS.has(model)||(c.region==='ap-southeast-1'&&model==='qwen-audio-3.1-tts-flash'))throw fail('VOICE_CONFIG_INVALID');return model;}
function checkSignal(signal){if(signal!==undefined&&(!signal||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))throw fail('VOICE_INPUT_INVALID');if(signal?.aborted)throw fail('VOICE_CANCELLED');}
function usage(value){if(value===undefined)return undefined;if(!record(value))throw fail('VOICE_PROTOCOL_ERROR');const result={};for(const key of ['input_tokens','output_tokens','total_tokens','characters','duration'])if(Object.hasOwn(value,key)){const n=value[key];if(!Number.isFinite(n)||n<0||(key!=='duration'&&!Number.isSafeInteger(n)))throw fail('VOICE_PROTOCOL_ERROR');result[key]=n;}return Object.keys(result).length?result:undefined;}
function json(bytes){try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw fail('VOICE_PROTOCOL_ERROR');}}
// These two multi-language voices explicitly support Beijing + Singapore and timestamps.
// locale is the application's Chinese picker label, not a provider response field.
// https://help.aliyun.com/zh/model-studio/qwen-audio-tts-voice-list
const CATALOG=[{id:'longanhuan_v3.1',name:'龙安欢_v3.1',locale:'zh-CN',gender:'female',engine:'qwen',kind:'system',targetModel:'qwen-audio-3.1-tts-flash'},
  {id:'xunanchuan_v3.1',name:'许南川',locale:'zh-CN',gender:'male',engine:'qwen',kind:'system',targetModel:'qwen-audio-3.1-tts-flash'}];
function validateSample(audio){
  if(!(audio instanceof Uint8Array)||audio.byteLength<44||audio.byteLength>10*MiB)throw fail('VOICE_INPUT_INVALID');
  const b=Buffer.from(audio.buffer,audio.byteOffset,audio.byteLength);if(b.toString('ascii',0,4)!=='RIFF'||b.toString('ascii',8,12)!=='WAVE'||b.readUInt32LE(4)!==b.length-8)throw fail('VOICE_INPUT_INVALID');
  let at=12,format=null,data=null,count=0;
  while(at<b.length){if(++count>128||at+8>b.length)throw fail('VOICE_INPUT_INVALID');const n=b.readUInt32LE(at+4),start=at+8,end=start+n;if(end>b.length)throw fail('VOICE_INPUT_INVALID');
    const tag=b.toString('ascii',at,at+4);if(tag==='fmt '){if(format||n<16)throw fail('VOICE_INPUT_INVALID');const channels=b.readUInt16LE(start+2),rate=b.readUInt32LE(start+4);if(b.readUInt16LE(start)!==1||![1,2].includes(channels)||rate<16000||rate>192000||b.readUInt16LE(start+14)!==16||b.readUInt16LE(start+12)!==channels*2||b.readUInt32LE(start+8)!==rate*channels*2)throw fail('VOICE_INPUT_INVALID');format={rate,channels};}
    if(tag==='data'){if(data!==null)throw fail('VOICE_INPUT_INVALID');data=n;}at=end+(n%2);
  }
  if(at!==b.length||!format||!data||data%(format.channels*2)||data/(format.rate*format.channels*2)>60)throw fail('VOICE_INPUT_INVALID');
}
function createQwenAudio({WebSocketImpl,fetchImpl=globalThis.fetch,connectTimeoutMs=10000,idleTimeoutMs=30000,maxDurationMs=300000,maxAudioBytes=10*MiB,maxOutputBytes=8*MiB}={}){
  if(typeof fetchImpl!=='function'||(WebSocketImpl!==undefined&&typeof WebSocketImpl!=='function')||
    [connectTimeoutMs,idleTimeoutMs,maxDurationMs].some(n=>!Number.isSafeInteger(n)||n<1||n>300000)||maxDurationMs>300000||
    !Number.isSafeInteger(maxAudioBytes)||maxAudioBytes<2||maxAudioBytes>10*MiB||!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>8*MiB)throw fail('VOICE_CONFIG_INVALID');

  function task(c,{signal,kind,parameters,onResult,onBinary,onFinish}){
    checkSignal(signal);const ready=deferred(),done=deferred(),failed=deferred(),taskId=randomUUID();
    let socket,started=false,settled=false,failure=null,queue=[],queued=0,draining=false,writeBytes=0,writeTail=Promise.resolve(),wireBytes=0;
    let connectTimer,idleTimer,totalTimer;
    const packet=(action,input={},payload)=>JSON.stringify({header:{action,task_id:taskId,streaming:'duplex'},payload:payload||{input}});
    function cleanup(){clearTimeout(connectTimer);clearTimeout(idleTimer);clearTimeout(totalTimer);signal?.removeEventListener('abort',abort);
      if(!socket)return;socket.removeListener('open',opened);socket.removeListener('message',message);socket.removeListener('error',errored);socket.removeListener('close',closed);socket.removeListener('unexpected-response',unexpected);
      // ws can emit a late connection error while terminate() aborts a handshake.
      const ignore=()=>{},detached=()=>socket.removeListener('error',ignore);socket.on('error',ignore);socket.once('close',detached);
      try{socket.close();if(socket.readyState!==3)socket.terminate();}catch{}
      if(socket.readyState===3){socket.removeListener('close',detached);detached();}
    }
    function stop(error){if(settled)return;settled=true;failure=safeError(error);for(const item of queue)item.bytes.fill(0);queue=[];queued=0;failed.reject(failure);ready.reject(failure);done.reject(failure);cleanup();}
    function abort(){if(settled)return;if(kind==='tts'&&started&&socket?.readyState===1)try{socket.send(packet('finish-task',{directive:'cancel'}),()=>{});}catch{}stop(fail('VOICE_CANCELLED'));}
    function active(){if(settled)throw failure||fail('VOICE_CANCELLED');}
    function progress(){clearTimeout(idleTimer);idleTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),idleTimeoutMs);}
    function send(value){
      try{active();const bytes=typeof value==='string'?value:Buffer.from(value),size=Buffer.byteLength(bytes);
        if(writeBytes+size>QUEUE_LIMIT||socket.bufferedAmount>QUEUE_LIMIT)throw fail('VOICE_LIMIT');writeBytes+=size;
        const next=writeTail.then(async()=>{active();if(socket.readyState!==1)throw fail('VOICE_NETWORK_ERROR');
          await Promise.race([new Promise((resolve,reject)=>{try{socket.send(bytes,error=>error?reject(fail('VOICE_NETWORK_ERROR')):resolve());}catch{reject(fail('VOICE_NETWORK_ERROR'));}}),failed.promise]);active();progress();
        }).finally(()=>{writeBytes-=size;if(Buffer.isBuffer(bytes))bytes.fill(0);});
        writeTail=next.catch(()=>{});return next;
      }catch(error){return Promise.reject(safeError(error));}
    }
    function opened(){if(settled)return;send(packet('run-task',{}, {task_group:'audio',task:kind,function:kind==='asr'?'recognition':'SpeechSynthesizer',model:kind==='asr'?c.asrModel:c.ttsModel,parameters,input:{}})).catch(stop);}
    function errored(){stop(fail('VOICE_NETWORK_ERROR'));}function closed(){if(!settled)stop(fail('VOICE_NETWORK_ERROR'));}
    function unexpected(_request,response){try{response?.destroy();}catch{}stop(fail('VOICE_PROVIDER_ERROR'));}
    async function drain(){if(draining)return;draining=true;try{
      while(queue.length&&!settled){const item=queue.shift();try{
        if(item.binary){if(!started||kind!=='tts'||typeof onBinary!=='function')throw fail('VOICE_PROTOCOL_ERROR');await onBinary(item.bytes);}
        else {const value=json(item.bytes),header=value?.header;if(!record(value)||!record(header)||header.task_id!==taskId)throw fail('VOICE_PROTOCOL_ERROR');
          const event=header.event;if(event==='task-failed')throw fail('VOICE_PROVIDER_ERROR');
          if(event==='task-started'){if(started)throw fail('VOICE_PROTOCOL_ERROR');started=true;clearTimeout(connectTimer);ready.resolve();}
          else if(event==='result-generated'){if(!started)throw fail('VOICE_PROTOCOL_ERROR');await onResult(value.payload);}
          else if(event==='task-finished'){if(!started)throw fail('VOICE_PROTOCOL_ERROR');const result=await onFinish(value.payload);if(!settled){settled=true;for(const pending of queue)pending.bytes.fill(0);queue=[];done.resolve(result);cleanup();}}
          else throw fail('VOICE_PROTOCOL_ERROR');
        }
      }finally{queued-=item.bytes.length;item.bytes.fill(0);}}
    }catch(error){stop(Object.hasOwn(MESSAGES,error?.code)?error:fail('VOICE_PROTOCOL_ERROR'));}finally{draining=false;}}
    function message(data,isBinary){if(settled)return;try{
      const length=typeof data==='string'?Buffer.byteLength(data):data?.byteLength;
      if(!Number.isSafeInteger(length)||length<1)throw fail('VOICE_PROTOCOL_ERROR');
      if(length>CONTROL_LIMIT||queued+length>QUEUE_LIMIT||(wireBytes+=length)>maxOutputBytes+2*MiB)throw fail('VOICE_LIMIT');
      queued+=length;queue.push({bytes:Buffer.from(data),binary:!!isBinary});progress();void drain();
    }catch(error){stop(error);}}
    connectTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),connectTimeoutMs);totalTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),maxDurationMs);
    signal?.addEventListener('abort',abort,{once:true});
    try{const WS=WebSocketImpl||require('ws');socket=new WS('wss://'+c.host+'/api-ws/v1/inference',{headers:{Authorization:'Bearer '+c.apiKey},perMessageDeflate:false,followRedirects:false,maxPayload:CONTROL_LIMIT,handshakeTimeout:connectTimeoutMs});
      socket.on('open',opened);socket.on('message',message);socket.on('error',errored);socket.on('close',closed);socket.on('unexpected-response',unexpected);if(signal?.aborted)abort();
    }catch{stop(fail('VOICE_NETWORK_ERROR'));}
    return {ready:ready.promise,done:done.promise,send,packet,cancel:abort,active,stop};
  }

  async function openRecognition({config,signal,onText}={}){
    const c=settings(config);if(onText!==undefined&&typeof onText!=='function')throw fail('VOICE_INPUT_INVALID');
    const sentences=new Map();let transcript='',lastUsage,audioBytes=0,finishing=false;
    const emit=async(final=false)=>{if(onText)await onText({text:transcript,final});};
    const connection=task(c,{signal,kind:'asr',parameters:{format:'pcm',sample_rate:16000},onResult:async payload=>{
      if(!record(payload))throw fail('VOICE_PROTOCOL_ERROR');if(payload.usage!==undefined)lastUsage=usage(payload.usage);
      const s=payload.output?.sentence;if(!record(s))throw fail('VOICE_PROTOCOL_ERROR');if(s.heartbeat===true)return;
      if(!Number.isSafeInteger(s.sentence_id)||s.sentence_id<1||s.sentence_id>2000||typeof s.text!=='string'||s.text.includes('\0')||Buffer.byteLength(s.text)>CONTROL_LIMIT||typeof s.sentence_end!=='boolean')throw fail('VOICE_PROTOCOL_ERROR');
      const previous=sentences.get(s.sentence_id);if(previous?.final&&previous.text!==s.text)throw fail('VOICE_PROTOCOL_ERROR');sentences.set(s.sentence_id,{text:s.text,final:s.sentence_end});
      transcript=[...sentences].sort((a,b)=>a[0]-b[0]).map(([,v])=>v.text).join('');if(Buffer.byteLength(transcript)>CONTROL_LIMIT)throw fail('VOICE_LIMIT');await emit();
    },onFinish:async payload=>{if(!finishing)throw fail('VOICE_PROTOCOL_ERROR');if(payload?.usage!==undefined)lastUsage=usage(payload.usage);await emit(true);return {text:transcript,...(lastUsage?{usage:lastUsage}:{})};}});
    await connection.ready;
    return {pushAudio:async bytes=>{
      connection.active();if(finishing||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2)throw fail('VOICE_INPUT_INVALID');
      if(bytes.length>65536||audioBytes+bytes.length>Math.min(maxAudioBytes,maxDurationMs*32))throw fail('VOICE_LIMIT');audioBytes+=bytes.length;await connection.send(bytes);
    },finish:()=>{if(!finishing){finishing=true;connection.send(connection.packet('finish-task')).catch(connection.stop);}return connection.done;},cancel:()=>{connection.cancel();}};
  }
  async function synthesize({config,text,voice,rate=1,volume=1,signal,onAudio,onSubtitle}={}){
    const c=settings(config);if(typeof text!=='string'||text.length>1200||!text.trim()||!text.isWellFormed()||/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)||[...text].length>600||!record(voice)||!validId(voice.id)||!['system','clone'].includes(voice.kind)||!Number.isFinite(rate)||rate<0.5||rate>2||!Number.isFinite(volume)||volume<0||volume>1||[onAudio,onSubtitle].some(fn=>fn!==undefined&&typeof fn!=='function'))throw fail('VOICE_INPUT_INVALID');
    if(volume===0)throw fail('VOICE_MUTED');
    if(voice.kind==='system'){if(!CATALOG.some(v=>v.id===voice.id&&v.targetModel===c.ttsModel))throw fail('VOICE_INPUT_INVALID');}
    else if(cloneModel(c,voice.targetModel)!==c.ttsModel)throw fail('VOICE_CONFIG_INVALID');
    let total=0,lastUsage;const chunks=[];
    // volume is an application playback preference; renderer gain applies it once.
    // Keep the provider at its documented default, avoiding double attenuation.
    const connection=task(c,{signal,kind:'tts',parameters:{text_type:'PlainText',voice:voice.id,format:'mp3',sample_rate:22050,bit_rate:32,rate,volume:50,word_timestamp_enabled:voice.kind==='system',enable_ssml:false},
      onBinary:async bytes=>{if((total+=bytes.length)>maxOutputBytes)throw fail('VOICE_LIMIT');chunks.push(Buffer.from(bytes));if(onAudio)await onAudio(Uint8Array.from(bytes));},
      onResult:async payload=>{if(!record(payload)||!record(payload.output))throw fail('VOICE_PROTOCOL_ERROR');if(payload.usage!==undefined)lastUsage=usage(payload.usage);const out=payload.output;
        if(!['sentence-begin','sentence-synthesis','sentence-end'].includes(out.type))throw fail('VOICE_PROTOCOL_ERROR');if(out.type==='sentence-synthesis')return;
        const sentence=out.sentence;if(!record(sentence)||!Number.isSafeInteger(sentence.index)||sentence.index<0||sentence.index>2000)throw fail('VOICE_PROTOCOL_ERROR');
        const subtitle={type:out.type,index:sentence.index};if(out.original_text!==undefined){if(typeof out.original_text!=='string'||out.original_text.length>16000)throw fail('VOICE_PROTOCOL_ERROR');subtitle.text=out.original_text;}
        if(sentence.words!==undefined){if(!Array.isArray(sentence.words)||sentence.words.length>2000)throw fail('VOICE_PROTOCOL_ERROR');subtitle.words=sentence.words.map(w=>{
          if(!record(w)||typeof w.text!=='string'||w.text.length>1000||['begin_index','end_index','begin_time','end_time'].some(k=>!Number.isSafeInteger(w[k])||w[k]<0)||w.end_time<w.begin_time||w.end_index<w.begin_index)throw fail('VOICE_PROTOCOL_ERROR');
          return {text:w.text,begin_index:w.begin_index,end_index:w.end_index,begin_time:w.begin_time,end_time:w.end_time};});}
        if(onSubtitle)await onSubtitle(subtitle);
      },onFinish:payload=>{if(payload?.usage!==undefined)lastUsage=usage(payload.usage);if(!total)throw fail('VOICE_PROTOCOL_ERROR');return {bytes:Uint8Array.from(Buffer.concat(chunks,total)),mime:'audio/mpeg',engine:'qwen',voice:voice.id,...(lastUsage?{usage:lastUsage}:{})};}});
    try{await connection.ready;await connection.send(connection.packet('continue-task',{text}));await connection.send(connection.packet('finish-task'));return await connection.done;}
    catch(error){connection.stop(error);throw safeError(error);}finally{for(const chunk of chunks)chunk.fill(0);}
  }

  async function post(c,input,{signal,sideEffect=false}={}){
    checkSignal(signal);const abort=new AbortController(),halt=deferred();let reader,headerTimer,idleTimer,totalTimer,submitted=false;
    function stop(error){abort.abort();halt.reject(error);try{Promise.resolve(reader?.cancel()).catch(()=>{});}catch{}}
    const cancelled=()=>stop(fail('VOICE_CANCELLED'));signal?.addEventListener('abort',cancelled,{once:true});
    const race=promise=>Promise.race([Promise.resolve(promise),halt.promise]);
    const idle=()=>{clearTimeout(idleTimer);idleTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),idleTimeoutMs);};
    headerTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),connectTimeoutMs);totalTimer=setTimeout(()=>stop(fail('VOICE_TIMEOUT')),maxDurationMs);
    try{
      const pending=Promise.resolve().then(()=>{if(abort.signal.aborted)throw fail('VOICE_CANCELLED');submitted=true;return fetchImpl('https://'+c.host+'/api/v1/services/audio/tts/customization',{method:'POST',headers:{Authorization:'Bearer '+c.apiKey,'Content-Type':'application/json'},body:JSON.stringify({model:'voice-enrollment',input}),redirect:'error',signal:abort.signal});});
      pending.then(response=>{if(abort.signal.aborted)try{Promise.resolve(response?.body?.cancel()).catch(()=>{});}catch{}},()=>{});
      const response=await race(pending);clearTimeout(headerTimer);if(!response?.ok){try{Promise.resolve(response?.body?.cancel()).catch(()=>{});}catch{}throw fail(sideEffect&&response?.status>=500?'VOICE_OPERATION_UNKNOWN':'VOICE_PROVIDER_ERROR');}
      if(!response.body?.getReader)throw fail('VOICE_PROTOCOL_ERROR');const length=Number(response.headers?.get('content-length'));if(Number.isFinite(length)&&length>HTTP_LIMIT)throw fail('VOICE_LIMIT');
      reader=response.body.getReader();let bytes=0;const chunks=[];idle();
      while(true){const value=await race(reader.read());if(value.done)break;if(!(value.value instanceof Uint8Array)||(bytes+=value.value.length)>HTTP_LIMIT)throw fail('VOICE_LIMIT');chunks.push(Buffer.from(value.value));idle();}
      const result=json(Buffer.concat(chunks,bytes));if(!record(result)||!record(result.output)||result.code!==undefined)throw fail('VOICE_PROTOCOL_ERROR');return result.output;
    }catch(error){const safe=safeError(error);if(sideEffect&&submitted&&['VOICE_CANCELLED','VOICE_NETWORK_ERROR','VOICE_TIMEOUT','VOICE_PROTOCOL_ERROR','VOICE_LIMIT'].includes(safe.code))throw fail('VOICE_OPERATION_UNKNOWN');throw safe;}
    finally{clearTimeout(headerTimer);clearTimeout(idleTimer);clearTimeout(totalTimer);signal?.removeEventListener('abort',cancelled);abort.abort();try{Promise.resolve(reader?.cancel()).catch(()=>{});}catch{}try{reader?.releaseLock();}catch{}}
  }
  function metadata(out,id){if(!record(out)||!validId(id)||!STATUS.has(out.status))throw fail('VOICE_PROTOCOL_ERROR');const value={id,status:out.status};if(out.target_model!==undefined){if(!TTS_MODELS.has(out.target_model))throw fail('VOICE_PROTOCOL_ERROR');value.targetModel=out.target_model;}return value;}
  async function createVoice({config,audio,format,prefix,targetModel,signal}={}){
    const c=settings(config);cloneModel(c,targetModel);checkSignal(signal);if(format!=='wav'||typeof prefix!=='string'||!/^[A-Za-z0-9]{1,10}$/.test(prefix))throw fail('VOICE_INPUT_INVALID');validateSample(audio);
    try{const out=await post(c,{action:'create_voice',target_model:targetModel,prefix,audio:'data:audio/wav;base64,'+Buffer.from(audio).toString('base64')},{signal,sideEffect:true});
      if(!validId(out.voice_id))return {id:null,status:'unknown',targetModel,prefix};return {id:out.voice_id,status:'DEPLOYING',targetModel};
    }catch(error){if(error.code==='VOICE_OPERATION_UNKNOWN')return {id:null,status:'unknown',targetModel,prefix};throw error;}
  }
  async function getVoice({config,id,signal}={}){const c=settings(config);if(!validId(id))throw fail('VOICE_INPUT_INVALID');return metadata(await post(c,{action:'query_voice',voice_id:id},{signal}),id);}
  async function listClones({config,pageIndex=0,pageSize=10,signal}={}){
    const c=settings(config);if(!Number.isSafeInteger(pageIndex)||pageIndex<0||pageIndex>999||!Number.isSafeInteger(pageSize)||pageSize<1||pageSize>100)throw fail('VOICE_INPUT_INVALID');
    const out=await post(c,{action:'list_voice',page_index:pageIndex,page_size:pageSize},{signal});if(!Array.isArray(out.voice_list)||out.voice_list.length>pageSize)throw fail('VOICE_PROTOCOL_ERROR');return out.voice_list.map(v=>metadata(v,v.voice_id));
  }
  async function deleteVoice({config,id,signal}={}){const c=settings(config);if(!validId(id))throw fail('VOICE_INPUT_INVALID');const out=await post(c,{action:'delete_voice',voice_id:id},{signal,sideEffect:true});if(Object.keys(out).length)throw fail('VOICE_OPERATION_UNKNOWN');return {id,deleted:true};}
  return {openRecognition,synthesize,listVoices:async({config}={})=>{const c=settings(config);return CATALOG.filter(v=>v.targetModel===c.ttsModel).map(v=>({...v}));},createVoice,getVoice,listClones,deleteVoice};
}
module.exports={createQwenAudio};
