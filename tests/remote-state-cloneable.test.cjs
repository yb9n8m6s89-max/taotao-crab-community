'use strict';
// 手机状态包必须能被 IPC 结构化克隆：之前 commands.desc 是翻译函数，整包发送失败，
// 手机上模型/思考/权限按钮全部变灰、@ 列表为空。
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
test('every phone message goes through the clone-safe remoteOut wrapper',()=>{
  const direct=src.match(/window\.api\.remoteOut\(/g)||[];
  assert.equal(direct.length,1,'only the wrapper may call window.api.remoteOut directly');
  assert.match(src,/const remoteOut = \(message\) => window\.api\.remoteOut\(remoteSafe\(message\)\)/);
});
test('remoteSafe resolves translation closures and drops other functions',()=>{
  const start=src.indexOf('const remoteSafe = '),end=src.indexOf('const remoteOut = ');
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const remoteSafe=new Function('readUI',src.slice(start,end)+'return remoteSafe;')(readUI);
  const out=remoteSafe({a:()=>'译文',b:[{desc:()=>()=>'x'}],c:new Uint8Array([1,2]),d:{e:1}});
  assert.deepEqual(JSON.parse(JSON.stringify({...out,c:undefined})),{a:'译文',b:[{desc:'x'}],d:{e:1}});
  assert.ok(out.c instanceof Uint8Array);
  structuredClone(out);
});
test('phone command list sends plain strings',()=>{
  assert.doesNotMatch(src,/name: n, desc: \(\)=>/);
});
