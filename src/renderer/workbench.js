(()=>{
'use strict';

const ui=(text,params)=>window.UII18n?.t(text,params)??text.replace(/\{(\w+)\}/g,(m,k)=>params?.[k]??m);
function el(tag,cls='',text=''){const n=document.createElement(tag);n.className=cls;n.textContent=text;return n;}
const line=(...nodes)=>{const box=el('div','wb-line');box.append(...nodes);return box;};
const hint=text=>el('p','wb-hint',text);
function button(text,fn,cls='btn'){
 const b=el('button',cls,text);b.type='button';b.onclick=async e=>{
  e.preventDefault();e.stopPropagation();
  const notice=b.closest('.wb')?.querySelector('.wb-notice')||b.closest('.wb-effort')?.querySelector('.wb-tip');
  if(notice)notice.textContent='';
  try{await fn();}catch(err){
    if(notice && b.isConnected){
      notice.textContent=err?.message||String(err);
      notice.scrollIntoView({block:'nearest'});
    }
  }
 };return b;
}
function field(value,placeholder,multi=false){
 const f=el(multi?'textarea':'input',multi?'textarea':'field');f.value=value||'';f.placeholder=placeholder;f.setAttribute('aria-label',placeholder);return f;
}
function check(title,value){
 const n=el('label','wb-check'),c=el('input');c.type='checkbox';c.checked=value;n.append(c,' '+title);return n;
}
function slider({label,choices,value,apply,modelMenu,tr=ui}){
 const card=el('section','wb-effort'),level=el('strong'),caption=button(label+(modelMenu?' ›':''),()=>modelMenu?.(),'wb-model');
 caption.disabled=!modelMenu;caption.title=label;
 const supported=choices.filter(x=>x.id);
 const reset=button('↶',()=>save(''),'wb-reset');reset.title=tr('恢复默认');reset.setAttribute('aria-label',reset.title);
 card.append(line(el('span','wb-zap','ϟ'),level,reset),caption);
 if(!supported.length){level.textContent=tr('默认');reset.disabled=true;card.append(hint(tr('此模型未提供可调档位')));return card;}
 const track=el('div','wb-track'),dots=el('div','wb-dots'),range=el('input'),tip=el('div','wb-tip');
 range.type='range';range.min='0';range.max=String(Math.max(1,supported.length-1));range.step='1';range.setAttribute('aria-label',tr('思考强度'));
 const labels=el('div','wb-levels');
 for(const option of supported){
  dots.append(el('i'));
  const b=button('',()=>save(option.id),'wb-tick');const name=el('span','mi-text');name.append(el('b','',tr(option.name)));b.append(name);labels.append(b);
 }
 const fill=el('div','wb-fill'),knob=el('span','wb-knob');
 const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
 let saved=value,saving=false,last=null;
 function pulse(node,frames,duration){
  if(reduced?.matches||!node.animate)return;
  node.getAnimations?.().filter(a=>a.id==='effort').forEach(a=>a.cancel());
  node.animate(frames,{duration,easing:'ease-out',id:'effort'});
 }
 function paint(id){
  const i=supported.findIndex(x=>x.id===id),at=Math.max(0,i);
  const pct=100*at/Math.max(1,supported.length-1);
  range.value=String(at);
  const name=i<0?tr('默认'):tr(supported[i].name);
  level.textContent=name;range.setAttribute('aria-valuetext',name);
  track.style.setProperty('--pct',String(pct/100));track.classList.toggle('auto',i<0);
  card.classList.toggle('wb-max',i>=0 && i===supported.length-1);
  card.style.setProperty('--wb-hue',String(i<0?205:supported.length===1?269:196+73*pct/100));
  if(last!==null && last!==i){
    pulse(knob,[{scale:'.85'},{scale:'1.13',offset:.56},{scale:'1'}],300);
    pulse(level,[{opacity:.35,translate:'0 3px'},{opacity:1,translate:'0 0'}],185);
    if(i>=0)pulse(dots.children[i],[{scale:1},{scale:3.5,opacity:.75},{scale:1}],300);
  }
  last=i;
  [...labels.children].forEach((b,j)=>b.setAttribute('aria-pressed',String(i===j)));
  tip.textContent=tr(i<0?'跟随模型默认设置':supported[i].desc||name);
 }
 let next=null;
 async function save(id){
  if(saving){next=id;paint(id);return;}
  saving=true;paint(id);
  try{await apply(id);saved=id;}catch(e){paint(saved);tip.textContent=e.message;}
  finally{saving=false;if(next!==null){const id=next;next=null;save(id);}}
 }
 range.oninput=()=>paint(supported[Number(range.value)].id);
 range.onclick=()=>{if(last===-1)save(supported[0].id);};
 range.onchange=()=>save(supported[Number(range.value)].id);
 range.disabled=supported.length===1;
 range.addEventListener('pointerdown',()=>track.classList.add('pressed'));
 for(const event of ['pointerup','pointercancel','lostpointercapture','blur']){
   range.addEventListener(event,()=>{track.classList.remove('pressed');if(event==='pointercancel')paint(saved);});
 }
 track.append(fill,dots,knob,range);card.append(track,labels,tip);paint(value);return card;
}
async function open({group,openModal,insert,extensions,choices,initial='personal',confirmAction,api=window.api,remote=false}){
 const body=el('div','wb'),tabs=line(),main=el('section','wb-main'),error=hint('');
 error.classList.add('wb-notice');error.setAttribute('role','status');
 let cleanup=()=>{},epoch=0;
 const close=openModal(group?ui('群聊工作台'):ui('我的工作台'),body,{width:590,onClose:()=>{epoch++;cleanup();}});
 const actions={};
 const go=async key=>{
  cleanup();cleanup=()=>{};const v=++epoch;error.textContent='';
  for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.tab===key));
  const page=el('div','wb-page');main.replaceChildren(page);
  try{await actions[key](page,fn=>{if(epoch===v)cleanup=fn;else fn();});}catch(e){if(epoch===v)error.textContent=e.message;}
 };
 function tab(key,text,fn){
  actions[key]=fn;const b=button(text,()=>go(key),'wb-tab');b.dataset.tab=key;tabs.append(b);
 }
 function use(text){insert(text);close();}
 async function personal(page){
  const view=epoch,p=await api.personal('read');
  if(view!==epoch)return;
  const memo=field(p.profile,ui('例如，喜欢简短中文、看重实测、电商运营优先列出成本和毛利。'),true);
  memo.maxLength=4000;
  const single=check(ui('用于单聊'),p.single),groups=check(ui('用于群聊'),p.group),count=check(ui('记录用量'),p.count);
  page.append(el('b','',ui('我的偏好')),memo,line(single,groups,count),
   hint(ui('勾选后，偏好文字会随新请求交给对应助手，包括第三方模型。不要填写密码或密钥。用量仅在本机按天计数。')),
   line(button(ui('保存偏好'),async()=>{
    await api.personal('profile',{previous:p.profile,previousSingle:p.single,previousGroup:p.group,previousCount:p.count,profile:memo.value,single:single.firstChild.checked,group:groups.firstChild.checked,count:count.firstChild.checked});
    if(view!==epoch)return;
    await go('personal');if(epoch===view+1)error.textContent=ui('已保存');
   },'btn primary'),button(ui('转为技能'),()=>editor({text:memo.value})),button(ui('清除个人记录'),async()=>{
    if(await confirmAction(ui('清除偏好、技能、用量和成员思考档位？'))){await api.personal('erase');await go('personal');}
   })));
 }
 function editor(s={}){
  const view=++epoch;
  const title=field(s.title,ui('技能名')),text=field(s.text,ui('可重复使用的步骤和交付要求'),true);
  const wrapper=el('div','wb-page');wrapper.append(title,text,line(button(ui('保存技能'),async()=>{
   await api.personal('skill',{...s,title:title.value,text:text.value});if(view===epoch)await go('skills');
  },'btn primary'),button(ui('取消'),()=>go('skills'))));main.replaceChildren(wrapper);title.focus();
 }
 if(group){
  tab('members',ui('思考强度'),async page=>{
   const rows=await api.personal('efforts',{groupId:group.id});
   for(const row of rows){
    page.append(el('b','',row.name),slider({label:row.label,value:row.current,choices:choices.filter(o=>row.allowed.includes(o.id)),
     apply:value=>api.personal('effort',{groupId:group.id,memberId:row.id,ref:row.ref,value})}));
   }
  });
  tab('tools',ui('工具与插件'),(page,onClose)=>tools(page,onClose,group,use,remote?null:()=>{close();extensions();},api));
 }
 if(!remote){
 tab('personal',ui('个人偏好'),personal);
 tab('skills',ui('我的技能'),async page=>{
  const p=await api.personal('read');
  page.append(line(button(ui('新建技能'),()=>editor(),'btn primary'),button(ui('从偏好创建'),()=>editor({text:p.profile}))),hint(ui('技能是你保存的工作步骤。插入草稿后可以修改，发送前不会交给助手。')));
  for(const s of p.skills){
   const row=el('div','wb-record');
   row.append(el('b','',s.title),hint(s.text.slice(0,150)),line(button(ui('插入草稿'),()=>use(s.text)),button(ui('编辑'),()=>editor(s)),button(ui('删除'),async()=>{if(await confirmAction(ui('删除这条技能？'))){await api.personal('deleteSkill',s);await go('skills');}})));
   page.append(row);
  }
 });
 tab('usage',ui('使用情况'),async page=>{
  const p=await api.personal('read'),sum=new Map();
  for(const s of p.stats){const k=s.kind+' · '+s.model;sum.set(k,(sum.get(k)||0)+s.n);}
  page.append(el('b','',ui('最近 30 天 · {count} 次',{count:p.stats.reduce((n,x)=>n+x.n,0)})),hint((p.count?ui('已开启'):ui('记录已关闭'))+ui('。单聊按发送、群聊按成员回复、工具按工作台调用计数，不保存聊天内容。')));
  for(const [k,n] of [...sum].sort((a,b)=>b[1]-a[1])){const row=line(el('span','',k),el('b','',ui('{count} 次',{count:n})));row.classList.add('wb-between');page.append(row);}
  page.append(line(button(ui('记录设置'),()=>go('personal')),button(ui('清空统计'),async()=>{if(await confirmAction(ui('清空使用统计？'))){await api.personal('clearStats');await go('usage');}})));
 });
 tab('release',ui('应用更新'),async page=>{
  const state=await api.appRelease('state');
  const source=field(state.url,ui('发布地址（HTTPS）')),enabled=check(ui('启动时自动检查并准备更新'),state.enabled);
  const status=hint(state.message||ui('还未配置更新来源。'));
  page.append(el('b','',[state.appName,state.version].filter(Boolean).join(' · ')),source,enabled,hint(ui('同一大版本优先只下载变化的文件。跨大版本或缺少适用的增量包时下载整包。验签后在退出时切换，保留上一版、对话和设置。')),status,
    line(button(ui('保存设置'),async()=>{status.textContent=(await api.appRelease('save',{url:source.value,enabled:enabled.firstChild.checked})).message;}),
    button(ui('检查并下载'),async()=>{status.textContent=ui('正在检查…');status.textContent=(await api.appRelease('check')).message;}),
    button(ui('完整更新'),async()=>{if(await confirmAction(ui('完整下载应用并在退出时切换？此操作保留本地数据。'))){status.textContent=ui('正在检查…');status.textContent=(await api.appRelease('full')).message;}})));
 });
 }
 body.append(tabs,main,error);await go(initial);
}
async function tools(page,onClose,group,use,manage,api){
 let session=null,opening=null,closed=false,version=0;
 const send=data=>api.deskTool({...data,groupId:group.id});
 const end=()=>{const id=session?.id||opening;if(id)send({op:'end',id}).catch(()=>{});session=null;opening=null;};
 onClose(()=>{closed=true;version++;api.invalidate?.();end();});
 const servers=await send({op:'list'}),box=el('div','wb-page'),bar=line();
 page.append(hint(manage?ui('选一个已启用的 MCP。结果先显示在本机，只有插入草稿并发送后才会交给群成员。'):ui('选择电脑上已启用的工具。连接和执行都需要在电脑确认，结果会返回此网页。请核对后再插入群聊。')),bar);
 if(manage)page.append(button(ui('管理插件'),manage));
 page.append(box);
 for(const key of servers){
  const label=({builtin_browser:ui('内置浏览器'),window:ui('窗口与屏幕'),mac:ui('Mac 自动化'),computer:ui('电脑控制'),browser:ui('浏览器')})[key]||key;
  bar.append(button(label,async()=>{
   end();api.invalidate?.();const rev=++version;box.replaceChildren(hint(manage?ui('正在连接…'):ui('请在电脑上确认连接…')));
   let opened;
   opening=crypto.randomUUID();
   try{opened=await send({op:'start',id:opening,server:key});}catch(e){if(!closed&&rev===version)box.replaceChildren(hint(e.message));return;}
   if(closed||version!==rev){send({op:'end',id:opened.id}).catch(()=>{});return;}
   opening=null;session=opened;
   const select=el('select'),form=el('div','wb-page'),out=el('div','wb-result');
   const names={list_apps:ui('列出应用'),list_windows:ui('选择窗口'),read_window:ui('读取窗口控件'),screenshot:ui('截取当前窗口'),press:ui('操作指定控件'),set_text:ui('填写指定字段')};
   for(const tool of session.tools)select.add(new Option(key==='window'?names[tool.name]||tool.name:tool.name,tool.name));
   function render(preset={}){
    const tool=opened.tools.find(t=>t.name===select.value);form.replaceChildren();
    if(!tool)return;
    const params=tool.fields.map(f=>{
      const input=field(preset[f.key]??'',f.key+(f.required?' *':'')+' · '+f.type);form.append(input);return [f,input];
    });
    form.append(button(ui('执行一次'),async()=>{
     const args=Object.create(null);
     for(const [f,input] of params){
       if(!input.value){if(f.required)throw Error(ui('请填写 {field}',{field:f.key}));continue;}
       const types=Array.isArray(f.type)?f.type:[f.type];
       try{args[f.key]=types.includes('string')?input.value:JSON.parse(input.value);}
       catch{throw Error(ui('请检查 {field} 的格式，需要有效的 JSON。',{field:f.key}));}
     }
     if(!manage)out.replaceChildren(hint(ui('请在电脑上确认本次操作…')));
     let result;
     try{result=await send({op:'call',id:opened.id,tool:tool.name,args,server:key});}
     catch(e){if(!closed&&rev===version)out.replaceChildren(hint(e.message));return;}
     if(closed||version!==rev)return;
     const text=field(result.text,ui('本机预览'),true);out.replaceChildren(hint(result.isError?ui('工具返回错误'):ui('结果预览，可删减后插入群聊')),text);
     if(result.image){const img=el('img');img.src=result.image;img.onclick=()=>window.CrabImageViewer.open(img.src,ui('窗口截图'));out.append(img);}
     if(key==='window'&&['list_apps','list_windows'].includes(tool.name)){
      try{for(const entry of JSON.parse(result.text).slice(0,60)){
        const next=entry.window?'read_window':'list_windows';
        const pick=name=>{select.value=name;render(entry);};
        const row=line(button(entry.name||entry.title||entry.bundle_id||ui('未命名窗口'),()=>pick(next)));
        if(entry.window)row.append(button(ui('截图'),()=>pick('screenshot')));
        out.append(row);
      }}catch{}
     }
     out.append(button(ui('插入群聊草稿'),()=>use(text.value)));
    },'btn primary'));
   }
   select.onchange=()=>render();box.replaceChildren(select,form,out);render();
  }));
 }
 if(!servers.length)box.append(hint(ui('还没有可用工具，请先在插件与扩展中启用。')));
}
window.CrabWorkbench={slider,open};
})();
