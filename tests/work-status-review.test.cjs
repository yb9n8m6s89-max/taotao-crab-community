'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),acorn=require('acorn');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function functionCode(name){let found;const visit=node=>{if(!node||typeof node!=='object')return;if(node.type==='FunctionDeclaration'&&node.id?.name===name)found=source.slice(node.start,node.end);if(node.type==='VariableDeclarator'&&node.id?.name===name&&['ArrowFunctionExpression','FunctionExpression'].includes(node.init?.type))found='var '+source.slice(node.start,node.end)+';';for(const value of Object.values(node))if(Array.isArray(value))value.forEach(visit);else if(value&&typeof value==='object')visit(value);};visit(acorn.parse(source,{ecmaVersion:'latest'}));if(!found&&name==='interruptOverviewTask')return '';assert.ok(found,name);return found;}
function element(tag,attrs,...children){return{tag,attrs:attrs||{},children:children.flat().filter(Boolean),isConnected:true,append(...items){this.children.push(...items);},replaceChildren(...items){this.children=items;}};}
function descendants(root){return [root,...root.children.flatMap(x=>typeof x==='object'?descendants(x):[])];}
test('C6 overview stop reaches the real local interrupt handler for another window, never remoteOut',async()=>{
 const handlers={},session={busy:true,starting:false,turnId:2,interrupt:async()=>{session.busy=false;}},sessions=new Map([['foreign-task',session]]);const main=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=main.indexOf("handle('claude:interrupt'");
 vm.runInNewContext(main.slice(start,main.indexOf('\n});',start)+4),{handle:(n,f)=>handlers[n]=f,sessions,runIdentity:()=> 'run-2'});
 const rows=[],remote=[],local=[],task={key:'foreign-task',cwd:'/fixture',running:true,title:'另一窗口',runId:'run-2'};
 const ctx={state:{tasks:[task],agentActivity:[],convs:new Map([['foreign-task',{key:'foreign-task',running:false}]])},h:element,I:{},cfg:()=>({schedules:[]}),basename:x=>x,document:{querySelector:()=>null},setInterval:()=>({}),clearInterval(){},accepted:x=>x,updateStatus(){},openModal:(_title,body)=>{rows.push(body);return()=>{};},window:{api:{interrupt:(...a)=>{local.push(a);return handlers['claude:interrupt']({},...a);},remoteOut:m=>remote.push(m),remoteStatus:async()=>({state:'off'})}}};
 withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('stopConv')+'\n'+functionCode('interruptOverviewTask')+'\n'+functionCode('openWorkStatus'),ctx);await ctx.openWorkStatus();
 const button=descendants(rows[0]).find(x=>x.tag==='button'&&x.attrs.text==='中断');assert.ok(button);await button.attrs.onclick();assert.equal(session.busy,false);assert.deepEqual(local[0].slice(0,2),['foreign-task','run-2']);assert.equal(remote.length,0);
});
test('C6 task list retains the trusted run identity for stale-run rejection',()=>{
 const {createDesktopTasks}=require('../src/desktop-tasks');const api=createDesktopTasks({snapshot:()=>({convs:[{key:'task',cwd:'/fixture',running:true,runId:'run-two'}]}),getSession:()=>null,validateCwd:x=>x});assert.equal(api.list()[0].runId,'run-two');
});
test('C7 each card binds one job once, never revives on another run with the same task',()=>{
 const first={input:{agent:'dsh',task:'same task'},activityCreatedAt:100000},second={input:{agent:'dsh',task:'same task'},activityCreatedAt:101000};
 const a={key:'a',agent:'dsh',taskHead:'same task',startAt:100100},b={key:'b',agent:'dsh',taskHead:'same task',startAt:101100},older={...a,key:'old',startAt:99999},late={...a,key:'late',startAt:111001};
 const state={agentActivity:[a,older,late],convs:new Map([['x',{tools:new Map([['1',first],['2',second]])}]])};const ctx={state,Date:{now:()=>102000}};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('matchJob'),ctx);
 assert.equal(ctx.matchJob(first).key,'a');state.agentActivity=[b,a];assert.equal(ctx.matchJob(first).key,'a');assert.equal(ctx.matchJob(second).key,'b');
 state.agentActivity=[b];assert.equal(ctx.matchJob(first),null);assert.equal(ctx.matchJob(second).key,'b');
 const third={input:first.input,activityCreatedAt:200000};assert.equal(ctx.matchJob(third),null);
});
test('C8 endRun removes the stuck warning and clears its dismissed state',()=>{
 const warning={removed:false,remove(){this.removed=true;}},status={removed:false,remove(){this.removed=true;}},c={running:true,stuckDismissed:true,status,thinking:[],perms:new Map(),tools:new Map(),key:'one',thread:{querySelectorAll:s=>s==='.stream-stuck'?[warning]:[]}};
 const ctx={state:{active:'one'},clearInterval(){},finishThinking(){},settlePerm(){},setToolState(){},window:{Panel:{finishTurn(){}}},renderComposer(){},renderSidebar(){},setTimeout(){},refreshSessions(){}};
 withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('endRun'),ctx);ctx.endRun(c);assert.equal(warning.removed,true);assert.equal(status.removed,true);assert.equal(c.stuckDismissed,false);assert.equal(c.running,false);
});
test('C10 redo preserves another conversation draft until explicit replacement and fills only the source conversation',async()=>{
 const c={key:'source'},other={key:'other'},input={value:'保留的草稿'},state={active:'other',convs:new Map([['source',c],['other',other]])};let allow=false,asked=0;const ctx={state,input,confirmDialog:async()=>{asked++;return allow;},activate:key=>{state.active=key;},autosize(){},renderComposer(){}};input.focus=()=>{};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('prepareAgentRedo'),ctx);
 await ctx.prepareAgentRedo(c,{input:{agent:'dsh',task:'原任务'}});assert.equal(asked,1);assert.equal(input.value,'保留的草稿');assert.equal(state.active,'other');
 allow=true;await ctx.prepareAgentRedo(c,{input:{agent:'dsh',task:'原任务'}});assert.equal(state.active,'source');assert.match(input.value,/原任务/);
});
test('C10 read-only activity never flags no-files or talk-only, writable work retains both warnings',()=>{
 const src=fs.readFileSync(path.join(__dirname,'../src/helpers/mcp-server.js'),'utf8'),a=src.indexOf('        const lazy = [...jobActivity.lazy];'),b=src.indexOf('        jobActivity.lazy =',a);
 const warnings=read_only=>{const ctx={read_only,task:'检查哪里需要修改并写一份说明',changed:[],code:0,secs:301,stepLines:Array(35),ACTIVITY_IDLE_MS:300000,jobActivity:{lazy:[]}};return vm.runInNewContext(src.slice(a,b)+'lazy',ctx);};
 assert.equal(warnings(true).some(x=>/没有改任何文件|只说不做/.test(x)),false);assert.equal(warnings(false).filter(x=>/没有改任何文件|只说不做/.test(x)).length,2);
});
function remoteSnapshotFixture(){
 const sent=[],timers=[],state={convs:new Map(),agentActivity:[],sessions:[],slashCommands:[]},ctx={state,remoteStateTimer:null,activityRemoteTimer:null,stuckMs:()=>180000,workspace:()=>'/fixture',remoteOptions:()=>({}),mentionRegistry:()=>[],APP_COMMANDS:[],SLASH_DESC:{},updateAgentCards(){},renderWorkDot(){},window:{api:{remoteOut:packet=>sent.push(packet)}},setTimeout:(fn,ms)=>{const timer={fn,ms};timers.push(timer);return timer;}};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('pushRemoteState'),ctx);return{ctx,state,sent,timers};
}
test('D1 activity changes alone publish the latest finished state with a two-second throttle',()=>{
 const f=remoteSnapshotFixture();vm.runInContext(functionCode('receiveAgentActivity'),f.ctx);f.ctx.receiveAgentActivity([{name:'助手',running:true,lastAt:Date.now()}]);f.ctx.receiveAgentActivity([{name:'助手',running:false,exitCode:0,lastAt:Date.now()}]);assert.equal(f.timers.length,1);assert.equal(f.timers[0].ms,2000);f.timers.shift().fn();f.timers.shift().fn();assert.equal(f.sent.length,1);assert.equal(f.sent[0].agentJobs[0].running,false);assert.equal(f.sent[0].agentJobs[0].exitCode,0);
});
test('D2 desktop snapshot forwards the newest eight jobs from ten descending entries',()=>{
 const f=remoteSnapshotFixture();f.state.agentActivity=Array.from({length:10},(_,i)=>({key:'job'+i,name:'job'+i,startAt:Date.now()-i*1000,lastAt:Date.now(),running:true}));f.ctx.pushRemoteState();f.timers.shift().fn();assert.deepEqual(Array.from(f.sent[0].agentJobs,j=>j.name),['job0','job1','job2','job3','job4','job5','job6','job7']);
});

