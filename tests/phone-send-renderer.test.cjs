'use strict';
const {withUiText}=require('./ui-text-fixture.cjs');
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/app.js'),'utf8');
function fixture(running){
  const calls=[],nodes=[],input={value:'无害测试',focus(){}},c={key:'one',cwd:'/safe',running,started:running,thread:{innerHTML:'',append(n){nodes.push(n);}},turn:{append(n){nodes.push(n);}}};let complete;
  const send=new Promise((resolve,reject)=>complete={resolve,reject});
  const ctx={crypto:require('node:crypto'),activeConv:()=>c,newConversation:()=>c,input,state:{attachments:[],history:[],historyIdx:-1},APP_COMMANDS:[],cfg:()=>({permissionMode:'default',model:'sonnet'}),effortOptions:()=>[{id:''}],selectedEffort:o=>o[0],
    h:(tag,attrs,text)=>({textContent:text,removed:false,remove(){this.removed=true;},append(n){nodes.push(n);}}),userMessage:()=>({append(n){nodes.push(n);},remove(){this.isConnected=false;},replaceChildren(...children){this.children=children;},isConnected:true}),
    renderComposer(){},renderAttachments(){},autosize(){},hidePopup(){},findMentions:()=>[],ensureAI(){},scrollToBottom(){},refreshProviderQuota(){},closeAI(){},beginRun(){},renderSidebar(){},renderTopbar(){},toast(){},showError(){},endRun(){},
    accepted(value){if(value?.error)throw Error(value.error);return value;},window:{api:{send:()=>send,remoteOut:data=>calls.push(data)}}};
  withUiText(ctx);vm.createContext(ctx);const from=source.indexOf('  async function sendMessage('),to=source.indexOf('  function userMessage(',from);assert.ok(from>=0&&to>from);vm.runInContext(source.slice(source.indexOf('  function sendPreferences('),source.indexOf('  async function updatePreferences('))+source.slice(from,to)+';this.sendMessage=sendMessage;',ctx);
  return {ctx,c,calls,nodes,complete};
}
for(const running of [false,true]){
 test(`13B ${running?'running':'new'} conversation does not publish an unaccepted phone message`,async()=>{
  const h=fixture(running);const p=h.ctx.sendMessage({phoneProof:'proof',strict:true});const status=h.nodes.find(n=>n.textContent==='正在确认发送');assert.ok(status);assert.equal(h.calls.length,0);
  h.complete.reject(Error('fixture failure'));await assert.rejects(p);assert.match(status.textContent,/待核对/);assert.equal(h.calls.length,0);
 });
 test(`13B ${running?'running':'new'} conversation publishes only after phone send succeeds`,async()=>{
  const h=fixture(running);const p=h.ctx.sendMessage({phoneProof:'proof',strict:true});const status=h.nodes.find(n=>n.textContent==='正在确认发送');assert.ok(status);assert.equal(h.calls.length,0);
  h.complete.resolve({});await p;assert.equal(h.calls.length,1);assert.equal(status.removed,true);
 });
}

for (const running of [false,true]) {
  test('declined model switch restores keyboard text and attachments, running='+running,async()=>{
    const h=fixture(running),attachment={name:'a.txt',path:'/safe/a.txt'};
    h.ctx.state.attachments=[attachment];
    const pending=h.ctx.sendMessage({textOverride:h.ctx.input.value});
    assert.equal(h.calls.length,0);
    h.complete.reject(Error("Error invoking remote method 'claude:send': Error: CRAB_SWITCH_NOT_SENT: 已取消"));
    await pending;
    assert.equal(h.ctx.input.value,'无害测试');
    assert.deepEqual(Array.from(h.ctx.state.attachments),[attachment]);
    assert.equal(h.calls.length,0);
  });
}
test('declining never overwrites a draft typed while waiting',async()=>{
  const h=fixture(true);
  const pending=h.ctx.sendMessage();
  h.ctx.input.value='另一条草稿';
  h.complete.reject(Error('CRAB_SWITCH_NOT_SENT: 已取消'));
  await pending;
  assert.equal(h.ctx.input.value,'另一条草稿');
  assert.equal(h.calls.length,0);
  assert.ok(h.nodes.some(n=>n.children?.length));
});
