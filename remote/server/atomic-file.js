'use strict';
// Kept inside server/ so the relay and monitor can be deployed independently.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function atomicWriteFile(file, content, {mode = 0o600} = {}) {
  fs.mkdirSync(path.dirname(file), {recursive: true, mode: 0o700});
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + crypto.randomUUID() + '.tmp');
  let fd;
  try {
    fd = fs.openSync(temporary, 'wx', mode);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(temporary, file);
    fs.chmodSync(file, mode);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    try { fs.unlinkSync(temporary); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
}

function parseJson(text, validate) {
  const value = JSON.parse(text);
  if (!validate(value)) throw new Error('状态格式无效');
  return value;
}

function atomicWriteJson(file, value, {backup = true, validate = () => true} = {}) {
  const content = JSON.stringify(value, null, 2) + '\n';
  parseJson(content, validate);
  if (backup) {
    let previous;
    try {
      previous = fs.readFileSync(file, 'utf8');
      parseJson(previous, validate);
    } catch { previous = undefined; }
    if (previous !== undefined) atomicWriteFile(file + '.bak', previous);
  }
  atomicWriteFile(file, content);
}

function readJsonWithBackup(file, {fallback = null, validate = () => true, onError = () => {}} = {}) {
  let primaryError;
  try { return parseJson(fs.readFileSync(file, 'utf8'), validate); }
  catch (e) { primaryError = e; }
  try {
    const recovered = parseJson(fs.readFileSync(file + '.bak', 'utf8'), validate);
    onError('状态文件缺失或损坏，已恢复最后的有效备份');
    return recovered;
  } catch (backupError) {
    if (primaryError.code !== 'ENOENT' || backupError.code !== 'ENOENT') onError('状态文件及备份不可用，将重新建立巡检状态');
    return typeof fallback === 'function' ? fallback() : structuredClone(fallback);
  }
}

module.exports = {atomicWriteFile, atomicWriteJson, readJsonWithBackup};
