'use strict';
// https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create
// https://developers.openai.com/api/reference/resources/audio/subresources/speech/methods/create
const MAX_PCM=16000*2*300,MAX_AUDIO=8*1024*1024,MAX_TEXT=16000;
const fail=()=>Object.assign(Error('兼容语音服务暂不可用'),{code:'VOICE_PROVIDER_ERROR'});
function settings(config){
  if(!config||config.vendor!=='openai-compatible'||typeof config.baseUrl!=='string'||typeof config.auth?.apiKey!=='string'||
    !/^[\x21-\x7e]{1,4096}$/.test(config.auth.apiKey)||![config.asrModel,config.ttsModel,config.ttsVoice].every(v=>typeof v==='string'&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v))||!config.asrModel&&!config.ttsModel||!!config.ttsModel!==!!config.ttsVoice)throw fail();
  let base;try{base=new URL(config.baseUrl);}catch{throw fail();}
  if(base.username||base.password||base.search||base.hash||!['https:','http:'].includes(base.protocol)||base.protocol==='http:'&&!['localhost','127.0.0.1','[::1]'].includes(base.hostname))throw fail();
  return {...config,baseUrl:base.href.replace(/\/+$/,'')};
}
function wav(chunks,size){
  const b=Buffer.alloc(44+size);b.write('RIFF');b.writeUInt32LE(size+36,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(size,40);let offset=44;for(const item of chunks){const length=Math.min(item.length,44+size-offset);item.copy(b,offset,0,length);offset+=length;}return b;
}
function createOpenAiAudio({fetchImpl=globalThis.fetch,timeoutMs=30000}={}){
  if(typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw fail();
  async function request(url,options,{signal,limit,onChunk,checkType}){
    if(signal?.aborted)throw fail();const abort=new AbortController(),stop=()=>abort.abort();signal?.addEventListener('abort',stop,{once:true});const timer=setTimeout(stop,timeoutMs);let reader;
    const wait=promise=>new Promise((resolve,reject)=>{const cancelled=()=>reject(fail());abort.signal.addEventListener('abort',cancelled,{once:true});Promise.resolve(promise).then(resolve,reject).finally(()=>abort.signal.removeEventListener('abort',cancelled));if(abort.signal.aborted)cancelled();});
    try{
      const response=await wait(fetchImpl(url,{...options,redirect:'error',signal:abort.signal}));
      if(!response?.ok||!response.body||Number(response.headers.get('content-length'))>limit)throw fail();
      const type=response.headers.get('content-type')||'';if(checkType&&!checkType(type))throw fail();
      reader=response.body.getReader();const chunks=[];let total=0;
      for(;;){const p=await wait(reader.read());if(p.done)break;total+=p.value.byteLength;if(total>limit)throw fail();
        const bytes=Buffer.from(p.value);if(onChunk){try{await wait(onChunk(bytes));}finally{bytes.fill(0);}}else chunks.push(bytes);}
      return {bytes:onChunk?undefined:Buffer.concat(chunks,total),size:total,type};
    }catch{throw fail();}finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);if(reader)try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}}
  }
  async function openRecognition({config,signal}={}){
    const c=settings(config);if(!c.asrModel)throw fail();let chunks=[],size=0,finished=false,cancelled=false;const controller=new AbortController(),stop=()=>controller.abort();signal?.addEventListener('abort',stop,{once:true});if(signal?.aborted)controller.abort();
    function clear(){for(const b of chunks)b.fill(0);chunks=[];size=0;}
    return {
      async pushAudio(bytes){if(cancelled||finished||controller.signal.aborted||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2||size+bytes.length>MAX_PCM)throw fail();for(let at=0;at<bytes.length;){const index=Math.floor(size/65536),offset=size%65536;if(!chunks[index])chunks.push(Buffer.alloc(Math.min(65536,MAX_PCM-index*65536)));const length=Math.min(bytes.length-at,chunks[index].length-offset);Buffer.from(bytes.buffer,bytes.byteOffset+at,length).copy(chunks[index],offset);size+=length;at+=length;}},
      async finish(){if(cancelled||finished||controller.signal.aborted||!size)throw fail();finished=true;const audio=wav(chunks,size);clear();
        try{const form=new FormData();form.append('model',c.asrModel);form.append('file',new Blob([audio],{type:'audio/wav'}),'speech.wav');
          const result=await request(c.baseUrl+'/audio/transcriptions',{method:'POST',headers:{authorization:'Bearer '+c.auth.apiKey},body:form},{signal:controller.signal,limit:128*1024});
          try{const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(result.bytes));if(typeof value.text!=='string'||value.text.length>MAX_TEXT)throw fail();return {text:value.text};}finally{result.bytes.fill(0);}
        }finally{audio.fill(0);signal?.removeEventListener('abort',stop);}},
      async cancel(){cancelled=true;controller.abort();clear();signal?.removeEventListener('abort',stop);}
    };
  }
  async function synthesize({config,text,voice,rate=1,signal,onAudio}={}){
    const c=settings(config);if(!c.ttsModel||!c.ttsVoice||typeof text!=='string'||!text.trim()||text.length>MAX_TEXT||typeof voice?.id!=='string'||voice.id!==c.ttsVoice||typeof onAudio!=='function'||!Number.isFinite(rate)||rate<0.25||rate>4)throw fail();
    const result=await request(c.baseUrl+'/audio/speech',{method:'POST',headers:{authorization:'Bearer '+c.auth.apiKey,'content-type':'application/json'},body:JSON.stringify({model:c.ttsModel,input:text,voice:voice.id,response_format:'mp3',speed:rate})},
      {signal,limit:MAX_AUDIO,onChunk:onAudio,checkType:type=>/^(?:audio\/mpeg|audio\/mp3|application\/octet-stream)(?:;|$)/i.test(type)});
    if(!result.size)throw fail();return {mime:'audio/mpeg',engine:'openai-compatible',voice:voice.id};
  }
  async function listVoices({config}={}){const c=settings(config);if(!c.ttsModel||!c.ttsVoice)throw fail();return [{id:c.ttsVoice,name:c.ttsVoice,locale:'zh-CN',gender:'unknown'}];}
  return {openRecognition,synthesize,listVoices};
}
module.exports={createOpenAiAudio};
