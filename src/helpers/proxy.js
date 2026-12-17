// 本地协议转换：把 Claude 协议（/v1/messages）请求转成 OpenAI 协议（/chat/completions），
// 让 Claude CLI 也能驱动只支持 OpenAI 协议的模型（工具调用、流式输出都转换）。
'use strict';
const http = require('node:http');
const {ChatGPTRequestError} = require('../chatgpt-transport');
const {buildRequest,normalizeResponse,adaptStream,createProtocolState}=require('./model-protocol');
const crypto = require('node:crypto');
const { createThinkFilter, stripThink } = require('./think-filter');
const { httpAllowed } = require('../renderer/provider-usable');
const modelEffort = require('../renderer/model-effort');

const rid = (p) => p + crypto.randomBytes(12).toString('hex');
const UPSTREAM_LINE_LIMIT = 1024 * 1024;
const UPSTREAM_ERROR_LIMIT = 64 * 1024;
const UPSTREAM_JSON_LIMIT = 20 * 1024 * 1024;

class UpstreamTooLarge extends Error {
  constructor() {
    super('upstream response too large');
    this.code = 'UPSTREAM_TOO_LARGE';
  }
}

// Cancellation is best-effort cleanup. Abort before calling cancel, and never
// let an abnormal never-settling cancel keep the request handler alive.
function cancelWithin(stream) {
  try {
    const pending = stream && stream.cancel ? stream.cancel() : null;
    if (!pending || typeof pending.then !== 'function') return;
    return Promise.race([pending.catch(() => {}), new Promise((resolve) => { const timer = setTimeout(resolve, 100); timer.unref?.(); })]);
  } catch {}
}

// The proxy must never buffer an upstream body without a limit. Cancel the
// reader and abort the fetch as soon as the bound is crossed so a hostile or
// broken provider cannot make the desktop process grow without bound.
async function readBounded(upstream, limit, controller) {
  const body = upstream.body;
  if (!body) throw new UpstreamTooLarge();
  const declared = Number(upstream.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) {
    controller.abort();
    await cancelWithin(body);
    throw new UpstreamTooLarge();
  }
  const reader = body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        // Abort first. A broken cancel() can otherwise reject or never settle,
        // leaving the oversized fetch reading forever.
        controller.abort();
        await cancelWithin(reader);
        throw new UpstreamTooLarge();
      }
      chunks.push(Buffer.from(value));
    }
  } finally {
    try { reader.releaseLock(); } catch {}
  }
  return Buffer.concat(chunks, total);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

// ---------- G8：思考内容（reasoning_content）往返 ----------
// DeepSeek 等思考模型要求「带过 tool_calls 的 assistant 消息」在下一轮回传
// reasoning_content。代理两个方向都保留：
//   响应方向：reasoning_content → Anthropic thinking 块（流式含 signature_delta），
//     CLI 若把它回传，toOpenAI 直接还原成 reasoning_content；
//   请求方向：CLI 不回传时按 tool_use id 从有界缓存回填（LRU，8MiB），
//     重启 --resume 接上后未命中回填空字符串（已实测可通过 DeepSeek 校验）。
// 只在「观察到这家服务真的返回过 reasoning_content」或「它因缺思考内容报过
// 400」之后才注入字段——agnes 等不带思考的服务的请求与响应字节完全不变。
const REASONING_CACHE_BYTES = 8 * 1024 * 1024;
function createReasoningCache(limit = REASONING_CACHE_BYTES) {
  const entries = new Map();
  let bytes = 0;
  const sizeOf = (value) => Buffer.byteLength(String(value));
  function evict() {
    while (bytes > limit && entries.size) {
      const first = entries.keys().next().value;
      bytes -= sizeOf(entries.get(first));
      entries.delete(first);
    }
  }
  return {
    set(id, text) {
      if (typeof id !== 'string' || !id || typeof text !== 'string' || !text) return;
      if (entries.has(id)) { bytes -= sizeOf(entries.get(id)); entries.delete(id); }
      if (sizeOf(text) > limit) return;
      entries.set(id, text); bytes += sizeOf(text); evict();
    },
    get(id) {
      if (typeof id !== 'string' || !id) return undefined;
      const value = entries.get(id);
      if (value === undefined) return undefined;
      entries.delete(id); entries.set(id, value); // LRU 触碰
      return value;
    },
  };
}
const reasoningSignature = (value) =>
  'proxyrc-' + crypto.createHash('sha256').update(String(value)).digest('base64url').slice(0, 43);

