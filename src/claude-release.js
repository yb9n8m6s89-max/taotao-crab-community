'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{execFile}=require('node:child_process');
const RELEASE_ORIGIN='https://downloads.claude.ai/claude-code-releases';
const VERSION=/^\d+\.\d+\.\d+$/;
// 从官方签名清单校验过的原生发行文件确认的发布者；不能只信任任意有效代码签名。
const MAC_REQUIREMENT='=identifier "com.anthropic.claude-code" and anchor apple generic and certificate leaf[subject.OU] = "Q6L2SF6YDW"';
const failure=code=>Object.assign(new Error(code),{code});
async function verifyMacBinary(file){
  if(process.platform!=='darwin')throw failure('CLI_PLATFORM_UNSUPPORTED');
  await new Promise((resolve,reject)=>execFile('/usr/bin/codesign',['--verify','--strict','-R',MAC_REQUIREMENT,file],{timeout:15000,maxBuffer:65536},e=>e?reject(failure('CLI_SIGNATURE_INVALID')):resolve()));
}
async function readLimited(response,max,signal){
  const chunks=[];let size=0;
  for await(const chunk of response.body){signal?.throwIfAborted();const data=Buffer.from(chunk);size+=data.length;if(size>max)throw failure('CLI_DOWNLOAD_TOO_LARGE');chunks.push(data);}
  return Buffer.concat(chunks);
}
async function downloadRelease({version,destination,platform=process.platform+'-'+process.arch,fetchImpl=fetch,verify=verifyMacBinary,signal}={}){
  if(!VERSION.test(version||'')||!['darwin-arm64','darwin-x64'].includes(platform)||typeof destination!=='string'||!path.isAbsolute(destination))throw failure('CLI_RELEASE_INVALID');
  const signals=ms=>AbortSignal.any([signal,AbortSignal.timeout(ms)].filter(Boolean));
  let fd,created=false;
  try{
    signal?.throwIfAborted();
    const metaSignal=signals(15000),meta=await fetchImpl(RELEASE_ORIGIN+'/'+version+'/manifest.json',{redirect:'error',credentials:'omit',signal:metaSignal,headers:{accept:'application/json'}});
    if(!meta.ok||!meta.body)throw failure('CLI_MANIFEST_UNAVAILABLE');
    let manifest;try{manifest=JSON.parse((await readLimited(meta,65536,metaSignal)).toString('utf8'));}catch(e){if(e.code==='CLI_DOWNLOAD_TOO_LARGE')throw e;throw failure('CLI_MANIFEST_INVALID');}
    const entry=manifest.platforms?.[platform];
    if(manifest.version!==version||!entry||!Number.isSafeInteger(entry.size)||entry.size<=0||entry.size>512*1024*1024||!/^[a-f0-9]{64}$/.test(entry.checksum||'')||entry.binary!=='claude')throw failure('CLI_MANIFEST_INVALID');
    const payloadSignal=signals(180000),response=await fetchImpl(RELEASE_ORIGIN+'/'+version+'/'+platform+'/claude',{redirect:'error',credentials:'omit',signal:payloadSignal});
    if(!response.ok||!response.body)throw failure('CLI_DOWNLOAD_FAILED');
    fd=fs.openSync(destination,'wx',0o600);created=true;const digest=crypto.createHash('sha256');let size=0;
    for await(const chunk of response.body){payloadSignal.throwIfAborted();const data=Buffer.from(chunk);size+=data.length;if(size>entry.size)throw failure('CLI_DOWNLOAD_TOO_LARGE');digest.update(data);let offset=0;while(offset<data.length)offset+=fs.writeSync(fd,data,offset,data.length-offset);}
    fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(size!==entry.size||digest.digest('hex')!==entry.checksum)throw failure('CLI_CHECKSUM_MISMATCH');
    try{if(await verify(destination)===false)throw failure('CLI_SIGNATURE_INVALID');}catch{throw failure('CLI_SIGNATURE_INVALID');}
    signal?.throwIfAborted();fs.chmodSync(destination,0o700);
    return{version,platform,path:destination,sha256:entry.checksum,size};
  }catch(e){
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
    if(created)try{fs.unlinkSync(destination);}catch{}
    throw typeof e?.code==='string'&&e.code.startsWith('CLI_')?e:failure(e?.name==='AbortError'?'CLI_DOWNLOAD_CANCELLED':'CLI_DOWNLOAD_FAILED');
  }
}
module.exports={downloadRelease,verifyMacBinary,VERSION,RELEASE_ORIGIN,MAC_REQUIREMENT};
