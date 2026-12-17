'use strict';
// Run the community release smoke suite with no inherited account or deployment settings.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawnSync}=require('node:child_process');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'taotao-ci-'));
const home=path.join(tmp,'home');
fs.mkdirSync(home,{mode:0o700});
const env={HOME:home,PATH:process.env.PATH,LANG:'en_US.UTF-8',TMPDIR:tmp,CD_TEST_TMP:tmp,
 CD_DATA_DIR:path.join(home,'data'),CD_DISABLE_REMOTE:'1'};
const run=args=>{
 const result=spawnSync(process.execPath,args,{env,stdio:'inherit',cwd:path.resolve(__dirname,'..')});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('Failed: node '+args.join(' '));
};
try{
 for(const name of ['ui-i18n','app-actions','web-versions','community'])run(['scripts/check-'+name+'.cjs']);
 const suite=['app-actions','voice-doubao','voice-qwen','interface-language','vps-relay-deploy','closure-133','assistant-proxy','builtin-browser-mcp','netguard-status',
  'chatgpt-account','chatgpt-ownership','group-chat','group-chat-jobs','group-chat-run-ownership','group-reply-adapters',
  'group-delivery-evidence','group-media-input','group-safety','remote-group-chat','round4-stage5-core'];
 run(['--test','--test-concurrency=2',...suite.map(name=>'tests/'+name+'.test.cjs')]);
 run(['--test','--test-concurrency=2',...fs.readdirSync(path.join(__dirname,'../remote/test')).filter(f=>f.endsWith('.test.cjs') || f==='e2e.js').map(f=>'remote/test/'+f)]);
}finally{fs.rmSync(tmp,{recursive:true,force:true});}
