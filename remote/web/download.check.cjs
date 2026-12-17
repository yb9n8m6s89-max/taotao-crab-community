'use strict';
module.exports=async function({boot,sleep,until,pass,assert}){
 let f=await boot({voice:true,convs:[{key:'a',sessionId:'session-a',title:'文件对话',cwd:'/fixture',running:false}]});
 const reply=(id,text)=>f.event({type:'assistant',message:{id,content:[{type:'text',text}]}});
 reply('files-old','[成品](./out/movie.mp4) 和 [整个代码](./代码/)');await until(()=>!!f.$('.file-download'),'下载按钮');
 f.$('.file-download').click();assert.match(f.$('.phone-download').textContent,/更新电脑\/中转/);assert.ok(!f.sent.some(p=>p.t==='download'));
 f.state({workspace:'/fixture',capabilities:{operations:2,uploads:2,binaryUpload:1,binaryDownload:1},operations:{agentEpoch:'fixture-voice-epoch',opWindow:'fixture-window'}});
 f.receive({t:'relay',protocol:2,capabilities:['stable-source','binary-upload','binary-download','voice-text']});await sleep(40);
 f.$('.file-download').click();const request=f.sent.findLast(p=>p.t==='download');assert.ok(request);assert.equal(request.path,'out/movie.mp4');assert.equal(request.cwd,'/fixture');
 f.receive({t:'download_ready',reqId:request.reqId,name:'movie.mp4',size:3,mime:'video/mp4'});assert.equal(f.sent.at(-1).seq,-1);
 const frame=f.w.TTTransport.encodeFrame({t:'download_chunk',to:'phone',reqId:request.reqId,seq:0,offset:0,last:true},new f.w.Uint8Array([1,2,3]));
 f.sockets.at(-1).dispatchEvent(new f.w.MessageEvent('message',{data:frame.buffer}));assert.equal(f.sent.at(-1).received,3);assert.match(f.$('.phone-download').textContent,/正在下载/);
 f.receive({t:'download_complete',reqId:request.reqId});assert.match(f.$('.phone-download').textContent,/下载完成/);
 let shared;Object.defineProperties(f.w.navigator,{canShare:{configurable:true,value:()=>true},share:{configurable:true,value:async({files})=>{shared=files[0];}}});
 [...f.$('.phone-download').querySelectorAll('button')].find(b=>b.textContent==='保存到手机').click();await until(()=>!!shared,'手机分享文件');assert.equal(shared.name,'movie.mp4');assert.equal(shared.size,3);assert.equal(shared.type,'video/mp4');await sleep(0);assert.match(f.$('.phone-download').textContent,/交给系统/);
 // Preview exposes save even for a file too large or binary to preview.
 f.$('[data-file-path]').click();const read=f.sent.findLast(p=>p.t==='readfile');f.receive({t:'file',reqId:read.reqId,error:'视频太大，无法预览'});assert.ok(f.$('#preview-body .file-download'));f.$('#preview-body .file-download').click();assert.equal(f.sent.at(-1).t,'download');
 [...f.$('.phone-download').querySelectorAll('button')].find(b=>b.textContent==='取消').click();assert.equal(f.sent.at(-1).t,'download_cancel');assert.equal(f.$('.phone-download').hidden,true);
 f.$('#preview-close').click();
 reply('nested-doc','[文档](./docs/readme.md)');f.$('[href="./docs/readme.md"]').click();const nested=f.sent.findLast(p=>p.t==='readfile');f.receive({t:'file',reqId:nested.reqId,path:'/fixture/docs/readme.md',text:'[代码](./code.js)',size:20});
 f.$('#preview-body .preview-markdown .file-download').click();assert.equal(f.sent.at(-1).path,'/fixture/docs/code.js');assert.equal(f.sent.at(-1).cwd,'/fixture');
 [...f.$('.phone-download').querySelectorAll('button')].find(b=>b.textContent==='取消').click();f.$('#preview-close').click();
 f.event({type:'assistant',message:{id:'media-tool',content:[{type:'tool_use',id:'gen-video',name:'mcp__media__generate_video',input:{output_path:'out/movie.mp4'}}]}});assert.ok(f.$('.generated-download'));f.$('.generated-download').click();assert.equal(f.sent.at(-1).path,'out/movie.mp4');
 f.receive({t:'agent',online:false});assert.match(f.$('.phone-download').textContent,/断开/);f.close();
 pass('文件/目录聊天链接、预览失败仍可下载、生成视频按钮、能力协商、二进制进度、系统分享和取消断线');
};
