/* 手机本地阅读操作；只保存界面偏好，不保存聊天内容。 */
window.createMobileTools = function(host) {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const {$,h,icon,state,store,copyText,toast}=host;
  let muted=store.get('muted')==='true';
  function syncMute() {
    const worker=navigator.serviceWorker;
    if(!worker)return;
    const message={t:'notification_preferences',muted};
    worker.controller?.postMessage(message);
    worker.ready?.then(registration=>registration.active?.postMessage({t:'notification_preferences',muted})).catch(()=>{});
  }
  function paintMute() {
    const button=$('#mute-toggle');
    button.setAttribute('aria-checked',String(!muted));
    bindUI(button,'@aria-label',()=>tr('提示音和语音提醒'));
    button.replaceChildren(h('span',{class:'setting-label'},icon('bell'),h('span',{text:()=>(muted?tr("已静音"):tr("声音开启"))})),h('span',{class:'sound-switch','aria-hidden':'true'},h('span',{class:'sound-switch-knob'})));
    bindUI(button,"title",()=>(muted?tr("开启提示音和语音提醒"):tr("静音提示音和语音提醒")));
  }
  function setMuted(value) {
    muted=!!value;store.set('muted',String(muted));
    if(muted)host.stopAlerts();paintMute();syncMute();
  }
  function setFont(value) {
    const size=[14,16,18,20].includes(Number(value))?Number(value):14;
    document.documentElement.style.setProperty('--chat-font-size',size+'px');$('#font-size').value=String(size);store.set('fontSize',String(size));
  }
  function enhanceMarkdown(root,text) {
    root._markdownText=String(text||'');
    for(const pre of root.querySelectorAll('pre')) {
      const code=pre.querySelector('code');if(!code||pre.querySelector('.code-copy'))continue;
      pre.classList.add('has-copy');pre.prepend(h('button',{type:'button',class:'code-copy','aria-label':()=>(tr("复制代码")),onclick:event=>{event.stopPropagation();copyText(code.textContent,tr('代码已复制'));}},icon('copy'),h('span',{text:()=>(tr("复制"))})));
    }
  }
  function enhanceReply(section) {
    if(section.querySelector(':scope > .ai-name .reply-copy'))return;
    const button=h('button',{type:'button',class:'reply-copy','aria-label':()=>(tr("复制整条回复")),onclick:()=>{
      const blocks=[...section.querySelectorAll(':scope > .blocks > .assistant-message > .md, :scope > .blocks > .md')];
      const text=blocks.map(node=>node._markdownText??node.textContent).filter(Boolean).join('\n\n');
      if(text)copyText(text,tr('整条回复已复制'));else toast(()=>(tr("还没有可复制的回复")));
    }},icon('copy'));
    section.querySelector(':scope > .ai-name')?.append(button);
  }
  function position(kind) {
    const scroll=$('#chat-scroll');host.stopFollowing();
    if(kind==='top'){scroll.scrollTop=0;return;}
    const top=scroll.getBoundingClientRect().top;
    const previous=[...(state.active?.thread.querySelectorAll('.msg-user')||[])].filter(node=>node.getBoundingClientRect().top<top-8).at(-1);
    if(previous)previous.scrollIntoView({block:'start',behavior:'auto'});else toast(()=>(tr("已经是最早的提问")));
  }
  function quickReply(text) {
    const c=state.active;if(!c)return;
    host.stopVoice();const input=$('#message');input.value+=(input.value?'\n':'')+text;c.draft=input.value;
    host.renderComposer();host.autoHeight();input.focus();
  }
  function refresh() {
    const convs=[...state.convs.values()],running=convs.filter(c=>c.running).length,unread=convs.filter(c=>c.unread).length;
    const badge=$('#task-count');badge.hidden=!running&&!unread;badge.textContent=String(unread||running);badge.classList.toggle('has-unread',!!unread);bindUI(badge,"title",()=>(tr("{0} 个进行中，{1} 个有新回复",{0:(running),1:(unread)})));
    $('#quick-replies').hidden=!state.active?.loaded;
  }
  $('#mute-toggle').addEventListener('click',()=>setMuted(!muted));
  $('#font-size').addEventListener('change',event=>setFont(event.target.value));
  $('#jump-top').addEventListener('click',()=>position('top'));$('#previous-user').addEventListener('click',()=>position('previous'));
  for(const text of ['继续','好的，按你说的改','先别改'])$('#quick-replies').append(h('button',{type:'button','data-quick-reply':text,onclick:()=>quickReply(text),text:()=>tr(text)}));
  paintMute();setFont(store.get('fontSize','14'));syncMute();
  navigator.serviceWorker?.addEventListener('controllerchange',syncMute);
  return {get muted(){return muted;},setMuted,enhanceMarkdown,enhanceReply,refresh};
};
