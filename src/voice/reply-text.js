'use strict';
// Model replies sometimes start with a label like "朗读版结论：". It must not be
// shown or read aloud, even when the label is split across stream chunks, wears
// markdown decoration ("## 朗读版结论：", "**朗读版结论：**"), stacks two labels,
// or was already saved in an older chat history.
//
// Streaming contract (append-only): visibleReplyText may only GROW. Anything
// that could still turn out to be a (decorated) label is held back, so the
// visible text never changes its prefix mid-stream.
const LABELS=Object.freeze(['朗读版结论','朗读结论','口语版结论','口语版','简明结论','结论','回答','答复']);
const STRIP=new RegExp('^[\\s*#>_]*('+LABELS.join('|')+')[\\s*_]*[：:][\\s*_]*','u');
const DEC1=/^[\s*#>_]*/u;  // 标签前允许的 markdown 修饰（与 STRIP 的前导类完全一致）
const DEC2=/^[\s*_]*/u;    // 标签与冒号之间、冒号之后允许的修饰
const MAX_STRIP=2;

function stripLabels(text){
  let value=text;
  for(let round=0;round<MAX_STRIP;round++){
    const match=STRIP.exec(value);
    if(!match)break;
    value=value.slice(match[0].length);
  }
  return value;
}
function sanitizeReplyText(text){
  if(typeof text!=='string')return '';
  const value=stripLabels(text);
  return value===text?text:value;
}
// True while the visible text could still turn out to be (the start of) up to
// MAX_STRIP strippable labels, so the streaming UI keeps waiting instead of
// flashing "朗读版结" or a stray "**" and then reversing itself.
function heldPrefix(text){
  if(typeof text!=='string')return false;
  let rest=text;
  for(let round=0;round<=MAX_STRIP;round++){
    const lead=DEC1.exec(rest),i=lead[0].length;
    if(i===rest.length)return true; // 只有空白/装饰：还看不出是不是标签开头
    const tail=rest.slice(i);
    let consumed=false;
    for(const label of LABELS){
      if(label.startsWith(tail))return true; // 半个标签（任意 chunk 边界）
      if(!tail.startsWith(label))continue;
      let j=i+label.length;
      j+=DEC2.exec(rest.slice(j))[0].length;
      if(j===rest.length)return true; // 标签齐了，等冒号
      if(rest[j]!=='：'&&rest[j]!==':')continue; // 不是这个标签的冒号 → 当普通内容
      j+=DEC2.exec(rest.slice(j))[0].length;
      rest=rest.slice(j); // 一层完整标签已成立，继续看剩余是否还有一层
      consumed=true;
      break;
    }
    if(!consumed)return false; // 不是任何标签前缀 → 普通内容，可以显示
  }
  return true;
}
function visibleReplyText(text){
  if(typeof text!=='string')return '';
  // 剥离已成立的标签后再判断持有：两层标签的中间态（“结论：回答”）也绝不显示，
  // 避免可见文本先出现“回答”又在下一块回退为空。
  const value=sanitizeReplyText(text);
  return heldPrefix(value)?'':value;
}
module.exports={sanitizeReplyText,visibleReplyText,heldPrefix,LABELS};
