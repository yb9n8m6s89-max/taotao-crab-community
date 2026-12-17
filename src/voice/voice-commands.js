'use strict';
const crypto=require('node:crypto'),path=require('node:path');
const {classifyHandoff,classifyDestinationReply,extractHandoffTask}=require('./handoff-intent');
const FINAL_TTL=30000,PREPARE_TTL=180000,CONFIRM_MS=5000,ANSWER_GRACE=30000,MAX_FINALS=256,MAX_CONFIRMATIONS=32,MAX_ITEMS=10;
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const validRef=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
const identity=(owner,epoch)=>typeof owner==='string'&&/^desktop:[1-9][0-9]{0,15}$/.test(owner)&&Number.isSafeInteger(epoch)&&epoch>=0;
const messages={VOICE_COMMAND_INVALID:'语音口令请求无效',VOICE_COMMAND_PLAN:'还没有整理好的方案',VOICE_COMMAND_LIMIT:'待确认的语音请求过多，请稍后再试',VOICE_COMMAND_EXECUTION:'方案交接未能确认，请查看执行记录，不会自动重试',VOICE_COMMAND_BUSY:'这个对话正在执行任务，请等它结束后再交给它',VOICE_COMMAND_DESTINATION:'这个对话已经不可用，请重新选择'};
const failure=code=>Object.assign(new Error(messages[code]),{code});
const ignored=(allowChat=false)=>({kind:'ignored',allowChat});
const ACTIONS={取消:'cancel',算了:'cancel',不用了:'cancel',缩小:'minimize',缩小光球:'minimize',结束:'end',结束聊天:'end',结束语音:'end',暂停:'pause',暂停聊天:'pause',暂停语音:'pause',确定:'confirm',确认:'confirm',确定执行:'confirm',确认执行:'confirm',整理成文档:'summarize',整理成方案:'summarize'};
function createVoiceCommands({getPlan,execute,getSettings,isCurrentOwner,now=Date.now,setTimer=setTimeout,clearTimer=clearTimeout,onState=()=>{},
  ensurePlan,listDestinations,resolveDestination,handoffIntent=classifyHandoff,handoffTask=extractHandoffTask,trace}={}){
  if([getPlan,execute,getSettings,isCurrentOwner,now,setTimer,clearTimer,onState,handoffIntent,handoffTask].some(fn=>typeof fn!=='function'))throw failure('VOICE_COMMAND_INVALID');
  for(const hook of [ensurePlan,listDestinations,resolveDestination])if(hook!==undefined&&typeof hook!=='function')throw failure('VOICE_COMMAND_INVALID');
  // 12.2：只记步骤的 trace；任何 trace 异常都不能影响交接安全链路。
  const step=name=>{if(typeof trace==='function')try{trace(name);}catch{}};
  const finals=new Map(),confirmations=new Map(),dispatches=new Map(),closing=new Set(),paused=new Set();
  // 异步交接的按 owner 代次守卫：remove/cancel 使旧代次失效，await 之后的
  // 建题必须核代次，取消/关窗期间绝不能开出新问题。transitioning 防并发重建。
  // pendingTransitions 给每个在途异步段计数，让代次记录活到异步结束。
  const generations=new Map(),transitioning=new Set(),pendingTransitions=new Map();
  let disposed=false,lastTime=0;
  const key=(owner,epoch)=>owner+':'+epoch;
  // 代次记录的有界清理：键上没有任何在途异步操作（transitioning/pending）、
  // 活动问题、在途执行、proof 或关窗标记时，其代次记录可以安全删除——此刻
  // 不存在握着旧代次的在途操作，之后新开的操作会取到新的基准代次，清理加
  // 重开同键绝不会让旧操作复活（无 ABA）。
  function hasFinals(owner,epoch){for(const f of finals.values())if(f.owner===owner&&f.epoch===epoch)return true;return false;}
  function cleanable(owner,epoch){const k=key(owner,epoch);
    return !transitioning.has(k)&&!pendingTransitions.has(k)&&!confirmations.has(k)&&!dispatches.has(k)&&!closing.has(k)&&!hasFinals(owner,epoch);}
  function sweepKey(owner,epoch){const k=key(owner,epoch);if(generations.has(k)&&cleanable(owner,epoch))generations.delete(k);}
  function sweep(){for(const k of [...generations.keys()]){const cut=k.lastIndexOf(':'),owner=k.slice(0,cut),epoch=Number(k.slice(cut+1));
    if(Number.isSafeInteger(epoch)&&cleanable(owner,epoch))generations.delete(k);}}
  function noteGeneration(k){
    if(!generations.has(k)&&generations.size>=512)sweep();
    generations.set(k,(generations.get(k)||0)+1);}
  function beginPending(k){pendingTransitions.set(k,(pendingTransitions.get(k)||0)+1);}
  function endPending(k){const n=(pendingTransitions.get(k)||0)-1;
    if(n<=0){pendingTransitions.delete(k);const cut=k.lastIndexOf(':');sweepKey(k.slice(0,cut),Number(k.slice(cut+1)));}
    else pendingTransitions.set(k,n);}
  function clock(){const time=now();if(!Number.isSafeInteger(time)||time<0)throw failure('VOICE_COMMAND_INVALID');return lastTime=Math.max(lastTime,time);}
  function classify(text,c){
    const value=text.trim().toLowerCase().replace(/\s+/gu,'').replace(/[。！!？?，,、；;：:.]+$/u,'');
    if(Object.hasOwn(ACTIONS,value))return {command:ACTIONS[value]};
    const reply=classifyDestinationReply(text);
    // 「某某那个对话」在选择阶段优先按目的地名字理解：标题只是数据，标题
    // 里嵌着「交给Claude」也不能当成新一轮交接。其余阶段不采纳这个名字。
    if(reply&&reply.choice==='name'&&c&&c.phase==='selecting')return {command:'select-name',name:reply.name};
    // 12.1：方案取舍只在 plan-selecting 阶段被采纳；第一个/第二个走通用序号
    // 通道（items[0]=沿用旧卡，items[1]=新做），其余序号当作没听懂复述。
    if(c&&c.phase==='plan-selecting'){
      if(reply?.choice==='plan-reuse')return {command:'plan-choice:reuse-plan'};
      if(reply?.choice==='plan-new')return {command:'plan-choice:new-plan'};
    }
    // 「新简」是 Whisper 对「新建」的稳定同音误转写，只在活动的普通窗口选择
    // 阶段接纳；其余阶段一律不采纳——绝不确认、绝不执行、也不当交接。
    if(reply?.choice==='index'&&reply.homophone===true&&(!c||c.phase!=='selecting'))return null;
    const intent=handoffIntent(text);
    if(intent)return {command:'handoff:'+intent.target};
    if(!reply)return null;
    if(reply.choice==='confirm')return {command:'confirm'};
    if(reply.choice==='cancel')return {command:'cancel'};
    if(reply.choice==='index')return {command:'select:'+reply.index};
    return null;
  }
  function dto(c){
    const out={id:c.id,owner:c.owner,epoch:c.epoch,planId:c.planId,revision:c.revision,target:c.target,title:c.title,projectName:c.projectName,prompt:c.prompt,
      phase:c.phase,deadline:c.deadline,destination:c.destination||'new-window',sessionId:c.sessionId||null,riskConfirm:!!c.riskConfirm,turn:c.turn||0};
    if(c.phase==='selecting'||c.phase==='plan-selecting'){
      if(c.phase==='selecting')out.defaultDestination=c.defaultDestination??null;
      if(Array.isArray(c.items))out.items=c.phase==='plan-selecting'?
        // 方案取舍只暴露 kind 与标题；任务原话只留在主进程。
        c.items.map(item=>({kind:item.kind,title:item.title})):
        c.items.map(item=>({kind:item.kind,title:item.title,projectName:item.projectName,busy:item.busy,
          permissionMode:item.permissionMode,...(item.sessionId?{sessionId:item.sessionId}:{}),
          ...(Number.isSafeInteger(item.updatedAt)?{updatedAt:item.updatedAt}:{})}));
    }
    return out;
  }
  function notify(c,value){try{const result=onState({owner:c.owner,epoch:c.epoch,confirmation:value});if(result&&typeof result.catch==='function')result.catch(()=>{});}catch{}}
  // 状态被移除即代次推进：在途的异步建题/选路在 await 后核到新代次就必须放弃。
  function remove(c){
    if(!c||confirmations.get(c.key)!==c)return false;
    confirmations.delete(c.key);noteGeneration(c.key);
    try{clearTimer(c.timer);}catch{}notify(c,null);return true;
  }
  // baseAllowed 的 manual 通道：手动按钮入口（prepareForOwner/confirm）不依赖
  // 「用嘴下令」开关——开关只管 ASR 口令 finals；但 owner 身份/锁屏/暂停照旧强制。
  function baseAllowed(owner,epoch,manual=false){try{return !disposed&&!paused.size&&!closing.has(key(owner,epoch))&&identity(owner,epoch)&&isCurrentOwner(owner,epoch)===true&&(manual===true||getSettings()?.voiceCommandsEnabled===true);}catch{return false;}}
  function allowed(owner,epoch){return baseAllowed(owner,epoch,false);}
  function saved(args){
    try{
      if(!uuid(args.planId)||!Number.isSafeInteger(args.revision)||args.revision<1)throw Error();
      const p=getPlan({owner:args.owner,epoch:args.epoch,planId:args.planId,revision:args.revision});
      if(!p||p.id!==args.planId||p.revision!==args.revision||typeof p.title!=='string'||!p.title.trim()||p.title.length>400||/[\r\n\x00-\x1f]/u.test(p.title)||
        typeof p.cwd!=='string'||p.cwd.length>4096||!path.isAbsolute(p.cwd)||/[\r\n\x00-\x1f]/u.test(p.cwd))throw Error();
      const raw=JSON.stringify(p);if(Buffer.byteLength(raw)>128*1024)throw Error();
      // 12.1：复述要念标题之外，还要念一句真实目标，让桃桃一听就知道发的是
      // 什么。取 goal 第一句、有界截断，只做朗读数据。
      const goal=typeof p.sections?.goal==='string'?p.sections.goal.trim():'';
      const sentence=goal.split(/(?<=[。！？!?])/u).map(part=>part.trim()).find(part=>part)||'';
      return {title:p.title,cwd:p.cwd,goal:[...sentence.replace(/[。！？!?]+$/u,'')].slice(0,40).join(''),
        digest:crypto.createHash('sha256').update(raw).digest('hex')};
    }catch{throw failure('VOICE_COMMAND_PLAN');}
  }
  function current(owner,epoch){
    const c=confirmations.get(key(owner,epoch));if(!c)return null;
    try{if(!baseAllowed(owner,epoch,c.manual===true)||clock()>=(c.deadline??c.preparedUntil)||saved(c).digest!==c.digest){remove(c);return null;}}catch{remove(c);return null;}
    return confirmations.get(c.key)===c?c:null;
  }
  function schedule(c,delay){
    try{c.timer=setTimer(()=>{try{if(confirmations.get(c.key)===c&&clock()>=(c.deadline??c.preparedUntil)){step('timeout');remove(c);}}catch{remove(c);}},delay);c.timer?.unref?.();}
    catch{remove(c);throw failure('VOICE_COMMAND_INVALID');}
  }
  // 10.1：听不懂的回答既不能漏进普通聊天，也不能自作主张。复述同一个问题
  // （同 id，turn 递增），最多两次，然后取消。armed 阶段先退回 prepared，
  // 让 UI 把问题重新朗读一遍再 rearm（重新计时 5 秒）；12.2：选择/方案取舍
  // 阶段 arm 出的 5 秒等待也在复述时清掉，等新一轮朗读完再 arm。
  function reask(c){
    if((c.turn||0)>=2){cancel({owner:c.owner,epoch:c.epoch});return {kind:'action',action:'cancel'};}
    c.turn=(c.turn||0)+1;
    if(c.phase==='armed'){
      c.phase='prepared';c.deadline=null;c.preparedUntil=clock()+PREPARE_TTL;
      // 阶段移动即失效：armed 期间登记的口头确定proof不能在 rearm 后复活。
      for(const f of finals.values())if(f.confirmationId===c.id)f.confirmationId=null;
      try{clearTimer(c.timer);}catch{}
      schedule(c,PREPARE_TTL);
    }else if(c.phase==='selecting'||c.phase==='plan-selecting'){
      c.deadline=null;
      c.preparedUntil=clock()+PREPARE_TTL;
      try{clearTimer(c.timer);}catch{}
      schedule(c,PREPARE_TTL);
    }
    notify(c,dto(c));
    return c.phase==='selecting'||c.phase==='plan-selecting'?{kind:'destination',selection:dto(c)}:{kind:'confirmation-selected',confirmation:dto(c)};
  }
  function pruneFinals(){const time=clock();for(const [id,f]of finals)if(f.until<=time)finals.delete(id);}
  // This is a main-process-only ingress. Store a classification, never a transcript.
  function registerFinal(owner,epoch,requestId,text,intent){
    if(!allowed(owner,epoch)){closeOwner(owner,epoch);return false;}
    if(!uuid(requestId)||typeof text!=='string'||text.length>32000||Array.from(text).length>16000||/[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text))return false;
    try{pruneFinals();if(finals.has(requestId)||finals.size>=MAX_FINALS)return false;const c=current(owner,epoch);
      // A yes/no model review may only confirm the default target; it can never
      // pick Codex, a destination or execute anything.
      const classified=classify(text,c);
      const command=classified?classified.command:(intent&&intent.target==='claude'?'handoff:claude':null);
      // 12.1：交接口令里带任务内容的，从可信 ASR 原话抽出有界残句存进 proof
      //（一次性、不写日志）；光杆口令和纯指代不存，沿用旧卡。
      let spokenTask=null;
      if(command&&command.startsWith('handoff:')){step('intent');
        try{const extracted=handoffTask(text);
          if(extracted&&['new','ambiguous'].includes(extracted.kind)&&typeof extracted.task==='string'&&extracted.task.trim()){
            spokenTask={text:extracted.task,kind:extracted.kind};}
        }catch{}}
      // 只存分类结果（含从可信 ASR 摘出的目的地名字），从不存渲染层的字符串。
      // turn 把 proof 绑定到登记当时的复述轮次：reask 之后旧 proof 一律失效。
      finals.set(requestId,{owner,epoch,command,name:classified?.name??null,task:spokenTask,turn:c?(c.turn||0):null,
        confirmationId:c?.phase==='armed'?c.id:null,
        selectionId:c&&(c.phase==='selecting'||c.phase==='plan-selecting')?c.id:null,
        choiceId:c&&['selecting','plan-selecting','prepared','armed'].includes(c.phase)?c.id:null,choicePhase:c?c.phase:null,
        until:clock()+FINAL_TTL,used:false});return true;
    }catch{return false;}
  }
  // Legacy path: no destination list injected, so we go straight to the spoken
  // readout with the documented default (a new window). The manual flag rides
  // on the confirmation so the button pipeline survives voiceCommandsEnabled=false.
  function prepare({owner,epoch,planId,revision,target='claude',destination='new-window',sessionId=null,manual=false}={}){
    if(!baseAllowed(owner,epoch,manual)||dispatches.has(key(owner,epoch))||!['claude','codex'].includes(target)||!['new-window','existing-session'].includes(destination))throw failure('VOICE_COMMAND_INVALID');
    const args={owner,epoch,planId,revision},p=saved(args),k=key(owner,epoch);
    for(const c of [...confirmations.values()])current(c.owner,c.epoch);
    if(!confirmations.has(k)&&confirmations.size>=MAX_CONFIRMATIONS)throw failure('VOICE_COMMAND_LIMIT');
    remove(confirmations.get(k));if(!baseAllowed(owner,epoch,manual))throw failure('VOICE_COMMAND_INVALID');
    const projectName=path.basename(p.cwd)||'项目',name=target==='codex'?'Codex':'Claude';
    const c={...args,target,key:k,id:crypto.randomUUID(),title:p.title,projectName,cwd:p.cwd,digest:p.digest,destination,sessionId:destination==='existing-session'?sessionId:null,riskConfirm:false,manual:manual===true,
      prompt:`我要把「${p.title}」交给 ${name}，在「${projectName}」里执行${p.goal?`，要做的是「${p.goal}」`:''}，确定吗？`,phase:'prepared',deadline:null,preparedUntil:clock()+PREPARE_TTL,timer:null};
    confirmations.set(k,c);schedule(c,PREPARE_TTL);notify(c,dto(c));
    if(confirmations.get(k)!==c)throw failure('VOICE_COMMAND_INVALID');return dto(c);
  }
  // Destination stage: the plan is already real, now ask where it should go.
  async function beginSelection({owner,epoch,planId,revision,target='claude',manual=false}={}){
    if(!baseAllowed(owner,epoch,manual)||dispatches.has(key(owner,epoch))||!['claude','codex'].includes(target))throw failure('VOICE_COMMAND_INVALID');
    const args={owner,epoch,planId,revision},p=saved(args),k=key(owner,epoch);
    for(const c of [...confirmations.values()])current(c.owner,c.epoch);
    if(!confirmations.has(k)&&confirmations.size>=MAX_CONFIRMATIONS)throw failure('VOICE_COMMAND_LIMIT');
    // 代次守卫 + 在途标记：列表 await 期间取消/关窗后绝不能开出新问题；
    // 在途标记让代次记录活到本次异步结束，清理不会让旧操作复活（无 ABA）。
    const guard=generations.get(k)||0;beginPending(k);
    try{
      let list=[];try{list=await listDestinations({owner,epoch,planId,revision});}catch{list=[];}
      if((generations.get(k)||0)!==guard)throw failure('VOICE_COMMAND_INVALID');
      if(!baseAllowed(owner,epoch,manual))throw failure('VOICE_COMMAND_INVALID');
      const projectName=path.basename(p.cwd)||'项目';
      const items=[{kind:'new-window',title:'新建窗口',projectName,permissionMode:null,busy:false}];
      for(const item of Array.isArray(list)?list:[]){
        if(items.length>=MAX_ITEMS)break;
        if(!item||typeof item!=='object'||!validRef(item.sessionId))continue;
        const title=typeof item.title==='string'&&item.title.trim()?item.title.trim().slice(0,120):'未命名对话';
        if(/[\r\n\0]/.test(title))continue;
        items.push({kind:'existing-session',sessionId:item.sessionId,title,projectName:typeof item.cwd==='string'?(path.basename(item.cwd)||'项目'):projectName,
          permissionMode:typeof item.permissionMode==='string'?item.permissionMode:null,busy:item.busy===true,
          ...(Number.isSafeInteger(item.updatedAt)?{updatedAt:item.updatedAt}:{})});
      }
      remove(confirmations.get(k));
      const name=target==='codex'?'Codex':'Claude';
      step('ask-window');
      // destinationMode：'new-window' 只是把「新建窗口」预选高亮（仍展示选择框），
      // 'ask' 不做预选，必须明确选择。选择框本身在两种模式下都会展示。
      let defaultDestination='new-window';
      try{if(getSettings?.()?.destinationMode==='ask')defaultDestination=null;}catch{}
      const c={...args,target,key:k,id:crypto.randomUUID(),title:p.title,goal:p.goal,projectName,cwd:p.cwd,digest:p.digest,items,phase:'selecting',manual:manual===true,defaultDestination,
        destination:null,sessionId:null,riskConfirm:false,prompt:`要交给 ${name}，新建一个窗口，还是放进现有的对话？`,deadline:null,preparedUntil:clock()+PREPARE_TTL,timer:null};
      confirmations.set(k,c);schedule(c,PREPARE_TTL);notify(c,dto(c));
      if(confirmations.get(k)!==c)throw failure('VOICE_COMMAND_INVALID');return dto(c);
    }finally{endPending(k);}
  }
  // The plan is real and the destination is chosen: read it back, then arm.
  // 12.1：plan-selecting 阶段只接受 reuse-plan/new-plan，选定后进入普通的
  // 目的地选择；普通阶段传这两个值一律返回 null。requestId 仅在口头路径带来，
  // 让「存聊天消息 + 整理方案」绑定到同一条识别 proof（幂等）。
  async function select({owner,epoch,id,destination='new-window',sessionId=null,requestId}={}){
    const c=current(owner,epoch);
    if(!c||c.id!==id)return null;
    if(c.phase==='plan-selecting'){
      if(!['reuse-plan','new-plan'].includes(destination))return null;
      if(typeof ensurePlan!=='function')throw failure('VOICE_COMMAND_PLAN');
      const k=key(owner,epoch);
      // 同一 owner 一次只允许一个在途取舍；并发或重复的选择拿不到同一个问题。
      if(transitioning.has(k))return null;
      transitioning.add(k);beginPending(k);
      try{
        const guard=generations.get(k)||0,target=c.target,task=c.task,manual=c.manual===true;
        step('summarize');
        let made;try{made=await ensurePlan({owner,epoch,...(uuid(requestId)?{requestId}:{}),
          ...(destination==='new-plan'?{text:task,choice:'new'}:{choice:'reuse'})});}
        catch{throw failure('VOICE_COMMAND_PLAN');}
        // ensurePlan await 期间取消/关窗/到期：绝不能再开出新问题。核代次加同
        // 一确认身份（owner/epoch/manual/阶段/未到期）；不再用 current()——
        // 真实 controller 的 getPlan 只认 record.planId，「新做一个」换卡之后
        // 旧 planId 注定读不回来，会把成功的选择误判成失效。
        if((generations.get(k)||0)!==guard)return null;
        if(confirmations.get(k)!==c||c.owner!==owner||c.epoch!==epoch||c.manual!==(manual===true)||
          c.phase!=='plan-selecting'||clock()>=(c.deadline??c.preparedUntil))return null;
        if(!made||made.pending===true||!uuid(made.planId)||!Number.isSafeInteger(made.revision))throw failure('VOICE_COMMAND_PLAN');
        // 返回的方案必须能从活动 getter 原样读回（真实 getter 只认当前卡），
        // 读不回就失败，绝不把未经验证的 planId 送进后续目的地选择。
        saved({owner,epoch,planId:made.planId,revision:made.revision});
        // 原子替换：静默移除问题状态后直接建立目的地选择，成功路径不广播中间 null。
        confirmations.delete(k);noteGeneration(k);
        try{clearTimer(c.timer);}catch{}
        return beginSelection({owner,epoch,planId:made.planId,revision:made.revision,target,manual});
      }finally{transitioning.delete(k);endPending(k);}
    }
    if(c.phase!=='selecting')return null;
    const item=destination==='new-window'?c.items.find(value=>value.kind==='new-window'):
      destination==='existing-session'&&validRef(sessionId)?c.items.find(value=>value.kind==='existing-session'&&value.sessionId===sessionId):null;
    if(!item)return null;
    if(item.busy)throw failure('VOICE_COMMAND_BUSY');
    let existing=null;
    if(item.kind==='existing-session'&&typeof resolveDestination==='function'){
      try{existing=await resolveDestination({owner,epoch,planId:c.planId,revision:c.revision,sessionId:item.sessionId,cwd:c.cwd});}
      catch{throw failure('VOICE_COMMAND_DESTINATION');}
      if(!existing||existing.sessionId!==item.sessionId)throw failure('VOICE_COMMAND_DESTINATION');
      if(existing.busy===true)throw failure('VOICE_COMMAND_BUSY');
    }
    if(current(owner,epoch)!==c||c.phase!=='selecting')return null;
    const name=c.target==='codex'?'Codex':'Claude';
    let mode=existing?.permissionMode||item.permissionMode;
    if(item.kind==='new-window'){
      // 新窗口的权限预览与 controller 的 execution-policy 保持一致（8.7）：
      // 语音默认 exact acceptEdits；显式 follow-global 才继承全局，bypass 需鼠标确认。
      const settings=getSettings?.()||{};
      mode=settings.voiceExecutionMode==='follow-global'?(settings.globalPermissionMode||'default'):'acceptEdits';
    }
    c.destination=item.kind;c.sessionId=item.sessionId||null;c.riskConfirm=mode==='bypassPermissions';
    // 朗读稿：方案标题和一句真实目标是真实保存的计划（有界截断），不是模型编造的承诺。
    const spoken=[...c.title].slice(0,60).join('')+(c.title.length>60?'…':'');
    const spokenProject=[...c.projectName].slice(0,30).join('');
    const goal=c.goal?`，要做的是「${c.goal}」`:'';
    c.prompt=item.kind==='new-window'?
      `方案是「${spoken}」${goal}，交给 ${name} 在「${spokenProject}」里新建窗口执行。确定发送吗？`:
      c.riskConfirm?
        `方案是「${spoken}」${goal}，交给 ${name} 发到对话「${item.title}」（${item.projectName}）。这个对话会直接执行命令，需要你用鼠标点一下确认。`:
        `方案是「${spoken}」${goal}，交给 ${name} 发到对话「${item.title}」（${item.projectName}）。确定发送吗？`;
    c.phase='prepared';c.deadline=null;c.preparedUntil=clock()+PREPARE_TTL;
    try{clearTimer(c.timer);}catch{}
    schedule(c,PREPARE_TTL);step('readout');notify(c,dto(c));
    return current(owner,epoch)===c?dto(c):null;
  }
  // 12.1：残句指代不明且已有旧卡——开口问「用原来的还是新做一个」。
  // task.text 是 proof 里的可信原话（只留在主进程），excerpt 是脱敏摘句进 DTO。
  function beginPlanChoice({owner,epoch,planId,revision,target,task,manual=false}={}){
    if(!baseAllowed(owner,epoch,manual)||dispatches.has(key(owner,epoch))||!task||typeof task.text!=='string'||!task.text.trim())throw failure('VOICE_COMMAND_INVALID');
    const args={owner,epoch,planId,revision},p=saved(args),k=key(owner,epoch);
    for(const c of [...confirmations.values()])current(c.owner,c.epoch);
    if(!confirmations.has(k)&&confirmations.size>=MAX_CONFIRMATIONS)throw failure('VOICE_COMMAND_LIMIT');
    remove(confirmations.get(k));if(!baseAllowed(owner,epoch,manual))throw failure('VOICE_COMMAND_INVALID');
    const spokenTitle=[...p.title].slice(0,60).join('')+(p.title.length>60?'…':'');
    const excerpt=[...(task.excerpt||task.text)].slice(0,30).join('');
    const c={...args,target,key:k,id:crypto.randomUUID(),title:p.title,projectName:path.basename(p.cwd)||'项目',cwd:p.cwd,digest:p.digest,
      phase:'plan-selecting',task:task.text,manual:manual===true,turn:0,
      items:[{kind:'reuse-plan',title:p.title},{kind:'new-plan',title:'按刚说的内容新做方案'}],
      destination:null,sessionId:null,riskConfirm:false,
      prompt:`用原来的《${spokenTitle}》方案，还是按你刚说的『${excerpt}』新做一个？`,deadline:null,preparedUntil:clock()+PREPARE_TTL,timer:null};
    confirmations.set(k,c);schedule(c,PREPARE_TTL);step('ask-plan');notify(c,dto(c));
    if(confirmations.get(k)!==c)throw failure('VOICE_COMMAND_INVALID');return dto(c);
  }
  // Shared by the spoken path (consumeFinal) and the button path
  // (prepareForOwner). Neither can execute anything directly: both end in the
  // same select → readout → arm → confirm pipeline. The manual flag (button
  // entry) bypasses only the voiceCommandsEnabled switch, never the proof chain.
  // task 只能来自可信 ASR final（registerFinal 抽取），手动按钮入口没有它。
  // 按 owner 的代次守卫：ensurePlan await 期间取消/关窗后绝不能开出新问题；
  // transitioning 防止同一 owner 并发重建。
  async function beginHandoff({owner,epoch,target,task,requestId,planId,revision,manual=false}={}){
    const k=key(owner,epoch),guard=generations.get(k)||0;
    if(transitioning.has(k))throw failure('VOICE_COMMAND_INVALID');
    transitioning.add(k);beginPending(k);
    try{
      let nextPlan=planId,nextRevision=revision,autoPlan=false,pending=null;
      if(task&&(task.kind==='new'||task.kind==='ambiguous')&&typeof task.text==='string'&&task.text.trim()){
        // 12.1：可信新任务优先——渲染层传来的旧 planId/revision 一律不采纳。
        if(typeof ensurePlan!=='function')throw failure('VOICE_COMMAND_PLAN');
        step('summarize');
        let made;try{made=await ensurePlan({owner,epoch,...(uuid(requestId)?{requestId}:{}),
          text:task.text,choice:task.kind==='new'?'new':'ask'});}catch{throw failure('VOICE_COMMAND_PLAN');}
        if((generations.get(k)||0)!==guard)throw failure('VOICE_COMMAND_INVALID');
        if(made&&made.pending===true){
          if(!uuid(made.planId)||!Number.isSafeInteger(made.revision)||typeof made.task!=='string'||!made.task.trim())throw failure('VOICE_COMMAND_PLAN');
          pending={planId:made.planId,revision:made.revision,task:{text:task.text,excerpt:made.task}};
        }else{
          if(!made||!uuid(made.planId)||!Number.isSafeInteger(made.revision))throw failure('VOICE_COMMAND_PLAN');
          nextPlan=made.planId;nextRevision=made.revision;autoPlan=made.created===true;
        }
      }else if((nextPlan===undefined||nextRevision===undefined)&&typeof ensurePlan==='function'){
        step('summarize');
        let made;try{made=await ensurePlan({owner,epoch,...(uuid(requestId)?{requestId}:{})});}catch{throw failure('VOICE_COMMAND_PLAN');}
        if((generations.get(k)||0)!==guard)throw failure('VOICE_COMMAND_INVALID');
        if(!made||!uuid(made.planId)||!Number.isSafeInteger(made.revision))throw failure('VOICE_COMMAND_PLAN');
        nextPlan=made.planId;nextRevision=made.revision;autoPlan=made.created===true;
      }
      if(pending){
        const selection=beginPlanChoice({owner,epoch,planId:pending.planId,revision:pending.revision,target,task:pending.task,manual});
        return {kind:'destination',created:autoPlan,selection};
      }
      if(nextPlan===undefined||nextRevision===undefined)throw failure('VOICE_COMMAND_PLAN');
      if(typeof listDestinations==='function'){
        const selection=await beginSelection({owner,epoch,planId:nextPlan,revision:nextRevision,target,manual});
        return {kind:'destination',created:autoPlan,selection};
      }
      return {kind:'confirmation',confirmation:prepare({owner,epoch,planId:nextPlan,revision:nextRevision,target,manual})};
    }finally{transitioning.delete(k);endPending(k);}
  }
  // Main-process UI entry (never fake ASR): opens the same destination picker.
  // Works even when the spoken-command switch is off; ASR finals stay gated.
  function prepareForOwner(owner,epoch,{target='claude'}={}){
    if(!identity(owner,epoch)||!['claude','codex'].includes(target))throw failure('VOICE_COMMAND_INVALID');
    return beginHandoff({owner,epoch,target,manual:true});
  }
  function arm({owner,epoch,id}={}){
    const c=current(owner,epoch);if(!c||c.id!==id)return null;if(c.phase==='armed')return dto(c);
    // 12.2：选择/方案取舍阶段也接受 arm——问题朗读完后开始 5 秒等待；这些阶段
    // 的口头「确定」依旧只复述，绝不执行。重复 arm 不能顺延。
    if(!['prepared','selecting','plan-selecting'].includes(c.phase))return null;
    if(c.deadline!=null)return dto(c);
    try{clearTimer(c.timer);}catch{}
    if(c.phase==='prepared')c.phase='armed';
    c.deadline=clock()+CONFIRM_MS;step('listening');schedule(c,CONFIRM_MS);notify(c,dto(c));return current(owner,epoch)===c?dto(c):null;
  }
  // 14.1 收尾：回答窗口的延长统一走这一个入口。5 秒等待窗口内「检测到开口」
  //（speechStarted）或「已经开始转写」（holdAnswer）都算在回答：把窗口顺延
  // 最多 30 秒，等这句说完、转写完；5 秒内一直没人开口则原定时器照常取消，
  // confirm 安全链一概不动。一次窗口只有一次宽限：两个入口共用同一枚按当前
  // 窗口铸造的标记（id:phase:turn），重复调用一律拒绝；复述或重新 arm 铸出
  // 新窗口后，可以获得属于新窗口自己的新一次。
  // 本核心只核对 owner/epoch 的当前状态（current：代次、锁屏、暂停、开关），
  // 不识别录音 id——「开口事件来自当前真实录音、不属于旧录音/旧阶段」由主进程
  // 的真实 recording scope 与 id 匹配负责（见 INTERFACE-14）。
  // 只动 deadline 和定时器：绝不自动执行，不碰 proof 绑定，拦不住静音取消
  //（没有在途转写/开口就没有人调用本入口）。
  function extendForAnswer(owner,epoch){
    if(!allowed(owner,epoch))return false;
    const c=current(owner,epoch);
    if(!c||c.phase==='prepared'||c.deadline==null)return false;
    const stamp=c.id+':'+c.phase+':'+(c.turn||0);
    if(c.hold===stamp)return false;
    const until=clock()+ANSWER_GRACE;
    if(until<=c.deadline)return false;
    try{clearTimer(c.timer);}catch{}
    c.hold=stamp;c.deadline=until;schedule(c,ANSWER_GRACE);
    return true;
  }
  function holdAnswer(owner,epoch){return extendForAnswer(owner,epoch);}
  // 14.1：主进程专用入口——真实录音 scope 检测到开口时调用（只报「开口了」，
  // 不带文本）。事件的真实性与录音归属由主进程 scope+id 匹配保证；这里只按
  // owner/epoch 核对当前窗口，并和 holdAnswer 共享同一次宽限上限。
  function speechStarted(owner,epoch){return extendForAnswer(owner,epoch);}
  async function executeConfirmed(c){
    step('confirm');
    if(current(c.owner,c.epoch)!==c||c.phase!=='armed')return ignored();
    // Consume before any observer or executor can reenter. The permanent planId ledger is in handoff.js.
    dispatches.set(c.key,c);remove(c);
    try{if(c.cancelled||!baseAllowed(c.owner,c.epoch,c.manual===true)||saved(c).digest!==c.digest)return ignored();
      dispatches.delete(c.key);
      const request={owner:c.owner,epoch:c.epoch,planId:c.planId,revision:c.revision,target:c.target};
      // Only send a destination when it differs from the historical default, so
      // existing callers keep the exact same request shape. riskConfirmed tells
      // the main closure that this button click followed the explicit risk
      // warning; spoken confirms never reach here for a risky target.
      if(c.destination==='existing-session'){request.destination='existing-session';request.sessionId=c.sessionId;}
      if(c.riskConfirm===true)request.riskConfirmed=true;
      step('dispatch');
      const receipt=await execute(request);return {kind:'executed',receipt};
    }catch{throw failure('VOICE_COMMAND_EXECUTION');}finally{if(dispatches.get(c.key)===c)dispatches.delete(c.key);}
  }
  async function confirm({owner,epoch,id,source}={}){if(source!=='button')return ignored();const c=current(owner,epoch);return c&&c.id===id?executeConfirmed(c):ignored();}
  async function consumeFinal({owner,epoch,requestId,planId,revision}={}){
    if(!allowed(owner,epoch)){closeOwner(owner,epoch);return ignored();}pruneFinals();const f=finals.get(requestId);
    if(!f||f.used||f.owner!==owner||f.epoch!==epoch)return ignored();f.used=true;
    if(!f.command){
      // 10.1：活动选择期间听不懂的回答触发复述（reask），绝不进普通聊天；
      // 阶段或轮次已经移动的陈旧 final 同样不放行聊天、不消耗复述次数。
      const c=current(owner,epoch);
      if(c&&f.choiceId===c.id&&f.choicePhase===c.phase&&f.turn===(c.turn||0))return reask(c);
      if(f.choiceId)return ignored();
      return ignored(true);
    }
    if(f.command==='confirm'){
      const c=current(owner,epoch);
      if(!c)return ignored(!f.choiceId&&!f.confirmationId);
      // 选择/方案取舍阶段的是/确定/可以是含糊回答，不能替桃桃选默认目的地或
      // 跳过选择：复述一次，等明确的 新建/序号/名字/用原来的/新做一个。
      if(c.phase==='selecting'||c.phase==='plan-selecting')return c.id===f.selectionId&&f.turn===(c.turn||0)?reask(c):ignored();
      return c.id===f.confirmationId&&f.turn===(c.turn||0)&&!c.riskConfirm?executeConfirmed(c):ignored();
    }
    if(f.command==='cancel'){
      const c=current(owner,epoch);
      if(c&&(c.phase==='selecting'||c.phase==='plan-selecting')&&c.id!==f.selectionId)return ignored();
      cancel({owner,epoch});return {kind:'action',action:'cancel'};}
    if(f.command.startsWith('handoff:')){
      // 12.1：可信新任务优先；渲染层传来的旧 planId/revision 只在无新任务时使用。
      const spoken=f.task&&(f.task.kind==='new'||f.task.kind==='ambiguous')?f.task:null;
      return beginHandoff({owner,epoch,target:f.command.slice(8),requestId,
        ...(spoken?{task:spoken}:{planId,revision})});}
    if(f.command.startsWith('select:')||f.command.startsWith('plan-choice:')){
      const c=current(owner,epoch);
      if(!c||c.id!==f.selectionId||f.turn!==(c.turn||0))return ignored();
      if(f.command.startsWith('plan-choice:')&&c.phase!=='plan-selecting')return ignored();
      if(f.command.startsWith('select:')&&!['selecting','plan-selecting'].includes(c.phase))return ignored();
      let destination,sessionId=null;
      if(f.command.startsWith('plan-choice:'))destination=f.command.slice(12);
      else{
        const index=Number(f.command.slice(7)),item=Number.isSafeInteger(index)?c.items[index]:null;
        // 口头点了不存在的序号：当没听懂处理，复述一次而不是悄悄丢弃。
        if(!item)return reask(c);
        destination=item.kind;sessionId=item.sessionId||null;
      }
      const selected=await select({owner,epoch,id:c.id,destination,...(sessionId?{sessionId}:{}),requestId});
      if(!selected)return ignored();
      // 方案取舍完成后进入普通目的地选择（selecting DTO）；目的地选定后是确认朗读稿。
      return selected.phase==='selecting'?{kind:'destination',selection:selected}:{kind:'confirmation-selected',confirmation:selected};
    }
    if(f.command==='select-name'){
      const c=current(owner,epoch);
      if(!c||c.id!==f.selectionId||c.phase!=='selecting'||f.turn!==(c.turn||0))return ignored();
      // 标题是数据：只有在列表里恰好命中一个时才采纳，零个或多个都复述。
      const needle=typeof f.name==='string'?f.name.normalize('NFKC').toLowerCase().replace(/\s+/gu,''):'';
      const matches=needle?c.items.filter(item=>item.kind==='existing-session').filter(item=>{
        const title=item.title.normalize('NFKC').toLowerCase().replace(/\s+/gu,'');
        return title.includes(needle)||needle.includes(title);
      }):[];
      if(matches.length!==1)return reask(c);
      const selected=await select({owner,epoch,id:c.id,destination:matches[0].kind,sessionId:matches[0].sessionId});
      return selected?{kind:'confirmation-selected',confirmation:selected}:ignored();
    }
    cancel({owner,epoch});return {kind:'action',action:f.command};
  }
  function cancel({owner,epoch,id}={}){
    const k=key(owner,epoch),pending=dispatches.get(k),c=confirmations.get(k);let cancelled=false;
    if(pending&&(!id||id===pending.id)){pending.cancelled=true;cancelled=true;}
    const removed=!!(c&&(!id||id===c.id)&&remove(c));
    // 即使当下没有问题状态，取消也要推进代次：在途的异步建题在 await 后必须放弃。
    if(!id||removed||cancelled){noteGeneration(k);sweepKey(owner,epoch);}
    if(removed||cancelled)step('cancel');
    return removed||cancelled;
  }
  function closeOwner(owner,epoch){
    const k=key(owner,epoch);if(closing.has(k))return false;closing.add(k);
    try{let removed=cancel({owner,epoch});for(const [id,f]of finals)if(f.owner===owner&&f.epoch===epoch){finals.delete(id);removed=true;}
      noteGeneration(k);return removed;}
    finally{closing.delete(k);sweepKey(owner,epoch);}
  }
  function setPaused(reason,value){
    if(!['lock','suspend','manual'].includes(reason)||typeof value!=='boolean')throw failure('VOICE_COMMAND_INVALID');
    if(value){paused.add(reason);finals.clear();for(const c of dispatches.values())c.cancelled=true;for(const c of [...confirmations.values()])remove(c);sweep();}else paused.delete(reason);return paused.size>0;
  }
  function dispose(){disposed=true;finals.clear();for(const c of dispatches.values())c.cancelled=true;for(const c of [...confirmations.values()])remove(c);
    // 全部内部状态清零：代次/在途标记/关窗标记一并释放，绝不残留。
    confirmations.clear();dispatches.clear();generations.clear();pendingTransitions.clear();transitioning.clear();closing.clear();}
  return {registerFinal,consumeFinal,prepare,prepareForOwner,beginSelection,select,arm,holdAnswer,speechStarted,confirm,cancel,closeOwner,setPaused,dispose,getState(owner,epoch){const c=current(owner,epoch);return c?dto(c):null;}};
}
module.exports={createVoiceCommands};
