'use strict';
// 20.3 / G8：本地思考模型（qwen3、deepseek-r1 蒸馏版等）常把思考写成
// <think>…</think> 放在正文 content 里。这里把思考段从可见文字里剥出来，
// 调用方自行决定丢弃或转成 thinking 块——显示和朗读都不能带上思考正文。
// 流式安全：按增量喂入，未闭合的标签尾巴会被暂时扣住，不会把半个标签漏出去。

const OPEN = '<think>', CLOSE = '</think>';

function partialTail(text, tag) {
  for (let n = Math.min(tag.length - 1, text.length); n > 0; n--) {
    if (text.endsWith(tag.slice(0, n))) return n;
  }
  return 0;
}

function createThinkFilter() {
  let mode = 'text'; // text | think
  let pending = '';
  let thinking = '';
  function feed(delta) {
    if (typeof delta !== 'string' || !delta) return { visible: '', thinking: '' };
    pending += delta;
    let visible = '', thinkOut = '';
    for (;;) {
      if (mode === 'text') {
        const i = pending.indexOf(OPEN);
        if (i >= 0) {
          visible += pending.slice(0, i);
          pending = pending.slice(i + OPEN.length);
          mode = 'think';
          continue;
        }
        const hold = partialTail(pending, OPEN);
        visible += pending.slice(0, pending.length - hold);
        pending = pending.slice(pending.length - hold);
        break;
      }
      const i = pending.indexOf(CLOSE);
      if (i >= 0) {
        const part = pending.slice(0, i);
        thinking += part; thinkOut += part;
        pending = pending.slice(i + CLOSE.length);
        mode = 'text';
        continue;
      }
      const hold = partialTail(pending, CLOSE);
      const part = pending.slice(0, pending.length - hold);
      thinking += part; thinkOut += part;
      pending = pending.slice(pending.length - hold);
      break;
    }
    return { visible, thinking: thinkOut };
  }
  // 流结束（B7）：未闭合的 <think> 剩余内容按思考处理并作为 thinking 返回，不丢弃。
  function flush() {
    const rest = pending;
    pending = '';
    if (mode === 'text') return { visible: rest, thinking: '' };
    thinking += rest;
    return { visible: '', thinking: rest };
  }
  return { feed, flush, get thinkingTotal() { return thinking; } };
}

// 非流式：一次性剥出所有完整 <think> 段；未闭合的从开头处整段视为思考。
function stripThink(text) {
  if (typeof text !== 'string' || !text.includes('<')) return { visible: text, thinking: '' };
  const filter = createThinkFilter();
  let visible = '', thinking = '';
  // 直接按整段处理，避免逐字符喂入的开销。
  let rest = text;
  for (;;) {
    if (rest.startsWith(OPEN)) {
      const end = rest.indexOf(CLOSE);
      if (end >= 0) { thinking += rest.slice(OPEN.length, end); rest = rest.slice(end + CLOSE.length); continue; }
      thinking += rest.slice(OPEN.length);
      rest = '';
      break;
    }
    const open = rest.indexOf(OPEN);
    if (open < 0) { visible += rest; rest = ''; break; }
    visible += rest.slice(0, open);
    rest = rest.slice(open);
  }
  void filter;
  return { visible, thinking };
}

module.exports = { createThinkFilter, stripThink };