// ---------- 请求：Claude → OpenAI ----------
function toOpenAI(body, model, opts = {}) {
  const messages = [];
  const systemParts = [textOf(body.system)];

  for (const m of body.messages || []) {
    if (m.role === 'system') {
      systemParts.push(textOf(m.content));
      continue;
    }
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content || [];
    if (m.role === 'user') {
      const parts = [];
      for (const b of blocks) {
        if (b.type === 'tool_result') {
          const resultParts = Array.isArray(b.content) ? b.content : [];
          if (opts.toolImages && resultParts.some(part => part.type === 'image' && part.source?.type === 'base64')) {
            const content = [];
            if (b.is_error) content.push({type:'text',text:'[错误]'});
            for (const part of resultParts) {
              if (part.type === 'text') content.push({type:'text',text:part.text});
              if (part.type === 'image' && part.source?.type === 'base64' && /^image\/(png|jpeg|webp|gif)$/.test(part.source.media_type)) {
                content.push({type:'image_url',image_url:{url:'data:'+part.source.media_type+';base64,'+part.source.data}});
              }
            }
            messages.push({role:'tool',tool_call_id:b.tool_use_id,content});
          } else {
            const out = typeof b.content === 'string' ? b.content : resultParts.map(c => c.type === 'text' ? c.text : c.type === 'image' ? '[图片]' : '').join('\n');
            messages.push({role:'tool',tool_call_id:b.tool_use_id,content:(b.is_error ? '[错误] ' : '') + (out || '(空)')});
          }
        } else if (b.type === 'text') parts.push({ type: 'text', text: b.text });
        else if (b.type === 'image' && b.source) {
          const url = b.source.type === 'base64' ? `data:${b.source.media_type};base64,${b.source.data}` : b.source.url;
          parts.push({ type: 'image_url', image_url: { url } });
        } else if (b.type === 'document') parts.push({ type: 'text', text: '[附件文档]' });
      }
      if (parts.length) messages.push({ role: 'user', content: parts.every((p) => p.type === 'text') ? parts.map((p) => p.text).join('\n') : parts });
    } else {
      const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const calls = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input || {}) } }));
      const msg = { role: 'assistant', content: text || (calls.length ? null : '') };
      if (calls.length) msg.tool_calls = calls;
      // G8（A1 修订）：DeepSeek 思考模式要求**所有** assistant 消息都回传
      // reasoning_content，不只是带 tool_calls 的那些。CLI 回传的 thinking 块
      // 直接还原；required 时缺的一律补——带 tool_calls 的按缓存回填，其余补空串。
      const thinking = blocks.filter((b) => b.type === 'thinking').map((b) => (typeof b.thinking === 'string' ? b.thinking : '')).join('');
      if (thinking) {
        msg.reasoning_content = thinking;
      } else if (opts.reasoningRequired === true) {
        const cached = calls.length
          ? calls.map((c) => (opts.cache ? opts.cache.get(c.id) : undefined)).find((v) => typeof v === 'string' && v.length)
          : undefined;
        msg.reasoning_content = typeof cached === 'string' ? cached : '';
      }
      messages.push(msg);
    }
  }

  const system = systemParts.filter(Boolean).join('\n\n');
  if (system) messages.unshift({ role: 'system', content: system });
  const out = { model, messages, stream: !!body.stream };
  if (body.max_tokens) out.max_tokens = body.max_tokens;
  if (body.temperature != null) out.temperature = body.temperature;
  if (body.top_p != null) out.top_p = body.top_p;
  if (body.stop_sequences && body.stop_sequences.length) out.stop = body.stop_sequences;
  if (body.stream) out.stream_options = { include_usage: true };
  const tools = (body.tools || []).filter((t) => t.input_schema);
  if (tools.length) {
    out.tools = tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.input_schema } }));
    const tc = body.tool_choice;
    if (tc && tc.type === 'any') out.tool_choice = 'required';
    else if (tc && tc.type === 'tool') out.tool_choice = { type: 'function', function: { name: tc.name } };
    else if (tc && tc.type === 'none') out.tool_choice = 'none';
  }
  return out;
}

