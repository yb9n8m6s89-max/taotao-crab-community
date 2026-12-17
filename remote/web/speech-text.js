/* Shared speech text policy; no audio, storage or network side effects. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.VoiceSpeechText=factory();})(typeof globalThis!=='undefined'?globalThis:this,function(){
'use strict';
function prepareSpeech(text, {maxChars=600} = {}) {
  if (typeof text !== 'string') return [];
  if (text.length > 128*1024) throw new Error('回复过长，无法朗读');
  const clean = text.replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g,'')
    .split('\n').filter(line => !/^(?: {4}|\t)/.test(line) && !/\|.*\|/.test(line) && !/(?:^|[\s：:(（，])(?:\/(?:[^\s/]+\/)*[^\s]+|~\/\S+|[A-Za-z]:[\\/]|\.\.?\/)/.test(line))
    .filter(line => !/(?:^|[\s：:(])(?:[\p{L}\p{N}_.-]+[\\/])+[\p{L}\p{N}_.-]+/u.test(line) &&
      !/[\w.-]+\.(?:md|txt|json|js|ts|jsx|tsx|cjs|mjs|py|swift|html|css|yaml|yml|toml|sh|pem|key|png|jpg|pdf)\b/i.test(line))
    .join('\n').replace(/!?\[[^\]]*\]\([^)]*\)/g,'').replace(/`[^`\n]*(?:`|$)/gm,'')
    .replace(/https?:\/\/\S+/gi,'').replace(/^[\s#>*-]+|^\d+[.)、]\s*/gm,'').replace(/[*_]/g,'').trim();
  const sentences = clean.match(/[^。！？.!?\n]+[。！？.!?]?/g) || [];
  const result = []; let length = 0;
  const limit = Math.max(0,Math.min(600,Number(maxChars)||0));
  for (const raw of sentences) {
    const sentence = raw.trim();
    if (!sentence || !/[\p{L}\p{N}]/u.test(sentence)) continue;
    if (length + Array.from(sentence).length > limit) {
      if (!result.length) result.push(Array.from(sentence).slice(0,limit).join(''));
      break;
    }
    result.push(sentence); length += Array.from(sentence).length;
  }
  return result.filter(Boolean);
}
return Object.freeze({prepareSpeech});
});
