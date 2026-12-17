// All repair checks run against disposable data on the external cache disk.
'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const DEFAULT_DEADLINE_MS=180000;
// Keep a bounded 360s for general regressions. Before resource-heavy files were
// separated below, the shared 180s deadline cancelled valid AST/native tests.
// Every test file still runs exactly once; other groups retain a 180s deadline.
const GROUP_DEADLINE_MS=Object.freeze({regressions:360000});
function deadlineFor(name){return Object.hasOwn(GROUP_DEADLINE_MS,name)?GROUP_DEADLINE_MS[name]:DEFAULT_DEADLINE_MS;}
// The real-KWS native file has 30s/45s per-test deadlines that it meets alone
// (~25s/~32s) but misses under 4-file CPU contention, so it runs in its own
// serial native-kws group after regressions instead of inside it.
// MCP 的一秒启动断言和第二个原生 KWS 文件也串行，期限与断言保持原值。
const SERIAL_TEST_GROUPS=Object.freeze({
  appActionCoverage:'tests/app-action-coverage.test.cjs',
  voiceCommandUi:'tests/voice-command-ui.test.cjs',
  voiceFloatingUi:'tests/voice-floating-ui.test.cjs',
  nativeKws:'tests/voice-wake-kws.test.cjs',
  cliContract:'tests/claude-contract.test.cjs',
  agentActivity:'tests/agent-activity.test.cjs',
  interruptKws:'tests/voice-interrupt-kws.test.cjs',
});
const TEST_GROUP_ORDER=Object.freeze(['appActionCoverage','voiceCommandUi','voiceFloatingUi','regressions','nativeKws','cliContract']);
function partitionTests(files){
  if(!Array.isArray(files)||!files.length)throw new Error('check-all: test file list is empty');
  const groups={appActionCoverage:[],voiceCommandUi:[],voiceFloatingUi:[],regressions:[],nativeKws:[],cliContract:[]};
  const seen=new Set();
  for(const file of files){
    if(typeof file!=='string'||seen.has(file))throw new Error('check-all: duplicate or invalid test file: '+file);
    seen.add(file);
    if(file===SERIAL_TEST_GROUPS.appActionCoverage)groups.appActionCoverage.push(file);
    else if(file===SERIAL_TEST_GROUPS.voiceCommandUi)groups.voiceCommandUi.push(file);
    else if(file===SERIAL_TEST_GROUPS.voiceFloatingUi)groups.voiceFloatingUi.push(file);
    else if([SERIAL_TEST_GROUPS.nativeKws,SERIAL_TEST_GROUPS.agentActivity,SERIAL_TEST_GROUPS.interruptKws].includes(file))groups.nativeKws.push(file);
    else if(file===SERIAL_TEST_GROUPS.cliContract)groups.cliContract.push(file);
    else groups.regressions.push(file);
  }
  const missing=Object.entries(SERIAL_TEST_GROUPS).filter(([,file])=>!seen.has(file)).map(([name,file])=>name+'='+file);
  if(missing.length)throw new Error('check-all: serial test missing: '+missing.join(', '));
  const empty=TEST_GROUP_ORDER.filter(name=>!groups[name].length);
  if(empty.length)throw new Error('check-all: empty test group: '+empty.join(', '));
  const assigned=TEST_GROUP_ORDER.flatMap(name=>groups[name]);
  if(assigned.length!==files.length||new Set(assigned).size!==files.length||files.some(file=>!assigned.includes(file)))throw new Error('check-all: test files must be assigned exactly once');
  return groups;
}
module.exports={deadlineFor,partitionTests,DEFAULT_DEADLINE_MS,GROUP_DEADLINE_MS,SERIAL_TEST_GROUPS,TEST_GROUP_ORDER};
if(require.main===module){
// Lower file parallelism on memory-constrained hosts without skipping tests or extending deadlines.
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const testConcurrency=process.env.CD_TEST_CONCURRENCY??'4';
if(!/^[1-4]$/.test(testConcurrency))throw new Error('CD_TEST_CONCURRENCY must be 1, 2, 3 or 4');
const root=path.resolve(__dirname,'..');
const tempRoot=process.env.CD_TEST_TMP || path.join(os.tmpdir(),'claude-desktop-checks');
fs.mkdirSync(tempRoot,{recursive:true});
const runDir=fs.mkdtempSync(path.join(tempRoot,'full-suite-'));
const env={...process.env,NODE_DISABLE_COMPILE_CACHE:'1',TMPDIR:runDir,npm_config_cache:path.join(tempRoot,'npm-cache'),PATH:path.dirname(process.execPath)+path.delimiter+process.env.PATH};
delete env.ELECTRON_RUN_AS_NODE;
const results=[];
function run(name,command,args,cwd=root) {
  const data=path.join(runDir,name);fs.mkdirSync(data);const home=path.join(data,'home');fs.mkdirSync(home);
  console.log('\nRUN '+name);
  const result=spawnSync(command,args,{cwd,env:{...env,CD_DATA_DIR:data,CD_HELPERS_FILE:path.join(data,'helpers.json'),HOME:home,CLAUDE_CONFIG_DIR:path.join(home,'.claude'),CD_ZCODE_SHIM:path.join(data,'zcode-cli')},stdio:'inherit',timeout:deadlineFor(name)});
  results.push({name,status:result.status,error:result.error?.message});
  if(result.error) console.error(result.error.message);
}
run('mobile',process.execPath,['remote/web/check.cjs']);
run('workspace-entry',process.execPath,['remote/web/workspace.check.cjs']);
run('app-action-coverage',process.execPath,['scripts/check-app-actions.cjs']);
run('relay-dependencies','npm',['install','--no-audit','--no-fund'],path.join(root,'remote/server'));
const relayTests=fs.readdirSync(path.join(root,'remote/test')).filter(f=>f==='e2e.js' || /\.test\.(?:c?js)$/.test(f)).map(f=>'remote/test/'+f);
run('relay',process.execPath,['--test',...relayTests]);
const tests=fs.readdirSync(path.join(root,'tests')).filter(f=>/\.test\.(?:c?js)$/.test(f)).map(f=>'tests/'+f);
const groups=partitionTests(tests);
// Several files launch Electron and nested process groups. Bound file parallelism
// so those lifecycle deadlines measure the product instead of host saturation.
run('app-action-coverage-test',process.execPath,['--test','--test-concurrency=1',...groups.appActionCoverage]);
run('voice-command-ui',process.execPath,['--test','--test-concurrency=1',...groups.voiceCommandUi]);
run('voice-floating-ui',process.execPath,['--test','--test-concurrency=1',...groups.voiceFloatingUi]);
run('regressions',process.execPath,['--test','--test-concurrency='+testConcurrency,...groups.regressions]);
run('native-kws',process.execPath,['--test','--test-concurrency=1',...groups.nativeKws]);
run('cli-contract',process.execPath,['--test','--test-concurrency=1',...groups.cliContract]);
console.log('\nALL_CHECK_RESULTS='+JSON.stringify({directory:runDir,results}));
process.exitCode=results.some(r=>r.status!==0)?1:0;
}
