'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { atomicWriteJson, readJsonWithBackup } = require('../atomic-file');
const { DEFAULT_ROLES, mergeRoles, sanitizeRole } = require('./roles');

const MAX_GROUPS = 80;
const MAX_MESSAGES_PER_GROUP = 500;

function sanitizeMember(raw, roles) {
  if (!raw || typeof raw !== 'object') return null;
  const engineType = ['claude', 'agent', 'model', 'image'].includes(raw.engineType) ? raw.engineType : 'model';
  const engineId = String(raw.engineId || '').trim().slice(0, 160);
  if (!engineId) return null;
  const roleId = String(raw.roleId || 'fullstack-dev').trim().slice(0, 64);
  const role = roles.find((r) => r.id === roleId) || roles[0];
  return {
    id: String(raw.id || ('m-' + crypto.randomUUID().slice(0, 8))).slice(0, 48),
    name: String(raw.name || role.name).trim().slice(0, 48) || role.name,
    engineType,
    engineId,
    engineLabel: String(raw.engineLabel || engineId).trim().slice(0, 80),
    roleId: role.id,
    roleName: String(raw.roleName || role.name).trim().slice(0, 48),
    color: /^#[0-9a-fA-F]{6}$/.test(String(raw.color || '')) ? raw.color : role.color,
    customPrompt: typeof raw.customPrompt === 'string' ? raw.customPrompt.slice(0, 8000) : '',
    isLeader: raw.isLeader === true,
    canWrite: raw.canWrite !== false,
    canGenerateImage: raw.canGenerateImage === true || engineType === 'image' || engineId === 'codex' || role.id === 'visual-designer',
  };
}

function ensureSingleLeader(members) {
  if (!members.length) return members;
  let found = false;
  const out = members.map((m) => {
    if (m.isLeader && !found) {
      found = true;
      return m;
    }
    return { ...m, isLeader: false };
  });
  if (!found) {
    const idx = out.findIndex((m) => m.engineType === 'claude' || m.roleId === 'ceo-pm');
    out[idx >= 0 ? idx : 0].isLeader = true;
  }
  return out;
}

