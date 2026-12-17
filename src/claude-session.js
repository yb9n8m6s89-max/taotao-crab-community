'use strict';
const fs=require('node:fs'),crypto=require('node:crypto');
const {spawn:spawnChild}=require('node:child_process');
const {stopProcess:stopTree}=require('./process-tree');
const {notSent,MESSAGES}=require('./chatgpt-ownership');
const CLI_TYPES=new Set(['system','assistant','user','stream_event','result','rate_limit_event','control_request','control_response','tool_progress','tool_use_summary','task_started','task_progress','task_notification','auth_status','prompt_suggestion','keep_alive','file_checkpoint','hook_started','hook_progress','hook_response','command_lifecycle']);

function createClaudeSession({prepareLaunch,signature,accountEpoch=()=>0,authorize=async()=>{},bindNew=()=>{},onEvent=()=>{},onRate=()=>{},notifyDone=()=>{},onUnknownType=()=>{},onInterrupt=()=>{},spawn=spawnChild,stopProcess=stopTree,setTimer=setTimeout,clearTimer=clearTimeout}) {
  return class ClaudeSession {
    constructor(convKey,opts) {
      Object.assign(this,{convKey,opts,sessionId:opts.resumeId||null,proc:null,buf:'',busy:false,stderr:'',owner:null,turnId:0,interruptTimer:null,generation:0,cancelEpoch:0,startPromise:null,sendQueue:Promise.resolve(),queuedSends:0,lastActivityAt:Date.now()});
      this.pending=new Map();this.permissions=new Map();this.stopping=new Set();this.unknownTypes=new Set();this.unknownOverflow=false;
    }
    get starting(){return !!this.startPromise;}
    get occupied(){return this.busy || this.starting || this.queuedSends>0;}
    signature(o=this.opts){return signature(o);}
    cleanupMcp(file=this.mcpFile) {
      if(!file)return;
      try{fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')console.warn('无法清理会话 MCP 配置');}
      if(this.mcpFile===file)this.mcpFile=null;
    }
    start(assertCurrent=()=>{},confirm) {
      if(this.proc)return Promise.resolve();
      if(this.startPromise)return this.startPromise;
      const generation=this.generation,opts={...this.opts},sig=this.signature(opts),id=this.sessionId;
      const checkLaunch=()=>{
        assertCurrent();
        if(generation!==this.generation||id!==this.sessionId||this.signature(opts)!==sig)throw notSent(MESSAGES.changed);
      };
      const pending=(async()=>{
        const launch=await prepareLaunch(opts,id,this.convKey);
        if(generation!==this.generation){this.cleanupMcp(launch.mcpFile);throw new Error('对话启动已取消');}
        let checkRoute;
        try{
          checkLaunch();
          checkRoute=await authorize(launch.accountId||null,id,{model:opts.model||'',confirm,launch:true,assertCurrent:checkLaunch});
          checkLaunch();checkRoute?.();
        }catch(error){this.cleanupMcp(launch.mcpFile);throw error;}
        if(generation!==this.generation){this.cleanupMcp(launch.mcpFile);throw new Error('对话启动已取消');}
        this.mcpFile=launch.mcpFile;this.external=launch.external||null;this.accountId=launch.accountId||null;this.accountEpoch=this.accountId?accountEpoch():0;this.sig=sig;this.buf='';this.stderr='';
        this.approvedServers=launch.approvedServers;
        this.cliVersion=launch.version||null;
        let proc;
        try{proc=spawn(launch.bin,launch.args,{cwd:launch.cwd||opts.cwd,env:launch.env,detached:process.platform!=='win32',stdio:['pipe','pipe','pipe']});}
        catch(e){this.cleanupMcp();throw e;}
        this.proc=proc;this.checkRoute=checkRoute;
        const current=()=>this.proc===proc && this.generation===generation;
        const failed=err=>{
          if(!current())return;
          this.proc=null;this.busy=false;this.buf='';this.cleanupMcp();this.clearRequests('对话进程已退出');
          this.trackStop(proc);this.emit({type:'app_error',message:'无法启动或写入 claude：'+err.message});
        };
        proc.stdout.setEncoding('utf8');
        proc.stdout.on('data',d=>{if(current())this.onData(d);});
        proc.stderr.on('data',d=>{if(current())this.stderr=(this.stderr+d).slice(-20000);});
        proc.stdin.on?.('error',failed);
        proc.on('error',failed);
        proc.on('exit',(code,signal)=>{
          if(!current())return;
          this.proc=null;this.buf='';this.cleanupMcp();this.clearRequests('对话进程已退出');
          this.trackStop(proc);
          if(this.busy){this.busy=false;this.emit({type:'app_exit',code,signal,stderr:this.stderr.trim().slice(-4000)});}
        });
        await new Promise((resolve,reject)=>{
          const ok=()=>{proc.removeListener('error',bad);resolve();};
          const bad=e=>{proc.removeListener('spawn',ok);reject(e);};
          proc.once('spawn',ok);proc.once('error',bad);
        });
        if(!current())throw new Error('对话启动已取消');
        if(this.cliVersion)this.emit({type:'app_cli_version',version:this.cliVersion});
      })();
      this.startPromise=pending;
      pending.then(()=>{if(this.startPromise===pending)this.startPromise=null;},()=>{if(this.startPromise===pending)this.startPromise=null;});
      return pending;
    }
    async ensureStarted(){await this.start();}
    send(content,opts={},uuid,assertCurrent=()=>{},afterWriteStarted=()=>{},confirm) {
      const epoch=this.cancelEpoch;
      this.queuedSends++;
      const pending=this.sendQueue.then(async()=>{
        if(this.lockedPermissionMode){
          if(opts.requiredPermissionMode&&opts.requiredPermissionMode!==this.lockedPermissionMode)throw new Error(`派活对话权限固定为 ${this.lockedPermissionMode}，不能按其他权限发送`);
          opts={...opts,permissionMode:this.lockedPermissionMode};
        }
        if(this.startPromise)await this.startPromise;
        if(epoch!==this.cancelEpoch)throw new Error('发送已取消：对话已停止');
        assertCurrent();
        if(opts.requiredPermissionMode && this.busy && this.proc && this.opts.permissionMode!==opts.requiredPermissionMode)throw new Error('当前任务使用较宽权限，请停止后再从手机发送');
        if(this.busy && this.proc && !this.interruptTimer && this.accountId && this.accountEpoch!==accountEpoch())
          throw notSent('ChatGPT 账户状态已变化，请等待本轮完成或停止后再发送。');
        if(this.busy && this.proc && !this.interruptTimer && opts.model!==undefined && (this.opts.model||'')!==opts.model)
          throw notSent('对话仍在使用上一个模型，请等待本轮完成或停止后再发送。');
        if(this.proc && !this.sessionId && opts.model!==undefined && (this.opts.model||'')!==opts.model)
          throw notSent('原对话还没有返回可恢复的会话 ID，请稍后重试。');
        if(this.interruptTimer && this.proc)await this.kill({cancelQueued:false});
        clearTimer(this.interruptTimer);this.interruptTimer=null;this.turnId++;
        if(!this.busy || !this.proc){
          const previous=this.opts;
          this.opts={...this.opts,...opts};
          delete this.opts.requiredPermissionMode;
          if(this.proc){
            let restart=this.sig!==this.signature();
            if(!restart && this.checkRoute){try{this.checkRoute();}catch{restart=true;}}
            if(restart)await this.kill({cancelQueued:false});
          }
          if(epoch!==this.cancelEpoch)throw notSent('发送已取消：对话已停止');
          this.emit({type:'app_permission_mode',permissionMode:this.opts.permissionMode||'default'});
          try{await this.start(assertCurrent,confirm);}
          catch(err){if(!this.proc)this.opts=previous;throw err;}
        }else this.emit({type:'app_permission_mode',permissionMode:this.opts.permissionMode||'default'});
        if(epoch!==this.cancelEpoch || !this.proc)throw new Error('发送已取消：对话已停止');
        const liveProc=this.proc;
        const id=this.sessionId;
        const checkRoute=await authorize(this.accountId,id,{model:this.opts.model||'',assertCurrent});
        if(id!==this.sessionId)throw notSent(MESSAGES.changed);
        if(epoch!==this.cancelEpoch || this.proc!==liveProc)throw new Error('发送已取消：对话已停止');
        assertCurrent();
        this.emit({type:'app_model_ref',modelRef:this.opts.model||''});
        // A remote authorization may be revoked by synchronous event handlers.
        // Recheck immediately before entering the stdin write path.
        assertCurrent();
        checkRoute?.();this.checkRoute=checkRoute;
        if(this.proc!==liveProc||this.cancelEpoch!==epoch||id!==this.sessionId)throw notSent(MESSAGES.changed);
        this.busy=true;this.lastActivityAt=Date.now();
        const proc=this.proc,generation=this.generation;
        try{await this.write({type:'user',...(uuid?{uuid}:{}),message:{role:'user',content}},afterWriteStarted);}
        catch(e){if(this.proc===proc && this.generation===generation)this.kill({cancelQueued:false});throw e;}
      });
      pending.then(()=>this.queuedSends--,()=>this.queuedSends--);
      this.sendQueue=pending.catch(()=>{});
      return pending;
    }
    write(obj,afterWriteStarted=()=>{}) {
      const proc=this.proc;
      if(!proc || !proc.stdin.writable || proc.stdin.destroyed)return Promise.reject(new Error('对话输入已关闭，消息未发送'));
      return new Promise((resolve,reject)=>{
        let registrationFinished=false,called=false,earlyError;
        const done=e=>{if(!registrationFinished){called=true;earlyError=e;return;}e?reject(e):resolve();};
        try{proc.stdin.write(JSON.stringify(obj)+'\n',done);if(called&&earlyError){reject(earlyError);return;}afterWriteStarted();registrationFinished=true;if(called)earlyError?reject(earlyError):resolve();}catch(e){reject(e);}
      });
    }
    request(req,timeout=30000) {
      if(this.lockedPermissionMode&&req?.subtype==='set_permission_mode'&&req.mode!==this.lockedPermissionMode)return Promise.resolve({subtype:'error',error:`派活对话权限固定为 ${this.lockedPermissionMode}`});
      return new Promise(resolve=>{
        const id=crypto.randomUUID();
        const finish=r=>{clearTimer(timer);this.pending.delete(id);resolve(r);};
        const timer=setTimer(()=>finish({subtype:'error',error:'请求超时'}),timeout);
        this.pending.set(id,finish);
        this.write({type:'control_request',request_id:id,request:req}).catch(e=>finish({subtype:'error',error:e.message}));
      });
    }
    clearRequests(error) {
      for(const finish of this.pending.values())finish({subtype:'error',error});
      this.pending.clear();this.permissions.clear();
    }
    async interrupt() {
      const dependents=Promise.resolve(onInterrupt(this));
      if(!this.proc){if(this.startPromise){this.kill();return;}throw new Error('此对话没有正在运行的进程');}
      const proc=this.proc,turnId=this.turnId;
      clearTimer(this.interruptTimer);
      this.interruptTimer=setTimer(()=>{
        if(this.busy && this.proc===proc && this.turnId===turnId){this.kill();this.emit({type:'app_interrupted'});}
      },3000);
      await Promise.all([this.write({type:'control_request',request_id:crypto.randomUUID(),request:{subtype:'interrupt'}}),dependents]);
    }
    async respondPermission(requestId,response) {
      if(this.lockedPermissionMode&&Array.isArray(response?.updatedPermissions)&&response.updatedPermissions.some(x=>x?.type==='setMode'&&x.mode!==this.lockedPermissionMode))throw new Error(`派活对话权限固定为 ${this.lockedPermissionMode}`);
      if(!this.permissions.has(requestId))throw new Error('权限请求已失效或已处理');
      const request=this.permissions.get(requestId),proc=this.proc;
      this.permissions.delete(requestId);
      const approving = request.tool_name === 'ExitPlanMode' && response?.behavior === 'allow' && this.opts.permissionMode === 'plan' && this.approvedServers;
      try {
        if (approving) {
          const servers = this.approvedServers();
          if (Object.keys(servers).length) {
            const reply = await this.request({subtype:'mcp_set_servers',servers});
            if (reply.subtype !== 'success' || !reply.response || Object.keys(reply.response.errors || {}).length) {
              // A partial reconnect may already have exposed a writable tool.
              await this.kill();
              throw Error('执行工具未能连接，已停止该轮，请重新发送。');
            }
          }
          if (this.proc !== proc) throw Error('对话已停止，请重新发送。');
        }
        await this.write({type:'control_response',response:{subtype:'success',request_id:requestId,response}});
        if (approving && this.proc === proc) {
          this.opts.permissionMode = 'acceptEdits';
          // Re-evaluate the full launch signature on the next user turn.
          this.approvedServers = null;
          this.emit({type:'app_permission_mode',permissionMode:'acceptEdits'});
        }
      }
      catch(e){if(this.proc===proc){if(approving)await this.kill();else this.permissions.set(requestId,request);}throw e;}
    }
    onData(chunk) {
      this.lastActivityAt=Date.now();
      this.buf+=chunk;let i;
      while((i=this.buf.indexOf('\n'))>=0){
        const line=this.buf.slice(0,i).trim();this.buf=this.buf.slice(i+1);if(!line)continue;
        let msg;try{msg=JSON.parse(line);}catch{continue;}
        if(!msg || typeof msg!=='object' || Array.isArray(msg))continue;
        if(!CLI_TYPES.has(msg.type)){
          const type=typeof msg.type==='string'&&/^[a-z][a-z0-9_]{0,63}$/.test(msg.type)?msg.type:'INVALID_TYPE';
          if(!this.unknownTypes.has(type)&&this.unknownTypes.size<64){this.unknownTypes.add(type);try{onUnknownType(type);}catch{}}
          else if(this.unknownTypes.size>=64&&!this.unknownOverflow){this.unknownOverflow=true;try{onUnknownType('UNKNOWN_TYPE_LIMIT');}catch{}}
          continue;
        }
        const version=msg.type==='system'&&msg.subtype==='init'?msg.claude_code_version:msg.type==='control_response'?msg.response?.response?.claude_code_version:null;
        if(typeof version==='string'&&version.length<=40&&/^\d+\.\d+\.\d+$/.test(version)&&this.cliVersion!==version){this.cliVersion=version;this.emit({type:'app_cli_version',version});}
        if(msg.session_id){
          if(this.sessionId && msg.session_id!==this.sessionId){
            this.kill();this.emit({type:'app_error',message:'对话进程返回了不同的会话 ID，已停止。'});return;
          }
          if(!this.sessionId){
            try{this.checkRoute=bindNew(msg.session_id,this.accountId||null,this.opts.model||'');}
            catch(err){this.kill();this.emit({type:'app_error',message:err.message});return;}
          }
          this.sessionId=msg.session_id;
        }
        if(msg.type==='control_response' && msg.response){this.pending.get(msg.response.request_id)?.(msg.response);continue;}
        if(msg.type==='control_request' && msg.request){
          if(msg.request.subtype==='can_use_tool')this.permissions.set(msg.request_id,msg.request);
          else{
            const response=msg.request.subtype==='elicitation'?{subtype:'success',request_id:msg.request_id,response:{action:'decline'}}:{subtype:'error',request_id:msg.request_id,error:'不支持的请求：'+msg.request.subtype};
            const proc=this.proc,generation=this.generation;
            this.write({type:'control_response',response}).catch(e=>{if(this.proc===proc && this.generation===generation)this.emit({type:'app_error',message:e.message});});continue;
          }
        }
        if(msg.type==='rate_limit_event' && msg.rate_limit_info)onRate(msg.rate_limit_info,this);
        if(msg.type==='stream_event' && msg.event?.type==='message_start' && !msg.parent_tool_use_id)this.busy=true;
        if(msg.type==='result'){
          this.cleanupMcp();this.busy=false;this.permissions.clear();clearTimer(this.interruptTimer);this.interruptTimer=null;
          if(!this.onTerminal)notifyDone(this,msg);
        }
        this.emit(msg);
      }
    }
    emit(msg){
      if(this.onTerminal && ['result','app_error','app_exit','app_interrupted'].includes(msg.type))this.onTerminal(msg);
      onEvent(this,msg);
    }
    trackStop(proc){const pending=stopProcess(proc);this.stopping.add(pending);pending.finally(()=>this.stopping.delete(pending));return pending;}
    kill({cancelQueued=true}={}) {
      const dependents=cancelQueued?Promise.resolve(onInterrupt(this)):Promise.resolve();
      if(cancelQueued)this.cancelEpoch++;
      this.generation++;clearTimer(this.interruptTimer);this.interruptTimer=null;
      const interrupted=this.busy || this.starting;
      const turnId=this.turnId;
      this.busy=false;this.buf='';this.cleanupMcp();this.clearRequests('对话已停止');
      const proc=this.proc;this.proc=null;if(proc)this.trackStop(proc);
      return Promise.all([...this.stopping,dependents]).then(()=>{
        if(interrupted && this.turnId===turnId)this.emit({type:'app_interrupted',message:'任务已停止'});
      });
    }
  };
}
module.exports={createClaudeSession};
