'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validVoiceServices}=require('./service-config');
const {redactSecrets}=require('./safety');
const LIMIT=100,RECORD_BYTES=16384,SAMPLE_BYTES=10*1024*1024,PREVIEW_BYTES=8*1024*1024;
const messages={VOICE_CLONE_REMOVED:'这个音色已经移除了',VOICE_CLONE_ARGUMENT:'复刻音色参数或授权无效',VOICE_CLONE_UNAVAILABLE:'语音服务当前不可用，请检查配置',VOICE_CLONE_BUSY:'此服务正在处理音色，请稍后再试',
  VOICE_CLONE_UNKNOWN:'音色操作结果尚未确认，请先刷新状态，不要重复创建或删除',VOICE_CLONE_STORAGE:'音色操作记录不可用，请先检查记录，不能重复提交',
  VOICE_CLONE_LIMIT:'音色操作记录已达100份上限，未提交新操作',VOICE_CLONE_CANCELLED:'已取消音色操作',VOICE_CLONE_ACTIVATION:'此音色尚不符合激活确认条件，请先刷新状态',
  VOICE_DELETE_UNSUPPORTED:'豆包暂未提供已核实的音色删除接口，请到官方控制台管理',
  VOICE_DELETE_LOCAL:'已从本机移除该音色记录，平台上的声音请到火山引擎控制台删除。本机操作不改变平台状态，也不影响平台计费。',
  VOICE_PREVIEW_UNAVAILABLE:'此音色暂未提供可用的训练试听，请刷新状态后重试',VOICE_AUDIO_LIMIT:'语音数据超过大小或时长上限'};
const fail=code=>Object.assign(new Error(messages[code]),{code});
const safe=error=>fail(Object.hasOwn(messages,error?.code)?error.code:'VOICE_CLONE_STORAGE');
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const sid=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,64}$/.test(value)&&!['__proto__','constructor','prototype'].includes(value);
const vid=value=>typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9_.-]{0,255}$/.test(value);
const label=value=>typeof value==='string'&&!!value.trim()&&value.length<=80&&!/[\x00-\x1f\x7f]/.test(value);
const copy=value=>JSON.parse(JSON.stringify(value));
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.mode===b.mode;
const stamp=value=>Number.isSafeInteger(value)&&value>=0;
function checkSignal(signal){if(signal!==undefined&&(!signal||typeof signal.addEventListener!=='function'||typeof signal.removeEventListener!=='function'))throw fail('VOICE_CLONE_ARGUMENT');if(signal?.aborted)throw fail('VOICE_CLONE_CANCELLED');}
function validSample(bytes,vendor){
  if(bytes.length<44||bytes.length>SAMPLE_BYTES||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt32LE(4)!==bytes.length-8)throw fail('VOICE_CLONE_ARGUMENT');
  let at=12,format,data,count=0;
  while(at<bytes.length){
    if(++count>128||at+8>bytes.length)throw fail('VOICE_CLONE_ARGUMENT');const kind=bytes.toString('ascii',at,at+4),size=bytes.readUInt32LE(at+4),start=at+8,end=start+size;
    if(end>bytes.length)throw fail('VOICE_CLONE_ARGUMENT');
    if(kind==='fmt '){
      if(format||size<16)throw fail('VOICE_CLONE_ARGUMENT');const channels=bytes.readUInt16LE(start+2),rate=bytes.readUInt32LE(start+4);
      if(bytes.readUInt16LE(start)!==1||bytes.readUInt16LE(start+14)!==16||bytes.readUInt16LE(start+12)!==channels*2||bytes.readUInt32LE(start+8)!==rate*channels*2||
        (vendor==='qwen'?![1,2].includes(channels)||rate<16000||rate>192000:channels!==1||rate<8000||rate>48000))throw fail('VOICE_CLONE_ARGUMENT');format={channels,rate};
    }
    if(kind==='data'){if(data!==undefined||!size)throw fail('VOICE_CLONE_ARGUMENT');data=size;}at=end+size%2;
  }
  if(at!==bytes.length||!format||data===undefined||data%(format.channels*2)||data/(format.channels*format.rate*2)>60)throw fail('VOICE_CLONE_ARGUMENT');
}
function voiceValid(voice,vendor){
  const service={id:'fixture',vendor,enabled:false,auth:{mode:'api-key'},ttsModel:vendor==='qwen'?'qwen-audio-3.1-tts-flash':'seed-tts-2.0-standard',clonedVoices:[voice]};
  if(vendor==='qwen')Object.assign(service,{region:'cn-beijing',workspaceId:'fixture'});
  return validVoiceServices({version:1,services:[service]});
}

