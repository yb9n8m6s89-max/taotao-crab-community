'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path'),acorn=require('acorn');
const root=path.resolve(__dirname,'..');
function boot(){const context=vm.createContext({WeakRef,document:{documentElement:{}},window:{}});for(const name of ['zh','en','messages','index']){const file=path.join(root,'src/renderer/i18n',name+'.js');if(fs.existsSync(file))vm.runInContext(fs.readFileSync(file,'utf8'),context);}context.window.UII18n.setLanguage('en');return context.window.UII18n;}
function functionSource(file,name){const source=fs.readFileSync(path.join(root,file),'utf8'),ast=acorn.parse(source,{ecmaVersion:'latest'});let found;function walk(n){if(n.type==='FunctionDeclaration'&&n.id.name===name)found=source.slice(n.start,n.end);for(const v of Object.values(n))for(const c of Array.isArray(v)?v:[v])if(c?.type)walk(c);}walk(ast);assert.ok(found,name);return found;}
test('desktop toast translates main-process notifications and updates an existing toast on a language switch',()=>{
 const ui=boot(),nodes=[];const context=vm.createContext({window:{UII18n:ui},readUI:x=>typeof x==='function'?x():x,tr:x=>ui.t(x),messageUI:x=>ui.message(x),setTimeout(){},$:()=>({append:n=>nodes.push(n)}),h:(_tag,attrs)=>{const n={textContent:''};ui.bind(n,'textContent',attrs.text);return n;}});
 vm.runInContext(functionSource('src/renderer/app.js','toast')+';toast("唤醒设置未能保存，请检查语音设置");',context);
 assert.equal(nodes[0].textContent,'Could not save wake settings. Check voice settings.');ui.setLanguage('zh');assert.equal(nodes[0].textContent,'唤醒设置未能保存，请检查语音设置');
});
test('dynamic system messages translate placeholders without changing inserted paths or technical errors',()=>{
 const ui=boot();assert.equal(typeof ui.message,'function');
 assert.equal(ui.message('语音光球快捷键 Cmd+设置 当前被占用，可在语音设置里更换或关闭'),'The voice orb shortcut Cmd+设置 is in use. Change or disable it in voice settings.');
 assert.equal(ui.message('Error: ECONNRESET /tmp/中文.txt'),'Error: ECONNRESET /tmp/中文.txt');
 assert.equal(ui.message("Error invoking remote method 'voice:settings': Error: 唤醒设置未能保存，请检查语音设置"),"Error invoking remote method 'voice:settings': Error: Could not save wake settings. Check voice settings.");
 assert.equal(ui.t('设置'),'Settings');
});
test('translation coverage rejects new display literals and stale or unexplained exemptions',()=>{
 const scan=require('../scripts/check-ui-i18n.cjs');assert.deepEqual(scan.check(root),[]);
 assert.equal(scan.inspectSource('const status={idle:"这是新增状态"};','src/renderer/fixture.js').length,1);
 assert.equal(scan.inspectSource('const rx=/这是匹配规则/; // 中文注释\nconst id="ascii";','src/renderer/fixture.js').length,0);
});
