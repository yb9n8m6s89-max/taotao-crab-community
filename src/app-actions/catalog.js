'use strict';
// 13A 统一动作表：每个功能一条动作，界面按钮与语音走同一动作。
// 模型目录只暴露 name/description/parameters；参数 schema 严格校验，
// 未知动作、未知参数、模型自带的 risk/source 字段一律拒绝。

const RISKS=['view','normal','risky'];
// 禁止语音做的功能（13A 明确清单）：不是动作，planner 遇到时给固定话术。
const DENIED_TOPICS=['密钥','秘钥','密码','令牌','API Key','服务 Key','服务器配置','服务器设置','服务器地址'];
// 安装/更新/升级只在真实软件对象语境下禁止；「更新定时任务」「更新方案」是授权功能。
const DENIED_SOFTWARE_OBJECTS=['软件','应用','程序','插件','扩展','CLI','依赖','包','版本'];
const DENIED_NOTICE='这个要你在设置里手动做';

const str=(max,{line=true,minChars=1}={})=>({type:'string',max,minChars,line});
const int=(min,max)=>({type:'integer',min,max});
const bool={type:'boolean'};
const enumerate=values=>({type:'string',enum:values});

// conversation 切换参数：name / index / recent 三选一，动作层再解析。
const switchParams={name:{...str(120,{minChars:0}),optional:true},index:{...int(1,99),optional:true},recent:{...bool,optional:true},ref:{...str(200,{minChars:0}),optional:true}};

