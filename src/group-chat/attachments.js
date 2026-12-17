'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { pipeline } = require('node:stream/promises');

const {sensitiveName}=require('../voice/safety');
const ROOT = '群聊附件';
const LIMIT = 500 * 1024 * 1024;
const MAX_FILES = 10;

function groupRoot(group) {
  if (!group || !/^[\w-]{1,128}$/.test(group.id) || !path.isAbsolute(group.cwd || '')) throw Error('群聊工作目录不可用');
  return fs.realpathSync(group.cwd);
}

function checkName(name) {
  if(sensitiveName(name)||/^(?:id_(?:ed25519|ecdsa|dsa)|credentials(?:\.json)?|\.npmrc|\.netrc|helpers\.json\.)/i.test(name))throw Error('敏感文件不能作为群聊附件');
  if (!name || name === '.' || name === '..' || /[\\/\x00-\x1f]/.test(name) || Buffer.byteLength(name) > 255) throw Error('群聊附件名称无效');
}

function checkRegular(stat) {
  if (!stat.isFile() || stat.nlink !== 1) throw Error('附件必须是普通文件，无法使用链接');
  if (stat.size > LIMIT) throw Error('单个附件最大 500 MB');
}

function directory(parent, name, create) {
  const target = path.join(parent,name);
  if (create) {
    try { fs.mkdirSync(target,{mode:0o700}); } catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  if (!fs.lstatSync(target).isDirectory() || fs.realpathSync(target) !== target) throw Error('群聊附件目录发生变化');
  return target;
}

function validateGroupAttachments(group, attachments = []) {
  if (!Array.isArray(attachments) || attachments.length > MAX_FILES) throw Error('一次最多发送 10 个附件');
  if (!attachments.length) return [];
  const cwd = groupRoot(group);
  return attachments.map(item => {
    const relPath = typeof item === 'string' ? item : item?.relPath;
    const parts = typeof relPath === 'string' ? relPath.split('/') : [];
    if (parts.length !== 4 || parts[0] !== ROOT || parts[1] !== group.id || !/^[a-f0-9-]{36}$/.test(parts[2])) throw Error('请重新选择本群上传的附件');
    const name = parts[3];
    checkName(name);
    let dir = cwd;
    for (const part of parts.slice(0,-1)) dir = directory(dir,part,false);
    if(sensitiveName(path.join(dir,name)))throw Error('敏感文件不能作为群聊附件');
    const stat = fs.lstatSync(path.join(dir,name));
    checkRegular(stat);
    return {relPath,name,size:stat.size};
  });
}

async function importGroupFiles(group, sources, checkCurrent = () => {}) {
  const cwd = groupRoot(group);
  if (!Array.isArray(sources) || !sources.length || sources.length > MAX_FILES) throw Error('每次可添加 1 到 10 个附件');
  const base = directory(directory(cwd,ROOT,true),group.id,true);
  const created = [];
  try {
    for (const source of sources) {
      checkCurrent();
      const file = typeof source === 'string' ? source : source?.file;
      if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('请选择本机普通文件');
      if(sensitiveName(file)||sensitiveName(fs.realpathSync(file)))throw Error('敏感文件不能作为群聊附件');
      const name = path.basename(file);
      checkName(name);
      const input = await fs.promises.open(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = await input.stat();
        checkRegular(stat);
        const unchanged = other => ['dev','ino','size','mtimeMs'].every(key => other[key] === stat[key]);
        if (source?.identity && !unchanged(source.identity)) throw Error('上传文件已变化，请重新上传');
        const id = randomUUID(), dir = directory(base,id,true);
        const dest = path.join(dir,name);
        const out = await fs.promises.open(dest,'wx',0o600);
        const relPath = [ROOT,group.id,id,name].join('/');
        created.push({dir,dest,relPath});
        try {
          if (stat.size) await pipeline(input.createReadStream({end:stat.size-1}),out.createWriteStream());
          if (!unchanged(fs.statSync(file)) || fs.statSync(dest).size !== stat.size) throw Error('附件内容已变化，请重新选择');
        } finally { await out.close(); }
      } finally { await input.close(); }
    }
    checkCurrent();
    const paths = created.map(x => x.relPath);
    validateGroupAttachments(group,paths);
    return paths;
  } catch (err) {
    for (const {dir,dest} of created) {
      try { if (fs.realpathSync(dir) === dir) { fs.unlinkSync(dest); fs.rmdirSync(dir); } } catch {}
    }
    throw err;
  }
}

function imageType(bytes) {
  if (bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))) return 'image/png';
  if (bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) return 'image/jpeg';
  if (['GIF87a','GIF89a'].includes(bytes.toString('ascii',0,6))) return 'image/gif';
  if (bytes.toString('ascii',0,4) === 'RIFF' && bytes.toString('ascii',8,12) === 'WEBP') return 'image/webp';
  return '';
}

