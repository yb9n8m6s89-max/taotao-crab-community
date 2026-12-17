'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {atomicWriteFile} = require('../atomic-file');
const {redactSecrets} = require('./safety');

const SECTION_LABELS = Object.freeze({goal:'目标',background:'背景',steps:'要做的事（分步）',files:'涉及的文件',constraints:'约束和禁忌',acceptance:'验收标准'});
const MAX_BYTES = 128*1024;
const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
function renderPlan(plan) {
  return '# '+plan.title+'\n\n'+Object.entries(SECTION_LABELS).map(([key,label])=>'## '+label+'\n\n'+plan.sections[key]).join('\n\n')+'\n';
}
function createPlanStore({directory,contextPolicy,maxPlans=500,now=()=>Date.now()}) {
  if (!path.isAbsolute(directory || '') || !contextPolicy?.resolveWorkspace) throw new Error('方案存储配置无效');
  fs.mkdirSync(directory,{recursive:true,mode:0o700});
  if (fs.lstatSync(directory).isSymbolicLink() || !fs.statSync(directory).isDirectory()) throw new Error('方案目录不能是链接');
  directory = fs.realpathSync(directory); fs.chmodSync(directory,0o700);
  const folderStat = fs.statSync(directory);
  function checkDirectory() {
    const current = fs.lstatSync(directory);
    if (!current.isDirectory() || current.ino !== folderStat.ino || current.dev !== folderStat.dev) throw new Error('方案目录已变化');
  }
  function fileFor(id) { if(!validId(id)) throw new Error('方案编号无效'); checkDirectory(); return path.join(directory,id+'.json'); }
  function fields(draft,secrets=[]) {
    if (!draft || typeof draft.title !== 'string' || draft.title.length > 400 || !draft.title.trim() || Array.from(draft.title).length > 200 || /[\r\n\0]/.test(draft.title)) throw new Error('方案标题无效');
    let rawBytes=Buffer.byteLength(draft.title);
    for (const key of Object.keys(SECTION_LABELS)) {
      const text=draft.sections?.[key];
      if(typeof text !== 'string') throw new Error('方案需要包含六个章节');
      if(text.length > MAX_BYTES || (rawBytes+=Buffer.byteLength(text)) > MAX_BYTES-1024) throw new Error('方案超过128KB上限');
    }
    const sections = {};
    for (const key of Object.keys(SECTION_LABELS)) {
      if (typeof draft.sections?.[key] !== 'string' || draft.sections[key].includes('\0')) throw new Error('方案需要包含六个章节');
      sections[key] = redactSecrets(draft.sections[key],secrets);
    }
    const result = {title:redactSecrets(draft.title.trim(),secrets),cwd:contextPolicy.resolveWorkspace(draft.cwd),sections};
    if (Buffer.byteLength(JSON.stringify(result)) > MAX_BYTES-1024) throw new Error('方案超过128KB上限');
    return result;
  }
  function read(id) {
    const file = fileFor(id), fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try {
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.nlink !== 1 || before.size > MAX_BYTES) throw new Error('方案文件无效');
      const buffer = Buffer.alloc(before.size+1); let used=0,count;
      while (used<buffer.length && (count=fs.readSync(fd,buffer,used,buffer.length-used,null))) used+=count;
      const after = fs.fstatSync(fd);
      if (used !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error('方案文件正在变化');
      const plan = JSON.parse(buffer.subarray(0,used).toString('utf8'));
      if (plan.id !== id || !Number.isSafeInteger(plan.revision) || plan.revision < 1 || !Number.isSafeInteger(plan.createdAt) || !Number.isSafeInteger(plan.updatedAt)) throw new Error('方案格式无效');
      // Reading history must not require a still-mounted workspace. Validation of cwd is repeated on save/export/handoff.
      if (!path.isAbsolute(plan.cwd || '') || typeof plan.title !== 'string' || plan.title.length>400 || !plan.sections ||
        Object.keys(SECTION_LABELS).some(key=>typeof plan.sections[key] !== 'string')) throw new Error('方案格式无效');
      return {id,revision:plan.revision,createdAt:plan.createdAt,updatedAt:plan.updatedAt,title:plan.title,cwd:plan.cwd,
        sections:Object.fromEntries(Object.keys(SECTION_LABELS).map(key=>[key,plan.sections[key]]))};
    } finally { fs.closeSync(fd); }
  }
  function entries() {
    checkDirectory(); const names=[],handle=fs.opendirSync(directory);
    try { for(let item;(item=handle.readSync());) {
      if (item.name.endsWith('.json') && validId(item.name.slice(0,-5))) names.push(item.name.slice(0,-5));
      if (names.length > maxPlans) throw new Error('方案数量超过上限，请先整理历史记录');
    }} finally {handle.closeSync();}
    return names;
  }
  function list() {
    return entries().flatMap(id=>{try {const p=read(id);return [{id,title:p.title,cwd:p.cwd,revision:p.revision,updatedAt:p.updatedAt}];} catch {return [];}})
      .sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  function save(draft,{secrets=[]}={}) {
    const value=fields(draft,secrets);
    const previous = draft.id === undefined ? null : read(draft.id);
    if (previous && draft.revision !== previous.revision) throw new Error('方案版本已变化，请刷新后再修改');
    if (!previous && entries().length >= maxPlans) throw new Error('方案已达数量上限，请先整理历史记录');
    const stamp=now(),id=previous?.id || crypto.randomUUID();
    const plan={id,revision:(previous?.revision || 0)+1,createdAt:previous?.createdAt ?? stamp,updatedAt:stamp,...value};
    atomicWriteFile(fileFor(id),JSON.stringify(plan,null,2)+'\n');
    return plan;
  }
  function exportPlan(id,{revision,confirmed=false}={}) {
    if (confirmed !== true) throw new Error('请先勾选同时存进项目');
    const plan=read(id);
    if (plan.revision !== revision) throw new Error('方案版本已变化，请刷新后导出');
    const cwd=contextPolicy.resolveWorkspace(plan.cwd);
    let dir=cwd;
    for (const segment of ['docs','plans']) {
      dir=path.join(dir,segment);
      try {fs.mkdirSync(dir,{mode:0o700});} catch(e) {if(e.code!=='EEXIST') throw e;}
      if (!fs.lstatSync(dir).isDirectory() || fs.realpathSync(dir)!==dir) throw new Error('项目方案目录不能是链接');
    }
    const file=path.join(dir,id+'-r'+revision+'.md');
    // Publish a complete file with an exclusive link. rename would silently replace an existing export.
    const temporary=path.join(dir,'.voice-'+crypto.randomUUID()+'.tmp');
    try {
      const fd=fs.openSync(temporary,'wx',0o600);
      try {fs.writeFileSync(fd,renderPlan(plan));fs.fsyncSync(fd);} finally {fs.closeSync(fd);}
      if (fs.realpathSync(dir)!==dir) throw new Error('项目方案目录已变化');
      fs.linkSync(temporary,file);
    } finally {try {fs.unlinkSync(temporary);} catch(e) {if(e.code!=='ENOENT') throw e;}}
    return file;
  }
  return {save,read,list,export:exportPlan};
}
module.exports = {createPlanStore,renderPlan,SECTION_LABELS};