const ACTIONS=[
  // ---- 对话 ----
  {id:'conversation.new',title:'新建对话',description:'在当前工作区新建一个对话',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.switch',title:'切换对话',description:'按名字、最近使用或列表序号切换到另一个对话',risk:'normal',phoneAllowed:true,params:switchParams,route:'renderer'},
  {id:'conversation.rename',title:'重命名对话',description:'给指定或当前对话起一个新名字',risk:'normal',phoneAllowed:true,params:{name:str(80),ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.pin',title:'置顶对话',description:'把指定或当前对话固定在列表顶部',risk:'normal',phoneAllowed:true,params:{ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.delete',title:'删除对话',description:'删除指定或当前选中的对话记录',risk:'risky',native:'always',phoneAllowed:false,params:{ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.list',title:'列出对话',description:'朗读对话列表或协作任务列表',risk:'view',phoneAllowed:true,params:{kind:{...enumerate(['conversations','tasks']),optional:true}},route:'renderer'},
  {id:'conversation.search',title:'搜索对话',description:'按关键词搜索历史对话',risk:'view',phoneAllowed:true,params:{query:{...str(60,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.readLastReply',title:'念回复',description:'朗读最近一条回复',risk:'view',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.summarize',title:'念摘要',description:'朗读当前对话的简要摘要',risk:'view',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.copyReply',title:'复制回复',description:'复制回复、代码、工具输出或终端续接命令',risk:'view',phoneAllowed:true,params:{kind:{...enumerate(['reply','code','tool','user','sessionId','resume']),optional:true},index:{...int(1,99),optional:true}},route:'renderer'},
  {id:'conversation.send',title:'发送消息',description:'把一句话发给当前对话；允许空正文只带附件',risk:'risky',native:'assess',phoneAllowed:true,params:{text:str(32768,{line:false,minChars:0}),ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.stop',title:'停止任务',description:'停止当前对话正在运行的任务',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.rewind',title:'回退对话',description:'把当前对话回退到指定的一条用户消息之前',risk:'risky',native:'always',phoneAllowed:false,params:{index:{...int(1,99),optional:true},messageId:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'conversation.export',title:'导出对话',description:'打开系统保存框导出当前对话',risk:'risky',native:'never',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.close',title:'关闭对话',description:'停止并关闭当前对话（不删除记录）',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'conversation.retry',title:'重试或继续',description:'重试上一条消息或让当前任务继续；等同于新发一次任务',risk:'risky',native:'assess',phoneAllowed:true,params:{ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  // ---- 权限请求 ----
  {id:'permission.respond',title:'回应权限请求',description:'Claude 请求权限时允许或拒绝这一次',risk:'risky',native:'assess',phoneAllowed:false,params:{allow:bool,ref:{...str(200),optional:true}},route:'renderer'},
  // ---- 模型与设置 ----
  {id:'model.set',title:'切换模型',description:'切换当前对话使用的模型；空值恢复 CLI 默认',risk:'normal',phoneAllowed:true,params:{model:str(120,{minChars:0})},route:'renderer'},
  {id:'effort.set',title:'切换思考强度',description:'调整当前对话的思考强度；空值为 CLI 默认',risk:'normal',phoneAllowed:true,params:{level:enumerate(['','none','minimal','low','medium','high','xhigh','max'])},route:'renderer'},
  {id:'permission.mode.set',title:'调整权限模式',description:'切换权限模式；放宽属于有风险操作',risk:'risky',native:'assess',phoneAllowed:false,params:{mode:enumerate(['plan','default','acceptEdits','auto','bypassPermissions'])},route:'renderer'},
  {id:'theme.set',title:'切换深浅色',description:'在浅色、深色和跟随系统之间切换',risk:'normal',phoneAllowed:true,params:{theme:enumerate(['system','light','dark'])},route:'main'},
  {id:'workspace.remove',title:'移除工作区',description:'从列表移除一个工作区（不删除磁盘文件）',risk:'risky',native:'always',phoneAllowed:false,params:{name:str(200)},route:'main'},
  {id:'settings.option.set',title:'调整设置项',description:'调整通知、启动、安全模式、字号、派活方式等单项设置',risk:'risky',native:'assess',phoneAllowed:false,params:{key:enumerate(['notify','openingEnabled','remoteSafeMode','keepAwakeWhileRemote','fontSize','launchAtLogin','delegationMode']),boolValue:{...bool,optional:true},numberValue:{...int(11,24),optional:true},stringValue:{...str(40,{minChars:0}),optional:true}},route:'renderer'},
  {id:'settings.open',title:'打开设置',description:'打开设置里的某一组',risk:'normal',phoneAllowed:true,params:{group:{...str(40,{minChars:0}),optional:true}},route:'renderer'},
  // ---- 工作区 ----
  {id:'workspace.list',title:'列出工作区',description:'朗读已添加的工作区',risk:'view',phoneAllowed:true,params:{},route:'main'},
  {id:'workspace.switch',title:'切换工作区',description:'切换到另一个已添加的工作区',risk:'normal',phoneAllowed:true,params:{name:str(200)},route:'main'},
  {id:'workspace.openFolder',title:'打开工作区文件夹',description:'在访达打开、在终端打开或显示工作区文件夹',risk:'view',phoneAllowed:true,params:{kind:{...enumerate(['folder','terminal','reveal']),optional:true},path:{...str(4096,{minChars:0}),optional:true}},route:'renderer'},
  // ---- 右侧面板 ----
  {id:'panel.toggle',title:'切换右侧面板',description:'展开或收起右侧面板',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'panel.openFile',title:'打开文件',description:'在右侧面板打开指定文件',risk:'normal',phoneAllowed:true,params:{path:str(4096)},route:'renderer'},
  {id:'panel.tab',title:'切换面板标签',description:'切换文件树、终端、浏览器或审查标签',risk:'normal',phoneAllowed:true,params:{tab:enumerate(['files','terminal','browser','review'])},route:'renderer'},
  // ---- 协作中心 ----
  {id:'agent.delegate',title:'派活给助手',description:'把一个任务派给协作中心里的某个助手（经当前对话发送）',risk:'risky',native:'assess',phoneAllowed:true,params:{agent:str(64),task:str(2000,{line:false}),ref:{...str(200,{minChars:0}),optional:true}},route:'renderer'},
  {id:'agent.status',title:'查看助手进度',description:'朗读协作中心助手的当前进度',risk:'view',phoneAllowed:true,params:{agent:{...str(64,{minChars:0}),optional:true}},route:'renderer'},
  // ---- 额度 ----
  {id:'quota.console',title:'打开额度控制台',description:'在浏览器打开当前模型服务的官方控制台',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'agent.manage',title:'启用或停用助手',description:'启用或停用协作中心里的一个助手',risk:'risky',native:'assess',phoneAllowed:true,params:{operation:enumerate(['enable','disable']),name:str(120)},route:'renderer'},
  {id:'quota.check',title:'查额度',description:'朗读当前模型的额度或余额',risk:'view',phoneAllowed:true,params:{},route:'renderer'},
  // ---- 定时任务 ----
  {id:'schedule.list',title:'列出定时任务',description:'朗读已配置的定时任务',risk:'view',phoneAllowed:true,params:{},route:'main'},
  {id:'schedule.run',title:'立即运行定时任务',description:'立即运行一个已配置的定时任务；任务可能改文件或跑命令',risk:'risky',native:'assess',phoneAllowed:true,params:{name:str(120)},route:'main'},
  {id:'schedule.create',title:'新建定时任务',description:'新建一个定时任务；权限模式固定 default',risk:'risky',native:'assess',phoneAllowed:false,params:{name:str(120),prompt:str(2000,{line:false}),repeat:enumerate(['daily','weekdays','weekly','hourly','once']),time:{...str(5,{minChars:0}),optional:true},weekday:{...int(0,6),optional:true},date:{...str(10,{minChars:0}),optional:true}},route:'main'},
  {id:'schedule.update',title:'修改定时任务',description:'修改一个定时任务的开关或内容',risk:'risky',native:'assess',phoneAllowed:false,params:{name:str(120),enable:{...bool,optional:true}},route:'main'},
  {id:'schedule.result',title:'查看定时任务结果',description:'打开某个定时任务最近一次运行的会话',risk:'view',phoneAllowed:true,params:{name:str(120)},route:'renderer'},
  {id:'schedule.delete',title:'删除定时任务',description:'删除一个定时任务',risk:'risky',native:'always',phoneAllowed:false,params:{name:str(120)},route:'main'},
  // ---- 网页聊天 ----
  {id:'panel.navigate',title:'面板导航',description:'面板网页的后退、前进、刷新、外部打开或关闭',risk:'normal',phoneAllowed:true,params:{operation:enumerate(['back','forward','refresh','external','close','expand'])},route:'renderer'},
  {id:'web.manage',title:'管理网页站点',description:'在网页聊天导航里添加、移除或排序站点',risk:'risky',native:'assess',phoneAllowed:true,params:{operation:enumerate(['add','remove','up','down']),name:str(120),url:{...str(2048,{minChars:0}),optional:true}},route:'renderer'},
  {id:'web.open',title:'打开网页聊天',description:'打开网页聊天面板或指定站点',risk:'normal',phoneAllowed:true,params:{site:{...str(40,{minChars:0}),optional:true}},route:'renderer'},
  {id:'web.openChat',title:'打开网页会话',description:'打开一个已保存的网页聊天',risk:'normal',phoneAllowed:true,params:{name:str(120)},route:'renderer'},
  // ---- 远程控制 ----
  {id:'remote.status',title:'查看远程状态',description:'朗读手机远程控制的当前状态',risk:'view',phoneAllowed:true,params:{},route:'main'},
  {id:'remote.toggle',title:'开关远程控制',description:'打开或关闭手机远程控制',risk:'risky',native:'never',phoneAllowed:false,params:{enable:bool},route:'main'},
  // ---- 语音本身 ----
  {id:'voice.chat.control',title:'语音面板控制',description:'打开、新建、暂停、继续语音聊天或开始口头交接',risk:'normal',phoneAllowed:true,params:{operation:enumerate(['open','new','history','pause','resume','summarize','handoff']),index:{...int(1,99),optional:true}},route:'renderer'},
  {id:'voice.option.set',title:'调整语音设置项',description:'调整语速、备用声音、静音检测、待命等单项语音设置',risk:'normal',phoneAllowed:true,params:{key:enumerate(['rate','fallbackVoice','fastResponse','continuous','silenceMs','defaultDestination','voiceCommandsEnabled','sensitivity','recognition']),boolValue:{...bool,optional:true},numberValue:{type:'number',min:0.5,max:10000,optional:true},stringValue:{...str(160,{minChars:0}),optional:true}},route:'main'},
  {id:'voice.mute',title:'语音静音',description:'静音或恢复语音朗读',risk:'normal',phoneAllowed:true,params:{muted:{...bool,optional:true}},route:'main'},
  {id:'voice.volume.set',title:'调整音量',description:'调整语音朗读音量',risk:'normal',phoneAllowed:true,params:{volume:{type:'number',min:0,max:1}},route:'main'},
  {id:'voice.engine.set',title:'更换声音',description:'更换语音朗读的声音',risk:'normal',phoneAllowed:true,params:{voice:{...str(160,{minChars:0}),optional:true}},route:'main'},
  {id:'voice.orbSize.set',title:'调整光球大小',description:'调整悬浮光球的大小',risk:'normal',phoneAllowed:true,params:{size:enumerate(['small','medium','large'])},route:'main'},
  {id:'voice.wake.pause',title:'暂停唤醒',description:'暂停或恢复「你好贾维斯」待命',risk:'normal',phoneAllowed:true,params:{paused:{...bool,optional:true}},route:'main'},
  {id:'voice.end',title:'结束语音',description:'结束当前语音会话',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'voice.settings.open',title:'打开语音设置',description:'打开语音设置面板',risk:'normal',phoneAllowed:true,params:{},route:'renderer'},
  {id:'voice.announce.set',title:'主动播报开关',description:'打开或关闭任务完成的主动播报',risk:'normal',phoneAllowed:true,params:{enabled:bool},route:'main'},
  // ---- 窗口 ----
  {id:'window.new',title:'新建窗口',description:'打开一个新的主窗口',risk:'normal',phoneAllowed:true,params:{},route:'main'},
  {id:'window.showMain',title:'显示主窗口',description:'显示并聚焦主窗口',risk:'normal',phoneAllowed:true,params:{},route:'main'},
  {id:'window.minimize',title:'最小化窗口',description:'最小化当前窗口',risk:'normal',phoneAllowed:true,params:{},route:'main'},
  {id:'window.fullscreen',title:'切换全屏',description:'进入或退出全屏',risk:'normal',phoneAllowed:true,params:{},route:'main'},
];

// 严格校验后的动作集合；id 唯一、schema 字段合法。
// 18.3：动作数在启动时就对齐 tool-client 的 MAX_TOOLS 并留余量——超过后整套
// 语音规划会静默失败，宁可这里直接报错，也不让失败推迟到运行时。
const {MAX_TOOLS}=require('../helpers/tool-client');
const TOOL_HEADROOM=2;
function buildCatalog(){
  if(ACTIONS.length>MAX_TOOLS-TOOL_HEADROOM)
    throw new Error(`动作数 ${ACTIONS.length} 超过语音规划上限（${MAX_TOOLS}，需留 ${TOOL_HEADROOM} 余量），请先按场景分组下发`);
  const map=new Map();
  for(const action of ACTIONS){
    if(map.has(action.id))throw new Error('动作 ID 重复：'+action.id);
    if(!RISKS.includes(action.risk))throw new Error('动作风险档无效：'+action.id);
    if(typeof action.phoneAllowed!=='boolean')throw new Error('动作标记无效：'+action.id);
    if(!['main','renderer'].includes(action.route))throw new Error('动作执行位置无效：'+action.id);
    // 非 risky 动作一律无需鼠标确认；risky 必须显式声明粒度。
    const native=action.native??'never';
    if(!['always','never','assess'].includes(native))throw new Error('动作标记无效：'+action.id);
    if(action.risk!=='risky'&&native!=='never')throw new Error('只有 risky 动作才可能需要鼠标确认：'+action.id);
    if(action.risk==='risky'&&action.native===undefined)throw new Error('risky 动作必须声明鼠标确认粒度：'+action.id);
    for(const [key,schema] of Object.entries(action.params)){
      if(!['string','integer','boolean','number'].includes(schema.type))throw new Error('参数类型无效：'+action.id+'.'+key);
      if(schema.enum&&schema.type!=='string')throw new Error('枚举参数必须是字符串：'+action.id+'.'+key);
    }
    map.set(action.id,Object.freeze({...action,native,params:Object.freeze({...action.params})}));
  }
  return map;
}
const CATALOG=buildCatalog();
const byId=id=>CATALOG.get(id);
const ids=()=>[...CATALOG.keys()];
// 模型目录：只有名字、说明、参数；绝不包含 risk/phoneAllowed/native/route。
function modelCatalog(){
  return [...CATALOG.values()].map(action=>({name:action.id,description:action.title+'：'+action.description,
    parameters:action.params}));
}
module.exports={CATALOG,ACTIONS,byId,ids,modelCatalog,RISKS,DENIED_TOPICS,DENIED_SOFTWARE_OBJECTS,DENIED_NOTICE};
