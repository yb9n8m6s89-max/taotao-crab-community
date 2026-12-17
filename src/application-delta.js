'use strict';
// Patch an isolated copy of the application only. Links, directory replacements
// and runtime reorganizations require the full signed app.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const maxOutputLength=80*1024**2;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function check(ok){if(!ok)throw Error('增量包与应用不符，已保留当前版本。');}
function inventory(root){
 const files=new Map();
 function walk(dir){
  for(const name of fs.readdirSync(path.join(root,dir))){
   const rel=path.join(dir,name),file=path.join(root,rel),st=fs.lstatSync(file);
   if(st.isDirectory()){walk(rel);continue;}
   check(st.isSymbolicLink()||st.isFile());
   files.set(rel,st.isSymbolicLink()?{link:fs.readlinkSync(file)}:{mode:st.mode&511,size:st.size,hash:sha(fs.readFileSync(file))});
  }
 }
 walk('Contents');
 return files;
}
function makeDelta(previous,next){
 const before=inventory(previous),after=inventory(next),ops=[];
 let total=0;
 for(const name of new Set([...before.keys(),...after.keys()])){
  const a=before.get(name),b=after.get(name);
  if(JSON.stringify(a)===JSON.stringify(b))continue;
  if(a?.link||b?.link)return null;
  if(!b){
   const parent=path.dirname(name);
   ops.push({name,remove:true,prune:parent!=='Contents'&&!fs.existsSync(path.join(next,parent))});
   continue;
  }
  total+=b.size;
  if(total>48*1024**2)return null;
  ops.push({name,mode:b.mode,hash:b.hash,data:fs.readFileSync(path.join(next,name),'base64')});
 }
 if(!ops.length||ops.length>8192)return null;
 const raw=Buffer.from(JSON.stringify(ops));
 return raw.length>maxOutputLength?null:zlib.gzipSync(raw);
}
function selectDelta(manifest,version,cdhash,full=false){
 if(full||version.split('.')[0]!==manifest.version.split('.')[0]||!Array.isArray(manifest.deltas))return null;
 const row=manifest.deltas.find(x=>x?.from===version&&x.base===cdhash);
 if(!row)return null;
 check(/^[a-f0-9]{40}$/.test(row.base)&&/^[a-f0-9]{64}$/.test(row.sha256)&&/^[a-z0-9._-]+\.delta$/i.test(row.file)&&
  Number.isSafeInteger(row.bytes)&&row.bytes>0&&row.bytes<manifest.bytes&&row.bytes<=maxOutputLength);
 return row;
}
function applyDelta(root,bytes){
 const ops=JSON.parse(zlib.gunzipSync(bytes,{maxOutputLength}).toString('utf8'));
 check(fs.lstatSync(root).isDirectory()&&Array.isArray(ops)&&ops.length&&ops.length<=8192);
 const seen=new Set();
 for(const op of ops){
  check(typeof op.name==='string'&&op.name.startsWith('Contents/')&&!/[\\\0]/.test(op.name)&&!seen.has(op.name));
  seen.add(op.name);
  const parts=op.name.split('/');
  check(parts.every(p=>p&&p!=='.'&&p!=='..'));
  let dir=root;
  for(const part of parts.slice(0,-1)){
   dir=path.join(dir,part);
   const st=fs.lstatSync(dir,{throwIfNoEntry:false});
   if(!st)fs.mkdirSync(dir,{mode:0o755});
   else check(st.isDirectory());
  }
  const file=path.join(root,op.name),old=fs.lstatSync(file,{throwIfNoEntry:false});
  check(!old||old.isFile());
  if(op.remove===true){
   check(old);fs.unlinkSync(file);
   if(op.prune && dir!==path.join(root,'Contents') && !fs.readdirSync(dir).length)fs.rmdirSync(dir);
   continue;
  }
  check(typeof op.data==='string'&&Number.isInteger(op.mode)&&op.mode>=0&&op.mode<=511);
  const data=Buffer.from(op.data,'base64');
  check(sha(data)===op.hash);
  if(old)fs.unlinkSync(file);
  fs.writeFileSync(file,data,{flag:'wx',mode:op.mode});
  fs.chmodSync(file,op.mode);
 }
}
module.exports={makeDelta,selectDelta,applyDelta};
