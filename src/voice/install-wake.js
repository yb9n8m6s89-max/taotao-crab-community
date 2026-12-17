'use strict';
// Public, pinned artifacts only. No npm lifecycle hooks or Python installation.
const fs=require('node:fs'),fsp=fs.promises,path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process'),{promisify}=require('node:util');const exec=promisify(execFile);
const PACKAGES=[
 ['sherpa-onnx-node','2.0.1','1PSACfQgPXAD7ExwCv1QW09EXTjcNlpZKBqDY+jxSdIzlyOSq0M13SILBoUQUfeJqiTTXnqp6Ha9jjMUQ6efXg=='],
 ['sherpa-onnx-darwin-arm64','2.0.1','agXmbbwiVPUSMViMhWhYAt59iG21ui7x6HxQFU35XzHOfQe9x6Pg9V160Pzak/66x0ePMjixsLUtMaaUrLfCwQ=='],
 ['pinyin-pro','3.29.5','Fk5YoRmtdHqJWqAuzYVG/NzvzeCbaG+ZEwbY6Nbps3QAIrvQQEtcm49frcyCM8i2b5najnzPDtYqrHRYTTiuwQ==']
];
const MODEL_NAME='sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20';
const MODEL_URL=`https://github.com/k2-fsa/sherpa-onnx/releases/download/kws-models/${MODEL_NAME}.tar.bz2`;
const MODEL_SHA256='68447f4fbc67e70eee3a93961f36e81e98f47aef73ce7e7ca00885c6cd3616a6';
async function downloadVerified({url,output,digest,algorithm='sha256',encoding='hex',maxBytes=64*1024*1024,fetch=global.fetch,signal}){
  if(new URL(url).protocol!=='https:')throw Error('HTTPS required');
  const temp=output+'.partial-'+crypto.randomUUID();let file;
  try{
    if(fs.existsSync(output))throw Error('Destination already exists');
    const response=await fetch(url,{signal:signal?AbortSignal.any([signal,AbortSignal.timeout(180000)]):AbortSignal.timeout(180000)});if(!response.ok||!response.body)throw Error('Public download failed');
    file=await fsp.open(temp,'wx',0o600);const hash=crypto.createHash(algorithm);let size=0;
    for await(const chunk of response.body){size+=chunk.byteLength;if(size>maxBytes)throw Error('Download too large');hash.update(chunk);await file.writeFile(chunk);}
    if(hash.digest(encoding)!==digest)throw Error('Artifact checksum mismatch');await file.sync();await file.close();file=null;
    // link is no-clobber; never replace an existing user's file.
    await fsp.link(temp,output);return {size};
  }finally{await file?.close();await fsp.rm(temp,{force:true});}
}
async function walkFiles(root,relative=''){
  const files=[];for(const name of (await fsp.readdir(path.join(root,relative))).sort()){
    const rel=relative?relative+'/'+name:name,full=path.join(root,rel),s=await fsp.lstat(full);
    if(s.isDirectory())files.push(...await walkFiles(root,rel));else if(s.isFile())files.push(rel);else throw Error('Unexpected archive entry');
  }return files;
}
async function safeCopy(source,target,root=source){
  const real=await fsp.realpath(source),base=await fsp.realpath(root);if(real!==base&&!real.startsWith(base+path.sep))throw Error('Archive link escapes directory');
  const s=await fsp.stat(source);if(s.isDirectory()){await fsp.mkdir(target,{recursive:true});for(const name of await fsp.readdir(source))await safeCopy(path.join(source,name),path.join(target,name),root);}
  else if(s.isFile()){await fsp.copyFile(source,target,fs.constants.COPYFILE_EXCL);await fsp.chmod(target,s.mode&0o111?0o755:0o644);}else throw Error('Unexpected archive entry');
}
async function writeManifest(directory,source){const files=[];for(const rel of await walkFiles(directory)){const body=await fsp.readFile(path.join(directory,rel));files.push({path:rel,size:body.length,sha256:crypto.createHash('sha256').update(body).digest('hex')});}await fsp.writeFile(path.join(directory,'wake-manifest.json'),JSON.stringify({version:1,source,files},null,2)+'\n',{mode:0o644,flag:'wx'});}
async function extract(archive,target){
  const {stdout}=await exec('/usr/bin/tar',['-tf',archive],{maxBuffer:1024*1024,timeout:120000});for(const name of stdout.trim().split('\n'))if(path.isAbsolute(name)||name.split('/').includes('..')||name.includes('\\'))throw Error('Unsafe archive path');
  await fsp.mkdir(target);await exec('/usr/bin/tar',['-xf',archive,'-C',target],{maxBuffer:1024*1024,timeout:120000});
}
async function installWake({destination,modelDirectory,fetch=global.fetch,timeoutMs=600000}){
  const signal=AbortSignal.timeout(timeoutMs);
  for(const value of [destination,modelDirectory])if(typeof value!=='string'||!path.isAbsolute(value)||fs.existsSync(value))throw Error('Use new absolute directories');
  await fsp.mkdir(path.dirname(destination),{recursive:true});await fsp.mkdir(path.dirname(modelDirectory),{recursive:true});const archives=destination+'-archives';await fsp.mkdir(archives,{recursive:true});const stage=await fsp.mkdtemp(path.join(path.dirname(destination),'.wake-install-'));
  async function cached(name,options){const output=path.join(archives,name);if(fs.existsSync(output)){const b=await fsp.readFile(output);if(b.length>(options.maxBytes||64*1024*1024)||crypto.createHash(options.algorithm||'sha256').update(b).digest(options.encoding||'hex')!==options.digest)throw Error('Existing cache artifact does not match');}else await downloadVerified({...options,output,fetch,signal});return output;}
  const runtime=path.join(stage,'runtime'),model=path.join(stage,'model');await fsp.mkdir(runtime);await fsp.mkdir(model);
  try{
    for(const [name,version,digest]of PACKAGES){const url=`https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,archive=await cached(name+'.tgz',{url,digest,algorithm:'sha512',encoding:'base64'});const unpack=path.join(stage,name);await extract(archive,unpack);await safeCopy(path.join(unpack,'package'),path.join(runtime,'node_modules',name));}
    await fsp.mkdir(path.join(runtime,'licenses'));
    const license=await cached('sherpa-onnx-LICENSE',{url:'https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/v2.0.1/LICENSE',digest:'cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30',maxBytes:65536});await fsp.copyFile(license,path.join(runtime,'licenses/sherpa-onnx-LICENSE'));
    for(const [name,digest]of [['LICENSE','2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c'],['ThirdPartyNotices.txt','0e07b95f3a8d6230037707c5c4a2b554d12c4cb67369669ac255635528ffcee2']]){const file=await cached('onnxruntime-'+name,{url:'https://raw.githubusercontent.com/microsoft/onnxruntime/v1.28.2/'+name,digest,maxBytes:512*1024});await fsp.copyFile(file,path.join(runtime,'licenses','onnxruntime-'+name));}
    const archive=await cached('model.tar.bz2',{url:MODEL_URL,digest:MODEL_SHA256,maxBytes:32885699});const unpack=path.join(stage,'model-unpack');await extract(archive,unpack);const source=path.join(unpack,MODEL_NAME);
    for(const [from,to]of [['encoder-epoch-13-avg-2-chunk-8-left-64.int8.onnx','encoder.onnx'],['decoder-epoch-13-avg-2-chunk-8-left-64.onnx','decoder.onnx'],['joiner-epoch-13-avg-2-chunk-8-left-64.int8.onnx','joiner.onnx'],['tokens.txt','tokens.txt']])await safeCopy(path.join(source,from),path.join(model,to),source);
    await fsp.copyFile(license,path.join(model,'LICENSE'));
    await fsp.writeFile(path.join(model,'SOURCE.txt'),`Model: ${MODEL_NAME}\n${MODEL_URL}\nSHA256 ${MODEL_SHA256}\nApache-2.0 confirmed by maintainer: https://github.com/k2-fsa/sherpa-onnx/issues/3802#issuecomment-6415898531\n`);
    await writeManifest(runtime,{packages:PACKAGES.map(([name,version])=>({name,version}))});await writeManifest(model,{url:MODEL_URL,sha256:MODEL_SHA256});
    // Keep archived public source/tests for reproducible offline validation, outside the app runtime.
    await fsp.mkdir(destination);await fsp.rename(runtime,path.join(destination,'runtime'));await fsp.rename(unpack,path.join(destination,'model-reference'));await fsp.rename(model,modelDirectory);
    return {runtimeDirectory:path.join(destination,'runtime'),modelDirectory,modelReference:path.join(destination,'model-reference',MODEL_NAME)};
  }finally{await fsp.rm(stage,{recursive:true,force:true});}
}
if(require.main===module){const [destination,modelDirectory]=process.argv.slice(2);installWake({destination,modelDirectory}).then(value=>console.log(JSON.stringify(value)),error=>{console.error(error.message);process.exitCode=1;});}
module.exports={downloadVerified,installWake,writeManifest,walkFiles,MODEL_NAME,MODEL_URL,MODEL_SHA256};
