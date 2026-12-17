/* Official rules checked 2026-10-27:
 * https://platform.claude.com/docs/en/build-with-claude/vision
 * https://platform.claude.com/docs/en/build-with-claude/vision-coordinates
 * Only explicit Claude versions use these tiers. Aliases and provider references
 * keep the previous local 2000px safeguard; it is not a model capability claim. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;else root.TTImagePolicy=api;})(typeof window==='object'?window:globalThis,()=>{
  'use strict';
  function imagePolicy(ref){
    const exact=/^claude-(?:opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(ref||'');
    if(exact){const major=Number(exact[1]),minor=Number(exact[2]||0);if(major>=3){const high=major>4||major===4&&minor>=7;return {tier:high?'high':'standard',maxEdge:high?2576:1568,maxTokens:high?4784:1568};}}
    if(/^claude-3(?:-[57])?-(?:opus|sonnet|haiku)(?:-\d{8})?$/.test(ref||''))return {tier:'standard',maxEdge:1568,maxTokens:1568};
    return {tier:'unknown',maxEdge:2000,maxTokens:null};
  }
  function resizedSize(width,height,policy){
    if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1)throw Error('图片尺寸无效');
    const {maxEdge,maxTokens}=policy;
    if(!maxTokens){const scale=Math.min(1,maxEdge/Math.max(width,height));return [Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale))];}
    const fits=(w,h)=>Math.ceil(w/28)*28<=maxEdge&&Math.ceil(h/28)*28<=maxEdge&&Math.ceil(w/28)*Math.ceil(h/28)<=maxTokens;
    if(fits(width,height))return [width,height];
    if(height>width){const [h,w]=resizedSize(height,width,policy);return [w,h];}
    let low=1,high=width;const aspect=width/height;
    while(low+1<high){const mid=Math.floor((low+high)/2);if(fits(mid,Math.max(1,Math.round(mid/aspect))))low=mid;else high=mid;}
    return [low,Math.max(1,Math.round(low/aspect))];
  }
  return {imagePolicy,resizedSize};
});
