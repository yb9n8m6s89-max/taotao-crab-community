// 远程控制：接收手机分块上传的文件（截图、文档等），存到「下载/手机上传/日期/」。
// 服务器只在内存里转发，不落盘；这里按顺序写入 .part 文件，最后一块到了再改成正式文件名。
// 协议见 remote/PROTOCOL.md 的 upload / upload_ack / upload_cancel。
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const { createBinaryUploads } = require('./remote-upload-v2');
const {createUploadOwnership}=require('./session-upload-ownership');

const MAX_SIZE = 500 * 1024 * 1024; // 单个文件上限
const MAX_CHUNK = 1024 * 1024; // 单块解码后的上限
const IDLE_MS = 2 * 60 * 1000; // 2 分钟没有新块就放弃并删掉半成品

function uploadRoot() {
  return path.join(os.homedir(), 'Downloads', '手机上传');
}

function safeName(name) {
  let n = String(name || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  if (!n) n = '文件';
  if (Buffer.byteLength(n) > 200) {
    const ext = path.extname(n).slice(0, 16);
    n = n.slice(0, 80) + ext;
  }
  return n;
}

function uniquePath(dir, name) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name);
  for (let i = 1; fs.existsSync(p) || fs.existsSync(p + '.part'); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function createUploads({ send, log = () => {}, rootDir = uploadRoot(), tempDir = path.join(os.tmpdir(), 'taotao-remote-uploads'), getOperationContext, ownershipFile, validateOwner=()=>null, now = Date.now }) {
  const jobs = new Map(); // id -> { from, file, fd, size, received, seq, timer }
  const ownership=createUploadOwnership({file:ownershipFile,rootDir,tempDir});
  const binary = createBinaryUploads({send, rootDir, tempDir, getOperationContext, now, safeName, validateOwner, onWillPublish:ownership.reserve,onPartial:directory=>ownership.forget(directory),onCreated:(directory,owner)=>ownership.record(directory,owner,true), legacyCount: () => jobs.size, legacyHas: id => jobs.has(id)});

  function drop(id, removeFile = true) {
    const j = jobs.get(id);
    if (!j || j.deleting) return;
    jobs.delete(id);
    clearTimeout(j.timer);
    try { fs.closeSync(j.fd); } catch {}
    if (removeFile) try { fs.unlinkSync(j.file + '.part');ownership.forget(j.file+'.part'); } catch {}
  }

  function touch(id) {
    const j = jobs.get(id);
    if (!j) return;
    clearTimeout(j.timer);
    j.timer = setTimeout(() => {
      log('upload: 超时放弃 ' + path.basename(j.file));
      drop(id);
    }, IDLE_MS);
  }

  function handle(m, payload) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'upload_init' || m.t === 'upload_status' || m.resumeToken !== undefined || m.agentEpoch !== undefined || payload !== undefined) return binary.handle(m, payload);
    const reply = (ok, extra = {}) => send({ t: 'upload_ack', to: m.from, reqId: m.reqId, id: m.id, seq: m.seq, ok, ...extra });
    const id = typeof m.id === 'string' && /^[\w-]{6,64}$/.test(m.id) ? m.id : '';
    if (!id) return reply(false, { error: '上传编号无效' });
    if (binary.has(id)) return reply(false, { error: '上传身份不匹配' });
    let j = jobs.get(id);
    if(j?.deleting)return reply(false,{error:'这个对话的上传正在删除'});
    if (j && m.from !== j.from) return reply(false, { error: '上传来源不一致' });

    if (m.t === 'upload_cancel') {
      drop(id);
      return reply(true);
    }

    try {
      if (m.seq === 0) {
        if (!j && jobs.size + binary.activeCount() >= 3) return reply(false, { error: '最多同时上传 3 个文件，请等待其他文件完成' });
        if (j) drop(id);
        const size = Number(m.size);
        if (!Number.isFinite(size) || size < 0) return reply(false, { error: '文件大小无效' });
        if (size > MAX_SIZE) return reply(false, { error: '文件太大了（最大 500MB）' });
        const owner=validateOwner(m);
        const day = new Date();
        const dir = path.join(rootDir, `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`);
        fs.mkdirSync(dir, { recursive: true });
        const file = uniquePath(dir, safeName(m.name));
        j = { from: m.from, owner, file, fd: fs.openSync(file + '.part', 'w'), size, received: 0, seq: 0 };
        jobs.set(id, j);
        ownership.record(file+'.part',owner,false,true);
      }
      if (!j) return reply(false, { error: '上传已失效，请重新上传' });
      if (m.from !== j.from) return reply(false, { error: '上传来源不一致' });
      if (m.seq !== j.seq) throw new Error('数据块顺序不对，请重新上传');
      const buf = Buffer.from(typeof m.data === 'string' ? m.data : '', 'base64');
      if (buf.length > MAX_CHUNK) throw new Error('数据块太大');
      if (j.received + buf.length > j.size) throw new Error('收到的数据比文件大小多');
      if (buf.length) fs.writeSync(j.fd, buf);
      j.received += buf.length;
      j.seq++;
      if (!m.last) {
        touch(id);
        return reply(true, { received: j.received });
      }
      if (j.received !== j.size) throw new Error('文件不完整（' + j.received + ' / ' + j.size + '）');
      fs.closeSync(j.fd);
      const partial=j.file+'.part';
      for(;;){
        const undo=ownership.reserve(j.file,partial,j.owner);
        try{fs.linkSync(partial,j.file);break;}
        catch(error){undo();if(error.code!=='EEXIST')throw error;j.file=uniquePath(path.dirname(j.file),safeName(m.name));}
      }
      fs.unlinkSync(partial);ownership.forget(partial);
      clearTimeout(j.timer);
      jobs.delete(id);
      log('upload: 已保存 ' + j.file);
      return reply(true, { received: j.received, done: true, path: j.file, name: path.basename(j.file) });
    } catch (e) {
      drop(id);
      return reply(false, { error: e.message || String(e) });
    }
  }

  // 只有用户关闭远程控制或退出应用时调用；暂时断网保留 v2 半成品。
  function reset() {
    for (const id of [...jobs.keys()]) drop(id);
    return binary.reset();
  }

  function preflightSession(cwd,id){
    ownership.preflight(cwd,id);
    for(const j of jobs.values())if(j.owner?.cwd===cwd&&j.owner.id===id)ownership.verify(j.file+'.part',cwd,id);
  }
  async function trashSession(cwd,id,trashItem,assertCurrent=()=>{}) {
    preflightSession(cwd,id);
    const checkedTrash=async target=>{assertCurrent();if(ownership.verify(target,cwd,id))await trashItem(target);};
    for(const [key,j] of jobs)if(j.owner?.cwd===cwd&&j.owner.id===id){
      assertCurrent();j.deleting=true;clearTimeout(j.timer);if(j.fd!==undefined){fs.closeSync(j.fd);j.fd=undefined;}
      await checkedTrash(j.file+'.part');jobs.delete(key);assertCurrent();
    }
    await binary.trashSession(cwd,id,checkedTrash,assertCurrent);
    await ownership.trash(cwd,id,trashItem,assertCurrent);
  }
  return { handle, reset, resolveGroupUpload:binary.resolveGroupUpload, root: () => rootDir,bindSession:ownership.bind,preflightSession,trashSession };
}

module.exports = { createUploads, uploadRoot };
