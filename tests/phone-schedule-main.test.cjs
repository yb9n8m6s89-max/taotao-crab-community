'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8'),start=source.indexOf('async function runSchedule('),end=source.indexOf('\nfunction checkSchedules()',start);assert.ok(start>=0&&end>start);
function fixture(){let resume,allowed=true;const wait=new Promise(r=>resume=r),writes=[],events=[],sessions=new Map(),runningSchedules=new Set(),task={id:'one',name:'测试',prompt:'无害测试',cwd:'/safe'};let launched;
 class FakeSession{constructor(key,opts){this.opts=opts;launched=this;}async send(_content,_opts,_id,guard,beforeWrite){guard();await wait;guard();writes.push('sent');beforeWrite?.();}kill(){writes.push('cleanup');}}
 const ctx={sessions,runningSchedules,ClaudeSession:FakeSession,config:{schedules:[task],currentWorkspace:'/safe',model:'',permissionMode:'bypassPermissions',remoteSafeMode:true},crypto:require('node:crypto'),os:{homedir:()=>'/safe'},quitting:false,process:{env:{}},classifyScheduleTerminal:()=>({failed:true,interrupted:false,summary:'未运行',notify:false}),applyScheduleOutcome(){events.push('outcome');},saveConfig(){events.push('save');},broadcast(name){events.push(name);},notifyDone(){},setTimeout(){},console};
 vm.createContext(ctx);vm.runInContext(source.slice(start,end)+';this.runSchedule=runSchedule;',ctx);
 return {ctx,task,writes,events,sessions,runningSchedules,resume,get launched(){return launched;},guard(){if(!allowed)throw Error('授权已失效');},revoke(){allowed=false;}};
}
test('13B actual schedule runner checks phone authorization after preparation and clears its running marker',async()=>{
 const h=fixture(),job=h.ctx.runSchedule(h.task,true,{phoneGuard:h.guard});assert.equal(h.launched.opts.permissionMode,'default');assert.equal(h.runningSchedules.has('one'),true);h.revoke();h.resume();const r=await job;assert.equal(r.ok,false);assert.equal(h.writes.includes('sent'),false);assert.equal(h.runningSchedules.has('one'),false);assert.equal(h.task.lastRun,undefined);assert.deepEqual(h.events,[]);assert.equal(h.sessions.size,0);
});
test('13B actual schedule runner does not launch if phone authorization is already revoked',async()=>{
 const h=fixture();h.revoke();await assert.rejects(h.ctx.runSchedule(h.task,true,{phoneGuard:h.guard}));assert.equal(h.launched,undefined);assert.equal(h.runningSchedules.size,0);assert.equal(h.writes.length,0);
});

test('13B schedule records its start only after the guarded write begins',async()=>{
 const h=fixture(),job=h.ctx.runSchedule(h.task,true,{phoneGuard:h.guard});assert.deepEqual(h.events,[]);assert.equal(h.task.lastRun,undefined);h.resume();assert.equal((await job).ok,true);assert.ok(h.task.lastRun>0);assert.deepEqual(h.events,['sched:start','save','sched:updated']);assert.ok(h.writes.includes('sent'));
});
