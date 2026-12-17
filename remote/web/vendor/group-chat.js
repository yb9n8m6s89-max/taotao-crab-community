(() => {
  'use strict';

  const tr = (key, params = {}) => {
    const k = String(typeof key === 'function' ? key() : (key ?? ''));
    return window.UII18n?.t(k, params) ?? k.replace(/\{(\w+)\}/g, (_m, n) => (Object.hasOwn(params, n) ? String(params[n]) : `{${n}}`));
  };

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = typeof v === 'function' ? v() : String(v);
      else if (k === 'html') node.innerHTML = String(v);
      else if (k === 'style' && typeof v === 'object') {
        for (const [key, value] of Object.entries(v)) {
          if (key.startsWith('--')) node.style.setProperty(key, value);
          else node.style[key] = value;
        }
      }
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, typeof v === 'function' ? v() : String(v));
    }
    for (const c of children.flat()) {
      if (c === undefined || c === null || c === false) continue;
      node.append(typeof c === 'function' ? String(c()) : c);
    }
    return node;
  }

  // The renderer and the task runner must interpret the same visible names.
  function mentionToken(m, members) {
    const peers=members.filter(x=>x.name.toLowerCase()===m.name.toLowerCase());
    return peers.length===1 ? m.name : m.name+'〔'+(peers.indexOf(m)+1)+'〕';
  }
  function parseMentions(text,members) {
    let unresolved=false;
    if(!/[@＠]/.test(text))return {matches:[],unresolved};
    const tokens=members.map(member=>({member,token:mentionToken(member,members)}));
    // Accept a short name only when it identifies exactly one member.
    for (const member of members) {
      const token=member.name.split(/\s+/,1)[0];
      if (token && token!==member.name && members.filter(m=>m.name.split(/\s+/,1)[0].toLowerCase()===token.toLowerCase()).length===1)
        tokens.push({member,token});
    }
    tokens.sort((a,b)=>b.token.length-a.token.length);
    const matches=[];
    for(const match of text.matchAll(/[@＠]/g)){
      const start=match.index;
      if(start<(matches.at(-1)?.end??0) || /[\w.]/.test(text[start-1]||''))continue;
      const rest=text.slice(start+1);
      if (/^[\w.-]+\//.test(rest)) continue;
      const hit=tokens.find(({token})=>rest.slice(0,token.length).toLowerCase()===token.toLowerCase()&&!/^[a-zA-Z0-9_〔-]/.test(rest.slice(token.length)));
      if(hit)matches.push({member:hit.member,start,end:start+1+hit.token.length});
      else if (/^[\p{L}\p{N}_]/u.test(rest)) unresolved=true;
    }
    return {matches,unresolved};
  }
  function inlineMentions(text,members) {
    return parseMentions(text,members).matches;
  }


  let listId=0;
  function memberPicker(field, members){
    const id='gc-pick-'+(++listId);
    const box=el('div',{class:'gc-member-picker',role:'listbox',id,hidden:true,'aria-label':tr('选择群成员')});
    field.setAttribute('aria-controls',id);
    field.setAttribute('aria-expanded','false');
    field.setAttribute('aria-autocomplete','list');
    let start, end, results=[], index=0, composing=false;
    function hide(){
      box.hidden=true;
      field.removeAttribute('aria-activedescendant');
      field.setAttribute('aria-expanded','false');
    }
    function select(i){
      index=(i+results.length)%results.length;
      for(const [j,node] of [...box.children].entries())node.setAttribute('aria-selected',String(j===index));
      const active=box.children[index];
      field.setAttribute('aria-activedescendant',active.id);
      if(active.offsetTop<box.scrollTop)box.scrollTop=active.offsetTop;
      else if(active.offsetTop+active.offsetHeight>box.scrollTop+box.clientHeight)box.scrollTop=active.offsetTop+active.offsetHeight-box.clientHeight;
    }
    function pick(m){
      if(!m || field.disabled || field.readOnly)return;
      const token='@'+mentionToken(m,members);
      const suffix=field.value.slice(end);
      field.setRangeText(token+(/^\s/.test(suffix)?'':' '),start,end,'end');
      if(/^\s/.test(suffix))field.setSelectionRange(start+token.length+1,start+token.length+1);
      hide();
      field.focus({preventScroll:true});
      field.dispatchEvent(new Event('input',{bubbles:true}));
    }
    function update(){
      if(composing||field.disabled||field.readOnly||field.selectionStart!==field.selectionEnd)return hide();
      end=field.selectionStart;
      const before=field.value.slice(0,end);
      start=Math.max(before.lastIndexOf('@'),before.lastIndexOf('＠'));
      if(start<0||/[\w.]/.test(before[start-1]||''))return hide();
      const query=before.slice(start+1).toLowerCase();
      if(/[\r\n]/.test(query)||/\s$/.test(query)||query.length>80)return hide();
      results=members.filter(m=>[m.name,m.roleName,m.engineLabel,m.engineId].some(x=>x?.toLowerCase().includes(query)));
      if(!results.length)return hide();
      results.sort((a,b)=>Number(b.name.toLowerCase().startsWith(query))-Number(a.name.toLowerCase().startsWith(query)));
      box.replaceChildren(...results.map((m,i)=>el('div',{class:'gc-member-option',role:'option',id:id+'-'+i,
        onmousedown:e=>e.preventDefault(),onclick:()=>pick(m)},
        avatar(m,{size:26}),el('b',{text:mentionToken(m,members)}),
        el('small',{text:[m.roleName,m.engineLabel].filter(Boolean).join(' · ')}))));
      box.hidden=false;
      field.setAttribute('aria-expanded','true');
      select(0);
    }
    field.addEventListener('input',update);
    field.addEventListener('click',update);
    field.addEventListener('compositionstart',()=>{composing=true;hide();});
    field.addEventListener('compositionend',()=>{composing=false;update();});
    field.addEventListener('blur',hide);
    field.addEventListener('keydown',e=>{
      if(box.hidden||composing||e.isComposing||e.keyCode===229||e.shiftKey)return;
      if(['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return hide();
      if(!['Enter','Tab','Escape','ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();e.stopImmediatePropagation();
      if(e.key==='Escape')hide();
      else if(e.key==='Enter'||e.key==='Tab')pick(results[index]);
      else select(index+(e.key==='ArrowDown'?1:-1));
    });
    return box;
  }

  function renderMdSafe(target, text) {
    if (window.marked && window.DOMPurify) {
      target.innerHTML = window.DOMPurify.sanitize(window.marked.parse(String(text || '')),{
        ALLOWED_TAGS:['p','br','b','strong','em','i','pre','code','ul','ol','li','blockquote','hr','h1','h2','h3','table','thead','tbody','tr','td','th'],
        ALLOWED_ATTR:[],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false
      });
    } else {
      target.textContent = String(text || '');
    }
  }

  // 每个协作者 / 模型自己的品牌 logo（复用 logos.js）
  const AGENT_BRAND = { codex: 'codex', codebuddy: 'codebuddy', zcode: 'zhipu', cursor: 'cursor', 'cursor-agent': 'cursor', gemini: 'gemini', agy: 'antigravity', claude: 'claude', 'claude-window': 'claude' };
  function modelBrand(id) {
    const s = String(id || '').toLowerCase();
    const rules = [[/agnes/, 'agnes'], [/glm|zhipu|bigmodel|cogview|zcode/, 'zhipu'], [/grok|xai/, 'grok'], [/deepseek/, 'deepseek'], [/kimi|moonshot/, 'kimi'], [/claude|opus|sonnet|haiku|anthropic/, 'claude'], [/gemini|antigravity|agy/, 'gemini'], [/minimax/, 'minimax'], [/hunyuan|^hy\d|tencent/, 'hunyuan'], [/step/, 'stepfun'], [/mimo|xiaomi/, 'xiaomimimo'], [/codebuddy/, 'codebuddy'], [/cursor/, 'cursor'], [/codex/, 'codex'], [/gpt|^o\d|openai/, 'openai']];
    for (const [re, b] of rules) if (re.test(s)) return b;
    return null;
  }
  function brandOf(x) {
    if (!x) return null;
    if (x.engineType === 'claude') return 'claude';
    const model = String(x.engineLabel || x.name || '').split(' · ').pop();
    if (model && (x.engineLabel || x.name || '').includes(' · ') && modelBrand(model)) return modelBrand(model);
    if (x.engineType === 'agent' && AGENT_BRAND[x.engineId]) return AGENT_BRAND[x.engineId];
    return modelBrand(x.engineId) || modelBrand(x.engineLabel) || modelBrand(x.name);
  }
  let nextAvatarId = 0;
  function avatar(x, { size = 34, cls = '' } = {}) {
    const brand = brandOf(x);
    const svg = brand && window.LOGOS && window.LOGOS[brand];
    const color = x?.color || '#64748b';
    const node = el('span', { class: `gc-avatar${cls ? ' ' + cls : ''}${svg ? '' : ' is-initial'}`, style: { width: size + 'px', height: size + 'px', '--gc-c': color }, 'aria-hidden': 'true' });
    if (svg) {
      // A gradient in a collapsed roster cannot paint the same logo in a message.
      const prefix = 'gc-avatar-' + (++nextAvatarId) + '-';
      node.innerHTML = svg.replace(/id="([^"]+)"/g, 'id="' + prefix + '$1"')
        .replace(/url\(#([^)]*)\)/g, 'url(#' + prefix + '$1)')
        .replace(/href="#([^"]+)"/g, 'href="#' + prefix + '$1"');
    }
    else node.textContent = String(x?.name || x?.senderName || '?').trim().slice(0, 1).toUpperCase();
    return node;
  }
  function userAvatar(size = 34) {
    return el('span', { class: 'gc-avatar is-user-av', style: { width: size + 'px', height: size + 'px' }, 'aria-hidden': 'true', text: '我' });
  }
  async function copyText(api, text) {
    const value = String(text || '');
    try {
      if (api?.copy) { await api.copy(value); return true; }
    } catch {}
    try { await navigator.clipboard.writeText(value); return true; } catch { return false; }
  }

  function createGroupChatView({ api, getWorkspace, openModal, confirmDialog, toast, renderMarkdown = renderMdSafe, renderOutputAction, renderInto, onClose }) {
    const root = document.getElementById('group-chat-view');
    if (!root) return { open: () => {}, close: () => {} };

    const docked = root.classList.contains('group-dock');
    const st = {
      open: false,
      groups: [],
      roles: [],
      engines: [],
      activeId: null,
      messages: [],
      mentionsByGroup: new Map(),
      runningStatus: '',
      busy: false,
      dispatchGroups: new Set(),
      taskDrafts: new Map(),
      attachments: new Map(),
      uploading: new Set(),
      dictation: null,
      drafts: new Map(),
      truncated: false,
      typing: null,       // { memberId, senderName, state, text }
      seen: new Set(),    // 已经出现过的消息（只给新消息播入场动画）
      seenGroup: null,
    };

    const STATUS_TEXT = {
      pending: '等待执行',
      running: '执行中…',
      done: '已完成',
      error: '失败',
      interrupted: '已中断',
    };

    const PLAN_STATUS_TEXT = {
      proposed: '待你拍板',
      running: '正在执行方案…',
      done: '全部执行完毕',
      partial: '部分任务完成（有报错）',
      cancelled: '已手动中断',
    };

    function activeGroup() {
      return st.groups.find((g) => g.id === st.activeId) || null;
    }

    let refreshGeneration = 0, selectedId = null;
    function applySnapshot(snapshot) {
      if (Array.isArray(snapshot)) {
        st.messages = snapshot;
        st.truncated = false;
      } else {
        st.messages = snapshot.messages;
        st.truncated = snapshot.truncated === true;
        st.awaitingApproval=!!snapshot.awaitingApproval;
        st.busy = snapshot.running === true;
        st.runningStatus = snapshot.awaitingApproval ? tr('请在电脑上确认或拒绝本次请求。') : st.busy ? tr('执行中…') : '';
        st.typing = null;
      }
    }
    async function refreshAll(selectId = st.activeId, knownGroups) {
      selectedId = selectId;
      const generation = ++refreshGeneration;
      const [groups, roles, engines] = await Promise.all([
        knownGroups || api.groupList(), api.groupRolesList(), api.groupEngines(),
      ]);
      if (generation !== refreshGeneration || !st.open) return;
      const list = Array.isArray(groups) ? groups : [];
      const id = list.some(group => group.id === selectId) ? selectId : list[0]?.id || null;
      const snapshot = id ? await (api.groupSnapshot || api.groupMessages)(id) : [];
      if (generation !== refreshGeneration || !st.open) return;
      st.groups = list;
      for (const saved of [st.drafts, st.mentionsByGroup, st.dispatchGroups, st.attachments, st.taskDrafts]) {
        for (const key of saved.keys()) if (!list.some(group => group.id === key)) saved.delete(key);
      }
      st.roles = Array.isArray(roles) ? roles : [];
      st.engines = Array.isArray(engines) ? engines : [];
      if (id !== st.activeId) { cancelDictation(); st.busy = false; st.typing = null; st.runningStatus = ''; }
      selectedId = st.activeId = id;
      applySnapshot(snapshot);
      render();
    }

    // Remote clients receive bounded snapshots through the paired computer.
    async function syncMessages() {
      if (!st.open || !st.activeId) return;
      const generation = refreshGeneration;
      const snapshot = await api.groupMessages(st.activeId);
      if (!st.open || generation !== refreshGeneration) return;
      if (!!snapshot.awaitingApproval===!!st.awaitingApproval && snapshot.running === st.busy && !!snapshot.truncated === st.truncated && JSON.stringify(snapshot.messages) === JSON.stringify(st.messages)) return;
      const previous = st.messages, wasBusy = st.busy, truncated = st.truncated;
      applySnapshot(snapshot);
      if (wasBusy !== st.busy || truncated !== st.truncated) render();
      else updateFeed(previous);
    }

    async function refreshGroups() {
      if (!st.open) return;
      const generation = refreshGeneration;
      const groups = await api.groupList();
      if (!st.open || generation !== refreshGeneration) return;
      const config = list => JSON.stringify(list, (key, value) => key === 'updatedAt' ? undefined : value);
      if (config(groups) !== config(st.groups)) await refreshAll(selectedId, groups);
      else await syncMessages();
    }

    function recommendRoleForEngine(engine) {
      if (engine.engineType === 'claude') return st.roles.find((r) => r.id === 'ceo-pm') || st.roles[0];
      if (engine.engineType === 'image') return st.roles.find((r) => r.id === 'visual-designer') || st.roles[0];
      if (engine.engineId === 'codex') return st.roles.find((r) => r.id === 'fullstack-dev') || st.roles[0];
      if (engine.engineType === 'agent') return st.roles.find((r) => r.id === 'fullstack-dev') || st.roles[0];
      return st.roles.find((r) => r.id === 'architect') || st.roles[0];
    }

    async function ensureCatalog() {
      if (st.engines.length && st.roles.length) return;
      const [roles, engines] = await Promise.all([api.groupRolesList(), api.groupEngines()]);
      st.roles = Array.isArray(roles) ? roles : [];
      st.engines = Array.isArray(engines) ? engines : [];
    }
    async function openGroupModal(existing = null) {
      try { await ensureCatalog(); } catch (e) { toast(e?.message || tr('读取协作者列表失败')); return; }
      if (!st.engines.length) { toast(tr('还没有可用的协作者，请先在协作中心启用助手或模型')); return; }
      const nameInput = el('input', { class: 'text-input', value: existing?.name || '产品研发协作群', placeholder: tr('例如 官网上线项目群') });
      const topicInput = el('input', { class: 'text-input', value: existing?.topic || '', placeholder: tr('可选：这个群长期围绕的项目目标') });
      const cwdInput = el('input', { class: 'text-input', value: existing?.cwd || getWorkspace() || '', placeholder: tr('工作区路径') });
      const isolateInput = docked && !existing && api.groupCreateIsolated ? el('input', {type:'checkbox', class:'gc-create-isolated'}) : null;
      const modeSel = el('select', { class: 'select' },
        el('option', { value: 'confirm', text: tr('讨论出方案后等我点确认再动手') }),
        el('option', { value: 'auto', text: tr('讨论出方案后直接自动开工') })
      );
      modeSel.value = existing?.executionMode || 'confirm';
      const saveQuota=el('input',{type:'checkbox'});
      saveQuota.checked=existing ? existing.saveClaudeQuota===true : true;
      const roundsSel = el('select', { class: 'select' },
        el('option', { value: '1', text: tr('1 轮快速讨论（省额度）') }),
        el('option', { value: '2', text: tr('2 轮深度互评讨论') })
      );
      roundsSel.value = String(existing?.rounds || 1);

      const sameEngine=(m,eng)=>m.engineType===eng.engineType&&m.engineId===eng.engineId;
      const members=existing?.members||[];
      const entries=members.map(m=>({matched:m,eng:st.engines.find(e=>sameEngine(m,e))||{...m,name:m.name+tr('（暂不可用）')}}));
      for(const eng of st.engines)if(!members.some(m=>sameEngine(m,eng)))entries.push({eng});
      const drafts = entries.map(({eng,matched}) => {
        const recRole = recommendRoleForEngine(eng);
        const roleId = matched?.roleId || recRole?.id || st.roles[0]?.id || 'fullstack-dev';
        const roleObj = st.roles.find((r) => r.id === roleId) || st.roles[0];
        return {
          engine: eng,
          selected: existing ? Boolean(matched) : (eng.engineType === 'claude' || eng.engineId === 'codex' || st.engines.indexOf(eng) < 3),
          memberId: matched?.id || '',
          name: matched?.name || eng.name.split(' · ')[0],
          roleId,
          isLeader: matched ? matched.isLeader : (eng.engineType === 'claude'),
          canWrite: matched ? matched.canWrite !== false : eng.canWrite,
          canGenerateImage: matched ? matched.canGenerateImage : eng.canGenerateImage,
          customPrompt: matched?.customPrompt ?? roleObj?.prompt ?? '',
        };
      });

      const membersBox = el('div', { class: 'gc-modal-stack' });
      const drawDrafts = () => {
        membersBox.replaceChildren();
        drafts.forEach((d, idx) => {
          const chk = el('input', { type: 'checkbox' });
          chk.checked = d.selected;
          chk.addEventListener('change', () => { d.selected = chk.checked; });

          const nick = el('input', { class: 'text-input', style: { width: '140px' }, value: d.name, placeholder: tr('成员称呼') });
          nick.addEventListener('input', () => { d.name = nick.value; });

          const roleSel = el('select', { class: 'select gc-role-select', 'aria-label': tr('分工角色'), style: { width: '180px' } },
            ...st.roles.map((r) => el('option', { value: r.id, text: r.badge ? `${r.name}（${r.badge}）` : r.name }))
          );
          roleSel.value = d.roleId;

          const leaderRadio = el('input', { type: 'radio', name: 'gc-leader-pick' });
          leaderRadio.checked = d.isLeader;
          leaderRadio.addEventListener('change', () => {
            if (!leaderRadio.checked) return;
            drafts.forEach((x, j) => { x.isLeader = (j === idx); });
            d.selected = true;
            chk.checked = true;
          });

          const promptArea = el('textarea', { class: 'gc-member-prompt', placeholder: tr('定义这位协作者负责做什么、怎么发言、有什么禁忌…') });
          promptArea.value = d.customPrompt;
          promptArea.addEventListener('input', () => { d.customPrompt = promptArea.value; });

          roleSel.addEventListener('change', () => {
            d.roleId = roleSel.value;
            const picked = st.roles.find((r) => r.id === d.roleId);
            if (picked) {
              d.customPrompt = picked.prompt;
              promptArea.value = picked.prompt;
            }
          });

          membersBox.append(
            el('div', { class: 'gc-member-row' },
              el('div', { class: 'gc-member-top' },
                chk,
                avatar({ ...d.engine, color: (st.roles.find((r) => r.id === d.roleId) || {}).color }, { size: 26 }),
                el('b', { text: d.engine.name }),
                nick,
                roleSel,
                el('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', marginLeft: 'auto' } },
                  leaderRadio,
                  tr('设为主控/CEO')
                )
              ),
              docked ? el('details', {class:'gc-prompt-details'},
                el('summary', {text:tr('角色说明')}), promptArea
              ) : el('div', { class: 'hint', text: d.engine.desc }),
              docked ? null : promptArea
            )
          );
        });
      };
      drawDrafts();

      let closeFn = () => {};
      const saveBtn = el('button', {
        class: 'btn primary',
        text: existing ? tr('保存群设置') : tr('创建群聊'),
        onclick: async () => {
          const picked = drafts.filter((d) => d.selected).map((d) => {
            const roleObj = st.roles.find((r) => r.id === d.roleId) || st.roles[0];
            return {
              ...(d.memberId ? { id: d.memberId } : {}),
              name: d.name.trim() || d.engine.name,
              engineType: d.engine.engineType,
              engineId: d.engine.engineId,
              engineLabel: d.engine.name,
              roleId: d.roleId,
              roleName: roleObj?.name || d.roleId,
              color: roleObj?.color || '#64748b',
              customPrompt: d.customPrompt.trim(),
              isLeader: d.isLeader,
              canWrite: d.canWrite,
              canGenerateImage: d.canGenerateImage,
            };
          });
          if (!picked.length) return toast(tr('请至少勾选 1 位群成员'));
          const input = {
            name:nameInput.value, topic:topicInput.value, cwd:cwdInput.value,
            executionMode:modeSel.value, saveClaudeQuota:saveQuota.checked, rounds:Number(roundsSel.value), members:picked,
          };
          saveBtn.disabled = true;
          try {
            if (existing) {
              await api.groupUpdate(existing.id, input);
              closeFn();
              await refreshAll(existing.id);
              toast(tr('群聊成员与分工已保存'));
            } else {
              const created = isolateInput?.checked ? await api.groupCreateIsolated(input) : await api.groupCreate(input);
              closeFn();
              await refreshAll(created.id);
              toast(tr('新群聊已创建，现在可以发需求开始讨论'));
            }
          } catch (e) {
            saveBtn.disabled = false;
            toast(e?.message || tr('保存失败'));
          }
        },
      });

      const body = el('div', { class: 'gc-modal-stack' },
        el('div', { class: 'set-card', style: { padding: '12px', display: 'flex', flexDirection: 'column', gap: '10px' } },
          el('label', { class: 'field' }, el('span', { text: tr('群聊名称') }), nameInput),
          el('label', { class: 'field' }, el('span', { text: tr('项目背景说明') }), topicInput),
          el('label', { class: 'field' }, el('span', { text: tr('关联工作区（代码/图片落地目录）') }), cwdInput),
          el('label',{},saveQuota,tr('省 Claude 额度，优先让其他成员讨论，Claude 负责汇总和验收')),
          isolateInput ? el('label', {}, isolateInput, tr('使用独立 Git 工作区（需要干净的仓库）')) : null,
          el('div', { class: 'gc-execution-options' },
            el('label', { class: 'field' }, el('span', { text: tr('执行方式') }), modeSel),
            el('label', { class: 'field' }, el('span', { text: tr('讨论轮数') }), roundsSel)
          )
        ),
        el('div', { class: 'hint', text: tr('勾选参会助手或模型，指定他们的分工角色（每个角色都可以直接改写下面的分工提示词），并选 1 位主控（推荐 Claude 做 CEO）。') }),
        membersBox,
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
          el('button', { class: 'btn', text: tr('取消'), onclick: () => closeFn() }),
          saveBtn
        )
      );
      closeFn = openModal(() => (existing ? tr('管理群成员与分工') : tr('新建 AI 协作群聊')), body, { width: 780 });
    }

    function openRolesModal() {
      const body = el('div', { class: 'gc-modal-stack' });
      const drawRoles = () => {
        body.replaceChildren(
          el('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' } },
            el('span', { class: 'hint', text: tr('选择分工模板可编辑提示词，也可以新增自定义角色。') }),
            el('div', { style: { display: 'flex', gap: '8px' } },
              el('button', {
                class: 'chip-btn',
                text: tr('恢复默认提示词'),
                onclick: async () => {
                  st.roles = await api.groupRolesReset();
                  drawRoles();
                  toast(tr('已恢复内置角色默认提示词'));
                },
              }),
              el('button', {
                class: 'btn primary',
                text: tr('新增自定义角色'),
                onclick: () => editSingleRole(null, drawRoles),
              })
            )
          ),
          el('div', { class: 'gc-role-grid' },
            ...st.roles.map((r) => el('div', { class: 'gc-role-card' },
              el('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
                el('span', { class: 'gc-badge-dot', style: { background: r.color } }),
                el('b', { text: r.name }),
                el('span', { class: 'gc-role-tag', style: { background: r.color, marginLeft: 'auto' }, text: r.badge })
              ),
              el('div', { class: 'hint', text: (r.capabilities || []).join(' · ') }),
              el('div', { class: 'hint', style: { maxHeight: '72px', overflow: 'hidden' }, text: r.prompt }),
              el('div', { style: { display: 'flex', gap: '6px', marginTop: 'auto' } },
                el('button', { class: 'chip-btn', text: tr('编辑提示词'), onclick: () => editSingleRole(r, drawRoles) }),
                !r.builtin ? el('button', {
                  class: 'chip-btn',
                  text: tr('删除'),
                  onclick: async () => {
                    const res = await api.groupRolesDelete(r.id);
                    st.roles = res.roles;
                    drawRoles();
                  },
                }) : null
              )
            ))
          )
        );
      };
      drawRoles();
      openModal(() => tr('角色分工与提示词模板库'), body, { width: 800 });
    }

    function editSingleRole(role, onDone) {
      const nameInput = el('input', { class: 'text-input', value: role?.name || '', placeholder: tr('例如 小红书爆款操盘手') });
      const badgeInput = el('input', { class: 'text-input', value: role?.badge || '协作专家', placeholder: tr('例如 爆款文案') });
      const capsInput = el('input', { class: 'text-input', value: (role?.capabilities || []).join('，'), placeholder: tr('逗号分隔，如：脚本，标题，审核') });
      const promptInput = el('textarea', { class: 'gc-member-prompt', style: { minHeight: '160px' }, placeholder: tr('写清楚这个角色负责做什么、交付什么标准、用什么风格回答…') });
      promptInput.value = role?.prompt || '';
      let closeFn = () => {};
      const box = el('div', { class: 'gc-modal-stack' },
        el('label', { class: 'field' }, el('span', { text: tr('角色名称') }), nameInput),
        el('label', { class: 'field' }, el('span', { text: tr('短标签') }), badgeInput),
        el('label', { class: 'field' }, el('span', { text: tr('擅长能力') }), capsInput),
        el('label', { class: 'field' }, el('span', { text: tr('角色提示词') }), promptInput),
        el('div', { style: { display: 'flex', justifyContent: 'flex-end', gap: '8px' } },
          el('button', { class: 'btn', text: tr('取消'), onclick: () => closeFn() }),
          el('button', {
            class: 'btn primary',
            text: tr('保存角色'),
            onclick: async () => {
              if (!nameInput.value.trim() || !promptInput.value.trim()) return toast(tr('角色名称和提示词不能为空'));
              st.roles = await api.groupRolesSave({
                ...(role?.id ? { id: role.id } : {}),
                name: nameInput.value.trim(),
                badge: badgeInput.value.trim(),
                capabilities: capsInput.value,
                prompt: promptInput.value.trim(),
              });
              closeFn();
              onDone?.();
              toast(tr('角色模板已保存'));
            },
          })
        )
      );
      closeFn = openModal(() => (role ? tr('编辑角色提示词') : tr('新增角色模板')), box, { width: 600 });
    }

    function workAvailable() {
      return api.groupWorkAvailable?.() !== false;
    }

    async function runPlan(group, payload) {
      if (st.busy) return;
      st.busy = true;
      render();
      try {
        await api.groupExecutePlan({ groupId: group.id, ...payload });
      } catch (error) {
        toast(error?.message || tr('执行方案失败'));
      } finally {
        if (st.open && selectedId === group.id && st.activeId === group.id) {
          st.busy = false;
          await refreshAll(group.id);
        }
      }
    }

    function renderEvidence(evidence, reviewer, group, reviewText, authorId) {
      if (!evidence && !reviewer) return null;
      const matches = (group.members || []).filter(member => member.name === reviewer);
      const selfReview = matches.length === 1 && (group.members.length === 1 || matches[0].id === authorId);
      return el('div', { class: 'gc-evidence' },
        evidence ? el('b', {text:evidence.passed ? tr('验证通过') : tr('验证未通过')}) : null,
        evidence?.reason ? el('div', {text:evidence.reason}) : null,
        ...(evidence?.files || []).map(file => el('div', { class: 'gc-art-path' },
          file.path, file.status ? ' · ' + file.status : '', file.status !== 'deleted' ? renderOutputAction?.(file.path, group) : null)),
        ...(evidence?.tests || []).map(test => el('div', { class: 'gc-evidence-test' },
          el('code', { text: test.command }),
          el('span', { text: tr('退出码 {code}', {code: test.code ?? '—'}) }),
          test.output ? el('pre', {text: test.output}) : null)),
        reviewer ? el('div', { text: tr('审核人：{name}', {name: reviewer}) + (selfReview ? ' · ' + tr('本人自查') : '') }) : null,
        reviewText ? el('div', {class:'gc-task-result', text:reviewText}) : null
      );
    }

    function renderPlanCard(msg, group) {
      const plan = msg.plan;
      const direct = plan.type === 'direct' || plan.type === 'discussion';
      const authors = new Set((plan.tasks || []).filter(t => ['code','image'].includes(t.kind)).map(t => t.memberId));
      const authorId = authors.size === 1 ? [...authors][0] : null;
      const canRun = (!direct && ['proposed','cancelled','partial'].includes(plan.status)) || (direct && plan.status === 'proposed' && !st.busy);
      const approveBtn = canRun ? el('button', {
        class: 'btn primary',
        text: plan.status === 'proposed' ? tr('批准方案并开始执行') : tr('继续执行方案'),
        disabled: st.busy,
        onclick: () => runPlan(group, { messageId: msg.id }),
      }) : null;

      return el('div', { class: 'gc-plan' },
        el('div', { class: 'gc-plan-head' },
          el('div', { class: 'gc-plan-title', text: (plan.type === 'discussion' ? tr('讨论进度') : direct ? tr('点名任务') : tr('可执行分工方案')) + ' · ' + tr(PLAN_STATUS_TEXT[plan.status] || plan.status) }),
          approveBtn
        ),
        plan.summary ? el('div', {class:'gc-plan-summary', text: plan.summary}) : null,
        el('div', { class: 'gc-plan-tasks' }, ...(plan.tasks || []).map(t => {
          const retryable = workAvailable() && direct && (['error', 'interrupted'].includes(t.status) || (t.status === 'pending' && ['partial','cancelled'].includes(plan.status)));
          const select = retryable ? el('select', { class: 'select', 'aria-label': tr('执行成员'), disabled: st.busy },
            ...(group.members || []).map(m => el('option', { value: m.id, selected: m.id === t.memberId, text: m.name }))) : null;
          return el('div', {class:'gc-task-row', 'data-task-id':t.id},
            el('div', {class:'gc-task-top'},
              el('b', {text:t.memberName}), el('span', {class:'gc-task-title', text:t.title}),
              el('span', {class:'gc-task-status ' + t.status, text:tr(STATUS_TEXT[t.status] || t.status)})),
            el('details', { class:'gc-task-details', 'data-detail-key':'task-' + msg.id + '-' + t.id },
              el('summary', {text:tr('执行详情')}),
              el('div', {class:'gc-task-desc', text:t.prompt}),
              t.resultText ? el('div', {class:'gc-task-result', text:t.resultText}) : null,
              t.outputPath ? el('div', {class:'gc-art-path'}, tr('目标文件：') + t.outputPath,
                t.status === 'done' ? renderOutputAction?.(t.outputPath, group) : null) : null,
              ...(t.artifacts || []).filter(a => a.relPath && a.relPath !== t.outputPath).map(a =>
                el('div', {class:'gc-art-path'}, a.relPath, renderOutputAction?.(a.relPath, group))),
              renderEvidence(t.evidence, t.reviewer, group, t.reviewText, t.implementation?.memberId || t.authorId)),
            retryable ? el('div', {class:'gc-task-retry'}, select,
              el('button', {class:'chip-btn', text:tr('重试 / 改派'), disabled:st.busy,
                onclick:() => runPlan(group, {messageId:msg.id, taskId:t.id, memberId:select.value})})) : null
          );
        })),
        plan.evidence || plan.reviewer ? el('details', {'data-detail-key':'evidence-' + msg.id},
          el('summary',{text:tr('验证与审核')}), renderEvidence(plan.evidence, plan.reviewer, group, plan.reviewText, authorId)) : null
      );
    }

    function memberOf(g, id) {
      return (g?.members || []).find((x) => x.id === id) || null;
    }

    function renderMessage(m, g) {
      const isNew = !st.seen.has(m.id);
      st.seen.add(m.id);
      const body = el('div', { class: 'gc-msg-body' });
      renderMarkdown(body, m.text, g);
      const arts = Array.isArray(m.artifacts) && m.artifacts.length
        ? el('div', { class: 'gc-artifacts' }, ...m.artifacts.map((a) => el('div', null,
          api.localArtifacts !== false && a.type === 'image' && a.path ? el('img', { class: 'gc-art-img', src: 'file://' + encodeURI(a.path).replace(/#/g, '%23').replace(/\?/g, '%3F') }) : null,
          el('div', { class: 'gc-art-path' }, a.relPath || a.path || '', renderOutputAction?.(a.relPath, g))
        )))
        : null;
      const copyBtn = el('button', {
        class: 'gc-copy',
        title: tr('复制这条消息'),
        'aria-label': tr('复制这条消息'),
        text: tr('复制'),
        onclick: async (e) => {
          const btn = e.currentTarget;
          const ok = await copyText(api, m.text);
          btn.textContent = ok ? tr('已复制') : tr('复制失败');
          btn.classList.toggle('done', ok);
          setTimeout(() => { btn.textContent = tr('复制'); btn.classList.remove('done'); }, 1400);
        },
      });
      const member = memberOf(g, m.memberId);
      const who = member || { name: m.senderName, color: m.color, engineLabel: m.engineLabel, engineId: m.engineLabel };
      const isUser = m.role === 'user';
      const engine = (m.engineLabel || '').split(' · ').filter(part => part !== m.senderName).join(' · ');
      const bubble = el('div', { class: `gc-msg is-${m.role}${m.kind === 'error' ? ' is-error' : ''}`, style: { '--gc-c': m.color || '#64748b' } },
        el('div', { class: 'gc-msg-head' },
          el('span', { class: 'gc-sender', text: isUser ? tr('我（老板）') : m.senderName }),
          m.roleName ? el('span', { class: 'gc-role-tag', style: { background: m.color || '#64748b' }, text: m.roleName }) : null,
          engine && !isUser ? el('span', { class: 'gc-engine-tag', text: engine }) : null,
          el('span', { class: 'gc-time', text: new Date(m.createdAt || Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) }),
          copyBtn,
          workAvailable() && api.groupDeleteMessage ? el('details', {class:'gc-message-menu', 'data-detail-key':'menu-' + m.id},
            el('summary', {'aria-label':tr('消息操作'), text:'⋯'}),
            el('button', {class:'chip-btn', text:tr('删除这条消息'), disabled:st.busy, onclick:async () => {
              if (!(await confirmDialog(() => tr('删除这条消息'), () => tr('确定从群聊记录中删除这条消息吗？'), () => tr('删除'), true))) return;
              try {
                await api.groupDeleteMessage(g.id, m.id);
                if (st.open && selectedId === g.id && st.activeId === g.id) await refreshAll(g.id);
              } catch (error) { toast(error?.message || tr('操作失败')); }
            }})) : null
        ),
        !m.text ? null : !isUser && (m.kind === 'execution' || m.kind === 'plan' || String(m.text || '').length > 320)
          ? el('details', {'data-detail-key':'message-' + m.id, class:'gc-message-details'},
            el('summary', {text: String(m.text || '').trim().split('\n').find(Boolean)?.replace(/^[#*\s]+|[*\s]+$/g, '').slice(0, 90) || tr('查看全文')}), body)
          : body,
        arts,
        ...(isUser ? m.attachments || [] : []).map(a => el('div', {class:'gc-art-path'}, a.name || a.relPath, renderOutputAction?.(a.relPath, g))),
        m.plan ? renderPlanCard(m, g) : null
      );
      return el('div', { class: `gc-row${isUser ? ' is-user' : ''}${isNew ? ' gc-anim-in' : ''}`, 'data-id': m.id },
        isUser ? userAvatar() : avatar(who),
        bubble
      );
    }

    // The card survives switching groups and phone reconnects, unlike transient typing events.
    function replying() {
      const card = st.messages.findLast(m => m.plan?.status === 'running' &&
        ['discussion','direct'].includes(m.plan.type));
      const active = new Map();
      for (const task of card?.plan.tasks || []) {
        if (task.status === 'running') active.set(task.memberId, task.memberName);
      }
      if (!card && st.typing && st.typing.state !== 'queued') active.set(st.typing.memberId, st.typing.senderName);
      const names = [...active.values()];
      const label = names.length > 1 ? tr('{count} 人同时处理中 · {names}',{count:names.length,names:names.join('、')})
        : names.length && card ? tr('{name} 正在处理…',{name:names[0]}) : st.runningStatus;
      return {active,label,showTyping:st.typing && !card && st.typing.state !== 'queued'};
    }

    function renderTyping(g) {
      const t = st.typing;
      const member = memberOf(g, t.memberId) || { name: t.senderName };
      return el('div', { class: 'gc-row gc-typing-row gc-anim-in', 'data-typing': '1' },
        avatar(member, { cls: 'is-speaking' }),
        el('div', { class: 'gc-msg gc-typing', style: { '--gc-c': member.color || '#64748b' } },
          el('div', { class: 'gc-msg-head' }, el('span', { class: 'gc-sender', text: member.name || t.senderName || '' })),
          el('div', { class: 'gc-typing-line' },
            el('span', { class: 'gc-dots' }, el('i'), el('i'), el('i')),
            el('span', { class: 'gc-typing-text', text: t.text || '' })
          )
        )
      );
    }

    function updateProgress(box) {
      const {active,label,showTyping} = replying();
      const bar = root.querySelector('.gc-status-bar');
      if (bar) bar.textContent = label;
      for (const badge of root.querySelectorAll('.gc-badge[data-member]')) {
        badge.classList.toggle('is-active',active.has(badge.dataset.member));
      }
      if (showTyping) box.append(renderTyping(activeGroup()));
    }

    function updateTypingInPlace() {
      const box = root.querySelector('.gc-messages');
      if (!box) return;
      const follow = atBottom(box);
      box.querySelector('[data-typing]')?.remove();
      updateProgress(box);
      if (follow) box.scrollTop = box.scrollHeight;
    }

    function updateFeed(previous) {
      const group = activeGroup();
      const box = root.querySelector('.gc-messages');
      if (!box || !previous.length || !st.messages.length) return render();
      const follow = atBottom(box);
      const anchor = follow ? null : [...box.querySelectorAll('.gc-row[data-id]')].find(row => row.getBoundingClientRect().bottom > box.getBoundingClientRect().top);
      const anchorTop = anchor?.getBoundingClientRect().top;
      const before = new Map(previous.map(message => [message.id, message]));
      const rows = new Map([...box.querySelectorAll('.gc-row[data-id]')].map(row => [row.dataset.id, row]));
      box.querySelector('[data-typing]')?.remove();
      for (const message of st.messages) {
        const row = rows.get(message.id);
        if (!row) box.append(renderMessage(message, group));
        else if (before.get(message.id) !== message && JSON.stringify(before.get(message.id)) !== JSON.stringify(message)) {
          const revised = renderMessage(message, group);
          const opened = new Set([...row.querySelectorAll('details[open]')].map(node => node.dataset.detailKey));
          for (const details of revised.querySelectorAll('details')) details.open = opened.has(details.dataset.detailKey);
          row.replaceWith(revised);
        }
        rows.delete(message.id);
      }
      for (const row of rows.values()) row.remove();
      updateProgress(box);
      if (follow) box.scrollTop = box.scrollHeight;
      else if (anchor) {
        const target = anchor.isConnected ? anchor : [...box.querySelectorAll('.gc-row[data-id]')].find(row => row.dataset.id === anchor.dataset.id);
        if (target) box.scrollTop += target.getBoundingClientRect().top - anchorTop;
      }
    }

    function atBottom(box) {
      return box.scrollHeight - box.scrollTop - box.clientHeight <= 8;
    }

    function cancelDictation() {
      const session = st.dictation;
      st.dictation = null;
      session?.stop?.(true);
    }

    async function toggleDictation(group) {
      if (st.dictation) {
        st.dictation.stop?.(false);
        return;
      }
      const session = { stop:null, base:st.drafts.get(group.id) || '' };
      st.dictation = session;
      render();
      const end = () => {
        if (st.dictation !== session) return;
        st.dictation = null;
        render();
      };
      try {
        const stop = await api.groupDictate(text => {
          if (st.dictation !== session) return;
          const value = session.base + text;
          st.drafts.set(group.id, value);
          const input = root.querySelector('.gc-input-box textarea');
          if (input) input.value = value;
        }, error => {
          if (st.dictation !== session) return;
          toast(error?.message || String(error || tr('语音输入失败')));
          end();
        }, end);
        if (st.dictation === session) session.stop = stop;
        else stop?.(true);
      } catch (error) {
        if (st.dictation === session) toast(error?.message || tr('语音输入失败'));
        end();
      }
    }

    async function attachFiles(group, files) {
      if (!files.length || st.uploading.has(group.id)) return;
      const selected = st.attachments.get(group.id) || [];
      if (selected.length + files.length > 10) return toast(tr('每条群消息最多添加 10 个附件'));
      st.uploading.add(group.id);
      render();
      try {
        const added = await api.groupAttach(group.id, files);
        if (st.groups.some(g => g.id === group.id)) {
          st.attachments.set(group.id, [...(st.attachments.get(group.id) || []), ...added]);
        }
      } catch (error) {
        toast(error?.message || tr('添加附件失败'));
      } finally {
        st.uploading.delete(group.id);
        if (st.activeId === group.id) render();
      }
    }

    async function removeGroupData(group, entireGroup) {
      if (st.busy) return;
      const title = entireGroup ? tr('删除群聊') : tr('清空群聊记录');
      const question = entireGroup ? tr('确定删除这个群聊及其历史讨论吗？') : tr('确定清空当前群聊的消息记录吗？成员配置保留。');
      if (!(await confirmDialog(() => title, () => question, () => entireGroup ? tr('删除') : tr('清空'), true))) return;
      try {
        if (entireGroup) await api.groupDelete(group.id);
        else await api.groupClear(group.id);
        if (st.open) await refreshAll(entireGroup && selectedId === group.id ? null : selectedId);
      } catch (error) {
        toast(error?.message || tr('操作失败'));
      }
    }

    function render() {
      if (!st.open) return;
      const g = activeGroup();
      const sameGroup = Boolean(g && root.dataset.groupId === g.id);
      const prevBox = sameGroup ? root.querySelector('.gc-messages') : null;
      const follow = !prevBox || atBottom(prevBox);
      const prevTop = prevBox?.scrollTop || 0;
      const reference = follow ? null : [...prevBox.querySelectorAll('.gc-row[data-id]')].find(row => row.getBoundingClientRect().bottom > prevBox.getBoundingClientRect().top);
      const distance = reference ? reference.getBoundingClientRect().top - prevBox.getBoundingClientRect().top : 0;
      const openDetails = new Set(sameGroup ? [...root.querySelectorAll('[data-detail-key][open]')].map(node => node.dataset.detailKey) : []);
      const focused = root.querySelector('.gc-input-box textarea');
      const selection = focused && document.activeElement === focused && st.seenGroup === g?.id
        ? [focused.selectionStart, focused.selectionEnd] : null;
      const side = docked ? null : el('aside', { class: 'gc-side' },
        el('div', { class: 'gc-side-actions' },
          el('button', { class: 'btn primary', text: tr('+ 新建协作群聊'), onclick: () => openGroupModal(null) }),
          api.groupRolesSave ? el('button', { class: 'btn', text: tr('角色提示词库'), onclick: () => openRolesModal() }) : null
        ),
        el('div', { class: 'gc-list' },
          ...(!st.groups.length
            ? [el('div', { class: 'hint', style: { padding: '12px 4px' }, text: tr('还没有建群，点上面按钮建一个多 AI 圆桌团队吧。') })]
            : st.groups.map((item) => el('button', {
              class: 'gc-group-item' + (item.id === st.activeId ? ' active' : ''),
              onclick: async () => {
                await refreshAll(item.id);
              },
            },
            el('div', { class: 'gc-group-title', text: item.name }),
            el('div', { class: 'gc-group-meta' },
              el('span', { class: 'gc-stack' }, ...(item.members || []).slice(0, 5).map((m) => avatar(m, { size: 18 }))),
              `${(item.members || []).length} ${tr('位成员')}`
            )
            )))
        )
      );

      let mainArea;
      if (!g) {
        mainArea = el('div', { class: 'gc-main' },
          el('div', { class: 'gc-empty' },
            el('h3', { text: docked ? tr('还没有群聊') : tr('多 AI 群聊圆桌 · 你当老板，Claude 当 CEO 带队干活') }),
            docked ? null : el('p', { text: tr('建群时可为每位成员选择协作角色。') }),
            el('button', { class: 'btn primary', text: tr('立即创建第一个群聊'), onclick: () => openGroupModal(null) })
          )
        );
      } else {
        const msgBox = el('div', { class: 'gc-messages', role: 'log', 'aria-live': 'polite' });
        if (st.seenGroup !== g.id) { st.seenGroup = g.id; st.seen = new Set(st.messages.map((m) => m.id)); }
        if (st.truncated) msgBox.append(el('p', {class:'hint',text:tr('这里只显示最近的群聊消息，完整记录保存在电脑上。')}));
        if (!st.messages.length) {
          msgBox.append(el('div', { class: 'gc-empty gc-anim-in' },
            el('div', { class: 'gc-empty-avatars' }, ...(g.members || []).slice(0, 6).map((m, i) => {
              const a = avatar(m, { size: 40 });
              a.style.animationDelay = (i * 90) + 'ms';
              return a;
            })),
            el('h3', { text: g.name }),
            el('p', { text: tr('发给全群，或点名一位成员。') })
          ));
        } else {
          for (const m of st.messages) msgBox.append(renderMessage(m, g));
        }
        const progress = replying();
        if (progress.showTyping) msgBox.append(renderTyping(g));

        const dispatch = workAvailable() && st.dispatchGroups.has(g.id);
        const mentions = st.mentionsByGroup.get(g.id) || new Set();
        st.mentionsByGroup.set(g.id, mentions);
        const taskDrafts = st.taskDrafts.get(g.id) || new Map();
        st.taskDrafts.set(g.id, taskDrafts);
        const pendingFiles = st.attachments.get(g.id) || [];
        const uploading = st.uploading.has(g.id);
        const textarea = el('textarea', {
          placeholder: dispatch ? tr('@成员 任务内容，可分别给多位成员派活') : tr('发送群消息…'),
          disabled: st.busy, readonly: Boolean(st.dictation),
        });
        textarea.value = st.drafts.get(g.id) || '';
        textarea.addEventListener('input', () => { if (textarea.value) st.drafts.set(g.id, textarea.value); else st.drafts.delete(g.id); });
        const picker=memberPicker(textarea,g.members);
        const selectionForDraft = () => {
          const {matches,unresolved} = parseMentions(textarea.value,g.members);
          const recipients = [...new Set([...mentions,...matches.map(x=>x.member.id)])];
          const missing = recipients.filter(id=>!g.members.some(m=>m.id===id));
          return {recipients,missing,unresolved};
        };
        const recipientLabel = () => {
          const {recipients,unresolved,missing} = selectionForDraft();
          if (unresolved || missing.length) return tr('请确认点名成员');
          if (!recipients.length) return dispatch ? tr('选择执行成员') : tr('发给全群');
          return '@ ' + g.members.filter(m=>recipients.includes(m.id)).map(m=>mentionToken(m,g.members)).join('、');
        };
        textarea.addEventListener('input', () => {
          const summary = root.querySelector('.gc-recipients summary');
          if (summary) summary.textContent = recipientLabel();
        });
        const sendCurrent = async () => {
          if (selectedId !== g.id || st.activeId !== g.id || st.busy || uploading || st.dictation) return;
          const original = textarea.value;
          let text = original.trim();
          const {recipients,unresolved,missing} = selectionForDraft();
          if (unresolved || missing.length) {
            toast(tr('点名未匹配到唯一成员，请从 @ 列表中选择'));
            return;
          }
          const assignments = dispatch ? recipients.flatMap(memberId => {
            const draft = taskDrafts.get(memberId);
            if (!draft?.kind && !draft?.prompt?.trim()) return [];
            return [{memberId, ...(draft.kind ? {kind:draft.kind} : {}), ...(draft.prompt?.trim() ? {prompt:draft.prompt.trim()} : {})}];
          }) : [];
          if (dispatch && !recipients.length) {
            toast(tr('请点名执行成员，或输入 @成员 和任务内容'));
            return;
          }
          if (!text && !pendingFiles.length) {
            if (!dispatch) return;
            if (assignments.filter(a=>a.prompt).length !== recipients.length) {
              toast(tr('请填写公共指令或为每位成员填写单独指令'));
              return;
            }
            text = tr('单独派活（{count} 人）',{count:recipients.length});
          }
          const previousMentions = [...mentions];
          mentions.clear();
          st.attachments.delete(g.id);
          st.drafts.delete(g.id);
          textarea.value = '';
          st.busy = true;
          st.runningStatus = dispatch ? tr('正在派发任务…') : tr('正在召集群成员开会讨论…');
          st.typing = null;
          render();
          try {
            await api.groupSend({groupId:g.id, text, mentionIds:recipients,
              ...(dispatch ? {dispatch:true} : {}), ...(assignments.length ? {assignments} : {}),
              ...(pendingFiles.length ? {attachments:pendingFiles.map(relPath => ({relPath}))} : {})});
            for (const memberId of recipients) taskDrafts.delete(memberId);
          } catch (e) {
            if (!st.drafts.has(g.id)) {
              st.drafts.set(g.id, original);
              for (const id of previousMentions) mentions.add(id);
            }
            if (pendingFiles.length && !st.attachments.has(g.id)) st.attachments.set(g.id, pendingFiles);
            toast(e?.message || tr('发送失败'));
          } finally {
            if (st.open && selectedId === g.id && st.activeId === g.id) {
              st.busy = false; st.runningStatus = ''; st.typing = null;
              await refreshAll(g.id);
            }
          }
        };
        textarea.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            sendCurrent();
          }
        });

        const toolbar = el('div', { class: 'gc-toolbar' },
            el('div', { class: 'gc-roster' },
              g.saveClaudeQuota && g.members.some(m=>m.engineType==='claude') && g.members.some(m=>!['claude','image'].includes(m.engineType)) ?
                el('span',{class:'gc-badge',text:tr('省额度模式'),style:{color:'var(--accent)'}}) : null,
              ...(g.members || []).map((m) => el('span', { class: 'gc-badge' + (progress.active.has(m.id) ? ' is-active' : ''), title: m.engineLabel, 'data-member': m.id, style: { '--gc-c': m.color || '#64748b' } },
                avatar(m, { size: 20 }),
                `${m.name} · ${m.roleName}${m.isLeader ? ' ★' : ''}`
              ))
            ),
            el('div', { class: 'gc-toolbar-btns' },
              docked && api.groupRolesSave ? el('button', {class:'chip-btn', text:tr('角色提示词库'), onclick:openRolesModal}) : null,
              el('button', { class: 'chip-btn', text: tr('管理成员与分工'), onclick: () => openGroupModal(g) }),
              el('button', {class:'chip-btn', text:tr('清空记录'), disabled:st.busy, onclick:() => removeGroupData(g,false)}),
              el('button', {class:'chip-btn', text:tr('删除群聊'), disabled:st.busy, onclick:() => removeGroupData(g,true)})
            )
          );
        const disclosure = (cls, label, content) => el('details', {
          class: cls, open: sameGroup && root.querySelector('.' + cls)?.open,
        }, el('summary', {text:label}), content);
        const mentionButtons = el('div', {class:'gc-mentions'},

          ...g.members.map(m => el('button', {
            class:'gc-mention-chip' + (mentions.has(m.id) ? ' on' : ''),
            text:'@' + mentionToken(m,g.members), disabled:st.busy, 'aria-pressed':String(mentions.has(m.id)),
            onclick:() => {
              if (mentions.has(m.id)) mentions.delete(m.id); else mentions.add(m.id);
              render();
            },
          }))
        );
        for (const id of selectionForDraft().missing) {
          mentionButtons.append(el('button',{class:'gc-mention-chip on',text:tr('移除失效的点名'),disabled:st.busy,
            onclick:()=>{mentions.delete(id); render();}}));
        }
        if (dispatch) {
          for (const member of g.members.filter(m => mentions.has(m.id))) {
            const draft = taskDrafts.get(member.id) || {};
            taskDrafts.set(member.id, draft);
            const kinds = [['', tr('自动')], ['text',tr('文本')]];
            if (member.canWrite && ['agent','claude'].includes(member.engineType)) kinds.push(['code',tr('代码')]);
            if (member.canGenerateImage) kinds.push(['image',tr('生图')]);
            mentionButtons.append(el('div', {class:'gc-assignment'},
              el('label', {}, member.name,
                el('select', {'aria-label':tr('{name} 的任务类型', {name:member.name}), disabled:st.busy,
                  onchange:e => { draft.kind = e.target.value; }},
                  ...kinds.map(([value,text]) => el('option',{value,text,selected:value === (draft.kind || '')})))),
              el('input', {class:'text-input', value:draft.prompt || '', placeholder:tr('单独指令（可选）'), disabled:st.busy,
                'aria-label':tr('{name} 的单独指令', {name:member.name}), oninput:e => { draft.prompt = e.target.value; }})));
          }
        }
        mainArea = el('div', { class:'gc-main' },
          disclosure('gc-settings', tr('成员与设置') + ' · ' + g.members.length, toolbar),
          msgBox,
          el('div', { class: 'gc-status-bar', text: progress.label }),
          el('div', { class: 'gc-composer' },
            el('div', {class:'gc-compose-tools'},
              workAvailable() ? el('select', {class:'gc-compose-mode', 'aria-label':tr('消息类型'), disabled:st.busy,
                onchange:e => {
                  if (e.target.value === 'direct') st.dispatchGroups.add(g.id);
                  else st.dispatchGroups.delete(g.id);
                  render();
                }},
                el('option', {value:'discuss', selected:!dispatch, text:tr('讨论')}),
                el('option', {value:'direct', selected:dispatch, text:tr('点名派活')})) : null,
              workAvailable() && api.groupAttach ? (() => {
                const fileInput = el('input', {type:'file', multiple:true, hidden:true,
                  onchange:e => attachFiles(g, Array.from(e.target.files || []))});
                return el('span', {}, fileInput,
                  el('button', {class:'chip-btn gc-pick-files', text:uploading ? tr('上传中…') : tr('附件'),
                    disabled:st.busy || uploading, onclick:() => fileInput.click()}));
              })() : null,
              api.openWorkbench ? el('button',{class:'chip-btn',text:()=>tr('工具与思考'),onclick:()=>api.openWorkbench(g)}) : null,
              workAvailable() && api.groupDictate ? el('button', {class:'chip-btn gc-dictate',
                text:st.dictation ? tr('结束录音') : tr('语音输入'), 'aria-pressed':String(Boolean(st.dictation)),
                disabled:st.busy, onclick:() => toggleDictation(g)}) : null),
            disclosure('gc-recipients', recipientLabel(), mentionButtons),
            pendingFiles.length ? el('div', {class:'gc-pending-files'},
              ...pendingFiles.map((path,index) => el('button', {class:'chip-btn', text:path.split('/').pop() + ' ×',
                title:tr('移除附件 {name}', {name:path}), disabled:st.busy, onclick:() => {
                  st.attachments.set(g.id, pendingFiles.filter((_item,i) => i !== index)); render();
                }}))) : null,
            el('div', { class: 'gc-input-box' },
              picker, textarea,
              st.busy
                ? el('button', { class: 'btn', text: tr('停止'), onclick: () => api.groupStop(g.id) })
                : el('button', { class: 'btn primary', text: dispatch ? tr('派活') : docked ? tr('发送') : tr('发送指令'), disabled:uploading || Boolean(st.dictation), onclick: sendCurrent })
            )
          )
        );
      }

      root.dataset.groupId = g?.id || '';
      const header = docked ? el('header', {class:'gc-dock-head'},
        el('div', {class:'gc-dock-title'}, el('span', {text:tr('AI 群聊')}),
          g ? el('select', {'aria-label':tr('切换群聊'), onchange: e => {
            refreshAll(e.target.value).catch(e => toast(e.message));
          }}, ...st.groups.map(item => el('option', {value:item.id, selected:item.id===g.id, text:item.name}))) : null),
        g ? el('button', {class:'chip-btn', text:tr('新建群聊'), onclick:() => openGroupModal(null)}) : null,
        el('button', {class:'gc-dock-close', title:tr('关闭群聊'), 'aria-label':tr('关闭群聊'), text:'×', onclick:close})
      ) : el('header', { class: 'gc-head' },
          el('h1', null, el('span', { class: 'gc-logo-mark', 'aria-hidden': 'true' }, el('i'), el('i'), el('i')), tr('AI 群聊 · 多角色协作圆桌')),
          el('span', { class: 'gc-sub', text: g?.cwd ? `${tr('工作区：')}${g.cwd}` : '' }),
          el('div', { class: 'gc-head-actions' },
            el('button', { class: 'btn', text: tr('关闭返回主聊天'), onclick: close })
          )
        );
      (renderInto || root).replaceChildren(header,
        el('div', { class: 'gc-shell' }, side, mainArea)
      );
      const msgBox = root.querySelector('.gc-messages');
      if (msgBox) {
        for (const item of msgBox.querySelectorAll('[data-detail-key]')) {
          if (openDetails.has(item.dataset.detailKey)) item.open = true;
        }
        if (follow) msgBox.scrollTop = msgBox.scrollHeight;
        else {
          const anchor = reference && [...msgBox.querySelectorAll('.gc-row[data-id]')].find(row => row.dataset.id === reference.dataset.id);
          msgBox.scrollTop = anchor ? msgBox.scrollTop + anchor.getBoundingClientRect().top - msgBox.getBoundingClientRect().top - distance : prevTop;
        }
        // Image dimensions may arrive after the message is first displayed.
        let stickToEnd = follow;
        msgBox.addEventListener('scroll', () => { stickToEnd = atBottom(msgBox); }, {passive:true});
        msgBox.addEventListener('load', event => {
          if (event.target.tagName === 'IMG' && stickToEnd) msgBox.scrollTop = msgBox.scrollHeight;
        }, true);
      }
      if (selection) {
        const input = root.querySelector('.gc-input-box textarea:not(:disabled)');
        input?.focus({preventScroll:true});
        input?.setSelectionRange(...selection);
        if(focused?.getAttribute('aria-expanded')==='true')input?.dispatchEvent(new Event('click'));
      }
    }

    api.onGroupEvent?.((ev) => {
      if (!st.open || !ev) return;
      if (ev.type === 'groups-changed') {
        refreshAll(selectedId).catch(error => toast(error?.message || tr('操作失败')));
        return;
      }
      if (ev.groupId !== st.activeId) return;
      if (ev.type === 'status') {
        st.runningStatus = ev.text || '';
        st.typing = ev.memberId ? { memberId: ev.memberId, senderName: ev.senderName || '', state: ev.state || 'thinking', text: ev.text || '' } : null;
        updateTypingInPlace();
        return;
      }
      if (ev.type === 'idle') {
        st.runningStatus = '';
        st.busy = false;
        st.typing = null;
        render();
        return;
      }
      if (ev.type === 'message' && ev.message) {
        if (st.typing && st.typing.memberId === ev.message.memberId) {
          st.typing = null;
          st.runningStatus = '';
        }
        if (st.messages.some((m) => m.id === ev.message.id)) return;
        const previous = st.messages;
        st.messages = [...previous, ev.message];
        updateFeed(previous);
        return;
      }
      if (ev.type === 'message-updated' && ev.message) {
        const idx = st.messages.findIndex((m) => m.id === ev.message.id);
        if (idx < 0) return;
        const previous = st.messages;
        st.messages = [...previous];
        st.messages[idx] = ev.message;
        updateFeed(previous);
      }
    });

    async function open() {
      st.open = true;
      root.hidden = false;
      root.classList.remove('gc-enter');
      void root.offsetWidth;
      root.classList.add('gc-enter');
      await refreshAll(st.activeId);
    }

    function close() {
      cancelDictation();
      refreshGeneration++;
      st.open = false;
      root.hidden = true;
      onClose?.();
    }

    return { open, close, syncMessages, refreshGroups };
  }

  if(typeof module==='object' && module.exports)module.exports={inlineMentions,parseMentions};
  else window.GroupChatUI = { create: createGroupChatView };
})();
