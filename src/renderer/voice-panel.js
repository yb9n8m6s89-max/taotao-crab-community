(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const LABELS={goal:'目标',background:'背景',steps:'要做的事',files:'涉及的文件',constraints:'约束和禁忌',acceptance:'验收标准'};
  const PERMISSIONS={default:'每次询问',acceptEdits:'自动编辑',plan:'只做规划',bypassPermissions:'完全放行',dontAsk:'不询问',auto:'自动判断'};
  // Keep the currently spoken caption within the small orb, preferring a
  // natural pause and preserving ordinary Latin words at fragment boundaries.
  function speechFragments(text){
    const chars=[...text],out=[];
    for(let start=0;start<chars.length;){let size=Math.min(70,chars.length-start);
      if(start+size<chars.length){
        for(let n=size;n>=35;n--)if(/[。！？；，,\s]/u.test(chars[start+n-1])){size=n;break;}
        while(size>35&&/[A-Za-z0-9]/.test(chars[start+size-1])&&/[A-Za-z0-9]/.test(chars[start+size]))size--;
      }
      out.push(chars.slice(start,start+size).join(''));start+=size;
    }return out;
  }
  const uid=()=>crypto.randomUUID();
  const checked=value=>{if(value?.error)throw Object.assign(new Error(value.error),{code:value.code,retry:value.retry});if(value===false)throw new Error('操作未完成');return value;};
  const WAKE_PHASES=new Set(['disabled','paused','starting','standby','cooldown','waking','engaged','sleeping','error','disposed']);
  function checkedWakeState(value){
    if(typeof value?.error==='string')return checked(value);
    const settings=value?.settings,error=value?.error;
    if(!value||typeof value!=='object'||Array.isArray(value)||!WAKE_PHASES.has(value.phase)||!settings||typeof settings!=='object'||Array.isArray(settings)||typeof settings.enabled!=='boolean'||typeof settings.word!=='string'||!['low','normal','high'].includes(settings.sensitivity)||typeof settings.greeting!=='string'||typeof settings.voiceCommandsEnabled!=='boolean'||
      (error!=null&&(typeof error!=='object'||Array.isArray(error)||typeof error.code!=='string'||!/^VOICE_WAKE_[A-Z_]{1,40}$/.test(error.code)||typeof error.message!=='string'||!error.message.trim()||error.message.length>400||error.message.includes('\0')))||value.phase==='error'&&!error)throw Error('本机唤醒状态暂时无法读取，请重新打开语音面板');
    // Faults are valid wake-state data; only fixed message text is rendered by setWakeState.
    return value;
  }
  function create({api,getWorkspace,onOpenSettings=()=>{},onActionResult=()=>{},onQuietAnnouncement=null}){
    const wakeApi={};for(const name of ['voiceWakeState','voiceWakeSettings','voiceWakeActivity','voiceWakeAck']){try{if(typeof api[name]==='function')wakeApi[name]=api[name].bind(api);}catch{/* Older test hosts have no wake bridge. */}}
    const commandApi={};for(const name of ['voiceCommandConsume','voiceCommandArm','voiceCommandConfirm','voiceCommandCancel','voiceCommandSelect','voiceCommandPrepare','voiceCommandTrace','voiceCommandAnswerStart']){try{if(typeof api[name]==='function')commandApi[name]=api[name].bind(api);}catch{}}
    const surfaceApi={};for(const name of ['voiceSurfaceShow','voiceSurfaceHide','voiceSurfacePublish','voiceSurfaceResetPosition','voiceErrorReport','voicePrefsMigrateLegacy','onVoiceSurfaceAction']){try{if(typeof api[name]==='function')surfaceApi[name]=api[name].bind(api);}catch{}}
    const searchApi={};for(const name of ['voiceSearchSettings','voiceSearchSave','voiceSearchCue']){try{if(typeof api[name]==='function')searchApi[name]=api[name].bind(api);}catch{}}
    const interruptApi={};for(const name of ['voiceInterruptStart','voiceInterruptPush','voiceInterruptStop','voiceInterruptTranscribe','onVoiceInterruptEvent','voiceChatInterrupt']){try{if(typeof api[name]==='function')interruptApi[name]=api[name].bind(api);}catch{}}
    let bargeJob=null,interrupting=false,bufferedMac=false;
    let commandSession=null,commandTimer=null,commandRevision=0,commandUtterance='',announcementJob=null,announcementTimer=null,audioStopping=0;
    const announcements=[],announced=new Map();
    let wakeSession=null,wakeState=null,wakeRevision=0,wakeSettingsBusy=false,nativeActivity=null;
    const audioTasks=new Set(),activities=new Map(),activityKinds=new Map();let activityError=null;
    let visible=false,collapsed=false,chat=null,prefs={},audioStatus=null,flow=null,flowState={phase:'idle'},orb,media,online,servicesView,onlinePlayback=false,trainingPreview=null;
    let continuousMode=true,fastResponseMode=true,continuousPause=1000,continuousActive=false,replyJob=null;
    let settingsTest=null,legacyMigration=null,lastSearchCue='';
    let userEnded=false,actionResumePending=false,pendingAppControl=null;
    let settingsOpen=false,floatingOnly=false,surfaceShown=false,surfaceLevel={level:0,spectrum:0,bins:[]},surfaceSentAt=0,surfaceTimer=null,lastErrorAction=null;
    // 19.1：错误字幕在悬浮球上至少停留 6 秒（8 秒内优先于普通回复正文）。
    let failureCaptionAt=0,failureCaptionText='';
    const surfaceTexts=new Map();
    function surfaceText(key,value,max){const text=typeof value==='string'?value:'';const old=surfaceTexts.get(key);if(old?.text===text)return old.value;const result=text.length>max?[...text].slice(-max).join(''):text;surfaceTexts.set(key,{text,value:result});return result;}

    let currentPane='plan',planDirty=false,shownRevision='',savingPlan=null,listenMode='',nativeText='',starting=false,changingModel=false,documentsBusy=false,ending=false,executing=false,draftEdited=false,voicesPending=Promise.resolve();
    const rolledAnnounced=new Set();
    let activeVoice=0,voiceChoices=[],fallbackChoices=[],generation=0,loading=false,drag=null,holdTimer=null,miniPosition=null,unread=false,quotaEpoch=0,disposed=false,nativeRequestId='',listeningToken=0,finishingToken=0,modelSignature='',listenPeak=0,listenFrames=0;
    const listeners=[],planFields={},root=document.createElement('section');root.className='voice-root';root.hidden=true;root.dataset.collapsed='false';bindUI(root,"@aria-label",()=>(tr("语音聊天")));
    const h=(tag,attrs={},...children)=>{
      const node=document.createElement(tag);
      for(const [key,value] of Object.entries(attrs)){
        if(key==='class')node.className=value;else if(key==='text')bindUI(node,'textContent',value);else if(typeof value==='function'&&['title','placeholder','aria-label','alt'].includes(key))bindUI(node,'@'+key,value);else if(key.startsWith('on'))node[key]=action(value);else if(key in node)node[key]=value;else node.setAttribute(key,value);
      }
      for(const child of children.filter(x=>x!==null&&x!==undefined)){if(typeof child==='function'){const value=readUI(child);if(value instanceof Node)node.append(value);else if(value!==null&&value!==false){const text=document.createTextNode('');bindUI(text,'nodeValue',child);node.append(text);}}else node.append(child);}return node;
    };
    const icon=name=>{const node=h('span',{'aria-hidden':'true'});node.innerHTML=window.Icons?.[name]||'';return node;};
    function action(fn){return (...args)=>{try{return Promise.resolve(fn(...args)).catch(error=>reportFailure('ui',error));}catch(error){reportFailure('ui',error);}};}
    const button=(label,fn,{kind='',icon:which,...attrs}={})=>h('button',{type:'button',class:'voice-button '+kind,onclick:fn,...attrs},which?icon(which):null,typeof label==='function'?label:()=>messageUI(label));
    const select=(change,attrs={})=>h('select',{class:'voice-select',onchange:change,...attrs});
    const field=(label,node,hint)=>h('label',{class:'voice-setting'},h('span',{text:()=>tr(label)}),node,hint?h('small',{text:()=>tr(hint)}):null);
    const check=(label,key,hint)=>{const input=h('input',{type:'checkbox',onchange:()=>savePreferences({[key]:input.checked})});preferenceInputs[key]=input;return h('div',{},h('label',{class:'voice-check'},input,h('span',{text:()=>tr(label)})),hint?h('p',{class:'voice-help',text:()=>tr(hint)}):null);};
    const preferenceInputs={};
    const backdrop=h('div',{class:'voice-backdrop',onclick:()=>collapse(true)});
    const panel=h('div',{class:'voice-panel',role:'dialog','aria-label':()=>(tr("语音聊天面板")),'aria-modal':'false'});
    const workspaceLabel=h('span',{class:'voice-workspace'});
    const header=h('header',{class:'voice-head'},h('div',{class:'voice-head-title'},icon('mic'),()=>(tr("语音聊天"))),workspaceLabel,
      button(()=>(tr("缩小")),()=>collapse(true),{kind:'quiet',title:()=>tr("缩成小光球，聊天继续")}),button(()=>(tr("结束")),end,{kind:'quiet',title:()=>tr("结束本次语音聊天")}));
    const modelSelect=select(changeModel,{'aria-label':()=>tr("聊天模型")}),status=h('span',{class:'voice-status',text:()=>(tr("待机"))});
    const space=h('div',{class:'voice-orb-space'}),heading=h('h2',{class:'voice-heading',text:()=>(tr("把想法说出来"))});
    const caption=h('div',{class:'voice-caption','aria-live':'polite',text:()=>(tr("点一下光球，开始聊你的想法。"))}),hint=h('div',{class:'voice-hint',text:()=>(tr("说完后确认文字，再发送"))});
    const countdown=h('div',{class:'voice-countdown',hidden:true}),draft=h('textarea',{rows:2,maxLength:16000,placeholder:()=>(tr("识别出的文字会在这里，也可以直接输入…")),'aria-label':()=>(tr("待发送的文字")),oninput:()=>{
      // A manual edit owns this draft until the user explicitly starts a new recording.
      draftEdited=true;continuousActive=false;const recognizing=['listening','transcribing'].includes(flowState.phase);
      if(commandSession)return cancelCommand();
      if(wakeSession)return sleep({wakeId:wakeSession.id});
      if(recognizing||['countdown','thinking','speaking'].includes(flowState.phase)){flow?.cancel();return stopActivity();}
    }});
    const listenButton=button(()=>(tr("开始说话")),orbClick,{icon:'mic'}),sendButton=button(()=>(tr("发送")),()=>sendDraft(),{kind:'accent'}),muteButton=button(()=>(tr("静音")),()=>savePreferences({muted:!prefs.muted}),{kind:'quiet',title:()=>tr("仅停止朗读，保留文字")});
    const usage=h('div',{class:'voice-usage'}),noticeBox=h('div',{class:'voice-notice',hidden:true,role:'status'});
    const interruptedLabel=h('p',{class:'voice-help',hidden:true,text:()=>(tr("上一条回复已打断"))});
    const contextNotice=h('p',{class:'voice-help voice-context-notice',hidden:true});
    const commandTitle=h('strong'),commandPrompt=h('p'),commandCountdown=h('small'),commandConfirm=button(()=>(tr("确定交接")),confirmCommand,{kind:'accent'});
    const commandChoices=h('div',{class:'voice-destination-choices',hidden:true});
    const commandCard=h('section',{class:'voice-command-card',hidden:true,'aria-label':()=>(tr("口头交接确认")),role:'status'},commandTitle,commandPrompt,commandChoices,commandCountdown,h('div',{},commandConfirm,button(()=>(tr("取消交接")),()=>cancelCommand(),{kind:'quiet'})));
    const discussion=h('div',{class:'voice-discussion'},h('div',{class:'voice-model-row'},status),space,heading,caption,interruptedLabel,hint,contextNotice,noticeBox,countdown);
    const stage=h('div',{class:'voice-stage'},discussion,
      h('div',{class:'voice-draft'},draft,h('div',{class:'voice-draft-actions'},listenButton,muteButton,h('span',{class:'spacer'}),sendButton)),
      usage,commandCard,h('p',{class:'voice-privacy',text:()=>(tr("内容会发给所选聊天模型 · 执行前都会请你确认")),title:()=>(tr("你说的话和勾选的文档会发给所选聊天模型。执行需点击方案按钮，或在口头交接确认中再次确认。"))}));
    const tabs=h('div',{class:'voice-tabs',role:'tablist'}),panes={};
    for(const [key,label] of [['plan','方案'],['documents','资料'],['history','历史']]){
      const tab=h('button',{class:'voice-tab',type:'button',role:'tab','aria-selected':String(key===currentPane),text:()=>tr(label),onclick:()=>showPane(key)});tab.dataset.pane=key;tabs.append(tab);panes[key]=h('section',{class:'voice-pane',hidden:key!==currentPane,'aria-label':()=>tr(label)});
    }
    panes.settings=h('section',{class:'voice-settings-content'});panes.services=h('section',{class:'voice-settings-online'});
    const recognition=select(()=>savePreferences(recognition.value.startsWith('online:')?{recognition:'online',asrServiceId:recognition.value.slice(7)}:{recognition:recognition.value}),{'aria-label':()=>tr("识别方式")});
    recognition.append(h('option',{value:'whisper',text:()=>(tr("准确识别 · 本机 Whisper"))}),h('option',{value:'mac',text:()=>(tr("实时识别 · Mac"))}));preferenceInputs.recognition=recognition;
    const engine=select(()=>savePreferences(engine.value.startsWith('online:')?{engine:'online',ttsServiceId:engine.value.slice(7),voice:''}:{engine:engine.value,voice:''}),{'aria-label':()=>tr("朗读引擎")});
    engine.append(h('option',{value:'edge',text:()=>(tr("微软在线声音"))}),h('option',{value:'mac',text:()=>(tr("Mac 自带声音"))}));preferenceInputs.engine=engine;
    const voiceSelect=select(()=>savePreferences({voice:voiceSelect.value}),{'aria-label':()=>tr("朗读声音")}),fallbackSelect=select(()=>savePreferences({fallbackVoice:fallbackSelect.value}),{'aria-label':()=>tr("备用声音")});
    const rate=h('input',{type:'range',min:.5,max:2,step:.05,'aria-label':()=>(tr("语速")),onchange:()=>savePreferences({rate:Number(rate.value)})}),rateLabel=h('span',{text:()=>(tr("语速 · 1×"))});preferenceInputs.rate=rate;
    const volume=h('input',{type:'range',min:0,max:1,step:.05,'aria-label':()=>(tr("朗读音量")),oninput:()=>{media?.setVolume(prefs.muted?0:Number(volume.value));barge?.noteVolumeChange();},onchange:()=>savePreferences({volume:Number(volume.value)})});preferenceInputs.volume=volume;
    const silence=select(()=>savePreferences({silenceMs:Number(silence.value)}),{'aria-label':()=>tr("停顿多长算说完")});for(const [n,label] of [[1000,'1 秒'],[1800,'1.8 秒'],[3000,'3 秒'],[5000,'5 秒'],[10000,'10 秒']])silence.append(h('option',{value:String(n),text:()=>tr(label)}));preferenceInputs.silenceMs=silence;
    const downloadBox=h('div',{class:'voice-notice'}),downloadLabel=h('div'),downloadProgress=h('span'),downloadActions=h('div',{});
    const previewButton=button(()=>(tr("试听这个声音")),previewVoice,{kind:'wide',icon:'play'});
    downloadBox.append(downloadLabel,h('div',{class:'voice-progress'},downloadProgress),downloadActions);
    const continuousInput=h('input',{type:'checkbox',checked:continuousMode,'aria-label':()=>(tr("连续对话")),onchange:async()=>{continuousActive=false;flow?.cancel();await stopActivity();await savePreferences({continuous:continuousInput.checked});}});
    const fastResponseInput=h('input',{type:'checkbox',checked:fastResponseMode,'aria-label':()=>(tr("优先快速回应")),onchange:async()=>{flow?.cancel();await stopActivity();await savePreferences({fastResponse:fastResponseInput.checked});}});
    const recognitionTestButton=button(()=>(tr("测试一下识别")),testRecognition,{kind:'wide quiet'});
    const recognitionTestResult=h('p',{class:'voice-help',role:'status',text:()=>(tr("测试文字只显示在这里，不会发给聊天模型或执行任务。"))});
    panes.settings.append(h('h3',{class:'voice-section-title',text:()=>(tr("听 · 语音识别"))}),field(()=>(tr("识别方式")),recognition,()=>(tr("Whisper 在本机处理；Mac 实时识别是否离线取决于系统语言支持。"))),recognitionTestButton,recognitionTestResult,downloadBox,
      h('h3',{class:'voice-section-title',text:()=>(tr("说 · 声音和打断"))}),field(()=>(tr("朗读引擎")),engine,()=>(tr("微软声音需要网络，失败时会改用 Mac 备用声音。"))),field(()=>(tr("朗读声音")),voiceSelect),previewButton,field(()=>(tr("Mac 备用声音")),fallbackSelect),
      h('label',{class:'voice-setting'},rateLabel,rate),field(()=>(tr("音量")),volume),h('div',{class:'voice-divider'}),
      h('h3',{class:'voice-section-title',text:()=>(tr("对话 · 连续与停顿"))}),h('label',{class:'voice-check'},fastResponseInput,()=>(tr("优先快速回应"))),h('p',{class:'voice-help',text:()=>(tr("在线声音等待超过 2 秒，改用 Mac 备用声音。本轮后续句子继续用本机。"))}),h('label',{class:'voice-check'},continuousInput,()=>(tr("连续对话"))),h('p',{class:'voice-help',text:()=>(tr("点一次开始，说完即发，回答后继续听；插话可打断。右键光球可暂停。"))}),
      check("手动模式说完自动发送",'autoSend',"仅关闭连续对话后生效；开启后留 2 秒让你取消。"),field(()=>(tr("停顿多长算说完")),silence),check("声音打断朗读",'interruptSpeech',"朗读时直接说话，或说“停一下”“等一下”。可随时关闭。"),
      h('h3',{class:'voice-section-title',text:()=>(tr("想 · 聊天模型"))}),field(()=>(tr("聊天模型")),modelSelect,()=>(tr("只用你已经配置的聊天模型。"))),button(()=>(tr("协作中心设置")),onOpenSettings,{kind:'wide quiet'}));
    const wakeStatus=h('p',{class:'voice-wake-status',role:'status',text:()=>(tr("正在读取本机唤醒状态…"))}),wakeInputs={};
    const wakeEnabled=h('input',{type:'checkbox','aria-label':()=>(tr("启用贾维斯唤醒")),onchange:()=>saveWakeSettings({enabled:wakeEnabled.checked})});wakeInputs.enabled=wakeEnabled;
    const wakeWord=h('input',{class:'voice-field',maxLength:16,'aria-label':()=>(tr("唤醒词")),onchange:()=>saveWakeSettings({word:wakeWord.value.trim()})});wakeInputs.word=wakeWord;
    const wakeSensitivity=select(()=>saveWakeSettings({sensitivity:wakeSensitivity.value}),{'aria-label':()=>tr("唤醒灵敏度")});wakeInputs.sensitivity=wakeSensitivity;
    for(const [value,text] of [['low','低 · 减少误唤醒'],['normal','标准'],['high','高 · 更容易唤醒']])wakeSensitivity.append(h('option',{value,text:()=>tr(text)}));
    const wakeGreeting=h('input',{class:'voice-field',maxLength:200,'aria-label':()=>(tr("唤醒问候语")),onchange:()=>saveWakeSettings({greeting:wakeGreeting.value.trim()})});wakeInputs.greeting=wakeGreeting;
    const wakeCommands=h('input',{type:'checkbox','aria-label':()=>(tr("用嘴下令")),onchange:()=>saveWakeSettings({voiceCommandsEnabled:wakeCommands.checked})});wakeInputs.voiceCommandsEnabled=wakeCommands;
    const wakeSection=h('section',{class:'voice-wake-settings',hidden:!wakeApi.voiceWakeState},h('h3',{class:'voice-section-title',text:()=>(tr("贾维斯 · 本机唤醒"))}),wakeStatus,
      h('label',{class:'voice-check'},wakeEnabled,()=>(tr("启用贾维斯唤醒"))),field(()=>(tr("唤醒词")),wakeWord,()=>(tr("填写 2–16 个汉字。"))),field(()=>(tr("灵敏度")),wakeSensitivity),field(()=>(tr("问候语")),wakeGreeting),h('label',{class:'voice-check'},wakeCommands,()=>(tr("用嘴下令"))),
      h('p',{class:'voice-help',text:()=>(tr("待命声音只在本机识别，不录音、不保存、不上传。唤醒后使用上方选择的识别方式。用嘴下令只处理本次真实识别；执行前会朗读方案、目标和项目，再次确认后才交接。"))}));panes.settings.prepend(wakeSection);
    const planEmpty=h('div',{class:'voice-empty'},icon('file'),()=>(tr("聊清楚以后，把讨论整理成一份方案。")));
    const summarizeButton=button(()=>(tr("整理成方案")),summarize,{kind:'accent wide',icon:'file'}),planEditor=h('div',{hidden:true});
    const planTitle=h('input',{class:'voice-field voice-plan-title',maxLength:200,'aria-label':()=>(tr("方案标题")),oninput:()=>{planDirty=true;if(commandSession)return cancelCommand();}});planEditor.append(planTitle);
    for(const [key,label] of Object.entries(LABELS)){planFields[key]=h('textarea',{class:'voice-field',rows:3,maxLength:8000,oninput:()=>{planDirty=true;if(commandSession)return cancelCommand();}});planEditor.append(h('label',{class:'voice-plan-field'},h('span',{text:()=>tr(label)}),planFields[key]));}
    const exportPlan=h('input',{type:'checkbox'}),destination=select(()=>{}, {'aria-label':()=>tr("在哪里打开执行对话")});destination.append(h('option',{value:'new-window',text:()=>(tr("在新窗口执行"))}),h('option',{value:'current-window',text:()=>(tr("在本窗口新开对话"))}));
    const executionTarget=h('div',{class:'voice-execution-target'}),executeButton=button(()=>(tr("让 Claude 去执行")),executePlan,{kind:'accent wide'}),executionNotice=h('div',{class:'voice-notice',hidden:true});
    destination.hidden=true;
    planEditor.append(h('label',{class:'voice-check'},exportPlan,()=>(tr("同时存进项目的 docs/plans"))),button(()=>(tr("保存方案")),()=>savePlan(true),{kind:'wide'}),executionTarget,destination,executeButton,executionNotice);
    panes.plan.append(planEmpty,summarizeButton,h('div',{class:'voice-divider'}),planEditor);
    panes.documents.append(h('h3',{class:'voice-section-title',text:()=>(tr("只发送你选中的文档"))}),h('p',{class:'voice-help',text:()=>(tr("默认只提供安全的文件名列表。勾选的文字文件才发全文；密钥、系统私密位置和越界文件会被拒绝。"))}));
    const documentList=h('div');panes.documents.append(documentList);
    const historyList=h('div');panes.history.append(button(()=>(tr("新语音聊天")),()=>openHistory(null),{kind:'wide'}),h('div',{class:'voice-divider'}),historyList);
    const side=h('aside',{class:'voice-side'},tabs,h('div',{class:'voice-side-body'},panes.plan,panes.documents,panes.history));
    panel.append(header,h('div',{class:'voice-layout'},stage,side));
    const layer=h('div',{class:'voice-orb-layer'}),halo=h('div',{class:'voice-orb-halo'}),canvas=h('canvas',{class:'voice-orb-canvas','aria-hidden':'true'}),hit=h('button',{class:'voice-orb-hit',type:'button','aria-label':()=>(tr("开始说话"))}),miniCaption=h('span',{class:'voice-mini-caption',text:()=>(tr("待机"))}),miniMenu=h('div',{class:'voice-mini-menu',hidden:true});
    layer.append(halo,canvas,hit,miniCaption,h('span',{class:'voice-orb-unread'}));root.append(backdrop,panel,layer,miniMenu);document.body.append(root);
    const shortcut=select(()=>savePreferences({shortcut:shortcut.value,shortcutEnabled:shortcut.value!==''}),{'aria-label':()=>tr("叫出光球的快捷键")});
    for(const [value,text] of [['Alt+Space','⌥ Option + 空格'],['Control+Alt+Space','⌃ ⌥ 空格'],['CommandOrControl+Shift+Space','⌘ ⇧ 空格'],['Alt+J','⌥ Option + J'],['','关闭快捷键']])shortcut.append(h('option',{value,text:()=>tr(text)}));preferenceInputs.shortcut=shortcut;
    const executionMode=select(async()=>{if(executionMode.value==='follow-global'&&!confirm(tr('跟随全局可能直接执行命令。确定允许语音任务跟随全局权限吗？'))){executionMode.value=prefs.executionMode||'acceptEdits';return;}await savePreferences({executionMode:executionMode.value});},{'aria-label':()=>tr("语音任务权限")});
    executionMode.append(h('option',{value:'acceptEdits',text:()=>(tr("改文件自动、命令先问（推荐）"))}),h('option',{value:'follow-global',text:()=>(tr("跟随全局权限"))}));preferenceInputs.executionMode=executionMode;
    const destinationMode=select(()=>savePreferences({destinationMode:destinationMode.value}),{'aria-label':()=>tr("默认交接位置")});destinationMode.append(h('option',{value:'new-window',text:()=>(tr("默认新建窗口"))}),h('option',{value:'ask',text:()=>(tr("每次让我选择"))}));preferenceInputs.destinationMode=destinationMode;
    const orbSize=select(()=>savePreferences({orbSize:orbSize.value}),{'aria-label':()=>tr("光球大小")});for(const [value,text] of [['small','小'],['medium','中'],['large','大']])orbSize.append(h('option',{value,text:()=>tr(text)}));preferenceInputs.orbSize=orbSize;
    panes.settings.append(check("任务完成、出错和请求权限时主动播报",'announceEvents',"锁屏、静音或结束语音时不朗读。"),h('h3',{class:'voice-section-title',text:()=>(tr("执行 · 交给 Claude"))}),field(()=>(tr("默认位置")),destinationMode),field(()=>(tr("语音任务权限")),executionMode,()=>(tr("只影响从语音发出的任务，不修改全局设置。"))),
      h('h3',{class:'voice-section-title',text:()=>(tr("外观与快捷键"))}),field(()=>(tr("光球大小")),orbSize),check("显示细环与刻度",'hud'),check("减少动态效果",'reducedMotion'),field(()=>(tr("叫出光球")),shortcut,()=>(tr("无法注册时会提示冲突，可换一个组合。"))),button(()=>(tr("重置光球位置")),()=>surfaceApi.voiceSurfaceResetPosition?.(),{kind:'wide quiet'}));
    const searchEnabled=h('input',{type:'checkbox','aria-label':()=>(tr("启用联网搜索"))});
    const searchVendor=select(()=>{}, {'aria-label':()=>tr("搜索服务")});
    for(const [value,text] of [['zhipu-coding','智谱编程套餐'],['zhipu','智谱标准 API'],['bocha','博查'],['tavily','Tavily']])searchVendor.append(h('option',{value,text:()=>tr(text)}));
    const searchKey=h('input',{class:'voice-field',type:'password',maxLength:4096,autocomplete:'off','aria-label':()=>(tr("搜索服务密钥"))});
    const searchHint=h('p',{class:'voice-help',text:()=>(tr("智谱编程套餐默认使用协作中心配置的智谱密钥；其他服务请填对应的密钥。只发送搜索关键词。"))});
    const searchSection=h('section',{hidden:!searchApi.voiceSearchSettings||!searchApi.voiceSearchSave},
      h('h3',{class:'voice-section-title',text:()=>(tr("联网搜索"))}),h('label',{class:'voice-check'},searchEnabled,()=>(tr("允许联网搜索"))),field(()=>(tr("搜索服务")),searchVendor),field(()=>(tr("搜索服务密钥")),searchKey,()=>(tr("留空保留当前服务的密钥；切换服务时需填写新密钥。"))),searchHint,
      button(()=>(tr("保存搜索设置")),async()=>{const patch={enabled:searchEnabled.checked,vendor:searchVendor.value};if(searchKey.value)patch.apiKey=searchKey.value;try{checked(await searchApi.voiceSearchSave(patch));notice("搜索设置已保存。");}finally{searchKey.value='';}},{kind:'wide quiet'}));
    panes.settings.append(searchSection);
    const settingsNotice=h('p',{class:'voice-notice',role:'status',hidden:true});
    const settingsDialog=h('section',{class:'voice-settings-dialog',hidden:true,role:'dialog','aria-label':()=>(tr("语音设置")),'aria-modal':'true'},
      h('div',{class:'voice-settings-sheet'},h('header',{class:'voice-head'},h('strong',{text:()=>(tr("语音设置"))}),h('span',{class:'spacer'}),button(()=>(tr("完成")),closeSettings,{kind:'quiet'})),
        h('div',{class:'voice-settings-scroll'},settingsNotice,panes.settings,h('h3',{class:'voice-section-title',text:()=>(tr("在线服务与声音复刻"))}),panes.services)));
    document.body.append(settingsDialog);
    async function openSettings(){
      settingsOpen=true;settingsDialog.hidden=false;
      try{await refreshAudioStatus();if(wakeApi.voiceWakeState)setWakeState(checkedWakeState(await wakeApi.voiceWakeState()));
        const state=checked(await api.voiceChatState());if(state.phase!=='closed')setChat(state);else if(Array.isArray(state.models)){modelSelect.replaceChildren(...state.models.map(model=>h('option',{value:model.key,text:()=>(model.providerName+' · '+model.name)})));modelSelect.value=prefs.chatModelKey||state.modelKey||'';}
        if(!searchSection.hidden){const search=checked(await searchApi.voiceSearchSettings());searchEnabled.checked=search.enabled;searchVendor.value=search.vendor;searchKey.value='';}
        refreshVoices().catch(error=>notice(error?.message||tr('声音列表暂时无法读取'),true));await servicesView.refresh();
      }catch(error){notice(error?.message||tr('语音设置暂时无法读取'),true);}
    }
    async function closeSettings(){settingsOpen=false;settingsDialog.hidden=true;searchKey.value='';await stopSettingsTest();if(trainingPreview)await servicesView.stop();}
    orb=window.VoiceOrb.create(canvas,{halo});
    // Runtime methods are kept below the DOM construction so all updates reuse nodes.
    function notice(text,isError=false){noticeBox.hidden=!text;noticeBox.replaceChildren(h('span',{text:()=>(messageUI(text))}));noticeBox.classList.toggle('error',isError);if(isError&&lastErrorAction)noticeBox.append(button(()=>(tr("重试这一步")),retry));if(settingsOpen){settingsNotice.hidden=!text;bindUI(settingsNotice,'textContent',()=>messageUI(text));settingsNotice.classList.toggle('error',isError);}publishSurface();}
    function reportFailure(step,error,retryAction=null){
      const code=typeof error?.code==='string'&&/^VOICE_[A-Z_]{1,60}$/.test(error.code)?error.code:'VOICE_OPERATION_FAILED';
      if(surfaceApi.voiceErrorReport)Promise.resolve().then(()=>surfaceApi.voiceErrorReport({step,code})).catch(()=>{});
      lastErrorAction=retryAction;const message=typeof error?.message==='string'?error.message:tr('这一步没完成，请重试。');notice(message,true);
      // 19.1：悬浮窗/唤醒模式下错误也要出现在光球字幕里，不能只写进收起的面板。
      if((surfaceShown||floatingOnly||wakeSession)&&!commandSession){failureCaptionAt=Date.now();failureCaptionText=message;caption.dataset.speaking='false';bindUI(caption,'textContent',()=>messageUI(message));publishSurface(true);}
    }
    async function retry(){const task=lastErrorAction;lastErrorAction=null;notice('');if(!task)return;flow?.cancel();await stopActivity();await task();}
    function traceCommand(step){try{Promise.resolve(commandApi.voiceCommandTrace?.({step})).catch(()=>{});}catch{}}
    const choosingCommand=dto=>['selecting','plan-selecting'].includes(dto?.phase);
    const choiceId=(dto,item,index)=>item.ref||(dto.kind==='app-action'?'choice:'+(index+1):item.sessionId||item.kind||'new-window');
    function publishSurface(force=false){
      if(!surfaceShown||!surfaceApi.voiceSurfacePublish||disposed)return;
      const now=Date.now();if(!force&&now-surfaceSentAt<60){if(!surfaceTimer)surfaceTimer=setTimeout(()=>{surfaceTimer=null;publishSurface(true);},60);return;}surfaceSentAt=now;
      const user=chat?.messages?.filter(m=>m.role==='user').at(-1),assistant=chat?.messages?.filter(m=>m.role==='assistant').at(-1),dto=commandSession?.dto;
      const payload={visible,language:document.documentElement.lang==='en'?'en':'zh',theme:document.documentElement.dataset.theme==='light'?'light':'dark',phase:flowState.phase||'idle',status:[wakeState?.settings?.word,status.textContent].filter(Boolean).join(' · '),mini:collapsed,muted:!!prefs.muted,hud:prefs.hud!==false,reducedMotion:!!prefs.reducedMotion,orbSize:prefs.orbSize||'small',
        userText:dto?(flowState.phase==='listening'?(flowState.text||commandUtterance):commandUtterance):flowState.phase==='listening'?(flowState.text||''):(user?.text||''),speakingText:caption.dataset.speaking==='true'?(caption.querySelector('.voice-current-sentence')?.textContent||caption.textContent):'',assistantText:dto?dto.prompt:(caption.dataset.speaking==='true'?caption.textContent:(assistant?.text||caption.textContent||''))+(assistant?.status==='cancelled'?tr(' · 已打断'):''),
        notice:noticeBox.hidden?'':(noticeBox.firstElementChild?.textContent||''),retry:!!lastErrorAction,...surfaceLevel,
        command:dto?{id:dto.id,phase:choosingCommand(dto)?'choosing':dto.phase,title:dto.title,prompt:dto.prompt,deadline:dto.deadline,requiresMouse:!!dto.riskConfirm,answerProcessing:flowState.phase==='transcribing',destinationId:choosingCommand(dto)?(dto.defaultDestination||''):(dto.sessionId||dto.destination||'new-window'),destinations:(dto.items||[]).map((item,index)=>({id:choiceId(dto,item,index),title:item.label||item.title||tr('新建窗口')}))}:null};
      payload.userText=surfaceText('user',payload.userText,400);payload.assistantText=surfaceText('assistant',payload.assistantText,1600);payload.speakingText=surfaceText('speaking',payload.speakingText,200);
      if(failureCaptionText&&Date.now()-failureCaptionAt<8000)payload.assistantText=surfaceText('assistant',failureCaptionText,1600);
      if(payload.command){payload.command.prompt=surfaceText('command',payload.command.prompt,2000);}
      Promise.resolve(surfaceApi.voiceSurfacePublish(payload)).catch(()=>{});
    }
    async function showSurface(){if(!surfaceApi.voiceSurfaceShow)return;checked(await surfaceApi.voiceSurfaceShow({mini:collapsed}));surfaceShown=true;publishSurface(true);}
    async function surfaceAction(event){
      if(!event||disposed)return;
      if(event.type==='settings'){await openSettings();return;}
      if(event.type==='hotkey'){if(visible&&['listening','thinking','speaking','transcribing'].includes(flowState.phase)){flow.cancel();await stopActivity();}else{await open({floating:true});await startListening();}return;}
      if(!visible)return;
      if(event.type==='orb'){if(collapsed){collapse(false);return;}return orbClick();}
      if(event.type==='mute')return savePreferences({muted:!prefs.muted});
      if(event.type==='minimize')return collapse(true);
      if(event.type==='expand')return collapse(false);
      if(event.type==='end')return end({confirmed:event.confirmed===true});
      if(event.type==='retry')return retry();
      if(event.type==='cancel')return cancelCommand();
      if(event.type==='confirm')return confirmCommand();
      if(event.type==='destination')return selectCommandDestination(event.id);
      if(event.type==='handoff')return requestHandoff();
    }

    function setWakeState(value){
      if(!value||typeof value!=='object')return;wakeState=value;
      const labels={disabled:'唤醒已关闭',paused:'本机唤醒已暂停',starting:'正在启动本机唤醒',cooldown:'连续空唤醒，冷却 30 秒后自动恢复',standby:'正在待命 · 仅本机识别',waking:'已唤醒',engaged:'正在语音聊天 · 待命监听已暂停',sleeping:'正在释放声音设备',error:'本机唤醒暂不可用',disposed:'唤醒已停止'};
      const detail=value.error||value.warning,description=typeof detail==='string'?detail:typeof detail?.message==='string'?detail.message:'';
      bindUI(wakeStatus,"textContent",()=>((tr(labels[value.phase])||tr("本机唤醒状态待确认"))+(description?' · '+messageUI(description).slice(0,240):'')));
      if(commandSession&&value.settings?.voiceCommandsEnabled===false)action(cancelCommand)();
      if(['paused','disposed'].includes(value.phase)){clearAnnouncements();if(announcementJob)media?.stopPlayback();}
      wakeSection.dataset.phase=value.phase||'unknown';for(const [key,input]of Object.entries(wakeInputs)){if(value.settings&&Object.hasOwn(value.settings,key)){if(input.type==='checkbox')input.checked=value.settings[key]===true;else input.value=String(value.settings[key]);}input.disabled=wakeSettingsBusy;}
      if(!wakeSession&&['idle','paused','closed'].includes(flowState.phase))bindUI(miniCaption,"textContent",()=>(tr(labels[value.phase])||tr("待机")));
      publishSurface();
    }
    function commandsEnabled(){return wakeState?.settings?.voiceCommandsEnabled===true&&!!commandApi.voiceCommandConsume;}
    function visiblePlan(){return visible&&!planDirty&&!savingPlan?chat?.plan:null;}
    function validCommand(job){return commandSession===job&&!disposed&&visible&&(surfaceShown||!collapsed)&&generation===job.epoch&&getWorkspace()===job.workspace&&chat?.id===job.chatId&&(job.dto.kind==='app-action'||job.transitioning||chat?.plan?.id===job.dto.planId&&chat.plan.revision===job.dto.revision)&&(!planDirty||job.dto.kind==='app-action');}
    function destinationLabel(item){return [item.label||item.title||tr('新建窗口'),item.projectName,Number.isFinite(item.updatedAt)&&item.updatedAt>0?new Date(item.updatedAt).toLocaleString(document.documentElement.lang||'zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):''].filter(Boolean).join(' · ');}
    function renderCommand(){
      const job=commandSession;commandCard.hidden=!job||surfaceShown;clearTimeout(commandTimer);commandTimer=null;if(!job){publishSurface();return;}if(!validCommand(job)){action(cancelCommand)();return;}
      publishSurface();
      commandTitle.textContent=job.dto.kind==='app-action'?job.dto.title:(job.dto.target==='codex'?'Codex':'Claude')+' · '+job.dto.title+' · '+job.dto.projectName;
      commandPrompt.textContent=job.dto.prompt;
      const choosing=choosingCommand(job.dto);commandChoices.hidden=!choosing;commandChoices.replaceChildren();
      if(choosing)(job.dto.items||[]).forEach((item,index)=>{const id=choiceId(job.dto,item,index);commandChoices.append(button(()=>destinationLabel(item),()=>selectCommandDestination(id),{kind:'wide','aria-pressed':String(id===job.dto.defaultDestination)}));});
      const armed=job.dto.phase==='armed',remaining=armed?Math.max(0,Math.ceil((job.dto.deadline-Date.now())/1000)):0;
      bindUI(commandCountdown,"textContent",()=>(choosing?(job.dto.kind==='app-action'?tr("说“第一个”或具体名称，也可以点选"):tr("说“新建”或“第一个”，也可以点选")):armed?tr("还有 ")+remaining+tr(" 秒，")+(job.dto.riskConfirm?(job.dto.kind==='app-action'?tr("这个操作还需要在电脑上确认"):tr("此对话全部放行，必须点击确认权限")):tr("说“确定”或点击确认")):tr("正在朗读交接内容，读完后才接受确认")));bindUI(commandConfirm,"textContent",()=>(choosing?tr("选好，继续"):job.dto.kind==='app-action'?tr("确定操作"):tr("确定交接")));commandConfirm.disabled=flowState.phase==='transcribing'||(choosing?!job.dto.defaultDestination:!armed||job.confirming||remaining===0);
      if(armed){if(remaining===0&&flowState.phase!=='transcribing'&&!job.transitioning&&!job.answerStarted){action(()=>cancelCommand())();return;}}commandTimer=setTimeout(renderCommand,200);
    }
    async function cancelCommand({notify=true}={}){
      const job=commandSession;if(!job)return;job.finishReadout?.();caption.dataset.speaking='false';job.cancelled=notify;commandSession=null;renderCommand();continuousActive=false;flow?.cancel();if(!notify)job.clearedToken=flow?.getState().token;
      const requests=[stopActivity()];if(notify&&commandApi.voiceCommandCancel)requests.push(commandApi.voiceCommandCancel({id:job.dto.id}).then(checked));await Promise.all(requests);
    }
    async function setCommandState(value){
      if(!value){const timedOut=commandSession?.dto.deadline!=null&&Date.now()>=commandSession.dto.deadline;commandRevision++;await cancelCommand({notify:false});if(timedOut){const text=tr('等待回答超时，已取消，没有发送任何任务。');caption.dataset.speaking='false';caption.textContent=text;notice(text);publishSurface(true);}return;}
      // Only a confirmation returned for this final recognition may acquire UI/audio state.
      const job=commandSession;if(!job||value.id!==job.dto.id)return;
      if(value.kind!==job.dto.kind||value.planId!==job.dto.planId||value.revision!==job.dto.revision){await cancelCommand();return;}
      // Selection can publish a prepared DTO before its IPC response arrives. The
      // response owns starting the readout; keep the selecting phase until then.
      if((value.turn??0)!==(job.dto.turn??0)||(value.phase==='prepared'&&job.dto.phase!=='prepared'))return;
      job.dto=value;renderCommand();
    }
    function scheduleAnnouncements(){if(announcementTimer||disposed)return;announcementTimer=setTimeout(()=>{announcementTimer=null;flushAnnouncements().catch(()=>{});},0);}
    function clearAnnouncements(){announcements.length=0;if(announcementJob)announcementJob.cancelled=true;clearTimeout(announcementTimer);announcementTimer=null;}
    function enqueueAnnouncement(text,id,long=false){
      if(!visible||ending||disposed||typeof text!=='string'||!text.trim()||text.length>(long?24000:500))return;
      if(id){const time=Date.now();for(const [key,at]of announced)if(time-at>600000)announced.delete(key);if(announced.has(id))return;if(announced.size>=256)announced.delete(announced.keys().next().value);announced.set(id,time);}notice(text);if(prefs.muted||prefs.volume===0||announcements.length>=8)return;
      announcements.push(text);scheduleAnnouncements();
    }
    async function flushAnnouncements(){
      if(!announcements.length||announcementJob||audioStopping||audioTasks.size||nativeActivity||commandSession||wakeSession?.greeting||replyJob||starting||finishingToken||loading||changingModel||ending||disposed||!visible||!['idle','review','error'].includes(flowState.phase))return;
      if(prefs.muted||prefs.volume===0){announcements.length=0;return;}
      const current=flow,token=current.getState().token,epoch=generation,job={cancelled:false};announcementJob=job;
      const text=announcements.shift(),valid=()=>announcementJob===job&&!job.cancelled&&current===flow&&current.getState().token===token&&!['closed','paused'].includes(current.getState().phase)&&generation===epoch&&visible&&!disposed&&!ending&&!prefs.muted;
      try{if(!valid())return;const audio=checked(await api.voiceAudioSynthesize({text,engine:'mac',voice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,fastResponse:true,requestId:uid()}));
        try{if(valid())await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume,onStart:()=>{if(valid())wakeStage('speaking');}});}finally{audio.bytes?.fill?.(0);}
      }catch{if(valid())notice(text+tr('（本机声音暂不可用，文字已保留）'));}
      finally{if(announcementJob===job)announcementJob=null;scheduleAnnouncements();if(current===flow&&current.isCurrent(token))resumeConversation(current,token);}
    }
    async function appActionResult(event){
      if(!event||event.kind!=='app-action-result'||!['ok','error','cancelled'].includes(event.status))return;
      await onActionResult(event);
      if(event.actionId==='voice.chat.control'&&pendingAppControl){const job=pendingAppControl;pendingAppControl=null;if(event.status==='ok'&&job.generation===generation&&!disposed&&!ending&&!userEnded){await runVoiceControl(job.args,{floating:true});return;}}
      if(event.actionId==='workspace.switch'&&chat?.cwd!==getWorkspace()){const next=checked(await api.voiceChatStart({cwd:getWorkspace(),...(chat?.modelKey?{modelKey:chat.modelKey}:{})}));setChat(next);}
      continuousActive=(continuousMode||!!wakeSession)&&!['voice.end','voice.wake.pause','voice.settings.open','settings.open'].includes(event.actionId)&&!ending&&!userEnded;
      if(event.actionId?.startsWith('voice.')&&!['voice.end','voice.settings.open'].includes(event.actionId))await refreshAudioStatus();
      const text=typeof event.readText==='string'?event.readText:typeof event.text==='string'?event.text:'';
      if(text){caption.dataset.speaking='false';caption.textContent=text;lastErrorAction=event.status==='error'?()=>startListening():null;notice(text,event.status==='error');
        // 19.2：失败原因直接念出来（不进公告队列，避免连续恢复听录音时被吞掉）。
        if((event.readText||event.status==='error')&&!prefs.muted&&flow){const current=flow;const token=current.beginSend(tr('念回复'));current.completeReply(token,{text:text.slice(0,24000)});await speak(text.slice(0,24000),current,token);}else enqueueAnnouncement(text,'action:'+uid());}
      publishSurface(true);
      if(continuousActive&&flow){if(finishingToken)actionResumePending=true;else resumeConversation(flow,flow.getState().token);}
    }
    async function control(args,{defer=false}={}){
      if(!args||!['open','new','history','pause','resume','summarize','handoff'].includes(args.operation))throw Error('没有这个语音聊天操作');
      if(defer){if(pendingAppControl)throw Error('请等上一个操作结束');pendingAppControl={args:{...args},generation};return {text:''};}
      await runVoiceControl(args);return {text:''};
    }
    async function runVoiceControl({operation,index},{floating=false}={}){
      if(disposed||ending)return;
      if(!visible)await open({floating});
      else if(operation==='open'&&!floating){floatingOnly=false;root.hidden=false;collapse(false);}
      if(operation==='handoff'){await requestHandoff();return;}
      if(operation==='summarize'){await summarize();return;}
      if(operation==='pause'){if(commandSession)await cancelCommand();flow?.pause();await stopActivity();checked(await api.voiceChatPause());notice("语音聊天已暂停");return;}
      if(operation==='new')await openHistory();
      else if(operation==='history'){
        const items=checked(await api.voiceChatHistory());
        if(index!=null){if(!Number.isInteger(index)||!items[index-1])throw Error('没有找到这个历史语音对话');await openHistory(items[index-1].id);}
        else{floatingOnly=false;root.hidden=false;collapse(false);showPane('history');await loadHistory();notice("已显示语音聊天历史");return;}
      }else if(operation==='resume'){setChat(checked(await api.voiceChatResume()));flow?.resume();}
      continuousActive=(continuousMode||!!wakeSession)&&!userEnded;
      notice(operation==='new'?tr('已新建语音聊天'):tr('语音聊天已准备好'));
      if(continuousActive&&flow){if(finishingToken)actionResumePending=true;else resumeConversation(flow,flow.getState().token);}
    }
    async function proactiveAnnouncement(event){
      if(!event||event.kind!=='voice-announce'||!uuidMatches(event.eventId)||!['task-done','task-error','permission'].includes(event.type)||typeof event.text!=='string'||event.text.length>500||prefs.announceEvents===false||prefs.muted||userEnded||ending||disposed||['paused','disposed'].includes(wakeState?.phase))return;
      // 语音没开着时，只在 App 里轻提示，不再在桌面弹出光球。
      if(!visible&&onQuietAnnouncement){onQuietAnnouncement(event.text,event.type);return;}
      if(!visible){await open({floating:true});if(prefs.muted||prefs.announceEvents===false||disposed)return;}
      enqueueAnnouncement(event.text,'proactive:'+event.eventId);
    }
    function executionResult(event){
      if(prefs.announceEvents===false||!event||!uuidMatches(event.executionId)||!['completed','failed','cancelled'].includes(event.status))return;
      enqueueAnnouncement(event.text,'result:'+event.executionId);
    }
    function commandReceipt(receipt,target='claude',id){
      if(receipt?.status==='started')enqueueAnnouncement(tr('已经交给 ')+(target==='codex'?'Codex':'Claude')+tr(' 了，做完我告诉你'),'started:'+(receipt.executionId||id||uid()));
      else notice(receipt?.notice||tr('交接结果待确认，请查看执行对话，不会自动重试。'));
    }
    async function confirmCommand(){
      const job=commandSession;if(choosingCommand(job?.dto)&&job.dto.defaultDestination)return selectCommandDestination(job.dto.defaultDestination);if(!job||job.transitioning||job.confirming||job.dto.phase!=='armed'||Date.now()>=job.dto.deadline||!validCommand(job))return;
      job.confirming=true;renderCommand();flow?.cancel();await stopActivity();if(!validCommand(job))return;
      try{const result=checked(await commandApi.voiceCommandConfirm({id:job.dto.id}));if(generation!==job.epoch||chat?.id!==job.chatId)return;
        await cancelCommand({notify:false});if(result.kind==='app-action-result')appActionResult(result);else if(result.kind==='executed')commandReceipt(result.receipt,job.dto.target,job.dto.id);
      }catch(error){if(generation===job.epoch){await cancelCommand();reportFailure('handoff',error);}}
    }
    async function prepareCommand(value){
      if(commandSession?.dto.id===value.id&&commandSession.dto.phase===value.phase&&(commandSession.dto.turn??0)===(value.turn??0))return;
      if(commandSession&&commandSession.dto.id!==value.id)await cancelCommand();commandSession=null;const plan=visiblePlan();
      if(value.kind!=='app-action'&&(!plan||plan.id!==value.planId||plan.revision!==value.revision)){await commandApi.voiceCommandCancel?.({id:value.id});return;}
      const job={dto:value,epoch:generation,workspace:getWorkspace(),chatId:chat.id,confirming:false};commandSession=job;continuousActive=false;flow.cancel();renderCommand();
      if(surfaceApi.voiceSurfaceShow){floatingOnly=true;root.hidden=true;if(!surfaceShown)await showSurface();renderCommand();}
      const current=flow;await stopActivity();if(!validCommand(job))return;
      if(prefs.muted||prefs.volume===0){await cancelCommand();notice("请先取消静音，再发起口头交接，以便听清目标和项目。");return;}
      const token=current.beginSend(value.prompt);current.completeReply(token,{text:value.prompt});caption.textContent=value.prompt;
      try{
        if(!validCommand(job))return;
        for(const fragment of speechFragments(value.prompt)){
        if(!validCommand(job))return;
        const audio=checked(await api.voiceAudioSynthesize({text:fragment,engine:'mac',voice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,fastResponse:true,requestId:uid()}));
        try{
          if(!validCommand(job))return;
          // Playback's ended event may be lost. Use the actual WAV duration when
          // available; otherwise estimate from the prompt and add a second.
          let duration=Math.ceil([...fragment].length*1000/(4*Math.max(.5,prefs.rate||1)));
          const bytes=audio.bytes;
          if(bytes?.byteLength>=44){const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
            if(view.getUint32(0,false)===0x52494646&&view.getUint32(8,false)===0x57415645){
              const rate=view.getUint32(28,true);if(rate>0)duration=Math.ceil((bytes.byteLength-44)*1000/rate);
            }
          }
          let timer,finish,playbackStarted=false;const fallback=new Promise(resolve=>finish=resolve);
          job.finishReadout=finish;
          timer=setTimeout(()=>{finish();media.stopPlayback();},Math.min(180000,Math.max(0,duration))+1000);
          try{await Promise.race([media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume,onStart:()=>{if(validCommand(job)){playbackStarted=true;caption.dataset.speaking='true';caption.textContent=fragment;wakeStage('speaking');publishSurface(true);}}}),fallback]);}
          finally{clearTimeout(timer);job.finishReadout=null;}
          if(validCommand(job)&&!playbackStarted)throw Object.assign(new Error('交接的问题没有播放出来，请重试。'),{code:'VOICE_OPERATION_FAILED'});
        }finally{audio.bytes?.fill?.(0);}
        }
        if(!validCommand(job))return;traceCommand('readout-ended');caption.dataset.speaking='false';caption.textContent=value.prompt;
        const armed=checked(await commandApi.voiceCommandArm({id:value.id}));if(!validCommand(job))return;
        if(!armed){await cancelCommand({notify:false});return;}job.dto=armed;
        renderCommand();current.speakingEnded(token);
        // 全部放行是口头交接的例外：说明读完后直接打开主进程的原生风险框。
        // 这里只请求显示确认，主进程仍必须收到风险框里的鼠标确认才会执行。
        if(validCommand(job)&&job.dto.riskConfirm&&job.dto.kind!=='app-action'){await confirmCommand();return;}
        if(validCommand(job)&&commandsEnabled()){await startListening({resume:true});if(validCommand(job)&&flowState.phase==='listening')traceCommand('listening');}
      }catch(error){if(validCommand(job)){await cancelCommand();reportFailure('handoff',error,requestHandoff);}}
    }
    async function selectCommandDestination(sessionId){
      const job=commandSession;if(!job||!choosingCommand(job.dto)||!commandApi.voiceCommandSelect)return;
      const appAction=job.dto.kind==='app-action';
      let selection;
      if(appAction){
        const items=job.dto.items||[],index=items.findIndex((item,i)=>choiceId(job.dto,item,i)===sessionId);
        if(index<0)return;
        selection={id:job.dto.id,destination:'app-action',turn:job.dto.turn||0,...(items[index].ref?{sessionId:items[index].ref}:{choice:index+1})};
      }else selection={id:job.dto.id,destination:job.dto.phase==='plan-selecting'?sessionId:sessionId==='new-window'?'new-window':'existing-session',...(job.dto.phase!=='plan-selecting'&&sessionId!=='new-window'?{sessionId}:{})};
      // The main process clears the old question before returning a new risky
      // confirmation. Keep this one transition alive until its receipt arrives.
      job.transitioning=appAction||job.dto.phase==='plan-selecting';
      let result;try{result=checked(await commandApi.voiceCommandSelect(selection));}finally{job.transitioning=false;}
      if(!result||job.cancelled||generation!==job.epoch||chat?.id!==job.chatId)return;
      if(appAction&&result.kind==='app-action-result'){await cancelCommand({notify:false});await stopActivity();await appActionResult(result);return;}
      await prepareCommand(result.confirmation||result.selection||result);
    }
    async function requestHandoff(){
      if(!visible){await open({floating:true});}if(!flow||loading||ending)return;
      commandUtterance='';
      if(planDirty)await savePlan(false);
      if(commandApi.voiceCommandPrepare){flow.cancel();await stopActivity();const value=checked(await commandApi.voiceCommandPrepare({target:'claude'}));setChat(checked(await api.voiceChatState()));await prepareCommand(value.selection||value.confirmation||value);return;}
      if(!chat?.plan)await summarize();showPane('plan');
    }
    async function consumeCommand(result,current,token,epoch){
      if(!commandsEnabled()||!uuidMatches(result?.recognitionId)){if(commandSession){await cancelCommand();return true;}return false;}
      const revision=commandRevision,confirmation=commandSession,plan=visiblePlan(),payload={recognitionId:result.recognitionId,...(plan?{planId:plan.id,revision:plan.revision}:{})};
      if(confirmation?.dto.phase==='plan-selecting'){confirmation.transitioning=true;confirmation.replacingPlan=true;}
      let raw;try{raw=await commandApi.voiceCommandConsume(payload);}finally{if(confirmation)confirmation.transitioning=false;}
      if(raw?.code==='VOICE_COMMAND_PLAN'){if(current===flow&&generation===epoch&&current.isCurrent(token)){current.cancel();continuousActive=false;draft.value='';enqueueAnnouncement(tr('还没有整理好的方案'));}return true;}
      const response=checked(raw);
      // Main consumes a confirmation and publishes null before replying. Accept that exact completion, not a newer recording or a user cancellation.
      const continuedAction=response?.kind==='app-action'&&confirmation?.dto.kind==='app-action'&&(response.confirmation||response).actionId===confirmation.dto.actionId;
      const cleared=confirmation&&!confirmation.cancelled&&current.getState().token===confirmation.clearedToken&&(['executed','action','app-action-result'].includes(response?.kind)||continuedAction||confirmation.replacingPlan&&response?.kind==='destination');
      if(current!==flow||generation!==epoch||(!current.isCurrent(token)&&!cleared)||(revision!==commandRevision&&!cleared)){if(response?.kind==='confirmation'||response?.kind==='confirmation-selected'||response?.kind==='destination')await commandApi.voiceCommandCancel?.({id:(response.confirmation||response.selection).id});if(current===flow&&generation===epoch&&current.isCurrent(token))current.cancel();return true;}
      if(response?.kind==='ignored'&&response.allowChat===true){if(commandSession){await cancelCommand();return true;}return false;}
      if(response?.kind==='app-action'){current.cancel();continuousActive=false;draft.value='';await prepareCommand(response.confirmation||response.selection||response);return true;}
      if(response?.kind==='app-action-result'){current.cancel();continuousActive=false;draft.value='';await cancelCommand({notify:false});await stopActivity();await appActionResult(response);return true;}
      commandUtterance=typeof result.text==='string'?result.text.slice(0,400):'';
      current.cancel();continuousActive=false;draft.value='';
      if(response?.kind==='destination'){setChat(checked(await api.voiceChatState()));await prepareCommand(response.selection);return true;}
      if(response?.kind==='confirmation'||response?.kind==='confirmation-selected'){await prepareCommand(response.confirmation);return true;}
      if(response?.kind==='executed'){await cancelCommand({notify:false});await stopActivity();commandReceipt(response.receipt,confirmation?.dto.target,confirmation?.dto.id);return true;}
      if(response?.kind==='action'){
        await cancelCommand();await stopActivity();
        if(response.action==='minimize')collapse(true);
        else if(response.action==='end')await end({confirmed:true});
        else if(response.action==='summarize')await summarize();
        else if(response.action==='pause'){if(wakeSession)await sleep({wakeId:wakeSession.id});current.pause();checked(await api.voiceChatPause());}
        else if(response.action==='cancel'&&wakeSession)await sleep({wakeId:wakeSession.id});
      }
      return true;
    }
    async function saveWakeSettings(patch){
      if(!wakeApi.voiceWakeSettings||wakeSettingsBusy)return;wakeSettingsBusy=true;const revision=++wakeRevision;setWakeState(wakeState||{});
      const oldWord=wakeState?.settings?.word,oldGreeting=wakeState?.settings?.greeting;
      const oldName=oldWord?.replace(/^你好/,'')||oldWord,newName=patch.word?.replace(/^你好/,'')||patch.word;
      if(patch.word&&oldName&&patch.word!==oldWord&&typeof oldGreeting==='string'&&oldGreeting.includes(oldName)&&!Object.hasOwn(patch,'greeting'))patch={...patch,greeting:oldGreeting.split(oldName).join(newName)};
      try{const value=checkedWakeState(await wakeApi.voiceWakeSettings({patch}));if(!disposed&&revision===wakeRevision){setWakeState(value);if(patch.word)notice(tr('唤醒词已改为“')+value.settings.word+tr('”，请直接试喊一次。'));}}
      finally{wakeSettingsBusy=false;if(!disposed)setWakeState(wakeState||{});}
    }
    const tracked=promise=>{audioTasks.add(promise);promise.then(()=>audioTasks.delete(promise),()=>audioTasks.delete(promise));return promise;};
    const cancelled=()=>Object.assign(new Error('声音操作已取消'),{code:'VOICE_MEDIA_CANCELLED'});
    async function acquireActivity(kind){
      if(!wakeApi.voiceWakeActivity)return null;
      let entry=activityKinds.get(kind);
      if(entry?.release){await entry.release;return acquireActivity(kind);}
      if(!entry){entry={id:uid(),kind,users:0,release:null};activities.set(entry.id,entry);activityKinds.set(kind,entry);entry.grant=Promise.resolve().then(()=>wakeApi.voiceWakeActivity({id:entry.id,kind,active:true})).then(checked);}
      entry.users++;const ticket={entry,released:false};
      try{await entry.grant;return ticket;}
      catch(error){await releaseActivity(ticket).catch(()=>{});throw error;}
    }
    function releaseActivity(ticket){
      if(!ticket)return Promise.resolve();const entry=ticket.entry;if(ticket.released)return entry.release||Promise.resolve();ticket.released=true;
      if(--entry.users>0)return Promise.resolve();
      entry.release=Promise.resolve().then(()=>wakeApi.voiceWakeActivity({id:entry.id,kind:entry.kind,active:false})).then(checked).then(()=>{activities.delete(entry.id);if(activityKinds.get(entry.kind)===entry)activityKinds.delete(entry.kind);},error=>{activityError=error;throw error;});entry.release.catch(()=>{});return entry.release;
    }
    async function drainAudio(){while(audioTasks.size)await Promise.allSettled([...audioTasks]);if(activityError)throw activityError;}
    function protectMedia(value){
      if(!wakeApi.voiceWakeActivity)return value;
      const start=value.startMicrophone.bind(value),cancel=value.cancelMicrophone.bind(value),stop=value.stopMicrophone.bind(value),play=value.play.bind(value),stopPlay=value.stopPlayback.bind(value);let microphone=null;const playing=new Set();
      function closeMic(){const job=microphone;microphone=null;if(job){job.cancelled=true;tracked(job.promise.catch(()=>{}).then(()=>releaseActivity(job.entry)));}}
      function closeMonitor(){if(microphone?.options?.monitorDuringPlayback&&!value.promoted?.()){cancel();closeMic();}}
      value.startMicrophone=options=>{
        if(microphone)return microphone.promise;
        const job={cancelled:false,entry:null,options};microphone=job;
        job.promise=tracked((async()=>{try{job.entry=await acquireActivity('microphone');if(job.cancelled||disposed)throw cancelled();await start(options);if(job.cancelled||disposed){if(!microphone||microphone===job)cancel();throw cancelled();}}
          catch(error){if(microphone===job)microphone=null;await releaseActivity(job.entry);throw error;}})());return job.promise;
      };
      value.cancelMicrophone=()=>{cancel();closeMic();};value.stopMicrophone=()=>{const result=stop();closeMic();return result;};
      value.play=options=>{const job={cancelled:false,entry:null};playing.add(job);return tracked((async()=>{try{job.entry=await acquireActivity('playback');if(job.cancelled||disposed)throw cancelled();return await play(options);}finally{closeMonitor();playing.delete(job);await releaseActivity(job.entry);}})());};
      value.stopPlayback=()=>{for(const job of playing)job.cancelled=true;stopPlay();closeMonitor();};
      if(typeof value.openStream==='function'){
        const open=value.openStream.bind(value);
        value.openStream=options=>{
          const job={cancelled:false,entry:null,stream:null};playing.add(job);let resolve,reject;const done=new Promise((a,b)=>{resolve=a;reject=b;});done.catch(()=>{});
          const ready=(async()=>{job.entry=await acquireActivity('playback');if(job.cancelled||disposed)throw cancelled();job.stream=open(options);job.stream.done.then(resolve,reject);await job.stream.ready;})();ready.catch(reject);
          tracked(done.finally(async()=>{closeMonitor();playing.delete(job);await releaseActivity(job.entry);})).catch(()=>{});
          return {ready,done,append:async bytes=>{await ready;if(job.cancelled)throw cancelled();return job.stream.append(bytes);},end:async()=>{await ready;return job.stream.end();},cancel:()=>{job.cancelled=true;job.stream?.cancel();ready.then(()=>reject(cancelled()),()=>reject(cancelled()));}};
        };
      }
      return value;
    }
    async function ackWake(stage,session=wakeSession){if(!session||wakeSession!==session||disposed)return false;const result=await wakeApi.voiceWakeAck?.({wakeId:session.id,stage});return result!==false&&!result?.error;}
    function wakeStage(stage){const session=wakeSession;if(!session||session.greeting||session.lastStage===stage)return;session.lastStage=stage;ackWake(stage,session).catch(()=>{});}
    function wakeChime(){
      const rate=16000,length=1920,bytes=new Uint8Array(44+length*2),view=new DataView(bytes.buffer),text=(at,s)=>{for(let i=0;i<s.length;i++)bytes[at+i]=s.charCodeAt(i);};
      text(0,'RIFF');view.setUint32(4,bytes.length-8,true);text(8,'WAVEfmt ');view.setUint32(16,16,true);view.setUint16(20,1,true);view.setUint16(22,1,true);view.setUint32(24,rate,true);view.setUint32(28,rate*2,true);view.setUint16(32,2,true);view.setUint16(34,16,true);text(36,'data');view.setUint32(40,length*2,true);
      for(let i=0;i<length;i++)view.setInt16(44+i*2,Math.round(Math.sin(2*Math.PI*660*i/rate)*Math.sin(Math.PI*i/length)*1800),true);return bytes;
    }
    async function wake(event){
      if(disposed||!uuidMatches(event?.wakeId)||wakeSession?.id===event.wakeId)return;
      if(wakeSession)await sleep({wakeId:wakeSession.id});
      const session={id:event.wakeId,greeting:true,heard:false,savedDraft:draft.value};wakeSession=session;const valid=()=>!disposed&&wakeSession===session;
      try{
        flow?.cancel();await stopActivity();if(!valid())return;await open({fromWake:true,floating:true});if(!valid()||!flow)return;
        if(!await ackWake('ready',session)||!valid()){if(valid())await sleep({wakeId:session.id});return;}
        if(event.settings)setWakeState({...wakeState,phase:'waking',settings:event.settings});collapse(false);
        const current=flow;
        if(current.getState().phase==='paused'){
          // An accepted wake starts a new voice round; pausing a chat does not disable standby.
          const pausedToken=current.getState().token;checked(await api.voiceChatResume());
          if(!valid()||current!==flow||current.getState().token!==pausedToken){if(valid())await sleep({wakeId:session.id});return;}
          current.resume();
        }
        const greeting=String(event.greeting??event.settings?.greeting??'你好，需要什么帮忙？').slice(0,200),token=current.beginSend(greeting||'你好');current.completeReply(token,{text:greeting});
        if(!prefs.muted&&prefs.volume!==0){
          const chime=wakeChime();try{await media.play({bytes:chime,mime:'audio/wav',volume:prefs.volume??1});}finally{chime.fill(0);}if(!valid())return;
          if(greeting.trim()){
            const audio=checked(await api.voiceAudioSynthesize({text:greeting,engine:'mac',voice:prefs.fallbackVoice||undefined,rate:prefs.rate||1,volume:1,requestId:uid()}));
            try{if(!valid())return;await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume??1});}finally{audio.bytes?.fill?.(0);}
          }
        }
        if(!valid())return;if(!await ackWake('greeting-ended',session)){await sleep({wakeId:session.id});return;}session.greeting=false;current.speakingEnded(token);continuousActive=true;await startListening({resume:true});
      }catch(error){if(valid()){const message=error?.message||tr('唤醒后未能开始聊天');showFailureCaption(message);await speakFailure(message);await sleep({wakeId:session.id});}}
    }
    async function sleep(event={}){
      const session=wakeSession;if(event.wakeId&&session?.id!==event.wakeId)return;const savedDraft=draft.value;clearAnnouncements();if(commandSession)await cancelCommand();wakeSession=null;const epoch=++generation;activeVoice++;continuousActive=false;flow?.cancel();draft.value=savedDraft;
      await stopActivity();await drainAudio();if(epoch===generation&&session?.savedDraft&&!draft.value.trim())draft.value=session.savedDraft;
      if(!disposed&&epoch===generation){collapse(true);if(wakeState)setWakeState(wakeState);}
      if(session&&wakeApi.voiceWakeAck)checked(await wakeApi.voiceWakeAck({wakeId:session.id,stage:'released'}));
    }
    function showPane(name){if(['settings','services'].includes(name)){action(openSettings)();return;}if(trainingPreview&&settingsOpen)action(()=>servicesView.stop())();if(commandSession&&name!=='plan')action(cancelCommand)();currentPane=name;for(const key of ['plan','documents','history'])panes[key].hidden=key!==name;for(const tab of tabs.children)tab.setAttribute('aria-selected',String(tab.dataset.pane===name));if(name==='documents')action(loadDocuments)();if(name==='history')action(loadHistory)();if(name==='services')action(()=>servicesView.refresh())();}
    function layoutBounds(element){
      // The panel is scaled during collapse. Target the final layout, not that in-flight transform.
      let left=0,top=0;
      for(let node=element;node;node=node.offsetParent){left+=node.offsetLeft;top+=node.offsetTop;if(node.offsetParent){left+=node.offsetParent.clientLeft;top+=node.offsetParent.clientTop;}}
      for(let node=element.parentElement;node;node=node.parentElement){left-=node.scrollLeft;top-=node.scrollTop;}
      return {left,top,width:element.offsetWidth,height:element.offsetHeight,bottom:top+element.offsetHeight};
    }
    function place(){
      if(!visible)return;let size,x,y;
      if(collapsed){size=112;x=miniPosition?.side==='left'?6:innerWidth-size-12;y=Math.max(80,Math.min(innerHeight-size-135,(miniPosition?.ratio??.65)*innerHeight));}
      else{const bounds=layoutBounds(space);size=Math.min(330,bounds.width,bounds.height+25);x=bounds.left+(bounds.width-size)/2;y=bounds.top+(bounds.height-size)/2;}
      if(drag?.moved){x=drag.left;y=drag.top;}
      const clip=layoutBounds(discussion);
      Object.assign(layer.style,{left:x+'px',top:y+'px',width:size+'px',height:size+'px',clipPath:collapsed?'none':`inset(${Math.max(0,clip.top-y)}px 0 ${Math.max(0,y+size-clip.bottom)}px 0)`});orb.set({visible:visible&&!floatingOnly,collapsed,hud:prefs.hud!==false,reducedMotion:!!prefs.reducedMotion});
    }
    function collapse(value){if(!visible)return;if(value&&commandSession&&!surfaceShown)action(cancelCommand)();collapsed=value;root.dataset.collapsed=String(value);panel.inert=value;backdrop.hidden=value;miniMenu.hidden=true;if(!value){unread=false;root.dataset.unread='false';}place();if(surfaceShown){surfaceApi.voiceSurfaceShow?.({mini:value});publishSurface(true);}}
    function uuidMatches(value){return typeof value==='string'&&/^[0-9a-f-]{36}$/.test(value);}
    function applyPreferences(value){
      prefs=value;publishSurface();continuousMode=value.continuous!==false;fastResponseMode=value.fastResponse!==false;continuousPause=value.silenceMs||1000;continuousInput.checked=continuousMode;fastResponseInput.checked=fastResponseMode;preferenceInputs.autoSend.disabled=continuousMode;preferenceInputs.interruptSpeech.disabled=false;
      for(const [key,input] of Object.entries(preferenceInputs)){if(input.type==='checkbox')input.checked=!!prefs[key];else input.value=String(prefs[key]??'');}
      shortcut.value=prefs.shortcutEnabled===false?'':prefs.shortcut||'Alt+Space';
      silence.value=String(continuousMode?continuousPause:prefs.silenceMs||1800);
      if(prefs.recognition==='online')recognition.value='online:'+prefs.asrServiceId;
      if(prefs.engine==='online')engine.value='online:'+prefs.ttsServiceId;
      bindUI(rateLabel,"textContent",()=>(tr("语速 · ")+Number(prefs.rate||1).toFixed(2).replace(/0$/,'')+'×'));bindUI(muteButton,"textContent",()=>(prefs.muted?tr("取消静音"):tr("静音")));
      const continuous=continuousMode||!!wakeSession,automatic=!!commandSession||continuous;flow?.setPreferences({autoSend:automatic||!!prefs.autoSend,sendDelayMs:automatic?0:2000,silenceMs:continuous?continuousPause:prefs.silenceMs||1800,muted:!!prefs.muted});media?.setVolume(prefs.muted?0:prefs.volume??1);
    }
    function updateDownload(){
      if(!audioStatus)return;const model=audioStatus.download||{},busy=['downloading','verifying'].includes(model.phase);
      bindUI(downloadLabel,"textContent",()=>(!audioStatus.whisperAvailable?tr("尚未安装本机识别引擎"):model.phase==='ready'?tr("准确识别模型已就绪"):busy?tr("正在准备模型 · ")+Math.round((model.bytes||0)/1024/1024)+' / '+Math.round((model.total||574041195)/1024/1024)+' MiB':messageUI(model.error)||tr("首次使用需下载约 574 MB 模型")));
      downloadProgress.style.width=(model.total?Math.min(100,(model.bytes||0)/model.total*100):0)+'%';
      downloadActions.replaceChildren();
      if(model.phase!=='ready'&&audioStatus.whisperAvailable){
        downloadActions.append(button(()=>(busy?tr("暂停下载"):model.bytes?tr("继续下载"):tr("下载模型")),async()=>{
          if(busy){checked(await api.voiceAudioDownloadCancel());return refreshAudioStatus();}
          if(!confirm(tr('下载约 574 MB 的本机语音模型到缓存盘？下载完成后可离线识别。')))return;
          notice("正在下载本机识别模型，可以继续使用 Mac 实时识别。");
          checked(await api.voiceAudioDownload({confirmed:true}));await refreshAudioStatus();
        },{disabled:busy&&!audioStatus.canCancelDownload,kind:'quiet'}));
      }
    }
    async function migrateLegacyPreferences(){
      if(!surfaceApi.voicePrefsMigrateLegacy)return;
      if(!legacyMigration)legacyMigration=(async()=>{
        const patch={},seen=new Map();
        try{for(const [key,field] of [['voice-continuous','continuous'],['voice-fast-response','fastResponse'],['voice-continuous-pause','silenceMs']]){
          const raw=localStorage.getItem(key);if(raw===null)continue;seen.set(key,raw);
          if(field==='silenceMs'){const value=Number(raw);if([1000,1800,3000,5000,10000].includes(value))patch[field]=value;}
          else if(raw==='true'||raw==='false')patch[field]=raw==='true';
        }}catch{}
        checked(await surfaceApi.voicePrefsMigrateLegacy(patch));
        // Remove only the old values that were just acknowledged by the main
        // process. A failed migration or a newer local write remains intact.
        try{for(const [key,value] of seen)if(localStorage.getItem(key)===value)localStorage.removeItem(key);}catch{}
      })();
      try{await legacyMigration;}catch(error){legacyMigration=null;throw error;}
    }
    async function refreshAudioStatus(){
      await migrateLegacyPreferences();
      const [state,configured]=await Promise.all([api.voiceAudioStatus(),api.voiceOnlineServices()]);audioStatus=checked(state);const services=checked(configured).services||[];
      for(const node of [recognition,engine])for(const option of [...node.options])if(option.value.startsWith('online:'))option.remove();
      for(const service of services.filter(v=>v.enabled&&v.configured)){
        const compatible=service.vendor==='openai-compatible',minimax=service.vendor==='minimax',asrOnly=['tencent','xfyun'].includes(service.vendor),name=(compatible?tr('OpenAI 兼容'):minimax?'MiniMax':service.vendor==='tencent'?tr('腾讯云'):service.vendor==='xfyun'?tr('讯飞'):service.vendor==='qwen'?tr('千问'):tr('豆包'))+(service.region==='ap-southeast-1'?tr(' · 国际'):'');
        if(!minimax&&(!compatible||service.asrModel))recognition.append(h('option',{value:'online:'+service.id,text:()=>(messageUI(name)+tr(" · 在线识别"))}));
        if(!asrOnly&&(!compatible||service.ttsModel))engine.append(h('option',{value:'online:'+service.id,text:()=>(messageUI(name)+tr(" · 在线朗读"))}));
      }
      applyPreferences(audioStatus.preferences);updateDownload();if(audioStatus.warning)notice(audioStatus.warning,true);return audioStatus;
    }
    async function refreshVoices(){
      const epoch=++activeVoice,selectedEngine=prefs.engine;
      const previous=voicesPending;let release;voicesPending=new Promise(resolve=>release=resolve);previewButton.disabled=true;
      try{await previous;if(disposed||epoch!==activeVoice)return;
      voiceSelect.replaceChildren(h('option',{value:'',text:()=>(tr("正在读取声音…"))}));voiceSelect.disabled=true;
      const [primary]=await Promise.allSettled([selectedEngine==='online'?api.voiceOnlineVoices({serviceId:prefs.ttsServiceId}):api.voiceAudioVoices({engine:selectedEngine})]);
      if(disposed||epoch!==activeVoice)return;
      const [fallback]=selectedEngine==='mac'?[primary]:await Promise.allSettled([api.voiceAudioVoices({engine:'mac'})]);
      if(disposed||epoch!==activeVoice)return;
      voiceChoices=primary.status==='fulfilled'&&!primary.value?.error?primary.value:[];
      fallbackChoices=fallback.status==='fulfilled'&&!fallback.value?.error?fallback.value:[];
      const populate=(node,choices,value,emptyLabel)=>{
        node.replaceChildren(h('option',{value:'',text:()=>messageUI(emptyLabel)}));
        for(const item of choices){const tags=[item.locale,item.gender&&item.gender!=='unknown'?({Female:'女声',Male:'男声',female:'女声',male:'男声'}[item.gender]||item.gender):''].filter(Boolean);node.append(h('option',{value:item.id,text:()=>((item.name||item.id)+(tags.length?' · '+tags.map(tag=>tr(tag)).join(' / '):''))}));}
        node.value=choices.some(item=>item.id===value)?value:'';
      };
      populate(voiceSelect,voiceChoices,prefs.voice,tr('自动选择中文声音'));populate(fallbackSelect,fallbackChoices,prefs.fallbackVoice,tr('自动选择 Mac 中文声音'));voiceSelect.disabled=false;
      if(primary.status==='rejected'||primary.value?.error)notice("当前声音列表暂时读不到，朗读失败时会尝试 Mac 备用声音。",true);
      }finally{release();if(epoch===activeVoice)previewButton.disabled=false;}
    }
    async function savePreferences(patch){
      const wasSpeaking=flowState.phase==='speaking',reload='engine'in patch||'ttsServiceId'in patch;
      if(settingsTest)await stopSettingsTest();
      if(commandSession&&(['recognition','asrServiceId','engine','ttsServiceId','voice','muted'].some(key=>key in patch)))await cancelCommand();
      if(wakeSession&&(['recognition','asrServiceId','engine','ttsServiceId','voice'].some(key=>key in patch)||patch.muted&&wakeSession.greeting))await sleep({wakeId:wakeSession.id});
      if(['recognition','asrServiceId','engine','ttsServiceId','voice'].some(key=>key in patch)){flow?.cancel();await stopActivity();}
      if(patch.muted&&trainingPreview)await servicesView.stop();
      try{applyPreferences(checked(await api.voiceAudioPreferences({patch})));}
      catch(error){applyPreferences(prefs);throw error;}
      if(patch.muted&&wasSpeaking){media.cancelMicrophone();media.stopPlayback();await Promise.allSettled([online.cancel(),api.voiceAudioCancel()]);}
      if(reload)await refreshVoices();
    }
    function setChat(value){
      // 19.1：主进程自动接了一段新的（旧段满了）——字幕切到新段并播报一句。
      if(value&&value.rolledFrom&&chat&&chat.id===value.rolledFrom&&!rolledAnnounced.has(value.id)){
        rolledAnnounced.add(value.id);
        const text=tr('这段聊满了，我开了新的一段，接着说就行。');
        enqueueAnnouncement(text,'rollover:'+value.id);
      }
      if(value&&!value.error){bindUI(contextNotice,'textContent',()=>typeof value.contextNotice==='string'?messageUI(value.contextNotice).slice(0,400):'');contextNotice.hidden=!contextNotice.textContent;}
      if(!value||value.error)return;if(commandSession&&(value.id!==chat?.id||value.cwd!==chat?.cwd||value.modelKey!==chat?.modelKey||['closed','paused'].includes(value.phase)||commandSession.dto.kind!=='app-action'&&!commandSession.transitioning&&(value.plan?.id!==commandSession.dto.planId||value.plan?.revision!==commandSession.dto.revision)))action(cancelCommand)();chat=value;bindUI(workspaceLabel,"textContent",()=>((value.cwd||'').split(/[\\/]/).filter(Boolean).at(-1)||tr("工作区")));workspaceLabel.title=value.cwd||'';
      if(value.searchCue&&value.searchCue!==lastSearchCue&&searchApi.voiceSearchCue){
        lastSearchCue=value.searchCue;const id=value.searchCue,epoch=generation;
        const valid=()=>!disposed&&visible&&!ending&&!prefs.muted&&generation===epoch&&chat?.searchCue===id&&flowState.phase==='thinking';
        (async()=>{try{
          if(valid()){
            const audio=checked(await api.voiceAudioSynthesize({text:'我查一下。',engine:'mac',voice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,fastResponse:true,requestId:uid()}));
            try{if(valid())await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume});}finally{audio.bytes?.fill?.(0);}
          }
        }catch{/* 搜索仍可继续，字幕会显示状态。 */}finally{try{await searchApi.voiceSearchCue({requestId:id});}catch{}}})();
      }
      const signature=JSON.stringify([value.models,value.modelKey]);if(signature!==modelSignature){modelSignature=signature;modelSelect.replaceChildren(...(value.models?.length?value.models.map(model=>h('option',{value:model.key,text:()=>(model.providerName+' · '+model.name)})):[h('option',{value:'',text:()=>(tr("先在协作中心添加聊天模型"))})]));modelSelect.value=value.modelKey||'';}
      const plan=value.plan,key=JSON.stringify([value.id,plan?.id??null,plan?.revision??null]);
      if(key!==shownRevision){shownRevision=key;planDirty=false;planEditor.hidden=!plan;planEmpty.hidden=!!plan;executionNotice.hidden=true;planTitle.value=plan?.title||'';for(const key of Object.keys(LABELS))planFields[key].value=plan?.sections?.[key]||'';}
      executionTarget.replaceChildren(h('strong',{text:()=>(tr("执行工作区"))}),h('div',{text:()=>(plan?.cwd||value.cwd||'')}),h('strong',{text:()=>(tr("权限：")+(tr(PERMISSIONS[value.permissionMode])||value.permissionMode||tr("每次询问")))}));
      executeButton.classList.toggle('voice-execute-highlight',!!value.highlightExecute);feedReply(value);renderState();
    }
    async function refreshQuota(){
      const epoch=++quotaEpoch,id=/^ext:([^/]+)\//.exec(chat?.modelKey||'')?.[1];usage.replaceChildren();if(!id)return;
      bindUI(usage,"textContent",()=>(tr("正在读取这家模型的额度…")));let result;
      try{result=await api.getProviderQuota(id);}catch{result={error:true};}
      if(epoch!==quotaEpoch||!visible)return;
      const fragments=[];
      if(result?.error)fragments.push(tr('额度暂时无法读取'));
      else if(result?.kind==='window')for(const item of result.windows||[]){if(Number.isFinite(item.usedPct)){const reset=Number.isFinite(item.resetsAt)&&item.resetsAt>0?' · '+new Date(item.resetsAt*1000).toLocaleString(document.documentElement.lang,{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})+tr(' 重置'):'';fragments.push(tr(item.label)+' · '+tr('已使用')+' '+item.usedPct+'%'+reset);}}
      else if(result?.kind==='balance')for(const item of result.balances?.length?result.balances:result.balance?[result.balance]:[]){if(Number.isFinite(item.amount))fragments.push((item.label||tr('余额'))+' '+item.amount+(item.currency?' '+item.currency:tr('（单位以控制台为准）')));}
      // 查不到额度时什么都不显示，免得底部堆满提示；查到了才显示额度和控制台入口。
      if(!fragments.length){usage.replaceChildren();return;}usage.textContent=fragments.join(' · ');
      if(typeof result?.consoleUrl==='string'&&/^https:\/\//.test(result.consoleUrl))usage.append(button(()=>(tr("去控制台查看")),()=>id==='chatgpt-plan'?api.chatgptAccount('usage'):api.openProviderLink(result.consoleUrl),{kind:'quiet'}));
    }
    async function open({fromWake=false,floating=false}={}){
      if(disposed||loading||ending)return;userEnded=false;floatingOnly=floating&&!!surfaceApi.voiceSurfaceShow;if(visible){root.hidden=floatingOnly;collapse(false);if(floatingOnly)await showSurface();return;}
      loading=true;const epoch=++generation;visible=true;root.hidden=floatingOnly;root.dataset.collapsed='false';collapsed=false;panel.inert=false;backdrop.hidden=false;notice('');place();
      const valid=()=>!disposed&&visible&&generation===epoch;
      try{
        await refreshAudioStatus();if(!valid())return;const current=checked(await api.voiceChatState());if(!valid())return;
        if(current.phase!=='closed')setChat(current);else{
          const histories=checked(await api.voiceChatHistory()),cwd=getWorkspace(),latest=histories.find(item=>item.cwd===cwd);
          if(!valid())return;const started=checked(await api.voiceChatStart(latest?{historyId:latest.id}:{cwd}));
          if(!valid()){await api.voiceChatEnd();return;}setChat(started);
        }
        resetFlow();if(wakeApi.voiceWakeState&&!fromWake){const state=checkedWakeState(await wakeApi.voiceWakeState());if(!valid())return;setWakeState(state);}
        // These read-only settings are independent of recording and conversation.
        if(!fromWake){refreshVoices().catch(()=>{if(valid())notice("当前声音列表暂时读不到，仍可继续聊天。",true);});refreshQuota().catch(()=>{if(valid())bindUI(usage,"textContent",()=>(tr("额度暂时无法读取")));});}
      }catch(error){if(valid())reportFailure('open',error,async()=>{visible=false;await open({floating:floatingOnly});});}finally{loading=false;renderState();place();if(floatingOnly)await showSurface();}
    }
    async function end({confirmed=false}={}){
      if(ending)return;
      if(!confirmed&&!confirm(tr('结束本次语音聊天？聊天记录和方案都会保留。')))return;
      userEnded=true;pendingAppControl=null;ending=true;clearAnnouncements();generation++;activeVoice++;if(commandSession)await cancelCommand();flow?.end();renderState();
      try{const waking=wakeSession;if(waking)await sleep({wakeId:waking.id});else await stopActivity();if(planDirty)await savePlan(false);checked(await api.voiceChatEnd());
        visible=false;root.hidden=true;await closeSettings();if(surfaceShown)await surfaceApi.voiceSurfaceHide?.();surfaceShown=false;lastErrorAction=null;orb.set({visible:false});miniMenu.hidden=true;chat=null;shownRevision='';
      }finally{ending=false;renderState();}
    }
    async function changeModel(){
      const key=modelSelect.value;if(!visible||!flow){await savePreferences({chatModelKey:key});return;}if(!flow||loading||changingModel||!key||key===chat?.modelKey)return;let epoch=generation;changingModel=true;flow.cancel();renderState();
      try{if(commandSession)await cancelCommand();if(wakeSession){epoch=generation+1;await sleep({wakeId:wakeSession.id});}await stopActivity();if(epoch!==generation||disposed||ending)return;const value=checked(await api.voiceChatModel({key}));if(epoch!==generation)return;setChat(value);await savePreferences({chatModelKey:key});await refreshQuota();}
      finally{changingModel=false;renderState();}
    }
    async function stopSettingsTest(){
      const job=settingsTest;if(!job)return;settingsTest=null;job.cancelled=true;clearTimeout(job.timer);
      media?.cancelMicrophone();media?.stopPlayback();
      await Promise.allSettled([online?.cancel(),api.voiceAudioCancel({requestId:job.requestId})]);
      await releaseActivity(job.ticket);await drainAudio();bindUI(recognitionTestButton,"textContent",()=>(tr("测试一下识别")));
    }
    async function testRecognition(override){
      if(settingsTest?.kind==='asr')return finishRecognitionTest(settingsTest);
      if(!settingsOpen||disposed)return;await stopSettingsTest();flow?.cancel();await stopActivity();
      const serviceId=typeof override?.serviceId==='string'?override.serviceId:null;
      const job={kind:'asr',requestId:uid(),mode:serviceId?'online':prefs.recognition,ticket:null,timer:null,started:false};settingsTest=job;
      const valid=()=>settingsTest===job&&settingsOpen&&!disposed&&!job.cancelled;
      bindUI(recognitionTestResult,"textContent",()=>(tr("正在准备麦克风…")));bindUI(recognitionTestButton,"textContent",()=>(tr("正在准备")));recognitionTestButton.disabled=true;
      try{
        const prepared=checked(await api.voiceAudioBeginListening());if(!valid())return;if(prepared?.ready!==true)throw Error('麦克风没有准备好，请再试一次。');
        const connection=job.mode==='online'?await online.startRecognition({serviceId:serviceId||prefs.asrServiceId,valid,onPartial:event=>{if(valid())recognitionTestResult.textContent=event.text;}}):null;
        if(!valid())return;await media.startMicrophone({record:job.mode!=='mac',...(connection?{onChunk:connection.onChunk}:{})});if(!valid()){media.cancelMicrophone();return;}
        if(job.mode==='mac'){job.ticket=await acquireActivity('microphone');if(!valid()){await releaseActivity(job.ticket);return;}checked(await api.voiceAudioRealtimeStart({requestId:job.requestId}));}
        if(!valid())return;job.started=true;bindUI(recognitionTestResult,"textContent",()=>(tr("请说一句话，4 秒后自动显示识别结果。")));bindUI(recognitionTestButton,"textContent",()=>(tr("说完了，查看测试结果")));recognitionTestButton.disabled=false;
        job.timer=setTimeout(()=>action(()=>finishRecognitionTest(job))(),4000);
      }catch(error){if(valid()){bindUI(recognitionTestResult,"textContent",()=>(messageUI(error?.message)||tr("识别测试没完成，请重试。")));reportFailure('asr',error);await stopSettingsTest();}}
      finally{if(!settingsTest||settingsTest===job)recognitionTestButton.disabled=false;}
    }
    async function finishRecognitionTest(job){
      if(settingsTest!==job||!job.started||job.finishing)return;job.finishing=true;clearTimeout(job.timer);recognitionTestButton.disabled=true;
      const recording=media.stopMicrophone();
      try{
        const result=job.mode==='mac'?checked(await api.voiceAudioRealtimeStop({cancel:false})):job.mode==='online'?await online.finishRecognition(recording):checked(await api.voiceAudioTranscribe({audio:recording.audio,requestId:job.requestId}));
        if(settingsTest===job&&settingsOpen)bindUI(recognitionTestResult,"textContent",()=>(result.text?tr("识别结果：")+String(result.text).slice(0,500):tr("没有听清，请再试一次。")));
      }catch(error){if(settingsTest===job){bindUI(recognitionTestResult,"textContent",()=>(messageUI(error?.message)||tr("识别测试没完成，请重试。")));reportFailure('asr',error);}}
      finally{recording.audio?.fill?.(0);if(settingsTest===job)await stopSettingsTest();else await releaseActivity(job.ticket);recognitionTestButton.disabled=false;}
    }
    async function previewVoice(override){
      if(settingsOpen&&!visible){
        if(prefs.muted||prefs.volume===0)return notice("请先取消静音并调高音量，再试听声音。");
        await stopSettingsTest();const job={kind:'tts',requestId:uid()};settingsTest=job;previewButton.disabled=true;
        try{if(override?.serviceId||prefs.engine==='online'){await online.speakSentence({text:tr('你好，我们可以直接开始聊天。'),serviceId:override?.serviceId||prefs.ttsServiceId,voice:override?.serviceId?override.voice:prefs.voice,volume:prefs.volume,fastResponse:fastResponseMode,valid:()=>settingsTest===job&&settingsOpen&&!disposed});return;}
          const audio=checked(await api.voiceAudioSynthesize({text:tr('你好，我们可以直接开始聊天。'),engine:prefs.engine,voice:prefs.voice,rate:prefs.rate,volume:1,fastResponse:fastResponseMode,requestId:job.requestId}));
          try{if(settingsTest===job&&settingsOpen&&!disposed)await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.muted?0:prefs.volume});}finally{audio.bytes?.fill?.(0);}
        }catch(error){if(settingsTest===job)reportFailure('tts',error);}
        finally{if(settingsTest===job)await stopSettingsTest();previewButton.disabled=false;}return;
      }
      if(!flow||loading||changingModel||ending||disposed)return;
      if(['listening','transcribing','thinking'].includes(flowState.phase))return notice("请先停止当前录音或回复，再试听声音。");
      const current=flow,epoch=generation;current.cancel();const stoppedToken=current.getState().token;
      await stopActivity({keepServices:true});if(disposed||ending||!visible||current!==flow||epoch!==generation||current.getState().token!==stoppedToken)return;
      const token=current.beginSend(tr('试听声音'));current.completeReply(token,{text:tr('你好。我们慢慢把想法聊清楚。')});await speak(tr('你好。我们慢慢把想法聊清楚。'),current,token,override?.serviceId?override:undefined);
    }
    function restoreTrainingCaption(job){
      if(job.flow===flow&&['idle','review','paused','closed','error'].includes(flowState.phase))caption.textContent=draft.value.trim()?draft.value:job.caption;
    }
    function cancelTrainingPreview(){
      const job=trainingPreview;if(!job)return;trainingPreview=null;job.cancelled=true;
      if(job.flow===flow&&job.flow.isCurrent(job.token))job.flow.cancel();media?.stopPlayback();restoreTrainingCaption(job);
      if(['正在获取平台提供的训练试听…','正在播放平台提供的训练试听。'].includes(noticeBox.textContent))notice("训练试听已停止。");
    }
    async function previewTrainingVoice({serviceId,id},serviceCurrent=()=>true){
      if(!flow||loading||changingModel||ending||disposed)return;
      if(prefs.muted)return notice("请先取消静音，再播放训练试听。");
      if(['listening','transcribing','thinking'].includes(flowState.phase))return notice("请先停止当前录音或回复，再播放训练试听。");
      // Playback labels must not replace a pending recognized or manually edited chat draft.
      const previousCaption=caption.textContent||tr('点一下光球，开始聊你的想法。');draftEdited=true;const current=flow,epoch=generation;current.cancel();const token=current.beginPreview(draft.value);if(token===false)return;
      const job={flow:current,token,cancelled:false,caption:previousCaption};trainingPreview=job;renderState();let audio;
      const valid=()=>trainingPreview===job&&!job.cancelled&&!disposed&&!ending&&visible&&current===flow&&epoch===generation&&current.isCurrent(token)&&settingsOpen&&serviceCurrent()&&!prefs.muted;
      try{
        await stopActivity({keepServices:true,keepTrainingPreview:job});if(!valid())return;
        notice("正在获取平台提供的训练试听…");audio=await api.voiceOnlineClonePreview({serviceId,id});if(!valid())return;checked(audio);
        if(!(audio?.bytes instanceof Uint8Array)||!audio.bytes.length||audio.bytes.length>8*1024*1024||!['audio/mpeg','audio/wav'].includes(audio.mime)||audio.engine!=='doubao'||audio.voice!==id)throw Error('平台暂未提供可播放的训练试听');
        current.beginReply(token);notice("正在播放平台提供的训练试听。");
        await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume,onStart:()=>{if(valid())wakeStage('speaking');}});
        if(valid()){current.speakingEnded(token);notice("训练试听播放完成。");}
      }catch(error){if(valid()&&error?.code!=='VOICE_MEDIA_CANCELLED'){current.setError(token,error?.message||tr('训练试听暂不可用'));notice(error?.message||tr('训练试听暂不可用'),true);}}
      finally{audio?.bytes?.fill?.(0);if(trainingPreview===job){trainingPreview=null;restoreTrainingCaption(job);}}
    }
    function renderState(){
      interruptedLabel.hidden=chat?.messages?.filter(m=>m.role==='assistant').at(-1)?.status!=='cancelled';
      const phase=flowState.phase||'idle',busy=loading||ending||changingModel||['thinking','transcribing'].includes(phase)||!!replyJob;
      const labels={idle:'待机',listening:commandSession?tr('在听你的回答'):tr('在听'),transcribing:'转写中',review:commandSession?.dto?.phase==='armed'?tr('待发送'):tr('已听清'),countdown:'即将发送',thinking:'在想',speaking:'在说',paused:'已暂停',closed:'已结束',error:'出错了'};
      const titles={idle:'把想法说出来',listening:'慢慢说，我在听',transcribing:'正在整理你说的话',review:'确认一下，再发出去',countdown:'再给你两秒想一想',thinking:'正在梳理你的想法',speaking:'换我说给你听',paused:'先歇一会儿',closed:'下次接着聊',error:'这一步没完成'};
      bindUI(status,"textContent",()=>(tr(labels[phase])||tr("待机")));bindUI(heading,"textContent",()=>tr(titles[phase]||titles.idle));bindUI(miniCaption,"textContent",()=>(prefs.muted&&phase==='idle'?tr("静音"):tr(labels[phase])||tr("待机")));
      if(flowState.error)notice(flowState.error,true);
      if(flowState.noiseWarning)bindUI(hint,"textContent",()=>(tr("周围有点吵，建议关闭自动发送，说完后先确认文字。")));
      else bindUI(hint,"textContent",()=>({listening:continuousMode?tr("说完即发 · 回答完继续听"):prefs.autoSend?tr("停顿后转写，发送前可取消"):tr("可以停顿，点一下光球才结束这一段"),thinking:tr("点光球取消这次回复"),transcribing:tr("点光球取消这次转写"),speaking:tr("点光球打断，换你来说"),paused:tr("右键小光球，选择继续"),countdown:tr("点取消或修改文字，就不会发送")}[phase]||tr("点击光球开始 · Esc 缩小，聊天继续")));
      bindUI(listenButton,"textContent",()=>(phase==='listening'?tr("说完了"):busy?tr("停止"):phase==='speaking'?tr("打断并说话"):tr("开始说话")));hit.setAttribute('aria-label',listenButton.textContent);
      sendButton.disabled=busy||phase==='listening'||phase==='paused'||!chat?.models?.length;
      summarizeButton.disabled=busy||!chat?.models?.length||!(chat?.messages||[]).some(message=>message.status==='complete');
      executeButton.disabled=busy||executing||!chat?.plan;modelSelect.disabled=loading||ending||changingModel;listenButton.disabled=loading||ending||changingModel;
      for(const input of [planTitle,...Object.values(planFields)])input.disabled=busy||!!savingPlan;
      countdown.hidden=phase!=='countdown';
      if(phase==='countdown'){countdown.replaceChildren(h('span',{text:()=>(tr("2 秒后发送，可随时反悔"))}),button(()=>(tr("取消")),()=>{continuousActive=false;flow.cancel();},{kind:'quiet'}));}
      if(trainingPreview?.flow===flow&&trainingPreview.token===flowState.token&&['thinking','speaking'].includes(phase))bindUI(caption,"textContent",()=>(phase==='thinking'?tr("正在获取平台提供的训练试听…"):tr("正在播放平台提供的训练试听。")));
      else if(['listening','transcribing','review','countdown'].includes(phase)){bindUI(caption,"textContent",()=>(flowState.text||(phase==='listening'?tr("正在听，可以直接说话。"):phase==='transcribing'?tr("正在把刚才的话转成文字…"):tr("请确认识别出的文字。"))));if(flowState.text&&!draftEdited&&document.activeElement!==draft)draft.value=flowState.text;}
      else if(phase==='thinking'){const message=chat?.messages?.filter(m=>m.role==='assistant').at(-1);bindUI(caption,"textContent",()=>(chat?.searchStatus||message?.text||tr("正在等待聊天模型回复…")));}
      else if(phase==='idle')bindUI(caption,"textContent",()=>(flowState.reply||draft.value.trim()||tr("点一下光球，开始聊你的想法。")));
      orb.set({phase,muted:!!prefs.muted,noiseWarning:!!flowState.noiseWarning,visible:visible&&!floatingOnly,collapsed,hud:prefs.hud!==false,reducedMotion:!!prefs.reducedMotion});publishSurface();
    }
    function resetFlow(){
      const continuous=continuousMode||!!wakeSession;flow?.end();flow=window.VoiceFlow.create({autoSend:continuous||!!prefs.autoSend,sendDelayMs:continuous?0:2000,silenceMs:continuous?continuousPause:prefs.silenceMs||1800,muted:!!prefs.muted,
        onChange:state=>{const previous=flowState.phase;flowState=state;if(previous==='speaking'&&state.phase!=='speaking')media?.stopPlayback();if(['thinking','transcribing'].includes(state.phase))wakeStage('thinking');renderState();scheduleAnnouncements();},
        onSilence:token=>finishListening(token),onAutoSend:(text,token)=>{if(flow.isCurrent(token)){draft.value=text;return sendDraft();}}});
      flowState=flow.getState();nativeText='';nativeRequestId='';listeningToken=0;finishingToken=0;renderState();
    }
    async function stopActivity({keepServices=false,keepContinuous=false,keepTrainingPreview=null,keepCapture=false}={}){
      const interruptCleanup=stopBarge({cancelRecognition:true});audioStopping++;if(settingsTest)await stopSettingsTest();if(trainingPreview!==keepTrainingPreview)cancelTrainingPreview();if(announcementJob)announcementJob.cancelled=true;try{
      if(!keepContinuous)continuousActive=false;replyJob?.queue.cancel();replyJob=null;
      const native=nativeActivity,nativeId=nativeRequestId;nativeActivity=null;
      nativeRequestId='';if(!keepCapture)media?.cancelMicrophone();media?.stopPlayback();orb.set({level:0,spectrum:0});
      const result=await Promise.allSettled([online?.cancel(),keepServices?Promise.resolve():servicesView?.stop(),api.voiceAudioCancel(nativeId?{requestId:nativeId}:undefined),chat?api.voiceChatCancel():Promise.resolve(),interruptCleanup]);
      if([...result.slice(0,3),result[4]].some(value=>value.status==='rejected'||value.value?.error||value.value?.code)){if(native)nativeActivity=native;throw Error('声音设备尚未释放，请稍后重试');}
      await releaseActivity(native);await drainAudio();
      }finally{audioStopping--;scheduleAnnouncements();}
    }
    // 19.1：唤醒/悬浮模式下，任何语音错误都先把原因念出来、字幕同句停留，
    // 然后才缩回小光球；朗读失败不阻塞（文字提示仍然可见）。
    async function speakFailure(message){
      if(prefs.muted||prefs.volume===0)return;
      try{
        const audio=checked(await api.voiceAudioSynthesize({text:message,engine:'mac',voice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,fastResponse:true,requestId:uid()}));
        try{await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume});}finally{audio.bytes?.fill?.(0);}
      }catch{/* 字幕与面板提示仍在 */}
    }
    function showFailureCaption(message){
      failureCaptionAt=Date.now();failureCaptionText=message;
      caption.dataset.speaking='false';bindUI(caption,'textContent',()=>messageUI(message));notice(message,true);publishSurface(true);
    }
    async function failAudio(message,token){
      flow?.setError(token,message);
      // A7（19.1 第 3 点）：唤醒和悬浮模式（快捷键叫出、面板只显示悬浮球）都要
      // 先念出错误原因再处理；唤醒模式念完缩回小光球。
      if(wakeSession){showFailureCaption(message);await speakFailure(message);await sleep({wakeId:wakeSession.id});}
      else if(floatingOnly||surfaceShown){showFailureCaption(message);await speakFailure(message);}
      else if(commandSession){await cancelCommand();showFailureCaption(message);}
      else{await stopActivity();}
    }
    async function startListening({resume=false,promoted=false}={}){
      if(!flow||loading||changingModel||starting)return;if(flowState.phase==='paused')return notice("语音已暂停，请从小光球菜单继续。");
      if(!resume)continuousActive=continuousMode||!!wakeSession;
      if(commandSession)continuousActive=false;
      // Questions always accept a hands-free answer. These are transient flow
      // preferences; the next ordinary recording restores the user's settings.
      const automatic=!!commandSession||continuousMode||!!wakeSession;
      flow.setPreferences({autoSend:automatic||!!prefs.autoSend,sendDelayMs:automatic?0:2000,silenceMs:prefs.silenceMs||1800});
      const current=flow,epoch=generation,token=current.startListening();if(token===false)return;starting=true;listeningToken=token;
      const valid=()=>!disposed&&visible&&current===flow&&epoch===generation&&current.isCurrent(token);
      try{
        await stopActivity({keepContinuous:true,keepCapture:promoted});if(!valid())return;await refreshAudioStatus();if(!valid())return;
        if(prefs.recognition==='whisper'&&(!audioStatus.whisperAvailable||audioStatus.download?.phase!=='ready')){
          current.cancel();
          const message=tr('准确识别需要本机引擎和模型。请先下载模型，或选择 Mac 实时识别。');
          if(wakeSession){showFailureCaption(message);await speakFailure(message);await sleep({wakeId:wakeSession.id});}
          else if(floatingOnly||surfaceShown){showFailureCaption(message);await speakFailure(message);}
          else if(commandSession)await cancelCommand();
          return notice(message,true);
        }
        const prepared=checked(await api.voiceAudioBeginListening());if(!valid())return;if(prepared?.ready!==true)throw Error('录音已取消，请重新点光球开始。');
        listenPeak=0;listenFrames=0;nativeText='';listenMode=prefs.recognition;bufferedMac=promoted&&listenMode==='mac';lastErrorAction=null;notice('');draftEdited=false;draft.value='';failureCaptionAt=0;failureCaptionText='';
        const connection=listenMode==='online'?await online.startRecognition({serviceId:prefs.asrServiceId,valid,onPartial:event=>{if(valid()&&flowState.phase==='listening')current.partial(token,event.text);}}):null;
        if(!valid())return;
        if(promoted){if(!media.promoted?.())throw Error('插话录音已结束，请再说一次。');media.attachCapture?.(connection?.onChunk);}
        else await media.startMicrophone({record:listenMode!=='mac',...(connection?{onChunk:connection.onChunk}:{})});
        if(!valid()){media.cancelMicrophone();return;}
        if(listenMode==='mac'&&!bufferedMac){const activity=await acquireActivity('microphone');if(!valid()){await releaseActivity(activity);return;}nativeActivity=activity;nativeRequestId=uid();checked(await api.voiceAudioRealtimeStart({requestId:nativeRequestId}));}
        if(!valid())return;if(wakeSession){wakeSession.heard=false;wakeSession.lastStage='listening';if(!await ackWake('listening')){await sleep({wakeId:wakeSession?.id});return;}}
      }catch(error){if(valid()){reportFailure('asr',error,()=>startListening());const message=error?.message||tr('麦克风暂不可用');if(wakeSession){showFailureCaption(message);await speakFailure(message);await sleep({wakeId:wakeSession.id});}else if(commandSession){await cancelCommand();showFailureCaption(message);}else{await stopActivity();current.setError(token,message);}}}
      finally{starting=false;}
    }
    async function finishListening(token){
      const current=flow,epoch=generation;if(!current?.isCurrent(token)||finishingToken===token)return;
      finishingToken=token;current.beginTranscribing(token);const recording=media.stopMicrophone(),native=nativeActivity;nativeActivity=null;
      let failure;
      try{
        let text,result;
        if(bufferedMac){if(!interruptApi.voiceInterruptTranscribe)throw Error('本机插话识别组件不可用，请重试。');result=checked(await interruptApi.voiceInterruptTranscribe({audio:recording.audio,requestId:uid()}));text=result.text;if(result.notice)notice(result.notice);}
        else if(listenMode==='mac'){const requestId=nativeRequestId;result=checked(await api.voiceAudioRealtimeStop({cancel:false}));text=result.text??nativeText;if(nativeRequestId===requestId)nativeRequestId='';}
        else if(listenMode==='online'){result=await online.finishRecognition(recording);text=result.text;if(result.notice)notice(result.notice);}
        else{result=checked(await api.voiceAudioTranscribe({audio:recording.audio,requestId:uid()}));text=result.text;}
        if(current!==flow||epoch!==generation||!current.isCurrent(token))return;
        const rms=listenFrames>=3?Math.max(recording.rms,listenPeak):recording.rms;
        if(rms>=.008&&await consumeCommand(result,current,token,epoch))return;
        if(current!==flow||epoch!==generation||!current.isCurrent(token))return;
        if(current.finishListening(token,{text,rms,durationMs:recording.durationMs})){draft.value=text;caption.textContent=text;}
        else{notice(continuousActive?tr('这段没有听清，继续听你说。'):tr('这段太短或声音太轻，没有发送。点光球可以重说。'));draft.value='';resumeConversation(current,token);}
      }catch(error){reportFailure('asr',error,()=>startListening());failure=error?.message||tr('这段话未能转写，请重试');}
      finally{bufferedMac=false;await releaseActivity(native);recording.audio?.fill(0);if(finishingToken===token)finishingToken=0;if(actionResumePending){actionResumePending=false;if(flow&&continuousActive)resumeConversation(flow,flow.getState().token);}orb.set({level:0,spectrum:0});scheduleAnnouncements();}
      // Release the detached native microphone ticket before returning wake detection to standby.
      if(failure&&current===flow&&epoch===generation&&current.isCurrent(token))await failAudio(failure,token);
    }
    async function orbClick(){
      if(!flow||loading||changingModel)return;
      if(collapsed){collapse(false);return;}orb.pulse();
      if(starting){if(commandSession)return cancelCommand();if(wakeSession)return sleep({wakeId:wakeSession.id});flow.cancel();await stopActivity();return;}
      if(flowState.phase==='listening')return finishListening(listeningToken);
      if(['thinking','transcribing','countdown'].includes(flowState.phase)){if(commandSession)return cancelCommand();if(wakeSession)return sleep({wakeId:wakeSession.id});flow.cancel();await stopActivity();return;}
      if(flowState.phase==='speaking')return interruptAndListen();
      if(flowState.phase==='paused'){checked(await api.voiceChatResume());flow.resume();}
      return startListening();
    }
    async function interruptAndListen({preserve=false}={}){
      if(interrupting||!flow)return;if(commandSession){await cancelCommand();return;}
      interrupting=true;
      try{
        if(wakeSession?.greeting)await sleep({wakeId:wakeSession.id});
        const current=flow,epoch=generation,chatId=chat?.id,messageId=chat?.messages?.filter(m=>m.role==='assistant').at(-1)?.id;
        const promoted=preserve&&media.promoteMonitor?.()===true;
        current.cancel();const token=current.getState().token;stopBarge();media.stopPlayback();
        // Save the interrupted marker in the owning chat. It cannot mark an old
        // reply or another conversation, and never comes from model text.
        const mark=messageId&&interruptApi.voiceChatInterrupt?interruptApi.voiceChatInterrupt({messageId}).then(checked).then(async value=>{const state=Array.isArray(value?.messages)?value:checked(await api.voiceChatState());if(chat?.id===chatId&&generation===epoch)setChat(state);}).catch(error=>reportFailure('chat',error)):Promise.resolve();
        await stopActivity({keepCapture:promoted});await mark;
        if(current===flow&&epoch===generation&&current.isCurrent(token)&&visible&&!disposed&&!ending&&!changingModel)return await startListening({promoted});
        if(promoted)media.cancelMicrophone();
      }finally{interrupting=false;}
    }
    const barge=window.VoiceBarge?.create({onAction:kind=>{
      if(!bargeJob||!bargeJob.valid()||prefs.interruptSpeech!==true)return;
      if(kind==='duck')media.setVolume(prefs.muted?0:prefs.volume*.5);
      else if(kind==='restore')media.setVolume(prefs.muted?0:prefs.volume);
      else if(kind==='interrupt')action(()=>interruptAndListen({preserve:true}))();
    }});
    function stopBarge({cancelRecognition=false}={}){
      const job=bargeJob;bargeJob=null;barge?.stop();
      if(job){job.cancelled=true;job.pending?.fill(0);job.pending=null;media?.setVolume(prefs.muted?0:prefs.volume);}
      const pending=job||cancelRecognition?Promise.resolve(interruptApi.voiceInterruptStop?.()):Promise.resolve();pending.catch(()=>{});return pending;
    }
    function pushInterrupt(job,chunk){
      if(bargeJob!==job||!job.ready||!job.valid()||job.pushing||!(chunk instanceof Uint8Array)||chunk.length>65536)return;
      const bytes=Uint8Array.from(chunk);job.pending=bytes;job.pushing=true;
      Promise.resolve(interruptApi.voiceInterruptPush?.({chunk:bytes})).catch(()=>{}).finally(()=>{bytes.fill(0);if(job.pending===bytes)job.pending=null;job.pushing=false;});
    }
    function warmBarge(valid){
      if(!barge||prefs.interruptSpeech!==true||!valid())return null;stopBarge();
      const job={valid,cancelled:false,ready:false,pushing:false,pending:null};bargeJob=job;
      const live=()=>bargeJob===job&&!job.cancelled&&valid();
      // Load local stop-word recognition during speech synthesis. No microphone
      // is opened until actual playback starts, and no audio leaves the device.
      Promise.resolve(interruptApi.voiceInterruptStart?.()).then(result=>{if(live()&&(result===true||result?.started===true||result?.ready===true))job.ready=true;}).catch(()=>{});
      return job;
    }
    async function startBarge(valid){
      const job=bargeJob?.valid===valid?bargeJob:warmBarge(valid);if(!job)return;
      const live=()=>bargeJob===job&&!job.cancelled&&valid();
      try{await media.startMicrophone({record:false,monitorDuringPlayback:true,tap:true,reserveMs:1500,onChunk:bytes=>pushInterrupt(job,bytes)});if(live())barge.start();}
      catch(error){if(live()){stopBarge();if(error?.code!=='VOICE_MEDIA_CANCELLED')notice("声音打断暂不可用，你仍可点击光球打断朗读。");}}
    }
    function resumeConversation(current,token){
      if(commandSession||announcementJob||announcements.length||!continuousActive||!(continuousMode||wakeSession)||draftEdited||draft.value.trim())return;
      setTimeout(()=>{if(!announcementJob&&!announcements.length&&continuousActive&&(continuousMode||wakeSession)&&visible&&!disposed&&current===flow&&current.isCurrent(token)&&flowState.phase==='idle'&&!draftEdited&&!draft.value.trim())action(()=>startListening({resume:true}))();},100);
    }
    function feedReply(value){
      const job=replyJob;if(!job||!job.valid())return;
      const message=(value.messages||[]).findLast(item=>item.role==='assistant'&&(job.messageId?item.id===job.messageId:!job.before.has(item.id)));
      if(!message||!['pending','complete'].includes(message.status))return;
      job.messageId=message.id;
      try{job.queue.push(message.text||'');}catch(error){action(()=>failAudio(tr('回复发生变化，已停止朗读。'),job.token))();}
    }
    async function sendDraft(){
      const text=draft.value.trim();if(!flow||loading||changingModel||!text||!chat?.models?.length||replyJob||commandSession)return;if(['thinking','transcribing','listening','paused'].includes(flowState.phase))return;
      const current=flow,epoch=generation,token=current.beginSend(text);if(token===false)return;lastErrorAction=null;notice('');failureCaptionAt=0;failureCaptionText='';
      let job;
      const valid=()=>current===flow&&epoch===generation&&current.isCurrent(token);
      try{
        if(planDirty)await savePlan(false);await stopActivity({keepContinuous:true});if(!valid())return;
        job={current,token,valid,before:new Set((chat.messages||[]).map(message=>message.id)),messageId:null};
        job.queue=window.VoiceReplyStream.create({isCurrent:valid,onSentence:async sentence=>{
          if(!valid()||prefs.muted)return;current.beginReply(token);await speak(sentence,current,token,undefined,true,job);
        }});replyJob=job;
        const result=checked(await api.voiceChatSend({text,requestId:uid()}));if(!valid())return;
        setChat(result);if(draft.value.trim()===text)draft.value='';const reply=result.messages.filter(message=>message.role==='assistant'&&message.status==='complete'&&!job.before.has(message.id)).at(-1)?.text||'';
        if(collapsed){unread=true;root.dataset.unread='true';}
        await job.queue.finish(reply);if(!valid())return;
        current.completeReply(token,{text:reply});if(flowState.phase==='speaking')current.speakingEnded(token);
        media.cancelMicrophone();resumeConversation(current,token);
      }catch(error){if(valid()){reportFailure('chat',error,async()=>{draft.value=text;await sendDraft();});await failAudio(error?.message||tr('聊天模型没有回复，请重试'),token);}}
      finally{if(replyJob===job){replyJob=null;renderState();scheduleAnnouncements();}}
    }
    async function speak(text,current,token,override,streaming=false,context={}){
      const epoch=generation,valid=()=>current===flow&&epoch===generation&&current.isCurrent(token)&&flowState.phase==='speaking'&&!prefs.muted;
      try{
        if(!fastResponseMode)await voicesPending;if(!valid())return;warmBarge(valid);
        const prepared=checked(await api.voiceAudioPrepare({text}));if(!valid())return;
        const sentences=(prepared.sentences||[]).flatMap(speechFragments);if(!sentences.length){if(!streaming)current.speakingEnded(token);return;}
        const parts=sentences.map(sentence=>h('span',{text:()=>(sentence+' ')}));caption.replaceChildren(...parts);caption.dataset.speaking='true';
        let forceLocal=context.forceLocal===true;
        for(let index=0;index<sentences.length;index++){
          if(!valid())return;
          const onStart=()=>{
            if(!valid()){media.stopPlayback();return;}for(const part of parts)part.classList.remove('voice-current-sentence');parts[index].classList.add('voice-current-sentence');parts[index].scrollIntoView({block:'nearest'});publishSurface(true);
            wakeStage('speaking');
            startBarge(valid);
          };
          if((prefs.engine==='online'||override)&&!forceLocal){let result;onlinePlayback=true;try{result=await online.speakSentence({text:sentences[index],serviceId:override?.serviceId||prefs.ttsServiceId,voice:override?.serviceId?override.voice:prefs.voice||undefined,volume:prefs.volume,fastResponse:fastResponseMode,onStart,valid});}finally{onlinePlayback=false;}if(!valid())return;forceLocal=result.forceLocal===true;context.forceLocal=forceLocal;if(!result.retryCurrent)continue;}
          const audio=checked(await api.voiceAudioSynthesize({text:sentences[index],engine:forceLocal?'mac':prefs.engine,voice:forceLocal?prefs.fallbackVoice||undefined:prefs.voice||undefined,fallbackVoice:prefs.fallbackVoice||undefined,rate:prefs.rate,volume:1,fastResponse:fastResponseMode,requestId:uid()}));
          if(!valid()){audio.bytes?.fill?.(0);return;}if(audio.fallback){notice(audio.notice||tr('当前声音暂不可用，已改用 Mac 备用声音。'));if(fastResponseMode){forceLocal=true;context.forceLocal=true;}}
          try{await media.play({bytes:audio.bytes,mime:audio.mime,volume:prefs.volume,onStart});}finally{audio.bytes?.fill?.(0);}
        }
        if(valid()&&!streaming)current.speakingEnded(token);
      }catch(error){if(valid()){reportFailure('tts',error,async()=>{const again=flow,t=again.beginPreview();again.completeReply(t,{text});await speak(text,again,t);});if(!streaming)current.speakingEnded(token);}}
      finally{if(bargeJob?.valid===valid)stopBarge();if(current===flow&&epoch===generation&&current.isCurrent(token)){caption.dataset.speaking='false';orb.set({level:0,spectrum:0});}}
    }
    async function summarize(){
      if(!flow||!chat?.models?.length||summarizeButton.disabled)return;const current=flow,epoch=generation,token=current.beginSend(tr('整理方案'));if(token===false)return;showPane('plan');
      try{if(planDirty)await savePlan(false);await stopActivity();if(current!==flow||epoch!==generation||!current.isCurrent(token))return;
        const value=checked(await api.voiceChatSummarize({requestId:uid()}));if(current!==flow||epoch!==generation||!current.isCurrent(token))return;setChat(value);current.completeReply(token,{text:'方案已整理好。你可以修改卡片，确认后再让 Claude 去执行。'});if(!prefs.muted)await speak(current.getState().reply,current,token);}
      catch(error){if(current===flow&&epoch===generation&&current.isCurrent(token)){reportFailure('summarize',error,summarize);await failAudio(error?.message||tr('方案整理失败，请重试'),token);}}
    }
    async function savePlan(explicit=false){
      if(!chat?.plan)return;if(savingPlan)return savingPlan;
      const id=chat.id,epoch=generation,exported=explicit&&exportPlan.checked;
      const payload={title:planTitle.value,sections:Object.fromEntries(Object.entries(planFields).map(([key,input])=>[key,input.value])),revision:chat.plan.revision,exportToProject:explicit&&exportPlan.checked};
      for(const input of [planTitle,...Object.values(planFields)])input.disabled=true;
      savingPlan=api.voiceChatSavePlan(payload).then(checked).then(value=>{if(chat?.id===id&&epoch===generation){planDirty=false;setChat(value);if(explicit)notice(exported?tr('方案已保存，并存入项目 docs/plans。'):tr('方案已保存在应用中。'));}return value;}).finally(()=>{savingPlan=null;renderState();});return savingPlan;
    }
    async function executePlan(){
      if(commandApi.voiceCommandPrepare)return requestHandoff();
      if(!chat?.plan||executeButton.disabled||executing||ending)return;const epoch=generation,id=chat.id,planId=chat.plan.id,target=destination.value;
      executing=true;renderState();
      try{
        if(planDirty)await savePlan(false);if(epoch!==generation||chat?.id!==id||chat.plan?.id!==planId||ending)return;
        const receipt=checked(await api.voiceChatExecutePlan({planId,revision:chat.plan.revision,destination:target}));
        if(epoch!==generation||chat?.id!==id||ending)return;
        executionNotice.hidden=false;bindUI(executionNotice,"textContent",()=>(receipt.status==='started'?tr("已交给 Claude，侧边栏可找到这份方案。"):messageUI(receipt.notice)||tr("启动结果需要确认，请检查对应对话，不会自动重试。")));
        if(receipt.status==='started')collapse(true);
      }finally{executing=false;renderState();}
    }
    async function openHistory(id){
      if(loading||ending)return;if(commandSession)await cancelCommand();if(wakeSession)await sleep({wakeId:wakeSession.id});loading=true;const epoch=++generation;flow?.end();renderState();
      try{await stopActivity();if(planDirty)await savePlan(false);if(epoch!==generation)return;checked(await api.voiceChatEnd());if(epoch!==generation)return;shownRevision='';
        const started=checked(await api.voiceChatStart(id?{historyId:id}:{cwd:getWorkspace()}));if(epoch!==generation){await api.voiceChatEnd();return;}
        setChat(started);resetFlow();draft.value='';showPane('plan');await refreshQuota();
      }finally{loading=false;renderState();}
    }
    async function loadDocuments(){
      const current=chat?.id;if(!current||documentsBusy)return;const result=checked(await api.voiceChatDocuments());if(chat?.id!==current)return;
      documentList.replaceChildren();const selected=new Set(chat.selectedPaths||[]);
      for(const file of result.items){const input=h('input',{type:'checkbox',checked:selected.has(file)});input.onchange=action(async()=>{
        if(documentsBusy||chat?.id!==current)return;documentsBusy=true;for(const node of documentList.querySelectorAll('input'))node.disabled=true;
        const next=new Set(chat.selectedPaths||[]);if(input.checked)next.add(file);else next.delete(file);
        try{const value=checked(await api.voiceChatContext({selectedPaths:[...next]}));if(chat?.id===current)setChat(value);}catch(error){input.checked=!input.checked;throw error;}
        finally{documentsBusy=false;for(const node of documentList.querySelectorAll('input'))node.disabled=false;}
      });documentList.append(h('label',{class:'voice-document'},input,h('span',{text:()=>(file)})));}
      if(!result.items.length)documentList.append(h('p',{class:'voice-help',text:()=>(tr("这个工作区没有可选择的安全文件。"))}));
      if(result.truncated)documentList.append(h('p',{class:'voice-help',text:()=>(tr("只显示前 500 个安全条目。"))}));
    }
    async function loadHistory(){
      const items=checked(await api.voiceChatHistory());historyList.replaceChildren();
      for(const item of items)historyList.append(h('button',{class:'voice-list-item',type:'button',onclick:()=>openHistory(item.id)},h('span',{text:()=>(item.title)}),h('small',{text:()=>(item.cwd)}),h('small',{text:()=>(new Date(item.updatedAt).toLocaleString(document.documentElement.lang||'zh-CN'))})));
      if(!items.length)historyList.append(h('div',{class:'voice-empty',text:()=>(tr("还没有语音聊天记录。"))}));
    }
    media=window.VoiceMedia.create({onLevel:level=>{
      if(!visible||!flow)return;
      if((level.source==='playback'&&flowState.phase==='speaking')||(level.source==='microphone'&&flowState.phase==='listening')){surfaceLevel={level:level.rms,spectrum:level.spectrum,bins:Array.from(level.magnitudes||level.bins||[])};publishSurface();}
      if(level.source==='playback'){if(flowState.phase==='speaking')orb.set({level:level.rms,spectrum:level.spectrum,bins:Array.from(level.magnitudes||level.bins||[])});return;}
      if(flowState.phase==='listening'){
        if(level.rms>=.008){listenPeak=Math.max(listenPeak,level.rms);listenFrames++;}
        if(commandSession&&!commandSession.answerStarted&&listenFrames>=3&&listenPeak>=.012&&commandApi.voiceCommandAnswerStart){const job=commandSession;job.answerStarted=true;Promise.resolve(commandApi.voiceCommandAnswerStart({id:job.dto.id})).then(value=>{const state=value?.state||value;if(commandSession===job&&state?.kind===job.dto.kind&&state?.id===job.dto.id){job.dto=state;renderCommand();}}).catch(()=>{});}
        if(wakeSession&&!wakeSession.greeting&&!wakeSession.heard&&wakeSession.lastStage==='listening'&&listenFrames>=3&&listenPeak>=.012){wakeSession.heard=true;wakeStage('speech');}
        orb.set({level:level.rms,spectrum:level.spectrum,bins:Array.from(level.magnitudes||level.bins||[])});flow.observeLevel(listeningToken,{rms:level.rms});
      }else if(flowState.phase==='speaking'&&prefs.interruptSpeech===true&&bargeJob?.valid())barge?.observe({rms:level.rms,speech:level.speech,t:performance.now()});

    },onError:error=>{
      if(error?.source==='playback'&&onlinePlayback)return; // The online client decides whether any part has played before falling back.
      if(error?.source==='monitor'){if(flowState.phase==='speaking')notice("无法检测声音打断，你仍可点击光球打断朗读。");return;}
      if(flow&&['listening','transcribing','speaking'].includes(flowState.phase))action(()=>failAudio(error?.message||tr('声音设备暂不可用'),flowState.token))();
    }});
    media=protectMedia(media);online=window.VoiceOnlineClient.create({api,media,onNotice:text=>notice(text)});
    servicesView=window.VoiceServices.create({api,container:panes.services,onNotice:notice,beforeAction:async()=>{flow?.cancel();await stopActivity({keepServices:true});await voicesPending;},onChanged:async()=>{await refreshAudioStatus();await refreshVoices();},onAsrTest:testRecognition,onPreview:previewVoice,onTrainingPreview:previewTrainingVoice,onTrainingPreviewCancel:cancelTrainingPreview});
    if(interruptApi.onVoiceInterruptEvent)listeners.push(interruptApi.onVoiceInterruptEvent(event=>{if(event?.kind==='keyword'&&bargeJob?.valid()&&prefs.interruptSpeech===true)barge?.interrupt({word:event.word});}));
    if(surfaceApi.onVoiceSurfaceAction)listeners.push(surfaceApi.onVoiceSurfaceAction(action(surfaceAction)));
    listeners.push(api.onVoiceChatState(value=>{if(visible&&(chat?.id===value.id||(value.rolledFrom&&chat?.id===value.rolledFrom)))setChat(value);}));
    listeners.push(api.onVoiceAudioEvent(event=>{
      if(['services-changed','preferences-changed'].includes(event.kind)){
        if(!visible&&!settingsOpen)return;action(async()=>{if(trainingPreview)await servicesView.stop();if(['listening','transcribing','speaking'].includes(flowState.phase)){flow.cancel();media.cancelMicrophone();media.stopPlayback();await online.cancel();}await refreshAudioStatus();await refreshVoices();})();return;
      }
      if(event.kind==='external-stop'){if(settingsTest)action(stopSettingsTest)();if(commandSession)action(cancelCommand)();flow?.cancel();nativeRequestId='';media.cancelMicrophone();media.stopPlayback();online.cancel().catch(()=>{});servicesView.stop().catch(()=>{});return;}
      if(event.kind==='download'){
        if(audioStatus){audioStatus={...audioStatus,download:event.state,canCancelDownload:event.canCancelDownload};updateDownload();}return;
      }
      if(event.kind==='realtime'&&settingsTest?.kind==='asr'&&event.requestId===settingsTest.requestId){
        if(['partial','final'].includes(event.type))recognitionTestResult.textContent=String(event.text||'').slice(0,500);
        else if(event.type==='error')action(async()=>{bindUI(recognitionTestResult,"textContent",()=>(messageUI(event.error)||tr("识别测试没完成，请重试。")));reportFailure('asr',{code:'VOICE_ASR_FAILED',message:recognitionTestResult.textContent});await stopSettingsTest();})();
        return;
      }
      if(event.kind!=='realtime'||!nativeRequestId||event.requestId!==nativeRequestId)return;
      if(['partial','final'].includes(event.type)&&typeof event.text==='string'){
        nativeText=event.text;if(flowState.phase==='listening')flow.partial(listeningToken,event.text);
      }else if(event.type==='error')action(()=>{const message=event.error||tr('Mac 实时识别暂不可用');reportFailure('asr',{code:'VOICE_ASR_FAILED',message},()=>startListening());return failAudio(message,listeningToken);})();
    }));
    function menu(x,y){
      miniMenu.replaceChildren(button(()=>(flowState.phase==='paused'&&!wakeSession?tr("继续"):tr("暂停")),async()=>{
        miniMenu.hidden=true;if(flowState.phase==='paused'&&!wakeSession){checked(await api.voiceChatResume());flow.resume();}
        else{
          if(commandSession)await cancelCommand();const current=flow;current.pause();
          const stopped=wakeSession?sleep({wakeId:wakeSession.id}):stopActivity(),token=current.getState().token;await stopped;
          if(current===flow&&current.getState().token===token&&current.getState().phase==='paused')checked(await api.voiceChatPause());
        }
      }),button(()=>(tr("语音设置")),openSettings),button(()=>(prefs.muted?tr("取消静音"):tr("静音")),async()=>{miniMenu.hidden=true;await savePreferences({muted:!prefs.muted});}),button(()=>(tr("结束语音聊天")),end,{kind:'danger'}));
      miniMenu.hidden=false;Object.assign(miniMenu.style,{left:Math.max(8,Math.min(innerWidth-182,x))+'px',top:Math.max(35,Math.min(innerHeight-150,y))+'px'});
    }
    hit.onclick=action(event=>{if(event.detail===0)return collapsed?collapse(false):orbClick();});
    hit.onpointerdown=event=>{
      if(event.button!==0)return;hit.setPointerCapture(event.pointerId);
      const bounds=layer.getBoundingClientRect();drag={startX:event.clientX,startY:event.clientY,left:bounds.left,top:bounds.top,originalLeft:bounds.left,originalTop:bounds.top,moved:false,long:false};
      if(collapsed)holdTimer=setTimeout(()=>{if(drag&&!drag.moved){drag.long=true;menu(event.clientX,event.clientY);}},600);
    };
    hit.onpointermove=event=>{
      if(!drag||!collapsed)return;const dx=event.clientX-drag.startX,dy=event.clientY-drag.startY;
      if(Math.hypot(dx,dy)>5){clearTimeout(holdTimer);drag.moved=true;root.dataset.dragging='true';drag.left=Math.max(0,Math.min(innerWidth-112,drag.originalLeft+dx));drag.top=Math.max(70,Math.min(innerHeight-200,drag.originalTop+dy));place();}
    };
    hit.onpointerup=action(async()=>{
      clearTimeout(holdTimer);if(!drag)return;const finished=drag;drag=null;root.dataset.dragging='false';
      if(finished.moved){miniPosition={side:finished.left+56<innerWidth/2?'left':'right',ratio:finished.top/innerHeight};try{localStorage.setItem('voice-orb-position',JSON.stringify(miniPosition));}catch{}place();}
      else if(!finished.long){if(collapsed)collapse(false);else await orbClick();}
    });
    hit.onpointercancel=()=>{clearTimeout(holdTimer);drag=null;root.dataset.dragging='false';place();};
    hit.oncontextmenu=event=>{event.preventDefault();menu(event.clientX,event.clientY);};
    const escape=event=>{if(visible&&event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();collapse(true);}};
    document.addEventListener('keydown',escape,true);listeners.push(()=>document.removeEventListener('keydown',escape,true));
    const background=()=>{if(document.hidden&&commandSession&&!surfaceShown)action(cancelCommand)();};document.addEventListener('visibilitychange',background);listeners.push(()=>document.removeEventListener('visibilitychange',background));
    const languageChanged=()=>{if(visible)renderState();publishSurface(true);};window.addEventListener('ui-language-changed',languageChanged);listeners.push(()=>window.removeEventListener('ui-language-changed',languageChanged));
    const resize=()=>place();window.addEventListener('resize',resize);listeners.push(()=>window.removeEventListener('resize',resize));
    const observer=new ResizeObserver(place);observer.observe(space);listeners.push(()=>observer.disconnect());
    discussion.addEventListener('scroll',place,{passive:true});
    const outside=event=>{if(!miniMenu.contains(event.target)&&!hit.contains(event.target))miniMenu.hidden=true;};document.addEventListener('pointerdown',outside);listeners.push(()=>document.removeEventListener('pointerdown',outside));
    let swipeStart=null;panel.addEventListener('touchstart',event=>{swipeStart=event.touches[0]?.clientY;},{passive:true});panel.addEventListener('touchend',event=>{if(swipeStart!==null&&event.changedTouches[0]?.clientY-swipeStart>110&&panel.scrollTop===0&&event.target===header)collapse(true);swipeStart=null;},{passive:true});
    try{const stored=JSON.parse(localStorage.getItem('voice-orb-position'));if(['left','right'].includes(stored?.side)&&Number.isFinite(stored.ratio)&&stored.ratio>=0&&stored.ratio<=1)miniPosition=stored;}catch{}
    const dispose=()=>{if(disposed)return;clearTimeout(surfaceTimer);clearAnnouncements();if(commandSession)cancelCommand().catch(()=>{});disposed=true;generation++;clearTimeout(holdTimer);continuousActive=false;replyJob?.queue.cancel();replyJob=null;flow?.end();stopActivity().catch(()=>{});wakeSession=null;for(const off of listeners)off?.();online.dispose().catch(()=>{});servicesView.dispose();orb.dispose();media.dispose();settingsDialog.remove();root.remove();};
    window.addEventListener('beforeunload',dispose,{once:true});listeners.push(()=>window.removeEventListener('beforeunload',dispose));
    return {open,openSettings,control,proactiveAnnouncement,appActionResult,surfaceAction,collapse,wake,sleep,setWakeState,setCommandState,executionResult,dispose};
  }
  window.VoicePanel={create};
})();
