'use strict';
const https=require('node:https'),dns=require('node:dns').promises,tls=require('node:tls');
const {isIP,BlockList}=require('node:net');
const MAX_BYTES=8*1024*1024;
const MESSAGES={VOICE_PREVIEW_UNAVAILABLE:'此音色暂未提供可用的训练试听，请刷新状态后重试',VOICE_AUDIO_LIMIT:'语音数据超出安全限制',VOICE_CANCELLED:'已取消本轮语音',VOICE_TIMEOUT:'豆包语音请求超时'};
const failure=(code='VOICE_PREVIEW_UNAVAILABLE')=>Object.assign(new Error(MESSAGES[code]),{code});
const ensure=(condition,code)=>{if(!condition)throw failure(code);};
const blocked4=new BlockList(),blocked6=new BlockList(),global6=new BlockList();
// Conservative public-unicast policy, including documentation, transition and special-use ranges.
for(const [address,prefix]of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['192.175.48.0',24],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',4],['240.0.0.0',4]])blocked4.addSubnet(address,prefix,'ipv4');
global6.addSubnet('2000::',3,'ipv6');
for(const [address,prefix]of [['2001::',23],['2001:db8::',32],['2002::',16],['3ffe::',16],['3fff::',20]])blocked6.addSubnet(address,prefix,'ipv6');
function publicAddress(address){
  if(typeof address!=='string'||address.includes('%'))return false;
  const family=isIP(address);return family===4?!blocked4.check(address,'ipv4'):family===6&&global6.check(address,'ipv6')&&!blocked6.check(address,'ipv6');
}
function destination(value){
  ensure(typeof value==='string'&&value.length<=8192&&/^https:\/\//i.test(value)&&!/[\x00-\x20\x7f\\#]/u.test(value));
  const url=new URL(value),authority=value.slice(value.indexOf('//')+2).split(/[/?]/,1)[0];
  ensure(url.protocol==='https:'&&!url.username&&!url.password&&!authority.includes('@')&&(!url.port||url.port==='443'));
  const hostname=url.hostname.replace(/^\[|\]$/g,'');
  if(isIP(hostname))ensure(publicAddress(hostname));
  else ensure(hostname.length<=253&&hostname.includes('.')&&hostname.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part)));
  return {url,hostname};
}
function wav(bytes){
  ensure(bytes.length>=44&&bytes.toString('latin1',0,4)==='RIFF'&&bytes.readUInt32LE(4)===bytes.length-8&&bytes.toString('latin1',8,12)==='WAVE');
  let offset=12,format=null,data=null,chunks=0;
  while(offset<bytes.length){
    ensure(++chunks<=128&&offset+8<=bytes.length);const type=bytes.toString('latin1',offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size;ensure(end<=bytes.length);
    if(type==='fmt '){
      ensure(!format&&(size===16||size===18)&&bytes.readUInt16LE(start)===1&&(size!==18||bytes.readUInt16LE(start+16)===0));
      const channels=bytes.readUInt16LE(start+2),rate=bytes.readUInt32LE(start+4),bits=bytes.readUInt16LE(start+14),align=bytes.readUInt16LE(start+12);
      ensure([1,2].includes(channels)&&rate>=8000&&rate<=96000&&[8,16,24,32].includes(bits)&&align===channels*bits/8&&bytes.readUInt32LE(start+8)===rate*align);format={align};
    }
    if(type==='data'){ensure(data===null&&format&&size>0&&size%format.align===0);data=size;}
    offset=end+(size%2);
  }
  ensure(offset===bytes.length&&format&&data!==null);return 'audio/wav';
}
function mp3(bytes){
  let offset=0,end=bytes.length,frames=0,signature=null,reservoir=0;
  if(bytes.toString('latin1',0,3)==='ID3'){
    ensure(bytes.length>=10&&[3,4].includes(bytes[3])&&bytes[4]!==255&&(bytes[5]&(bytes[3]===3?0x1f:0x0f))===0);
    ensure([6,7,8,9].every(i=>bytes[i]<128));const length=bytes[6]*2097152+bytes[7]*16384+bytes[8]*128+bytes[9];ensure(length<=1024*1024);offset=10+length;
    if(bytes[3]===4&&(bytes[5]&0x10)){ensure(offset+10<=end&&bytes.toString('latin1',offset,offset+3)==='3DI'&&bytes.subarray(3,10).equals(bytes.subarray(offset+3,offset+10)));offset+=10;}
    ensure(offset<end);
  }
  if(end-offset>=128&&bytes.toString('latin1',end-128,end-125)==='TAG')end-=128;
  while(offset<end){
    ensure(offset+4<=end&&bytes[offset]===255&&(bytes[offset+1]&0xe0)===0xe0);
    const version=(bytes[offset+1]>>3)&3,layer=(bytes[offset+1]>>1)&3,index=bytes[offset+2]>>4,rateIndex=(bytes[offset+2]>>2)&3,channels=(bytes[offset+3]>>6)===3?1:2;
    ensure(version!==1&&layer===1&&index>0&&index<15&&rateIndex<3&&(bytes[offset+3]&3)!==2);
    const rate=[44100,48000,32000][rateIndex]/(version===3?1:version===2?2:4),bitrates=version===3?[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320]:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160];
    const length=Math.floor((version===3?144:72)*bitrates[index]*1000/rate)+((bytes[offset+2]>>1)&1),header=4+((bytes[offset+1]&1)?0:2),side=version===3?(channels===1?17:32):(channels===1?9:17),key=version+':'+rate+':'+channels;
    ensure(length>=header+side&&offset+length<=end&&(!signature||key===signature));signature=key;
    const back=version===3?(bytes[offset+header]<<1)|(bytes[offset+header+1]>>7):bytes[offset+header];ensure(back<=reservoir);
    reservoir=Math.min(version===3?511:255,reservoir+length-header-side);offset+=length;frames++;
  }
  ensure(offset===end&&frames>=2);return 'audio/mpeg';
}
function audioMime(bytes){return bytes.toString('latin1',0,4)==='RIFF'?wav(bytes):mp3(bytes);}

