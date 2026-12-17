'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const RESOURCES=path.join(__dirname,'..','resources');
const digest=value=>crypto.createHash('sha256').update(value).digest('hex');
function catalog(resources=RESOURCES){
 return JSON.parse(fs.readFileSync(path.join(resources,'library.json'),'utf8')).map(item=>({...item,content:fs.readFileSync(path.join(resources,item.resource),'utf8')}));
}
function copyLibraryResources(target){
 const destination=path.join(target,'resources');fs.mkdirSync(destination,{recursive:true});
 for(const name of ['library.json','experts','skills'])fs.cpSync(path.join(RESOURCES,name),path.join(destination,name),{recursive:true});
}
function createLibrary(configDir,{resources=RESOURCES}={}){
 // A symlinked config dir (e.g. ~/.claude -> another disk) is the user's choice: resolve it once and only police links below it.
 const root=(()=>{const r=path.resolve(configDir);try{return fs.realpathSync(r);}catch{return r;}})(),items=catalog(resources),manifest=path.join(root,'.crab-library.json');
 const conflict=()=>{throw Error('LIBRARY_CONFLICT');};
 const stat=file=>{try{return fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
 // Check every existing ancestor as well as the leaf; never follow user symlinks.
 function safe(file,directory=false){
  const parents=[];let current=path.dirname(file);while(current!==path.dirname(current)&&(current===root||current.startsWith(root+path.sep))){parents.push(current);current=path.dirname(current);}
  for(const parent of parents){const s=stat(parent);if(s&&(!s.isDirectory()||s.isSymbolicLink()))conflict();}
  const s=stat(file);if(s&&(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile()||s.nlink!==1)))conflict();return s;
 }
 function read(file){
  if(!safe(file))return null;
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try{const s=fs.fstatSync(fd);if(!s.isFile()||s.nlink!==1||s.size>512*1024)conflict();return fs.readFileSync(fd,'utf8');}finally{fs.closeSync(fd);}
 }
 function load(){
  try{
   const raw=read(manifest);if(raw===null)return {owner:'taotao-crab-library',version:1,entries:{}};
   const value=JSON.parse(raw);if(value.owner!=='taotao-crab-library'||value.version!==1||!value.entries||Array.isArray(value.entries)||typeof value.entries!=='object')throw Error();
   for(const [id,hash]of Object.entries(value.entries))if(!items.some(x=>x.id===id)||typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))throw Error();
   return value;
  }catch{throw Error('LIBRARY_MANIFEST');}
 }
 function status(item,record){
  try{
   const file=path.join(root,item.file),content=read(file);
   if(content===null)return 'disabled';
   return record.entries[item.id]===digest(content)&&content.includes('<!-- taotao-crab-library: '+item.id+';')?'enabled':'conflict';
  }catch{return 'conflict';}
 }
 function save(record){
  safe(root,true);safe(manifest);fs.mkdirSync(root,{recursive:true,mode:0o700});
  const temp=path.join(root,'.crab-library-'+crypto.randomUUID()+'.tmp');
  try{fs.writeFileSync(temp,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600});safe(manifest);fs.renameSync(temp,manifest);}finally{try{fs.unlinkSync(temp);}catch(e){if(e.code!=='ENOENT')throw e;}}
 }
 function list(){const record=load();return items.map(item=>({...item,status:status(item,record)}));}
 function set(id,enabled){
  const item=items.find(x=>x.id===id);if(!item||typeof enabled!=='boolean')throw Error('LIBRARY_INPUT');
  const record=load(),before=status(item,record),file=path.join(root,item.file);if(before==='conflict')conflict();
  if(enabled&&before==='enabled')return {...item,status:before};
  if(enabled){
   safe(path.dirname(file),true);fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});safe(file);
   // wx refuses a collision even when it appears after the initial inspection.
   fs.writeFileSync(file,item.content,{flag:'wx',mode:0o600});record.entries[id]=digest(item.content);save(record);
  }else{
   if(before==='enabled'){
    // Recheck bytes immediately before deletion; edited or unowned files remain untouched.
    if(status(item,record)!=='enabled')conflict();fs.unlinkSync(file);
   }
   if(Object.hasOwn(record.entries,id)){delete record.entries[id];save(record);}
  }
  return {...item,status:enabled?'enabled':'disabled'};
 }
 return {list,set};
}
module.exports={catalog,createLibrary,copyLibraryResources};
