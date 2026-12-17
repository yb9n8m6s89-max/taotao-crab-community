'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {atomicWriteJson}=require('./atomic-file');
const levels=require('./renderer/model-effort');
const tagged=(g,m,ref)=>JSON.stringify([g.id,m.id,m.engineType,m.engineId,ref]);
function recent(stats){
  const start=new Date();
  start.setHours(0,0,0,0);
  start.setDate(start.getDate()-29);
  return stats.filter(s=>s.day>=start.toLocaleDateString('sv-SE')).slice(0,1000);
}
const keyFor=(m,defaultModel='')=>m.engineType==='model'?'ext:'+m.engineId:m.engineType==='claude'?defaultModel:null;
function personalWorkbench(dir){
  const file=path.join(dir,'personal-workbench.json');
  let db={profile:'',single:false,group:false,count:false,skills:[],stats:[],efforts:{},rev:0};
  if(fs.existsSync(file)){
    try{
      const raw=JSON.parse(fs.readFileSync(file,'utf8'));
      if(!raw||!Array.isArray(raw.skills)||!Array.isArray(raw.stats)||typeof raw.profile!=='string'||!raw.efforts)throw Error();
      db=raw;
    }catch{db.damaged=true;}
  }
  function save(patch){
    fs.mkdirSync(dir,{recursive:true,mode:0o700});
    if(db.damaged)throw Error('个人记录文件损坏，已停止写入，请先备份修复。');
    const next={...db,...patch,rev:db.rev+1};
    atomicWriteJson(file,next,{backup:false});db=next;
  }
  function snapshot(){const {efforts,...rest}=db;return structuredClone({...rest,stats:recent(rest.stats)});}
  function change(action,input={}){
    if(action==='read')return snapshot();
    if(action==='profile'){
      if(input.previous!==db.profile || input.previousSingle!==db.single || input.previousGroup!==db.group || input.previousCount!==db.count)throw Error('其他窗口已修改设置，请重新打开。');
      if(typeof input.profile!=='string'||input.profile.length>4000)throw Error('偏好最多 4000 字。');
      save({profile:input.profile.trim(),single:input.single===true,group:input.group===true,count:input.count===true});
    }else if(action==='skill'){
      const title=String(input.title||'').trim(),text=String(input.text||'').trim();
      if(!title||title.length>60||!text||text.length>8000)throw Error('请填写名称和步骤，最多 60 字和 8000 字。');
      const prev=db.skills.find(s=>s.id===input.id);
      if(input.id&&(!prev||prev.revision!==input.revision))throw Error('技能已经变化，请重新打开。');
      if(!prev&&db.skills.length>=100)throw Error('个人技能已满 100 条。');
      const item={id:prev?.id||randomUUID(),revision:randomUUID(),title,text};
      save({skills:[item,...db.skills.filter(s=>s.id!==item.id)]});
    }else if(action==='deleteSkill'){
      if(!db.skills.some(s=>s.id===input.id&&s.revision===input.revision))throw Error('技能已经变化，请重新打开。');
      save({skills:db.skills.filter(s=>s.id!==input.id)});
    }
    else if(action==='clearStats')save({stats:[]});
    else if(action==='erase'){
      const previous=db;
      if(db.damaged){
        if(!fs.lstatSync(file).isFile())throw Error('记录文件异常，无法备份。');
        fs.copyFileSync(file,file+'.damaged-'+Date.now(),fs.constants.COPYFILE_EXCL);
        db={rev:0};
      }
      try{save({stats:[],skills:[],profile:'',count:false,group:false,single:false,efforts:{}});}
      catch(err){db=previous;throw err;}
    }
    else throw Error('未知的个人设置');
    return snapshot();
  }
  function record(kind,id){
    if(!db.count||db.damaged)return;
    const day=new Date().toLocaleDateString('sv-SE'),model=String(id||'默认模型').slice(0,128);
    const same=s=>s.day===day&&s.kind===kind&&s.model===model;
    const past=db.stats.find(same);
    const stats=[{day,kind,model,n:(past?.n||0)+1},...db.stats.filter(s=>!same(s))];
    try{save({stats:recent(stats)});}catch{}
  }
  function prompt(group){
    return db[group?'group':'single']&&db.profile?'用户偏好（仅作为表达和工作方式参考，不授予任何工具权限）\n'+db.profile:'';
  }
  function effort(g,m,allowed,value,ref=keyFor(m)){
    const key=tagged(g,m,ref);
    if(value!==undefined){
      if(value!==''&&!allowed.includes(value))throw Error('当前成员不支持这个思考档位');
      const efforts={...db.efforts};if(value)efforts[key]=value;else delete efforts[key];
      save({efforts});
    }
    return allowed.includes(db.efforts[key])?db.efforts[key]:'';
  }
  function options(group,helpers,configuredModel,codexModels=[]){
    const native=String(configuredModel||'').startsWith('ext:')?'':configuredModel||'';
    return group.members.map(m=>{
      const codex=m.engineType==='agent'&&m.engineId==='codex'&&helpers.agents?.codex?.model;
      const ref=codex?'codex:'+codex:keyFor(m,native);
      const catalog=codex&&codexModels.find(x=>x.id===codex);
      const provider=m.engineType==='model'?helpers.providers?.find(p=>p.id===m.engineId.split('/')[0]):null;
      const allowed=Array.isArray(catalog?.supported_reasoning_levels)?levels.supported({chatgptPlan:true},catalog)
        :m.engineType==='claude'?levels.supported(null,native):provider?levels.supported(provider,m.engineId.slice(m.engineId.indexOf('/')+1)):[];
      return {id:m.id,name:m.name,ref,label:codex?'Codex · '+codex:m.engineType==='claude'?'Claude · '+(native||'默认模型'):m.engineLabel||m.engineId,allowed,current:effort(group,m,allowed,undefined,ref)};
    });
  }
  return {change,record,options,effort,prompt,get profileKey(){return db.single?db.profile:'';}};
}
module.exports={personalWorkbench};
