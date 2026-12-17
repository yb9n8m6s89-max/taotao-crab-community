/* Shared incremental speech queue. Inputs must already be redacted by the main process. */
(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.VoiceReplyStream=factory();})(typeof window==='object'?window:globalThis,function(){
  'use strict';
  const messages={VOICE_REPLY_INVALID:'回复内容无效或过长，已停止朗读',VOICE_REPLY_REVISED:'回复内容发生修改，已停止后续朗读',VOICE_REPLY_CANCELLED:'已取消本轮朗读',VOICE_REPLY_FAILED:'本轮朗读未能完成'};
  const failure=code=>Object.assign(new Error(messages[code]),{code});
  // Apply the same whole-line exclusions as speech-text before splitting sentences.
  function excluded(line){
    return /^(?: {4}|\t)/.test(line)||/\|.*\|/.test(line)||
      /(?:^|[\s：:(（，])(?:\/(?:[^\s/]+\/)*[^\s]+|~\/\S+|[A-Za-z]:[\\/]|\.\.?\/)/.test(line)||
      /(?:^|[\s：:(])(?:[\p{L}\p{N}_.-]+[\\/])+[\p{L}\p{N}_.-]+/u.test(line)||
      /[\w.-]+\.(?:md|txt|json|js|ts|jsx|tsx|cjs|mjs|py|swift|html|css|yaml|yml|toml|sh|pem|key|png|jpg|pdf)\b/i.test(line);
  }
  function create({onSentence,isCurrent=()=>true}={}){
    if(typeof onSentence!=='function'||typeof isCurrent!=='function')throw failure('VOICE_REPLY_INVALID');
    let input='',line='',spokenOffset=0,queue=[],running=null,finished=false,finishPromise=null,problem=null,spokenChars=0,full=false;
    let fence=null,ticks=0,brackets=0,parentheses=0,afterLabel=false;
    let wake;const halted=new Promise(resolve=>{wake=resolve;});
    function stop(error){if(problem)return;problem=error;input='';line='';queue=[];wake();}
    function current(){if(problem)return false;try{if(isCurrent()===true)return true;}catch{}stop(failure('VOICE_REPLY_CANCELLED'));return false;}
    function observed(promise){promise.catch(()=>{});return promise;}
    function pump(){
      if(running||!queue.length||!current())return;
      running=Promise.resolve().then(async()=>{
        while(queue.length&&current()){
          const sentence=queue.shift();
          await Promise.race([Promise.resolve().then(()=>{if(current())return onSentence(sentence);}),halted]);
        }
      }).catch(()=>stop(failure('VOICE_REPLY_FAILED'))).finally(()=>{running=null;pump();});
    }
    function enqueue(text){
      if(full||problem)return;
      const clean=text.replace(/https?:\/\/\S+/gi,'').replace(/^[\s#>*-]+|^\d+[.)、]\s*/gm,'').replace(/[*_]/g,'');
      for(const part of clean.match(/[^。！？.!?\n]+[。！？.!?]?/g)||[]){
        const sentence=part.trim();if(!sentence||!/[\p{L}\p{N}]/u.test(sentence))continue;
        const length=Array.from(sentence).length;if(spokenChars+length>600){full=true;break;}
        spokenChars+=length;queue.push(sentence);
      }
      pump();
    }
    function stripMarkup(text){
      if(fence){
        const closing=/^ {0,3}(`{3,}|~{3,})[\t \r]*$/.exec(text);
        if(closing&&closing[1][0]===fence.char&&closing[1].length>=fence.length)fence=null;
        return '';
      }
      let out='';
      for(let i=0;i<text.length;){
        const char=text[i];
        if(fence)break; // A newly opened fence cannot close again on this physical line.
        if(ticks){
          if(char==='`'){let end=i;while(text[end]==='`')end++;if(end-i===ticks)ticks=0;i=end;}else i++;
          continue;
        }
        if(parentheses){if(char==='\\'){i+=2;continue;}if(char==='(')parentheses++;else if(char===')')parentheses--;i++;continue;}
        if(brackets){if(char==='\\'){i+=2;continue;}if(char==='[')brackets++;else if(char===']'&&!--brackets)afterLabel=true;i++;continue;}
        if(afterLabel){afterLabel=false;if(char==='('){parentheses=1;i++;continue;}}
        if(char==='`'||char==='~'){
          let end=i;while(text[end]===char)end++;const length=end-i;
          if(length>=3)fence={char,length};else if(char==='`')ticks=length;else out+=text.slice(i,end);
          i=end;continue;
        }
        if(char==='['||char==='!'&&text[i+1]==='['){brackets=1;i+=char==='!'?2:1;continue;}
        out+=char;i++;
      }
      return out;
    }
    function completeLine(){
      const text=stripMarkup(line.slice(spokenOffset));
      if(!excluded(line))enqueue(text);
      line='';spokenOffset=0;
    }
    function early(){
      // ASCII punctuation can be part of a filename or URL. Markdown needs its complete
      // physical line; only unambiguous Chinese prose may commit before a newline.
      if(full||fence||ticks||brackets||parentheses||afterLabel)return;
      const end=Math.max(line.lastIndexOf('。'),line.lastIndexOf('！'),line.lastIndexOf('？'))+1;
      if(end<=spokenOffset||excluded(line)||!/^[\p{Script=Han} ，、；：。！？“”‘’（）…—]*$/u.test(line))return;
      const complete=line.slice(spokenOffset,end);spokenOffset=end;enqueue(complete);
    }
    function push(text){
      if(problem){if(problem.code==='VOICE_REPLY_CANCELLED')return false;throw problem;}
      if(typeof text!=='string'||text.length>16000||text.includes('\0')){stop(failure('VOICE_REPLY_INVALID'));throw problem;}
      if(!text.startsWith(input)){stop(failure('VOICE_REPLY_REVISED'));throw problem;}
      if(finished){if(text===input)return false;stop(failure('VOICE_REPLY_REVISED'));throw problem;}
      if(!current())return false;
      const added=text.slice(input.length);input=text;
      let start=0,index;while((index=added.indexOf('\n',start))!==-1){line+=added.slice(start,index);completeLine();start=index+1;}
      line+=added.slice(start);early();return true;
    }
    function finish(text){
      if(problem)return observed(Promise.reject(problem));
      if(finishPromise){if(text!==input){stop(failure('VOICE_REPLY_REVISED'));return observed(Promise.reject(problem));}return finishPromise;}
      try{push(text);if(!problem){completeLine();finished=true;}}catch(error){return observed(Promise.reject(error));}
      finishPromise=observed((async()=>{
        while((running||queue.length)&&!problem){pump();await Promise.race([running||Promise.resolve(),halted]);}
        if(!current())throw problem;
      })());return finishPromise;
    }
    return {push,finish,cancel:()=>stop(failure('VOICE_REPLY_CANCELLED'))};
  }
  return Object.freeze({create});
});
