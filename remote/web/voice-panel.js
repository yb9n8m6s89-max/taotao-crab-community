/* Independent phone voice conversation; all remote side effects require explicit controls. */
window.createPhoneVoicePanel=function(host){
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const {client,getCwd,getTargetKey=()=>null,canUse,canActions=()=>false,canOnline=()=>false,canLocalTts=()=>false,canDesktopTts=()=>false,onJump,stopOtherAudio,store,isMuted=()=>false,setMuted=()=>{},renderQuota=()=>{}}=host;
  const el=(tag,cls,text)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(text!==undefined)bindUI(n,'textContent',text);return n;};
  const button=(text,fn,cls='')=>{const b=el('button','pv-button '+cls,typeof text==='function'?text:()=>messageUI(text));b.type='button';b.onclick=()=>{unlockAudio();try{Promise.resolve(fn()).catch(e=>notice(e.message||tr('这次操作没有完成。')));}catch(e){notice(e.message||tr('这次操作没有完成。'));}};return b;};
  const labelled=(name,input)=>{bindUI(input,'@aria-label',()=>tr(name));const label=el('label','pv-field');label.append(el('span','',()=>tr(name)),input);return label;};
  const root=el('section','pv-root');root.hidden=true;root.dataset.collapsed='false';bindUI(root,"@aria-label",()=>(tr("语音聊方案")));
  const backdrop=el('div','pv-backdrop'),panel=el('section','pv-panel');bindUI(panel,"@aria-label",()=>(tr("手机语音面板")));
  const header=el('header','pv-header'),title=el('strong','',()=>(tr("语音聊方案")));header.append(title,button(()=>(tr("缩小")),()=>collapse(true)),button(()=>(tr("结束")),end));
  const body=el('div','pv-body'),hero=el('div','pv-hero'),orb=button('',orbClick,'pv-orb');bindUI(orb,"@aria-label",()=>(tr("开始说话")));
  const canvas=el('canvas','pv-particles');canvas.width=canvas.height=360;orb.append(canvas);const status=el('span','pv-status',()=>(tr("待机"))),caption=el('p','pv-caption',()=>(tr("先聊清楚，再交给 Claude。")));
  hero.append(orb,status,caption);const model=el('select','pv-select');bindUI(model,"@aria-label",()=>(tr("语音聊天模型")));const quota=el('div','pv-quota');bindUI(quota,"@aria-label",()=>(tr("语音聊天模型额度")));
  const noticeBox=el('p','pv-notice');noticeBox.hidden=true;noticeBox.setAttribute('role','status');const decisionBox=el('div','pv-notice');decisionBox.hidden=true;
  const contextNotice=el('p','pv-privacy pv-context-notice');contextNotice.hidden=true;
  const reconnect=button(()=>(tr("重新连接语音")),()=>open({fresh:true}));reconnect.hidden=true;
  const transcript=el('div','pv-transcript');transcript.setAttribute('aria-live','polite');
  const earlier=button(()=>(tr("查看更早消息")),async()=>{const value=await request('messages',{before:chat.nextBefore});const seen=new Set(chat.messages.map(m=>m.id));chat.messages=[...value.items.filter(m=>!seen.has(m.id)),...chat.messages].slice(0,80);chat.nextBefore=value.nextBefore;drawMessages();});earlier.hidden=true;
  const draft=el('textarea','pv-draft');bindUI(draft,"@aria-label",()=>(tr("待发送的语音文字")));bindUI(draft,"placeholder",()=>(tr("说出来，或者在这里输入…")));draft.maxLength=16000;
  const sendButton=button(()=>(tr("发送")),send,'primary'),listenButton=button(()=>(tr("开始说话")),orbClick),muteButton=button(()=>(tr("静音")),toggleMute);
  const cancelAuto=button(()=>(tr("取消自动发送")),()=>{stopAudio();notice("已取消，文字保留在草稿中。");});cancelAuto.hidden=true;
  const compose=el('div','pv-compose'),actions=el('div','pv-actions');actions.append(listenButton,muteButton,sendButton);compose.append(draft,cancelAuto,actions);
  const privacy=el('details','pv-privacy');const privacySummary=el('summary','',()=>tr('语音隐私与确认 · 查看详情'));privacy.append(privacySummary,el('p','',()=>(tr("手机系统识别的声音不经过本应用中转；使用电脑识别时录音经中转发到电脑，选择在线服务时还会发送给所选服务。文字与勾选资料会发送给聊天模型。发起有风险的任务前需要确认，高风险操作请在电脑确认。"))));
  const tabs=el('nav','pv-tabs');bindUI(tabs,"@aria-label",()=>(tr("语音内容")));const content=el('div','pv-content'),panes={};let selected='chat';
  for(const [key,name] of [['chat','聊天'],['plan','方案'],['files','资料'],['sounds','声音'],['history','历史']]){
    const pane=el('section','pv-pane');pane.hidden=key!=='chat';panes[key]=pane;content.append(pane);const b=button(()=>tr(name),()=>selectTab(key));b.dataset.tab=key;b.setAttribute('aria-pressed',String(key===selected));tabs.append(b);
  }
  panes.chat.append(earlier,transcript,button(()=>(tr("整理成方案")),summarize));
  body.append(model,hero,contextNotice,noticeBox,decisionBox,reconnect,compose,privacy,quota,tabs,content);panel.append(header,body);
  const mini=button('',()=>collapse(false),'pv-mini');bindUI(mini,"@aria-label",()=>(tr("展开语音聊天")));const miniGlow=el(window.VoiceOrb?'canvas':'span','pv-mini-glow'),miniStatus=el('small','',()=>(tr("待机"))),miniCaption=el('small','pv-mini-caption',''),unreadDot=el('span','pv-mini-unread');unreadDot.hidden=true;unreadDot.setAttribute('aria-hidden','true');mini.append(miniGlow,miniStatus,miniCaption,unreadDot);mini.hidden=true;
  const menu=el('div','pv-menu');menu.hidden=true;menu.append(button(()=>(tr("暂停 / 继续")),async()=>{menu.hidden=true;stopAudio();receiveState(await request(chat?.phase==='paused'?'resume':'pause'));}),button(()=>(tr("静音 / 开启声音")),()=>{menu.hidden=true;toggleMute();}),button(()=>(tr("结束语音聊天")),()=>{menu.hidden=true;return end();}));
  root.append(backdrop,panel,mini,menu);document.body.append(root);
  const launcher=button('',async()=>{if(suppressClick){suppressClick=false;return;}await open();if(ready)await orbClick();},'pv-mini pv-launcher');launcher.hidden=true;bindUI(launcher,"@aria-label",()=>(tr("打开语音光球并开始说话")));const launcherGlow=el(window.VoiceOrb?'canvas':'span','pv-mini-glow'),launcherCaption=el('small','pv-mini-caption','');launcher.append(launcherGlow,el('small','',()=>(tr("点击说话"))),launcherCaption);document.body.append(launcher);
  let disposed=false,visible=false,ready=false,opening=false,sending=false,chat=null,plan=null,planDirty=false,planEditRevision=0,planSaveToken=null,planExecuteToken=null,phase='idle',generation=0,navigationGeneration=0,acceptingInput=false,audioGeneration=0,autoTimer=null,raf=0,lastFrame=0,boundaryAt=0,hold=null,drag=null,suppressClick=false;
  let prefs={voiceURI:'',rate:1,volume:1,autoSend:false,continuous:true,fastResponse:true,pauseMs:1000,recognition:'system',engine:'desktop',asrServiceId:'',ttsServiceId:'',onlineVoice:''},position={side:'right',ratio:.8};
  let loopActive=false,replyTurn=null,activeSend=null,draftRevision=0,recognizedText='',listeningTargetKey=null,recognizedTargetKey=null,decision=null,decisionInFlight=null,actionInFlight=null;
  let onlineServices=null,servicesLoading=false,soundGeneration=0,audioLevel=0,audioSpectrum=0,onlineCapability=false,localCapability=false,desktopCapability=false,fallbackAsrId='';
  const orbFull=window.VoiceOrb?.create(canvas),orbMini=window.VoiceOrb?.create(miniGlow),orbLauncher=window.VoiceOrb?.create(launcherGlow);
  function renderOrbs(){const state={phase,level:audioLevel,spectrum:audioSpectrum};orbFull?.set({...state,visible:visible&&root.dataset.collapsed!=='true'});orbMini?.set({...state,visible:visible&&root.dataset.collapsed==='true',collapsed:true});orbLauncher?.set({phase:'idle',visible:!launcher.hidden,collapsed:true});}
  try{const stored=JSON.parse(store.get('voicePreferences','{}'));for(const k of Object.keys(prefs))if(typeof stored[k]===typeof prefs[k])prefs[k]=stored[k];const p=JSON.parse(store.get('voicePosition','{}'));if(['left','right'].includes(p.side)&&Number.isFinite(p.ratio))position={side:p.side,ratio:Math.max(.1,Math.min(.8,p.ratio))};}catch{}
  // Migrate the old browser default once; subsequent explicit choices are preserved.
  if(store.get('voiceOutputVersion','')!=='2'){prefs.engine='desktop';store.set('voicePreferences',JSON.stringify(prefs));store.set('voiceOutputVersion','2');}
  const persist=()=>store.set('voicePreferences',JSON.stringify(prefs));
  function notice(text){if(disposed)return;bindUI(noticeBox,'textContent',()=>messageUI(text).slice(0,400));noticeBox.hidden=!text;noticeBox.classList.remove('pv-hint');}
  function clearAuto(){clearTimeout(autoTimer);autoTimer=null;cancelAuto.hidden=true;}
  function stopAudio({keepLoop=false}={}){if(!keepLoop)loopActive=false;replyTurn?.stream?.cancel();replyTurn=null;acceptingInput=false;audioGeneration++;clearAuto();speech.cancel();phase='idle';audioLevel=audioSpectrum=0;paint();}
  function toggleMute(){setMuted(!isMuted());if(isMuted()&&(replyTurn||phase==='speaking'))speech.cancel();paint();}
  const createSpeech=window.PhoneAudioFlow?.createPhoneAudioFlow||window.PhoneSpeech.createPhoneSpeech;
  const speech=createSpeech({client,canOnline,canLocalTts,canDesktopTts,getPreferences:()=>({...prefs,...(fallbackAsrId&&prefs.recognition==='system'?{recognition:'online',asrServiceId:fallbackAsrId}:{}),continuous:prefs.continuous&&loopActive,autoSend:prefs.autoSend||prefs.continuous,muted:isMuted()}),onNotice:text=>{if(acceptingInput)loopActive=false;notice(text);},onFallback:text=>{notice(text);noticeBox.classList.add('pv-hint');},onInterrupt:()=>{if(replyTurn?.current())return orbClick();},onVoices:()=>{if(selected==='sounds')drawSounds();},onLevel:v=>{audioLevel=Math.max(0,Math.min(1,v.level||0));audioSpectrum=Math.max(0,Math.min(1,v.spectrum||0));renderOrbs();},
    onText:text=>{if(!acceptingInput)return;draft.value=text;miniCaption.textContent=String(text).slice(0,80);paint();},onFinal:text=>{if(!acceptingInput)return;acceptingInput=false;draft.value=text;recognizedText=String(text).trim();recognizedTargetKey=listeningTargetKey;miniCaption.textContent=recognizedText.slice(0,80);phase='idle';paint();const words=typeof text==='string'?text.match(/[\p{L}\p{N}]/gu)||[]:[];
      if(words.length<2||/^[嗯啊呃额唔哦噢哎诶]+$/.test(words.join(''))){loopActive=false;notice("这段太短，没有发送。");return;}
      if((prefs.autoSend||prefs.continuous)&&ready){const token=generation,audioToken=audioGeneration;if(prefs.continuous){send().catch(e=>notice(e.message));return;}cancelAuto.hidden=false;autoTimer=setTimeout(()=>{autoTimer=null;cancelAuto.hidden=true;if(token===generation&&audioToken===audioGeneration&&ready)send().catch(e=>notice(e.message));},2000);}},
    onState:s=>{phase=s.phase;if(s.phase==='listening'){bindUI(caption,'textContent',()=>tr('正在听，可以直接说话。'));bindUI(miniCaption,'textContent',()=>tr('正在听，可以直接说话。'));}else if(s.phase==='thinking'){bindUI(caption,'textContent',()=>tr('正在处理，请稍候…'));}if(s.sentence){caption.textContent=s.sentence;miniCaption.textContent=String(s.sentence).slice(0,80);}if(s.boundary!==undefined)boundaryAt=performance.now();paint();}});
  function unlockAudio(){try{Promise.resolve(speech.unlock?.()).catch(e=>notice(e.message||tr('请再次点按以开启手机声音。')));}catch(e){notice(e.message);}}
  async function request(action,input={}){if(!ready||!canUse())throw Error('语音连接已断开，请重新连接。');return client.request(action,input);}
  async function open({fresh=false,historyId}={}){
    if(disposed)return;unlockAudio();navigationGeneration++;visible=true;launcher.hidden=true;root.hidden=false;collapse(false);drawSounds();if(!orbFull&&!raf)animate();
    if(ready&&!fresh&&!historyId)return;if(opening)return;if(client.identity())client.end().catch(()=>{});opening=true;ready=false;sending=false;onlineServices=null;servicesLoading=false;soundGeneration++;const token=++generation;setUnread(false);stopAudio();stopOtherAudio();paint();
    try{
      if(!canUse())throw Error('请等待电脑和中转更新并连接后，再使用语音聊天。');
      const value=await client.start({cwd:getCwd(),...(historyId?{historyId}:{})});if(token!==generation||!visible)return;
      ready=true;chat=null;plan=null;planDirty=false;planSaveToken=planExecuteToken=null;receiveState(value);if(token!==generation||!ready)return;notice('');reconnect.hidden=true;
      await loadModels(token);if(token!==generation)return;if(selected==='sounds')drawSounds();paint();
    }catch(e){if(token===generation){notice(e.message);reconnect.hidden=false;}}
    finally{if(token===generation)opening=false;}
  }
  async function loadModels(token=generation,offset=0){
    const data=await request('models',{offset});if(token!==generation)return;
    if(!offset)model.replaceChildren();for(const v of data.items||[]){const o=el('option','',v.providerName+' · '+v.name);o.value=v.key;model.append(o);}model.value=chat?.modelKey||'';
    let more=body.querySelector('.pv-model-more');more?.remove();if(data.nextOffset!==null&&data.nextOffset!==undefined){more=button(()=>(tr("更多聊天模型")),()=>loadModels(generation,data.nextOffset),'pv-model-more');model.after(more);}
    if(!model.options.length){const option=el('option','',()=>(tr("先在电脑协作中心添加聊天模型")));option.value='';model.append(option);}
  }
  model.onchange=()=>{const key=model.value,token=++generation,busy=sending||chat?.phase==='thinking';stopAudio();activeSend=null;sending=false;paint();
    (async()=>{if(busy)await request('cancel');if(token!==generation||!ready)return;const value=await request('model',{key});if(token===generation&&ready)receiveState(value);})().catch(e=>{if(token===generation)notice(e.message);});};
  function receiveState(value,{deferPlan=false}={}){if(disposed||!visible||!value||typeof value!=='object')return;if(!opening&&chat?.id&&value.id&&chat.id!==value.id)return;
    bindUI(contextNotice,'textContent',()=>typeof value.contextNotice==='string'?messageUI(value.contextNotice).slice(0,400):'');contextNotice.hidden=!contextNotice.textContent;
    if(value.phase==='closed'){
      generation++;opening=false;sending=false;ready=false;chat=value;setUnread(false);stopAudio();reconnect.hidden=false;notice("这段语音聊天已结束，草稿已保留。可重新连接并核对历史。");drawMessages();renderQuota(quota,value.modelKey);return;
    }
    if(!ready)return;
    if(chat&&root.dataset.collapsed==='true'){
      const previous=new Map((chat.messages||[]).filter(item=>item.role==='assistant').map(item=>[item.id,item]));
      if((value.messages||[]).some(item=>item.role==='assistant'&&typeof item.text==='string'&&item.text.trim()&&(!previous.has(item.id)||previous.get(item.id).text!==item.text||previous.get(item.id).status!==item.status)))setUnread(true);
    }
    chat=value;if(value.phase==='paused')stopAudio();drawMessages();paint();renderQuota(quota,value.modelKey);feedReply(value);
    if(!deferPlan&&selected==='plan'&&!planDirty&&value.planId&&value.planRevision!==plan?.revision)loadPlan().catch(e=>notice(e.message));
  }
  function drawMessages(){
    transcript.replaceChildren();for(const item of chat?.messages||[]){const row=el('article','pv-message '+(item.role==='user'?'user':'assistant'));row.append(el('small','',()=>(item.role==='user'?tr("你"):tr("回复"))),el('p','',item.text));transcript.append(row);}earlier.hidden=!chat?.nextBefore;
  }
  function paint(){
    const p=!ready?'disconnected':phase!=='idle'?phase:chat?.phase||'idle';root.dataset.phase=p;
    const labels={idle:'待机',preparing:'准备录音',listening:'在听',thinking:'在想',speaking:'在念',paused:'已暂停',disconnected:'未连接',error:'遇到问题'};bindUI(status,'textContent',()=>isMuted()&&p==='idle'?tr('已静音'):tr(labels[p])||tr('待机'));bindUI(miniStatus,'textContent',()=>status.textContent);
    sendButton.disabled=!ready||sending||!draft.value.trim()||chat?.phase==='thinking'||chat?.phase==='paused';listenButton.disabled=!ready||chat?.phase==='paused';model.disabled=!ready;
    bindUI(listenButton,"textContent",()=>(p==='preparing'?tr("停止准备"):p==='listening'?tr("说完了"):p==='speaking'?tr("打断并说话"):p==='thinking'?tr("停止回复"):tr("开始说话")));orb.setAttribute('aria-label',listenButton.textContent);bindUI(muteButton,"textContent",()=>(isMuted()?tr("开启声音"):tr("静音")));
    renderOrbs();
  }
  draft.oninput=()=>{recognizedText='';draftRevision++;if(actionInFlight||decision||decisionInFlight)clearDecision(true);stopAudio();};
  function feedReply(value){
    const turn=replyTurn;if(!turn?.current()||value.id!==turn.chatId)return null;
    const messages=value.messages||[],index=messages.findIndex(message=>message.id===turn.requestId&&message.role==='user');if(index<0)return null;
    let answer;for(const message of messages.slice(index+1)){if(message.role==='user')break;if(message.role==='assistant'&&!turn.previous.has(message.id)&&(!turn.assistantId||turn.assistantId===message.id)){answer=message;break;}}
    if(!answer||typeof answer.text!=='string')return null;turn.assistantId=answer.id;
    if(!['pending','streaming','complete'].includes(answer.status))return null;
    try{turn.stream?.push(answer.text);}catch{stopAudio();notice("回复内容发生变化，已停止朗读，请查看完整文字。");return null;}return answer;
  }
  function clearDecision(cancelRemote=false){const hadDecision=decision!==null||decisionInFlight!==null||actionInFlight!==null;decision=decisionInFlight=actionInFlight=null;decisionBox.hidden=true;decisionBox.replaceChildren();if(cancelRemote&&hadDecision&&ready&&canActions())request('app-action-cancel').catch(()=>{});}
  async function showAction(result){
    if(!result||result.kind==='chat')return false;
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='open')collapse(false);
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='new'){await newVoice();return true;}
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='end'){await end();return true;}
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='history'){const token=generation,audio=audioGeneration;collapse(false);await selectTab('history');if(token!==generation||audio!==audioGeneration||!ready||document.hidden)return true;}
    if(result.kind==='result'&&result.status==='ok'&&['handoff','summarize'].includes(result.voiceControl)){const token=generation,audio=audioGeneration;const state=await request('state');if(token!==generation||audio!==audioGeneration||!ready||document.hidden)return true;if(planDirty){collapse(false);await selectTab('plan');notice("原方案有未保存修改，请先复制草稿，再核对新方案。");return true;}receiveState(state,{deferPlan:true});if(result.voiceControl==='handoff')collapse(false);await selectTab('plan');if(token!==generation||audio!==audioGeneration||!ready||document.hidden)return true;if(planDirty||chat?.planId!==state.planId||chat?.planRevision!==state.planRevision||plan?.id!==state.planId||plan?.revision!==state.planRevision){notice("方案已变化或有未保存修改，请先复制草稿，再核对新方案。");return true;}}
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='pause'){stopAudio();if(chat)chat.phase='paused';paint();}
    if(result.kind==='result'&&result.status==='ok'&&result.voiceControl==='resume'){if(chat)chat.phase='idle';paint();}
    if(result.kind==='result'&&result.status==='ok'&&typeof result.targetKey==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(result.targetKey))onJump({convKey:result.targetKey,cwd:chat.cwd,title:()=>tr('新对话'),fromNewVoice:true});
    const message=typeof result.text==='string'?result.text:tr('这次操作未完成');bindUI(caption,'textContent',()=>messageUI(message));bindUI(miniCaption,'textContent',()=>messageUI(message).slice(0,80));notice(message);
    if(result.kind==='confirm'&&typeof result.confirmationId==='string'){
      loopActive=false;collapse(false);decision=result.confirmationId;decisionBox.hidden=false;decisionBox.replaceChildren(el('p','',()=>messageUI(message)),button(()=>(tr("确认")),async()=>{
        const id=decision,token=generation;if(!id)return;decision=null;decisionInFlight=id;decisionBox.hidden=true;decisionBox.replaceChildren();
        try{const response=await request('app-action-confirm',{confirmationId:id});if(decisionInFlight===id&&token===generation&&ready)await showAction(response);}
        finally{if(decisionInFlight===id)decisionInFlight=null;}
      },'primary'),button(()=>(tr("取消")),()=>{clearDecision(true);notice("已取消");}));
    }
    if(!isMuted()){try{await speech.speak(message);}catch{}}return true;
  }
  async function send(){
    const text=draft.value.trim();if(!text||!ready||sending||chat?.phase==='paused')return;const token=generation,revision=draftRevision;
    if(recognizedText===text&&canActions()){
      if(planDirty){collapse(false);await selectTab('plan');notice("方案有未保存的修改，请先保存后再使用语音操作。");return;}
      if((getTargetKey()||null)!==recognizedTargetKey){stopAudio();notice("手机对话已切换，请重新说一次。");return;}
      const targetKey=recognizedTargetKey;
      recognizedText='';clearDecision(true);stopAudio({keepLoop:true});stopOtherAudio();sending=true;const actionToken={};actionInFlight=actionToken;paint();
      try{const result=await request('app-action',{text,...(typeof targetKey==='string'&&/^[A-Za-z0-9._:-]{1,128}$/.test(targetKey)?{targetKey}:{})});if(actionInFlight!==actionToken||token!==generation||!ready)return;actionInFlight=null;if(result?.kind!=='chat'){
        if(draftRevision===revision&&draft.value.trim()===text)draft.value='';const audioToken=audioGeneration;await showAction(result);
        if(result?.kind!=='confirm'&&token===generation&&audioToken===audioGeneration&&ready&&loopActive&&prefs.continuous&&!draft.value.trim()&&!document.hidden)await beginListening(false);return;
      }}finally{if(actionInFlight===actionToken)actionInFlight=null;if(token===generation){sending=false;paint();}}
    }
    stopAudio({keepLoop:true});const audioToken=audioGeneration;stopOtherAudio();
    const turn={requestId:crypto.randomUUID(),chatId:chat.id,previous:new Set((chat.messages||[]).map(message=>message.id))};
    turn.current=()=>!disposed&&visible&&ready&&token===generation&&chat?.id===turn.chatId&&replyTurn===turn&&audioToken===audioGeneration&&!document.hidden;
    const speakSentence=async sentence=>{if(!turn.current()||isMuted()||turn.fallbackEngine==='text')return;const result=await speech.speak(sentence,turn.fallbackEngine?{engine:turn.fallbackEngine}:undefined);if(!turn.current())return;if(['mac','system','text'].includes(result?.fallbackEngine))turn.fallbackEngine=result.fallbackEngine;if(result?.completed===false&&!result.unavailable&&!isMuted())throw Error('朗读已停止，回复文字已保留。');};
    turn.stream=window.VoiceReplyStream?.create({onSentence:speakSentence,isCurrent:turn.current});replyTurn=activeSend=turn;sending=true;paint();
    try{
      const value=await request('send',{text,requestId:turn.requestId});if(token!==generation||!ready||activeSend!==turn||chat?.id!==turn.chatId)return;receiveState(value);if(token!==generation||!ready||activeSend!==turn)return;
      if(draftRevision===revision&&draft.value.trim()===text)draft.value='';const answer=feedReply(value);
      if(answer?.status==='complete'&&turn.current()){if(turn.stream)await turn.stream.finish(answer.text);else await speakSentence(answer.text);}
      if(turn.current()&&answer?.status==='complete'&&loopActive&&prefs.continuous&&!draft.value.trim()){replyTurn=null;activeSend=null;sending=false;await beginListening(false);}
    }catch(e){if(token===generation&&activeSend===turn){stopAudio();if(e.code!=='VOICE_REPLY_CANCELLED')notice(e.message);}}
    finally{if(activeSend===turn){activeSend=null;sending=false;if(replyTurn===turn)replyTurn=null;paint();}}
  }
  async function summarize(){const token=generation;stopAudio();const value=await request('summarize',{requestId:crypto.randomUUID()});if(token!==generation)return;receiveState(value);await selectTab('plan');}
  async function beginListening(explicit){
    if(!ready||disposed||document.hidden||chat?.phase==='paused')return;if(explicit)loopActive=!!prefs.continuous;
    stopAudio({keepLoop:true});listeningTargetKey=getTargetKey()||null;stopOtherAudio();fallbackAsrId='';const token=generation,audioToken=audioGeneration;phase='preparing';paint();
    try{
    if(prefs.recognition==='system'&&!window.SpeechRecognition&&!window.webkitSpeechRecognition&&canOnline()){
      const data=await request('audio-services');if(token!==generation||audioToken!==audioGeneration||!ready||document.hidden)return;onlineServices=data.items||[];
      const choices=onlineServices.filter(s=>s.canAsr!==false);fallbackAsrId=(choices.find(s=>s.id==='phone-whisper-local')||choices[0])?.id||'';
      if(fallbackAsrId)notice(fallbackAsrId==='phone-whisper-local'?tr('手机不支持系统识别，正在使用电脑本机识别。'):tr('手机不支持系统识别，录音将发送给电脑配置的在线语音服务。'));
    }
    if(token!==generation||audioToken!==audioGeneration||!ready||document.hidden)return;acceptingInput=true;await speech.listen({prefix:draft.value});
    }catch(error){if(token===generation&&audioToken===audioGeneration)stopAudio();throw error;}
  }
  async function orbClick(){
    if(!ready||chat?.phase==='paused')return;if(decision||decisionInFlight||actionInFlight)clearDecision(true);if(phase==='preparing'){stopAudio();return;}if(phase==='listening'){await speech.finish();return;}
    const wasSpeaking=phase==='speaking',modelBusy=chat?.phase==='thinking'||sending;
    if(modelBusy||phase==='thinking'){
      const token=generation;stopAudio();const stopped=audioGeneration;activeSend=null;sending=false;
      if(modelBusy){const value=await request('cancel');if(token!==generation||stopped!==audioGeneration||!ready)return;receiveState(value);}
      if(wasSpeaking)await beginListening(true);return;
    }
    await beginListening(true);
  }
  async function selectTab(key){selected=key;for(const [k,p]of Object.entries(panes))p.hidden=k!==key;for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.tab===key));
    if(key==='plan')await loadPlan();if(key==='files')await loadDocuments();if(key==='history')await loadHistory();if(key==='sounds')drawSounds();
  }
  const sectionNames={goal:'目标',background:'背景',steps:'要做的事',files:'涉及的文件',constraints:'约束和禁忌',acceptance:'验收标准'};
  async function loadPlan(){
    if(!chat?.planId){panes.plan.replaceChildren(el('p','',()=>(tr("聊天后，点“整理成方案”生成可编辑卡片。"))));return;}if(planDirty)return;
    const token=generation,id=chat.planId,value=await request('plan',{id});if(token!==generation||planDirty||chat?.planId!==id)return;if(value.id!==id||value.revision!==chat.planRevision)throw Error('方案已变化，请重新核对。');plan=value;drawPlan();
  }
  function drawPlan(){
    panes.plan.replaceChildren();if(!plan)return;const renderedId=plan.id;let renderedRevision=plan.revision;const edited=()=>{planDirty=true;planEditRevision++;if(actionInFlight||decision||decisionInFlight){clearDecision(true);stopAudio();notice("方案正在编辑，已取消待处理的语音操作。");}};const titleInput=el('input','');titleInput.value=plan.title;titleInput.maxLength=200;titleInput.oninput=()=>{plan.title=titleInput.value;edited();};panes.plan.append(labelled("方案标题",titleInput));
    for(const [key,name]of Object.entries(sectionNames)){const input=el('textarea','');input.value=plan.sections[key];input.maxLength=8000;input.oninput=()=>{plan.sections[key]=input.value;edited();};panes.plan.append(labelled(name,input));}
    const exportInput=el('input','');exportInput.type='checkbox';const exportLabel=labelled("同时存进项目 docs/plans/",exportInput);panes.plan.append(exportLabel,el('p','pv-privacy',()=>(tr("执行工作区：")+chat.cwd+tr(" · 权限：")+({default:tr("每次询问"),acceptEdits:tr("自动允许编辑"),bypassPermissions:tr("完全放行"),plan:tr("只读计划")}[chat.permissionMode]||chat.permissionMode))));
    const syncButtons=()=>{for(const b of panes.plan.querySelectorAll('[data-plan-write]'))b.disabled=!!(planSaveToken||planExecuteToken);};
    const save=async()=>{if(planSaveToken)return false;if(plan?.id!==renderedId||plan.revision!==renderedRevision)throw Error('方案已变化，请重新核对。');const token=generation,edit=planEditRevision,job={};planSaveToken=job;syncButtons();try{const value=await request('save-plan',{planId:renderedId,title:plan.title,sections:plan.sections,revision:renderedRevision,exportToProject:exportInput.checked});if(token!==generation||!ready)return false;if(value.planId!==renderedId||value.planRevision!==renderedRevision+1||chat?.planId!==renderedId||![renderedRevision,value.planRevision].includes(chat.planRevision))throw Error('方案已变化，请重新核对。');renderedRevision=value.planRevision;plan.revision=value.planRevision;planDirty=true;receiveState(value);if(edit!==planEditRevision){notice("保存期间又修改了方案，新修改已保留，请重新核对并保存。");return false;}const loaded=await request('plan',{id:renderedId});if(token!==generation||!ready)return false;if(chat?.planId!==renderedId||chat.planRevision!==renderedRevision||loaded.id!==renderedId||loaded.revision!==renderedRevision)throw Error('方案已变化，请重新核对。');if(edit!==planEditRevision){notice("保存期间又修改了方案，新修改已保留，请重新核对并保存。");return false;}plan=loaded;planDirty=false;drawPlan();return true;}finally{if(planSaveToken===job){planSaveToken=null;syncButtons();}}};
    const execute=button(()=>(tr("让 Claude 去执行")),async()=>{if(planSaveToken||planExecuteToken)return;const token=generation,target=getTargetKey(),cwd=getCwd(),job={};planExecuteToken=job;syncButtons();try{stopAudio();const audio=audioGeneration;if(plan?.id!==renderedId||plan.revision!==renderedRevision)throw Error('方案已变化，请重新核对。');if(planDirty||exportInput.checked){if(!await save())return;}if(token!==generation||!ready)return;if(getTargetKey()!==target||getCwd()!==cwd||audio!==audioGeneration||document.hidden){notice("手机对话或页面状态已变化，请重新核对方案后再执行。");return;}const result=await request('execute-plan',{planId:renderedId,revision:plan.revision});if(token!==generation||!ready)return;if(result.status==='started'&&result.convKey){if(getTargetKey()!==target||getCwd()!==cwd){notice("任务已启动，手机对话已切换，可在列表中查看。");return;}collapse(true);onJump({...result,cwd:chat.cwd,title:plan.title});}else notice(result.notice||tr('结果待确认，请在电脑上核对，不要重复执行。'));}finally{if(planExecuteToken===job){planExecuteToken=null;syncButtons();}}},'primary');
    const saveButton=button(()=>(tr("保存方案")),save);saveButton.dataset.planWrite='true';execute.dataset.planWrite='true';execute.classList.toggle('highlight',!!chat.highlightExecute);panes.plan.append(saveButton,execute);syncButtons();
  }
  async function loadDocuments(){const token=generation,data=await request('documents');if(token!==generation)return;panes.files.replaceChildren(el('p','pv-privacy',()=>(tr("只发送勾选的文档。敏感文件始终由电脑拒绝。"))));const selection=new Set(chat.selectedPaths||[]);
    for(const name of data.items||[]){const box=el('input','');box.type='checkbox';box.checked=selection.has(name);box.onchange=()=>{if(box.checked){if(selection.size>=20){box.checked=false;notice("最多选择20份文档。");return;}selection.add(name);}else selection.delete(name);};panes.files.append(labelled(name,box));}
    panes.files.append(button(()=>(tr("应用资料选择")),async()=>{const token=generation;const value=await request('context',{selectedPaths:[...selection]});if(token===generation){receiveState(value);notice("资料选择已更新。");}}));
  }
  async function loadHistory(offset=0){const token=generation,data=await request('history',{offset});if(token!==generation)return;if(!offset)panes.history.replaceChildren();panes.history.querySelector('.pv-history-more')?.remove();for(const item of data.items||[])panes.history.append(button(()=>(item.title||tr("语音聊天")),async()=>{if(planDirty){notice("方案有未保存的修改，请先保存再切换历史。");return;}const navigation=++navigationGeneration;stopAudio();if(ready)await request('end');if(disposed||!visible||navigation!==navigationGeneration)return;ready=false;chat=null;const pending=open({fresh:true,historyId:item.id}),next=navigationGeneration;await pending;if(!disposed&&visible&&next===navigationGeneration)await selectTab('chat');}));if(data.nextOffset!==null&&data.nextOffset!==undefined)panes.history.append(button(()=>(tr("更多语音历史")),()=>loadHistory(data.nextOffset),'pv-history-more'));}
  function drawSounds(){
    const soundToken=++soundGeneration,token=generation,available=ready&&canOnline();
    panes.sounds.replaceChildren(el('p','pv-privacy',()=>(tr("默认由电脑当前朗读引擎合成（含微软 Edge），经中转传到这部手机播放；请先点按开始说话或试听来开启手机声音。密钥留在电脑。"))));
    if(available&&onlineServices===null&&!servicesLoading){servicesLoading=true;request('audio-services').then(value=>{if(token!==generation||!ready)return;onlineServices=value.items||[];if(selected==='sounds')drawSounds();}).catch(e=>{if(token===generation)notice(e.message);}).finally(()=>{if(token===generation)servicesLoading=false;});}
    const choices=key=>(onlineServices||[]).filter(s=>key==='recognition'?s.canAsr!==false:s.canTts!==false);
    const changeMode=(key,value)=>{prefs[key]=value;if(value==='online'){const field=key==='recognition'?'asrServiceId':'ttsServiceId',availableChoices=choices(key);if(!availableChoices.some(s=>s.id===prefs[field]))prefs[field]=availableChoices[0]?.id||'';}stopAudio();persist();drawSounds();};
    for(const [key,name]of [['recognition','识别方式'],['engine','朗读引擎']]){
      const mode=el('select','');for(const [value,text]of (key==='engine'?[['desktop','电脑当前声音（手机播放）'],['system','手机系统'],['online','电脑上的在线语音']]:[['system','手机系统'],['online','电脑上的在线语音']])){const option=el('option','',()=>tr(text));option.value=value;option.disabled=value==='online'&&!available||value==='desktop'&&!canDesktopTts();mode.append(option);}mode.value=['desktop','system','online'].includes(prefs[key])?prefs[key]:'system';mode.onchange=()=>changeMode(key,mode.value);panes.sounds.append(labelled(name,mode));
      if(prefs[key]==='online'){
        const field=key==='recognition'?'asrServiceId':'ttsServiceId',service=el('select','');
        for(const item of choices(key)){const option=el('option','',()=>(item.name||({qwen:tr("千问"),doubao:tr("豆包")}[item.vendor]||item.vendor)));option.value=item.id;service.append(option);}
        if(!service.options.length){const option=el('option','',()=>(available?tr("先在电脑配置在线语音服务"):tr("电脑在线音频暂不可用")));option.value='';service.append(option);}
        service.value=prefs[field];service.disabled=!available;service.onchange=()=>{prefs[field]=service.value;if(key==='engine')prefs.onlineVoice='';stopAudio();persist();drawSounds();};panes.sounds.append(labelled(key==='recognition'?tr('识别服务'):tr('朗读服务'),service));
        if(key==='engine'&&available&&prefs.ttsServiceId){
          const voices=el('select',''),defaultVoice=el('option','',()=>(tr("自动选择可用声音")));defaultVoice.value='';voices.append(defaultVoice);voices.onchange=()=>{prefs.onlineVoice=voices.value;stopAudio();persist();};panes.sounds.append(labelled("在线朗读声音",voices));
          const voiceService=prefs.ttsServiceId;let nextButton;
          const read=async(offset=0)=>{const data=await request('audio-voices',{serviceId:voiceService,offset});if(soundToken!==soundGeneration||token!==generation||!ready)return;for(const voice of data.items||[]){const option=el('option','',voice.name||voice.id);option.value=voice.id;voices.append(option);}voices.value=prefs.onlineVoice;nextButton?.remove();if(data.nextOffset!==null&&data.nextOffset!==undefined){nextButton=button(()=>(tr("更多在线声音")),()=>read(data.nextOffset));voices.closest('label').after(nextButton);}};
          read().catch(e=>{if(soundToken===soundGeneration&&token===generation)notice(e.message);});
        }
      }
    }
    panes.sounds.append(el('p','pv-privacy',()=>(available?tr("在线语音失败时优先由电脑本机补转或朗读；声音未播放时可改用下方的手机备用声音。"):tr("电脑、中转与浏览器均支持压缩音频后，才能选择电脑在线语音。"))));
    const select=el('select',''),systemDefault=el('option','',()=>(tr("手机默认声音")));systemDefault.value='';select.append(systemDefault);for(const v of speech?.voices?.()||[]){const option=el('option','',v.name+' · '+v.lang);option.value=v.voiceURI;select.append(option);}select.value=prefs.voiceURI;select.onchange=()=>{prefs.voiceURI=select.value;persist();stopAudio();};panes.sounds.append(labelled("朗读声音",select));
    for(const [key,label,min,max,step]of [['rate','语速',.5,2,.1],['volume','音量',0,1,.1],['pauseMs','停顿时间（毫秒）',1000,5000,500]]){const input=el('input','');input.type='range';input.min=min;input.max=max;input.step=step;input.value=prefs[key];input.oninput=()=>{prefs[key]=Number(input.value);stopAudio();persist();};panes.sounds.append(labelled(label,input));}
    const continuous=el('input','');continuous.type='checkbox';continuous.checked=prefs.continuous;continuous.onchange=()=>{prefs.continuous=continuous.checked;stopAudio();persist();};panes.sounds.append(labelled("连续对话（说完即发）",continuous),el('p','pv-privacy',()=>(tr("点击麦克风后开始连续对话；回复播完再听你说。编辑文字或离开页面会停止连续对话。支持安全回声消除时可以说话打断；不支持时请点击光球。"))));
    const fast=el('input','');fast.type='checkbox';fast.checked=prefs.fastResponse;fast.onchange=()=>{prefs.fastResponse=fast.checked;stopAudio();persist();};panes.sounds.append(labelled("快速响应（优先开口）",fast),el('p','pv-privacy',()=>(canLocalTts()?tr("仅对手机系统或另选的在线声音生效；备用声音也传到手机播放。默认电脑当前声音按电脑设置合成。"):tr("声音不可用时保留文字。请更新电脑并确认中转支持音频传输。"))));
    const automatic=el('input','');automatic.type='checkbox';automatic.checked=prefs.autoSend;automatic.onchange=()=>{prefs.autoSend=automatic.checked;stopAudio();persist();};panes.sounds.append(labelled("说完自动发送（保留2秒取消）",automatic),button(()=>(tr("试听所选声音")),()=>{stopAudio();stopOtherAudio();return speech.speak(tr('你好。我们先把想法聊清楚。'),{muted:false});}),button(()=>(tr("试听手机备用声音")),()=>{stopAudio();stopOtherAudio();return speech.speak(tr('你好。这是手机备用声音。'),{muted:false,engine:'system'});}));
  }
  function disconnected(reason){if(disposed)return;generation++;opening=false;sending=false;clearDecision();ready=false;setUnread(false);stopAudio();notice(reason||tr('连接断开，录入和朗读已停止。'));reconnect.hidden=false;paint();}
  async function newVoice(){
    if(planDirty){collapse(false);await selectTab('plan');notice("方案有未保存的修改，请先保存再新建。");return;}
    if(!confirm(tr('新建语音聊天？当前记录和已保存的方案会保留。')))return;
    const cwd=getCwd(),target=getTargetKey(),revision=draftRevision,navigation=++navigationGeneration;stopAudio();ready=false;paint();
    let endGeneration,endAudio;try{const ending=client.end();endGeneration=generation;endAudio=audioGeneration;await ending;}catch{if(!disposed&&navigation===navigationGeneration){reconnect.hidden=false;notice("结束结果待确认，请检查连接及电脑上的语音状态。");paint();}return;}
    if(disposed||!visible||navigation!==navigationGeneration)return;
    if(generation!==endGeneration||document.hidden||audioGeneration!==endAudio){reconnect.hidden=false;notice("连接或页面状态已变化，请重新打开语音聊天。");paint();return;}
    if(planDirty){collapse(false);await selectTab('plan');notice("方案在切换期间发生变化，内容已保留，请复制后重新打开历史保存。");return;}
    if(getCwd()!==cwd||getTargetKey()!==target||draftRevision!==revision){reconnect.hidden=false;notice("对话或草稿已变化，请重新打开语音聊天。");paint();return;}
    chat=null;await open({fresh:true});
  }
  async function end(){if(planDirty){collapse(false);await selectTab('plan');notice("方案有未保存的修改，请先保存再结束。");return;}if(!confirm(tr('结束本次语音聊天？记录和方案会保留。')))return;const navigation=++navigationGeneration;generation++;opening=false;sending=false;clearDecision(true);setUnread(false);stopAudio();ready=false;visible=false;root.hidden=true;launcher.hidden=!canUse();miniCaption.textContent='';cancelAnimationFrame(raf);raf=0;chat=null;plan=null;planDirty=false;renderOrbs();try{await client.end();}catch{if(!disposed&&navigation===navigationGeneration&&!visible){visible=true;root.hidden=false;launcher.hidden=true;collapse(false);reconnect.hidden=false;notice("结束结果待确认，请检查连接及电脑上的语音状态。");paint();}}}
  function setUnread(value){unreadDot.hidden=!value;bindUI(mini,"@aria-label",()=>(value?tr("展开语音聊天，有新回复"):tr("展开语音聊天")));}
  function collapse(value){root.dataset.collapsed=String(value);panel.inert=value;mini.hidden=!value;if(value)placeMini();else{menu.hidden=true;setUnread(false);}renderOrbs();}
  function placeMini(){const compTop=document.querySelector('#composer-area')?.getBoundingClientRect().top||innerHeight;const maxTop=Math.max(70,Math.min(innerHeight-190,compTop>160?compTop-100:innerHeight-190));for(const node of [mini,launcher]){node.style.left=position.side==='left'?'12px':'auto';node.style.right=position.side==='right'?'12px':'auto';node.style.top=Math.max(70,Math.min(maxTop,innerHeight*position.ratio))+'px';}}
  backdrop.onclick=()=>collapse(true);let touchY=null;header.ontouchstart=e=>{touchY=e.touches[0]?.clientY;};header.ontouchend=e=>{if(touchY!==null&&e.changedTouches[0]?.clientY-touchY>80)collapse(true);touchY=null;};
  mini.oncontextmenu=e=>{e.preventDefault();menu.hidden=false;};mini.onpointerdown=e=>{if(e.button!==0)return;mini.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,moved:false};hold=setTimeout(()=>{suppressClick=true;menu.hidden=false;},600);};
  mini.onpointermove=e=>{if(!drag)return;if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6){drag.moved=true;clearTimeout(hold);mini.style.left=Math.max(0,Math.min(innerWidth-76,e.clientX-38))+'px';mini.style.right='auto';mini.style.top=Math.max(70,Math.min(innerHeight-190,e.clientY-38))+'px';}};
  mini.onpointerup=e=>{clearTimeout(hold);if(drag?.moved){suppressClick=true;position={side:e.clientX<innerWidth/2?'left':'right',ratio:Math.max(.1,Math.min(.8,(e.clientY-38)/innerHeight))};store.set('voicePosition',JSON.stringify(position));placeMini();}drag=null;};mini.onpointercancel=()=>{clearTimeout(hold);drag=null;};
  launcher.onpointerdown=e=>{if(e.button!==0)return;launcher.setPointerCapture(e.pointerId);drag={x:e.clientX,y:e.clientY,moved:false};};
  launcher.onpointermove=e=>{if(!drag)return;if(Math.hypot(e.clientX-drag.x,e.clientY-drag.y)>6){drag.moved=true;launcher.style.left=Math.max(0,Math.min(innerWidth-76,e.clientX-38))+'px';launcher.style.right='auto';launcher.style.top=Math.max(70,Math.min(innerHeight-190,e.clientY-38))+'px';}};
  launcher.onpointerup=e=>{if(drag?.moved){suppressClick=true;position={side:e.clientX<innerWidth/2?'left':'right',ratio:Math.max(.1,Math.min(.8,(e.clientY-38)/innerHeight))};store.set('voicePosition',JSON.stringify(position));placeMini();}drag=null;};launcher.onpointercancel=()=>{drag=null;};
  mini.onclick=()=>{unlockAudio();if(suppressClick){suppressClick=false;return;}const run=async()=>{if(!visible){await open();if(ready)await orbClick();return;}if(ready)await orbClick();};if(visible)collapse(false);Promise.resolve().then(run).catch(e=>notice(e?.message||tr('这次操作没有完成。')));};
  const key=e=>{if(visible&&e.key==='Escape'){e.preventDefault();e.stopImmediatePropagation();collapse(true);}};document.addEventListener('keydown',key,true);
  const hidden=()=>{if(document.hidden){clearDecision(true);stopAudio();if(ready&&chat?.phase==='thinking')request('cancel').catch(()=>{});}};document.addEventListener('visibilitychange',hidden);
  const resized=()=>placeMini();window.addEventListener('resize',resized);
  const compEl=document.querySelector('#composer-area');const compObs=compEl&&typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>placeMini()):null;compObs?.observe(compEl);
  const ctx=canvas.getContext('2d'),reduced=matchMedia('(prefers-reduced-motion: reduce)');
  function animate(ms=0){if(disposed||!visible)return;raf=requestAnimationFrame(animate);const fps=document.hidden?2:root.dataset.collapsed==='true'?6:reduced.matches?3:30;if(ms-lastFrame<1000/fps)return;lastFrame=ms;if(!ctx)return;
    const t=reduced.matches?0:ms/1000,p=root.dataset.phase,speaking=p==='speaking',rgb=speaking?'91,167,192':'217,119,87';ctx.clearRect(0,0,360,360);const halo=ctx.createRadialGradient(180,180,35,180,180,175);halo.addColorStop(0,'rgba('+rgb+',.19)');halo.addColorStop(1,'rgba('+rgb+',0)');ctx.fillStyle=halo;ctx.fillRect(0,0,360,360);
    const pulse=reduced.matches?0:Math.min(.18,audioLevel*.8)+(speaking?Math.max(0,1-(ms-boundaryAt)/350)*.04:0);
    for(let i=0;i<950;i++){const y=1-2*(i+.5)/950,r=Math.sqrt(1-y*y),a=i*2.399963+t*(p==='thinking'?.5:.14),x=Math.cos(a)*r,z=Math.sin(a)*r,scale=1+pulse+.025*Math.sin(y*(9+audioSpectrum*8)+t*1.5),size=(1.1+(z+1)*.55);ctx.fillStyle='rgba('+rgb+','+(.24+(z+1)*.28)+')';ctx.beginPath();ctx.arc(180+x*103*scale,180+y*103*scale,size,0,Math.PI*2);ctx.fill();}
  }
  return {open,receiveState,disconnected,targetChanged(){if(!ready)return;const active=!!(actionInFlight||decision||decisionInFlight||acceptingInput);clearDecision(true);recognizedText='';stopAudio();if(active)notice("手机对话已切换，请重新说一次。");},interruptInput:()=>stopAudio(),audioActive:()=>['listening','speaking'].includes(phase),announce(text){
    if(disposed||document.hidden||isMuted()||!canUse()||typeof text!=='string')return false;
    const message=text.slice(0,120);
    if(loopActive||['listening','speaking','thinking'].includes(phase)){notice(message);miniCaption.textContent=launcherCaption.textContent=message;return true;}
    caption.textContent=message;miniCaption.textContent=launcherCaption.textContent=message;speech.speak(message).catch(()=>{});return true;
  },refreshQuota(){if(visible&&chat)renderQuota(quota,chat.modelKey);},refreshConnection(){const capability=canOnline(),local=canLocalTts(),desktop=canDesktopTts();if(desktopCapability&&!desktop||onlineCapability&&!capability||localCapability&&!local){stopAudio();notice("音频连接已变化，录入和播放已停止。");}onlineCapability=capability;localCapability=local;desktopCapability=desktop;if(!visible){launcher.hidden=!canUse();placeMini();}if(selected==='sounds'&&visible)drawSounds();if(!canUse()&&ready)disconnected(tr('连接发生变化，录入和播放已停止。'));renderOrbs();},dispose(){if(disposed)return;clearDecision(true);disposed=true;visible=false;navigationGeneration++;generation++;replyTurn?.stream?.cancel();replyTurn=null;loopActive=false;clearAuto();clearTimeout(hold);cancelAnimationFrame(raf);speech.dispose();orbFull?.dispose();orbMini?.dispose();orbLauncher?.dispose();document.removeEventListener('keydown',key,true);document.removeEventListener('visibilitychange',hidden);window.removeEventListener('resize',resized);compObs?.disconnect();root.remove();launcher.remove();}};
};
