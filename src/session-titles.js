'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function prefix(value, limit) {
  if (typeof value !== 'string') return '';
  let result = '', count = 0;
  for (const point of value) { if (count++ >= limit) break; result += point; }
  return result;
}
const clean = value => prefix(value, 4096).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/gu, ' ').trim();
const hasTitle = value => typeof value === 'string' && !!value.trim();
const within = (file, root) => file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
function readable(name) {
  return !!name && !/^[\d\s._-]+$/.test(name) &&
    !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(name) &&
    !/(?:^|[-_])[a-f\d]{16,}$/i.test(name) &&
    !/^(?:app|src|repo|project|workspace|worktree|tmp|temp|untitled|新建文件夹)$/i.test(name);
}
// Only fixed project metadata names are read. Resolve links before opening, use
// a bounded nonblocking ordinary-file read, then recheck the opened identity.
function readMetadata(root, name, limit, truncate = false) {
  let fd;
  try {
    const file = fs.realpathSync(path.join(root, name));
    if (!within(file, root)) return '';
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(fd), checked = fs.realpathSync(path.join(root, name));
    if (!within(checked, root) || !stat.isFile()) return '';
    const current = fs.statSync(checked);
    if (stat.dev !== current.dev || stat.ino !== current.ino || (!truncate && stat.size > limit)) return '';
    const buffer = Buffer.alloc(limit + 1), size = fs.readSync(fd, buffer, 0, buffer.length, 0);
    if (!truncate && size > limit) return '';
    return buffer.subarray(0, Math.min(size, limit)).toString('utf8');
  } catch { return ''; }
  finally { if (fd !== undefined) fs.closeSync(fd); }
}
function readmeHeading(text) {
  const lines = text.split(/\r?\n/); let fence = false;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*(?:```|~~~)/.test(lines[i])) { fence = !fence; continue; }
    if (fence) continue;
    const atx = lines[i].match(/^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/);
    const heading = atx?.[1] || (i + 1 < lines.length && /^\s{0,3}(?:={3,}|-{3,})\s*$/.test(lines[i + 1]) ? lines[i] : '');
    if (heading) return clean(heading.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*`_]/g, ''));
  }
  return '';
}
function projectName(cwd) {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || cwd.length > 4096 || cwd.includes('\0')) return '项目';
  const name = clean(path.basename(path.resolve(cwd)));
  const fallback = prefix(name, 48) || '项目';
  const technical = /^[a-z\d]+(?:[-_][a-z\d]+)+$/i.test(name);
  if (readable(name) && !technical) return fallback;
  try {
    const root = fs.realpathSync(cwd);
    if (!fs.statSync(root).isDirectory()) return fallback;
    let metadata;
    try { metadata = JSON.parse(readMetadata(root, 'package.json', 64 * 1024)); } catch {}
    const product = clean(metadata?.productName);
    if (readable(product)) return prefix(product, 48);
    for (const file of ['README.md', 'README', 'readme.md']) {
      const label = readmeHeading(readMetadata(root, file, 16 * 1024, true));
      if (readable(label)) return prefix(label, 48);
    }
    const packageName = clean(metadata?.name);
    if (readable(packageName)) return prefix(packageName, 48);
  } catch {}
  return fallback;
}
const labelFor = input => prefix(clean(input.project), 48) || projectName(input.cwd);
function shortTask(project, value) {
  let task = clean(value);
  if (task.startsWith(project) && /^\s*·/.test(task.slice(project.length))) task = task.slice(project.length).replace(/^\s*·\s*/, '');
  // 超过 12 个字时用 11 个字加「…」，让人看得出是被截断的，而不是句子本来就这样。
  return [...task].length > 12 ? prefix(task, 11) + '…' : task;
}
function formatTitle(project, task) {
  const label = prefix(clean(project), 48) || '项目';
  return label + ' · ' + (shortTask(label, task) || '新对话');
}
function resolveTitle(input = {}) {
  for (const custom of [input.configTitle, input.customTitle]) if (hasTitle(custom)) return custom;
  return formatTitle(labelFor(input), clean(input.aiTitle) || clean(input.generatedTask) || clean(input.firstMessage));
}
function cacheKey(input) {
  if (typeof input.id !== 'string' || !input.id || input.id.length > 256 || typeof input.cwd !== 'string' || !path.isAbsolute(input.cwd) || input.cwd.length > 4096 || input.cwd.includes('\0')) return null;
  return crypto.createHash('sha256').update(JSON.stringify([path.resolve(input.cwd), input.id])).digest('hex');
}

