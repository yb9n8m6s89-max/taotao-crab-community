'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
function fixture(t,models=['haiku','ext:fake/glm-5.3-flash']){const root=fs.realpathSync(fs.mkdtempSync(path.join(process.env.CD_TEST_TMP||os.tmpdir(),'claude-window-'))),created=[],published=[],logs=[],parents=new Map(),settings={enabled:true,model:'ext:fake/glm-5.3-flash'};for(const id of ['a','b','c','d']){const cwd=path.join(root,id);fs.mkdirSync(cwd);parents.set(id,{convKey:id,opts:{cwd},owner:{id:1},delegated:false});}const{createClaudeWindowJobs}=require('../src/claude-window');const jobs=createClaudeWindowJobs({getParent:key=>parents.get(key),getSettings:()=>settings,getModels:()=>models,publish:e=>published.push(e),log:(...c)=>logs.push(c),scrub:s=>s.replaceAll('fixture-secret-do-not-return','[已脱敏]'),createSession:meta=>{const s={opts:meta.opts,sessionId:'sid-'+meta.convKey,send:async content=>{s.sent=content;},kill:async()=>{s.killed=true;},busy:true};created.push({meta,s});return s;}});t.after(async()=>{await jobs.dispose();fs.rmSync(root,{recursive:true,force:true});});return{root,jobs,created,published,logs,parents,settings};}
const tick=()=>new Promise(r=>setImmediate(r));
test('coding delegation accepts an unambiguous provider model ID',async t=>{
 const f=fixture(t);
 const pending=f.jobs.submit('a',{task:'implement feature',model:'glm-5.3-flash',read_only:false});
 await tick();
 assert.equal(f.created[0].meta.model,'ext:fake/glm-5.3-flash');
 f.created[0].s.onTerminal({type:'result',subtype:'success',result:'done'});
 assert.equal((await pending).failed,false);
});
test('same model ID on two providers requires a qualified selection',async t=>{
 const f=fixture(t,['ext:first/team/model','ext:second/team/model']);
 await assert.rejects(f.jobs.submit('a',{task:'write code',model:'team/model',read_only:false}),/CLAUDE_WINDOW_MODEL_AMBIGUOUS/);
 assert.equal(f.created.length,0);
 const pending=f.jobs.submit('a',{task:'write code',model:'ext:second/team/model',read_only:false});
 await tick();
 assert.equal(f.created[0].meta.model,'ext:second/team/model');
 f.created[0].s.onTerminal({type:'result',subtype:'success',result:'done'});
 await pending;
});
test('17.1 creates real conversation metadata, fixed acceptEdits and returns summary plus workspace diff without secrets',async t=>{const f=fixture(t),pending=f.jobs.submit('a',{task:'新建 hello.txt',read_only:false});await tick();assert.equal(f.created.length,1);const{meta,s}=f.created[0];assert.equal(meta.model,'ext:fake/glm-5.3-flash');assert.equal(meta.opts.permissionMode,'acceptEdits');assert.equal(meta.opts.cwd,f.parents.get('a').opts.cwd);assert.match(meta.title,/^🤖 派活 ·/);assert.equal(s.sent,'新建 hello.txt');fs.writeFileSync(path.join(meta.opts.cwd,'hello.txt'),'hello');s.onTerminal({type:'result',subtype:'success',result:'done fixture-secret-do-not-return'});const result=await pending;assert.equal(result.failed,false);assert.match(result.text,/done \[已脱敏\]/);assert.ok(result.changed.includes('新增 hello.txt'));assert.doesNotMatch(JSON.stringify([result,f.logs]),/fixture-secret-do-not-return/);assert.ok(f.published.some(e=>e.type==='start'&&e.parentKey==='a'));assert.ok(f.published.some(e=>e.type==='finished'));});
test('17.2 rejects recursion, read-only escalation, unlisted models and disabled configuration before creating anything',async t=>{const f=fixture(t);f.parents.get('a').delegated=true;await assert.rejects(f.jobs.submit('a',{task:'x',read_only:false}),/CLAUDE_WINDOW_NESTED/);f.parents.get('b').opts.permissionMode='plan';await assert.rejects(f.jobs.submit('b',{task:'x',read_only:false}),/CLAUDE_WINDOW_READ_ONLY/);await assert.rejects(f.jobs.submit('c',{task:'x',read_only:true}),/CLAUDE_WINDOW_READ_ONLY/);await assert.rejects(f.jobs.submit('c',{task:'x',model:'not-allowed',read_only:false}),/CLAUDE_WINDOW_MODEL/);f.settings.enabled=false;await assert.rejects(f.jobs.submit('d',{task:'x',read_only:false}),/CLAUDE_WINDOW_DISABLED/);assert.equal(f.created.length,0);});
test('17.2 reserves at most two jobs and queues conflicting workspaces, cancellation cannot launch a late queued task',async t=>{const f=fixture(t),progress=[];const a=f.jobs.submit('a',{task:'one',read_only:false});const same=f.jobs.submit('a',{task:'same workspace',read_only:false},x=>progress.push(x));const b=f.jobs.submit('b',{task:'two',read_only:false});const controller=new AbortController();const queued=f.jobs.submit('c',{task:'third',read_only:false},x=>progress.push(x),controller.signal);await tick();assert.equal(f.created.length,2);assert.ok(progress.some(s=>/可能互相覆盖/.test(s)));assert.ok(progress.some(s=>/排队/.test(s)));controller.abort();assert.equal((await queued).failed,true);f.created[0].s.onTerminal({type:'result',subtype:'success',result:'one'});await a;await tick();assert.equal(f.created.length,3);assert.equal(f.created[2].s.sent,'same workspace');f.created[1].s.onTerminal({type:'result',subtype:'success',result:'two'});f.created[2].s.onTerminal({type:'result',subtype:'success',result:'same'});await Promise.all([b,same]);assert.equal(f.jobs.activeCount(),0);});
test('17.2 caller cancel stops only its job, preserves the conversation, and parent/model checks repeat at queue launch',async t=>{const f=fixture(t),c=new AbortController(),first=f.jobs.submit('a',{task:'first',read_only:false},()=>{},c.signal),second=f.jobs.submit('a',{task:'later',read_only:false});await tick();c.abort();assert.equal((await first).failed,true);assert.equal(f.created[0].s.killed,true);await tick();assert.equal(f.created.length,2);f.created[1].s.onTerminal({type:'result',subtype:'success',result:'later'});await second;assert.ok(f.published.some(e=>e.type==='finished'&&e.cancelled));assert.equal(f.parents.has('a'),true);});

