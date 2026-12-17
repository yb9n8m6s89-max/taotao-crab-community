'use strict';
// 动作规划：本地常用规则先行（零模型请求）；只有疑似动作且本地未命中时才用
// tools 让模型从动作表里选一个（单动作、严格校验、不强制 tool_choice）。
// 普通聊天、疑问、否定、引用、长句绝不触发动作；未配厂商不注册（未实测）。

const {modelCatalog,DENIED_NOTICE,DENIED_TOPICS,DENIED_SOFTWARE_OBJECTS}=require('./catalog');
const {selectAction}=require('../helpers/tool-client');

const MAX_TEXT_CHARS=60;
// 疑问/否定/指代开头：这些不是授权，本地规则与疑似判定都必须让路。
// 19.2：客气回绝与闲聊起手（不用/不帮忙/不需要/不是让你/没事/算了/谢谢）一律不进动作。
const NEGATIVE=/^(?:不要|不用|不必|不帮|不带|不准备|不需要|不是让你|不是叫|不打算|不麻烦|先别|先不|暂时不|别|不|没有|没事|算了|不弄|不做|不干|谢谢)/u;
// 中途否定/拒绝/转述：整体句子里出现这些标记就不是动作指令（句长有界，误伤极小）。
const NEGATION_ANY=/(?:不要|不用|别|不让|不准备|先不|暂不|不打算|没打算|不可以|禁止|拒绝|讨论|聊聊|说说|怎么样|怎么办|如果|假如|要是)/u;
const QUESTION=/(?:怎么样?|怎么|如何|为什么|能不能|可不可以|要不要|是不是|好吗|行吗|吗|呢)+/u;
// 疑似动作词表：有界、显式枚举；不含通用动词，避免把普通聊天当动作。
// 只保留动词性/明确操作词：裸名词（模型/对话/窗口/工作区/浏览器…）会把
// 「这个模型回答得很好」这类普通聊天误判成疑似动作，多打一次 tools 请求。
const ACTION_HINTS=['打开','切换','新建','删除','发送','发到','停止','停下','暂停','念一下','念回复','读一下','朗读','搜索','搜一下','换成','换到','设为','设置','取消静音','静音','音量','最小化','全屏','置顶','重命名','改名','复制','导出','派活','退出','结束','审查'];

