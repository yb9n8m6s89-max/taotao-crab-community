'use strict';
// Main-side interrupt facade (7.1): owns the local stop-keyword worker process and the Mac
// whole-utterance transcription helper. The renderer only ever sends validated PCM chunks or
// a validated WAV; paths, model and keywords are injected here, never accepted from the
// renderer. Keyword hits carry interrupt rights only — never execution proofs.
const path=require('node:path');
const {spawn:spawnChild}=require('node:child_process');
const {runVoiceCommand}=require('./child-runner');
const {stopProcess}=require('../process-tree');
const {validateRecording}=require('./whisper');
const {redactSecrets}=require('./safety');

const ID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MESSAGES={
  VOICE_INTERRUPT_ARGUMENT:'语音打断请求参数无效',VOICE_OWNER_INVALID:'语音窗口身份无效',
  VOICE_AUDIO_CANCELLED:'已取消本机转写',VOICE_QUITTING:'应用正在退出，请稍后重新打开',VOICE_INTERRUPT_FAILED:'本机停止口令运行失败',
  VOICE_INTERRUPT_UNAVAILABLE:'本机停止口令组件或模型尚未就绪',
  VOICE_INTERRUPT_TRANSCRIBE_UNAVAILABLE:'Mac 本机转写组件不可用，这段话开头无法本机保留',
  VOICE_INTERRUPT_TRANSCRIBE_FAILED:'本机转写未完成，请重试',VOICE_MODEL_REQUIRED:'请先下载并校验本机识别模型'};
const WORKER_CODES=new Set(['VOICE_INTERRUPT_FAILED','VOICE_INTERRUPT_WORD','VOICE_INTERRUPT_FLOOD']);
const failure=code=>Object.assign(new Error(MESSAGES[code]),{code});
const cancelled=()=>Object.assign(new Error('已取消本机转写'),{code:'VOICE_AUDIO_CANCELLED'});
const validOwner=owner=>typeof owner==='string'&&/^desktop:[1-9]\d{0,15}$/.test(owner)&&Number.isSafeInteger(Number(owner.slice(8)));
const groupAlive=child=>{
  if(process.platform==='win32'||!Number.isInteger(child?.pid)||child.pid<=0)return false;
  try{process.kill(-child.pid,0);return true;}catch(error){return error.code!=='ESRCH';}
};
const record=value=>value&&typeof value==='object'&&!Array.isArray(value)&&[Object.prototype,null].includes(Object.getPrototypeOf(value));
const SCHEMAS={start:[],stop:[],push:['chunk'],transcribe:['audio','requestId']};
const MAX_CHUNK=65536,RATE=16000,STDIN_BACKLOG=262144,MAX_BYTES_PER_SECOND=8*RATE*2,MAX_WORDS=8,
  MAX_SESSIONS=4,MAX_TRANSCRIBES=2,STDERR_LIMIT=65536;
function validPayload(name,payload){
  if(payload===undefined&&SCHEMAS[name].length===0)return {};
  if(!record(payload)||Object.hasOwn(payload,'owner'))throw failure('VOICE_INTERRUPT_ARGUMENT');
  const allowed=SCHEMAS[name],keys=Object.keys(payload);
  if(keys.length!==allowed.length||keys.some(key=>!allowed.includes(key)))throw failure('VOICE_INTERRUPT_ARGUMENT');
  return payload;
}

