/* 网页聊天入口；登录窗口和保存校验由主进程负责。 */
(() => {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const page = document.querySelector('#web-chat-nav');
  let items = [], managing = false, saving = false, dragging = null, generation = 0, restore = null;
  let list, status, formSlot, manageButton, previousFocus;
  const element = (tag, attrs = {}, ...children) => {
    const node = document.createElement(tag);
    for (const [key,value] of Object.entries(attrs)) {
      if (key === 'text') bindUI(node,'textContent',value);
      else if(typeof value==='function'&&['title','placeholder','aria-label','alt'].includes(key))bindUI(node,'@'+key,value);
      else if (key === 'class') node.className = value;
      else if (key.startsWith('on')) node.addEventListener(key.slice(2), event => {
        const request=generation, report=error=>{if(request===generation)showError(error);};
        try { Promise.resolve(value(event)).catch(report); } catch (error) { report(error); }
      });
      else node.setAttribute(key,value);
    }
    for(const child of children.filter(Boolean)){if(typeof child==='function'){const value=readUI(child);if(value instanceof Node)node.append(value);else if(value!==null&&value!==false){const text=document.createTextNode('');bindUI(text,'nodeValue',child);node.append(text);}}else node.append(child);}return node;
  };
  const glyph = name => { const node=element('span',{class:'i','aria-hidden':'true'});node.innerHTML=window.Icons[name]||'';return node; };
  const button = (action, label, onClick, className='btn', icon) => element('button',{type:'button',class:className,'data-action':action,onclick:onClick},icon&&glyph(icon),element('span',{text:()=>tr(label)}));
  const showError = error => { if (!page.hidden) { bindUI(status,'textContent',()=>messageUI(error?.message||String(error)));status.classList.add('is-error'); } };
  const announce = text => { bindUI(status,'textContent',()=>messageUI(text));status.classList.remove('is-error'); };
  const mutationButton = (...args) => { const node=button(...args);node.dataset.mutating='true';return node; };
  function setSaving(value) {
    saving=value;
    for(const control of page.querySelectorAll('[data-mutating]'))control.disabled=value;
    page.setAttribute('aria-busy',String(value));
  }
  async function save(next, after) {
    if(saving)return;
    const request=generation;setSaving(true);announce("正在保存…");
    try {
      const result=await window.api.saveWebChats(next,items);
      if(!Array.isArray(result))throw Error('导航保存失败，请重试');
      if(request!==generation)return;
      items=result;after?.();renderCards();announce("已保存");
    } finally { if(request===generation)setSaving(false); }
  }
  function close() {
    generation++;page.hidden=true;page.replaceChildren();document.removeEventListener('keydown',onKey,true);
    restore?.();restore=null;if(previousFocus?.isConnected)previousFocus.focus();
  }
  function onKey(event) {
    if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();close();return;}
    if(event.key==='Tab') {
      const controls=[...page.querySelectorAll('button:not(:disabled),input,select')].filter(node=>node.getClientRects().length);
      const index=controls.indexOf(document.activeElement);
      if(event.shiftKey&&index<=0){event.preventDefault();controls.at(-1)?.focus();}
      else if(!event.shiftKey&&(index<0||index===controls.length-1)){event.preventDefault();controls[0]?.focus();}
    }
  }
  async function load(request) {
    setSaving(true);announce("正在加载网页聊天…");
    const retry=page.querySelector('[data-action="retry"]');if(retry)retry.disabled=true;
    try {
      const result=await window.api.listWebChats();
      if(request!==generation)return;
      if(!Array.isArray(result))throw Error('导航列表格式不正确');
      items=result;setSaving(false);renderCards();announce('');
    } catch(error) {
      if(request!==generation)return;showError(error);
      list.replaceChildren(button('retry',()=>(tr("重新加载")),()=>load(request)));
    }
  }
  async function open() {
    if(!page.hidden){page.querySelector('[data-action="back"]')?.focus();return;}
    const request=++generation;previousFocus=document.activeElement;managing=false;saving=false;dragging=null;
    const backgrounds=['#app','#modal-root','#provider-directory'].map(selector=>document.querySelector(selector)).filter(Boolean).map(node=>[node,node.inert]);
    backgrounds.forEach(([node])=>{node.inert=true;});restore=()=>backgrounds.forEach(([node,value])=>{node.inert=value;});
    const back=button('back',()=>(tr("返回对话")),close,'btn','arrowLeft');
    manageButton=button('manage',()=>(tr("管理导航")),()=>{if(saving)return;managing=!managing;bindUI(manageButton.querySelector('span:last-child'),"textContent",()=>(managing?tr("完成管理"):tr("管理导航")));renderCards();},'btn');manageButton.dataset.mutating='true';
    const add=mutationButton('add',()=>(tr("添加网址")),showAdd,'btn primary','plus');
    status=element('p',{class:'web-chat-status',role:'status','aria-live':'polite'});formSlot=element('div',{class:'web-chat-form-slot'});list=element('div',{class:'web-chat-groups'});
    page.replaceChildren(element('header',{class:'web-chat-head drag'},back,element('h1',{id:'web-chat-nav-title',text:()=>(tr("网页聊天"))}),element('div',{class:'web-chat-actions no-drag'},manageButton,add)),
      element('div',{class:'web-chat-body'},element('div',{class:'web-chat-content'},element('p',{class:'web-chat-intro',text:()=>(tr("选择一家，开始聊天。每家网站的登录独立保留，下次打开继续使用。"))}),
        element('p',{class:'web-chat-login-note'},glyph('globe'),element('span',{text:()=>(tr("Google 等网站可能限制应用内登录。遇到登录受限，把鼠标移到卡片上点「系统浏览器」；两处登录分别保存。"))})),formSlot,status,list)));
    page.hidden=false;page.setAttribute('aria-busy','false');document.addEventListener('keydown',onKey,true);back.focus();await load(request);
  }
  function logo(item) {
    const node=element('span',{class:'web-chat-brand','aria-hidden':'true'});
    if(item.logo&&Object.hasOwn(window.LOGOS||{},item.logo))node.innerHTML=window.LOGOS[item.logo];
    else {node.classList.add('web-chat-initial');node.textContent=Array.from(item.name||'?')[0].toUpperCase();}
    return node;
  }
  function renderCards() {
    list.replaceChildren();
    for(const [region,label] of [['intl','国外'],['cn','国内']]) {
      const group=items.filter(item=>item.region===region),grid=element('div',{class:'web-chat-grid'});
      for(const item of group)grid.append(card(item));
      if(!group.length)grid.append(element('p',{class:'web-chat-empty',text:()=>(tr("还没有导航项，可以添加一个网址。"))}));
      list.append(element('section',{'data-region':region,class:'web-chat-group'},element('div',{class:'web-chat-group-head'},element('h2',{text:()=>tr(label)}),element('span',{text:()=>(group.length+tr(" 个网站"))})),grid));
    }
    if(managing)list.prepend(element('p',{class:'web-chat-sort-hint',text:()=>(tr("拖动卡片调整组内顺序；也可聚焦排序按钮，按 Option / Alt + 左右方向键。"))}));
    setSaving(saving);
  }
  async function move(from,to) {
    if(saving||from===to)return;
    const source=items.find(item=>item.id===from),target=items.find(item=>item.id===to);
    if(!source||!target||source.region!==target.region)return;
    const next=[...items],at=next.indexOf(target);next.splice(next.indexOf(source),1);next.splice(at,0,source);
    const request=generation;await save(next);
    if(request===generation)page.querySelector(`[data-chat-id="${CSS.escape(from)}"] [data-action="sort"]`)?.focus();
  }
  function card(item) {
    let host;try{host=new URL(item.url).hostname;}catch{host=tr('网址不可用');}
    const node=element('article',{class:'web-chat-card','data-chat-id':item.id,draggable:String(managing)});
    const openButton=button('open',item.name,async()=>{const request=generation;await window.api.openWebChat(item.id);if(request===generation)announce(tr('已打开 ')+item.name);},'web-chat-open');
    openButton.prepend(logo(item));openButton.append(glyph('arrowRight'));bindUI(openButton,"title",()=>(tr("在应用内打开 ")+item.name));
    node.append(openButton,element('span',{class:'web-chat-domain',text:()=>(host)}));
    if(item.note)node.append(element('p',{class:'web-chat-note',text:()=>(item.note)}));
    node.append(button('external',()=>(tr("系统浏览器")),async()=>{const request=generation;await window.api.openWebChatExternal(item.id);if(request===generation)announce(tr('已在系统浏览器打开 ')+item.name);},'web-chat-external','external'));
    if(managing) {
      const sort=mutationButton('sort',()=>(tr("排序")),()=>announce("拖动卡片，或按 Option / Alt + 左右方向键调整顺序"),'chip-btn');
      bindUI(sort,"title",()=>(tr("拖动排序，或 Option / Alt + 左右方向键")));sort.addEventListener('keydown',event=>{
        if(!event.altKey||!['ArrowLeft','ArrowRight'].includes(event.key))return;
        event.preventDefault();const group=items.filter(entry=>entry.region===item.region),target=group[group.indexOf(item)+(event.key==='ArrowLeft'?-1:1)];if(target)move(item.id,target.id).catch(showError);
      });
      const remove=mutationButton('remove',()=>(tr("移除")),()=>{
        if(saving)return;
        const prompt=element('div',{class:'web-chat-remove',role:'group','aria-label':()=>(tr("确认移除 ")+item.name)},element('p',{text:()=>(tr("仅从导航移除，登录状态保留。"))}),mutationButton('confirm-remove',()=>(tr("确认移除")),()=>save(items.filter(entry=>entry.id!==item.id)),'btn danger'),button('cancel-remove',()=>(tr("取消")),()=>{renderCards();page.querySelector(`[data-chat-id="${CSS.escape(item.id)}"] [data-action="remove"]`)?.focus();}));
        node.querySelector('.web-chat-remove')?.remove();node.append(prompt);prompt.querySelector('button').focus();
      },'chip-btn');
      node.append(element('div',{class:'web-chat-manage'},sort,remove));
      node.addEventListener('dragstart',event=>{if(saving){event.preventDefault();return;}dragging=item.id;event.dataTransfer?.setData('text/plain',item.id);node.classList.add('dragging');});
      node.addEventListener('dragend',()=>{dragging=null;node.classList.remove('dragging');});
      node.addEventListener('dragover',event=>{if(dragging&&items.find(entry=>entry.id===dragging)?.region===item.region){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='move';}});
      node.addEventListener('drop',event=>{event.preventDefault();const from=dragging;dragging=null;move(from,item.id).catch(showError);});
    }
    return node;
  }
  function showAdd() {
    if(saving)return;
    if(formSlot.firstChild){formSlot.querySelector('input')?.focus();return;}
    const name=element('input',{name:'name',class:'text-input',maxlength:'40',required:'',placeholder:()=>(tr("网站名称")),autocomplete:'off'});
    const url=element('input',{name:'url',class:'text-input',type:'url',maxlength:'2048',required:'',placeholder:()=>('https://…'),autocomplete:'off'});
    const region=element('select',{name:'region',class:'select'},element('option',{value:'cn',text:()=>(tr("国内"))}),element('option',{value:'intl',text:()=>(tr("国外"))}));
    const field=(label,input)=>element('label',{class:'field'},element('span',{text:()=>tr(label)}),input);
    const form=element('form',{class:'web-chat-form',onsubmit:async event=>{
      event.preventDefault();if(saving)return;
      const title=name.value.trim();if(!title||Array.from(title).length>40)throw Error('请填写 1–40 字的网站名称');
      let address;try{address=new URL(url.value.trim());}catch{throw Error('请填写完整的 https 网址');}
      if(address.protocol!=='https:'||address.username||address.password||address.href.length>2048)throw Error('请填写不含账号密码的 https 网址');
      await save([...items,{id:'custom-'+crypto.randomUUID(),name:title,url:address.href,region:region.value}],()=>formSlot.replaceChildren());
    }},element('h2',{text:()=>(tr("添加网址"))}),element('div',{class:'web-chat-fields'},field(()=>(tr("名称")),name),field(()=>(tr("网址")),url),field(()=>(tr("分组")),region)),
      element('div',{class:'web-chat-form-actions'},element('button',{class:'btn primary',type:'submit','data-mutating':'true',text:()=>(tr("添加"))}),button('cancel-add',()=>(tr("取消")),()=>{formSlot.replaceChildren();page.querySelector('[data-action="add"]').focus();})));
    formSlot.append(form);name.focus();
  }
  page.addEventListener('keydown',event=>event.stopPropagation());
  window.WebChatNav={open,close};
})();
