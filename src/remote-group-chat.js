'use strict';
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { resolveDirectAssignments } = require('./group-chat/orchestrator');
const { importGroupFiles, validateGroupAttachments } = require('./group-chat/attachments');

const idPattern = /^[\w-]{1,128}$/;
const memberFields = ['id','name','engineType','engineId','engineLabel','roleId','roleName','color','customPrompt','isLeader','canWrite','canGenerateImage'];
function pick(obj, fields) {
  return Object.fromEntries(fields.filter(k => obj?.[k] !== undefined).map(k => [k, obj[k]]));
}
function groupView(group) {
  return { ...pick(group, ['id','name','topic','cwd','executionMode','saveClaudeQuota','rounds','updatedAt','createdAt']), members: group.members.map(m => pick(m, memberFields)) };
}
function relativePath(value) {
  return typeof value === 'string' && value.length <= 4096 && !/^(?:[a-z][\w+.-]*:|[~/])|[\\\u0000-\u001f]/i.test(value) &&
    value.split('/').every(part => part && part !== '..' && part !== '.');
}
function evidenceView(evidence) {
  if (!evidence || typeof evidence !== 'object') return undefined;
  const files = Array.isArray(evidence.files) ? evidence.files : [];
  const tests = Array.isArray(evidence.tests) ? evidence.tests : [];
  return {passed:evidence.passed === true,reason:String(evidence.reason || '').slice(0,600),
    files:files.filter(f=>relativePath(f?.path)).slice(0,48).map(f=>pick(f,['path','status'])),
    tests:tests.slice(0,6).map(t=>({command:String(t.command || '').slice(0,300), code:t.code,reason:String(t.reason || '').slice(0,240), output:String(t.output || '').slice(-1600)}))};
}
function artifactsView(items) {
  return (Array.isArray(items) ? items : []).filter(a=>relativePath(a?.relPath)).slice(0,48).map(a=>pick(a,['type','relPath']));
}
function messageView(m) {
  const out = pick(m, ['id','role','memberId','senderName','roleName','color','engineLabel','kind','text','createdAt']);
  out.artifacts = artifactsView(m.artifacts);
  if (Array.isArray(m.attachments)) out.attachments=m.attachments.filter(a=>relativePath(a?.relPath)).map(a=>pick(a,['relPath','name','size']));
  if (m.plan) {
    out.plan = {...pick(m.plan, ['status','type','summary','goal','reviewer']), evidence:evidenceView(m.plan.evidence)};
    out.plan.tasks = (m.plan.tasks || []).map(t => ({
      ...pick(t, ['id','memberId','memberName','roleName','engineLabel','title','kind','prompt','status','resultText','reviewer','phase','round','stage','attempts']),
      authorId:typeof t.implementation?.memberId === 'string' ? t.implementation.memberId.slice(0,128) : undefined,
      reviewText:typeof t.reviewText === 'string' ? t.reviewText.slice(0,4000) : undefined,
      outputPath:relativePath(t.outputPath) ? t.outputPath : '', artifacts:artifactsView(t.artifacts), evidence:evidenceView(t.evidence)
    }));
  }
  return out;
}

