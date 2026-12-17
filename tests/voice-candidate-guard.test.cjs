'use strict';
// 候选版启动守卫：物理路径精确比较、新旧/同一/陈旧/损坏锁、无关 PID、fail closed、零改动。
// 全部依赖注入，测试不触碰真实 profile、helpers 或进程。
const test=require('node:test'),assert=require('node:assert/strict');
const {createCandidateGuard,MESSAGES}=require('../scripts/voice-candidate-guard.cjs');

const OLD_EXE='/Volumes/x/voice-round1-20261029/candidate-round1/dist/桃桃的螃蟹.app/Contents/MacOS/桃桃的螃蟹';
const NEW_EXE='/Volumes/x/voice-round1-extra-20261029/candidate-extra/dist/桃桃的螃蟹.app/Contents/MacOS/桃桃的螃蟹';
const ALIAS_EXE='/linked/候选版-语音第一轮/桃桃的螃蟹.app/Contents/MacOS/桃桃的螃蟹';

function fake({lock='Mac-mini-4242',lockError=null,alive=new Set([4242]),exe=()=>OLD_EXE,
  candidateReal=NEW_EXE.slice(0,NEW_EXE.indexOf('/Contents/MacOS')),macOS=['桃桃的螃蟹'],resolveError=false}={}){
  const calls=[];
  const aliveProbe=typeof alive==='function'?alive:pid=>alive.has(pid);
  const guard=createCandidateGuard({
    lockFile:'/fake/data/SingletonLock',targetApp:'/linked/候选版-语音第一轮/桃桃的螃蟹.app',
    readLockTarget:()=>{calls.push('read-lock');if(lockError)throw lockError;return lock;},
    resolvePath:()=>{calls.push('resolve-target');if(resolveError)throw new Error('dangling link');return candidateReal;},
    macOSFiles:()=>{calls.push('list-macos');return macOS;},
    alive:pid=>{calls.push(['alive',pid]);return aliveProbe(pid);},
    executableOf:pid=>{calls.push(['exe',pid]);return exe(pid);}});
  return {guard,calls};
}

test('a live old candidate is blocked by exact resolved-executable mismatch, before anything runs',()=>{
  const h=fake();
  const decision=h.guard();
  assert.deepEqual(decision,{ok:false,reason:MESSAGES.OLD_RUNNING});
  assert.deepEqual(h.calls,['resolve-target','list-macos','read-lock',['alive',4242],['exe',4242]]); // 先解析目标再判锁
});

test('the same physical candidate may refocus/relaunch; the alias path itself is not the identity',()=>{
  assert.deepEqual(fake({exe:()=>NEW_EXE}).guard(),{ok:true}); // 进程报物理路径＝解析后的目标，放行
  const aliased=fake({exe:()=>ALIAS_EXE});
  assert.deepEqual(aliased.guard(),{ok:false,reason:MESSAGES.OLD_RUNNING}); // 符号链接路径≠物理路径，不放行
});

test('a stale dead-PID lock is left to Electron and does not block',()=>{
  const h=fake({alive:new Set()});
  assert.deepEqual(h.guard(),{ok:true});
  assert.ok(!h.calls.some(call=>Array.isArray(call)&&call[0]==='exe')); // 死进程不做可执行文件比较
});

test('malformed or unreadable active locks fail closed; a missing lock passes',()=>{
  assert.deepEqual(fake({lock:'Mac-mini-not-a-pid'}).guard(),{ok:false,reason:MESSAGES.LOCK_UNREADABLE});
  assert.deepEqual(fake({lock:''}).guard(),{ok:false,reason:MESSAGES.LOCK_UNREADABLE});
  assert.deepEqual(fake({lockError:Object.assign(new Error('denied'),{code:'EACCES'})}).guard(),{ok:false,reason:MESSAGES.LOCK_UNREADABLE});
  assert.deepEqual(fake({lockError:Object.assign(new Error('missing'),{code:'ENOENT'})}).guard(),{ok:true});
});

test('an unrelated alive lock owner blocks even when command paths look similar',()=>{
  const h=fake({exe:pid=>'/Applications/TextEdit.app/Contents/MacOS/TextEdit'});
  assert.deepEqual(h.guard(),{ok:false,reason:MESSAGES.OLD_RUNNING});
});

