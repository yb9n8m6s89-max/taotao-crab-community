/* 附件与文件工作区：只通过已有 relay 协议读写电脑；文件内容不落浏览器持久存储。 */
window.createWorkspace = function(host) {
  'use strict';
  const tr=(key,params={})=>{key=String(readUI(key));return window.UII18n?.t(key,params) ?? key.replace(/\{(\w+)\}/g,(m,k)=>Object.hasOwn(params,k)?String(params[k]):m);};
  const messageUI=value=>window.UII18n?.message?.(readUI(value)) ?? String(readUI(value));
  const readUI=value=>{while(typeof value==='function')value=value();return value??'';};
  const bindUI=(node,property,read)=>window.UII18n ? window.UII18n.bind(node,property,read) : (property.startsWith('@')?node.setAttribute(property.slice(1),readUI(read)):node[property]=readUI(read));

  const { $, h, icon, state, request, canSend, toast, demo } = host;
  const CHUNK = 512 * 1024, MAX_FILE = 500 * 1024 * 1024;
  const uploads = new Set();
  const pickerOwners = new Map();
  const sizeLabel = n => n == null ? tr('大小未知') : n < 1024 ? n + ' B' : n < 1024 ** 2 ? (n / 1024).toFixed(1) + ' KB' : (n / 1024 ** 2).toFixed(1) + ' MB';
  const fileName = path => String(path).split(/[\\/]/).pop() || path;
  const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'[n % 62]).join('');
  const refresh = c => { if (c === state.active) { host.renderAttachments(); host.renderComposer(); } };
  const binary = window.createBinaryUploadClient && host.requestBinary ? window.createBinaryUploadClient({
    canSend: () => !!host.canBinaryUploads?.(), context: () => host.uploadContext?.(),
    request, requestBinary: host.requestBinary, cancelRequest: id => host.cancelRequest(id),
    onChange: a => { if (['done','failed','cancelled'].includes(a.status)) uploads.delete(a); refresh(a.conv); pumpUploads(); }
  }) : null;
  let pumping = false;
  function pumpUploads() {
    if (pumping || !binary || !host.canBinaryUploads?.()) return;
    pumping = true;
    try {
      for (const a of uploads) {
        if (a.v2 && a.status === 'queued' && [...uploads].filter(x => x.status === 'uploading' || x.status === 'paused').length < 3) binary.start(a);
      }
    } finally { pumping = false; }
  }
  function cancelRequest(id) { host.cancelRequest(id); }
  function cancelUpload(a) {
    if (a.v2) { binary?.cancel(a); uploads.delete(a); pumpUploads(); return; }
    a.generation++; cancelRequest(a.reqId); a.reqId = null;
    if (['uploading','failed'].includes(a.status) && canSend()) request('upload_cancel', {id: a.id}, () => {});
    uploads.delete(a);
  }
  function failUpload(a, error) {
    cancelUpload(a); a.status = 'failed'; a.error = String(error); refresh(a.conv);
  }
  async function nextChunk(a) {
    const generation = a.generation;
    if (a.status !== 'uploading') return;
    if (!canSend()) return failUpload(a, tr('连接已断开，请重试'));
    const end = Math.min(a.size, a.received + CHUNK), last = end === a.size, seq = a.seq;
    try {
      // 只读当前块，500 MB 文件不会被整份转成 base64。
      const bytes = new Uint8Array(await a.file.slice(a.received, end).arrayBuffer());
      if (generation !== a.generation || a.status !== 'uploading') return;
      let raw = '';
      for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
      a.reqId = request('upload', {id: a.id, seq, ...(a.owner||{}), name: a.name, size: a.size, mime: a.file.type || 'application/octet-stream', data: btoa(raw), last}, (error, ack) => {
        if (generation !== a.generation || a.status !== 'uploading') return;
        a.reqId = null;
        if (error) return failUpload(a, error);
        if (ack.ok !== true || ack.id !== a.id || ack.seq !== seq || ack.received !== end || !!ack.done !== last || (last && (typeof ack.path !== 'string' || !ack.path))) return failUpload(a, tr('上传回执不完整，请重试'));
        a.received = end; a.seq++;
        if (last) { a.status = 'done'; a.path = ack.path; uploads.delete(a); a.file = null; }
        refresh(a.conv);
        if (!last) nextChunk(a);
      }, 45000);
    } catch { if (generation === a.generation) failUpload(a, tr('文件读取失败，请重新选择文件')); }
  }
  function startUpload(a) {
    if (a.v2 || binary && host.canBinaryUploads?.()) {
      binary.cancel(a); uploads.delete(a); a.v2 = true; a.status = 'queued'; a.error = '';
      uploads.add(a); refresh(a.conv); pumpUploads(); return;
    }
    if (!canSend()) { a.status = 'failed'; a.error = tr('电脑未连接，请恢复连接后重试'); refresh(a.conv); return; }
    cancelUpload(a);
    a.owner={...(a.conv?.cwd?{cwd:a.conv.cwd}:{}),...(a.conv?.sessionId?{sessionId:a.conv.sessionId}:{})};
    a.id = randomId(); a.seq = 0; a.received = 0; a.status = 'uploading'; a.error = '';
    uploads.add(a); refresh(a.conv); nextChunk(a);
  }
  function addFiles(files, options = {}) {
    const c = options.conv || state.active;
    if (!c) return toast(()=>(tr("请先等电脑连接好，再添加文件")));
    let added = 0;
    for (const file of files) {
      if (c.files.length >= 10 || uploads.size >= 10) { toast(()=>(tr("一次最多添加 10 个文件"))); break; }
      if (file.size > MAX_FILE) { toast(()=>(file.name + tr(" 超过 500 MB，请选择较小的文件"))); continue; }
      const a = {file, conv: c, name: file.name || tr('未命名文件'), size: file.size, status: 'queued', generation: 0, id: randomId(), received: 0};
      c.files.push(a); added++; startUpload(a);
    }
    refresh(c);
    return added;
  }
  function addBinaryImages(c, files) {
    if (!binary || !host.canBinaryUploads?.()) return 0;
    return addFiles(files, {conv: c});
  }
  function renderFiles(box, c) {
    for (const a of c?.files || []) {
      const pct = a.status === 'done' ? 100 : Math.floor(a.received / Math.max(1, a.size) * 100);
      const bar = h('div', {class: 'upload-progress', role: 'progressbar', 'aria-label': ()=>(a.name + tr(" 上传进度")), 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct}, h('i'));
      bar.firstChild.style.width = pct + '%';
      box.append(h('div', {class: 'file-attachment ' + a.status}, icon('file'), h('div', {class: 'file-attachment-copy'},
        h('b', {text: ()=>(a.name), title: ()=>(a.name)}), h('span', {class: 'file-size', text: ()=>(sizeLabel(a.size) + ' · ' + (a.status === 'done' ? tr("已上传到电脑") : a.status === 'failed' ? tr("上传失败") : a.status === 'paused' ? tr("已暂停，等待恢复连接") : a.status === 'queued' ? tr("等待其他文件完成") : pct + '%'))}),
        ['failed','paused'].includes(a.status) ? h('span', {class: 'upload-error', text: ()=>messageUI(a.error)}) : bar),
        a.status === 'done' ? icon('check', 'upload-check') : null,
        a.status === 'failed' ? h('button', {type: 'button', class: 'upload-retry', text: ()=>(a.v2 ? tr("重新上传") : tr("重试")), onclick: () => startUpload(a)}) : null,
        a.status === 'paused' ? h('button', {type: 'button', class: 'upload-retry', text: ()=>(tr("继续上传")), onclick: () => binary.resume(a)}) : null,
        h('button', {type: 'button', class: 'icon-btn', 'aria-label': ()=>((a.status === 'uploading' ? tr("取消上传：") : tr("移除文件：")) + a.name), onclick: () => { cancelUpload(a); c.files = c.files.filter(x => x !== a); refresh(c); }}, icon('x'))));
    }
  }
  function normalizeFiles(files) {
    return (Array.isArray(files) ? files : []).map(f => typeof f === 'string' ? {path: f, name: fileName(f)} : f).filter(f => f && typeof f.path === 'string' && f.path).slice(0, 10).map(f => ({path: f.path, name: f.name || fileName(f.path), size: Number.isFinite(f.size) ? f.size : undefined}));
  }
  function paintFiles(bubble, files, cwd) {
    if (!files?.length) return;
    bubble.append(h('div', {class: 'user-files'}, files.map(f => h('button', {type: 'button', class: 'user-file', onclick: () => openFile(f.path, cwd)}, icon('file'), h('span', {}, h('b', {text: ()=>(f.name)}), h('small', {text: ()=>(sizeLabel(f.size))})), icon('chevronRight')))));
  }
  function restoreFiles(c, files) {
    for (const f of files || []) if (!c.files.some(x => x.path === f.path) && c.files.length < 10) c.files.push({...f, id: randomId(), status: 'done', received: f.size, generation: 0, conv: c});
  }
  function disconnected(reason) { for (const a of [...uploads]) { if (a.v2) { if (a.status !== 'queued') binary.pause(a, reason); } else failUpload(a, reason); } }
  function reconnected() { for (const a of [...uploads]) if (a.v2 && a.status === 'paused') binary.resume(a); pumpUploads(); }
  function authenticationChanged(reason) {
    const previous=pumping;pumping=true;
    try { for (const a of [...uploads]) if (a.v2) binary.authenticationChanged(a,reason || tr('登录状态已改变，上传结果未知，请先核对电脑文件再重新上传')); }
    finally { pumping=previous; }
  }

  function renderTodo() {
    const dock = $('#todo-dock'), todos = state.active?.todos || [];
    dock.hidden = !todos.length;
    const done = todos.filter(t => t.status === 'completed').length;
    const current = todos.find(t => t.status === 'in_progress');
    $('summary', dock).replaceChildren(icon('list'), h('b', {text: ()=>(tr("待办 ") + done + '/' + todos.length)}), h('span', {class: 'todo-current', text: ()=>(current?.activeForm || current?.content || (done === todos.length ? tr("全部完成") : tr("等待开始")))}), icon('chevronDown'));
    $('.todos', dock).replaceChildren(...todos.map(t => h('li', {class: ['completed','in_progress'].includes(t.status) ? t.status : 'pending'}, h('span', {class: 'box'}, t.status === 'completed' ? icon('check') : null), h('span', {text: ()=>(t.content || t.activeForm || '')}))));
  }
  const lines = value => String(value || '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n').filter((s, i, all) => all.length > 1 || s);
  const edits = card => card.name === 'Write' ? [{old_string: '', new_string: card.input.content || ''}] : card.name === 'MultiEdit' ? (Array.isArray(card.input.edits) ? card.input.edits : []) : [card.input];
  function changes(c, turn) {
    const files = new Map();
    for (const card of c.tools.values()) {
      if (card.turn !== turn || !['Edit','MultiEdit','Write'].includes(card.name) || card.state === 'error' || !card.input.file_path) continue;
      const path = resolvePath(card.input.file_path, c.cwd || state.workspace);
      if (!files.has(path)) files.set(path, {path, cards: [], add: 0, del: 0});
      const f = files.get(path); f.cards.push(card);
      for (const edit of edits(card)) { f.add += lines(edit.new_string).length; f.del += lines(edit.old_string).length; }
    }
    return [...files.values()];
  }
  const stats = files => ({add: files.reduce((sum, f) => sum + f.add, 0), del: files.reduce((sum, f) => sum + f.del, 0)});
  const numbers = f => h('span', {class: 'diffstat'}, h('span', {class: 'add', text: ()=>('+' + f.add)}), h('span', {class: 'del', text: ()=>('-' + f.del)}));
  function finishTurn(c) {
    const turn = c.turn;
    if (!turn) return;
    const files = changes(c, turn);
    turn.querySelector(':scope > .turn-changes')?.remove();
    if (files.length) turn.append(h('button', {class: 'turn-changes', onclick: () => openReview(c, turn)}, icon('gitPr'), h('span', {text: ()=>(files.length + tr(" 个文件已更改"))}), numbers(stats(files)), icon('chevronRight')));
    c.turn = null;
  }
  function toolChanged(card) {
    const path = card.input.file_path || card.input.path || card.input.notebook_path;
    if (typeof path === 'string' && path) {
      const summary = $('.tsum', card.head);
      summary.dataset.filePath = path; summary.dataset.fileCwd = card.c.cwd || state.workspace;
      summary.classList.add('file-link'); summary.setAttribute('role', 'button'); summary.tabIndex = 0;
      bindUI(summary,"title",()=>(tr("预览 ") + path));
    }
    if (card.name === 'TodoWrite' && Array.isArray(card.input.todos)) { card.c.todos = card.input.todos; if (card.c === state.active) renderTodo(); }
  }

  let trail = [], view = null, previewRequest = null, previewSerial = 0, returnFocus = null;
  let panelWidth = Number(host.store.get('previewWidth')) || 460;
  const panel = $('#preview-panel'), body = $('#preview-body');
  function resolvePath(value, cwd = '') {
    let path = String(value || '');
    if (/^file:/i.test(path)) { try { path = decodeURIComponent(new URL(path).pathname); } catch { return ''; } }
    if (!/^(\/|~\/|[A-Za-z]:[\\/])/.test(path) && cwd) path = cwd.replace(/[\\/]$/, '') + '/' + path;
    const prefix = path.startsWith('/') ? '/' : '', parts = [];
    for (const bit of path.split('/')) { if (bit === '..' && parts.length && parts.at(-1) !== '..') parts.pop(); else if (bit && bit !== '.') parts.push(bit); }
    return prefix + parts.join('/');
  }
  const dirname = path => path.replace(/[/\\][^/\\]*$/, '') || '/';
  function fitPanel() {
    const wide = innerWidth >= 768;
    const sidebar = innerWidth >= 1200 && document.body.classList.contains('sidebar-visible') ? $('#drawer').getBoundingClientRect().width : 0;
    const max = Math.max(320, Math.min(innerWidth * .6, innerWidth - sidebar - 320));
    const width = Math.round(Math.max(320, Math.min(max, panelWidth)));
    document.documentElement.style.setProperty('--preview-width', width + 'px');
    document.body.classList.toggle('preview-open', !panel.hidden);
    document.body.classList.toggle('preview-wide', !panel.hidden && wide);
    const resizer = $('#preview-resizer');
    for (const [key, value] of Object.entries({'aria-valuenow': width, 'aria-valuemin': 320, 'aria-valuemax': Math.round(max)})) resizer.setAttribute(key, value);
    $('#shell').inert = !panel.hidden && !wide;
    $('#drawer').inert = !panel.hidden && !wide;
    host.autoHeight(); host.positionPopups();
  }
  function showPanel(next) {
    hideQuote();
    if (panel.hidden) { returnFocus = document.activeElement; trail = []; }
    else if (view) trail.push({...view, scroll: body.scrollTop});
    cancelRequest(previewRequest); previewRequest = null; previewSerial++;
    view = next; panel.hidden = false; fitPanel(); drawView();
    $('#preview-back').focus({preventScroll: true});
  }
  function closePanel() {
    cancelRequest(previewRequest); previewRequest = null; previewSerial++;
    panel.hidden = true; view = null; trail = []; hideQuote(); fitPanel();
    if (returnFocus?.isConnected) returnFocus.focus({preventScroll: true});
  }
  function back() {
    if (!trail.length) return closePanel();
    cancelRequest(previewRequest); previewRequest = null; previewSerial++;
    view = trail.pop(); hideQuote(); drawView();
  }
  function openFile(path, cwd = host.getCwd?.() || state.active?.cwd || state.workspace) {
    const full = resolvePath(path, cwd);
    if (!full || /^(https?:|javascript:|data:)/i.test(full)) return;
    showPanel({kind: 'file', path: full, cwd});
  }
  function openReview(c, turn) { showPanel({kind: 'review', c, turn}); }
  function drawView() {
    bindUI($('#preview-back'),"title",()=>(trail.length ? tr("返回上一项") : tr("返回对话")));
    bindUI($('#preview-title'),"textContent",()=>(view.kind === 'review' ? tr("审查") : fileName(view.path)));
    body.replaceChildren(); body.scrollTop = 0;
    if (view.kind === 'review') return drawReview();
    const current = view, serial = previewSerial;
    const path = current.path;
    body.append(h('div', {class: 'preview-path', text: ()=>(path), title: ()=>(path)}), downloadButton(path,current.cwd), h('p', {class: 'panel-note', text: ()=>(tr("正在从电脑读取…")), role: 'status'}));
    previewRequest = request('readfile', {path, ...(current.cwd ? {cwd: current.cwd} : {})}, (error, file) => {
      if (view !== current || serial !== previewSerial || panel.hidden) return;
      previewRequest = null;
      body.replaceChildren(h('div', {class: 'preview-path', text: ()=>(file?.path || path), title: ()=>(file?.path || path)}),downloadButton(path,current.cwd));
      if (error) { body.append(h('p', {class: 'panel-note', role: 'alert', text: ()=>messageUI(error)}), h('button', {class: 'btn preview-retry', text: ()=>(tr("重试")), onclick: drawView})); return; }
      current.path = typeof file.path === 'string' ? file.path : path;
      const meta = h('div', {class: 'preview-meta', text: ()=>(file.dir ? tr("文件夹") : sizeLabel(file.size))});
      body.append(meta);
      if (file.truncated) body.append(h('div', {class: 'notice', text: ()=>(tr("文件较大，当前仅显示部分内容。完整内容请在电脑查看。"))}));
      if (file.dir) {
        const entries = Array.isArray(file.entries) ? file.entries : [];
        for (const entry of entries.filter(e => typeof e?.name === 'string').sort((a,b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'zh-CN'))) body.append(h('button', {class: 'directory-entry', onclick: () => openFile(resolvePath(entry.name, current.path), current.cwd)}, icon(entry.isDir ? 'folder' : 'file'), h('span', {text: ()=>(entry.name)}), icon('chevronRight')));
        if (!entries.length) body.append(h('p', {class: 'panel-note', text: ()=>(tr("这个文件夹是空的"))}));
      } else if (file.data && /^image\/(png|jpeg|gif|webp|avif|bmp|svg\+xml)$/.test(file.mediaType) && /^[A-Za-z0-9+/\s]*={0,2}$/.test(file.data)) {
        body.append(h('div', {class: 'preview-image'}, h('img', {src: 'data:' + file.mediaType + ';base64,' + file.data, alt: ()=>(fileName(current.path))})));
      } else if (typeof file.text === 'string') {
        if (/\.(md|markdown|mdown)$/i.test(current.path)) {
          const md = h('article', {class: 'md preview-markdown'}); host.markdown(md, file.text); md.dataset.fileCwd = dirname(current.path); enhance(md, dirname(current.path),current.cwd); body.append(md);
        } else {
          const code = h('code', {text: ()=>(file.text)}), pre = h('pre', {class: 'preview-code', tabindex: '0'}, code);
          body.append(pre); highlight(code, language(current.path));
        }
      } else body.append(h('div', {class: 'preview-binary'}, icon('file'), h('p', {text: ()=>(tr("这种文件暂不支持预览"))}), h('small', {text: ()=>(tr("文件仍保存在电脑上，可在电脑打开。"))})));
      body.scrollTop = current.scroll || 0;
    }, 20000);
  }
  function drawReview() {
    const {c, turn} = view, files = changes(c, turn);
    body.append(h('div', {class: 'review-summary'}, h('b', {text: ()=>(files.length + tr(" 个文件已更改"))}), numbers(stats(files))));
    if (!files.length) { body.append(h('p', {class: 'panel-note', text: ()=>(tr("这一轮没有可显示的改动"))})); return; }
    const selected = files.find(f => f.path === view.selected) || files[0];
    const list = h('nav', {class: 'review-files', 'aria-label': ()=>(tr("本轮更改的文件"))});
    for (const f of files) list.append(h('button', {class: 'review-file' + (f === selected ? ' selected' : ''), 'aria-current': f === selected ? 'true' : 'false', onclick: () => { view.selected = f.path; body.replaceChildren(); drawReview(); }}, icon('file'), h('span', {class: 'review-file-name'}, h('b', {text: ()=>(fileName(f.path))}), h('small', {text: ()=>(f.path)})), numbers(f)));
    body.append(list, h('div', {class: 'diff-heading'}, h('b', {text: ()=>(fileName(selected.path))}), h('button', {text: ()=>(tr("打开文件")), onclick: () => openFile(selected.path, c.cwd)})));
    for (const card of selected.cards) {
      body.append(h('div', {class: 'panel-note', text: ()=>((card.name === 'Write' ? tr("写入") : tr("编辑")) + (['done','recorded'].includes(card.state) ? '' : tr(" · 未收到完成回执")))}));
      for (const edit of edits(card)) body.append(diffView(edit.old_string, edit.new_string));
    }
    body.append(h('div', {class: 'review-foot', text: ()=>(tr("按工具输入估算行数；重复编辑累计。行号相对于每段改动。"))}));
  }
  function diffView(before, after) {
    const old = lines(before), next = lines(after);
    let start = 0, tail = 0, count = 0;
    while (start < old.length && start < next.length && old[start] === next[start]) start++;
    while (tail < old.length - start && tail < next.length - start && old.at(-1-tail) === next.at(-1-tail)) tail++;
    const root = h('div', {class: 'diff-lines'});
    const row = (kind, text, n) => { if (count++ < 2000) root.append(h('div', {class: 'diff-line ' + kind}, h('span', {class: 'line-no', text: ()=>(n)}), h('span', {class: 'line-sign', text: ()=>(kind === 'add' ? '+' : kind === 'del' ? '−' : ' ')}), h('code', {text: ()=>(text || ' ')}))); };
    for (let i = Math.max(0, start-3); i < start; i++) row('', old[i], i+1);
    for (let i = start; i < old.length-tail; i++) row('del', old[i], i+1);
    for (let i = start; i < next.length-tail; i++) row('add', next[i], i+1);
    for (let i = next.length-tail; i < Math.min(next.length, next.length-tail+3); i++) row('', next[i], i+1);
    if (!count) root.append(h('p', {class: 'panel-note', text: ()=>(tr("内容为空或没有变化"))}));
    if (count > 2000) root.append(h('p', {class: 'panel-note', text: ()=>(tr("改动较多，仅显示前 2000 行，请在电脑查看完整内容。"))}));
    return root;
  }
  function language(path) { const ext = path.split('.').pop().toLowerCase(); return ({js:'javascript',jsx:'javascript',ts:'typescript',tsx:'typescript',html:'xml',htm:'xml',sh:'bash',zsh:'bash',py:'python',yml:'yaml',md:'markdown',cs:'csharp'})[ext] || ext; }
  function highlight(code, lang) {
    if (!window.hljs || code.textContent.length > 150000 || !hljs.getLanguage(lang)) return;
    code.innerHTML = hljs.highlight(code.textContent, {language: lang, ignoreIllegals: true}).value;
  }
  const looksLikePath = text => !/[\n\r<>|]/.test(text) && !/^[a-z]+:\/\//i.test(text) && text.length < 1000 && (/^(\/|~\/|\.\.?\/|[A-Za-z]:[\\/])/.test(text) || /^[\w\u4e00-\u9fff.-]+\/(?:[^\s]+)$/.test(text) || /^[^\s]+\.(md|js|ts|json|py|css|html|txt|go|png|jpg|pdf)(?::\d+)?$/i.test(text));
  function downloadButton(path,cwd){
    const button=h('button',{type:'button',class:'btn file-download',text:()=>(tr("下载")),onclick:event=>{
      event.preventDefault();event.stopPropagation();
      const owner=[...state.convs.values(),state.active].find(c=>c?.thread.contains(button));
      host.download?.(button.dataset.downloadPath,button.dataset.downloadCwd||owner?.cwd||host.getCwd?.());
    }});
    button.dataset.downloadPath=path;button.dataset.downloadCwd=cwd||'';return button;
  }
  function attachDownload(anchor,path,cwd){
    const existing=anchor.nextElementSibling;
    if(existing?.classList.contains('file-download')){existing.dataset.downloadPath=path;existing.dataset.downloadCwd=cwd||'';}
    else anchor.after(downloadButton(path,cwd));
  }
  function enhance(el, cwd, rootCwd=cwd) {
    if (cwd != null) el.dataset.fileCwd = cwd;
    for (const a of el.querySelectorAll('a[href]')) {
      const raw = a.getAttribute('href');
      if (raw.startsWith('#')) { a.removeAttribute('target'); continue; }
      if (/^file:/i.test(raw) || (!/^[a-z][\w+.-]*:/i.test(raw) && !raw.startsWith('//'))) {
        try { a.dataset.filePath = /^file:/i.test(raw) ? raw : decodeURIComponent(raw.split('#')[0]); a.removeAttribute('target'); a.classList.add('file-link'); } catch { a.removeAttribute('href'); }
      }
    }
    for (const code of el.querySelectorAll('pre code')) highlight(code, code.className.match(/language-([\w-]+)/)?.[1]);
    for (const code of el.querySelectorAll('code:not(pre code)')) if (!code.closest('a') && looksLikePath(code.textContent.trim())) markPath(code, code.textContent.trim());
    // 普通消息里的完整路径也可点击；不遍历代码块、已有链接和按钮。
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {acceptNode: n => n.parentElement.closest('a,button,code,pre,[data-file-path]') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT});
    const nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    const pattern = /(?:^|[\s（(])((?:\/(?!\/)|~\/|\.\.?\/|[A-Za-z]:[\\/])[^\s<>"'，。；）)]+|[\w\u4e00-\u9fff.-]+\/(?:[\w\u4e00-\u9fff./-]+\.[a-z0-9]{1,10}))/g;
    for (const node of nodes) {
      let last = 0, fragment;
      for (const m of node.textContent.matchAll(pattern)) {
        const value = m[1].replace(/[.,;:!?]+$/, ''), start = m.index + m[0].indexOf(m[1]);
        if (!looksLikePath(value)) continue;
        fragment ||= document.createDocumentFragment(); fragment.append(node.textContent.slice(last, start));
        const link = h('span', {text: ()=>(value)}); markPath(link, value); fragment.append(link); last = start + value.length;
      }
      if (fragment) { fragment.append(node.textContent.slice(last)); node.replaceWith(fragment); }
    }
    for(const media of el.querySelectorAll('img[src],video[src],video source[src]')){
      const raw=media.getAttribute('src');
      if(raw&& !/^(?:https?:|data:|blob:|javascript:|\/\/)/i.test(raw)){
        const parent=media.tagName==='SOURCE'?media.parentElement:media;
        attachDownload(parent,resolvePath(raw,cwd),rootCwd);
      }
    }
    for(const link of el.querySelectorAll('[data-file-path]')){
      attachDownload(link,resolvePath(link.dataset.filePath,cwd),rootCwd);
    }
  }
  function markPath(el, path) { el.dataset.filePath = path.replace(/:\d+(?::\d+)?$/, ''); el.classList.add('file-link'); el.setAttribute('role','button'); el.tabIndex = 0; bindUI(el,"title",()=>(tr("预览 ") + path)); }
  function followFile(event) {
    const target = event.target.closest?.('[data-file-path]');
    if (!target) return;
    if (!target.closest('#thread,#preview-body')) return;
    event.preventDefault(); event.stopPropagation();
    const c = [...state.convs.values(), state.active].find(c => c?.thread.contains(target));
    openFile(target.dataset.filePath, target.closest('[data-file-cwd]')?.dataset.fileCwd || c?.cwd || state.workspace);
  }
  document.addEventListener('click', followFile, true);
  document.addEventListener('keydown', event => {
    if (['Enter',' '].includes(event.key) && event.target.matches?.('[data-file-path]')) followFile(event);
  }, true);
  $('#preview-back').addEventListener('click', back); $('#preview-close').addEventListener('click', closePanel);
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); closePanel(); } event.stopPropagation(); });
  $('#preview-resizer').addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault(); const el = event.currentTarget; el.setPointerCapture(event.pointerId);
    document.body.classList.add('preview-resizing');
    const move = e => { panelWidth = innerWidth - e.clientX; fitPanel(); };
    const end = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); document.body.classList.remove('preview-resizing'); host.store.set('previewWidth', panel.getBoundingClientRect().width); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
  });
  $('#preview-resizer').addEventListener('keydown', event => { if (!['ArrowLeft','ArrowRight'].includes(event.key)) return; event.preventDefault(); panelWidth = panel.getBoundingClientRect().width + (event.key === 'ArrowLeft' ? 20 : -20); fitPanel(); host.store.set('previewWidth', panel.getBoundingClientRect().width); });
  window.addEventListener('resize', fitPanel);

  let selectionText = '', selectionConv = null, selectionTimer;
  const quote = $('#quote-selection');
  function hideQuote() { quote.hidden = true; selectionText = ''; selectionConv = null; }
  function selectionChanged() {
    const sel = getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount || !state.active || $('#shell').hidden) return hideQuote();
    const range = sel.getRangeAt(0), start = range.startContainer.parentElement?.closest('#thread,#preview-body'), end = range.endContainer.parentElement?.closest('#thread,#preview-body');
    if (!start || start !== end || !sel.toString().trim()) return hideQuote();
    selectionText = sel.toString().trim(); selectionConv = state.active;
    const rect = range.getBoundingClientRect(), v = visualViewport;
    const top = v?.offsetTop || 0, left = v?.offsetLeft || 0, width = v?.width || innerWidth, height = v?.height || innerHeight;
    quote.hidden = false;
    quote.style.left = Math.max(left + 8, Math.min(rect.left + rect.width / 2 - 70, left + width - 152)) + 'px';
    quote.style.top = Math.max(top + 8, Math.min(rect.top - 48, top + height - 52)) + 'px';
  }
  document.addEventListener('selectionchange', () => { clearTimeout(selectionTimer); selectionTimer = setTimeout(selectionChanged, 80); });
  quote.addEventListener('pointerdown', e => e.preventDefault());
  quote.addEventListener('click', () => {
    if (!selectionText || selectionConv !== state.active) return hideQuote();
    const text = selectionText, c = selectionConv;
    if (innerWidth < 768 && !panel.hidden) closePanel();
    host.stopVoice(); host.hideMentions();
    const input = $('#message'), pos = input.selectionStart;
    input.setRangeText((pos && input.value[pos - 1] !== '\n' ? '\n' : '') + text.split(/\r?\n/).map(line => '> ' + line).join('\n') + '\n\n', pos, input.selectionEnd, 'end');
    c.draft = input.value; getSelection()?.removeAllRanges(); hideQuote(); input.focus(); host.autoHeight(); host.renderComposer();
  });
  for (const el of [body, $('#chat-scroll')]) el.addEventListener('scroll', hideQuote, {passive:true});

  const attach = $('#attach-menu');
  function closeAttach() { attach.hidden = true; $('#attach').setAttribute('aria-expanded','false'); }
  function positionAttach() {
    if (attach.hidden) return;
    const r = $('#attach').getBoundingClientRect(), v = window.visualViewport;
    const width = v?.width || innerWidth, height = v?.height || innerHeight, left = v?.offsetLeft || 0, top = v?.offsetTop || 0;
    const upper = top + 8, lower = top + height - 8;
    attach.style.width = Math.max(0, Math.min(290, width - 16)) + 'px';
    attach.style.maxHeight = Math.max(0, height - 16) + 'px';
    attach.style.left = Math.max(left + 8, Math.min(r.left, left + width - attach.offsetWidth - 8)) + 'px';
    const above = Math.max(0, Math.min(r.top - 8, lower) - upper);
    const below = Math.max(0, lower - Math.max(r.bottom + 8, upper));
    const placeAbove = attach.offsetHeight <= above || above >= below;
    attach.style.maxHeight = (placeAbove ? above : below) + 'px';
    const anchorTop = placeAbove ? r.top - 8 - attach.offsetHeight : r.bottom + 8;
    attach.style.top = Math.max(upper, Math.min(anchorTop, lower - attach.offsetHeight)) + 'px';
    attach.style.bottom = 'auto';
  }
  $('#attach').addEventListener('click', () => { if (!attach.hidden) return closeAttach(); host.hideMentions(); host.closeOptions(); attach.hidden = false; $('#attach').setAttribute('aria-expanded','true'); positionAttach(); $('#choose-photos').focus({preventScroll:true}); });
  for (const [id, inputId, attachFiles] of [
    ['choose-photos', 'image-input', (files, c) => host.addImages(files, c)],
    ['choose-files', 'file-input', (files, c) => addFiles(files, {conv:c})],
  ]) {
    const picker = $('#' + inputId);
    $('#' + id).addEventListener('click', () => {
      closeAttach();
      if (!state.active) return;
      pickerOwners.set(picker, state.active);
      picker.click();
    });
    picker.addEventListener('cancel', () => pickerOwners.delete(picker));
    picker.addEventListener('change', () => {
      const c = pickerOwners.get(picker) || state.active;
      pickerOwners.delete(picker);
      const files = [...picker.files];
      picker.value = '';
      if (c && (c === state.active || [...state.convs.values()].includes(c))) attachFiles(files, c);
    });
  }
  attach.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAttach(); $('#attach').focus(); }
    if (['ArrowUp','ArrowDown','Home','End'].includes(e.key)) { e.preventDefault(); (document.activeElement === $('#choose-photos') ? $('#choose-files') : $('#choose-photos')).focus(); }
  });
  document.addEventListener('pointerdown', e => { if (!attach.contains(e.target) && !$('#attach').contains(e.target)) closeAttach(); });
  window.addEventListener('resize', positionAttach);
  window.visualViewport?.addEventListener('resize', positionAttach);
  window.visualViewport?.addEventListener('scroll', positionAttach);
  function selected() { closePanel(); closeAttach(); renderTodo(); }
  return {addFiles, addBinaryImages, pickerOpenFor: c => [...pickerOwners.values()].includes(c), renderFiles, normalizeFiles, paintFiles, restoreFiles, disconnected, reconnected, authenticationChanged, renderTodo, finishTurn, toolChanged, enhance, openFile, openReview, closePanel, selected, sizeLabel, positionAttach};
};
