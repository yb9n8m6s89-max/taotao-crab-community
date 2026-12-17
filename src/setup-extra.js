'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {INSTALL_SOURCES}=require('./setup-sources');
const quote=s=>"'"+String(s).replaceAll("'","'\\''")+"'";
function createExtraInstallers({toolsDir,paths,buildDir,home=require('node:os').homedir(),run,getEnv,findBin,fetchImpl=fetch}){
 async function command(bin,args,onLog,cwd,overrides={}){const r=await run(bin,args,{env:{...await getEnv(),...overrides},cwd,onLog,timeout:/cmake$|xcrun$/.test(bin)?10*60*1000:180000});if(r.code!==0||r.timedOut)throw Error(r.timedOut?'ETIMEDOUT':r.out||'安装命令未完成');return r.out;}
 async function download(url,file,maxBytes=350*1024*1024,sha256){
  const response=await fetchImpl(url,{signal:AbortSignal.timeout(180000)});if(!response.ok||!response.body)throw Error('下载失败 HTTP '+response.status);
  const fd=await fs.promises.open(file,'wx',0o600),hash=crypto.createHash('sha256');let size=0;
  try{for await(const chunk of response.body){size+=chunk.byteLength;if(size>maxBytes)throw Error('下载内容超过大小上限');hash.update(chunk);await fd.writeFile(chunk);}if(sha256&&hash.digest('hex')!==sha256)throw Error('下载校验失败');}finally{await fd.close();}
 }
 async function stage(prefix,fn){fs.mkdirSync(toolsDir,{recursive:true});const dir=fs.mkdtempSync(path.join(toolsDir,'.'+prefix+'-'));try{return await fn(dir);}finally{fs.rmSync(dir,{recursive:true,force:true});}}
 async function appDmg(id,appName,onLog){return stage(id,async dir=>{
  const archive=path.join(dir,'download.dmg'),mount=path.join(dir,'mount');fs.mkdirSync(mount);
  await download(INSTALL_SOURCES[id].dmg,archive);let attachAttempted=false;
  try{attachAttempted=true;await command('/usr/bin/hdiutil',['attach','-readonly','-nobrowse','-mountpoint',mount,archive],onLog);
   const source=path.join(mount,appName),target=path.join(home,'Applications',appName);
   await command('/usr/sbin/spctl',['--assess','--type','execute',source],onLog);
   fs.mkdirSync(path.dirname(target),{recursive:true});if(fs.existsSync(target))throw Error('目标 App 已存在，请手动检查，未覆盖任何已有 App');
   // Copy to staging on the same volume; publish only a complete, assessed App.
   const staged=path.join(path.dirname(target),'.'+id+'-'+crypto.randomUUID()+'.app');
   try{await command('/usr/bin/ditto',[source,staged],onLog);fs.renameSync(staged,target);}finally{fs.rmSync(staged,{recursive:true,force:true});}
  }finally{if(attachAttempted)await command('/usr/bin/hdiutil',['detach',mount],onLog);}
 });}
 const cmakeBin=path.join(toolsDir,'cmake/CMake.app/Contents/bin/cmake');
 async function cmake(onLog){await stage('cmake',async dir=>{
  const file=path.join(dir,'cmake.tgz');await download('https://github.com/Kitware/CMake/releases/download/v4.4.4/cmake-4.4.4-macos-universal.tar.gz',file,200*1024*1024,'4b7b73704b1db9b374e5c9ab8e17ac6148b817b6396ee75cd94a852cbac9d305');
  const dest=path.join(dir,'unpacked');fs.mkdirSync(dest);await command('/usr/bin/tar',['-xzf',file,'-C',dest,'--strip-components','1'],onLog);
  await command(path.join(dest,'CMake.app/Contents/bin/cmake'),['--version'],onLog);fs.renameSync(dest,path.join(toolsDir,'cmake'));
 });}
 async function whisper(onLog){await stage('whisper',async dir=>{
  const archive=path.join(dir,'source.tgz'),source=path.join(dir,'source');fs.mkdirSync(source);
  await download('https://github.com/ggml-org/whisper.cpp/archive/d1be6fde11ac6e0407606b4e42fe72d34add8037.tar.gz',archive,20*1024*1024,'645445da884df6dbd52b30f82d7be7c01d1767c938714e477e786b88d529e9f4');
  await command('/usr/bin/tar',['-xzf',archive,'-C',source,'--strip-components','1'],onLog);
  const env=await getEnv(),bin=findBin(env,'cmake')||cmakeBin;
  await command('/usr/bin/xcode-select',['-p'],onLog);
  await command(bin,['-S',source,'-B',path.join(dir,'build'),'-DBUILD_SHARED_LIBS=OFF','-DGGML_METAL=ON','-DGGML_METAL_EMBED_LIBRARY=ON','-DGGML_BLAS=OFF','-DCMAKE_OSX_DEPLOYMENT_TARGET=12.0'],onLog);
  await command(bin,['--build',path.join(dir,'build'),'--config','Release','--target','whisper-cli','-j','2'],onLog);
  const target=path.join(toolsDir,'whisper-cli');await command(path.join(dir,'build/bin/whisper-cli'),['--version'],onLog);
  fs.copyFileSync(path.join(source,'LICENSE'),path.join(toolsDir,'whisper-LICENSE.txt'));fs.copyFileSync(path.join(dir,'build/bin/whisper-cli'),target);fs.chmodSync(target,0o755);
 });}
 async function edge(onLog){const env=await getEnv(),python=findBin(env,'python3');if(!python)throw Error('请先安装 Python 3');const venv=path.dirname(path.dirname(paths.edgePath));await command(python,['-m','venv',venv],onLog);await command(path.join(venv,'bin/python3'),['-m','pip','install','--disable-pip-version-check','--timeout','30','--retries','1','edge-tts==7.3.1'],onLog);}
 async function python(onLog){return stage('python',async dir=>{
  // Upstream page supplies the current signed macOS installer; never scrape a third-party mirror.
  const response=await fetchImpl(INSTALL_SOURCES.python.url,{signal:AbortSignal.timeout(30000)});if(!response.ok)throw Error('下载失败 HTTP '+response.status);const html=await response.text();
  const url=html.match(/https:\/\/www\.python\.org\/ftp\/python\/\d+\.\d+\.\d+\/python-\d+\.\d+\.\d+-macos11\.pkg/)?.[0];if(!url)throw Error('没有找到官方 Python 安装包，请手动下载');
  const file=path.join(toolsDir,'python-installer.pkg');if(!fs.existsSync(file))await download(url,file);await command('/usr/sbin/pkgutil',['--check-signature',file],onLog);await command('/usr/bin/open',[file],onLog);throw Error('PYTHON_INSTALLER_OPENED');
 });}
 async function native(onLog){
  await command('/usr/bin/xcode-select',['-p'],onLog);
  const sources=fs.existsSync(path.join(buildDir,'native-sources'))?path.join(buildDir,'native-sources'):path.join(__dirname,'../scripts'),dest=path.join(toolsDir,'native');fs.mkdirSync(dest,{recursive:true});
  for(const [name,files]of [['speech-helper',['speech-helper.swift','SpeechSessionState.swift']],['wake-capture',['wake-capture.swift']],['voice-interrupt-mac-asr',['voice-interrupt-mac-asr.swift']]]){
   if(fs.existsSync(path.join(buildDir,name))||fs.existsSync(path.join(dest,name)))continue;
   await stage('native',async dir=>{
    for(const [i,file]of files.entries())fs.copyFileSync(path.join(sources,file),path.join(dir,i===0?'main.swift':file));
    // swiftc can crash on Chinese paths. Only an ASCII symlink lives on /tmp; all build bytes stay in tools.
    const link=fs.mkdtempSync('/tmp/taotao-native-'),work=path.join(link,'work');
    try{fs.symlinkSync(dir,work);const output=path.join(work,name),cache=path.join(work,'module-cache');
     await command('/usr/bin/xcrun',['swiftc','-O','-module-cache-path',cache,...files.map((f,i)=>path.join(work,i===0?'main.swift':f)),'-o',output],onLog,link,{TMPDIR:work,CLANG_MODULE_CACHE_PATH:cache,SWIFT_MODULECACHE_PATH:cache});
     fs.copyFileSync(output,path.join(dest,name));fs.chmodSync(path.join(dest,name),0o755);
    }finally{fs.rmSync(link,{recursive:true,force:true});}
   });
  }
 }
 return {cmake,cmakeBin,whisper,edge,python,native,appDmg,command,download,quote};
}
module.exports={createExtraInstallers,quote};
