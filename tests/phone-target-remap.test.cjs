'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'../remote/web/app.js'),'utf8'),start=src.indexOf('  function bindConv('),end=src.indexOf('  function rememberConv(',start);assert.ok(start>=0&&end>start);
test('13B active phone conversation identity changes revoke the in-flight action',()=>{
 let cancelled=0;const active={key:'old'},other={key:'other'},state={active,convs:new Map([['old',active],['other',other]])};
 const ctx={state,phoneVoice:{targetChanged:()=>cancelled++},rememberConv(){}};vm.createContext(ctx);vm.runInContext(src.slice(start,end)+';this.bind=bindConv;',ctx);
 ctx.bind(active,'old');assert.equal(cancelled,0);ctx.bind(active,'new');assert.equal(cancelled,1);assert.equal(active.key,'new');ctx.bind(other,'other-new');assert.equal(cancelled,1);
});
