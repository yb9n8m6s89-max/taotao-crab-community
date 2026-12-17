'use strict';

const chatgptFetch = require('./chatgpt-network.cjs');
const { createHash } = require('node:crypto');
const RESPONSES_URL = 'https://api.openai.com/v1/responses';
const NAMESPACE = 'crab';
const LIMIT_MESSAGES = Object.freeze({
  subscription_sharing_usage_limit_exceeded: '此应用使用 ChatGPT 套餐已达上限，请查看官方用量页。',
  subscription_sharing_usage_unavailable: 'ChatGPT 暂时无法查询套餐用量，请稍后重试。',
  subscription_sharing_user_not_eligible: '当前 ChatGPT 账户或工作区不支持共享套餐。',
});
class ChatGPTRequestError extends Error {
  constructor(code, status = 502) {
    super(LIMIT_MESSAGES[code] || 'ChatGPT 请求未完成（' + code + '）');
    this.code = code;
    this.status = status;
  }
}

function toolName(name) {
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(name)) return name;
  return 'tool_' + createHash('sha256').update(name).digest('hex').slice(0,48);
}

// See developers.openai.com/siwc/token-sharing-open-source/preview-limitations.
function planRequest(body) {
  let tools = body.tools || [];
  const names = new Map(tools.map(t => [toolName(t.name), t.name]));
  const input = body.input.map(item => {
    if (item.role === 'system') return {...item,role:'developer'};
    if (item.type === 'function_call') {
      return {...item, name:toolName(item.name), namespace:NAMESPACE};
    }
    return item;
  });
  const value = {model:body.model, input, stream:true, store:false, include:['reasoning.encrypted_content']};
  if (body.reasoning?.effort) value.reasoning = {effort:body.reasoning.effort};
  if (body.tool_choice && typeof body.tool_choice === 'object') {
    tools = tools.filter(t => t.name === body.tool_choice.name);
    if (!tools.length) throw new ChatGPTRequestError('unknown_tool',400);
    value.tool_choice = 'required';
  } else if (body.tool_choice) value.tool_choice = body.tool_choice;
  if (tools.length) value.tools = [{type:'namespace',name:NAMESPACE,description:'Tools available in this local Claude Code session.',tools:tools.map(t=>({...t,name:toolName(t.name)}))}];
  return {value,names};
}

async function* readEvents(body, signal, onProgress) {
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8',{fatal:true});
  let buffer = '', lines = [], bytes = 0, total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const {value, done} = await reader.read();
      if (value?.byteLength) onProgress?.();
      total += value?.byteLength || 0;
      if (total > 20 * 1024 * 1024) throw new ChatGPTRequestError('response_too_large');
      buffer += done ? decoder.decode() : decoder.decode(value,{stream:true});
      for (;;) {
        const match = /\r\n|\n|\r/.exec(buffer);
        if (!match || !done && match[0] === '\r' && match.index === buffer.length-1) break;
        const line = buffer.slice(0,match.index);
        buffer = buffer.slice(match.index+match[0].length);
        bytes += Buffer.byteLength(line)+match[0].length;
        if (bytes > 1024*1024) throw new ChatGPTRequestError('event_too_large');
        if (line.startsWith('data:')) lines.push(line.slice(5).trimStart());
        if (!line) {
          if (lines.length) {
            const raw = lines.join('\n');
            if (raw === '[DONE]') return;
            let event;
            try { event = JSON.parse(raw); } catch { throw new ChatGPTRequestError('invalid_stream'); }
            yield event;
          }
          lines = [];
          bytes = 0;
        }
      }
      if (Buffer.byteLength(buffer)+bytes > 1024*1024) throw new ChatGPTRequestError('event_too_large');
      if (done) break;
    }
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}

