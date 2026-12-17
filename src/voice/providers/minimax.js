'use strict';
// https://platform.minimax.cn/docs/api-reference/speech-t2a-http
// https://platform.minimax.io/docs/api-reference/speech-t2a-http
const LIMIT=8*1024*1024,RESPONSE_LIMIT=LIMIT*2+128*1024;
const fail=()=>Object.assign(Error('MiniMax 语音暂不可用'),{code:'VOICE_PROVIDER_ERROR'});
function settings(c){
  if(!c||c.vendor!=='minimax'||!['cn','intl'].includes(c.region)||c.auth?.mode!=='api-key'||typeof c.auth.apiKey!=='string'||!/^[\x21-\x7e]{1,4096}$/.test(c.auth.apiKey)||
    ![c.ttsModel,c.ttsVoice].every(v=>typeof v==='string'&&v.trim()&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v)))throw fail();return c;
}
function createMiniMaxAudio({fetchImpl=fetch,timeoutMs=30000}={}){
  if(typeof fetchImpl!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw fail();
  async function synthesize({config,text,voice,rate=1,signal,onAudio}={}){
    const c=settings(config);if(typeof text!=='string'||!text.trim()||text.length>16000||voice?.id!==c.ttsVoice||typeof onAudio!=='function'||!Number.isFinite(rate)||rate<0.5||rate>2||signal?.aborted)throw fail();
    const controller=new AbortController(),stop=()=>controller.abort();signal?.addEventListener('abort',stop,{once:true});const timer=setTimeout(stop,timeoutMs);let reader;
    const wait=p=>new Promise((resolve,reject)=>{const cancel=()=>reject(fail());controller.signal.addEventListener('abort',cancel,{once:true});Promise.resolve(p).then(resolve,reject).finally(()=>controller.signal.removeEventListener('abort',cancel));if(controller.signal.aborted)cancel();});
    try{
      const url=c.region==='cn'?'https://api.minimax.cn/v1/t2a_v2':'https://api.minimax.io/v1/t2a_v2';
      const response=await wait(fetchImpl(url,{method:'POST',headers:{authorization:'Bearer '+c.auth.apiKey,'content-type':'application/json'},redirect:'error',signal:controller.signal,
        body:JSON.stringify({model:c.ttsModel,text,stream:false,output_format:'hex',voice_setting:{voice_id:c.ttsVoice,speed:rate,vol:1,pitch:0},audio_setting:{sample_rate:32000,bitrate:128000,format:'mp3',channel:1}})}));
      if(!response?.ok||!response.body||Number(response.headers.get('content-length'))>RESPONSE_LIMIT)throw fail();reader=response.body.getReader();let size=0;const chunks=[];
      for(;;){const part=await wait(reader.read());if(part.done)break;size+=part.value.byteLength;if(size>RESPONSE_LIMIT)throw fail();chunks.push(Buffer.from(part.value));}
      const jsonBytes=Buffer.concat(chunks,size);let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(jsonBytes));}finally{jsonBytes.fill(0);chunks.forEach(b=>b.fill(0));}
      const hex=value?.data?.audio;if(value?.base_resp?.status_code!==0||value?.data?.status!==2||typeof hex!=='string'||hex.length<2||hex.length>LIMIT*2||hex.length%2||!/^[0-9a-f]+$/i.test(hex))throw fail();
      const bytes=Buffer.from(hex,'hex');try{await wait(onAudio(bytes));return {mime:'audio/mpeg',engine:'minimax',voice:c.ttsVoice};}finally{bytes.fill(0);}
    }catch{throw fail();}finally{clearTimeout(timer);signal?.removeEventListener('abort',stop);if(reader)try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}}
  }
  async function listVoices({config}={}){const c=settings(config);return [{id:c.ttsVoice,name:c.ttsVoice,locale:'zh-CN',gender:'unknown'}];}
  return {synthesize,listVoices};
}
module.exports={createMiniMaxAudio};
