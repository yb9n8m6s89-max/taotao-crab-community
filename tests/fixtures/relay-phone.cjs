'use strict';
const {app,BrowserWindow,session}=require('electron');
const {ORIGIN,COOKIE,TMPDIR}=process.env;
if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(ORIGIN)||!COOKIE)throw Error('loopback only');
app.setPath('userData',TMPDIR+'/browser');
async function test(){
 const $=s=>document.querySelector(s),btn=s=>[...document.querySelectorAll('button')].find(b=>b.textContent===s);
 const wait=async(fn,label)=>{for(let i=0;i<150;i++){if(fn()){console.log(label);return;}await new Promise(r=>setTimeout(r,70));}throw Error(label+' '+document.body.innerText.slice(-550));};
 await wait(()=>$('#phone-group-chat')&&!$('#phone-group-chat').hidden,'paired');
 $('#phone-group-chat').click();await wait(()=>btn('工具与思考'),'desk');btn('工具与思考').click();
 await wait(()=>$('.wb-track input'),'efforts');const s=$('.wb-track input');s.value=s.max;s.dispatchEvent(new Event('change'));
 await wait(()=>$('.wb-effort strong')?.textContent==='高','high');
 btn('工具与插件').click();await wait(()=>btn('模拟插件')||$('.wb')?.textContent.includes('test'),'plugins');
 $('dialog[open]').close();await wait(()=>$('.gc-compose-mode'),'dispatch');
 const mode=$('.gc-compose-mode');mode.value='direct';mode.dispatchEvent(new Event('change'));
 window.SpeechRecognition=class{start(){}stop(){this.onresult({results:[[{transcript:'@编辑 生成核对报告'}]]});this.onend();}abort(){this.onend();}};
 $('.gc-dictate').click();await wait(()=>$('.gc-dictate').getAttribute('aria-pressed')==='true','recording');$('.gc-dictate').click();
 await wait(()=>$('.gc-input-box textarea').value.includes('生成核对报告'),'dictate');
 const files=new DataTransfer();files.items.add(new File(['测试文件'],'清单.txt',{type:'text/plain'}));
 const picker=$('.gc-composer input[type=file]');picker.files=files.files;picker.dispatchEvent(new Event('change'));
 await wait(()=>$('.gc-pending-files button'),'upload');$('.gc-input-box button').click();
 await wait(()=>document.body.innerText.includes('清单核验完毕'),'group reply');
}
app.whenReady().then(async()=>{
 const ses=session.defaultSession;ses.webRequest.onBeforeRequest((d,cb)=>cb({cancel:![ORIGIN+'/',ORIGIN.replace('http:','ws:')+'/', 'data:','blob:'].some(p=>d.url.startsWith(p))}));
 await ses.cookies.set({url:ORIGIN+'/tt/',name:'tt_session',value:COOKIE,path:'/',httpOnly:true});
 const win=new BrowserWindow({show:false,width:390,height:844,webPreferences:{sandbox:true,backgroundThrottling:false}});
 win.webContents.on('console-message',(e,...args)=>console.log(e.message||args[1]));
 await win.loadURL(ORIGIN+'/tt/');await win.webContents.executeJavaScript('('+test+')()');app.exit(0);
}).catch(e=>{console.error(e);app.exit(1);});