// readCache/writeCache are injected by main; this module never opens the cache
// or credentials. Cached attempts prevent automatic retries after a restart.
function createTitleService({ generate, readCache, writeCache, now = Date.now, maxEntries = 500, maxPending = 4 } = {}) {
  maxEntries = Number.isInteger(maxEntries) ? Math.max(1, Math.min(1000, maxEntries)) : 500;
  maxPending = Number.isInteger(maxPending) ? Math.max(1, Math.min(16, maxEntries, maxPending)) : 4;
  const entries = new Map(), pending = new Map();
  try {
    const saved = readCache?.();
    if (saved?.version === 1 && Array.isArray(saved.entries)) for (const item of saved.entries.slice(-maxEntries)) {
      if (!item || !/^[a-f0-9]{64}$/.test(item.key) || item.attempted !== true || typeof item.task !== 'string' || prefix(item.task, 12) !== item.task || clean(item.task) !== item.task || !Number.isFinite(item.updatedAt) || item.updatedAt < 0) continue;
      entries.set(item.key, { attempted: true, task: item.task, updatedAt: item.updatedAt });
    }
  } catch {}
  const snapshot = () => ({ version: 1, entries: [...entries].map(([key, entry]) => ({ key, attempted: true, task: entry.task, updatedAt: entry.updatedAt })) });
  function persist() {
    try { const result = writeCache?.(snapshot()); if (result && typeof result.catch === 'function') result.catch(() => {}); } catch {}
  }
  function get(input = {}) {
    const key = cacheKey(input), entry = entries.get(key);
    if (entry) { entries.delete(key); entries.set(key, entry); }
    return resolveTitle({ ...input, generatedTask: entry?.task || input.generatedTask });
  }
  function invalidate(cwd, id, {strict = false} = {}) {
    const key = cacheKey({ cwd, id });
    const previous = entries.get(key), removed = entries.delete(key);
    // Keep the pending reservation until its request finishes, so invalidation
    // cannot bypass the concurrency limit or allow an old result to reappear.
    if (strict) {
      try { writeCache?.(snapshot()); } catch (error) { if (previous) entries.set(key,previous); throw error; }
    } else if (removed) persist();
    return removed;
  }
  function afterFirstTurn(input = {}, { isCurrent = () => true } = {}) {
    const current = () => { try { return isCurrent() === true; } catch { return false; } };
    if (!current()) return Promise.resolve(null);
    const key = cacheKey(input), seed = prefix(input.firstMessage, 500);
    if (!key || input.isNew !== true || input.firstTurnComplete !== true || !seed.trim() || hasTitle(input.configTitle) || hasTitle(input.customTitle) || hasTitle(input.aiTitle) || typeof generate !== 'function') return Promise.resolve(get(input));
    if (pending.has(key)) return pending.get(key);
    if (entries.has(key)) return Promise.resolve(get(input));
    if (entries.size >= maxEntries) {
      const disposable = [...entries.keys()].find(candidate => !pending.has(candidate));
      if (!disposable) return Promise.resolve(get(input));
      entries.delete(disposable);
    }
    const entry = { attempted: true, task: '', updatedAt: now() };
    entries.set(key, entry); persist();
    if (pending.size >= maxPending) return Promise.resolve(get(input));
    const promise = Promise.resolve().then(() => entries.get(key) === entry && current() ? generate(seed) : '').then(value => {
      if (entries.get(key) !== entry || !current()) return null;
      entry.task = shortTask(labelFor(input), value); entry.updatedAt = now(); persist();
      return get(input);
    }, () => entries.get(key) === entry && current() ? get(input) : null)
      .finally(() => { if (pending.get(key) === promise) pending.delete(key); });
    pending.set(key, promise);
    return promise;
  }
  return { get, afterFirstTurn, invalidate, snapshot };
}

module.exports = { projectName, formatTitle, resolveTitle, createTitleService };
