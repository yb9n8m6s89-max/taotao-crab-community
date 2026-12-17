'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
function boot(){
  const context=vm.createContext({WeakRef,document:{documentElement:{lang:''}},window:{}});
  for(const file of ['zh.js','en.js','index.js'])vm.runInContext(fs.readFileSync(path.join(root,'src/renderer/i18n',file),'utf8'),context);
  return context.window.UII18n;
}
test('interface language defaults to Chinese and translates the requested display names',()=>{
  const ui=boot();assert.equal(ui.language,'zh');assert.equal(ui.t('小螃蟹'),'小螃蟹');
  ui.setLanguage('en');assert.equal(ui.t('小螃蟹'),'Little Crab');assert.equal(ui.t('社区版 Beta'),'Community Beta');
  ui.setLanguage('invalid');assert.equal(ui.language,'zh');
});
test('bound UI updates immediately while raw user text and input values stay byte identical',()=>{
  const ui=boot(),node={textContent:'',value:'小螃蟹 设置 <hello>'},user={textContent:'设置'};
  ui.bind(node,'textContent',()=>ui.t('设置'));assert.equal(node.textContent,'设置');
  ui.setLanguage('en');assert.equal(node.textContent,'Settings');assert.equal(user.textContent,'设置');assert.equal(node.value,'小螃蟹 设置 <hello>');
  node.textContent='状态已更新';ui.bind(node,'textContent',()=>ui.t('取消'));
  ui.setLanguage('zh');assert.equal(node.textContent,'取消');
});
test('language preference accepts only the supported persisted values',()=>{
  const {validConfig}=require('../src/app-config');
  for(const language of ['zh','en',undefined])assert.equal(validConfig({language}),true);
  for(const language of ['auto','EN','',null,{},1])assert.equal(validConfig({language}),false);
});
test('desktop and phone serve the same translation sources',()=>{
  for(const file of ['zh.js','en.js','index.js'])assert.deepEqual(fs.readFileSync(path.join(root,'src/renderer/i18n',file)),fs.readFileSync(path.join(root,'remote/web/i18n',file)));
});
test('native menus translate labels while retaining action identities and handlers',()=>{
  const {localizeMenu}=require('../src/ui-language'),click=()=>{};
  const template=[{label:'小螃蟹',submenu:[{id:'menu:new',label:'新对话',accelerator:'CmdOrCtrl+N',click}]}];
  localizeMenu(template,'en');assert.equal(template[0].label,'Little Crab');
  assert.equal(template[0].submenu[0].label,'New conversation');assert.equal(template[0].submenu[0].id,'menu:new');assert.equal(template[0].submenu[0].click,click);assert.equal(template[0].submenu[0].accelerator,'CmdOrCtrl+N');
});
test('voice surface accepts only the supported interface language values',()=>{
  const {sanitizeSnapshot}=require('../src/voice/surface-main');
  assert.equal(sanitizeSnapshot({language:'en'},{}).language,'en');
  assert.equal(sanitizeSnapshot({language:'invalid'},{}).language,'zh');
});
test('both dictionaries cover every literal interface key and preserve interpolation placeholders',()=>{
  const zh=require('../src/renderer/i18n/zh'),en=require('../src/renderer/i18n/en'),acorn=require('acorn');
  assert.deepEqual(Object.keys(zh).sort(),Object.keys(en).sort());
  for(const key of Object.keys(zh)){
    assert.ok(en[key].trim(),key);
    const slots=value=>[...value.matchAll(/\{\w+\}/g)].map(m=>m[0]).sort();
    assert.deepEqual(slots(en[key]),slots(zh[key]),key);
  }
  const files=['src/renderer/app.js','src/renderer/panel.js','src/renderer/voice-panel.js','src/renderer/voice-services.js','src/renderer/voice-floating.js','src/renderer/web-chat-nav.js','remote/web/app.js','remote/web/workspace.js','remote/web/mobile-tools.js','remote/web/mobile-management.js','remote/web/voice-panel.js'];
  for(const file of files){
    const ast=acorn.parse(fs.readFileSync(path.join(root,file),'utf8'),{ecmaVersion:'latest'});
    (function walk(node){
      if(node.type==='CallExpression'&&node.callee.name==='tr'&&node.arguments[0]?.type==='Literal')assert.ok(Object.hasOwn(en,node.arguments[0].value),file+': '+node.arguments[0].value);
      for(const value of Object.values(node))for(const child of Array.isArray(value)?value:[value])if(child?.type)walk(child);
    })(ast);
  }
});
