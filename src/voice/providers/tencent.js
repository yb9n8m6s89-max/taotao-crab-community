'use strict';
// https://cloud.tencent.com/document/product/1093/35646
// https://cloud.tencent.com/document/api/213/30654
const crypto=require('node:crypto');
const MAX_PCM=16000*2*60,MAX_RESPONSE=128*1024;
const fail=()=>Object.assign(Error('腾讯云语音识别暂不可用'),{code:'VOICE_PROVIDER_ERROR'});
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
const hmac=(key,value)=>crypto.createHmac('sha256',key).update(value).digest();
function createTencentAudio({fetchImpl=fetch,now=Date.now,timeoutMs=30000}={}){
  if(typeof fetchImpl!=='function'||typeof now!=='function'||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>120000)throw fail();
  async function openRecognition({config,signal}={}){
    const auth=config?.auth;if(config?.vendor!=='tencent'||auth?.mode!=='tencent-secret'||![auth.secretId,auth.secretKey].every(v=>typeof v==='string'&&/^[\x21-\x7e]{1,4096}$/.test(v)))throw fail();
    let pages=[],size=0,finished=false;const abort=new AbortController(),cancel=()=>abort.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    const clear=()=>{pages.forEach(p=>p.fill(0));pages=[];size=0;};
    async function finish(){
      if(finished||abort.signal.aborted||!size)throw fail();finished=true;const pcm=Buffer.alloc(size);let offset=0;for(const page of pages){const n=Math.min(page.length,size-offset);page.copy(pcm,offset,0,n);offset+=n;}clear();let reader,timer,chunks=[];
      const wait=p=>new Promise((resolve,reject)=>{const onAbort=()=>reject(fail());abort.signal.addEventListener('abort',onAbort,{once:true});Promise.resolve(p).then(resolve,reject).finally(()=>abort.signal.removeEventListener('abort',onAbort));if(abort.signal.aborted)onAbort();});
      try{
        const body=JSON.stringify({EngSerViceType:'16k_zh',SourceType:1,VoiceFormat:'pcm',Data:pcm.toString('base64'),DataLen:pcm.length});pcm.fill(0);
        const seconds=Math.floor(now()/1000);if(!Number.isSafeInteger(seconds)||seconds<0)throw fail();const day=new Date(seconds*1000).toISOString().slice(0,10),host='asr.tencentcloudapi.com',contentType='application/json; charset=utf-8';
        const canonical='POST\n/\n\ncontent-type:'+contentType+'\nhost:'+host+'\n\ncontent-type;host\n'+hash(body),scope=day+'/asr/tc3_request';
        const toSign='TC3-HMAC-SHA256\n'+seconds+'\n'+scope+'\n'+hash(canonical);
        const signature=hmac(hmac(hmac('TC3'+auth.secretKey,day),'asr'),'tc3_request');const signed=crypto.createHmac('sha256',signature).update(toSign).digest('hex');signature.fill(0);
        const authorization='TC3-HMAC-SHA256 Credential='+auth.secretId+'/'+scope+', SignedHeaders=content-type;host, Signature='+signed;
        timer=setTimeout(cancel,timeoutMs);
        const response=await wait(fetchImpl('https://'+host+'/',{method:'POST',redirect:'error',signal:abort.signal,headers:{'content-type':contentType,authorization,'x-tc-action':'SentenceRecognition','x-tc-version':'2019-06-14','x-tc-timestamp':String(seconds)},body}));
        if(!response?.ok||!response.body||Number(response.headers.get('content-length'))>MAX_RESPONSE)throw fail();reader=response.body.getReader();let total=0;
        for(;;){const part=await wait(reader.read());if(part.done)break;total+=part.value.byteLength;if(total>MAX_RESPONSE)throw fail();chunks.push(Buffer.from(part.value));}
        const bytes=Buffer.concat(chunks,total);let value;try{value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}finally{bytes.fill(0);chunks.forEach(b=>b.fill(0));}
        if(value?.Response?.Error||typeof value?.Response?.Result!=='string'||value.Response.Result.length>16000)throw fail();return {text:value.Response.Result};
      }catch{throw fail();}finally{pcm.fill(0);chunks.forEach(b=>b.fill(0));chunks=[];clearTimeout(timer);signal?.removeEventListener('abort',cancel);if(reader)try{Promise.resolve(reader.cancel()).catch(()=>{});}catch{}}
    }
    return {async pushAudio(bytes){if(finished||abort.signal.aborted||!(bytes instanceof Uint8Array)||!bytes.length||bytes.length%2||size+bytes.length>MAX_PCM)throw fail();
      for(let at=0;at<bytes.length;){const index=Math.floor(size/65536),offset=size%65536;if(!pages[index])pages.push(Buffer.alloc(Math.min(65536,MAX_PCM-index*65536)));const n=Math.min(bytes.length-at,pages[index].length-offset);Buffer.from(bytes.buffer,bytes.byteOffset+at,n).copy(pages[index],offset);size+=n;at+=n;}},finish,async cancel(){abort.abort();clear();signal?.removeEventListener('abort',cancel);}};
  }
  return {openRecognition};
}
module.exports={createTencentAudio};
