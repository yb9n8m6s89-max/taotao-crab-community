'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {runVoiceCommand}=require('./child-runner');
const MAX_AUDIO=8*1024*1024,MAX_LIST=1024*1024,VOICE_CACHE_MS=60000;
const messages={VOICE_INVALID_ARGUMENT:'朗读参数无效',VOICE_BUSY:'同时朗读的任务过多，请稍后再试',VOICE_STORAGE:'语音临时目录不可用',VOICE_LIST_FAILED:'暂时无法读取朗读声音',VOICE_ENGINE_UNAVAILABLE:'未找到微软朗读组件',VOICE_NO_VOICES:'没有可用的中文声音，请在系统设置中下载中文声音',VOICE_NOT_AVAILABLE:'所选声音当前不可用，请重新选择',VOICE_SYNTHESIS_FAILED:'朗读生成失败，请检查中文声音或网络连接',VOICE_AUDIO_LIMIT:'生成的朗读音频超过8MB上限',VOICE_AUDIO_INVALID:'朗读组件没有生成有效音频',VOICE_CLEANUP_FAILED:'语音临时文件清理失败',ABORT_ERR:'语音操作已取消'};
function failure(code){const error=new Error(messages[code]);error.code=code;if(code==='ABORT_ERR')error.name='AbortError';return error;}
function aborted(signal,error){return signal?.aborted||error?.name==='AbortError'||error?.code==='ABORT_ERR';}
function check(signal){if(signal?.aborted)throw failure('ABORT_ERR');}
function safeError(error,code,signal){return failure(aborted(signal,error)?'ABORT_ERR':Object.hasOwn(messages,error?.code)?error.code:code);}
const validVoice=id=>typeof id==='string'&&id.length>0&&id.length<=160&&!/[\x00-\x1f\x7f]/.test(id)&&!id.startsWith('-');

