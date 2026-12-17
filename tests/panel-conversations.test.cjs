'use strict';
const {readUiText}=require('./ui-text-fixture.cjs');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src/renderer/panel.js'), 'utf8');
const marker = '  window.Panel = {';
const instrumented = source.replace(marker, `
  window.panelTest = {
    terminalEvent, runTerminal, renderReview, followLink, closeTab,
    currentTabs: () => tabs.slice(), currentActive: () => active,
    setup(value, nodes) {
      host=value; h=value.h; I={}; $=selector => nodes[selector];
      body=nodes.body; root=nodes.root; tabbar=nodes.tabbar; picker=nodes.picker;
      toggleButton=nodes.toggle; quoteButton=nodes.quote;
      fit=() => {}; drawTabs=() => {};
    }
  };
${marker}`);

function element(tag, attrs = {}, ...children) {
  const classes = new Set(), listeners = new Map();
  let ownText = '';
  const node = {
    tag, children: [], parent: null, dataset: {}, attributes: {}, value: '', scrollTop: 0, scrollHeight: 0, clientHeight: 100,
    get textContent() { return ownText + this.children.map(child=>child.textContent).join(''); },
    set textContent(value) { ownText=String(value);for(const child of this.children)child.parent=null;this.children=[]; },
    style: { setProperty() {} },
    classList: { add: (...names) => names.forEach(n => classes.add(n)), remove: (...names) => names.forEach(n => classes.delete(n)), contains: n => classes.has(n), toggle(n, force) { const next = force ?? !classes.has(n); if(next)classes.add(n);else classes.delete(n);return next; } },
    setAttribute(name, value) { this.attributes[name]=value; if(name==='class')String(value).split(/\s+/).forEach(n=>classes.add(n)); if(name.startsWith('data-'))this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value; },
    getAttribute(name) { return this.attributes[name]; },
    addEventListener(name, fn) { listeners.set(name,fn); },
    dispatch(name, event={}) { return listeners.get(name)?.({target:this,preventDefault(){},stopPropagation(){},...event}); },
    append(...items) { for(let item of items.flat(Infinity).map(readUiText).filter(Boolean)){if(typeof item!=='object')item=element('#text',{text:String(item)});item.parent=this;this.children.push(item);} },
    replaceChildren(...items) { ownText='';for(const child of this.children)child.parent=null;this.children=[];this.append(...items); },
    remove() { if(this.parent)this.parent.children=this.parent.children.filter(x=>x!==this);this.parent=null; },
    contains(other) { for(let n=other;n;n=n.parent)if(n===this)return true;return false; },
    matches(selector) { return selector.split(',').some(part=>{part=part.trim();if(part.startsWith('.'))return classes.has(part.slice(1));if(part==='[data-panel-path]')return !!this.dataset.panelPath;return part===tag;}); },
    closest(selector) { for(let n=this;n;n=n.parent)if(n.matches(selector))return n;return null; },
    querySelectorAll(selector) { const out=[];for(const child of this.children){if(child.matches(selector))out.push(child);out.push(...child.querySelectorAll(selector));}return out; },
    querySelector(selector) { if(selector==='span:last-child')return this.querySelectorAll('span').at(-1);return this.querySelectorAll(selector)[0]||null; },
    focus() {}, scrollIntoView() {}, scrollTo(_x,y) { this.scrollTop=y; },
    get firstChild() { return this.children[0]; },
    get isConnected() { return !!this.parent; },
  };
  for(const [key,value] of Object.entries(attrs||{})){if(key==='text')node.textContent=readUiText(value);else if(key==='html')node.innerHTML=value;else if(key.startsWith('on'))node.addEventListener(key.slice(2),value);else node.setAttribute(key,value);}
  node.append(...children);return node;
}
function deferred(){let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};}
function harness(overrides={}) {
  const stops=[],toasts=[],loads=[],events={};let conv=null;
  const nodes={'#threads':element('div'),body:element('div'),root:element('aside'),tabbar:element('div'),picker:element('div'),toggle:element('button'),quote:element('button')};
  const body=element('body');body.append(nodes.root);nodes.root.append(nodes.body);nodes.body.append(nodes.picker);
  const api={fsStat:async()=>({isDir:false}),fsReadFile:async p=>({text:p,size:20}),fsListDir:async()=>[],listFiles:async()=>[],terminalRun:async()=>({ok:true}),terminalStop:async id=>{stops.push(id);return {ok:true};},onMenu(){},onPanelNavigate(){},onTerminal(){},...overrides};
  const h=(tag,attrs,...kids)=>{const n=element(tag,attrs,...kids);if(tag==='webview'){n.loadURL=async url=>{loads.push(url);n.url=url;};n.getURL=()=>n.url||'about:blank';n.getTitle=()=>'';n.canGoBack=n.canGoForward=()=>false;n.getWebContentsId=()=>100+loads.length;}return n;};
  const document={body,activeElement:null,addEventListener:(name,fn)=>events[name]=fn,createTextNode:text=>element('#text',{text})};
  const context={window:{api,addEventListener(){}},document,URL,setTimeout,clearTimeout,requestAnimationFrame:fn=>fn(),ResizeObserver:class{observe(){}}};
  vm.runInNewContext(instrumented,context,{filename:'panel.js'});
  const host={h,cfg:()=>({}),setConfig:async()=>{},activeConv:()=>conv,workspace:()=>conv?.cwd||'/default',closeMenu(){},toast:m=>toasts.push(m),highlightCode:t=>t,fmtSize:String,home:()=>'/home/test',conversationFor:target=>target?.conversation||null,parkConversation:c=>{c.thread.remove();nodes['#threads'].append(c.thread);c.thread.classList.toggle('hidden',c.key!==conv?.key);},activate:key=>{conv=host.findConversation?.(key)||conv;context.window.Panel.switchConversation(conv,conv?.cwd);},stopConversation:async c=>{stops.push(c.key);c.running=false;}};
  context.window.panelTest.setup(host,nodes);
  return {panel:context.window.Panel,internal:context.window.panelTest,nodes,stops,toasts,loads,events,host,switch(c){conv=c;return context.window.Panel.switchConversation(c,c.cwd);},init(config){
    for(const id of ['main','viewport','composer-wrap','drop-overlay','topbar','btn-collapse','btn-expand'])nodes['#'+id]=element('div');
    nodes['.top-actions']=element('div');host.$=selector=>nodes[selector];host.I={};host.cfg=()=>config;
    context.window.Panel.init(host);
  }};
}
const conversation=(key,cwd='/workspace')=>({key,cwd,tools:new Map(),thread:element('div')});

