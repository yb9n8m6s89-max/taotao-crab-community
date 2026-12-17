// 协作中心 MCP 服务（stdio，按行分隔的 JSON-RPC）
// 由 App 以 ELECTRON_RUN_AS_NODE 方式启动，挂到每个 claude 进程上。
// 提供：ask_model（调用其他模型）、generate_image、generate_video、run_agent（Codex / Cursor / Gemini 干活）
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { loadHelpers, chatModels, imageModels, videoModels, findModel, AGENTS } = require('./store');
const { createPathPolicy } = require('../path-policy');
const { atomicWriteFile } = require('../atomic-file');
const {createCodeBuddyOutput} = require('./codebuddy-output');
const { chatCompletion } = require('./chat-client');
const {sensitiveName}=require('../voice/safety');

const CWD = path.resolve(process.env.CD_WORKSPACE || process.cwd());
const READ_ONLY = process.env.CD_HELPER_READ_ONLY === '1';
// 数据目录只认主进程显式传入的 CD_HELPER_DATA_DIR，避免测试变量掩盖正式版接线。
const HELPER_DATA_DIR = process.env.CD_HELPER_DATA_DIR || '';
const filePolicy = createPathPolicy({
  roots: [CWD],
  denied: [process.env.CD_DATA_DIR, process.env.CD_HELPERS_FILE, '/Volumes/缓存盘/Claude/desktop-app',
    ...['.ssh', '.claude', '.codex', '.claude-desktop-helpers.json', 'Library/Keychains', 'Library/Application Support/Claude-CLI-Desktop', 'Library/Application Support/TaotaoCrab-Community'].map((p) => path.join(os.homedir(), p))].filter(Boolean),
});
const VERSION = '1.0.0';

// ---------- 工具定义（描述里写明当前可用的模型，Claude 才知道该派给谁） ----------
function toolList() {
  const h = loadHelpers();
  const tools = [];
  const desc = (list) => list.map((m) => `- ${m.id}（${m.providerName}）${m.note ? '：' + m.note : ''}`).join('\n');

  const chats = chatModels(h);
  const windowAvailable = h.agents?.['claude-window']?.enabled && process.env.CD_CLAUDE_WINDOW_URL && process.env.CD_CLAUDE_WINDOW_TOKEN && process.env.CD_NO_CLAUDE_WINDOW !== '1';
  const writableWindow = windowAvailable && !READ_ONLY;
  if (chats.length) {
    tools.push({
      name: 'ask_model',
      description:
        '把一个独立、边界清晰的文本任务交给另一个（更便宜的）模型完成，并返回它的回答。' +
        '适合问答、代码咨询和审阅。' +
        (writableWindow ? '要让下列模型自己修改项目或运行测试，请调用 run_agent，agent 填 claude-window，model 填指定模型，read_only 填 false。' : '') +
        '它看不到对话上下文和项目文件——需要的内容请写进 prompt，或用 files 传入文件路径。你需要审核它的结果。\n可用模型：\n' +
        desc(chats),
      inputSchema: {
        type: 'object',
        properties: {
          model: { type: 'string', enum: chats.map((m) => m.id), description: '模型 ID' },
          prompt: { type: 'string', description: '完整的任务说明' },
          system: { type: 'string', description: '可选的系统提示词' },
          files: { type: 'array', items: { type: 'string' }, description: '可选：工作区内的普通文本文件路径（相对或绝对路径）；工作区外的文件请移入工作区或将内容写进 prompt，敏感文件始终拒绝' },
          max_tokens: { type: 'number', description: '可选：最大输出 token 数，包含思考；一般省略，让模型使用默认预算。' },
        },
        required: ['model', 'prompt'],
      },
    });
  }

  const imgs = imageModels(h);
  const codexImg = h.agents && h.agents.codex && h.agents.codex.enabled;
  if (imgs.length || codexImg) {
    const engines = [...(codexImg ? ['codex'] : []), ...imgs.map((m) => m.id)];
    tools.push({
      name: 'generate_image',
      description:
        '生成 PNG/JPG 图片并保存到项目里（例如按钮图标、logo、插画、占位图、替换代码里的图片资源）。' +
        '返回保存路径，并附上图片供你检查效果。不指定 model 时默认优先用 Codex 画图，失败再自动换图片模型。\n可用引擎：\n' +
        (codexImg ? `- codex（首选：Codex 内置画图，${h.agents.codex.model || 'Codex CLI 默认模型'}，质量高，约 1 分钟，支持透明背景）\n` : '') +
        desc(imgs),
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述，越具体越好（风格、颜色、构图、背景是否透明等）' },
          output_path: { type: 'string', description: '保存路径（相对工作区），例如 assets/logo.png' },
          model: { type: 'string', enum: engines },
          size: { type: 'string', description: '尺寸。Agnes 模型用档位 1K / 2K / 3K / 4K（配合 aspect_ratio）；其他模型如 1024x1024' },
          aspect_ratio: { type: 'string', description: '可选：画面比例，如 1:1、16:9、9:16、4:3、3:4、2:3、3:2、21:9（Agnes 模型）' },
          reference_images: { type: 'array', items: { type: 'string' }, description: '可选：参考图路径或图片网址（图生图 / 编辑 / 多图合成）' },
        },
        required: ['prompt', 'output_path'],
      },
    });
  }

  const vids = videoModels(h);
  if (vids.length) {
    tools.push({
      name: 'generate_video',
      description: '用视频模型生成短视频并保存到项目里（异步生成，通常需要 1~5 分钟）。\n可用模型：\n' + desc(vids),
      inputSchema: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '视频画面与镜头描述' },
          output_path: { type: 'string', description: '保存路径（相对工作区），例如 assets/intro.mp4' },
          model: { type: 'string', enum: vids.map((m) => m.id) },
          image: { type: 'string', description: '可选：首帧图片（图生视频）。Agnes 要求是公网图片网址；本地图片会先尝试直接上传' },
          last_frame: { type: 'string', description: '可选：尾帧图片（Agnes 关键帧模式）' },
          reference_images: { type: 'array', items: { type: 'string' }, description: '可选：参考图（Agnes 参考模式，最多 5 张，提示词里用 <Picture 1> 指代）' },
          duration: { type: 'number', description: '可选：时长（秒），Agnes 支持 4~12，默认 5' },
          aspect_ratio: { type: 'string', description: '可选：画面比例 16:9（默认）、9:16、1:1、4:3、3:4、21:9' },
          resolution: { type: 'string', description: '可选：清晰度 720P（默认）、1080P、2K；Flash 模型只支持 720P' },
        },
        required: ['prompt', 'output_path'],
      },
    });
  }

  const agents = [
    ...Object.entries(h.agents || {}).filter(([k, a]) => a.enabled && AGENTS[k] && (k!=='claude-window'||windowAvailable)).map(([k, a]) => [k, AGENTS[k], a]),
    ...(h.customAgents || []).filter((c) => c && c.enabled !== false && String(c.id || '').startsWith('custom-')).map((c) => {
      const def = customAgentDef(c);
      return [c.id, def, { model: c.models?.[0] || '', note: c.npmPackage ? `可通过 npm 包 ${c.npmPackage} 一键安装` : '' }];
    }),
  ];
  if (agents.length) {
    tools.push({
      name: 'run_agent',
      description:
        '把一个具体的编程任务交给另一个编程助手，在当前工作区里独立完成（它可以读写文件、运行命令）。' +
        '适合：写单元测试、按明确规格实现小功能、批量重构、修复已定位的简单 bug、补注释和文档等。' +
        '任务说明要写清楚目标、涉及的文件和验收标准。完成后会返回它的总结和改动的文件列表——你必须审核这些改动（读文件 / 看 diff / 跑测试），有问题就修正或让它重做。\n可用助手：\n' +
        agents
          .map(([k, def, a]) => {
            if (k === 'claude-window' && writableWindow) {
              const extraRefs = String(process.env.CD_CLAUDE_WINDOW_EXTRA_MODELS || '').split(',').map(s => s.trim()).filter(s => s.startsWith('ext:'));
              const refs = [...new Set([...chats.map(m => 'ext:' + m.provider.id + '/' + m.id), ...extraRefs])];
              return '- claude-window：在当前项目启动编程子对话，指定模型可直接读写文件、跑测试。' + (process.env.CD_CLAUDE_WINDOW_NO_OFFICIAL === '1'
                ? '请按任务难度自由选择最合适的第三方服务模型（简单/快速任务选 flash 类，中等/复杂或高难度研发选 gpt / chatgpt-plan、glm-5.3、deepseek-v4-pro 或 pro 类；省略 model 时默认回退 glm-5.3-flash，禁止使用官方 Claude 模型）。可用服务模型：' + refs.join('、') + '。'
                : '省略 model 使用已配置默认值。可用服务模型：' + refs.join('、') + '；另可指定 haiku/sonnet/opus。');
            }
            const ids = (def.models || []).map((m) => m.id).filter((id) => id !== a.model);
            const models = ids.length ? (a.model ? '；仅当用户在对话里明确点名时才可改用：' : '；可选模型：') + ids.slice(0, 16).join('、') : '';
            return `- ${k}：${def.name}${a.model ? '，用户设置的模型 ' + a.model + '（不传 model 就用它）' : ''}${models}${def.readOnlySupported === false ? '；不支持只读派活' : '；支持只读派活'}${def.warningNote ? '；' + def.warningNote : ''}${a.note ? '；' + a.note : ''}`;
          })
          .join('\n') +
        '\n【模型以用户设置为准】调用 CLI 助手时不要传 model，直接使用上面「用户设置的模型」；只有用户在本次对话中明确点名「用某某模型」时才传 model。结果开头会显示实际使用的模型。',
      inputSchema: {
        type: 'object',
        properties: {
          agent: { type: 'string', enum: agents.map(([k]) => k) },
          task: { type: 'string', description: '完整的任务说明（目标、相关文件、约束、验收标准）' },
          model: { type: 'string', description: '一般不要填：CLI 助手省略时使用用户在协作中心设置的模型。只有用户在对话里明确点名模型时才填。委派给服务模型时，agent 填 claude-window，model 填上方完整模型 ID；唯一的模型简称也可直接使用。' },
          read_only: { type: 'boolean', description: '必须明确选择：true 只分析不改文件（codex、cursor、agy、codebuddy、gemini、dsh 及配置了只读参数的自定义助手）；zcode 和 claude-window 不支持 true。非只读会话可显式用 false 并在 task 写「只分析不改文件」，但这不提供权限隔离。只读会话不能选择 false。注意：codex 在 read_only:true 下断网，需要 SSH 或联网访问外部服务器时请用 read_only:false（若只需只读排查，在 task 中写明不要修改本地或远端文件）；严禁指挥沙箱外助手运行官方 claude CLI。' },
        },
        required: ['agent', 'task', 'read_only'],
      },
    });
  }
  return tools;
}

