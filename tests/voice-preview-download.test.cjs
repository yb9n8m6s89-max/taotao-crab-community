'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{EventEmitter}=require('node:events');
const modulePath=path.join(__dirname,'../src/voice/preview-download.js');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function wav(){const b=Buffer.alloc(364);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(16000,24);b.writeUInt32LE(32000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(320,40);return b;}
function mp3(){const frame=Buffer.alloc(417);frame.set([0xff,0xfb,0x90,0]);return Buffer.concat([frame,frame]);}
function fixture(extra={}){
  assert.ok(fs.existsSync(modulePath),'safe preview downloader must exist');
  const calls=[],dns=[];let timer,clears=0;
  const lookup=async(...args)=>(dns.push(args),[{address:'8.8.8.8',family:4},{address:'2001:4860:4860::8888',family:6}]);
  const request=(options,callback)=>{const req=new EventEmitter();req.destroy=()=>{req.destroyed=true;};req.end=()=>{};calls.push({options,callback,req});return req;};
  const download=require(modulePath).createPreviewDownloader({lookup,request,setTimer:fn=>(timer=fn,1),clearTimer:()=>clears++,...extra});
  const response=({status=200,headers={'content-type':'audio/wav'},bytes=wav(),end=true}={})=>{const call=calls.at(-1),res=new EventEmitter();res.statusCode=status;res.headers=headers;res.destroy=()=>{res.destroyed=true;};call.callback(res);if(bytes){res.emit('data',bytes);if(end){res.complete=true;res.emit('end');}}return res;};
  return {download,calls,dns,response,timeout:()=>timer(),clears:()=>clears};
}
const safeError=e=>(assert.match(e.code,/^VOICE_/),assert.doesNotMatch(e.message,/https:|cdn|secret|8\.8|private|EACCES/),true);
test('downloads only pinned public HTTPS, retains TLS hostname checks and sends no platform credentials',async()=>{
  const h=fixture(),pending=h.download('https://cdn.example/audio?signature=private-secret');await tick();assert.equal(h.dns.length,1);assert.equal(h.dns[0][1].all,true);
  const opts=h.calls[0].options;assert.equal(opts.hostname,'cdn.example');assert.equal(opts.servername,'cdn.example');assert.equal(opts.port,443);assert.equal(opts.agent,false);assert.equal(opts.rejectUnauthorized,true);assert.equal(opts.method,'GET');assert.equal(opts.path,'/audio?signature=private-secret');
  assert.deepEqual(Object.keys(opts.headers).sort(),['Accept','Accept-Encoding']);let pinned;opts.lookup('cdn.example',{},(...args)=>pinned=args);assert.deepEqual(pinned,[null,'8.8.8.8',4]);assert.equal(h.dns.length,1);assert.equal(typeof opts.checkServerIdentity,'function');
  h.response();const result=await pending;assert.equal(result.mime,'audio/wav');assert.deepEqual(Buffer.from(result.bytes),wav());assert.deepEqual(Object.keys(result).sort(),['bytes','mime']);assert.equal(h.clears(),1);
});
test('bad URL, credentials, fragments and unsafe literal IPv4/IPv6 never reach DNS or HTTPS',async()=>{
  const h=fixture();for(const url of ['http://cdn.example/a','file:///etc/passwd','https://user:secret@cdn.example/a','https://@cdn.example/a','https://cdn.example:8443/a','https://cdn.example/a#','https://cdn.example/a#x','https://127.1/a','https://0177.0.0.1/a','https://2130706433/a','https://0x7f000001/a','https://[::1]/a','https://[::ffff:8.8.8.8]/a','https://[64:ff9b::808:808]/a','https://[64:ff9b:1::1]/a','https://[2001::808:808]/a','https://[2001:db8::1]/a','https://[2002:808:808::1]/a','https://[fc00::1]/a','https://[ff02::1]/a','https://[3fff::1]/a','https://cdn.example\\@127.0.0.1/a','https://cdn.example/\nsecret'])await assert.rejects(h.download(url),safeError);
  assert.equal(h.calls.length,0);assert.equal(h.dns.length,0);
});
test('every DNS answer must be public and well formed, with no retry to another address',async()=>{
  for(const address of ['0.0.0.0','10.0.0.1','100.64.0.1','127.0.0.1','169.254.169.254','172.31.1.1','192.0.0.8','192.0.2.1','192.168.1.1','198.18.0.1','198.51.100.1','203.0.113.1','224.0.0.1','255.255.255.255','::1','fe80::1','2001::1','2001:db8::1','3ffe::1']){
    const h=fixture({lookup:async()=>[{address:'8.8.8.8',family:4},{address,family:address.includes(':')?6:4}]});await assert.rejects(h.download('https://cdn.example/a'),safeError);assert.equal(h.calls.length,0);
  }
  for(const answers of [[],[{address:'8.8.8.8',family:6}],Array(65).fill({address:'8.8.8.8',family:4})]){const h=fixture({lookup:async()=>answers});await assert.rejects(h.download('https://cdn.example/a'),safeError);assert.equal(h.calls.length,0);}
});
test('public IP literals are pinned without DNS and TLS still verifies the original IP',async()=>{
  const h=fixture(),p=h.download('https://8.8.8.8/audio');await tick();assert.equal(h.dns.length,0);assert.equal(h.calls[0].options.hostname,'8.8.8.8');assert.equal(h.calls[0].options.servername,'');h.response();await p;
});
test('redirect, auth errors, encoding, nonaudio MIME and excessive length fail closed',async()=>{
  for(const opts of [{status:302,headers:{location:'https://127.0.0.1/private'}},{status:403},{headers:{'content-type':'text/html'}},{headers:{'content-encoding':'gzip'}},{headers:{'content-length':'8388609'}},{headers:{'content-length':'1e3'}},{headers:{'content-length':'2'}}]){
    const h=fixture(),p=h.download('https://cdn.example/a');await tick();const res=h.response(opts);await assert.rejects(p,safeError);assert.equal(res.destroyed,true);assert.equal(h.calls.length,1);
  }
});
test('complete WAV and MP3 frames determine MIME rather than trusting headers or filename',async()=>{
  for(const [bytes,mime,headers]of [[wav(),'audio/wav',{'content-type':'application/octet-stream'}],[mp3(),'audio/mpeg',{'content-type':'audio/mpeg'}],[Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\0','binary'),mp3()]),'audio/mpeg',{}]]){
    const h=fixture(),p=h.download('https://cdn.example/not-an-extension');await tick();h.response({bytes,headers});assert.equal((await p).mime,mime);
  }
});
test('malformed WAV, forged signatures and incomplete or mixed MP3 frames are rejected',async()=>{
  const badWav=wav();badWav.writeUInt32LE(1,28);const badFrame=mp3();badFrame[419]=0x94;
  for(const bytes of [Buffer.from('<html>private-secret</html>'),Buffer.from('RIFFaaaaWAVE'),badWav,wav().subarray(0,363),Buffer.concat([wav(),Buffer.from('x')]),Buffer.from([255,251,144,0]),mp3().subarray(0,833),badFrame,Buffer.concat([mp3(),Buffer.from('<script>')]),Buffer.from('ID3\x04\0\0\x7f\x7f\x7f\x7f','binary')]){
    const h=fixture(),p=h.download('https://cdn.example/a');await tick();h.response({bytes});await assert.rejects(p,safeError);
  }
});
test('wire bytes enforce the cap even without content-length and partial network failures never return audio',async()=>{
  for(const mode of ['limit','aborted','error','close']){const h=fixture({maxBytes:512}),p=h.download('https://cdn.example/a');await tick();const res=h.response({bytes:Buffer.alloc(mode==='limit'?513:12),end:false});if(mode==='aborted')res.emit('aborted');if(mode==='error')res.emit('error',Error('private EACCES secret'));if(mode==='close')res.emit('close');await assert.rejects(p,safeError);assert.equal(h.calls[0].req.destroyed,true);}
});
test('cancel and deadline cover pending DNS, and late DNS cannot create a connection',async()=>{
  for(const mode of ['cancel','timeout']){let resolve;const ac=new AbortController(),h=fixture({lookup:()=>new Promise(r=>resolve=r)}),p=h.download('https://cdn.example/a',{signal:ac.signal});await tick();if(mode==='cancel')ac.abort();else h.timeout();await assert.rejects(p,e=>e.code===(mode==='cancel'?'VOICE_CANCELLED':'VOICE_TIMEOUT'));resolve([{address:'8.8.8.8',family:4}]);await tick();assert.equal(h.calls.length,0);assert.equal(h.clears(),1);}
});
test('cancel and deadline destroy pending HTTPS/body and ignore late completion',async()=>{
  for(const mode of ['cancel','timeout']){const ac=new AbortController(),h=fixture(),p=h.download('https://cdn.example/a',{signal:ac.signal});await tick();const res=h.response({bytes:Buffer.from('RIFF'),end:false});if(mode==='cancel')ac.abort();else h.timeout();await assert.rejects(p,e=>e.code===(mode==='cancel'?'VOICE_CANCELLED':'VOICE_TIMEOUT'));res.emit('data',wav());res.emit('end');res.emit('error',Error('late private'));assert.equal(res.destroyed,true);assert.equal(h.calls[0].req.destroyed,true);}
});
test('already cancelled requests, lookup errors and synchronous socket errors expose only fixed failures',async()=>{
  const ac=new AbortController();ac.abort();const h=fixture();await assert.rejects(h.download('https://cdn.example/a',{signal:ac.signal}),e=>e.code==='VOICE_CANCELLED');assert.equal(h.dns.length,0);
  for(const changes of [{lookup:async()=>{throw Error('private dns');}},{request:()=>{throw Error('private tls');}}])await assert.rejects(fixture(changes).download('https://cdn.example/a'),safeError);
});
test('high-bit lookalike magic bytes cannot masquerade as WAV or ID3',async()=>{
  const fakeWav=wav();fakeWav[0]|=0x80;const fakeTag=Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\0','binary'),mp3()]);fakeTag[0]|=0x80;
  for(const bytes of [fakeWav,fakeTag]){const h=fixture(),p=h.download('https://cdn.example/a');await tick();h.response({bytes});await assert.rejects(p,safeError);}
});