function createGroupChatStore(dataDir) {
  const indexFile = path.join(dataDir, 'group-chats.json');
  const threadsDir = path.join(dataDir, 'group-chats');
  const openedThreads = new Set();

  const validIndex = (v) =>
    v && typeof v === 'object' && !Array.isArray(v)
    && (!v.groups || Array.isArray(v.groups))
    && (!v.customRoles || Array.isArray(v.customRoles));

  const validThread = (v) => Array.isArray(v);

  function loadIndex() {
    const data = readJsonWithBackup(indexFile, {
      validate: validIndex,
      fallback: () => ({ groups: [], customRoles: [] }),
    });
    return {
      groups: Array.isArray(data.groups) ? data.groups.map(g=>({...g,saveClaudeQuota:g?.saveClaudeQuota===true})) : [],
      customRoles: Array.isArray(data.customRoles) ? data.customRoles : [],
    };
  }

  function saveIndex(data) {
    fs.mkdirSync(path.dirname(indexFile), { recursive: true });
    atomicWriteJson(indexFile, data, { validate: validIndex });
  }

  function threadFile(groupId) {
    const safeId = String(groupId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) throw new Error('无效的群聊 ID');
    return path.join(threadsDir, `${safeId}.json`);
  }

  function listRoles() {
    return mergeRoles(loadIndex().customRoles);
  }

  function saveRole(roleInput) {
    const data = loadIndex();
    const all = mergeRoles(data.customRoles);
    const existing = all.find((r) => r.id === roleInput?.id) || null;
    const saved = sanitizeRole(roleInput, existing);
    const nextCustom = (data.customRoles || []).filter((r) => r && r.id !== saved.id);
    nextCustom.push(saved);
    saveIndex({ ...data, customRoles: nextCustom });
    return listRoles();
  }

  function deleteRole(roleId) {
    const data = loadIndex();
    const isBuiltin = DEFAULT_ROLES.some((r) => r.id === roleId);
    const nextCustom = (data.customRoles || []).filter((r) => r && r.id !== roleId);
    saveIndex({ ...data, customRoles: nextCustom });
    return { roles: listRoles(), restoredDefault: isBuiltin };
  }

  function resetRoles() {
    const data = loadIndex();
    saveIndex({ ...data, customRoles: [] });
    return listRoles();
  }

  function listGroups() {
    return loadIndex().groups.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function getGroup(groupId) {
    return loadIndex().groups.find((g) => g && g.id === groupId) || null;
  }

  function createGroup(input = {}, checkout) {
    const data = loadIndex();
    const roles = mergeRoles(data.customRoles);
    const members = ensureSingleLeader((Array.isArray(input.members) ? input.members : []).map((m) => sanitizeMember(m, roles)).filter(Boolean));
    if (!members.length) throw new Error('请至少选择 1 位群聊协作者或模型');
    const now = Date.now();
    const group = {
      id: 'grp-' + crypto.randomUUID().slice(0, 12),
      ...(checkout ? {checkout} : {}),
      name: String(input.name || '新建 AI 协作群').trim().slice(0, 60) || '新建 AI 协作群',
      topic: String(input.topic || '').trim().slice(0, 400),
      cwd: typeof input.cwd === 'string' ? input.cwd : '',
      executionMode: input.executionMode === 'auto' ? 'auto' : 'confirm',
      saveClaudeQuota: input.saveClaudeQuota !== false,
      rounds: Number(input.rounds) === 2 ? 2 : 1,
      members,
      createdAt: now,
      updatedAt: now,
    };
    const nextGroups = [group, ...data.groups].slice(0, MAX_GROUPS);
    saveIndex({ ...data, groups: nextGroups });
    return group;
  }

  function updateGroup(groupId, patch = {}) {
    const data = loadIndex();
    const idx = data.groups.findIndex((g) => g && g.id === groupId);
    if (idx < 0) throw new Error('找不到这个群聊');
    const prev = data.groups[idx];
    const roles = mergeRoles(data.customRoles);
    const members = Array.isArray(patch.members)
      ? ensureSingleLeader(patch.members.map((m) => sanitizeMember(m, roles)).filter(Boolean))
      : prev.members;
    if (!members.length) throw new Error('群聊至少要保留 1 位成员');
    const next = {
      ...prev,
      ...(patch.name !== undefined ? { name: String(patch.name || prev.name).trim().slice(0, 60) || prev.name } : {}),
      ...(patch.topic !== undefined ? { topic: String(patch.topic || '').trim().slice(0, 400) } : {}),
      ...(patch.cwd !== undefined ? { cwd: String(patch.cwd || '') } : {}),
      ...(typeof patch.saveClaudeQuota === 'boolean' ? {saveClaudeQuota:patch.saveClaudeQuota} : {}),
      ...(patch.executionMode !== undefined ? { executionMode: patch.executionMode === 'auto' ? 'auto' : 'confirm' } : {}),
      ...(patch.rounds !== undefined ? { rounds: Number(patch.rounds) === 2 ? 2 : 1 } : {}),
      members,
      updatedAt: Date.now(),
    };
    const nextGroups = [...data.groups];
    nextGroups[idx] = next;
    saveIndex({ ...data, groups: nextGroups });
    return next;
  }

  function deleteGroup(groupId) {
    const data = loadIndex();
    const nextGroups = data.groups.filter((g) => g && g.id !== groupId);
    saveIndex({ ...data, groups: nextGroups });
    try {
      const f = threadFile(groupId);
      fs.rmSync(f, { force: true });
      fs.rmSync(f + '.bak', { force: true });
    } catch {}
    return true;
  }

  function listMessages(groupId) {
    const f = threadFile(groupId);
    const messages = readJsonWithBackup(f, { validate: validThread, fallback: () => [] });
    if (!openedThreads.has(groupId)) {
      let changed = false;
      for (const message of messages) {
        if (message.plan?.status !== 'running') continue;
        message.plan.status = 'partial';
        for (const task of message.plan.tasks || []) {
          if (task.status === 'running') task.status = 'interrupted';
        }
        changed = true;
      }
      if (changed) saveMessages(groupId, messages);
      openedThreads.add(groupId);
    }
    return messages;
  }

  function saveMessages(groupId, list, replaceBackup = false) {
    fs.mkdirSync(threadsDir, { recursive: true });
    const trimmed = Array.isArray(list) ? list.slice(-MAX_MESSAGES_PER_GROUP) : [];
    const file = threadFile(groupId);
    if (replaceBackup) atomicWriteJson(file + '.bak', trimmed, {backup:false, validate:validThread});
    atomicWriteJson(file, trimmed, { backup:!replaceBackup, validate: validThread });
    const data = loadIndex();
    const idx = data.groups.findIndex((g) => g && g.id === groupId);
    if (idx >= 0) {
      data.groups[idx] = { ...data.groups[idx], updatedAt: Date.now() };
      saveIndex(data);
    }
    return trimmed;
  }

  function appendMessage(groupId, msgInput) {
    const list = listMessages(groupId);
    const msg = {
      id: msgInput.id || ('msg-' + crypto.randomUUID().slice(0, 12)),
      role: msgInput.role || 'member', // 'user' | 'leader' | 'member' | 'system'
      memberId: msgInput.memberId || '',
      senderName: String(msgInput.senderName || '成员').slice(0, 60),
      roleName: String(msgInput.roleName || '').slice(0, 48),
      color: String(msgInput.color || '#64748b'),
      engineLabel: String(msgInput.engineLabel || '').slice(0, 80),
      kind: msgInput.kind || 'text', // 'text' | 'plan' | 'execution' | 'image' | 'error'
      text: String(msgInput.text || ''),
      plan: msgInput.plan || null,
      ...(msgInput.discussionId ? {discussionId:msgInput.discussionId} : {}),
      artifacts: Array.isArray(msgInput.artifacts) ? msgInput.artifacts : [],
      ...(msgInput.attachments?.length ? {attachments:msgInput.attachments} : {}),
      createdAt: msgInput.createdAt || Date.now(),
    };
    list.push(msg);
    saveMessages(groupId, list);
    return msg;
  }

  function updateMessage(groupId, messageId, patch) {
    const list = listMessages(groupId);
    const idx = list.findIndex((m) => m && m.id === messageId);
    if (idx < 0) return null;
    const prev = list[idx];
    const next = typeof patch === 'function' ? patch(prev) : { ...prev, ...patch };
    list[idx] = next;
    saveMessages(groupId, list);
    return next;
  }

  function deleteMessage(groupId, messageId) {
    const messages = listMessages(groupId);
    const idx = messages.findIndex(m => m.id === messageId);
    if (idx < 0) throw Error('消息不存在');
    messages.splice(idx, 1);
    saveMessages(groupId, messages, true);
    return true;
  }

  function clearMessages(groupId) {
    saveMessages(groupId, [], true);
    return [];
  }

  return {
    listRoles,
    saveRole,
    deleteRole,
    resetRoles,
    listGroups,
    getGroup,
    createGroup,
    updateGroup,
    deleteGroup,
    listMessages,
    appendMessage,
    updateMessage,
    deleteMessage,
    clearMessages,
  };
}

module.exports = { createGroupChatStore };
