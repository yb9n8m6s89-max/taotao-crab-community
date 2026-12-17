'use strict';
// Exercise real desktop IPC with local, deterministic replies. No model credentials.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const app=process.env.CRAB_DEMO_APP;
const exe=app?path.join(app,'Contents/MacOS/TaotaoCrab'):require('electron');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'crab-demo-'));
const data=path.join(dir,'data'), home=path.join(dir,'home'),cwd=path.join(home,'Weekend');
for(const f of [data,home,cwd])fs.mkdirSync(f,{mode:0o700});
const output=path.resolve(process.argv[2]||path.join(root,'dist/demo'));
fs.mkdirSync(output,{recursive:true});
const roles=[
 ['小桃','主持','先确定活动时间、来宾人数和总预算。'],
 ['阿禾','策划','周六 15:00 开始，先交换旧书，再分享一句最喜欢的话。'],
 ['小满','预算','茶点 120 元，书签 40 元，预留 40 元，合计 200 元。'],
 ['小青','场地','借用社区阅览室，留出无障碍通道，提前确认开放时间。']
];
const helpers=require('../src/helpers/store');
const config=structuredClone(helpers.DEFAULT_HELPERS);
config.enabled=true;
config.customAgents=roles.map(([name,,reply],index)=>{
  const script='printf "%s\\n" start-'+index+' >> rounds; sleep '+[4,1,2,3][index]+'; printf "%s\\n" end-'+index+' >> rounds; '+
    'if [ -f turn-'+index+' ]; then echo "周六下午举办十人换书会。先确认阅览室，再发邀请，预算控制在 200 元内。"; else touch turn-'+index+'; echo "'+reply+'"; fi';
  const args=['-c',script,'{task}'];
  return {id:'custom-'+randomUUID(),name,command:'/bin/sh',args,readOnlyArgs:args,enabled:true};
});
const file=path.join(data,'helpers.json');
helpers.saveHelpers(config,file);
const store=require('../src/group-chat/store').createGroupChatStore(data);
const group=store.createGroup({name:'周末换书会 · 模拟演示',cwd,executionMode:'confirm',rounds:1,
  members:config.customAgents.map((a,i)=>({name:a.name,roleName:roles[i][1],engineId:a.id,engineLabel:'模拟回复 · '+roles[i][1],engineType:'agent',id:'m'+i,isLeader:i===0}))});
fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({currentWorkspace:cwd,workspaces:[cwd],theme:'light',userName:'小桃',
  remote:{enabled:false},onboardingDone:true,setupAutoInstalled:true,disableCliUpdates:true,hotkey:''}));
async function enter(){
  document.querySelector('#btn-group-chat').click();
  for(let i=0;i<100;i++){
    const field=document.querySelector('.gc-input-box textarea');
    if(field){
      field.value='周末办一场 10 人换书会，预算 200 元。大家分头给个建议吧。';
      field.dispatchEvent(new Event('input',{bubbles:true}));
      return 'draft';
    }
    await new Promise(r=>setTimeout(r,45));
  }
  throw Error('group panel failed to open');
}
const frames=[];
const shot=(name,wait,js)=>frames.push({wait,js,shot:path.join(output,name+'.png')});
frames.push({resize:[1180,820]});
shot('welcome',1900);
frames.push({js:'('+enter+')()'});
shot('draft',500);
frames.push({js:"document.querySelector('.gc-input-box button').click()"});
shot('parallel',580,"document.querySelectorAll('.gc-badge.is-active').length");
shot('first',1050);
shot('second',1000);
shot('third',1000);
shot('summary',1300);
shot('complete',4350);
frames.push({js:"document.querySelector('.gc-dock-close').click();document.querySelector('#btn-collab').click()"});
shot('collaboration',850);
const script=path.join(dir,'steps.json');
fs.writeFileSync(script,JSON.stringify(frames));
try{
 const r=spawnSync(exe,[...(app?[]:[root]),'--user-data-dir='+data,'--disable-background-networking','--disable-component-update',
   '--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],
   {cwd,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,TMPDIR:dir,LANG:'zh_CN.UTF-8',SHELL:'/bin/sh',
   CD_DEV_SCRIPT:script,CD_DATA_DIR:data,CD_DISABLE_REMOTE:'1',CD_HELPERS_FILE:file},timeout:60000,encoding:'utf8'});
 assert.ifError(r.error);assert.equal(r.status,0,r.stderr);assert.doesNotMatch(r.stdout,/\[dev\] error/);
 assert.match(r.stdout,/\[dev\] 4\b/);
 const order=fs.readFileSync(path.join(cwd,'rounds'),'utf8').trim().split('\n');
 assert.equal(order.length,10);
 assert.equal(new Set(order.slice(0,4)).size,4);
 assert.ok(order.slice(0,4).every(x=>x.startsWith('start-')) && order[8]==='start-0');
 const chat=require('../src/group-chat/store').createGroupChatStore(data).listMessages(group.id);
 assert.equal(chat.find(m=>m.plan?.type==='discussion')?.plan.status,'done');
 console.log('Four parallel local replies and one summary verified.',output);
}finally{fs.rmSync(dir,{recursive:true,force:true});}
