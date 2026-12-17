'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createGroupChatStore} = require('../src/group-chat/store');

// These functions run in the application renderer through its existing UI test driver.
async function exerciseDock() {
  const get = selector => document.querySelector(selector);
  const wait = async predicate => {
    for (let i = 0; i < 150; i++) {
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    throw Error('Dock control failed to update');
  };
  function write(input, value) {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }
  const groupInput = () => get('.gc-input-box textarea');
  const main = get('#input'), open = get('#btn-group-chat');
  write(main, '原对话尚未发送');
  get('#btn-panel').click();
  await wait(() => document.body.classList.contains('panel-open'));
  open.click();
  await wait(groupInput);
  const logo = get('.gc-messages .gc-avatar svg [fill^="url"]');
  const gradientId = logo?.getAttribute('fill').slice(5,-1);
  if (!gradientId || !logo.closest('svg').contains(document.getElementById(gradientId))) throw Error('Invisible member logo');
  const select = get('.gc-dock-title select');
  if (!select || select.options.length !== 2) throw Error('Missing inline group switcher');
  const first = select.value, other = [...select.options].find(o => o.value !== first).value;
  write(groupInput(), '群聊中的草稿');
  const choose = async id => {
    const picker = get('.gc-dock-title select');
    picker.value = id;
    picker.dispatchEvent(new Event('change'));
    await wait(() => get('#group-chat-view').dataset.groupId === id);
  };
  await choose(other);
  if (groupInput().value) throw Error('Group drafts crossed');
  await choose(first);
  if (groupInput().value !== '群聊中的草稿') throw Error('Group draft lost');
  get('.gc-recipients summary').click();
  [...document.querySelectorAll('.gc-mention-chip')].find(b => b.textContent.includes('本机验收')).click();
  if (!get('.gc-recipients summary').textContent.includes('@')) throw Error('Recipient missing');
  await choose(other);
  if (get('.gc-recipients summary').textContent.includes('@')) throw Error('Recipient leaked to other group');
  await choose(first);
  if (!get('.gc-recipients summary').textContent.includes('本机验收')) throw Error('Draft lost recipient on switch');
  write(groupInput(), '回一句验收结果');
  get('.gc-input-box button').click();
  await wait(() => groupInput()?.disabled);
  await choose(other);
  await choose(first);
  await wait(() => get('.gc-messages').innerText.includes('侧栏回复已送达') && !groupInput().disabled);
  if (get('.gc-recipients summary').textContent.includes('@')) throw Error('Stale recipient after send');
  if (main.value !== '原对话尚未发送') throw Error('Group send changed main draft');
  write(groupInput(), '群聊中的草稿');
  get('.gc-settings summary').click();
  if (!get('.gc-toolbar-btns').getBoundingClientRect().height) throw Error('Missing settings');
  get('.gc-settings summary').click();
  get('.gc-dock-head .chip-btn').click();
  await wait(() => get('#modal-root input'));
  if (get('#modal-root select').value !== 'confirm') throw Error('New groups should wait for confirmation');
  const field = get('#modal-root input'), r = field.getBoundingClientRect();
  if (!field.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))) throw Error('Create form covered');
  get('#modal-root .gc-modal-stack button.primary').click();
  await wait(() => !get('#modal-root input'));
  await wait(() => get('.gc-dock-title select')?.options.length === 3);
  await choose(first);
  get('.gc-dock-close').click();
  if (!document.body.classList.contains('panel-open')) throw Error('Previous file panel lost');
  if (!get('#group-chat-view').hidden || main.value !== '原对话尚未发送') throw Error('Main draft lost on close');
  open.click();
  await wait(() => groupInput()?.value === '群聊中的草稿');
  await wait(() => !get('#toast-root .toast'));
  main.focus();
  return 'dock-controls-passed';
}
// Exercise the shared view with deterministic job, attachment and dictation adapters.
async function exerciseWorkControls() {
  const desktop = document.querySelector('#group-chat-view');
  desktop.id = 'desktop-group-original';
  const mount = document.createElement('aside');
  mount.id = 'group-chat-view';
  document.body.append(mount);
  mount.classList.add('group-dock');
  const members = ['Design', 'Review'].map(name => ({id:name,name,roleName:name,engineType:'model'}));
  const groups = [{id:'team',name:'Team',members,cwd:'/fixture'}];
  const history = Array.from({length:44}, (_, i) => ({id:'line-'+i,role:'member',text:'Conversation '+i,senderName:'Design'}));
  const task = {id:'art',memberId:'Design',memberName:'Design',title:'Draft',prompt:'Draw a poster',
    status:'error',resultText:'File missing',reviewer:'Review',
    evidence:{files:[{path:'poster.svg',status:'added'}],tests:[{command:'check-image',code:1,output:'missing poster'}]}};
  const plan = {id:'work',role:'leader',senderName:'Design',text:'Task receipt',kind:'plan',
    plan:{type:'direct',status:'partial',tasks:[task]}};
  history.push(plan);
  let event, sent, retry, removed, transcript, finished, stopCalled, attached, isolated, modal;
  const errors = [];
  const api = {
    groupList:async()=>groups,groupEngines:async()=>[{engineType:'model',engineId:'writer',name:'Writer'}],
    groupRolesList:async()=>[{id:'editor',name:'Editor',prompt:'Write copy'}],groupMessages:async id=>id==='team'?history.slice():[],
    groupCreateIsolated:async input=>{isolated={...input,id:'isolated',cwd:'/fixture/isolated'};groups.push(isolated);return isolated;},
    onGroupEvent:fn=>{event = payload => fn({groupId:'team',...payload});},
    groupSend:async payload=>{sent=payload;},groupExecutePlan:async payload=>{retry=payload;},
    groupDeleteMessage:async (id,messageId)=>{removed=[id,messageId]; history.splice(history.findIndex(m=>m.id===messageId),1);},
    groupAttach:async(id,files)=>{attached=[id,files[0].name]; return ['group-files/spec.zip'];},
    groupDictate:(onText,_onError,onEnd)=>{transcript=onText; finished=onEnd;return cancel=>{stopCalled=cancel;onEnd();};},
  };
  const view = window.GroupChatUI.create({api,getWorkspace:()=>'/fixture',toast:msg=>errors.push(msg),confirmDialog:async()=>true,
    openModal:(_title,body)=>{modal=body;document.body.append(body);return ()=>{body.remove();modal=null;};}});
  const get = sel=>mount.querySelector(sel);
  const wait = async check => {
    for(let i=0;i<100;i++){if(check())return;await new Promise(r=>setTimeout(r,15));}
    throw Error('Work fixture timed out: '+String(check));
  };
  const assert = (condition, message) => {if (!condition) throw Error(message);};
  try {
    await view.open();
    const feed = get('.gc-messages');
    assert(feed.scrollHeight > feed.clientHeight && feed.scrollTop > 0, 'Initial history should open at latest message');
    feed.scrollTop = 65;
    const top = feed.scrollTop;
    event({type:'status',memberId:'Design',text:'working'});
    assert(feed.scrollTop === top, 'Typing moved reader away from earlier messages');
    const msg = {id:'another',role:'member',senderName:'Design',text:'A new message'};
    history.push(msg);
    event({type:'message',message:msg});
    assert(get('.gc-messages')===feed && Math.abs(feed.scrollTop-top)<2, 'Incoming reply replaced scroller or moved read position');
    feed.scrollTop = feed.scrollHeight;
    const latest = {...msg,id:'latest'};
    history.push(latest);
    event({type:'message',message:latest});
    assert(feed.scrollHeight-feed.clientHeight-feed.scrollTop<2, 'Latest message did not stay in view');
    const taskDetails = get('.gc-task-details');
    taskDetails.open = true;
    assert(taskDetails.innerText.includes('poster.svg') && taskDetails.innerText.includes('check-image') &&
      taskDetails.innerText.includes('Review'), 'Missing verification or reviewer details');
    const revised = {...plan,plan:{...plan.plan,summary:'Receipt updated'}};
    history[history.indexOf(plan)] = revised;
    event({type:'message-updated',message:revised});
    assert(get('.gc-task-details').open, 'Open evidence closed on progress update');
    const running = {...revised,plan:{...revised.plan,status:'running',tasks:members.map((m,i)=>({...task,id:i?m.id:task.id,memberId:m.id,memberName:m.name,status:'running'}))}};
    event({type:'message-updated',message:running});
    event({type:'status',memberId:'Review',text:'working'});
    assert(mount.querySelectorAll('.gc-badge.is-active').length===2 && get('.gc-status-bar').textContent.includes('Design、Review'),'parallel indicators missing');
    const self = {...revised,plan:{...revised.plan,tasks:[{...task,authorId:'Review'}]}};
    event({type:'message-updated',message:self});
    assert(get('.gc-task-details').innerText.includes('本人自查'), 'Reviewer was also the recorded author');
    get('.gc-task-retry select').value = 'Review';
    get('.gc-task-retry button').click();
    await wait(()=>retry && !get('.gc-input-box textarea').disabled);
    assert(retry.taskId==='art' && retry.memberId==='Review' && retry.messageId==='work', 'Wrong retry recipient');
    const mode = get('.gc-compose-mode');
    mode.value = 'direct'; mode.dispatchEvent(new Event('change'));
    const entry=get('.gc-input-box textarea');
    const type=value=>{entry.value=value;entry.dispatchEvent(new Event('input',{bubbles:true}));};
    const key=key=>entry.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
    type('foo@');assert(get('.gc-member-picker').hidden,'email');
    type('@');assert(mount.querySelectorAll('.gc-member-option').length===2,'full roster');
    key('ArrowDown');key('Enter');assert(entry.value==='@Review ' && !sent,'select without sending');
    type('请 ＠des');get('.gc-member-option').click();
    assert(entry.value==='请 @Design ','filtered full width name');
    type('@');key('Escape');assert(get('.gc-member-picker').hidden,'dismiss');
    type('@review 写一个标题');
    assert(get('.gc-recipients summary').textContent.includes('Review'),'typed recipient missing from header');
    get('.gc-input-box .primary').click();
    await wait(()=>sent && !get('.gc-input-box textarea').disabled);
    assert(sent.mentionIds.join()==='Review','removed mention must not receive task');
    sent=null;
    get('.gc-recipients summary').click();
    get('.gc-mention-chip').click();
    const single=get('.gc-assignment input');
    single.value='Only task'; single.dispatchEvent(new Event('input'));
    get('.gc-input-box .primary').click();
    await wait(()=>sent && !get('.gc-input-box textarea').disabled);
    assert(sent.text && sent.mentionIds.join()==='Design' && sent.assignments[0].prompt==='Only task','assignment-only send');
    assert(!get('.gc-mention-chip.on'),'sticky recipient');
    sent=null;
    get('.gc-mention-chip').click();
    const kind = get('.gc-assignment select');
    kind.value = 'text'; kind.dispatchEvent(new Event('change'));
    const prompt = get('.gc-assignment input');
    prompt.value='Write the poster copy'; prompt.dispatchEvent(new Event('input'));
    const picker = get('input[type=file]');
    const transfer = new DataTransfer(); transfer.items.add(new File(['spec'],'spec.zip'));
    picker.files=transfer.files; picker.dispatchEvent(new Event('change'));
    await wait(()=>get('.gc-pending-files button'));
    assert(attached[0]==='team' && attached[1]==='spec.zip', 'Wrong attached file');
    get('.gc-dictate').click();
    await wait(()=>transcript);
    transcript('Draft'); transcript('Draft a poster');
    get('.gc-dictate').click();
    await wait(()=>get('.gc-input-box textarea').value==='Draft a poster' && !get('.gc-input-box textarea').readOnly);
    assert(stopCalled===false, 'Finishing voice was treated as cancellation');
    get('.gc-input-box .primary').click();
    await wait(()=>sent && !get('.gc-input-box textarea').disabled);
    assert(sent.dispatch && sent.text==='Draft a poster' && sent.mentionIds.join()==='Design' &&
      sent.attachments[0].relPath==='group-files/spec.zip' && sent.assignments[0].memberId==='Design' &&
      sent.assignments[0].kind==='text' && sent.assignments[0].prompt==='Write the poster copy','Wrong job or attachment payload');
    get('.gc-row[data-id="latest"] .gc-message-menu summary').click();
    get('.gc-row[data-id="latest"] .gc-message-menu button').click();
    await wait(()=>removed && !get('.gc-row[data-id="latest"]'));
    assert(removed.join()==='team,latest','Wrong message deleted');
    get('.gc-dock-head .chip-btn').click();
    await wait(()=>modal?.querySelector('.gc-create-isolated'));
    assert(!modal.querySelector('.gc-create-isolated').checked,'Isolated workspace must be optional');
    modal.querySelector('.gc-create-isolated').click();modal.querySelector('.btn.primary').click();
    await wait(()=>isolated && mount.dataset.groupId==='isolated');
    assert(isolated.executionMode==='confirm' && isolated.saveClaudeQuota===true,'Isolated group lost form settings');
    get('.gc-dictate').click();
    await wait(()=>get('.gc-input-box textarea').readOnly);
    view.close(); transcript('discard'); finished();
    assert(stopCalled===true && errors.length===1 && errors[0].includes('新群聊已创建'), 'Unexpected group notification: '+errors.join(','));
    return 'group-work-controls-passed';
  } finally {
    view.close(); mount.remove(); desktop.id='group-chat-view';
  }
}
function measureDock() {
  const main = document.querySelector('#main').getBoundingClientRect();
  const dock = document.querySelector('#group-chat-view').getBoundingClientRect();
  const reachable = el => {
    const r = el.getBoundingClientRect(), x=r.left+r.width/2, y=r.top+r.height/2;
    return r.width>40 && r.height>0 && el.contains(document.elementFromPoint(x,y));
  };
  if (main.width < 240 || dock.width < 240 || main.right > dock.left+1 || dock.right > innerWidth+1)
    throw Error('Panes overlap at ' + innerWidth + 'px');
  if (![document.querySelector('#input'),document.querySelector('.gc-input-box textarea')].every(reachable))
    throw Error('Both composers must be reachable at ' + innerWidth + 'px');
  if (innerWidth <= 1000) {
    document.querySelector('#btn-expand').click();
    if (document.querySelector('#sidebar').getBoundingClientRect().width === 0) throw Error('Narrow workspace navigation unavailable');
    document.querySelector('#btn-collapse').click();
  }
  return 'layout-passed-' + innerWidth;
}