function createVoiceClones({directory,getServices,updateServices,providers,getSecrets}={}){
  if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.length>4096||directory.includes('\0')||[getServices,updateServices,getSecrets].some(fn=>typeof fn!=='function')||!providers||typeof providers!=='object')throw fail('VOICE_CLONE_ARGUMENT');
  let root;
  try{fs.mkdirSync(directory,{recursive:true,mode:0o700});const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink())throw Error();directory=fs.realpathSync(directory);fs.chmodSync(directory,0o700);root=fs.lstatSync(directory);}catch{throw fail('VOICE_CLONE_STORAGE');}
  const active=new Map(),remembered=new Map();
  function checkDirectory(){const st=fs.lstatSync(directory);if(!st.isDirectory()||st.isSymbolicLink()||st.dev!==root.dev||st.ino!==root.ino||fs.realpathSync(directory)!==directory)throw fail('VOICE_CLONE_STORAGE');}
  function secrets(){const values=getSecrets();if(!Array.isArray(values)||values.length>256||values.some(value=>typeof value!=='string'||value.length>16384))throw fail('VOICE_CLONE_UNAVAILABLE');return values.filter(Boolean);}
  function cleanName(name){return redactSecrets(name,secrets()).replace(/\b(?:https?|file):\/\/\S+/giu,'[已隐藏]').slice(0,80);}
  function checkPublicId(id){if(!vid(id)||secrets().some(secret=>id.includes(secret)))throw fail('VOICE_CLONE_UNAVAILABLE');return id;}
  function allServices(){const value=getServices();if(!validVoiceServices({version:1,services:value}))throw fail('VOICE_CLONE_UNAVAILABLE');return copy(value);}
  function service(id,network=false){if(!sid(id))throw fail('VOICE_CLONE_ARGUMENT');const value=allServices().find(item=>item.id===id);if(!value||network&&!value.enabled)throw fail('VOICE_CLONE_UNAVAILABLE');return value;}
  // Credentials are not an account oracle. Bind receipts to their exact private credential
  // generation; neither a rotated key nor another account may resolve an old side effect.
  const fingerprint=auth=>crypto.createHash('sha256').update(JSON.stringify([auth.mode,auth.apiKey||'',auth.appId||'',auth.accessToken||''])).digest('hex');
  const identity=value=>crypto.createHash('sha256').update(JSON.stringify([value.vendor,value.region||'',value.workspaceId||'',value.projectName||'',fingerprint(value.auth)])).digest('hex');
  const unresolved=record=>['pending','unknown'].includes(record.status);
  function current(record,network=true){const value=service(record.serviceId,network);if(identity(value)!==record.identity||value.vendor!==record.vendor)throw fail('VOICE_CLONE_UNKNOWN');return value;}
  function provider(value){const result=providers[value.vendor];if(!result||typeof result.createVoice!=='function'||typeof result.getVoice!=='function')throw fail('VOICE_CLONE_UNAVAILABLE');return result;}
  function providerConfig(value){const result={};for(const key of ['vendor','region','workspaceId','projectName','auth','asrModel','asrResourceId','ttsModel'])if(Object.hasOwn(value,key))result[key]=copy(value[key]);return result;}
  function validRecord(record,id){
    const keys=['version','operationId','serviceId','vendor','identity','kind','status','createdAt','updatedAt','name','targetModel','billingMode','id','prefix','customSpeakerId','voice'];
    if(!record||typeof record!=='object'||Array.isArray(record)||Object.keys(record).some(key=>!keys.includes(key))||record.version!==1||record.operationId!==id||!uuid(id)||!sid(record.serviceId)||
      !['qwen','doubao'].includes(record.vendor)||typeof record.identity!=='string'||!/^[a-f0-9]{64}$/.test(record.identity)||!['create','delete'].includes(record.kind)||!['pending','succeeded','unknown','cancelled'].includes(record.status)||
      !stamp(record.createdAt)||!stamp(record.updatedAt)||record.updatedAt<record.createdAt||!label(record.name)||typeof record.targetModel!=='string'||record.targetModel.length>80||
      !['standard','prepay','postpay'].includes(record.billingMode)||record.id!==undefined&&!vid(record.id)||record.voice!==undefined&&(!voiceValid(record.voice,record.vendor)||record.voice.id!==record.id||record.voice.targetModel!==record.targetModel||record.voice.billingMode!==record.billingMode))throw fail('VOICE_CLONE_STORAGE');
    const probe={id:record.id||(record.vendor==='qwen'?'fixture':'CrabVoice_fixture'),name:record.name,targetModel:record.targetModel,status:'unknown',billingMode:record.billingMode,billingStatus:'unknown'};
    if(!voiceValid(probe,record.vendor))throw fail('VOICE_CLONE_STORAGE');
    if(record.kind==='delete'&&(!record.id||record.prefix!==undefined||record.customSpeakerId!==undefined||record.voice!==undefined))throw fail('VOICE_CLONE_STORAGE');
    if(record.kind==='create'){
      if(record.vendor==='qwen'?(typeof record.prefix!=='string'||!/^[A-Za-z0-9]{1,10}$/.test(record.prefix)||record.customSpeakerId!==undefined):
        (record.prefix!==undefined||!record.id||record.billingMode==='postpay'&&record.customSpeakerId!==record.id||record.billingMode==='prepay'&&record.customSpeakerId!==undefined))throw fail('VOICE_CLONE_STORAGE');
      if(record.status==='succeeded'&&!record.voice||record.status==='cancelled'&&record.voice!==undefined)throw fail('VOICE_CLONE_STORAGE');
    }
    return record;
  }
  function read(id){
    checkDirectory();const file=path.join(directory,id+'.json');let fd;
    try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);const before=fs.fstatSync(fd);
      if(!before.isFile()||before.nlink!==1||before.size<2||before.size>RECORD_BYTES||(before.mode&0o777)!==0o600)throw fail('VOICE_CLONE_STORAGE');
      const bytes=Buffer.alloc(before.size+1);let used=0,count;while(used<bytes.length&&(count=fs.readSync(fd,bytes,used,bytes.length-used,null)))used+=count;
      const after=fs.fstatSync(fd);checkDirectory();const now=fs.lstatSync(file);if(used!==before.size||!same(before,after)||!same(after,now)||now.isSymbolicLink()||now.nlink!==1)throw fail('VOICE_CLONE_STORAGE');
      return {record:validRecord(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used))),id),stat:after};
    }finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  function records(reserve=false){
    checkDirectory();const dir=fs.opendirSync(directory),ids=[];
    try{let entry;while((entry=dir.readSync())){ids.push(entry.name);if(ids.length>LIMIT||reserve&&ids.length>=LIMIT)throw fail('VOICE_CLONE_LIMIT');}}finally{dir.closeSync();}
    const values=ids.map(name=>{if(!/^[a-f0-9-]{36}\.json$/.test(name)||!uuid(name.slice(0,-5)))throw fail('VOICE_CLONE_STORAGE');return read(name.slice(0,-5));});
    for(const id of remembered.keys())if(!values.some(value=>value.record.operationId===id))throw fail('VOICE_CLONE_STORAGE');return values;
  }
  function verify(expected){const value=read(expected.record.operationId);if(!same(value.stat,expected.stat))throw fail('VOICE_CLONE_STORAGE');return value;}
  function write(record,expected){
    validRecord(record,record.operationId);checkDirectory();if(expected)verify(expected);
    const file=path.join(directory,record.operationId+'.json'),temporary=path.join(directory,'.clone-'+crypto.randomUUID()+'.tmp');let stat;
    try{
      const fd=fs.openSync(temporary,'wx',0o600);try{stat=fs.fstatSync(fd);fs.fchmodSync(fd,0o600);fs.writeFileSync(fd,JSON.stringify(record)+'\n');fs.fsyncSync(fd);stat=fs.fstatSync(fd);}finally{fs.closeSync(fd);}
      checkDirectory();const check=fs.lstatSync(temporary);if(!same(check,stat)||!check.isFile()||check.isSymbolicLink()||check.nlink!==1)throw fail('VOICE_CLONE_STORAGE');
      if(expected){verify(expected);fs.renameSync(temporary,file);stat=null;}else fs.linkSync(temporary,file);
    }finally{if(stat){checkDirectory();const check=fs.lstatSync(temporary);if(check.dev!==stat.dev||check.ino!==stat.ino||!check.isFile()||check.isSymbolicLink())throw fail('VOICE_CLONE_STORAGE');fs.unlinkSync(temporary);}}
    checkDirectory();const fd=fs.openSync(directory,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const result=read(record.operationId);remembered.set(record.operationId,record);return result;
  }
  function voiceDTO(voice){checkPublicId(voice.id);const out={};for(const key of ['id','targetModel','status','billingMode','billingStatus'])out[key]=voice[key];if(voice.name!==undefined)out.name=cleanName(voice.name);return out;}
  function receipt(record){
    const out={operationId:record.operationId,serviceId:record.serviceId,kind:record.kind,status:record.status==='pending'&&active.get(record.serviceId)!==record.operationId?'unknown':record.status};
    if(record.id)out.id=checkPublicId(record.id);if(record.voice)out.voice=voiceDTO(record.voice);
    if(out.status==='unknown')out.notice=messages.VOICE_CLONE_UNKNOWN;else if(out.status==='pending')out.notice='正在处理音色，请勿重复提交';else if(out.status==='cancelled')out.notice='已取消，操作未提交到平台';return out;
  }
  function available(id,rows){if(active.has(id))throw fail('VOICE_CLONE_BUSY');if(rows.some(value=>value.record.serviceId===id&&unresolved(value.record)))throw fail('VOICE_CLONE_UNKNOWN');}
  function mutation(record,change,allowDisabled=false){
    let ran=false;const result=updateServices(latest=>{
      if(!validVoiceServices({version:1,services:latest}))throw fail('VOICE_CLONE_UNAVAILABLE');const index=latest.findIndex(item=>item.id===record.serviceId),value=latest[index];
      if(index<0||!value.enabled&&!allowDisabled||identity(value)!==record.identity)throw fail('VOICE_CLONE_UNKNOWN');
      const next=copy(latest);next[index].clonedVoices=change(next[index].clonedVoices);if(!validVoiceServices({version:1,services:next}))throw fail('VOICE_CLONE_UNAVAILABLE');ran=true;return next;
    });
    if(!ran||result&&typeof result.then==='function')throw fail('VOICE_CLONE_STORAGE');
  }
  function saveVoice(record,voice){mutation(record,voices=>{
    const old=voices.find(value=>value.id===voice.id);if(old&&(old.targetModel!==voice.targetModel||old.billingMode!==voice.billingMode))throw fail('VOICE_CLONE_UNKNOWN');
    return old?voices.map(value=>value.id===voice.id?voice:value):[...voices,voice];
  });}
  function removeVoice(record,allowDisabled=false){mutation(record,voices=>voices.filter(value=>{if(value.id===record.id&&(value.targetModel!==record.targetModel||value.billingMode!==record.billingMode))throw fail('VOICE_CLONE_UNKNOWN');return value.id!==record.id;}),allowDisabled);}
  function normalized(result,record,existing,requireTarget=false){
    if(!result||typeof result!=='object'||!vid(result.id)||result.id!==record.id&&record.id!==undefined||result.status==='unknown'||requireTarget&&result.targetModel===undefined)throw fail('VOICE_CLONE_UNKNOWN');
    checkPublicId(result.id);if(result.targetModel!==undefined&&result.targetModel!==record.targetModel)throw fail('VOICE_CLONE_UNKNOWN');
    let status,billingStatus='unknown';
    if(record.vendor==='qwen')status={DEPLOYING:'deploying',OK:'ready',UNDEPLOYED:'failed'}[result.status];
    else{
      status={training:'deploying',ready:'ready',failed:'failed',active:'ready'}[result.status];
      if(result.billingMode!==undefined&&result.billingMode!==record.billingMode)throw fail('VOICE_CLONE_UNKNOWN');
      if(result.status==='active'&&result.activated===true)billingStatus='activated';
      else if(record.billingMode==='postpay')billingStatus=existing?.billingStatus==='activation-approved'?'activation-approved':'unactivated';
    }
    const value={id:result.id,name:cleanName(existing?.name||record.name),targetModel:record.targetModel,status,billingMode:record.billingMode,billingStatus};if(!voiceValid(value,record.vendor))throw fail('VOICE_CLONE_UNKNOWN');return value;
  }
  function finish(record,claim,status,extra={}){
    let final={...record,...extra,status,updatedAt:Math.max(record.createdAt,Date.now())};
    try{write(final,claim);}catch{final={...record,...extra,status:'unknown'};remembered.set(record.operationId,final);}return receipt(final);
  }
  function list(serviceId){try{const value=service(serviceId),rows=records();return {voices:value.clonedVoices.map(voiceDTO),operations:rows.filter(item=>item.record.serviceId===serviceId).map(item=>receipt(remembered.get(item.record.operationId)||item.record))};}catch(error){throw safe(error);}}
  function create(input={}){
    let bytes;
    try{
      checkSignal(input.signal);if(input.consent!==true||input.uploadConsent!==true||input.chargesAccepted!==true||!label(input.name)||!(input.audio instanceof Uint8Array)||input.audio.byteLength>SAMPLE_BYTES)throw fail('VOICE_CLONE_ARGUMENT');
      const value=service(input.serviceId,true),client=provider(value);bytes=Buffer.from(input.audio);validSample(bytes,value.vendor);
      const rows=records(true);available(value.id,rows);
      if(value.vendor==='qwen'?(input.billingMode!=='standard'||input.speakerId!==undefined||value.region==='ap-southeast-1'&&value.ttsModel==='qwen-audio-3.1-tts-flash'):
        (!['prepay','postpay'].includes(input.billingMode)||input.billingMode==='prepay'&&(!/^S_[A-Za-z0-9_-]{1,254}$/.test(input.speakerId||'')||value.clonedVoices.some(voice=>voice.id===input.speakerId))||input.billingMode==='postpay'&&input.speakerId!==undefined))throw fail('VOICE_CLONE_ARGUMENT');
      if(allServices().reduce((count,item)=>count+item.clonedVoices.length,0)>=LIMIT)throw fail('VOICE_CLONE_LIMIT');
      const time=Date.now(),record={version:1,operationId:crypto.randomUUID(),serviceId:value.id,vendor:value.vendor,identity:identity(value),kind:'create',status:'pending',createdAt:time,updatedAt:time,name:cleanName(input.name),targetModel:value.ttsModel,billingMode:input.billingMode};
      if(value.vendor==='qwen')record.prefix=crypto.randomBytes(5).toString('hex');
      else if(input.billingMode==='postpay')record.id=record.customSpeakerId='CrabVoice_'+crypto.randomUUID().replace(/-/g,'');else record.id=input.speakerId;
      const claim=write(record),sample=bytes;bytes=null;active.set(value.id,record.operationId);
      return Promise.resolve().then(async()=>{
        let extra={},submitted=false;
        try{
          checkSignal(input.signal);verify(claim);current(record);submitted=true;const result=await client.createVoice({config:providerConfig(value),audio:sample,format:'wav',targetModel:record.targetModel,billingMode:record.billingMode,
            ...(record.prefix?{prefix:record.prefix}:{}),...(record.customSpeakerId?{customSpeakerId:record.customSpeakerId}:{}),...(value.vendor==='doubao'&&record.billingMode==='prepay'?{speakerId:record.id}:{}),signal:input.signal});
          if(vid(result?.id)&&(!record.id||record.id===result.id)){checkPublicId(result.id);extra.id=result.id;}checkSignal(input.signal);verify(claim);current(record);
          const voice=normalized(result,record);saveVoice(record,voice);return finish(record,claim,'succeeded',{id:voice.id,voice});
        }catch{return finish(record,claim,submitted?'unknown':'cancelled',extra);}
      }).finally(()=>{sample.fill(0);if(active.get(value.id)===record.operationId)active.delete(value.id);});
    }catch(error){bytes?.fill(0);return Promise.reject(safe(error));}
  }
  function remove(input={}){
    try{
      checkSignal(input.signal);
      if(input.confirmed!==true||!vid(input.id)||input.localOnly!==undefined&&typeof input.localOnly!=='boolean')throw fail('VOICE_CLONE_ARGUMENT');
      if(input.localOnly===true){
        // Doubao exposes no verified platform delete. An explicit local-only request removes just
        // the confirmed local record: it never calls the provider and is never reported as a
        // platform deletion or a billing stop. Qianwen must still delete on its platform.
        const value=service(input.serviceId,false);if(value.vendor!=='doubao')throw fail('VOICE_CLONE_ARGUMENT');
        const rows=records();available(value.id,rows);const voice=value.clonedVoices.find(item=>item.id===input.id);if(!voice)throw fail('VOICE_CLONE_REMOVED');
        checkPublicId(voice.id);checkSignal(input.signal);
        // A disabled service or missing credential cannot call the platform at all, so a local
        // record cleanup is allowed; the captured identity still fences a concurrent account change.
        removeVoice({serviceId:value.id,identity:identity(value),id:voice.id,targetModel:voice.targetModel,billingMode:voice.billingMode},true);
        return Promise.resolve({serviceId:value.id,status:'succeeded',localOnly:true,id:voice.id,notice:messages.VOICE_DELETE_LOCAL});
      }
      const value=service(input.serviceId,true);
      if(value.vendor!=='qwen')throw fail('VOICE_DELETE_UNSUPPORTED');
      const client=provider(value);const rows=records(true);available(value.id,rows);const voice=value.clonedVoices.find(item=>item.id===input.id);if(!voice)throw fail('VOICE_CLONE_REMOVED');
      const time=Date.now(),record={version:1,operationId:crypto.randomUUID(),serviceId:value.id,vendor:value.vendor,identity:identity(value),kind:'delete',status:'pending',createdAt:time,updatedAt:time,name:cleanName(voice.name||'复刻音色'),targetModel:voice.targetModel,billingMode:voice.billingMode,id:voice.id};
      const claim=write(record);active.set(value.id,record.operationId);
      return Promise.resolve().then(async()=>{
        let submitted=false;
        try{checkSignal(input.signal);verify(claim);current(record);if(typeof client.deleteVoice!=='function')throw fail('VOICE_CLONE_UNAVAILABLE');submitted=true;const result=await client.deleteVoice({config:providerConfig(value),id:voice.id,signal:input.signal});
          checkSignal(input.signal);verify(claim);current(record);if(result?.deleted!==true||result.id!==record.id)throw fail('VOICE_CLONE_UNKNOWN');removeVoice(record);return finish(record,claim,'succeeded');
        }catch{return finish(record,claim,submitted?'unknown':'cancelled');}
      }).finally(()=>{if(active.get(value.id)===record.operationId)active.delete(value.id);});
    }catch(error){return Promise.reject(safe(error));}
  }
  async function catalog(client,value,signal){
    if(typeof client.listClones!=='function')throw fail('VOICE_CLONE_UNKNOWN');const items=[];
    for(let pageIndex=0;pageIndex<10;pageIndex++){
      checkSignal(signal);const page=await client.listClones({config:providerConfig(value),pageIndex,pageSize:10,signal});checkSignal(signal);
      if(!Array.isArray(page)||page.length>10||page.some(item=>!vid(item?.id)))throw fail('VOICE_CLONE_UNKNOWN');items.push(...page);if(page.length<10)return {items,complete:true};
    }
    return {items,complete:false};
  }
  async function refresh(input={}){
    let lock;
    try{
      checkSignal(input.signal);if((input.id===undefined)===(input.operationId===undefined)||input.id!==undefined&&!vid(input.id)||input.operationId!==undefined&&!uuid(input.operationId))throw fail('VOICE_CLONE_ARGUMENT');
      const value=service(input.serviceId,true),client=provider(value);if(active.has(value.id))throw fail('VOICE_CLONE_BUSY');const rows=records();
      let claim=input.operationId?rows.find(item=>item.record.operationId===input.operationId&&item.record.serviceId===value.id):rows.find(item=>item.record.serviceId===value.id&&item.record.id===input.id&&unresolved(item.record));
      const existing=value.clonedVoices.find(item=>item.id===(input.id||claim?.record.id));
      if(input.operationId&&!claim||!claim&&!existing)throw fail('VOICE_CLONE_ARGUMENT');
      const record=claim?.record||{serviceId:value.id,vendor:value.vendor,identity:identity(value),name:existing.name||'复刻音色',targetModel:existing.targetModel,billingMode:existing.billingMode,id:existing.id};current(record);
      if(claim&&record.status==='cancelled')return receipt(record);
      // Completed history must not resurrect a subsequently deleted voice or become uncertain
      // just because a later read-only status request fails.
      if(claim&&record.status==='succeeded'&&(record.kind==='delete'||!existing))return receipt(record);
      lock=record.operationId||crypto.randomUUID();active.set(value.id,lock);
      try{
        if(record.kind==='delete'){
          const listed=await catalog(client,value,input.signal);checkSignal(input.signal);verify(claim);current(record);
          if(!listed.complete||listed.items.some(item=>item.id===record.id))return finish(record,claim,'unknown');removeVoice(record);return finish(record,claim,'succeeded');
        }
        let id=record.id;
        if(!id){
          const listed=await catalog(client,value,input.signal);checkSignal(input.signal);verify(claim);current(record);
          const matches=listed.items.filter(item=>item.id.startsWith(record.prefix+'-')||item.id.includes('-'+record.prefix+'-'));
          if(!listed.complete||matches.length!==1)return finish(record,claim,'unknown');id=matches[0].id;
        }
        const result=await client.getVoice({config:providerConfig(value),id,targetModel:record.targetModel,billingMode:record.billingMode,signal:input.signal});checkSignal(input.signal);if(claim)verify(claim);current(record);
        const voice=normalized(result,{...record,id},existing,!!claim&&!record.id);saveVoice(record,voice);
        return claim?finish(record,claim,'succeeded',{id,voice}):{serviceId:value.id,status:'succeeded',id,voice:voiceDTO(voice)};
      }catch(error){if(input.signal?.aborted)throw fail('VOICE_CLONE_CANCELLED');if(claim&&unresolved(record))return finish(record,claim,'unknown');throw Object.hasOwn(messages,error?.code)?error:fail('VOICE_CLONE_UNAVAILABLE');}
    }catch(error){throw safe(error);}
    finally{if(lock&&active.get(input.serviceId)===lock)active.delete(input.serviceId);}
  }
  function confirmActivation(input={}){
    try{
      if(input.confirmed!==true||!vid(input.id))throw fail('VOICE_CLONE_ARGUMENT');const value=service(input.serviceId,true);available(value.id,records());const voice=value.clonedVoices.find(item=>item.id===input.id);
      if(value.vendor!=='doubao'||!voice||voice.billingMode!=='postpay'||voice.status!=='ready'||voice.billingStatus!=='unactivated')throw fail('VOICE_CLONE_ACTIVATION');
      const approved={...voice,billingStatus:'activation-approved'},record={serviceId:value.id,vendor:value.vendor,identity:identity(value)};saveVoice(record,approved);return voiceDTO(approved);
    }catch(error){throw safe(error);}
  }
  async function preview(input={}){
    let lock,bytes;
    try{
      checkSignal(input.signal);if(!vid(input.id))throw fail('VOICE_CLONE_ARGUMENT');
      const value=service(input.serviceId,true),voice=value.clonedVoices.find(item=>item.id===input.id),client=providers[value.vendor];
      if(value.vendor!=='doubao'||!voice||voice.status!=='ready'||typeof client?.previewVoice!=='function')throw fail('VOICE_PREVIEW_UNAVAILABLE');
      if(active.has(value.id))throw fail('VOICE_CLONE_BUSY');checkPublicId(voice.id);
      const account=identity(value),voiceStamp=item=>JSON.stringify(['id','name','targetModel','status','billingMode','billingStatus'].map(key=>item?.[key])),generation=voiceStamp(voice);
      lock=crypto.randomUUID();active.set(value.id,lock);
      // This is read-only: a fresh provider query/download is never a create, activation,
      // synthesis or ledger write, including for an unactivated postpay voice.
      const result=await client.previewVoice({config:providerConfig(value),id:voice.id,targetModel:voice.targetModel,billingMode:voice.billingMode,signal:input.signal});
      if(result?.bytes instanceof Uint8Array)bytes=result.bytes;checkSignal(input.signal);
      const latest=service(value.id,true),currentVoice=latest.clonedVoices.find(item=>item.id===voice.id);
      if(identity(latest)!==account||voiceStamp(currentVoice)!==generation)throw fail('VOICE_PREVIEW_UNAVAILABLE');
      if(bytes?.byteLength>PREVIEW_BYTES)throw fail('VOICE_AUDIO_LIMIT');
      if(!bytes?.byteLength||!['audio/mpeg','audio/wav'].includes(result.mime)||result.engine!=='doubao'||result.voice!==voice.id)throw fail('VOICE_PREVIEW_UNAVAILABLE');
      const output={bytes,mime:result.mime,engine:'doubao',voice:checkPublicId(voice.id)};bytes=null;return output;
    }catch(error){
      const cancelled=input.signal?.aborted||['VOICE_CANCELLED','VOICE_CLONE_CANCELLED'].includes(error?.code);
      throw fail(cancelled?'VOICE_CLONE_CANCELLED':['VOICE_CLONE_ARGUMENT','VOICE_CLONE_BUSY','VOICE_AUDIO_LIMIT'].includes(error?.code)?error.code:'VOICE_PREVIEW_UNAVAILABLE');
    }finally{bytes?.fill(0);if(lock&&active.get(input.serviceId)===lock)active.delete(input.serviceId);}
  }
  return {create,list,refresh,remove,confirmActivation,preview};
}
module.exports={createVoiceClones};