async function modelAttachmentInput(group, attachments, {vision,prompt}) {
  const files = validateGroupAttachments(group,attachments);
  let textBytes = Math.min(48*1024,Math.max(0,124*1024-Buffer.byteLength(prompt)));
  let imageBytes = 8*1024*1024;
  const images = [], notes = [];
  const cwd = groupRoot(group);
  for (const asset of files) {
    const file = path.join(cwd,asset.relPath);
    const handle = await fs.promises.open(file,fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      checkRegular(opened);
      if (fs.realpathSync(file) !== file || opened.ino !== fs.statSync(file).ino || opened.size !== asset.size) throw Error('附件已变化，请重新选择');
      const prefix = Buffer.alloc(Math.min(asset.size,16));
      await handle.read(prefix,0,prefix.length,0);
      const mime = imageType(prefix);
      const textCandidate = !path.extname(asset.name) || /\.(?:txt|md|mdx|log|csv|tsv|jsonl?|xml|html?|css|svg|ya?ml|ini|toml|js|jsx|ts|tsx|mjs|cjs|py|rb|sh|zsh|rs|go|c|cpp|h|hpp|swift|java|sql|vue|svelte|properties)$/i.test(asset.name);
      const add = value=>notes.push(asset.name+'：'+value);
      if (mime && (!vision || images.length >= 4 || asset.size > Math.min(4*1024*1024,imageBytes))) {
        add(!vision?'模型未声明图像输入能力，仅提供文件名。':'超出本轮图像输入上限，仅提供文件名。');
        continue;
      }
      if (!mime && (!textCandidate || !textBytes)) {
        add(!textCandidate?'此模型无法直接读取该文件格式，可交给工作区助手处理。':'已达到本轮文本附件上限。');
        continue;
      }
      const length = mime ? asset.size : Math.min(asset.size,16*1024,textBytes);
      const bytes = Buffer.alloc(length);
      let read = 0;
      while (read < length) {
        const chunk = await handle.read(bytes,read,length-read,read);
        if (!chunk.bytesRead) throw Error('附件读取不完整，请重新选择');
        read += chunk.bytesRead;
      }
      if (mime) {
        images.push({mediaType:mime,bytes});
        imageBytes -= bytes.length;
        add('已附图像 '+images.length+'。');
      } else {
        let value;
        try {
          value = new TextDecoder('utf-8',{fatal:true}).decode(bytes,{stream:length < asset.size});
          if (/[\u0000-\u0008\u000e-\u001f]/.test(value)) throw Error('binary');
        } catch { add('非 UTF-8 文本，请交给工作区助手读取。'); continue; }
        textBytes -= length;
        add((length < asset.size?'已截取开头 '+length+' 字节':'完整文本')+'\n'+value);
      }
    } finally { await handle.close(); }
  }
  return {prompt:prompt+'\n\n【本轮用户选择的附件内容】\n'+notes.join('\n\n'),images};
}

module.exports = {importGroupFiles, validateGroupAttachments, modelAttachmentInput};