test('desktop group chat docks alongside the editable main chat in one Electron window', {skip:process.platform!=='darwin'}, t => {
  const repo = path.resolve(__dirname,'..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(),'crab-side-test-'));
  t.after(() => fs.rmSync(tmp,{recursive:true,force:true}));
  const data = path.join(tmp,'data'), home=path.join(tmp,'home');
  fs.mkdirSync(data); fs.mkdirSync(path.join(home,'.config','claude-netguard'),{recursive:true});
  const {DEFAULT_HELPERS,saveHelpers}=require('../src/helpers/store');
  const helpers=structuredClone(DEFAULT_HELPERS), fixtureId='custom-'+require('node:crypto').randomUUID();
  helpers.enabled=true;
  helpers.customAgents=[{id:fixtureId,name:'本机验收',enabled:true,command:'/bin/sh',
    readOnlyArgs:['-c','sleep 1; echo 侧栏回复已送达','{task}'],
    args:['-c','sleep 1; echo 侧栏回复已送达','{task}']}];
  saveHelpers(helpers,path.join(data,'helpers.json'));
  const store = createGroupChatStore(data);
  for (const name of ['桌面客户端','移动端体验']) {
    const members = ['开发','测试','审核'].map((role,i)=>({id:'member'+i,name:role,roleName:role,
      engineType:'agent',engineId:['codex','cursor','agy'][i],isLeader:i===0}));
    members.push({id:'fixture',name:'本机验收',engineType:'agent',engineId:fixtureId});
    const group=store.createGroup({name,cwd:tmp,members});
    store.appendMessage(group.id,{role:'member',memberId:'member0',senderName:'开发',text:'群聊面板已经可以在当前对话旁打开。'});
    store.appendMessage(group.id,{role:'member',memberId:'member1',senderName:'测试',text:'正在核对窗口布局和两边的草稿。'});
  }
  fs.writeFileSync(path.join(data,'config.json'),JSON.stringify({currentWorkspace:tmp,workspaces:[tmp],
    remote:{enabled:false},onboardingDone:true,setupAutoInstalled:true,disableCliUpdates:true,hotkey:''}));
  const steps=[{resize:[1200,780]},{wait:1200,js:'('+exerciseDock+')()'}];
  for(const width of [1200,900,640]){
    steps.push({resize:[width,740]},{wait:400,js:'(async()=>{try{return ('+measureDock+')()}catch(error){return error.message}})()',countWindows:true});
    if(process.env.CRAB_DOCK_SCREENSHOTS) steps.push({shot:path.join(process.env.CRAB_DOCK_SCREENSHOTS,'group-'+width+'.png')});
  }
  steps.push({resize:[1100,780]}, {js:'('+exerciseWorkControls+')()'});
  const script=path.join(tmp,'steps.json');
  fs.writeFileSync(script,JSON.stringify(steps));
  const packaged=process.env.CRAB_DOCK_TEST_APP;
  const executable=packaged ? path.join(packaged,'Contents/MacOS/TaotaoCrab') : require('electron');
  const run=spawnSync(executable,[...(packaged?[]:[repo]),'--user-data-dir='+data,'--disable-background-networking',
    '--disable-component-update','--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=<-loopback>',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost'],{encoding:'utf8',timeout:95000,
    env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',HOME:home,TMPDIR:tmp,LANG:'zh_CN.UTF-8',SHELL:'/bin/sh',
      CD_DEV_SCRIPT:script,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json')}});
  assert.ifError(run.error);
  assert.equal(run.status,0,run.stderr);
  assert.doesNotMatch(run.stdout,/\[dev\] error/);
  assert.match(run.stdout,/group-work-controls-passed/);
  assert.match(run.stdout,/dock-controls-passed/);
  for(const width of [1200,900,640]) assert.ok(run.stdout.includes('layout-passed-'+width),run.stdout);
  assert.equal((run.stdout.match(/windows=1\b/g)||[]).length,3);
});
