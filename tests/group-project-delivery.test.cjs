'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
const {createGroupChatStore}=require('../src/group-chat/store');
const {saveHelpers,DEFAULT_HELPERS}=require('../src/helpers/store');

test('group delivers a working order-total calculator through Electron, an actual test process and a separate reviewer', {skip:process.platform!=='darwin'}, t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'crab-project-delivery-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const project=path.join(root,'order-total'), data=path.join(root,'profile'), home=path.join(root,'home'), script=path.join(root,'steps.json');
  for(const dir of [project,data,home]) fs.mkdirSync(dir);
  const implementation="exports.total = (items) => items.reduce((n, item) => n + item.cents * item.count, 0);\n";
  const suite="const {test}=require('node:test'); const assert=require('node:assert/strict'); const {total}=require('./total.cjs');\n"+
    "test('two items',()=>assert.equal(total([{cents:125,count:2},{cents:55,count:1}]),305));\n"+
    "test('empty order',()=>assert.equal(total([]),0));\n";
  // The checkout contains the acceptance tests before the developer receives the task.
  fs.writeFileSync(path.join(project,'order.test.cjs'),suite);
  const dev=path.join(root,'developer.cjs'), review=path.join(root,'reviewer.cjs');
  fs.writeFileSync(dev,"require('node:fs').writeFileSync('total.cjs',"+JSON.stringify(implementation)+"); console.log('已完成订单金额计算。')");
  fs.writeFileSync(review,"const assert=require('node:assert/strict');assert.equal(require(require('node:path').resolve('total.cjs')).total([{cents:300,count:2}]),600);console.log('已独立核对双份订单金额。\\nREVIEW_PASS')");
  const helpers=structuredClone(DEFAULT_HELPERS);
  helpers.enabled=true;
  helpers.customAgents=['developer','reviewer'].map((role,i)=>({id:'custom-'+require('node:crypto').randomUUID(),name:role,enabled:true,command:process.execPath,args:[i?review:dev,'{task}'],readOnlyArgs:[review,'{task}']}));
  const helperFile=path.join(data,'helpers.json');
  saveHelpers(helpers,helperFile);
  fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({currentWorkspace:project,workspaces:[project],remote:{enabled:false},onboardingDone:true,setupAutoInstalled:true,disableCliUpdates:true,hotkey:''}));
  const store=createGroupChatStore(data);
  const group=store.createGroup({name:'订单工具项目',cwd:project,members:helpers.customAgents.map((agent,i)=>({id:agent.id,name:i?'验收员':'开发员',engineId:agent.id,engineType:'agent',canWrite:!i,isLeader:!i}))});
  const payload={groupId:group.id,text:'实现以分为单位的订单金额汇总，空订单返回零。',mentionIds:[helpers.customAgents[0].id],dispatch:true};
  const steps=[{wait:300,js:'(async()=>{await window.api.groupSend('+JSON.stringify(payload)+');return "group-finished"})()'}];
  if (process.env.CRAB_DELIVERY_EXAMPLE) {
    fs.mkdirSync(process.env.CRAB_DELIVERY_EXAMPLE,{recursive:true});
    steps.push({resize:[1200,820]}, {js:"document.querySelector('#btn-group-chat').click()"},
      {wait:650,js:"for(const d of document.querySelectorAll('.gc-task-row details')) d.open=true; document.querySelector('.gc-evidence')?.scrollIntoView({block:'center'});"},
      {wait:300,shot:path.join(process.env.CRAB_DELIVERY_EXAMPLE,'群聊交付截图.png')});
  }
  fs.writeFileSync(script,JSON.stringify(steps));
  const packaged=process.env.CRAB_DOCK_TEST_APP;
  const executable=packaged?path.join(packaged,'Contents/MacOS/TaotaoCrab'):require('electron');
  const result=spawnSync(executable,[...(packaged?[]:[path.resolve(__dirname,'..')]),'--user-data-dir='+data,'--disable-background-networking','--disable-component-update','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],{
    timeout:150000,encoding:'utf8',env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,TMPDIR:root,SHELL:'/bin/sh',LANG:'zh_CN.UTF-8',CD_DEV_SCRIPT:script,CD_DATA_DIR:data,CD_HELPERS_FILE:helperFile}});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/group-finished/);
  const messages=store.listMessages(group.id);
  const plan=messages.find(m=>m.plan)?.plan;
  assert.equal(plan?.status,'done',JSON.stringify(messages.map(m=>m.plan?.tasks?.map(t=>t.resultText)||m.text)));
  const task=plan.tasks[0];
  assert.equal(task.reviewer,'验收员');
  assert.deepEqual(task.evidence.files,[{path:'total.cjs',status:'added'}]);
  assert.equal(task.evidence.tests[0].code,0);
  assert.match(task.evidence.tests[0].output,/two items/);
  assert.match(task.evidence.tests[0].output,/empty order/);
  assert.equal(require(path.join(project,'total.cjs')).total([{cents:200,count:3}]),600);
  if (process.env.CRAB_DELIVERY_EXAMPLE) {
    const dest=process.env.CRAB_DELIVERY_EXAMPLE;
    fs.mkdirSync(dest,{recursive:true});
    for(const name of ['order.test.cjs','total.cjs']) fs.copyFileSync(path.join(project,name),path.join(dest,name));
    fs.writeFileSync(path.join(dest,'实测回执.json'),JSON.stringify({
      project:group.name,assignee:task.memberName,reviewer:task.reviewer,review:task.reviewText,
      status:plan.status,files:task.evidence.files,tests:task.evidence.tests,
      actors:'两个独立本机测试进程',verifiedAt:new Date().toISOString()
    },null,2)+'\n');
  }
});
