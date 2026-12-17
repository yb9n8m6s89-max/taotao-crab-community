'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {createPathPolicy} = require('./path-policy');
const IMAGE = {'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.gif':'image/gif','.webp':'image/webp','.svg':'image/svg+xml'};

function createRemoteFiles({getConfig, dataDir, home = os.homedir(), uploadRoot, ignored = new Set()}) {
  const upload = uploadRoot || path.join(home, 'Downloads', '手机上传');
  const denied = [dataDir, path.join(home,'Library','Application Support','Claude-CLI-Desktop'), ...['.ssh','.claude','.codex','.aws','.gnupg','Library/Keychains'].map(p=>path.join(home,p))];
  function policy(uploadsOnly = false) {
    const cfg = getConfig();
    return createPathPolicy({roots:uploadsOnly ? [upload] : [...(Array.isArray(cfg.workspaces) ? cfg.workspaces : []),cfg.currentWorkspace,upload],denied});
  }
  function read(m) {
    const out = {t:'file',to:m.from,reqId:m.reqId,path:''};
    try {
      const cfg = getConfig();
      const cwd = m.cwd || cfg.currentWorkspace;
      const p = policy().resolveRead(m.path,{cwd:cwd || undefined,kind:'any'});
      out.path = p;
      const st = fs.statSync(p); out.size=st.size; out.mtime=st.mtimeMs;
      if (st.isDirectory()) return {...out,dir:true,entries:fs.readdirSync(p,{withFileTypes:true})
        .filter(d=>!d.name.startsWith('.') && !ignored.has(d.name) && !d.isSymbolicLink() && (d.isFile() || d.isDirectory()))
        .sort((a,b)=>Number(b.isDirectory())-Number(a.isDirectory()) || a.name.localeCompare(b.name))
        .slice(0,500).map(d=>({name:d.name,isDir:d.isDirectory()}))};
      const mediaType=IMAGE[path.extname(p).toLowerCase()];
      const max=mediaType ? 8*1024*1024 : 2*1024*1024;
      const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
      try {
        const current=fs.fstatSync(fd);
        if (!current.isFile()) throw new Error('只支持普通文件');
        if (mediaType && current.size>max) throw new Error('图片太大，请在电脑上查看');
        const buf=Buffer.alloc(Math.min(current.size,max));
        const count=fs.readSync(fd,buf,0,buf.length,0); const data=buf.subarray(0,count);
        if (mediaType) return {...out,mediaType,data:data.toString('base64')};
        if (data.subarray(0,8000).includes(0)) return {...out,binary:true};
        return {...out,text:data.toString('utf8'),truncated:current.size>max};
      } finally { fs.closeSync(fd); }
    } catch(e) { return {...out,error:e.code==='ENOENT' ? '文件不存在' : e.message}; }
  }
  function validateAttachments(paths) {
    if (!Array.isArray(paths) || paths.length>20) throw new Error('附件列表无效');
    const p=policy(true);
    return paths.map(value=>p.resolveRead(value));
  }
  const validateCwd=value=>policy().resolveRead(value,{kind:'directory'});
  function validateGroupCwd(value, existingGroup) {
    try { return validateCwd(value); }
    catch (error) {
      if (!existingGroup || error.code !== 'ENOENT' || !path.isAbsolute(value)) throw error;
      // Allow the desktop runner to recreate a saved leaf directory only under an
      // existing allowed parent. Reject a dangling symlink at that leaf.
      const out = policy().resolveWrite(value);
      validateCwd(path.dirname(out));
      try { fs.lstatSync(value); } catch (statError) { if (statError.code === 'ENOENT') return out; throw statError; }
      throw Error('群聊工作区不可用');
    }
  }
  function validateCommand(message) {
    const m={...message};
    if(m.cwd !== undefined) m.cwd=validateCwd(m.cwd);
    for(const key of ['sessionId','convKey']) {
      if(m[key] != null && (typeof m[key]!=='string' || !/^[\w-]{1,128}$/.test(m[key]))) throw new Error('对话编号无效');
    }
    return m;
  }
  return {read,validateAttachments,validateCwd,validateGroupCwd,validateCommand};
}
module.exports={createRemoteFiles};
