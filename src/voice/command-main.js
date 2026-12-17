'use strict';
const {randomUUID}=require('node:crypto');
const {requiresIntentReview,classifyHandoff}=require('./handoff-intent');
const {createHandoffTrace}=require('./handoff-trace');
const {createEchoGuard}=require('../app-actions/echo');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const FINAL_ROUTES=new Set(['voice-audio:transcribe','voice-audio:realtime-stop','voice-online:asr-finish','voice-interrupt:transcribe']);
const START_ROUTES=new Set(['voice-audio:begin-listening','voice-audio:realtime-start','voice-online:asr-start']);
const CANCEL_ROUTES=new Set(['voice-audio:cancel','voice-online:cancel','voice-interrupt:stop']);
const MAX_SCOPES=32,SCOPE_TTL=300000,MAX_INTENT_REVIEWS=8,INTENT_WINDOW=60000;
const MESSAGES={VOICE_COMMAND_INVALID:'语音口令请求无效',VOICE_COMMAND_PLAN:'还没有整理好的方案',VOICE_COMMAND_LIMIT:'待确认的语音请求过多，请稍后再试',VOICE_COMMAND_EXECUTION:'方案交接未能确认，请查看执行记录，不会自动重试',VOICE_COMMAND_BUSY:'这个对话正在执行任务，请等它结束后再交给它',VOICE_COMMAND_DESTINATION:'这个对话已经不可用，请重新选择'};
const invalid=()=>Object.assign(new Error(MESSAGES.VOICE_COMMAND_INVALID),{code:'VOICE_COMMAND_INVALID'});
function createVoiceCommandDesktop({handle,getIdentity,getSender,getPlan,execute,getSettings,powerMonitor,isQuitting=()=>false,
  ensurePlan,listDestinations,resolveDestination,handoffIntent,classifyIntent,trace:traceWrite,
  actionService=null,echoGuard=null,speechStarted=null,
  now=Date.now,controllerFactory=options=>require('./voice-commands').createVoiceCommands(options)}={}){
  const powerListeners=[],scopes=new Map(),paused=new Set(),intentReviews=new Map();let disposed=false,started=false;
  // 13A TTS 回声防护：观察可信 synthesize 的 spokenText 与实际 WAV 时长，动作 ASR
  // 高度重合时静默忽略（不执行、不进聊天）。12 节交接语义不变。
  const echo=echoGuard||createEchoGuard({now});
  // 12.2：交接流程只记「哪一步」。内部步骤与渲染层 trace 路由共用同一份白名单
  // 和限流额度；主进程通过 write 钩子用现有应用日志输出。
  const traceRecorder=createHandoffTrace({now,write:typeof traceWrite==='function'?traceWrite:undefined});
  const identity=sender=>{
    const v=getIdentity(sender);if(disposed||isQuitting()||!v||!/^desktop:[1-9]\d{0,15}$/.test(v.owner)||!Number.isSafeInteger(v.epoch)||v.epoch<0||getSender(v.owner)!==sender||sender?.isDestroyed?.())throw invalid();return v;
  };
  const current=(owner,epoch)=>{try{const value=identity(getSender(owner));return value.owner===owner&&value.epoch===epoch;}catch{return false;}};
  function drop(owner,epoch){const scope=scopes.get(owner);if(scope&&scope.epoch===epoch)scopes.delete(owner);}
  const controller=controllerFactory({getPlan,execute,getSettings,isCurrentOwner:current,...(ensurePlan?{ensurePlan}:{}),...(listDestinations?{listDestinations}:{}),...(resolveDestination?{resolveDestination}:{}),...(handoffIntent?{handoffIntent}:{}),trace:traceRecorder.trace,onState:({owner,epoch,confirmation})=>{
    // A new card, its arm transition, or revocation invalidates all earlier audio.
    drop(owner,epoch);
    if(current(owner,epoch))try{getSender(owner).send('voice-command:event',{type:'state',state:confirmation});}catch{}
  }});
  function context(owner,epoch){
    if(disposed||paused.size||getSettings()?.voiceCommandsEnabled!==true)return null;
    // 活动全局动作问题以 id:phase:turn 进入 capture context：旧录音不能反用。
    const actionState=actionService&&typeof actionService.contextOf==='function'?actionService.contextOf(owner,epoch):null;
    if(actionState)return actionState;
    const value=controller.getState(owner,epoch);
    // turn 进上下文：reask 换轮后，更早一轮的在途录音无法再换取新 proof。
    return value?value.id+':'+value.phase+':'+(value.turn||0):'none';
  }
  // The yes/no model review is a courtesy, not a right: at most
  // MAX_INTENT_REVIEWS asks per owner per minute, then ambiguity is ignored.
  function intentBudget(owner){
    const time=now();if(!Number.isSafeInteger(time))return false;
    // 有界：换新窗口循环递增会让 Map 只增不减；超过容量先淘汰最早记录的 owner。
    if(!intentReviews.has(owner)&&intentReviews.size>=MAX_SCOPES)for(const oldest of intentReviews.keys()){intentReviews.delete(oldest);break;}
    const entry=intentReviews.get(owner)||{stamps:[]};
    entry.stamps=entry.stamps.filter(stamp=>time-stamp<INTENT_WINDOW);
    if(entry.stamps.length>=MAX_INTENT_REVIEWS)return false;
    entry.stamps.push(time);intentReviews.set(owner,entry);return true;
  }
  function active(scope){
    if(!scope||scopes.get(scope.owner)!==scope)return false;
    try{if(current(scope.owner,scope.epoch)&&now()<scope.until&&context(scope.owner,scope.epoch)===scope.context&&scopes.get(scope.owner)===scope)return true;}catch{}
    if(scopes.get(scope.owner)===scope)scopes.delete(scope.owner);return false;
  }
  function capture(owner){
    drop(owner.owner,owner.epoch);for(const scope of [...scopes.values()])active(scope);
    if(scopes.size>=MAX_SCOPES)return null;
    try{const state=context(owner.owner,owner.epoch);if(state===null)return null;
      const scope={...owner,context:state,until:now()+SCOPE_TTL,kind:'capture',requestId:null,ready:false,operation:{}};scopes.set(owner.owner,scope);return scope;
    }catch{return null;}
  }
  function fields(input,keys){if(!input||typeof input!=='object'||Array.isArray(input)||![null,Object.prototype].includes(Object.getPrototypeOf(input))||Object.keys(input).some(k=>!keys.includes(k)))throw invalid();}
  function route(name,keys,run){handle('voice-command:'+name,async(event,input)=>{try{const owner=identity(event.sender);fields(input,keys);return await run(owner,input);}
    catch(error){const code=Object.hasOwn(MESSAGES,error?.code)?error.code:'VOICE_COMMAND_INVALID';return {error:MESSAGES[code],code};}});}
  route('consume',['recognitionId','planId','revision'],async(owner,input)=>{
    if(!UUID.test(input.recognitionId||'')||(input.planId!==undefined&&!UUID.test(input.planId))||(input.revision!==undefined&&(!Number.isSafeInteger(input.revision)||input.revision<1)))throw invalid();
    const planResult=await controller.consumeFinal({...owner,requestId:input.recognitionId,...(input.planId!==undefined?{planId:input.planId}:{}),...(input.revision!==undefined?{revision:input.revision}:{})});
    // 13A 优先级：交接层没有这条 final（动作服务登记）或明确放行普通聊天时，
    // 动作服务消费自己的 proof；它不认识就原样返回（普通聊天/ignored）。
    if(actionService&&(!planResult||planResult.kind==='ignored')){
      try{const action=await actionService.consume({owner:owner.owner,epoch:owner.epoch,recognitionId:input.recognitionId});
        if(action&&action.kind!=='ignored')return action;
        if(action&&action.kind==='ignored')return action; // 回声：静默，不进聊天
      }catch{}
    }
    return planResult;
  });
  route('arm',['id'],(owner,input)=>{if(!UUID.test(input.id||''))throw invalid();
    const planned=controller.arm({...owner,id:input.id});
    if(planned||controller.getState(owner.owner,owner.epoch))return planned;
    // 交接层不认识的 id 落到动作服务（同一身份校验，无新通道）。
    if(actionService){try{return actionService.arm({owner:owner.owner,epoch:owner.epoch,id:input.id});}catch{return null;}}
    return planned;});
  route('select',['id','destination','sessionId','turn','choice'],(owner,input)=>{
    if(!UUID.test(input.id||''))throw invalid();
    // 13A 备用选择按钮（Root UI，不造 ASR）：destination==='app-action' 时带当前
    // turn，且 sessionId（候选 ref）与 choice（无 ref 候选的 1 起序号）恰好一个；
    // 协调器再核 owner/epoch/id/selecting/turn，走与口头选择相同的补参→重解析→
    // 风险确认路径，绝不能经按钮越过 risky 口头/原生。
    if(input.destination==='app-action'){
      if(!Number.isSafeInteger(input.turn)||input.turn<0)throw invalid();
      const byRef=input.sessionId!==undefined,byChoice=input.choice!==undefined;
      if(byRef===byChoice)throw invalid();
      if(byRef&&(typeof input.sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(input.sessionId)))throw invalid();
      if(byChoice&&(!Number.isSafeInteger(input.choice)||input.choice<1||input.choice>10))throw invalid();
      if(!actionService||typeof actionService.selectItem!=='function')return null;
      return actionService.selectItem({owner:owner.owner,epoch:owner.epoch,id:input.id,turn:input.turn,
        ...(byRef?{ref:input.sessionId}:{choice:input.choice})});
    }
    // 12 节选择 schema 不变：turn/choice 只属于 app-action 分支。
    if(input.turn!==undefined||input.choice!==undefined)throw invalid();
    // 12.1：方案取舍（用原来的/新做一个）只在 plan-selecting 阶段有效，
    // 由 controller 校验阶段；普通目的地选择不认识这两个值。
    if(['reuse-plan','new-plan'].includes(input.destination)){
      if(input.sessionId!==undefined)throw invalid();
      return controller.select({...owner,id:input.id,destination:input.destination});
    }
    if(!['new-window','existing-session'].includes(input.destination))throw invalid();
    if(input.destination==='existing-session'){if(typeof input.sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(input.sessionId))throw invalid();}
    else if(input.sessionId!==undefined)throw invalid();
    return controller.select({...owner,id:input.id,destination:input.destination,...(input.sessionId!==undefined?{sessionId:input.sessionId}:{})});
  });
  route('destinations',[],owner=>controller.getState(owner.owner,owner.epoch));
  // 14.1 开口即宽限：渲染层只上报「开口了」+当前问题 id。只有同 owner/epoch、
  // active 且 ready（无在途转写 operation）的真实录音 scope 允许上报；id 必须
  // 等于当前问题（12 或 13A），不同问题不能续命。绝不铸造任何 proof。
  route('answer-start',['id'],(owner,input)=>{
    if(input.id!==undefined&&!UUID.test(input.id))throw invalid();
    const scope=scopes.get(owner.owner);
    if(!scope||!active(scope)||scope.epoch!==owner.epoch||!scope.ready||scope.operation)return {extended:false};
    let extended=false;
    try{if(typeof controller.speechStarted==='function')extended=controller.speechStarted(owner.owner,owner.epoch)===true||extended;}catch{}
    if(actionService&&typeof actionService.speechStarted==='function'){
      try{extended=actionService.speechStarted(owner.owner,owner.epoch,input.id)===true||extended;}catch{}}
    return {extended,...(extended?{state:controller.getState(owner.owner,owner.epoch)||actionService?.getState?.(owner.owner,owner.epoch)||null}:{})};
  });
  // 12.2：渲染层只上报「哪一步」——字段只允许 {step}，白名单之外和超限一律拒绝。
  route('trace',['step'],(owner,input)=>({ok:traceRecorder.trace(input.step)===true}));
  // Button entry for the same destination picker the spoken path uses. It never
  // fabricates ASR text, never registers a final and never executes directly.
  route('prepare',['target'],(owner,input)=>{
    if(!['claude','codex'].includes(input.target))throw invalid();
    return controller.prepareForOwner(owner.owner,owner.epoch,{target:input.target});
  });
  route('confirm',['id'],async(owner,input)=>{if(!UUID.test(input.id||''))throw invalid();
    const planned=await controller.confirm({...owner,id:input.id,source:'button'});
    if(planned&&planned.kind!=='ignored')return planned;
    if(actionService){try{const action=await actionService.confirm({owner:owner.owner,epoch:owner.epoch,id:input.id,source:'button'});
      if(action&&action.kind!=='ignored')return action;}catch{}}
    return planned;});
  route('cancel',['id'],(owner,input)=>{if(input.id!==undefined&&!UUID.test(input.id))throw invalid();
    if(input.id===undefined||controller.getState(owner.owner,owner.epoch)?.id===input.id)drop(owner.owner,owner.epoch);
    if(actionService){try{actionService.cancel({owner:owner.owner,epoch:owner.epoch,...(input.id!==undefined?{id:input.id}:{})});}catch{}}
    return controller.cancel({...owner,...input});});
  function wrap(name,handler){
    // 13A 回声观察：synthesize 不在 gate 集合里会早退；成功合成的 spokenText
    // 与实际 WAV 时长必须在此记录，否则回声防护整条失效。
    if(name==='voice-audio:synthesize'){
      return async(event,input)=>{
        const result=await handler(event,input);
        if(result&&!result.error&&!result.code&&result.spokenText)
          try{echo.noteSpoken({bytes:result.bytes,spokenText:result.spokenText});}catch{}
        return result;
      };
    }
    if(!FINAL_ROUTES.has(name)&&!START_ROUTES.has(name)&&!CANCEL_ROUTES.has(name))return handler;
    return async(event,input)=>{
      let owner;try{owner=identity(event.sender);}catch{return {error:'语音窗口已变化',code:'VOICE_AUDIO_CANCELLED'};}
      let scope=scopes.get(owner.owner);if(!active(scope)||scope?.epoch!==owner.epoch)scope=null;
      if(CANCEL_ROUTES.has(name)||name==='voice-audio:realtime-stop'&&input?.cancel===true){
        if(scope&&(input?.requestId===undefined||input.requestId===scope.requestId)){
          // Online client fallback cancels this transport branch, then transcribes the same recording/id.
          if(name==='voice-online:cancel'&&input?.requestId===scope.requestId&&['online','fallback'].includes(scope.kind)){scope.kind='fallback';scope.operation=null;scope.ready=true;}
          else drop(owner.owner,owner.epoch);
        }
        return handler(event,input);
      }
      let operation=null;
      if(name==='voice-audio:begin-listening')scope=capture(owner);
      else if(START_ROUTES.has(name)){
        if(scope?.kind==='capture'&&scope.ready&&!scope.operation&&UUID.test(input?.requestId||'')){
          scope.requestId=input.requestId;scope.kind=name==='voice-audio:realtime-start'?'realtime':'online';scope.ready=false;scope.operation={};
        }else scope=null;
      }else if(FINAL_ROUTES.has(name)){
        const kind=name==='voice-audio:realtime-stop'?'realtime':name==='voice-online:asr-finish'?'online':'local';
        const matches=scope?.ready&&!scope.operation&&(kind==='local'?(scope.kind==='capture'&&UUID.test(input?.requestId||'')||scope.kind==='fallback'&&input?.requestId===scope.requestId):scope.kind===kind&&(kind==='realtime'||input?.requestId===scope.requestId));
        if(matches){if(kind==='local'){scope.kind='local';scope.requestId=input.requestId;}scope.operation={};
          // 真实 ASR 转写可能耗时数秒：在窗口内开转写即进入有界宽限，保住在途
          // proof 的轮次绑定；静音（没有转写请求）仍按原 5 秒取消。
          if(typeof controller.holdAnswer==='function')try{controller.holdAnswer(owner.owner,owner.epoch);}catch{}}
        else scope=null;
      }
      operation=scope?.operation;
      let result;try{result=await handler(event,input);}catch(error){
        if(scope&&scopes.get(scope.owner)===scope&&scope.operation===operation){if(scope.kind==='online'){scope.kind='fallback';scope.operation=null;scope.ready=true;}else drop(scope.owner,scope.epoch);}throw error;
      }
      if(!scope||!active(scope)||scope.operation!==operation)return result;
      const successful=result&&!result.error&&!result.code;
      if(START_ROUTES.has(name)){
        if(successful&&(name==='voice-audio:begin-listening'?result.ready===true:result.requestId===scope.requestId)){scope.ready=true;scope.operation=null;scope.micOpenAt=now();}
        else if(scope.kind==='online'){scope.kind='fallback';scope.operation=null;scope.ready=true;}else drop(scope.owner,scope.epoch);
        return result;
      }
      if(successful&&typeof result.text==='string'&&result.requestId===scope.requestId){
        // 18.6：短确认词的回声兜底需要「开麦时刻」——在 scope 被丢弃前取出。
        const micOpenAt=scope.micOpenAt||0;
        drop(scope.owner,scope.epoch);
        // 打断录音可能带有播放尾音：相似朗读不能成为动作或交接的凭证。
        if(name==='voice-interrupt:transcribe'&&echo.isEcho(result.text,{micOpenAt}))return result;
        const recognitionId=randomUUID();
        // 13A 优先级：动作服务先问（本地规则/活动动作问题/回声）；它消费的
        // final 不再进交接 finals，也不再触发意图审查模型请求。
        // 12 节活动问题绝对优先：有方案卡/确认/选择时，这句话必须交给 12 层
        // classify（「新建」「第一个」「确定」都可能是 12 的答案），13A 绝不抢
        // （包括 echo 与普通规划）。
        const legacyActive=typeof controller.getState==='function'?controller.getState(owner.owner,owner.epoch):null;
        if(!legacyActive&&actionService){
          try{if(await actionService.onFinal({owner:owner.owner,epoch:owner.epoch,recognitionId,text:result.text,
            echo:echo.isEcho(result.text,{micOpenAt})})===true)return {...result,recognitionId,appAction:true};}catch{}
        }
        // Only ambiguous trusted finals may ask the chat model one yes/no question;
        // it may confirm the default target but never choose or execute anything.
        // The ask is rate limited so a noisy session cannot spam the model.
        let intent=null;
        if(typeof classifyIntent==='function'&&requiresIntentReview(result.text)&&intentBudget(owner.owner)){
          try{if(await classifyIntent({owner:owner.owner,epoch:owner.epoch,text:result.text})===true)intent={target:'claude'};}catch{}
        }
        if(controller.registerFinal(owner.owner,owner.epoch,recognitionId,result.text,intent))return {...result,recognitionId};
      }else if(scope.kind==='online'){scope.kind='fallback';scope.operation=null;scope.ready=true;}else drop(scope.owner,scope.epoch);
      return result;
    };
  }
  function pause(reason,value){if(value){paused.add(reason);scopes.clear();}else paused.delete(reason);controller.setPaused(reason,value);
    if(actionService){try{actionService.setPaused(reason,value);}catch{}}}
  function bind(name,reason,value){const listener=()=>{if(!disposed)pause(reason,value);};powerMonitor?.on?.(name,listener);powerListeners.push([name,listener]);}
  function start(){if(started||disposed)return;started=true;bind('lock-screen','lock',true);bind('unlock-screen','lock',false);bind('suspend','suspend',true);bind('resume','suspend',false);
    let locked=false;try{locked=powerMonitor?.getSystemIdleState?.(1)==='locked';}catch{locked=true;}if(locked)pause('lock',true);
  }
  function closeOwner(sender,epoch){if(Number.isSafeInteger(sender?.id)&&Number.isSafeInteger(epoch)){const owner='desktop:'+sender.id;drop(owner,epoch);intentReviews.delete(owner);controller.closeOwner(owner,epoch);
    if(actionService){try{actionService.closeOwner(owner,epoch);}catch{}}}}
  function refresh(owner){const sender=getSender(owner);try{const value=identity(sender);controller.getState(value.owner,value.epoch);active(scopes.get(owner));}catch{scopes.delete(owner);}}
  function dispose(){if(disposed)return;disposed=true;scopes.clear();intentReviews.clear();for(const [name,fn]of powerListeners)powerMonitor?.removeListener?.(name,fn);controller.dispose();
    try{echo.dispose();}catch{}
    if(actionService){try{actionService.dispose();}catch{}}}
  // Public main-process entry so UI code can forward a button press without
  // going through a renderer event. Same picker, same confirm pipeline.
  function prepareForOwner(owner,epoch,options={}){
    if(typeof owner!=='string'||!Number.isSafeInteger(epoch)||disposed||isQuitting()||current(owner,epoch)!==true)throw invalid();
    const target=options?.target===undefined?'claude':options.target;
    if(!['claude','codex'].includes(target))throw invalid();
    return controller.prepareForOwner(owner,epoch,{target});
  }
  // 主进程受身份校验的目的地委托（main.voiceSelectDestination 的正确入口）：
  // 校验 owner/epoch 与当前窗口身份后才转发 controller.select，不另开无校验通道。
  async function selectForOwner(owner,epoch,input={}){
    if(typeof owner!=='string'||!Number.isSafeInteger(epoch)||disposed||isQuitting())throw invalid();
    const {id,destination,sessionId}=input||{};
    if(!UUID.test(id||''))throw invalid();
    if(!['new-window','existing-session','reuse-plan','new-plan'].includes(destination))throw invalid();
    if(destination==='existing-session'&&(typeof sessionId!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(sessionId)))throw invalid();
    const value=identity(getSender(owner));
    if(value.owner!==owner||value.epoch!==epoch)throw invalid();
    return controller.select({owner,epoch,id,destination,...(sessionId!==undefined?{sessionId}:{})});
  }
  return {wrap,start,closeOwner,refresh,prepareForOwner,selectForOwner,dispose};
}
module.exports={createVoiceCommandDesktop};