test('17.2 cancellation retains workspace reservation until the owned process group has actually stopped',async t=>{const f=fixture(t),controller=new AbortController();const first=f.jobs.submit('a',{task:'first',read_only:false},()=>{},controller.signal),next=f.jobs.submit('a',{task:'next',read_only:false});await tick();let release;f.created[0].s.kill=()=>{f.created[0].s.onTerminal({type:'app_interrupted'});return new Promise(r=>release=r);};controller.abort();await tick();assert.equal(f.created.length,1);assert.equal(f.jobs.activeCount(),1);release();await first;await tick();assert.equal(f.created.length,2);f.created[1].s.onTerminal({type:'result',subtype:'success'});await next;});
test('17.2 losing the parent while queued does not create a child later',async t=>{const f=fixture(t),first=f.jobs.submit('a',{task:'first',read_only:false}),next=f.jobs.submit('a',{task:'next',read_only:false});await tick();f.parents.delete('a');f.created[0].s.onTerminal({type:'result',subtype:'success'});await first;assert.equal((await next).failed,true);assert.equal(f.created.length,1);});
test('17.1 reports bounded disk diff for a new file even when the model used a command, without returning file bodies to caller',async t=>{const f=fixture(t),result=f.jobs.submit('a',{task:'new file',read_only:false});await tick();fs.writeFileSync(path.join(f.parents.get('a').opts.cwd,'new.txt'),'LOCAL_FILE_BODY');f.created[0].s.onTerminal({type:'result',subtype:'success',result:'done'});const value=await result,done=f.published.find(e=>e.type==='finished');assert.deepEqual(done.diffs.map(d=>({path:d.path,before:d.before,after:d.after})),[{path:'new.txt',before:'',after:'LOCAL_FILE_BODY'}]);assert.doesNotMatch(JSON.stringify(value),/LOCAL_FILE_BODY/);});
test('17.2 no configured GLM default never silently spends Claude quota',async()=>{const{createClaudeWindowJobs}=require('../src/claude-window'),jobs=createClaudeWindowJobs({getParent:()=>({opts:{cwd:'/unused'}}),getSettings:()=>({enabled:true,model:''}),getModels:()=>['haiku'],createSession:()=>assert.fail('no default model must not launch')});try{await assert.rejects(jobs.submit('parent',{task:'fixture',read_only:false}),/CLAUDE_WINDOW_MODEL/);}finally{await jobs.dispose();}});

