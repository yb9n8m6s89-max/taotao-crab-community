'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {partitionTests,deadlineFor,TEST_GROUP_ORDER}=require('../scripts/check-all.cjs');
const files=fs.readdirSync(__dirname).filter(f=>/\.test\.(?:c?js)$/.test(f)).map(f=>'tests/'+f);
test('check-all runs timing-sensitive MCP and real KWS files serially without dropping or duplicating any file',()=>{
 const groups=partitionTests(files);for(const file of ['tests/agent-activity.test.cjs','tests/voice-interrupt-kws.test.cjs','tests/voice-wake-kws.test.cjs'])assert.ok(groups.nativeKws.includes(file));
 assert.deepEqual(groups.cliContract,['tests/claude-contract.test.cjs']);assert.equal(deadlineFor('cli-contract'),180000);
 const assigned=TEST_GROUP_ORDER.flatMap(name=>groups[name]);assert.equal(assigned.length,files.length);assert.deepEqual(assigned.slice().sort(),files.slice().sort());assert.equal(new Set(assigned).size,files.length);assert.equal(deadlineFor('native-kws'),180000);assert.equal(deadlineFor('regressions'),360000);
});
test('check-all refuses duplicate and missing timing-sensitive files',()=>{
 assert.throws(()=>partitionTests([...files,files[0]]),/duplicate/);assert.throws(()=>partitionTests(files.filter(f=>f!=='tests/agent-activity.test.cjs')),/missing/);
});
test('check-all rejects an invalid concurrency override before starting any check',()=>{
 const vm=require('node:vm'),main={exports:{}},calls=[];
 const isolatedRequire=name=>name==='node:child_process'?{spawnSync:()=>{calls.push('started');throw Error('CHECK_STARTED_BEFORE_VALIDATION');}}:require(name);isolatedRequire.main=main;
 const context={module:main,require:isolatedRequire,__dirname:path.join(__dirname,'../scripts'),process:{env:{...process.env,CD_TEST_CONCURRENCY:'0'},execPath:process.execPath},console:{log(){},error(){}}};
 assert.throws(()=>vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../scripts/check-all.cjs'),'utf8'),context),/CD_TEST_CONCURRENCY/);assert.deepEqual(calls,[]);
});
test('check-all rejects inherited production helpers before creating directories or invoking any command',()=>{
 const vm=require('node:vm'),main={exports:{}},calls=[];
 const isolatedRequire=name=>name==='node:fs'?{mkdirSync:()=>calls.push('mkdir')}:name==='node:child_process'?{spawnSync:()=>calls.push('spawn')}:name==='../src/helpers-isolation'?require('../src/helpers-isolation'):require(name);isolatedRequire.main=main;
 const context={module:main,require:isolatedRequire,__dirname:path.join(__dirname,'../scripts'),process:{env:{CD_TEST_CONCURRENCY:'3',CD_HELPERS_FILE:'/Volumes/缓存盘/Claude/desktop-app/helpers.json'},execPath:process.execPath},console};
 assert.throws(()=>vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../scripts/check-all.cjs'),'utf8'),context),/CD_HELPERS_FILE/);assert.deepEqual(calls,[]);
});