test('only ESRCH confirms death; EPERM stays alive/unknown and must pass exact identity to pass',()=>{
  const esrch=fake({alive:()=>{throw Object.assign(new Error('no such process'),{code:'ESRCH'});}});
  assert.deepEqual(esrch.guard(),{ok:true}); // ESRCH＝确认死锁，放行给 Electron
  assert.ok(!esrch.calls.some(call=>Array.isArray(call)&&call[0]==='exe'));
  const epermSame=fake({alive:()=>{throw Object.assign(new Error('operation not permitted'),{code:'EPERM'});},exe:()=>NEW_EXE});
  assert.deepEqual(epermSame.guard(),{ok:true}); // EPERM 下仍需物理路径精确一致才放行
  const epermOld=fake({alive:()=>{throw Object.assign(new Error('operation not permitted'),{code:'EPERM'});}});
  assert.deepEqual(epermOld.guard(),{ok:false,reason:MESSAGES.OLD_RUNNING});
});

test('unexpected probe or executableOf failures fail closed as OWNER_UNKNOWN',()=>{
  const probeBoom=fake({alive:()=>{throw new Error('unexpected probe failure');}});
  assert.deepEqual(probeBoom.guard(),{ok:false,reason:MESSAGES.OWNER_UNKNOWN});
  const exeBoom=fake({exe:()=>{throw new Error('ps exploded');}});
  assert.deepEqual(exeBoom.guard(),{ok:false,reason:MESSAGES.OWNER_UNKNOWN});
  const exeNull=fake({exe:()=>null});
  assert.deepEqual(exeNull.guard(),{ok:false,reason:MESSAGES.OWNER_UNKNOWN});
});

test('a PID of zero is a malformed lock, never a probeable owner',()=>{
  assert.deepEqual(fake({lock:'Mac-mini-0'}).guard(),{ok:false,reason:MESSAGES.LOCK_UNREADABLE});
});

test('unresolvable target or non-unique executable fails closed before probing anything',()=>{
  assert.deepEqual(fake({resolveError:true}).guard(),{ok:false,reason:MESSAGES.CANDIDATE_UNRESOLVABLE});
  assert.deepEqual(fake({macOS:['桃桃的螃蟹','Electron']}).guard(),{ok:false,reason:MESSAGES.CANDIDATE_UNRESOLVABLE});
  const probe=fake({macOS:[]});
  assert.deepEqual(probe.guard(),{ok:false,reason:MESSAGES.CANDIDATE_UNRESOLVABLE});
  assert.deepEqual(probe.calls,['resolve-target','list-macos']); // 目标坏掉就不碰锁
});

test('the guard is strictly read-only and validates its wiring',()=>{
  const h=fake();
  h.guard();h.guard();
  assert.ok(h.calls.every(call=>call==='read-lock'||call==='resolve-target'||call==='list-macos'||(Array.isArray(call)&&(call[0]==='alive'||call[0]==='exe'))));
  assert.throws(()=>createCandidateGuard({lockFile:'',targetApp:'x'}));
  assert.throws(()=>createCandidateGuard({lockFile:'x'}));
});

test('launcher contract: the candidate .app is resolved to one physical path before guard and open, never re-resolved (static, no launch)',()=>{
  const fs=require('node:fs'),nodePath=require('node:path');
  const lines=fs.readFileSync(nodePath.join(__dirname,'..','scripts','launch-voice-round1.command'),'utf8').split('\n');
  const resolveLines=lines.map((line,idx)=>[line,idx])
    .filter(([line])=>line.startsWith('TEST_APP="${TEST_APP:A}"'));
  const scriptIdx=lines.findIndex(line=>line.includes('voice-candidate-guard.cjs'));
  const invokeIdx=lines.findIndex(line=>line.includes('GUARD_OUTPUT'));
  const openIdx=lines.findIndex(line=>line.trim().startsWith('exec /usr/bin/open'));
  assert.ok(scriptIdx>0&&invokeIdx>scriptIdx&&openIdx>invokeIdx,'launcher structure: resolve → guard → open');
  assert.equal(resolveLines.length,1,'TEST_APP 必须恰好用 :A 解析一次');
  assert.ok(resolveLines[0][1]<scriptIdx,'解析必须发生在守卫之前，守卫与 open 共用同一物理路径');
  assert.ok(invokeLine(lines).includes('"$TEST_APP"')&&!invokeLine(lines).includes(':A'),'守卫收到解析后的物理路径');
  assert.ok(lines[openIdx].includes('"$TEST_APP"')&&!lines[openIdx].includes(':A'),'open 打开同一物理路径，不再重新解析');
  const lateResolve=lines.some((line,idx)=>idx>invokeIdx&&/^TEST_APP=/.test(line.trim())&&line.includes(':A'));
  assert.ok(!lateResolve,'守卫之后绝不重新解析 TEST_APP');
  function invokeLine(source){return source.find(line=>line.includes('GUARD_OUTPUT'));}
});
