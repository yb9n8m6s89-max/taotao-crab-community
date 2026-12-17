'use strict';
const fs=require('node:fs'),path=require('node:path');
const gib=1024**3;
function available(p){const s=fs.statfsSync(p);return s.bavail*s.bsize;}
function select(home,internal,external){
 const disks=[{root:home,free:internal},...external.filter(d=>d.free>=2*gib).sort((a,b)=>b.free-a.free)];
 const selected=internal<4*gib&&disks.length>1?1:0;
 return {disks,selected};
}
async function destinations(home,run){
 const external=[];
 for(const volume of fs.readdirSync('/Volumes',{withFileTypes:true})){
  if(!volume.isDirectory()||volume.name.startsWith('.'))continue;
  const root=path.join('/Volumes',volume.name);
  try{
   if(fs.statSync(root).dev===fs.statSync('/Volumes').dev)continue;
   const info=await run('/usr/sbin/diskutil',['info','-plist',root],6000);
   const yes=k=>new RegExp('<key>'+k+'</key>\\s*<true\\s*/>').test(info);
   if(yes('Internal')||yes('ReadOnlyVolume')||yes('ReadOnlyMedia')||!/<string>(apfs|hfs)<\/string>/i.test(info)||!/<key>Internal<\/key>\s*<false\s*\/>/.test(info))continue;
   fs.accessSync(root,fs.constants.W_OK);
   external.push({root,free:available(root),dev:fs.statSync(root).dev});
  }catch{}
 }
 return select(home,available(home),external);
}
function checkDisk(home,disk){
 if(!disk||disk.root===home){if(available(home)<1.5*gib)throw Error('系统盘可用空间不足，至少需要 1.5 GB。');return;}
 const root=disk.root;
 try{
 if(path.dirname(root)!=='/Volumes'||!fs.lstatSync(root).isDirectory()||fs.statSync(root).dev!==disk.dev||
    available(root)<2*gib||available(home)<gib)throw Error();
 }catch{throw Error('请检查外接硬盘是否仍在，系统盘至少需要 1 GB。');}
}
module.exports={destinations,select,checkDisk};