function createPreviewDownloader({lookup=(...args)=>dns.lookup(...args),request=(...args)=>https.request(...args),timeoutMs=15000,maxBytes=MAX_BYTES,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  ensure([lookup,request,setTimer,clearTimer].every(fn=>typeof fn==='function')&&Number.isInteger(timeoutMs)&&timeoutMs>0&&timeoutMs<=60000&&Number.isInteger(maxBytes)&&maxBytes>=44&&maxBytes<=MAX_BYTES);
  return function download(value,{signal}={}){
    return new Promise((resolve,reject)=>{
      let requestHandle,response,timer,done=false,buffer=null,total=0,declared=null;
      const destroy=object=>{try{object?.destroy();}catch{}};
      function finish(error,result){
        if(done)return;done=true;try{clearTimer(timer);}catch{}signal?.removeEventListener('abort',abort);buffer?.fill(0);buffer=null;
        destroy(response);destroy(requestHandle);if(error)reject(error);else resolve(result);
      }
      const fail=code=>finish(failure(code));
      function abort(){fail('VOICE_CANCELLED');}
      function receive(res){
        // Keep an error listener even after cancellation: late socket errors must stay handled.
        res.on('error',()=>fail());if(done){destroy(res);return;}response=res;
        try{
          ensure(res.statusCode===200);const headers=res.headers||{},encoding=headers['content-encoding'],type=headers['content-type'];
          ensure(encoding===undefined||encoding==='identity');
          ensure(type===undefined||typeof type==='string'&&['audio/mpeg','audio/mp3','audio/wav','audio/x-wav','audio/wave','audio/vnd.wave','application/octet-stream'].includes(type.split(';',1)[0].trim().toLowerCase()));
          if(headers['content-length']!==undefined){ensure(typeof headers['content-length']==='string'&&/^\d+$/.test(headers['content-length']));declared=Number(headers['content-length']);ensure(Number.isSafeInteger(declared)&&declared<=maxBytes,'VOICE_AUDIO_LIMIT');}
          buffer=Buffer.alloc(maxBytes);
          res.on('data',chunk=>{if(done)return;try{ensure(chunk instanceof Uint8Array);ensure(total+chunk.byteLength<=maxBytes,'VOICE_AUDIO_LIMIT');buffer.set(chunk,total);total+=chunk.byteLength;}catch(error){fail(error?.code==='VOICE_AUDIO_LIMIT'?error.code:undefined);}});
          res.on('aborted',()=>fail());res.on('close',()=>{if(!done)fail();});
          res.on('end',()=>{if(done)return;try{ensure(total>0&&(declared===null||declared===total));const bytes=buffer.subarray(0,total),mime=audioMime(bytes);finish(null,{bytes:Uint8Array.from(bytes),mime});}catch{fail();}});
        }catch(error){fail(error?.code==='VOICE_AUDIO_LIMIT'?error.code:undefined);}
      }
      async function begin(){
        try{
          if(signal?.aborted){abort();return;}const {url,hostname}=destination(value);
          signal?.addEventListener('abort',abort,{once:true});timer=setTimer(()=>fail('VOICE_TIMEOUT'),timeoutMs);
          const family=isIP(hostname),answers=family?[{address:hostname,family}]:await lookup(hostname,{all:true,verbatim:true});if(done)return;
          ensure(Array.isArray(answers)&&answers.length>0&&answers.length<=64&&answers.every(item=>item&&isIP(item.address)===item.family&&[4,6].includes(item.family)&&publicAddress(item.address)));
          const pinned={...answers[0]},options={protocol:'https:',hostname,port:443,method:'GET',path:url.pathname+url.search,headers:{Accept:'audio/mpeg, audio/wav','Accept-Encoding':'identity'},agent:false,maxHeaderSize:16384,
            family:pinned.family,autoSelectFamily:false,servername:family?'':hostname,rejectUnauthorized:true,checkServerIdentity:(_host,cert)=>tls.checkServerIdentity(hostname,cert),
            lookup:(_host,opts,callback)=>{if(typeof opts==='function'){callback=opts;opts={};}if(done){callback(failure('VOICE_CANCELLED'));return;}if(opts?.all)callback(null,[{address:pinned.address,family:pinned.family}]);else callback(null,pinned.address,pinned.family);}};
          requestHandle=request(options,receive);requestHandle.on('error',()=>fail());if(done){destroy(requestHandle);return;}requestHandle.end();
        }catch{fail();}
      }
      begin();
    });
  };
}
module.exports={createPreviewDownloader};
