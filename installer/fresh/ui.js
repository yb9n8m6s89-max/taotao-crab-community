'use strict';
const el=id=>document.getElementById(id);
let ready=false,busy=false,done=false,items=[];
function show(message,error=false){el('result').className=error?'error':'';el('result').textContent=message;}
function update(){
  document.body.classList.toggle('busy',busy);
  for(const id of ['file','paste','parse','clear','check','chrome','tools'])el(id).disabled=busy||done;
  el('open').hidden=!done;el('open').disabled=busy;
  el('install').hidden=done;
  el('volume').disabled=busy||done;
  el('nodes').disabled=busy||done||!items.length;
  el('install').disabled=busy||done||!ready||!items[Number(el('nodes').value)]?.ok||!el('nodes').value;
}
function badge(id,text,ok=true){
  const tag=document.createElement('span');tag.textContent=text;if(!ok)tag.className='bad';el(id).append(tag);
}
function select(){
  if(!ready)show('请完成电脑检查，再点「重新检查」。',true);
  else if(!el('nodes').value)show('请选择一个节点。');
  else show('准备就绪。完成安装后，由你自己确认账号授权。');
  update();
}
async function action(name){
  if(busy)return;
  busy=true;update();
  try{
    const pending=name==='parse'?window.wizard.parse(el('paste').value):null;
    el('paste').value='';
    const data=pending?await pending:await window.wizard.action(name,name==='install'?{node:Number(el('nodes').value),volume:el('volume').selectedIndex}:null);
    if(name==='clear'){items=[];el('nodes').replaceChildren(new Option('请选择配置',''));return show('已清空');}
    if(data.cancelled)return;
    if(data.error){
      if(name==='file'||name==='parse'){items=[];el('nodes').replaceChildren(new Option('请重新选择文件',''));}
      return show(data.error,true);
    }
    if(name==='check'){
      el('volume').replaceChildren(...(data.volumes||['系统盘']).map(label=>new Option(label)));el('volume').selectedIndex=data.selected||0;
      el('checks').replaceChildren();el('assistants').replaceChildren();
      const checks=[['mac','Apple 芯片'],['fresh','全新环境'],['chrome','Google Chrome'],['python','Python 3.9+']];
      ready=checks.every(([k])=>data[k]);
      for(const [key,title] of checks)badge('checks',(data[key]?'✓ ':'需检查 · ')+title,data[key]);
      for(const tool of data.tools)badge('assistants',tool.name+' · '+tool.state);
      el('chrome').hidden=data.chrome;el('tools').hidden=data.python;
      el('hint').textContent=!data.fresh?'发现已有程序或配置，已停止。请勿在正式电脑上安装。':
        !data.chrome?'如无法打开下载页，请先准备 Google Chrome 安装包。':
        '仅用于全新安装。缺少组件时先安装，再点「重新检查」。';
      select();
    }
    if(name==='file'||name==='parse'){
      items=data.items;
      el('nodes').replaceChildren(new Option('选择一个节点',''));
      items.forEach((item,i)=>{const o=new Option(item.label,String(i));o.disabled=!item.ok;el('nodes').append(o);});
      if(items.length===1)el('nodes').value='0';
      select();
    }
    if(name==='install'){
      done=true;
      show(data.ready?'安装检查通过。打开后，在「设置 → 环境与登录」点「登录 Claude」。':'已安装，连接状态有变化，请先恢复网络保护再登录。',!data.ready);
    }
  }catch{show('操作中断，请重新检查。',true);}
  finally{busy=false;update();}
}
window.wizard.progress(msg=>show(msg+'…'));
el('nodes').onchange=select;
for(const button of document.querySelectorAll('button'))button.onclick=()=>action(button.id);
el('paste').onpaste=()=>setTimeout(()=>action('parse'),0);
window.addEventListener('pagehide',()=>{el('paste').value='';});
action('check');