function createRemoteGroupChat({ store, runner, workspace, currentWorkspace, allowsUnattendedTools, readOnlyAgent, confirm, makeRedactor, event, resolveUpload, tools, efforts, now = Date.now }) {
  const confirmations = new Map();
  const allowedActions = new Set(['tools','efforts','effort','list','get','engines','roles.list','messages','create','update','send','execute-plan','stop','clear','delete','attach','delete-message']);

  function getGroup(id) {
    const group = typeof id === 'string' && idPattern.test(id) && store.getGroup(id);
    if (!group || !group.cwd) throw Error('群聊不存在或工作区不可用');
    try { workspace(group.cwd, true); } catch { throw Error('群聊不存在或工作区不可用'); }
    return group;
  }

  function settings(input, creating) {
    const next = pick(input, ['name','topic','executionMode','saveClaudeQuota','rounds','members']);
    if (creating || input.cwd !== undefined) next.cwd = workspace(input.cwd || currentWorkspace());
    if (creating || input.members !== undefined) {
      const engines = runner.listAvailableEngines();
      if (!Array.isArray(input.members) || !input.members.length || input.members.length > 32 ||
          !input.members.every(m => engines.some(e => e.engineId === m?.engineId && e.engineType === m.engineType))) {
        throw Error('群成员需要从当前电脑已启用的助手中选择');
      }
      next.members = input.members.map(m => pick(m, memberFields));
    }
    return next;
  }

  function drop(record) {
    if (confirmations.get(record.groupId) !== record) return;
    confirmations.delete(record.groupId);
    clearTimeout(record.timer);
    record.controller.abort();
  }

  function disconnect({from, source}) {
    tools?.disconnect({from,source});
    for (const record of confirmations.values()) if (record.from === from && record.source === source) drop(record);
  }

  function reset() {
    tools?.reset();
    for (const record of confirmations.values()) drop(record);
  }

  async function handle(action, payload, checkConnection, peer) {
    checkConnection();
    if (action === 'confirm') {
      const record = [...confirmations.values()].find(r => r.token && r.token === payload.groupApproval && r.from === peer.from && r.source === peer.source);
      if (!record) throw Error('确认已失效，请刷新后重试');
      const commit = record.commit;
      drop(record); // Consume once before starting any work.
      return commit();
    }
    if (!allowedActions.has(action)) throw Error('未知群聊操作');
    const redact = makeRedactor();
    // Bound response size and remove configured secrets from every user-visible string.
    const safe = value => JSON.parse(JSON.stringify(value, (_, v) => typeof v === 'string' ? redact(v) : v));
    if (action === 'list') return safe(store.listGroups().filter(g => { try { return g.cwd && workspace(g.cwd, true); } catch { return false; } }).map(groupView));
    if (action === 'engines') return safe(runner.listAvailableEngines().map(e => pick(e, ['engineId','engineType','name','desc','canWrite','canGenerateImage'])));
    if (action === 'roles.list') return safe(store.listRoles().map(r => pick(r, ['id','name','description','desc','badge','color','prompt','capabilities','recommendedEngines','isLeaderDefault','builtin'])));
    if (action === 'create') {
      if (store.listGroups().length >= 80) throw Error('群聊已满，请先在电脑上整理群聊');
      const created = store.createGroup(settings(payload, true));
      event?.({type:'groups-changed',groupId:created.id});
      return safe(groupView(created));
    }

    const group = getGroup(action==='tools'||action.startsWith('effort') ? payload.groupId : payload.id || payload.groupId);
    if(action==='efforts'||action==='effort'){
      if(!efforts || (action==='effort' && (typeof payload.value!=='string'||runner.isRunning(group.id)||confirmations.has(group.id))))throw Error('当前无法调整档位，请稍后再试');
      return safe(efforts(group,action==='effort'?pick(payload,['memberId','ref','value']):null));
    }
    let toolRequest;
    if(action==='tools'){
      if(!tools||!['list','start','call','end'].includes(payload.op))throw Error('未知工具操作');
      toolRequest=pick(payload,['groupId','op','id','server','tool','args']);
      if(['list','end'].includes(payload.op))return safe(await tools.handle(peer,toolRequest));
      const valid=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:-]{1,128}$/.test(s);
      if(!valid(payload.server)|| (payload.op==='call'&&(!valid(payload.id)||!valid(payload.tool)||!payload.args||Array.isArray(payload.args)||typeof payload.args!=='object'||JSON.stringify(payload.args).length>32000)))throw Error('工具请求参数无效');
    }
    if (action === 'get') return safe(groupView(group));
    if (action === 'messages') {
      const messages = [], history = store.listMessages(group.id);
      let size = 0;
      for (let i = history.length - 1; i >= 0; i--) {
        const m = safe(messageView(history[i]));
        size += Buffer.byteLength(JSON.stringify(m));
        if (size > 1024 * 1024 && messages.length) break;
        messages.push(m);
      }
      const runId = runner.runId(group.id);
      return { messages: messages.reverse(), running: !!runId, runId, truncated: messages.length < history.length };
    }
    if (action === 'stop') {
      if (!payload.runId || runner.runId(group.id) !== payload.runId) throw Error('这一轮已结束或改变，请刷新后再停止');
      return runner.stopGroup(group.id);
    }
    if (runner.isRunning(group.id) || confirmations.has(group.id)) throw Error('当前群聊正在运行或等待确认');
    if (action === 'update') {
      const updated = store.updateGroup(group.id, settings(payload.patch || {}, false));
      event?.({type:'groups-changed',groupId:group.id});
      return safe(groupView(updated));
    }

    let planMessage;
    if (action === 'delete-message') {
      if (!idPattern.test(payload.messageId) || !store.listMessages(group.id).some(m=>m.id === payload.messageId)) throw Error('消息已不存在');
    }
    let sources, attachments, assignments;
    if (action === 'attach') {
      if (!Array.isArray(payload.proofs) || !payload.proofs.length || payload.proofs.length > 10 || typeof resolveUpload !== 'function') throw Error('请重新选择要上传的附件');
      sources = payload.proofs.map(proof=>resolveUpload(proof,peer));
    }
    if (action === 'execute-plan') {
      planMessage = idPattern.test(payload.messageId) && store.listMessages(group.id).find(m => m.id === payload.messageId && m.plan?.tasks?.length);
      if (!planMessage) throw Error('找不到可执行方案');
      if (payload.taskId !== undefined && (!idPattern.test(payload.taskId) || !planMessage.plan.tasks.some(t=>t.id === payload.taskId))) throw Error('派工任务已变化');
      if (payload.memberId !== undefined && (!payload.taskId || !group.members.some(m=>m.id === payload.memberId))) throw Error('改派成员已变化');
      if (planMessage.plan.status === 'done') return { ok:true };
    }
    if (action === 'send') {
      attachments = validateGroupAttachments(group,payload.attachments);
      if (typeof payload.text !== 'string' || (!payload.text.trim() && !attachments.length) || payload.text.length > 32000) throw Error('群消息不能为空或超过长度限制');
      if (payload.mentionIds !== undefined && (!Array.isArray(payload.mentionIds) || payload.mentionIds.some(id => !group.members.some(m => m.id === id)))) throw Error('点名成员已变化，请刷新群聊');
      if (payload.assignments !== undefined) {
        if (!Array.isArray(payload.assignments) || payload.assignments.length > 32) throw Error('派工内容无效');
        assignments = payload.assignments.map(a=>{
          if (!group.members.some(m=>m.id === a?.memberId) || (a.prompt !== undefined && (typeof a.prompt !== 'string' || a.prompt.length > 8000)) ||
              (a.kind !== undefined && !['code','image','text'].includes(a.kind))) throw Error('派工成员或内容无效');
          return pick(a,['memberId','prompt','kind']);
        });
      }
    }
    const direct = action === 'send' ? resolveDirectAssignments(group,{
      text:payload.text,mentionIds:payload.mentionIds,dispatch:payload.dispatch === true,assignments
    }) : [];
    const targets = direct.length ? group.members.filter(m=>direct.some(task=>task.memberId === m.id)) : group.members;
    const mayRunPrivilegedTools = action === 'attach' || action === 'execute-plan' || (action === 'send' && (
      (!direct.length && group.executionMode === 'auto') || direct.some(task=>['code','image'].includes(task.kind)) ||
      targets.some(m=>m.engineType === 'claude' || (m.engineType === 'agent' && !readOnlyAgent(m.engineId)))
    ));
    if (toolRequest || action === 'clear' || action === 'delete' || action === 'delete-message' || (mayRunPrivilegedTools && !allowsUnattendedTools())) {
      const start = now();
      const record = { groupId:group.id, from:peer.from, source:peer.source, controller:new AbortController() };
      confirmations.set(group.id, record);
      record.timer = setTimeout(() => drop(record), 90000);
      record.timer.unref?.();
      const recheck = () => {
        checkConnection();
        if (now() - start >= 90000) throw Error('本次确认已过期，请从网页重试');
        if (runner.isRunning(group.id) || JSON.stringify(getGroup(group.id)) !== JSON.stringify(group)) throw Error('群聊已变化，请刷新后再操作');
      };
      try {
        const message = { 'tools':'连接或执行工具，结果将返回配对网页', 'send':'在群内启动本地助手', 'execute-plan':'执行群聊方案', 'delete':'删除群聊及全部消息', 'clear':'清空群聊记录','attach':'保存附件到群工作区','delete-message':'删除一条群聊记录' }[action];
        const detail = toolRequest ? safe([toolRequest.server,toolRequest.op==='call'?toolRequest.tool+' '+JSON.stringify(toolRequest.args):'连接工具'].join(' / ')) :
          sources ? sources.map(s=>path.basename(s.file)).join('\n') :
          action === 'delete-message' ? String(store.listMessages(group.id).find(m=>m.id === payload.messageId)?.text || '') :
          [payload.text, ...(assignments || []).map(a=>group.members.find(m=>m.id === a.memberId).name + '：' + (a.prompt || a.kind || '')),
            ...(planMessage?.plan.tasks || []).filter(t=>!payload.taskId || t.id === payload.taskId).map(t=>t.title),
            ...(payload.memberId ? ['改派给 ' + group.members.find(m=>m.id === payload.memberId).name] : [])].filter(Boolean).join('\n');
        if (!await confirm(message, group, detail, record.controller.signal)) throw Error('电脑端已取消');
        recheck();
        if (confirmations.get(group.id) !== record) throw Error('确认已失效，请刷新后重试');
        // A phone that connected before the desktop may not produce a disconnect
        // notification. Require that same live socket to return the approval.
        record.token = randomUUID();
        record.commit = () => { recheck(); return perform(); };
        return { groupApproval: record.token };
      } catch (error) { drop(record); throw error; }
    }

    return perform();
    async function perform() {
      if(toolRequest){
        const result=await tools.handle(peer,toolRequest,()=>{
          checkConnection();
          if(getGroup(group.id).cwd!==group.cwd)throw Error('群聊已变化');
        });
        if(toolRequest.op==='call')return {...safe(pick(result,['isError','text'])),image:result.image};
        return safe(result);
      }
      if (action === 'attach') {
        const checkCurrent = () => {
          checkConnection();
          if (getGroup(group.id).cwd !== group.cwd) throw Error('群聊工作区已变化，请重新选择文件');
        };
        return importGroupFiles(group,sources,checkCurrent);
      }
      if (['delete','clear','delete-message'].includes(action)) {
        if (action === 'delete') await store.deleteGroup(group.id);
        else if (action === 'clear') store.clearMessages(group.id);
        else store.deleteMessage(group.id,payload.messageId);
        event?.({type:'groups-changed',groupId:group.id});
        return true;
      }
      const job = action === 'send' ? runner.sendMessage({ groupId:group.id, text:payload.text, mentionIds:payload.mentionIds, attachments, assignments, dispatch:payload.dispatch === true }) :
        runner.executePlan({groupId:group.id, messageId:payload.messageId, taskId:payload.taskId, memberId:payload.memberId});
      if (!runner.isRunning(group.id)) return await job;
      // Readers poll the durable transcript while a long round is running.
      job.catch(() => {
        if (!store.getGroup(group.id)) return;
        const message = store.appendMessage(group.id, { role:'system', kind:'error', text:'远程群聊任务未完成，请检查电脑端的任务状态。' });
        event?.({ type:'message', groupId:group.id, message });
      });
      return { ok:true, accepted:true, runId:runner.runId(group.id) };
    }
  }
  return { handle, disconnect, reset };
}
module.exports = { createRemoteGroupChat };
