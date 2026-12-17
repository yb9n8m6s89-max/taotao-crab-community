(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const NAMES={qwen:'千问语音',doubao:'豆包语音','openai-compatible':'OpenAI 兼容语音',minimax:'MiniMax 语音',tencent:'腾讯云识别',xfyun:'讯飞听写'},STATUS={deploying:'训练中',ready:'可以使用',failed:'训练失败',unknown:'结果待确认'};
  const checked=value=>{if(value?.error)throw Error(value.error);return value;};
  function create({api,container,onNotice=()=>{},beforeAction=async()=>{},onChanged=async()=>{},onAsrTest=async()=>{},onPreview=async()=>{},onTrainingPreview=async()=>{},onTrainingPreviewCancel=()=>{}}){
    let services=[],baseRevision="",active=null,busy=false,disposed=false,epoch=0,sampleVersion=0,sample=null,recorder=null,recordTimer=null,clockTimer=null,recording=false;
    const root=document.createElement('div');root.className='voice-services';container.append(root);
    const action=fn=>async()=>{try{await fn();}catch(error){if(!disposed)onNotice(error?.message||tr('在线语音操作未完成'),true);}};
    const el=(tag,attrs={},...children)=>{const n=document.createElement(tag);for(const[k,v]of Object.entries(attrs)){if(k==='text')bindUI(n,'textContent',v);else if(typeof v==='function'&&['title','placeholder','aria-label','alt'].includes(k))bindUI(n,'@'+k,v);else if(k==='class')n.className=v;else if(k.startsWith('on'))n[k]=action(v);else if(k in n)n[k]=v;else n.setAttribute(k,v);}for(const child of children.filter(v=>v!=null)){if(typeof child==='function'){const value=readUI(child);if(value instanceof Node)n.append(value);else if(value!==null&&value!==false){const text=document.createTextNode('');bindUI(text,'nodeValue',child);n.append(text);}}else n.append(child);}return n;};
    const button=(text,fn,extra={})=>el('button',{type:'button',class:'voice-button',text:()=>tr(text),onclick:fn,...extra});
    const field=(label,node,hint)=>el('label',{class:'voice-setting'},el('span',{text:()=>messageUI(label)}),node,hint?el('small',{text:()=>tr(hint)}):null);
    const input=(label,type='text',value='')=>el('input',{class:'voice-field',type,value,maxLength:type==='password'?4096:128,autocomplete:'off',spellcheck:false,'aria-label':()=>messageUI(label)});
    const select=(label,choices,value)=>{const n=el('select',{class:'voice-select','aria-label':()=>messageUI(label)});n.append(...choices.map(([value,text])=>el('option',{value,text:()=>tr(text)})));n.value=value;return n;};
    const hint=text=>el('p',{class:'voice-help',text:()=>tr(text)});
    function clearSample(){sampleVersion++;clearTimeout(recordTimer);clearInterval(clockTimer);recordTimer=clockTimer=null;recording=false;recorder?.dispose();recorder=null;sample?.fill(0);sample=null;}
    function leave(){epoch++;onTrainingPreviewCancel();clearSample();for(const node of root.querySelectorAll('input[type=password]'))node.value='';}
    const label=service=>tr(NAMES[service.vendor])+(service.vendor==='qwen'?(service.region==='ap-southeast-1'?tr(' · 新加坡'):tr(' · 北京')):'');
    async function task(fn){if(busy||disposed)return;busy=true;const token=epoch,current=()=>!disposed&&token===epoch;root.setAttribute('aria-busy','true');const controls=[...root.querySelectorAll('input,select,button')].filter(node=>node.textContent!==tr('停止本次操作')).map(node=>[node,node.disabled]);for(const[node]of controls)node.disabled=true;try{return await fn(current);}finally{busy=false;root.removeAttribute('aria-busy');for(const[node,wasDisabled]of controls)if(node.isConnected)node.disabled=wasDisabled;}}
    async function refresh(){if(disposed||busy)return;const token=++epoch;const data=checked(await api.voiceOnlineServices());if(disposed||token!==epoch)return;services=data.services||[];baseRevision=data.baseRevision;renderList();}
    function renderList(){
      leave();active=null;root.replaceChildren(el('h3',{class:'voice-section-title',text:()=>(tr("更自然地听与说"))}),hint(()=>(tr("选择在线语音后，录音和朗读文字会发给所选平台，并消耗它的额度。待命唤醒始终只在本机处理。"))),el('div',{class:'voice-service-add'},button(()=>(tr("添加千问语音")),()=>edit('qwen')),button(()=>(tr("添加豆包语音")),()=>edit('doubao')),button(()=>(tr("添加 OpenAI 兼容语音")),()=>editCompatible()),button(()=>(tr("添加 MiniMax 朗读")),()=>editMiniMax()),button(()=>(tr("添加腾讯云识别")),()=>editTencent()),button(()=>(tr("添加讯飞听写")),()=>editXfyun())));
      if(!services.length)root.append(el('div',{class:'voice-service-empty'},el('strong',{text:()=>(tr("让声音更像你"))}),hint(()=>(tr("连接语音服务后，可使用实时识别、流式朗读，也可以复刻得到授权的声音。")))));
      for(const service of services){
        const badge=service.enabled&&service.configured?'已启用':service.configured?'已停用':'待配置';
        const compatible=service.vendor==='openai-compatible',minimax=service.vendor==='minimax',tencent=service.vendor==='tencent',xfyun=service.vendor==='xfyun',canAsr=!minimax&&(!compatible||!!service.asrModel),canTts=!tencent&&!xfyun&&(!compatible||!!service.ttsModel);
        const card=el('section',{class:'voice-service-card'},el('div',{class:'voice-service-title'},el('strong',{text:()=>(label(service))}),el('span',{class:'voice-service-badge',text:()=>tr(badge)})),hint(()=>(compatible?tr("接口地址 · ")+service.baseUrl:minimax?tr("接入地域 · ")+(service.region==='cn'?tr("中国大陆"):tr("国际")):tencent||xfyun?tr("单次录音最多 60 秒，超过后使用本机转写。"):service.vendor==='qwen'?tr("工作空间 · ")+service.workspaceId:tr("独立的豆包语音凭据，与方舟聊天密钥分开。"))));
        const actions=el('div',{class:'voice-service-actions'},button(()=>(tr("编辑")),()=>compatible?editCompatible(service):minimax?editMiniMax(service):tencent?editTencent(service):xfyun?editXfyun(service):edit(service.vendor,service)),
          button(()=>(tr("测试识别")),()=>onAsrTest({serviceId:service.id}),{disabled:!canAsr||!service.enabled||!service.configured}),
          button(()=>(tr("测试朗读")),()=>onPreview({serviceId:service.id,voice:service.ttsVoice||undefined}),{disabled:!canTts||!service.enabled||!service.configured}));
        if(!compatible&&!minimax&&!tencent&&!xfyun)actions.append(button(()=>(tr("管理音色")),()=>manage(service)),button(()=>(tr("复刻我的声音")),()=>cloneForm(service),{disabled:!service.enabled||!service.configured}),button(()=>(tr("用量与控制台")),()=>api.voiceOnlineConsole({serviceId:service.id,purpose:'usage'})));
        card.append(hint(()=>(tr("暂不支持查询语音余额或剩余额度，请到对应平台查看。"))),actions);root.append(card);
      }
    }
    function editXfyun(service){
      if(busy)return;leave();const existing=!!service,id=service?.id||crypto.randomUUID();
      const appId=input('AppID','password'),key=input('API Key','password'),secret=input('API Secret','password');
      root.replaceChildren(button(()=>(tr("返回服务列表")),()=>{if(!busy)renderList();}),el('h3',{class:'voice-section-title',text:()=>((existing?tr("编辑"):tr("添加"))+tr("讯飞听写"))}),
        field('AppID',appId,()=>(existing?tr("三项留空保留原凭据，修改时请同时填写。"):tr("使用讯飞听写服务的专用凭据。"))),field('API Key',key),field('API Secret',secret),
        button(()=>(tr("保存并启用")),()=>task(async current=>{
          const patch={id,vendor:'xfyun',enabled:true,auth:{mode:'xfyun-key'},asrModel:'iat',ttsModel:'',ttsVoice:''};
          if(appId.value&&key.value&&secret.value){patch.auth.appId=appId.value;patch.auth.apiKey=key.value;patch.auth.apiSecret=secret.value;}
          else if(!existing||appId.value||key.value||secret.value)throw Error('请同时填写 AppID、API Key 和 API Secret。');
          try{await beforeAction();if(!current())return;const items=services.map(v=>v.id===id?patch:{id:v.id});if(!existing)items.push(patch);
            const value=checked(await api.voiceOnlineSaveServices({services:items,expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;onNotice(value.warning||tr('语音服务已保存。'));await onChanged();if(current())renderList();
          }finally{appId.value=key.value=secret.value='';delete patch.auth.appId;delete patch.auth.apiKey;delete patch.auth.apiSecret;}
        }),{class:'voice-button accent wide'}));
    }
    function editTencent(service){
      if(busy)return;leave();const existing=!!service,id=service?.id||crypto.randomUUID();
      const secretId=input('SecretId','password'),secretKey=input('SecretKey','password');
      root.replaceChildren(button(()=>(tr("返回服务列表")),()=>{if(!busy)renderList();}),el('h3',{class:'voice-section-title',text:()=>((existing?tr("编辑"):tr("添加"))+tr("腾讯云识别"))}),
        field('SecretId',secretId,()=>(existing?tr("两项留空保留原凭据，修改时请同时填写。"):tr("建议使用权限受限的子账号。"))),field('SecretKey',secretKey),
        button(()=>(tr("保存并启用")),()=>task(async current=>{
          const patch={id,vendor:'tencent',enabled:true,auth:{mode:'tencent-secret'},asrModel:'16k_zh',ttsModel:'',ttsVoice:''};
          if(secretId.value&&secretKey.value){patch.auth.secretId=secretId.value;patch.auth.secretKey=secretKey.value;}
          else if(!existing||secretId.value||secretKey.value)throw Error('请同时填写 SecretId 和 SecretKey。');
          try{await beforeAction();if(!current())return;const items=services.map(v=>v.id===id?patch:{id:v.id});if(!existing)items.push(patch);
            const value=checked(await api.voiceOnlineSaveServices({services:items,expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;onNotice(value.warning||tr('语音服务已保存。'));await onChanged();if(current())renderList();
          }finally{secretId.value=secretKey.value='';delete patch.auth.secretId;delete patch.auth.secretKey;}
        }),{class:'voice-button accent wide'}));
    }
    function editMiniMax(service){
      if(busy)return;leave();const existing=!!service,id=service?.id||crypto.randomUUID();
      const region=select(tr('接入地域'),[['cn','中国大陆'],['intl','国际']],service?.region||'cn'),key=input('API Key','password');
      const tts=input("朗读模型",'text',service?.ttsModel||'speech-2.8-hd'),voice=input("朗读音色",'text',service?.ttsVoice||'male-qn-qingse');tts.maxLength=voice.maxLength=256;
      root.replaceChildren(button(()=>(tr("返回服务列表")),()=>{if(!busy)renderList();}),el('h3',{class:'voice-section-title',text:()=>((existing?tr("编辑"):tr("添加"))+tr("MiniMax 朗读"))}),
        field(()=>(tr("接入地域")),region,()=>(tr("切换地域需重新填写该地域密钥。"))),field('API Key',key,()=>(existing?tr("留空保留原密钥。"):tr("只用于 MiniMax 朗读。"))),field(()=>(tr("朗读模型")),tts),field(()=>(tr("朗读音色")),voice),
        button(()=>(tr("保存并启用")),()=>task(async current=>{
          const patch={id,vendor:'minimax',enabled:true,region:region.value,auth:{mode:'api-key'},asrModel:'',ttsModel:tts.value.trim(),ttsVoice:voice.value.trim()};if(key.value)patch.auth.apiKey=key.value;
          if(!patch.ttsModel||!patch.ttsVoice||!existing&&!key.value)throw Error('请填写模型、音色和密钥。');
          try{await beforeAction();if(!current())return;const items=services.map(v=>v.id===id?patch:{id:v.id});if(!existing)items.push(patch);
            const value=checked(await api.voiceOnlineSaveServices({services:items,expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;onNotice(value.warning||tr('语音服务已保存。'));await onChanged();if(current())renderList();
          }finally{key.value='';delete patch.auth.apiKey;}
        }),{class:'voice-button accent wide'}));
    }
    function editCompatible(service){
      if(busy)return;leave();const existing=!!service,id=service?.id||crypto.randomUUID();
      const base=input("接口地址",'text',service?.baseUrl||'https://api.openai.com/v1');base.maxLength=2048;
      const key=input('API Key','password'),asr=input("识别模型",'text',service?.asrModel||''),tts=input("朗读模型",'text',service?.ttsModel||''),voice=input("朗读音色",'text',service?.ttsVoice||'');
      for(const node of [asr,tts,voice])node.maxLength=256;
      root.replaceChildren(button(()=>(tr("返回服务列表")),()=>{if(!busy)renderList();}),el('h3',{class:'voice-section-title',text:()=>((existing?tr("编辑"):tr("添加"))+tr("OpenAI 兼容语音"))}),
        field(()=>(tr("接口地址")),base,()=>(tr("填写以 /v1 结尾的 HTTPS 地址；切换地址需重新填写密钥。"))),field('API Key',key,()=>(existing?tr("留空保留原密钥。"):tr("只用于这个语音服务。"))),
        field(()=>(tr("识别模型")),asr,()=>(tr("只使用朗读时可以留空。"))),field(()=>(tr("朗读模型")),tts,()=>(tr("只使用识别时可以留空。"))),field(()=>(tr("朗读音色")),voice,()=>(tr("填写该厂商支持的音色名称。"))),
        button(()=>(tr("保存并启用")),()=>task(async current=>{
          const patch={id,vendor:'openai-compatible',enabled:true,baseUrl:base.value.trim(),auth:{mode:'api-key'},asrModel:asr.value.trim(),ttsModel:tts.value.trim(),ttsVoice:voice.value.trim()};
          if(key.value)patch.auth.apiKey=key.value;
          if(!patch.asrModel&&!patch.ttsModel)throw Error('请至少填写一个识别或朗读模型。');
          if(!!patch.ttsModel!==!!patch.ttsVoice)throw Error('朗读模型和音色需要一起填写。');
          if(!existing&&!key.value)throw Error('请先填写语音服务密钥。');
          try{await beforeAction();if(!current())return;const items=services.map(v=>v.id===id?patch:{id:v.id});if(!existing)items.push(patch);
            const value=checked(await api.voiceOnlineSaveServices({services:items,expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;onNotice(value.warning||tr('语音服务已保存。'));await onChanged();if(current())renderList();
          }finally{key.value='';delete patch.auth.apiKey;}
        }),{class:'voice-button accent wide'}));
    }
    function edit(vendor,service){
      if(busy)return;leave();active=service||null;const existing=!!service,id=service?.id||crypto.randomUUID();
      const region=select(tr('接入地域'),[['cn-beijing','北京 · 中国大陆'],['ap-southeast-1','新加坡 · 国际']],service?.region||'cn-beijing');
      const workspace=input("工作空间 ID",'text',service?.workspaceId||''),auth=select(tr('认证方式'),[['api-key','语音 API Key'],...(vendor==='doubao'?[['app-token','AppID + Access Token']]:[])],service?.authMode||'api-key');
      const key=input('API Key','password'),appId=input('AppID','text'),token=input('Access Token','password');
      const credentials=el('div'),tts=select(tr('合成模型'),vendor==='qwen'?[['qwen-audio-3.1-tts-flash','3.1 Flash · 低延迟'],['qwen-audio-3.1-tts-plus','3.1 Plus · 可复刻'],['qwen-audio-3.0-tts-flash','3.0 Flash'],['qwen-audio-3.0-tts-plus','3.0 Plus']]:[['seed-tts-2.0-standard','豆包语音合成 2.0']],service?.ttsModel||(vendor==='qwen'?'qwen-audio-3.1-tts-flash':'seed-tts-2.0-standard'));
      const renderCredentials=()=>{key.value=appId.value=token.value='';credentials.replaceChildren(...(auth.value==='api-key'?[field('API Key',key,()=>(existing?tr("留空保留已保存的密钥。"):tr("只用于这家语音服务。")))]:[field('AppID',appId,()=>(existing?tr("留空保留原 AppID。"):null)),field('Access Token',token,()=>(existing?tr("留空保留已保存的令牌。"):null))]));};auth.onchange=renderCredentials;renderCredentials();
      root.replaceChildren(button(()=>(tr("返回服务列表")),()=>{if(!busy)renderList();}),el('h3',{class:'voice-section-title',text:()=>((existing?tr("编辑"):tr("添加"))+tr(NAMES[vendor]))}),hint(()=>(vendor==='doubao'?tr("这里使用豆包语音的专用凭据。方舟聊天的 API Key 不能替代。"):tr("密钥、工作空间和接入地域必须来自同一个百炼服务。"))));
      if(vendor==='qwen')root.append(field(()=>(tr("接入地域")),region),field(()=>(tr("工作空间 ID")),workspace));
      root.append(field(()=>(tr("认证方式")),auth),credentials,field(()=>(tr("合成模型")),tts),hint(()=>(tr("密钥仅保存在本机的私有配置中，不回显，也不会发到手机或聊天模型。"))),button(()=>(tr("保存并启用")),()=>task(async current=>{
        const patch={id,vendor,enabled:true,auth:{mode:auth.value},ttsModel:tts.value};
        if(vendor==='qwen')Object.assign(patch,{region:region.value,workspaceId:workspace.value.trim(),asrModel:'qwen-audio-3.1-asr-flash-streaming'});else patch.asrResourceId='volc.seedasr.sauc.duration';
        if(auth.value==='api-key'){if(key.value)patch.auth.apiKey=key.value;}else{if(appId.value)patch.auth.appId=appId.value.trim();if(token.value)patch.auth.accessToken=token.value;}
        if(!existing&&!(patch.auth.apiKey||patch.auth.appId&&patch.auth.accessToken))throw Error('请先填写语音服务凭据。');
        if(vendor==='qwen'&&!patch.workspaceId)throw Error('请填写百炼工作空间 ID。');
        try{await beforeAction();if(!current())return;const items=services.map(v=>v.id===id?patch:{id:v.id});if(!existing)items.push(patch);
        const value=checked(await api.voiceOnlineSaveServices({services:items,expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;onNotice(value.warning||tr('语音服务已保存。'));await onChanged();if(current())renderList();}finally{key.value=appId.value=token.value='';delete patch.auth.apiKey;delete patch.auth.accessToken;}
      }),{class:'voice-button accent wide'}));
      if(existing)root.append(el('div',{class:'voice-service-actions'},button(()=>(service.enabled?tr("停用服务"):tr("启用服务")),()=>saveOne({id,enabled:!service.enabled})),button(()=>(tr("清除本机凭据")),async()=>{if(confirm(tr('清除这家服务在本机保存的语音凭据并停用？')))await saveOne({id,clearCredentials:true});},{disabled:!!service.clonedVoices?.length})),hint(()=>(tr("已有音色或待确认操作时，不能更换或清除凭据，避免把另一个账号当成原账号。可以停用服务。"))));
    }
    async function saveOne(patch){return task(async current=>{await beforeAction();if(!current())return;const value=checked(await api.voiceOnlineSaveServices({services:services.map(v=>v.id===patch.id?patch:{id:v.id}),expectedRevision:baseRevision}));if(!current())return;services=value.services||[];baseRevision=value.baseRevision;await onChanged();if(current())renderList();});}
    async function manage(service){
      leave();const token=epoch;active=service;root.replaceChildren(button(()=>(tr("返回服务列表")),refresh),el('h3',{class:'voice-section-title',text:()=>(label(service)+tr(" · 我的音色"))}),hint(()=>(tr("正在读取本机音色记录…"))));
      const value=checked(await api.voiceOnlineCloneList({serviceId:service.id}));if(disposed||token!==epoch)return;
      root.replaceChildren(button(()=>(tr("返回服务列表")),refresh),el('h3',{class:'voice-section-title',text:()=>(label(service)+tr(" · 我的音色"))}),button(()=>(tr("复刻我的声音")),()=>cloneForm(service),{class:'voice-button accent wide',disabled:!service.enabled||!service.configured}));
      if(service.vendor==='doubao')root.append(hint(()=>(tr("移除本机记录后，平台上的声音请到火山引擎控制台删除。未激活的后付费音色不能进行正式试听，以免产生激活费用。训练试听由平台提供，是否可用以平台返回为准。"))),button(()=>(tr("去火山引擎控制台")),()=>api.voiceOnlineConsole({serviceId:service.id,purpose:'voices'})));
      for(const voice of value.voices||[]){
        const unactivated=voice.billingMode==='postpay'&&!['activated','activation-approved'].includes(voice.billingStatus);
        const item=el('section',{class:'voice-service-card'},el('strong',{text:()=>(voice.name||tr("复刻音色"))}),hint(()=>(tr(STATUS[voice.status])||tr("状态待确认"))),el('small',{class:'voice-service-id',text:()=>(voice.id)}));
        item.append(el('div',{class:'voice-service-actions'},button(()=>(tr("试听")),()=>task(async current=>{await beforeAction();if(!current())return;await onPreview({serviceId:service.id,voice:voice.id});}),{disabled:voice.status!=='ready'||unactivated}),button(()=>(tr("刷新状态")),()=>runClone(service,'voiceOnlineCloneRefresh',{id:voice.id}))));
        if(service.vendor==='doubao')item.append(button(()=>(tr("训练试听")),()=>task(current=>onTrainingPreview({serviceId:service.id,id:voice.id},current)),{disabled:voice.status!=='ready'||!service.enabled||!service.configured}));
        if(service.vendor==='qwen')item.append(button(()=>(tr("删除")),async()=>{if(confirm(tr('从千问平台删除这个音色？成功后才移除本机记录，此操作不能撤销。')))await runClone(service,'voiceOnlineCloneRemove',{id:voice.id,confirmed:true});},{class:'voice-button danger'}));
        if(service.vendor==='doubao')item.append(button(()=>(tr("移除本机记录")),async()=>{if(confirm(tr('只移除这个音色在本机的记录？移除后本软件将不能再使用它。平台上的声音请到火山引擎控制台删除；此操作不会停止平台计费。')))await runClone(service,'voiceOnlineCloneRemove',{id:voice.id,confirmed:true,localOnly:true});},{class:'voice-button danger'}));
        if(unactivated)item.append(button(()=>(tr("确认激活费用")),async()=>{if(confirm(tr('豆包后付费音色首次正式合成会产生激活费用。“试听”按钮会正式合成；“训练试听”只播放平台已生成的音频。请先在官方控制台核对费用。确认允许这次及后续使用？')))await runClone(service,'voiceOnlineCloneActivate',{id:voice.id,confirmed:true});}));root.append(item);
      }
      for(const operation of (value.operations||[]).filter(v=>['pending','unknown'].includes(v.status)))root.append(el('section',{class:'voice-service-card'},el('strong',{text:()=>(tr("有一项平台操作待确认"))}),hint(()=>(operation.notice||tr("请刷新查询，不要重复创建或删除。"))),button(()=>(tr("查询操作结果")),()=>runClone(service,'voiceOnlineCloneRefresh',{operationId:operation.operationId}))));
      if(!value.voices?.length)root.append(hint(()=>(tr("还没有复刻音色。录一小段自己的声音，就可以开始。"))));
      root.append(button(()=>(tr("停止本次操作")),async()=>{await stop();if(!disposed)onNotice('已停止本次试听或操作；已提交的平台任务请刷新确认结果。');}));
    }
    async function runClone(service,method,payload){return task(async current=>{await beforeAction();if(!current())return;const reply=await api[method]({serviceId:service.id,...payload});if(!current())return;if(reply?.code==='VOICE_CLONE_REMOVED'&&reply.error){onNotice('这个音色已经移除了');await onChanged();if(current())await manage(service);return;}const value=checked(reply);onNotice(value.status==='cancelled'?tr('已取消，操作未提交到平台。'):value.notice||(value.status==='unknown'?tr('平台操作结果待确认，请刷新查询。'):tr('音色记录已更新。')));await onChanged();if(current())await manage(service);});}
    function cloneForm(service){
      if(busy)return;leave();active=service;
      const token=epoch,name=input("音色名字",'text',"我的声音");name.maxLength=80;
      const consent=el('input',{type:'checkbox','aria-label':()=>(tr("确认本人授权"))}),upload=el('input',{type:'checkbox','aria-label':()=>(tr("同意上传录音"))}),cost=el('input',{type:'checkbox','aria-label':()=>(tr("接受平台费用"))});
      const billing=select(tr('音色计费方式'),service.vendor==='qwen'?[['standard','按平台规则计费']]:[['prepay','已有预付费音色槽位'],['postpay','新建后付费音色']],service.vendor==='qwen'?'standard':'prepay'),slot=input("音色槽位 ID");slot.placeholder='S_…';
      const status=hint(()=>(tr("样本还没有准备好"))),file=el('input',{type:'file',accept:'.wav,audio/wav','aria-label':()=>(tr("上传 WAV 录音"))});
      const record=button(()=>(tr("开始录制")),async()=>{
        if(recording){finishSample();return;}await beforeAction();if(disposed||epoch!==token)return;
        const prepared=checked(await api.voiceAudioBeginListening());if(disposed||epoch!==token)return;if(prepared?.ready!==true)throw Error('录音已取消，请重新开始。');
        clearSample();const sampleToken=sampleVersion;recorder=window.VoiceMedia.create({maxDurationMs:30000,maxBytes:1024*1024,onError:()=>{if(sampleToken!==sampleVersion)return;clearSample();file.disabled=false;bindUI(record,"textContent",()=>(tr("开始录制")));onNotice('录音未完成，请检查麦克风后重试。',true);}});
        const device=recorder;await device.startMicrophone({record:true});if(disposed||epoch!==token||sampleToken!==sampleVersion){device.dispose();return;}recording=true;file.disabled=true;bindUI(record,"textContent",()=>(tr("结束录制")));const started=Date.now();bindUI(status,"textContent",()=>(tr("正在录制 · 0 秒")));
        clockTimer=setInterval(()=>{bindUI(status,"textContent",()=>(tr("正在录制 · ")+Math.floor((Date.now()-started)/1000)+tr(" 秒")));},250);recordTimer=setTimeout(finishSample,service.vendor==='qwen'?20000:25000);
      });
      function finishSample(){if(!recording)return;try{const result=recorder.stopMicrophone();clearSample();file.disabled=false;bindUI(record,"textContent",()=>(tr("重新录制")));if(result.durationMs<5000||result.rms<.008){result.audio?.fill(0);throw Error('请连续、清楚地朗读至少 5 秒。');}sample=result.audio;bindUI(status,"textContent",()=>(tr("录音已准备 · ")+(result.durationMs/1000).toFixed(1)+tr(" 秒")));}catch(error){clearSample();onNotice(error.message,true);}}
      file.onchange=action(async()=>{const selected=file.files?.[0];if(!selected)return;clearSample();const sampleToken=sampleVersion;bindUI(record,"textContent",()=>(tr("开始录制")));if(selected.size>10*1024*1024||!selected.name.toLowerCase().endsWith('.wav'))throw Error('请选择不超过 10 MB 的 WAV 录音。');const bytes=new Uint8Array(await selected.arrayBuffer());if(disposed||epoch!==token||sampleToken!==sampleVersion){bytes.fill(0);return;}sample=bytes;bindUI(status,"textContent",()=>(tr("已选择 WAV 录音 · ")+Math.ceil(bytes.length/1024)+' KB'));});
      const slotField=field(()=>(tr("已有的音色槽位 ID")),slot,()=>(tr("请从豆包语音控制台复制已购买的 S_ 音色 ID。")));slotField.hidden=service.vendor!=='doubao'||billing.value!=='prepay';billing.onchange=()=>slotField.hidden=billing.value!=='prepay';
      root.replaceChildren(button(()=>(tr("返回音色列表")),()=>{if(!busy)manage(service).catch(e=>onNotice(e.message,true));}),el('h3',{class:'voice-section-title',text:()=>(tr("复刻我的声音"))}),hint(()=>(tr("只能复刻自己的声音，或者已经得到本人同意的声音。录音样本会上传到 ")+tr(NAMES[service.vendor])+tr("，本机仅在内存暂存，用完清除。"))),field(()=>(tr("音色名字")),name),hint(()=>(service.vendor==='qwen'?tr("建议 10–20 秒，清晰、单人、无背景音乐；至少 5 秒连续朗读。"):tr("建议 14–30 秒，清晰、单人、无背景音乐；这里录制最多 25 秒。"))),el('blockquote',{class:'voice-reading-text',text:()=>(tr("你好，我正在录制自己的声音。今天的天气很舒服，我想把脑海里的想法慢慢说出来，让它们变成清晰的计划。遇到困难时，我们可以先停一停，找到重点，再一步一步完成。希望每一次交流，都自然、轻松，也有温度。"))}),record,field(()=>(tr("或上传录音")),file,()=>(tr("WAV · 16-bit PCM · 不超过 60 秒、10 MB"))),status,field(()=>(tr("音色计费方式")),billing),slotField,
        el('label',{class:'voice-check'},consent,()=>(tr("这是本人的声音，或已获得本人同意"))),el('label',{class:'voice-check'},upload,()=>(tr("同意将这段录音上传到所选语音平台"))),el('label',{class:'voice-check'},cost,()=>(tr("已了解并接受平台的训练、合成及激活费用"))),button(()=>(tr("上传并创建音色")),()=>task(async current=>{
          if(!consent.checked||!upload.checked||!cost.checked)throw Error('请先确认本人授权、录音上传和平台费用。');if(recording)finishSample();if(!sample?.length)throw Error('请先录制或选择一段 WAV 录音。');if(service.vendor==='doubao'&&billing.value==='prepay'&&!/^S_/.test(slot.value))throw Error('请填写已购买的音色槽位 ID。');
          await beforeAction();if(disposed||epoch!==token)return;const audio=sample;sample=null;
          try{const result=checked(await api.voiceOnlineCloneCreate({serviceId:service.id,audio,name:name.value.trim(),consent:true,uploadConsent:true,chargesAccepted:true,billingMode:billing.value,...(service.vendor==='doubao'&&billing.value==='prepay'?{speakerId:slot.value.trim()}:{})}));if(disposed||epoch!==token)return;onNotice(result.status==='cancelled'?tr('已取消，操作未提交到平台。'):result.notice||(result.status==='succeeded'?tr('音色已提交，可在列表刷新训练状态。'):tr('结果待确认，请查询，不要重复提交。')));await onChanged();if(current())await manage(service);}finally{audio.fill(0);}
        }),{class:'voice-button accent wide'}),button(()=>(tr("停止本次操作")),async()=>{leave();await api.voiceOnlineCancel();if(!disposed)onNotice('已停止本机操作；已经提交的平台任务请刷新确认结果。');}));
      if(service.vendor==='qwen'&&service.region==='ap-southeast-1'&&service.ttsModel==='qwen-audio-3.1-tts-flash')root.append(hint(()=>(tr("新加坡 3.1 Flash 当前未核实复刻支持，请先将合成模型改成 3.1 Plus 或 3.0。"))));
    }
    function stop(){leave();return api.voiceOnlineCancel();}
    function dispose(){if(disposed)return;disposed=true;leave();Promise.resolve(api.voiceOnlineCancel()).catch(()=>{});root.remove();}
    return {refresh,stop,dispose};
  }
  window.VoiceServices={create};
})();
