'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');const exec=promisify(execFile);
const {atomicWriteJson,readJsonWithBackup}=require('./atomic-file');
const validPointer=v=>v && typeof v.directory==='string' && /^v\d+\.\d+\.\d+-[\w-]+$/.test(v.directory);
function nodeBinDir(toolsDir) {
  const pointer=readJsonWithBackup(path.join(toolsDir,'node-current.json'),{validate:validPointer});
  if(pointer){const bin=path.join(toolsDir,'node-versions',pointer.directory,'bin');if(fs.existsSync(path.join(bin,'node')))return bin;}
  return path.join(toolsDir,'node','bin');
}
async function readResponse(fetchImpl,url,maxBytes) {
  const res=await fetchImpl(url,{signal:AbortSignal.timeout(180000)});
  if(!res.ok)throw new Error('下载失败 HTTP '+res.status);
  if(Number(res.headers.get('content-length'))>maxBytes)throw new Error('下载内容超过大小上限');
  const parts=[];let size=0;
  for await(const chunk of res.body){size+=chunk.length;if(size>maxBytes)throw new Error('下载内容超过大小上限');parts.push(Buffer.from(chunk));}
  return Buffer.concat(parts,size);
}
async function installNode({toolsDir,onLog=()=>{},fetchImpl=fetch,extract=async(archive,dir)=>exec('/usr/bin/tar',['-xzf',archive,'-C',dir,'--strip-components','1'],{timeout:120000}),check=async dir=>{await exec(path.join(dir,'bin/node'),['--version'],{timeout:20000});return true;}}) {
  onLog('正在查询 Node.js 最新 LTS 版本…');
  const index=JSON.parse((await readResponse(fetchImpl,'https://nodejs.org/dist/index.json',4*1024*1024)).toString('utf8'));
  const version=Array.isArray(index)&&index.find(v=>v.lts && /^v\d+\.\d+\.\d+$/.test(v.version))?.version;
  if(!version)throw new Error('没有找到有效的 Node.js LTS 版本');
  const arch=process.arch==='arm64'?'arm64':'x64',name=`node-${version}-darwin-${arch}.tar.gz`,base=`https://nodejs.org/dist/${version}/`;
  const sums=(await readResponse(fetchImpl,base+'SHASUMS256.txt',1024*1024)).toString('utf8');
  const expected=sums.split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(parts=>parts[1]===name)?.[0];
  if(!expected || !/^[a-f0-9]{64}$/i.test(expected))throw new Error('缺少官方 SHA-256 校验值');
  onLog('下载并校验 Node.js '+version+'…');
  const archive=await readResponse(fetchImpl,base+name,300*1024*1024);
  if(crypto.createHash('sha256').update(archive).digest('hex')!==expected.toLowerCase())throw new Error('Node.js SHA-256 校验失败，原版本保持可用');
  const versions=path.join(toolsDir,'node-versions');fs.mkdirSync(versions,{recursive:true});
  const directory=version+'-'+crypto.randomUUID(),staging=path.join(versions,directory),tgz=path.join(toolsDir,directory+'.tar.gz');
  let published=false;
  try{
    fs.mkdirSync(staging);fs.writeFileSync(tgz,archive,{mode:0o600,flag:'wx'});
    await extract(tgz,staging);
    if(!await check(staging))throw new Error('新的 Node.js 无法运行');
    // Publish a small pointer only after full verification. Keep the old tree for rollback.
    atomicWriteJson(path.join(toolsDir,'node-current.json'),{version,directory},{validate:validPointer});published=true;
    onLog('Node.js '+version+' 安装完成');return path.join(staging,'bin');
  }finally{
    try{fs.unlinkSync(tgz);}catch(e){if(e.code!=='ENOENT')throw e;}
    if(!published)fs.rmSync(staging,{recursive:true,force:true});
  }
}
module.exports={installNode,nodeBinDir};
