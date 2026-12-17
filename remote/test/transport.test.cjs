'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const load=()=>require('../web/transport');
const voiceId=()=>crypto.randomUUID();
const audioHeader=(kind='asr',extra={})=>({t:'voice_audio',version:1,kind,reqId:voiceId(),voiceId:voiceId(),agentEpoch:'fixture-epoch',requestId:voiceId(),seq:0,
 ...(kind==='asr'?{sessionToken:'a'.repeat(64),compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1,rawBytes:3200,last:false}:{to:'p0123456789',mime:'audio/mpeg',compression:'none',rawBytes:3}),...extra});
function uncheckedFrame(header,body=Uint8Array.of(1),padding=0){const json=Buffer.from(JSON.stringify(header)+' '.repeat(padding)),out=Buffer.alloc(8+json.length+body.length);out.write('TTB1');out.writeUInt32BE(json.length,4);json.copy(out,8);out.set(body,8+json.length);return out;}
test('voice codec preserves gzip/MP3 bytes and prefix rebuilding never treats an empty body as audio',()=>{
 const c=load();for(const header of [audioHeader(),audioHeader('tts'),audioHeader('tts',{mime:'audio/wav',compression:'gzip',rawBytes:32768})]){
  const body=Uint8Array.of(1,2,3),frame=c.encodeFrame(header,body),out=c.decodeFrame(frame);assert.deepEqual(out.header,header);assert.equal(out.payload.buffer,frame.buffer);assert.deepEqual([...out.payload],[1,2,3]);
  const prefix=c.encodePrefix(header),rebuilt=Buffer.concat([prefix,body]);assert.deepEqual(c.decodeFrame(rebuilt).header,header);assert.throws(()=>c.decodeFrame(prefix));assert.throws(()=>c.encodeFrame(header,new Uint8Array()));
 }
});
test('voice headers reject extra fields, wrong direction metadata, invalid identities and PCM ranges',()=>{
 const c=load(),asr=audioHeader(),tts=audioHeader('tts');
 for(const header of [{...asr,extra:true},{...asr,to:'p123'},{...asr,version:2},{...asr,seq:3000},{...asr,reqId:'bad'},{...asr,sessionToken:'bad'},
  {...asr,agentEpoch:''},{...asr,rawBytes:1},{...asr,rawBytes:32770},{...asr,rawBytes:3198},{...asr,last:1},{...asr,channels:2},{...asr,sampleRate:48000},
  {...tts,sessionToken:'b'.repeat(64)},{...tts,source:'b'.repeat(64)},{...tts,from:'p123'},{...tts,to:''},{...tts,mime:'audio/ogg'},{...tts,mime:'audio/wav',compression:'none'}]){
  assert.throws(()=>c.decodeFrame(uncheckedFrame(header)));assert.throws(()=>c.encodeFrame(header,Uint8Array.of(1,2,3)));
 }
 assert.equal(c.decodeFrame(c.encodeFrame(audioHeader('asr',{rawBytes:2,last:true}),Uint8Array.of(1))).header.rawBytes,2);
});
test('voice payload/header wire caps and uncompressed MP3 size are checked on reception',()=>{
 const c=load(),header=audioHeader('tts',{rawBytes:65536});assert.equal(c.decodeFrame(c.encodeFrame(header,new Uint8Array(65536))).payload.length,65536);
 for(const frame of [uncheckedFrame(audioHeader(),new Uint8Array(65537)),uncheckedFrame(audioHeader('tts'),new Uint8Array(4)),uncheckedFrame(audioHeader(),Uint8Array.of(1),2048)])assert.throws(()=>c.decodeFrame(frame));
 assert.throws(()=>c.encodeFrame(header,new Uint8Array(65537)));
 const asr=audioHeader('asr',{from:'p0123456789',source:'c'.repeat(64)});assert.deepEqual(c.decodeFrame(c.encodeFrame(asr,Uint8Array.of(1))).header,asr);
});
test('TTB1 round trip preserves arbitrary bytes without base64 and returns a payload view',()=>{
 const c=load(),header={t:'upload',id:'upload-1',seq:0,offset:0,last:true},payload=Uint8Array.of(0,255,128,34,10);
 const frame=c.encodeFrame(header,payload),decoded=c.decodeFrame(frame);
 assert.deepEqual(decoded.header,header);assert.deepEqual([...decoded.payload],[...payload]);assert.equal(decoded.payload.buffer,frame.buffer);
 assert.equal(Buffer.from(frame.subarray(0,4)).toString(),'TTB1');assert.equal(frame.length,8+Buffer.byteLength(JSON.stringify(header))+payload.length);
});
test('TTB1 accepts the exact header/payload limits and rejects overflow',()=>{
 const c=load(),base={t:'upload',pad:''};base.pad='x'.repeat(8192-Buffer.byteLength(JSON.stringify(base)));
 assert.equal(c.encodeFrame(base,new Uint8Array(524288)).length,532488);
 assert.throws(()=>c.encodeFrame({...base,pad:base.pad+'x'},new Uint8Array()));
 assert.throws(()=>c.encodeFrame({t:'upload'},new Uint8Array(524289)));
});
test('TTB1 rejects magic, truncated headers, malformed UTF8, non-object and nested headers',()=>{
 const c=load(),frame=c.encodeFrame({t:'upload'},new Uint8Array());
 const wrong=frame.slice();wrong[0]=0;assert.throws(()=>c.decodeFrame(wrong));
 assert.throws(()=>c.decodeFrame(frame.subarray(0,10)));
 const bad=frame.slice();bad[9]=255;assert.throws(()=>c.decodeFrame(bad));
 for(const header of [null,[],{t:'other'},{t:'upload',x:{}},{t:'upload',n:Infinity}])assert.throws(()=>c.encodeFrame(header,new Uint8Array()));
});
test('TTB1 respects nonzero TypedArray offsets and rejects trailing oversized payload',()=>{
 const c=load(),frame=c.encodeFrame({t:'upload'},Uint8Array.of(7));
 const outer=new Uint8Array(frame.length+8);outer.set(frame,4);assert.equal(c.decodeFrame(outer.subarray(4,-4)).payload[0],7);
 assert.throws(()=>c.decodeFrame(new Uint8Array()));
 const large=new Uint8Array(frame.length+524288);large.set(frame);assert.throws(()=>c.decodeFrame(large));
});
test('chain bytes match explicit network-order SHA256 vectors including empty files',()=>{
 const c=load(),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
 assert.equal(Buffer.from(c.chainStartBytes(0)).toString('hex'),'5454555031000000000000000000080000');
 const start=c.chainStartBytes(524289),expected=Buffer.from('5454555031000000000008000100080000','hex');assert.deepEqual(Buffer.from(start),expected);
 const prev=hash(start),part=hash(Buffer.from('abc')),next=c.chainNextBytes(prev,524288,3,part);
 assert.equal(Buffer.from(next).toString('hex'),prev+'000000000008000000000003'+part);
 assert.equal(c.bytesToHex(c.hexToBytes(part)),part);
 for(const n of [-1,1.5,Number.MAX_SAFE_INTEGER+1])assert.throws(()=>c.chainStartBytes(n));
 assert.throws(()=>c.chainNextBytes('bad',0,3,part));assert.throws(()=>c.chainNextBytes(prev,0,524289,part));
});
test('the same UMD implementation works without Node globals in a browser realm',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../web/transport.js'),'utf8'),context={TextEncoder,TextDecoder,Uint8Array,ArrayBuffer,DataView};
 vm.runInNewContext(source,context);assert.ok(context.TTTransport);const c=context.TTTransport;
 const out=c.decodeFrame(c.encodeFrame({t:'upload',id:'浏览器'},Uint8Array.of(12)));
 assert.equal(out.header.id,'浏览器');assert.equal(out.payload[0],12);assert.equal(c.chainStartBytes(0).length,17);
 const voice=audioHeader('tts'),audio=c.decodeFrame(c.encodeFrame(voice,Uint8Array.of(1,2,3)));assert.equal(audio.header.requestId,voice.requestId);assert.deepEqual([...audio.payload],[1,2,3]);assert.equal(c.encodePrefix(voice).length,audio.payload.byteOffset);
});
