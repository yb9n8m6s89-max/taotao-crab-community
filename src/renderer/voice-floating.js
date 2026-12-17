/* A display/control surface only. Recording, chat, permissions and secrets stay with the owning main window. */
(() => {
  'use strict';
  const tr=(key,params={})=>window.UII18n?.t(key,params)??key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);
  const api=window.voiceSurface,$=id=>document.getElementById(id),surface=$('surface');
  const orb=window.VoiceOrb.create($('orb'));
  let state={},drag=null,hold=null,off=null,lastCaption='',staleTimer=null,timer=null,disposed=false,lastSpokenSignature='',lastChoices='';
  const call=(name,value)=>Promise.resolve(api?.[name]?.(value)).catch(()=>{$('notice').hidden=false;$('notice').textContent=tr('光球暂时没有连上，请从主界面重新打开语音聊天。');});
  const action=(type,payload={})=>call('action',{type,...payload});
  function setText(id,value,max=1200){const text=typeof value==='string'?value.slice(0,max):'';if($(id).textContent!==text)$(id).textContent=text;}
  function render(next){
    state=next||{};window.UII18n?.setLanguage(state.language);surface.dataset.theme=state.theme==='light'?'light':'dark';surface.dataset.phase=state.phase||'idle';surface.dataset.mini=String(!!state.mini);surface.dataset.size=state.orbSize||'small';surface.dataset.command=String(!!state.command);
    setText('status',window.UII18n?.message(state.status)||state.status||tr('待命'),120);setText('you',state.userText,400);setText('assistant',state.phase==='speaking'&&state.speakingText?state.speakingText:state.assistantText,16000);
    setText('notice',window.UII18n?.message(state.notice)||state.notice,400);$('notice').hidden=!state.notice;$('retry').hidden=!state.retry;
    $('mute').title=$('mute').ariaLabel=state.muted?tr('取消静音'):tr('静音');$('mute').setAttribute('aria-pressed',String(!!state.muted));
    $('orb-hit').ariaLabel=state.mini?tr('展开光球'):['speaking','thinking','transcribing'].includes(state.phase)?tr('打断并说话'):tr('开始说话');
    const signature=String(state.userText)+String(state.assistantText)+String(state.speakingText)+String(state.command?.prompt);
    if(signature!==lastCaption){lastCaption=signature;surface.dataset.stale='false';clearTimeout(staleTimer);staleTimer=setTimeout(()=>surface.dataset.stale='true',30000);}
    const c=state.command;$('handoff').hidden=!c;$('caption-choices').hidden=c?.phase!=='choosing';$('deadline').hidden=!c;
    if(c){setText('assistant',state.phase==='speaking'&&state.speakingText?state.speakingText:c.prompt,2000);
      if(c.requiresMouse)$('backup-controls').open=true;
      $('confirm').textContent=c.phase==='choosing'?tr('选好，继续'):c.requiresMouse?tr('确认执行权限'):tr('确定交接');$('confirm').disabled=c.answerProcessing===true||(c.phase==='choosing'?!c.destinationId:c.phase!=='armed');
      const choices=JSON.stringify([c.id,c.phase,c.destinationId,c.destinations]);if(choices!==lastChoices){lastChoices=choices;$('caption-choices').replaceChildren();$('destinations').replaceChildren();for(const [index,item] of (c.destinations||[]).slice(0,12).entries()){
        const line=document.createElement('div');line.textContent=(index+1)+' '+item.title;$('caption-choices').append(line);
        const b=document.createElement('button');b.textContent=(index+1)+' · '+item.title;b.setAttribute('aria-pressed',String(item.id===c.destinationId));b.onclick=()=>action('destination',{id:item.id});$('destinations').append(b);
      }}
    }
    if(!c&&lastChoices){lastChoices='';$('caption-choices').replaceChildren();$('destinations').replaceChildren();}
    if(signature!==lastSpokenSignature){lastSpokenSignature=signature;if(state.phase==='speaking')$('captions').scrollTop=0;}
    renderDeadline();
    orb.set({phase:state.phase,visible:state.visible!==false,compact:true,collapsed:!!state.mini,level:state.level||0,spectrum:state.spectrum||0,bins:state.bins||[],hud:state.hud!==false,reducedMotion:!!state.reducedMotion});
  }
  $('orb-hit').onclick=e=>{if(e.detail===0)action(state.mini?'expand':'orb');};
  $('mute').onclick=()=>action('mute');$('send-plan').onclick=()=>action('handoff');$('minimize').onclick=()=>action('minimize');
  $('retry').onclick=()=>action('retry');$('confirm').onclick=()=>state.command?.phase==='choosing'&&state.command.destinationId?action('destination',{id:state.command.destinationId}):action('confirm');$('cancel').onclick=()=>action('cancel');
  $('end').onclick=()=>{$('end-confirm').hidden=false;};$('end-no').onclick=()=>{$('end-confirm').hidden=true;};
  $('end-yes').onclick=()=>{$('end-confirm').hidden=true;action('end',{confirmed:true});};
  surface.addEventListener('contextmenu',e=>{e.preventDefault();action('menu');});
  surface.addEventListener('pointerdown',e=>{
    if(e.target.closest('#captions')&&e.target.closest('#captions').scrollHeight>e.target.closest('#captions').clientHeight)return;
    if(e.button!==0||e.target.closest('button')?.id!=='orb-hit'&&e.target.closest('#captions')===null)return;
    drag={x:e.screenX,y:e.screenY,moved:false,held:false};e.target.setPointerCapture(e.pointerId);
    call('drag',{phase:'start',x:e.screenX,y:e.screenY});hold=setTimeout(()=>{if(drag&&!drag.moved){drag.held=true;action('menu');}},650);
  });
  surface.addEventListener('pointermove',e=>{
    if(drag){if(Math.hypot(e.screenX-drag.x,e.screenY-drag.y)>=5){drag.moved=true;clearTimeout(hold);call('drag',{phase:'move',x:e.screenX,y:e.screenY});}return;}
    const interactive=!!e.target.closest('#orb-hit,#captions,#tools button,#handoff,#end-confirm,#retry,#notice');
    call('pointer',{interactive});
  });
  surface.addEventListener('pointerup',e=>{clearTimeout(hold);if(!drag)return;const click=!drag.moved&&!drag.held;drag=null;call('drag',{phase:'end',x:e.screenX,y:e.screenY});if(click&&e.target.id==='orb-hit')action(state.mini?'expand':'orb');});
  surface.addEventListener('pointercancel',()=>{clearTimeout(hold);drag=null;call('drag',{phase:'cancel'});});
  document.addEventListener('mouseleave',()=>{if(!drag)call('pointer',{interactive:false});});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){e.preventDefault();action('minimize');}});
  document.addEventListener('visibilitychange',()=>orb.set({visible:!document.hidden&&state.visible!==false}));
  function renderDeadline(){const c=state.command;if(!c){$('deadline').textContent='';return;}const seconds=c.phase==='armed'?Math.max(0,Math.ceil((c.deadline-Date.now())/1000)):0;
    $('deadline').textContent=c.answerProcessing?tr('正在识别你的回答…'):c.phase==='armed'?tr('还有 {count} 秒，',{count:seconds})+(c.requiresMouse?tr('请点击确认权限'):tr('说“确定”发送，说“取消”停止')):c.phase==='choosing'?tr('说“新建”“第二个”或对话名称'):tr('正在朗读，读完后可确认');
    if(c.phase==='armed'&&!seconds)$('confirm').disabled=true;
  }
  timer=setInterval(renderDeadline,200);
  off=api?.onState?.(render);call('ready').then(value=>{if(value&&!disposed)render(value);});
  window.addEventListener('beforeunload',()=>{disposed=true;clearTimeout(hold);clearTimeout(staleTimer);clearInterval(timer);off?.();orb.dispose();},{once:true});
})();
