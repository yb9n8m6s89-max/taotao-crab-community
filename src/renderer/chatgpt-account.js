(function(root) {
  'use strict';
  function create({api,onChange,onChoose,getModel,createCliQuotaRow,tr = value => value,messageUI = tr}) {
    const section = document.createElement('section');
    section.className = 'set-card';
    section.style.marginTop = '12px';
    section.setAttribute('aria-label','ChatGPT');
    let busy = false, snapshot, error, cliQuotaRow;
    const el = (tag,css,text) => {
      const node = document.createElement(tag);
      if (css) node.className = css;
      if (text) node.textContent = text;
      return node;
    };
    const button = (label,click,pending=false) => {
      const node = el('button','chip-btn',tr(label));
      node.type = 'button';
      node.disabled = busy && !pending;
      node.onclick = click;
      return node;
    };
    let refreshPending = false;
    async function run(action,arg) {
      if (busy && action !== 'cancel') return;
      if (action === 'cancel') { await api.chatgptAccount('cancel'); return; }
      busy = true; error = '';
      const signing = ['login','add','consent'].includes(action);
      draw(signing);
      try {
        const target = ['login','consent','add','select','disconnect'].includes(action)
          ? {expectedProfileId:snapshot?.profileId ?? null,...(arg ? {profileId:arg}: {})} : undefined;
        snapshot = await api.chatgptAccount(action,target);
        error = snapshot.error || '';
        if (action !== 'status') await onChange?.(snapshot);
      } catch (e) { error = e.message; }
      finally {
        busy = false; draw(false);
        if (refreshPending) { refreshPending=false; if (section.isConnected) void run('status'); }
      }
    }
    function draw(signing) {
      section.replaceChildren();
      const row = el('div','set-row'), info = el('div','');
      info.append(el('b','',tr('ChatGPT 账户')));
      const s = snapshot;
      const identity = s?.identity?.email || s?.identity?.name || s?.profileLabel || '';
      const msg = signing ? '请在系统浏览器完成授权' : !s && busy ? '正在读取账户…' : s?.sharing ? '已授权使用 ChatGPT 套餐' : s?.status==='connected' ? '已登录，尚未授权套餐用量' : s?.status==='reauth_required' ? '需要重新登录' : '尚未连接';
      info.append(el('div','muted',tr(msg)+(identity?' · '+identity:'')));
      row.append(info);
      section.append(row);
      const controls = el('div','group-actions');
      controls.style.flexWrap='wrap';
      row.append(controls);
      if (signing) controls.append(button('取消',()=>run('cancel'),true));
      else {
        if (s?.status!=='connected') controls.append(button('Continue with ChatGPT',()=>run('login')));
        else if (!s.sharing) controls.append(button('授权使用套餐',()=>run('consent')));
        if (s?.profiles?.length) {
          const select = el('select','');
          select.setAttribute('aria-label',tr('已保存的 ChatGPT 账户'));
          select.disabled = busy;
          const placeholder = el('option','',tr('选择账户')); placeholder.value=''; select.append(placeholder);
          for (const p of s.profiles) {
            const item = el('option','',p.identity?.email || p.label);
            item.value=p.id;
            select.append(item);
          }
          select.value=s.profileId || '';
          select.onchange=()=>{
            if (!select.value) return;
            const p=s.profiles.find(p=>p.id===select.value);
            run(p?.pending?'login':'select',select.value);
          };
          controls.append(select,button('添加账户',()=>run('add')));
        }
        if (s?.status==='connected') controls.append(button('断开连接',()=>run('disconnect')));
      }
      if (s?.sharing && !signing) {
        const modelRow=el('div','set-row');
        modelRow.append(el('b','',tr('主模型')));
        const actions=el('div','group-actions');
        if (s.models.length) {
          const select=el('select','');
          select.setAttribute('aria-label',tr('ChatGPT 主模型'));
          for (const m of s.models) {
            const item=el('option','',m.name || m.id);
            item.value='ext:chatgpt-plan/'+m.id;
            select.append(item);
          }
          if (s.models.some(m=>getModel?.()==='ext:chatgpt-plan/'+m.id)) select.value=getModel();
          select.disabled=busy;
          actions.append(select,button('设为主模型',async()=>{
            try { await onChoose(select.value); draw(false); }
            catch(e){ error=e.message; draw(false); }
          }));
        } else actions.append(el('span','muted',tr('账户未返回可用模型')));
        actions.append(button('刷新模型和额度',()=>run('refresh')));
        modelRow.append(actions); section.append(modelRow);
        const quotaRow=el('div','set-row'), quotaInfo=el('div','');
        quotaInfo.append(el('b','',tr('ChatGPT 套餐额度')));
        for(const w of s.quota?.windows || []) {
          const reset=w.resetsAt?' · '+tr('重置时间')+' '+new Date(w.resetsAt*1000).toLocaleString(document.documentElement.lang||undefined):'';
          quotaInfo.append(el('div','muted',tr(w.label)+' · '+tr('已使用')+' '+w.usedPct+'% · '+tr('剩余 {0}%',{0:Number((100-w.usedPct).toFixed(8))})+reset));
        }
        if (s.quota?.error && s.quota.error!==error) quotaInfo.append(el('div','usage-warn',messageUI(s.quota.error)));
        if (s.quota?.notice) quotaInfo.append(el('div','muted',tr(s.quota.notice)));
        if (s.quota?.updatedAt) quotaInfo.append(el('small','muted',tr('更新时间')+' '+new Date(s.quota.updatedAt).toLocaleString(document.documentElement.lang||undefined)));
        quotaRow.append(quotaInfo,button('在 ChatGPT 查看用量',()=>api.chatgptAccount('usage')));
        section.append(quotaRow);
        if (!s.quota?.windows?.length && createCliQuotaRow) section.append(cliQuotaRow ||= createCliQuotaRow());
      }
      if(error) { const warning=el('div','usage-warn',messageUI(error)); warning.setAttribute('role','alert'); section.append(warning); }
    }
    function refresh() {
      if (!section.isConnected) return;
      if (busy) refreshPending=true;
      else void run('status');
    }
    const offChanged=api.onChatGPTChanged?.(refresh);
    root.addEventListener('focus',refresh);
    let mounted=false;
    const observer=new MutationObserver(()=>{
      if (section.isConnected) { mounted=true; return; }
      if (!mounted) return;
      observer.disconnect();
      offChanged?.();
      root.removeEventListener('focus',refresh);
    });
    observer.observe(document.body,{childList:true,subtree:true});
    void run('status');
    return section;
  }
  root.ChatGPTAccountPanel={create};
})(window);