const normalize=text=>String(text||'').trim().toLowerCase().replace(/\s+/gu,'').replace(/[。！!？?，,、；;：:.]+$/u,'');
const stripQuotes=value=>value.replace(/^[「『"']+/u,'').replace(/[」』"']+$/u,'').trim();
const CN_NUM={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10};
function parseIndex(raw){
  if(/^\d+$/.test(raw))return Number(raw);
  if(raw.length===1&&CN_NUM[raw]!==undefined)return CN_NUM[raw];
  if(raw.length===2&&raw[0]==='十')return 10+(CN_NUM[raw[1]]||0);
  if(raw.length===2&&raw[1]==='十')return (CN_NUM[raw[0]]||1)*10;
  if(raw.length===3&&raw[0]==='一'&&raw[1]==='十')return 10+(CN_NUM[raw[2]]||0);
  return null;
}

// 本地规则可带一个礼貌前缀（有界，只剥一次）。
const LOCAL_PREFIX=/^(?:请|麻烦你|麻烦|帮我|给我|替我)/u;
const PERMISSION_TARGET='(?:一次|这次|这一次|它|这个权限请求|当前权限请求|这个请求|当前请求|这个权限|当前权限|权限请求)';
const ALLOW_PERMISSION=new RegExp('^(?:允许|同意|批准)'+PERMISSION_TARGET+'$','u');
const DENY_PERMISSION=new RegExp('^(?:拒绝|驳回)'+PERMISSION_TARGET+'$','u');
// 本地规则：只接受祈使短句（≤20 字），疑问/否定句在进入规则前已被排除。
function localRules(text){
  const value=normalize(text).replace(LOCAL_PREFIX,'');
  if(!value||Array.from(value).length>20)return null;
  let m;
  if(/^(?:列出|列一下|看看|查看)(?:所有|全部)?(?:的)?(?:对话|会话)(?:列表)?$/.test(value))return {actionId:'conversation.list',params:{}};
  if(/^(?:列出|列一下|看看|查看)(?:所有|全部)?(?:的)?(?:协作)?任务(?:列表)?$/.test(value))return {actionId:'conversation.list',params:{kind:'tasks'}};
  if(/^(?:列出|列一下|看看|查看)(?:所有|全部)?(?:的)?工作区(?:列表)?$/.test(value))return {actionId:'workspace.list',params:{}};
  if(/^(?:列出|列一下|看看|查看)(?:所有|全部)?(?:的)?定时任务(?:列表)?$/.test(value))return {actionId:'schedule.list',params:{}};
  if(/^(?:查|查一下|查询|查看|看看|看一下)(?:剩余|剩下的)?额度$/.test(value))return {actionId:'quota.check',params:{}};
  // 权限回应只产出 allow 布尔：真实 pending 解析与口头/原生确认仍归协调器。
  if(ALLOW_PERMISSION.test(value))return {actionId:'permission.respond',params:{allow:true}};
  if(DENY_PERMISSION.test(value))return {actionId:'permission.respond',params:{allow:false}};
  if(/^(?:新建|开)(?:一个)?(?:新)?(?:对话|会话)$/.test(value))return {actionId:'conversation.new',params:{}};
  if(/^(?:念一下|念|读一下|朗读)(?:最后一条|最新的)?(?:的)?回复$/.test(value))return {actionId:'conversation.readLastReply',params:{}};
  // 「念一下」单独出现与「念回复」同义：本地直判，不走模型。
  if(/^(?:念一下|念|读一下|朗读)$/.test(value))return {actionId:'conversation.readLastReply',params:{}};
  if(/^(?:停止|停下)(?:任务)?$/.test(value))return {actionId:'conversation.stop',params:{}};
  if((m=value.match(/^搜索(?:一下)?(?:对话)?[：:]?(.+)$/u)))return {actionId:'conversation.search',params:{query:m[1]}};
  if(/^切换到最近(?:的)?(?:对话)?$/.test(value))return {actionId:'conversation.switch',params:{recent:true}};
  if((m=value.match(/^切换到第([一二两三四五六七八九十\d]+)个(?:对话)?$/u))){
    const index=parseIndex(m[1]);
    return index?{actionId:'conversation.switch',params:{index}}:null;
  }
  if((m=value.match(/^(?:切换到|打开)(?:「([^」]+)」|(.+?))(?:那个)?(?:的)?(?:对话|会话)$/u))){
    const name=stripQuotes(m[1]||m[2]||'');
    return name?{actionId:'conversation.switch',params:{name}}:null;
  }
  if((m=value.match(/^发送[：:]?[「]?([^」]{1,2000})[」]?$/u))||(m=value.match(/^把(?:「([^」]+)」|(.+))发给(?:当前)?对话$/u))){
    const body=stripQuotes(m[1]||m[2]||'');
    return body?{actionId:'conversation.send',params:{text:body}}:null;
  }
  if((m=value.match(/^换成(.+?)(?:这个)?模型$/u))||(m=value.match(/^模型换成(.+)$/u))||(m=value.match(/^切换到(.+?)(?:这个)?模型$/u))){
    const model=stripQuotes(m[1]||'');
    return model?{actionId:'model.set',params:{model}}:null;
  }
  return null;
}

// 归一化已去空白：匹配词同样去空白（「API Key」→「apikey」）。
const DENIED_NORMALIZED=DENIED_TOPICS.map(topic=>topic.toLowerCase().replace(/\s+/gu,''));
const SOFTWARE_OBJECTS=DENIED_SOFTWARE_OBJECTS.map(word=>word.toLowerCase());
const softwareInstall=value=>/安装|更新|升级/u.test(value)&&SOFTWARE_OBJECTS.some(word=>value.includes(word));
function isDenied(text){
  const value=normalize(text);
  return DENIED_NORMALIZED.some(topic=>value.includes(topic))||softwareInstall(value);
}

// 禁止清单的明确命令（说出/填写/修改秘密、改服务器设置、安装更新）：去掉礼貌
// 前缀后以操作动词开头，或「把…」句式里带操作动词。陈述（「我的密码学作业」）、
// 转述（「他说…」）、引号开头的引用、疑问与否定都不算命令。
const POLITE_PREFIX=/^(?:请|麻烦|帮我|帮忙|给我|替我|你|我想|我要|我需要|想|要|现在|马上|赶紧|快)+/u;
const REPORTED=/(?:他|她|有人|别人|人家|同事|朋友)(?:说|讲|提到|问)/u;
const DENY_HEAD=/^(?:修改|更改|改成|改为|改一下|改掉|设置|设为|设成|配置|填写|填入|填上|填一下|输入|录入|显示|展示|念出|念一下|念给|读出|读一下|说出|告诉|发送|发给|发到|发我|发一下|打开|查看|看一下|看看|复制|粘贴|导出|保存|删除|删掉|重置|换成|换一下)/u;
const DENY_BA_VERB=/(?:修改|改成|改为|设置|设为|设成|填|输入|显示|念|读|说出|告诉|发|打开|复制|粘贴|导出|保存|删除|重置|换成)/u;
// 单字动词只在紧跟禁止词时算命令（「念密码」算，「发现密码泄露了」不算）。
const DENY_SHORT_HEAD=new RegExp('^(?:填|念|读|发|改|输|看)(?:'+DENIED_NORMALIZED.map(t=>t.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','u');
// 安装/更新/升级/修改本身就是动词；排除「安装包」「更新日志」这类名词短语与已完成陈述。
const NOT_VERB_USE='(?!包|日志|记录|说明|内容|的|了|过|完|好|说|讲)';
const INSTALL_HEAD=new RegExp('^(?:安装|更新|升级)'+NOT_VERB_USE,'u');
// 「更新定时任务」这类授权动作：祈使开头才算疑似动作，交给正常 tools/澄清。
const UPDATE_HEAD=new RegExp('^(?:更新|修改)'+NOT_VERB_USE,'u');
// 其余动作的操作动词：只对短句（≤20 字）且以动词开头（或「把…」后接动词）才算疑似
// 动作；说/讲跟在后头多为聊天（「展开讲讲」「查看说明书」），不入疑似。
const COMMAND_HEAD=new RegExp('^(?:列出|列一下|查看|查询|查一下|看一下|运行|立即运行|允许|同意|回退|关闭|关掉|开启|启用|停用|重试|调到|调成|调高|调低|调大|调小|刷新|添加|显示|派给|移除|展开|删掉)'+NOT_VERB_USE,'u');
const BA_COMMAND=/^把.+(?:调到|调成|调高|调低|调大|调小|派给|关闭|关掉|开启|启用|停用|显示|添加|移除|展开|删掉)/u;
function shortCommand(value){
  const body=value.replace(POLITE_PREFIX,'');
  return Array.from(body).length<=20&&(UPDATE_HEAD.test(body)||COMMAND_HEAD.test(body)||BA_COMMAND.test(body));
}
function deniedCommand(text){
  const value=normalize(text);
  if(!value||Array.from(value).length>MAX_TEXT_CHARS||!isDenied(value))return false;
  if(NEGATIVE.test(value)||QUESTION.test(value)||NEGATION_ANY.test(value)||REPORTED.test(value))return false;
  const body=value.replace(POLITE_PREFIX,'');
  if(DENIED_NORMALIZED.some(topic=>body.includes(topic))&&
    (body.startsWith('把')?DENY_BA_VERB.test(body.slice(1)):DENY_HEAD.test(body)||DENY_SHORT_HEAD.test(body)))return true;
  return softwareInstall(body)&&(body.startsWith('把')?/安装|更新|升级/u.test(body.slice(1)):INSTALL_HEAD.test(body));
}

function suspicious(text){
  const value=normalize(text);
  if(!value||Array.from(value).length>MAX_TEXT_CHARS)return false;
  if(NEGATIVE.test(value)||QUESTION.test(value)||NEGATION_ANY.test(value))return false;
  // 禁止命令也要让协调器登记，才能给固定回答而不是落进普通聊天。
  return ACTION_HINTS.some(hint=>value.includes(hint))||shortCommand(value)||deniedCommand(value);
}

// 19.2：agent.delegate 只有原话明确「派给/交给/让…某某助手」才允许。模型选了
// 但原话里没有助手名（或有助手名但没有派活动词），一律驳回为「做不了」，
// 绝不硬套最像的动作。名字来自协作中心（含自定义助手），全部小写去空白比对。
const DELEGATION_VERB=/(?:派给|派活给|派去|转给|转交|交给|交去|丢给|发给|安排给|分给|叫|让|找|用)/u;
const DELEGATION_TAIL=/(?:执行|去做|来做|处理|负责|干活|跑一下|做一下|来干|忙)/u;
function delegationUtterance(value,names){
  if(!Array.isArray(names))return false;
  for(const raw of names){
    const name=String(raw||'').toLowerCase().replace(/\s+/gu,'');
    if(!name||!value.includes(name))continue;
    let index=value.indexOf(name);
    while(index>=0){
      const before=value.slice(Math.max(0,index-3),index),after=value.slice(index+name.length,index+name.length+4);
      if(DELEGATION_VERB.test(before)||DELEGATION_TAIL.test(after))return true;
      index=value.indexOf(name,index+1);
    }
  }
  return false;
}

// 选择聊天模型：未配厂商返回 null（不注册，未实测）；由主进程注入真实选择。
function createActionPlanner({chooseModel=null,toolsCatalog=modelCatalog,request=selectAction,now=Date.now,agentNames=null}={}){
  if(chooseModel!==null&&typeof chooseModel!=='function')throw new Error('动作规划配置无效');
  if(typeof toolsCatalog!=='function'||typeof request!=='function')throw new Error('动作规划配置无效');
  if(agentNames!==null&&typeof agentNames!=='function')throw new Error('动作规划配置无效');
  const names=agentNames||(()=>[]);
  // 规划失败不自动重试：每次 final 只请求一次。
  async function planModel(text,owner){
    const choice=chooseModel?chooseModel(owner):null;
    if(!choice||!choice.provider||typeof choice.model!=='string'||!choice.model)return {kind:'none',reason:'unconfigured'};
    const picked=await request({provider:choice.provider,model:choice.model,
      system:'你是桌面应用的语音动作助手。根据这句话从工具列表里选出唯一匹配的动作并填好参数；如果这句话不是要执行某个动作，直接用一句话简短回答，不要调用任何工具。不要解释，不要选择表以外的动作，不要添加额外参数。原话没有明确点名某个助手（如「派给 ZCode」）时，绝不能选择 agent.delegate；列表里没有对应动作的请求，也不要选最像的动作。',
      text,tools:toolsCatalog(),timeoutMs:20000});
    if(!picked)return {kind:'none',reason:'model-declined'};
    return {kind:'model',actionId:picked.name,params:picked.input};
  }
  // 入口：返回
  //   {kind:'action', actionId, params, via:'local'|'model'}
  //   {kind:'denied'} — 固定话术回答
  //   {kind:'none'} — 普通聊天
  async function plan(text,{owner}={}){
    if(typeof text!=='string')return {kind:'none'};
    const value=normalize(text);
    if(!value||NEGATIVE.test(value))return {kind:'none'};
    // 禁止清单先于本地规则：「发送密码…」绝不能先被当成 conversation.send。
    if(deniedCommand(value))return {kind:'denied'};
    const denied=isDenied(value);
    const local=localRules(value);
    // 含禁止话题的句子绝不经本地规则发出去（如「发送密码吗」）。
    if(local&&!(denied&&local.actionId==='conversation.send'))return {kind:'action',actionId:local.actionId,params:local.params,via:'local'};
    // 提到禁止话题但不是明确命令（讨论/转述/疑问）：普通聊天，不发 tools 请求。
    if(denied)return {kind:'none'};
    if(!suspicious(value))return {kind:'none'}; // 普通聊天：零额外请求
    try{
      const planned=await planModel(text,owner);
      if(planned.kind==='model'){
        // 19.2：模型硬套 agent.delegate 而原话没点名派活——按「没有对应动作」处理。
        if(planned.actionId==='agent.delegate'&&!delegationUtterance(value,names()))
          return {kind:'unavailable'};
        return {kind:'action',actionId:planned.actionId,params:planned.params,via:'model'};
      }
      return {kind:'none'}; // 模型明确回答“不是动作”：普通聊天
    }catch{
      // 规划失败（网络/超时/格式）：绝不悄悄装作普通聊天；不自动重试。
      return {kind:'failed'};
    }
  }
  return {plan,localRules,suspicious,isDenied,deniedCommand,delegationUtterance};
}
module.exports={createActionPlanner,localRules,suspicious,isDenied,deniedCommand,delegationUtterance,normalize,parseIndex};