const STOP = { stop: 'end_turn', length: 'max_tokens', tool_calls: 'tool_use', function_call: 'tool_use', content_filter: 'end_turn' };

// ---------- 非流式响应：OpenAI → Claude ----------
function fromOpenAI(data, model, opts = {}) {
  const choice = (data.choices || [])[0] || {};
  const msg = choice.message || {};
  // 20.3：思考可能来自 reasoning_content，也可能内嵌在 <think>…</think> 正文里。
  const thinkPart = stripThink(typeof msg.content === 'string' ? msg.content : textOf(msg.content));
  const reasoning = (typeof msg.reasoning_content === 'string' ? msg.reasoning_content : '') + thinkPart.thinking;
  const visibleContent = thinkPart.visible;
  const content = [];
  // G8：思考块放在 text 前面；同时按 tool_use id 记入缓存供下一轮回填。
  if (reasoning) content.push({ type: 'thinking', thinking: reasoning, signature: reasoningSignature(reasoning) });
  if (visibleContent) content.push({ type: 'text', text: visibleContent });
  for (const c of msg.tool_calls || []) {
    let input = {};
    try {
      input = JSON.parse(c.function.arguments || '{}');
    } catch {}
    content.push({ type: 'tool_use', id: c.id || rid('toolu_'), name: c.function.name, input });
  }
  if (reasoning && opts.cache) for (const c of msg.tool_calls || []) if (c && c.id) opts.cache.set(c.id, reasoning);
  const u = data.usage || {};
  return {
    id: data.id || rid('msg_'),
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: (msg.tool_calls && msg.tool_calls.length) ? 'tool_use' : STOP[choice.finish_reason] || 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: u.prompt_tokens || 0, output_tokens: u.completion_tokens || 0 },
  };
}