function checkedEvents(upstream, names, signal, onFailure, onComplete, onProgress, onRateLimits) {
  function restore(item) {
    if (item?.type !== 'function_call') return item;
    if ((item.namespace && item.namespace !== NAMESPACE) || !names.has(item.name)) throw new ChatGPTRequestError('unknown_tool');
    return {...item,name:names.get(item.name)};
  }
  return (async function* () {
    const items = new Map();
    let visibleText = '';
    for await (const e of readEvents(upstream.body,signal,onProgress)) {
      if (e.type === 'codex.rate_limits') {
        onRateLimits?.(e);
        continue;
      }
      if (e.type === 'response.failed' || e.type === 'error') {
        const code = e.response?.error?.code ?? e.error?.code ?? e.code;
        const error = new ChatGPTRequestError(Object.hasOwn(LIMIT_MESSAGES,code) ? code : 'inference_failed');
        onFailure(error.code);
        throw error;
      }
      if (e.type === 'response.incomplete') throw new ChatGPTRequestError('response_incomplete');
      if (e.type === 'response.output_text.delta' && typeof e.delta === 'string') visibleText += e.delta;
      if (e.item) {
        e.item = restore(e.item);
        if (e.type === 'response.output_item.done') items.set(e.output_index,e.item);
      }
      if (e.type === 'response.completed') {
        if (e.response?.status !== 'completed') throw new ChatGPTRequestError('invalid_completion');
        const output = e.response.output;
        e.response = {...e.response,output:output?.length ? output.map(restore) : [...items.entries()].sort(([a],[b])=>a-b).map(([,item])=>item)};
        const text = e.response.output.filter(item=>item.type==='message').flatMap(item=>item.content || []).filter(part=>part.type==='output_text').map(part=>part.text).join('');
        if (text.startsWith(visibleText) && text.length > visibleText.length) yield {type:'response.output_text.delta',delta:text.slice(visibleText.length)};
        onComplete?.();
        yield e;
        return;
      }
      yield e;
    }
    throw new ChatGPTRequestError('stream_interrupted');
  })();
}

async function requestPlan({body, token, signal, streaming, onHeaders, onFailure, onComplete, onProgress, onRateLimits, fetchImpl = chatgptFetch}) {
  const {value,names} = planRequest(body);
  const upstream = await fetchImpl(RESPONSES_URL,{
    method:'POST', redirect:'error', signal,
    headers:{authorization:'Bearer '+token,'content-type':'application/json',accept:'text/event-stream'},
    body:JSON.stringify(value)
  });
  onProgress?.();
  onHeaders(upstream.headers);
  if (!upstream.ok) {
    // Responses error messages may echo submitted input. Read only a bounded error code.
    const reader = upstream.body?.getReader();
    let bytes = 0, chunks = [];
    try {
      while (reader) {
        const part = await reader.read();
        if (part.done || (bytes += part.value.byteLength) > 65536) break;
        chunks.push(Buffer.from(part.value));
      }
    } finally { if (reader) { try { await reader.cancel(); } catch {} reader.releaseLock(); } }
    let code;
    try { const error = JSON.parse(Buffer.concat(chunks).toString()); code = error.error?.code ?? error.detail?.code; } catch {}
    const problem = new ChatGPTRequestError(Object.hasOwn(LIMIT_MESSAGES,code) ? code : 'HTTP '+upstream.status, upstream.status);
    onFailure(problem.code);
    throw problem;
  }
  const mime = upstream.headers.get('content-type')?.split(';')[0].trim();
  if (!upstream.body || (mime && mime !== 'text/event-stream')) {
    await upstream.body?.cancel();
    throw new ChatGPTRequestError('invalid_stream');
  }
  const events = checkedEvents(upstream,names,signal,onFailure,onComplete,onProgress,onRateLimits);
  if (!streaming) {
    for await (const event of events) if (event.type === 'response.completed') return Response.json(event.response);
  }
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    async pull(controller) {
      try {
        const next = await events.next();
        if (next.done) controller.close();
        else controller.enqueue(encoder.encode('data: '+JSON.stringify(next.value)+'\n\n'));
      } catch (error) { controller.error(error); }
    },
    async cancel() { await events.return(); }
  },{highWaterMark:0}),{headers:{'content-type':'text/event-stream'}});
}

module.exports = { requestPlan, planRequest, LIMIT_MESSAGES, ChatGPTRequestError };
