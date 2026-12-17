'use strict';
/* Group chat runs on the paired computer. Only poll while its view is open. */
window.createRemoteGroupChat = function ({request, toast, tr, renderMarkdown, closeDrawer, supported, enhanced, deskEnabled, uploadOptions, groupDictate, getWorkspace, getConnection, download, downloadPanel}) {
  const root = document.getElementById('group-chat-view');
  const buttons = Array.from(document.querySelectorAll('[data-group-open]'));
  const runIds = new Map();
  let view, dialog, timer, serial = 0, authGeneration = 0, pollFailed = false;
  let visibilityGeneration = 0;
  document.addEventListener('visibilitychange', () => { if (document.hidden) visibilityGeneration++; });
  const pendingRuns = new Map();
  const resolveText = value => typeof value === 'function' ? value() : String(value || '');

  function rpc(action, payload = {}, timeout = 20000, valid = () => true) {
    if (!supported()) return Promise.reject(new Error(tr('电脑未连接，请稍后再试')));
    const generation = authGeneration;
    const connection = getConnection(), visibility = visibilityGeneration, opened = serial;
    return new Promise((resolve, reject) => {
      const reply = (error, packet) => {
        if (generation !== authGeneration || connection !== getConnection()) return reject(new Error(tr('登录已变化，操作结果未确认，请先核对')));
        if (error || !packet?.ok) return reject(new Error(error || packet?.error || tr('操作失败')));
        resolve(packet.data);
      };
      request('desktop_panel', {action:'group.' + action, payload}, (error, packet) => {
        if (error || !packet?.ok || typeof packet.data?.groupApproval !== 'string') return reply(error,packet);
        if (generation !== authGeneration || connection !== getConnection() || visibility !== visibilityGeneration || opened !== serial || !valid() || document.hidden || !supported()) {
          return reject(new Error(tr('电脑未确认，请恢复连接后重试')));
        }
        request('desktop_panel',{action:'group.confirm',payload:{groupApproval:packet.data.groupApproval}},reply,20000);
      }, timeout);
    });
  }

  async function startRun(action, payload) {
    const owner = {};
    pendingRuns.set(payload.groupId,owner);
    try { return await rpc(action,payload,120000); }
    finally { if (pendingRuns.get(payload.groupId) === owner) pendingRuns.delete(payload.groupId); }
  }
  const hasWork = () => !!enhanced?.() && supported();
  let binary;
  const transfers = new Map();
  function cancelTransfers() {
    for (const [item,job] of transfers) {
      binary?.cancel(item);
      job.reject(Error(tr('附件上传已停止，请重新添加文件')));
    }
    transfers.clear();
  }
  function uploadFile(file) {
    if (!hasWork() || !uploadOptions?.canSend() || typeof window.createBinaryUploadClient !== 'function') throw Error(tr('请更新并连接电脑后上传群聊附件'));
    binary ||= window.createBinaryUploadClient({...uploadOptions,
      onComplete(item,proof) {
        transfers.get(item)?.resolve(proof);
        transfers.delete(item);
      },
      onChange(item) {
        if (item.status !== 'failed') return;
        transfers.get(item)?.reject(Error(item.error || tr('附件上传失败')));
        transfers.delete(item);
      }
    });
    const item = {file,name:file.name || tr('未命名文件'),size:file.size};
    return new Promise((resolve,reject) => {
      transfers.set(item,{resolve,reject});
      binary.start(item).catch(error=>{ transfers.delete(item); reject(error); });
    });
  }
  async function groupAttach(groupId, files) {
    const selected = Array.from(files || []);
    if (!selected.length || selected.length > 10) throw Error(tr('每次可添加 1 到 10 个附件'));
    for (const file of selected) {
      if (/^(?:\.env|id_(?:rsa|ed25519|ecdsa|dsa)|helpers\.json|config\.json|credentials\.json|\.npmrc|\.netrc)|\.(?:pem|key)$/i.test(file.name)) throw Error(tr('敏感文件不能作为群聊附件'));
      if (!Number.isSafeInteger(file.size) || file.size < 0 || file.size > 500*1024*1024) throw Error(file.name + tr(' 超过 500 MB，请选择较小的文件'));
    }
    const opened = serial, connection = getConnection(), generation = authGeneration;
    const checkCurrent = () => {
      if (serial !== opened || getConnection() !== connection || generation !== authGeneration || !hasWork()) throw Error(tr('连接或群聊已变化，请重新添加附件'));
    };
    const proofs = [];
    for (const file of selected) {
      checkCurrent();
      proofs.push(await uploadFile(file));
    }
    checkCurrent();
    return rpc('attach',{groupId,proofs},120000);
  }
  function openWorkbench(group) {
    const ticket=serial, generation=authGeneration, connection=getConnection();
    let revision=0,closed=false;
    const current=()=>!closed && ticket===serial && generation===authGeneration && connection===getConnection() &&
      root.open && root.dataset.groupId===group.id && supported() && deskEnabled?.();
    const send=async(action,data)=>{
      const release=action==='tools' && data.op==='end';
      if(!current()&&!release)throw Error(tr('请重新连接已配对的电脑'));
      if(generation!==authGeneration||connection!==getConnection())return;
      const rev=revision;
      const reply=await rpc(action,{...data,groupId:group.id},120000,()=>current()&&rev===revision);
      if(!release&&!current()&&action!=='tools')throw Error(tr('请重新连接已配对的电脑'));
      return reply;
    };
    const choices=['none','minimal','low','medium','high','xhigh','max'].map((id,i)=>({id,name:tr(['关闭思考','极低','低','中','高','超高','极限'][i])}));
    return window.CrabWorkbench.open({group,choices,initial:'members',remote:true,
      openModal:(title,body,options)=>openModal(title,body,{onClose:()=>{closed=true;options.onClose();}}),
      api:{personal:send,deskTool:data=>send('tools',data),invalidate:()=>{revision++;}},
      insert:text=>{
        const input=root.querySelector('.gc-input-box textarea');
        if(!current()||!input||input.disabled||input.readOnly)throw Error(tr('群聊已变化，请刷新后再操作'));
        input.value+=(input.value?'\n':'')+text;
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }
    });
  }
  const api = {
    get openWorkbench(){return deskEnabled?.() && window.CrabWorkbench ? openWorkbench : undefined;},
    groupWorkAvailable:hasWork,groupAttach,groupDictate,
    groupDeleteMessage:(groupId,messageId)=>rpc('delete-message',{groupId,messageId},120000),
    localArtifacts:false,
    groupList:() => rpc('list'),
    groupRolesList:() => rpc('roles.list'),
    groupEngines:() => rpc('engines'),
    async groupMessages(id) {
      const snapshot = await rpc('messages', {id});
      if (!Array.isArray(snapshot?.messages)) throw new Error(tr('操作失败'));
      if (snapshot.running && snapshot.runId) runIds.set(id, snapshot.runId);
      else runIds.delete(id);
      if (pendingRuns.has(id) && !snapshot.running) return {...snapshot, running:true, awaitingApproval:true};
      return snapshot;
    },
    groupCreate:input => rpc('create', input),
    groupUpdate:(id, patch) => rpc('update', {id,patch}),
    groupSend:payload => {
      if (!hasWork() && (payload.attachments?.length || payload.dispatch || payload.assignments?.length)) throw Error(tr('请更新电脑端后使用派工和附件'));
      return startRun('send',payload);
    },
    groupExecutePlan:payload => {
      if (!hasWork() && (payload.taskId || payload.memberId)) throw Error(tr('请更新电脑端后重试子任务'));
      return startRun('execute-plan', payload);
    },
    groupClear:id => rpc('clear', {id}, 120000),
    groupDelete:id => rpc('delete', {id}, 120000),
    async groupStop(id) {
      try {
        const runId = runIds.get(id);
        if (runId) await rpc('stop', {id,runId});
        else toast(tr('请在电脑上确认或拒绝本次请求。'));
      } catch (error) { toast(error.message); }
    },
  };

  function outputButton(value, group) {
    if (typeof value !== 'string' || !group?.cwd || !download) return null;
    const path = value.replace(/^(?:\.\/)+/, '');
    if (!path || /^(?:[a-z][\w+.-]*:|[\/~])|[\\\u0000-\u001f]/i.test(path) || path.split('/').some(part => part === '..' || part === '.')) return null;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn file-download';
    button.textContent = tr('下载');
    button.onclick = () => download(path,group.cwd);
    return button;
  }

  function groupMarkdown(body, text, group) {
    renderMarkdown(body,text);
    for (const link of body.querySelectorAll('a[href]')) {
      const href = link.getAttribute('href');
      if (/^(?:https?:|mailto:|#)/i.test(href)) continue;
      let button;
      try { button = outputButton(decodeURIComponent(href.split(/[?#]/)[0]),group); } catch {}
      link.removeAttribute('href');
      link.removeAttribute('target');
      if (button) link.after(button);
    }
  }

  function openModal(title, body, {onClose}={}) {
    const sheet = document.createElement('dialog');
    sheet.className = 'desktop-modal';
    const head = document.createElement('header');
    head.className = 'dp-head';
    const heading = document.createElement('h2');
    heading.textContent = resolveText(title);
    sheet.setAttribute('aria-label', heading.textContent);
    const close = document.createElement('button');
    close.className = 'btn';
    close.textContent = tr('关闭');
    close.onclick = () => sheet.close();
    head.append(heading, close);
    const content = document.createElement('div');
    content.className = 'dp-body';
    content.append(body);
    sheet.append(head,content);
    document.body.append(sheet);
    dialog = sheet;
    sheet.addEventListener('close', () => {
      if (sheet.open) return;
      onClose?.();
      if (dialog === sheet) dialog = null;
      sheet.remove();
    });
    sheet.showModal();
    return () => sheet.close();
  }

  // Reuse the same group view, polling ticket and draft across orientation changes.
  const wide = matchMedia('(min-width: 768px)');
  function positionGroup() {
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    if (root.open) root.close();
    document.body.classList.toggle('group-split', wide.matches);
    if (wide.matches) root.show();
    else root.showModal();
    if (focused?.isConnected) focused.focus({preventScroll:true});
    // Keep a nested member editor above the group when switching to a phone.
    if (dialog?.open && !wide.matches) {
      const active = dialog.querySelector(':focus');
      dialog.close();
      dialog.showModal();
      active?.focus({preventScroll:true});
    }
  }
  wide.addEventListener('change', () => {
    if (root.open) positionGroup();
  });
  function onClose() {
    document.body.classList.remove('group-split');
    for (const button of buttons) button.setAttribute('aria-expanded','false');
    serial++;
    cancelTransfers();
    clearTimeout(timer);
    if (dialog?.open) dialog.close();
    if (downloadPanel?.parentNode === root) document.body.append(downloadPanel);
    if (root.open) root.close();
  }
  function poll(ticket) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (serial !== ticket || root.hidden) return;
      if (!document.hidden && supported()) {
        try { await (view.refreshGroups ? view.refreshGroups() : view.syncMessages()); pollFailed = false; }
        catch (error) {
          if (ticket === serial && !pollFailed) toast(error.message);
          pollFailed = true;
        }
      }
      if (ticket === serial) poll(ticket);
    }, 1800);
  }
  async function open() {
    if (!supported()) return;
    if (root.open) { view?.close(); return; }
    closeDrawer();
    if (!view) {
      const content = document.createElement('div');
      content.className = 'group-chat-content';
      root.append(content);
      view = window.GroupChatUI.create({
        api,getWorkspace,toast,renderMarkdown:groupMarkdown,renderOutputAction:outputButton,renderInto:content,openModal,onClose,
        confirmDialog:(_title,question) => window.confirm(resolveText(question)),
      });
    }
    if (downloadPanel) root.append(downloadPanel);
    const ticket = ++serial;
    positionGroup();
    for (const button of buttons) button.setAttribute('aria-expanded','true');
    try {
      await view.open();
      if (ticket === serial) poll(ticket);
    } catch (error) {
      if (ticket === serial) { view.close(); toast(error.message); }
    }
  }
  root.addEventListener('cancel', event => { event.preventDefault(); view?.close(); });
  for (const button of buttons) {
    button.setAttribute('aria-controls',root.id);
    button.setAttribute('aria-expanded','false');
    button.addEventListener('click',open);
  }
  return {
    escape() {
      if (!root.open || dialog?.open) return false;
      view.close();
      return true;
    },
    updateAvailability() {
      const enabled = supported();
      for (const button of buttons) button.hidden = !enabled;
      if (!enabled) { cancelTransfers(); if (root.open) view?.close(); }
    },
    reset() {
      authGeneration++;
      cancelTransfers();
      view?.close();
      view = null;
      pendingRuns.clear();
      runIds.clear();
      pollFailed = false;
      root.replaceChildren();
    },
  };
};