// ---------- 流式响应：OpenAI SSE → Claude SSE ----------
async function pipeStream(upstream, res, model, opts = {}) {
  const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  send('message_start', { message: { id: rid('msg_'), type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 0, output_tokens: 0 } } });

  let index = -1;
  let open = null;
  const toolCalls = new Map(); // 参数可能按 0、1、0 的顺序交错到达；收齐后逐块发布。
  let finish = null;
  let usage = {};
  // G8：流式思考内容攒成 thinking 块（放在 text 前），结束补 signature_delta。
  // 20.3：正文里的 <think>…</think> 同样剥成思考（vLLM/qwen3 等本地模型）。
  let reasoning = '';
  let sawReasoning = false;
  const thinkFilter = createThinkFilter();
  const pushThinking = (part) => {
    if (!part) return;
    sawReasoning = true;
    reasoning += part;
    if (open !== 'thinking') {
      closeBlock();
      index++;
      open = 'thinking';
      send('content_block_start', { index, content_block: { type: 'thinking', thinking: '' } });
    }
    send('content_block_delta', { index, delta: { type: 'thinking_delta', thinking: part } });
  };
  const closeBlock = () => {
    if (open) {
      if (open === 'thinking' && reasoning) send('content_block_delta', { index, delta: { type: 'signature_delta', signature: reasoningSignature(reasoning) } });
      send('content_block_stop', { index });
    }
    open = null;
  };

  const decoder = new TextDecoder();
  let buf = '';
  const reader = upstream.body.getReader();
  try { for (;;) {
    const {done, value: chunk} = await reader.read();
    if (done) break;
    opts.onProgress?.();
    buf += decoder.decode(chunk, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      if (Buffer.byteLength(buf.slice(0, i)) > UPSTREAM_LINE_LIMIT) throw new UpstreamTooLarge();
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let d;
      try {
        d = JSON.parse(payload);
      } catch {
        continue;
      }
      if (d.usage) usage = d.usage;
      const choice = (d.choices || [])[0];
      if (!choice) continue;
      const delta = choice.delta || {};
      if (typeof delta.reasoning_content === 'string' && delta.reasoning_content) {
        pushThinking(delta.reasoning_content);
      }
      if (delta.content) {
        // 20.3：<think> 思考段（可能跨块）剥成 thinking；可见部分照常进 text 块。
        const parts = thinkFilter.feed(delta.content);
        pushThinking(parts.thinking);
        if (parts.visible) {
          if (open !== 'text') {
            closeBlock();
            index++;
            open = 'text';
            send('content_block_start', { index, content_block: { type: 'text', text: '' } });
          }
          send('content_block_delta', { index, delta: { type: 'text_delta', text: parts.visible } });
        }
      }
      for (const tc of delta.tool_calls || []) {
        const n = tc.index ?? 0;
        if (!toolCalls.has(n)) toolCalls.set(n, { id: '', name: '', args: '' });
        const call = toolCalls.get(n);
        if (tc.id) call.id = tc.id;
        if (tc.function?.name) call.name += tc.function.name;
        if (tc.function?.arguments) call.args += tc.function.arguments;
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    if (Buffer.byteLength(buf) > UPSTREAM_LINE_LIMIT) throw new UpstreamTooLarge();
  }} catch (error) {
    opts.controller?.abort();
    await cancelWithin(reader);
    throw error;
  } finally { try { reader.releaseLock(); } catch {} }
  closeBlock();
  // 流末尾未闭合的 <think> 剩余段按思考处理。
  const flushed = thinkFilter.flush();
  pushThinking(flushed.thinking);
  if (flushed.visible) {
    if (open !== 'text') {
      index++;
      open = 'text';
      send('content_block_start', { index, content_block: { type: 'text', text: '' } });
    }
    send('content_block_delta', { index, delta: { type: 'text_delta', text: flushed.visible } });
  }
  if (reasoning && opts.cache) for (const call of toolCalls.values()) if (call.id) opts.cache.set(call.id, reasoning);
  for (const call of toolCalls.values()) {
    index++;
    send('content_block_start', { index, content_block: { type: 'tool_use', id: call.id || rid('toolu_'), name: call.name, input: {} } });
    if (call.args) send('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: call.args } });
    send('content_block_stop', { index });
  }
  send('message_delta', {
    delta: { stop_reason: toolCalls.size ? 'tool_use' : STOP[finish] || 'end_turn', stop_sequence: null },
    usage: { input_tokens: usage.prompt_tokens || 0, output_tokens: usage.completion_tokens || 0 },
  });
  send('message_stop', {});
  res.end();
  return { reasoning: sawReasoning };
}

function sendError(res, status, message, type = status === 401 ? 'authentication_error' : 'api_error') {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.end(`event: error\ndata: ${JSON.stringify({ type: 'error', error: { type: 'api_error', message } })}\n\n`);
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ type: 'error', error: { type, message } }));
}

function readBody(req, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    const cleanup = () => {
      clearTimeout(timer);
      req.off('data', onData); req.off('end', onEnd); req.off('aborted', onAborted); req.off('error', onError);
    };
    const fail = (status, message) => { cleanup(); req.resume(); reject(Object.assign(new Error(message), { status })); };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > maxBytes) return fail(413, 'request body too large');
      chunks.push(chunk);
    };
    const onEnd = () => { cleanup(); resolve(Buffer.concat(chunks).toString('utf8')); };
    const onAborted = () => fail(400, 'request cancelled');
    const onError = () => fail(400, 'invalid request');
    const timer = setTimeout(() => fail(408, 'request body timeout'), timeoutMs);
    req.on('data', onData); req.on('end', onEnd); req.on('aborted', onAborted); req.on('error', onError);
    if (Number(req.headers['content-length']) > maxBytes) fail(413, 'request body too large');
  });
}

