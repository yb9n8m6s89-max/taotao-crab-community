/* 手机工作区、对话与定时任务：只管理元数据，写操作等待可靠协议就绪。 */
window.createMobileManagement = function(host) {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const {$,h,icon,state,request,canSend,canMutate,toast}=host;
  const pages=new Map(),drafts=new Map();let dialogSerial=0;let allWorkspaces=false;try{allWorkspaces=localStorage.getItem('tt.allWorkspaces')==='1';}catch{}
  const getAllWorkspaces=()=>allWorkspaces;
  function setAllWorkspaces(on){
    allWorkspaces=!!on;
    try{localStorage.setItem('tt.allWorkspaces',allWorkspaces?'1':'0');}catch{}
    const btn=$('#all-workspaces-toggle');
    if(btn){btn.setAttribute('aria-checked',String(allWorkspaces));btn.classList.toggle('on',allWorkspaces);}
    if(allWorkspaces&&enabled()&&canSend()){
      for(const w of state.workspaces||[])if(w?.cwd&&!pages.has(w.cwd))loadSessions(false,w.cwd);
    }
    renderSidebar();
  }
  const enabled=()=>host.demo||state.capabilities?.management===1;
  const cwd=()=>state.selectedWorkspace||state.active?.cwd||state.workspace;
  const same=(a,b)=>a?.sessionId===b.id&&a.cwd===b.cwd;
  const workspaceName=path=>state.workspaces?.find(w=>w.cwd===path)?.name||String(path||'').split('/').filter(Boolean).at(-1)||tr('工作区');
  const date=value=>value?new Date(value).toLocaleString(document.documentElement.lang,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}):tr('尚未运行');
  function chooseWorkspace(value) {
    if(!state.workspaces?.some(w=>w.cwd===value))return;
    if(state.active&&!state.active.key&&!state.active.sessionId)drafts.set(state.active.cwd||cwd(),state.active);
    state.selectedWorkspace=value;
    const c=drafts.get(value)||host.createConv({cwd:value,loaded:true});drafts.set(value,c);host.selectConv(c);loadSessions();
  }
  function receiveState(packet) {
    state.capabilities=packet.capabilities||{};
    state.workspaces=(Array.isArray(packet.workspaces)?packet.workspaces:[]).filter(w=>typeof w?.cwd==='string'&&typeof w.name==='string');
    const allowed=new Set(state.workspaces.map(w=>w.cwd));
    for(const path of pages.keys())if(!allowed.has(path))pages.delete(path);
    for(const path of drafts.keys())if(!allowed.has(path))drafts.delete(path);
    for(const [path,page] of pages){const updates=(Array.isArray(packet.sessions)?packet.sessions:[]).filter(s=>s&&s.cwd===path&&typeof s.id==='string');const merged=new Map(page.items.map(s=>[s.id,s]));for(const update of updates)merged.set(update.id,{...merged.get(update.id),...update});page.items=[...merged.values()];}
    if(!state.workspaces.some(w=>w.cwd===state.selectedWorkspace))state.selectedWorkspace=packet.currentWorkspace||packet.workspace||'';
    $('#workspace-controls').hidden=!enabled();$('#phone-schedules').hidden=!enabled();
    const select=$('#phone-workspace');select.replaceChildren(...state.workspaces.map(w=>h('option',{value:w.cwd,text:()=>(w.name)})));select.value=cwd();select.disabled=!canSend();
    if(enabled()&&canSend()){
      if(!pages.has(cwd()))loadSessions(false,cwd());
      if(allWorkspaces)for(const w of state.workspaces||[])if(w?.cwd&&!pages.has(w.cwd))loadSessions(false,w.cwd);
    }
  }
  function selected(c) {
    if(enabled()&&c.cwd&&state.workspaces.some(w=>w.cwd===c.cwd))state.selectedWorkspace=c.cwd;
    $('#phone-workspace').value=cwd();
  }
  function loadSessions(more=false,targetPath=cwd()) {
    if(!enabled()||!canSend()||!targetPath)return;
    const path=targetPath,previous=pages.get(path);
    if(previous?.loading)return;
    const page=previous||{items:[],cursor:null};const cursor=more?page.cursor:null;
    if(more&&!cursor)return;
    const token={};Object.assign(page,{loading:true,error:'',token});pages.set(path,page);host.renderSidebar();
    request('sessions',{cwd:path,...(cursor?{cursor}:{})},(error,packet)=>{
      if(pages.get(path)?.token!==token)return;page.loading=false;
      if(error)page.error=error;
      else if(packet.cwd!==path||!Array.isArray(packet.sessions))page.error=tr('历史列表返回不完整，请重试');
      else {
        const incoming=packet.sessions.filter(s=>s&&s.cwd===path&&typeof s.id==='string');
        page.items=[...new Map([...(more?page.items:[]),...incoming].map(s=>[s.id,s])).values()];
        page.cursor=typeof packet.nextCursor==='string'&&packet.nextCursor!==cursor?packet.nextCursor:null;
      }
      if(allWorkspaces||cwd()===path)host.renderSidebar();
    });
  }
  function currentSessions(){
    if(allWorkspaces){
      const merged=new Map();
      for(const p of pages.values())for(const s of p.items)if(s&&s.id)merged.set((s.cwd||'')+'\0'+s.id,s);
      for(const s of state.sessions||[])if(s&&s.id)merged.set((s.cwd||'')+'\0'+s.id,{...merged.get((s.cwd||'')+'\0'+s.id),...s});
      return [...merged.values()];
    }
    return enabled()?(pages.get(cwd())?.items||state.sessions.filter(s=>s.cwd===cwd())):state.sessions;
  }
  function openSession(meta) {
    const c=[...state.convs.values()].find(c=>same(c,meta))||host.createConv({sessionId:meta.id,title:meta.title,cwd:meta.cwd,loaded:host.demo});
    host.selectConv(c);host.openConv(c);
  }
  function row(meta,historical) {
    const c=historical?null:meta,sid=historical?meta.id:meta.sessionId,path=meta.cwd||state.workspace;
    const selected=state.active===c||(sid&&state.active?.sessionId===sid&&state.active.cwd===path);
    const detail=meta.running?(meta.phase||tr('小螃蟹正在工作'))+' · '+workspaceName(path):historical?date(meta.mtime):workspaceName(path);
    const button=h('button',{class:'conv-item'+(selected?' selected':''),onclick:()=>historical?openSession(meta):host.selectConv(c)},meta.running?h('span',{html:window.crab('working'),'aria-hidden':'true'}):icon(meta.pinned?'pin':historical?'clock':'newChat'),h('span',{class:'conv-copy'},h('b',{text:()=>(meta.title||tr("未命名对话"))}),h('small',{text:()=>(meta.running?messageUI(meta.phase||'小螃蟹正在工作')+' · '+workspaceName(path):historical?(allWorkspaces?date(meta.mtime)+' · '+workspaceName(path):date(meta.mtime)):workspaceName(path))})),meta.unread||meta.permIds?.size?h('i',{class:'conv-pending','aria-label':()=>(tr("有新消息"))}):null);
    if(!sid||!enabled())return button;
    return h('div',{class:'conversation-row'},button,h('button',{type:'button',class:'session-more','aria-label':()=>(tr("管理对话：")+(meta.title||tr("未命名对话"))),onclick:()=>openActions({id:sid,cwd:path,title:meta.title,pinned:meta.pinned||state.sessions.find(s=>s.id===sid&&s.cwd===path)?.pinned})},icon('more')));
  }
  function renderSidebar() {
    const query=$('#session-search').value.trim().toLocaleLowerCase(),matches=item=>String(item.title||tr('未命名对话')).toLocaleLowerCase().includes(query);
    const all=[...state.convs.values()],running=all.filter(c=>c.running&&matches(c)),idle=all.filter(c=>!c.running&&(!enabled()||allWorkspaces||c.cwd===cwd())&&matches(c));
    const current=$('#conversations');current.replaceChildren();
    if(running.length)current.append(h('h4',{class:'session-group',text:()=>(tr("进行中 · ")+running.length)}),...running.map(c=>row(c,false)));
    current.append(...idle.map(c=>row(c,false)));if(!running.length&&!idle.length)current.append(h('div',{class:'list-empty',text:()=>(query?tr("没有匹配的当前对话"):tr("还没有对话，从一句话开始。"))}));
    const sessions=currentSessions().filter(s=>!all.some(c=>same(c,s))&&matches(s)).sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned)||new Date(b.mtime)-new Date(a.mtime));
    const root=$('#sessions');root.replaceChildren();
    const today=new Date();today.setHours(0,0,0,0);const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1);const week=new Date(today);week.setDate(week.getDate()-7);
    const groups=new Map([['置顶',[]],['今天',[]],['昨天',[]],['最近 7 天',[]],['更早',[]]]);
    for(const session of sessions){const time=new Date(session.mtime);groups.get(session.pinned?'置顶':time>=today?'今天':time>=yesterday?'昨天':time>=week?'最近 7 天':'更早').push(session);}
    for(const [label,entries] of groups)if(entries.length)root.append(h('h4',{class:'session-group',text:()=>tr(label)}),...entries.map(s=>row(s,true)));
    const page=enabled()&&pages.get(cwd());
    if(page?.loading)root.append(h('div',{class:'list-empty',role:'status',text:()=>(tr("正在加载历史…"))}));
    else if(page?.error)root.append(h('button',{class:'notice',text:()=>(messageUI(page.error)+tr(" · 重试")),onclick:()=>loadSessions(!!page.cursor)}));
    else if(!sessions.length)root.append(h('div',{class:'list-empty',text:()=>(query?tr("没有匹配的历史记录"):tr("历史对话会出现在这里"))}));
    $('#load-more-sessions').hidden=!page?.cursor;$('#load-more-sessions').disabled=!!page?.loading;
  }
  function showDialog(title) {
    const serial=++dialogSerial,dialog=$('#management-dialog');dialog.replaceChildren();
    const close=h('button',{type:'button',class:'icon-btn','aria-label':()=>(tr("关闭")),onclick:()=>dialog.close()},icon('x'));
    const body=h('div',{class:'management-body'}),error=h('p',{class:'form-error',role:'alert'});
    dialog.append(h('div',{class:'option-heading'},h('h2',{text:()=>tr(title)}),close),body,error);if(!dialog.open)dialog.showModal();
    return {dialog,body,error,serial,current:()=>dialogSerial===serial&&dialog.open};
  }
  function updateSession(meta,patch,remove=false) {
    for(const page of pages.values())page.items=page.items.flatMap(s=>s.id===meta.id&&s.cwd===meta.cwd?(remove?[]:[{...s,...patch}]):[s]);
    state.sessions=state.sessions.flatMap(s=>s.id===meta.id&&s.cwd===meta.cwd?(remove?[]:[{...s,...patch}]):[s]);
    for(const [key,c] of state.convs)if(same(c,meta)){if(remove){state.convs.delete(key);if(state.active===c)host.selectConv(host.createConv({cwd:meta.cwd,loaded:true}));}else Object.assign(c,patch);}
    host.renderSidebar();host.renderHeader();
  }
  function openActions(meta) {
    const view=showDialog(tr('管理对话')),title=h('input',{id:'session-title-input',class:'text-input',value:meta.title||'',maxlength:240,'aria-label':()=>(tr("对话标题"))});
    let pending=false;
    const action=(kind,extra={})=>{
      if(pending||!canMutate()){if(!canMutate())bindUI(view.error,"textContent",()=>(tr("等待可靠连接就绪后再操作")));return;}
      const fields={cwd:meta.cwd,sessionId:meta.id,action:kind,...extra};
      if(kind==='rename'){fields.title=title.value.trim();if(!fields.title||Array.from(fields.title).length>120){bindUI(view.error,"textContent",()=>(tr("标题需要 1–120 个字")));return;}}
      pending=true;view.error.textContent='';view.body.querySelectorAll('button').forEach(b=>b.disabled=true);
      request('session_action',fields,(error,ack)=>{
        pending=false;
        if(ack?.needsTerminalConfirmation){if(view.current())confirmDelete(true);return;}
        if(error){if(view.current()){bindUI(view.error,'textContent',()=>messageUI(error));view.body.querySelectorAll('button').forEach(b=>b.disabled=!canMutate());}return;}
        updateSession(meta,kind==='rename'?{title:fields.title}:kind==='pin'?{pinned:fields.pinned}:{},kind==='delete');
        if(view.current())view.dialog.close();toast(()=>(kind==='delete'?tr("对话已移到废纸篓"):tr("已保存")));
      });
    };
    const confirmDelete=terminal=>{
      view.body.replaceChildren(h('p',{text:()=>(terminal?tr("终端仍在运行，继续删除会先停止终端。确认停止终端并删除对话？"):tr("对话记录会移到电脑废纸篓，确认删除？"))}),h('p',{class:'management-context',text:()=>(meta.title||tr("未命名对话"))}),h('button',{type:'button',class:'btn danger','data-confirm-delete':'true',disabled:!canMutate(),text:()=>(terminal?tr("停止终端并删除"):tr("确认删除")),onclick:()=>action('delete',{confirmed:true,...(terminal?{stopTerminals:true}:{})})}),h('button',{type:'button',class:'btn',text:()=>(tr("取消")),onclick:()=>view.dialog.close()}));
    };
    const button=(kind,label,onclick,css='btn')=>h('button',{type:'button',class:css,'data-session-action':kind,disabled:!canMutate(),text:()=>tr(label),onclick});
    view.body.append(h('p',{class:'management-context',text:()=>(workspaceName(meta.cwd))}),h('label',{class:'management-title'},h('span',{text:()=>(tr("标题"))}),title),button('rename',"保存标题",()=>action('rename')),button('pin',meta.pinned?tr('取消置顶'):tr('置顶对话'),()=>action('pin',{pinned:!meta.pinned})),button('delete',"删除对话",()=>confirmDelete(false),'btn danger'));
    if(!canMutate())bindUI(view.error,"textContent",()=>(tr("等待可靠连接就绪后再操作")));
  }
  function openSchedules() {
    const view=showDialog(tr('定时任务'));bindUI(view.body,"textContent",()=>(tr("正在加载…")));
    request('schedules',{},(error,packet)=>{
      if(!view.current())return;
      if(error){bindUI(view.error,'textContent',()=>messageUI(error));view.body.replaceChildren(h('button',{class:'btn',text:()=>(tr("重试")),onclick:openSchedules}));return;}
      view.body.replaceChildren();const items=Array.isArray(packet.items)?packet.items:[];
      if(!items.length)bindUI(view.body,"textContent",()=>(tr("电脑还没有定时任务")));
      for(const item of items){
        const status=item.running?tr('正在运行'):item.enabled?tr('已启用'):tr('已停用');
        const run=h('button',{type:'button',class:'btn','data-run-schedule':item.id,disabled:item.running||!canMutate(),text:()=>(item.running?tr("运行中"):tr("立即运行")),onclick:()=>{
          if(!canMutate()||run.disabled)return;run.disabled=true;view.error.textContent='';
          request('schedule_run',{id:item.id},error=>{if(!view.current())return;if(error){bindUI(view.error,'textContent',()=>messageUI(error));run.disabled=false;}else{bindUI(run,"textContent",()=>(tr("已发起")));toast(()=>(tr("任务已发起")));}});
        }});
        view.body.append(h('article',{class:'phone-schedule'},h('h3',{text:()=>(item.name||tr("未命名任务"))}),h('p',{text:()=>(workspaceName(item.cwd)+' · '+messageUI(status))}),h('p',{text:()=>((({hourly:tr("每小时"),weekdays:tr("工作日"),daily:tr("每天"),weekly:tr("每周"),once:tr("单次")})[item.repeat]||tr("定时"))+' '+(item.date||'')+' '+(item.time||''))}),h('p',{text:()=>(tr("上次：")+date(item.lastRun)+(item.lastStatus?' · '+({ok:tr("完成"),success:tr("完成"),error:tr("失败"),running:tr("运行中"),interrupted:tr("已中断")}[item.lastStatus]||tr("待核对")):''))}),item.lastSummary?h('p',{text:()=>(item.lastSummary)}):null,run));
      }
    });
  }
  $('#phone-workspace').addEventListener('change',event=>chooseWorkspace(event.target.value));$('#load-more-sessions').addEventListener('click',()=>loadSessions(true));$('#phone-schedules').addEventListener('click',openSchedules);
  $('#management-dialog').addEventListener('close',()=>dialogSerial++);
  return {cwd,receiveState,selected,renderSidebar,loadSessions,openActions,openSchedules,getAllWorkspaces,setAllWorkspaces};
};