test('C6 same-workspace conversations keep independent files, selection and DOM state',async()=>{
  const f=harness(),a=conversation('a'),b=conversation('b');f.switch(a);
  const first=await f.panel.openFile('/workspace/a.js');first.preview.scrollTop=90;
  f.switch(b);assert.equal(f.internal.currentTabs().length,0);assert.equal(first.el.classList.contains('hidden'),true);
  const second=await f.panel.openFile('/workspace/b.js');assert.notEqual(first,second);
  f.switch(a);assert.equal(f.internal.currentActive(),first);assert.equal(first.preview.scrollTop,90);assert.equal(first.el.parent,f.nodes.body);
  assert.equal(first.el.classList.contains('hidden'),false);assert.equal(second.el.classList.contains('hidden'),true);
});
test('phone preview cannot steal a file or tab chosen during its read',async()=>{
 const f=harness(),a=conversation('a');f.switch(a);const token=f.panel.phoneFileToken(a);const selected=await f.panel.openFile('/workspace/user.js');
 assert.equal(f.panel.openPhoneFile(a,{path:'/workspace/phone.js',text:'phone'},token),false);assert.equal(f.internal.currentActive(),selected);
 const fresh=f.panel.phoneFileToken(a);assert.equal(f.panel.openPhoneFile(a,{path:'/workspace/phone.js',text:'phone'},fresh),true);assert.equal(f.internal.currentActive().path,'/workspace/phone.js');
 const after=f.panel.phoneFileToken(a),tab=f.internal.currentActive();tab.changesButton.dispatch('click');assert.equal(f.panel.openPhoneFile(a,{path:'/workspace/late.js',text:'late'},after),false);
});
test('C6 an old async stat opens only in its originating conversation without stealing focus',async()=>{
  const slow=deferred();const f=harness({fsStat:p=>p.endsWith('a.js')?slow.promise:Promise.resolve({isDir:false})});
  const a=conversation('a','/A'),b=conversation('b','/B');f.switch(a);const pending=f.panel.openFile('a.js');
  f.switch(b);const current=await f.panel.openFile('b.js');slow.resolve({isDir:false});const first=await pending;
  assert.equal(first.path,'/A/a.js');assert.equal(f.internal.currentActive(),current);assert.equal(first.el.classList.contains('hidden'),true);
  f.switch(a);assert.equal(f.internal.currentTabs()[0],first);assert.equal(first.result.text,'/A/a.js');
});
test('C6 late file reads and equal paths remain separate across conversations',async()=>{
  const slow=deferred();let calls=0;const f=harness({fsReadFile:()=>++calls===1?slow.promise:Promise.resolve({text:'B'})});
  const a=conversation('a'),b=conversation('b');f.switch(a);const pending=f.panel.openFile('/workspace/shared.js');await new Promise(r=>setImmediate(r));
  f.switch(b);const second=await f.panel.openFile('/workspace/shared.js');slow.resolve({text:'A'});const first=await pending;
  assert.notEqual(first,second);assert.equal(second.result.text,'B');assert.equal(first.result.text,'A');assert.equal(f.internal.currentActive(),second);
});
test('C6 hidden terminals continue receiving output and are not stopped on switch',async()=>{
  const f=harness(),a=conversation('a','/A'),b=conversation('b','/B');f.switch(a);
  const terminal=f.panel.openTab('terminal');terminal.command.value='fixture-command';await f.internal.runTerminal(terminal);
  f.switch(b);f.internal.terminalEvent({id:terminal.jobId,type:'data',data:'background output'});
  assert.match(terminal.output.textContent,/background output/);assert.equal(terminal.running,true);assert.equal(f.stops.length,0);
  f.switch(a);assert.equal(f.internal.currentActive(),terminal);assert.equal(terminal.cwd,'/A');
});
test('C6 browser nodes stay attached and keep navigation while another conversation is active',()=>{
  const f=harness(),a=conversation('a'),b=conversation('b');f.switch(a);f.panel.openBrowser('https://example.com/a');
  const tab=f.internal.currentActive(),web=tab.web;web.dispatch('dom-ready');f.switch(b);f.switch(a);
  assert.equal(tab.web,web);assert.equal(web.parent,tab.el);assert.equal(tab.el.parent,f.nodes.body);assert.equal(tab.url,'https://example.com/a');
  assert.equal(f.loads.length,1);
});
test('C6 browser cap refuses allocation without destroying existing hidden pages',()=>{
  const f=harness(),existing=[];
  for(let i=0;i<6;i++){f.switch(conversation('c'+i));existing.push(f.panel.openTab('browser'));}
  f.switch(conversation('overflow'));assert.equal(f.panel.openTab('browser'),null);assert.equal(f.internal.currentTabs().length,0);
  assert.match(f.toasts.at(-1),/浏览器|网页/);for(const tab of existing){assert.equal(tab.disposed,undefined);assert.equal(tab.el.parent,f.nodes.body);}
});
test('a rejected guest retries from a blank page and shows proxy errors in the panel', () => {
  const f = harness();
  f.switch(conversation('panel-guard'));
  const target = 'https://example.com/panel';
  const tab = f.panel.openBrowser(target);
  tab.web.dispatch('destroyed');
  assert.equal(tab.error.classList.contains('hidden'), false);
  assert.match(tab.error.textContent, /重新输入地址/);
  f.panel.openBrowser(target);
  assert.equal(tab.web.getAttribute('src'), 'about:blank');
  assert.deepEqual(f.loads, []);
  tab.web.dispatch('dom-ready');
  assert.deepEqual(f.loads, [target]);
  tab.web.dispatch('did-fail-load', {errorCode: -130, isMainFrame: true});
  assert.equal(tab.error.classList.contains('hidden'), false);
  assert.match(tab.error.textContent, /网页加载失败.*-130/);
});
test('C6 deletion requires confirmation for running terminals and then closes only that conversation',async()=>{
  const f=harness(),a=conversation('a'),b=conversation('b');f.switch(a);const terminal=f.panel.openTab('terminal');terminal.command.value='fixture';await f.internal.runTerminal(terminal);
  f.switch(b);const other=await f.panel.openFile('/workspace/b.js');assert.equal(f.panel.canDelete(a),false);
  assert.equal(await f.panel.closeConversation(a),false);assert.equal(f.stops.length,0);assert.equal(terminal.disposed,undefined);
  assert.equal(await f.panel.closeConversation(a,{confirmed:true}),true);assert.deepEqual(f.stops,[terminal.jobId]);assert.equal(terminal.disposed,true);
  assert.equal(f.internal.currentActive(),other);assert.equal(other.disposed,undefined);assert.equal(await f.panel.closeConversation('missing'),true);
});
test('C6 failed terminal stop leaves the conversation and its tabs intact',async()=>{
  const f=harness({terminalStop:async()=>({error:'fixture stop failed'})}),a=conversation('a');f.switch(a);
  const terminal=f.panel.openTab('terminal');terminal.command.value='fixture';await f.internal.runTerminal(terminal);
  await assert.rejects(f.panel.closeConversation(a,{confirmed:true}),/fixture stop failed/);
  assert.equal(terminal.disposed,undefined);assert.equal(f.internal.currentActive(),terminal);assert.equal(f.panel.canDelete(a),false);
});
test('C6 deleting during stat prevents late tab resurrection and leaves a new conversation empty',async()=>{
  const stat=deferred(),f=harness({fsStat:()=>stat.promise}),a=conversation('a');f.switch(a);const pending=f.panel.openFile('/workspace/slow.js');
  assert.equal(await f.panel.closeConversation(a),true);f.switch(a);stat.resolve({isDir:false});await pending;
  assert.equal(f.internal.currentTabs().length,0);assert.equal(f.internal.currentActive(),null);
});
test('C6 a file link retains its source conversation even if another conversation is active',async()=>{
  const f=harness(),a=conversation('a','/A'),b=conversation('b','/B');f.switch(a);f.switch(b);
  const code=element('code',{'data-panel-path':'/A/linked.js'});code.conversation=a;
  await f.internal.followLink({target:code,preventDefault(){},stopPropagation(){}});
  assert.equal(f.internal.currentTabs().length,0);f.switch(a);assert.equal(f.internal.currentTabs()[0].path,'/A/linked.js');
});
test('C6 file trees keep their own directory, search, expanded rows and scroll',async()=>{
  const calls=[],f=harness({fsListDir:async path=>{calls.push(path);return [{name:'folder',isDir:true}];}}),a=conversation('a','/A'),b=conversation('b','/B');
  f.switch(a);const treeA=f.panel.openTab('files');await new Promise(r=>setImmediate(r));
  const row=treeA.tree.children[0];await row.dispatch('click');treeA.tree.scrollTop=120;treeA.search.value='draft search';
  f.switch(b);const treeB=f.panel.openTab('files');await new Promise(r=>setImmediate(r));
  assert.equal(treeB.cwd,'/B');assert.equal(treeB.search.value,'');f.switch(a);
  assert.equal(treeA.cwd,'/A');assert.equal(treeA.tree.children[0],row);assert.equal(row.getAttribute('aria-expanded'),'true');
  assert.equal(treeA.search.value,'draft search');assert.equal(treeA.tree.scrollTop,120);assert.deepEqual(calls,['/A','/A/folder','/B']);
});
test('C6 review selection and file changes always use the owning conversation',async()=>{
  const f=harness(),a=conversation('a'),b=conversation('b'),turnA={},turnB={};
  const card=(name,turn)=>({name:'Write',input:{file_path:'/workspace/'+name,content:name},state:'done',turn});
  a.tools.set('a',card('a.js',turnA));a.tools.set('b',card('b.js',turnA));b.tools.set('other',card('other.js',turnB));
  f.switch(a);const file=await f.panel.openFile('/workspace/a.js');const review=f.panel.openTab('review');
  review.turn=turnA;review.selectedPath='/workspace/b.js';f.internal.renderReview(review);review.el.querySelector('.panel-review-detail').scrollTop=70;
  f.switch(b);const other=f.panel.openTab('review');assert.equal(other.selectedPath,'/workspace/other.js');
  f.internal.renderReview(review);assert.equal(review.turn,turnA);assert.equal(review.selectedPath,'/workspace/b.js');assert.equal(file.change.path,'/workspace/a.js');
  f.switch(a);assert.equal(f.internal.currentActive(),review);assert.equal(review.el.querySelector('.panel-review-detail').scrollTop,70);
});
test('C6 deletion waits for stop, blocks new work, and does not clear a later selected conversation',async()=>{
  const stop=deferred(),f=harness({terminalStop:()=>stop.promise}),a=conversation('a'),b=conversation('b');
  f.switch(a);const terminal=f.panel.openTab('terminal');terminal.command.value='fixture';await f.internal.runTerminal(terminal);
  const closing=f.panel.closeConversation(a,{confirmed:true});assert.equal(terminal.disposed,undefined);assert.equal(f.panel.openTab('browser'),null);
  f.switch(b);const other=await f.panel.openFile('/workspace/b.js');stop.resolve({ok:true});assert.equal(await closing,true);
  assert.equal(f.internal.currentActive(),other);assert.equal(terminal.disposed,true);
});
test('C6 a terminal that exits while stop is being acknowledged can still be deleted',async()=>{
  const stop=deferred(),f=harness({terminalStop:()=>stop.promise}),a=conversation('a');f.switch(a);
  const terminal=f.panel.openTab('terminal');terminal.command.value='fixture';await f.internal.runTerminal(terminal);
  const closing=f.panel.closeConversation(a,{confirmed:true});f.internal.terminalEvent({id:terminal.jobId,type:'exit',code:0,cwd:'/workspace/child'});
  stop.resolve({error:'此终端没有运行中的命令'});assert.equal(await closing,true);assert.equal(f.internal.currentTabs().length,0);
});
test('C6 a late preview and terminal start cannot resurrect deleted conversation tabs',async()=>{
  const read=deferred(),run=deferred(),f=harness({fsReadFile:()=>read.promise,terminalRun:()=>run.promise}),a=conversation('a');f.switch(a);
  const preview=f.panel.openFile('/workspace/slow.js');await new Promise(r=>setImmediate(r));const file=f.internal.currentActive();
  const terminal=f.panel.openTab('terminal');terminal.command.value='fixture';const start=f.internal.runTerminal(terminal);
  assert.equal(await f.panel.closeConversation(a,{confirmed:true}),true);read.resolve({text:'late'});run.resolve({ok:true});await Promise.all([preview,start]);
  assert.equal(file.result,null);assert.equal(file.disposed,true);assert.equal(terminal.disposed,true);assert.equal(f.internal.currentTabs().length,0);
});
test('C6 explicitly closing a browser frees capacity without affecting other conversations',()=>{
  const f=harness(),tabs=[];for(let i=0;i<6;i++){f.switch(conversation('c'+i));tabs.push(f.panel.openTab('browser'));}
  f.internal.closeTab(tabs[0]);f.switch(conversation('new'));assert.ok(f.panel.openBrowser('https://example.com/new'));
  for(const tab of tabs.slice(1))assert.equal(tab.disposed,undefined);
});
test('C6 restoring a panel preference before the first conversation does not create an unreachable browser',()=>{
  const f=harness();f.init({panelTab:'browser',panelOpen:true});
  assert.equal(f.internal.currentTabs().length,0);
  for(let i=0;i<6;i++){f.switch(conversation('c'+i));assert.ok(f.panel.openTab('browser'));}
});
test('C6 switching by key keeps the matching active conversation available to review',()=>{
  const f=harness(),a=conversation('a');f.switch(a);
  a.tools.set('write',{name:'Write',input:{file_path:'/workspace/a.js',content:'a'},state:'done'});
  // Drop the empty owner, then enter through the public key + cwd overload.
  return f.panel.closeConversation(a).then(()=>{
    f.panel.switchConversation('a','/workspace');const tab=f.panel.openTab('review');
    assert.equal(tab.selectedPath,'/workspace/a.js');assert.equal(f.panel.canDelete('a'),true);
  });
});

