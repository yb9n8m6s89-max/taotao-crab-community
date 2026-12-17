'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createPathPolicy, within} = require('../path-policy');

const LIMITS = Object.freeze({tree:500, scanned:5000, depth:16, documents:20, documentBytes:128*1024, totalBytes:512*1024});
const privateFolders = new Set(['node_modules','.git','.ssh','.claude','.codex','.aws','.gnupg','.config']);
function sensitiveName(file) {
  const parts = path.resolve(file).toLowerCase().split(path.sep);
  return parts.some(p => privateFolders.has(p) || p.startsWith('.env') || p.startsWith('id_rsa') ||
    p === 'helpers.json' || p === 'config.json' || /\.(pem|key)$/.test(p)) ||
    parts.some((p,i) => p === 'library' && parts[i+1] === 'keychains');
}

function redactSecrets(value, secrets = [], maxChars = Infinity) {
  if (typeof value !== 'string' || !Array.isArray(secrets) || secrets.length > 256 || secrets.some(s => typeof s !== 'string' || s.length > 16384)) throw new Error('文字或密钥列表无效');
  let text = value;
  // A single pass, longest first, also covers keys crossing the clipping boundary.
  // Never re-process the marker: short or overlapping keys must not grow the output recursively.
  const literals=[...new Set(secrets.filter(Boolean))].sort((a,b)=>b.length-a.length).map(s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
  if(literals.length) text=text.replace(new RegExp(literals.join('|'),'g'),'[已隐藏]');
  text = text.replace(/(["']?(?:api[_-]?key|access[_-]?(?:key|token)|secret|token|password|密码|密钥)["']?\s*[=:：]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,，;；]+)/gi, '$1[已隐藏]');
  return Array.from(text).slice(0,maxChars).join('');
}

function createVoiceContext({home, dataDir}) {
  if (!path.isAbsolute(home || '') || !path.isAbsolute(dataDir || '')) throw new Error('语音数据目录无效');
  const denied = [dataDir, path.join(home,'Library/Application Support/Claude-CLI-Desktop'),
    ...['.ssh','.claude','.codex','.aws','.gnupg','Library/Keychains'].map(p=>path.join(home,p))];
  function resolveWorkspace(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd) || sensitiveName(cwd)) throw new Error('此工作区不能发送给聊天模型');
    const policy = createPathPolicy({roots:[cwd],denied});
    const real = policy.resolveRead(cwd,{kind:'directory'});
    if (sensitiveName(real)) throw new Error('此工作区不能发送给聊天模型');
    return real;
  }
  function read({cwd, selectedPaths = [], secrets = []}) {
    const realCwd = resolveWorkspace(cwd);
    if (!Array.isArray(selectedPaths) || selectedPaths.length > LIMITS.documents) throw new Error('最多选择20份文档');
    const policy = createPathPolicy({roots:[realCwd],denied});
    const safePath = (name,kind='file') => {
      if (typeof name !== 'string' || name.length > 4096 || !name || name.includes('\0')) throw new Error('文档路径无效');
      const requested = path.resolve(cwd,name);
      if (!within(requested,path.resolve(cwd)) || sensitiveName(requested)) throw new Error('所选文档属于敏感位置');
      const real = policy.resolveRead(requested,{kind});
      if (sensitiveName(real)) throw new Error('所选文档属于敏感位置');
      return real;
    };
    const documents = [], seen = new Set();
    let totalBytes = 0;
    for (const name of selectedPaths) {
      const real = safePath(name);
      if (seen.has(real)) continue;
      seen.add(real);
      const fd = fs.openSync(real,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      try {
        const before = fs.fstatSync(fd);
        if (!before.isFile() || before.nlink !== 1) throw new Error('只支持没有硬链接的普通文档');
        totalBytes += before.size;
        if (before.size > LIMITS.documentBytes || totalBytes > LIMITS.totalBytes) throw new Error('所选文档超过大小上限（单份128KB，合计512KB）');
        const buffer = Buffer.alloc(before.size+1);
        let used = 0, count;
        while (used < buffer.length && (count=fs.readSync(fd,buffer,used,buffer.length-used,null))) used += count;
        const after = fs.fstatSync(fd);
        if (used !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs ||
          safePath(name) !== real || fs.statSync(real).ino !== before.ino) throw new Error('文档正在变化，请重新选择');
        const text = new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,used));
        if (text.includes('\0')) throw new Error('只支持UTF-8文字文档');
        documents.push({path:redactSecrets(path.relative(realCwd,real),secrets),text:redactSecrets(text,secrets)});
      } finally { fs.closeSync(fd); }
    }
    const tree = [];
    let scanned = 0, truncated = false;
    function walk(dir,depth) {
      if (depth > LIMITS.depth) { truncated = true; return; }
      let handle;
      try {
        const real = safePath(dir,'directory');
        // Do not follow directory aliases during discovery; explicitly selected safe aliases still work above.
        if (real !== dir) return;
        handle = fs.opendirSync(real);
        for (let entry; (entry=handle.readSync());) {
          if (++scanned > LIMITS.scanned || tree.length >= LIMITS.tree) { truncated = true; break; }
          if (entry.isSymbolicLink() || (!entry.isFile() && !entry.isDirectory())) continue;
          const file = path.join(real,entry.name);
          if (sensitiveName(file)) continue;
          try { safePath(file,entry.isDirectory()?'directory':'file'); } catch { continue; }
          tree.push(redactSecrets(path.relative(realCwd,file)+(entry.isDirectory()?'/':''),secrets));
          if (entry.isDirectory()) walk(file,depth+1);
        }
      } catch { truncated = true; }
      finally { if(handle) handle.closeSync(); }
    }
    // Use the physical spelling for discovery, while retaining the user's workspace spelling for selection checks.
    const requestedCwd = cwd; cwd = realCwd;
    walk(realCwd,0); cwd = requestedCwd;
    return {tree,documents,truncated};
  }
  return {read,resolveWorkspace};
}

const {prepareSpeech}=require('../../remote/web/speech-text');
function acceptTranscript(value,{rms}={}) {
  if (typeof value !== 'string' || value.length > 16000 || !Number.isFinite(rms) || rms < 0.008) return null;
  const text = value.trim(), words = text.match(/[\p{L}\p{N}]/gu) || [];
  if (words.length < 2 || /^[嗯啊呃额唔哦噢哎诶]+$/.test(words.join(''))) return null;
  return text;
}
module.exports = {sensitiveName,createVoiceContext,redactSecrets,prepareSpeech,acceptTranscript,LIMITS};