// ---------- 工具实现 ----------
const resolveRead = (p) => filePolicy.resolveRead(p, { cwd: CWD, kind: 'file' });
const resolveWrite = (p) => filePolicy.resolveWrite(p, { cwd: CWD });
const textResult = (text, isError = false) => ({ content: [{ type: 'text', text }], isError });

function requireWritable() {
  if (READ_ONLY) throw new Error('当前会话为只读，不能生成或修改文件');
}

// 取消是每个 JSON-RPC 请求各自的控制流：任何阶段看到 signal 已中止都必须
// 立即退出，不能继续下载、重试或把临时文件换到目标路径上。
const CANCELLED = 'CANCELLED';
const cancelledError = () => Object.assign(new Error('请求已取消'), { code: CANCELLED });
const isCancelled = (error) => !!error && error.code === CANCELLED;
const throwIfAborted = (signal) => {
  if (signal?.aborted) throw cancelledError();
};
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(cancelledError());
  const timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  const onAbort = () => { cleanup(); reject(cancelledError()); };
  const cleanup = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  };
  signal?.addEventListener('abort', onAbort, { once: true });
});

async function publishOutput(outputPath, produce, validate, signal) {
  throwIfAborted(signal);
  requireWritable();
  const out = resolveWrite(outputPath);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(path.dirname(out), '.cd-media-'));
  const staging = path.join(stagingDir, 'output' + path.extname(out));
  try {
    await produce(staging);
    throwIfAborted(signal);
    const stat = fs.lstatSync(staging);
    if (!stat.isFile() || !stat.size) throw new Error('生成结果不是有效的普通文件');
    resolveRead(staging);
    if(validate)await validate(staging);
    // 异步校验期间也可能被取消，落盘前最后再确认一次。
    throwIfAborted(signal);
    if (resolveWrite(outputPath) !== out) throw new Error('生成期间输出路径发生变化，请重试');
    fs.chmodSync(staging, 0o600);
    fs.renameSync(staging, out);
    return out;
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function httpJSON(url, { method = 'POST', headers = {}, body, timeout = 300000 } = {}, signal) {
  throwIfAborted(signal);
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    // 响应头已经回来但请求随后被取消时，也不能继续消费/使用结果。
    throwIfAborted(signal);
    const text = await res.text();
    throwIfAborted(signal);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 800)}`);
    return data;
  } catch (e) {
    if (signal?.aborted) throw cancelledError();
    throw e;
  } finally {
    clearTimeout(t);
    signal?.removeEventListener('abort', onAbort);
  }
}

const joinUrl = (base, p) => base.replace(/\/+$/, '') + p;
const isAgnes = (prov) => prov.videoApi === 'agnes' || /agnes-ai\.com/.test(prov.baseUrl || '');
const authHeaders = (prov) =>
  prov.protocol === 'anthropic'
    ? { 'x-api-key': prov.apiKey, 'anthropic-version': '2023-06-01' }
    : { Authorization: `Bearer ${prov.apiKey}` };

async function askModel({ model, prompt, system, files, max_tokens }, signal) {
  throwIfAborted(signal);
  const m = findModel(loadHelpers(), model, 'chat');
  if (!m) return textResult(`未找到对话模型：${model}`, true);
  let full = prompt;
  if (files != null && !Array.isArray(files)) throw new Error('files 必须是文件路径数组');
  for (const f of files || []) {
    let file,content;
    try {
      const sensitive=p=>String(p).split(/[\\/]/).some(name=>/^(?:helpers\.json(?:\..*)?|\.env(?:[.-].*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|.*\.(?:pem|key|p12|pfx)|(?:credentials|secrets)(?:\..*)?)$/i.test(name)||(/(?:api[_-]?keys?|private[_-]?keys?|secrets?|credentials?|passwords?|tokens?|auth)(?:[._-]|$)/i.test(name)&&/\.(?:txt|json|jsonl|ya?ml|toml|ini|conf|cfg|csv)$/i.test(name)));
      if(sensitiveName(path.resolve(CWD,f))||sensitive(f))throw Error('敏感文件拒绝读取');
      file=resolveRead(f);
      if(sensitiveName(file)||sensitive(file))throw Error('敏感文件拒绝读取');
      content=fs.readFileSync(file,'utf8').slice(0,200000);
      if(/-----BEGIN (?:[A-Z0-9]+ )?PRIVATE KEY-----/.test(content)||/"private[_-]?key"\s*:\s*"[^"]+/i.test(content))throw Error('私钥属于敏感内容，拒绝附加');
    } catch (error) {
      throw Error(`无法附加文件「${String(f).slice(0,4096)}」：${error.message}。允许范围：工作区「${CWD}」内的普通文本文件（不含敏感文件）。请把文件放进工作区，或直接把非敏感内容写进 prompt。`);
    }
    full += `\n\n===== 文件：${f} =====\n${content}`;
  }
  const prov = m.provider;
  const started = Date.now();
  throwIfAborted(signal);
  const result = await chatCompletion({provider:prov,model:m.id,prompt:full,system,maxTokens:max_tokens,signal});
  const text = result.text;
  const usage = result.usage ? `输入 ${result.usage.input} / 输出 ${result.usage.output} tokens` : '';
  const meta = `【${m.id} · ${prov.name} · ${((Date.now() - started) / 1000).toFixed(1)}s${usage ? ' · ' + usage : ''}】`;
  if (!text.trim()) {
    const limited = result.limitReached || (max_tokens > 0 && result.usage?.output >= max_tokens);
    return textResult(meta + '\n\n' + (limited ? '输出预算已用完，尚无正文。重新提问时可省略 max_tokens 或增加预算。' : '模型未返回可用正文。'), true);
  }
  return textResult(meta + '\n\n' + text + (result.limitReached ? '\n（已达输出上限，正文可能不完整。）' : ''));
}

async function download(url, out, signal) {
  throwIfAborted(signal);
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (e) {
    if (signal?.aborted) throw cancelledError();
    throw e;
  }
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  let bytes;
  try {
    bytes = Buffer.from(await res.arrayBuffer());
  } catch (e) {
    if (signal?.aborted) throw cancelledError();
    throw e;
  }
  throwIfAborted(signal);
  atomicWriteFile(resolveWrite(out), bytes, { beforeRename: () => throwIfAborted(signal) });
}

function fileToDataUrl(p) {
  const ext = path.extname(p).toLowerCase().replace('.', '').replace('jpg', 'jpeg');
  return `data:image/${ext || 'png'};base64,${fs.readFileSync(resolveRead(p)).toString('base64')}`;
}

function imageResult(out, label, extra = '') {
  const buf = fs.readFileSync(resolveRead(out));
  const mime = buf[0] === 0x89 ? 'image/png' : buf[0] === 0xff ? 'image/jpeg' : buf.slice(8, 12).toString() === 'WEBP' ? 'image/webp' : 'image/png';
  const content = [{ type: 'text', text: `已生成图片（${label}）并保存到：${out}（${Math.round(buf.length / 1024)} KB）${extra}` }];
  if (buf.length < 3.5 * 1024 * 1024) content.push({ type: 'image', data: buf.toString('base64'), mimeType: mime });
  return { content };
}

// Codex 内置画图：让 Codex 用 image_gen 生成并保存到指定路径
async function generateImageWithCodex({ prompt, output_path, size, aspect_ratio, reference_images }, signal) {
  const refs = (reference_images || []).map((p) => /^https?:|^data:/.test(p) ? p : resolveRead(p));
  const model = (loadHelpers().agents.codex || {}).model || '';
  const out = await publishOutput(output_path, async (staging) => {
    const task =
    `用你内置的图片生成工具（image_gen）生成一张图片，并保存为文件：${staging}\n` +
    `画面要求：${prompt}\n` +
    (size ? `尺寸：${size}\n` : '') +
    (aspect_ratio ? `画面比例：${aspect_ratio}\n` : '') +
    (refs.length ? `参考图片：${refs.join('，')}\n` : '') +
    '只生成这一张图片并保存到上面的路径，不要修改其他任何文件。完成后只回复保存路径。';
    const r = await runAgentOnce({ agent: 'codex', task, model, read_only: false }, null, signal);
    throwIfAborted(signal);
    if (r.exitCode !== 0 || !fs.existsSync(staging)) throw new Error('Codex 没有成功生成图片：' + r.text.slice(0, 500));
  },require('./image-artifact').verifyRaster, signal);
  return imageResult(out, model ? 'Codex · ' + model : 'Codex CLI');
}

async function generateImage(args, signal) {
  throwIfAborted(signal);
  const { prompt, output_path, model, size, aspect_ratio, reference_images } = args;
  requireWritable();
  resolveWrite(output_path);
  const h = loadHelpers();
  const codexOn = h.agents && h.agents.codex && h.agents.codex.enabled;
  let codexError = '';
  if (model === 'codex' && !codexOn) return textResult('请先在协作中心启用 Codex 助手以生成图片。', true);
  if (codexOn && (!model || model === 'codex')) {
    try {
      return await generateImageWithCodex(args, signal);
    } catch (e) {
      // 已取消时不能换图片模型重新生成——那会继续扣费并产生用户没要的文件。
      if (isCancelled(e) || signal?.aborted) throw cancelledError();
      codexError = e.message;
      if (model === 'codex') return textResult(codexError, true);
    }
  }
  throwIfAborted(signal);
  const m = model && model !== 'codex' ? findModel(h, model, 'image') : imageModels(h)[0];
  if (!m) return textResult(codexError || '没有可用的图片模型，请在「协作中心」里添加。', true);
  const prov = m.provider;
  const refs = (reference_images || []).map((p) => (/^https?:|^data:/.test(p) ? p : fileToDataUrl(p)));
  let body;
  if (isAgnes(prov)) {
    // Agnes：size 用 1K/2K/3K/4K 档位 + ratio；参考图和 response_format 放在 extra_body 里（官方文档要求）
    body = { model: m.id, prompt, size: size || '1K', ratio: aspect_ratio || '1:1' };
    if (refs.length) body.extra_body = { image: refs, response_format: 'b64_json' };
    else body.return_base64 = true;
  } else {
    body = { model: m.id, prompt, size: size || '1024x1024', n: 1, response_format: 'b64_json' };
  }
  if (!isAgnes(prov) && refs.length) {
    body.image = refs.length === 1 ? refs[0] : refs;
  }
  let data;
  try {
    data = await httpJSON(joinUrl(prov.baseUrl, '/images/generations'), { headers: authHeaders(prov), body }, signal);
  } catch (e) {
    if (isCancelled(e) || signal?.aborted) throw cancelledError();
    // 部分服务不支持 b64_json，退回 url；已取消时绝不重发。
    if (!/response_format|b64/i.test(e.message)) throw e;
    throwIfAborted(signal);
    delete body.response_format;
    data = await httpJSON(joinUrl(prov.baseUrl, '/images/generations'), { headers: authHeaders(prov), body }, signal);
  }
  throwIfAborted(signal);
  const item = (data.data || [])[0] || {};
  if (!item.b64_json && !item.url) return textResult('图片接口没有返回图片：' + JSON.stringify(data).slice(0, 800), true);
  const out = await publishOutput(output_path, async (staging) => {
    if (item.b64_json) {
      throwIfAborted(signal);
      atomicWriteFile(resolveWrite(staging), Buffer.from(item.b64_json, 'base64'), { beforeRename: () => throwIfAborted(signal) });
    } else await download(item.url, staging, signal);
  },require('./image-artifact').verifyRaster, signal);
  return imageResult(out, m.id + (codexError ? '；Codex 画图失败，已自动改用这个模型' : ''), item.revised_prompt ? '\n模型改写后的提示词：' + item.revised_prompt : '');
}

// 在任意 JSON 里找视频地址
function findVideoUrl(o) {
  if (!o || typeof o !== 'object') return null;
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'string' && /^https?:\/\//.test(v) && (/video|url/i.test(k) || /\.(mp4|mov|webm)(\?|$)/i.test(v))) return v;
  }
  for (const v of Object.values(o)) {
    const r = findVideoUrl(v);
    if (r) return r;
  }
  return null;
}

async function generateVideo({ prompt, output_path, model, image, last_frame, reference_images, duration, aspect_ratio, resolution }, signal) {
  throwIfAborted(signal);
  requireWritable();
  resolveWrite(output_path);
  const h = loadHelpers();
  const m = model ? findModel(h, model, 'video') : videoModels(h)[0];
  if (!m) return textResult('没有可用的视频模型，请在「协作中心」里添加。', true);
  const prov = m.provider;
  const api = prov.videoApi || 'agnes';
  const root = prov.baseUrl.replace(/\/v\d+\/?$/, '').replace(/\/api\/v\d+\/?$/, '');
  let pollUrl;
  let id;
  const started = Date.now();
  if (api === 'ark') {
    // 火山方舟 Seedance：content 数组 + 任务轮询
    const content = [{ type: 'text', text: prompt + (duration ? ` --duration ${duration}` : '') }];
    if (image) content.push({ type: 'image_url', image_url: { url: fileToDataUrl(image) } });
    const data = await httpJSON(joinUrl(prov.baseUrl, '/contents/generations/tasks'), { headers: authHeaders(prov), body: { model: m.id, content } }, signal);
    id = data.id;
    pollUrl = joinUrl(prov.baseUrl, '/contents/generations/tasks/' + id);
  } else {
    // Agnes（官方文档）：POST /v1/videos 建任务，GET /agnesapi?video_id=&model_name= 查进度，完成后取顶层 url
    const media = (p) => (/^https?:|^data:/.test(p) ? p : fileToDataUrl(p));
    const flash = /flash/i.test(m.id);
    const body = {
      model: m.id,
      prompt,
      mode: 'text',
      seconds: String(Math.min(12, Math.max(4, Math.round(duration || 5)))),
      size: flash ? '720P' : resolution || '720P',
      aspect_ratio: aspect_ratio || '16:9',
    };
    if (image || last_frame) {
      body.mode = 'keyframe';
      if (image) body.first_frame = media(image);
      if (last_frame) body.last_frame = media(last_frame);
    } else if (reference_images && reference_images.length) {
      body.mode = 'reference';
      body.images = reference_images.slice(0, 5).map(media);
    }
    // 免费期间经常排队已满，自动等一会儿再试；取消后不再重试或等待。
    let data;
    for (let i = 0; ; i++) {
      throwIfAborted(signal);
      try {
        data = await httpJSON(joinUrl(prov.baseUrl, '/videos'), { headers: authHeaders(prov), body }, signal);
      } catch (e) {
        if (isCancelled(e) || signal?.aborted) throw cancelledError();
        if (/queue_full|queue is full|429/i.test(e.message) && i < 20) {
          await sleep(30000, signal);
          continue;
        }
        throw e;
      }
      throwIfAborted(signal);
      if (data && /queue_full/i.test(data.code || '') && i < 20) {
        await sleep(30000, signal);
        continue;
      }
      break;
    }
    if (data && data.code && !data.video_id && !data.id) return textResult('视频任务创建失败：' + (data.message || data.code), true);
    id = data.video_id || data.id;
    pollUrl = `${root}/agnesapi?video_id=${encodeURIComponent(id)}&model_name=${encodeURIComponent(m.id)}`;
  }
  if (!id) return textResult('视频接口没有返回任务 ID', true);
  for (let i = 0; i < 180; i++) {
    await sleep(5000, signal);
    throwIfAborted(signal);
    const data = await httpJSON(pollUrl, { method: 'GET', headers: authHeaders(prov), timeout: 60000 }, signal);
    const status = String(data.status || (data.data && data.data.status) || '').toLowerCase();
    if (/fail|error|cancel/.test(status)) return textResult('视频生成失败：' + ((data.error && data.error.message) || JSON.stringify(data).slice(0, 800)), true);
    if (/succe|complete|done|finish/.test(status)) {
      const url = (typeof data.url === 'string' && /^https?:/.test(data.url) && data.url) || findVideoUrl(data);
      if (!url) return textResult('视频已生成，但没找到下载地址：' + JSON.stringify(data).slice(0, 800), true);
      throwIfAborted(signal);
      const out = await publishOutput(output_path, (staging) => download(url, staging, signal), undefined, signal);
      return textResult(`已生成视频（${m.id}，用时 ${Math.round((Date.now() - started) / 1000)} 秒）并保存到：${out}`);
    }
  }
  return textResult(`视频生成超时（任务 ID：${id}），可稍后再试。`, true);
}

// ---- 编程助手 ----
const {snapshot}=require('./workspace-changes');

// 只清理本服务以 detached 创建的进程组，不能把 MCP 自身所在组一起终止。
const activeJobs = new Set();
const pendingRequests = new Set();
const bridgeJobs = new Set();
let shuttingDown = false;
const TERMINATE_GRACE_MS = 250;

function manageProcess(p) {
  let stopping;
  let complete;
  const job = { reason: '', done: new Promise((resolve) => { complete = resolve; }) };
  const signal = (name) => {
    if (!Number.isInteger(p.pid) || p.pid <= 0 || p.pid === process.pid) return false;
    try {
      if (process.platform === 'win32') p.kill(name);
      else process.kill(-p.pid, name);
      return true;
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
      return false;
    }
  };
  job.stop = (reason = '') => {
    if (reason && !job.reason) job.reason = reason;
    if (stopping) return stopping;
    stopping = new Promise((resolve) => {
      if (!signal('SIGTERM')) return resolve();
      // 父进程先退出也要保留升级定时器，继承管道的后代可能仍在运行。
      setTimeout(() => {
        try { signal('SIGKILL'); } catch (e) { job.reason ||= '停止助手失败：' + e.message; } finally {
          p.stdout.destroy();
          p.stderr.destroy();
          resolve();
        }
      }, TERMINATE_GRACE_MS);
    });
    return stopping;
  };
  job.finish = () => { activeJobs.delete(job); complete(); };
  activeJobs.add(job);
  return job;
}

async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const controller of requestControllers.values()) controller.abort();
  for(const controller of bridgeJobs)controller.abort();
  await Promise.allSettled([...activeJobs].map(async (job) => {
    await job.stop('会话结束，助手已停止');
    await job.done;
  }));
  await Promise.allSettled([...pendingRequests]);
  try { const dir = activityDir(); if (dir) fs.rmSync(path.join(dir, process.pid + '.json'), { force: true }); } catch {}
  process.exit(0);
}

// 助手失败可能已有工作区以外的副作用，不能自动换模型重做。
async function runAgent(args, progress, signal) {
  throwIfAborted(signal);
  const result = await runAgentOnce(args, progress, signal);
  return textResult(result.text, !!result.failed);
}

// 20.4：助手的命令找不到时不偷偷自动安装——返回明确话术，并写一条有界的
// 「待安装」通知（数据目录内），桌面端读到后弹「一键安装」。通知不含任务内容。
function requestAgentInstall(dataDir, name, agentId) {
  try {
    if (!dataDir) return;
    const file = path.join(dataDir, 'agent-install-requests.json');
    let list = [];
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
    if (!Array.isArray(list)) list = [];
    const now = Date.now();
    list = list.filter((e) => e && e.at > now - 10 * 60 * 1000 && e.id !== agentId);
    // B5：写稳定的 agent id（dsh / custom-<uuid>），桌面端按 id 查组件，不按显示名。
    list.push({ name: String(name).slice(0, 60), id: String(agentId || '').slice(0, 80), at: now });
    atomicWriteFile(file, JSON.stringify(list.slice(-5)) + '\n');
  } catch {}
}

// 命令存在性：绝对路径直接检查；命令名沿 PATH 找可执行文件。
function findExecutable(command, env) {
  if (typeof command !== 'string' || !command.trim() || command.includes('\0')) return null;
  if (path.isAbsolute(command)) {
    try { fs.accessSync(command, fs.constants.X_OK); return command; } catch { return null; }
  }
  for (const dir of String(env.PATH || process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, command);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch {}
  }
  return null;
}

// 20.2：自定义命令行助手的运行定义。一律 spawn(命令, 参数数组)、不经 shell；
// 占位符 {task}/{cwd}/{model} 只能单独占一个参数（保存时已校验，这里再防一次）。
function customAgentDef(entry) {
  const expand = (template, { task, model }) => {
    const values = { '{task}': task, '{cwd}': CWD, '{model}': model || '' };
    return (template || []).map((part) => {
      if (!Object.prototype.hasOwnProperty.call(values, part)) return part;
      return values[part];
    });
  };
  const parse = (out) => {
    if (entry.output !== 'json-lines') return String(out || '');
    const lines = String(out || '').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line.startsWith('{')) continue;
      try {
        const event = JSON.parse(line);
        if (event && event.type === 'final' && typeof event.text === 'string') return event.text;
      } catch {}
    }
    return String(out || '').slice(-30000);
  };
  return {
    name: entry.name,
    readOnlySupported: Array.isArray(entry.readOnlyArgs) && entry.readOnlyArgs.length > 0,
    models: (entry.models || []).map((id) => ({ id, note: '' })),
    // C2：输出方式=每行 JSON 的自定义助手同样只出事件步骤。
    jsonEvents: entry.output === 'json-lines',
    bin: () => entry.command,
    args: ({ task, model, readOnly }) => {
      if (readOnly) return expand(entry.readOnlyArgs, { task, model });
      return expand(entry.args || [], { task, model });
    },
    // B6：运行前再过滤一次——密钥字样与宿主管的变量（PATH/HOME/DYLD_*/NODE_OPTIONS）绝不进子进程。
    env: () => {
      const out = {};
      for (const [key, value] of Object.entries(entry.env || {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)) continue;
        if (/(?:key|token|secret|password|auth)/i.test(key)) continue;
        if (/^(?:PATH|HOME|NODE_OPTIONS|DYLD_[A-Z_]*|LD_[A-Z_]*)$/i.test(key)) continue;
        out[key] = value;
      }
      return out;
    },
    parse: (out) => parse(out),
    timeoutMin: entry.timeoutMin,
  };
}

// ---------- 15.1/15.2/15.6：派活实时步骤（只读本机的 activity 文件通道） ----------
// Claude CLI 不会把 MCP progress 转给宿主，所以助手有新输出时把「步骤行」写进
// 数据目录的有界 JSON（节流 1 秒），桌面主进程读取后广播给界面。行文本经过
// 密钥脱敏与截断，只保留步骤性质的内容；没有聊天正文与密钥。
const ACTIVITY_MAX_JOBS = 8, ACTIVITY_MAX_LINES = 50, ACTIVITY_LINE_CHARS = 200, ACTIVITY_WRITE_MS = 1000;
const ACTIVITY_STUCK_MS = 3 * 60 * 1000, ACTIVITY_IDLE_MS = 5 * 60 * 1000, ACTIVITY_REPEAT_LIMIT = 5;
const CREDENTIAL_ENV = /(?:key|token|secret|password|auth)/i;
const activitySecrets = (extra = []) => {
  const out = new Set();
  try {
    for (const k of (loadHelpers().providers || []).map((p) => p.apiKey))
      if (typeof k === 'string' && k.length >= 8) out.add(k);
  } catch {}
  // C4：子进程实际用到的密钥也要脱敏——继承来的 KEY/TOKEN/SECRET 与自定义助手的 env 值。
  for (const [name, value] of Object.entries(process.env))
    if (CREDENTIAL_ENV.test(name) && typeof value === 'string' && value.length >= 8) out.add(value);
  for (const value of extra)
    if (typeof value === 'string' && value.length >= 8) out.add(value);
  return [...out];
};
const scrubLine = (text, secrets) => {
  let value = String(text || '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r/g, '');
  for (const secret of secrets) value = value.split(secret).join('[已脱敏]');
  return [...value.trim()].slice(0, ACTIVITY_LINE_CHARS).join('');
};
// C3：每个 mcp-server 进程写自己的 helpers-activity/<pid>.json（原子写），
// 由主进程合并全部文件；这样多个对话同时派活不会互相覆盖。
const activityDir = () => HELPER_DATA_DIR ? path.join(HELPER_DATA_DIR, 'helpers-activity') : '';
const processActivities = new Map();
function writeActivity(jobs) {
  try {
    const dir = activityDir();
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    const now = Date.now();
    for (const job of jobs) processActivities.set(job.key, job);
    const ended = [...processActivities.values()].filter(j => !j.running).sort((a,b) => (b.endedAt || b.lastAt) - (a.endedAt || a.lastAt));
    for (const [index, job] of ended.entries())
      if (index >= ACTIVITY_MAX_JOBS || now - (job.endedAt || job.lastAt) >= 10 * 60 * 1000) processActivities.delete(job.key);
    // 活跃任务不能被另一个任务的写入抹掉；完成记录才按数量和时间淘汰。
    atomicWriteFile(path.join(dir, process.pid + '.json'), JSON.stringify({ pid: process.pid, at: now, jobs: [...processActivities.values()] }) + '\n');
  } catch {}
}

async function runClaudeWindow(args,progress,signal){
  if(process.env.CD_NO_CLAUDE_WINDOW==='1')throw new Error('CLAUDE_WINDOW_NESTED');
  const {requestClaudeWindow}=require('./claude-window-client'),controller=new AbortController();bridgeJobs.add(controller);
  const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();
  const started=Date.now(),job={key:'claude-window:'+process.pid+':'+require('node:crypto').randomUUID(),agent:'claude-window',name:'Claude 窗口',pid:process.pid,taskHead:[...String(args.task||'')].slice(0,60).join(''),startAt:started,lastAt:started,running:true,readOnly:false,lines:[],exitCode:null,changedCount:null,lazy:[]};
  const record=text=>{const clean=scrubLine(text,activitySecrets());job.lines.push({at:Date.now(),text:clean});if(job.lines.length>50)job.lines.shift();job.lastAt=Date.now();writeActivity([job]);progress?.(clean);};
  writeActivity([job]);const heartbeat=setInterval(()=>writeActivity([job]),30000);heartbeat.unref();
  try{const result=await requestClaudeWindow({args,signal:controller.signal,progress:record});job.exitCode=result.failed?1:0;job.interrupted=result.cancelled===true;job.changedCount=result.changed?.length||0;record(result.cancelled?'已中断':result.failed?'派活未完成':'已完成');return result;}
  catch(e){job.exitCode=1;job.interrupted=controller.signal.aborted;const reasons={CLAUDE_WINDOW_MODEL_AMBIGUOUS:'多个服务商启用了同名模型，请在 run_agent 的可用模型中选择完整的 ext:服务商/模型。',CLAUDE_WINDOW_MODEL:'请在协作中心为 Claude 窗口选择已启用的模型；未配置 GLM 时不会自动改用 Claude 额度。',CLAUDE_WINDOW_NESTED:'派活窗口不能再次派 Claude 窗口。',CLAUDE_WINDOW_READ_ONLY:'只读对话不能派出会改文件的 Claude 窗口。',CLAUDE_WINDOW_CANCELLED:'派活已中断，对话记录会保留。',CLAUDE_WINDOW_PARENT_GONE:'发起派活的对话已经关闭，未开始执行。',CLAUDE_WINDOW_TIMEOUT:'派活等待超时，已取消。'};if(reasons[e.code])throw Object.assign(new Error(reasons[e.code]),{code:e.code});throw e;}
  finally{signal?.removeEventListener('abort',abort);clearInterval(heartbeat);bridgeJobs.delete(controller);job.running=false;job.endedAt=Date.now();job.durationSec=Math.round((job.endedAt-started)/1000);writeActivity([job]);}
}

function runAgentOnce({ agent, task, model, read_only }, progress, signal) {
  if (shuttingDown) throw new Error('会话正在结束，不能启动助手');
  throwIfAborted(signal);
  if (typeof read_only !== 'boolean') throw new Error('必须明确提供布尔值 read_only（true 只读，false 允许修改）');
  if (READ_ONLY && !read_only) throw new Error('当前会话为只读，不能放宽助手权限');
  const h = loadHelpers();
  let conf = (h.agents || {})[agent];
  let def = AGENTS[agent];
  let customEntry = null;
  if (!def && String(agent).startsWith('custom-')) {
    customEntry = (h.customAgents || []).find((c) => c && c.id === agent);
    if (customEntry) {
      conf = { enabled: customEntry.enabled !== false, model: (customEntry.models || [])[0] || '', timeoutMin: customEntry.timeoutMin };
      def = customAgentDef(customEntry);
    }
  }
  if (!def || !conf || !conf.enabled) return Promise.resolve({ text: `编程助手 ${agent} 未启用`, failed: true });
  if (read_only && def.readOnlySupported === false) {
    const alternatives=toolList().find(t=>t.name==='run_agent')?.inputSchema.properties.agent.enum.filter(k=>k!==agent&&(AGENTS[k]?AGENTS[k].readOnlySupported!==false:customAgentDef((h.customAgents||[]).find(c=>c.id===k)).readOnlySupported));
    throw new Error(`${def.name} 没有可靠的只读模式。${alternatives?.length?'可改用支持只读的助手：'+alternatives.join('、')+'。':'当前没有已启用的只读助手，请在协作中心启用 codex、cursor、codebuddy、gemini 或 dsh。'}${READ_ONLY?'当前会话为只读，不能改用 read_only:false。':'也可显式改用 read_only:false，并在 task 中写「只分析不改文件」（仅任务约束，不提供只读权限隔离）。'}`);
  }
  if(agent==='claude-window')return runClaudeWindow({task,model,read_only},progress,signal);
  // 20.4：没有安装就明确告诉调用方去协作中心点「一键安装」，绝不偷偷自动安装。
  if (customEntry && !findExecutable(customEntry.command, process.env)) {
    requestAgentInstall(HELPER_DATA_DIR, def.name, agent);
    return Promise.resolve({ text: `${def.name} 没安装，请在协作中心点「一键安装」（或先在设置里检查命令路径）。`, failed: true });
  }
  const useModel = model || conf.model || '';
  const {assistantEnv,assistantLaunchEnv,assertAssistantCommand}=require('../third-party-env');
  const useCliBridge = process.env.HTTP_PROXY === 'http://127.0.0.1:17890' && process.env.CD_CLAUDE_WINDOW_URL && process.env.CD_CLAUDE_WINDOW_TOKEN;
  const extraEnv=def.env ? def.env(useModel, read_only) : {};
  const safeBase=require('../third-party-env').thirdPartyEnv(process.env,extraEnv);
  return assistantEnv(safeBase,agent,!useCliBridge&&process.env.CD_ASSISTANT_PROXY==='1').then(launch);
  function launch(cleanEnv){
  throwIfAborted(signal);
  const before = snapshot(CWD, 20000, read_only);
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cd-agent-'));
  const outFile = path.join(outDir, 'summary.txt');
  const started = Date.now();
  // 15.1/15.6：实时步骤与偷懒检测的状态（本进程内可能有并发派活，按列表维护）。
  const secrets = activitySecrets();
  const jobKey = agent + ':' + process.pid + ':' + require('node:crypto').randomUUID();
  const stepLines = [];        // {at,text} 最近 50 条
  const lineCounts = new Map(); // 归一化行 → 次数（原地打转）
  const jobActivity = { key: jobKey, agent, name: def.name, pid: process.pid, taskHead: [...String(task || '')].slice(0, 60).join(''), startAt: started, lastAt: started, running: true, readOnly: !!read_only, lines: stepLines, exitCode: null, changedCount: null, durationSec: null, lazy: [] };
  let activityDirty = true, lastActivityWrite = 0;
  const flushActivity = (force = false) => {
    const now = Date.now();
    if (!force && (!activityDirty || now - lastActivityWrite < ACTIVITY_WRITE_MS)) return;
    activityDirty = false; lastActivityWrite = now;
    jobActivity.lastAt = stepLines.length ? stepLines[stepLines.length - 1].at : started;
    // C3：只写本进程文件；合并由主进程做（并按 pid 识别被杀的进程）。
    writeActivity([jobActivity]);
  };
  const addStep = (text) => {
    const clean = scrubLine(text, secrets);
    if (!clean) return;
    const at = Date.now();
    stepLines.push({ at, text: clean });
    if (stepLines.length > ACTIVITY_MAX_LINES * 2) stepLines.splice(0, stepLines.length - ACTIVITY_MAX_LINES);
    // 15.6 原地打转：归一化后同一行反复出现。
    const norm = clean.toLowerCase().replace(/\d+/g, '#').slice(0, 80);
    if (norm.length >= 8) {
      const n = (lineCounts.get(norm) || 0) + 1;
      lineCounts.set(norm, n);
      if (n === ACTIVITY_REPEAT_LIMIT && !jobActivity.lazy.some((l) => /原地打转/.test(l)))
        jobActivity.lazy.push(`可能在原地打转（同一输出重复了 ${n} 次）`);
    }
    activityDirty = true; flushActivity();
  };
  const buddy = agent === 'codebuddy' ? createCodeBuddyOutput(addStep) : null;
  let stdoutTail = '', stderrTail = '';
  const feedStream = (which, chunk) => {
    let buf = which === 'out' ? stdoutTail : stderrTail;
    buf += chunk;
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || '';
    if (which === 'out') stdoutTail = buf; else stderrTail = buf;
    for (const line of lines) addStep((which === 'err' ? '[错误输出] ' : '') + line);
  };
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      fs.rmSync(outDir, { recursive: true, force: true });
      return reject(cancelledError());
    }
    const activityHeartbeat = setInterval(() => flushActivity(true), 30000);
    activityHeartbeat.unref();
    let out = '';
    let err = '';
    let launchError;
    // C2：json 事件助手（dsh / 输出方式=每行 JSON 的自定义助手）的事件按类型
    // 出步骤；原始行（含 thinking 正文、tool_result 的文件内容）绝不进步骤。
    const jsonEvents = def.jsonEvents === true;
    const callNames = new Map(); // callId → 工具名
    const eventStep = (event) => {
      if (!event || typeof event !== 'object') return;
      if (event.type === 'tool_call' && typeof event.tool === 'string') {
        if (typeof event.callId === 'string') callNames.set(event.callId, event.tool);
        addStep('工具调用 ' + event.tool);
      } else if (event.type === 'tool_result') {
        const name = (typeof event.callId === 'string' && callNames.get(event.callId)) || '工具';
        addStep('工具完成 ' + name + (event.status === 'error' ? ' ✗' : ' ✓'));
      } else if (event.type === 'thinking') addStep('思考中');
      else if (event.type === 'text') addStep('回答中');
      else if (event.type === 'final') addStep('完成');
      else if (event.type === 'status' && typeof event.phase === 'string') addStep('阶段：' + event.phase);
    };
    let pendingLine = '', droppingLine = false;
    const parseLine = line => {
      if (buddy) return buddy.line(line);
      try { eventStep(JSON.parse(line)); } catch {}
    };
    const parseChunk = chunk => {
      const parts = chunk.split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (!droppingLine) pendingLine += parts[i];
        if (pendingLine.length > 4 * 1024 * 1024) { droppingLine = true; pendingLine = ''; }
        if (i < parts.length - 1) {
          if (!droppingLine) parseLine(pendingLine);
          pendingLine = ''; droppingLine = false;
        }
      }
    };
    const tick = setInterval(() => progress && progress(`${def.name} 工作中… ${Math.round((Date.now() - started) / 1000)}s`), 5000);
    const configuredMinutes = customEntry?.timeoutMin || conf.timeoutMin;
    const adaptive = !configuredMinutes && ['codebuddy','zcode'].includes(agent);
    const finalizeRun = ({ code, finalOut, finalErr, reason = '', hasLaunchError = false }) => {
      let summary = '';
      try {
        summary = fs.readFileSync(outFile, 'utf8');
      } catch {}
      if ((jsonEvents || buddy) && pendingLine && !droppingLine) parseLine(pendingLine);
      const buddyResult = buddy?.finish();
      if (!summary) summary = buddyResult ? buddyResult.text : def.parse ? def.parse(finalOut) : finalOut;
      if (customEntry && !summary && finalErr) summary = finalErr.slice(-3000); // 自定义助手没有 summary 文件：兜底取错误输出
      const after = snapshot(CWD, 20000, read_only);
      const changed = [];
      for (const [f, sig] of after) if (before.get(f) !== sig) changed.push((before.has(f) ? '修改 ' : '新增 ') + path.relative(CWD, f));
      for (const f of before.keys()) if (!after.has(f)) changed.push('删除 ' + path.relative(CWD, f));
      const secs = Math.round((Date.now() - started) / 1000);
      const head = `【${def.name}${useModel ? ' · ' + useModel : ''} · 用时 ${secs} 秒 · 退出码 ${code}】`;
      const files = changed.length ? `\n\n改动的文件（${changed.length}）：\n${changed.slice(0, 200).join('\n')}` : '\n\n没有改动任何文件。';
      const tail = code !== 0 && finalErr ? `\n\n错误输出：\n${finalErr.slice(-3000)}` : '';
      const violation = read_only && changed.length > 0;
      // 15.6 偷懒识别（只提醒，不中断、不重做；判定依据写进 activity 供卡片与总览展示）。
      const failed = violation || code !== 0 || hasLaunchError || !!reason || !!buddyResult?.failed;
      jobActivity.failed = failed;
      jobActivity.interrupted = signal?.aborted === true;
      if (reason) addStep(reason);
        const lazy = [...jobActivity.lazy];
        if (!jobActivity.failed && !read_only && code === 0 && changed.length === 0 && /改|写|建|修|实现|重构|添加|新增|删除|更新|修复/.test(String(task || '')))
          lazy.push('完成，但没有改任何文件，请检查');
        if (!read_only && secs >= Math.round(ACTIVITY_IDLE_MS / 1000) && stepLines.length >= 30 && changed.length === 0 && !lazy.some((l) => /空转|打转/.test(l)))
          lazy.push('只说不做，可能在空转');
        if (!jobActivity.failed && code === 0 && secs < 10 && [...String(task || '')].length > 200)
          lazy.push('完成得异常快，请检查结果');
        if (jobActivity.failed && !jobActivity.interrupted) lazy.push('有报错，请检查');
        jobActivity.lazy = [...new Set(lazy)];
      jobActivity.running = false; jobActivity.endedAt = Date.now(); jobActivity.exitCode = code; jobActivity.changedCount = changed.length; jobActivity.durationSec = secs;
      flushActivity(true);
      resolve({ text: `${reason ? reason + '\n' : ''}${violation ? '只读派活违规：助手修改了工作区，请审核以下文件。\n' : ''}${head}\n\n${(summary || '（没有输出）').trim().slice(-30000)}${files}${tail}\n\n请审核以上改动。`, failed, exitCode: code });
    };

    if (useCliBridge) {
      let argv;
      try {
        argv = def.args({ task, model: useModel, cwd: CWD, readOnly: read_only, outFile });
      } catch (e) {
        clearInterval(activityHeartbeat); clearInterval(tick);
        fs.rmSync(outDir, { recursive: true, force: true });
        return reject(e);
      }
      flushActivity(true);
      const timeoutMs = (configuredMinutes || (adaptive ? 38 : 20)) * 60000;
      const { requestRunCli } = require('./claude-window-client');
      requestRunCli({
        args: { agent, argv, cwd: CWD, extraEnv, timeoutMs },
        signal,
        timeoutMs: timeoutMs + 60000,
        onEvent: (ev) => {
          if (ev.type !== 'cli' || typeof ev.data !== 'string') return;
          if (ev.stream === 'out') {
            out += ev.data;
            if (out.length > 400000) out = out.slice(-400000);
            if (buddy || jsonEvents) return parseChunk(ev.data);
            feedStream('out', ev.data);
          } else if (ev.stream === 'err') {
            err += ev.data;
            if (err.length > 50000) err = err.slice(-50000);
            feedStream('err', ev.data);
          }
        },
      }).then((res) => {
        clearInterval(activityHeartbeat); clearInterval(tick);
        let reason = res?.stopReason || '';
        if (res?.launchErrorCode === 'ENOENT') {
          requestAgentInstall(HELPER_DATA_DIR, def.name, agent);
          reason = `${def.name} 没安装，请在协作中心点「一键安装」`;
        }
        finalizeRun({
          code: res?.exitCode ?? 1,
          finalOut: typeof res?.out === 'string' && !out ? res.out : out,
          finalErr: typeof res?.err === 'string' && !err ? res.err : err,
          reason,
          hasLaunchError: !!res?.launchErrorCode,
        });
      }).catch((e) => {
        clearInterval(activityHeartbeat); clearInterval(tick);
        if (e.code === 'CLAUDE_WINDOW_CANCELLED') {
          finalizeRun({ code: 1, finalOut: out, finalErr: err, reason: '请求已取消，助手已停止', hasLaunchError: false });
        } else {
          finalizeRun({ code: 1, finalOut: out, finalErr: err || e.message, reason: '无法启动 ' + def.name + '：' + e.message, hasLaunchError: true });
        }
      }).finally(() => {
        try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
      });
      return;
    }

    let p;
    try {
      const args = def.args({ task, model: useModel, cwd: CWD, readOnly: read_only, outFile });
      const env = assistantLaunchEnv(cleanEnv,agent);
      assertAssistantCommand(findExecutable(def.bin(conf),env)||def.bin(conf),args);
      p = spawn(def.bin(conf), args, { cwd: CWD, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      clearInterval(activityHeartbeat); clearInterval(tick);
      fs.rmSync(outDir, { recursive: true, force: true });
      return reject(e);
    }
    const job = manageProcess(p);
    p.once('spawn', () => flushActivity(true));
    p.stdout.setEncoding('utf8'); p.stderr.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      out += d;
      if (out.length > 400000) out = out.slice(-400000);
      if (buddy || jsonEvents) return parseChunk(d);
      feedStream('out', String(d));
    });
    p.stderr.on('data', (d) => {
      err += d;
      if (err.length > 50000) err = err.slice(-50000);
      feedStream('err', String(d));
    });
    const stop = (reason) => { job.stop(reason).catch((e) => { err += '\n停止助手失败：' + e.message; }); };
    const onAbort = () => stop('请求已取消，助手已停止');
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    // An explicitly configured timeout remains absolute. For the two helpers
    // that used to be killed at 20m, extend only while there is recent work.
    const minute = 60000;
    const deadline = started + (adaptive ? 38 : configuredMinutes || 20) * minute;
    let checkpoint = before;
    let timer;
    const checkTimeout = () => {
      const now = Date.now();
      if (adaptive && now < deadline) {
        const recentStep = stepLines.some(line => now - line.at < 10 * minute);
        let recentWrite = false;
        if (!read_only) {
          const current = snapshot(CWD);
          for (const [file, sig] of current) {
            if (sig !== checkpoint.get(file) && Number(sig.split(':')[0]) >= now - 10 * minute) { recentWrite = true; break; }
          }
          checkpoint = current;
        }
        if (recentStep || recentWrite) {
          timer = setTimeout(checkTimeout, Math.min(10 * minute, deadline - now));
          return;
        }
      }
      stop('助手运行超时，已停止');
    };
    timer = setTimeout(checkTimeout, (configuredMinutes || 20) * minute);
    p.stdout.on('error', (e) => stop('读取助手输出失败：' + e.message));
    p.stderr.on('error', (e) => stop('读取助手错误输出失败：' + e.message));
    p.on('error', (e) => {
      launchError = e;
      // 20.4：启动失败且是「命令不存在」（ENOENT）——按未安装处理，绝不自动安装。
      if (e.code === 'ENOENT') {
        requestAgentInstall(HELPER_DATA_DIR, def.name, agent);
        stop(`${def.name} 没安装，请在协作中心点「一键安装」`);
        return;
      }
      stop('无法启动 ' + def.name + '：' + e.message);
    });
    p.on('exit', () => stop());
    p.on('close', async (code) => {
      clearInterval(activityHeartbeat);
      clearInterval(tick);
      clearTimeout(timer);
      try {
        await job.stop();
        finalizeRun({ code, finalOut: out, finalErr: err, reason: job.reason, hasLaunchError: !!launchError });
      } catch (e) { reject(e); }
      finally {
        signal?.removeEventListener('abort', onAbort);
        try { fs.rmSync(outDir, { recursive: true, force: true }); } catch {}
        job.finish();
      }
    });
  });
  }
}

// ---------- JSON-RPC ----------
function send(obj) {
  if (!shuttingDown && !process.stdout.destroyed) process.stdout.write(JSON.stringify(obj) + '\n');
}

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// 每个仍在执行的 tools/call 一个控制器，notifications/cancelled 只中止
// params.requestId 对应的那一个，避免并发取消互相影响。
const requestControllers=new Map();
let claudeWindowRequests=0;
const rpcError = (id, code, message) => send({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

async function handle(msg) {
  if (shuttingDown) return;
  if (!record(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' ||
      (msg.id !== undefined && msg.id !== null && typeof msg.id !== 'string' && typeof msg.id !== 'number')) {
    return rpcError(null, -32600, 'Invalid request');
  }
  const { id, method, params } = msg;
  if (params !== undefined && !record(params)) return rpcError(id, -32602, 'Invalid params');
  if(method==='notifications/cancelled'&&id===undefined){requestControllers.get(params?.requestId)?.abort();return;}
  if (method.startsWith('notifications/') && id === undefined) return;
  if (id === undefined) return; // 不执行没有响应通道的工具请求。
  if (method === 'initialize') {
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: (params && params.protocolVersion) || '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'claude-desktop-helpers', version: VERSION },
        instructions: '协作中心：可以把简单任务交给其他模型或编程助手，并生成图片和视频。派出去的结果需要你审核。',
      },
    });
  }
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: toolList() } });
  if (method === 'tools/call') {
    if (!record(params) || typeof params.name !== 'string' || !params.name ||
        (params.arguments !== undefined && !record(params.arguments)) ||
        (params._meta !== undefined && !record(params._meta))) return rpcError(id, -32602, 'Invalid tool params');
    const name = params.name;
    const args = params.arguments || {};
    const token = params._meta && params._meta.progressToken;
    let n = 0;
    const progress = token != null ? (message) => send({ jsonrpc: '2.0', method: 'notifications/progress', params: { progressToken: token, progress: ++n, message } }) : null;
    const isClaudeWindow=name==='run_agent'&&args.agent==='claude-window';
    if(isClaudeWindow&&(claudeWindowRequests>=34||requestControllers.has(id)))return rpcError(id,-32600,'Claude window request busy');
    if(requestControllers.has(id))return rpcError(id,-32600,'Duplicate request id');
    const controller=new AbortController();
    requestControllers.set(id,controller);
    if(isClaudeWindow)claudeWindowRequests++;
    const signal=controller.signal;
    try {
      let result;
      if (name === 'ask_model') result = await askModel(args,signal);
      else if (name === 'generate_image') result = await generateImage(args,signal);
      else if (name === 'generate_video') result = await generateVideo(args,signal);
      else if (name === 'run_agent') result = await runAgent(args,progress,signal);
      else result = textResult('未知工具：' + name, true);
      return send({ jsonrpc: '2.0', id, result });
    } catch (e) {
      return send({ jsonrpc: '2.0', id, result: textResult(`${name} 失败：${e.message}`, true) });
    } finally{if(requestControllers.get(id)===controller){requestControllers.delete(id);if(isClaudeWindow)claudeWindowRequests--;}}
  }
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} });
  if (id != null) send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } });
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      rpcError(null, -32700, 'Parse error');
      continue;
    }
    const task = handle(msg).catch(() => rpcError(record(msg) ? msg.id : null, -32603, 'Internal error'));
    pendingRequests.add(task);
    task.then(() => pendingRequests.delete(task), () => pendingRequests.delete(task));
  }
});
process.stdin.on('end', shutdown);
process.stdin.on('close', shutdown);
process.stdin.on('error', shutdown);
process.stdout.on('error', shutdown);
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
