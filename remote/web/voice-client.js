/* Independent voice controls stay in page memory and are never retried on reconnect. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.createRemoteVoiceClient=api.createRemoteVoiceClient;})(globalThis,()=>{
  'use strict';
  const MAX_PACKET=256*1024,encoder=new TextEncoder(),UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,HEX=/^[0-9a-f]{64}$/;
  const READ=new Set(['state','models','history','messages','documents','plan','audio-services','audio-voices','audio-tts-read']);
  const FIELDS={start:['cwd','modelKey','historyId'],state:[],models:['offset'],history:['offset'],messages:['before'],send:['text','requestId'],summarize:['instruction','requestId'],cancel:[],pause:[],resume:[],end:[],model:['key'],documents:[],context:['selectedPaths'],plan:['id'],'save-plan':['planId','title','sections','revision','exportToProject'],'execute-plan':['planId','revision']};
  Object.assign(FIELDS,{'audio-services':[],'audio-voices':['serviceId','offset'],'audio-asr-start':['requestId','serviceId'],'audio-asr-finish':['requestId','lastSeq'],'audio-tts-start':['requestId','serviceId','text','voice','rate','volume','engine','fastResponse'],'audio-tts-read':['requestId','seq'],'audio-cancel':['requestId']});
  Object.assign(FIELDS,{'app-action':['text','targetKey'],'app-action-confirm':['confirmationId'],'app-action-cancel':[]});
  const SECTIONS=['goal','background','steps','files','constraints','acceptance'];
  const ERRORS={VOICE_REMOTE_ARGUMENT:'语音请求格式无效',VOICE_REMOTE_NOT_READY:'请先重新打开语音聊天',VOICE_REMOTE_CLOSED:'语音页面已关闭',VOICE_REMOTE_BUSY:'待确认的语音请求较多，请稍后再试',VOICE_REMOTE_LIMIT:'本段语音请求已达上限，请结束后重新打开历史',VOICE_REMOTE_UNKNOWN:'结果待确认，请先打开历史核对，不要重复发送或执行',VOICE_REMOTE_DISCONNECTED:'连接已中断，语音已停止',VOICE_REMOTE_TIMEOUT:'读取超时，请检查连接后重试',VOICE_REMOTE_FAILED:'电脑未完成语音请求，请检查后再试',VOICE_REMOTE_IDENTITY:'语音连接身份已失效，请重新打开历史',VOICE_REMOTE_EXPIRED:'这段语音已结束，请重新打开历史',VOICE_REMOTE_EPOCH:'电脑连接已变化，请重新打开历史',VOICE_REMOTE_CONFLICT:'请求内容与已有记录冲突，请先核对历史',VOICE_REMOTE_SIZE:'语音内容超过大小上限',VOICE_QUITTING:'电脑应用正在退出',VOICE_INPUT_LIMIT:'语音内容过多，请缩短内容后重试',VOICE_CHAT_FAILED:'聊天模型暂时无法回复，请检查电脑设置',VOICE_STATE_ERROR:'当前语音状态不支持此操作，请刷新后检查',VOICE_PLAN_CHANGED:'方案版本已变化，请刷新后再执行',VOICE_WORKSPACE_DENIED:'该工作区当前不可执行'};
  const error=code=>Object.assign(new Error(ERRORS[code]||ERRORS.VOICE_REMOTE_FAILED),{code:Object.hasOwn(ERRORS,code)?code:'VOICE_REMOTE_FAILED'});
  Object.assign(ERRORS,{VOICE_AUDIO_CANCELLED:'已取消语音任务',VOICE_AUDIO_LIMIT:'音频超过大小或时长上限',VOICE_REQUEST_INVALID:'音频请求无效',VOICE_BUSY:'已有语音任务正在处理',VOICE_ONLINE_FAILED:'在线语音暂不可用，请检查电脑服务或网络',VOICE_LOCAL_FALLBACK_FAILED:'电脑本机补转未完成，请重新录音',VOICE_PARTIAL_PLAYBACK:'本句朗读已中断，请勿重复播放',VOICE_VOICE_UNAVAILABLE:'所选音色暂不可用',VOICE_ACTIVATION_REQUIRED:'所选音色尚未确认激活费用，请在电脑处理',VOICE_SERVICE_UNAVAILABLE:'所选电脑语音服务不可用'});
  Object.assign(ERRORS,{VOICE_AUDIO_COMPRESSED:'压缩音频无效，请重新录音',VOICE_AUDIO_TIMEOUT:'音频传输超时，请停止后重新开始',VOICE_AUDIO_REUSED:'这轮音频已经尝试处理，请核对结果后重新录音',VOICE_MUTED:'当前朗读已静音',VOICE_NO_SPEECH:'没有收到录音，请重新开始说话'});
  const invalid=()=>{throw error('VOICE_REMOTE_ARGUMENT');};
  function record(value){if(!value||typeof value!=='object'||Array.isArray(value))return false;const proto=Object.getPrototypeOf(value);return proto===null||Object.getPrototypeOf(proto)===null;}
  // Copy bounded JSON data without invoking getters, toJSON, or inherited properties.
  function copy(value){
    const seen=new WeakSet();let nodes=0,chars=0;
    function visit(item,depth){
      if(++nodes>20000||depth>32)invalid();
      if(item===null||typeof item==='boolean')return item;
      if(typeof item==='number'){if(!Number.isFinite(item))invalid();return item;}
      if(typeof item==='string'){chars+=item.length;if(chars>MAX_PACKET)invalid();return item;}
      if(typeof item!=='object'||seen.has(item))invalid();seen.add(item);
      const array=Array.isArray(item);if(!array&&!record(item))invalid();
      const descriptors=Object.getOwnPropertyDescriptors(item),keys=Reflect.ownKeys(descriptors);
      if(array&&(item.length>4096||keys.length!==item.length+1))invalid();
      if(!array&&keys.length>4096)invalid();
      const result=array?[]:{};
      for(const key of keys){
        if(array&&key==='length')continue;
        const entry=descriptors[key];
        if(typeof key!=='string'||key.length>256||!entry.enumerable||!Object.hasOwn(entry,'value')||['__proto__','prototype','constructor'].includes(key))invalid();
        if(array&&!/^(0|[1-9]\d*)$/.test(key))invalid();
        chars+=key.length;if(chars>MAX_PACKET)invalid();result[key]=visit(entry.value,depth+1);
      }
      seen.delete(item);return result;
    }
    const result=visit(value,0);if(encoder.encode(JSON.stringify(result)).length>MAX_PACKET)invalid();return result;
  }
  function text(value,max=16000,bytes=64*1024,{empty=false,line=false}={}){
    if(typeof value!=='string'||value.length>max||encoder.encode(value).length>bytes||value.includes('\0')||(!empty&&!value.trim())||(line&&/[\r\n]/.test(value)))invalid();
  }
  function identifier(value){if(typeof value!=='string'||!UUID.test(value))invalid();}
  function inputFor(action,input){
    if(!Object.hasOwn(FIELDS,action))invalid();const value=copy(input);if(!record(value)||Object.keys(value).some(key=>!FIELDS[action].includes(key)))invalid();
    if(action==='start'){text(value.cwd,4096,4096,{line:true});if(Object.hasOwn(value,'modelKey'))text(value.modelKey,512,2048,{empty:true,line:true});if(Object.hasOwn(value,'historyId'))identifier(value.historyId);}
    if(['models','history'].includes(action)&&Object.hasOwn(value,'offset')&&(!Number.isSafeInteger(value.offset)||value.offset<0))invalid();
    if(action==='messages'&&Object.hasOwn(value,'before'))identifier(value.before);
    if(action==='send'){text(value.text);identifier(value.requestId);}
    if(action==='app-action'){text(value.text);if(Object.hasOwn(value,'targetKey')&&(typeof value.targetKey!=='string'||!/^[A-Za-z0-9._:-]{1,128}$/.test(value.targetKey)))invalid();}
    if(action==='app-action-confirm')identifier(value.confirmationId);
    if(action==='summarize'){identifier(value.requestId);if(Object.hasOwn(value,'instruction'))text(value.instruction,16000,64*1024,{empty:true});}
    if(action==='model')text(value.key,512,2048,{line:true});
    if(action==='context'){if(!Array.isArray(value.selectedPaths)||value.selectedPaths.length>20)invalid();for(const item of value.selectedPaths)text(item,4096,4096,{line:true});}
    if(action==='plan')identifier(value.id);
    if(action==='execute-plan'){identifier(value.planId);if(!Number.isSafeInteger(value.revision)||value.revision<1)invalid();}
    if(action==='save-plan'){
      identifier(value.planId);
      text(value.title,400,800,{line:true});if(Array.from(value.title).length>200||!record(value.sections)||Object.keys(value.sections).length!==SECTIONS.length)invalid();
      for(const key of SECTIONS)text(value.sections[key],8000,32*1024,{empty:true});
      if(!Number.isSafeInteger(value.revision)||value.revision<1)invalid();
      if(Object.hasOwn(value,'exportToProject')&&typeof value.exportToProject!=='boolean')invalid();
    }
    if(action.startsWith('audio-')){
      if(['audio-voices','audio-asr-start','audio-tts-start'].includes(action)&&!(action==='audio-tts-start'&&['mac','desktop'].includes(value.engine))&&!(typeof value.serviceId==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value.serviceId)))invalid();
      if(!['audio-services','audio-voices'].includes(action))identifier(value.requestId);
      if(action==='audio-voices'&&Object.hasOwn(value,'offset')&&(!Number.isSafeInteger(value.offset)||value.offset<0))invalid();
      if(action==='audio-asr-finish'&&(!Number.isSafeInteger(value.lastSeq)||value.lastSeq<0||value.lastSeq>=3000))invalid();
      if(action==='audio-tts-read'&&(!Number.isSafeInteger(value.seq)||value.seq<0||value.seq>=32768))invalid();
      if(action==='audio-tts-start'){
        if(Object.hasOwn(value,'engine')&&!['mac','desktop'].includes(value.engine)||value.engine!==undefined&&(Object.hasOwn(value,'serviceId')||Object.hasOwn(value,'voice'))||Object.hasOwn(value,'fastResponse')&&typeof value.fastResponse!=='boolean')invalid();
        text(value.text,600,2400);if(Object.hasOwn(value,'voice'))text(value.voice,256,1024,{line:true});if(!Number.isFinite(value.rate)||value.rate<.5||value.rate>2||!Number.isFinite(value.volume)||value.volume<0||value.volume>1)invalid();}
    }
    return value;
  }
  const byteArray=value=>ArrayBuffer.isView(value)&&Object.prototype.toString.call(value)==='[object Uint8Array]';
  function audioFormat(value,wireSize){return Number.isSafeInteger(value.rawBytes)&&value.rawBytes>0&&((value.mime==='audio/mpeg'&&value.compression==='none'&&value.rawBytes<=65536&&(wireSize===undefined||wireSize===value.rawBytes))||(value.mime==='audio/wav'&&value.compression==='gzip'&&value.rawBytes<=32768))&&(wireSize===undefined||wireSize>0&&wireSize<=65536);}
  function createRemoteVoiceClient({getContext,canSend,send,canSendAudio=()=>false,canLocalTts=()=>false,canDesktopTts=()=>false,sendBinary=()=>false,onState=()=>{},onDisconnect=()=>{},uuid=()=>globalThis.crypto.randomUUID(),randomToken=()=>Array.from(globalThis.crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('')}={}){
    if([getContext,canSend,send,canSendAudio,canLocalTts,canDesktopTts,sendBinary,onState,onDisconnect,uuid,randomToken].some(fn=>typeof fn!=='function'))invalid();
    const pending=new Map(),audioListeners=new Set(),invalidListeners=new Set();let active=null,generation=0,disposed=false,binaryBytes=0,previousAudioReady=false,previousLocalReady=false,previousDesktopReady=false;
    function notify(fn,value){try{const result=fn(value);if(result&&typeof result.then==='function')Promise.resolve(result).catch(()=>{});}catch{}}
    function context(){try{const value=getContext();if(typeof value?.agentEpoch!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(value.agentEpoch)||typeof value.authContext!=='string'||!HEX.test(value.authContext))return null;return {agentEpoch:value.agentEpoch,authContext:value.authContext};}catch{return null;}}
    const matches=(a,b)=>!!a&&!!b&&a.agentEpoch===b.agentEpoch&&a.authContext===b.authContext;
    function connected(){try{return canSend()===true;}catch{return false;}}
    function audioReady(){try{return canSendAudio()===true;}catch{return false;}}
    function localReady(){try{return audioReady()&&canLocalTts()===true;}catch{return false;}}
    function desktopReady(){try{return audioReady()&&canDesktopTts()===true;}catch{return false;}}
    function clearBinary(job){for(const key of ['outgoing','binary']){const bytes=key==='binary'?job.binary?.payload:job[key];if(bytes){binaryBytes-=bytes.length;bytes.fill(0);job[key]=null;}}job.metadata=null;}
    function settle(job,code,result){if(pending.get(job.reqId)!==job)return;pending.delete(job.reqId);clearTimeout(job.timer);clearBinary(job);if(code)job.reject(error(code));else job.resolve(result);}
    function abandon(job,readCode){settle(job,job.submitted&&!READ.has(job.action)?'VOICE_REMOTE_UNKNOWN':readCode);}
    function dropActive(reason){
      const previous=active;active=null;const stamp=++generation;
      if(previous){previous.sessionToken='';for(const job of [...pending.values()])if(job.generation===previous.generation&&!job.ending)abandon(job,'VOICE_REMOTE_DISCONNECTED');for(const listener of [...invalidListeners])notify(listener,reason);notify(onDisconnect,reason);}
      return stamp;
    }
    function disconnect(){
      const hadActive=!!active;dropActive('连接已中断，语音已停止；未确认的操作请先核对历史');
      for(const job of [...pending.values()])abandon(job,'VOICE_REMOTE_DISCONNECTED');
      return hadActive;
    }
    function changed(){
      const current=context(),audio=audioReady(),wasAudioReady=previousAudioReady,local=localReady(),wasLocalReady=previousLocalReady;const desktop=desktopReady(),wasDesktop=previousDesktopReady;previousAudioReady=audio;previousLocalReady=local;previousDesktopReady=desktop;
      if((active||pending.size)&&!connected()||active&&!matches(active,current)||[...pending.values()].some(job=>!matches(job,current))){disconnect();return;}
      const audioPending=[...pending.values()].filter(job=>job.action.startsWith('audio-'));
      if(!audio&&(wasAudioReady||audioPending.length)||wasLocalReady&&!local||wasDesktop&&!desktop){for(const job of audioPending)abandon(job,'VOICE_REMOTE_DISCONNECTED');for(const listener of [...invalidListeners])notify(listener,'音频连接已变化，录入和朗读已停止；文字聊天仍可继续。');}
    }
    function transmit(action,input,identity,ending=false,wire){
      if(pending.size>=16)return Promise.reject(error('VOICE_REMOTE_BUSY'));
      let reqId,packet;
      try{
        reqId=uuid();identifier(reqId);if(identity.used.has(reqId)||!ending&&identity.used.size>=32768)throw error('VOICE_REMOTE_LIMIT');
        packet=wire?{t:'voice_audio',version:1,kind:'asr',reqId,voiceId:identity.voiceId,sessionToken:identity.sessionToken,agentEpoch:identity.agentEpoch,...input,compression:'gzip',codec:'pcm_s16le',sampleRate:16000,channels:1}:{t:'voice',action,reqId,voiceId:identity.voiceId,sessionToken:identity.sessionToken,agentEpoch:identity.agentEpoch,input};
        if(encoder.encode(JSON.stringify(packet)).length>MAX_PACKET)invalid();
      }catch(value){return Promise.reject(error(value?.code==='VOICE_REMOTE_LIMIT'?'VOICE_REMOTE_LIMIT':'VOICE_REMOTE_ARGUMENT'));}
      identity.used.add(reqId);
      let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
      const job={reqId,voiceId:identity.voiceId,agentEpoch:identity.agentEpoch,authContext:identity.authContext,generation:identity.generation,action,ending,resolve,reject,submitted:false,audioRequestId:input.requestId,seq:input.seq};pending.set(reqId,job);
      if(wire){if(binaryBytes+wire.length>1024*1024){settle(job,'VOICE_REMOTE_BUSY');return promise;}job.outgoing=Uint8Array.from(wire);binaryBytes+=wire.length;}
      job.timer=setTimeout(()=>{
        abandon(job,'VOICE_REMOTE_TIMEOUT');
        if(action==='start'&&active?.generation===job.generation)dropActive('开始结果待确认，请重新打开历史核对');
      },['audio-chunk','audio-tts-read','audio-cancel'].includes(action)?15000:action==='audio-asr-start'||action==='audio-tts-start'?30000:READ.has(action)?30000:120000);
      try{
        job.submitted=true;
        if((wire?sendBinary(packet,job.outgoing):send(packet))!==true){job.submitted=false;settle(job,'VOICE_REMOTE_DISCONNECTED');if(!ending&&active?.generation===job.generation)disconnect();}
      }catch{
        abandon(job,'VOICE_REMOTE_DISCONNECTED');if(!ending&&active?.generation===job.generation)disconnect();
      }
      return promise;
    }
    function start(input){
      try{
        if(disposed)throw error('VOICE_REMOTE_CLOSED');const value=inputFor('start',input),current=context();
        if(!current||!connected()){disconnect();throw error('VOICE_REMOTE_NOT_READY');}
        const hadActive=!!active,expectedGeneration=generation+(hadActive?1:0);
        if(hadActive)end().catch(()=>{});
        if(generation!==expectedGeneration)throw error('VOICE_REMOTE_NOT_READY');
        const stamp=++generation,voiceId=uuid(),sessionToken=randomToken();identifier(voiceId);if(typeof sessionToken!=='string'||!HEX.test(sessionToken))invalid();
        if(stamp!==generation||!matches(current,context())||!connected())throw error('VOICE_REMOTE_NOT_READY');
        const starting={voiceId,sessionToken,...current,generation:stamp,ready:false,used:new Set()};active=starting;
        return transmit('start',value,starting).catch(failure=>{if(active===starting)dropActive('开始语音聊天失败，请重新打开历史核对');throw failure;});
      }catch(value){return Promise.reject(error(Object.hasOwn(ERRORS,value?.code)?value.code:'VOICE_REMOTE_ARGUMENT'));}
    }
    function request(action,input={}){
      try{
        if(disposed)throw error('VOICE_REMOTE_CLOSED');if(action==='start')invalid();const value=inputFor(action,input);changed();
        if(!active?.ready)throw error('VOICE_REMOTE_NOT_READY');if(!connected()){disconnect();throw error('VOICE_REMOTE_DISCONNECTED');}
        if(action.startsWith('audio-')&&!audioReady())throw error('VOICE_REMOTE_NOT_READY');
        if(action==='audio-tts-start'&&value.engine==='desktop'&&!desktopReady())throw error('VOICE_REMOTE_NOT_READY');
        if(action==='audio-tts-start'&&(value.engine==='mac'||Object.hasOwn(value,'fastResponse'))&&!localReady())throw error('VOICE_REMOTE_NOT_READY');
        if(action==='end')return end();return transmit(action,value,active);
      }catch(value){return Promise.reject(error(Object.hasOwn(ERRORS,value?.code)?value.code:'VOICE_REMOTE_ARGUMENT'));}
    }
    function audioChunk(input,wire){
      try{
        if(disposed)throw error('VOICE_REMOTE_CLOSED');const value=copy(input);
        if(!record(value)||Object.keys(value).some(key=>!['requestId','seq','rawBytes','last'].includes(key)))invalid();identifier(value.requestId);
        if(!Number.isSafeInteger(value.seq)||value.seq<0||value.seq>=3000||!Number.isSafeInteger(value.rawBytes)||value.rawBytes<2||value.rawBytes>32768||value.rawBytes%2||typeof value.last!=='boolean'||!value.last&&value.rawBytes<3200||!byteArray(wire)||!wire.length||wire.length>65536)invalid();
        changed();if(!active?.ready||!audioReady())throw error('VOICE_REMOTE_NOT_READY');return transmit('audio-chunk',value,active,false,wire);
      }catch(value){return Promise.reject(error(Object.hasOwn(ERRORS,value?.code)?value.code:'VOICE_REMOTE_ARGUMENT'));}
    }
    function pair(job){
      if(!job.binary||!job.metadata)return;
      const header=job.binary.header,metadata=job.metadata;
      if(['requestId','seq','mime','compression','rawBytes'].some(key=>header[key]!==metadata[key])){settle(job,'VOICE_REMOTE_ARGUMENT');return;}
      const wireBytes=job.binary.payload;binaryBytes-=wireBytes.length;job.binary=null;settle(job,null,{...metadata,wireBytes});
    }
    function receiveBinary(frame){
      changed();if(!active||!audioReady())return false;let header,payload;
      try{const entries=Object.getOwnPropertyDescriptors(frame);if(!Object.hasOwn(entries.header||{},'value')||!Object.hasOwn(entries.payload||{},'value'))return false;header=copy(entries.header.value);payload=entries.payload.value;}catch{return false;}
      if(!record(header)||Object.keys(header).some(key=>!['t','version','kind','to','reqId','voiceId','agentEpoch','requestId','seq','mime','compression','rawBytes'].includes(key))||header.t!=='voice_audio'||header.version!==1||header.kind!=='tts'||typeof header.to!=='string'||!header.to||header.to.length>128||encoder.encode(JSON.stringify(header)).length>2048||!byteArray(payload)||!audioFormat(header,payload.length))return false;
      const job=pending.get(header.reqId);if(!job||job.action!=='audio-tts-read'||header.voiceId!==job.voiceId||header.agentEpoch!==job.agentEpoch||header.requestId!==job.audioRequestId||header.seq!==job.seq||!matches(job,context()))return false;
      if(job.binary){settle(job,'VOICE_REMOTE_ARGUMENT');return false;}
      if(binaryBytes+payload.length>1024*1024){settle(job,'VOICE_REMOTE_BUSY');return false;}
      job.binary={header,payload:Uint8Array.from(payload)};binaryBytes+=payload.length;pair(job);return true;
    }
    function end(){
      if(!active)return Promise.resolve({ended:true});
      const previous={...active,sessionToken:active.sessionToken},canEnd=matches(previous,context())&&connected()&&!disposed;
      dropActive('语音聊天已结束');
      if(!canEnd||!matches(previous,context())||!connected()||disposed){previous.sessionToken='';return Promise.reject(error('VOICE_REMOTE_UNKNOWN'));}
      try{return transmit('end',{},previous,true);}finally{previous.sessionToken='';}
    }
    function receive(packet){
      changed();let value;
      try{value=copy(packet);if(!record(value))return false;}catch{return false;}
      if(value.t==='voice_audio_text'){
        if(!active||!audioReady()||value.voiceId!==active.voiceId||value.agentEpoch!==active.agentEpoch||Object.keys(value).some(key=>!['t','to','voiceId','agentEpoch','requestId','text','final'].includes(key)))return false;
        try{identifier(value.requestId);text(value.text,16000,64*1024,{empty:true});if(typeof value.final!=='boolean')return false;}catch{return false;}
        for(const listener of [...audioListeners])notify(listener,{requestId:value.requestId,text:value.text,final:value.final});return true;
      }
      if(value.t==='voice_state'){
        if(!active||value.voiceId!==active.voiceId||value.agentEpoch!==active.agentEpoch||!record(value.state)||Object.keys(value).some(key=>!['t','to','voiceId','agentEpoch','state'].includes(key)))return false;
        notify(onState,value.state);return true;
      }
      if(value.t!=='voice_ack'||Object.keys(value).some(key=>!['t','to','reqId','voiceId','agentEpoch','ok','result','error','code'].includes(key)))return false;
      const job=pending.get(value.reqId);if(!job||value.voiceId!==job.voiceId||value.agentEpoch!==job.agentEpoch||typeof value.ok!=='boolean'||!matches(job,context()))return false;
      if(value.ok){
        if(job.action==='audio-tts-read'){
          const result=value.result;
          if(!record(result)||result.requestId!==job.audioRequestId||result.seq!==job.seq||typeof result.done!=='boolean'){settle(job,'VOICE_REMOTE_ARGUMENT');return true;}
          if(result.done===false){
            if(result.binary!==true||!audioFormat(result)||Object.keys(result).some(key=>!['requestId','seq','done','binary','mime','compression','rawBytes'].includes(key))||job.metadata){settle(job,'VOICE_REMOTE_ARGUMENT');return true;}
            job.metadata=result;pair(job);return true;
          }
          if(job.binary||Object.keys(result).some(key=>!['requestId','seq','done','engine','voice','spokenText','fallback','notice','usage','code','error'].includes(key))){settle(job,'VOICE_REMOTE_ARGUMENT');return true;}
        }
        if(job.action==='audio-chunk'&&(!record(value.result)||value.result.requestId!==job.audioRequestId||value.result.seq!==job.seq||value.result.accepted!==true)){settle(job,'VOICE_REMOTE_ARGUMENT');return true;}
        if(job.action==='start'&&active?.generation===job.generation)active.ready=true;settle(job,null,value.result);
      }
      else{
        const code=typeof value.code==='string'&&Object.hasOwn(ERRORS,value.code)?value.code:'VOICE_REMOTE_FAILED';settle(job,code);
        if(active?.generation===job.generation&&(job.action==='start'||['VOICE_REMOTE_IDENTITY','VOICE_REMOTE_EXPIRED','VOICE_REMOTE_EPOCH','VOICE_QUITTING'].includes(code)))dropActive('语音连接已失效，请检查电脑后重新打开历史');
      }
      return true;
    }
    function subscribe(set,listener){if(disposed||typeof listener!=='function'||set.size>=16)invalid();set.add(listener);return ()=>set.delete(listener);}
    function dispose(){if(disposed)return;disposed=true;disconnect();audioListeners.clear();invalidListeners.clear();}
    function identity(){changed();return active?{voiceId:active.voiceId,agentEpoch:active.agentEpoch}:null;}
    return {start,request,end,audioChunk,receive,receiveBinary,changed,disconnect,dispose,identity,onAudioText:listener=>subscribe(audioListeners,listener),onInvalidated:listener=>subscribe(invalidListeners,listener)};
  }
  return {createRemoteVoiceClient};
});