test('17.1 delegation tab reuses the live conversation DOM, preserves parent selection and survives switches',()=>{
 const f=harness(),parent=conversation('parent'),other=conversation('other'),child=conversation('child');child.title='🤖 派活 · glm';child.running=true;f.switch(parent);assert.equal(typeof f.panel.openDelegation,'function');const tab=f.panel.openDelegation(parent,child);assert.equal(tab.type,'delegation');assert.equal(child.thread.parent,tab.stream);assert.equal(f.internal.currentActive(),tab);child.thread.append(element('p',{text:'正在修改 hello.txt'}));assert.match(tab.el.textContent,/正在修改 hello.txt/);f.switch(other);assert.equal(tab.el.classList.contains('hidden'),true);f.switch(parent);assert.equal(f.internal.currentActive(),tab);assert.equal(child.thread.parent,tab.stream);f.internal.closeTab(tab);assert.equal(child.thread.parent,f.nodes['#threads']);assert.equal(child.running,true);
});
test('17.1 delegation controls stop the correct conversation and move the same DOM to main then back',async()=>{
 const f=harness(),parent=conversation('parent'),child=conversation('child');child.title='🤖 派活 · glm';child.running=true;f.host.findConversation=key=>key===child.key?child:parent;f.switch(parent);const tab=f.panel.openDelegation(parent,child);const controls=tab.el.querySelectorAll('button'),stop=controls.find(n=>n.textContent==='停止'),open=controls.find(n=>n.textContent==='在主区域打开');assert.ok(stop&&open);await stop.dispatch('click');assert.deepEqual(f.stops,['child']);await open.dispatch('click');assert.equal(child.thread.parent,f.nodes['#threads']);f.switch(parent);assert.equal(child.thread.parent,tab.stream);
});
test('17.1 delegation review uses child changes, and deleting child closes its linked tab only',async()=>{
 const f=harness(),parent=conversation('parent'),child=conversation('child'),other=conversation('other');child.title='🤖 派活 · glm';child.tools.set('write',{name:'Write',state:'done',input:{file_path:'/workspace/hello.txt',content:'hello'},turn:null});f.switch(parent);const tab=f.panel.openDelegation(parent,child);await tab.el.querySelectorAll('button').find(n=>n.textContent==='看改动').dispatch('click');const review=f.internal.currentActive();assert.equal(review.type,'review');assert.match(review.el.textContent,/hello.txt/);assert.equal(review.sourceConversation,child);await f.panel.closeConversation(child,{confirmed:true});assert.equal(tab.disposed,true);assert.equal(f.internal.currentTabs().some(t=>t===tab),false);f.switch(other);assert.equal(f.internal.currentTabs().length,0);
});
test('17.1 command-created files use local disk diff in the same review without leaking into parent changes',()=>{const f=harness(),parent=conversation('parent'),child=conversation('child');child.delegationDiffs=[{path:'hello.txt',before:'',after:'hello from command'}];f.switch(parent);const tab=f.panel.openDelegation(parent,child);tab.el.querySelectorAll('button').find(n=>n.textContent==='看改动').dispatch('click');assert.match(f.internal.currentActive().el.textContent,/hello.txt/);assert.match(f.internal.currentActive().el.textContent,/hello from command/);assert.equal(f.panel.getChanges(parent).length,0);});
test('17.1 optional archiving closes only the completed delegation tab and keeps conversation content',()=>{const f=harness(),parent=conversation('parent'),child=conversation('child');f.switch(parent);const tab=f.panel.openDelegation(parent,child);child.archived=true;child.thread.append(element('p',{text:'retained result'}));f.panel.delegationFinished(child);assert.equal(tab.disposed,true);assert.equal(child.thread.parent,f.nodes['#threads']);assert.match(child.thread.textContent,/retained result/);});
