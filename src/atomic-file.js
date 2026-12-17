'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function atomicWriteFile(file, content, {mode = 0o600, beforeRename = () => {}} = {}) {
  fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomUUID() + '.tmp');
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    beforeRename();
    fs.renameSync(temporary, file);
    fs.chmodSync(file, mode);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}
function atomicWriteJson(file, value, {backup = true, validate = () => true} = {}) {
  if(!validate(value)) throw new Error('配置格式无效，未保存');
  const content = JSON.stringify(value, null, 2) + '\n';
  if (backup) {
    let previous;
    try { previous = fs.readFileSync(file, 'utf8'); if(!validate(JSON.parse(previous))) previous=undefined; }
    catch { previous = undefined; }
    if (previous !== undefined) atomicWriteFile(file + '.bak', previous);
  }
  atomicWriteFile(file, content);
}
function readJsonWithBackup(file, {fallback = null, onError = () => {}, validate = () => true} = {}) {
  for (const candidate of [file,file+'.bak']) {
    try {
      const value=JSON.parse(fs.readFileSync(candidate,'utf8'));
      if(!validate(value)) throw new Error('Invalid configuration shape');
      if(candidate!==file) onError('配置文件缺失或损坏，已恢复最后的有效备份');
      return value;
    } catch(e) {
      if(e.code!=='ENOENT') onError('配置文件损坏，正在尝试恢复最后的有效备份');
    }
  }
  return typeof fallback === 'function' ? fallback() : structuredClone(fallback);
}
module.exports = {atomicWriteFile, atomicWriteJson, readJsonWithBackup};
