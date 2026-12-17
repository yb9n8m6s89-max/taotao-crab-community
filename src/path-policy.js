'use strict';
const fs = require('node:fs');
const path = require('node:path');

const within = (file, root) => file === root || file.startsWith(root.endsWith(path.sep) ? root : root + path.sep);
function canonical(value) {
  const full = path.resolve(value);
  try { return fs.realpathSync(full); }
  catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const parent = path.dirname(full);
    if (parent === full) throw e;
    return path.join(canonical(parent), path.basename(full));
  }
}

function createPathPolicy({roots, denied = []}) {
  const allowed = (roots || []).filter(p => typeof p === 'string' && path.isAbsolute(p)).map(canonical);
  const blocked = denied.filter(p => typeof p === 'string' && path.isAbsolute(p)).map(canonical);
  const check = full => {
    if (!allowed.some(root => within(full, root)) || blocked.some(root => within(full, root))) throw new Error('此路径不在允许访问的范围内');
    return full;
  };
  function resolve(value, cwd) {
    if (typeof value !== 'string' || !value || value.length > 4096 || value.includes('\0')) throw new Error('路径无效');
    if (cwd !== undefined) {
      if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) throw new Error('工作目录无效');
      cwd = check(fs.realpathSync(cwd));
      if (!fs.statSync(cwd).isDirectory()) throw new Error('工作目录不是文件夹');
    }
    if (!path.isAbsolute(value) && !cwd) throw new Error('相对路径缺少工作目录');
    return path.resolve(cwd || '/', value);
  }
  return {
    resolveRead(value, {cwd, kind = 'file'} = {}) {
      const full = check(fs.realpathSync(resolve(value, cwd)));
      const stat = fs.statSync(full);
      if (kind === 'directory' ? !stat.isDirectory() : kind === 'any' ? !stat.isFile() && !stat.isDirectory() : !stat.isFile()) throw new Error('只支持普通文件或允许的文件夹');
      return full;
    },
    resolveWrite(value, {cwd} = {}) {
      const requested = resolve(value, cwd);
      const full = check(canonical(requested));
      try { if (!fs.statSync(full).isFile()) throw new Error('输出目标必须是普通文件'); }
      catch (e) { if (e.code !== 'ENOENT') throw e; }
      return full;
    },
  };
}
module.exports = {createPathPolicy, within};