test('D3 interrupted jobs are neutral while real failures still turn the work dot red',()=>{
 const dot={},job={name:'助手',running:false,interrupted:true,exitCode:null,lastAt:Date.now()},f=remoteSnapshotFixture();f.ctx.$=()=>dot;f.ctx.stuckMsAgent=()=>180000;f.state.tasks=[];f.state.agentActivity=[job];f.ctx.lastWorkDotSig='';vm.runInContext(functionCode('agentStatus')+'\n'+functionCode('renderWorkDot'),f.ctx);
 assert.equal(f.ctx.agentStatus(job),'已中断');f.ctx.renderWorkDot();assert.equal(dot.className,'work-dot dot-gray');f.ctx.pushRemoteState();f.timers.shift().fn();assert.equal(f.sent[0].agentJobs[0].interrupted,true);
 const failed={...job,interrupted:false,exitCode:2};f.state.agentActivity=[failed];assert.equal(f.ctx.agentStatus(failed),'出错');f.ctx.renderWorkDot();assert.equal(dot.className,'work-dot dot-red');
});

test('D4 overview rejects changed runs with a plain actionable message and never interrupts them',async()=>{
 let calls=0;const ctx={accepted:x=>x,window:{api:{interrupt:async()=>{calls++;throw new Error("Error invoking remote method 'claude:interrupt': Error: 任务已切换，无法中断旧任务");}}}};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('interruptOverviewTask'),ctx);assert.equal(typeof ctx.interruptOverviewTask,'function');
 await assert.rejects(ctx.interruptOverviewTask({key:'task',running:true,runId:'stale'}),{message:'这一轮已经变了，请刷新总览后再试'});assert.equal(calls,1);
 await assert.rejects(ctx.interruptOverviewTask({key:'task',running:false,runId:'stale'}),{message:'这一轮已经变了，请刷新总览后再试'});assert.equal(calls,1);
});
test('17.1 delegation UI creates a real child conversation using existing rendering without sending a duplicate task or changing parent selection',()=>{
 const parent={key:'parent',modelRef:'haiku'},state={active:'parent',convs:new Map([['parent',parent]])},tabs=[],made=[],config={delegationAutoOpen:true};const ctx={state,cfg:()=>config,h:element,makeConv:meta=>{const c={...meta,thread:element('div'),tools:new Map()};c.thread.classList={add(){}};state.convs.set(c.key,c);made.push(c);return c;},userMessage:text=>element('p',{text}),beginRun:c=>{c.running=true;},renderSidebar(){},pushRemoteState(){},window:{Panel:{openDelegation:(...args)=>tabs.push(args),delegationFinished:c=>c.updated=true}},updateStatus(){}};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('receiveDelegation'),ctx);const event={type:'start',parentKey:'parent',convKey:'child',cwd:'/fixture',model:'ext:fake/glm',title:'🤖 派活 · glm',task:'fixture'};ctx.receiveDelegation(event);ctx.receiveDelegation(event);assert.equal(made.length,1);const c=made[0];assert.equal(c.permissionMode,'acceptEdits');assert.equal(c.modelRef,'ext:fake/glm');assert.equal(state.active,'parent');assert.equal(parent.modelRef,'haiku');assert.deepEqual(tabs[0],[parent,c]);assert.equal(c.delegated,true);ctx.receiveDelegation({...event,type:'finished',changed:['新增 hello.txt'],diffs:[{path:'hello.txt',before:'',after:'hello'}]});assert.match(c.title,/已完成/);assert.equal(c.delegationDiffs[0].path,'hello.txt');assert.equal(c.updated,true);
 config.delegationAutoOpen=false;ctx.receiveDelegation({...event,convKey:'second'});assert.equal(made.length,2);assert.equal(tabs.length,1);
});
test('17.1 archive metadata hides only the matching workspace/session and never unrelated records',()=>{const ctx={cfg:()=>({delegationArchives:[{sessionId:'same',cwd:'/A'}]}),workspace:()=>'/A'};withUiText(ctx);vm.createContext(ctx);vm.runInContext(functionCode('isDelegationArchived'),ctx);assert.equal(ctx.isDelegationArchived({id:'same',cwd:'/A'}),true);assert.equal(ctx.isDelegationArchived({id:'same',cwd:'/B'}),false);assert.equal(ctx.isDelegationArchived({id:'other',cwd:'/A'}),false);});
