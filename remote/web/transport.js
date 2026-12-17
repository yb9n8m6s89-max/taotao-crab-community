/* Shared TTB1 wire format. No network, storage, Node globals or hashing side effects. */
(function(root,factory){
  'use strict';
  if(typeof module==='object' && module.exports)module.exports=factory();
  else root.TTTransport=factory();
})(typeof globalThis!=='undefined'?globalThis:this,function(){
  'use strict';
  const MAX_HEADER_BYTES=8192,MAX_PAYLOAD_BYTES=524288,MAX_FRAME_BYTES=8+MAX_HEADER_BYTES+MAX_PAYLOAD_BYTES;
  const MAX_AUDIO_HEADER_BYTES=2048,MAX_AUDIO_BYTES=65536;
  const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,HEX=/^[a-f0-9]{64}$/,ROUTE=/^[A-Za-z0-9._:-]{1,128}$/;
  const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
  function bytes(value){
    if(value instanceof ArrayBuffer)return new Uint8Array(value);
    if(ArrayBuffer.isView(value))return new Uint8Array(value.buffer,value.byteOffset,value.byteLength);
    throw new TypeError('Expected bytes');
  }
  function headerObject(header){
    if(!header || typeof header!=='object' || Array.isArray(header) || !['upload','voice_audio','download_chunk'].includes(header.t))throw new Error('Invalid frame header');
    for(const value of Object.values(header))if(!['string','number','boolean'].includes(typeof value) || (typeof value==='number'&&!Number.isFinite(value)))throw new Error('Invalid header field');
    if(header.t==='download_chunk'){
      const fields=['t','to','reqId','seq','offset','last'];
      if(!fields.every(k=>Object.hasOwn(header,k))||Object.keys(header).some(k=>!fields.includes(k))||
        typeof header.to!=='string'||!ROUTE.test(header.to)||typeof header.reqId!=='string'||!ROUTE.test(header.reqId)||
        !Number.isSafeInteger(header.seq)||header.seq<0||!Number.isSafeInteger(header.offset)||header.offset<0||typeof header.last!=='boolean')throw new Error('Invalid download header');
    }
    if(header.t==='voice_audio'){
      const common=['t','version','kind','reqId','voiceId','agentEpoch','requestId','seq','rawBytes','compression'];
      const required=common.concat(header.kind==='asr'?['sessionToken','codec','sampleRate','channels','last']:['to','mime']);
      const allowed=required.concat(header.kind==='asr'?['from','source']:[]);
      const valid=header.version===1&&['asr','tts'].includes(header.kind)&&required.every(key=>Object.hasOwn(header,key))&&Object.keys(header).every(key=>allowed.includes(key))&&
        [header.reqId,header.voiceId,header.requestId].every(value=>typeof value==='string'&&UUID.test(value))&&typeof header.agentEpoch==='string'&&/^[A-Za-z0-9_-]{1,128}$/.test(header.agentEpoch)&&
        Number.isSafeInteger(header.seq)&&header.seq>=0&&Number.isSafeInteger(header.rawBytes)&&header.rawBytes>0;
      if(!valid)throw new Error('Invalid voice header');
      if(header.kind==='asr'){
        if(typeof header.sessionToken!=='string'||!HEX.test(header.sessionToken)||header.compression!=='gzip'||header.codec!=='pcm_s16le'||header.sampleRate!==16000||header.channels!==1||typeof header.last!=='boolean'||
          header.seq>=3000||header.rawBytes%2||header.rawBytes>32768||(!header.last&&header.rawBytes<3200)||
          (Object.hasOwn(header,'from')&&(typeof header.from!=='string'||!ROUTE.test(header.from)))||
          (Object.hasOwn(header,'source')&&(typeof header.source!=='string'||!HEX.test(header.source))))throw new Error('Invalid recognition header');
      }else if(typeof header.to!=='string'||!ROUTE.test(header.to)||
        !(header.mime==='audio/mpeg'&&header.compression==='none'&&header.rawBytes<=MAX_AUDIO_BYTES || header.mime==='audio/wav'&&header.compression==='gzip'&&header.rawBytes<=32768))throw new Error('Invalid synthesis header');
    }
    return header;
  }
  function checkBody(header,body){
    if(body.length>MAX_PAYLOAD_BYTES || header.t==='voice_audio'&&(!body.length||body.length>MAX_AUDIO_BYTES||header.compression==='none'&&body.length!==header.rawBytes))throw new RangeError('Invalid frame body');
  }
  function encodePrefix(header){
    const json=encoder.encode(JSON.stringify(headerObject(header))),limit=header.t==='voice_audio'?MAX_AUDIO_HEADER_BYTES:MAX_HEADER_BYTES;
    if(json.length>limit)throw new RangeError('Header too large');
    const out=new Uint8Array(8+json.length);out.set([84,84,66,49]);new DataView(out.buffer).setUint32(4,json.length,false);out.set(json,8);return out;
  }
  function encodeFrame(header,payload){
    const body=bytes(payload),prefix=encodePrefix(header);checkBody(header,body);
    const out=new Uint8Array(prefix.length+body.length);out.set(prefix);out.set(body,prefix.length);return out;
  }
  function decodeFrame(value){
    const raw=bytes(value);
    if(raw.length<8 || raw.length>MAX_FRAME_BYTES || raw[0]!==84 || raw[1]!==84 || raw[2]!==66 || raw[3]!==49)throw new Error('Invalid frame');
    const length=new DataView(raw.buffer,raw.byteOffset,raw.byteLength).getUint32(4,false);
    if(!length || length>MAX_HEADER_BYTES || 8+length>raw.length || raw.length-8-length>MAX_PAYLOAD_BYTES)throw new Error('Invalid frame length');
    const header=headerObject(JSON.parse(decoder.decode(raw.subarray(8,8+length))));
    if(header.t==='voice_audio'&&length>MAX_AUDIO_HEADER_BYTES)throw new RangeError('Header too large');
    const payload=raw.subarray(8+length);checkBody(header,payload);return {header,payload};
  }
  function uint(value,max=Number.MAX_SAFE_INTEGER){if(!Number.isSafeInteger(value)||value<0||value>max)throw new RangeError('Invalid unsigned integer');return value;}
  function u64(view,offset,value){uint(value);view.setUint32(offset,Math.floor(value/4294967296),false);view.setUint32(offset+4,value%4294967296,false);}
  function hexToBytes(value){
    if(typeof value!=='string'||!/^[a-f0-9]{64}$/.test(value))throw new Error('Invalid SHA256');
    const out=new Uint8Array(32);for(let i=0;i<32;i++)out[i]=parseInt(value.slice(i*2,i*2+2),16);return out;
  }
  function bytesToHex(value){return Array.from(bytes(value),b=>b.toString(16).padStart(2,'0')).join('');}
  function hashBytes(value){const out=typeof value==='string'?hexToBytes(value):bytes(value);if(out.length!==32)throw new Error('Invalid SHA256');return out;}
  function chainStartBytes(size,chunkSize=MAX_PAYLOAD_BYTES){
    uint(chunkSize,MAX_PAYLOAD_BYTES);if(!chunkSize)throw new RangeError('Invalid chunk size');
    const out=new Uint8Array(17),view=new DataView(out.buffer);out.set([84,84,85,80,49]);u64(view,5,size);view.setUint32(13,chunkSize,false);return out;
  }
  function chainNextBytes(previousHash,offset,length,chunkHash){
    const out=new Uint8Array(76),view=new DataView(out.buffer);out.set(hashBytes(previousHash));u64(view,32,offset);
    view.setUint32(40,uint(length,MAX_PAYLOAD_BYTES),false);out.set(hashBytes(chunkHash),44);return out;
  }
  return Object.freeze({MAX_HEADER_BYTES,MAX_PAYLOAD_BYTES,MAX_FRAME_BYTES,MAX_AUDIO_HEADER_BYTES,MAX_AUDIO_BYTES,encodePrefix,encodeFrame,decodeFrame,chainStartBytes,chainNextBytes,hexToBytes,bytesToHex});
});
