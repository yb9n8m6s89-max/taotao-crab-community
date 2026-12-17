'use strict';
// Trusted-ASR text is the only input here. Renderer text and model output must
// never be classified: this module deliberately knows nothing about either.
const MAX_CHARS=200;
const LABELS=Object.freeze({
  // 14.3：Club/Claud 是 Whisper 对「Claude」的稳定同音误听（成品里「把这个方案
  // 交给Club去做」没被认出来）。earliest() 同位置取更长别名，claud 不会吃掉 claude。
  claude:['claudecode','claude','cloudcode','clouded','cloud','claud','club','克劳德','克洛德','可劳德','科劳德','克劳得','克罗德'],
  codex:['codex','科德克斯','扣得克斯','柯德克斯','科代克斯','扣的克斯','科的克斯']
});
const TARGETS=Object.freeze([['claude',LABELS.claude],['codex',LABELS.codex]]);
// "能不能发给 Claude" is a polite request, so 不能 only counts when it is not
// itself the tail of 能不能/可不可以. 10.4: 不让/别再/不许/不该 all negate.
const NEGATION=/(?:不要|不用|不必|无需|不准|不让|不想|不打算|不许|不该|别再|先别|先不|暂时不|甭|勿)|(?<![能可])不能/u;
const NEGATION_AFTER_PAUSE=/(?:^|[，,。；;！!？?\s])别(?:把|给|交|发|让|叫)?/u;
// 中途的「别」只在后接动作时表示否定，避免误判「特别」「识别」。
const NEGATION_MID=/(?<=[\u4e00-\u9fff])别\s*(?=[发交给让叫把再去])/u;
const QUOTED=/[“”"「」『』]/u;
const REPORTING=/(?:说|讲|问|提到|声称|表示|回答|回复|写道|觉得|认为|感觉|希望|建议)[：:]?$/u;
const HANDOFF_BEFORE=/(?:交给|交到|交回|发给|发送给|发到|转发给|转交给|转给|转交|派给|丢给|安排给|让|叫|给)(?:他|她|它)?$/u;
const EXECUTE_AFTER=/^(?:他|她|它)?(?:来|去)?(?:执行|做|干|处理|接着做|开始做|继续做|负责|接手|跑|弄|动工)/u;
const ACTION_WORD=/(?:执行|去做|来做|交给|发给|发到|转给|让|叫|按这个做|照这个做|按方案做|跑一下|弄一下|接着做)/u;
const QUESTION_END=/(?:吗|么|呢|嘛)[\s。！!？?…,，]*$/u;
const ASKING=/(?:是不是|要不要|该不该|是否|有没有|能不能不|可不可以不)/u;
const TAIL=/[。！!？?，,、；;：:.…~～]+$/u;
const SPACE=/\s+/gu;
const CN_DIGIT=Object.freeze({一:1,二:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9});

function normalize(value){
  return value.normalize('NFKC').trim().toLowerCase().replace(SPACE,'');
}
// 14.3：英文别名只认完整 token——「Cloudflare」「clubhouse」这类真实项目名
// 里的子串不算别名，识别和归一化都不能碰它们。
const LATIN=/[A-Za-z0-9]/u;
function tokenEdge(text,index,alias){
  if(LATIN.test(alias[0])&&index>0&&LATIN.test(text[index-1]))return false;
  const end=index+alias.length;
  if(LATIN.test(alias[alias.length-1])&&end<text.length&&LATIN.test(text[end]))return false;
  return true;
}
// 别名的第一次出现可能只是项目词的子串（Cloudflare/clubhouse），必须继续向后
// 找，直到出现完整 token 的那一次才算命中。
function earliestHit(text,alias){
  for(let index=text.indexOf(alias);index>=0;index=text.indexOf(alias,index+1))
    if(tokenEdge(text,index,alias))return index;
  return -1;
}
function earliest(text){
  let best=null;
  for(const [target,aliases] of TARGETS){
    for(const alias of aliases){
      const index=earliestHit(text,alias);
      if(index<0)continue;
      if(!best||index<best.index||(index===best.index&&alias.length>best.alias.length))best={target,alias,index};
    }
  }
  return best;
}
// A handoff needs both a target alias and a handoff/execute verb around it.
// Bare "去执行" or a bare "claude" mention is not a command.
function matchHandoff(input){
  if(typeof input!=='string'||!input.trim()||Array.from(input).length>MAX_CHARS)return null;
  const raw=input.normalize('NFKC').trim();
  if(QUOTED.test(raw))return null;
  if(NEGATION.test(raw)||NEGATION_AFTER_PAUSE.test(raw)||NEGATION_MID.test(raw)||ASKING.test(raw))return null;
  if(QUESTION_END.test(raw))return null;
  const text=normalize(raw).replace(TAIL,'');
  const found=earliest(text);
  if(!found)return null;
  const before=text.slice(0,found.index).replace(TAIL,'');
  const after=text.slice(found.index+found.alias.length);
  const verb=HANDOFF_BEFORE.exec(before);
  if(verb){
    // "模型说：交给 Claude" is a quotation, not an instruction.
    if(REPORTING.test(before.slice(0,before.length-verb[0].length)))return null;
    return {target:found.target,before,after,verb};
  }
  return EXECUTE_AFTER.test(after)?{target:found.target,before,after,verb:null}:null;
}
function classifyHandoff(input){
  const match=matchHandoff(input);
  return match?{target:match.target}:null;
}
// 12.1：口令之外的任务残句。只对可信 ASR 文本使用；「光杆口令」和「纯指代」
// 沿用旧卡，明确的新任务整理新卡，指代与新内容混说时开口问。
const DEIXIS=/(?:这个|这些|那个|那些|它|他|她|它们|她们|刚才|刚刚|上面|下面|当前|之前|先前|原来的?|旧|老|我们的?讨论|这份)/u;
const PURE_DEIXIS=/^(?:用|按|拿)?(?:这个|这些|那个|那些|它|他|她|它们|她们|它们|刚才|刚刚|上面|下面|当前|这份|之前的?|原来的?|旧(?:的|方案|计划)?|老(?:的|方案|计划)?|我们的?讨论?|帮我|帮忙)(?:的)?(?:讨论|方案|计划|内容|东西|结果|需求|任务|事情)?$/u;
function taskKind(residual){
  let text=residual.replace(/^[，,。；;：:\s]+/u,'').replace(/(?:吧|呀|哦|啦|呗|了)+$/u,'');
  text=text.replace(/^(?:请|帮忙|帮|先)?(?:把|将)/u,'').trim();
  if(!text)return 'bare';
  if(PURE_DEIXIS.test(text))return 'refers';
  if(DEIXIS.test(text))return 'ambiguous';
  return 'new';
}
// 14.3：交接语境里的别名归一化——把 Whisper 误听的 Claude/Codex 变体在存消息、
// 整理方案之前统一改回规范名。本函数不做上下文判断：调用方必须只在交接口令的
// 任务文本（存消息、整理方案的原话）上调用，普通聊天文本一律不要传进来——
// 单独的「club」在聊天里不是交接，也不该被改写。英文别名只替换完整 token
//（前后不是字母数字），Cloudflare、clubhouse 等真实项目词原样保留。
const CANONICAL=Object.freeze({claude:'Claude',codex:'Codex'});
const ALIAS_TARGET=new Map(TARGETS.flatMap(([target,list])=>list.map(alias=>[alias,target])));
const escapeAlias=alias=>alias.replace(/[.*+?^${}()|[\]\\]/gu,'\\$&');
const byLonger=(a,b)=>b.length-a.length;
const LATIN_ALIASES=[...ALIAS_TARGET.keys()].filter(alias=>LATIN.test(alias[0])).sort(byLonger);
const OTHER_ALIASES=[...ALIAS_TARGET.keys()].filter(alias=>!LATIN.test(alias[0])).sort(byLonger);
const ALIAS_PATTERN=new RegExp([
  LATIN_ALIASES.length?'(?<![A-Za-z0-9])(?:'+LATIN_ALIASES.map(escapeAlias).join('|')+')(?![A-Za-z0-9])':'',
  OTHER_ALIASES.map(escapeAlias).join('|')
].filter(Boolean).join('|'),'giu');
function normalizeHandoffNames(input){
  if(typeof input!=='string')return input;
  return input.replace(ALIAS_PATTERN,found=>CANONICAL[ALIAS_TARGET.get(found.normalize('NFKC').toLowerCase())]||found);
}
function extractHandoffTask(input){
  const match=matchHandoff(input);
  if(!match)return null;
  // 残句 = 交接口令动词前的内容 + 别名后去掉执行动词的尾巴。
  let residual=(match.verb?match.before.slice(0,match.before.length-match.verb[0].length):match.before)+
    match.after.replace(EXECUTE_AFTER,'');
  const kind=taskKind(residual);
  // 14.3：存进 proof/朗读稿的残句先把别名改回规范名，方案里不再出现「Cloud/Club」。
  const excerpt=normalizeHandoffNames(residual.replace(/^[，,。；;：:\s]+/u,'').replace(/(?:吧|呀|哦|啦|呗|了)+$/u,'').replace(TAIL,'').trim());
  // task 是有界的原始话语：只进主进程 proof，用于存聊天消息，从不写日志。
  // 14.3：存消息前同样先归一化别名。
  const task=normalizeHandoffNames([...input.trim()].slice(0,MAX_CHARS).join(''));
  return {target:match.target,task,excerpt,kind};
}
// The rules were unsure. This is the only case where the chat model may be asked
// one yes/no question; it can never choose a target, a destination or execute.
function requiresIntentReview(input){
  if(typeof input!=='string'||!input.trim()||Array.from(input).length>60)return false;
  const raw=input.normalize('NFKC').trim();
  if(QUOTED.test(raw)||NEGATION.test(raw)||NEGATION_AFTER_PAUSE.test(raw)||NEGATION_MID.test(raw)||/别\s*照/u.test(raw)||ASKING.test(raw)||QUESTION_END.test(raw))return false;
  // "执行结果怎么样，我们聊聊…" asks about status and invites discussion; it
  // spends no review budget even though it contains an action word.
  if(/(?:怎么样|怎样|如何|什么情况)/u.test(raw))return false;
  if(classifyHandoff(raw))return false;
  return ACTION_WORD.test(raw);
}
function chineseNumber(text){
  if(/^\d{1,2}$/u.test(text))return Number(text);
  if(text.length!==1)return NaN;
  if(text==='十')return 10;
  return CN_DIGIT[text]??NaN;
}
// Spoken answers to the destination picker. The list always starts with
// "new window", so 第一个 and 新建 both mean index 0.
function classifyDestinationReply(input){
  if(typeof input!=='string'||!input.trim()||Array.from(input).length>40)return null;
  const spoken=normalize(input).replace(TAIL,'');
  const stripped=spoken.replace(/[吧啊呀呗哦]+$/u,'');
  // 整句固定口令最先认（标点已剥、口语收尾两种形态都试）：「不要了」「不用了」
  // 本身就是取消，不能被后面的否定拦截挡掉。
  const CONFIRM=/^(?:确定|确认|确定执行|确认执行|好的|好|可以|行|没问题|发吧|发送吧)$/u;
  const CANCEL=/^(?:取消|算了|不用了|不要了|不执行|不|退出|等一下|先等一下)$/u;
  const exact=text=>{
    if(!text)return null;
    if(CONFIRM.test(text))return {choice:'confirm'};
    if(CANCEL.test(text))return {choice:'cancel'};
    return null;
  };
  const fixed=exact(stripped)||exact(spoken);
  if(fixed)return fixed;
  // 否定句不是对选择问句的回答：标题只是数据，「不要发到某某那个对话」
  // 绝不能从里面摘出一个名字来选目的地。只拦整句口令之外的长句。
  if(NEGATION.test(spoken)||NEGATION_AFTER_PAUSE.test(spoken)||NEGATION_MID.test(spoken))return null;
  const pick=text=>{
    if(!text)return null;
    // 「新简」是真实 Whisper 对「新建」的稳定误转写，只作为普通窗口选择阶段
    // 的同音接纳（带 homophone 标记，由口令层按阶段取舍），绝不当确认或交接。
    if(/^(?:新建|新简|新建窗口|新简窗口|新窗口|开新窗口|开个新窗口|新的|第一个|第一项|首个|放到新建)$/u.test(text))return {choice:'index',index:0,...('新简'===text||'新简窗口'===text?{homophone:true}:{})};
    // 12.1 方案取舍（只在 plan-selecting 阶段被采纳）：用旧的 vs 新做一个。
    if(/^(?:用|按|拿)?(?:原来|旧|之前|先前|老)的?(?:那个|这份)?(?:方案|计划)?(?:好了?)?$/u.test(text))return {choice:'plan-reuse'};
    if(/^(?:新做|重新做|新建|做一个新的|做新的|用新的|换个新的|新方案)(?:一个)?(?:好了?)?$/u.test(text))return {choice:'plan-new'};
    const match=/^(?:放到|放进|发到|发去)?第?([一二三四五六七八九十]|\d{1,2})(?:个|项)?$/u.exec(text);
    if(match){
      const value=chineseNumber(match[1]);
      if(Number.isSafeInteger(value)&&value>=1&&value<=10)return {choice:'index',index:value-1};
    }
    // 「某某那个对话」：只把口语里点名的那个名字摘出来当数据返回；真正的
    // 匹配（含歧义与否）由持有目的地列表的一侧决定。
    const named=/^(?:放到|放进|发到|发去|转给|交给)?(.{1,20}?)那个对话$/u.exec(text);
    if(named){
      const name=named[1].replace(/的$/u,'');
      if(name)return {choice:'name',name};
    }
    return null;
  };
  // 口气词（吧/啊…）先剥掉再认；剥完不剩下或没认出来时用原话再认一次
  //（「发吧」的「吧」是语气词，剥掉就变不成词了）。
  return pick(stripped)||pick(spoken);
}
module.exports={classifyHandoff,extractHandoffTask,classifyDestinationReply,requiresIntentReview,normalizeHandoffNames,LABELS};
