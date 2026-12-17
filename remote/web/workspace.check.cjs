/* 第四轮专项回归，由 check.cjs 的真实 Chromium 隔离环境调用。 */
module.exports = async function({boot, sleep, until, pass, assert}) {
  const CHUNK = 512 * 1024;
  const choose = (f, files) => { const dt = new f.w.DataTransfer(); files.forEach(file => dt.items.add(file)); f.$('#file-input').files = dt.files; f.$('#file-input').dispatchEvent(new f.w.Event('change')); };
  const uploads = f => f.sent.filter(p => p.t === 'upload');
  const ack = (f, p, extra = {}) => f.receive({t:'upload_ack', reqId:p.reqId, id:p.id, seq:p.seq, ok:true, received:Math.min(p.size,(p.seq+1)*CHUNK), ...(p.last ? {done:true,path:'/Users/桃桃/Downloads/手机上传/2026-10-26/'+p.name} : {}), ...extra});
  const fileReply = (f,p,extra) => f.receive({t:'file', reqId:p.reqId, path:p.path, size:1280, ...extra});
  const reply = (f,id,content) => f.event({type:'assistant',message:{id,content}});
  const result = (f,toolId,error=false) => f.event({type:'user',message:{content:[{type:'tool_result',tool_use_id:toolId,is_error:error,content:error?'失败':'完成'}]}});
  const end = (f,id) => f.event({type:'result',uuid:id,duration_ms:1000,num_turns:1,usage:{output_tokens:10}});
  let f = await boot();
  f.$('#attach').click(); assert.equal(f.$('#attach-menu').hidden,false);
  assert.match(f.$('#attach-menu').textContent,/照片\/截图/); assert.match(f.$('#attach-menu').textContent,/500 MB/);
  f.key('Escape',{},f.$('#choose-photos')); assert.equal(f.$('#attach-menu').hidden,true);
  const bytes = new Uint8Array(CHUNK*2+31); for(let i=0;i<bytes.length;i++) bytes[i]=i%251;
  choose(f,[new f.w.File([bytes],'截图归档.zip',{type:'application/zip'})]);
  await until(()=>uploads(f).length===1,'第一块');
  let p = uploads(f)[0]; assert.match(p.id,/^[a-zA-Z0-9]{16}$/); assert.equal(p.seq,0); assert.equal(p.last,false);
  assert.equal(Buffer.from(p.data,'base64').length,CHUNK); assert.equal(f.$('#send').disabled,true);
  f.submit(); assert.equal(f.sent.filter(p=>p.t==='send').length,0);
  await sleep(80); assert.equal(uploads(f).length,1);
  ack(f,p,{id:'abcdefghijklmnop'}); ack(f,p,{seq:1}); f.ack(p); await sleep(20); assert.equal(uploads(f).length,1);
  ack(f,p); await until(()=>uploads(f).length===2,'第二块');
  assert.equal(f.$('.upload-progress').getAttribute('aria-valuenow'),'49');
  ack(f,p); await sleep(10); assert.equal(uploads(f).length,2);
  p=uploads(f)[1]; assert.equal(p.seq,1); ack(f,p); await until(()=>uploads(f).length===3,'最后一块');
  p=uploads(f)[2]; assert.equal(p.seq,2); assert.equal(p.last,true); ack(f,p);
  assert.deepEqual(Buffer.concat(uploads(f).map(x=>Buffer.from(x.data,'base64'))),Buffer.from(bytes));
  assert.equal(f.$('.upload-progress').getAttribute('aria-valuenow'),'100'); assert.ok(f.$('.upload-check')); assert.equal(f.$('#send').disabled,false);
  f.submit(); await sleep(30);
  const send=f.sent.find(p=>p.t==='send'); assert.deepEqual(send.files,['/Users/桃桃/Downloads/手机上传/2026-10-26/截图归档.zip']); assert.equal(send.images,undefined);
  assert.equal(f.w.document.querySelectorAll('.msg-user').length,2); assert.match(f.$('.user-file').textContent,/截图归档.zip/); assert.match(f.$('.user-file').textContent,/1.0 MB/);
  pass('上传菜单、16 位编号、512KB 原始分块、严格等 ack/忽略乱序重复回执、完整字节还原、进度/禁发及 send.files');
  f.sockets.at(-1).close(); f.deferOpen=true; f.sockets.at(-1).connect();
  // 单独验证 history 合并，不依赖自动重连的退避计时。
  await sleep(550); const opening=f.sent.filter(p=>p.t==='open').at(-1);
  f.openReply(opening,[{type:'user',uuid:'own-'+send.reqId,message:{content:'附件：\n- '+send.files[0]}}]);
  assert.ok(f.$('.user-file')); assert.match(f.$('.user-file').textContent,/1.0 MB/);
  pass('上传消息的文件名广播对账与重连历史保留本机附件大小'); f.close();

  f=await boot(); choose(f,[new f.w.File([new Uint8Array(CHUNK+1)],'失败.pdf')]); await until(()=>uploads(f).length===1,'失败首块');
  const stale=uploads(f)[0]; ack(f,stale,{ok:false,error:'电脑磁盘空间不足'});
  assert.ok(f.$('.file-attachment.failed')); assert.match(f.$('.upload-error').textContent,/磁盘空间不足/);
  f.$('.upload-retry').click(); await until(()=>uploads(f).length===2,'重试首块');
  p=uploads(f).at(-1); assert.notEqual(p.id,stale.id); assert.equal(p.seq,0); ack(f,stale); assert.equal(f.$('.upload-progress').getAttribute('aria-valuenow'),'0');
  f.$('.file-attachment .icon-btn').click(); const cancel=f.sent.at(-1); assert.equal(cancel.t,'upload_cancel'); assert.equal(cancel.id,p.id); ack(f,p); await sleep(30); assert.equal(uploads(f).length,2); assert.equal(f.$('.file-attachment'),null);
  choose(f,[new f.w.File(['x'],'断线.txt')]); await until(()=>uploads(f).length===3,'断线首块');
  f.receive({t:'agent',online:false}); assert.match(f.$('.upload-error').textContent,/离线/); assert.ok(f.$('.upload-retry')); assert.equal(f.$('#send').disabled,true);
  pass('失败错误/重试换编号从零上传、取消发送 upload_cancel、迟到回执隔离、电脑断线标记失败'); f.close();

  f=await boot(); choose(f,[new f.w.File([],'空文件.txt')]); await until(()=>uploads(f).length===1,'空文件');
  p=uploads(f)[0]; assert.equal(p.last,true); assert.equal(p.data,''); ack(f,p); assert.equal(f.$('.upload-progress').getAttribute('aria-valuenow'),'100');
  f.$('.file-attachment .icon-btn').click();
  const tooLarge=new f.w.File(['x'],'超过限制.zip'); Object.defineProperty(tooLarge,'size',{value:500*1024*1024+1}); choose(f,[tooLarge]);
  assert.match(f.$('#toast').textContent,/超过 500 MB/); assert.equal(f.$('.file-attachment'),null);
  const boundary=new f.w.File(['x'],'500MB.zip'); Object.defineProperty(boundary,'size',{value:500*1024*1024}); choose(f,[boundary]);
  assert.equal(f.w.document.querySelectorAll('.file-attachment').length,1); f.$('.file-attachment .icon-btn').click();
  choose(f,Array.from({length:11},(_,i)=>new f.w.File(['x'],i+'.txt')));
  assert.equal(f.w.document.querySelectorAll('.file-attachment').length,10); assert.match(f.$('#toast').textContent,/最多添加 10/);
  pass('零字节文件、500MB 大小边界和 10 文件上限（未分配整份 500MB 文件）'); f.close();

  f=await boot(); const transfer=new f.w.DataTransfer(); transfer.items.add(new f.w.File(['文档'],'粘贴.md',{type:'text/markdown'}));
  const paste=new f.w.Event('paste',{bubbles:true,cancelable:true}); Object.defineProperty(paste,'clipboardData',{value:transfer}); f.$('#message').dispatchEvent(paste);
  await until(()=>uploads(f).length===1,'粘贴非图片'); assert.equal(uploads(f)[0].name,'粘贴.md'); ack(f,uploads(f)[0]);
  const drop=new f.w.Event('drop',{bubbles:true,cancelable:true}); Object.defineProperty(drop,'dataTransfer',{value:transfer}); f.w.dispatchEvent(drop);
  await until(()=>uploads(f).length===2,'拖拽非图片'); ack(f,uploads(f)[1]);
  f.deferSend=true; f.input('带着文档'); f.submit(); const failedSend=f.sent.filter(p=>p.t==='send').at(-1); f.ack(failedSend,{ok:false,error:'拒绝发送'});
  f.$('.delivery button').click(); assert.equal(f.$('#message').value,'带着文档'); assert.equal(f.w.document.querySelectorAll('.file-attachment.done').length,1);
  pass('非图片粘贴/拖拽上传、发送失败恢复文件和文字且路径去重'); f.close();

  f=await boot();
  f.state({commands:[{name:'compact',desc:'压缩上下文'},{name:'review',desc:'审查改动'},{name:'坏 命令',desc:'忽略'}]});
  const previousRequests=f.sent.length; f.input('/'); await sleep(180); assert.equal(f.sent.length,previousRequests); assert.equal(f.w.document.querySelectorAll('#mention-popup [role=option]').length,2);
  f.key('ArrowDown'); f.key('Tab'); assert.equal(f.$('#message').value,'/review ');
  f.input('/压缩'); f.key('Enter'); assert.equal(f.$('#message').value,'/compact ');
  f.input('前面 /'); assert.equal(f.$('#mention-popup').hidden,true);
  f.input('/'); f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionstart')); assert.equal(f.$('#mention-popup').hidden,true);
  f.$('#message').dispatchEvent(new f.w.CompositionEvent('compositionend')); f.key('Escape'); assert.equal(f.$('#mention-popup').hidden,true);
  pass('state.commands 菜单过滤/中文描述、仅开头触发、键盘插入、无 files 请求、IME 与 Esc'); f.close();

  f=await boot(); reply(f,'todo-round',[{type:'tool_use',id:'todo-1',name:'TodoWrite',input:{todos:[{content:'已完成',status:'completed'},{content:'下一步',activeForm:'正在预览',status:'in_progress'}]}}]);
  assert.match(f.$('#todo-dock summary').textContent,/待办 1\/2/); f.$('#todo-dock').open=true;
  reply(f,'todo-new',[{type:'tool_use',id:'todo-2',name:'TodoWrite',input:{todos:[{content:'最新清单',status:'pending'}]}}]); assert.equal(f.$('#todo-dock').open,true); assert.match(f.$('#todo-dock summary').textContent,/0\/1/); assert.match(f.$('#todo-dock .todos').textContent,/最新清单/);
  const today=new Date(); today.setHours(12,0,0,0); const yesterday=new Date(today); yesterday.setDate(today.getDate()-1);
  f.sessions=[{id:'today',title:'今天的上传',mtime:today.getTime()},{id:'yesterday',title:'昨天的预览',mtime:yesterday.toISOString()},{id:'older',title:'旧上传记录',mtime:1}]; f.state();
  assert.deepEqual([...f.w.document.querySelectorAll('.session-group')].map(e=>e.textContent),['今天','昨天','更早']);
  f.$('#session-search').value='上传'; f.$('#session-search').dispatchEvent(new f.w.Event('input'));
  assert.equal(f.w.document.querySelectorAll('#sessions .conv-item').length,2); assert.equal(f.w.document.querySelectorAll('#conversations .conv-item').length,0);
  pass('最近 TodoWrite 折叠进度和更新保持展开、侧栏双列表搜索、今天/昨天/更早分组'); f.close();

  f=await boot(); f.convs[0].cwd='/project'; f.state({workspace:'/workspace'});
  reply(f,'edits',[{type:'tool_use',id:'edit-1',name:'Edit',input:{file_path:'src/a.js',old_string:'const x = 1;',new_string:'const x = 2;\nrun();'}},{type:'tool_use',id:'edit-2',name:'MultiEdit',input:{file_path:'src/a.js',edits:[{old_string:'run();',new_string:'await run();'}]}},{type:'tool_use',id:'write-1',name:'Write',input:{file_path:'README.md',content:'# 标题\n说明'}},{type:'tool_use',id:'failed-edit',name:'Edit',input:{file_path:'bad.js',old_string:'old',new_string:'new'}}]);
  for(const id of ['edit-1','edit-2','write-1']) result(f,id); result(f,'failed-edit',true); end(f,'turn1');
  assert.equal(f.w.document.querySelectorAll('.turn-changes').length,1); assert.match(f.$('.turn-changes').textContent,/2 个文件已更改/); assert.match(f.$('.turn-changes').textContent,/\+5/);
  f.$('.turn-changes').click(); assert.equal(f.$('#preview-title').textContent,'审查'); assert.equal(f.w.document.querySelectorAll('.review-file').length,2);
  assert.equal(f.w.document.querySelectorAll('.diff-line.del').length,2); assert.equal(f.w.document.querySelectorAll('.diff-line.add').length,3); assert.match(f.$('#preview-body').textContent,/await run/);
  f.w.document.querySelectorAll('.review-file')[1].click(); assert.equal(f.w.document.querySelectorAll('.diff-line.add').length,2); f.$('#preview-close').click();
  f.receive({t:'user',convKey:'a',text:'第二轮',uuid:'second'}); reply(f,'second-ai',[{type:'tool_use',id:'edit-3',name:'Edit',input:{file_path:'second.js',old_string:'1',new_string:'2'}}]); result(f,'edit-3'); end(f,'turn2');
  assert.equal(f.w.document.querySelectorAll('.turn-changes').length,2); assert.match(f.w.document.querySelectorAll('.turn-changes')[1].textContent,/1 个文件已更改/);
  f.w.document.querySelectorAll('.turn-changes')[0].click(); assert.equal(f.w.document.querySelectorAll('.review-file').length,2);
  pass('按轮归集 Edit/MultiEdit/Write、失败编辑排除、去重、文件列表与逐行 diff、旧轮次可审查'); f.close();

  // Simulate a delayed Chromium selection debounce; fixed 120 ms sleeps must
  // not decide whether the real selection UI has finished updating.
  f=await boot({selectionDelay:180}); f.convs[0].cwd='/project'; f.state();
  reply(f,'paths',[{type:'text',text:'[说明](docs/guide.md) 和 `src/a.js`，路径 /project/plain.txt'}]);
  assert.ok(f.$('.md a[data-file-path]'),f.$('#thread').innerHTML);
  f.$('.md a[data-file-path]').click(); p=f.sent.at(-1); assert.equal(p.t,'readfile'); assert.equal(p.path,'/project/docs/guide.md'); assert.equal(p.cwd,'/project');
  assert.equal(f.$('#shell').inert,true);
  fileReply(f,p,{text:'# 文件\n\n| 项目 | 状态 |\n| -- | -- |\n| 上传 | 完成 |\n\n[下一页](./next.md) [目录](../)\n\n```javascript\nconst value = "桃桃";\n```\n\n<script>window.injected=1</script><img src="https://evil.invalid/a.png"><a href="javascript:alert(1)">危险</a>'});
  assert.ok(f.$('#preview-body table')); assert.ok(f.$('#preview-body .hljs-keyword')); assert.equal(f.$('#preview-body script'),null); assert.equal(f.$('#preview-body img'),null); assert.equal(f.w.injected,undefined);
  f.$('#preview-body a[data-file-path]').click(); const next=f.sent.at(-1); assert.equal(next.path,'/project/docs/next.md');
  f.$('#preview-back').click(); const back=f.sent.at(-1); fileReply(f,next,{text:'迟到的下一页'}); assert.ok(!f.$('#preview-body').textContent.includes('迟到'));
  fileReply(f,back,{text:'回到说明'}); assert.match(f.$('#preview-body').textContent,/回到说明/);
  f.$('#preview-close').click(); assert.equal(f.$('#shell').inert,false); assert.equal(f.$('#preview-panel').hidden,true);
  const source=[...f.w.document.querySelectorAll('#thread [data-file-path]')].find(e=>e.dataset.filePath==='src/a.js'); source.click(); p=f.sent.at(-1); fileReply(f,p,{text:'const x = 1;'}); assert.ok(f.$('.preview-code .hljs-keyword'));
  pass('相对 Markdown 链接/本地路径 readfile、cwd、Markdown 表格/高亮/净化、手机覆盖、后退与乱序响应隔离');
  f.$('#preview-close').click(); source.click(); p=f.sent.at(-1); fileReply(f,p,{dir:true,path:'/project/src',entries:[{name:'docs',isDir:true},{name:'img.png',isDir:false}]});
  assert.equal(f.w.document.querySelectorAll('.directory-entry').length,2); f.w.document.querySelectorAll('.directory-entry')[1].click(); p=f.sent.at(-1); assert.equal(p.path,'/project/src/img.png');
  fileReply(f,p,{mediaType:'image/png',data:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg=='}); assert.ok(f.$('.preview-image img'));
  f.$('#preview-back').click(); p=f.sent.at(-1); fileReply(f,p,{binary:true}); assert.match(f.$('#preview-body').textContent,/暂不支持预览/);
  f.$('#preview-close').click(); source.click(); p=f.sent.at(-1); fileReply(f,p,{error:'没有权限读取'}); assert.match(f.$('#preview-body').textContent,/没有权限读取/); f.$('.preview-retry').click(); p=f.sent.at(-1); fileReply(f,p,{text:'部分',truncated:true}); assert.match(f.$('#preview-body').textContent,/仅显示部分/);
  f.resize(1440); assert.equal(f.$('#shell').inert,false); assert.ok(f.w.document.body.classList.contains('preview-wide')); assert.equal(f.$('#preview-panel').hidden,false);
  const width=Number(f.$('#preview-resizer').getAttribute('aria-valuenow')); f.key('ArrowLeft',{},f.$('#preview-resizer')); assert.ok(Number(f.$('#preview-resizer').getAttribute('aria-valuenow'))>=320);
  pass('目录进入/图片/二进制/截断/权限错误重试、桌面右侧模式和可访问宽度调节');
  // 浏览器真实 Selection，验证引用插入，不依赖复制到剪贴板。
  const textNode=f.$('#preview-body .preview-code code')?.firstChild;
  assert.ok(textNode); const range=f.w.document.createRange(); range.selectNodeContents(textNode); f.w.getSelection().removeAllRanges(); f.w.getSelection().addRange(range); await until(()=>!f.$('#quote-selection').hidden,'预览文字选择引用气泡');
  assert.equal(f.$('#quote-selection').hidden,false); f.input('原草稿'); f.$('#quote-selection').click(); assert.match(f.$('#message').value,/> 部分/); assert.match(f.$('#message').value,/原草稿/);
  f.$('#preview-close').click(); const message=f.$('.md'); const r=f.w.document.createRange(); r.selectNodeContents(message); f.w.getSelection().removeAllRanges(); f.w.getSelection().addRange(r); await until(()=>!f.$('#quote-selection').hidden,'消息文字选择引用气泡'); assert.equal(f.$('#quote-selection').hidden,false); f.$('#quote-selection').click(); assert.match(f.$('#message').value,/> 历史回复/);
  pass('预览及消息文字选择气泡、引用格式插入、保留原草稿'); f.close();

  f=await boot({convs:[{key:'a',sessionId:'a-session',title:'上传中的对话',cwd:'/a',running:false},{key:'b',sessionId:'b-session',title:'另一个对话',cwd:'/b',running:false}]});
  choose(f,[new f.w.File([new Uint8Array(CHUNK+3)],'一.zip'),new f.w.File(['二'],'二.txt'),new f.w.File(['三'],'三.txt')]);
  await until(()=>uploads(f).length===3,'三个并行文件');
  const firstThree=uploads(f).slice(); assert.equal(new Set(firstThree.map(p=>p.id)).size,3);
  f.w.document.querySelectorAll('#conversations .conv-item')[1].click(); await sleep(30); assert.equal(f.$('.file-attachment'),null);
  ack(f,firstThree[1]); ack(f,firstThree[2]); ack(f,firstThree[0]); await until(()=>uploads(f).length===4,'并行首文件第二块'); ack(f,uploads(f).at(-1));
  assert.equal(f.$('.file-attachment'),null); f.w.document.querySelectorAll('#conversations .conv-item')[0].click(); await sleep(30);
  assert.equal(f.w.document.querySelectorAll('.file-attachment.done').length,3); assert.equal(f.$('#send').disabled,false);
  pass('三个文件独立流控，上传期间切换对话、回执不串草稿、切回保留完成附件'); f.close();

  f=await boot({fastUploadTimeout:true}); choose(f,[new f.w.File(['x'],'超时.txt')]);
  await until(()=>!!f.$('.file-attachment.failed'),'上传超时'); assert.match(f.$('.upload-error').textContent,/未确认/); assert.ok(f.sent.some(p=>p.t==='upload_cancel'));
  pass('上传回执超时显示失败并取消临时上传，不自动重发'); f.close();
  f=await boot(); choose(f,[new f.w.File(['abc'],'错误进度.txt')]); await until(()=>uploads(f).length===1,'错误回执'); ack(f,uploads(f)[0],{received:2}); assert.ok(f.$('.file-attachment.failed'));
  f.$('.file-attachment .icon-btn').click();
  let release; const nativeSlice=f.w.Blob.prototype.slice;
  f.w.Blob.prototype.slice=function(){return {arrayBuffer:()=>new Promise(resolve=>{release=resolve;})};};
  choose(f,[new f.w.File(['x'],'读取中取消.txt')]); f.$('.file-attachment .icon-btn').click(); release(new Uint8Array([1]).buffer); await sleep(30);
  assert.equal(uploads(f).length,1); f.w.Blob.prototype.slice=nativeSlice;
  pass('错误 received 回执拒绝、读取切片时取消不会再发数据'); f.close();

  f=await boot({deferOpen:true});
  f.openReply(f.sent.find(p=>p.t==='open'),[
    {type:'user',uuid:'history-one',message:{content:'第一轮'}},
    {type:'assistant',message:{id:'hist-ai-1',content:[{type:'tool_use',id:'hist-edit-1',name:'Edit',input:{file_path:'/project/one.js',old_string:'1',new_string:'2'}}]}},
    {type:'user',message:{content:[{type:'tool_result',tool_use_id:'hist-edit-1',content:'完成'}]}},
    {type:'user',uuid:'history-two',message:{content:'第二轮'}},
    {type:'assistant',message:{id:'hist-ai-2',content:[{type:'tool_use',id:'hist-edit-2',name:'Write',input:{file_path:'/project/two.md',content:'# 新文档'}}]}}
  ]);
  assert.equal(f.w.document.querySelectorAll('.turn-changes').length,2);
  f.$('.tsum[data-file-path]').click(); p=f.sent.at(-1); assert.equal(p.path,'/project/one.js');
  f.$('#preview-close').click(); reply(f,'file-uri',[{type:'text',text:'[本地文件](file:///project/two.md)'}]);
  f.$('a[href^="file:"]').click(); p=f.sent.at(-1); assert.equal(p.path,'/project/two.md');
  pass('历史按用户轮次重建审查卡片、工具摘要路径和 file:// 链接预览'); f.close();

  f=await boot({demo:true}); f.$('#new-chat-top').click(); choose(f,[new f.w.File([new Uint8Array(CHUNK+17)],'演示.zip')]);
  await until(()=>f.$('.file-attachment.done'),'演示逐块回执'); f.input('/'); assert.match(f.$('#mention-popup').textContent,/compact/); f.key('Escape'); f.submit();
  f.$('.user-file').click(); await until(()=>f.$('.preview-binary'),'演示 file 回应'); assert.equal(f.requests.length,0); assert.equal(f.sockets.length,0);
  pass('演示 upload_ack 按块推进、file 回应、commands，全程无 HTTP/WS'); f.close();
};
