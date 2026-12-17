'use strict';

// CodeBuddy print mode uses stream-json envelopes. Only named steps go into
// the activity log. Tool arguments, reasoning and tool results stay private.
function createCodeBuddyOutput(step) {
  let summary = '', assistantText = '', failed = false, receivedResult = false, structured = false;
  function line(text) {
    let event;
    try { event = JSON.parse(text); } catch {
      // User-supplied wrapper commands can still return a plain text response.
      if (!structured && text.trim() && !text.trimStart().startsWith('{')) {
        summary = (summary + text + '\n').slice(-30000);
        step(text);
      }
      return;
    }
    if (!event || typeof event !== 'object') return;
    if (!structured) summary = '';
    structured = true;
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_use') step('工具调用 ' + String(block.name || '工具').slice(0,80));
        if (block?.type === 'thinking') step('思考中');
        if (block?.type === 'text' && typeof block.text === 'string') {
          assistantText = block.text.slice(-30000); step('回答中');
        }
      }
    } else if (event.type === 'user' && Array.isArray(event.message?.content)) {
      for (const block of event.message.content) {
        if (block?.type === 'tool_result') step(block.is_error ? '工具返回错误' : '工具已完成');
      }
    } else if (event.type === 'system' && event.subtype === 'init') step('助手已就绪');
    else if (event.type === 'result') {
      receivedResult = true;
      failed = event.is_error === true || (!!event.subtype && event.subtype !== 'success');
      summary = typeof event.result === 'string' ? event.result.slice(-30000) : '';
      step(failed ? '助手返回错误' : '收到最终结果');
    }
  }
  return {line, finish() {
    if (structured && !receivedResult) return {failed:true, text:'助手事件流中断，未收到最终结果。'};
    return {failed, text:summary || (failed ? '助手未完成任务。' : assistantText)};
  }};
}

module.exports = {createCodeBuddyOutput};
