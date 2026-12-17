'use strict';
const fs=require('node:fs'),path=require('node:path');
function snapshot(dir, limit = 20000, strict = false) {
  const map = new Map();
  const skip = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.venv', '__pycache__']);
  const walk = (d, depth) => {
    if (strict && (map.size >= limit || depth > 100)) throw new Error('工作区超过只读快照范围，无法安全验证只读派活');
    if (!strict && (map.size >= limit || depth > 10)) return;
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (e) {
      if (strict) throw e;
      return;
    }
    for (const e of entries) {
      if (!strict && skip.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (strict) {
        if (map.size >= limit) throw new Error('工作区超过只读快照范围，无法安全验证只读派活');
        const st = fs.lstatSync(p);
        map.set(p, [st.mode, st.size, st.mtimeMs, st.ctimeMs, st.isSymbolicLink() ? fs.readlinkSync(p) : ''].join(':'));
        if (st.isDirectory()) walk(p, depth + 1);
        continue;
      }
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.isFile()) {
        try {
          const st = fs.statSync(p);
          map.set(p, st.mtimeMs + ':' + st.size);
        } catch {}
      }
    }
  };
  walk(dir, 0);
  return map;
}

function changes(before,after,cwd){const out=[];for(const [file,signature]of after)if(before.get(file)!==signature)out.push((before.has(file)?'修改 ':'新增 ')+path.relative(cwd,file));for(const file of before.keys())if(!after.has(file))out.push('删除 '+path.relative(cwd,file));return out.slice(0,200);}
// 只为本机审查保留有界文本基线；结果回给调用模型时只含文件名，不含这些正文。
function captureTexts(files,cwd,{denied=[]}={}){
 const policy=require('../path-policy').createPathPolicy({roots:[cwd],denied}),out=new Map();let bytes=0;
 for(const file of files){
  if(out.size>=200||bytes>=2*1024*1024)break;
  const rel=path.relative(cwd,file);if(rel.split(path.sep).some(p=>/^(?:\.env(?:\..*)?|\.ssh|\.claude|\.codex|\.dsh|helpers\.json)$|(?:api[_-]?key|secret|credential|password)|\.(?:key|pem|p12)$/i.test(p)))continue;
  let fd;try{const full=policy.resolveRead(file);fd=fs.openSync(full,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));const stat=fs.fstatSync(fd);if(!stat.isFile()||stat.size>256*1024||bytes+stat.size>2*1024*1024)continue;const bounded=Buffer.alloc(stat.size+1);let count=0;while(count<bounded.length){const n=fs.readSync(fd,bounded,count,bounded.length-count,null);if(!n)break;count+=n;}if(count!==stat.size)continue;const buffer=bounded.subarray(0,count);if(buffer.includes(0))continue;const text=buffer.toString('utf8');if(!Buffer.from(text).equals(buffer))continue;out.set(file,text);bytes+=buffer.length;}catch{}finally{if(fd!==undefined)fs.closeSync(fd);}
 }
 return out;
}
function textDiffs(before,after,cwd,beforeFiles){const out=[];const keys=new Set([...before.keys(),...after.keys()]);for(const file of keys){if(!beforeFiles.has(file)&&after.has(file))out.push({path:path.relative(cwd,file),before:'',after:after.get(file)});else if(before.has(file)&&!fs.existsSync(file))out.push({path:path.relative(cwd,file),before:before.get(file),after:''});else if(before.has(file)&&after.has(file)&&before.get(file)!==after.get(file))out.push({path:path.relative(cwd,file),before:before.get(file),after:after.get(file)});}return out.slice(0,200);}
module.exports={snapshot,changes,captureTexts,textDiffs};