test('explicit follow-parent uses the real external model even if it is not in the helper list',async t=>{
 const f=fixture(t);f.settings.model='inherit-parent';
 f.parents.get('a').opts.model='ext:chatgpt-plan/fixture-gpt';
 const pending=f.jobs.submit('a',{task:'review',read_only:false});await tick();
 assert.equal(f.created[0].s.opts.model,'ext:chatgpt-plan/fixture-gpt');
 f.created[0].s.onTerminal({type:'result',subtype:'success',result:'ok'});assert.equal((await pending).failed,false);
});
test('allowOfficial=false rejects explicit official models and official inherit-parent while allowing ext models',async t=>{
 const f=fixture(t);f.settings.allowOfficial=false;
 await assert.rejects(f.jobs.submit('a',{task:'use haiku',model:'haiku',read_only:false}),/CLAUDE_WINDOW_MODEL/);
 f.settings.model='inherit-parent';
 f.parents.get('a').opts.model='opus';
 await assert.rejects(f.jobs.submit('a',{task:'inherit opus',read_only:false}),/CLAUDE_WINDOW_MODEL/);
 f.parents.get('a').opts.model='';
 await assert.rejects(f.jobs.submit('a',{task:'inherit cli default',read_only:false}),/CLAUDE_WINDOW_MODEL/);
 const pending=f.jobs.submit('a',{task:'use ext',model:'ext:fake/glm-5.3-flash',read_only:false});
 await tick();
 assert.equal(f.created[0].meta.model,'ext:fake/glm-5.3-flash');
 f.created[0].s.onTerminal({type:'result',subtype:'success',result:'ok'});
 assert.equal((await pending).failed,false);
});
test('claude-window inherits bypassPermissions only when parent conversation uses bypassPermissions',async t=>{
 const f=fixture(t);
 f.parents.get('a').opts.permissionMode='bypassPermissions';
 const p1=f.jobs.submit('a',{task:'full auto child',read_only:false});await tick();
 assert.equal(f.created[0].meta.opts.permissionMode,'bypassPermissions');
 assert.equal(f.created[0].s.lockedPermissionMode,'bypassPermissions');
 f.created[0].s.onTerminal({type:'result',subtype:'success',result:'ok'});
 await p1;

 f.parents.get('b').opts.permissionMode='acceptEdits';
 const p2=f.jobs.submit('b',{task:'stay acceptEdits',read_only:false});await tick();
 assert.equal(f.created[1].meta.opts.permissionMode,'acceptEdits');
 assert.equal(f.created[1].s.lockedPermissionMode,'acceptEdits');
 f.created[1].s.onTerminal({type:'result',subtype:'success',result:'ok'});
 await p2;
});
