'use strict';
// 13A 覆盖检查回归（独立可复现，不依赖 worktree 未提交文件）：
//   - fixture 在缓存盘临时目录（CD_TEST_TMP 或默认
//     /Volumes/缓存盘/Claude/tmp/voice13a-coverage-tests），node_modules 用
//     symlink 指回仓库让 acorn 正常解析；结束只删自己 mkdtemp 的精确路径。
//   - 不依赖 DRAFT-check-app-actions.cjs（最终仓库没有该文件，集成必 ENOENT）。
//     旧草稿假绿仅作为历史结论记录在注释里，不再作为测试依赖执行：
//     冻结基线草稿清单后，旧草稿对以下变异全部假绿（exit 0）：
//     routes 对象新键 / 新模块内 ipcMain.handle / 无 id 菜单项 / index 无 id
//     按钮 / app.js 无 data-action h 按钮 / createElement('button')+onclick /
//     未知动态注册构造 / 插入与已登记按钮完全相同的新节点。
//   - 基线相对断言：清单补齐后基线必须 exit 0（绿色），变异 CLI 非零，恢复绿色；
//     开发期清单含占位缺口时基线为 exit 1 且失败必须全部来自占位说辞——
//     不许出现未登记/漂移，也绝不把占位缺口减少当作全覆盖。
const test=require('node:test');
const assert=require('node:assert');
const fs=require('node:fs'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const root=path.resolve(__dirname,'..');
const FIXTURE_ROOT=process.env.CD_TEST_TMP || require('node:os').tmpdir();

function makeFixture(){
  fs.mkdirSync(FIXTURE_ROOT,{recursive:true});
  const fx=fs.mkdtempSync(path.join(FIXTURE_ROOT,'fixture-'));
  fs.cpSync(path.join(root,'src'),path.join(fx,'src'),{recursive:true});
  fs.mkdirSync(path.join(fx,'scripts'));
  for(const f of ['check-app-actions.cjs','app-action-coverage.json']){
    fs.copyFileSync(path.join(root,'scripts',f),path.join(fx,'scripts',f));
  }
  // acorn 解析：fixture/node_modules → 仓库 node_modules（symlink，不复制）
  fs.symlinkSync(path.join(root,'node_modules'),path.join(fx,'node_modules'),'dir');
  return fx;
}
// 只删自己 mkdtemp 返回的精确路径（symlink 一并摘除，不跟随目标）。
function cleanup(fx){
  assert.ok(fx&&fx.startsWith(FIXTURE_ROOT+path.sep),'cleanup 只允许删除 fixture 目录');
  fs.rmSync(fx,{recursive:true,force:true});
}
function runNew(fx){
  return spawnSync(process.execPath,[path.join(fx,'scripts','check-app-actions.cjs')],{encoding:'utf8',timeout:120000});
}
function problemCount(res){
  // 采集失败（exit 2）= 无法静态解析/清单结构无效，视作最严重问题。
  if(/采集失败|重复 JSON 键/.test(res.stderr||''))return Number.MAX_SAFE_INTEGER;
  const m=/覆盖检查未通过（(\d+) 项）/.exec(res.stderr||'');
  assert.ok(m,'失败输出应带问题计数：'+(res.stderr||res.stdout));
  return Number(m[1]);
}
function captureBaseline(fx){
  const res=runNew(fx);
  const baseline={status:res.status,count:res.status===0?0:problemCount(res),stderr:res.stderr||''};
  if(baseline.status===1){
    // 开发期：失败必须全部来自占位缺口（不许未登记/漂移/采集失败混入）
    const placeholders=(baseline.stderr.match(/占位说辞/g)||[]).length;
    assert.strictEqual(baseline.count,placeholders,
      '基线失败必须全部是占位说辞缺口，不得混入未登记/漂移：\n'+baseline.stderr);
  }else{
    assert.strictEqual(baseline.status,0,'基线必须是绿色（清单补齐后 exit 0）');
  }
  return baseline;
}
function assertSameAsBaseline(res,baseline){
  assert.strictEqual(res.status,baseline.status,'还原后退出码必须回到基线');
  if(baseline.status!==0)assert.strictEqual(problemCount(res),baseline.count,'还原后问题数必须回到基线');
}
function patch(fx,rel,from,to){
  const full=path.join(fx,rel);
  const source=fs.readFileSync(full,'utf8');
  assert.ok(source.includes(from),'fixture 文件缺少预期锚点：'+rel);
  fs.writeFileSync(full,source.replace(from,to));
}
function append(fx,rel,text){
  const full=path.join(fx,rel);
  fs.writeFileSync(full,fs.readFileSync(full,'utf8')+'\n'+text+'\n');
}
// 源码变异：{name, marker(新入口在输出中的标记), apply(fx)}
const MUTATIONS=[
  {name:'1-main-新增handle',marker:'mutation:extra-channel',apply:fx=>{
    append(fx,'src/main.js',"handle('mutation:extra-channel', () => ({}));");
  }},
  {name:'2-routes对象新键',marker:'voice-audio:mutant',apply:fx=>{
    patch(fx,'src/voice/audio-ipc.js','  const routes={','  const routes={\n    mutant:owner=>({mutant:true}),');
  }},
  {name:'3-新模块内ipcMain.handle',marker:'mutation:from-new-module',apply:fx=>{
    fs.writeFileSync(path.join(fx,'src','voice','mutant-extra-ipc.js'),
      "'use strict';\nconst {ipcMain}=require('electron');\nipcMain.handle('mutation:from-new-module',()=>({}));\nmodule.exports={};\n");
    patch(fx,'src/main.js',"const {createWakeDesktop}=require('./voice/wake-main');",
      "const {createWakeDesktop}=require('./voice/wake-main');\nrequire('./voice/mutant-extra-ipc');");
  }},
  {name:'4-新增无id菜单项',marker:'变异菜单项',apply:fx=>{
    patch(fx,'src/main.js',"        { role: 'about', label: '关于 小螃蟹' },",
      "        { role: 'about', label: '关于 小螃蟹' },\n        { label: '变异菜单项', click: () => {} },");
  }},
  {name:'5-index新增无id按钮',marker:'html:src/renderer/index.html#anon#',apply:fx=>{
    patch(fx,'src/renderer/index.html','<button class="new-chat" id="btn-new">',
      '<button class="new-chat" id="btn-new">\n  <button>变异按钮</button>');
  }},
  {name:'6-app新增无data-action的h按钮',marker:null,apply:fx=>{
    append(fx,'src/renderer/app.js',"h('button', { class: 'mutant-no-action', onclick: () => {} });");
  }},
  {name:'7-createElement按钮加onclick',marker:null,apply:fx=>{
    append(fx,'src/renderer/app.js',"const mutantBtn = document.createElement('button');\nmutantBtn.onclick = () => {};");
  }},
  {name:'8-未知动态register构造',marker:'无法静态解析',apply:fx=>{
    append(fx,'src/main.js',"const mutantDyn = JSON.parse('{}');\nfor (const k of Object.keys(mutantDyn)) handle('mutation:' + k, () => ({}));");
  }},
  // 与已登记按钮完全相同的源码片段：新 AST 节点必须作为新入口被检测
  //（start/end 单节点去重；不同节点同源码按出现序分别登记）。
  {name:'10-插入与已登记按钮完全相同的节点',marker:'#3042f824@2',apply:fx=>{
    append(fx,'src/renderer/app.js',"h('button', { class: 'btn', text: ()=>(tr(\"重新加载\")), onclick: () => location.reload() });");
  }},
  {name:'11-index末尾重复已有id按钮',marker:'html:src/renderer/index.html#btn-new@2',apply:fx=>{
    append(fx,'src/renderer/index.html','<button id="btn-new">新入口</button>');
  }},
  {name:'12-ipcMain.handle绑定别名',marker:'mutation:bound',apply:fx=>{
    append(fx,'src/main.js',"const {ipcMain:lateIpc}=require('electron');const lateHandle=lateIpc.handle.bind(lateIpc);lateHandle('mutation:bound',()=>true);");
  }},
  {name:'13-重复已有menu-id注册点',marker:'menu:menu:new@2',apply:fx=>{
    patch(fx,'src/main.js',
      "        { id: 'menu:new', label: '新对话', accelerator: 'CmdOrCtrl+N', click: send('menu:new') },",
      "        { id: 'menu:new', label: '新对话', accelerator: 'CmdOrCtrl+N', click: send('menu:new') },\n        { id: 'menu:new', label: '重复菜单入口', click: () => {} },");
  }},
  {name:'14-重复已有IPC通道注册点',marker:'ipc:voice-error:report@2',apply:fx=>{
    append(fx,'src/main.js',"ipcMain.handle('voice-error:report',()=>({}));");
  }},
  // 18.2：包装器按钮的处理函数传变量（button('确定交接',confirmCommand) 这类）
  // 必须被采集为入口——变异加一个同样的调用，清单未登记就必须失败。
  {name:'15-包装器按钮传变量处理函数',marker:null,apply:fx=>{
    // 插进 create() 内部：button 是 IIFE 内的包装函数，外部解析不到。
    patch(fx,'src/renderer/voice-panel.js',"commandConfirm=button(()=>(tr(\"确定交接\")),confirmCommand,{kind:'accent'});",
      "commandConfirm=button(()=>(tr(\"确定交接\")),confirmCommand,{kind:'accent'});const mutationHandler=()=>{};button('变异确认按钮',mutationHandler);");
  }},
];
function manifestEdit(fn){
  return fx=>{
    const full=path.join(fx,'scripts','app-action-coverage.json');
    const manifest=JSON.parse(fs.readFileSync(full,'utf8'));
    fn(manifest);
    fs.writeFileSync(full,JSON.stringify(manifest,null,'  '));
  };
}
const MANIFEST_MUTATIONS=[
  {name:'9a-空禁止理由',marker:'禁止原因不精确',apply:manifestEdit(m=>{
    const key=Object.keys(m.denied)[0];m.denied[key]='';
  })},
  {name:'9b-未知action',marker:'不存在的动作',apply:manifestEdit(m=>{
    const key=Object.keys(m.map)[0];m.map[key]='conversation.does-not-exist';
  })},
  {name:'9c-同一入口重复登记',marker:'同时出现',apply:manifestEdit(m=>{
    const key=Object.keys(m.map)[0];m.denied[key]='同一入口同时出现在映射与禁止清单的变异条目';
  })},
  {name:'9d-过期锚（删除一个已登记入口）',marker:'未登记的入口',apply:manifestEdit(m=>{
    delete m.map[Object.keys(m.map)[0]];
  })},
  {name:'9e-占位说辞（不支持/待补/已上报）必须拒绝',marker:'占位说辞',apply:manifestEdit(m=>{
    const key=Object.keys(m.denied)[0];m.denied[key]='该功能暂不支持，已上报待补';
  })},
  // 重复 JSON 键：JSON.parse 会静默吞掉重复登记，checker 必须在原文扫描层拒绝
  {name:'9f-清单重复JSON键',marker:'重复 JSON 键',apply:fx=>{
    const full=path.join(fx,'scripts','app-action-coverage.json');
    const manifest=JSON.parse(fs.readFileSync(full,'utf8'));
    const key=Object.keys(manifest.map)[0];
    const raw=fs.readFileSync(full,'utf8');
    assert.ok(raw.includes('"map": {'),'清单应含 map 对象');
    fs.writeFileSync(full,raw.replace('"map": {','"map": {\n    "'+key+'": "conversation.new",'));
  }},
  {name:'23-翻译文案不豁免按钮激活入口',marker:'未登记的入口',apply:fx=>{
    append(fx,'src/renderer/app.js',"h('button',{text:()=>tr('设置'),onclick:()=>window.api.newWindow()});");
  }},
  {name:'24-翻译文案不豁免包装器回调',marker:'未登记的入口',apply:fx=>{
    append(fx,'src/renderer/app.js',"function mutationLabelButton(label,activate){return h('button',{onclick:activate},label);} mutationLabelButton(()=>tr('设置'),()=>window.api.newWindow());");
  }},
];

test('基线（真实仓库）：清单补齐后绿色 exit 0；开发期必须只报占位缺口',()=>{
  const res=spawnSync(process.execPath,[path.join(root,'scripts','check-app-actions.cjs')],{encoding:'utf8',timeout:120000});
  if(res.status===0){
    assert.ok(!res.stderr,'绿色基线不应有任何问题输出：'+res.stderr);
    return;
  }
  assert.strictEqual(res.status,1,'基线只允许绿色或占位红灯，不允许其它失败');
  const placeholders=(res.stderr.match(/占位说辞/g)||[]).length;
  assert.strictEqual(problemCount(res),placeholders,'失败必须全部来自占位缺口：\n'+res.stderr);
});

test('fixture 基线与真实仓库一致；node_modules symlink 使 acorn 可解析',()=>{
  const fx=makeFixture();
  try{
    const res=runNew(fx);
    if(res.status===0){assert.ok(!res.stderr);}
    else{
      assert.strictEqual(res.status,1);
      const placeholders=(res.stderr.match(/占位说辞/g)||[]).length;
      assert.strictEqual(problemCount(res),placeholders);
    }
    assert.ok(fs.existsSync(path.join(fx,'node_modules','acorn','package.json')),'symlink 应解析到仓库 acorn');
  }finally{cleanup(fx);}
});

for(const mutation of MUTATIONS){
  test('源码变异 '+mutation.name+'：CLI 非零且出现新入口标记，还原后回到基线',()=>{
    const fx=makeFixture();
    try{
      const baseline=captureBaseline(fx);
      mutation.apply(fx);
      const res=runNew(fx);
      assert.notStrictEqual(res.status,0,'变异后真实 CLI 必须非零：'+(res.stderr||res.stdout));
      assert.ok(problemCount(res)>baseline.count,'问题数必须比基线增加：'+res.stderr);
      if(mutation.marker)assert.ok((res.stderr+res.stdout).includes(mutation.marker),'输出应包含新入口标记 '+mutation.marker+'：'+res.stderr);
      const fx2=makeFixture();
      try{assertSameAsBaseline(runNew(fx2),baseline);}finally{cleanup(fx2);}
    }finally{cleanup(fx);}
  });
}

for(const mutation of MANIFEST_MUTATIONS){
  test('清单变异 '+mutation.name+'：真实 CLI 非零并报对应问题，还原后回到基线',()=>{
    const fx=makeFixture();
    try{
      const baseline=captureBaseline(fx);
      mutation.apply(fx);
      const res=runNew(fx);
      assert.notStrictEqual(res.status,0,'清单变异必须失败');
      assert.ok((res.stderr||'').includes(mutation.marker),'应报出「'+mutation.marker+'」：'+res.stderr);
      const fx2=makeFixture();
      try{assertSameAsBaseline(runNew(fx2),baseline);}finally{cleanup(fx2);}
    }finally{cleanup(fx);}
  });
}