function createInterruptMain({handle,getOwner,getSender,getEpoch,isQuitting=()=>false,executable=process.execPath,
  workerPath,runtimeDirectory,modelDirectory,transcribeBin,getWords,onInterrupt=()=>{},getSecrets=()=>[],whisper=null,
  spawn=spawnChild,stopProcess:stopTree=stopProcess,command=runVoiceCommand,exists=require('node:fs').existsSync,
  readyTimeoutMs=15000,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout}={}){
  if([handle,getOwner,getSender,getEpoch,isQuitting,getWords,onInterrupt,getSecrets,command,exists,spawn,stopTree,now,setTimer,clearTimer].some(fn=>typeof fn!=='function')||
    (whisper!==null&&(typeof whisper!=='object'||typeof whisper.transcribe!=='function'))||
    typeof executable!=='string'||!executable||executable.includes('\0')||
    (transcribeBin!==undefined&&(typeof transcribeBin!=='string'||!path.isAbsolute(transcribeBin)||transcribeBin.includes('\0')))||
    [workerPath,runtimeDirectory,modelDirectory].some(value=>typeof value!=='string'||!path.isAbsolute(value)||value.includes('\0'))||
    !Number.isSafeInteger(readyTimeoutMs)||readyTimeoutMs<1000||readyTimeoutMs>60000)throw failure('VOICE_INTERRUPT_ARGUMENT');
  const sessions=new Map(),closing=new Map(),transcribes=new Map();let disposed=false,disposal;
  const senderAlive=sender=>{try{return Boolean(sender&&!sender.isDestroyed?.());}catch{return false;}};
  const currentEpoch=sender=>{
    if(typeof getEpoch!=='function')return null;
    const epoch=getEpoch(sender);
    if(!Number.isSafeInteger(epoch)||epoch<0)throw failure('VOICE_OWNER_INVALID');
    return epoch;
  };
  function identity(event){
    if(disposed||isQuitting())throw failure('VOICE_QUITTING');
    const owner=getOwner(event);
    if(!validOwner(owner))throw failure('VOICE_OWNER_INVALID');
    let sender;try{sender=getSender(owner);}catch{throw failure('VOICE_OWNER_INVALID');}
    // The event must come from the very webContents that owns this window, from its main
    // frame only, and the current renderer epoch must still be valid (stale renderers die here).
    if(!sender||senderAlive(sender)===false||event.sender!==sender)throw failure('VOICE_OWNER_INVALID');
    try{
      if(sender.isDestroyed?.()||!sender.mainFrame||event.senderFrame!==sender.mainFrame)throw Error();
    }catch{throw failure('VOICE_OWNER_INVALID');}
    return {owner,sender,epoch:currentEpoch(sender)};
  }
  const current=({owner,sender,epoch})=>{try{return !disposed&&!isQuitting()&&senderAlive(sender)&&getSender(owner)===sender&&currentEpoch(sender)===epoch;}catch{return false;}};
  function emit(session,event){
    // Re-verify the receiver epoch on every send: a navigating old renderer never receives keywords.
    if(disposed||!session)return;
    try{
      const sender=getSender(session.owner);
      if(!sender||sender.isDestroyed?.()||sender!==session.sender)return;
      if(session.epoch!==null&&currentEpoch(sender)!==session.epoch)return;
      sender.send('voice-interrupt:event',event);
    }catch{}
  }
  function clearTimeoutReady(session){if(session.readyTimer){clearTimer(session.readyTimer);session.readyTimer=null;}}
  function closeSession(session){
    if(!session)return Promise.resolve();
    if(session.closing)return session.closing;
    if(sessions.get(session.owner)===session)sessions.delete(session.owner);
    clearTimeoutReady(session);session.ready=false;session.line='';
    session.reject?.(failure('VOICE_INTERRUPT_UNAVAILABLE'));
    const previous=closing.get(session.owner),child=session.child;session.child=null;
    // Chain cleanup by owner. Even cancelling a not-yet-spawned replacement cannot
    // overwrite the previous group's exit barrier.
    const done=Promise.resolve().then(async()=>{
      if(previous)await previous;
      if(child){await stopTree(child,{graceMs:300});
        const deadline=Date.now()+1500;
        while(groupAlive(child)&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
        if(groupAlive(child))throw failure('VOICE_INTERRUPT_FAILED');
      }
    });
    session.closing=done;closing.set(session.owner,done);
    // A failed cleanup remains a barrier; do not start another group on top of it.
    done.then(()=>{if(closing.get(session.owner)===done)closing.delete(session.owner);},()=>{});return done;
  }
  function failSession(session,code='VOICE_INTERRUPT_FAILED'){
    // Stale callbacks from an already-closed session can never fail a newer one:
    // actions are keyed on the exact session object, not just the owner string.
    if(sessions.get(session.owner)!==session||session.closing)return;
    emit(session,{kind:'error',code:WORKER_CODES.has(code)?code:'VOICE_INTERRUPT_FAILED'});
    void closeSession(session);
  }
  function startSession(owner,epoch,sender){
    const existing=sessions.get(owner);
    if(existing&&existing.epoch===epoch&&existing.sender===sender&&!existing.closing)return existing.readyPromise;
    if(existing)closeSession(existing);
    if(!current({owner,sender,epoch}))throw failure('VOICE_OWNER_INVALID');
    const words=[...new Set(getWords())].filter(word=>typeof word==='string'&&/^[\u{4e00}-\u{9fff}]{2,16}$/u.test(word)).slice(0,MAX_WORDS);
    if(!words.length)throw failure('VOICE_INTERRUPT_UNAVAILABLE');
    if(new Set([...sessions.keys(),...closing.keys()]).size>=MAX_SESSIONS)throw failure('VOICE_INTERRUPT_UNAVAILABLE');
    const session={owner,sender,epoch,ready:false,closing:null,child:null,line:'',stderrBytes:0,
      windowStart:now(),windowBytes:0,dropped:0,settled:false,readyTimer:null};
    session.readyPromise=new Promise((resolve,reject)=>{
      session.resolve=value=>{if(!session.settled){session.settled=true;clearTimeoutReady(session);resolve(value);}};
      session.reject=error=>{if(!session.settled){session.settled=true;clearTimeoutReady(session);reject(error);}};
    });
    session.readyPromise.catch(()=>{});
    sessions.set(owner,session);
    const launch=()=>{
    if(session.closing||sessions.get(owner)!==session||!current(session)){closeSession(session);return;}
    session.readyTimer=setTimer(()=>{
      session.readyTimer=null;
      if(sessions.get(owner)===session&&!session.ready&&!session.closing)failSession(session);
    },readyTimeoutMs);
    session.readyTimer.unref?.();
    let child;
    try{
      // No inherited credentials, NODE_OPTIONS, user scripts or network configuration.
      child=spawn(executable,[workerPath],{detached:process.platform!=='win32',stdio:['pipe','pipe','pipe'],shell:false,windowsHide:true,
        env:{ELECTRON_RUN_AS_NODE:'1',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'zh_CN.UTF-8'}});
    }catch{
      void closeSession(session);
      session.reject(failure('VOICE_INTERRUPT_UNAVAILABLE'));
      emit(session,{kind:'error',code:'VOICE_INTERRUPT_FAILED'});
      return session.readyPromise;
    }
    session.child=child;
    child.on('error',()=>failSession(session));
    child.on('close',()=>{if(sessions.get(owner)===session&&!session.closing)failSession(session);});
    for(const stream of [child.stdin,child.stdout,child.stderr])stream.on('error',()=>failSession(session));
    // Drain diagnostics without retaining content; a flood is fatal, silence is not.
    child.stderr.on('data',chunk=>{
      if(sessions.get(owner)!==session||session.closing)return;
      if((session.stderrBytes+=chunk.byteLength)>STDERR_LIMIT)failSession(session);
    });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data',chunk=>{
      if(sessions.get(owner)!==session||session.closing)return;
      if(!current(session)){closeSession(session);return;}
      if(Buffer.byteLength(chunk)+Buffer.byteLength(session.line)>4096){failSession(session);return;}
      session.line+=chunk;
      while(session.line.includes('\n')&&!session.closing){
        const at=session.line.indexOf('\n'),line=session.line.slice(0,at);session.line=session.line.slice(at+1);
        let event;try{event=JSON.parse(line);}catch{failSession(session);return;}
        if(event?.type==='ready'&&!session.ready){session.ready=true;session.resolve(true);emit(session,{kind:'ready'});}
        else if(event?.type==='keyword'&&session.ready){
          const word=typeof event.word==='string'?event.word:'';
          if(!words.includes(word)){failSession(session);return;}
          emit(session,{kind:'keyword',word});
          try{onInterrupt(session.owner,{word,reason:'keyword'});}catch{}
          void closeSession(session);
        }
        else if(event?.type==='error')failSession(session,WORKER_CODES.has(event.code)?event.code:'VOICE_INTERRUPT_FAILED');
        else failSession(session);
      }
    });
    try{child.stdin.write(JSON.stringify({runtimeDirectory,modelDirectory,words,sensitivity:'normal'})+'\n');}
    catch{failSession(session);}
    };
    const pending=closing.get(owner);
    const launchSafely=()=>{try{launch();}catch{failSession(session);}};
    if(pending)pending.then(launchSafely,()=>closeSession(session)).catch(()=>{});else launchSafely();
    return session.readyPromise;
  }
  function push(owner,chunk,epoch,sender){
    const session=sessions.get(owner);
    if(!session||session.closing||!session.ready||!session.child)return {accepted:false};
    if(session.epoch!==epoch||session.sender!==sender||!current(session))throw failure('VOICE_OWNER_INVALID');
    if(!(chunk instanceof Uint8Array)||chunk.byteLength<2||chunk.byteLength>MAX_CHUNK||chunk.byteLength%2)throw failure('VOICE_INTERRUPT_ARGUMENT');
    const time=now();
    if(time-session.windowStart>=1000){session.windowStart=time;session.windowBytes=0;}
    // Renderer AEC PCM is 32 000 B/s; anything beyond 8x that in one second is a fault, and a
    // backed-up pipe drops instead of queueing (bounded IPC queue, nothing retained).
    if((session.windowBytes+=chunk.byteLength)>MAX_BYTES_PER_SECOND){failSession(session,'VOICE_INTERRUPT_FLOOD');return {accepted:false,stopped:true};}
    if(session.child.stdin.writableLength>STDIN_BACKLOG){session.dropped++;return {accepted:false};}
    try{session.child.stdin.write(Buffer.from(chunk.buffer,chunk.byteOffset,chunk.byteLength));}catch{failSession(session);return {accepted:false,stopped:true};}
    return {accepted:true};
  }
  function transcribe(owner,sender,epoch,audio,requestId){
    if(!ID.test(requestId||''))throw failure('VOICE_INTERRUPT_ARGUMENT');
    try{validateRecording(audio);}catch{throw failure('VOICE_INTERRUPT_ARGUMENT');}
    if(transcribes.has(owner)||transcribes.size>=MAX_TRANSCRIBES)throw failure('VOICE_INTERRUPT_FAILED');
    const bin=transcribeBin||path.join(path.dirname(workerPath),'voice-interrupt-mac-asr');
    if(!exists(bin)&&!whisper)throw failure('VOICE_INTERRUPT_TRANSCRIBE_UNAVAILABLE');
    const secretsSource=getSecrets(),secrets=Array.isArray(secretsSource)?secretsSource:[];
    const input=Buffer.from(audio),controller=new AbortController(),job={controller,cancelled:false,done:null};
    const verify=()=>{if(job.cancelled||controller.signal.aborted||!current({owner,sender,epoch}))throw cancelled();};
    const resultText=value=>{
      if(typeof value!=='string'||!value.trim()||value.length>16000)throw failure('VOICE_INTERRUPT_TRANSCRIBE_FAILED');
      return redactSecrets(value,secrets);
    };
    const viaWhisper=async()=>{
      verify();if(!whisper)throw failure('VOICE_INTERRUPT_TRANSCRIBE_UNAVAILABLE');
      const text=await whisper.transcribe({audio:input,signal:controller.signal});verify();
      return {text:resultText(text),requestId,notice:'Mac 本机整句识别不可用，已用本机 Whisper 保留完整插话。'};
    };
    // One owner, one complete utterance. No fallback on cancel or stale renderer,
    // and a failed local fallback is never attempted twice.
    job.done=Promise.resolve().then(async()=>{
      verify();
      if(!exists(bin))return viaWhisper();
      try{
        const {stdout}=await command(bin,[],{input,signal:controller.signal,timeoutMs:15000,maxOutputBytes:65536});verify();
        let parsed;try{parsed=JSON.parse(stdout.toString('utf8').trim());}catch{throw failure('VOICE_INTERRUPT_TRANSCRIBE_FAILED');}
        if(parsed?.error)throw failure('VOICE_INTERRUPT_TRANSCRIBE_FAILED');
        return {text:resultText(parsed?.text),requestId};
      }catch(error){verify();return viaWhisper();}
    }).catch(error=>{
      verify();
      if(['ABORT_ERR','VOICE_CANCELLED','VOICE_AUDIO_CANCELLED'].includes(error?.code))throw cancelled();
      if(error?.code==='VOICE_MODEL_REQUIRED'||error?.code==='VOICE_INTERRUPT_TRANSCRIBE_UNAVAILABLE')throw error;
      throw failure('VOICE_INTERRUPT_TRANSCRIBE_FAILED');
    }).finally(()=>{input.fill(0);if(transcribes.get(owner)===job)transcribes.delete(owner);});
    transcribes.set(owner,job);return job.done;
  }
  const routes={
    start:(owner,_input,epoch,who)=>startSession(owner,epoch,who.sender).then(ready=>({started:ready===true})),
    stop:owner=>closeOwner(owner).then(()=>({stopped:true})),
    push:(owner,input,epoch,who)=>Promise.resolve(push(owner,input.chunk,epoch,who.sender)),
    transcribe:(owner,input,epoch,who)=>transcribe(owner,who.sender,epoch,input.audio,input.requestId)
  };
  for(const [name,action] of Object.entries(routes))handle('voice-interrupt:'+name,async(event,payload)=>{
    try{
      const input=validPayload(name,payload);
      const {owner,sender,epoch}=identity(event);
      return await action(owner,input,epoch,{sender});
    }catch(error){
      const code=Object.hasOwn(MESSAGES,error?.code)?error.code:'VOICE_INTERRUPT_FAILED';
      return {error:MESSAGES[code],code};
    }
  });
  function closeOwner(owner){
    if(!validOwner(owner))return Promise.resolve({closed:false});
    const job=transcribes.get(owner),session=sessions.get(owner),waits=[];
    if(job){job.cancelled=true;job.controller.abort();waits.push(job.done.catch(()=>{}));}
    if(session)waits.push(closeSession(session));else if(closing.has(owner))waits.push(closing.get(owner));
    return Promise.all(waits).then(()=>({closed:true}));
  }
  function dispose(){
    if(disposal)return disposal;disposed=true;
    disposal=(async()=>{
      const waits=[];
      for(const [owner,job] of [...transcribes]){job.cancelled=true;job.controller.abort();waits.push(job.done.catch(()=>{}));}
      for(const session of [...sessions.values()])waits.push(closeSession(session));
      waits.push(...closing.values());
      await Promise.all(waits);
      return {closed:true};
    })();
    return disposal;
  }
  return {closeOwner,dispose,get size(){return sessions.size;},isReady:owner=>sessions.get(owner)?.ready===true};
}
module.exports={createInterruptMain};
