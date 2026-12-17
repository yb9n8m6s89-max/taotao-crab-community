/* Only explicitly bound interface copy is translated; conversation data is never scanned. */
(() => {
  'use strict';
  const tables=window.UILanguages, bindings=new WeakMap(), nodes=new Set();
  const collected=typeof FinalizationRegistry==='function'?new FinalizationRegistry(ref=>nodes.delete(ref)):null;
  let language='zh';
  const read=value=>{while(typeof value==='function')value=value();return value??'';};
  function t(key,params={}){
    const source=String(key??''),template=Object.hasOwn(tables[language],source)?tables[language][source]:source;
    return template.replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(params,name)?String(params[name]):match);
  }
  // Only application notices/errors use template matching. Never pass chat or tool content here.
  const reverse=new Map(Object.entries(tables.en).map(([key,value])=>[value,key]));
  const messageTemplates=Object.keys(tables.zh).filter(key=>/\{\w+\}/.test(key)&&key.replace(/\{\w+\}/g,'').length>=6).flatMap(key=>[key,tables.en[key]].map(template=>{
    const slots=[];let pattern='',offset=0;
    for(const match of template.matchAll(/\{(\w+)\}/g)){
      pattern+=template.slice(offset,match.index).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'([\\s\\S]*?)';
      slots.push(match[1]);offset=match.index+match[0].length;
    }
    pattern+=template.slice(offset).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    return {key,slots,pattern:new RegExp('^'+pattern+'$')};
  })).sort((a,b)=>b.key.length-a.key.length);
  function message(value){
    const source=String(read(value));
    if(Object.hasOwn(tables.en,source))return t(source);
    if(reverse.has(source))return t(reverse.get(source));
    if(source.length>16000)return source;
    // Electron wraps rejected IPC errors; translate the application message, retaining the channel.
    const ipc=source.match(/^([\s\S]*?)(Error invoking remote method '[^'\r\n]{1,120}': (?:Error: )?)([\s\S]+)$/);
    if(ipc)return message(ipc[1])+ipc[2]+message(ipc[3]);
    for(const {key,slots,pattern}of messageTemplates){
      const match=pattern.exec(source);if(match)return t(key,Object.fromEntries(slots.map((slot,i)=>[slot,match[i+1]])));
    }
    return source;
  }
  function write(node,property,value){
    if(property.startsWith('@'))node.setAttribute(property.slice(1),String(value));
    else node[property]=String(value);
  }
  function bind(node,property,getter){
    let fields=bindings.get(node);
    if(!fields){fields=new Map();bindings.set(node,fields);const ref=new WeakRef(node);nodes.add(ref);collected?.register(node,ref);}
    const value=read(getter);
    fields.set(property,{getter,last:String(value)});write(node,property,value);
    return value;
  }
  function setLanguage(value){
    const next=value==='en'?'en':'zh';
    document.documentElement.lang=next==='en'?'en':'zh-CN';
    if(next===language)return;
    language=next;
    for(const ref of nodes){
      const node=ref.deref();if(!node){nodes.delete(ref);continue;}
      for(const [property,field]of bindings.get(node)||[]){
        const current=property.startsWith('@')?node.getAttribute(property.slice(1)):node[property];
        // A later, unbound render owns the node now (for example a user title).
        if(String(current)!==field.last){bindings.get(node).delete(property);continue;}
        const value=read(field.getter);write(node,property,value);field.last=String(value);
      }
    }
    window.dispatchEvent?.(new CustomEvent('ui-language-changed'));
  }
  function localizeStatic(root){
    const walk=document.createTreeWalker(root,NodeFilter.SHOW_TEXT),text=[];
    while(walk.nextNode())if(!walk.currentNode.parentElement?.closest('script,style,textarea'))text.push(walk.currentNode);
    for(const node of text){const key=node.nodeValue.trim();if(!Object.hasOwn(tables.zh,key))continue;const raw=node.nodeValue;bind(node,'nodeValue',()=>raw.replace(key,t(key)));}
    for(const node of root.querySelectorAll('[title],[placeholder],[aria-label],meta[name="apple-mobile-web-app-title"],meta[name="description"]')){
      for(const attr of ['title','placeholder','aria-label','content']){const key=node.getAttribute(attr);if(key&&Object.hasOwn(tables.zh,key))bind(node,'@'+attr,()=>t(key));}
    }
  }
  window.UII18n={t,message,bind,setLanguage,localizeStatic,get language(){return language;}};
  if(document.body)localizeStatic(document);
})();