function createLocalAudio({directory,edgePath,sayPath='/usr/bin/say',afconvertPath='/usr/bin/afconvert',run=runVoiceCommand,maxConcurrent=2}={}) {
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.includes('\0')||typeof run!=='function'||
    !Number.isSafeInteger(maxConcurrent)||maxConcurrent<1||maxConcurrent>16||
    [edgePath,sayPath,afconvertPath].some(p=>p!==undefined&&(typeof p!=='string'||!path.isAbsolute(p)||p.includes('\0'))))throw failure('VOICE_INVALID_ARGUMENT');
  let active=0;
  const voiceCache=new Map();
  async function listVoices(engine,{signal,stopGraceMs}={}) {
    check(signal);if(!['edge','mac'].includes(engine))throw failure('VOICE_INVALID_ARGUMENT');
    if(engine==='edge'&&!edgePath)throw failure('VOICE_ENGINE_UNAVAILABLE');
    try{
      const result=await run(engine==='edge'?edgePath:sayPath,engine==='edge'?['--list-voices']:['-v','?'],{signal,maxOutputBytes:MAX_LIST,...(stopGraceMs===undefined?{}:{stopGraceMs})});
      check(signal);if(!Buffer.isBuffer(result?.stdout)||result.stdout.length>MAX_LIST)throw failure('VOICE_LIST_FAILED');
      const voices=[],seen=new Set();
      for(const line of result.stdout.toString('utf8').split(/\r?\n/)){
        let id,locale,gender='unknown';
        if(engine==='edge'){
          const match=line.trim().match(/^((?:zh|yue)-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)+)\s+(Female|Male)\b/i);if(!match)continue;
          id=match[1];locale=id.slice(0,id.lastIndexOf('-'));gender=match[2].toLowerCase();
        }else{
          const match=line.trim().match(/^(.+?)\s+((?:zh|yue)[_-][A-Za-z0-9_-]+)\s*(?:#|$)/i);if(!match)continue;
          id=match[1].trim();locale=match[2].replaceAll('_','-');
        }
        if(!validVoice(id)||seen.has(id))continue;
        seen.add(id);voices.push({id,name:id,locale,gender,engine});
        if(voices.length>512)throw failure('VOICE_LIST_FAILED');
      }
      // Explicit menu reads always refresh; synthesis can reuse only these live results.
      if(voices.length)voiceCache.set(engine,{at:Date.now(),voices:voices.map(voice=>({...voice}))});
      else voiceCache.delete(engine);
      return voices;
    }catch(error){throw safeError(error,'VOICE_LIST_FAILED',signal);}
  }
  function checkWork(work){
    try{
      for(const item of [work.root,work]){
        const current=fs.lstatSync(item.file);
        if(current.isSymbolicLink()||!current.isDirectory()||current.dev!==item.dev||current.ino!==item.ino||fs.realpathSync(item.file)!==item.file)throw failure('VOICE_CLEANUP_FAILED');
      }
    }catch{throw failure('VOICE_CLEANUP_FAILED');}
  }
  function workDirectory(){
    try{
      fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);
      if(st.isSymbolicLink()||!st.isDirectory())throw failure('VOICE_STORAGE');
      const real=fs.realpathSync(directory),rootStat=fs.lstatSync(real),file=fs.mkdtempSync(path.join(real,'local-audio-')),workStat=fs.lstatSync(file);
      const work={file,dev:workStat.dev,ino:workStat.ino,root:{file:real,dev:rootStat.dev,ino:rootStat.ino}};
      checkWork(work);fs.chmodSync(file,0o700);return work;
    }catch{throw failure('VOICE_STORAGE');}
  }
  function outputFile(work,name){checkWork(work);const file=path.join(work.file,name);fs.writeFileSync(file,Buffer.alloc(0),{flag:'wx',mode:0o600});return file;}
  function readAudio(file,engine){
    const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const before=fs.fstatSync(fd);if(!before.isFile()||before.nlink!==1||before.size<3)throw failure('VOICE_AUDIO_INVALID');
      if(before.size>MAX_AUDIO)throw failure('VOICE_AUDIO_LIMIT');
      const buffer=Buffer.alloc(before.size+1);let used=0,count;
      while(used<buffer.length&&(count=fs.readSync(fd,buffer,used,buffer.length-used,null)))used+=count;
      const after=fs.fstatSync(fd);
      if(used!==before.size||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)throw failure('VOICE_AUDIO_INVALID');
      const bytes=buffer.subarray(0,used);
      if(engine==='mac'?(bytes.length<12||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'):
        !(bytes.toString('ascii',0,3)==='ID3'||(bytes[0]===255&&(bytes[1]&224)===224)))throw failure('VOICE_AUDIO_INVALID');
      return bytes;
    }finally{fs.closeSync(fd);}
  }
  async function synthesize({text,engine='edge',voice,rate=1,volume=1,fallbackVoice,fastResponse=false,signal}={}){
    if(typeof text!=='string'||!text.trim()||text.length>16000||text.includes('\0')||!['edge','mac'].includes(engine)||!Number.isFinite(rate)||rate<0.5||rate>2||!Number.isFinite(volume)||volume<0||volume>1||
      typeof fastResponse!=='boolean'||(voice!==undefined&&!validVoice(voice))||(fallbackVoice!==undefined&&!validVoice(fallbackVoice)))throw failure('VOICE_INVALID_ARGUMENT');
    check(signal);if(active>=maxConcurrent)throw failure('VOICE_BUSY');active++;let work;
    try{
      work=workDirectory();checkWork(work);const input=path.join(work.file,'text.txt');fs.writeFileSync(input,text,{flag:'wx',mode:0o600});
      const attempted=new Set();let attempt=0;
      async function generate(kind,requested,attemptSignal=signal,stopGraceMs){
        const commandOptions={signal:attemptSignal,...(stopGraceMs===undefined?{}:{stopGraceMs})};
        const cached=voiceCache.get(kind),age=cached?Date.now()-cached.at:-1;
        const voices=cached&&age>=0&&age<VOICE_CACHE_MS&&(!requested||cached.voices.some(voice=>voice.id===requested))?
          cached.voices.map(voice=>({...voice})):await listVoices(kind,commandOptions);checkWork(work);check(attemptSignal);
        if(!voices.length)throw failure('VOICE_NO_VOICES');
        const available=voices.filter(v=>!attempted.has(kind+':'+v.id));
        const selected=requested?available.find(v=>v.id===requested):
          (kind==='edge'&&available.find(v=>v.id==='zh-CN-XiaoxiaoNeural'))||available.find(v=>/^zh-CN$/i.test(v.locale))||available[0];
        if(!selected)throw failure('VOICE_NOT_AVAILABLE');
        attempted.add(kind+':'+selected.id);const stem='speech-'+(++attempt);
        let output;
        if(kind==='edge'){
          output=outputFile(work,stem+'.mp3');const percent=Math.round((rate-1)*100);
          await run(edgePath,['--file',input,'--voice',selected.id,'--rate='+(percent>=0?'+':'')+percent+'%','--no-progress','--write-media',output],commandOptions);
        }else{
          const aiff=outputFile(work,stem+'.aiff');output=outputFile(work,stem+'.wav');
          await run(sayPath,['-v',selected.id,'-r',String(Math.round(180*rate)),'-o',aiff,'-f',input],commandOptions);checkWork(work);check(attemptSignal);
          await run(afconvertPath,['-f','WAVE','-d','LEI16',aiff,output],commandOptions);
        }
        checkWork(work);check(attemptSignal);const bytes=readAudio(output,kind);checkWork(work);
        return {bytes,mime:kind==='edge'?'audio/mpeg':'audio/wav',engine:kind,voice:selected.id};
      }
      let audio,usedFallback=false,edgeTimedOut=false;
      async function primary(){
        if(!fastResponse||engine!=='edge')return generate(engine,voice);
        const abort=new AbortController(),onParentAbort=()=>abort.abort();
        signal?.addEventListener('abort',onParentAbort,{once:true});
        const timer=setTimeout(()=>{edgeTimedOut=true;abort.abort();},2000);
        try{check(signal);return await generate('edge',voice,abort.signal,100);}
        // The command runner settles only after its process group is stopped.
        // Do not race its promise: late output must finish before fallback/cleanup.
        finally{clearTimeout(timer);signal?.removeEventListener('abort',onParentAbort);}
      }
      try{audio=await primary();}catch(error){
        checkWork(work);
        if(signal?.aborted||(!edgeTimedOut&&aborted(signal,error)))throw failure('ABORT_ERR');
        const missingSelectedVoice=error?.code==='VOICE_NOT_AVAILABLE'&&fallbackVoice&&fallbackVoice!==voice;
        if(engine==='mac'&&((!attempted.size&&!missingSelectedVoice)||(fallbackVoice&&attempted.has('mac:'+fallbackVoice))))throw error;
        audio=await generate('mac',fallbackVoice);usedFallback=true;
      }
      check(signal);return {id:crypto.randomUUID(),...audio,usedFallback,...(usedFallback?{...(edgeTimedOut?{fallbackReason:'timeout'}:{}),notice:edgeTimedOut?'微软朗读等待超过 2 秒，已使用 Mac 中文声音。':engine==='edge'?'微软朗读暂不可用，已使用 Mac 中文声音。':'所选 Mac 声音暂不可用，已使用备用中文声音。'}:{})};
    }catch(error){throw safeError(error,'VOICE_SYNTHESIS_FAILED',signal);}
    finally{try{if(work){checkWork(work);fs.rmSync(work.file,{recursive:true,force:true});}}catch{throw failure('VOICE_CLEANUP_FAILED');}finally{active--;}}
  }
  return {listVoices,synthesize};
}
module.exports={createLocalAudio};
