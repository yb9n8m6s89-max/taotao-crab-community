'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/main.js'),'utf8');
const code=source.slice(source.indexOf('function initialBounds()'),source.indexOf('function createWindow(options'));
function bounds(saved){let matching=0;const ctx={config:{windowBounds:saved},screen:{getDisplayMatching(rect){matching++;for(const key of ['x','y','width','height'])assert.ok(Number.isInteger(rect[key])&&Math.abs(rect[key])<2147483647);return {workArea:{x:0,y:0,width:1440,height:900}};},getPrimaryDisplay:()=>({workArea:{x:0,y:0,width:1440,height:900}})}};vm.runInNewContext(code,ctx);return {result:JSON.parse(JSON.stringify(ctx.initialBounds())),matching};}
test('incomplete, nonnumeric or oversized saved bounds use a safe centered window',()=>{
  for(const saved of [{width:1100,height:760},{x:'0',y:0,width:1100,height:760},{x:0,y:NaN,width:1100,height:760},{x:1e20,y:0,width:1100,height:760},{x:0,y:0,width:-1,height:760}]){
    const r=bounds(saved);assert.equal(r.matching,0);assert.equal(r.result.width,1267);assert.equal(r.result.height,810);
  }
});
test('complete visible bounds restore unchanged; offscreen bounds recover to primary display',()=>{
  const saved={x:100,y:50,width:1100,height:760};assert.deepEqual(bounds(saved).result,saved);assert.notEqual(bounds({...saved,x:5000}).result.x,5000);
});
