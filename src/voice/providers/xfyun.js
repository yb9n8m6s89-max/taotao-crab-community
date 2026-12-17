'use strict';
// Official protocol: https://www.xfyun.cn/doc/asr/voicedictation/API.html
const crypto=require('node:crypto');
const HOST='iat-api.xfyun.cn',PATH='/v2/iat',MAX_PCM=16000*2*60,FRAME=1280;
const fail=()=>Object.assign(Error('讯飞语音识别暂不可用'),{code:'VOICE_PROVIDER_ERROR'});
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});promise.catch(()=>{});return {promise,resolve,reject};};
function createXfyunAudio({WebSocketImpl,now=Date.now,connectTimeoutMs=10000,finishTimeoutMs=15000,frameIntervalMs=40}={}){
  if(typeof now!=='function'||![connectTimeoutMs,finishTimeoutMs,frameIntervalMs].every(x=>Number.isInteger(x)&&x>0&&x<=60000))throw fail();
  async function openRecognition({config,signal,onText=()=>{}}={}){
    const auth=config?.auth;if(config?.vendor!=='xfyun'||auth?.mode!=='xfyun-key'||![auth.appId,auth.apiKey,auth.apiSecret].every(v=>typeof v==='string'&&/^[\x21-\x7e]{1,4096}$/.test(v))||/["\\]/.test(auth.apiKey))throw fail();
    // Only the fixed provider host is allowed; the signed URL must never be logged.
    const date=new Date(now()).toUTCString();if(date==='Invalid Date')throw fail();
    const signature=crypto.createHmac('sha256',auth.apiSecret).update('host: '+HOST+'\ndate: '+date+'\nGET '+PATH+' HTTP/1.1').digest('base64');
    const authorization=Buffer.from('api_key="'+auth.apiKey+'", algorithm="hmac-sha256", headers="host date request-line", signature="'+signature+'"').toString('base64');
    const url=new URL('wss://'+HOST+PATH);url.search=new URLSearchParams({authorization,date,host:HOST}).toString();
    const WS=WebSocketImpl||require('ws'),ready=deferred(),done=deferred(),pending=Buffer.alloc(FRAME);let ws,timer,closed=false,final=false,started=false,finishing=false,size=0,pendingLength=0,text='',lastSend=0;
    const waiters=new Set();
    const check=()=>{if(closed||signal?.aborted)throw fail();};
    const cleanup=()=>{pending.fill(0);pendingLength=0;clearTimeout(timer);signal?.removeEventListener('abort',abort);for(const w of waiters){clearTimeout(w.timer);w.reject(fail());}waiters.clear();};
    const stop=()=>{if(closed)return;closed=true;cleanup();ready.reject(fail());done.reject(fail());try{ws?.terminate();}catch{}};
    const abort=()=>stop();signal?.addEventListener('abort',abort,{once:true});
    const message=data=>{try{
      if(closed)return;if(!(typeof data==='string'||data instanceof Uint8Array)||Buffer.byteLength(data)>128*1024)throw fail();
      const obj=JSON.parse(String(data));if(obj?.code!==0||!obj.data||typeof obj.data!=='object')throw fail();
      if(obj.data.result){const words=obj.data.result.ws;if(!Array.isArray(words)||words.length>1000)throw fail();
        for(const word of words){const part=word?.cw?.[0]?.w;if(typeof part!=='string'||part.length>16000)throw fail();text+=part;if(text.length>16000)throw fail();}
        try{onText({text,final:false});}catch{}
      }
      if(obj.data.status===2){final=true;done.resolve({text});}
    }catch{stop();}};
    try{
      if(signal?.aborted)throw fail();ws=new WS(url.toString(),{followRedirects:false,maxPayload:128*1024});
      ws.on('error',stop);ws.on('close',()=>{if(!final)stop();});ws.on('message',message);ws.on('open',()=>{clearTimeout(timer);ready.resolve();});
      timer=setTimeout(stop,connectTimeoutMs);await ready.promise;check();
    }catch{stop();throw fail();}
    const pace=()=>new Promise((resolve,reject)=>{const delay=Math.max(0,lastSend+frameIntervalMs-Date.now());const w={reject,timer:null};w.timer=setTimeout(()=>{waiters.delete(w);resolve();},delay);waiters.add(w);});
    const send=value=>new Promise((resolve,reject)=>{const w={reject,timer:null};try{check();waiters.add(w);w.timer=setTimeout(stop,connectTimeoutMs);ws.send(JSON.stringify(value),e=>{if(!waiters.delete(w))return;clearTimeout(w.timer);e?reject(fail()):resolve();});}catch{waiters.delete(w);clearTimeout(w.timer);reject(fail());}});
    async function flush(){
      await pace();check();if(final)throw fail();const frame={data:{status:started?1:0,format:'audio/L16;rate=16000',encoding:'raw',audio:pending.subarray(0,pendingLength).toString('base64')}};pending.fill(0);pendingLength=0;
      if(!started){frame.common={app_id:auth.appId};frame.business={language:'zh_cn',domain:'iat',accent:'mandarin',vad_eos:10000};started=true;}
      await send(frame);lastSend=Date.now();
    }
    return {
      async pushAudio(bytes){
        check();if(finishing||final||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2||size+bytes.length>MAX_PCM)throw fail();size+=bytes.length;
        for(let at=0;at<bytes.length;){const n=Math.min(FRAME-pendingLength,bytes.length-at);pending.set(bytes.subarray(at,at+n),pendingLength);pendingLength+=n;at+=n;if(pendingLength===FRAME)await flush();}
      },
      async finish(){check();if(finishing||!size)throw fail();finishing=true;
        try{timer=setTimeout(stop,finishTimeoutMs);if(pendingLength)await flush();if(!final)await send({data:{status:2}});return await done.promise;}catch{throw fail();}finally{stop();}
      },
      async cancel(){stop();}
    };
  }
  return {openRecognition};
}
module.exports={createXfyunAudio};