// getProvider(id) -> { baseUrl, apiKey }
function startProxy(getProvider, { maxBodyBytes = 20 * 1024 * 1024, upstreamTimeoutMs = 300000, requestTimeoutMs = 30000, maxUpstreamErrorBytes = UPSTREAM_ERROR_LIMIT, maxUpstreamJsonBytes = UPSTREAM_JSON_LIMIT } = {}) {
  const errorLimit = Number.isSafeInteger(maxUpstreamErrorBytes) && maxUpstreamErrorBytes > 0 && maxUpstreamErrorBytes <= UPSTREAM_ERROR_LIMIT ? maxUpstreamErrorBytes : UPSTREAM_ERROR_LIMIT;
  const jsonLimit = Number.isSafeInteger(maxUpstreamJsonBytes) && maxUpstreamJsonBytes > 0 && maxUpstreamJsonBytes <= UPSTREAM_JSON_LIMIT ? maxUpstreamJsonBytes : UPSTREAM_JSON_LIMIT;
  return new Promise((resolve, reject) => {
    const token = crypto.randomBytes(32).toString('hex');
    // G8：思考内容缓存与「该服务要求回传思考」标记按代理进程维护。
    const reasoningCache = createReasoningCache();
    const protocolState = createProtocolState();
    const reasoningSeen = new Set();
    const server = http.createServer(async (req, res) => {
      const m = (req.url || '').match(/^\/p\/([^/]+)\/([^/]+)(?:\/effort\/([a-z]+))?(?:\/profile\/(?<profile>[a-zA-Z0-9_-]{1,128}))?\/v1\/messages(\/count_tokens)?(\?.*)?$/);
      if (!m || !/^[a-f0-9]{64}$/.test(m[1]) || !crypto.timingSafeEqual(Buffer.from(m[1]), Buffer.from(token))) return sendError(res, 401, 'invalid proxy token');
      if (req.method !== 'POST') return sendError(res, 404, 'not found');
      const controller = new AbortController();
      const cancel = () => { if (!res.writableFinished) controller.abort(); };
      req.on('aborted', cancel);
      res.on('close', cancel);
      let timer;
      let timedOut = false;
      let forwarding = false;
      try {
        const raw = await readBody(req, maxBodyBytes, requestTimeoutMs);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          return sendError(res, 400, 'invalid json');
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) return sendError(res, 400, 'invalid request');
        let providerId;
        try { providerId = decodeURIComponent(m[2]); } catch { return sendError(res, 400, 'invalid provider'); }
        const accountRoute = providerId === 'chatgpt-plan';
        if (!accountRoute && m.groups.profile) return sendError(res,400,'invalid provider profile');
        if (!accountRoute && m[5]) return res.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 3.5) }));
        const prov = await getProvider(providerId);
        if (accountRoute && (!m.groups.profile || m.groups.profile !== prov?.chatgptProfileId)) return sendError(res,409,'ChatGPT 账户已变更，请重新启动这一轮对话');
        if (m[5]) return res.end(JSON.stringify({ input_tokens: Math.ceil(raw.length / 3.5) }));
        if (!prov) return sendError(res, 404, '找不到这个模型服务，请检查协作中心的配置');
        // B3：以前保存过的「公网 http + 密钥」配置在运行时同样拒绝，密钥不能明文出门。
        if (!httpAllowed(prov.baseUrl)) return sendError(res, 400, '公网地址必须用 https，否则密钥会明文传输');
        const model = body.model;
        const effort = m[3];
        if (effort && !modelEffort.supported(prov,model).includes(effort)) return sendError(res,400,'当前模型不支持这个思考档位');
        const makeRequest = reasoningRequired => {
          const toolImages = prov.protocol === 'openai-responses' && prov.models?.find(item=>item.id===model)?.supportsVision !== false;
          const request = buildRequest(prov,toOpenAI(body,model,{cache:reasoningCache,reasoningRequired,toolImages}),protocolState);
          modelEffort.apply(prov,model,effort,request.body);
          return request;
        };
        const request = makeRequest(reasoningSeen.has(providerId));
        const upstreamUrl = request.url;
        forwarding = true;
        timer = setTimeout(() => { timedOut = true; controller.abort(); }, upstreamTimeoutMs);
        const onProgress = () => timer.refresh();
        let payloadBody = JSON.stringify(request.body);
        // 20.3：本地模型可以没有密钥——此时不发 Authorization 头（原来发的是空 Bearer）。
        const headers = request.headers;
        let upstream;
        for (let attempt = 0; ; attempt++) {
          upstream = typeof prov.chatgptRequest === 'function'
            ? await prov.chatgptRequest(request.body, controller.signal, body.stream === true, onProgress)
            : await fetch(upstreamUrl, {
            method: 'POST',
            headers,
            body: payloadBody,
            signal: controller.signal, redirect:'error',
          });
          onProgress();
          if (upstream.ok) break;
          // G8 自愈：服务因缺 reasoning_content 报 400 时，记住这一要求并回填后
          // 立即重试一次（缓存未命中回填空字符串）；错误正文不回传给客户端。
          const errText = await readBounded(upstream, errorLimit, controller);
          const errStr = errText.toString('utf8');
          if (upstream.status === 400) {
            let error;
            try { error = JSON.parse(errStr).error; } catch {}
            if (error?.type === 'exceed_context_size_error' && Number.isSafeInteger(error.n_ctx) && error.n_ctx > 0 &&
                Number.isSafeInteger(error.n_prompt_tokens) && error.n_prompt_tokens >= error.n_ctx) {
              return sendError(res, 400, `prompt is too long: ${error.n_prompt_tokens} tokens > ${error.n_ctx} maximum`, 'invalid_request_error');
            }
          }
          if ((!prov.protocol||['openai','azure-openai'].includes(prov.protocol)) && upstream.status === 400 && attempt === 0 && /reasoning_content/i.test(errStr)) {
            reasoningSeen.add(providerId);
            payloadBody = JSON.stringify(makeRequest(true).body);
            continue;
          }
          return sendError(res, upstream.status, `${prov.name || '上游'} 返回 HTTP ${upstream.status}`);
        }
        if (body.stream) {
          const info = await pipeStream(adaptStream(prov,upstream,{state:protocolState,maxBytes:jsonLimit,maxEventBytes:UPSTREAM_LINE_LIMIT,onProgress}), res, model, { cache: reasoningCache, controller, onProgress });
          if (info && info.reasoning) reasoningSeen.add(providerId);
          return;
        }
        const payload = await readBounded(upstream, jsonLimit, controller);
        let data;
        try {
          data = JSON.parse(payload.toString('utf8'));
        } catch {
          return sendError(res, 502, '上游返回了无法解析的响应');
        }
        data = normalizeResponse(prov,data,protocolState);
        const message = data && data.choices && data.choices[0] && data.choices[0].message;
        if (message && typeof message.reasoning_content === 'string' && message.reasoning_content) reasoningSeen.add(providerId);
        const result = fromOpenAI(data, model, { cache: reasoningCache });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      } catch (e) {
        const oversize = e && e.code === 'UPSTREAM_TOO_LARGE';
        const status = oversize ? 502 : timedOut ? 504 : e.status || (forwarding ? 502 : 400);
        if (status === 413 || status === 408) res.setHeader('Connection', 'close');
        const detail = e instanceof ChatGPTRequestError ? e.message : oversize ? '上游响应过大' : timedOut ? 'upstream timeout' : forwarding ? '连接上游失败' : (e.status ? String(e.message).slice(0, 120) : 'invalid request');
        sendError(res, status, detail);
      } finally {
        clearTimeout(timer);
        req.off('aborted', cancel);
        res.off('close', cancel);
      }
    });
    server.requestTimeout = requestTimeoutMs;
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, token }));
  });
}

module.exports = { startProxy, toOpenAI, fromOpenAI, pipeStream, createReasoningCache, UPSTREAM_ERROR_LIMIT, UPSTREAM_JSON_LIMIT, UPSTREAM_LINE_LIMIT };
