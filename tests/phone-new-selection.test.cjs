'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const src=fs.readFileSync(path.join(__dirname,'../remote/web/app.js'),'utf8'),line=src.split('\n').find(s=>s.includes('function jumpToVoiceConversation('));assert.ok(line);
test('13B selecting a reused empty conversation preserves its manually chosen title',()=>{
 const c={title:'桃桃亲手改的标题'},calls=[],ctx={ensureConv:()=>c,selectConv:(_c,options)=>calls.push(options.preserveVoice),openConv:()=>calls.push('open'),closeMobileDrawer(){}};
 vm.createContext(ctx);vm.runInContext(line+';this.jump=jumpToVoiceConversation;',ctx);ctx.jump({convKey:'key',cwd:'/safe',title:'新对话',fromNewVoice:true});assert.equal(c.title,'桃桃亲手改的标题');assert.equal(c.cwd,'/safe');assert.deepEqual(calls,[true,'open']);
});
