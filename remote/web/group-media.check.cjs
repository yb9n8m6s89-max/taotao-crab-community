'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const {createUploads} = require('../../src/remote-upload');
const {createRemoteGroupChat} = require('../../src/remote-group-chat');
module.exports = async function({boot,waitFor,pass,assert}) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(),'group-h5-'));
  const group = {id:'media-group',name:'媒体群',cwd:path.join(scratch,'project'),executionMode:'confirm',
    members:[{id:'model',name:'讨论员',roleName:'研发',engineType:'model',engineId:'test/model',isLeader:true}]};
  fs.mkdirSync(group.cwd);
  const peer = {from:'test-phone',source:'b'.repeat(64)};
  let receive, sent, mic, browser;
  const uploads = createUploads({rootDir:path.join(scratch,'uploads'),tempDir:path.join(scratch,'partial'),
    getOperationContext:()=>({agentEpoch:'fixture-voice-epoch',opWindow:'fixture-window'}), send:msg=>queueMicrotask(()=>receive(msg))});
  const api = createRemoteGroupChat({store:{getGroup:()=>group,listGroups:()=>[group],listRoles:()=>[],listMessages:()=>[]},
    runner:{runId:()=>null,isRunning:()=>false,listAvailableEngines:()=>[],sendMessage:async payload=>{sent=payload;return {ok:true};}},
    makeRedactor:()=>s=>s,readOnlyAgent:()=>true,workspace:()=>group.cwd,allowsUnattendedTools:()=>true,resolveUpload:uploads.resolveGroupUpload});
  try {
    browser=await boot({voice:true,width:390,height:844,
      uploadWire:(header,bytes,reply)=>{receive=reply;uploads.handle({...header,...peer},bytes&&Buffer.from(bytes));},
      groupRpc:(action,payload)=>api.handle(action.slice(6),payload,()=>{},peer)});
    const {w,$}=browser;
    w.frameElement.style.width='390px';w.frameElement.style.height='844px';
    w.SpeechRecognition=class {
      constructor(){mic=this;}
      start(){}
      stop(){this.onresult?.({results:[[{transcript:'转写到群草稿'}]]});this.onend?.();}
      abort(){this.onend?.();}
    };
    await waitFor(()=>browser.sent.some(p=>p.t==='client_hello'),'media protocol');
    browser.state({capabilities:{groupChat:1,groupWork:1,operations:2,uploads:2,binaryUpload:1},workspace:group.cwd});
    await waitFor(()=>!$('#phone-group-chat').hidden,'group media feature');
    $('#phone-group-chat').click();
    await waitFor(()=>$('.gc-dictate'),'mobile group dictation');
    const ordinary=$('#message').value;
    $('.gc-dictate').click();
    await waitFor(()=>mic && $('.gc-dictate').getAttribute('aria-pressed')==='true','microphone listening');
    mic.onresult({results:[[{transcript:'转写中'}]]});
    assert.equal($('.gc-input-box textarea').value,'转写中');
    $('.gc-dictate').click();
    await waitFor(()=>$('.gc-input-box textarea').value==='转写到群草稿','voice final after stop');
    assert.equal($('#message').value,ordinary);
    const files = new w.DataTransfer();
    for(const [name,type] of [['照片.png','image/png'],['视频.mp4','video/mp4'],['清单.txt','text/plain']]) files.items.add(new w.File([name],name,{type}));
    const picker=$('.gc-composer input[type=file]');
    assert.equal(picker.accept,'');
    picker.files=files.files;picker.dispatchEvent(new w.Event('change'));
    await waitFor(()=>w.document.querySelectorAll('.gc-pending-files button').length===3,'mobile file upload',10000);
    $('.gc-input-box button').click();
    await waitFor(()=>sent,'mobile group send');
    assert.equal(sent.text,'转写到群草稿');
    assert.deepEqual(sent.attachments.map(a=>a.name),['照片.png','视频.mp4','清单.txt']);
    for(const a of sent.attachments) assert.equal(fs.readFileSync(path.join(group.cwd,a.relPath),'utf8'),a.name);
    pass('390px 手机群聊语音草稿与普通输入隔离，图片、视频、文本经分块上传后发送到所选群工作区');
  } finally { browser?.close();await uploads.reset();fs.rmSync(scratch,{recursive:true,force:true}); }
};
