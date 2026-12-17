'use strict';
require('../src/helpers-isolation').assertHelpersIsolation(process.env,{testing:true});
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const base=process.env.CD_TEST_TMP || require('node:os').tmpdir();fs.mkdirSync(base,{recursive:true});
const scratch=()=>fs.mkdtempSync(path.join(base,'stage4-library-'));
const library=()=>require('../src/expert-library');
test('34 original native resources cover seven categories, complete workflows and disclaimers',()=>{
 const items=library().catalog();assert.equal(items.length,34);assert.equal(items.filter(x=>x.kind==='expert').length,22);assert.equal(new Set(items.map(x=>x.category)).size,7);for(const category of new Set(items.map(x=>x.category))){const count=items.filter(x=>x.category===category).length;assert.ok(count>=3&&count<=8,'category size: '+category+' '+count);}assert.equal(new Set(items.map(x=>x.id)).size,34);
 for(const x of items){assert.match(x.id,/^crab-[a-z0-9-]+$/);assert.ok(x.title&&x.titleEn&&x.description&&x.descriptionEn);assert.match(x.content,new RegExp('name: '+x.id));assert.match(x.content,/description: /);assert.ok(x.content.length>450,x.id);for(const heading of x.kind==='expert'?['角色','擅长','工作流程','输出格式','边界']:['何时使用','步骤','检查清单'])assert.ok(x.content.includes(heading),x.id+heading);if(x.category==='投资分析')assert.match(x.content,/不构成投资建议/);if(x.category==='法律')assert.match(x.content,/不替代执业律师/);}
});
test('enable is exclusive, idempotent, persistent; disable removes only installed file',()=>{
 const root=path.join(scratch(),'config'),m=library().createLibrary(root),x=library().catalog().find(x=>x.kind==='expert');assert.equal(m.list().find(v=>v.id===x.id).status,'disabled');assert.ok(!fs.existsSync(root));
 assert.equal(m.set(x.id,true).status,'enabled');assert.equal(m.set(x.id,true).status,'enabled');assert.equal(library().createLibrary(root).list().find(v=>v.id===x.id).status,'enabled');assert.equal(fs.readFileSync(path.join(root,x.file),'utf8'),x.content);assert.equal(m.set(x.id,false).status,'disabled');assert.ok(!fs.existsSync(path.join(root,x.file)));assert.equal(m.set(x.id,false).status,'disabled');
});
for(const kind of ['expert','skill'])test('preserve user collision and edits: '+kind,()=>{
 const root=scratch(),m=library().createLibrary(root),x=library().catalog().find(x=>x.kind===kind),file=path.join(root,x.file);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,'user original');assert.throws(()=>m.set(x.id,true),/LIBRARY_CONFLICT/);assert.throws(()=>m.set(x.id,false),/LIBRARY_CONFLICT/);assert.equal(fs.readFileSync(file,'utf8'),'user original');fs.unlinkSync(file);m.set(x.id,true);fs.appendFileSync(file,'user edit');assert.equal(m.list().find(v=>v.id===x.id).status,'conflict');assert.throws(()=>m.set(x.id,false),/LIBRARY_CONFLICT/);assert.match(fs.readFileSync(file,'utf8'),/user edit/);
});
test('skill extra files and directory survive disable',()=>{
 const root=scratch(),m=library().createLibrary(root),x=library().catalog().find(x=>x.kind==='skill');m.set(x.id,true);const extra=path.join(root,path.dirname(x.file),'notes.txt');fs.writeFileSync(extra,'keep');m.set(x.id,false);assert.equal(fs.readFileSync(extra,'utf8'),'keep');m.set(x.id,true);fs.unlinkSync(extra);m.set(x.id,false);assert.ok(fs.statSync(path.dirname(extra)).isDirectory());
});
test('reject traversal, bad booleans, parent links, leaf links, hard links and forged manifest',()=>{
 const root=scratch(),outside=scratch(),m=library().createLibrary(root),x=library().catalog()[0];assert.throws(()=>m.set('../bad',true),/LIBRARY_INPUT/);assert.throws(()=>m.set(x.id,'yes'),/LIBRARY_INPUT/);fs.symlinkSync(outside,path.join(root,'agents'));assert.equal(m.list()[0].status,'conflict');assert.throws(()=>m.set(x.id,true),/LIBRARY_CONFLICT/);assert.deepEqual(fs.readdirSync(outside),[]);fs.unlinkSync(path.join(root,'agents'));m.set(x.id,true);const file=path.join(root,x.file);fs.linkSync(file,path.join(outside,'hard'));assert.throws(()=>m.set(x.id,false),/LIBRARY_CONFLICT/);fs.unlinkSync(path.join(outside,'hard'));fs.unlinkSync(file);fs.symlinkSync(path.join(outside,'target'),file);assert.throws(()=>m.set(x.id,true),/LIBRARY_CONFLICT/);assert.throws(()=>m.set(x.id,false),/LIBRARY_CONFLICT/);
 fs.writeFileSync(path.join(root,'.crab-library.json'),'{broken');assert.throws(()=>m.set(x.id,true),/LIBRARY_MANIFEST/);
});
test('lost manifest never adopts or deletes existing files',()=>{
 const root=scratch(),m=library().createLibrary(root),x=library().catalog()[0];m.set(x.id,true);fs.unlinkSync(path.join(root,'.crab-library.json'));assert.equal(m.list()[0].status,'conflict');assert.throws(()=>m.set(x.id,false),/LIBRARY_CONFLICT/);assert.equal(fs.readFileSync(path.join(root,x.file),'utf8'),x.content);
});
test('packaging copies actual resources and loads them independently of checkout',()=>{
 const target=scratch();library().copyLibraryResources(target);const packaged=library().catalog(path.join(target,'resources'));assert.equal(packaged.length,34);assert.deepEqual(packaged,library().catalog());assert.match(fs.readFileSync(path.join(__dirname,'../scripts/pack.js'),'utf8'),/copyLibraryResources\(target\)/);
});
test('real main library handlers use selected config directory, validate requests and return serializable errors',async()=>{
 const vm=require('node:vm'),root=scratch(),handlers={},broadcasts=[];
 const file='src/main.js',source=process.env.CD_R4_BASELINE==='1'?require('node:child_process').execFileSync('git',['show','HEAD:'+file],{cwd:path.join(__dirname,'..'),encoding:'utf8'}):fs.readFileSync(path.join(__dirname,'..',file),'utf8');
 const start=source.indexOf("const {createLibrary}=require('./expert-library');");assert.ok(start>=0,'main handlers wired');
 vm.runInNewContext(source.slice(start,source.indexOf("const officialMcp=",start)),{require:name=>{assert.equal(name,'./expert-library');return library();},handle:(name,fn)=>{handlers[name]=fn;},loadShellEnv:async()=>({CLAUDE_CONFIG_DIR:root}),claudeConfigDir:env=>env.CLAUDE_CONFIG_DIR,broadcast:name=>broadcasts.push(name)});
 const list=await handlers['library:list']();assert.equal(list.length,34);const item=list[0];
 assert.equal((await handlers['library:set'](null,{id:item.id,enabled:true})).status,'enabled');assert.ok(fs.existsSync(path.join(root,item.file)));assert.deepEqual(broadcasts,['library:changed']);
 assert.equal((await handlers['library:set'](null,{id:'../escape',enabled:true})).code,'LIBRARY_INPUT');
 fs.appendFileSync(path.join(root,item.file),'edited');const response=await handlers['library:set'](null,{id:item.id,enabled:false});assert.equal(response.code,'LIBRARY_CONFLICT');assert.ok(!JSON.stringify(response).includes(root));assert.ok(structuredClone(response));
 fs.writeFileSync(path.join(root,'.crab-library.json'),'broken');assert.equal((await handlers['library:list']()).code,'LIBRARY_MANIFEST');
});
test('a pre-existing empty user skill directory survives enable and disable',()=>{
 const root=scratch(),m=library().createLibrary(root),x=library().catalog().find(x=>x.kind==='skill'),dir=path.join(root,path.dirname(x.file));fs.mkdirSync(dir,{recursive:true});m.set(x.id,true);m.set(x.id,false);assert.ok(fs.statSync(dir).isDirectory());assert.deepEqual(fs.readdirSync(dir),[]);
});
test('a symlinked Claude config dir (~/.claude -> other disk) works; links inside it still conflict',()=>{
 const dir=scratch(),real=path.join(dir,'real-config'),link=path.join(dir,'dot-claude');fs.mkdirSync(real);fs.symlinkSync(real,link);
 const m=library().createLibrary(link),x=library().catalog().find(v=>v.kind==='expert');
 assert.equal(m.list().length,34);assert.equal(m.set(x.id,true).status,'enabled');assert.ok(fs.existsSync(path.join(real,x.file)));
 assert.equal(m.list().find(v=>v.id===x.id).status,'enabled');assert.equal(m.set(x.id,false).status,'disabled');assert.ok(!fs.existsSync(path.join(real,x.file)));
 const other=path.join(dir,'elsewhere');fs.mkdirSync(other);fs.rmSync(path.join(real,'agents'),{recursive:true,force:true});fs.symlinkSync(other,path.join(real,'agents'));
 assert.throws(()=>m.set(x.id,true),/LIBRARY_CONFLICT/);assert.deepEqual(fs.readdirSync(other),[]);
});
